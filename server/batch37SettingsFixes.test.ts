/**
 * Batch 37 — Settings / roles audit of 23 Nov 2026 (S01, S02, S04, S07, S08, S10) and the verification report
 * of the same day (A02 bypasses, A18 staff leave lock, R19 payslip error state).
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rolePermissionDefaults, users, workforceAgents } from "../drizzle/schema";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
const audit = vi.hoisted(() => ({ writeAudit: vi.fn(async (..._a: unknown[]) => true) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => audit);

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
const writes: Array<{ op: string; table: unknown; values?: Row }> = [];
const executed: string[] = [];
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
const sqlText = (q: unknown) => JSON.stringify((q as { queryChunks?: unknown })?.queryChunks ?? q);
const database = {
  select: () => chainFor("select"), selectDistinct: () => chainFor("select"),
  insert: (t: unknown) => chainFor("insert", t), update: (t: unknown) => chainFor("update", t), delete: (t: unknown) => chainFor("delete", t),
  execute: async (q: unknown) => { executed.push(sqlText(q)); return [[]]; },
  transaction: async (fn: (tx: unknown) => unknown) => fn(database),
};
const login = (role: string, permissions: unknown = ["*"], openId = "me") => ({
  user: { id: 1, openId, role, name: role, email: `${role}@x.test`, permissions },
  agent: null, req: { headers: {} }, res: { cookie: () => {}, clearCookie: () => {} },
} as never);

let db: typeof import("./db");
let appRouter: typeof import("./routers")["appRouter"];
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  delete process.env.MODULE_PERMISSIONS_ENFORCEMENT;
  driver.database = database;
  tables.clear(); writes.length = 0; executed.length = 0; audit.writeAudit.mockClear();
  db = await import("./db");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
});

describe("S01 — linking a login to an employee is checked, confirmed and logged", () => {
  const emp = (over: Row = {}) => ({ id: 14, traineeCode: "T-39", fullName: "Ziad Yasser", openId: null, ...over });
  const usr = (over: Row = {}) => ({ openId: "login-zy", role: "team_lead", name: "Ziad Yasser", email: "zy@x.test", ...over });

  it("links a free login to an employee with no login, and writes an audit entry naming both", async () => {
    tables.set(workforceAgents, [emp()]); tables.set(users, [usr()]);
    await appRouter.createCaller(login("hr")).employees.linkLogin({ traineeCode: "T-39", openId: "login-zy" });
    expect(writes).toEqual([expect.objectContaining({ op: "update", table: workforceAgents, values: { openId: "login-zy" } })]);
    const call = audit.writeAudit.mock.calls.find(c => JSON.stringify(c).includes("link_login"))!;
    expect(JSON.stringify(call)).toContain("zy@x.test");
  });

  it("refuses the owner's login unless an owner is doing it (the 23 Nov incident)", async () => {
    tables.set(workforceAgents, [emp()]); tables.set(users, [usr({ openId: "login-owner", role: "owner", name: "Ziad Yusuf" })]);
    await expect(appRouter.createCaller(login("hr")).employees.linkLogin({ traineeCode: "T-39", openId: "login-owner" }))
      .rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("owner login") });
    await expect(appRouter.createCaller(login("admin")).employees.linkLogin({ traineeCode: "T-39", openId: "login-owner" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toHaveLength(0);
    await appRouter.createCaller(login("owner")).employees.linkLogin({ traineeCode: "T-39", openId: "login-owner" });
    expect(writes).toHaveLength(1);
  });

  it("refuses a login that already belongs to another employee", async () => {
    tables.set(workforceAgents, [emp(), { id: 2, traineeCode: "T-30", fullName: "Ahmed Mahfouz", openId: "login-zy" }]); tables.set(users, [usr()]);
    await expect(appRouter.createCaller(login("hr")).employees.linkLogin({ traineeCode: "T-39", openId: "login-zy" }))
      .rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Ahmed Mahfouz") });
    expect(writes).toHaveLength(0);
  });

  it("refuses to replace an employee's existing login — it must be unlinked first", async () => {
    tables.set(workforceAgents, [emp({ openId: "someone-else" })]); tables.set(users, [usr()]);
    await expect(appRouter.createCaller(login("hr")).employees.linkLogin({ traineeCode: "T-39", openId: "login-zy" }))
      .rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Unlink it first") });
    expect(writes).toHaveLength(0);
  });

  it("refuses an employee or a login that does not exist", async () => {
    tables.set(workforceAgents, []); tables.set(users, [usr()]);
    await expect(appRouter.createCaller(login("hr")).employees.linkLogin({ traineeCode: "T-39", openId: "login-zy" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    tables.set(workforceAgents, [emp()]); tables.set(users, []);
    await expect(appRouter.createCaller(login("hr")).employees.linkLogin({ traineeCode: "T-39", openId: "login-zy" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("is for HR, the owner and the system admin only", async () => {
    tables.set(workforceAgents, [emp()]); tables.set(users, [usr()]);
    for (const role of ["manager", "ops_manager", "team_lead", "finance", "bd"]) {
      await expect(appRouter.createCaller(login(role)).employees.linkLogin({ traineeCode: "T-39", openId: "login-zy" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(appRouter.createCaller(login(role)).employees.unlinkLogin({ traineeCode: "T-39" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(writes).toHaveLength(0);
  });

  it("unlink clears the link and is audited; an owner's link is removed by an owner only", async () => {
    tables.set(workforceAgents, [emp({ openId: "login-zy" })]); tables.set(users, [usr()]);
    expect(await appRouter.createCaller(login("hr")).employees.unlinkLogin({ traineeCode: "T-39" })).toEqual({ ok: true, changed: true });
    expect(writes[0]).toMatchObject({ op: "update", table: workforceAgents, values: { openId: null } });
    expect(audit.writeAudit.mock.calls.some(c => JSON.stringify(c).includes("unlink_login"))).toBe(true);
    writes.length = 0;
    tables.set(users, [usr({ role: "owner" })]);
    await expect(appRouter.createCaller(login("hr")).employees.unlinkLogin({ traineeCode: "T-39" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await appRouter.createCaller(login("owner")).employees.unlinkLogin({ traineeCode: "T-39" });
    expect(writes).toHaveLength(1);
  });

  it("the Settings screen asks before linking, shows who is linked, hides taken logins and offers Unlink", () => {
    const page = readFileSync(new URL("../client/src/pages/Settings.tsx", import.meta.url), "utf8");
    expect(page).toContain("Link this login to this employee?");
    expect(page).toContain("Check it is the same person.");
    expect(page).toContain("trpc.employees.unlinkLogin.useMutation");
    expect(page).toContain("logins.filter(u => !takenLogins.has(u.openId))");
    expect(page).toMatch(/Linked: \{/);
  });
});

describe("S02 — promoting an agent can no longer re-role or capture someone else's login", () => {
  it("promote with the owner's email is refused before anything is changed", async () => {
    tables.set(users, [{ openId: "login-owner", role: "owner", name: "Ziad Yusuf", email: "owner@x.test" }]); tables.set(workforceAgents, []);
    await expect(db.promoteAgentToHub("T-39", "team_lead", "owner@x.test")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toHaveLength(0);
  });

  it("promote with the email of a login that belongs to another employee is refused before anything is changed", async () => {
    tables.set(users, [{ openId: "login-am", role: "team_lead", name: "Ahmed", email: "am@x.test" }]);
    tables.set(workforceAgents, [{ traineeCode: "T-30", fullName: "Ahmed Mahfouz", openId: "login-am" }]);
    await expect(db.promoteAgentToHub("T-39", "team_lead", "am@x.test")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toHaveLength(0);
  });

  it("the check sits above the first write in promoteAgentToHub", () => {
    const src = readFileSync(new URL("./db.ts", import.meta.url), "utf8");
    const fn = src.slice(src.indexOf("export async function promoteAgentToHub"), src.indexOf("export async function applyPendingHubPromotion"));
    expect(fn.indexOf("assertLoginCanBeLinked(target, traineeCode, db)")).toBeGreaterThan(0);
    expect(fn.indexOf("assertLoginCanBeLinked(target, traineeCode, db)")).toBeLessThan(fn.indexOf("db.update(workforceAgents)"));
  });

  it("sign-in never auto-links or re-roles the owner", async () => {
    tables.set(workforceAgents, [{ traineeCode: "T-39", employeeType: "team_lead", openId: null }]);
    tables.set(users, [{ openId: "login-owner", role: "owner" }]);
    await db.applyPendingHubPromotion("login-owner", "owner@x.test");
    expect(writes).toHaveLength(0);
  });

  it("sign-in never attaches a second employee to a login that already has one", async () => {
    tables.set(workforceAgents, [{ traineeCode: "T-30", employeeType: "team_lead", openId: "login-am" }]);
    tables.set(users, [{ openId: "login-am", role: "team_lead" }]);
    await db.applyPendingHubPromotion("login-am", "am@x.test");
    expect(writes).toHaveLength(0);
  });
});

describe("S08 / A02 — the two page-rule bypasses are closed", () => {
  it("the portal lock is a Settings action: an empty page list, or a list without Settings, is refused", async () => {
    const { moduleAccessAllowed, pagesForProcedure } = await import("./_core/modulePermissions");
    expect(pagesForProcedure("documents.setPortalLock")).toEqual(["/settings"]);
    expect(moduleAccessAllowed({ role: "admin", permissions: [] }, "documents.setPortalLock")).toBe(false);
    expect(moduleAccessAllowed({ role: "admin", permissions: ["/payroll"] }, "documents.setPortalLock")).toBe(false);
    expect(moduleAccessAllowed({ role: "admin", permissions: ["/settings"] }, "documents.setPortalLock")).toBe(true);
    expect(moduleAccessAllowed({ role: "admin", permissions: ["*"] }, "documents.setPortalLock")).toBe(true);
    await expect(appRouter.createCaller(login("admin", [])).documents.setPortalLock({ locked: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toHaveLength(0);
  });

  it("reading the portal lock stays available to everyone signed in", async () => {
    const { pagesForProcedure } = await import("./_core/modulePermissions");
    expect(pagesForProcedure("documents.getPortalLock")).toBeNull();
  });

  it("payment history needs Payroll or Agent Profiles — My Profile alone no longer opens it", async () => {
    const { moduleAccessAllowed } = await import("./_core/modulePermissions");
    expect(moduleAccessAllowed({ role: "finance", permissions: ["/my-profile"] }, "payrollV2.paymentHistory")).toBe(false);
    expect(moduleAccessAllowed({ role: "finance", permissions: ["/payroll"] }, "payrollV2.paymentHistory")).toBe(true);
    await expect(appRouter.createCaller(login("finance", ["/my-profile"])).payrollV2.paymentHistory({ id: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("the own-payslip calls do not widen any other payroll call for a My-Profile-only login", async () => {
    const { moduleAccessAllowed } = await import("./_core/modulePermissions");
    const { PROCEDURE_PAGES } = await import("../shared/procedurePages.generated");
    const me = { role: "finance", permissions: ["/my-profile"] };
    const routerNames = Object.keys((appRouter as unknown as { _def: { procedures: Record<string, unknown> } })._def.procedures).filter(n => n.startsWith("payrollV2."));
    const open = routerNames.filter(n => moduleAccessAllowed(me, n));
    expect(open.sort()).toEqual(["payrollV2.getMyStaffMonths", "payrollV2.getMyStaffRecord"]);
    expect(PROCEDURE_PAGES["payrollV2.getMyStaffRecord"]).toEqual(["/my-profile"]);
  });
});

describe("S04 — a change to a role's pages reaches the people who already hold it", () => {
  it("works out what was added and removed", async () => {
    const { changedPages } = await import("./rolePages");
    expect(changedPages(["/", "/payroll"], ["/", "/warnings", "/time-tracking"])).toEqual({ added: ["/warnings", "/time-tracking"], removed: ["/payroll"] });
    expect(changedPages(["*"], ["/", "/warnings"])).toEqual({ added: ["/", "/warnings"], removed: [] });
  });

  it("adds and removes only the difference; personal extras stay; full access and locked-out people are left alone", async () => {
    const { applyPageChange } = await import("./rolePages");
    const change = { added: ["/warnings"], removed: ["/payroll"] };
    expect(applyPageChange(["/", "/payroll", "/all-documents"], change)).toEqual(["/", "/all-documents", "/warnings"]);
    expect(applyPageChange(["*"], change)).toBeNull();
    expect(applyPageChange(null, change)).toBeNull();
    expect(applyPageChange(["/", "/warnings"], change)).toBeNull();
    expect(applyPageChange(["/payroll"], { added: [], removed: ["/payroll"] })).toEqual(["/my-profile"]);
  });

  it("the owner ticking Warnings for HR updates HR people with their own list, and says how many", async () => {
    tables.set(rolePermissionDefaults, [{ role: "hr", permissions: ["/", "/payroll"] }]);
    tables.set(users, [{ openId: "hr-1", permissions: ["/", "/payroll"] }, { openId: "hr-2", permissions: ["*"] }]);
    const res = await appRouter.createCaller(login("owner")).auth.updateRoleDefault({ role: "hr", permissions: ["/", "/payroll", "/warnings"], applyToExisting: true });
    expect(res).toEqual({ ok: true, updatedUsers: 1 });
    const userWrites = writes.filter(w => w.table === users);
    expect(userWrites).toHaveLength(1);
    expect(userWrites[0]!.values).toEqual({ permissions: ["/", "/payroll", "/warnings"] });
  });

  it("without the tick nobody's own list is touched; and only the owner can do it at all", async () => {
    tables.set(rolePermissionDefaults, [{ role: "hr", permissions: ["/"] }]);
    tables.set(users, [{ openId: "hr-1", permissions: ["/"] }]);
    await appRouter.createCaller(login("owner")).auth.updateRoleDefault({ role: "hr", permissions: ["/", "/warnings"] });
    expect(writes.filter(w => w.table === users)).toHaveLength(0);
    await expect(appRouter.createCaller(login("admin")).auth.updateRoleDefault({ role: "hr", permissions: ["/"], applyToExisting: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("S07 / S10 — one way to remove access, clearer labels, cards no longer nested", () => {
  const page = readFileSync(new URL("../client/src/pages/Settings.tsx", import.meta.url), "utf8");
  it("Remove clears the role AND the page list", async () => {
    tables.set(users, [{ id: 5, openId: "x", role: "hr", email: "x@x.test" }]);
    await appRouter.createCaller(login("owner")).auth.removeUser({ openId: "x" });
    expect(writes.find(w => w.table === users)!.values).toEqual({ role: "viewer", permissions: null });
  });
  it("the separate Lock Out button is gone", () => {
    expect(page).not.toContain(">Lock Out<");
  });
  it("today's full-power role is labelled System admin", async () => {
    const { ROLE_LABELS } = await import("../client/src/lib/roleTabs");
    expect(ROLE_LABELS.admin).toBe("System admin");
  });
  it("the role-defaults card is no longer opened inside another card's header", () => {
    const defaults = page.indexOf("{/* ── Role Access Defaults");
    const teamCard = page.indexOf("{/* Central permissions — tab-level roles on Google-login users */}");
    expect(defaults).toBeGreaterThan(0);
    expect(teamCard).toBeGreaterThan(defaults);
    expect(page).toContain("pages\"}</span>");
  });
});

