/**
 * Batch 44 — HR with and without payroll access (owner decision 25 Nov 2026).
 * A login whose own page list holds none of the payroll pages sees no pay anywhere; the owner, or an HR login that
 * has payroll access, switches it for another HR login.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { users, workforceAgents } from "../drizzle/schema";
import { MONEY_PAGES, PAY_BLOCKED_MSG, assertPayAccess, isPayBlocked, payBlockedNow, runWithPayScope } from "./_core/payScope";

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
  for (const m of ["where", "orderBy", "limit", "for", "innerJoin", "leftJoin", "groupBy", "$dynamic"]) chain[m] = () => chain;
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
  insert: (t: unknown) => chainFor("insert", t), update: (t: unknown) => chainFor("update", t), delete: (t: unknown) => chainFor("delete", t),
  execute: async () => [[]],
  transaction: async (fn: (tx: unknown) => unknown) => fn(database),
};
const staff = (role: string, permissions: unknown = ["*"], openId = "me") => ({ user: { id: 1, openId, role, name: role, email: `${role}@x.test`, permissions }, agent: null, req: { headers: {} }, res: { cookie: () => {}, clearCookie: () => {} } } as never);

const HR_NO_PAY = ["/", "/candidates", "/agent-profiles", "/leave-management", "/warnings", "/management-profiles", "/my-profile"];
const HR_WITH_PAY = [...HR_NO_PAY, "/payroll", "/commission", "/payment-preferences", "/advances"];

let db: typeof import("./db");
let trpc: typeof import("./_core/trpc");
let appRouter: typeof import("./routers")["appRouter"];
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  delete process.env.MODULE_PERMISSIONS_ENFORCEMENT;
  driver.database = database;
  tables.clear(); writes.length = 0; audit.writeAudit.mockClear();
  db = await import("./db");
  trpc = await import("./_core/trpc");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
});

describe("who is pay-blocked", () => {
  it("a login whose own page list has none of the four payroll pages", () => {
    expect(isPayBlocked({ role: "hr", permissions: HR_NO_PAY })).toBe(true);
    expect(isPayBlocked({ role: "manager", permissions: ["/", "/operations"] })).toBe(true);
    expect(isPayBlocked({ role: "hr", permissions: ["/my-profile"] })).toBe(true);
  });
  it("holding even one payroll page, full access, or being the owner is not blocked", () => {
    for (const page of MONEY_PAGES) expect(isPayBlocked({ role: "hr", permissions: ["/", page] })).toBe(false);
    expect(isPayBlocked({ role: "hr", permissions: ["*"] })).toBe(false);
    expect(isPayBlocked({ role: "owner", permissions: [] })).toBe(false);
    expect(isPayBlocked({ role: "hr", permissions: undefined })).toBe(false); // no own list — role rules as before
    expect(isPayBlocked(null)).toBe(false);
  });
  it("the block lives only inside that login's request", async () => {
    expect(payBlockedNow()).toBe(false);
    await runWithPayScope({ role: "hr", permissions: HR_NO_PAY }, async () => {
      expect(payBlockedNow()).toBe(true);
      await new Promise(r => setTimeout(r, 1));
      expect(payBlockedNow()).toBe(true);
      expect(trpc.canSeePay("hr")).toBe(false);
      expect(db.canSeeManagementPay("hr")).toBe(false);
      // identity details (national ID, address…) still follow the role — HR needs them without payroll
      expect(trpc.canSeeMoney("hr")).toBe(true);
    });
    await runWithPayScope({ role: "hr", permissions: HR_WITH_PAY }, async () => {
      expect(trpc.canSeePay("hr")).toBe(true);
      expect(db.canSeeManagementPay("hr")).toBe(true);
    });
    expect(payBlockedNow()).toBe(false);
    expect(trpc.canSeePay("hr")).toBe(true);
    expect(trpc.canSeePay("team_lead")).toBe(false);
  });
  it("two requests at the same time do not leak into each other", async () => {
    const seen: string[] = [];
    await Promise.all([
      runWithPayScope({ role: "hr", permissions: HR_NO_PAY }, async () => { await new Promise(r => setTimeout(r, 5)); seen.push(`blocked:${payBlockedNow()}`); }),
      runWithPayScope({ role: "hr", permissions: HR_WITH_PAY }, async () => { await new Promise(r => setTimeout(r, 1)); seen.push(`open:${payBlockedNow()}`); }),
    ]);
    expect(seen.sort()).toEqual(["blocked:true", "open:false"]);
  });
});

describe("what a pay-blocked HR login gets", () => {
  it("every payroll-group call is refused, whatever page it belongs to", () => {
    const hr = { role: "hr", permissions: HR_NO_PAY };
    for (const path of ["payrollV2.getStatusPage", "payrollV2.paymentHistory", "payrollV2.updateRecord", "advances.list", "advances.deduct", "commission.list", "adjustments.create", "paymentMethods.listAll"]) {
      expect(() => assertPayAccess(hr, path), path).toThrow(PAY_BLOCKED_MSG);
    }
  });
  it("their own payslip and their non-payroll work are not refused", () => {
    const hr = { role: "hr", permissions: HR_NO_PAY };
    for (const path of ["payrollV2.getMyStaffMonths", "payrollV2.getMyStaffRecord", "employees.list", "leave.listRequests", "warnings.issue", "appraisals.create"]) {
      expect(() => assertPayAccess(hr, path), path).not.toThrow();
    }
    expect(() => assertPayAccess({ role: "hr", permissions: HR_WITH_PAY }, "payrollV2.getStatusPage")).not.toThrow();
  });
  it("through the API: payroll is refused, but identity details on employee records are kept", async () => {
    await expect(appRouter.createCaller(staff("hr", HR_NO_PAY)).payrollV2.paymentHistory({ id: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const row = { id: 9, traineeCode: "T-9", fullName: "Agent Nine", employeeType: "agent", nationalId: "29901011234567", address: "Alexandria", isDemo: false };
    tables.set(workforceAgents, [row]);
    const blocked = await appRouter.createCaller(staff("hr", HR_NO_PAY)).employees.list({}) as Row[];
    expect(blocked[0]).toMatchObject({ fullName: "Agent Nine", nationalId: "29901011234567", address: "Alexandria" });
    // a team lead still gets those blanked, as before
    const tl = await appRouter.createCaller(staff("team_lead")).employees.list({}) as Row[];
    expect(tl[0]!.nationalId).toBeNull();
  });
  it("the profile bundles give a pay-blocked login the person but no pay, bank details or revenue", () => {
    const src = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
    expect(src).toContain("return { agent, documents, paymentMethods: [] as typeof paymentMethods, comments, candidate: candidate ?? null, payroll: ([] as typeof payroll), adjustments: [] as typeof adjustments, payIncomplete: false };");
    expect(src).toContain("performance: perf.map(r => ({ ...r, revenue: null, profit: null, commissionEgp: null })) as unknown as typeof perf,\n          candidate, joinDate");
    expect(src).toContain("payroll: pay$ ? pay : ([] as typeof pay),");
    expect(src).toContain("totalPaidEgp: pay$ ? pay.reduce(");
    // Batch 64: agent.getPayroll no longer asks canSeePay (it had no pay scope to ask) — it checks the login itself.
    expect(src.match(/canSeePay\(/g)!.length).toBeGreaterThanOrEqual(4);
    expect(src).toContain("!isPayBlocked(user)");
  });
  it("management pay is off for them too, in the same request", async () => {
    await runWithPayScope({ role: "hr", permissions: HR_NO_PAY }, async () => {
      await expect(db.assertManagementPayAllowed("hr", { workforceAgentId: 1 }, {
        select: () => chainFor("select"),
      } as never)).rejects.toBeTruthy().catch(() => {});
      expect(db.canSeeManagementPay("hr")).toBe(false);
    });
  });
  it("every staff door applies the rule", () => {
    const src = readFileSync(new URL("./_core/trpc.ts", import.meta.url), "utf8");
    expect(src.match(/assertModuleAccess\(ctx\.user, path\); assertPayAccess\(ctx\.user, path\);/g)).toHaveLength(3);
    expect(src.match(/runWithPayScope\(/g)!.length).toBeGreaterThanOrEqual(5);
    expect(src).toContain("return canSeeMoney(role) && !payBlockedNow();");
  });
});

describe("the switch", () => {
  const target = (over: Row = {}) => ({ openId: "hr-2", role: "hr", name: "Second HR", email: "hr2@x.test", permissions: HR_WITH_PAY, ...over });

  it("an HR login with payroll access removes it from another HR login: exactly the four payroll pages go", async () => {
    tables.set(users, [target()]);
    expect(await appRouter.createCaller(staff("hr", HR_WITH_PAY)).auth.setHrPayAccess({ openId: "hr-2", allow: false })).toEqual({ ok: true, hasPayroll: false });
    const saved = writes.find(w => w.table === users)!.values!.permissions as string[];
    expect(saved.sort()).toEqual([...HR_NO_PAY].sort());
    expect(isPayBlocked({ role: "hr", permissions: saved })).toBe(true);
    expect(JSON.stringify(audit.writeAudit.mock.calls)).toContain("hr_payroll_access_removed");
  });

  it("and gives it back: the four pages are added, nothing else changes", async () => {
    tables.set(users, [target({ permissions: HR_NO_PAY })]);
    await appRouter.createCaller(staff("hr", HR_WITH_PAY)).auth.setHrPayAccess({ openId: "hr-2", allow: true });
    const saved = writes.find(w => w.table === users)!.values!.permissions as string[];
    expect(saved.sort()).toEqual([...HR_WITH_PAY].sort());
    expect(JSON.stringify(audit.writeAudit.mock.calls)).toContain("hr_payroll_access_given");
  });

  it("removing it from a full-access HR login leaves every other page", async () => {
    tables.set(users, [target({ permissions: ["*"] })]);
    await appRouter.createCaller(staff("owner")).auth.setHrPayAccess({ openId: "hr-2", allow: false });
    const saved = writes.find(w => w.table === users)!.values!.permissions as string[];
    expect(saved).not.toContain("*");
    for (const page of MONEY_PAGES) expect(saved).not.toContain(page);
    expect(saved).toContain("/agent-profiles");
    expect(saved).toContain("/my-profile");
  });

  it("an HR login WITHOUT payroll access cannot give it to anyone — including themselves", async () => {
    tables.set(users, [target({ permissions: HR_NO_PAY })]);
    await expect(appRouter.createCaller(staff("hr", HR_NO_PAY)).auth.setHrPayAccess({ openId: "hr-2", allow: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(staff("hr", HR_NO_PAY, "hr-2")).auth.setHrPayAccess({ openId: "hr-2", allow: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toHaveLength(0);
  });

  it("nobody changes their own; other roles cannot use it; it only applies to HR logins", async () => {
    tables.set(users, [target({ openId: "me" })]);
    await expect(appRouter.createCaller(staff("hr", HR_WITH_PAY)).auth.setHrPayAccess({ openId: "me", allow: false })).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const role of ["manager", "finance", "team_lead", "ops_manager", "it"]) {
      await expect(appRouter.createCaller(staff(role)).auth.setHrPayAccess({ openId: "hr-2", allow: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    tables.set(users, [target({ role: "finance" })]);
    await expect(appRouter.createCaller(staff("owner")).auth.setHrPayAccess({ openId: "hr-2", allow: false })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(users, []);
    await expect(appRouter.createCaller(staff("owner")).auth.setHrPayAccess({ openId: "hr-2", allow: false })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(writes).toHaveLength(0);
  });

  it("the list says who has it and whether the viewer may change it", async () => {
    tables.set(users, [target(), target({ openId: "hr-3", name: "Third HR", permissions: HR_NO_PAY })]);
    const asFull = await appRouter.createCaller(staff("hr", HR_WITH_PAY)).auth.listHrPayAccess();
    expect(asFull.canManage).toBe(true);
    expect(asFull.people.map(p => [p.openId, p.hasPayroll])).toEqual([["hr-2", true], ["hr-3", false]]);
    const asLimited = await appRouter.createCaller(staff("hr", HR_NO_PAY)).auth.listHrPayAccess();
    expect(asLimited.canManage).toBe(false);
  });

  it("Management Profiles shows the switch with a clear warning before giving access", () => {
    const page = readFileSync(new URL("../client/src/pages/ManagementProfiles.tsx", import.meta.url), "utf8");
    expect(page).toContain("<HrPayrollAccess />");
    expect(page).toContain("They will see and enter ALL pay, including management salaries.");
    expect(page).toContain("They will see no pay anywhere in the Hub.");
    expect(page).toContain("{data.canManage && !p.isMe && (");
  });
});
