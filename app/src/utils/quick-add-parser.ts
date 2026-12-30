import { addDays, addMonths, addWeeks, format, setHours, setMinutes } from "date-fns";

import type { AssignableUser } from "@/src/types";

/**
 * Quick-add parsing: pulls a due date, time, priority, assignees and repeat out of a
 * typed title such as "Call vendor tomorrow 4pm !high @ravi".
 *
 * Supported:
 *  - dates: today, tonight, tomorrow/tmrw, day after tomorrow, mon…sun / next monday,
 *    next week, next month, in 3 days / in 2 weeks, 15/01, 15/01/2027, 15 jan, jan 15
 *  - times: 4pm, 4:30pm, 16:00, at 9, noon, morning, afternoon, evening, eod
 *  - priority: !high !h !!!, !medium !med !m !!, !low !l
 *  - people: @me, @firstname, @first.last, @emailprefix (matched against assignable users)
 *  - repeat: every day/daily, every weekday, every week/weekly, every 2 weeks/fortnightly, every month/monthly
 */
export type QuickAddResult = {
  /** Title with the recognised tokens removed. */
  title: string;
  date: string | null; // yyyy-MM-dd
  time: string | null; // HH:mm
  priority: "high" | "medium" | "low" | null;
  assigneeIds: string[];
  recurrence: string | null;
  /** Human-readable labels of what was recognised, for the preview chips. */
  labels: { kind: "date" | "time" | "priority" | "assignee" | "repeat"; text: string }[];
};

const WEEKDAYS: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};
const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5,
  jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};
const WEEKDAY_RE = Object.keys(WEEKDAYS).sort((a, b) => b.length - a.length).join("|");
const MONTH_RE = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|");

/** Optional leading preposition that belongs to the matched token ("on monday", "by 5pm"). */
const PRE = String.raw`(?:\b(?:on|at|by|due|before)\s+)?`;

const ymd = (d: Date) => format(d, "yyyy-MM-dd");

/** The next occurrence of `day` after `from` (never `from` itself). */
function nextWeekday(from: Date, day: number): Date {
  return addDays(from, (day - from.getDay() + 7) % 7 || 7);
}

