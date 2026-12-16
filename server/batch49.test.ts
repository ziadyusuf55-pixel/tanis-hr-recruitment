/**
 * Batch 49 — owner decisions of 27 Nov 2026 and the independent audit of the same day (N01, N04, N06, N07, N08, C01):
 *   HR opens the full profile · management exits are for HR and the owner · team leads edit team lead, shift and
 *   off days only · employees with no dialer number show their pay history · a held appraisal is hidden from its
 *   subject · feedback is per client · carry-over only for a finished year · nobody decides their own leave.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appraisals, campaigns, clientFeedback, leaveBalances, leaveCarryOvers, leavePolicies, leaveRequests, workforceAgents } from "../drizzle/schema";
import { canAccessPath } from "../client/src/lib/roleTabs";
import { PROCEDURE_PAGES } from "../shared/procedurePages.generated";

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
const res = { cookie: () => {}, clearCookie: () => {} };
const staff = (role: string, openId = "writer") => ({ user: { id: 1, openId, role, name: `The ${role}`, email: `${role}@x.test`, permissions: ["*"] }, agent: null, req: { headers: {} }, res } as never);
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const logged = () => JSON.stringify(audit.writeAudit.mock.calls);
/** Two rows = "this login is linked to nobody in particular" for the fake, which ignores WHERE. */
const someoneElse = (over: Row = {}) => [
  { id: 9, traineeCode: "T-9", fullName: "Omar Said", agentStatus: "active", candidateId: 5, campaignId: 3, openId: "other-login", employeeType: "agent", ...over },
  { id: 10, traineeCode: "T-10", fullName: "Second Row", agentStatus: "active", candidateId: 6, campaignId: 3, openId: null, employeeType: "agent" },
];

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


