/**
 * Batch 36 — "My Payslip" on My Profile (owner decision 23 Nov 2026): a staff login reads its OWN payroll row.
 * The employee is taken from the login alone; nothing in the request can name another person.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { payrollAdjustments, payrollRecords, workforceAgents } from "../drizzle/schema";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => ({ writeAudit: vi.fn(async () => true) }));

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
const writes: unknown[] = [];
function chainFor(op: string, initialTable?: unknown) {
  let table = initialTable;
  const chain: Record<string, unknown> = {};
  for (const m of ["where", "orderBy", "limit", "for", "innerJoin", "leftJoin", "groupBy", "set", "values"]) chain[m] = () => chain;
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    if (op === "select") return Promise.resolve(tables.get(table) ?? []).then(ok, bad);
    writes.push({ op, table });
    return Promise.resolve([{ affectedRows: 1 }]).then(ok, bad);
  };
  return chain;
}
const database = {
  select: () => chainFor("select"), selectDistinct: () => chainFor("select"),
  insert: (t: unknown) => chainFor("insert", t), update: (t: unknown) => chainFor("update", t), delete: (t: unknown) => chainFor("delete", t),
  transaction: async (fn: (tx: unknown) => unknown) => fn(database),
};
const login = (role: string, permissions: unknown = ["*"], openId = "login-1") => ({
  user: { id: 1, openId, role, name: role, email: `${role}@x.test`, permissions },
  agent: null, req: { headers: {} }, res: { cookie: () => {}, clearCookie: () => {} },
} as never);

let appRouter: typeof import("./routers")["appRouter"];
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  driver.database = database;
  tables.clear(); writes.length = 0;
  const db = await import("./db");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
});

const me = (over: Row = {}) => ({ id: 50, openId: "login-1", traineeCode: "M-50", crdts: "", fullName: "Mona Manager", employeeType: "manager", ...over });
const slip = (over: Row = {}) => ({ id: 900, month: "2026-11", workforceAgentId: 50, agentCode: "M-50", crdts: null, baseSalary: "9000.00", netPay: "9000.00", commissionEgp: "0.00", paymentStatus: "pending", amountPaid: "0.00", ...over });

describe("My Payslip — a staff login reads its own payroll row", () => {
  it("a manager paid by staff code sees their months and their payslip with its adjustments", async () => {
    tables.set(workforceAgents, [me()]);
    tables.set(payrollRecords, [slip()]);
    tables.set(payrollAdjustments, [{ id: 1, workforceAgentId: 50, crdts: "M-50", month: "2026-11", type: "bonus", label: "Bonus", amount: "500.00" }]);
    const api = appRouter.createCaller(login("manager"));
    expect(await api.payrollV2.getMyStaffMonths()).toEqual(["2026-11"]);
    const rec = await api.payrollV2.getMyStaffRecord({ month: "2026-11" }) as Row & { adjustments: Row[] };
    expect(rec).toMatchObject({ id: 900, baseSalary: "9000.00" });
    expect(rec.adjustments).toHaveLength(1);
    expect(writes).toHaveLength(0);
  });

  it("works the same for an employee who has a dialer number", async () => {
    tables.set(workforceAgents, [me({ crdts: "114050", employeeType: "team_lead" })]);
    tables.set(payrollRecords, [slip({ crdts: "114050" })]);
    tables.set(payrollAdjustments, []);
    const api = appRouter.createCaller(login("team_lead"));
    expect(await api.payrollV2.getMyStaffMonths()).toEqual(["2026-11"]);
    expect(await api.payrollV2.getMyStaffRecord({ month: "2026-11" })).toMatchObject({ id: 900 });
  });

  it("every staff role may read its own — it does not need the Payroll page or the management-pay right", async () => {
    tables.set(workforceAgents, [me()]); tables.set(payrollRecords, [slip()]); tables.set(payrollAdjustments, []);
    for (const role of ["team_lead", "ops_manager", "manager", "finance", "admin", "hr", "owner"]) {
      expect(await appRouter.createCaller(login(role, ["/my-profile"])).payrollV2.getMyStaffRecord({ month: "2026-11" })).toMatchObject({ id: 900 });
    }
  });

  it("a login with no employee record sees nothing", async () => {
    tables.set(workforceAgents, []); tables.set(payrollRecords, [slip()]);
    const api = appRouter.createCaller(login("admin"));
    expect(await api.payrollV2.getMyStaffMonths()).toEqual([]);
    expect(await api.payrollV2.getMyStaffRecord({ month: "2026-11" })).toBeNull();
  });

  it("a login linked to two employee records sees nobody's pay", async () => {
    tables.set(workforceAgents, [me(), me({ id: 51, traineeCode: "M-51" })]); tables.set(payrollRecords, [slip()]);
    const api = appRouter.createCaller(login("manager"));
    expect(await api.payrollV2.getMyStaffMonths()).toEqual([]);
    expect(await api.payrollV2.getMyStaffRecord({ month: "2026-11" })).toBeNull();
  });

  it("the request cannot name a person: the only input is the month, and it must be a real month", async () => {
    tables.set(workforceAgents, [me()]); tables.set(payrollRecords, [slip()]); tables.set(payrollAdjustments, []);
    const api = appRouter.createCaller(login("manager"));
    await expect(api.payrollV2.getMyStaffRecord({ month: "2026-11", traineeCode: "M-99", crdts: "114099", id: 1 } as never)).resolves.toMatchObject({ id: 900 });
    await expect(api.payrollV2.getMyStaffRecord({ month: "November" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const src = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
    const block = src.slice(src.indexOf("getMyStaffMonths: staffProcedure"), src.indexOf("// Admin: get all payroll records for a specific agent by CRDTS"));
    expect(block.length).toBeGreaterThan(300);
    expect(block).not.toMatch(/input\.(traineeCode|crdts|id|openId|workforceAgentId)/);
    expect(block.match(/ownWorkforceRowForLogin\(ctx\.user\?\.openId\)/g)).toHaveLength(2);
  });

  it("someone not signed in as staff is refused", async () => {
    const anon = { user: null, agent: null, req: { headers: {} }, res: { cookie: () => {}, clearCookie: () => {} } } as never;
    await expect(appRouter.createCaller(anon).payrollV2.getMyStaffMonths()).rejects.toBeTruthy();
  });

  it("a login whose page list leaves out My Profile is refused by the page rule", async () => {
    tables.set(workforceAgents, [me()]); tables.set(payrollRecords, [slip()]);
    await expect(appRouter.createCaller(login("manager", ["/agents"])).payrollV2.getMyStaffRecord({ month: "2026-11" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("My Payslip — the screen", () => {
  const page = readFileSync(new URL("../client/src/pages/MyProfile.tsx", import.meta.url), "utf8");
  it("My Profile shows the card and reads only the two own-payslip calls", () => {
    expect(page).toContain("<MyPayslipSection />");
    expect(page).toContain("trpc.payrollV2.getMyStaffMonths.useQuery");
    expect(page).toContain("trpc.payrollV2.getMyStaffRecord.useQuery");
    expect(page).not.toMatch(/trainerSalaries/);
  });
  it("the total uses the shared pay formula, the same one Payroll uses", () => {
    expect(page).toMatch(/finalPay\(r as PayParts, adjustments\)/);
  });
  it("the page map ties both calls to My Profile", async () => {
    const { PROCEDURE_PAGES } = await import("../shared/procedurePages.generated");
    expect(PROCEDURE_PAGES["payrollV2.getMyStaffMonths"]).toEqual(["/my-profile"]);
    expect(PROCEDURE_PAGES["payrollV2.getMyStaffRecord"]).toEqual(["/my-profile"]);
  });
});
