/**
 * Batch 38 — owner decisions of 23 Nov 2026:
 *   payroll tabs removed · Manual Entry for every non-Apello agent · management pay for anyone who is not an agent ·
 *   formal warnings counted in the Hub and shown to the agent · IT role · IT and Admin (office support) positions.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentWarnings, payrollRecords, rolePermissionDefaults, users, workforceAgents } from "../drizzle/schema";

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
  for (const m of ["where", "orderBy", "limit", "for", "innerJoin", "leftJoin", "groupBy"]) chain[m] = () => chain;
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
  select: () => chainFor("select"), selectDistinct: () => chainFor("select"),
  insert: (t: unknown) => chainFor("insert", t), update: (t: unknown) => chainFor("update", t), delete: (t: unknown) => chainFor("delete", t),
  execute: async () => [[]],
  transaction: async (fn: (tx: unknown) => unknown) => fn(database),
};
const res = { cookie: () => {}, clearCookie: () => {} };
const staff = (role: string, permissions: unknown = ["*"]) => ({ user: { id: 1, openId: "me", role, name: role, email: `${role}@x.test`, permissions }, agent: null, req: { headers: {} }, res } as never);
const agent = (traineeCode: string) => ({ user: null, agent: { traineeCode, mustChangePassword: false }, req: { headers: {} }, res } as never);

let appRouter: typeof import("./routers")["appRouter"];
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  driver.database = database;
  tables.clear(); writes.length = 0; audit.writeAudit.mockClear();
  const db = await import("./db");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
});

describe("Payroll — Bulk Pay and Manual Adjustments tabs are removed", () => {
  const page = readFileSync(new URL("../client/src/pages/Payroll.tsx", import.meta.url), "utf8");
  it("the tab bar offers Payment Status, Stats, Upload and Manual Entry only", () => {
    expect(page).toContain('(["status", "stats", "upload", "manual_entry"] as const)');
    expect(page).not.toMatch(/"Bulk Pay"|"Manual Adjustments"/);
    expect(page).not.toMatch(/\{activeTab === "(bulk|adjustments)" && \(/);
  });
  it("the other tabs are still drawn", () => {
    for (const tab of ["status", "stats", "upload"]) expect(page).toContain(`{activeTab === "${tab}" && (`);
    expect(page).toContain("<ManualPayrollEntry />");
    expect(page).toContain("<ManagementPayrollEntry />");
  });
  it("adjustments already saved still count: the shared pay formula is untouched", async () => {
    const { finalPay } = await import("../shared/pay");
    expect(finalPay({ netPay: "1000", commissionEgp: "100" }, [{ type: "deduction", amount: "250" }, { type: "bonus", amount: "50" }])).toBe(900);
  });
});

describe("Manual Entry — every agent who is not paid from the Apello file", () => {
  it("the rule", async () => {
    const { isManualPayrollEligible, isFilePaidClient } = await import("./manualPayrollEligibility");
    for (const name of ["Apello", "apello", "APELLO ", "Appello", "Apello Solar"]) expect(isFilePaidClient(name)).toBe(true);
    for (const name of ["Quantum", "HTG", "MEM", "Tanis", "", null]) expect(isFilePaidClient(name)).toBe(false);
    const p = (over: Row) => ({ employeeType: "agent", isDemo: false, clientName: "Quantum", manualPayroll: false, ...over }) as never;
    expect(isManualPayrollEligible(p({}))).toBe(true);
    expect(isManualPayrollEligible(p({ clientName: null }))).toBe(true);            // no campaign at all
    expect(isManualPayrollEligible(p({ clientName: "Apello" }))).toBe(false);
    expect(isManualPayrollEligible(p({ clientName: "Apello", manualPayroll: true }))).toBe(true); // switched on deliberately
    expect(isManualPayrollEligible(p({ employeeType: "team_lead" }))).toBe(false);  // management has its own form
    expect(isManualPayrollEligible(p({ isDemo: true }))).toBe(false);
  });

  const person = (over: Row = {}) => ({ id: 9, traineeCode: "Q-9", fullName: "Qamar", candidateId: 0, crdts: null, employeeType: "agent", isDemo: false, campaignName: "Quantum Sales", clientName: "Quantum", manualPayroll: false, ...over });
  const entry = { agentCode: "Q-9", month: "2026-11", baseSalary: "8000", commissionEgp: "500", coachingBonus: "200", totalDeductions: "300", netPay: "1" };

  it("a non-Apello agent is offered and saved without any campaign switch; net is calculated, not taken from the form", async () => {
    tables.set(workforceAgents, [person()]); tables.set(payrollRecords, []);
    // The fake roster answers "who is management?" with the same row, so the ordinary case runs as HR.
    const api = appRouter.createCaller(staff("hr"));
    expect(await api.auth.listManualPayrollAgents()).toEqual([{ traineeCode: "Q-9", fullName: "Qamar", campaignName: "Quantum Sales" }]);
    await api.auth.createManualPayrollRecord(entry);
    const saved = writes.find(w => w.op === "insert" && w.table === payrollRecords)!.values!;
    expect(saved).toMatchObject({ agentCode: "Q-9", workforceAgentId: 9, baseSalary: "8000", commissionEgp: "500", netPay: "7900.00", paymentStatus: "pending" });
  });

  it("an Apello agent is not offered and cannot be saved here", async () => {
    tables.set(workforceAgents, [person({ clientName: "Apello", campaignName: "Solar" })]); tables.set(payrollRecords, []);
    const api = appRouter.createCaller(staff("hr"));
    expect(await api.auth.listManualPayrollAgents()).toEqual([]);
    await expect(api.auth.createManualPayrollRecord(entry)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toHaveLength(0);
  });

  it("a second row for the same person and month is refused", async () => {
    tables.set(workforceAgents, [person()]); tables.set(payrollRecords, [{ id: 1 }]);
    await expect(appRouter.createCaller(staff("hr")).auth.createManualPayrollRecord(entry)).rejects.toMatchObject({ code: "CONFLICT" });
    const src = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
    expect(src).toContain("or(eq(payrollRecords.agentCode, input.agentCode), eq(payrollRecords.workforceAgentId, _mpRow.waId))");
  });

  it("deductions larger than the pay are refused", async () => {
    tables.set(workforceAgents, [person()]); tables.set(payrollRecords, []);
    await expect(appRouter.createCaller(staff("hr")).auth.createManualPayrollRecord({ ...entry, totalDeductions: "9000" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toHaveLength(0);
  });
});

describe("Management payroll — anyone who is not an agent", () => {
  it("the form accepts every non-agent position, including the new ones, and still refuses agents", () => {
    const src = readFileSync(new URL("./batch29Payroll.ts", import.meta.url), "utf8");
    expect(src).toContain('if (!staff.employeeType || staff.employeeType === "agent") {');
    expect(src).not.toContain('["team_lead", "manager", "hr", "ops_manager", "finance", "admin"].includes(staff.employeeType)');
  });
});

describe("Warnings — counted in the Hub, shown to the agent", () => {
  const w = (over: Row = {}) => ({ id: 1, traineeCode: "T-1", warningType: "written", reason: "Late three times this week", issuedBy: "HR", issuedAt: 1, acknowledged: false, acknowledgedAt: null, note: "internal only", ...over });

  it("the Hub gets the number of warnings and how many are not acknowledged", async () => {
    tables.set(agentWarnings, [w(), w({ id: 2, acknowledged: true }), w({ id: 3 })]);
    expect(await appRouter.createCaller(staff("finance")).warnings.countFor({ traineeCode: "T-1" })).toEqual({ total: 3, unacknowledged: 2 });
  });

  it("the agent sees their own warnings; staff cannot use the agent call and nobody signed out can", async () => {
    tables.set(agentWarnings, [w()]);
    expect(await appRouter.createCaller(agent("T-1")).warnings.mine()).toHaveLength(1);
    await expect(appRouter.createCaller(staff("hr")).warnings.mine()).rejects.toBeTruthy();
    await expect(appRouter.createCaller({ user: null, agent: null, req: { headers: {} }, res } as never).warnings.mine()).rejects.toBeTruthy();
  });

  it("the agent's list is tied to the portal session and leaves out the internal note", () => {
    const src = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
    const mine = src.slice(src.indexOf("  mine: agentProcedure.query"), src.indexOf("  acknowledgeMine: agentProcedure"));
    expect(mine).toContain("eq(agentWarnings.traineeCode, ctx.agent.traineeCode)");
    expect(mine).not.toContain("agentWarnings.note");
    expect(mine).not.toContain("input");
  });

  it("acknowledging marks it once; an unknown or someone else's warning changes nothing", async () => {
    tables.set(agentWarnings, [w()]);
    expect(await appRouter.createCaller(agent("T-1")).warnings.acknowledgeMine({ id: 1 })).toEqual({ ok: true, changed: true });
    expect(writes[0]).toMatchObject({ op: "update", table: agentWarnings });
    expect(writes[0]!.values).toMatchObject({ acknowledged: true });
    writes.length = 0;
    tables.set(agentWarnings, [w({ acknowledged: true })]);
    expect(await appRouter.createCaller(agent("T-1")).warnings.acknowledgeMine({ id: 1 })).toEqual({ ok: true, changed: false });
    tables.set(agentWarnings, []);
    await expect(appRouter.createCaller(agent("T-2")).warnings.acknowledgeMine({ id: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(writes).toHaveLength(0);
    const src = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
    const ack = src.slice(src.indexOf("  acknowledgeMine: agentProcedure"), src.indexOf("  /** List ALL warnings"));
    expect(ack.match(/eq\(agentWarnings\.traineeCode, ctx\.agent\.traineeCode\)/g)).toHaveLength(2);
  });

  it("the screens: a count beside the name and on the tab, and a warnings card in the agent portal", () => {
    const profile = readFileSync(new URL("../client/src/pages/AgentProfilePage.tsx", import.meta.url), "utf8");
    expect(profile).toContain("trpc.warnings.countFor.useQuery");
    expect(profile).toContain("count: warningCount?.total ?? 0");
    expect(profile).toContain("not acknowledged");
    const portal = readFileSync(new URL("../client/src/pages/AgentPortal.tsx", import.meta.url), "utf8");
    expect(portal).toContain("trpc.warnings.mine.useQuery");
    expect(portal).toContain("<MyWarningsCard theme={theme} />");
    expect(portal).toContain("Your warnings could not be loaded.");
  });
});

describe("IT role, and the IT and Admin (office support) positions", () => {
  it("IT opens My Profile and Management AUX and nothing else", async () => {
    const { ROLE_PATHS, ROLE_LABELS, ASSIGNABLE_ROLES, canAccessPath, EMPLOYEE_TYPE_LABELS } = await import("../client/src/lib/roleTabs");
    expect(ROLE_PATHS.it).toEqual(["/my-profile", "/management-aux"]);
    expect(ROLE_LABELS.it).toBe("IT");
    expect(ASSIGNABLE_ROLES).toContain("it");
    for (const page of ["/payroll", "/agent-profiles", "/settings", "/", "/operations"]) expect(canAccessPath("it", page, ROLE_PATHS.it)).toBe(false);
    expect(EMPLOYEE_TYPE_LABELS.office_admin).toBe("Admin (office support)");
    expect(EMPLOYEE_TYPE_LABELS.admin).toBe("System admin");
  });

  it("an IT login is refused by every role-gated action and by pages outside its list", async () => {
    const { isStaff, isFullAccess, canSeeMoney } = await import("./_core/trpc");
    expect(isStaff("it")).toBe(true);
    expect(isFullAccess("it")).toBe(false);
    expect(canSeeMoney("it")).toBe(false);
    const { moduleAccessAllowed } = await import("./_core/modulePermissions");
    const itUser = { role: "it", permissions: ["/my-profile", "/management-aux"] };
    expect(moduleAccessAllowed(itUser, "payrollV2.getStatusPage")).toBe(false);
    expect(moduleAccessAllowed(itUser, "payrollV2.getMyStaffRecord")).toBe(true);
    await expect(appRouter.createCaller(staff("it", ["/my-profile", "/management-aux"])).payrollV2.getStatusPage({ month: "2026-11" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("assigning IT to someone new gives them the two pages (no saved default needed)", async () => {
    tables.set(users, [{ role: "user", email: "it@x.test", permissions: null }]); tables.set(workforceAgents, []); tables.set(rolePermissionDefaults, []);
    await appRouter.createCaller(staff("owner")).auth.setUserRole({ openId: "it-1", role: "it" });
    const u = writes.filter(x => x.table === users).map(x => x.values);
    expect(u).toContainEqual({ role: "it" });
    expect(u).toContainEqual({ permissions: ["/my-profile", "/management-aux"] });
  });

  it("the database lists accept the new values, with a migration that only adds to them", async () => {
    const schema = readFileSync(new URL("../drizzle/schema.ts", import.meta.url), "utf8");
    expect(schema).toContain('"bd", "viewer", "it", "office_admin"])'); // Batch 60 added the office-support login role
    expect(schema).toContain('"finance", "admin", "it", "office_admin"])');
    const sql = readFileSync(new URL("../drizzle/0038_it_role_office_admin.sql", import.meta.url), "utf8");
    expect(sql).toContain("'viewer','it') NOT NULL DEFAULT 'user'");
    expect(sql).toContain("'admin','it','office_admin') NOT NULL DEFAULT 'agent'");
    expect(sql).not.toMatch(/DROP|DELETE|UPDATE /i);
  });

  it("an Admin (office support) employee never gets Hub access by signing in", async () => {
    const db = await import("./db");
    tables.set(workforceAgents, [{ traineeCode: "MGMT-9", employeeType: "office_admin", openId: null }]);
    tables.set(users, [{ role: "user" }]);
    // the fake returns the pending row for the first lookup and the same rows for "already linked" — so read the source too
    const src = readFileSync(new URL("./db.ts", import.meta.url), "utf8");
    expect(src).toContain('if (role === "office_admin") return;');
    await db.applyPendingHubPromotion("new-login", "office@x.test");
    expect(writes).toHaveLength(0);
  });

  it("Settings offers the new positions by their names, and the promote dialog says System admin", () => {
    const settings = readFileSync(new URL("../client/src/pages/Settings.tsx", import.meta.url), "utf8");
    expect(settings).toContain('const TYPES = ["manager", "team_lead", "hr", "ops_manager", "finance", "it", "office_admin"];');
    expect(settings).toContain("EMPLOYEE_TYPE_LABELS[t] ?? t");
    const profile = readFileSync(new URL("../client/src/pages/AgentProfilePage.tsx", import.meta.url), "utf8");
    expect(profile).toContain('<SelectItem value="admin">System admin (full access)</SelectItem>');
  });
});
