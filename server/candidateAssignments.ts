import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { MySql2Database } from "drizzle-orm/mysql2";
import { activityLog, candidates, campaigns, clients, clientPositions } from "../drizzle/schema";

type AssignmentDatabase = MySql2Database<Record<string, unknown>>;

export const candidateAssignmentFields = {
  targetClientId: z.number().int().positive().nullable().optional(),
  targetCampaignId: z.number().int().positive().nullable().optional(),
  targetPositionId: z.number().int().positive().nullable().optional(),
};

export const bulkAssignClientInput = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(500),
  ...candidateAssignmentFields,
  targetClientId: z.number().int().positive().nullable(),
});
export type BulkAssignClientInput = z.infer<typeof bulkAssignClientInput>;
export type CandidateAssignmentPatch = {
  targetClientId?: number | null;
  targetCampaignId?: number | null;
  targetPositionId?: number | null;
};
export type CandidateAssignment = {
  targetClientId: number | null;
  targetCampaignId: number | null;
  targetPositionId: number | null;
};
export const EMPTY_CANDIDATE_ASSIGNMENT: CandidateAssignment = {
  targetClientId: null, targetCampaignId: null, targetPositionId: null,
};

export function hasCandidateAssignmentPatch(patch: CandidateAssignmentPatch): boolean {
  return patch.targetClientId !== undefined || patch.targetCampaignId !== undefined || patch.targetPositionId !== undefined;
}

/** The schema has no separate recruiter role: recruitment writers are HR/manager plus owner/admin. */
export function requireCandidateAssignmentWriteRole(role?: string | null): void {
  if (!["owner", "admin", "hr", "manager"].includes(role ?? "")) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Only HR, managers or administrators may assign candidates to clients." });
  }
}

/** Omitted fields preserve an existing target only while its client stays the same. */
export function resolveCandidateAssignment(
  patch: CandidateAssignmentPatch,
  current: CandidateAssignment = EMPTY_CANDIDATE_ASSIGNMENT,
): CandidateAssignment {
  if (patch.targetClientId === null) return { ...EMPTY_CANDIDATE_ASSIGNMENT };
  const targetClientId = patch.targetClientId ?? current.targetClientId;
  const clientChanged = targetClientId !== current.targetClientId;
  const targetCampaignId = patch.targetCampaignId !== undefined
    ? patch.targetCampaignId : clientChanged ? null : current.targetCampaignId;
  const targetPositionId = patch.targetPositionId !== undefined
    ? patch.targetPositionId : clientChanged ? null : current.targetPositionId;
  if (targetCampaignId !== null && targetPositionId !== null) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a campaign or a managed position, not both." });
  }
  if (targetClientId === null && (targetCampaignId !== null || targetPositionId !== null)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Select a client before choosing a campaign or position." });
  }
  return { targetClientId, targetCampaignId, targetPositionId };
}

export type AssignmentLookup = {
  client: (id: number) => Promise<{ id: number; isActive: boolean; positionBased: boolean } | undefined>;
  campaign: (id: number) => Promise<{ id: number; clientId: number | null; isActive: boolean } | undefined>;
  position: (id: number) => Promise<{ id: number; clientId: number; isActive: boolean } | undefined>;
};

/** Validate explicit selections; untouched historical targets may have since been retired. */
export async function validateCandidateAssignment(
  patch: CandidateAssignmentPatch,
  current: CandidateAssignment,
  lookup: AssignmentLookup,
  validateExisting = false,
): Promise<CandidateAssignment> {
  const next = resolveCandidateAssignment(patch, current);
  if (next.targetClientId === null) return next;
  const clientChanged = next.targetClientId !== current.targetClientId;
  const selectedCampaign = patch.targetCampaignId != null
    && (validateExisting || clientChanged || patch.targetCampaignId !== current.targetCampaignId);
  const selectedPosition = patch.targetPositionId != null
    && (validateExisting || clientChanged || patch.targetPositionId !== current.targetPositionId);
  if (!validateExisting && !clientChanged && !selectedCampaign && !selectedPosition) return next;
  const client = await lookup.client(next.targetClientId);
  if (!client) throw new TRPCError({ code: "NOT_FOUND", message: "Client not found." });
  if (!client.isActive) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose an active client." });
  if (selectedCampaign) {
    if (client.positionBased) throw new TRPCError({ code: "BAD_REQUEST", message: "This client uses managed positions, not campaigns." });
    const campaign = await lookup.campaign(next.targetCampaignId!);
    if (!campaign) throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found." });
    if (!campaign.isActive || campaign.clientId !== client.id) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Choose an active campaign belonging to the selected client." });
    }
  }
  if (selectedPosition) {
    if (!client.positionBased) throw new TRPCError({ code: "BAD_REQUEST", message: "This client uses campaigns, not managed positions." });
    const position = await lookup.position(next.targetPositionId!);
    if (!position) throw new TRPCError({ code: "NOT_FOUND", message: "Managed position not found." });
    if (!position.isActive || position.clientId !== client.id) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Choose an active managed position belonging to the selected client." });
    }
  }
  return next;
}

export function requireAllCandidateIds(ids: number[], rows: Array<{ id: number }>): number[] {
  const uniqueIds = Array.from(new Set(ids)).sort((a, b) => a - b);
  const found = new Set(rows.map(row => row.id));
  if (uniqueIds.some(id => !found.has(id))) {
    throw new TRPCError({ code: "NOT_FOUND", message: "One or more selected candidates no longer exist. Refresh the pipeline and try again." });
  }
  return uniqueIds;
}

