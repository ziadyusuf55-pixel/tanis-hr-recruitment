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

/**
 * Batch 56 (re-audit N06 / N07) — the ONE rule every leave-balance write keeps, whichever screen it comes from:
 *  - carried OUT of a year (into the next) can never be more than that year's unused annual days;
 *  - a year's annual allowance can never be less than the days carried INTO it.
 * Returns why a balance would break the rule, or null when it is consistent.
 */
export function ledgerProblem(input: { year: number; annualTotal: number; annualUsed: number; carriedOut: number; carriedIn: number }): string | null {
  const unused = Math.max(0, input.annualTotal - input.annualUsed);
  if (input.carriedOut > 0 && unused < input.carriedOut) {
    return `${input.carriedOut} annual day${input.carriedOut === 1 ? " was" : "s were"} already carried from ${input.year} into ${input.year + 1}, and this would leave only ${unused} unused in ${input.year}. Lower the carry-over first (Leave → Carry-over), then try again.`;
  }
  if (input.carriedIn > 0 && input.annualTotal < input.carriedIn) {
    return `The ${input.year} allowance includes ${input.carriedIn} day${input.carriedIn === 1 ? "" : "s"} carried from ${input.year - 1}, so it cannot be less than ${input.carriedIn}. Lower the carry-over first (Leave → Carry-over).`;
  }
  return null;
}
