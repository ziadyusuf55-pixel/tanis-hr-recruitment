/**
 * Batch 42 — Settings, second part (audit of 23 Nov 2026: S05, S06, S09, S11).
 * Page-by-page access, the Management card listing every staff login, one-click employee records, and honest
 * labels on the older cards.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { users, workforceAgents } from "../drizzle/schema";
import { ALL_MODULE_PATHS, MODULE_GROUPS, PAGE_LABELS, groupState, toggleGroup, togglePage } from "../client/src/lib/roleTabs";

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
  select: () => chainFor("select"),
  insert: (t: unknown) => chainFor("insert", t), update: (t: unknown) => chainFor("update", t), delete: (t: unknown) => chainFor("delete", t),
  execute: async () => [[{ n: 3 }]],
  transaction: async (fn: (tx: unknown) => unknown) => fn(database),
};
const staff = (role: string) => ({ user: { id: 1, openId: "me", role, name: role, email: `${role}@x.test`, permissions: ["*"] }, agent: null, req: { headers: {} }, res: { cookie: () => {}, clearCookie: () => {} } } as never);

let appRouter: typeof import("./routers")["appRouter"];
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  driver.database = database;
  tables.clear(); writes.length = 0; audit.writeAudit.mockClear();
  const db = await import("./db");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
});

describe("page-by-page access", () => {
  const payroll = MODULE_GROUPS.find(g => g.key === "payroll")!.paths as readonly string[];

  it("every page that can be granted has a name", () => {
    for (const p of ALL_MODULE_PATHS) expect(PAGE_LABELS[p], p).toBeTruthy();
  });

  it("one page can be given without the rest of its group", () => {
    const next = togglePage(["/", "/my-profile"], "/payroll", true);
    expect(next).toContain("/payroll");
    for (const other of payroll.filter(p => p !== "/payroll")) expect(next).not.toContain(other);
    expect(groupState(next, payroll)).toBe("some");
  });

  it("a partly held group reads as 'some', never as unticked", () => {
    expect(groupState(["/payroll"], payroll)).toBe("some");
    expect(groupState([], payroll)).toBe("none");
    expect(groupState([...payroll], payroll)).toBe("all");
    expect(groupState(["*"], payroll)).toBe("all");
  });

  it("the group tick gives or takes every page in it", () => {
    const on = toggleGroup(["/my-profile"], payroll, true);
    for (const p of payroll) expect(on).toContain(p);
    const off = toggleGroup(on, payroll, false);
    for (const p of payroll) expect(off).not.toContain(p);
  });

  it("My Profile can never be removed — nobody is left with no page", () => {
    expect(togglePage(["/my-profile"], "/my-profile", false)).toEqual(["/my-profile"]);
    expect(toggleGroup(["/", "/my-profile"], ["/", "/my-profile"], false)).toEqual(["/my-profile"]);
    expect(togglePage(["/payroll"], "/payroll", false)).toEqual(["/my-profile"]);
  });

  it("unticking one page from full access leaves every other page", () => {
    const next = togglePage(["*"], "/settings", false);
    expect(next).not.toContain("*");
    expect(next).not.toContain("/settings");
    expect(next.length).toBe(new Set(ALL_MODULE_PATHS).size - 1);
  });

  it("no page is listed twice", () => {
    const next = toggleGroup(["/payroll", "/payroll"], payroll, true);
    expect(next.length).toBe(new Set(next).size);
  });
});

describe("an employee record for a login, in one step", () => {
  const login = (over: Row = {}) => ({ openId: "login-hr", role: "hr", name: "Mostafa", email: "hr@x.test", ...over });
  const input = { fullName: "Mostafa", email: "hr@x.test", employeeType: "hr" as const, openId: "login-hr" };

  it("creates the record already linked, and logs the link", async () => {
    tables.set(users, [login()]); tables.set(workforceAgents, []);
    const res = await appRouter.createCaller(staff("hr")).employees.addManagement(input);
    expect(res.ok).toBe(true);
    const saved = writes.find(w => w.op === "insert" && w.table === workforceAgents)!.values!;
    expect(saved).toMatchObject({ fullName: "Mostafa", employeeType: "hr", openId: "login-hr", traineeCode: res.traineeCode });
    expect(audit.writeAudit.mock.calls.some(c => JSON.stringify(c).includes("link_login") && JSON.stringify(c).includes("createdWithRecord"))).toBe(true);
  });

  it("refuses a login that already has an employee record", async () => {
    tables.set(users, [login()]); tables.set(workforceAgents, [{ traineeCode: "MGMT-1", fullName: "Someone Else", openId: "login-hr" }]);
    await expect(appRouter.createCaller(staff("hr")).employees.addManagement(input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes.filter(w => w.op === "insert" && w.table === workforceAgents)).toHaveLength(0);
  });

  it("refuses the owner's login unless the owner is doing it, and an unknown login", async () => {
    tables.set(users, [login({ role: "owner" })]); tables.set(workforceAgents, []);
    await expect(appRouter.createCaller(staff("hr")).employees.addManagement(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes.filter(w => w.op === "insert" && w.table === workforceAgents)).toHaveLength(0);
    await appRouter.createCaller(staff("owner")).employees.addManagement(input);
    expect(writes.filter(w => w.op === "insert" && w.table === workforceAgents)).toHaveLength(1);
    tables.set(users, []);
    await expect(appRouter.createCaller(staff("hr")).employees.addManagement(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a manager may still add a record, but not link a login to it", async () => {
    tables.set(users, [login()]); tables.set(workforceAgents, []);
    await expect(appRouter.createCaller(staff("manager")).employees.addManagement(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes.filter(w => w.table === workforceAgents)).toHaveLength(0);
    const { openId: _omit, ...plain } = input;
    await appRouter.createCaller(staff("manager")).employees.addManagement(plain);
    const saved = writes.find(w => w.op === "insert" && w.table === workforceAgents)!.values!;
    expect(saved.openId).toBeUndefined();
  });
});

describe("the Settings screen", () => {
  const page = readFileSync(new URL("../client/src/pages/Settings.tsx", import.meta.url), "utf8");
  const picker = readFileSync(new URL("../client/src/components/PagePicker.tsx", import.meta.url), "utf8");
  it("both access cards use the page picker", () => {
    expect(page.match(/<PagePicker /g)).toHaveLength(2);
    expect(page).not.toContain("MODULE_GROUPS.map");
    expect(picker).toContain("ref.current.indeterminate = state === \"some\"");
    expect(picker).toContain("PAGE_LABELS[p] ?? p");
  });
  it("the per-person ticks are presented as exceptions to the role", () => {
    expect(page).toContain("Customise pages for this person");
    expect(page).toContain("Only for exceptions.");
    expect(page).not.toContain("Module access{\" \"}");
  });
  it("Management lists staff logins that have no employee record, with a create button", () => {
    expect(page).toContain("const withoutRecord = logins.filter(u => STAFF_ROLES.includes(String(u.role ?? \"\")) && !linkedAnywhere.has(u.openId));");
    expect(page).toContain("Staff logins with no employee record");
    expect(page).toContain("Create employee record");
    expect(page).toContain("openId: u.openId });");
  });
  it("the old login system sits under Advanced, and the Security card says it is not a live check", () => {
    expect(page).toContain("Advanced: email-and-password admin accounts");
    expect(page.indexOf("Advanced: email-and-password admin accounts")).toBeLessThan(page.indexOf('<CardTitle className="text-base">Admin Accounts</CardTitle>'));
    expect(page).toContain("This is a reference list, not a live check");
    expect(page).not.toContain("rounded-full bg-green-500 shrink-0");
  });
});
