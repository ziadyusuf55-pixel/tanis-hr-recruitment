import { TRPCError } from "@trpc/server";
import { and, eq, isNull } from "drizzle-orm";
import { agentSeparations, auditLog, workforceAgents, type User } from "../drizzle/schema";
import { currentRequestId } from "./_core/requestContext";
import { getDb } from "./db";

export type WithdrawalActor = Pick<User, "name" | "openId" | "role">;
export type WithdrawPendingResignationInput = {
  traineeCode: string;
  separationId: number;
  reason?: string;
};

const REHIRE_GUIDANCE = "Use the existing rehire safeguards; withdrawal does not reactivate former agents.";

/** MySQL TEXT is byte-limited. Never truncate the snapshot or silently lose history. */
function durableJson(value: unknown): string {
  const json = JSON.stringify(value, (_key, item) => typeof item === "bigint" ? String(item) : item);
  if (typeof json !== "string" || Buffer.byteLength(json, "utf8") > 65_535) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "The complete withdrawal audit cannot fit in the durable audit schema; nothing was withdrawn.",
    });
  }
  return json;
}

/** Unknown result shapes are failures, never assumed successful mutations. */
function affectedRows(result: unknown): number {
  const header = Array.isArray(result) ? result[0] : result;
  if (!header || typeof header !== "object") return 0;
  const counts = header as { affectedRows?: unknown; rowsAffected?: unknown };
  const count = counts.affectedRows ?? counts.rowsAffected;
  return typeof count === "number" ? count : 0;
}

/**
 * Withdraw one unapplied resignation request, not a terminal separation.
 * Authorization belongs to the calling roleProcedure. This helper never updates
 * workforce/candidate/payroll rows, revocation stamps, credentials or other separations.
 * The exact before-image and cancellation reason must commit with the deletion.
 */
export async function withdrawPendingResignation(
  input: WithdrawPendingResignationInput,
  actor: WithdrawalActor,
): Promise<{ success: true; traineeCode: string; separationId: number }> {
  if (typeof input.traineeCode !== "string" || !input.traineeCode.trim() || input.traineeCode.length > 100
    || !Number.isSafeInteger(input.separationId) || input.separationId <= 0
    || (input.reason !== undefined && typeof input.reason !== "string")) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "A valid company code and exact separation ID are required." });
  }
  // Do not permit a silently truncated actor identity in the immutable audit.
  if (!actor || !actor.openId || actor.openId.length > 255 || !actor.role || actor.role.length > 40
    || (actor.name != null && actor.name.length > 255)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "A complete auditable staff actor is required." });
  }
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

  return db.transaction(async tx => {
    // Lock the same row processDueSeparations claims first. A stale due-reader
    // must lose its appliedAt-NULL claim if this transaction deletes the row.
    const [separation] = await tx.select().from(agentSeparations)
      .where(eq(agentSeparations.id, input.separationId)).for("update").limit(1);
    if (!separation || separation.agentCode !== input.traineeCode) {
      throw new TRPCError({ code: "NOT_FOUND", message: "The identified separation was not found for this agent." });
    }
    if (separation.type !== "resignation_request") {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Only a pending resignation request can be withdrawn." });
    }
    if (separation.appliedAt !== null) {
      throw new TRPCError({ code: "CONFLICT", message: `This resignation has already been applied. ${REHIRE_GUIDANCE}` });
    }

    const [agent] = await tx.select({ traineeCode: workforceAgents.traineeCode, agentStatus: workforceAgents.agentStatus })
      .from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).for("update").limit(1);
    if (!agent || agent.traineeCode !== input.traineeCode) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
    }
    if (!["active", "inactive", "frozen"].includes(agent.agentStatus)) {
      throw new TRPCError({ code: "CONFLICT", message: `This agent is already separated or has an unsupported status. ${REHIRE_GUIDANCE}` });
    }

    const beforeJson = durableJson(separation);
    const afterJson = durableJson({
      separationId: separation.id, agentCode: separation.agentCode, withdrawn: true, reason: input.reason ?? null,
    });
    const detail = durableJson({ separationId: separation.id, reason: input.reason ?? null });
    const deletion = await tx.delete(agentSeparations).where(and(
      eq(agentSeparations.id, input.separationId),
      eq(agentSeparations.agentCode, input.traineeCode),
      eq(agentSeparations.type, "resignation_request"),
      isNull(agentSeparations.appliedAt),
    ));
    if (affectedRows(deletion) !== 1) {
      throw new TRPCError({ code: "CONFLICT", message: "The pending resignation changed or was already withdrawn; nothing was withdrawn." });
    }

    // This is deliberately NOT writeAudit: its best-effort error handling would
    // allow cancellation history to disappear. Any insert failure rolls back.
    const audit = await tx.insert(auditLog).values({
      actorName: actor.name ?? "system",
      actorOpenId: actor.openId,
      actorRole: actor.role,
      action: "withdraw_resignation",
      targetType: "agent",
      targetId: input.traineeCode,
      detail,
      requestId: currentRequestId(),
      beforeJson,
      afterJson,
      createdAt: Date.now(),
    });
    if (affectedRows(audit) !== 1) {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The durable withdrawal audit was not written; nothing was withdrawn." });
    }
    return { success: true, traineeCode: input.traineeCode, separationId: input.separationId };
  });
}
