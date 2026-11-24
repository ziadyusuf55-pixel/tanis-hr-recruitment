import { TRPCError } from "@trpc/server";

export type TeamAssignment = { id: number; campaignId: number | null; clientId: number | null; isActive: boolean };

/**
 * Batch 41 (owner decision 24 Nov 2026): a team belongs to a CLIENT, not to one campaign. Tanis, HTG and MEM each
 * cover the whole client, and a team may hold agents from any of that client's campaigns. So the only rule is that
 * the agent's campaign and the team are under the same client.
 */
export function teamFitsClient(team: Pick<TeamAssignment, "clientId"> | undefined, clientId: number | null | undefined): boolean {
  return !!team && clientId != null && team.clientId === clientId;
}

export function assertTeamAssignment(team: TeamAssignment | undefined, _campaignId: number | null | undefined, clientId: number | null | undefined) {
  if (!team) throw new TRPCError({ code: "NOT_FOUND", message: "Team not found" });
  if (!team.isActive) throw new TRPCError({ code: "BAD_REQUEST", message: "Team is inactive" });
  if (!teamFitsClient(team, clientId)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Agent and team must belong to the same client" });
  }
}

/** An omitted team is kept (the caller drops it if the agent moved to another client); explicit null unassigns. */
export function nextTeamId(previous: { campaignId: number | null; teamId: number | null }, change: { campaignId?: number; teamId?: number | null }) {
  if (change.teamId !== undefined) return change.teamId;
  return previous.teamId;
}

/** The campaigns a team works on: unique positive ids, in the order given. */
export function cleanCampaignIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const out: number[] = [];
  for (const v of value) { const n = Number(v); if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n); }
  return out;
}

export function assertTeamCanBeDeleted(referenceCount: number) {
  if (referenceCount > 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Team has ${referenceCount} linked agent(s). Unassign all agents before deletion.` });
}
