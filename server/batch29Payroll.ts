import { TRPCError } from "@trpc/server";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import type { AnyMySqlColumn } from "drizzle-orm/mysql-core";
import {
  payrollAdjustments, payrollRecords, workforceAgents,
  type InsertPayrollRecord, type PayrollAdjustment, type PayrollRecord,
} from "../drizzle/schema";
import { writeAudit } from "./audit";
import { getDb } from "./db";

export type WorkforcePayrollIdentity = { id: number; traineeCode: string };
export type ManagementPayrollInput = {
  staffCode: string;
  month: string;
  baseSalary: number;
  bonuses: number;
  deductions: number;
  netPay?: number;
  notes?: string;
};
export type ManagementPayrollActor = {
  id: number;
  openId: string;
  name: string | null;
  email: string | null;
  role: string;
};

function validOwner(agent: WorkforcePayrollIdentity): boolean {
  return Number.isSafeInteger(agent.id) && agent.id > 0;
}

/** Exact legacy code equality, including case/trailing spaces regardless of MySQL collation. */
function codeOwnership(owner: AnyMySqlColumn, code: AnyMySqlColumn, agent: WorkforcePayrollIdentity) {
  const owned = eq(owner, agent.id);
  if (typeof agent.traineeCode !== "string" || !agent.traineeCode.trim()) return owned;
  return or(owned, and(isNull(owner), sql`BINARY ${code} = ${agent.traineeCode}`));
}

/** Internal fallback ONLY: caller must have resolved a workforce row with blank CRDTS. */
export async function getPayrollMonthsByWorkforceCode(agent: WorkforcePayrollIdentity, opts: { strict?: boolean } = {}): Promise<string[]> {
  if (!validOwner(agent)) return [];
  try {
    const db = await getDb();
    if (!db) return [];
    const rows = await db.selectDistinct({ month: payrollRecords.month })
      .from(payrollRecords)
      .where(codeOwnership(payrollRecords.workforceAgentId, payrollRecords.agentCode, agent))
      .orderBy(desc(payrollRecords.month));
    return rows.map(row => row.month);
  } catch (error) {
    console.warn("[payroll] Workforce-code months unavailable", error);
    if (opts.strict) throw error; // Batch 37 (R19): "could not load" must not look like "no payslips"
    return [];
  }
}

/** Same response shape/newest-id diagnostic as getMyPayrollRecordByCrdts, without CRDTS widening. */
export async function getPayrollRecordByWorkforceCode(
  agent: WorkforcePayrollIdentity,
  month: string,
  opts: { strict?: boolean } = {},
): Promise<(PayrollRecord & { adjustments: PayrollAdjustment[] }) | null> {
  if (!validOwner(agent)) return null;
  try {
    const db = await getDb();
    if (!db) return null;
    const rows = await db.select().from(payrollRecords)
      .where(and(
        codeOwnership(payrollRecords.workforceAgentId, payrollRecords.agentCode, agent),
        eq(payrollRecords.month, month),
      ))
      .orderBy(desc(payrollRecords.id));
    if (rows.length > 1) {
      console.warn(`[payroll] ${rows.length} payroll rows for ${agent.traineeCode} in ${month}: ids ${rows.map(row => row.id).join(",")}`);
    }
    const record = rows[0];
    if (!record) return null;
    // Actual adjustments schema has no agentCode: only an exact staff code in its legacy
    // crdts field can identify an unowned adjustment. Blank CRDTS is NEVER an identity.
    const adjustments = await db.select().from(payrollAdjustments).where(and(
      eq(payrollAdjustments.month, month),
      codeOwnership(payrollAdjustments.workforceAgentId, payrollAdjustments.crdts, agent),
    ));
    return { ...record, adjustments };
  } catch (error) {
    console.warn("[payroll] Workforce-code record unavailable", error);
    if (opts.strict) throw error;
    return null;
  }
}

const MAX_CENTS = 9_999_999_999; // DECIMAL(10,2)
function amountCents(value: number, field: string): number {
  // Validate the number's decimal representation, not a floating-point modulo (e.g. 0.29).
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0
    || !/^\d+(?:\.\d{1,2})?$/.test(String(value))) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `${field} must be a finite nonnegative amount with at most two decimal places.` });
  }
  const cents = Math.round(value * 100);
  if (cents > MAX_CENTS) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `${field} exceeds DECIMAL(10,2).` });
  }
  return cents;
}
function decimal(cents: number): string {
  return (cents / 100).toFixed(2);
}
function duplicateKey(error: unknown): boolean {
  // Drizzle wraps mysql2 errors in a cause. Do not relabel arbitrary failures/message text.
  const seen = new Set<unknown>();
  for (let current = error; current && typeof current === "object" && !seen.has(current);) {
    seen.add(current);
    const details = current as { code?: unknown; errno?: unknown; cause?: unknown };
    if (details.code === "ER_DUP_ENTRY" || details.errno === 1062) return true;
    current = details.cause;
  }
  return false;
}

