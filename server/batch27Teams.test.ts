import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { appRouter } from "./routers";
import { getDb, updateWorkforceAgent, validateWorkforceTeam } from "./db";
import { writeAudit } from "./audit";
import type { TrpcContext } from "./_core/context";
import type { HubRole } from "./_core/trpc";
import {
  assertTeamAssignment,
  assertTeamCanBeDeleted,
  nextTeamId,
  type TeamAssignment,
} from "./teamAssignments";

// Keep the real router/middleware and pure validation helper. Every caller DB
// boundary and assignment/audit write is mocked: no production connections,
// even if somebody runs this file without unsetting DATABASE_URL.
vi.mock("./db", async importOriginal => {
  const actual = await importOriginal<typeof import("./db")>();
  return {
    ...actual,
    getDb: vi.fn().mockResolvedValue(null),
    updateWorkforceAgent: vi.fn().mockResolvedValue(undefined),
  };
});
vi.mock("./audit", () => ({ writeAudit: vi.fn().mockResolvedValue(undefined) }));

const team: TeamAssignment = { id: 27, campaignId: 10, clientId: 4, isActive: true };
const roles: HubRole[] = ["owner", "admin", "manager", "hr", "finance", "ops_manager", "team_lead", "bd", "user", "viewer"];
const writers: HubRole[] = ["owner", "admin", "manager", "hr", "ops_manager"];
const staff = roles.filter(role => role !== "user" && role !== "viewer");

function context(role: HubRole | null, permissions: unknown = ["*"]): TrpcContext {
  return {
    user: role === null ? null : {
      id: 1, openId: `batch27-${role}`, name: `Test ${role}`,
      email: `${role}@example.invalid`, loginMethod: "manus", role,
      sessionsRevokedAt: null, permissions,
      createdAt: new Date(0), updatedAt: new Date(0), lastSignedIn: new Date(0),
    },
    agent: null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: vi.fn(), cookie: vi.fn() } as unknown as TrpcContext["res"],
  };
}
const caller = (role: HubRole) => appRouter.createCaller(context(role));

/** Small queued Drizzle-shaped executor; all reads/writes stay in memory. */
function memoryDb(...results: unknown[][]) {
  const queue = [...results];
  const predicates: unknown[] = [];
  const locks: string[] = [];
  const db = {
    predicates,
    locks,
    select: vi.fn(() => {
      const rows = queue.shift();
      if (!rows) throw new Error("Unexpected mock SELECT: supply an explicit result");
      const query = {
        from: vi.fn(() => query),
        where: vi.fn((predicate: unknown) => { predicates.push(predicate); return query; }),
        for: vi.fn((mode: string) => { locks.push(mode); return query; }),
        limit: vi.fn(() => query),
        then: (resolve: (value: unknown[]) => unknown, reject?: (error: unknown) => unknown) => Promise.resolve(rows).then(resolve, reject),
      };
      return query;
    }),
    insert: vi.fn(() => ({ values: insertValues })),
    update: vi.fn(() => ({ set: updateValues })),
    delete: vi.fn(() => ({ where: deleteWhere })),
  };
  const insertValues = vi.fn().mockResolvedValue([{ insertId: 27 }]);
  const updateWhere = vi.fn().mockResolvedValue(undefined);
  const updateValues = vi.fn(() => ({ where: updateWhere }));
  const deleteWhere = vi.fn().mockResolvedValue(undefined);
  const transaction = vi.fn(async (run: (tx: typeof db) => unknown) => run(db));
  return { ...db, transaction, insertValues, updateValues, updateWhere, deleteWhere };
}
function useDb(db: ReturnType<typeof memoryDb>) {
  vi.mocked(getDb).mockResolvedValue(db as unknown as NonNullable<Awaited<ReturnType<typeof getDb>>>);
}
function validateWith(db: ReturnType<typeof memoryDb>, teamId: number | null | undefined, campaignId?: number | null) {
  return validateWorkforceTeam(db as unknown as Parameters<typeof validateWorkforceTeam>[0], teamId, campaignId);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockResolvedValue(null);
});

