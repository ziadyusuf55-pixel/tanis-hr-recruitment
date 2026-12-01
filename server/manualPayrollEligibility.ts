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
import { campaigns, clients, manualPayrollTeams, teams, workforceAgents } from "../drizzle/schema";

type Db = NonNullable<Awaited<ReturnType<typeof import("./db")["getDb"]>>>;

/** The client whose agents are paid from the uploaded file. Matched by name, however it is capitalised or spaced. */
export function isFilePaidClient(clientName: string | null | undefined): boolean {
  return /ap+el+o/i.test(String(clientName ?? "").replace(/\s+/g, ""));
}

export type ManualPayrollPerson = {
  id: number; traineeCode: string; fullName: string | null; candidateId: number | null; crdts: string | null;
  employeeType: string | null; isDemo: boolean | null; campaignName: string | null; clientName: string | null; manualPayroll: boolean | null;
  /** Batch 55: the person's team is paid by Manual Entry (set on Payroll → Manual Entry). */
  teamId?: number | null; manualTeam?: boolean;
};

/**
 * Batch 55 (owner request 1 Dec 2026): the ids of the ACTIVE teams that are paid by Manual Entry instead of the
 * uploaded file. A switched-off team counts for nothing (its agents are in the default team again).
 * Empty until the table exists — the feature then reads as "no team switched on", it never breaks payroll.
 */
export async function manualPayrollTeamIds(db: Db): Promise<Set<number>> {
  try {
    const rows = await db.select({ teamId: manualPayrollTeams.teamId, isActive: teams.isActive })
      .from(manualPayrollTeams).innerJoin(teams, eq(teams.id, manualPayrollTeams.teamId));
    if (!Array.isArray(rows)) return new Set(); // a driver that returns no row list = nothing switched on
    return new Set(rows.filter(r => r.isActive).map(r => r.teamId));
  } catch (error) {
    const text = String((error as { cause?: { message?: string } })?.cause?.message ?? "") + " " + String((error as Error)?.message ?? "");
    if (text.includes("manual_payroll_teams") && /doesn't exist|does not exist|no such table|Unknown table/i.test(text)) return new Set();
    throw error;
  }
}

/**
 * Rows of an uploaded file that belong to someone whose team is paid by Manual Entry. The upload leaves them out
 * and lists them — otherwise the same person would get a file row AND a hand-entered row for one month.
 */
export function rowsOfManualTeams<T extends { crdts: string }>(
  rows: T[],
  roster: Array<{ crdts: string | null; teamId: number | null; agentStatus?: string | null }>,
  manualTeams: ReadonlySet<number>,
): { keep: T[]; skipped: T[] } {
  if (!manualTeams.size) return { keep: rows, skipped: [] };
  const left = ["resigned", "terminated", "blacklisted"];
  const split = (v: string | null | undefined) => String(v ?? "").split(",").map(x => x.trim()).filter(Boolean);
  const holderTeam = new Map<string, number | null>();
  // Someone still employed is the holder of a number, not a leaver who once had it.
  const ordered = [...roster].sort((a, b) => Number(left.includes(String(a.agentStatus ?? ""))) - Number(left.includes(String(b.agentStatus ?? ""))));
  for (const a of ordered) for (const id of split(a.crdts)) if (!holderTeam.has(id)) holderTeam.set(id, a.teamId);
  const keep: T[] = [], skipped: T[] = [];
  for (const row of rows) {
    const team = split(row.crdts).map(id => holderTeam.get(id)).find(t => t != null);
    (team != null && manualTeams.has(team) ? skipped : keep).push(row);
  }
  return { keep, skipped };
}

export function isManualPayrollEligible(p: Pick<ManualPayrollPerson, "employeeType" | "isDemo" | "clientName" | "manualPayroll" | "manualTeam">): boolean {
  if (p.isDemo) return false;
  if (p.employeeType && p.employeeType !== "agent") return false;
  if (p.manualPayroll) return true;
  if (p.manualTeam) return true; // Batch 55: their team is paid by hand, whatever the client
  return !isFilePaidClient(p.clientName);
}

/** Everyone the form may be filled in for; pass a code to check one person. */
export async function manualPayrollCandidates(db: Db, traineeCode?: string) {
  const base = db.select({
    id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName,
    candidateId: workforceAgents.candidateId, crdts: workforceAgents.crdts,
    employeeType: workforceAgents.employeeType, isDemo: workforceAgents.isDemo,
    campaignName: campaigns.name, clientName: clients.name, manualPayroll: campaigns.manualPayroll,
    teamId: workforceAgents.teamId,
  }).from(workforceAgents)
    .leftJoin(campaigns, eq(workforceAgents.campaignId, campaigns.id))
    .leftJoin(clients, eq(campaigns.clientId, clients.id));
  const rows = traineeCode
    ? await base.where(and(eq(workforceAgents.traineeCode, traineeCode))).limit(1)
    : await base.orderBy(workforceAgents.fullName);
  const manualTeams = await manualPayrollTeamIds(db);
  return (rows as ManualPayrollPerson[])
    .map(r => ({ ...r, manualTeam: r.teamId != null && manualTeams.has(r.teamId) }))
    .filter(isManualPayrollEligible);
}
