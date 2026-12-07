/**
 * Batch 47 — owner decisions of 25 Nov 2026:
 *   a rejection or blacklist needs a reason from a list AND notes · weekly client feedback per agent (Quantum) ·
 *   an Appraisals page · the default team (Tanis) has its own settings · leave carries over with HR approval only.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appraisals, campaigns, clientFeedback, clients, defaultTeamSettings, leaveBalances, leaveCarryOvers, leavePolicies, teams, workforceAgents } from "../drizzle/schema";
import { BLACKLIST_REASONS, REJECT_REASONS, decisionProblem, decisionText } from "../shared/decisionReasons";
import { carryLimit, carryProblem, unusedAnnual } from "../shared/leaveCarryOver";
import { canAccessPath } from "../client/src/lib/roleTabs";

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
const staff = (role: string, permissions: unknown = ["*"], openId = "writer") => ({ user: { id: 1, openId, role, name: `The ${role}`, email: `${role}@x.test`, permissions }, agent: null, req: { headers: {} }, res } as never);
const agent = (traineeCode: string) => ({ user: null, agent: { traineeCode, mustChangePassword: false }, req: { headers: {} }, res } as never);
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

describe("a rejection or a blacklist needs a reason AND notes", () => {
  it("the rule: a reason from that decision's list, and real notes", () => {
    expect(decisionProblem("rejected", undefined, "Did not show up twice")).toMatch(/reason/i);
    expect(decisionProblem("rejected", "no_show", "")).toMatch(/notes/i);
    expect(decisionProblem("rejected", "no_show", "   ok ")).toMatch(/notes/i); // too short to mean anything
    expect(decisionProblem("rejected", "misconduct", "Did not show up twice")).toMatch(/reason/i); // a blacklist reason
    expect(decisionProblem("rejected", "no_show", "Did not show up twice")).toBeNull();
    expect(decisionProblem("blacklisted", "fraud", "Faked the ID photo")).toBeNull();
    expect(decisionText("rejected", "no_show", " Did not show up twice ")).toBe("No-show — Did not show up twice");
    expect(REJECT_REASONS.some(r => r.code === "other")).toBe(true);
    expect(BLACKLIST_REASONS.some(r => r.code === "other")).toBe(true);
  });

  it("the server refuses a rejection without them — the screen cannot be bypassed", async () => {
    const hr = appRouter.createCaller(staff("hr"));
    await expect(hr.candidates.updateStatus({ id: 1, status: "rejected" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(hr.candidates.updateStatus({ id: 1, status: "rejected", detail: "Did not show up twice" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(hr.candidates.updateStatus({ id: 1, status: "rejected", reasonCode: "no_show" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(hr.candidates.updateStatus({ id: 1, status: "blacklisted", detail: "Faked the ID photo" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(hr.candidates.blacklist({ id: 1, reason: "Faked the ID photo" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(hr.candidates.blacklist({ id: 1, reason: "Faked the ID photo", reasonCode: "no_show" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toHaveLength(0);
  });

  it("every screen that rejects or blacklists asks for both", () => {
    for (const page of ["Candidates", "CandidateDetail", "Training"]) {
      const src = read(`../client/src/pages/${page}.tsx`);
      expect(src, page).toContain("DecisionReasonSelect");
      expect(src, page).toContain("decisionProblem(");
      expect(src, page).toContain("reasonCode");
    }
    // The candidate page used to blacklist on one click.
    expect(read("../client/src/pages/CandidateDetail.tsx")).toContain("confirmBlacklist");
  });
});

describe("client feedback — weekly, per agent", () => {
  const worker = { id: 40, traineeCode: "Q-1", fullName: "Sara Adel", jobTitle: "Dispatcher", agentStatus: "active", isDemo: false, employeeType: "agent", campaignName: "Quantum", clientId: 7 };

  it("an entry is filed under the Monday of its week", async () => {
    const { mondayOf } = await import("./routers");
    expect(mondayOf("2026-11-25")).toBe("2026-11-23"); // a Wednesday
    expect(mondayOf("2026-11-23")).toBe("2026-11-23");
    expect(mondayOf("2026-11-29")).toBe("2026-11-23"); // Sunday closes the week
    expect(mondayOf("2026-11-30")).toBe("2026-11-30");
  });

  it("saving writes one entry for that agent and week, and logs it", async () => {
    tables.set(workforceAgents, [worker]);
    const out = await appRouter.createCaller(staff("ops_manager")).clientFeedback.save({ clientId: 7, workforceAgentId: 40, weekOf: "2026-11-25", sentiment: "positive", feedback: " Client praised her call handling " });
    expect(out).toEqual({ ok: true, saved: true });
    const w = writes.find(x => x.table === clientFeedback)!;
    expect(w.op).toBe("insert");
    expect(w.values).toMatchObject({ clientId: 7, workforceAgentId: 40, weekOf: "2026-11-23", sentiment: "positive", feedback: "Client praised her call handling", writtenByName: "The ops_manager" });
    expect(JSON.stringify(audit.writeAudit.mock.calls)).toContain("client_feedback_create");
  });

  it("saving again that week updates the same entry; clearing the text removes it", async () => {
    tables.set(workforceAgents, [worker]);
    tables.set(clientFeedback, [{ id: 3 }]);
    const hr = appRouter.createCaller(staff("hr"));
    await hr.clientFeedback.save({ clientId: 7, workforceAgentId: 40, weekOf: "2026-11-23", sentiment: "needs_improvement", feedback: "Slow on updates" });
    expect(writes[0]).toMatchObject({ op: "update", table: clientFeedback });
    expect(await hr.clientFeedback.save({ clientId: 7, workforceAgentId: 40, weekOf: "2026-11-23", feedback: "  " })).toEqual({ ok: true, saved: false });
    expect(writes[1]).toMatchObject({ op: "delete", table: clientFeedback });
  });

  it("feedback is never filed under a client the agent does not work for", async () => {
    tables.set(workforceAgents, [worker]);
    await expect(appRouter.createCaller(staff("hr")).clientFeedback.save({ clientId: 8, workforceAgentId: 40, weekOf: "2026-11-23", feedback: "x" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(workforceAgents, []);
    await expect(appRouter.createCaller(staff("hr")).clientFeedback.save({ clientId: 7, workforceAgentId: 40, weekOf: "2026-11-23", feedback: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(writes).toHaveLength(0);
  });

  it("who writes it: HR, managers, operations managers and team leads — not finance, IT or recruiters", async () => {
    tables.set(workforceAgents, [worker]);
    for (const role of ["finance", "it", "recruiter"]) {
      await expect(appRouter.createCaller(staff(role)).clientFeedback.week({ clientId: 7, weekOf: "2026-11-23" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(appRouter.createCaller(staff(role)).clientFeedback.save({ clientId: 7, workforceAgentId: 40, weekOf: "2026-11-23", feedback: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    const week = await appRouter.createCaller(staff("team_lead")).clientFeedback.week({ clientId: 7, weekOf: "2026-11-25" });
    expect(week.weekOf).toBe("2026-11-23");
    expect(week.agents.map(a => a.fullName)).toEqual(["Sara Adel"]);
  });

  it("an agent reads only their own, from the portal session — never by an id they send", async () => {
    tables.set(workforceAgents, [{ id: 40 }]);
    tables.set(clientFeedback, [{ id: 3, weekOf: "2026-11-23", sentiment: "positive", feedback: "Great week" }]);
    expect(await appRouter.createCaller(agent("Q-1")).clientFeedback.mine()).toHaveLength(1);
    await expect(appRouter.createCaller(staff("hr")).clientFeedback.mine()).rejects.toBeTruthy();
    const src = read("./routers.ts");
    const mine = src.slice(src.indexOf("  mine: agentProcedure\n    .query"), src.indexOf("\n});", src.indexOf("  mine: agentProcedure\n    .query")));
    expect(mine).toContain("eq(workforceAgents.traineeCode, ctx.agent.traineeCode)");
    expect(mine).not.toContain("input");
    expect(mine).not.toContain("writtenByName"); // the agent sees what the client said, not who typed it
    expect(read("../client/src/pages/AgentPortal.tsx")).toContain("trpc.clientFeedback.mine.useQuery");
  });

  it("the page opens on Quantum and is reachable from the Operations menu", () => {
    const page = read("../client/src/pages/ClientFeedback.tsx");
    expect(page).toContain("/quantum/i.test(c.name)");
    expect(page).toContain("trpc.clientFeedback.save.useMutation");
    expect(read("../client/src/App.tsx")).toContain("/client-feedback");
    expect(canAccessPath("ops_manager", "/client-feedback")).toBe(true);
    expect(canAccessPath("team_lead", "/client-feedback", ["/client-feedback"])).toBe(true);
  });
});

describe("the Appraisals page", () => {
  it("lists every appraisal for HR and managers only", async () => {
    tables.set(appraisals, [{ id: 5, title: "Annual appraisal", employeeName: "Ahmed Mahfouz", releasedAt: null }]);
    expect(await appRouter.createCaller(staff("hr")).appraisals.listAll()).toHaveLength(1);
    expect(await appRouter.createCaller(staff("manager")).appraisals.listAll()).toHaveLength(1);
    for (const role of ["team_lead", "ops_manager", "finance", "it", "recruiter"]) {
      await expect(appRouter.createCaller(staff(role)).appraisals.listAll()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("the page writes, releases and deletes, and never offers the writer themselves", () => {
    const page = read("../client/src/pages/Appraisals.tsx");
    for (const call of ["appraisals.listAll.useQuery", "appraisals.create.useMutation", "appraisals.setReleased.useMutation", "appraisals.delete.useMutation"]) expect(page).toContain(`trpc.${call}`);
    expect(page).toContain("e.openId !== me?.openId");
    expect(page).toContain("Held — not visible to them");
    expect(read("../client/src/App.tsx")).toContain('"/appraisals"');
    expect(canAccessPath("hr", "/appraisals")).toBe(true);
    expect(canAccessPath("team_lead", "/appraisals")).toBe(false);
  });
});

describe("the default team (Tanis) has its own settings", () => {
  const input = { clientId: 1, minHeadcount: 12, teamLeader: "Amr Hassan", offDay1: 5, offDay2: 6 };

  it("nothing saved reads as not set", async () => {
    expect(await appRouter.createCaller(staff("team_lead")).teams.defaultSettings({ clientId: 1 })).toBeNull();
    tables.set(defaultTeamSettings, [{ clientId: 1, minHeadcount: 12, teamLeader: "Amr Hassan", offDay1: 5, offDay2: null, updatedAt: 1 }]);
    expect(await appRouter.createCaller(staff("team_lead")).teams.defaultSettings({ clientId: 1 })).toEqual({ clientId: 1, minHeadcount: 12, teamLeader: "Amr Hassan", offDay1: 5, offDay2: null });
  });

  it("saving stores them and, unless asked, touches no agent", async () => {
    tables.set(clients, [{ id: 1 }]);
    tables.set(workforceAgents, [{ traineeCode: "T-1", teamId: null, agentStatus: "active", isDemo: false }]);
    const out = await appRouter.createCaller(staff("ops_manager")).teams.saveDefaultSettings(input);
    expect(out).toEqual({ ok: true, updated: 0 });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ op: "insert", table: defaultTeamSettings });
    expect(writes[0]!.values).toMatchObject({ clientId: 1, minHeadcount: 12, teamLeader: "Amr Hassan", offDay1: 5, offDay2: 6 });
    expect(JSON.stringify(audit.writeAudit.mock.calls)).toContain("save_default_team_settings");
  });

  it("'apply' gives them to the agents in no team — not to another team's agents, leavers or demo accounts", async () => {
    tables.set(clients, [{ id: 1 }]);
    tables.set(campaigns, [{ id: 3, clientId: 1 }]);
    tables.set(teams, []);
    tables.set(workforceAgents, [
      { traineeCode: "T-1", teamId: null, agentStatus: "active", isDemo: false },
      { traineeCode: "T-2", teamId: 9, agentStatus: "active", isDemo: false },      // in HTG
      { traineeCode: "T-3", teamId: null, agentStatus: "resigned", isDemo: false },
      { traineeCode: "T-4", teamId: null, agentStatus: "active", isDemo: true },
    ]);
    const out = await appRouter.createCaller(staff("ops_manager")).teams.saveDefaultSettings({ ...input, applyToAgents: true });
    expect(out).toEqual({ ok: true, updated: 1 });
    const agentWrites = writes.filter(w => w.table === workforceAgents);
    expect(agentWrites).toHaveLength(1);
    expect(agentWrites[0]!.values).toMatchObject({ teamLeader: "Amr Hassan", offDay1: 5, offDay2: 6 });
  });

  it("impossible off days and unknown clients are refused; recruiters and finance cannot save", async () => {
    tables.set(clients, [{ id: 1 }]);
    await expect(appRouter.createCaller(staff("ops_manager")).teams.saveDefaultSettings({ ...input, offDay1: 5, offDay2: 5 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(appRouter.createCaller(staff("ops_manager")).teams.saveDefaultSettings({ ...input, offDay1: null, offDay2: 5 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(clients, []);
    await expect(appRouter.createCaller(staff("ops_manager")).teams.saveDefaultSettings(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (const role of ["recruiter", "finance", "it"]) await expect(appRouter.createCaller(staff(role)).teams.saveDefaultSettings(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toHaveLength(0);
  });

  it("an agent moved back to the default team takes its team lead and off days", async () => {
    tables.set(workforceAgents, [{ traineeCode: "T-2", campaignId: 3, teamId: 9 }]);
    tables.set(campaigns, [{ id: 3, clientId: 1 }]);
    tables.set(defaultTeamSettings, [{ clientId: 1, minHeadcount: null, teamLeader: "Amr Hassan", offDay1: 5, offDay2: 6, updatedAt: 1 }]);
    const out = await appRouter.createCaller(staff("ops_manager")).teams.assignAgent({ traineeCode: "T-2", teamId: null });
    expect(out.inherited.sort()).toEqual(["offDay1", "offDay2", "teamLeader"]);
  });

  it("the code keeps working before the table exists", async () => {
    const { defaultTeamFor, isMissingTable } = await import("./defaultTeam");
    const missing = Object.assign(new Error("Failed query"), { cause: { message: "Table 'hub.default_team_settings' doesn't exist" } });
    expect(isMissingTable(missing, "default_team_settings")).toBe(true);
    expect(isMissingTable(new Error("Connection lost"), "default_team_settings")).toBe(false);
    const broken = { select: () => { throw missing; } };
    expect(await defaultTeamFor(broken, 1)).toBeNull();
    await expect(defaultTeamFor({ select: () => { throw new Error("Connection lost"); } }, 1)).rejects.toThrow("Connection lost");
  });

  it("the Tanis box shows them, has Edit, and the plan uses its minimum", () => {
    const boxes = read("../client/src/components/TeamsOverview.tsx");
    expect(boxes).toContain("min: defaultTeam?.minHeadcount ?? null");
    expect(boxes).toContain("defaultTeam?.teamLeader?.trim() || commonLead(inNoTeam)");
    const ops = read("../client/src/pages/Operations.tsx");
    expect(ops).toContain("trpc.teams.defaultSettings.useQuery");
    expect(ops).toContain("<DefaultTeamDialog");
    expect(read("../client/src/components/DefaultTeamDialog.tsx")).toContain("trpc.teams.saveDefaultSettings.useMutation");
  });
});

describe("leave carries over with HR approval only", () => {
  const on = { carryOverEnabled: true, carryOverMaxDays: 5 };
  const person = { traineeCode: "T-1", fullName: "Sara Adel", employeeType: "agent", campaignId: 3, agentStatus: "active", isDemo: false, openId: null };

  it("the rule: never more than the unused days, never more than the policy, nothing when the policy is off", () => {
    expect(unusedAnnual({ annualTotal: 21, annualUsed: 15 })).toBe(6);
    expect(unusedAnnual({ annualTotal: 5, annualUsed: 9 })).toBe(0);
    expect(unusedAnnual(null)).toBe(0);
    expect(carryLimit(6, on)).toBe(5);
    expect(carryLimit(3, on)).toBe(3);
    expect(carryLimit(6, { carryOverEnabled: true, carryOverMaxDays: 0 })).toBe(6); // 0 = no cap
    expect(carryLimit(6, { carryOverEnabled: false, carryOverMaxDays: 5 })).toBe(0);
    expect(carryLimit(6, null)).toBe(0);
    expect(carryProblem(5, 6, on)).toBeNull();
    expect(carryProblem(6, 6, on)).toMatch(/at most 5/);
    expect(carryProblem(4, 3, on)).toMatch(/Only 3 unused/);
    expect(carryProblem(1, 6, { carryOverEnabled: false })).toMatch(/switched off/);
    expect(carryProblem(0, 6, { carryOverEnabled: false })).toBeNull(); // removing is always allowed
    expect(carryProblem(1.5, 6, on)).toMatch(/whole number/);
  });

  it("HR sees unused days, the most that can be carried, and what is approved — only people with something to carry", async () => {
    tables.set(leaveBalances, [{ id: 9, traineeCode: "T-1", year: 2026, annualTotal: 21, annualUsed: 15 }, { id: 10, traineeCode: "T-2", year: 2026, annualTotal: 21, annualUsed: 21 }]);
    tables.set(leavePolicies, [{ clientId: null, ...on }]);
    tables.set(workforceAgents, [person, { ...person, traineeCode: "T-2", fullName: "Used It All" }, { ...person, traineeCode: "T-3", fullName: "Left", agentStatus: "resigned" }]);
    tables.set(campaigns, [{ id: 3, clientId: 1 }]);
    const out = await appRouter.createCaller(staff("hr")).leave.carryOverList({ fromYear: 2026 });
    expect(out.toYear).toBe(2027);
    expect(out.rows).toEqual([{ traineeCode: "T-1", fullName: "Sara Adel", employeeType: "agent", hasBalance: true, unused: 6, limit: 5, policyAllows: true, approved: null }]);
  });

  it("approving records the number and adds it to next year's annual leave", async () => {
    tables.set(workforceAgents, [person]);
    tables.set(campaigns, [{ id: 3, clientId: 1 }]);
    tables.set(leavePolicies, [{ clientId: 1, ...on }]);
    tables.set(leaveBalances, [{ id: 9, traineeCode: "T-1", annualTotal: 21, annualUsed: 15 }]);
    const out = await appRouter.createCaller(staff("hr")).leave.approveCarryOver({ traineeCode: "T-1", fromYear: 2025, days: 5 });
    expect(out).toMatchObject({ ok: true, before: 0, unused: 6, addedToNextYear: 5, nextYearReady: true });
    expect(writes.find(w => w.table === leaveBalances)!.values).toMatchObject({ annualTotal: 26 });
    expect(writes.find(w => w.table === leaveCarryOvers)).toMatchObject({ op: "insert" });
    expect(writes.find(w => w.table === leaveCarryOvers)!.values).toMatchObject({ traineeCode: "T-1", fromYear: 2025, days: 5, unusedAtApproval: 6, approvedByName: "The hr" });
    expect(JSON.stringify(audit.writeAudit.mock.calls)).toContain("leave_carry_over_approve");
  });

  it("changing an approval moves next year by the difference only; 0 removes it", async () => {
    tables.set(workforceAgents, [person]);
    tables.set(campaigns, [{ id: 3, clientId: 1 }]);
    tables.set(leavePolicies, [{ clientId: 1, ...on }]);
    tables.set(leaveBalances, [{ id: 9, traineeCode: "T-1", annualTotal: 26, annualUsed: 20 }]);
    tables.set(leaveCarryOvers, [{ id: 2, traineeCode: "T-1", fromYear: 2025, days: 5 }]);
    const hr = appRouter.createCaller(staff("hr"));
    expect(await hr.leave.approveCarryOver({ traineeCode: "T-1", fromYear: 2025, days: 3 })).toMatchObject({ before: 5, addedToNextYear: -2 });
    expect(writes.find(w => w.table === leaveBalances)!.values).toMatchObject({ annualTotal: 24 });
    expect(writes.find(w => w.table === leaveCarryOvers)).toMatchObject({ op: "update" });
    writes.length = 0;
    expect(await hr.leave.approveCarryOver({ traineeCode: "T-1", fromYear: 2025, days: 0 })).toMatchObject({ addedToNextYear: -5 });
    expect(writes.find(w => w.table === leaveCarryOvers)).toMatchObject({ op: "delete" });
  });

  it("refused: over the limit, policy off, your own, or by someone who is not HR / a manager", async () => {
    tables.set(workforceAgents, [person]);
    tables.set(campaigns, [{ id: 3, clientId: 1 }]);
    tables.set(leaveBalances, [{ id: 9, traineeCode: "T-1", annualTotal: 21, annualUsed: 15 }]);
    tables.set(leavePolicies, [{ clientId: 1, ...on }]);
    const hr = appRouter.createCaller(staff("hr"));
    await expect(hr.leave.approveCarryOver({ traineeCode: "T-1", fromYear: 2025, days: 6 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(leavePolicies, [{ clientId: 1, carryOverEnabled: false, carryOverMaxDays: 0 }]);
    await expect(hr.leave.approveCarryOver({ traineeCode: "T-1", fromYear: 2025, days: 1 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(leavePolicies, []); // no policy saved at all = off
    await expect(hr.leave.approveCarryOver({ traineeCode: "T-1", fromYear: 2025, days: 1 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(leavePolicies, [{ clientId: 1, ...on }]);
    tables.set(workforceAgents, [{ ...person, openId: "writer" }]);
    await expect(hr.leave.approveCarryOver({ traineeCode: "T-1", fromYear: 2025, days: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const role of ["team_lead", "ops_manager", "finance", "it", "recruiter"]) {
      await expect(appRouter.createCaller(staff(role)).leave.approveCarryOver({ traineeCode: "T-1", fromYear: 2025, days: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(appRouter.createCaller(staff(role)).leave.carryOverList({ fromYear: 2025 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(writes).toHaveLength(0);
  });

  it("setting up a year's balances includes the approved days — and nothing else adds them", () => {
    const src = read("./routers.ts");
    expect(src).toContain("const carried = await approvedCarryByCode(db, year - 1);");
    // Batch 63: the update path names the figure first so it can be checked against carried days before it is saved.
    expect(src.match(/proratedAnnual \+ \(carried\.get\(a\.traineeCode\) \?\? 0\)/g)).toHaveLength(2);
    // The only writers of the carry-over table are the approval itself.
    expect(src.match(/\.insert\(leaveCarryOvers\)/g)).toHaveLength(1);
    const page = read("../client/src/pages/LeaveManagement.tsx");
    expect(page).toContain("trpc.leave.approveCarryOver.useMutation");
    expect(page).toContain("Nothing carries by itself.");
  });
});

describe("the database statement", () => {
  it("creates the three tables only when missing and touches nothing else", () => {
    const sql = read("../drizzle/0043_batch47.sql");
    expect(sql.match(/CREATE TABLE IF NOT EXISTS/g)).toHaveLength(3);
    for (const t of ["client_feedback", "default_team_settings", "leave_carry_overs"]) expect(sql).toContain("`" + t + "`");
    expect(sql).not.toMatch(/\b(DROP|ALTER|UPDATE|DELETE|TRUNCATE)\b/);
  });
});
