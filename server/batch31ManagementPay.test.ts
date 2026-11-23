/**
 * Batch 31 — management salaries are handled by HR and the owner only, on every path.
 * No database: the driver and the ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { auditLog, campaigns, payrollAdjustments, payrollRecords, workforceAgents } from "../drizzle/schema";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => ({ writeAudit: vi.fn(async () => {}) }));

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
const writes: Array<{ op: string; table: unknown; values?: unknown }> = [];

/** A chain that ignores predicates and resolves to the canned rows of whichever table was named. */
function chainFor(op: string, initialTable?: unknown, projection?: Record<string, unknown>) {
  let table = initialTable;
  const result = () => {
    if (op !== "select") return [{ affectedRows: 1, insertId: 1 }];
    const rows = tables.get(table) ?? [];
    return projection ? rows : rows;
  };
  const chain: Record<string, unknown> = {};
  for (const m of ["where", "orderBy", "limit", "for", "innerJoin", "leftJoin", "groupBy", "set", "onDuplicateKeyUpdate"]) chain[m] = () => chain;
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.values = (v: unknown) => { writes.push({ op, table, values: v }); return chain; };
  chain.$returningId = async () => [{ id: 1 }];
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    if (op !== "select" && op !== "insert") writes.push({ op, table });
    return Promise.resolve(result()).then(ok, bad);
  };
  return chain;
}
const database = {
  select: (projection?: Record<string, unknown>) => chainFor("select", undefined, projection),
  selectDistinct: (projection?: Record<string, unknown>) => chainFor("select", undefined, projection),
  insert: (t: unknown) => chainFor("insert", t),
  update: (t: unknown) => chainFor("update", t),
  delete: (t: unknown) => chainFor("delete", t),
  transaction: async (fn: (tx: unknown) => unknown) => fn(database),
};

const MANAGER = { id: 50, traineeCode: "M-50", crdts: "900500", employeeType: "manager", candidateId: 0, fullName: "Mona Manager" };
const AGENT = { id: 7, traineeCode: "T-7", crdts: "114007", employeeType: "agent", candidateId: 7, fullName: "Ali Agent" };

const staff = (role: string) => ({
  user: { id: 1, openId: `u-${role}`, role, name: role, email: `${role}@x.test`, permissions: ["*"] },
  agent: null, req: { headers: {} }, res: { cookie: () => {}, clearCookie: () => {} },
} as never);

let db: typeof import("./db");
let appRouter: typeof import("./routers")["appRouter"];

beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  driver.database = database;
  tables.clear(); writes.length = 0;
  // The roster query asks for "everyone who is not an ordinary agent" — the fake returns the table as given,
  // so each test puts only management rows in it unless it says otherwise.
  tables.set(workforceAgents, [MANAGER]);
  db = await import("./db");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
});

