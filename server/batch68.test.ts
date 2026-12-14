/**
 * Batch 68 (owner report 11 Dec 2026: the team lead "still cannot approve" overtime after his login was linked).
 * The "Team lead" box on an employee is filled from the team-leader list in Settings; the name there need not be
 * the name on the team lead's own employee record. The list's e-mail now ties an entry to the login.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { overtimeRequests, teamLeaders, workforceAgents } from "../drizzle/schema";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
const audit = vi.hoisted(() => ({ writeAudit: vi.fn(async (..._a: unknown[]) => true) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => audit);

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
const writes: Array<{ op: string; table: unknown; values?: Row }> = [];

// ── a WHERE evaluator for the conditions the Hub actually builds ──────────────────────────────────────────────────
type Chunk = { queryChunks?: Chunk[]; value?: unknown; name?: string; table?: unknown; encoder?: unknown };
const isText = (c: Chunk) => Array.isArray(c?.value) && !c.queryChunks && c.encoder === undefined && c.name === undefined;
const textOf = (c: Chunk) => (c.value as string[]).join("");
const isColumn = (c: Chunk) => typeof c?.name === "string" && c.table !== undefined;
const isParam = (c: Chunk) => c !== null && typeof c === "object" && "encoder" in c;
/** true / false when the condition is understood for this row; null when it is not (then it does not filter). */
function matches(cond: Chunk | undefined, row: Row, table: unknown): boolean | null {
  if (!cond?.queryChunks) return null;
  const chunks = cond.queryChunks.filter(c => !(isText(c) && textOf(c) === ""));
  if (chunks.length === 1 && chunks[0]!.queryChunks) return matches(chunks[0], row, table);
  if (chunks.length === 3 && isText(chunks[0]!) && textOf(chunks[0]!) === "(" && isText(chunks[2]!) && textOf(chunks[2]!) === ")") return matches(chunks[1], row, table);
  const joiners = chunks.filter(c => isText(c)).map(c => textOf(c).trim().toLowerCase());
  if (joiners.length && joiners.every(j => j === "and" || j === "or") && chunks.some(c => c.queryChunks)) {
    const parts = chunks.filter(c => !isText(c)).map(c => matches(c, row, table));
    if (joiners[0] === "and") return parts.some(p => p === false) ? false : parts.every(p => p === true) ? true : null;
    return parts.some(p => p === true) ? true : parts.every(p => p === false) ? false : null;
  }
  if (chunks.length === 2 && isColumn(chunks[0]!) && isText(chunks[1]!) && chunks[0]!.table === table && chunks[0]!.name! in row) {
    const op = textOf(chunks[1]!).trim().toLowerCase();
    if (op === "is not null") return row[chunks[0]!.name!] != null;
    if (op === "is null") return row[chunks[0]!.name!] == null;
  }
  if (chunks.length === 3 && isColumn(chunks[0]!) && isText(chunks[1]!)) {
    const column = chunks[0]!;
    if (column.table !== table || !(column.name! in row)) return null; // a joined table's column: not ours to judge
    const op = textOf(chunks[1]!).trim().toLowerCase();
    const right = chunks[2]!;
    if (op === "=" && isParam(right)) return row[column.name!] === right.value;
    if (op === "in" && Array.isArray(right)) return (right as Chunk[]).some(p => row[column.name!] === (isParam(p) ? p.value : p));
  }
  return null;
}

