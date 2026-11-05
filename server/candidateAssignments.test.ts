import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import {
  bulkAssignCandidates, bulkAssignClientInput, candidateAssignmentOptions,
  EMPTY_CANDIDATE_ASSIGNMENT, requireAllCandidateIds, requireCandidateAssignmentWriteRole,
  resolveCandidateAssignment, validateCandidateAssignment,
  type AssignmentLookup, type CandidateAssignment,
} from "./candidateAssignments";
import { activityLog, candidates, campaigns, clients, clientPositions } from "../drizzle/schema";

const rpc = vi.hoisted(() => ({
  bulk: vi.fn(async () => ({ updated: 1 })),
  options: vi.fn(async () => ({ clients: [], campaigns: [], positions: [] })),
  create: vi.fn(async () => ({ insertId: 1 })),
  update: vi.fn(async () => undefined),
}));
vi.mock("./db", async (original) => ({
  ...await original<typeof import("./db")>(),
  bulkAssignClient: rpc.bulk,
  getCandidateAssignmentOptions: rpc.options,
  createCandidate: rpc.create,
  updateCandidate: rpc.update,
  logActivity: vi.fn(async () => undefined),
}));
import { appRouter } from "./routers";

const current: CandidateAssignment = { targetClientId: 1, targetCampaignId: 10, targetPositionId: null };
const positionCurrent: CandidateAssignment = { targetClientId: 2, targetCampaignId: null, targetPositionId: 20 };
function lookup(overrides: Partial<AssignmentLookup> = {}): AssignmentLookup {
  return {
    client: vi.fn(async id => id === 1 || id === 2 ? { id, isActive: true, positionBased: id === 2 } : undefined),
    campaign: vi.fn(async id => id === 10 ? { id, clientId: 1, isActive: true } : undefined),
    position: vi.fn(async id => id === 20 ? { id, clientId: 2, isActive: true } : undefined),
    ...overrides,
  };
}
const ctx = (role: string) => ({
  user: { id: 1, openId: `u-${role}`, name: `Test ${role}`, email: `${role}@example.com`, role },
  agent: null, req: { headers: {}, protocol: "https" }, res: { clearCookie: vi.fn() },
} as never);
beforeEach(() => vi.clearAllMocks());

