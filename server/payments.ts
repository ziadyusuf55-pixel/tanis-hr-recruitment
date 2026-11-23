/**
 * ONE payment path for every payroll payment action (Batch 6 item 5).
 *
 * Runs INSIDE the caller's transaction:
 *   1. lock the payroll row (SELECT … FOR UPDATE);
 *   2. if an event with this idempotency key already exists for the row → it is a RETRY:
 *      return the original outcome and change nothing;
 *   3. compute what is owed on the same connection, apply the action, update the row;
 *   4. append an immutable payment_events row (unique key+record backs step 2 under races).
 */
import { TRPCError } from "@trpc/server";
import { eq, sql } from "drizzle-orm";
import { payrollRecords } from "../drizzle/schema";
import { finalPay } from "@shared/pay";
import { findPaymentEvent, recordPaymentEvent, type PaymentEventType } from "./paymentEvents";

export type PaymentAction =
  | { kind: "partial"; amount: number }
  | { kind: "bulk_partial"; amount: number }
  | { kind: "mark_paid" | "bulk_mark_paid" | "pay_remaining" }
  | { kind: "unmark_paid" };

export type PaymentOutcome = {
  recordId: number;
  replayed: boolean;
  skipped: boolean;
  prevPaid: number;
  totalPaid: number;
  applied: number;
  owed: number;
  fullyPaid: boolean;
  /** Batch 10: why a bulk action left this row alone (single-row actions throw instead). */
  skipReason?: "already_paid" | "nothing_owed" | "overpaid" | "legacy_paid";
};

type Tx = any; // drizzle MySQL transaction

const r2 = (n: number) => Math.round(n * 100) / 100;