function chainFor(op: string, initialTable?: unknown) {
  let table = initialTable;
  let payload: Row | undefined;
  let where: Chunk | undefined;
  let max = Infinity;
  const chain: Record<string, unknown> = {};
  for (const m of ["orderBy", "for", "innerJoin", "leftJoin", "groupBy", "$returningId"]) chain[m] = () => chain;
  chain.where = (w: Chunk) => { where = w; return chain; };
  chain.limit = (n: number) => { max = n; return chain; };
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.set = (v: Row) => { payload = v; return chain; };
  chain.values = (v: Row) => { payload = v; return chain; };
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    if (op === "select") return Promise.resolve((tables.get(table) ?? []).filter(r => matches(where, r, table) !== false).slice(0, max)).then(ok, bad);
    writes.push({ op, table, values: payload });
    return Promise.resolve([{ affectedRows: 1, insertId: 77, id: 77 }]).then(ok, bad);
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
const staff = (role: string, openId = "self") => ({ user: { id: 1, openId, role, name: `The ${role}`, email: `${role}@x.test`, permissions: ["*"] }, agent: null, req: { headers: {} }, res } as never);
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const written = (table: unknown, op?: string) => writes.filter(w => w.table === table && (!op || w.op === op));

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

const lead = (email: string | null, openId = "tl-1") => ({ user: { id: 1, openId, role: "team_lead", name: "Amr", email, permissions: ["*"] }, agent: null, req: { headers: {} }, res } as never);
const request = (id: number, code: string) => ({ id, traineeCode: code, workforceAgentId: 2, workDate: "2026-12-12", reason: "Cover", status: "pending", decidedByName: null, decidedByOpenId: null, decidedAt: null, decisionNote: null, createdAt: 1 });
const person = (id: number, code: string, fullName: string, teamLeader: string | null, openId: string | null = null) => ({ id, traineeCode: code, fullName, alias: null, teamLeader, openId });

describe("a team lead is found through the team-leader list as well", () => {
  beforeEach(() => {
    tables.set(overtimeRequests, [request(5, "T-1"), request(6, "T-2")]);
    tables.set(workforceAgents, [person(1, "MGMT-9", "Amr Mohamed Hassan", null, "tl-1"), person(2, "T-1", "One", "Amr"), person(3, "T-2", "Two", "Sara")]);
  });

  it("THE CASE: linked, but employees carry the short name from the list — the list's e-mail makes the match", async () => {
    tables.set(teamLeaders, [{ id: 1, name: "Amr", email: "Amr@Tanis-eg.com ", isActive: true }, { id: 2, name: "Sara", email: "sara@tanis-eg.com", isActive: true }]);
    const tl = appRouter.createCaller(lead("amr@tanis-eg.com"));
    const list = await tl.overtimeRequests.list({});
    expect(list.rows.map(r => r.id)).toEqual([5]);
    expect(list.scope).toMatchObject({ linked: true, names: ["Amr Mohamed Hassan", "Amr"], teamSize: 1, waitingOtherTeams: 1 });
    expect(await tl.overtimeRequests.countWaiting()).toBe(1);
    await expect(tl.overtimeRequests.decide({ id: 5, decision: "approved" })).resolves.toMatchObject({ ok: true });
    await expect(tl.overtimeRequests.decide({ id: 6, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" }); // Sara's team
  });

  it("without the e-mail on the list nothing matches — and the screen is given the names that ARE in use", async () => {
    tables.set(teamLeaders, [{ id: 1, name: "Amr", email: null, isActive: true }]);
    const list = await appRouter.createCaller(lead("amr@tanis-eg.com")).overtimeRequests.list({});
    expect(list.rows).toEqual([]);
    expect(list.scope).toMatchObject({ linked: true, teamSize: 0, names: ["Amr Mohamed Hassan"], namesInUse: ["Amr", "Sara"] });
  });

  it("a login that is not linked to any record still works through the list alone", async () => {
    tables.set(workforceAgents, [person(2, "T-1", "One", "Amr"), person(3, "T-2", "Two", "Sara")]);
    tables.set(teamLeaders, [{ id: 1, name: "Amr", email: "amr@tanis-eg.com", isActive: true }]);
    const tl = appRouter.createCaller(lead("amr@tanis-eg.com"));
    expect((await tl.overtimeRequests.list({})).scope).toMatchObject({ linked: true, teamSize: 1 });
    await expect(tl.overtimeRequests.decide({ id: 5, decision: "approved" })).resolves.toMatchObject({ ok: true });
  });

  it("someone else's e-mail gives nothing, and no e-mail on the login gives nothing", async () => {
    tables.set(workforceAgents, [person(2, "T-1", "One", "Amr")]);
    tables.set(teamLeaders, [{ id: 1, name: "Amr", email: "amr@tanis-eg.com", isActive: true }]);
    for (const email of ["other@tanis-eg.com", null, ""]) {
      const tl = appRouter.createCaller(lead(email));
      expect((await tl.overtimeRequests.list({})).scope, String(email)).toMatchObject({ linked: false, teamSize: 0 });
      await expect(tl.overtimeRequests.decide({ id: 5, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/cannot tell which team is yours/) });
    }
  });

  it("the box tells the team lead what the Hub knows him as and which names are on the records", () => {
    const panel = read("../client/src/components/OvertimeRequestsPanel.tsx");
    expect(panel).toContain("The Hub knows you as:");
    expect(panel).toContain("Team-lead names written on employee records:");
    expect(panel).toContain("put your sign-in e-mail on that entry in the team-leader list (Settings)");
  });
});
