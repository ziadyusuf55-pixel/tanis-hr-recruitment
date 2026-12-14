/**
 * Batch 69 — CTO re-audit of 14 Dec 2026, findings 01–06 (07 was decided by the owner: a team lead resets a portal
 * password for any agent and is shown the new password; there is no SME / quality role that can).
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentPaymentMethods, agentRequests, attendanceExceptions, overtimeRequests, teamLeaders, workforceAgents } from "../drizzle/schema";
import { paymentCsvCount, paymentCsvRows, toCsv, type CsvGroup } from "../client/src/lib/paymentCsv";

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

describe("01 — the payment export is exactly what is on screen", () => {
  const m = (more: Record<string, unknown> = {}) => ({ type: "wallet" as const, walletProvider: "vodafone_cash", walletPhone: "0100", walletName: "N", isPreferred: false, adminComment: "note", ...more });
  const A: CsvGroup = { traineeCode: "A", agentFullName: "Ann", agentAlias: null, methods: [m({ isPreferred: true, walletPhone: "0111" })] };
  const B: CsvGroup = { traineeCode: "B", agentFullName: "Bob", agentAlias: null, methods: [m({ walletPhone: "0222" })] };
  const C: CsvGroup = { traineeCode: "C", agentFullName: "Cat", agentAlias: null, methods: [] };
  const codes = (rows: string[][]) => rows.slice(1).map(r => r[0]);

  it("the auditor's three cases: search A, Preferred only, Not submitted", () => {
    expect(codes(paymentCsvRows([A], "all"))).toEqual(["A"]);                     // search "Ann" left A on screen
    expect(codes(paymentCsvRows([A], "preferred_only"))).toEqual(["A"]);          // B has no preferred method
    const missing = paymentCsvRows([C], "not_submitted");
    expect(codes(missing)).toEqual(["C"]);
    expect(missing[0]).toEqual(["Trainee Code", "Agent Name", "Alias", "Status"]); // no financial columns at all
    expect(JSON.stringify(missing)).not.toMatch(/0111|0222|note|Account|Admin Note/);
  });
  it("all / submitted list every shown method with its columns; an empty screen is an empty file", () => {
    const rows = paymentCsvRows([A, B], "submitted");
    expect(codes(rows)).toEqual(["A", "B"]);
    expect(rows[1]).toEqual(["A", "Ann", "", "wallet", "Vodafone Cash", "0111", "N", "Yes", "note"]);
    expect(paymentCsvRows([], "all")).toHaveLength(1);
    expect(paymentCsvCount([A, B], "all")).toEqual({ people: 2, rows: 2 });
    expect(paymentCsvCount([C], "not_submitted")).toEqual({ people: 1, rows: 1 });
    expect(paymentCsvCount([], "preferred_only")).toEqual({ people: 0, rows: 0 });
  });
  it("a value that Excel would run as a formula is written as text", () => {
    expect(toCsv([["=1+1", 'a"b', "-5", "ok"]])).toBe(`"'=1+1","a""b","'-5","ok"`);
  });
  it("the page builds the file from the filtered list and shows the count on the button", () => {
    const page = read("../client/src/pages/PaymentPreferences.tsx");
    expect(page).toContain("toCsv(paymentCsvRows(filteredGroups, statusFilter))");
    expect(page).toContain("paymentCsvCount(filteredGroups, statusFilter)");
    expect(page).not.toContain("const groups = grouped as AgentGroup[];\n    const rows: string[][]");
    expect(page).toContain("Export CSV ({exportCount.rows} row");
  });
});

describe("02 — a retired team-leader entry gives no overtime team", () => {
  const lead = { user: { id: 1, openId: "tl-1", role: "team_lead", name: "Amr", email: "amr@tanis-eg.com", permissions: ["*"] }, agent: null, req: { headers: {} }, res } as never;
  const request = { id: 5, traineeCode: "T-1", workforceAgentId: 2, workDate: "2026-12-12", reason: "Cover", status: "pending", decidedByName: null, decidedByOpenId: null, decidedAt: null, decisionNote: null, createdAt: 1 };
  beforeEach(() => { tables.set(overtimeRequests, [request]); tables.set(workforceAgents, [{ id: 2, traineeCode: "T-1", fullName: "One", alias: null, teamLeader: "Amr", openId: null }]); });

  it("active entry: list, count and decision work; the same entry made inactive: none of them do", async () => {
    tables.set(teamLeaders, [{ id: 1, name: "Amr", email: "amr@tanis-eg.com", isActive: true }]);
    const tl = appRouter.createCaller(lead);
    expect((await tl.overtimeRequests.list({})).rows.map(r => r.id)).toEqual([5]);
    expect(await tl.overtimeRequests.countWaiting()).toBe(1);
    tables.set(teamLeaders, [{ id: 1, name: "Amr", email: "amr@tanis-eg.com", isActive: false }]);
    expect((await tl.overtimeRequests.list({})).rows).toEqual([]);
    expect((await tl.overtimeRequests.list({})).scope).toMatchObject({ linked: false, teamSize: 0 });
    expect(await tl.overtimeRequests.countWaiting()).toBe(0);
    await expect(tl.overtimeRequests.decide({ id: 5, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toHaveLength(0);
  });
  it("retired under one name, active under another: only the active name counts", async () => {
    tables.set(teamLeaders, [{ id: 1, name: "Amr", email: "amr@tanis-eg.com", isActive: false }, { id: 2, name: "Amr H", email: "amr@tanis-eg.com", isActive: true }]);
    const list = await appRouter.createCaller(lead).overtimeRequests.list({});
    expect(list.rows).toEqual([]);
    expect(list.scope).toMatchObject({ linked: true, names: ["Amr H"], teamSize: 0, namesInUse: ["Amr"] });
  });
});

describe("03 — a refused rehire does not show the HR note to a role that may not read it", () => {
  beforeEach(() => { tables.set(workforceAgents, [{ id: 2, traineeCode: "T-1", fullName: "One", agentStatus: "terminated", rehireEligible: false, rehireNote: "CONFIDENTIAL-REASON" }]); });
  it.each(["ops_manager", "team_lead"])("%s is told to speak to HR, with no reason", async (role) => {
    const err = await appRouter.createCaller(staff(role)).workforce.rehire({ traineeCode: "T-1" }).then(() => null, (e: Error) => e);
    expect(err?.message).toBe("This agent is marked NOT eligible for rehire. Only HR can review that — please speak to HR.");
    expect(JSON.stringify(err)).not.toContain("CONFIDENTIAL-REASON");
    expect(writes).toHaveLength(0);
  });
  it.each(["hr", "manager", "owner"])("%s still sees the reason", async (role) => {
    await expect(appRouter.createCaller(staff(role)).workforce.rehire({ traineeCode: "T-1" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("CONFIDENTIAL-REASON") });
  });
});

describe("04 — approving lateness: the excuse and the request's status are one change", () => {
  const request = (status = "pending") => ({ id: 12, candidateId: 7, traineeCode: "T-1", type: "late_arrival", status, subject: "Late", message: "Scheduled 16:00 · Actual 16:20\nTraffic", requestedDate: Date.parse("2026-12-08T00:00:00Z"), requestedDates: null });
  beforeEach(() => { tables.set(agentRequests, [request()]); tables.set(attendanceExceptions, []); tables.set(workforceAgents, [{ id: 2, traineeCode: "T-1", fullName: "One", candidateId: 7, openId: null }]); });

  it("both are written inside one transaction, the request row is locked, and the audit entry comes after", async () => {
    const tx = vi.spyOn(database, "transaction");
    try {
      await appRouter.createCaller(staff("hr")).requests.updateStatus({ id: 12, status: "resolved" });
      expect(tx).toHaveBeenCalledTimes(1);
    } finally { tx.mockRestore(); }
    expect(written(attendanceExceptions, "insert")).toHaveLength(1);
    expect(written(agentRequests, "update")).toHaveLength(1);                       // once — not again outside the transaction
    expect(written(agentRequests, "update")[0]!.values).toMatchObject({ status: "resolved", resolvedBy: expect.any(String) });
    const src = read("./routers.ts");
    const code = src.slice(src.indexOf("finding 04): the excuse and the request's status are ONE change"), src.indexOf("attendanceStatusSaved = true;"));
    expect(code).toContain('.for("update")');
    expect(code).not.toContain("auditEntry(");                                      // nothing durable outside the commit is issued inside it
    expect(code).not.toContain("await db.insert");
    expect(src).toContain("if (!attendanceStatusSaved) await updateAgentRequestStatus(");
  });

  it("THE FAILURE: the status write fails → nothing is recorded, nothing is logged, nobody is notified", async () => {
    const real = database.transaction.bind(database);
    const tx = vi.spyOn(database, "transaction").mockImplementation((async (fn: (t: unknown) => Promise<unknown>) => {
      const before = writes.length;
      try { return await real(async (t: Record<string, unknown>) => fn({ ...t, select: (t.select as Function).bind(t), insert: (t.insert as Function).bind(t), delete: (t.delete as Function)?.bind(t),
        update: (table: unknown) => { if (table === agentRequests) throw new Error("connection lost"); return (t.update as Function).call(t, table); } })); }
      catch (e) { writes.length = before; throw e; } // a rolled-back transaction leaves no writes behind
    }) as never);
    try { await expect(appRouter.createCaller(staff("hr")).requests.updateStatus({ id: 12, status: "resolved" })).rejects.toThrow(); }
    finally { tx.mockRestore(); }
    expect(writes).toHaveLength(0);
    expect(audit.writeAudit.mock.calls.some(c => JSON.stringify(c).includes("attendance_request_excused"))).toBe(false);
  });

  it("two reviewers: the second one finds the request already changed and is refused", async () => {
    const select = vi.spyOn(database, "select");
    let reads = 0;
    select.mockImplementation((() => { const c = chainFor("select"); const from = c.from as (t: unknown) => unknown;
      c.from = (t: unknown) => { if (t === agentRequests && ++reads === 2) tables.set(agentRequests, [request("rejected")]); return from(t); }; return c; }) as never);
    try { await expect(appRouter.createCaller(staff("hr")).requests.updateStatus({ id: 12, status: "resolved" })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/changed to "rejected" a moment ago/) }); }
    finally { select.mockRestore(); }
    expect(writes).toHaveLength(0);
  });
});

describe("05 — exactly one preferred payment method", () => {
  it("one statement sets every row to 'is this the chosen one', inside a transaction that locks the person's methods", async () => {
    tables.set(agentPaymentMethods, [{ id: 1, traineeCode: "T-1", isPreferred: true }, { id: 2, traineeCode: "T-1", isPreferred: false }]);
    const tx = vi.spyOn(database, "transaction");
    try { await (await import("./db")).setPaymentMethodPreferred(2, "T-1"); expect(tx).toHaveBeenCalledTimes(1); } finally { tx.mockRestore(); }
    const changed = written(agentPaymentMethods, "update");
    expect(changed).toHaveLength(1);                                                // was two separate writes
    const src = read("./db.ts");
    const code = src.slice(src.indexOf("export async function setPaymentMethodPreferred"), src.indexOf("export async function addPaymentMethodComment"));
    expect(code).toContain('.for("update")');
    expect(code).toContain("isPreferred: sql`${agentPaymentMethods.id} = ${id}`");
    expect(code).not.toContain("isPreferred: false");
  });
  it("a method that is not this person's changes nothing — it no longer clears their preferred one", async () => {
    tables.set(agentPaymentMethods, [{ id: 1, traineeCode: "T-1", isPreferred: true }, { id: 9, traineeCode: "T-2", isPreferred: false }]);
    await expect((await import("./db")).setPaymentMethodPreferred(9, "T-1")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect((await import("./db")).setPaymentMethodPreferred(404, "T-1")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(writes).toHaveLength(0);
  });
});

describe("06 — switching between wallet and bank clears the other kind's details", () => {
  const me = { id: 50, traineeCode: "MGMT-50", fullName: "Malak", openId: "self" };
  beforeEach(() => { tables.set(workforceAgents, [me]); });
  it("wallet → bank: the wallet columns are written as NULL (they used to be left in the row)", async () => {
    tables.set(agentPaymentMethods, [{ id: 1, traineeCode: "MGMT-50", type: "wallet", walletProvider: "vodafone_cash", walletPhone: "01000000000", walletName: "Malak", isPreferred: true }]);
    await appRouter.createCaller(staff("hr")).employees.saveMyPaymentMethod({ id: 1, type: "bank", bankName: "CIB", bankAccountOrPhone: "1000", bankFullName: "Malak A" });
    expect(written(agentPaymentMethods, "update")[0]!.values).toMatchObject({ type: "bank", bankName: "CIB", bankAccountOrPhone: "1000", walletProvider: null, walletPhone: null, walletName: null });
  });
  it("bank → wallet, and a new method, the same way — on the staff, the agent and the admin path", async () => {
    tables.set(agentPaymentMethods, [{ id: 1, traineeCode: "MGMT-50", type: "bank", bankName: "CIB", bankAccountOrPhone: "1000", bankFullName: "M", isPreferred: true }]);
    await appRouter.createCaller(staff("hr")).employees.saveMyPaymentMethod({ id: 1, type: "wallet", walletProvider: "orange_cash", walletPhone: "0122", walletName: "M" });
    expect(written(agentPaymentMethods, "update")[0]!.values).toMatchObject({ type: "wallet", walletPhone: "0122", bankName: null, bankAccountOrPhone: null, bankFullName: null });
    const { upsertPaymentMethod } = await import("./db");
    await upsertPaymentMethod({ traineeCode: "T-9", type: "wallet", walletProvider: "vodafone_cash", walletPhone: "0100", walletName: "X", bankName: "LEFTOVER" } as never);
    expect(written(agentPaymentMethods, "insert")[0]!.values).toMatchObject({ type: "wallet", bankName: null, bankAccountOrPhone: null, bankFullName: null });
    // one place does it for every caller
    const src = read("./db.ts");
    expect(src).toContain(".set({ ...rest, ...other })");
    expect(src).toContain(".values({ ...data, ...other })");
  });
});

describe("07 — the owner's decision on password resets is unchanged", () => {
  it("a team lead may reset; there is no SME / quality role, and the other non-management roles may not", async () => {
    const { PROCEDURE_ROLES } = await import("../shared/procedureRoles.generated");
    expect(PROCEDURE_ROLES["agent.resetPassword"]).toEqual(["admin", "manager", "hr", "ops_manager", "team_lead"]);
    for (const role of ["finance", "bd", "it", "office_admin"]) await expect(appRouter.createCaller(staff(role)).agent.resetPassword({ traineeCode: "T-1" }), role).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
