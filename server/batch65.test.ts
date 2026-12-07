/**
 * Batch 65 (owner report 7 Dec 2026) — "when an employee tries to save their info on My Profile it doesn't save".
 * A login with no employee record linked to it was told "Profile updated" while nothing was written.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { workforceAgents } from "../drizzle/schema";
import { AR, translateServerMessage } from "../client/src/lib/i18n";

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

describe("saving your own details on My Profile", () => {
  const me = { id: 50, traineeCode: "MGMT-50", fullName: "Sayed", openId: "self", phone: "0100" };
  const other = { id: 51, traineeCode: "T-51", fullName: "Other", openId: "someone-else", phone: "0111" };
  const details = { phone: " 01001234567 ", city: "Alexandria", address: "", dateOfBirth: "1980-05-01" };

  it("a linked login saves to its own record only — by id, trimmed, empty boxes cleared — and it is audited", async () => {
    tables.set(workforceAgents, [me, other]);
    await expect(appRouter.createCaller(staff("office_admin")).employees.updateMyProfile(details)).resolves.toEqual({ ok: true });
    const saved = written(workforceAgents, "update");
    expect(saved).toHaveLength(1);
    expect(saved[0]!.values).toEqual({ phone: "01001234567", city: "Alexandria", address: null, dateOfBirth: "1980-05-01" });
    expect(read("./routers.ts")).toContain("await db.update(workforceAgents).set(clean).where(eq(workforceAgents.id, mine[0]!.id));");
    expect(audit.writeAudit.mock.calls.some(c => JSON.stringify(c).includes("own_profile_updated"))).toBe(true);
  });

  it("THE BUG: a login with no employee record is told why, instead of 'Profile updated' with nothing saved", async () => {
    tables.set(workforceAgents, [other]);
    await expect(appRouter.createCaller(staff("hr")).employees.updateMyProfile(details)).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringMatching(/not linked to an employee record yet.*Settings → Management/) });
    expect(writes).toHaveLength(0);
  });

  it("a login linked to several records is refused rather than overwriting all of them", async () => {
    tables.set(workforceAgents, [me, { ...other, openId: "self" }]);
    await expect(appRouter.createCaller(staff("hr")).employees.updateMyProfile(details)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toHaveLength(0);
  });

  it("a date of birth that does not exist is refused; a save that matches no row is an error, never a success", async () => {
    tables.set(workforceAgents, [me]);
    await expect(appRouter.createCaller(staff("hr")).employees.updateMyProfile({ dateOfBirth: "1980-02-31" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const update = vi.spyOn(database, "update").mockImplementation((() => { const c = chainFor("update", workforceAgents); c.then = (ok: (v: unknown) => unknown) => Promise.resolve([{ affectedRows: 0 }]).then(ok); return c; }) as never);
    try { await expect(appRouter.createCaller(staff("hr")).employees.updateMyProfile({ phone: "1" })).rejects.toMatchObject({ code: "CONFLICT" }); } finally { update.mockRestore(); }
  });

  it("the page says it up front and offers no boxes that do nothing; a failed save stays on screen; Arabic is there", () => {
    const page = read("../client/src/pages/MyProfile.tsx");
    expect(page).toContain('data-testid="profile-not-linked"');
    expect(page).toContain("{!isAdminSource && <Card><CardContent className=\"p-4 space-y-3\">");
    expect(page).toContain("toast.error(serverText(e.message), { duration: Infinity, closeButton: true })");
    expect(AR["Your login is not linked to an employee record yet, so your personal details cannot be saved here. Ask HR or the owner to link it (Settings → Management)."]).toMatch(/غير مربوط/);
    for (const m of ["Your login is not linked to an employee record yet, so there is nowhere to save these details.", "Your login is linked to more than one employee record, so your details cannot be saved.", "That date of birth is not a real date.", "Your details were not saved — x"]) {
      expect(translateServerMessage("ar", m), m).not.toMatch(/[A-Za-z]{4,}/);
    }
  });
});
