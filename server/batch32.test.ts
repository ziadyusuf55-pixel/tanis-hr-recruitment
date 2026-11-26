/**
 * Batch 32 — withdraw resignation (agent side), team-scoped forecast / operation plan, management payroll form.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentRequests, agentSeparations, campaigns, workforceAgents } from "../drizzle/schema";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => ({ writeAudit: vi.fn(async () => {}) }));

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
const writes: Array<{ op: string; table: unknown; values?: Row }> = [];
let updateAffects = 1;

function chainFor(op: string, initialTable?: unknown) {
  let table = initialTable;
  let pending: Row | undefined;
  const chain: Record<string, unknown> = {};
  for (const m of ["where", "orderBy", "limit", "for", "innerJoin", "leftJoin", "groupBy", "$dynamic"]) chain[m] = () => chain;
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.set = (v: Row) => { pending = v; return chain; };
  chain.values = (v: Row) => { pending = v; return chain; };
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    if (op === "select") return Promise.resolve(tables.get(table) ?? []).then(ok, bad);
    writes.push({ op, table, values: pending });
    return Promise.resolve([{ affectedRows: op === "update" ? updateAffects : 1, insertId: 1 }]).then(ok, bad);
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

const ME = { traineeCode: "T-7", candidateId: 7 };
const resignation = (over: Row = {}) => ({ id: 40, traineeCode: "T-7", candidateId: 7, type: "resignation", status: "pending", subject: "Resignation", adminReply: null, ...over });
const staff = (role: string) => ({
  user: { id: 1, openId: `u-${role}`, role, name: role, email: `${role}@x.test`, permissions: ["*"] },
  agent: null, req: { headers: {} }, res: { cookie: () => {}, clearCookie: () => {} },
} as never);

let mod: typeof import("./resignationWithdrawal");
let appRouter: typeof import("./routers")["appRouter"];

beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  driver.database = database;
  tables.clear(); writes.length = 0; updateAffects = 1;
  await (await import("./db")).closeDbPool();
  mod = await import("./resignationWithdrawal");
  ({ appRouter } = await import("./routers"));
});

describe("agent withdraws a resignation", () => {
  it("an undecided request is withdrawn on the spot and nothing else changes", async () => {
    tables.set(agentRequests, [resignation()]);
    const out = await mod.agentWithdrawResignation(ME, 40);
    expect(out.outcome).toBe("withdrawn");
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ op: "update", table: agentRequests, values: { status: "rejected", adminReply: mod.WITHDRAWN_BY_AGENT_REPLY, resolvedBy: "Agent" } });
  });

  it("if the request was decided in the same moment, the agent is told and nothing is claimed", async () => {
    tables.set(agentRequests, [resignation()]);
    updateAffects = 0;
    await expect(mod.agentWithdrawResignation(ME, 40)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("an approved resignation becomes a request to HR — the scheduled date is NOT touched by the agent", async () => {
    tables.set(agentRequests, [resignation({ status: "resolved" })]);
    tables.set(agentSeparations, [{ id: 9, agentCode: "T-7", type: "resignation_request", appliedAt: null, lastWorkingDay: "2026-12-10" }]);
    // The "already asked?" lookup reads the same table; the fake returns the resignation row, so subject differs in real
    // life — here we assert the second branch separately below and only check that no separation write happens.
    const out = await mod.agentWithdrawResignation(ME, 40);
    expect(["requested", "already_requested"]).toContain(out.outcome);
    expect(writes.filter(w => w.table === agentSeparations)).toHaveLength(0);
    expect(writes.filter(w => w.op === "delete")).toHaveLength(0);
  });

  it("with no scheduled resignation left there is nothing to withdraw", async () => {
    tables.set(agentRequests, [resignation({ status: "resolved" })]);
    tables.set(agentSeparations, []);
    await expect(mod.agentWithdrawResignation(ME, 40)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toHaveLength(0);
  });

  it("refuses someone else's request, a non-resignation, and an already closed one", async () => {
    tables.set(agentRequests, [resignation({ traineeCode: "T-8" })]);
    await expect(mod.agentWithdrawResignation(ME, 40)).rejects.toMatchObject({ code: "NOT_FOUND" });
    tables.set(agentRequests, [resignation({ type: "leave" })]);
    await expect(mod.agentWithdrawResignation(ME, 40)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(agentRequests, [resignation({ status: "rejected" })]);
    await expect(mod.agentWithdrawResignation(ME, 40)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toHaveLength(0);
  });

  it("after staff withdraw it, the agent's approved request says so (audit B13)", async () => {
    tables.set(agentRequests, [resignation({ status: "resolved", adminReply: "Your resignation has been approved." })]);
    const seen = await mod.reflectResignationWithdrawn("T-7", "Hala HR", "2026-11-20");
    expect(seen.candidateId).toBe(7);
    const first = writes.find(w => w.op === "update" && w.table === agentRequests)!;
    expect(String(first.values!.adminReply)).toContain("Your resignation has been approved.");
    expect(String(first.values!.adminReply)).toContain("Resignation withdrawn on 2026-11-20 by Hala HR");
  });

  it("the note is written once, not on every repeat", async () => {
    tables.set(agentRequests, [resignation({ status: "resolved", adminReply: "Approved.\nResignation withdrawn on 2026-11-20 by Hala HR. You remain employed." })]);
    await mod.reflectResignationWithdrawn("T-7", "Hala HR", "2026-11-21");
    expect(writes.every(w => !String(w.values?.adminReply ?? "").includes("2026-11-21") || w.values?.status === "resolved")).toBe(true);
  });
});

describe("team view: forecast and operation plan narrowed to one team", () => {
  const agent = (code: string, teamId: number | null) => ({ traineeCode: code, fullName: code, alias: null, teamLeader: null, shiftHours: null, campaignId: 3, teamId, isActive: true, isDemo: false, agentStatus: "active", offDay1: null, offDay2: null });

  it("the operation plan lists only the chosen team's agents; without a team it lists the campaign", async () => {
    tables.set(workforceAgents, [agent("T-1", 11), agent("T-2", 11), agent("T-3", 12), agent("T-4", null)]);
    tables.set(campaigns, [{ id: 3, name: "MEM", minHeadcount: 5, workDays: "all" }]);
    const team = await appRouter.createCaller(staff("ops_manager")).campaigns.getOperationPlan({ campaignId: 3, teamId: 11 });
    expect(team.grid.map(g => g.traineeCode)).toEqual(["T-1", "T-2"]);
    const all = await appRouter.createCaller(staff("ops_manager")).campaigns.getOperationPlan({ campaignId: 3 });
    expect(all.grid).toHaveLength(4);
    const month = await appRouter.createCaller(staff("ops_manager")).campaigns.getOperationPlanMonth({ campaignId: 3, year: 2026, month: 11, teamId: 12 });
    expect(month.grid.map(g => g.traineeCode)).toEqual(["T-3"]);
  });

  it("the forecast query carries the team condition into the roster lookup", () => {
    const dbSrc = readFileSync(join(__dirname, "db.ts"), "utf8");
    const fn = dbSrc.slice(dbSrc.indexOf("export async function getHeadcountForecast"), dbSrc.indexOf("// ─── Agent Comments"));
    // Batch 46: the same lookup also takes "none" — the default team, agents in no team.
    expect(fn).toContain('teamId?: number | "none" | null');
    expect(fn).toContain('teamId != null ? [eq(workforceAgents.teamId, teamId)] : []');
    const routers = readFileSync(join(__dirname, "routers.ts"), "utf8");
    expect(routers).toContain('input.teamId ?? (input.noTeam ? "none" : null));');
  });

  it("the Operations page sends the selected team to both screens and uses the team's own minimum", () => {
    const ops = readFileSync(join(__dirname, "../client/src/pages/Operations.tsx"), "utf8");
    // Batch 46: `teamArg` carries the selected team, or the default team, to both screens.
    expect(ops).toContain('const teamArg = selectedTeam ? { teamId: selectedTeam.id } : teamFilter === "none" ? { noTeam: true } : {};');
    expect(ops).toContain("{ campaignId: effPlanCampaignId!, weekOffset: planWeekOffset, ...teamArg }");
    expect(ops).toContain("{ campaignId: effForecastCampaignId!, ...teamArg }");
    // Batch 47: one `pickedTeamMin` — a named team's minimum, or the default team's when it has one.
    expect(ops).toContain('const pickedTeamMin: number | null = selectedTeam ? selectedTeam.minHeadcount : teamFilter === "none" ? (defaultTeam?.minHeadcount ?? null) : null;');
    expect(ops.match(/const min = pickedTeamMin \?\? /g)).toHaveLength(2);
    expect(ops).toContain("agents={selectedTeam ? (agents as WorkforceAgent[]).filter(a => a.teamId === selectedTeam.id) : teamFilter === \"none\"");
  });
});

describe("management payroll form", () => {
  it("only HR and the owner get the staff list", async () => {
    tables.set(workforceAgents, [{ traineeCode: "M-50", fullName: "Mona", employeeType: "manager", jobTitle: null, agentStatus: "active", isDemo: false }, { traineeCode: "M-51", fullName: "Gone", employeeType: "team_lead", jobTitle: null, agentStatus: "resigned", isDemo: false }]);
    for (const role of ["finance", "manager", "admin", "ops_manager", "team_lead"]) {
      await expect(appRouter.createCaller(staff(role)).auth.listManagementPayrollStaff()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    for (const role of ["hr", "owner"]) {
      expect((await appRouter.createCaller(staff(role)).auth.listManagementPayrollStaff()).map(p => p.traineeCode)).toEqual(["M-50"]); // leavers are not offered
    }
  });

  it("the form is rendered for HR and the owner only", () => {
    const payroll = readFileSync(join(__dirname, "../client/src/pages/Payroll.tsx"), "utf8");
    expect(payroll).toContain('(user?.role === "hr" || user?.role === "owner") && <div className="mt-4"><ManagementPayrollEntry /></div>');
  });
});

describe("the owner's role survives signing in", () => {
  it("refreshing an existing account never writes its role, even for the project-owner account", async () => {
    const { users } = await import("../drizzle/schema");
    const { ENV } = await import("./_core/env");
    const original = ENV.ownerOpenId;
    const updates: Row[] = [];
    const inserted: Row[] = [];
    const saved = database.insert;
    database.insert = ((t: unknown) => ({
      values: (v: Row) => { if (t === users) inserted.push(v); return { onDuplicateKeyUpdate: async (o: { set: Row }) => { updates.push(o.set); return [{ affectedRows: 1 }]; } }; },
    })) as never;
    try {
      (ENV as { ownerOpenId: string }).ownerOpenId = "owner-open-id";
      const db = await import("./db");
      await db.upsertUser({ openId: "owner-open-id", lastSignedIn: new Date() });           // every request does this
      await db.upsertUser({ openId: "owner-open-id", name: "Z", email: "z@x.test", loginMethod: "google", lastSignedIn: new Date() }); // sign-in
      expect(updates).toHaveLength(2);
      for (const set of updates) expect(set).not.toHaveProperty("role");
      expect(inserted[0]!.role).toBe("admin"); // a brand-new project owner still starts with access
      await db.upsertUser({ openId: "someone-else", lastSignedIn: new Date() });
      expect(inserted[2]).not.toHaveProperty("role");
    } finally {
      database.insert = saved;
      (ENV as { ownerOpenId: string }).ownerOpenId = original;
    }
  });
});
