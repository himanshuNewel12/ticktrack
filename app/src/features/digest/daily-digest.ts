import { addDays, isSameDay, startOfDay } from "date-fns";
import { useEffect, useState } from "react";

import type { Task, User } from "@/src/types";
import { parseTaskDate } from "@/src/utils/date-utils";
import { cancelKindNotifications, scheduleKindNotification } from "@/src/utils/notification-service";
import { storage } from "@/src/utils/storage";
import { getTaskAssigneeIds } from "@/src/features/tasks/shared";

/**
 * "Daily Morning Summary" (Settings → Sounds & Notifications): a local notification at
 * 9:00 AM saying what's due, overdue and escalated. It is rescheduled with fresh counts
 * whenever the task list changes while the app is open.
 */
const KIND = "daily-digest";
const DIGEST_HOUR = 9;
const PREFS_KEY = "ticktrack_app_preferences";

const listeners = new Set<(on: boolean) => void>();

/** Called by the Settings switch so the schedule updates right away. */
export function notifyDigestPreferenceChanged(on: boolean) {
  listeners.forEach((fn) => fn(on));
}

async function readEnabled(): Promise<boolean> {
  const raw = await storage.getItem<any>(PREFS_KEY, null);
  try {
    const prefs = typeof raw === "string" ? JSON.parse(raw) : raw;
    return typeof prefs?.dailyDigest === "boolean" ? prefs.dailyDigest : true;
  } catch {
    return true;
  }
}

export function nextDigestTime(now = new Date()): Date {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), DIGEST_HOUR, 0, 0);
  return now < today ? today : addDays(today, 1);
}

function isMine(task: Task, userId: string): boolean {
  const ids = getTaskAssigneeIds(task);
  if (ids.length) return ids.includes(userId);
  return task.createdById === userId || task.createdBy?.id === userId;
}

/** Counts as they will stand on the morning of `at` (assuming nothing changes before then). */
export function computeDigest(tasks: Task[], userId: string, at: Date) {
  const dayStart = startOfDay(at);
  let due = 0;
  let overdue = 0;
  let escalated = 0;
  for (const t of tasks) {
    if (t.completed) continue;
    if (t.isEscalator) escalated++;
    if (!isMine(t, userId)) continue;
    const d = t.due_date ? parseTaskDate(t.due_date) : null;
    if (!d) continue;
    if (isSameDay(d, at)) due++;
    else if (d < dayStart) overdue++;
  }
  return { due, overdue, escalated };
}

export function digestText(counts: { due: number; overdue: number; escalated: number }, firstName?: string | null) {
  const parts: string[] = [];
  if (counts.due) parts.push(`${counts.due} due today`);
  if (counts.overdue) parts.push(`${counts.overdue} overdue`);
  if (counts.escalated) parts.push(`${counts.escalated} escalated to you`);
  return {
    title: `Good morning${firstName ? `, ${firstName}` : ""}`,
    body: parts.length ? `${parts.join(" · ")}. Tap to plan your day.` : "Nothing due today. Tap to plan your day.",
  };
}

/** Keeps tomorrow's (or this morning's) summary scheduled with up-to-date counts. */
export function useDailyDigest(tasks: Task[], user: User | null, loading: boolean) {
  const [enabled, setEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    let alive = true;
    void readEnabled().then((on) => alive && setEnabled(on));
    listeners.add(setEnabled);
    return () => {
      alive = false;
      listeners.delete(setEnabled);
    };
  }, []);

  useEffect(() => {
    if (enabled === null || loading || !user?.id) return undefined;
    if (!enabled) {
      void cancelKindNotifications(KIND);
      return undefined;
    }
    // Debounced: the task list changes in bursts while syncing.
    const timer = setTimeout(() => {
      const at = nextDigestTime();
      const text = digestText(computeDigest(tasks, user.id, at), user.firstName ?? user.name?.split(" ")[0]);
      void scheduleKindNotification(KIND, at, { ...text, data: { url: "/(tabs)/tasks" } });
    }, 2000);
    return () => clearTimeout(timer);
  }, [enabled, loading, tasks, user]);
}
