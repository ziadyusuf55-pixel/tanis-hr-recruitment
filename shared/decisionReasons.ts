/**
 * Batch 47 (owner decision 25 Nov 2026) — rejecting or blacklisting someone needs a REASON from a fixed list and
 * written NOTES. Both are required everywhere, and the server refuses a rejection or blacklist without them.
 * A fixed list makes the reasons countable later (how many no-shows, how many for English level…).
 */
export const REJECT_REASONS = [
  { code: "english_level", label: "English level" },
  { code: "communication", label: "Communication skills" },
  { code: "failed_assessment", label: "Failed assessment / voice note" },
  { code: "no_show", label: "No-show" },
  { code: "not_reachable", label: "Could not be reached" },
  { code: "attitude", label: "Attitude / professionalism" },
  { code: "schedule", label: "Schedule or shift not suitable" },
  { code: "salary", label: "Salary expectations" },
  { code: "location", label: "Location / commute" },
  { code: "withdrew", label: "Candidate withdrew" },
  { code: "other", label: "Other (explain in notes)" },
] as const;

export const BLACKLIST_REASONS = [
  { code: "misconduct", label: "Misconduct" },
  { code: "fraud", label: "Fraud or dishonesty" },
  { code: "abandonment", label: "Job abandonment / repeated no-show" },
  { code: "attendance", label: "Severe attendance problems" },
  { code: "harassment", label: "Harassment or abuse" },
  { code: "policy", label: "Policy violation" },
  { code: "data_security", label: "Data or security breach" },
  { code: "other", label: "Other (explain in notes)" },
] as const;

export type DecisionKind = "rejected" | "blacklisted";
export const MIN_DECISION_NOTES = 5;

export function decisionReasons(kind: DecisionKind) {
  return kind === "blacklisted" ? BLACKLIST_REASONS : REJECT_REASONS;
}
export function decisionReasonLabel(kind: DecisionKind, code: string | null | undefined): string | null {
  return decisionReasons(kind).find(r => r.code === code)?.label ?? null;
}
/** Why a decision cannot be saved yet, or null when it is complete. */
export function decisionProblem(kind: DecisionKind, code: string | null | undefined, notes: string | null | undefined): string | null {
  const what = kind === "blacklisted" ? "blacklisting" : "rejection";
  if (!decisionReasonLabel(kind, code)) return `Choose a reason for the ${what}.`;
  if ((notes ?? "").trim().length < MIN_DECISION_NOTES) return `Write notes explaining the ${what} (at least ${MIN_DECISION_NOTES} characters).`;
  return null;
}
/** The text saved to the person's record and timeline. */
export function decisionText(kind: DecisionKind, code: string, notes: string): string {
  return `${decisionReasonLabel(kind, code) ?? code} — ${notes.trim()}`;
}