describe("HR opens the full profile without the rest of Operations", () => {
  it("the profile has a second address under Agent Profiles, and its calls are allowed from there", () => {
    expect(read("../client/src/App.tsx")).toContain('<Route path="/agent-profiles/:code" component={() => <ProtectedRoute component={AgentProfilePage} />} />');
    expect(canAccessPath("hr", "/agent-profiles/T-9")).toBe(true);
    expect(canAccessPath("hr", "/operations/agents/T-9")).toBe(false); // unchanged: HR has no Operations by default
    const pages = PROCEDURE_PAGES as Record<string, readonly string[]>;
    expect(pages["workforce.getAgentFullProfile"]).toContain("/agent-profiles/_");
    expect(pages["workforce.getAgentFullProfile"]).toContain("/operations/agents/_");
    expect(read("../client/src/pages/ManagementProfiles.tsx")).toContain("`/agent-profiles/${encodeURIComponent(e.traineeCode)}`");
    expect(read("../client/src/pages/AgentProfileHR.tsx")).toContain("Open full profile");
  });

  it("an HR login limited to Agent Profiles can load a profile; one without it cannot", async () => {
    tables.set(workforceAgents, someoneElse());
    const limited = (pages: string[]) => ({ user: { id: 1, openId: "writer", role: "hr", name: "HR", email: "hr@x.test", permissions: pages }, agent: null, req: { headers: {} }, res } as never);
    await expect(appRouter.createCaller(limited(["/agent-profiles"])).workforce.getAgentFullProfile({ traineeCode: "T-9" })).resolves.toBeTruthy();
    await expect(appRouter.createCaller(limited(["/candidates"])).workforce.getAgentFullProfile({ traineeCode: "T-9" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("a management employee's exit is for HR and the owner", () => {
  const exit = { agentCode: "T-9", reason: "Three no-shows in May", reasonCode: "attendance" };

  it("managers and operations managers are refused; HR and the owner are not", async () => {
    tables.set(workforceAgents, someoneElse({ employeeType: "team_lead" }));
    for (const role of ["manager", "ops_manager"]) {
      await expect(appRouter.createCaller(staff(role)).separation.terminate(exit)).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("Only HR or the owner") });
      await expect(appRouter.createCaller(staff(role)).separation.resignOnSpot({ agentCode: "T-9", reason: "Moving to Cairo", reasonCode: "relocation" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(writes).toHaveLength(0);
    for (const role of ["hr", "owner"]) expect(await appRouter.createCaller(staff(role)).separation.terminate(exit)).toEqual({ success: true });
  });

  it("agents are still handled by managers and operations managers", async () => {
    tables.set(workforceAgents, someoneElse());
    for (const role of ["manager", "ops_manager"]) expect(await appRouter.createCaller(staff(role)).separation.terminate(exit)).toEqual({ success: true });
  });
});

describe("team leads change the team lead, shift and off days only", () => {
  it("the rule is one list, applied before anything is saved, and only to changed values", () => {
    const src = read("./routers.ts");
    expect(src).toContain('const TEAM_LEAD_EDITABLE = new Set(["teamLeader", "shiftHours", "offDay1", "offDay2"]);');
    const rule = src.indexOf('if (ctx.user?.role === "team_lead") {');
    expect(rule).toBeGreaterThan(src.indexOf("const _before = await getWorkforceAgentByCode(input.traineeCode);"));
    expect(rule).toBeLessThan(src.indexOf("const result = await updateWorkforceAgent(traineeCode, rest, numberNotes);"));
    // The profile's Edit Info form no longer sends an untouched nesting status.
    expect(read("../client/src/pages/AgentProfilePage.tsx")).toContain('?? "active") ? editForm.nestingStatus : undefined,');
  });
});

describe("employees with no dialer number", () => {
  it("their pay history is found by staff code", async () => {
    const src = read("./routers.ts");
    expect(src).toContain("?? (input.traineeCode ? await workforceIdByCode(db, input.traineeCode) : null);");
    const page = read("../client/src/pages/AgentProfilePage.tsx");
    expect(page).toContain("{ crdts, traineeCode },\n    { enabled: !!crdts || !!traineeCode }");
    expect(read("../client/src/pages/AgentProfileHR.tsx")).toContain("enabled: !!crdts || !!code");
    // No dialer number and no such employee: nothing, never somebody else's rows.
    tables.set(workforceAgents, []);
    expect(await appRouter.createCaller(staff("hr")).payrollV2.getAgentPayrollHistory({ crdts: "", traineeCode: "Q-404" })).toEqual([]);
  });
});

describe("a held appraisal is hidden from the person it is about (N01)", () => {
  const held = { id: 5, workforceAgentId: 9, title: "Annual appraisal", body: "PRIVATE_DRAFT", releasedAt: null };
  const released = { id: 6, workforceAgentId: 9, title: "Mid-year", body: "Released text", releasedAt: 1 };
  const mine = [{ id: 9, traineeCode: "T-9", fullName: "The HR", agentStatus: "active", openId: "writer", employeeType: "hr" }];

  it("on both management lists, for HR and for a manager", async () => {
    tables.set(appraisals, [held, released]);
    tables.set(workforceAgents, mine); // one row = this login's own record
    for (const role of ["hr", "manager"]) {
      const all = await appRouter.createCaller(staff(role)).appraisals.listAll();
      expect(all.map(a => a.id)).toEqual([6]);
      const forMe = await appRouter.createCaller(staff(role)).appraisals.listFor({ workforceAgentId: 9 });
      expect(JSON.stringify(forMe)).not.toContain("PRIVATE_DRAFT");
    }
  });

  it("the owner, and anyone it is not about, still see it", async () => {
    tables.set(appraisals, [held, released]);
    tables.set(workforceAgents, mine);
    expect(await appRouter.createCaller(staff("owner")).appraisals.listAll()).toHaveLength(2);
    tables.set(workforceAgents, someoneElse()); // this login is linked to nobody
    expect(await appRouter.createCaller(staff("hr")).appraisals.listAll()).toHaveLength(2);
    tables.set(workforceAgents, [{ ...mine[0], id: 44 }]); // linked to a different person
    expect(await appRouter.createCaller(staff("hr")).appraisals.listFor({ workforceAgentId: 9 })).toHaveLength(2);
  });
});

describe("client feedback is one note per client per week (N04)", () => {
  it("the existing note is looked up for THIS client, and the table is keyed per client", () => {
    const src = read("./routers.ts");
    expect(src).toContain("eq(clientFeedback.weekOf, weekOf), eq(clientFeedback.clientId, input.clientId));");
    expect(read("../drizzle/schema.ts")).toContain('uniqueIndex("client_feedback_agent_week_client").on(t.workforceAgentId, t.weekOf, t.clientId)');
    const sql = read("../drizzle/0044_client_feedback_per_client.sql");
    expect(sql).toContain("ADD UNIQUE KEY `client_feedback_agent_week_client` (`workforceAgentId`, `weekOf`, `clientId`)");
    expect(sql).toContain("DROP INDEX `client_feedback_agent_week`");
    expect(sql).not.toMatch(/\b(DROP TABLE|DELETE|UPDATE|TRUNCATE)\b/);
    expect(clientFeedback).toBeDefined();
  });
});

describe("carry-over is for a year that has ended (N06, N07)", () => {
  const thisYear = Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric" }).format(new Date()));
  const person = { traineeCode: "T-1", fullName: "Sara Adel", campaignId: 3, agentStatus: "active", isDemo: false, openId: null };
  beforeEach(() => {
    tables.set(workforceAgents, [person, { ...person, traineeCode: "T-2" }]);
    tables.set(campaigns, [{ id: 3, clientId: 1 }]);
    tables.set(leavePolicies, [{ clientId: 1, carryOverEnabled: true, carryOverMaxDays: 5 }]);
    tables.set(leaveBalances, [{ id: 9, traineeCode: "T-1", annualTotal: 21, annualUsed: 15, casualUsed: 0 }]);
  });

  it("the running year cannot be approved yet; last year can", async () => {
    const hr = appRouter.createCaller(staff("hr"));
    await expect(hr.leave.approveCarryOver({ traineeCode: "T-1", fromYear: thisYear, days: 5 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining(`1 January ${thisYear + 1}`) });
    expect(writes).toHaveLength(0);
    expect(await hr.leave.approveCarryOver({ traineeCode: "T-1", fromYear: thisYear - 1, days: 5 })).toMatchObject({ ok: true });
  });

  it("an approval made before this rule can still be removed", async () => {
    tables.set(leaveCarryOvers, [{ id: 2, traineeCode: "T-1", fromYear: thisYear, days: 5 }]);
    tables.set(leaveBalances, [{ id: 9, traineeCode: "T-1", annualTotal: 26, annualUsed: 0, casualUsed: 0 }]);
    expect(await appRouter.createCaller(staff("hr")).leave.approveCarryOver({ traineeCode: "T-1", fromYear: thisYear, days: 0 })).toMatchObject({ addedToNextYear: -5 });
  });

  it("a mass reset sets the BASE allowance and keeps the approved carry-over on top", async () => {
    tables.set(leaveCarryOvers, [{ traineeCode: "T-1", days: 5 }]);
    await appRouter.createCaller(staff("owner")).hr.massSetBalances({ year: thisYear, casualTotal: 6, annualTotal: 21 });
    const totals = writes.filter(w => w.table === leaveBalances).map(w => w.values!.annualTotal);
    expect(totals).toContain(26); // T-1: 21 + 5 carried
    expect(totals).toContain(21); // T-2: nothing carried
  });

  it("the screen offers finished years only", () => {
    const page = read("../client/src/pages/LeaveManagement.tsx");
    expect(page).toContain("[thisYear - 1, thisYear - 2].map(y =>");
    expect(page).toContain("useState(thisYear - 1);");
  });
});

describe("nobody decides their own leave (C01)", () => {
  it("a request filed from My Profile cannot be approved by the same login, through either route", async () => {
    tables.set(leaveRequests, [{ id: 31, traineeCode: "STAFF-writer", status: "pending" }]);
    tables.set(workforceAgents, someoneElse());
    const hr = appRouter.createCaller(staff("hr"));
    await expect(hr.hr.decideMyLeave({ id: 31, decision: "approved", leaveType: "annual" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(hr.leave.decide({ id: 31, status: "approved", leaveType: "annual" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(hr.leave.decide({ id: 31, status: "rejected" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toHaveLength(0);
  });

  it("nor one filed under the employee record linked to that login", async () => {
    tables.set(leaveRequests, [{ id: 32, traineeCode: "T-9", status: "pending" }]);
    tables.set(workforceAgents, [{ id: 9, traineeCode: "T-9", fullName: "The TL", agentStatus: "active", openId: "writer" }]);
    await expect(appRouter.createCaller(staff("team_lead")).leave.decide({ id: 32, status: "approved", leaveType: "annual" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toHaveLength(0);
  });

  it("the check runs before the decision in both routes, and the owner is the stated exception", () => {
    const src = read("./routers.ts");
    expect(src.match(/await assertNotOwnLeave\(ctx\.user, input\.id\);/g)).toHaveLength(2);
    expect(src).toContain('if (!user?.openId || user.role === "owner") return;');
  });
});

describe("the recruitment response rate uses one period (N08)", () => {
  it("all-time rejections are no longer added to a period's candidates", () => {
    const src = read("./routers.ts");
    expect(src).toContain("+ acceptedCount + whatsappGroupCount + periodRejected;");
    expect(src).not.toContain("+ acceptedCount + whatsappGroupCount + rejectedCount;");
  });
});
