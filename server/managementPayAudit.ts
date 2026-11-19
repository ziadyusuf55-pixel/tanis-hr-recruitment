/**
 * Batch 31 — management salaries are visible to HR and the owner only (owner decision, 18 Nov 2026).
 * The audit log stores pay amounts in its detail / before / after columns, and admins can read the audit log.
 * This module blanks those columns on entries that concern a management employee's pay, for every role
 * except HR and the owner. The entry itself (who, what action, when) stays visible.
 */
import { inArray } from "drizzle-orm";
import { canSeeManagementPay, getDb, isManagementPayrollRow, managementPayrollIdentity, type ManagementPayrollIdentity } from "./db";

export const RESTRICTED_AUDIT_DETAIL = "Restricted: management pay (HR and owner only)";

type AuditRow = {
  action: string; targetType: string | null; targetId: string | null;
  detail: string | null; beforeJson: string | null; afterJson: string | null;
};
type Person = { workforceAgentId?: number | null; agentCode?: string | null; crdts?: string | null };
export type AuditPayKeys = { always: boolean; payrollIds: number[]; adjustmentIds: number[]; people: Person[] };

const parse = (v: string | null | undefined): unknown => {
  if (!v) return null;
  try { return JSON.parse(v); } catch { return null; }
};
const asRecord = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);
const posInt = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
};
const personOf = (o: Record<string, unknown> | null): Person | null => {
  if (!o) return null;
  const p: Person = {
    workforceAgentId: posInt(o.workforceAgentId),
    agentCode: typeof o.agentCode === "string" ? o.agentCode : typeof o.staffCode === "string" ? o.staffCode : null,
    crdts: typeof o.crdts === "string" ? o.crdts : null,
  };
  return p.workforceAgentId != null || p.agentCode || p.crdts ? p : null;
};

/** What a single audit entry says about whose pay it touches. Pure — no database. */
export function auditPayKeys(row: AuditRow): AuditPayKeys {
  const out: AuditPayKeys = { always: false, payrollIds: [], adjustmentIds: [], people: [] };
  if (row.action === "create_management_payroll") { out.always = true; return out; }
  const type = row.targetType ?? "";
  if (type !== "payroll" && type !== "payroll_adjustment") return out;
  const detail = asRecord(parse(row.detail));
  const before = asRecord(parse(row.beforeJson));
  const after = parse(row.afterJson);
  for (const o of [detail, before, asRecord(after)]) { const p = personOf(o); if (p) out.people.push(p); }
  if (type === "payroll_adjustment") {
    const id = posInt(row.targetId);
    if (id != null) out.adjustmentIds.push(id);
    return out;
  }
  // targetType "payroll": the target is a record id, "CODE/YYYY-MM" (manual entry), or a month (bulk actions).
  const target = String(row.targetId ?? "");
  const id = posInt(target);
  if (id != null) out.payrollIds.push(id);
  else if (target.includes("/")) out.people.push({ agentCode: target.slice(0, target.lastIndexOf("/")) });
  if (Array.isArray(detail?.ids)) for (const v of detail!.ids as unknown[]) { const n = posInt(v); if (n != null) out.payrollIds.push(n); }
  if (Array.isArray(after)) for (const v of after) { const n = posInt(asRecord(v)?.id); if (n != null) out.payrollIds.push(n); }
  return out;
}

/** Pure decision, given the looked-up owners of the referenced payroll rows and adjustments. */
export function auditRowIsManagementPay(keys: AuditPayKeys, m: ManagementPayrollIdentity, payrollById: Map<number, Person>, adjustmentById: Map<number, Person>): boolean {
  if (keys.always) return true;
  if (keys.people.some(p => isManagementPayrollRow(p, m))) return true;
  if (keys.payrollIds.some(id => { const p = payrollById.get(id); return !!p && isManagementPayrollRow(p, m); })) return true;
  return keys.adjustmentIds.some(id => { const p = adjustmentById.get(id); return !!p && isManagementPayrollRow(p, m); });
}

export async function redactManagementPayAudit<T extends AuditRow>(role: string | null | undefined, rows: T[]): Promise<T[]> {
  if (canSeeManagementPay(role) || !rows.length) return rows;
  const keyed = rows.map(r => ({ row: r, keys: auditPayKeys(r) }));
  if (!keyed.some(k => k.keys.always || k.keys.people.length || k.keys.payrollIds.length || k.keys.adjustmentIds.length)) return rows;
  const db = await getDb();
  // Fail closed: if the roster can't be read, pay details are withheld rather than shown.
  const blank = (r: T): T => ({ ...r, detail: RESTRICTED_AUDIT_DETAIL, beforeJson: null, afterJson: null });
  const touchesPay = (k: AuditPayKeys) => k.always || k.people.length > 0 || k.payrollIds.length > 0 || k.adjustmentIds.length > 0;
  if (!db) return keyed.map(k => touchesPay(k.keys) ? blank(k.row) : k.row);
  const m = await managementPayrollIdentity(db);
  const { payrollRecords, payrollAdjustments } = await import("../drizzle/schema");
  const payrollIds = Array.from(new Set(keyed.flatMap(k => k.keys.payrollIds)));
  const adjustmentIds = Array.from(new Set(keyed.flatMap(k => k.keys.adjustmentIds)));
  const payrollById = new Map<number, Person>();
  const adjustmentById = new Map<number, Person>();
  if (payrollIds.length) {
    const found = await db.select({ id: payrollRecords.id, workforceAgentId: payrollRecords.workforceAgentId, agentCode: payrollRecords.agentCode, crdts: payrollRecords.crdts })
      .from(payrollRecords).where(inArray(payrollRecords.id, payrollIds));
    for (const p of found) payrollById.set(p.id, p);
  }
  if (adjustmentIds.length) {
    const found = await db.select({ id: payrollAdjustments.id, workforceAgentId: payrollAdjustments.workforceAgentId, crdts: payrollAdjustments.crdts })
      .from(payrollAdjustments).where(inArray(payrollAdjustments.id, adjustmentIds));
    for (const a of found) adjustmentById.set(a.id, a);
  }
  return keyed.map(k => auditRowIsManagementPay(k.keys, m, payrollById, adjustmentById) ? blank(k.row) : k.row);
}
