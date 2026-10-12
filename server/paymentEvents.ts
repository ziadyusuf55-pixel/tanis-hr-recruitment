/**
 * Payment ledger (Batch 6 item 5). APPEND-ONLY: this module exposes insert and select only —
 * nothing in the application updates or deletes payment_events (batch6.test.ts enforces it).
 *
 * Idempotency: every payment action carries a client-generated key. Inside the caller's
 * transaction (with the payroll row already locked) we look for an existing event with the same
 * (key, payrollRecordId) using a LOCKING read; if one exists the action is a retry and is NOT
 * applied again. The unique index is the last line of defence against a race.
 */
import { and, eq } from "drizzle-orm";
import { paymentEvents } from "../drizzle/schema";
import { currentRequestId } from "./_core/requestContext";

type Exec = { select: (...a: never[]) => unknown; insert: (...a: never[]) => unknown };
export type PaymentEventType = "partial" | "bulk_partial" | "mark_paid" | "bulk_mark_paid" | "pay_remaining" | "unmark_paid";

/** Keys come from the browser (crypto.randomUUID) — accept only a safe, bounded shape. */
export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9:_-]{8,100}$/;

export async function findPaymentEvent(tx: Exec, idempotencyKey: string, payrollRecordId: number) {
  const t = tx as unknown as { select: Function };
  const rows = await (t.select().from(paymentEvents)
    .where(and(eq(paymentEvents.idempotencyKey, idempotencyKey), eq(paymentEvents.payrollRecordId, payrollRecordId)))
    .for("update").limit(1)) as Array<typeof paymentEvents.$inferSelect>;
  return rows[0] ?? null;
}

export async function recordPaymentEvent(tx: Exec, e: {
  payrollRecordId: number; workforceAgentId?: number | null; crdts?: string | null; month?: string | null;
  eventType: PaymentEventType; amount: number; totalPaidAfter: number; owedAtEvent?: number | null;
  idempotencyKey: string; actor?: { openId?: string | null; name?: string | null; email?: string | null } | null;
}) {
  const t = tx as unknown as { insert: Function };
  await t.insert(paymentEvents).values({
    payrollRecordId: e.payrollRecordId,
    workforceAgentId: e.workforceAgentId ?? null,
    crdts: e.crdts ?? null,
    month: e.month ?? null,
    eventType: e.eventType,
    amount: e.amount.toFixed(2),
    totalPaidAfter: e.totalPaidAfter.toFixed(2),
    owedAtEvent: e.owedAtEvent == null ? null : e.owedAtEvent.toFixed(2),
    idempotencyKey: e.idempotencyKey,
    actorOpenId: e.actor?.openId ?? null,
    actorName: e.actor?.name ?? e.actor?.email ?? null,
    requestId: currentRequestId(),
    createdAt: Date.now(),
  });
}

/** Deadlock (MySQL 1213) or TiDB write conflict (9007) — safe to retry the whole transaction. */
export function isRetryableTxError(e: unknown): boolean {
  const err = e as { code?: string; errno?: number; cause?: { code?: string; errno?: number } };
  const codes = [err?.code, err?.cause?.code];
  const nums = [err?.errno, err?.cause?.errno];
  return codes.includes("ER_LOCK_DEADLOCK") || nums.includes(1213) || nums.includes(9007);
}

/** MySQL/TiDB duplicate-key error (the unique (key, record) index fired). */
export function isDuplicateKeyError(e: unknown): boolean {
  const err = e as { code?: string; errno?: number; cause?: { code?: string; errno?: number } };
  return err?.code === "ER_DUP_ENTRY" || err?.errno === 1062 || err?.cause?.code === "ER_DUP_ENTRY" || err?.cause?.errno === 1062;
}

export async function listPaymentEvents(db: Exec, payrollRecordId: number) {
  const t = db as unknown as { select: Function };
  return (await t.select().from(paymentEvents).where(eq(paymentEvents.payrollRecordId, payrollRecordId)).orderBy(paymentEvents.id)) as Array<typeof paymentEvents.$inferSelect>;
}
