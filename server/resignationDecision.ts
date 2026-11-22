import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { agentRequests } from "../drizzle/schema";
import {
  approveResignationRequest,
  createAgentNotification,
  getDb,
  processDueSeparations,
  scheduleResignation,
  type DbExec,
} from "./db";
import { writeAudit } from "./audit";
import { WITHDRAWN_BY_AGENT_REPLY } from "./resignationWithdrawal";

/** Resignation decisions alone share the request-row lock with direct agent withdrawal. */
export async function applyResignationRequestDecision(opts: {
  id: number;
  status: "pending" | "in_progress" | "resolved" | "rejected";
  adminReply?: string | null;
  decidedBy: string;
  actor?: { name?: string | null; openId?: string | null } | null;
}): Promise<void> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

  const committed = await db.transaction(async (tx) => {
    // Never use the router's earlier, unlocked read to decide status or schedule a separation.
    const [req] = await tx.select().from(agentRequests)
      .where(eq(agentRequests.id, opts.id)).for("update").limit(1);
    if (!req) throw new TRPCError({ code: "NOT_FOUND", message: "Request not found" });
    if (req.type !== "resignation") {
      throw new TRPCError({ code: "BAD_REQUEST", message: "This is not a resignation request." });
    }
    const final = opts.status === "resolved" || opts.status === "rejected";
    const alreadyFinal = req.status === "resolved" || req.status === "rejected";
    if (alreadyFinal && opts.status !== req.status) {
      if (req.status === "rejected" && req.adminReply === WITHDRAWN_BY_AGENT_REPLY) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "The agent withdrew this resignation before approval. No separation was scheduled. Refresh the request list.",
        });
      }
      throw new TRPCError({
        code: "CONFLICT",
        message: "This resignation request was already decided. To undo it, manage the separation in Operations — that updates both sides.",
      });
    }

    let effectiveDate: string | null = null;
    let effectiveAt: number | null = null;
    if (opts.status === "resolved" && !alreadyFinal) {
      effectiveDate = (() => {
        try {
          const dates: string[] = req.requestedDates ? JSON.parse(req.requestedDates) : [];
          if (dates.length) return String(dates[dates.length - 1]).slice(0, 10);
        } catch { /* preserve the existing requestedDate/today fallback */ }
        if (req.requestedDate) return new Date(req.requestedDate).toISOString().slice(0, 10);
        return new Date().toISOString().slice(0, 10);
      })();
      const scheduled = await scheduleResignation(
        req.traineeCode,
        effectiveDate,
        `Request Center #${req.id}: ${req.subject}`.slice(0, 500),
        opts.decidedBy,
        tx as unknown as DbExec,
      );
      effectiveAt = scheduled.effectiveAt;
    }

    await tx.update(agentRequests).set({
      status: opts.status,
      ...(opts.adminReply != null ? { adminReply: opts.adminReply } : {}),
      ...(final && opts.decidedBy ? { resolvedBy: opts.decidedBy, resolvedAt: Date.now() } : {}),
    }).where(eq(agentRequests.id, req.id));
    return { req, final, alreadyFinal, effectiveDate, effectiveAt };
  });

  // Immediate due-date processing must see the committed schedule, not run on another connection mid-transaction.
  if (committed.effectiveAt != null && committed.effectiveAt <= Date.now()) await processDueSeparations();
  if (committed.effectiveDate != null) {
    await writeAudit(opts.actor, "resignation_scheduled", "agent", committed.req.traineeCode,
      JSON.stringify({ via: "request_center", agentRequestId: committed.req.id, effectiveDate: committed.effectiveDate }));
  }
  if (committed.final && !committed.alreadyFinal && committed.req.candidateId) {
    try {
      const outcome = opts.status === "resolved" ? "approved" : "rejected";
      await createAgentNotification({
        candidateId: committed.req.candidateId,
        message: `Your resignation request "${committed.req.subject}" was ${outcome}${opts.adminReply ? ` — ${opts.adminReply}` : ""}`.slice(0, 500),
        type: "request_reply",
        relatedId: committed.req.id,
      });
    } catch { /* preserve the existing best-effort notification policy */ }
  }
}

/** The dedicated profile approval path uses the same request lock and its original scheduling rules. */
export async function approveResignationRequestSerialized(opts: {
  agentCode: string;
  requestId: number;
  adminReply?: string;
  adminLastWorkingDay?: string;
  decidedBy: string;
  actor?: { name?: string | null; openId?: string | null } | null;
}): Promise<void> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  const committed = await db.transaction(async (tx) => {
    const [req] = await tx.select().from(agentRequests)
      .where(eq(agentRequests.id, opts.requestId)).for("update").limit(1);
    if (!req) throw new TRPCError({ code: "NOT_FOUND", message: "Request not found" });
    // Preserve the dedicated approval endpoint's existing ownership/type/open guards.
    if (req.traineeCode !== opts.agentCode) throw new TRPCError({ code: "BAD_REQUEST", message: "This request belongs to a different agent." });
    if (req.type !== "resignation") throw new TRPCError({ code: "BAD_REQUEST", message: "This is not a resignation request." });
    if (req.status === "resolved" || req.status === "rejected") {
      if (req.adminReply === WITHDRAWN_BY_AGENT_REPLY) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "The agent withdrew this resignation before approval. No separation was scheduled. Refresh the request list.",
        });
      }
      throw new TRPCError({ code: "CONFLICT", message: `This request was already ${req.status}.` });
    }
    const lastWorkingDay = opts.adminLastWorkingDay
      ?? (req.requestedDate ? new Date(req.requestedDate).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10));
    const reason = req.message ?? "Resignation request approved";
    if (opts.adminLastWorkingDay) {
      await tx.update(agentRequests).set({ adminLastWorkingDay: opts.adminLastWorkingDay }).where(eq(agentRequests.id, req.id));
    }
    const scheduled = await approveResignationRequest(
      opts.agentCode, lastWorkingDay, reason, opts.decidedBy, req.requestedDate ?? Date.now(),
      tx as unknown as DbExec,
    );
    // This path historically writes status/reply only; do not change its other decision fields.
    await tx.update(agentRequests).set({
      status: "resolved",
      adminReply: opts.adminReply ?? "Your resignation has been approved.",
    }).where(eq(agentRequests.id, req.id));
    return { lastWorkingDay, alreadyDue: scheduled?.alreadyDue ?? false };
  });
  if (committed.alreadyDue) await processDueSeparations();
  await writeAudit(opts.actor, "approve_resignation", "agent", opts.agentCode,
    JSON.stringify({ requestId: opts.requestId, lastWorkingDay: committed.lastWorkingDay }));
}
