/**
 * Batch 45 — owner decisions of 25 Nov 2026:
 *   the team is picked when a candidate becomes an agent · an appraisal is held until released ·
 *   a promoted employee reads their own full history on My Profile.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentViolations, agentWarnings, appraisals, coachingSessions, workforceAgents } from "../drizzle/schema";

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
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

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

describe("appraisals are held until released", () => {
  const subject = { id: 30, employeeType: "team_lead", openId: "login-tl", fullName: "Ahmed Mahfouz" };
  const input = { workforceAgentId: 30, title: "Annual appraisal", body: "Strong year." };
  const row = (over: Row = {}) => ({ id: 5, workforceAgentId: 30, title: "Annual appraisal", writtenByOpenId: "writer", releasedAt: null, ...over });

  it("a new appraisal is saved held, unless 'release straight away' is ticked", async () => {
    tables.set(workforceAgents, [subject]);
    await appRouter.createCaller(staff("hr")).appraisals.create(input);
    expect(writes.find(w => w.table === appraisals)!.values!.releasedAt).toBeNull();
    writes.length = 0;
    await appRouter.createCaller(staff("hr")).appraisals.create({ ...input, releaseNow: true });
    expect(writes.find(w => w.table === appraisals)!.values!.releasedAt).toEqual(expect.any(Number));
  });

  it("the person only receives released appraisals", () => {
    const src = read("./routers.ts");
    const mine = src.slice(src.indexOf("  mine: staffProcedure.query(async ({ ctx }) => {\n    const me = await ownWorkforceRowForLogin(ctx.user?.openId);\n    if (!me) return [];\n    const { getDb } = await import(\"./db\");\n    const { appraisals }"), src.indexOf("async function ownHistoryForLogin("));
    expect(mine).toContain("and(eq(appraisals.workforceAgentId, me.id), isNotNull(appraisals.releasedAt))");
  });

  it("the owner or the writer releases it, and can take it back; both are logged", async () => {
    tables.set(appraisals, [row()]);
    expect(await appRouter.createCaller(staff("manager")).appraisals.setReleased({ id: 5, released: true })).toEqual({ ok: true, changed: true });
    expect(writes[0]!.values!.releasedAt).toEqual(expect.any(Number));
    tables.set(appraisals, [row({ writtenByOpenId: "someone-else", releasedAt: 123 })]);
    expect(await appRouter.createCaller(staff("owner")).appraisals.setReleased({ id: 5, released: false })).toEqual({ ok: true, changed: true });
    expect(writes[1]!.values).toEqual({ releasedAt: null });
    const logged = JSON.stringify(audit.writeAudit.mock.calls);
    expect(logged).toContain("appraisal_release");
    expect(logged).toContain("appraisal_unrelease");
  });

  it("someone who did not write it (and is not the owner) cannot release it", async () => {
    tables.set(appraisals, [row({ writtenByOpenId: "someone-else" })]);
    await expect(appRouter.createCaller(staff("hr")).appraisals.setReleased({ id: 5, released: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const role of ["team_lead", "finance", "ops_manager", "it"]) {
      await expect(appRouter.createCaller(staff(role)).appraisals.setReleased({ id: 5, released: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    tables.set(appraisals, []);
    await expect(appRouter.createCaller(staff("owner")).appraisals.setReleased({ id: 5, released: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(writes).toHaveLength(0);
  });

  it("releasing something already released changes nothing", async () => {
    tables.set(appraisals, [row({ releasedAt: 123 })]);
    expect(await appRouter.createCaller(staff("manager")).appraisals.setReleased({ id: 5, released: true })).toEqual({ ok: true, changed: false });
    expect(writes).toHaveLength(0);
  });

  it("the screen marks held appraisals and offers Release / Take back", () => {
    const page = read("../client/src/pages/ManagementProfiles.tsx");
    expect(page).toContain("Held — not visible to them");
    expect(page).toContain("trpc.appraisals.setReleased.useMutation");
    expect(page).toContain("Left unticked, it is held");
    expect(page).toContain("body: form.body.trim(), releaseNow })");
  });

  it("the migration only adds one optional column", () => {
    const sql = read("../drizzle/0042_appraisal_release.sql");
    expect(sql).toContain("COLUMN_NAME = 'releasedAt') = 0");
    expect(sql).toContain("ADD COLUMN `releasedAt` BIGINT NULL");
    expect(sql).not.toMatch(/DROP|DELETE FROM|UPDATE |NOT NULL/i);
  });
});

describe("my own history on My Profile", () => {
  it("returns the person's warnings, coaching, adherence and quality — from their login only", async () => {
    tables.set(workforceAgents, [{ id: 30, openId: "login-tl", traineeCode: "T-30", fullName: "Ahmed", employeeType: "team_lead", joinDate: "2025-01-01", promotedAt: 1 }]);
    tables.set(agentWarnings, [{ id: 1, warningType: "written", reason: "Late", issuedAt: 5 }]);
    tables.set(coachingSessions, [{ id: 2, sessionDate: "2025-06-01", sessionType: "Quality Coaching" }]);
    tables.set(agentViolations, [{ id: 3, category: "attendance", type: "lateness" }, { id: 4, category: "quality", type: "wrong_disposition" }]);
    const h = (await appRouter.createCaller(staff("team_lead", ["/my-profile"], "login-tl")).employees.myHistory())!;
    expect(h.employee).toMatchObject({ traineeCode: "T-30", promotedAt: 1 });
    expect(h.warnings).toHaveLength(1);
    expect(h.coaching).toHaveLength(1);
    expect(h.adherence.map(v => v.id)).toEqual([3]);
    expect(h.quality.map(v => v.id)).toEqual([4]);
  });

  it("a login with no employee record gets nothing", async () => {
    tables.set(workforceAgents, []);
    expect(await appRouter.createCaller(staff("hr")).employees.myHistory()).toBeNull();
  });

  it("takes no input, matches on the permanent id or staff code, and leaves out money and internal notes", () => {
    const src = read("./routers.ts");
    const fn = src.slice(src.indexOf("async function ownHistoryForLogin("), src.indexOf("const payrollV2Router = router({"));
    expect(fn).toContain("const me = await ownWorkforceRowForLogin(openId);");
    expect(fn).toContain("or(eq(coachingSessions.workforceAgentId, me.id), eq(coachingSessions.agentCode, me.traineeCode))");
    expect(fn).toContain("or(eq(agentViolations.workforceAgentId, me.id), eq(agentViolations.agentCode, me.traineeCode))");
    expect(fn).not.toMatch(/\.crdts\b/);            // a dialer number can be reused by someone else
    expect(fn).not.toMatch(/bonusAmount|deduction|agentWarnings\.note/);
    expect(src).toContain("myHistory: staffProcedure.query(({ ctx }) => ownHistoryForLogin(ctx.user?.openId)),");
  });

  it("is a self-service call: allowed with My Profile, and it opens nothing else", async () => {
    const { moduleAccessAllowed, SELF_SERVICE_PROCEDURES } = await import("./_core/modulePermissions");
    expect(SELF_SERVICE_PROCEDURES.has("employees.myHistory")).toBe(true);
    expect(moduleAccessAllowed({ role: "team_lead", permissions: ["/my-profile"] }, "employees.myHistory")).toBe(true);
    expect(moduleAccessAllowed({ role: "team_lead", permissions: ["/my-profile"] }, "employees.linkLogin")).toBe(false);
  });

  it("My Profile shows the card with a real error state", () => {
    const page = read("../client/src/pages/MyProfile.tsx");
    expect(page).toContain("<MyHistorySection />");
    expect(page).toContain("trpc.employees.myHistory.useQuery");
    expect(page).toContain("Your history could not be loaded.");
    expect(page).toContain("including your time as an agent");
  });
});

describe("the team is picked at hiring", () => {
  const training = read("../client/src/pages/Training.tsx");
  const routers = read("./routers.ts");
  it("the transfer form offers Tanis (default) and the client's teams, and sends the choice", () => {
    expect(training).toContain('id="transfer-team"');
    expect(training).toContain('<option value="">Tanis (default)</option>');
    expect(training).toContain("trpc.teams.list.useQuery({ clientId: transferClient?.id ?? 0 }");
    expect(training).toContain("teamId: !transferIsPositionBased && transferForm.teamId ? Number(transferForm.teamId) : undefined,");
  });
  it("picking a team fills in its team lead and off days, and changing client clears the team", () => {
    expect(training).toContain("teamLeader: team?.teamLeader ? team.teamLeader : f.teamLeader,");
    expect(training).toContain("offDay1: team?.offDay1 != null ? String(team.offDay1) : f.offDay1,");
    expect(training).toContain('setTransferForm(f => ({ ...f, campaignId: v, jobTitle: "", teamId: "" }))');
  });
  it("on the server a new agent takes the team's team lead and off days only where the form left them blank", () => {
    const create = routers.slice(routers.indexOf("      // Batch 45: an agent hired straight into a team"), routers.indexOf("      await createWorkforceAgent(input);\n      // Auto-create leave balance"));
    expect(create).toContain("if (!input.teamLeader && fromTeam.teamLeader) input.teamLeader = fromTeam.teamLeader;");
    expect(create).toContain("if (input.offDay1 === undefined && fromTeam.offDay1 !== undefined) {");
    expect(create.length).toBeGreaterThan(300);
  });
});
