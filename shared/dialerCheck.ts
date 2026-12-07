/**
 * Batch 63 (owner request 7 Dec 2026) — "the plan says 20 should be working, the dialer shows 19: who is missing?"
 * The team lead pastes whatever the dialer shows for logged-in agents; the Hub picks out the dialer numbers
 * (CRDTS), compares them with who is scheduled today, and names the difference. Nothing is saved.
 */
export type DialerPerson = {
  traineeCode: string; fullName: string | null; alias: string | null; crdts: string | null;
  teamLeader: string | null; shiftHours: string | null;
  /** Scheduled to work on the checked day (not an off day). */
  scheduled: boolean;
  /** Approved leave covers the checked day. */
  onLeave: boolean;
  /** Left the company (their number may still be logged in by mistake). */
  former: boolean;
};

/** Every run of 3–10 digits in the pasted text, once each. */
export function dialerNumbersIn(text: string): string[] {
  return Array.from(new Set(String(text ?? "").match(/\d{3,10}/g) ?? []));
}

export function dialerCheck(people: DialerPerson[], pasted: string) {
  const numbers = dialerNumbersIn(pasted);
  const seen = new Set(numbers);
  const withNumber = people.filter(p => p.crdts);
  const holders = new Map<string, DialerPerson[]>();
  for (const p of withNumber) holders.set(p.crdts!, [...(holders.get(p.crdts!) ?? []), p]);
  const current = people.filter(p => !p.former);
  const loggedIn = (p: DialerPerson) => !!p.crdts && seen.has(p.crdts);
  // Someone with no dialer number cannot be checked: they are listed apart, never called missing.
  const expected = current.filter(p => p.scheduled && !p.onLeave && !!p.crdts);
  const view = (p: DialerPerson) => ({ traineeCode: p.traineeCode, fullName: p.fullName, alias: p.alias, crdts: p.crdts, teamLeader: p.teamLeader, shiftHours: p.shiftHours });
  const byName = (a: DialerPerson, b: DialerPerson) => String(a.fullName ?? "").localeCompare(String(b.fullName ?? ""));
  // A pasted number that is a current employee's dialer number is "matched"; the lengths of real dialer numbers
  // tell which unmatched numbers are worth showing (the rest are extensions, session ids, times …).
  const realLengths = new Set(withNumber.map(p => p.crdts!.length));
  const matched = new Set(current.filter(loggedIn).map(p => p.crdts!));
  const formerLoggedIn = people.filter(p => p.former && loggedIn(p) && !matched.has(p.crdts!));
  const formerNumbers = new Set(formerLoggedIn.map(p => p.crdts!));
  return {
    numbersRead: numbers.length,
    expected: expected.length,
    present: expected.filter(loggedIn).sort(byName).map(view),
    /** Scheduled today, not on leave, and NOT on the dialer. */
    missing: expected.filter(p => !loggedIn(p)).sort(byName).map(view),
    /** Scheduled today but they have no dialer number in the Hub, so they cannot be checked. */
    noNumber: current.filter(p => p.scheduled && !p.onLeave && !p.crdts).sort(byName).map(view),
    /** On the dialer although today is their day off, or they are on approved leave. */
    unexpected: current.filter(p => loggedIn(p) && (!p.scheduled || p.onLeave)).sort(byName).map(p => ({ ...view(p), why: p.onLeave ? "on approved leave today" : "day off today" })),
    /** On approved leave and not on the dialer — accounted for. */
    onLeave: current.filter(p => p.scheduled && p.onLeave && !loggedIn(p)).sort(byName).map(view),
    /** A number that belongs to someone who has left is logged in. */
    formerLoggedIn: formerLoggedIn.sort(byName).map(view),
    /** Numbers that look like dialer numbers but belong to nobody in the Hub. */
    unknownNumbers: numbers.filter(n => realLengths.has(n.length) && !matched.has(n) && !formerNumbers.has(n) && !holders.has(n)),
    /** The same number on two current employees: the check cannot tell them apart. */
    sharedNumbers: Array.from(holders.entries()).filter(([, list]) => list.filter(p => !p.former).length > 1).map(([crdts, list]) => ({ crdts, people: list.filter(p => !p.former).map(p => p.fullName ?? p.traineeCode) })),
  };
}