function to24h(hour: number, minute: number, meridiem?: string): string | null {
  let h = hour;
  if (meridiem) {
    const m = meridiem.toLowerCase();
    if (h < 1 || h > 12) return null;
    if (m.startsWith("p") && h !== 12) h += 12;
    if (m.startsWith("a") && h === 12) h = 0;
  }
  if (h > 23 || minute > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function formatTimeLabel(time: string): string {
  const [h, m] = time.split(":").map(Number);
  return format(setMinutes(setHours(new Date(), h), m), "h:mm a");
}

function formatDateLabel(date: string, now: Date): string {
  const today = ymd(now);
  if (date === today) return "Today";
  if (date === ymd(addDays(now, 1))) return "Tomorrow";
  const d = new Date(`${date}T00:00:00`);
  const days = (d.getTime() - new Date(`${today}T00:00:00`).getTime()) / 86400000;
  if (days > 0 && days < 7) return format(d, "EEEE");
  return format(d, d.getFullYear() === now.getFullYear() ? "d MMM" : "d MMM yyyy");
}

function userName(u: AssignableUser): string {
  return [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email.split("@")[0];
}

export function parseQuickAdd(
  input: string,
  opts: { users?: AssignableUser[]; meId?: string | null; now?: Date } = {},
): QuickAddResult {
  const now = opts.now ?? new Date();
  const users = opts.users ?? [];
  let text = ` ${input} `;
  const result: QuickAddResult = { title: input.trim(), date: null, time: null, priority: null, assigneeIds: [], recurrence: null, labels: [] };

  /** Runs `re` once; on a match calls `fn` and, if it returns true, removes the match from the text. */
  const take = (re: RegExp, fn: (m: RegExpMatchArray) => boolean) => {
    const m = text.match(re);
    if (m && fn(m)) text = text.replace(m[0], " ");
  };

  // ── Repeat ────────────────────────────────────────────────
  const REPEATS: [RegExp, string, string][] = [
    [/\s(?:every\s+weekday|on\s+weekdays|every\s+working\s+day)(?=\s)/i, "weekdays", "Every weekday"],
    [/\s(?:every\s+(?:2|two|other)\s+weeks?|fortnightly|every\s+fortnight)(?=\s)/i, "fortnightly", "Every 2 weeks"],
    // Bare "daily"/"weekly"/"monthly" only count at the end, so "Daily standup" keeps its title.
    [/\s(?:every\s+day|everyday)(?=\s)|\sdaily\s*$/i, "daily", "Daily"],
    [/\s(?:every\s+week)(?=\s)|\sweekly\s*$/i, "weekly", "Weekly"],
    [/\s(?:every\s+month)(?=\s)|\smonthly\s*$/i, "monthly", "Monthly"],
  ];
  for (const [re, value, label] of REPEATS) {
    if (result.recurrence) break;
    take(re, () => {
      result.recurrence = value;
      result.labels.push({ kind: "repeat", text: label });
      return true;
    });
  }

  // ── Priority ──────────────────────────────────────────────
  take(/\s(!!!|!(?:high|hi|h|urgent|p1)|!!|!(?:medium|med|m|p2)|!(?:low|lo|l|p3))(?=\s)/i, (m) => {
    const t = m[1].toLowerCase();
    const p = t === "!!!" || /^!(high|hi|h|urgent|p1)$/.test(t) ? "high" : t === "!!" || /^!(medium|med|m|p2)$/.test(t) ? "medium" : "low";
    result.priority = p;
    result.labels.push({ kind: "priority", text: `${p[0].toUpperCase()}${p.slice(1)} priority` });
    return true;
  });

  // ── Assignees (@name) ─────────────────────────────────────
  const mentionRe = /\s@([\w.\-]+)(?=\s)/g;
  for (const m of [...text.matchAll(mentionRe)]) {
    const handle = m[1].toLowerCase();
    let match: { id: string; label: string } | null = null;
    if (handle === "me" && opts.meId) match = { id: opts.meId, label: "Me" };
    else {
      const names = (u: AssignableUser) => {
        const first = (u.firstName ?? "").toLowerCase();
        const last = (u.lastName ?? "").toLowerCase();
        return { first, local: u.email.toLowerCase().split("@")[0], full: [`${first}.${last}`, `${first}${last}`] };
      };
      const exact = users.filter((u) => {
        const n = names(u);
        return n.first === handle || n.local === handle || n.full.includes(handle);
      });
      const prefix = handle.length >= 3 ? users.filter((u) => names(u).first.startsWith(handle)) : [];
      // Exact names win over prefixes; either way, only assign when unambiguous.
      const candidates = exact.length ? exact : prefix;
      if (candidates.length === 1) match = { id: candidates[0].id, label: userName(candidates[0]) };
    }
    if (match && !result.assigneeIds.includes(match.id)) {
      result.assigneeIds.push(match.id);
      result.labels.push({ kind: "assignee", text: match.label });
      text = text.replace(m[0], " ");
    }
  }

  // ── Time ──────────────────────────────────────────────────
  const setTime = (t: string | null) => {
    if (!t || result.time) return false;
    result.time = t;
    result.labels.push({ kind: "time", text: formatTimeLabel(t) });
    return true;
  };
  take(new RegExp(String.raw`\s${PRE}(\d{1,2})(?::(\d{2}))?\s?(am|pm|a\.m\.|p\.m\.)(?=\s)`, "i"), (m) => setTime(to24h(Number(m[1]), Number(m[2] ?? 0), m[3].replace(/\./g, ""))));
  take(new RegExp(String.raw`\s${PRE}([01]?\d|2[0-3]):([0-5]\d)(?=\s)`, "i"), (m) => setTime(to24h(Number(m[1]), Number(m[2]))));
  take(/\s(?:at|by)\s+(\d{1,2})(?=\s)/i, (m) => {
    // "at 4" → assume working hours: 1–7 means afternoon.
    const h = Number(m[1]);
    return setTime(to24h(h >= 1 && h <= 7 ? h + 12 : h, 0));
  });
  const NAMED_TIMES: [RegExp, string][] = [
    [/\s(?:at\s+)?noon(?=\s)/i, "12:00"],
    [/\s(?:in\s+the\s+|this\s+)?morning(?=\s)/i, "09:00"],
    [/\s(?:in\s+the\s+|this\s+)?afternoon(?=\s)/i, "14:00"],
    [/\s(?:in\s+the\s+|this\s+)?evening(?=\s)/i, "18:00"],
    [/\s(?:by\s+)?(?:eod|end\s+of\s+day)(?=\s)/i, "18:00"],
  ];
  for (const [re, t] of NAMED_TIMES) take(re, () => setTime(t));

  // ── Date ──────────────────────────────────────────────────
  const setDate = (d: Date | null) => {
    if (!d || isNaN(d.getTime()) || result.date) return false;
    result.date = ymd(d);
    result.labels.unshift({ kind: "date", text: formatDateLabel(result.date, now) });
    return true;
  };
  take(new RegExp(String.raw`\s${PRE}(?:the\s+)?day\s+after\s+tomorrow(?=\s)`, "i"), () => setDate(addDays(now, 2)));
  take(new RegExp(String.raw`\s${PRE}(?:tomorrow|tmrw|tmr|tomo)(?=\s)`, "i"), () => setDate(addDays(now, 1)));
  take(new RegExp(String.raw`\s${PRE}tonight(?=\s)`, "i"), () => {
    const ok = setDate(now);
    if (ok) setTime("20:00");
    return ok;
  });
  take(new RegExp(String.raw`\s${PRE}today(?=\s)`, "i"), () => setDate(now));
  take(/\s(?:in|after)\s+(\d{1,3})\s+(day|days|week|weeks|month|months)(?=\s)/i, (m) => {
    const n = Number(m[1]);
    const unit = m[2].toLowerCase();
    return setDate(unit.startsWith("day") ? addDays(now, n) : unit.startsWith("week") ? addWeeks(now, n) : addMonths(now, n));
  });
  take(/\snext\s+week(?=\s)/i, () => setDate(nextWeekday(now, 1)));
  take(/\snext\s+month(?=\s)/i, () => setDate(new Date(now.getFullYear(), now.getMonth() + 1, 1)));
  take(new RegExp(String.raw`\s${PRE}(next\s+|this\s+)?(${WEEKDAY_RE})(?=\s)`, "i"), (m) => {
    const day = WEEKDAYS[m[2].toLowerCase()];
    return setDate(nextWeekday(now, day));
  });
  // 15/01 or 15/01/2027 (day first). Only "/" — "2.5" or "2-3" are usually not dates.
  take(new RegExp(String.raw`\s${PRE}(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?(?=\s)`, "i"), (m) => {
    const day = Number(m[1]);
    const month = Number(m[2]) - 1;
    if (day < 1 || day > 31 || month < 0 || month > 11) return false;
    let year = m[3] ? Number(m[3]) : now.getFullYear();
    if (year < 100) year += 2000;
    let d = new Date(year, month, day);
    if (d.getDate() !== day) return false;
    if (!m[3] && ymd(d) < ymd(now)) d = new Date(year + 1, month, day);
    return setDate(d);
  });
  // 15 jan / jan 15 / 15th january
  const monthDate = (day: number, monthName: string) => {
    const month = MONTHS[monthName.toLowerCase()];
    let d = new Date(now.getFullYear(), month, day);
    if (d.getDate() !== day) return null;
    if (ymd(d) < ymd(now)) d = new Date(now.getFullYear() + 1, month, day);
    return d;
  };
  take(new RegExp(String.raw`\s${PRE}(\d{1,2})(?:st|nd|rd|th)?\s+(${MONTH_RE})(?=\s)`, "i"), (m) => setDate(monthDate(Number(m[1]), m[2])));
  take(new RegExp(String.raw`\s${PRE}(${MONTH_RE})\s+(\d{1,2})(?:st|nd|rd|th)?(?=\s)`, "i"), (m) => setDate(monthDate(Number(m[2]), m[1])));

  // A time without a date means today (or tomorrow if that time has already passed).
  if (result.time && !result.date) {
    const [h, mm] = result.time.split(":").map(Number);
    const at = setMinutes(setHours(now, h), mm);
    setDate(at.getTime() > now.getTime() ? now : addDays(now, 1));
  }

  const cleaned = text.replace(/\s{2,}/g, " ").trim();
  result.title = cleaned || input.trim();
  return result;
}

/** True when anything besides the title was recognised. */
export function hasQuickAddMatches(r: QuickAddResult): boolean {
  return r.labels.length > 0;
}