describe("Batch 27 assertTeamAssignment", () => {
  it("accepts only an active team with the agent's campaign and client", () => {
    expect(() => assertTeamAssignment(team, 10, 4)).not.toThrow();
  });
  it("reports a missing team as NOT_FOUND", () => {
    expect(() => assertTeamAssignment(undefined, 10, 4)).toThrow(expect.objectContaining({ code: "NOT_FOUND", message: "Team not found" }));
  });
  it("rejects inactive teams, even when campaign and client match", () => {
    expect(() => assertTeamAssignment({ ...team, isActive: false }, 10, 4)).toThrow(expect.objectContaining({ code: "BAD_REQUEST", message: "Team is inactive" }));
  });
  // Batch 41 (owner decision 24 Nov 2026): a team belongs to the CLIENT and holds agents from any of its campaigns.
  it.each([[11, 4], [null, 4], [undefined, 4], [0, 4]])("accepts any campaign of the team's client: campaign %s / client %s", (campaignId, clientId) => {
    expect(() => assertTeamAssignment(team, campaignId, clientId)).not.toThrow();
  });
  it.each([[10, 5], [11, 5], [10, null], [10, undefined]])("rejects another client: campaign %s / client %s", (campaignId, clientId) => {
    expect(() => assertTeamAssignment(team, campaignId, clientId)).toThrow(expect.objectContaining({
      code: "BAD_REQUEST", message: "Agent and team must belong to the same client",
    }));
  });
  it("accepts a client-level team that has no single campaign", () => {
    expect(() => assertTeamAssignment({ ...team, campaignId: null }, 10, 4)).not.toThrow();
  });
});

describe("Batch 27 nextTeamId", () => {
  const previous = { campaignId: 10, teamId: 27 };
  it.each([{}, { campaignId: 10 }, { teamId: undefined }, { campaignId: 10, teamId: undefined }])("retains team for an unchanged campaign: %j", change => {
    expect(nextTeamId(previous, change)).toBe(27);
  });
  // Batch 41: a team covers the whole client, so a change of campaign keeps it (the save drops it only when the
  // new campaign is under another client).
  it("keeps the team when moving campaigns and team is omitted", () => {
    expect(nextTeamId(previous, { campaignId: 11 })).toBe(27);
  });
  it("also keeps it on transfer when teamId is explicitly undefined", () => {
    expect(nextTeamId(previous, { campaignId: 11, teamId: undefined })).toBe(27);
  });
  it.each([{}, { campaignId: 10 }, { campaignId: 11 }])("explicit null unassigns, including during transfer: %j", change => {
    expect(nextTeamId(previous, { ...change, teamId: null })).toBeNull();
  });
  it("preserves an explicitly selected new team during a campaign transfer", () => {
    expect(nextTeamId(previous, { campaignId: 11, teamId: 28 })).toBe(28);
  });
  it("supports assigning and transferring a previously unassigned agent", () => {
    expect(nextTeamId({ campaignId: null, teamId: null }, { campaignId: 10 })).toBeNull();
    expect(nextTeamId({ campaignId: null, teamId: null }, { campaignId: 10, teamId: 27 })).toBe(27);
  });
  it("does not mutate the existing record or submitted patch", () => {
    const record = Object.freeze({ ...previous });
    const change = Object.freeze({ campaignId: 11 });
    expect(nextTeamId(record, change)).toBe(27);
    expect(record).toEqual(previous);
    expect(change).toEqual({ campaignId: 11 });
  });
});

