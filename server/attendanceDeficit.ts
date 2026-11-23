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
