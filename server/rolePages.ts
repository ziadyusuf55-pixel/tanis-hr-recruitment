/**
 * Batch 37 (Settings audit S04) — carrying a change of a role's default pages over to the people who already hold
 * that role. Role defaults used to be copied once, at assignment, so a page added later (Warnings, Time Tracking)
 * never reached anyone who already had the role.
 *
 * Only the DIFFERENCE is applied: pages newly ticked for the role are added to each person, pages unticked for the
 * role are removed. Anything the owner gave one person on top of their role is left exactly as it is.
 */
export type PageChange = { added: string[]; removed: string[] };

export function changedPages(before: readonly string[], after: readonly string[]): PageChange {
  const b = new Set(before), a = new Set(after);
  // A role that was on full access has no page list to compare with: nothing is "removed", everything listed is kept.
  if (b.has("*")) return { added: Array.from(a).filter(p => p !== "*"), removed: [] };
  return { added: Array.from(a).filter(p => !b.has(p) && p !== "*"), removed: Array.from(b).filter(p => !a.has(p)) };
}

/** The person's new page list, or null when they must be left alone (full access, locked out, or no change).
 *  Never empties a list: someone whose only pages were removed keeps My Profile instead of being locked out. */
export function applyPageChange(current: unknown, change: PageChange): string[] | null {
  if (!Array.isArray(current)) return null;
  const list = current.filter((p): p is string => typeof p === "string");
  if (list.includes("*")) return null;
  const removed = new Set(change.removed);
  const next = list.filter(p => !removed.has(p));
  for (const p of change.added) if (!next.includes(p)) next.push(p);
  if (next.length === 0) next.push("/my-profile");
  const same = next.length === list.length && next.every((p, i) => p === list[i]);
  return same ? null : next;
}