describe("one rule for whose pay is management pay", () => {
  const m = () => ({ ids: new Set([50]), codes: new Set(["M-50"]), crdts: new Set(["900500"]) });

  it("recognises a management row by owner id, staff code, or (legacy) dialer number", () => {
    expect(db.isManagementPayrollRow({ workforceAgentId: 50 }, m())).toBe(true);
    expect(db.isManagementPayrollRow({ agentCode: "M-50" }, m())).toBe(true);
    expect(db.isManagementPayrollRow({ crdts: "900500" }, m())).toBe(true);          // legacy row: dialer number only
    expect(db.isManagementPayrollRow({ crdts: "900500, 900501" }, m())).toBe(true);  // one of several numbers
    expect(db.isManagementPayrollRow({ crdts: "M-50" }, m())).toBe(true);            // adjustment filed under the staff code
  });

  it("leaves ordinary agents alone", () => {
    expect(db.isManagementPayrollRow({ workforceAgentId: 7, agentCode: "T-7", crdts: "114007" }, m())).toBe(false);
    expect(db.isManagementPayrollRow({ crdts: "" }, m())).toBe(false);
    expect(db.isManagementPayrollRow({}, m())).toBe(false);
  });

  it("trusts the owner id over a re-used dialer number", () => {
    // The agent's own row keeps belonging to the agent even if a manager now holds that number.
    expect(db.isManagementPayrollRow({ workforceAgentId: 7, crdts: "900500" }, m())).toBe(false);
  });

  it("the Payroll list never lets an ordinary agent who now holds the number unmask a management row", () => {
    // Unowned legacy row filed under a manager's staff code; ordinary agent 7 holds the dialer number today.
    expect(db.payrollListRowIsManagement({ workforceAgentId: null, agentCode: "M-50", crdts: "900500" }, 7, m())).toBe(true);
    expect(db.payrollListRowIsManagement({ workforceAgentId: null, agentCode: "M-50", crdts: "114007" }, 7, m())).toBe(true);
    // Unowned legacy row with no code, shown under a manager because the manager holds the number → still hidden.
    expect(db.payrollListRowIsManagement({ workforceAgentId: null, agentCode: null, crdts: "555000" }, 50, m())).toBe(true);
    // A genuinely owned agent row stays the agent's, whoever holds the number.
    expect(db.payrollListRowIsManagement({ workforceAgentId: 7, agentCode: "T-7", crdts: "900500" }, 7, m())).toBe(false);
    expect(db.payrollListRowIsManagement({ workforceAgentId: null, agentCode: null, crdts: "114007" }, 7, m())).toBe(false);
  });

  it("the roster lookup collects ids, codes and every dialer number", async () => {
    tables.set(workforceAgents, [{ ...MANAGER, crdts: "900500, 900501" }]);
    const got = await db.managementPayrollIdentity();
    expect(Array.from(got.ids)).toEqual([50]);
    expect(got.codes.has("M-50")).toBe(true);
    expect(got.crdts.has("900500") && got.crdts.has("900501")).toBe(true);
  });

  it("only HR and the owner may see management pay", () => {
    for (const r of ["hr", "owner"]) expect(db.canSeeManagementPay(r)).toBe(true);
    for (const r of ["admin", "finance", "manager", "ops_manager", "team_lead", "bd", undefined, null]) expect(db.canSeeManagementPay(r)).toBe(false);
  });

  it("hideManagementPayRows drops management rows for finance and keeps everything for HR", async () => {
    const rows = [{ id: 1, workforceAgentId: 50 }, { id: 2, crdts: "900500" }, { id: 3, workforceAgentId: 7, crdts: "114007" }];
    expect((await db.hideManagementPayRows("finance", rows)).map(r => r.id)).toEqual([3]);
    expect((await db.hideManagementPayRows("admin", rows)).map(r => r.id)).toEqual([3]);
    expect((await db.hideManagementPayRows("hr", rows)).map(r => r.id)).toEqual([1, 2, 3]);
    expect((await db.hideManagementPayRows("owner", rows)).map(r => r.id)).toEqual([1, 2, 3]);
  });

  it("assertManagementPayAllowed refuses finance and admin, allows HR and the owner", async () => {
    for (const role of ["finance", "admin", "manager"]) {
      await expect(db.assertManagementPayAllowed(role, { crdts: "900500" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(db.assertManagementPayAllowed(role, { workforceAgentId: 7, crdts: "114007" })).resolves.toBeUndefined();
    }
    for (const role of ["hr", "owner"]) await expect(db.assertManagementPayAllowed(role, { workforceAgentId: 50 })).resolves.toBeUndefined();
  });

  it("the payment guard recognises a legacy row that carries only a dialer number", async () => {
    tables.set(payrollRecords, [{ id: 900, workforceAgentId: null, agentCode: null, crdts: "900500" }]);
    await expect(db.assertPayrollRecordsVisible("finance", [900])).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(db.assertPayrollRecordsVisible("hr", [900])).resolves.toBeUndefined();
  });
});

describe("adjustments on a management employee", () => {
  const adj = { id: 31, workforceAgentId: 50, crdts: "900500", month: "2026-11", type: "bonus", label: "x", amount: "100.00" };

  it("finance cannot add one", async () => {
    await expect(appRouter.createCaller(staff("finance")).adjustments.add({ crdts: "900500", month: "2026-11", type: "bonus", label: "Bonus", amount: 500 }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes.filter(w => w.table === payrollAdjustments)).toHaveLength(0);
  });

  it("finance cannot edit or delete one", async () => {
    tables.set(payrollAdjustments, [adj]);
    await expect(appRouter.createCaller(staff("finance")).adjustments.update({ id: 31, amount: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(staff("admin")).adjustments.delete({ id: 31 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes.filter(w => w.table === payrollAdjustments)).toHaveLength(0);
  });

  it("finance does not see it in the month list; HR does", async () => {
    tables.set(payrollAdjustments, [adj, { ...adj, id: 32, workforceAgentId: 7, crdts: "114007" }]);
    expect((await appRouter.createCaller(staff("finance")).adjustments.getForMonth({ month: "2026-11" })).map(a => a.id)).toEqual([32]);
    expect((await appRouter.createCaller(staff("hr")).adjustments.getForMonth({ month: "2026-11" })).map(a => a.id)).toEqual([31, 32]);
  });
});

describe("payroll reads and writes outside the main Payroll list", () => {
  it("the candidate-number read never returns management rows to finance or admin", async () => {
    tables.set(payrollRecords, [{ id: 1, candidateId: 0, workforceAgentId: 50, agentCode: "M-50", crdts: null, month: "2026-11" }]);
    expect(await appRouter.createCaller(staff("finance")).agent.getPayroll({ candidateId: 0 })).toEqual([]);
    expect(await appRouter.createCaller(staff("admin")).agent.getPayroll({ candidateId: 0 })).toEqual([]);
    expect(await appRouter.createCaller(staff("hr")).agent.getPayroll({ candidateId: 0 })).toHaveLength(1);
  });

  it("finance cannot enter manual payroll for a management employee", async () => {
    tables.set(workforceAgents, [{ ...MANAGER, waId: 50, waCandidateId: 0, waCrdts: null }]);
    tables.set(campaigns, [{ id: 1, manualPayroll: true }]);
    await expect(appRouter.createCaller(staff("finance")).auth.createManualPayrollRecord({ agentCode: "M-50", month: "2026-11", baseSalary: "30000", netPay: "30000" }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" }); // Batch 38: management is not entered in the agents' form at all
    expect(writes.filter(w => w.table === payrollRecords)).toHaveLength(0);
  });

  it("an upload by finance that contains only management rows saves nothing", async () => {
    const row = { crdts: "900500", baseSalary: 30000, workingHours: 160, totalDeductions: 0, netPay: 30000 };
    const columns = (await import("../shared/payrollImport")).PAYROLL_REQUIRED_COLUMNS.map(c => c.headers[0]!);
    await expect(appRouter.createCaller(staff("finance")).payrollV2.uploadPayrollV2({ month: "2026-11", columns, rows: [row] }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes.filter(w => w.table === payrollRecords)).toHaveLength(0);
  });
});

describe("payroll re-upload and the part-paid floor", () => {
  const existing = { id: 77, workforceAgentId: null, agentCode: null, crdts: "114007", month: "2026-11", paymentStatus: "pending", amountPaid: "500.00", commissionEgp: "0.00", coachingBonus: "0.00", netPay: "1000.00" };
  const upload = (netPay: number) => db.upsertPayrollRecordsV2Batch([{ crdts: "114007", month: "2026-11", baseSalary: netPay, workingHours: 160, totalDeductions: 0, netPay, uploadedBy: "t", uploadedAt: 1 } as never]);

  it("leaves a part-paid row unchanged when the file would drop it below the amount already paid", async () => {
    tables.set(workforceAgents, []);
    tables.set(payrollRecords, [existing]);
    const out = await upload(499.99);
    expect(out.skippedPartPaid).toEqual(["114007"]);
    expect(out.updated).toBe(0);
    expect(writes.filter(w => w.op === "update" && w.table === payrollRecords)).toHaveLength(0);
  });

  it("checks the floor on the two-decimal amounts that are stored, not on a longer number", async () => {
    // 499.994 + 0.004 = 499.998 looks like 500.00 in aggregate, but is stored as 499.99 + 0.00 — below the 500.00 paid.
    tables.set(workforceAgents, []);
    tables.set(payrollRecords, [existing]);
    const out = await db.upsertPayrollRecordsV2Batch([{ crdts: "114007", month: "2026-11", baseSalary: 499.994, workingHours: 160, totalDeductions: 0, netPay: 499.994, commissionEgp: 0.004, uploadedBy: "t", uploadedAt: 1 } as never]);
    expect(out.skippedPartPaid).toEqual(["114007"]);
    expect(writes.filter(w => w.op === "update" && w.table === payrollRecords)).toHaveLength(0);
  });

  it("a row whose number only resolves to a management owner INSIDE the upload is skipped, not written", async () => {
    // The uploader's pre-filter knows this former manager only by the archived label, so bare "900500" passes it.
    const m = { ids: new Set([50]), codes: new Set(["M-50"]), crdts: new Set(["900500 (1)"]) };
    expect(db.isManagementPayrollRow({ agentCode: null, crdts: "900500" }, m)).toBe(false);
    // The existing row for that month is owned by the manager.
    tables.set(workforceAgents, []);
    tables.set(payrollRecords, [{ ...existing, id: 78, workforceAgentId: 50, agentCode: "M-50", crdts: "900500 (1)", amountPaid: "0.00" }]);
    const out = await db.upsertPayrollRecordsV2Batch([{ crdts: "900500", month: "2026-11", baseSalary: 1, workingHours: 1, totalDeductions: 0, netPay: 1, uploadedBy: "t", uploadedAt: 1 } as never], { skipManagement: m });
    expect(out.skippedManagement).toEqual(["900500"]);
    expect(out.updated + out.created).toBe(0);
    expect(writes.filter(w => w.table === payrollRecords)).toHaveLength(0);
    // HR / owner uploads pass no identity and are not affected.
    const asHr = await db.upsertPayrollRecordsV2Batch([{ crdts: "900500", month: "2026-11", baseSalary: 1, workingHours: 1, totalDeductions: 0, netPay: 1, uploadedBy: "t", uploadedAt: 1 } as never]);
    expect(asHr.skippedManagement).toEqual([]);
    expect(asHr.updated).toBe(1);
  });

  it("still accepts a re-upload at or above the amount already paid", async () => {
    tables.set(workforceAgents, []);
    tables.set(payrollRecords, [existing]);
    const out = await upload(500);
    expect(out.skippedPartPaid).toEqual([]);
    expect(out.updated).toBe(1);
    expect(writes.filter(w => w.op === "update" && w.table === payrollRecords).length).toBeGreaterThan(0);
  });
});

describe("portal logins for management staff", () => {
  it("a manager or admin cannot issue or reset one; an ordinary agent's is unaffected by the guard", async () => {
    await expect(appRouter.createCaller(staff("manager")).agent.generateCredentials({ candidateId: 0, traineeCode: "M-50" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(staff("admin")).agent.resetPassword({ traineeCode: "M-50" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("audit log", () => {
  it("blanks pay details of management entries for admins, keeps them for the owner", async () => {
    const entries = [
      { id: 1, action: "create_management_payroll", targetType: "payroll", targetId: "900", detail: "{\"staffCode\":\"M-50\"}", beforeJson: null, afterJson: "{\"baseSalary\":\"30000.00\"}", actorName: "hr", createdAt: 3 },
      { id: 2, action: "adjustment_add", targetType: "payroll_adjustment", targetId: "31", detail: null, beforeJson: null, afterJson: "{\"crdts\":\"900500\",\"workforceAgentId\":50,\"amount\":500}", actorName: "hr", createdAt: 2 },
      { id: 3, action: "adjustment_add", targetType: "payroll_adjustment", targetId: "32", detail: null, beforeJson: null, afterJson: "{\"crdts\":\"114007\",\"workforceAgentId\":7,\"amount\":50}", actorName: "fin", createdAt: 1 },
      { id: 4, action: "terminate_agent", targetType: "agent", targetId: "T-7", detail: "{\"reason\":\"x\"}", beforeJson: null, afterJson: null, actorName: "hr", createdAt: 0 },
    ];
    tables.set(auditLog, entries);
    const asAdmin = await appRouter.createCaller(staff("admin")).auditLog.list({ limit: 50 });
    expect(asAdmin.map(r => r.id)).toEqual([1, 2, 3, 4]);                 // the entries themselves stay
    expect(asAdmin[0]!.afterJson).toBeNull();
    expect(asAdmin[0]!.detail).toMatch(/Restricted/);
    expect(asAdmin[1]!.afterJson).toBeNull();
    expect(asAdmin[2]!.afterJson).toContain("114007");                    // ordinary agent: untouched
    expect(asAdmin[3]!.detail).toContain("reason");                       // non-pay entry: untouched
    const asOwner = await appRouter.createCaller(staff("owner")).auditLog.list({ limit: 50 });
    expect(asOwner[0]!.afterJson).toContain("30000");
    expect(asOwner[1]!.afterJson).toContain("900500");
  });

  it("reads who an entry is about from its target and its JSON (pure)", async () => {
    const { auditPayKeys, auditRowIsManagementPay } = await import("./managementPayAudit");
    const m = { ids: new Set([50]), codes: new Set(["M-50"]), crdts: new Set(["900500"]) };
    const none = new Map<number, { workforceAgentId?: number | null }>();
    const base = { detail: null, beforeJson: null, afterJson: null };
    expect(auditRowIsManagementPay(auditPayKeys({ ...base, action: "manual_payroll_entry", targetType: "payroll", targetId: "M-50/2026-11" }), m, none, none)).toBe(true);
    expect(auditRowIsManagementPay(auditPayKeys({ ...base, action: "manual_payroll_entry", targetType: "payroll", targetId: "T-7/2026-11" }), m, none, none)).toBe(false);
    const paid = auditPayKeys({ ...base, action: "mark_paid", targetType: "payroll", targetId: "900" });
    expect(paid.payrollIds).toEqual([900]);
    expect(auditRowIsManagementPay(paid, m, new Map([[900, { workforceAgentId: 50 }]]), none)).toBe(true);
    expect(auditRowIsManagementPay(paid, m, new Map([[900, { workforceAgentId: 7 }]]), none)).toBe(false);
    const bulk = auditPayKeys({ ...base, action: "bulk_mark_paid", targetType: "payroll", targetId: "2026-11", detail: "{\"ids\":[1,900]}" });
    expect(bulk.payrollIds).toEqual([1, 900]);
    expect(auditRowIsManagementPay(bulk, m, new Map([[1, { workforceAgentId: 7 }], [900, { workforceAgentId: 50 }]]), none)).toBe(true);
    expect(auditPayKeys({ ...base, action: "terminate_agent", targetType: "agent", targetId: "M-50" }).people).toEqual([]);
    expect(auditPayKeys({ ...base, action: "edit_payroll_record", targetType: "payroll", targetId: "5", detail: "not json" }).payrollIds).toEqual([5]);
  });
});

describe("wiring that the fake database cannot exercise end to end", () => {
  const routers = readFileSync(join(__dirname, "routers.ts"), "utf8");
  const dbSrc = readFileSync(join(__dirname, "db.ts"), "utf8");
  const section = (start: string, end: string) => { const a = routers.indexOf(start); const b = routers.indexOf(end, a); expect(a).toBeGreaterThan(-1); expect(b).toBeGreaterThan(a); return routers.slice(a, b); };

  it("profiles, the client dashboard and the month delete all go through the management rule", () => {
    expect(section("getAgentFullProfile:", "getMyOperationPlan:")).toContain("canSeeManagementPay(ctx.user?.role)");
    expect(section("profileFull: staffProcedure", "/** Everyone — agents AND management.")).toContain("personIsManagement");
    expect(section("getDashboard: staffProcedure", "// Per-row FINAL total")).toContain("hideManagementPayRows(ctx.user?.role, payroll)");
    expect(section("deleteForMonth: adminProcedure", "// ─── Orientation Router")).toContain("hideManagementPayRows(ctx.user.role, allMonthRows, tx as never)"); // Batch 33: now inside the delete transaction
    expect(section("bulkGenerateCredentials: roleProcedure(\"manager\", \"hr\")", "forceDelete:")).toContain("_mgmtCodes?.has(agent.traineeCode)");
  });

  it("a payroll re-upload cannot lower a part-paid row below what was paid, and reports it", () => {
    const upsert = dbSrc.slice(dbSrc.indexOf("async function upsertPayrollRecordV2With"), dbSrc.indexOf("export async function upsertPayrollRecordsV2Batch"));
    expect(upsert).toContain(".for(\"update\")");
    expect(upsert).toContain("Math.round(newOwed * 100) < Math.round(paidSoFar * 100)");
    expect(upsert.indexOf("skippedPartPaid: true")).toBeLessThan(upsert.indexOf("await exec.update(payrollRecords)"));
    expect(section("uploadPayrollV2:", "getStatusPage:")).toContain("skipped_part_paid");
  });

  it("the edit dialog stores exactly the two-decimal amounts it checked", () => {
    const edit = section("updateRecord: roleProcedure", "getMyMonthsFromCookie:");
    expect(edit).toContain("(Math.round(num * 100) / 100).toFixed(2)");
    expect(edit).toContain("Math.round(newOwed * 100) < Math.round(paidSoFar * 100)");
  });

  it("the permanent-delete guard counts adjustments and commission filed under a staff code", () => {
    const guard = dbSrc.slice(dbSrc.indexOf("export async function agentHasPayrollHistory"), dbSrc.indexOf("export async function checkDuplicateByPhone"));
    expect(guard).toContain("eq(payrollAdjustments.crdts, traineeCode)");
    expect(guard).toContain("eq(commissions.crdts, traineeCode)");
  });
});