describe("assignment normalization and validation", () => {
  it("clears both subordinate targets when the client is removed", async () => {
    expect(resolveCandidateAssignment({ targetClientId: null, targetCampaignId: 10, targetPositionId: 20 }, current))
      .toEqual(EMPTY_CANDIDATE_ASSIGNMENT);
    const choices = lookup();
    await expect(validateCandidateAssignment({ targetClientId: null }, positionCurrent, choices)).resolves.toEqual(EMPTY_CANDIDATE_ASSIGNMENT);
    expect(choices.client).not.toHaveBeenCalled();
  });
  it("clears stale campaign/position on explicit client changes", () => {
    expect(resolveCandidateAssignment({ targetClientId: 2 }, current)).toEqual({ ...EMPTY_CANDIDATE_ASSIGNMENT, targetClientId: 2 });
    expect(resolveCandidateAssignment({ targetClientId: 1 }, positionCurrent)).toEqual({ ...EMPTY_CANDIDATE_ASSIGNMENT, targetClientId: 1 });
  });
  it("preserves same-client and unrelated edit targets", async () => {
    expect(resolveCandidateAssignment({}, current)).toEqual(current);
    expect(resolveCandidateAssignment({ targetClientId: 1 }, current)).toEqual(current);
    expect(resolveCandidateAssignment({ targetCampaignId: null }, current)).toEqual({ ...current, targetCampaignId: null });
    const choices = lookup({ client: vi.fn(async () => ({ id: 1, isActive: false, positionBased: false })) });
    await expect(validateCandidateAssignment({ ...current }, current, choices)).resolves.toEqual(current);
    expect(choices.client).not.toHaveBeenCalled(); // resubmitting a historical target must not block a notes edit
  });
  it("requires a client for subordinate selections", () => {
    expect(() => resolveCandidateAssignment({ targetCampaignId: 10 })).toThrow(/Select a client/);
    expect(() => resolveCandidateAssignment({ targetPositionId: 20 })).toThrow(/Select a client/);
  });
  it("rejects two subordinate targets, including a retained campaign", () => {
    expect(() => resolveCandidateAssignment({ targetClientId: 1, targetCampaignId: 10, targetPositionId: 20 })).toThrow(/not both/);
    expect(() => resolveCandidateAssignment({ targetPositionId: 20 }, current)).toThrow(/not both/);
  });
  it("accepts active owned campaigns and managed positions", async () => {
    await expect(validateCandidateAssignment(current, EMPTY_CANDIDATE_ASSIGNMENT, lookup())).resolves.toEqual(current);
    await expect(validateCandidateAssignment(positionCurrent, EMPTY_CANDIDATE_ASSIGNMENT, lookup())).resolves.toEqual(positionCurrent);
  });
  it("rejects wrong-client campaigns and positions", async () => {
    await expect(validateCandidateAssignment(current, EMPTY_CANDIDATE_ASSIGNMENT,
      lookup({ campaign: async id => ({ id, clientId: 2, isActive: true }) }))).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(validateCandidateAssignment(positionCurrent, EMPTY_CANDIDATE_ASSIGNMENT,
      lookup({ position: async id => ({ id, clientId: 1, isActive: true }) }))).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("rejects missing or inactive clients and subordinate choices", async () => {
    await expect(validateCandidateAssignment({ targetClientId: 99 }, EMPTY_CANDIDATE_ASSIGNMENT, lookup())).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(validateCandidateAssignment(current, EMPTY_CANDIDATE_ASSIGNMENT,
      lookup({ client: async id => ({ id, isActive: false, positionBased: false }) }))).rejects.toThrow(/active client/);
    await expect(validateCandidateAssignment({ ...current, targetCampaignId: 99 }, EMPTY_CANDIDATE_ASSIGNMENT, lookup())).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(validateCandidateAssignment({ ...positionCurrent, targetPositionId: 99 }, EMPTY_CANDIDATE_ASSIGNMENT, lookup())).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(validateCandidateAssignment(current, EMPTY_CANDIDATE_ASSIGNMENT,
      lookup({ campaign: async id => ({ id, clientId: 1, isActive: false }) }))).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(validateCandidateAssignment(positionCurrent, EMPTY_CANDIDATE_ASSIGNMENT,
      lookup({ position: async id => ({ id, clientId: 2, isActive: false }) }))).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("enforces campaign-based versus position-based client types", async () => {
    await expect(validateCandidateAssignment({ targetClientId: 2, targetCampaignId: 10 }, EMPTY_CANDIDATE_ASSIGNMENT, lookup())).rejects.toThrow(/uses managed positions/);
    await expect(validateCandidateAssignment({ targetClientId: 1, targetPositionId: 20 }, EMPTY_CANDIDATE_ASSIGNMENT, lookup())).rejects.toThrow(/uses campaigns/);
  });
  it("deduplicates candidate IDs and rejects any missing ID", () => {
    expect(requireAllCandidateIds([2, 1, 1], [{ id: 1 }, { id: 2 }])).toEqual([1, 2]);
    expect(() => requireAllCandidateIds([1, 2], [{ id: 1 }])).toThrow(/no longer exist/);
  });
  it.each([[], [0], [-1], [1.2], Array(501).fill(1)])("rejects invalid or oversized candidate ID arrays: %j", ids => {
    expect(bulkAssignClientInput.safeParse({ ids, targetClientId: 1 }).success).toBe(false);
  });
  it("requires an explicit bulk client and validates positive subordinate IDs", () => {
    expect(bulkAssignClientInput.safeParse({ ids: [1] }).success).toBe(false);
    expect(bulkAssignClientInput.safeParse({ ids: [1], targetClientId: 1, targetPositionId: 0 }).success).toBe(false);
    expect(bulkAssignClientInput.safeParse({ ids: Array(500).fill(1), targetClientId: null }).success).toBe(true);
  });
});

/** In-memory transaction double. No connection, environment, pool or production writes. */
function memoryDb(rows: Array<CandidateAssignment & { id: number }>, auditFails = false) {
  const state = { rows: rows.map(row => ({ ...row })), logs: [] as Array<Record<string, unknown>>, commits: 0, rollbacks: 0, updates: 0 };
  const clientRows = [{ id: 1, isActive: true, positionBased: false }, { id: 2, isActive: true, positionBased: true }];
  const campaignRows = [{ id: 10, clientId: 1 }];
  const positionRows = [{ id: 20, clientId: 2, isActive: true }];
  const db = {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const draft = state.rows.map(row => ({ ...row }));
      const logs: Array<Record<string, unknown>> = [];
      const tx = {
        select: () => {
          let table: unknown;
          let selectedIds: number[] = [];
          const chain: Record<string, unknown> = {};
          chain.from = (value: unknown) => { table = value; return chain; };
          chain.where = (condition: SQL) => { selectedIds = new MySqlDialect().sqlToQuery(condition).params as number[]; return chain; };
          for (const name of ["orderBy", "for", "limit"]) chain[name] = () => chain;
          chain.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
            Promise.resolve((table === candidates ? draft : table === clients ? clientRows : table === campaigns ? campaignRows : positionRows)
              .filter(row => selectedIds.includes(row.id)).map(row => ({ ...row }))).then(resolve, reject);
          return chain;
        },
        update: () => ({ set: (patch: CandidateAssignment) => ({ where: async (condition: SQL) => {
          state.updates++;
          const selectedIds = new MySqlDialect().sqlToQuery(condition).params as number[];
          for (const row of draft.filter(row => selectedIds.includes(row.id))) Object.assign(row, patch);
        } }) }),
        insert: (table: unknown) => ({ values: async (entries: Array<Record<string, unknown>>) => {
          expect(table).toBe(activityLog);
          if (auditFails) throw new Error("audit insert failed");
          logs.push(...entries);
        } }),
      };
      try {
        const result = await fn(tx);
        state.rows = draft;
        state.logs = logs;
        state.commits++;
        return result;
      } catch (error) { state.rollbacks++; throw error; }
    },
  };
  return { db: db as never, state };
}

describe("atomic bulk assignment", () => {
  it("deduplicates IDs, updates in one transaction and logs each candidate", async () => {
    const { db, state } = memoryDb([{ id: 1, ...current }, { id: 2, ...current }]);
    await expect(bulkAssignCandidates(db, { ids: [2, 1, 1], ...positionCurrent }, "HR" )).resolves.toEqual({ updated: 2 });
    expect(state.commits).toBe(1);
    expect(state.updates).toBe(1);
    expect(state.rows.every(row => row.targetClientId === 2 && row.targetCampaignId === null && row.targetPositionId === 20)).toBe(true);
    expect(state.logs).toHaveLength(2);
    expect(state.logs[0]).toMatchObject({ action: "candidate_updated", performedBy: "HR", createdAt: expect.any(Date) });
    expect(JSON.parse(state.logs[0].detail as string)).toEqual({ before: current, after: positionCurrent });
  });
  it("aborts all writes if even one candidate is missing", async () => {
    const { db, state } = memoryDb([{ id: 1, ...current }]);
    await expect(bulkAssignCandidates(db, { ids: [1, 2], targetClientId: 2 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(state.updates).toBe(0);
    expect(state.logs).toEqual([]);
    expect(state.rows).toEqual([{ id: 1, ...current }]);
    expect(state.rollbacks).toBe(1);
  });
  it("validates every row before updating any", async () => {
    const { db, state } = memoryDb([{ id: 1, ...current }, { id: 2, ...current, targetCampaignId: 99 }]);
    // Same-client omission keeps each current campaign, so the second missing campaign fails strictly.
    await expect(bulkAssignCandidates(db, { ids: [1, 2], targetClientId: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(state.updates).toBe(0);
    expect(state.commits).toBe(0);
  });
  it("rolls back candidate changes when the audit insert fails", async () => {
    const { db, state } = memoryDb([{ id: 1, ...current }], true);
    await expect(bulkAssignCandidates(db, { ids: [1], ...positionCurrent })).rejects.toThrow(/audit insert failed/);
    expect(state.updates).toBe(1);
    expect(state.rows).toEqual([{ id: 1, ...current }]);
    expect(state.logs).toEqual([]);
    expect(state.commits).toBe(0);
    expect(state.rollbacks).toBe(1);
  });
  it("clears all targets with null client and clears stale targets on a client change", async () => {
    const clear = memoryDb([{ id: 1, ...positionCurrent }]);
    await bulkAssignCandidates(clear.db, { ids: [1], targetClientId: null });
    expect(clear.state.rows[0]).toMatchObject(EMPTY_CANDIDATE_ASSIGNMENT);
    const change = memoryDb([{ id: 1, ...current }]);
    await bulkAssignCandidates(change.db, { ids: [1], targetClientId: 2 });
    expect(change.state.rows[0]).toMatchObject({ ...EMPTY_CANDIDATE_ASSIGNMENT, targetClientId: 2 });
  });
  it("preserves heterogeneous same-client targets when subordinates are omitted", async () => {
    const { db, state } = memoryDb([{ id: 1, ...current }, { id: 2, ...current, targetCampaignId: null }]);
    await expect(bulkAssignCandidates(db, { ids: [1, 2], targetClientId: 1 })).resolves.toEqual({ updated: 2 });
    expect(state.rows[0]).toMatchObject(current);
    expect(state.rows[1]).toMatchObject({ ...current, targetCampaignId: null });
    expect(state.updates).toBe(2);
    expect(state.logs).toHaveLength(2);
  });
});

describe("RPC permission and compatibility contract", () => {
  it.each(["owner", "admin", "hr", "manager"])("allows recruitment writer %s", async role => {
    requireCandidateAssignmentWriteRole(role);
    await expect(appRouter.createCaller(ctx(role)).candidates.bulkAssignClient({ ids: [1], targetClientId: 1 })).resolves.toEqual({ updated: 1 });
    expect(rpc.bulk).toHaveBeenCalledWith({ ids: [1], targetClientId: 1 }, `Test ${role}`);
  });
  it.each(["user", "viewer", "finance", "bd", "ops_manager", "team_lead", "recruiter", "agent"])("denies non-writer %s", async role => {
    expect(() => requireCandidateAssignmentWriteRole(role)).toThrow();
    await expect(appRouter.createCaller(ctx(role)).candidates.bulkAssignClient({ ids: [1], targetClientId: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(rpc.bulk).not.toHaveBeenCalled();
  });
  it("rejects an agent-only session before any database work", async () => {
    const agentCtx = { ...ctx("hr"), user: null, agent: { traineeCode: "T-1", candidateId: 1 } } as never;
    await expect(appRouter.createCaller(agentCtx).candidates.bulkAssignClient({ ids: [1], targetClientId: null })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(rpc.bulk).not.toHaveBeenCalled();
  });
  it("exposes assignment options to assigned staff", async () => {
    await expect(appRouter.createCaller(ctx("finance")).candidates.assignmentOptions()).resolves.toEqual({ clients: [], campaigns: [], positions: [] });
    expect(rpc.options).toHaveBeenCalledOnce();
  });
  it("protects assignment fields on existing create/update from finance", async () => {
    const caller = appRouter.createCaller(ctx("finance")).candidates;
    await expect(caller.create({ name: "New", targetClientId: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.update({ id: 1, targetClientId: null })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(rpc.create).not.toHaveBeenCalled();
    expect(rpc.update).not.toHaveBeenCalled();
  });
  it("accepts nullable subordinate fields on create/update and leaves unrelated writes compatible", async () => {
    const caller = appRouter.createCaller(ctx("hr")).candidates;
    await caller.create({ name: "New", ...positionCurrent });
    expect(rpc.create).toHaveBeenCalledWith({ name: "New", ...positionCurrent });
    await caller.update({ id: 1, notes: "Keep target", ...current });
    expect(rpc.update).toHaveBeenCalledWith(1, { notes: "Keep target", ...current });
    await appRouter.createCaller(ctx("finance")).candidates.update({ id: 1, notes: "Existing unrelated edit" });
    expect(rpc.update).toHaveBeenCalledWith(1, { notes: "Existing unrelated edit" });
  });
});

describe("lean options and additive migration", () => {
  it("returns active options with only the requested columns, not workforce counts", async () => {
    const projections: Array<Record<string, unknown>> = [];
    const data = [[{ id: 1, name: "Apello", shortCode: "APE", colorHex: "#123456", isActive: true, positionBased: false }],
      [{ id: 10, name: "Campaign", clientId: 1 }], [{ id: 20, name: "Scheduler", clientId: 2, isActive: true }]];
    const tables: unknown[] = [];
    const fake = { select: (projection: Record<string, unknown>) => {
      const result = data[projections.length];
      projections.push(projection);
      const chain: Record<string, unknown> = {};
      chain.from = (table: unknown) => { tables.push(table); return chain; };
      for (const name of ["innerJoin", "where", "orderBy"]) chain[name] = () => chain;
      chain.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
      return chain;
    } };
    const result = await candidateAssignmentOptions(fake as never);
    expect(tables).toEqual([clients, campaigns, clientPositions]);
    expect(Object.keys(projections[0])).toEqual(["id", "name", "shortCode", "colorHex", "isActive", "positionBased"]);
    expect(Object.keys(projections[1])).toEqual(["id", "name", "clientId"]);
    expect(Object.keys(projections[2])).toEqual(["id", "name", "clientId", "isActive"]);
    expect(result.campaigns[0]).toEqual({ id: 10, name: "Campaign", clientId: 1, isActive: true });
  });
  it("only adds two nullable guarded columns without data updates or ledger changes", () => {
    const sql = readFileSync(new URL("../drizzle/0031_candidate_assignment_targets.sql", import.meta.url), "utf8");
    expect(sql.match(/ADD COLUMN/g)).toHaveLength(2);
    expect(sql.match(/information_schema\.COLUMNS/g)).toHaveLength(2);
    expect(sql).toContain("ADD COLUMN `targetCampaignId` int NULL");
    expect(sql).toContain("ADD COLUMN `targetPositionId` int NULL");
    expect(sql).not.toMatch(/\b(?:UPDATE|DELETE|DROP|INSERT)\s+(?:INTO\s+)?`|_hub_migrations|__drizzle_migrations/i);
  });
});
