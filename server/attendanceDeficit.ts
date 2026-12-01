/**
 * Batch 35 (audit A10 + A13, owner decision 23 Nov 2026) — unplanned (absent) hours are counted DAY BY DAY.
 *
 *  - A missed scheduled day stays missed. Hours worked on another day (today, an off day, overtime) never cancel it.
 *  - Paid leave covers a day only if that day is a scheduled working day by the SAME calendar the schedule uses
 *    (campaign weekdays-only rule, one-week off-day swaps, join / last working day). Leave on a day that was never
 *    scheduled is not PTO hours.
 *
 * Pure functions — no database, no clock.
 */

/** Every date in [from, to] (YYYY-MM-DD, inclusive) that `isWorkingDay` accepts. */
export function scheduledDates(from: string, to: string, isWorkingDay: (date: string, dayOfWeek: number) => boolean): string[] {
  const out: string[] = [];
  if (!from || !to || to < from) return out;
  const cur = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  let guard = 0;
  while (cur <= end && guard++ < 800) {
    const key = cur.toISOString().slice(0, 10);
    if (isWorkingDay(key, cur.getUTCDay())) out.push(key);
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

export type DayDeficitInput = {
  /** Scheduled working days in the window (already clipped to employment dates and to "up to yesterday"). */
  scheduled: readonly string[];
  /** Scheduled hours per working day. */
  dailyHours: number;
  /** Productive milliseconds (shift time minus AUX) per calendar day, keyed by the day the shift STARTED. */
  workedMsByDay: ReadonlyMap<string, number>;
  /** Exact dates of approved PAID leave. */
  paidLeaveDates: Iterable<string>;
  /** Exact dates of approved UNPAID leave (reported, but it does not cover the day). */
  unpaidLeaveDates?: Iterable<string>;
};
export type DayDeficitResult = { ptoDays: number; unpaidLeaveDays: number; unplannedHours: number };

const round2 = (n: number) => Math.round(n * 100) / 100;

export function dayByDayDeficit(input: DayDeficitInput): DayDeficitResult {
  const scheduled = new Set(input.scheduled);
  const paid = new Set<string>();
  for (const d of Array.from(input.paidLeaveDates)) if (scheduled.has(d)) paid.add(d);
  const unpaid = new Set<string>();
  for (const d of Array.from(input.unpaidLeaveDates ?? [])) if (scheduled.has(d) && !paid.has(d)) unpaid.add(d);
  const daily = Math.max(0, input.dailyHours || 0);
  let unplanned = 0;
  for (const day of Array.from(scheduled)) {
    if (paid.has(day)) continue; // a paid leave day is fully covered
    const worked = Math.max(0, (input.workedMsByDay.get(day) ?? 0) / 3600000);
    unplanned += Math.max(0, daily - worked);
  }
  return { ptoDays: paid.size, unpaidLeaveDays: unpaid.size, unplannedHours: round2(unplanned) };
}

/**
 * Batch 56 (re-audit N03) — the minutes ONE employee-day carries in the time export, by the same rules as
 * `dayByDayDeficit` above, so the file and the screen cannot disagree:
 *  - a day that is not a scheduled working day carries no scheduled, PTO or unpaid minutes (work on it still shows);
 *  - approved PAID leave on a scheduled day covers it in full (PTO = the day, unpaid = 0);
 *  - approved UNPAID leave is not PTO: the day stays unpaid for whatever was not worked;
 *  - every shift of the day counts together: two four-hour shifts on an eight-hour day leave nothing unpaid.
 * `workedMinutes` is null when a shift of that day is still open (the day is not final yet).
 */
export type ExportDayInput = { scheduled: boolean; dailyMinutes: number; workedMinutes: number | null; paidLeave: boolean; unpaidLeave: boolean };
export type ExportDayMinutes = { scheduledMin: number; ptoMin: number; unpaidMin: number | null; status: "worked" | "pto" | "unpaid-leave" | "absent" | "not-scheduled" };
export function exportDayMinutes(input: ExportDayInput): ExportDayMinutes {
  const daily = Math.max(0, Math.round(input.dailyMinutes || 0));
  const hasWork = input.workedMinutes === null || input.workedMinutes > 0;
  if (!input.scheduled || daily === 0) return { scheduledMin: 0, ptoMin: 0, unpaidMin: 0, status: hasWork ? "worked" : "not-scheduled" };
  if (input.paidLeave) return { scheduledMin: daily, ptoMin: daily, unpaidMin: 0, status: "pto" };
  const unpaidMin = input.workedMinutes === null ? null : Math.max(0, daily - Math.max(0, input.workedMinutes));
  const status = hasWork ? "worked" : input.unpaidLeave ? "unpaid-leave" : "absent";
  return { scheduledMin: daily, ptoMin: 0, unpaidMin, status };
}
