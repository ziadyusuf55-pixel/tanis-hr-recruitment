/**
 * Batch 66 (owner decisions 10 Dec 2026) — late arrival / early departure requests.
 *  - An APPROVED request means the lateness is EXCUSED: it stays on record, and is not counted against the person.
 *  - A request can be filed for a day up to 14 days back (and up to 14 days ahead).
 * The excuse is carried in the note of the attendance exception, so no database change is needed.
 */
export const RETRO_DAYS = 14;
export const AHEAD_DAYS = 14;
const TAG = /^\[excused · request #(\d+)\] ?/;

export const excusedNote = (requestId: number, text: string) => `[excused · request #${requestId}] ${text.replace(TAG, "")}`.slice(0, 1000);
export const isExcused = (note: string | null | undefined) => TAG.test(String(note ?? ""));
export const excusedByRequest = (note: string | null | undefined) => { const m = TAG.exec(String(note ?? "")); return m ? Number(m[1]) : null; };
export const withoutExcuse = (note: string | null | undefined) => String(note ?? "").replace(TAG, "");

const toMin = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h! * 60 + m!; };
export const isClock = (v: string | null | undefined): v is string => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v ?? ""));

/**
 * Minutes late (late_arrival) or minutes left early (early_departure). Shifts here cross midnight (a 4 PM – 1 AM
 * Cairo shift), so the difference is taken the short way round the clock: scheduled end 01:00, left 23:30 = 90
 * minutes early, not minus 1,350. null = the times are missing, impossible, or say there was no lateness.
 */
export function attendanceMinutes(type: "late_arrival" | "early_departure", scheduled: string | null | undefined, actual: string | null | undefined): number | null {
  if (!isClock(scheduled) || !isClock(actual)) return null;
  let d = type === "late_arrival" ? toMin(actual) - toMin(scheduled) : toMin(scheduled) - toMin(actual);
  if (d <= -720) d += 1440;
  if (d > 720) d -= 1440;
  return d > 0 ? d : null;
}

/** Why a day cannot be requested, or null. `today` and `day` are YYYY-MM-DD in the business (Cairo) calendar. */
export function requestDayProblem(day: string, today: string): string | null {
  const diff = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  if (!Number.isFinite(diff)) return "That date is not valid.";
  if (diff < -RETRO_DAYS) return `A late arrival or early departure can be reported up to ${RETRO_DAYS} days back. For an older day, speak to your team lead.`;
  if (diff > AHEAD_DAYS) return `A late arrival or early departure can be requested up to ${AHEAD_DAYS} days ahead.`;
  return null;
}
