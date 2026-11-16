import { TRPCError } from "@trpc/server";

export type TeamAssignment = { id: number; campaignId: number | null; clientId: number | null; isActive: boolean };

export function assertTeamAssignment(team: TeamAssignment | undefined, campaignId: number | null | undefined, clientId: number | null | undefined) {
  if (!team) throw new TRPCError({ code: "NOT_FOUND", message: "Team not found" });
  if (!team.isActive) throw new TRPCError({ code: "BAD_REQUEST", message: "Team is inactive" });
  if (!campaignId || team.campaignId !== campaignId || team.clientId !== clientId) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Agent and team must belong to the same campaign and client" });
  }
}

/** An omitted team is retained only when its campaign is unchanged; explicit null unassigns. */
export function nextTeamId(previous: { campaignId: number | null; teamId: number | null }, change: { campaignId?: number; teamId?: number | null }) {
  if (change.teamId !== undefined) return change.teamId;
  return change.campaignId !== undefined && change.campaignId !== previous.campaignId ? null : previous.teamId;
}

export function assertTeamCanBeDeleted(referenceCount: number) {
  if (referenceCount > 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Team has ${referenceCount} linked agent(s). Unassign all agents before deletion.` });
}