describe("Batch 27 database assignment validation (in-memory reads)", () => {
  it("locks campaign, client and team for a valid assignment", async () => {
    const db = memoryDb([{ clientId: 4 }], [{ id: 4 }], [team]);
    await expect(validateWith(db, 27, 10)).resolves.toBeUndefined();
    expect(db.select).toHaveBeenCalledTimes(3);
    expect(db.locks).toEqual(["update", "update", "update"]);
  });
  it.each([null, undefined])("unassign/omitted team %s needs no team or campaign query", async teamId => {
    const db = memoryDb();
    await expect(validateWith(db, teamId, 10)).resolves.toBeUndefined();
    expect(db.select).not.toHaveBeenCalled();
  });
  it.each([
    { name: "missing team", rows: [], campaign: [{ clientId: 4 }], code: "NOT_FOUND" },
    { name: "inactive team", rows: [{ ...team, isActive: false }], campaign: [{ clientId: 4 }], code: "BAD_REQUEST" },
    { name: "different client", rows: [team], campaign: [{ clientId: 5 }], code: "BAD_REQUEST" },
    { name: "missing campaign", rows: [team], campaign: [], code: "BAD_REQUEST" },
  ])("rejects $name without a write", async ({ rows, campaign, code }) => {
    const db = campaign.length
      ? memoryDb(campaign, [{ id: campaign[0].clientId }], rows)
      : memoryDb(campaign, rows);
    await expect(validateWith(db, 27, 10)).rejects.toMatchObject({ code });
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
  });
  it("rejects assignment without an agent campaign", async () => {
    await expect(validateWith(memoryDb([team]), 27)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

const operations = {
  list: (c: ReturnType<typeof caller>) => c.teams.list({ campaignId: 10, clientId: 4 }),
  create: (c: ReturnType<typeof caller>) => c.teams.create({ name: "Team 27", campaignId: 10, clientId: 4, minHeadcount: 1 }),
  update: (c: ReturnType<typeof caller>) => c.teams.update({ id: 27, name: "Updated team" }),
  assignAgent: (c: ReturnType<typeof caller>) => c.teams.assignAgent({ traineeCode: "T-27", teamId: 27 }),
  delete: (c: ReturnType<typeof caller>) => c.teams.delete({ id: 27 }),
};
const allowed: Record<keyof typeof operations, HubRole[]> = {
  list: staff, create: writers, update: writers, assignAgent: writers, delete: ["owner", "admin"],
};

describe("Batch 27 actual team-router authorization matrix", () => {
  for (const operation of Object.keys(operations) as (keyof typeof operations)[]) {
    for (const role of roles) {
      it(`${role} -> teams.${operation} = ${allowed[operation].includes(role) ? "allowed" : "denied"}`, async () => {
        const result = operations[operation](caller(role));
        if (!allowed[operation].includes(role)) {
          await expect(result).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(getDb).not.toHaveBeenCalled();
          expect(updateWorkforceAgent).not.toHaveBeenCalled();
          expect(writeAudit).not.toHaveBeenCalled();
        } else if (operation === "list") {
          await expect(result).resolves.toEqual([]);
          expect(getDb).toHaveBeenCalled();
        } else if (operation === "assignAgent") {
          // Batch 39: the reply also lists what the agent inherited from the team (nothing here).
          await expect(result).resolves.toEqual({ ok: true, inherited: [] });
          expect(updateWorkforceAgent).toHaveBeenCalledWith("T-27", { teamId: 27 });
          expect(writeAudit).toHaveBeenCalled();
        } else {
          // Exact handler error proves authorization AND valid input parsing passed.
          await expect(result).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
          expect(getDb).toHaveBeenCalled();
        }
      });
    }
    it(`anonymous -> teams.${operation} = UNAUTHORIZED`, async () => {
      await expect(operations[operation](appRouter.createCaller(context(null)))).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(getDb).not.toHaveBeenCalled();
      expect(updateWorkforceAgent).not.toHaveBeenCalled();
    });
    it(`agent-only session -> teams.${operation} = UNAUTHORIZED`, async () => {
      const ctx = context(null);
      ctx.agent = { candidateId: 27, traineeCode: "T-27", issuedAt: Date.now() };
      await expect(operations[operation](appRouter.createCaller(ctx))).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(getDb).not.toHaveBeenCalled();
      expect(updateWorkforceAgent).not.toHaveBeenCalled();
    });
  }
  it.each(["list", "create", "update", "assignAgent", "delete"] as const)("revoked admin permissions deny teams.%s", async operation => {
    await expect(operations[operation](appRouter.createCaller(context("admin", null)))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getDb).not.toHaveBeenCalled();
    expect(updateWorkforceAgent).not.toHaveBeenCalled();
  });
  it("owner retains the existing revoked-permissions bypass", async () => {
    await expect(appRouter.createCaller(context("owner", null)).teams.list()).resolves.toEqual([]);
  });
  it("explicit null reaches the actual assignAgent handler as an unassign", async () => {
    await expect(caller("hr").teams.assignAgent({ traineeCode: "T-27", teamId: null })).resolves.toEqual({ ok: true, inherited: [] });
    expect(updateWorkforceAgent).toHaveBeenCalledWith("T-27", { teamId: null });
  });
  it.each([27, null, undefined])("inactive restoration passes teamId %s through the validated update helper", async teamId => {
    const db = memoryDb(
      [{ status: "hired" }], [],
      [{ candidateId: 27, fullName: "Inactive agent", alias: "Alias", campaignId: 10, agentStatus: "inactive", isActive: false }],
    );
    useDb(db);
    await expect(caller("hr").workforce.create({
      traineeCode: "T-27", candidateId: 27, fullName: "Restored agent", campaignId: 11, teamId,
    })).resolves.toEqual({ restored: true, traineeCode: "T-27" });
    expect(updateWorkforceAgent).toHaveBeenCalledWith("T-27", expect.objectContaining({
      campaignId: 11, teamId, isActive: true, agentStatus: "active",
    }));
    expect(db.update).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });
});

describe("Batch 27 team ownership and all-reference deletion guard", () => {
  it("derives client ownership from the selected campaign when creating", async () => {
    // Batch 41: the campaign only identifies the client; the team is saved under the client with a campaign LIST.
    const db = memoryDb([{ id: 10, clientId: 4 }], [{ id: 4 }], [{ id: 4 }], [{ id: 10, clientId: 4 }]);
    useDb(db);
    await expect(caller("hr").teams.create({ name: "  Team 27  ", campaignId: 10 })).resolves.toEqual({ id: 27 });
    expect(db.insertValues).toHaveBeenCalledWith({ name: "Team 27", campaignId: null, campaignIds: [10], clientId: 4, minHeadcount: 1 });
  });
  it("creates a client-level team with several campaigns, and refuses a campaign of another client", async () => {
    let db = memoryDb([{ id: 4 }], [{ id: 10, clientId: 4 }, { id: 11, clientId: 4 }]);
    useDb(db);
    await expect(caller("hr").teams.create({ name: "HTG", clientId: 4, campaignIds: [10, 11] })).resolves.toEqual({ id: 27 });
    expect(db.insertValues).toHaveBeenCalledWith({ name: "HTG", campaignId: null, campaignIds: [10, 11], clientId: 4, minHeadcount: 1 });
    db = memoryDb([{ id: 4 }], [{ id: 10, clientId: 4 }, { id: 99, clientId: 5 }]);
    useDb(db);
    await expect(caller("hr").teams.create({ name: "HTG", clientId: 4, campaignIds: [10, 99] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.insert).not.toHaveBeenCalled();
  });
  it("a team needs a client", async () => {
    const db = memoryDb();
    useDb(db);
    await expect(caller("hr").teams.create({ name: "HTG" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.insert).not.toHaveBeenCalled();
  });
  it.each([
    { name: "missing campaign", campaign: [], client: [], clientId: 4 },
    { name: "campaign without client", campaign: [{ id: 10, clientId: null }], client: [], clientId: 4 },
    { name: "missing client", campaign: [{ id: 10, clientId: 4 }], client: [], clientId: 4 },
    { name: "mismatched supplied client", campaign: [{ id: 10, clientId: 4 }], client: [{ id: 4 }], clientId: 5 },
  ])("creation rejects $name before insert/audit", async ({ campaign, client, clientId }) => {
    const db = memoryDb(campaign, client);
    useDb(db);
    await expect(caller("hr").teams.create({ name: "Team 27", campaignId: 10, clientId })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.insert).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });
  it.each([
    { name: "deactivating", patch: { isActive: false }, queue: [[team], [{ id: 4 }], [{ id: 10, clientId: 4 }], [{ id: 123 }]] },
    { name: "moving to another client", patch: { clientId: 5, campaignIds: [] as number[] }, queue: [[team], [{ id: 5 }], [{ id: 123 }]] },
  ])("linked agents prevent $name", async ({ patch, queue }) => {
    const db = memoryDb(...queue);
    useDb(db);
    await expect(caller("hr").teams.update({ id: 27, ...patch })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(db.update).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });
  it("allows renaming a linked team; a team saved the old way keeps its campaign as its list", async () => {
    const db = memoryDb([team], [{ id: 4 }], [{ id: 10, clientId: 4 }], [{ id: 123 }]);
    useDb(db);
    await expect(caller("hr").teams.update({ id: 27, name: "Renamed" })).resolves.toEqual({ ok: true });
    expect(db.updateValues).toHaveBeenCalledWith({ name: "Renamed", campaignId: null, campaignIds: [10], clientId: 4 });
  });
  it("a linked team's campaigns can be changed within its client (Batch 41)", async () => {
    const db = memoryDb([team], [{ id: 4 }], [{ id: 10, clientId: 4 }, { id: 11, clientId: 4 }], [{ id: 123 }]);
    useDb(db);
    await expect(caller("hr").teams.update({ id: 27, campaignIds: [10, 11] })).resolves.toEqual({ ok: true });
    expect(db.updateValues).toHaveBeenCalledWith({ campaignId: null, campaignIds: [10, 11], clientId: 4 });
  });
  it("allows moving an unlinked team to another client", async () => {
    const db = memoryDb([team], [{ id: 5 }], []);
    useDb(db);
    await expect(caller("hr").teams.update({ id: 27, clientId: 5, campaignIds: [] })).resolves.toEqual({ ok: true });
    expect(db.updateValues).toHaveBeenCalledWith({ clientId: 5, campaignId: null, campaignIds: [] });
  });
  it("allows deletion only when there are zero references", async () => {
    expect(() => assertTeamCanBeDeleted(0)).not.toThrow();
    const db = memoryDb([{ id: 27 }], []);
    useDb(db);
    await expect(caller("admin").teams.delete({ id: 27 })).resolves.toEqual({ ok: true });
    expect(db.delete).toHaveBeenCalledTimes(1);
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(db.locks).toEqual(["update", "update"]);
    expect(writeAudit).toHaveBeenCalled();
  });
  it.each([1, 2, 100])("helper blocks all %i references with an actionable count", count => {
    expect(() => assertTeamCanBeDeleted(count)).toThrow(expect.objectContaining({
      code: "PRECONDITION_FAILED", message: `Team has ${count} linked agent(s). Unassign all agents before deletion.`,
    }));
  });
  it.each([
    { name: "inactive agent", rows: [{ id: 1, isActive: false, agentStatus: "inactive" }] },
    { name: "former agent", rows: [{ id: 2, isActive: false, agentStatus: "resigned" }] },
    { name: "demo agent", rows: [{ id: 3, isDemo: true, agentStatus: "active" }] },
    { name: "mixed inactive/former/demo agents", rows: [{ id: 1, isActive: false }, { id: 2, agentStatus: "resigned" }, { id: 3, isDemo: true }] },
  ])("real deletion handler blocks $name before delete/audit", async ({ rows }) => {
    const db = memoryDb([{ id: 27 }], rows);
    useDb(db);
    await expect(caller("admin").teams.delete({ id: 27 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED", message: `Team has ${rows.length} linked agent(s). Unassign all agents before deletion.`,
    });
    expect(db.delete).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(db.locks).toEqual(["update", "update"]);
    // Prove the read includes former, inactive and demo agents: its only WHERE
    // condition is teamId, not isActive/agentStatus/isDemo or the filtered roster.
    const query = new MySqlDialect().sqlToQuery(db.predicates[1] as Parameters<MySqlDialect["sqlToQuery"]>[0]);
    expect(query.sql).toBe("`workforce_agents`.`teamId` = ?");
    expect(query.params).toEqual([27]);
  });
  it("missing team fails before reference counting or deletion", async () => {
    const db = memoryDb([]);
    useDb(db);
    await expect(caller("admin").teams.delete({ id: 27 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.select).toHaveBeenCalledTimes(1);
    expect(db.delete).not.toHaveBeenCalled();
  });
});

describe("Batch 27 workforce schema and scoped source wiring", () => {
  const dbSource = readFileSync(new URL("./db.ts", import.meta.url), "utf8");
  const routerSource = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
  const operationsSource = readFileSync(new URL("../client/src/pages/Operations.tsx", import.meta.url), "utf8");
  function section(source: string, start: string, end: string) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    expect(from, `missing section ${start}`).toBeGreaterThanOrEqual(0);
    expect(to, `missing boundary ${end}`).toBeGreaterThan(from);
    return source.slice(from, to);
  }
  const schemas = {
    create: appRouter._def.procedures["workforce.create"]._def.inputs[0] as { parse(value: unknown): Record<string, unknown> },
    update: appRouter._def.procedures["workforce.update"]._def.inputs[0] as { parse(value: unknown): Record<string, unknown> },
  };
  for (const operation of ["create", "update"] as const) {
    const required = operation === "create"
      ? { traineeCode: "T-27", candidateId: 27, fullName: "Test agent", campaignId: 10 }
      : { traineeCode: "T-27" };
    it.each([27, null, undefined])(`workforce.${operation} schema preserves teamId %s`, teamId => {
      const parsed = schemas[operation].parse({ ...required, teamId });
      expect(parsed.teamId).toBe(teamId);
    });
    it.each([0, -1, 1.5, "27"])(`workforce.${operation} schema rejects invalid teamId %s`, teamId => {
      expect(() => schemas[operation].parse({ ...required, teamId })).toThrow();
    });
  }
  it("returns teamId from the MAIN workforce list, not only the by-client helper", () => {
    const mainList = section(dbSource, "export async function listWorkforceAgents(", "function _wfFilterFormer");
    expect(mainList).toMatch(/teamId:\s*workforceAgents\.teamId/);
  });
  it("create and update validate and persist team changes in the same locked transaction", () => {
    const create = section(dbSource, "export async function createWorkforceAgent(", "export async function updateWorkforceAgent(");
    expect(create).toContain("await db.transaction");
    expect(create).toContain("await validateWorkforceTeam(tx, data.teamId, data.campaignId)");
    expect(create.indexOf("await validateWorkforceTeam")).toBeLessThan(create.indexOf("await tx.insert(workforceAgents)"));
    const update = section(dbSource, "export async function updateWorkforceAgent(", "export async function createSeparationRecord(");
    expect(update).toContain("await db.transaction");
    expect(update).toContain('.for("update")');
    expect(update).toContain("let teamId = nextTeamId(previous, data)");
    // Batch 41: an unchosen team is dropped only when the agent moved to another client's campaign.
    expect(update).toContain("if (data.teamId === undefined && teamId != null && !(await workforceTeamFitsCampaign(tx, teamId, data.campaignId ?? previous.campaignId))) teamId = null;");
    expect(update).toContain("await validateWorkforceTeam(tx, teamId, data.campaignId ?? previous.campaignId)");
    expect(update).toContain("await tx.update(workforceAgents).set({ ...data, teamId })");
    expect(update.indexOf("await validateWorkforceTeam")).toBeLessThan(update.indexOf("await tx.update(workforceAgents)"));
  });
  it("inactive restoration uses the validated helper instead of bypassing team validation", () => {
    const restore = section(routerSource, "if (ex.agentStatus !== \"inactive\")", "return { restored: true");
    expect(restore).toContain("await updateWorkforceAgent(input.traineeCode, {");
    expect(restore).toContain("teamId: input.teamId");
    expect(restore).not.toContain(".update(waTable)");
  });
  it("registers teams in the actual app router", () => {
    expect(routerSource).toContain("teams: teamsRouter");
  });
  it("team create/update/delete writes use locked transactions", () => {
    const teamsRouter = section(routerSource, "const teamsRouter = router({", "export const appRouter = router({");
    const create = section(teamsRouter, "create: opsWriteProcedure", "update: opsWriteProcedure");
    const update = section(teamsRouter, "update: opsWriteProcedure", "delete: adminProcedure");
    const deletion = section(teamsRouter, "delete: adminProcedure", "assignAgent: opsWriteProcedure");
    for (const write of [create, update, deletion]) expect(write).toContain("await db.transaction");
    expect(create).toContain("await teamOwner(tx,");
    expect(update).toContain("await teamOwner(tx,");
    expect(update).toContain('.for("update")');
    expect(deletion).toContain('.for("update")');
    expect(deletion).toContain("assertTeamCanBeDeleted(linked.length)");
  });
  it("campaign deletion and ownership changes block even empty/inactive teams", () => {
    const update = section(dbSource, "export async function updateCampaign(", "export async function deleteCampaign(");
    const deletion = section(dbSource, "export async function deleteCampaign(", "export async function listClients(");
    for (const guard of [update, deletion]) {
      expect(guard).toContain(".from(teams)");
      expect(guard).toContain(".where(eq(teams.campaignId, id))");
      expect(guard).toContain('code: "PRECONDITION_FAILED"');
      expect(guard).toContain('.for("update")');
      expect(guard).not.toContain("teams.isActive");
    }
    expect(update.indexOf('code: "PRECONDITION_FAILED"')).toBeLessThan(update.indexOf("await tx.update(campaigns)"));
    expect(deletion.indexOf('code: "PRECONDITION_FAILED"')).toBeLessThan(deletion.indexOf("await tx.delete(campaigns)"));
    const assign = section(dbSource, "export async function assignCampaignToClient(", "export async function listWorkforceAgentsByClient(");
    expect(assign).toContain("return updateCampaign(campaignId, { clientId })");
  });
  it("client deletion blocks teams linked by client or campaign before removing parents", () => {
    const deletion = section(routerSource, "const { clients: clT, campaigns: caT, clientPositions: cpT, workforceAgents: waT, teams: teamsT }", "assignCampaign: roleProcedure");
    expect(deletion).toContain(".from(teamsT)");
    expect(deletion).toContain("eq(teamsT.clientId, input.id)");
    expect(deletion).toContain("inArray(teamsT.campaignId, camps.map(c => c.id))");
    expect(deletion).toContain('if (team) throw new TRPCError({ code: "PRECONDITION_FAILED"');
    expect(deletion).not.toContain("teamsT.isActive");
    expect(deletion.indexOf("if (team) throw")).toBeLessThan(deletion.indexOf("await tx.delete(clT)"));
    expect(deletion.indexOf("if (team) throw")).toBeLessThan(deletion.indexOf("await tx.update(caT)"));
  });
  // Batch 41: the Teams list under the old tab is gone; the dialog sits at page level and manages the team.
  const dialog = () => section(operationsSource, "{/* Batch 41: the team dialog lives at page level", "{/* Tabs */}");
  it("offers the client's campaigns as a tick list and sends the client with the list", () => {
    const ui = dialog();
    expect(operationsSource).not.toContain("{/* ── Teams Section ── */}");
    expect(ui).not.toContain('id="team-campaign"');
    expect(ui).toContain("campaigns.filter(campaign => campaign.clientId === (editingTeam?.clientId ?? clientFilter))");
    expect(ui).toContain("clientId: teamClientId, campaignIds: teamForm.campaignIds");
    expect(ui).not.toContain("!teamForm.campaignId");
  });
  it("adds agents from any campaign of the client and takes them out with null", () => {
    const ui = dialog();
    expect(operationsSource).toContain("trpc.teams.assignAgent.useMutation");
    expect(operationsSource).toContain("utils.workforce.list.invalidate()");
    expect(ui).toContain("clientCampaignIds.includes(agent.campaignId)");
    expect(ui).not.toContain("agent.campaignId === team.campaignId");
    expect(ui).toContain("teamId: editingTeam.id");
    expect(ui).toContain("teamId: null");
  });
  it("uses an all-reference roster for deletion and offers only current, non-demo agents to add", () => {
    const ui = dialog();
    expect(operationsSource).toContain("trpc.workforce.list.useQuery({ includeFormer: true }");
    expect(ui).toContain("const members = teamRoster.filter(agent => agent.teamId === editingTeam.id)");
    expect(ui).toMatch(/const eligible = teamRoster\.filter\(agent => [^;]*agent\.agentStatus === "active"[^;]*!agent\.isDemo/);
    expect(ui).toContain("memberCount > 0");
    expect(ui).toContain("{editingTeam && canDeleteTeams &&");
  });
});
