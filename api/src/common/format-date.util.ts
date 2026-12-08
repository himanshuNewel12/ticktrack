/**
 * `DD-MMM-YYYY` — e.g. `30-Sep-2026`.
 *
 * The single display format for every date the Delivery Tracker reports on:
 * the Excel export (subtitle, report-date band, the four date columns, remark
 * dates, strike-through date history) and the email HTML report.
 *
 * Returns `''` for null/undefined/unparseable input so each call site keeps its
 * own empty-cell behaviour.
 *
 * Uses the server's local calendar parts, exactly as the previous
 * `toLocaleDateString('en-GB')` calls did — the rendering changes, the day
 * does not. A bare `YYYY-MM-DD` string (what the history table stores) is
 * parsed by parts rather than through `new Date(...)`, which would read it as
 * UTC midnight and shift the day in negative-offset zones.
 */
const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function formatDdMmmYyyy(
  value: Date | string | null | undefined,
): string {
  if (value === null || value === undefined || value === '') return '';

  if (typeof value === 'string') {
    const m = DATE_ONLY_RE.exec(value);
    if (m) {
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      // Validate against a real calendar date: the regex only checks digit
      // counts, so '2026-13-45' would otherwise format as '45-undefined-2026'.
      // The local constructor rolls invalid days over (31 Feb → 2 Mar), so a
      // round-trip comparison is what proves the date actually exists.
      const probe = new Date(year, month - 1, day);
      const valid =
        month >= 1 &&
        month <= 12 &&
        probe.getFullYear() === year &&
        probe.getMonth() === month - 1 &&
        probe.getDate() === day;
      return valid ? `${m[3]}-${MONTHS_SHORT[month - 1]}-${m[1]}` : '';
    }
  }

  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${String(date.getDate()).padStart(2, '0')}-${MONTHS_SHORT[date.getMonth()]}-${date.getFullYear()}`;
}
