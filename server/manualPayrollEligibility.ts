/**
 * Batch 38 (owner decision 23 Nov 2026) — who the Payroll "Manual Entry" form is for.
 *
 * Apello agents are paid from the uploaded payroll file. EVERY OTHER agent is entered by hand. It used to depend on
 * a per-campaign switch ("manual payroll enabled"), so an agent in a campaign nobody had switched on could not be
 * paid at all. The switch is still honoured as an extra "yes" (an Apello campaign that was deliberately switched on
 * stays enterable), but it is no longer required.
 *
 * Management (anyone who is not an agent) is NOT entered here — they have their own form, HR and owner only.
 */
import { and, eq } from "drizzle-orm";
import { campaigns, clients, workforceAgents } from "../drizzle/schema";

type Db = NonNullable<Awaited<ReturnType<typeof import("./db")["getDb"]>>>;

/** The client whose agents are paid from the uploaded file. Matched by name, however it is capitalised or spaced. */
export function isFilePaidClient(clientName: string | null | undefined): boolean {
  return /ap+el+o/i.test(String(clientName ?? "").replace(/\s+/g, ""));
}

export type ManualPayrollPerson = {
  id: number; traineeCode: string; fullName: string | null; candidateId: number | null; crdts: string | null;
  employeeType: string | null; isDemo: boolean | null; campaignName: string | null; clientName: string | null; manualPayroll: boolean | null;
};

export function isManualPayrollEligible(p: Pick<ManualPayrollPerson, "employeeType" | "isDemo" | "clientName" | "manualPayroll">): boolean {
  if (p.isDemo) return false;
  if (p.employeeType && p.employeeType !== "agent") return false;
  if (p.manualPayroll) return true;
  return !isFilePaidClient(p.clientName);
}

/** Everyone the form may be filled in for; pass a code to check one person. */
export async function manualPayrollCandidates(db: Db, traineeCode?: string) {
  const base = db.select({
    id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName,
    candidateId: workforceAgents.candidateId, crdts: workforceAgents.crdts,
    employeeType: workforceAgents.employeeType, isDemo: workforceAgents.isDemo,
    campaignName: campaigns.name, clientName: clients.name, manualPayroll: campaigns.manualPayroll,
  }).from(workforceAgents)
    .leftJoin(campaigns, eq(workforceAgents.campaignId, campaigns.id))
    .leftJoin(clients, eq(campaigns.clientId, clients.id));
  const rows = traineeCode
    ? await base.where(and(eq(workforceAgents.traineeCode, traineeCode))).limit(1)
    : await base.orderBy(workforceAgents.fullName);
  return (rows as ManualPayrollPerson[]).filter(isManualPayrollEligible);
}
