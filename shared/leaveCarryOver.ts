/**
 * Batch 47 (owner decision 25 Nov 2026) — leave carry-over, with HR approval only.
 * Only ANNUAL leave carries. Nothing carries by itself: HR sees each person's unused days and approves a number,
 * never more than the unused days and never more than the leave policy allows.
 */
export type CarryPolicy = { carryOverEnabled?: boolean | null; carryOverMaxDays?: number | null };

/** Annual days left unused in a year. Never negative. */
export function unusedAnnual(balance: { annualTotal?: number | null; annualUsed?: number | null } | null | undefined): number {
  return Math.max(0, Number(balance?.annualTotal ?? 0) - Number(balance?.annualUsed ?? 0));
}

/** The most HR may carry for one person: 0 when the policy has carry-over off; otherwise the unused days, capped by
 *  the policy's maximum (a maximum of 0 means "no cap"). */
export function carryLimit(unused: number, policy: CarryPolicy | null | undefined): number {
  if (!policy?.carryOverEnabled) return 0;
  const cap = Number(policy.carryOverMaxDays ?? 0);
  const days = Math.max(0, Math.floor(unused));
  return cap > 0 ? Math.min(days, cap) : days;
}

/** Why a number cannot be approved, or null when it can. */
export function carryProblem(days: number, unused: number, policy: CarryPolicy | null | undefined): string | null {
  if (!Number.isInteger(days) || days < 0) return "Days to carry must be a whole number, 0 or more.";
  if (days === 0) return null; // 0 = carry nothing (also removes an earlier approval)
  if (!policy?.carryOverEnabled) return "Carry-over is switched off in the leave policy. Turn it on in Leave → Policy first.";
  const limit = carryLimit(unused, policy);
  if (days > limit) return days > unused
    ? `Only ${unused} unused day${unused === 1 ? "" : "s"} can be carried.`
    : `The leave policy allows at most ${limit} day${limit === 1 ? "" : "s"} to be carried.`;
  return null;
}
