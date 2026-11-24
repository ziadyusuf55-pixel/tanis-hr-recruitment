/**
 * Batch 39 — teams under a campaign (owner decision 23 Nov 2026): each team has its own team lead and weekly off
 * days; agents with no team are the default team ("Tanis"); campaigns are shown side by side with their teams and
 * the weekly plan.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { teams, workforceAgents } from "../drizzle/schema";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
const audit = vi.hoisted(() => ({ writeAudit: vi.fn(async (..._a: unknown[]) => true) }));
const agentUpdates = vi.hoisted(() => ({ calls: [] as Array<[string, Record<string, unknown>]> }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => audit);
vi.mock("./db", async importOriginal => ({
  ...await importOriginal<typeof import("./db")>(),
  updateWorkforceAgent: vi.fn(async (code: string, data: Record<string, unknown>) => { agentUpdates.calls.push([code, data]); }),
}));

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
const writes: Array<{ op: string; table: unknown; values?: Row }> = [];
let failFullTeamSelect = false;
function chainFor(op: string, initialTable?: unknown, shaped = false) {
  let table = initialTable;
  let payload: Row | undefined;
  const chain: Record<string, unknown> = {};
  for (const m of ["where", "orderBy", "limit", "for", "innerJoin", "leftJoin", "groupBy"]) chain[m] = () => chain;
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.set = (v: Row) => { payload = v; return chain; };
  chain.values = (v: Row) => { payload = v; return chain; };
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    if (op === "select") {
      if (table === teams && !shaped && failFullTeamSelect) return Promise.reject(new Error("Unknown column 'teamLeader' in 'field list'")).then(ok, bad);
      return Promise.resolve(tables.get(table) ?? []).then(ok, bad);
    }
    writes.push({ op, table, values: payload });
    return Promise.resolve([{ affectedRows: 1, insertId: 77 }]).then(ok, bad);
  };
  return chain;
}
const database = {
  select: (shape?: unknown) => chainFor("select", undefined, shape !== undefined),
  insert: (t: unknown) => chainFor("insert", t), update: (t: unknown) => chainFor("update", t), delete: (t: unknown) => chainFor("delete", t),
  execute: async () => [[]],
  transaction: async (fn: (tx: unknown) => unknown) => fn(database),
};
const staff = (role: string) => ({ user: { id: 1, openId: "me", role, name: role, email: `${role}@x.test`, permissions: ["*"] }, agent: null, req: { headers: {} }, res: { cookie: () => {}, clearCookie: () => {} } } as never);

let appRouter: typeof import("./routers")["appRouter"];
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  driver.database = database;
  tables.clear(); writes.length = 0; agentUpdates.calls.length = 0; failFullTeamSelect = false; audit.writeAudit.mockClear();
  const db = await import("./db");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
});

describe("team defaults — the rule", () => {
  it("off days must be real, different, and the second needs a first", async () => {
    const { assertTeamOffDays } = await import("./teamDefaults");
    expect(() => assertTeamOffDays(5, 6)).not.toThrow();
    expect(() => assertTeamOffDays(5, null)).not.toThrow();
    expect(() => assertTeamOffDays(null, null)).not.toThrow();
    expect(() => assertTeamOffDays(5, 5)).toThrow(/different/);
    expect(() => assertTeamOffDays(null, 6)).toThrow(/first off day/);
    expect(() => assertTeamOffDays(7, null)).toThrow();
  });

  it("an agent receives what the team has set, and nothing the team left blank", async () => {
    const { agentChangesFromTeam } = await import("./teamDefaults");
    expect(agentChangesFromTeam({ teamLeader: "Mona", offDay1: 5, offDay2: 6 })).toEqual({ teamLeader: "Mona", offDay1: 5, offDay2: 6 });
    expect(agentChangesFromTeam({ teamLeader: " ", offDay1: null, offDay2: null })).toEqual({});
    expect(agentChangesFromTeam({ teamLeader: "Mona" })).toEqual({ teamLeader: "Mona" });
    // a one-off-day team clears a leftover second off day on the agent
    expect(agentChangesFromTeam({ offDay1: 5, offDay2: null })).toEqual({ offDay1: 5, offDay2: null });
  });

  it("planned per weekday counts everyone who is not off that day", async () => {
    const { plannedPerWeekday } = await import("./teamDefaults");
    expect(plannedPerWeekday([{ offDay1: 5, offDay2: 6 }, { offDay1: 5, offDay2: null }, { offDay1: 0, offDay2: 1 }])).toEqual([2, 2, 3, 3, 3, 1, 2]);
    expect(plannedPerWeekday([])).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
});

describe("teams on the server", () => {
  const team = (over: Row = {}) => ({ id: 3, name: "HTG", clientId: 1, campaignId: 10, minHeadcount: 4, notes: null, isActive: true, teamLeader: "Mona", offDay1: 5, offDay2: 6, ...over });

  it("creating a team saves its team lead and off days; impossible off days are refused before saving", async () => {
    await expect(appRouter.createCaller(staff("hr")).teams.create({ name: "HTG", campaignId: 10, minHeadcount: 4, teamLeader: "Mona", offDay1: 5, offDay2: 5 }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toHaveLength(0);
    const src = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
    const create = src.slice(src.indexOf("  create: opsWriteProcedure\n    .input(z.object({\n      name: z.string().trim().min(1).max(255), clientId"), src.indexOf("  update: opsWriteProcedure\n    .input(z.object({\n      id: z.number().int().positive(), name: z.string().trim()"));
    expect(create).toContain("teamLeader: z.string().trim().max(255).nullable().optional()");
    expect(create.indexOf("assertTeamOffDays(input.offDay1, input.offDay2)")).toBeLessThan(create.indexOf("tx.insert(teams)"));
  });

  it("joining a team brings its team lead and off days", async () => {
    tables.set(teams, [team()]);
    const res = await appRouter.createCaller(staff("ops_manager")).teams.assignAgent({ traineeCode: "T-1", teamId: 3 });
    expect(agentUpdates.calls).toEqual([["T-1", { teamId: 3, teamLeader: "Mona", offDay1: 5, offDay2: 6 }]]);
    expect(res.inherited.sort()).toEqual(["offDay1", "offDay2", "teamLeader"]);
  });

  it("a team with nothing set changes only the team; leaving a team changes only the team", async () => {
    tables.set(teams, [team({ teamLeader: null, offDay1: null, offDay2: null })]);
    await appRouter.createCaller(staff("hr")).teams.assignAgent({ traineeCode: "T-1", teamId: 3 });
    await appRouter.createCaller(staff("hr")).teams.assignAgent({ traineeCode: "T-1", teamId: null });
    expect(agentUpdates.calls).toEqual([["T-1", { teamId: 3 }], ["T-1", { teamId: null }]]);
  });

  it("apply to the team updates every current member and skips people who have left", async () => {
    tables.set(teams, [team()]);
    tables.set(workforceAgents, [{ traineeCode: "T-1", agentStatus: "active" }, { traineeCode: "T-2", agentStatus: "frozen" }, { traineeCode: "T-3", agentStatus: "resigned" }]);
    expect(await appRouter.createCaller(staff("manager")).teams.applyDefaults({ id: 3 })).toEqual({ ok: true, updated: 2 });
    expect(agentUpdates.calls.map(c => c[0])).toEqual(["T-1", "T-2"]);
    expect(agentUpdates.calls[0]![1]).toEqual({ teamLeader: "Mona", offDay1: 5, offDay2: 6 });
    expect(audit.writeAudit.mock.calls.some(c => JSON.stringify(c).includes("apply_team_defaults"))).toBe(true);
  });

  it("apply is refused when the team has nothing set, and for roles that cannot manage teams", async () => {
    tables.set(teams, [team({ teamLeader: null, offDay1: null, offDay2: null })]);
    await expect(appRouter.createCaller(staff("hr")).teams.applyDefaults({ id: 3 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(teams, [team()]);
    for (const role of ["team_lead", "finance", "bd", "it"]) {
      await expect(appRouter.createCaller(staff(role)).teams.applyDefaults({ id: 3 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(agentUpdates.calls).toHaveLength(0);
  });

  it("the team list still loads if the new columns have not been added to the database yet", async () => {
    tables.set(teams, [{ id: 3, name: "HTG", clientId: 1, campaignId: 10, minHeadcount: 4, notes: null, isActive: true }]);
    failFullTeamSelect = true;
    const rows = await appRouter.createCaller(staff("team_lead")).teams.list();
    expect(rows).toEqual([expect.objectContaining({ id: 3, name: "HTG", teamLeader: null, offDay1: null, offDay2: null })]);
  });

  it("the migration only adds three optional columns and is safe to run twice", () => {
    const sql = readFileSync(new URL("../drizzle/0039_team_lead_off_days.sql", import.meta.url), "utf8");
    for (const col of ["teamLeader", "offDay1", "offDay2"]) {
      expect(sql).toContain(`COLUMN_NAME = '${col}') = 0`);
      expect(sql).toContain(`ADD COLUMN \`${col}\``);
    }
    expect(sql).not.toMatch(/DROP|DELETE FROM|UPDATE /i);
    expect(sql).not.toMatch(/NOT NULL/);
  });
});

describe("Operations screen", () => {
  // Batch 41 replaced the per-campaign cards with one box per TEAM; these cover what Batch 39 added and kept.
  const page = readFileSync(new URL("../client/src/pages/Operations.tsx", import.meta.url), "utf8");
  const cards = readFileSync(new URL("../client/src/components/TeamsOverview.tsx", import.meta.url), "utf8");
  it("shows the boxes side by side above the tabs, for campaign-based clients", () => {
    expect(page).toContain("<TeamsOverview");
    expect(page.indexOf("<TeamsOverview")).toBeLessThan(page.indexOf("{/* Tabs */}"));
    expect(cards).toContain("md:grid-cols-2 xl:grid-cols-3");
  });
  it("agents in no team are the default team, by name", () => {
    expect(cards).toContain('export const DEFAULT_TEAM_NAME = "Tanis"');
    expect(page).not.toMatch(/>No team </);
    expect(page.match(/\{DEFAULT_TEAM_NAME\}/g)!.length).toBeGreaterThanOrEqual(2);
  });
  it("a box shows team lead, off days, headcount against minimum and a number for each weekday", () => {
    expect(cards).toContain('TL: {box.lead ?? "not set"} · Off: {box.off}');
    expect(cards).toContain("plannedPerWeekday(members)");
    expect(cards).toContain('onPickTeam(picked ? "all" : box.filter)');
  });
  it("the two weekday calculations agree", async () => {
    const server = (await import("./teamDefaults")).plannedPerWeekday;
    const client = (await import("../client/src/components/TeamsOverview")).plannedPerWeekday;
    const sample = [{ offDay1: 5, offDay2: 6 }, { offDay1: 0, offDay2: null }, { offDay1: null, offDay2: null }];
    expect(client(sample)).toEqual(server(sample));
  });
  it("the team dialog has team lead, two off days and the apply-to-agents choice", () => {
    for (const id of ['id="team-lead"', 'id="team-off1"', 'id="team-off2"']) expect(page).toContain(id);
    expect(page).toContain("Also give this team lead and these off days to the agents already in the team.");
    expect(page).toContain("trpc.teams.applyDefaults.useMutation");
  });
});
