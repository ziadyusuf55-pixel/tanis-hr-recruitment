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
  /** YYYY-MM-DD last working day — leavers only. */
  leftKey: string | null;
};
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
  const unknownLeft = people.filter(p => isFormerStatus(p.status) && !p.leftKey);
  const guessedStart = people.filter(p => p.startIsGuess && !(isFormerStatus(p.status) && !p.leftKey));
  // A leaver whose last day is before their start day is a data mistake: counted as a same-day join and leave.
  const usable = people
    .filter(p => !(isFormerStatus(p.status) && !p.leftKey))
    .map(p => ({ start: p.startKey, left: isFormerStatus(p.status) ? (p.leftKey! < p.startKey ? p.startKey : p.leftKey!) : null }));
  const onBooks = (day: string) => usable.filter(p => p.start <= day && !(p.left !== null && p.left <= day)).length;
  const months: HeadcountMonth[] = lastMonths(opts.todayKey, opts.months).map(month => {
    const first = `${month}-01`;
    const endDay = monthEndKey(month) < opts.todayKey ? monthEndKey(month) : opts.todayKey;
    const inMonth = (day: string | null) => day !== null && day >= first && day <= endDay;
    const joined = usable.filter(p => inMonth(p.start)).length;
    const left = usable.filter(p => inMonth(p.left)).length;
    const end = onBooks(endDay);
    return { month, start: end - joined + left, joined, left, end, net: joined - left };
  });
  return { months, unknownLeft, guessedStart };
}
