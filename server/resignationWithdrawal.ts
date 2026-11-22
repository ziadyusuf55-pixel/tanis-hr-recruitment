/**
 * Batch 32 — the agent's side of withdrawing a resignation, and keeping the request centre truthful.
 *
 *  - A resignation request nobody has decided yet: the agent withdraws it directly. Nothing was approved,
 *    so nothing else changes.
 *  - A resignation already approved (a last working day is scheduled): the agent cannot undo it alone.
 *    A "Withdraw my resignation" request is filed for HR / the manager, who withdraw it from the profile.
 *  - When staff withdraw a scheduled resignation, the agent's original request stops saying "approved".
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { agentRequests, agentSeparations } from "../drizzle/schema";
import { getDb } from "./db";

export const WITHDRAW_SUBJECT = "Withdraw my resignation";
export const WITHDRAWN_BY_AGENT_REPLY = "Withdrawn by the agent before a decision.";
export type AgentWithdrawOutcome = "withdrawn" | "requested" | "already_requested";

const affected = (result: unknown): number => {
  const header = Array.isArray(result) ? result[0] : result;
  const n = (header as { affectedRows?: unknown } | null)?.affectedRows;
  return typeof n === "number" ? n : 0;
};

export async function agentWithdrawResignation(
  agent: { traineeCode: string; candidateId: number },
  requestId: number,
): Promise<{ outcome: AgentWithdrawOutcome; message: string }> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  return db.transaction(async (tx) => {
    // Share the approval's lock; read the winner's committed status, never a stale snapshot.
    const [req] = await tx.select().from(agentRequests).where(eq(agentRequests.id, requestId)).for("update").limit(1);
    // Someone else's request reads exactly like a missing one.
    if (!req || req.traineeCode !== agent.traineeCode) throw new TRPCError({ code: "NOT_FOUND", message: "Request not found" });
    if (req.type !== "resignation") throw new TRPCError({ code: "BAD_REQUEST", message: "This is not a resignation request." });
    if (req.status === "rejected") throw new TRPCError({ code: "CONFLICT", message: "This resignation request is already closed." });

    if (req.status === "pending" || req.status === "in_progress") {
      // Conditional update: if an approval lands first, this changes nothing and the agent is told so.
      const result = await tx.update(agentRequests)
        .set({ status: "rejected", adminReply: WITHDRAWN_BY_AGENT_REPLY, resolvedBy: "Agent", resolvedAt: Date.now() })
        .where(and(eq(agentRequests.id, requestId), eq(agentRequests.traineeCode, agent.traineeCode), inArray(agentRequests.status, ["pending", "in_progress"])));
      if (affected(result) !== 1) throw new TRPCError({ code: "CONFLICT", message: "This request was just decided. Refresh and try again." });
      return { outcome: "withdrawn", message: "Your resignation request was withdrawn." };
    }

    // Approved: only a resignation that has NOT taken effect yet can still be withdrawn, and only by staff.
    const [pending] = await tx.select({ id: agentSeparations.id, lastWorkingDay: agentSeparations.lastWorkingDay }).from(agentSeparations)
      .where(and(eq(agentSeparations.agentCode, agent.traineeCode), eq(agentSeparations.type, "resignation_request"), isNull(agentSeparations.appliedAt)))
      .orderBy(desc(agentSeparations.id)).limit(1);
    if (!pending) throw new TRPCError({ code: "CONFLICT", message: "There is no scheduled resignation to withdraw." });

    const [open] = await tx.select({ id: agentRequests.id }).from(agentRequests)
      .where(and(eq(agentRequests.traineeCode, agent.traineeCode), eq(agentRequests.subject, WITHDRAW_SUBJECT), inArray(agentRequests.status, ["pending", "in_progress"])))
      .limit(1);
    if (open) return { outcome: "already_requested", message: "Your withdrawal request is already with HR." };

    await tx.insert(agentRequests).values({
      candidateId: agent.candidateId,
      traineeCode: agent.traineeCode,
      type: "other",
      subject: WITHDRAW_SUBJECT,
      message: `I would like to withdraw my resignation and stay${pending.lastWorkingDay ? ` (scheduled last working day: ${pending.lastWorkingDay})` : ""}. Original request #${req.id}.`,
    });
    return { outcome: "requested", message: "Sent to HR. Your resignation stays scheduled until they confirm the withdrawal." };
  });
}

/**
 * After staff withdraw a scheduled resignation: the agent's approved resignation request says so, and any open
 * "Withdraw my resignation" request is closed as done. Best effort — the withdrawal itself is already committed.
 */
export async function reflectResignationWithdrawn(traineeCode: string, byName: string, dateKey: string): Promise<{ updatedRequestIds: number[]; candidateId: number | null }> {
  const out = { updatedRequestIds: [] as number[], candidateId: null as number | null };
  const db = await getDb();
  if (!db) return out;
  const note = `Resignation withdrawn on ${dateKey} by ${byName}. You remain employed.`;
  const [original] = await db.select({ id: agentRequests.id, adminReply: agentRequests.adminReply, candidateId: agentRequests.candidateId }).from(agentRequests)
    .where(and(eq(agentRequests.traineeCode, traineeCode), eq(agentRequests.type, "resignation"), eq(agentRequests.status, "resolved")))
    .orderBy(desc(agentRequests.id)).limit(1);
  if (original && !String(original.adminReply ?? "").includes("Resignation withdrawn on")) {
    await db.update(agentRequests).set({ adminReply: `${original.adminReply ? `${original.adminReply}\n` : ""}${note}`.slice(0, 2000) }).where(eq(agentRequests.id, original.id));
    out.updatedRequestIds.push(original.id);
    out.candidateId = original.candidateId;
  }
  const asks = await db.select({ id: agentRequests.id, candidateId: agentRequests.candidateId }).from(agentRequests)
    .where(and(eq(agentRequests.traineeCode, traineeCode), eq(agentRequests.subject, WITHDRAW_SUBJECT), inArray(agentRequests.status, ["pending", "in_progress"])));
  for (const a of asks) {
    await db.update(agentRequests).set({ status: "resolved", adminReply: note, resolvedBy: byName, resolvedAt: Date.now() }).where(eq(agentRequests.id, a.id));
    out.updatedRequestIds.push(a.id);
    out.candidateId = out.candidateId ?? a.candidateId;
  }
  return out;
}
