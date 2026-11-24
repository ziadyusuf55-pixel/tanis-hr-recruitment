/**
 * Batch 43 — Management Profiles and appraisals (owner decision 24 Nov 2026).
 * Appraisals are written by the owner, managers and HR about management staff; each person reads their own.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appraisals, workforceAgents } from "../drizzle/schema";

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
  execute: async () => [[]],
  transaction: async (fn: (tx: unknown) => unknown) => fn(database),
};
const staff = (role: string, permissions: unknown = ["*"], openId = "writer") => ({ user: { id: 1, openId, role, name: `The ${role}`, email: `${role}@x.test`, permissions }, agent: null, req: { headers: {} }, res: { cookie: () => {}, clearCookie: () => {} } } as never);

let appRouter: typeof import("./routers")["appRouter"];
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  delete process.env.MODULE_PERMISSIONS_ENFORCEMENT;
  driver.database = database;
  tables.clear(); writes.length = 0; audit.writeAudit.mockClear();
  const db = await import("./db");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
});

const subject = (over: Row = {}) => ({ id: 30, employeeType: "team_lead", openId: "login-tl", fullName: "Ahmed Mahfouz", ...over });
const input = { workforceAgentId: 30, title: "Annual appraisal", period: "2026", rating: 4, body: "Strong year. Needs to delegate more." };

describe("writing an appraisal", () => {
  it("the owner, a manager and HR can write one about management staff; it records who wrote it", async () => {
    for (const role of ["owner", "manager", "hr"]) {
      writes.length = 0;
      tables.set(workforceAgents, [subject()]);
      await appRouter.createCaller(staff(role)).appraisals.create(input);
      const saved = writes.find(w => w.op === "insert" && w.table === appraisals)!.values!;
      expect(saved).toMatchObject({ workforceAgentId: 30, title: "Annual appraisal", period: "2026", rating: 4, writtenByOpenId: "writer", writtenByName: `The ${role}` });
      expect(saved.createdAt).toEqual(expect.any(Number));
    }
  });

  it("other roles cannot write or read them", async () => {
    tables.set(workforceAgents, [subject()]);
    for (const role of ["team_lead", "ops_manager", "finance", "bd", "it"]) {
      await expect(appRouter.createCaller(staff(role)).appraisals.create(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(appRouter.createCaller(staff(role)).appraisals.listFor({ workforceAgentId: 30 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(writes).toHaveLength(0);
  });

  it("is for management staff only — an agent is refused", async () => {
    tables.set(workforceAgents, [subject({ employeeType: "agent" })]);
    await expect(appRouter.createCaller(staff("hr")).appraisals.create(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(workforceAgents, []);
    await expect(appRouter.createCaller(staff("hr")).appraisals.create(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(writes).toHaveLength(0);
  });

  it("nobody writes their own appraisal", async () => {
    tables.set(workforceAgents, [subject({ openId: "writer" })]);
    await expect(appRouter.createCaller(staff("manager")).appraisals.create(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toHaveLength(0);
  });

  it("the text of the appraisal is not copied into the audit log", async () => {
    tables.set(workforceAgents, [subject()]);
    await appRouter.createCaller(staff("hr")).appraisals.create(input);
    const logged = JSON.stringify(audit.writeAudit.mock.calls);
    expect(logged).toContain("appraisal_create");
    expect(logged).not.toContain("Needs to delegate more");
  });

  it("a rating must be 1 to 5 and the text is required", async () => {
    tables.set(workforceAgents, [subject()]);
    await expect(appRouter.createCaller(staff("hr")).appraisals.create({ ...input, rating: 6 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(appRouter.createCaller(staff("hr")).appraisals.create({ ...input, body: "   " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await appRouter.createCaller(staff("hr")).appraisals.create({ ...input, rating: null });
    expect(writes.find(w => w.table === appraisals)!.values).toMatchObject({ rating: null });
  });
});

describe("deleting an appraisal", () => {
  const row = (over: Row = {}) => ({ id: 5, workforceAgentId: 30, title: "Annual appraisal", writtenByOpenId: "someone-else", writtenByName: "HR", ...over });
  it("the owner can delete any; the writer can delete their own; nobody else can", async () => {
    tables.set(appraisals, [row()]);
    await expect(appRouter.createCaller(staff("hr")).appraisals.delete({ id: 5 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toHaveLength(0);
    await appRouter.createCaller(staff("owner")).appraisals.delete({ id: 5 });
    tables.set(appraisals, [row({ writtenByOpenId: "writer" })]);
    await appRouter.createCaller(staff("manager")).appraisals.delete({ id: 5 });
    expect(writes.filter(w => w.op === "delete" && w.table === appraisals)).toHaveLength(2);
    expect(JSON.stringify(audit.writeAudit.mock.calls)).toContain("appraisal_delete");
  });
});

describe("reading your own", () => {
  it("a person sees the appraisals about them, taken from their login only", async () => {
    tables.set(workforceAgents, [{ id: 30, openId: "login-tl" }]);
    tables.set(appraisals, [{ id: 5, title: "Annual appraisal", body: "Strong year.", rating: 4 }]);
    const mine = await appRouter.createCaller(staff("team_lead", ["/my-profile"], "login-tl")).appraisals.mine();
    expect(mine).toHaveLength(1);
    const src = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
    const fn = src.slice(src.indexOf("  mine: staffProcedure.query(async ({ ctx }) => {\n    const me = await ownWorkforceRowForLogin(ctx.user?.openId);\n    if (!me) return [];\n    const { getDb } = await import(\"./db\");\n    const { appraisals }"), src.indexOf("const payrollV2Router = router({"));
    expect(fn).toContain("eq(appraisals.workforceAgentId, me.id)");
    expect(fn).not.toContain("input");
    expect(fn).not.toContain("writtenByOpenId");
  });
  it("a login with no employee record, or linked to two, sees none", async () => {
    tables.set(workforceAgents, []); tables.set(appraisals, [{ id: 5 }]);
    expect(await appRouter.createCaller(staff("hr")).appraisals.mine()).toEqual([]);
    tables.set(workforceAgents, [{ id: 30 }, { id: 31 }]);
    expect(await appRouter.createCaller(staff("hr")).appraisals.mine()).toEqual([]);
  });
  it("reading your own does not open the Management Profiles calls", async () => {
    const { moduleAccessAllowed } = await import("./_core/modulePermissions");
    const me = { role: "hr", permissions: ["/my-profile"] };
    expect(moduleAccessAllowed(me, "appraisals.mine")).toBe(true);
    expect(moduleAccessAllowed(me, "appraisals.listFor")).toBe(false);
    expect(moduleAccessAllowed(me, "appraisals.create")).toBe(false);
    expect(moduleAccessAllowed({ role: "hr", permissions: ["/management-profiles"] }, "appraisals.create")).toBe(true);
  });
});

describe("the page, the menu and the database", () => {
  it("Management Profiles is a page under HR for HR, managers and the system admin — not team leads or finance", async () => {
    const { ROLE_PATHS, PAGE_LABELS, MODULE_GROUPS } = await import("../client/src/lib/roleTabs");
    for (const role of ["hr", "manager", "admin"]) expect(ROLE_PATHS[role]).toContain("/management-profiles");
    for (const role of ["team_lead", "finance", "ops_manager", "bd", "it"]) expect(ROLE_PATHS[role]).not.toContain("/management-profiles");
    expect(PAGE_LABELS["/management-profiles"]).toBe("Management Profiles");
    expect(MODULE_GROUPS.find(g => g.key === "hr")!.paths as readonly string[]).toContain("/management-profiles");
    expect(readFileSync(new URL("../client/src/components/DashboardLayout.tsx", import.meta.url), "utf8")).toContain('label: "Management Profiles", path: "/management-profiles"');
    expect(readFileSync(new URL("../client/src/App.tsx", import.meta.url), "utf8")).toContain('<Route path="/management-profiles" component={() => <ProtectedRoute component={ManagementProfiles} />} />');
  });
  it("the page lists everyone who is not an agent and shows their appraisals", () => {
    const page = readFileSync(new URL("../client/src/pages/ManagementProfiles.tsx", import.meta.url), "utf8");
    expect(page).toContain('.filter(e => e.employeeType && e.employeeType !== "agent")');
    expect(page).toContain("trpc.appraisals.listFor.useQuery");
    expect(page).toContain("You can't write your own appraisal.");
    expect(page).toContain("Open full profile");
  });
  it("My Profile shows My Appraisals, with a real error state", () => {
    const page = readFileSync(new URL("../client/src/pages/MyProfile.tsx", import.meta.url), "utf8");
    expect(page).toContain("<MyAppraisalsSection />");
    expect(page).toContain("trpc.appraisals.mine.useQuery");
    expect(page).toContain("Your appraisals could not be loaded.");
  });
  it("the migration only creates the new table", () => {
    const sql = readFileSync(new URL("../drizzle/0041_appraisals.sql", import.meta.url), "utf8");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS `appraisals`");
    expect(sql).not.toMatch(/DROP|ALTER TABLE|DELETE FROM|UPDATE /i);
  });
});
