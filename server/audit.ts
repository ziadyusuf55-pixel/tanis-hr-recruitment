/**
 * Audit log writer (Batch 6 item 14).
 *
 * Records actor, target, request ID and before/after values. A failed write is NOT silent:
 * it is logged as a structured error, counted (auditHealth), and alerted to Slack at most
 * once every 10 minutes. Writes stay non-blocking for the business action itself — the
 * action already happened; losing the trail must be loud, not fatal.
 */
import { currentRequestId } from "./_core/requestContext";
import { safeErrorMessage } from "./_core/safeError";

export type AuditActor = { name?: string | null; openId?: string | null; role?: string | null } | null | undefined;
export type AuditChange = { before?: unknown; after?: unknown };

const MAX_JSON = 60_000;
const health = { failures: 0, lastFailureAt: null as number | null, lastError: null as string | null, lastAlertAt: 0 };

export function auditHealth() {
  return { failures: health.failures, lastFailureAt: health.lastFailureAt, lastError: health.lastError };
}
/** Test hook. */
export function _resetAuditHealth() { health.failures = 0; health.lastFailureAt = null; health.lastError = null; health.lastAlertAt = 0; }

function toJson(v: unknown): string | null {
  if (v === undefined) return null;
  try {
    const s = JSON.stringify(v, (_k, val) => (typeof val === "bigint" ? String(val) : val));
    return s.length > MAX_JSON ? s.slice(0, MAX_JSON) + "…[truncated]" : s;
  } catch { return null; }
}

function reportFailure(action: string, targetId: string, err: unknown) {
  health.failures++;
  health.lastFailureAt = Date.now();
  health.lastError = safeErrorMessage(err); // Batch 33 (A14): never the raw message — it can carry the audited values
  console.error(JSON.stringify({ level: "error", event: "audit_write_failed", action, targetId, requestId: currentRequestId(), error: health.lastError }));
  const hook = process.env.SLACK_MANAGEMENT_WEBHOOK || process.env.SLACK_ADMIN_WEBHOOK;
  if (hook && Date.now() - health.lastAlertAt > 10 * 60_000) {
    health.lastAlertAt = Date.now();
    fetch(hook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: `:rotating_light: Hub audit log write failed (${action}). ${health.failures} failure(s) since start. Check server logs.` }) }).catch(() => {});
  }
}

export async function writeAudit(actor: AuditActor, action: string, targetType: string, targetId: string, detail?: string, change?: AuditChange): Promise<boolean> {
  try {
    const { getDb } = await import("./db");
    const { auditLog } = await import("../drizzle/schema");
    const db = await getDb();
    if (!db) throw new Error("Database unavailable");
    await db.insert(auditLog).values({
      actorName: actor?.name ?? "system",
      actorOpenId: actor?.openId ?? null,
      actorRole: actor?.role ?? null,
      action, targetType, targetId: String(targetId).slice(0, 100),
      detail: detail ?? null,
      requestId: currentRequestId(),
      beforeJson: toJson(change?.before),
      afterJson: toJson(change?.after),
      createdAt: Date.now(),
    } as never);
    return true;
  } catch (e) {
    reportFailure(action, targetId, e);
    return false;
  }
}
