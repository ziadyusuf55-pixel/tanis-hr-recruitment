/**
 * Batch 63 (re-audit 6 Dec 2026, F08): a YYYY-MM-DD text is a REAL calendar day only if it survives a round trip.
 * JavaScript quietly turns "2026-02-31" into 3 March, so "does it parse" is not a check.
 */
export function isRealDay(day: string | null | undefined): boolean {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}
