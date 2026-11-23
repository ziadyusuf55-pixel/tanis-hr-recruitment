/**
 * Batch 34 — audit of 23 Nov 2026, payroll rules decided by the owner the same day:
 *   A03 net pay must match its parts · A05 "deducted" on an advance is a TAG only (never touches payroll) ·
 *   A11 trainer salaries are removed from the app (the table and its rows are kept).
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentAdvances, payrollAdjustments, payrollRecords, workforceAgents } from "../drizzle/schema";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
const audit = vi.hoisted(() => ({ writeAudit: vi.fn(async (..._a: unknown[]) => true) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => audit);

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
const writes: Array<{ op: string; table: unknown; values?: Row }> = [];

function chainFor(op: string, initialTable?: unknown) {
  let table = initialTable;
  let payload: Row | undefined;
  const chain: Record<string, unknown> = {};
  for (const m of ["where", "orderBy", "limit", "for", "innerJoin", "leftJoin", "groupBy", "onDuplicateKeyUpdate"]) chain[m] = () => chain;
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.set = (v: Row) => { payload = v; return chain; };
  chain.values = (v: Row) => { payload = v; return chain; };
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    if (op === "select") return Promise.resolve(tables.get(table) ?? []).then(ok, bad);
    writes.push({ op, table, values: payload });
    return Promise.resolve([{ affectedRows: 1, insertId: 77 }]).then(ok, bad);
  };
  return chain;
}
const database = {
  select: () => chainFor("select"),
  insert: (t: unknown) => chainFor("insert", t),
  update: (t: unknown) => chainFor("update", t),
  delete: (t: unknown) => chainFor("delete", t),
  transaction: async (fn: (tx: unknown) => unknown) => fn(database),
};
const staff = (role: string) => ({
  user: { id: 1, openId: `u-${role}`, role, name: role, email: `${role}@x.test`, permissions: ["*"] },
  agent: null, req: { headers: {} }, res: { cookie: () => {}, clearCookie: () => {} },
} as never);

let db: typeof import("./db");
let appRouter: typeof import("./routers")["appRouter"];
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  driver.database = database;
  tables.clear(); writes.length = 0; audit.writeAudit.mockClear();
  db = await import("./db");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
});

describe("A03 — net pay is never taken on trust", () => {
  const stored = (over: Row = {}) => ({
    id: 5, month: "2026-11", crdts: "114005", agentCode: null, workforceAgentId: null, paymentStatus: "pending", amountPaid: "0.00", paidAt: null, recordUpdatedAt: null,
    baseSalary: "1000.00", ot1x5Pay: "0.00", ot2xPay: "0.00", ot3xPay: "0.00", coachingBonus: "0.00", totalDeductions: "0.00", commissionEgp: "0.00", netPay: "1000.00", ...over,
  });
  const edit = async (data: Record<string, string>, row: Row = stored()) => {
    tables.set(payrollRecords, [row]);
    tables.set(workforceAgents, []);
    await appRouter.createCaller(staff("hr")).payrollV2.updateRecord({ id: 5, data });
    return writes.find(w => w.op === "update" && w.table === payrollRecords)?.values ?? null;
  };

  it("refuses a typed net that doesn't match the parts (base 1,000 → net 1)", async () => {
    await expect(edit({ baseSalary: "1000", netPay: "1" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("doesn't match") });
    expect(writes.filter(w => w.table === payrollRecords)).toHaveLength(0);
  });

  it("refuses a changed part sent with the old, now wrong, net", async () => {
    await expect(edit({ baseSalary: "1200", netPay: "1000" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(edit({ totalDeductions: "100", netPay: "1000" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("accepts a changed part with the matching net, and calculates the net when it is left out", async () => {
    expect((await edit({ baseSalary: "1200", netPay: "1200" }))!.netPay).toBe("1200.00");
    writes.length = 0;
    expect((await edit({ baseSalary: "1200", ot1x5Pay: "50", totalDeductions: "25.5" }))!.netPay).toBe("1224.50");
    writes.length = 0;
    expect((await edit({ baseSalary: "1200", netPay: "" }))!.netPay).toBe("1200.00");
  });

  it("leaves an uploaded net alone when nothing that feeds it changed (editing commission only)", async () => {
    const uploaded = stored({ netPay: "950.00" }); // the payroll file's own net, not equal to the formula
    const saved = await edit({ commissionEgp: "300", netPay: "950.00", baseSalary: "1000.00" }, uploaded);
    expect(saved!.netPay).toBe("950.00");
    expect(saved!.commissionEgp).toBe("300.00");
    writes.length = 0;
    const withoutNet = await edit({ commissionEgp: "300" }, uploaded);
    expect(withoutNet).not.toHaveProperty("netPay");
  });

  it("on a row whose stored net is off, a new typed net must still match the formula", async () => {
    await expect(edit({ netPay: "900" }, stored({ netPay: "950.00" }))).rejects.toMatchObject({ code: "BAD_REQUEST" });
    writes.length = 0;
    expect((await edit({ netPay: "1000" }, stored({ netPay: "950.00" })))!.netPay).toBe("1000.00");
  });
});

describe("A05 — 'deducted' on an advance is a tag only", () => {
  const advance = (over: Row = {}) => ({ id: 3, status: "pending", amountEgp: "500.00", traineeCode: "T-7", workforceAgentId: 7, issuedDate: "2026-11-02", ...over });
  const person = (over: Row = {}) => ({ id: 7, traineeCode: "T-7", crdts: "", fullName: "Ali Agent", ...over });
  const payRow = (over: Row = {}) => ({ id: 60, month: "2026-11", workforceAgentId: 7, agentCode: "T-7", crdts: null, paymentStatus: "pending", amountPaid: "0.00", netPay: "3000.00", commissionEgp: "0.00", coachingBonus: "0.00", ...over });
  const setup = (rows: Row[], adv: Row = advance(), who: Row[] = [person()]) => {
    tables.set(agentAdvances, [adv]); tables.set(workforceAgents, who); tables.set(payrollRecords, rows); tables.set(payrollAdjustments, []);
  };
  // The fake roster returns the same row for "who is this" and "who is management", so ordinary cases run as HR.
  const tag = (role = "hr") => db.deductAdvance(3, "2026-11", "tester", role);
  const onlyTheTag = () => {
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ op: "update", table: agentAdvances });
    expect(writes[0]!.values).toMatchObject({ status: "deducted", deductCycle: "2026-11" });
  };

  it("tags the advance and writes nothing to payroll: no deduction, no change to the payroll row", async () => {
    setup([payRow()]);
    await tag();
    onlyTheTag();
    expect(writes.some(w => w.table === payrollAdjustments || w.table === payrollRecords)).toBe(false);
  });

  it("needs no payroll row: works before the month is uploaded, after it is paid, and when the advance is larger than the pay", async () => {
    for (const rows of [[], [payRow({ paymentStatus: "paid", amountPaid: "3000.00" })], [payRow({ netPay: "100.00" })]]) {
      writes.length = 0;
      setup(rows);
      await tag();
      onlyTheTag();
    }
  });

  it("an advance that is not pending cannot be tagged again", async () => {
    setup([payRow()], advance({ status: "deducted" }));
    await expect(tag()).rejects.toMatchObject({ code: "CONFLICT" });
    setup([payRow()], advance({ status: "cancelled" }));
    await expect(tag()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toHaveLength(0);
  });

  it("a management employee's advance is tagged by HR or the owner only", async () => {
    setup([payRow()]);
    await expect(tag("finance")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toHaveLength(0);
    await tag("owner");
    onlyTheTag();
  });

  it("still tags an advance whose employee record can no longer be found", async () => {
    setup([], advance({ workforceAgentId: null }), []);
    await tag("finance");
    onlyTheTag();
  });

  it("through the API: tagged, audited, and no payroll write", async () => {
    setup([payRow()]);
    await appRouter.createCaller(staff("hr")).advances.deduct({ id: 3, deductCycle: "2026-11" });
    onlyTheTag();
    expect(audit.writeAudit.mock.calls.some(c => JSON.stringify(c).includes("advance_deduct"))).toBe(true);
  });

  it("the code that tags an advance never mentions payroll adjustments", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("./db.ts", import.meta.url), "utf8");
    const fn = src.slice(src.indexOf("export async function deductAdvance"), src.indexOf("export async function cancelAdvance"));
    expect(fn.length).toBeGreaterThan(200);
    expect(fn).not.toMatch(/payrollAdjustments|payrollRecords|recomputePaymentStatus/);
  });
});

describe("A11 — trainer salaries are removed", () => {
  it("the server no longer offers any trainer-salary call", () => {
    const names = Object.keys((appRouter as unknown as { _def: { procedures: Record<string, unknown> } })._def.procedures);
    expect(names.length).toBeGreaterThan(300);
    expect(names.filter(n => n.startsWith("trainerSalaries."))).toEqual([]);
  });

  it("no screen calls it or shows it", async () => {
    const fs = await import("node:fs");
    for (const f of ["../client/src/pages/Payroll.tsx", "../client/src/pages/MyProfile.tsx"]) {
      expect(fs.readFileSync(new URL(f, import.meta.url), "utf8")).not.toMatch(/trainerSalaries|Trainee Salaries|MySalarySection/);
    }
  });

  it("the table itself is kept, so nothing stored is lost", async () => {
    const schema = await import("../drizzle/schema");
    expect(schema.trainerSalaries).toBeDefined();
  });
});