/** Called inside a candidate write transaction; locks choices against concurrent retirement/reassignment. */
export function candidateAssignmentLookup(db: Pick<AssignmentDatabase, "select">): AssignmentLookup {
  const cachedClients = new Map<number, ReturnType<AssignmentLookup["client"]>>();
  const cachedCampaigns = new Map<number, ReturnType<AssignmentLookup["campaign"]>>();
  const cachedPositions = new Map<number, ReturnType<AssignmentLookup["position"]>>();
  return {
    client: (id) => {
      if (!cachedClients.has(id)) cachedClients.set(id, (async () => {
        const [row] = await db.select({ id: clients.id, isActive: clients.isActive, positionBased: clients.positionBased })
          .from(clients).where(eq(clients.id, id)).for("update").limit(1);
        return row;
      })());
      return cachedClients.get(id)!;
    },
    campaign: (id) => {
      if (!cachedCampaigns.has(id)) cachedCampaigns.set(id, (async () => {
        const [row] = await db.select({ id: campaigns.id, clientId: campaigns.clientId })
          .from(campaigns).where(eq(campaigns.id, id)).for("update").limit(1);
        // Campaigns have no retirement flag in the existing schema. Existing rows are active;
        // their parent client's active state is validated separately.
        return row ? { ...row, isActive: true } : undefined;
      })());
      return cachedCampaigns.get(id)!;
    },
    position: (id) => {
      if (!cachedPositions.has(id)) cachedPositions.set(id, (async () => {
        const [row] = await db.select({ id: clientPositions.id, clientId: clientPositions.clientId, isActive: clientPositions.isActive })
          .from(clientPositions).where(eq(clientPositions.id, id)).for("update").limit(1);
        return row;
      })());
      return cachedPositions.get(id)!;
    },
  };
}

/** Small picker payload; deliberately does not load workforce rows or calculate headcounts. */
export async function candidateAssignmentOptions(db: Pick<AssignmentDatabase, "select">) {
  const [clientRows, campaignRows, positionRows] = await Promise.all([
    db.select({ id: clients.id, name: clients.name, shortCode: clients.shortCode, colorHex: clients.colorHex,
      isActive: clients.isActive, positionBased: clients.positionBased })
      .from(clients).where(eq(clients.isActive, true)).orderBy(asc(clients.name)),
    db.select({ id: campaigns.id, name: campaigns.name, clientId: campaigns.clientId })
      .from(campaigns).innerJoin(clients, eq(campaigns.clientId, clients.id))
      .where(and(eq(clients.isActive, true), eq(clients.positionBased, false))).orderBy(asc(campaigns.name)),
    db.select({ id: clientPositions.id, name: clientPositions.name, clientId: clientPositions.clientId, isActive: clientPositions.isActive })
      .from(clientPositions).innerJoin(clients, eq(clientPositions.clientId, clients.id))
      .where(and(eq(clientPositions.isActive, true), eq(clients.isActive, true), eq(clients.positionBased, true)))
      .orderBy(asc(clientPositions.sortOrder), asc(clientPositions.name)),
  ]);
  return { clients: clientRows, campaigns: campaignRows.map(row => ({ ...row, isActive: true })), positions: positionRows };
}

export async function bulkAssignCandidates(
  db: Pick<AssignmentDatabase, "transaction">,
  input: BulkAssignClientInput,
  performedBy?: string,
): Promise<{ updated: number }> {
  // Validate here as well as at the RPC boundary, before opening a transaction.
  const parsed = bulkAssignClientInput.parse(input);
  const ids = Array.from(new Set(parsed.ids)).sort((a, b) => a - b);
  return db.transaction(async (tx) => {
    const rows = await tx.select({ id: candidates.id, targetClientId: candidates.targetClientId,
      targetCampaignId: candidates.targetCampaignId, targetPositionId: candidates.targetPositionId })
      .from(candidates).where(inArray(candidates.id, ids)).orderBy(asc(candidates.id)).for("update");
    requireAllCandidateIds(ids, rows);
    const lookup = candidateAssignmentLookup(tx);
    const assignments: Array<{ row: typeof rows[number]; next: CandidateAssignment }> = [];
    // Finish ALL validation before the first update or activity insert.
    for (const row of rows) {
      const resolved = resolveCandidateAssignment(parsed, row);
      const next = await validateCandidateAssignment(resolved, row, lookup, true);
      assignments.push({ row, next });
    }
    const updatedAt = new Date(); // candidates and activity_log use timestamp columns
    // Group identical targets into bounded bulk UPDATEs; same-client omissions preserve each row's target.
    const groups = new Map<string, { next: CandidateAssignment; ids: number[] }>();
    for (const { row, next } of assignments) {
      const key = JSON.stringify(next);
      const group = groups.get(key) ?? { next, ids: [] };
      group.ids.push(row.id);
      groups.set(key, group);
    }
    for (const group of Array.from(groups.values())) {
      await tx.update(candidates).set({ ...group.next, updatedAt }).where(inArray(candidates.id, group.ids));
    }
    await tx.insert(activityLog).values(assignments.map(({ row, next }) => ({
      candidateId: row.id,
      action: "candidate_updated", // compatible with installations retaining the legacy action enum
      detail: JSON.stringify({ before: { targetClientId: row.targetClientId,
        targetCampaignId: row.targetCampaignId, targetPositionId: row.targetPositionId }, after: next }),
      performedBy: performedBy ?? null,
      createdAt: updatedAt,
    })));
    return { updated: ids.length };
  });
}
