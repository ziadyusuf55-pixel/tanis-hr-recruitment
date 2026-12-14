/**
 * Batch 67 (owner request 11 Dec 2026: "a full and comprehensive audit" of who can do what).
 *
 * Every endpoint is called here as every staff role. A role guard answers before the input is even read, so
 * "refused" vs "got past the guard" is the truth about who may use it. The result is kept in
 * shared/procedureRoles.generated.ts, which the screens read to switch off a button its role cannot use and to say
 * who can. This test fails when the file no longer matches the guards — regenerate with
 *   UPDATE_ROLE_MAP=1 pnpm vitest run server/accessMatrix.test.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PROCEDURE_ROLES } from "../shared/procedureRoles.generated";
import { ROLE_PATHS } from "../client/src/lib/roleTabs";
import { canDo, whoCan, setAccessRole } from "../client/src/lib/access";
import { moduleAccessAllowed, pagesForProcedure } from "./_core/modulePermissions";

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

const ROLES = ["admin", "manager", "hr", "ops_manager", "team_lead", "finance", "bd", "it", "office_admin"] as const;
const refused = (code: string) => code === "FORBIDDEN" || code === "UNAUTHORIZED";

async function probe(): Promise<Record<string, string[]>> {
  const procs = (appRouter as unknown as { _def: { procedures: Record<string, unknown> } })._def.procedures;
  const out: Record<string, string[]> = {};
  for (const path of Object.keys(procs).sort()) {
    const answers: Record<string, string> = {};
    for (const role of ["owner", ...ROLES]) {
      const caller = appRouter.createCaller(staff(role)) as unknown as Record<string, unknown>;
      const fn = path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], caller) as (input?: unknown) => Promise<unknown>;
      let code = "ok";
      try { await Promise.race([fn(undefined), new Promise((_, no) => setTimeout(() => no(new Error("slow")), 2000))]); }
      catch (e) { code = (e as { code?: string })?.code ?? "other"; }
      answers[role] = code;
    }
    if (refused(answers.owner!)) continue;                 // not a staff endpoint (agent portal) — nothing to say
    const allowed = ROLES.filter(r => !refused(answers[r]!));
    if (allowed.length === ROLES.length) continue;         // open to every staff role
    out[path] = [...allowed];
  }
  return out;
}

describe("who can do what — the map the screens use is the truth", () => {
  it("shared/procedureRoles.generated.ts matches the guards", async () => {
    const now = await probe();
    if (process.env.UPDATE_ROLE_MAP) {
      const lines = Object.entries(now).map(([p, roles]) => `  ${JSON.stringify(p)}: ${JSON.stringify(roles)},`).join("\n");
      writeFileSync(new URL("../shared/procedureRoles.generated.ts", import.meta.url), `/**\n * GENERATED by server/accessMatrix.test.ts — do not edit by hand.\n * For each staff endpoint that is NOT open to every staff role: the roles that pass its guard (the owner always does).\n * An endpoint that is not listed is open to every staff role, or belongs to the agent portal.\n */\nexport const PROCEDURE_ROLES: Record<string, readonly string[]> = {\n${lines}\n};\n`);
    }
    expect(now).toEqual(Object.fromEntries(Object.entries(PROCEDURE_ROLES).map(([p, r]) => [p, [...r]])));
    expect(Object.keys(now).length).toBeGreaterThan(150);
  }, 120000);

  it("the two cases the owner reported", () => {
    // the operations manager may terminate and (owner decision 11 Dec 2026) handles the exit like HR
    expect(PROCEDURE_ROLES["separation.terminate"]).toContain("ops_manager");
    for (const p of ["exit.upsert", "exit.markSettled", "exit.archive"]) expect(PROCEDURE_ROLES[p], p).toContain("ops_manager");
    expect(PROCEDURE_ROLES["exit.upsert"]).not.toContain("team_lead");
    // overtime (Batch 70, owner decision 14 Dec 2026): everyone who reads the list decides
    expect(PROCEDURE_ROLES["overtimeRequests.decide"]).toEqual(["admin", "manager", "hr", "ops_manager", "team_lead", "finance"]);
    expect(PROCEDURE_ROLES["overtimeRequests.list"]).toEqual(PROCEDURE_ROLES["overtimeRequests.decide"]);
  });

  it("the screen helper: a refused role is told who can; an unknown or open endpoint is never switched off", () => {
    setAccessRole("ops_manager");
    expect(canDo("separation.terminate")).toBe(true);
    expect(canDo("exit.archive")).toBe(true);
    expect(canDo("warnings.delete")).toBe(false);
    expect(whoCan("warnings.delete")).toBe("Only the owner can do this — you are signed in as Ops Manager.");
    expect(canDo("clients.create")).toBe(false);
    expect(whoCan("clients.create")).toBe("Only Manager or the owner can do this — you are signed in as Ops Manager.");
    expect(canDo("something.new")).toBe(true);
    expect(whoCan("separation.terminate")).toBeUndefined();
    setAccessRole("owner");
    expect(canDo("exit.archive")).toBe(true);
    expect(canDo("warnings.delete")).toBe(true);
    setAccessRole("team_lead");
    expect(canDo("overtimeRequests.decide")).toBe(true);
    expect(canDo("separation.terminate")).toBe(false);
    setAccessRole(undefined);
    expect(canDo("warnings.delete")).toBe(true); // role not known yet: never hide on a guess, the server still decides
  });

  it("no role is given a page by default whose every action it is refused", () => {
    // a page a role can open must let that role do at least one thing on it (read or write)
    const procs = Object.keys((appRouter as unknown as { _def: { procedures: Record<string, unknown> } })._def.procedures);
    for (const role of ROLES) {
      const perms = ROLE_PATHS[role as keyof typeof ROLE_PATHS] as string[] | undefined;
      if (!perms) continue;
      for (const page of perms) {
        const onPage = procs.filter(p => (pagesForProcedure(p) ?? []).includes(page) && moduleAccessAllowed({ role, permissions: perms }, p));
        if (onPage.length === 0) continue;
        const usable = onPage.filter(p => !(p in PROCEDURE_ROLES) || PROCEDURE_ROLES[p]!.includes(role));
        expect(usable.length, `${role} on ${page}`).toBeGreaterThan(0);
      }
    }
  });
});