export async function applyPayment(tx: Tx, recordId: number, action: PaymentAction, idempotencyKey: string,
  actor: { openId?: string | null; name?: string | null; email?: string | null }): Promise<PaymentOutcome> {
  const [row] = await tx.select({
    amountPaid: payrollRecords.amountPaid, paymentStatus: payrollRecords.paymentStatus,
    crdts: payrollRecords.crdts, month: payrollRecords.month, workforceAgentId: payrollRecords.workforceAgentId,
  }).from(payrollRecords).where(eq(payrollRecords.id, recordId)).for("update").limit(1);
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Record not found" });
  const prevPaid = parseFloat(String(row.amountPaid ?? "0")) || 0;

  // Retry of an action that already happened → report it, apply nothing.
  const existing = await findPaymentEvent(tx, idempotencyKey, recordId);
  if (existing) {
    // A key belongs to ONE action. Re-using it for a different action (or a different single-payment
    // amount) is refused loudly instead of being silently "replayed" — the money would otherwise vanish.
    const sameKind = existing.eventType === action.kind;
    let sameAmount = action.kind !== "partial" || Math.abs(parseFloat(String(existing.amount)) - action.amount) < 0.005;
    // Batch 33 (audit A06): a bulk payment is capped at what was owed, so its ledger amount is not the amount that
    // was asked for. Work out what THIS request would have paid at that moment; if that differs from what was
    // recorded, the instruction changed and must not be reported as a successful replay of the old one.
    if (action.kind === "bulk_partial" && existing.owedAtEvent != null) {
      const appliedThen = parseFloat(String(existing.amount)) || 0;
      const paidBefore = (parseFloat(String(existing.totalPaidAfter)) || 0) - appliedThen;
      const owedThen = parseFloat(String(existing.owedAtEvent)) || 0;
      const wouldApply = Math.max(0, Math.min(paidBefore + action.amount, owedThen) - paidBefore);
      sameAmount = Math.abs(r2(wouldApply) - r2(appliedThen)) < 0.005;
    }
    if (!sameKind || !sameAmount) {
      throw new TRPCError({ code: "CONFLICT", message: "This payment key was already used for a different payment. Refresh the page and try again." });
    }
    const totalPaid = parseFloat(String(existing.totalPaidAfter)) || 0;
    const owed = existing.owedAtEvent == null ? totalPaid : parseFloat(String(existing.owedAtEvent));
    return { recordId, replayed: true, skipped: false, prevPaid: r2(totalPaid - parseFloat(String(existing.amount))), totalPaid, applied: parseFloat(String(existing.amount)), owed, fullyPaid: totalPaid >= owed - 0.005 };
  }

  const { getPayrollRecordWithAdjustments } = await import("./db");
  const full = await getPayrollRecordWithAdjustments(recordId, tx);
  if (!full) throw new TRPCError({ code: "NOT_FOUND", message: "Record not found" });
  const owed = finalPay(full.record, full.adjustments);
  const stillOwed = Math.max(0, owed - prevPaid);

  let totalPaid: number | null;
  switch (action.kind) {
    case "partial":
      if (action.amount > stillOwed + 0.005) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Amount exceeds the remaining balance (EGP ${stillOwed.toFixed(2)}).` });
      }
      totalPaid = prevPaid + action.amount;
      break;
    case "bulk_partial":
      if (row.paymentStatus === "paid") return { recordId, replayed: false, skipped: true, prevPaid, totalPaid: prevPaid, applied: 0, owed, fullyPaid: true };
      totalPaid = Math.min(prevPaid + action.amount, owed);
      if (totalPaid <= prevPaid + 0.005) return { recordId, replayed: false, skipped: true, prevPaid, totalPaid: prevPaid, applied: 0, owed, fullyPaid: prevPaid >= owed - 0.005 };
      break;
    case "mark_paid":
    case "bulk_mark_paid":
    case "pay_remaining": {
      const bulk = action.kind === "bulk_mark_paid";
      const skip = (reason: NonNullable<PaymentOutcome["skipReason"]>, fully: boolean): PaymentOutcome =>
        ({ recordId, replayed: false, skipped: true, prevPaid, totalPaid: prevPaid, applied: 0, owed, fullyPaid: fully, skipReason: reason });
      // Already paid in full → nothing moves, no ledger row (re-clicking "paid" is not a payment).
      if (row.paymentStatus === "paid" && Math.abs(prevPaid - owed) < 0.005) return skip("already_paid", true);
      // Batch 10: a legacy row marked paid with no recorded amount is settled history — never pay it again.
      if (row.paymentStatus === "paid" && prevPaid <= 0) {
        if (bulk) return skip("legacy_paid", true);
        throw new TRPCError({ code: "CONFLICT", message: "This month was marked paid before amounts were recorded. It is treated as settled and can't be paid again." });
      }
      // Batch 10 (FIN-10): nothing (or less than nothing) is owed — paying would record a zero/negative payment.
      if (owed <= 0.005) {
        if (bulk) return skip("nothing_owed", prevPaid >= owed - 0.005);
        throw new TRPCError({ code: "BAD_REQUEST", message: `Nothing to pay: the amount owed is EGP ${owed.toFixed(2)}. Carry any deduction into next month instead.` });
      }
      // Batch 10 (FIN-03): already paid MORE than is now owed — "mark paid" must never lower what was paid.
      if (prevPaid > owed + 0.005) {
        if (bulk) return skip("overpaid", true);
        throw new TRPCError({ code: "CONFLICT", message: `Overpaid by EGP ${(prevPaid - owed).toFixed(2)} (paid ${prevPaid.toFixed(2)}, now owed ${owed.toFixed(2)}). Recover it as a deduction next month — marking paid would erase it.` });
      }
      totalPaid = owed; // "paid" = the FULL amount owed (net + commission + adjustments)
      break;
    }
    case "unmark_paid":
      if (row.paymentStatus !== "paid" && prevPaid === 0) {
        return { recordId, replayed: false, skipped: true, prevPaid, totalPaid: 0, applied: 0, owed, fullyPaid: false };
      }
      totalPaid = null;
      break;
  }
  const after = totalPaid == null ? 0 : r2(totalPaid);
  const fullyPaid = totalPaid != null && after >= owed - 0.005 && after > 0;
  const paidBy = actor.name ?? actor.email ?? "Unknown Admin";
  await tx.update(payrollRecords).set({
    amountPaid: totalPaid == null ? null : after.toFixed(2),
    paidBy: totalPaid == null ? null : paidBy,
    paidAt: totalPaid == null ? null : Date.now(),
    paymentStatus: fullyPaid ? "paid" : "pending",
    recordUpdatedAt: sql`GREATEST(COALESCE(${payrollRecords.recordUpdatedAt}, 0) + 1, ${Date.now()})`,
  } as never).where(eq(payrollRecords.id, recordId));
  await recordPaymentEvent(tx, {
    payrollRecordId: recordId, workforceAgentId: row.workforceAgentId ?? null, crdts: row.crdts, month: row.month,
    eventType: action.kind as PaymentEventType, amount: r2(after - prevPaid), totalPaidAfter: after, owedAtEvent: owed,
    idempotencyKey, actor,
  });
  return { recordId, replayed: false, skipped: false, prevPaid, totalPaid: after, applied: r2(after - prevPaid), owed, fullyPaid };
}
