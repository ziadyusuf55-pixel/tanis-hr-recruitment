/**
 * Batch 9 — AUX day by day for ONE agent over a range (Time Tracking → AUX → "Agent by day").
 *
 * Same ownership rules as the monthly report (workedSummary), applied per day:
 *  - a shift belongs to the US-Eastern day it was clocked in on;
 *  - an AUX belongs to the shift it falls inside (so an overnight shift's late break stays on that shift's
 *    day); an AUX with no shift belongs to the day it started;
 *  - an open (forgotten) shift or AUX counts at most `openCapMs`.
 * Pure: no DB, no clock — easy to test.
 */
export type ShiftLike = { clockIn: number; clockOut: number | null };
export type AuxLike = { auxType: string; startTime: number; endTime: number | null; durationMs: number | null };

export type DailyAuxRow = {
  date: string;
  sessions: number;
  firstIn: number | null;
  lastOut: number | null;
  stillOpen: boolean;
  shiftMinutes: number;
  auxMinutes: Record<string, number>;
  totalAuxMinutes: number;
  workedMinutes: number;
  /** worked ÷ (shift − lunch), like the daily productivity table; null when there was no shift. */
  productivityPct: number | null;
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export function eachDateKey(from: string, to: string): string[] {
  const out: string[] = [];
  const cur = new Date(from + "T00:00:00Z");
  const end = new Date(to + "T00:00:00Z");
  while (cur <= end) { out.push(cur.toISOString().slice(0, 10)); cur.setUTCDate(cur.getUTCDate() + 1); }
  return out;
}

export function buildDailyAux(opts: {
  from: string; to: string;
  shifts: ShiftLike[];          // may include shifts that started before `from` (only for AUX attribution)
  aux: AuxLike[];
  now: number;
  openCapMs: number;
  dateKey: (ms: number) => string; // US-Eastern day key
  auxWindowMs?: number;
}): DailyAuxRow[] {
  const { from, to, now, openCapMs, dateKey } = opts;
  const windowMs = opts.auxWindowMs ?? 20 * 3600000;
  const days = eachDateKey(from, to);
  const byDay = new Map<string, DailyAuxRow>(days.map(d => [d, {
    date: d, sessions: 0, firstIn: null, lastOut: null, stillOpen: false,
    shiftMinutes: 0, auxMinutes: {}, totalAuxMinutes: 0, workedMinutes: 0, productivityPct: null,
  }]));
  const inRange = (key: string) => key >= from && key <= to;
  const shiftMs: Record<string, number> = {};
  const auxMs: Record<string, Record<string, number>> = {};

  const shifts = [...opts.shifts].sort((a, b) => a.clockIn - b.clockIn);
  for (const s of shifts) {
    const key = dateKey(s.clockIn);
    const row = byDay.get(key);
    if (!row) continue; // started outside the range: only used below to own its AUX
    const dur = s.clockOut != null ? Math.max(0, s.clockOut - s.clockIn) : Math.min(Math.max(0, now - s.clockIn), openCapMs);
    shiftMs[key] = (shiftMs[key] ?? 0) + dur;
    row.sessions++;
    row.firstIn = row.firstIn == null ? s.clockIn : Math.min(row.firstIn, s.clockIn);
    if (s.clockOut == null) row.stillOpen = true;
    else row.lastOut = row.lastOut == null ? s.clockOut : Math.max(row.lastOut, s.clockOut);
  }
  for (const l of opts.aux) {
    const owner = shifts.find(s => l.startTime >= s.clockIn && l.startTime < (s.clockOut ?? Math.min(now, s.clockIn + windowMs)));
    const key = owner ? dateKey(owner.clockIn) : dateKey(l.startTime);
    if (!inRange(key) || !byDay.has(key)) continue;
    const dur = l.durationMs ?? (l.endTime != null ? Math.max(0, l.endTime - l.startTime) : Math.min(Math.max(0, now - l.startTime), openCapMs));
    const m = (auxMs[key] ??= {});
    m[l.auxType] = (m[l.auxType] ?? 0) + dur;
  }
  for (const row of Array.from(byDay.values())) {
    const sMs = shiftMs[row.date] ?? 0;
    const types = auxMs[row.date] ?? {};
    let totalAux = 0;
    for (const [t, ms] of Object.entries(types)) { row.auxMinutes[t] = r2(ms / 60000); totalAux += ms; }
    row.shiftMinutes = r2(sMs / 60000);
    row.totalAuxMinutes = r2(totalAux / 60000);
    row.workedMinutes = r2(Math.max(0, sMs - totalAux) / 60000);
    const lunch = types.lunch ?? 0;
    const base = sMs - lunch;
    row.productivityPct = sMs > 0 && base > 0 ? Math.round((Math.max(0, sMs - totalAux) / base) * 1000) / 10 : null;
  }
  return days.map(d => byDay.get(d)!);
}
