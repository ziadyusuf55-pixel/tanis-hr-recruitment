/**
 * Batch 64 (security re-audit of 7 Dec 2026) — S01: a public payroll read trusted the role alone; S02: a public
 * performance read trusted "is staff" alone; S03: an employee's cancel could overwrite a team lead's approval.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { overtimeRequests, payrollRecords, performanceRecords, workforceAgents } from "../drizzle/schema";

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

const login = (role: string, permissions: unknown, openId = "self") => ({ user: { id: 1, openId, role, name: `The ${role}`, email: `${role}@x.test`, permissions }, agent: null, req: { headers: {} }, res } as never);
const agent = (candidateId: number, more: Record<string, unknown> = {}, user: unknown = null) => ({ user, agent: { traineeCode: `T-${candidateId}`, candidateId, mustChangePassword: false, ...more }, req: { headers: {} }, res } as never);
const denied = { code: expect.stringMatching(/FORBIDDEN|UNAUTHORIZED/) };

describe("S01 — agent.getPayroll: the role alone is not enough", () => {
  beforeEach(() => { tables.set(payrollRecords, [{ id: 1, candidateId: 88, month: "2026-11", netPay: "9000.00", baseSalary: "9000.00" }]); });

  it.each([
    ["HR cut down to My Profile", "hr", ["/my-profile"]],
    ["HR with an empty page list", "hr", []],
    ["HR whose access was revoked", "hr", null],
    ["finance cut down to My Profile", "finance", ["/my-profile"]],
    ["a manager with operations pages only", "manager", ["/operations", "/candidates"]],
    ["office support", "office_admin", ["/my-profile"]],
    ["IT", "it", ["/my-profile", "/management-aux"]],
    ["a team lead with every page", "team_lead", ["*"]],
  ])("%s is refused, and nothing is read", async (_name, role, permissions) => {
    const select = vi.spyOn(database, "select");
    try {
      await expect(appRouter.createCaller(login(role, permissions)).agent.getPayroll({ candidateId: 88 })).rejects.toMatchObject(denied);
      expect(select).not.toHaveBeenCalled();
    } finally { select.mockRestore(); }
  });

  it("no login at all is refused", async () => {
    await expect(appRouter.createCaller({ user: null, agent: null, req: { headers: {} }, res } as never).agent.getPayroll({ candidateId: 88 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("a money role with payroll on its login still reads it", async () => {
    for (const [role, permissions] of [["hr", ["*"]], ["finance", ["*"]], ["manager", undefined], ["owner", ["/my-profile"]], ["admin", ["*"]]] as const) {
      const rows = await appRouter.createCaller(login(role, permissions)).agent.getPayroll({ candidateId: 88 });
      expect(rows.map(r => r.id), role).toEqual([1]);
    }
  });

  it("the agent reads their own — never someone else's, and not before a forced password change", async () => {
    expect((await appRouter.createCaller(agent(88)).agent.getPayroll({ candidateId: 88 })).map(r => r.id)).toEqual([1]);
    await expect(appRouter.createCaller(agent(7)).agent.getPayroll({ candidateId: 88 })).rejects.toMatchObject(denied);
    await expect(appRouter.createCaller(agent(88, { mustChangePassword: true })).agent.getPayroll({ candidateId: 88 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // an agent session that also carries a cut-down staff cookie gains nothing from it
    await expect(appRouter.createCaller(agent(7, {}, { id: 1, openId: "x", role: "hr", permissions: ["/my-profile"] })).agent.getPayroll({ candidateId: 88 })).rejects.toMatchObject(denied);
  });
});

describe("S02 — agent.getPerformance: a staff login needs a page that shows it", () => {
  beforeEach(() => { tables.set(performanceRecords, [{ id: 1, candidateId: 88, period: "2026-11", notes: "PRIVATE_NOTE" }]); });

  it.each([
    ["office support", "office_admin", ["/my-profile"]],
    ["IT", "it", ["/my-profile", "/management-aux"]],
    ["HR cut down to My Profile", "hr", ["/my-profile"]],
    ["a team lead without the candidates page", "team_lead", ["/operations", "/time-tracking"]],
    ["HR with an empty page list", "hr", []],
    ["HR whose access was revoked", "hr", null],
  ])("%s is refused", async (_name, role, permissions) => {
    await expect(appRouter.createCaller(login(role, permissions)).agent.getPerformance({ candidateId: 88 })).rejects.toMatchObject(denied);
  });

  it("a login that may open the candidate page still reads it", async () => {
    for (const [role, permissions] of [["hr", ["*"]], ["hr", ["/candidates"]], ["owner", ["/my-profile"]], ["manager", undefined]] as const) {
      expect(JSON.stringify(await appRouter.createCaller(login(role, permissions)).agent.getPerformance({ candidateId: 88 })), role).toContain("PRIVATE_NOTE");
    }
  });

  it("the agent reads their own only", async () => {
    expect(JSON.stringify(await appRouter.createCaller(agent(88)).agent.getPerformance({ candidateId: 88 }))).toContain("PRIVATE_NOTE");
    await expect(appRouter.createCaller(agent(7)).agent.getPerformance({ candidateId: 88 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(agent(7, {}, { id: 1, openId: "x", role: "office_admin", permissions: ["/my-profile"] })).agent.getPerformance({ candidateId: 88 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(agent(88, { mustChangePassword: true })).agent.getPerformance({ candidateId: 88 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("no public route is left that reads another person's record", () => {
    const src = read("./routers.ts");
    const names = Array.from(src.matchAll(/^\s+(\w+): publicProcedure/gm)).map(m => m[1]);
    // sign-in / sign-out, "who am I", invite links, one settings flag — and getPayroll, which checks inside (above)
    expect(names.sort()).toEqual(["acceptInvite", "checkAccess", "getCefrEnabled", "getPayroll", "login", "login", "logout", "logout", "logout", "me", "me", "myRole", "validateInvite"].sort());
  });
});

describe("S03 — an employee's cancel can never overwrite a decision", () => {
  const row = (status: string) => ({ id: 5, traineeCode: "T-88", workforceAgentId: 2, workDate: "2026-12-08", reason: "Cover", status, decidedByName: null, decidedByOpenId: null, decidedAt: null, decisionNote: null, createdAt: 1 });
  beforeEach(() => { tables.set(workforceAgents, [{ id: 2, traineeCode: "T-88", fullName: "Agent", teamLeader: "Lead One", openId: null }, { id: 1, traineeCode: "TL-1", fullName: "Lead One", openId: "tl-1" }]); });

  it("a pending request is cancelled inside a transaction, by an UPDATE that names the owner and 'pending'", async () => {
    tables.set(overtimeRequests, [row("pending")]);
    const tx = vi.spyOn(database, "transaction");
    try {
      await appRouter.createCaller(agent(88)).overtimeRequests.cancelMine({ id: 5 });
      expect(tx).toHaveBeenCalledTimes(1);
    } finally { tx.mockRestore(); }
    expect(written(overtimeRequests, "update")[0]!.values).toMatchObject({ status: "cancelled" });
    const src = read("./routers.ts");
    const code = src.slice(src.indexOf("  cancelMine: agentProcedure"), src.indexOf("  /** Staff list. A team lead sees their own team only. */"));
    expect(code).toContain('.for("update")');
    expect(code).toContain('and(eq(overtimeRequests.id, input.id), eq(overtimeRequests.traineeCode, ctx.agent.traineeCode), eq(overtimeRequests.status, "pending"))');
  });

  it("already approved: refused. Approved in the same instant (the UPDATE touches no row): refused", async () => {
    tables.set(overtimeRequests, [row("approved")]);
    await expect(appRouter.createCaller(agent(88)).overtimeRequests.cancelMine({ id: 5 })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toHaveLength(0);
    tables.set(overtimeRequests, [row("pending")]);
    const update = vi.spyOn(database, "update").mockImplementation((() => { const c = chainFor("update", overtimeRequests); c.then = (ok: (v: unknown) => unknown) => Promise.resolve([{ affectedRows: 0 }]).then(ok); return c; }) as never);
    try {
      await expect(appRouter.createCaller(agent(88)).overtimeRequests.cancelMine({ id: 5 })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/decided a moment ago/) });
      // the team lead's side has the same guard: a decision that touches no row is refused, and not audited
      await expect(appRouter.createCaller(login("team_lead", ["*"], "tl-1")).overtimeRequests.decide({ id: 5, decision: "approved" })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(audit.writeAudit).not.toHaveBeenCalled();
    } finally { update.mockRestore(); }
  });

  it("someone else's request is not found", async () => {
    tables.set(overtimeRequests, [row("pending")]);
    await expect(appRouter.createCaller(agent(7)).overtimeRequests.cancelMine({ id: 5 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