/** Router still owns permission middleware; preserve the existing HR/owner-only write policy. */
export async function createManagementPayrollEntry(
  input: ManagementPayrollInput,
  actor: ManagementPayrollActor,
): Promise<{ ok: true; id: number }> {
  if (actor.role !== "hr" && actor.role !== "owner") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Only HR and Owner can add management payroll" });
  }
  if (typeof input.staffCode !== "string" || !input.staffCode.trim() || input.staffCode.length > 100) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "An existing staff code of at most 100 characters is required." });
  }
  if (typeof input.month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month) || input.month.startsWith("0000-")) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Month must be a real calendar month in YYYY-MM format." });
  }
  const base = amountCents(input.baseSalary, "baseSalary");
  const bonus = amountCents(input.bonuses, "bonuses");
  const deductions = amountCents(input.deductions, "deductions");
  // Compatibility input is validated, but never used to compute/store/audit net pay.
  if (input.netPay !== undefined) amountCents(input.netPay, "netPay");
  const net = base + bonus - deductions;
  if (net < 0 || net > MAX_CENTS) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Computed net pay must be nonnegative and fit DECIMAL(10,2)." });
  }
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  const conflict = () => new TRPCError({
    code: "CONFLICT",
    message: `Payroll record already exists for ${input.staffCode} in ${input.month}. Edit the existing record instead.`,
  });
  let created: { id: number; values: InsertPayrollRecord };
  try {
    created = await db.transaction(async tx => {
      const [staff] = await tx.select().from(workforceAgents)
        .where(sql`BINARY ${workforceAgents.traineeCode} = ${input.staffCode}`)
        .for("update").limit(1);
      if (!staff) throw new TRPCError({ code: "NOT_FOUND", message: "Management staff record not found." });
      // Batch 38 (owner decision): management = ANYONE who is not an agent, including positions added later.
      if (!staff.employeeType || staff.employeeType === "agent") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Payroll entry requires an existing management employee, not an ordinary agent." });
      }
      const [existing] = await tx.select({ id: payrollRecords.id }).from(payrollRecords)
        .where(and(eq(payrollRecords.month, input.month), or(
          eq(payrollRecords.agentCode, staff.traineeCode),
          eq(payrollRecords.workforceAgentId, staff.id),
        )))
        .limit(1);
      if (existing) throw conflict();
      // CRDTS has a narrower payroll column than the workforce column; never truncate identity.
      if (staff.crdts?.trim() && staff.crdts.length > 100) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Existing staff CRDTS does not fit the payroll identity column." });
      }
      const now = Date.now();
      const values: InsertPayrollRecord = {
        agentCode: staff.traineeCode,
        workforceAgentId: staff.id,
        candidateId: staff.candidateId === 0 ? null : staff.candidateId,
        alias: (staff.alias?.trim() ? staff.alias : staff.fullName).slice(0, 100),
        crdts: staff.crdts?.trim() ? staff.crdts : null,
        month: input.month,
        baseSalary: decimal(base),
        coachingBonus: decimal(bonus),
        totalDeductions: decimal(deductions),
        deductions: decimal(deductions),
        commissionEgp: "0.00",
        commission: "0.00",
        netPay: decimal(net),
        notes: input.notes ?? null,
        uploadedBy: actor.name ?? actor.email ?? actor.openId,
        uploadedAt: now,
        recordUpdatedAt: now,
        paymentStatus: "pending",
        status: "pending",
      };
      const [inserted] = await tx.insert(payrollRecords).values(values).$returningId();
      if (!inserted) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Payroll insert returned no identity." });
      return { id: inserted.id, values };
    });
  } catch (error) {
    if (duplicateKey(error)) throw conflict();
    throw error;
  }
  // Use the established best-effort audit routine AFTER commit, never a pooled call under a row lock.
  await writeAudit(actor, "create_management_payroll", "payroll", String(created.id),
    JSON.stringify({ staffCode: created.values.agentCode, month: created.values.month }),
    { after: { id: created.id, ...created.values } });
  return { ok: true, id: created.id };
}
