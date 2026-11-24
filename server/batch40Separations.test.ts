/**
 * Batch 40 — leaving the company is one all-or-nothing save (audit of 18 Nov 2026, A12).
 * No database: the driver and ORM factory are replaced by an in-memory fake that records every write, knows whether
 * a write happened inside a transaction, and "rolls back" (forgets) a transaction's writes when it throws.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentCredentials, agentSeparations, candidates, exitProcess, workforceAgents } from "../drizzle/schema";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
const cache = vi.hoisted(() => ({ cleared: [] as string[] }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => ({ writeAudit: vi.fn(async () => true) }));
vi.mock("./_core/agentAuth", async importOriginal => ({
  ...await importOriginal<typeof import("./_core/agentAuth")>(),
  invalidateAgentSessionCache: (code: string) => { cache.cleared.push(code); },
}));

type Row = Record<string, unknown>;
type Write = { op: string; table: unknown; values?: Row; inTx: boolean };
const tables = new Map<unknown, Row[]>();
let committed: Write[] = [];
let outsideTx: Write[] = [];
let locks: unknown[] = [];
let failOn: { op: string; table: unknown } | null = null;
let depth = 0;
let pending: Write[] = [];

function chainFor(op: string, initialTable?: unknown) {
  let table = initialTable;
  let payload: Row | undefined;
  let locked = false;
  const chain: Record<string, unknown> = {};
  for (const m of ["where", "orderBy", "limit", "innerJoin", "leftJoin", "groupBy"]) chain[m] = () => chain;
  chain.for = () => { locked = true; return chain; };
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.set = (v: Row) => { payload = v; return chain; };
  chain.values = (v: Row) => { payload = v; return chain; };
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    if (op === "select") {
      if (locked) locks.push(table);
      return Promise.resolve(tables.get(table) ?? []).then(ok, bad);
    }
    if (failOn && failOn.op === op && failOn.table === table) return Promise.reject(new Error("simulated database failure")).then(ok, bad);
    const w: Write = { op, table, values: payload, inTx: depth > 0 };
    if (depth > 0) pending.push(w); else outsideTx.push(w);
    return Promise.resolve([{ affectedRows: 1, insertId: 77 }]).then(ok, bad);
  };
  return chain;
}
const database = {
  select: () => chainFor("select"),
  insert: (t: unknown) => chainFor("insert", t), update: (t: unknown) => chainFor("update", t), delete: (t: unknown) => chainFor("delete", t),
  execute: async () => [[]],
  transaction: async (fn: (tx: unknown) => unknown) => {
    depth++;
    const mine: Write[] = []; const outer = pending; pending = mine;
    try { const r = await fn(database); (depth === 1 ? committed : outer).push(...mine); return r; }
    finally { pending = outer; depth--; }
  },
};

let db: typeof import("./db");
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  driver.database = database;
  tables.clear(); committed = []; outsideTx = []; locks = []; failOn = null; depth = 0; pending = []; cache.cleared.length = 0;
  db = await import("./db");
  await db.closeDbPool();
});

const person = (over: Row = {}) => ({ id: 7, traineeCode: "T-7", candidateId: 70, agentStatus: "active", crdts: null, ...over });
const wrote = (op: string, table: unknown) => committed.filter(w => w.op === op && w.table === table);

describe.each([
  ["termination", (code: string) => db.terminateAgent(code, "No-show", "HR"), "terminated", "termination"],
  ["resignation on the spot", (code: string) => db.markAgentResignedOnSpot(code, "Left today", "HR"), "resigned", "on_spot"],
] as const)("%s", (_name, act, status, sepType) => {
  it("saves every part of the exit, all inside one transaction", async () => {
    tables.set(workforceAgents, [person()]); tables.set(exitProcess, []);
    await act("T-7");
    expect(outsideTx).toEqual([]);
    expect(wrote("insert", agentSeparations)[0]!.values).toMatchObject({ agentCode: "T-7", type: sepType });
    expect(wrote("update", workforceAgents)[0]!.values).toMatchObject({ agentStatus: status, isActive: false, salarySettled: false });
    expect(wrote("update", workforceAgents)[0]!.values!.sessionRevokedAt).toEqual(expect.any(Number));
    expect(wrote("delete", agentCredentials)).toHaveLength(1);
    expect(wrote("update", candidates)[0]!.values).toMatchObject({ status });
    expect(wrote("insert", exitProcess)).toHaveLength(1);
  });

  it("locks the employee's row before deciding anything", async () => {
    tables.set(workforceAgents, [person()]); tables.set(exitProcess, []);
    await act("T-7");
    expect(locks[0]).toBe(workforceAgents);
  });

  it.each([
    ["removing the portal login", { op: "delete", table: agentCredentials }],
    ["retiring the candidate", { op: "update", table: candidates }],
    ["opening the exit checklist", { op: "insert", table: exitProcess }],
  ] as const)("a failure while %s saves NOTHING — the person is not left half-separated", async (_step, failure) => {
    tables.set(workforceAgents, [person()]); tables.set(exitProcess, []);
    failOn = failure;
    await expect(act("T-7")).rejects.toThrow("simulated database failure");
    expect(committed).toEqual([]);
    expect(outsideTx).toEqual([]);
    expect(cache.cleared).toEqual([]); // the in-memory session is only dropped after a successful commit
  });

  it("someone who already left is refused and nothing is written", async () => {
    for (const gone of ["resigned", "terminated", "blacklisted"]) {
      tables.set(workforceAgents, [person({ agentStatus: gone })]);
      await expect(act("T-7")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    tables.set(workforceAgents, []);
    await expect(act("T-7")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(committed).toEqual([]);
  });

  it("the signed-in session is dropped after the save", async () => {
    tables.set(workforceAgents, [person()]); tables.set(exitProcess, []);
    await act("T-7");
    expect(cache.cleared).toEqual(["T-7"]);
  });
});

describe("a notice period that ends today", () => {
  const due = (over: Row = {}) => ({ id: 1, agentCode: "T-7", type: "resignation_request", lastWorkingDay: "2026-11-20", effectiveAt: 1, appliedAt: null, ...over });

  it("applies the exit in one transaction and keeps the checklist opened at approval", async () => {
    tables.set(agentSeparations, [due()]); tables.set(workforceAgents, [person()]); tables.set(exitProcess, [{ id: 5 }]);
    expect(await db.processDueSeparations()).toBe(1);
    expect(outsideTx).toEqual([]);
    expect(wrote("update", agentSeparations)[0]!.values).toMatchObject({ appliedAt: expect.any(Number) });
    expect(wrote("update", workforceAgents)[0]!.values).toMatchObject({ agentStatus: "resigned" });
    expect(wrote("update", exitProcess)[0]!.values).toMatchObject({ exitType: "resignation", lastWorkingDay: "2026-11-20" });
    expect(cache.cleared).toEqual(["T-7"]);
  });

  it("a failure rolls the claim back with everything else, so the next run retries", async () => {
    tables.set(agentSeparations, [due()]); tables.set(workforceAgents, [person()]); tables.set(exitProcess, []);
    failOn = { op: "delete", table: agentCredentials };
    expect(await db.processDueSeparations()).toBe(0);
    expect(committed).toEqual([]);   // the appliedAt claim is not left behind
    expect(outsideTx).toEqual([]);   // and there is no separate "release the claim" write that could fail too
    failOn = null;
    expect(await db.processDueSeparations()).toBe(1);
  });

  it("someone who already left is not separated again", async () => {
    tables.set(agentSeparations, [due()]); tables.set(workforceAgents, [person({ agentStatus: "terminated" })]);
    expect(await db.processDueSeparations()).toBe(0);
    expect(wrote("update", workforceAgents)).toEqual([]);
    expect(cache.cleared).toEqual([]);
  });
});

describe("the code", () => {
  const src = readFileSync(new URL("./db.ts", import.meta.url), "utf8");
  it("termination and on-the-spot resignation share one guarded, locked path", () => {
    const now = src.slice(src.indexOf("async function separateNow("), src.indexOf("export async function markAgentResignedOnSpot("));
    expect(now).toContain("await db.transaction(async (tx0) => {");
    expect(now.indexOf('.for("update")')).toBeLessThan(now.indexOf("tx.insert(agentSeparations)"));
    expect(now).toContain("await applySeparationCascade(tx,");
    expect(now.indexOf("await forgetAgentSession(agentCode)")).toBeGreaterThan(now.indexOf("await applySeparationCascade(tx,"));
  });
  it("the cascade and the dialer-number archive use the caller's connection, never a new one", () => {
    const cascade = src.slice(src.indexOf("async function applySeparationCascade("), src.indexOf("async function forgetAgentSession("));
    expect(cascade).not.toMatch(/await getDb\(\)|\bdb\.(update|insert|delete|select)/);
    expect(cascade).toContain("await archiveAgentCrdts(a.agentCode, tx);");
    expect(src).toContain("export async function archiveAgentCrdts(traineeCode: string, exec?: DbExec): Promise<void> {");
    expect(src).toContain("if (exec) await run(exec);");
  });
});
