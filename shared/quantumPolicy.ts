/**
 * Batch 59 (owner decision 2 Dec 2026) — the Quantum conduct policy, exactly as the two lists sent to the team:
 *  1. the DEDUCTION list: what happens the first, second, third and fourth time a violation occurs;
 *  2. the COMPENSATION list: how much of the conduct half of the KPI each occurrence costs.
 *
 * Owner rules that go with it:
 *  - Quantum employees only.
 *  - The count ("first time", "second time" …) starts again every calendar month.
 *  - The monthly KPI is 10,000: 5,000 follows this list, 5,000 follows actual work performance. A percentage in the
 *    compensation list is a percentage of the 5,000 conduct half.
 *  - NOTHING here is applied automatically. The Hub suggests; a person confirms; payroll is typed by hand.
 */
export const POLICY_CLIENT_NAME = "Quantum";
export const isPolicyClient = (clientName: string | null | undefined) => /quantum/i.test(clientName ?? "");

export const KPI_TOTAL_EGP = 10000;
export const KPI_CONDUCT_EGP = 5000;
export const KPI_PERFORMANCE_EGP = KPI_TOTAL_EGP - KPI_CONDUCT_EGP;
export const DESK_RULE = "Everyone is at their desk 15 minutes before working hours start.";

export const JUDGMENT = "Manager judgment";
/** A step in a list: text / percent, "Manager judgment", or null where the list shows "-". */
type ActionStep = string | null;
type KpiStep = number | typeof JUDGMENT | null;
export type Violation = { code: string; label: string; actions: [ActionStep, ActionStep, ActionStep, ActionStep]; kpi: [KpiStep, KpiStep, KpiStep, KpiStep] | null };

const LADDER: [ActionStep, ActionStep, ActionStep, ActionStep] = ["Warning", "Half day", "1 day + final warning", "Termination"];
export const VIOLATIONS: Violation[] = [
  { code: "exceeding_break", label: "Exceeding break", actions: LADDER, kpi: [25, 25, 25, 25] },
  { code: "lateness", label: "Lateness", actions: LADDER, kpi: [50, 50, null, null] },
  { code: "attitude", label: "Attitude / Behavior", actions: ["Warning", JUDGMENT, null, null], kpi: [JUDGMENT, null, null, null] },
  { code: "not_following_instructions", label: "Not following instructions", actions: ["Half day", "1 day + final warning", null, null], kpi: [25, 25, 50, null] },
  { code: "no_show_no_call", label: "No show, no call", actions: ["1 day + final warning", "3 days + termination", null, null], kpi: [100, null, null, null] },
  { code: "abusing_system", label: "Abusing system", actions: LADDER, kpi: [25, 25, 25, 25] },
  { code: "abusing_aux", label: "Abusing AUX", actions: LADDER, kpi: [25, 25, 25, 25] },
  { code: "call_task_avoidance", label: "Call / task avoidance", actions: ["1 day + final warning", "3 days + termination", null, null], kpi: [50, 50, null, null] },
  { code: "side_talks", label: "Side talks", actions: ["Warning", JUDGMENT, null, null], kpi: null },
  { code: "skipping_level", label: "Skipping level", actions: ["Warning", JUDGMENT, null, null], kpi: null },
  { code: "speaking_arabic", label: "Speaking Arabic", actions: ["Warning", JUDGMENT, null, null], kpi: null },
  { code: "logout_without_permission", label: "Logout without permission", actions: ["1 day + final warning", "2 days + termination", null, null], kpi: [100, null, null, null] },
];
export const VIOLATION_CODES = VIOLATIONS.map(v => v.code) as [string, ...string[]];
export const violationByCode = (code: string | null | undefined) => VIOLATIONS.find(v => v.code === code) ?? null;
export const ordinal = (n: number) => (n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`);

export type WarningKind = "verbal" | "written" | "final" | "investigation" | "deduction";
/** The Hub's warning type that best fits a step of the list. A suggestion only — the person can change it. */
export function warningKindFor(action: string | null): WarningKind {
  const a = (action ?? "").toLowerCase();
  if (a.includes("termination") || a.includes("final warning")) return "final";
  if (a.includes("day")) return "deduction";
  return "written";
}

export type PolicySuggestion = {
  occurrence: number;
  /** What the deduction list says for this occurrence; null when the list has no entry ("-" or past the 4th time). */
  action: string | null;
  /** Percent of the 5,000 conduct KPI; null when the list has no entry or leaves it to the manager. */
  kpiPct: number | null;
  warningType: WarningKind;
  /** Things the person must see before confirming. Never empty silently. */
  notes: string[];
};
export function suggestFor(code: string, occurrence: number): PolicySuggestion | null {
  const v = violationByCode(code);
  if (!v || occurrence < 1) return null;
  const i = occurrence - 1;
  const action = i < 4 ? v.actions[i] ?? null : null;
  const kpiStep: KpiStep = v.kpi && i < 4 ? v.kpi[i] ?? null : null;
  const notes: string[] = [];
  if (action === null) notes.push(`The deduction list has no entry for a ${ordinal(occurrence)} "${v.label}" in one month. Decide the action yourself and write it down.`);
  if (action === JUDGMENT) notes.push(`The deduction list leaves a ${ordinal(occurrence)} "${v.label}" to the manager's judgment. Write the action you decided.`);
  if (action && /termination/i.test(action)) notes.push(`The list says "${action}". The Hub does not end anyone's employment by itself — start the exit from Operations if you go ahead.`);
  if (v.kpi === null) notes.push(`"${v.label}" is not in the compensation list, so no KPI deduction is suggested.`);
  else if (kpiStep === JUDGMENT) notes.push(`The compensation list leaves the KPI deduction for "${v.label}" to the manager's judgment. Type the percentage you decided (0 if none).`);
  else if (kpiStep === null) notes.push(`The compensation list has no KPI entry for a ${ordinal(occurrence)} "${v.label}". Type a percentage only if you decide one applies.`);
  return { occurrence, action, kpiPct: typeof kpiStep === "number" ? kpiStep : null, warningType: warningKindFor(action === JUDGMENT ? null : action), notes };
}

/** One month of confirmed KPI deductions for one person. The conduct half can never go below zero. */
export function conductKpi(percentages: number[]) {
  const raw = percentages.reduce((n, p) => n + Math.max(0, p || 0), 0);
  const pct = Math.min(100, raw);
  const lostEgp = Math.round((KPI_CONDUCT_EGP * pct) / 100);
  return { rawPct: raw, pct, lostEgp, keptEgp: KPI_CONDUCT_EGP - lostEgp };
}