describe("A18 — staff leave requests lock a real row", () => {
  it("a STAFF-<login> request locks that login's row; an employee request still locks the employee row", async () => {
    const src = readFileSync(new URL("./db.ts", import.meta.url), "utf8");
    const fn = src.slice(src.indexOf("export async function createLeaveRequestRow("), src.indexOf("async function createLeaveRequestRowLocked"));
    expect(fn).toContain('input.traineeCode.startsWith("STAFF-")');
    expect(fn).toMatch(/SELECT id FROM users WHERE openId = \$\{staffLogin\} FOR UPDATE/);
    expect(fn).toMatch(/SELECT id FROM workforce_agents WHERE traineeCode = \$\{input\.traineeCode\} FOR UPDATE/);
    expect(fn.indexOf("lockOwner(tx as unknown as DbExec)")).toBeLessThan(fn.indexOf("createLeaveRequestRowLocked(input, tx"));
  });
});

describe("R19 — a payslip that fails to load says so", () => {
  const page = readFileSync(new URL("../client/src/pages/MyProfile.tsx", import.meta.url), "utf8");
  it("the card shows an error with a retry, and never the empty message on failure", () => {
    expect(page).toContain("Your payslip could not be loaded.");
    expect(page).toContain("Try again");
    expect(page).toContain("{!failed && !loadingMonths && (months as string[]).length === 0");
    expect(page).toContain('aria-label={t("Payslip month")}'); // Batch 60: the label goes through the Arabic lookup
  });
  it("the staff payslip calls ask the lookup to fail loudly; the agent portal's calls are unchanged", () => {
    const src = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
    expect(src).toContain("getPayrollMonthsByWorkforceCode(me, { strict: true })");
    expect(src).toContain("getPayrollRecordByWorkforceCode(me, input.month, { strict: true })");
    expect(src).toContain("return getPayrollMonthsByWorkforceCode(agent);");
    const helper = readFileSync(new URL("./batch29Payroll.ts", import.meta.url), "utf8");
    expect(helper.match(/if \(opts\.strict\) throw error;/g)).toHaveLength(2);
  });
});
