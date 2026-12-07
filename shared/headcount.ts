/**
 * Batch 57 — company headcount and its month-by-month growth, from two stored facts per employee:
 * the day they started and (for a leaver) their last working day.
 *
 *  - "On the books" on a day = started on or before it, and not a leaver whose last day has passed.
 *  - A month's row always adds up:  end = start + joined − left.
 *  - Nothing is guessed silently: a leaver with no last working day is left out of the history and listed;
 *    a start date taken from "record created" (no join date typed) is counted and listed.
 */
export const FORMER_STATUSES = ["resigned", "terminated", "blacklisted"] as const;
export const isFormerStatus = (status: string | null | undefined) => (FORMER_STATUSES as readonly string[]).includes(status ?? "");

export type HeadcountPerson = {
  code: string;
  name: string | null;
  status: string | null;
  /** YYYY-MM-DD the person started. */
  startKey: string;
  /** true when no join date is stored and the record's creation day was used instead. */
  startIsGuess: boolean;
  /** YYYY-MM-DD last working day — leavers only. Kept for callers that know a single exit. */
  leftKey: string | null;
  /**
   * Batch 63 (re-audit F07): every exit that really took effect (YYYY-MM-DD, any order) and every return.
   * With these the history is built from dated employment spells — someone who left in June and came back in
   * December still shows as leaving in June. Without them the single start / leftKey pair is used.
   */
  exits?: string[];
  returns?: string[];
};
/** One uninterrupted stretch of employment. `end` is the last working day; null = still employed. */
export type Spell = { start: string; end: string | null; returnIsGuess?: boolean };
const nextDay = (day: string) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

/** The person's employment spells, oldest first, plus what had to be assumed. */
export function spellsOf(p: HeadcountPerson): { spells: Spell[]; unknownLeft: boolean; returnIsGuess: boolean } {
  const former = isFormerStatus(p.status);
  const exits = Array.from(new Set([...(p.exits ?? []), ...(former && p.leftKey ? [p.leftKey] : [])])).sort();
  const returns = Array.from(new Set(p.returns ?? [])).sort();
  if (former && exits.length === 0) return { spells: [], unknownLeft: true, returnIsGuess: false };
  const spells: Spell[] = [];
  let start = p.startKey;
  let returnIsGuess = false;
  exits.forEach((exit, index) => {
    const end = exit < start ? start : exit; // a last day before the start day: in and out the same day
    spells.push({ start, end });
    const isLast = index === exits.length - 1;
    if (isLast && former) return;
    // They came back: on the recorded return day after this exit, else (nothing recorded) the day after it.
    const upper = exits[index + 1];
    const back = returns.find(r => r > end && (!upper || r <= upper));
    if (!back) returnIsGuess = true;
    start = back ?? nextDay(end);
    if (isLast) spells.push({ start, end: null, returnIsGuess: !back });
  });
  if (exits.length === 0) spells.push({ start, end: null });
  return { spells, unknownLeft: false, returnIsGuess };
}

export type HeadcountMonth = { month: string; start: number; joined: number; left: number; end: number; net: number };

const pad = (n: number) => String(n).padStart(2, "0");
/** Last calendar day of a YYYY-MM month, as YYYY-MM-DD. */
export function monthEndKey(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}
/** The `count` months ending with the month of `todayKey`, oldest first. */
export function lastMonths(todayKey: string, count: number): string[] {
  const [y, m] = todayKey.slice(0, 7).split("-").map(Number) as [number, number];
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (count - 1 - i), 1));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
  });
}

export function headcountSeries(people: HeadcountPerson[], opts: { todayKey: string; months: number }) {
  const built = people.map(p => ({ p, ...spellsOf(p) }));
  const unknownLeft = built.filter(b => b.unknownLeft).map(b => b.p);
  const guessedStart = built.filter(b => !b.unknownLeft && b.p.startIsGuess).map(b => b.p);
  const guessedReturn = built.filter(b => b.returnIsGuess).map(b => b.p);
  const usable = built.flatMap(b => b.spells);
  const onBooks = (day: string) => usable.filter(s => s.start <= day && !(s.end !== null && s.end <= day)).length;
  const months: HeadcountMonth[] = lastMonths(opts.todayKey, opts.months).map(month => {
    const first = `${month}-01`;
    const endDay = monthEndKey(month) < opts.todayKey ? monthEndKey(month) : opts.todayKey;
    const inMonth = (day: string | null) => day !== null && day >= first && day <= endDay;
    const joined = usable.filter(s => inMonth(s.start)).length; // first starts and returns
    const left = usable.filter(s => inMonth(s.end)).length;
    const end = onBooks(endDay);
    return { month, start: end - joined + left, joined, left, end, net: joined - left };
  });
  /** People whose first day is still ahead: planned, not working. */
  const plannedStarters = built.filter(b => !b.unknownLeft && !isFormerStatus(b.p.status) && b.spells.length > 0 && b.spells[b.spells.length - 1]!.start > opts.todayKey).map(b => b.p);
  return { months, unknownLeft, guessedStart, guessedReturn, plannedStarters };
}
