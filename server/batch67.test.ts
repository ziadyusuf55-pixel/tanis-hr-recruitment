/**
 * Batch 67 (owner report and request, 11 Dec 2026):
 *  - "my team lead sees nothing to approve" (overtime) — the team is matched by name without tripping on capitals,
 *    spaces or an alias, and an empty list always says why;
 *  - "the operations manager got an error" — a button her role cannot use is switched off and says who can, and a
 *    refusal from the server says who can instead of a bare code;
 *  - management set their own payment preference on My Profile.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentPaymentMethods, exitProcess, overtimeRequests, workforceAgents } from "../drizzle/schema";
import { SELF_SERVICE_PROCEDURES, moduleAccessAllowed } from "./_core/modulePermissions";
import { isPayBlocked } from "./_core/payScope";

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

const withPages = (role: string, permissions: unknown, openId = "self") => ({ user: { id: 1, openId, role, name: `The ${role}`, email: `${role}@x.test`, permissions }, agent: null, req: { headers: {} }, res } as never);

describe("overtime: the team lead sees their team, and an empty list says why", () => {
  const request = (id: number, code: string, status = "pending") => ({ id, traineeCode: code, workforceAgentId: 2, workDate: "2026-12-12", reason: "Cover", status, decidedByName: null, decidedByOpenId: null, decidedAt: null, decisionNote: null, createdAt: 1 });
  const person = (id: number, code: string, fullName: string, teamLeader: string | null, more: Row = {}) => ({ id, traineeCode: code, fullName, alias: null, teamLeader, openId: null, ...more });
  const amr = person(1, "TL-1", "Amr Hassan Ali", null, { openId: "tl-1", alias: "Amr H" });
  beforeEach(() => { tables.set(overtimeRequests, [request(5, "T-1"), request(6, "T-2"), request(7, "T-3"), request(8, "T-4")]); });

  it("the team lead box is typed text: capitals, extra spaces and the alias all match", async () => {
    tables.set(workforceAgents, [amr, person(2, "T-1", "One", "amr hassan  ali"), person(3, "T-2", "Two", " Amr H "), person(4, "T-3", "Three", "Someone Else"), person(5, "T-4", "Four", null)]);
    const tl = appRouter.createCaller(staff("team_lead", "tl-1"));
    const list = await tl.overtimeRequests.list({});
    expect(list.rows.map(r => r.id)).toEqual([5, 6]);
    expect(list.scope).toEqual({ linked: true, names: ["Amr Hassan Ali", "Amr H"], teamSize: 2, namesInUse: [], waitingNoTeamLead: 1, waitingOtherTeams: 1 });
    expect(await tl.overtimeRequests.countWaiting()).toBe(2);
    await expect(tl.overtimeRequests.decide({ id: 6, decision: "approved" })).resolves.toMatchObject({ ok: true });
    await expect(tl.overtimeRequests.decide({ id: 7, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/their team lead is Someone Else/) });
    await expect(tl.overtimeRequests.decide({ id: 8, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/no team lead is set/) });
  });

  it("a login that is not linked to an employee record is TOLD so — the list is not just empty", async () => {
    tables.set(workforceAgents, [{ ...amr, openId: null }, person(2, "T-1", "One", "Amr Hassan Ali")]);
    const tl = appRouter.createCaller(staff("team_lead", "tl-1"));
    const list = await tl.overtimeRequests.list({});
    expect(list.rows).toEqual([]);
    expect(list.scope).toMatchObject({ linked: false, teamSize: 0 });
    await expect(tl.overtimeRequests.decide({ id: 5, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/not linked to an employee record/) });
  });

  it("linked, but nobody carries the name: said, with the name the Hub is looking for", async () => {
    tables.set(workforceAgents, [amr, person(2, "T-1", "One", "Amr")]); // only the first name was typed
    const list = await appRouter.createCaller(staff("team_lead", "tl-1")).overtimeRequests.list({});
    expect(list.rows).toEqual([]);
    expect(list.scope).toMatchObject({ linked: true, names: ["Amr Hassan Ali", "Amr H"], teamSize: 0, namesInUse: ["Amr"], waitingOtherTeams: 1 });
  });

  it("a team lead is never in their own team; readers are told who has no team lead", async () => {
    tables.set(workforceAgents, [{ ...amr, teamLeader: "Amr Hassan Ali" }, person(2, "T-1", "One", "Amr Hassan Ali"), person(5, "T-4", "Four", null)]);
    tables.set(overtimeRequests, [request(5, "T-1"), request(9, "TL-1"), request(8, "T-4")]);
    expect((await appRouter.createCaller(staff("team_lead", "tl-1")).overtimeRequests.list({})).rows.map(r => r.id)).toEqual([5]);
    const hr = await appRouter.createCaller(staff("hr")).overtimeRequests.list({});
    expect(hr.scope).toBeNull();
    expect(hr.noTeamLead).toEqual(["Four"]); // the team lead's own request has a "team lead" (himself) — only the owner can decide it
  });

  it("the panel shows each reason", () => {
    const panel = read("../client/src/components/OvertimeRequestsPanel.tsx");
    for (const id of ['data-testid="ot-not-linked"', 'data-testid="ot-no-team"', "Not shown to you:", "only the owner can approve"]) expect(panel).toContain(id);
  });
});

describe("the operations manager and the exit checklist", () => {
  beforeEach(() => { tables.set(workforceAgents, [{ id: 2, traineeCode: "T-1", fullName: "One", agentStatus: "terminated" }]); tables.set(exitProcess, []); });
  const checklist = { traineeCode: "T-1", exitType: "termination" as const, exitInterview: true, clearance: false, assetsReturned: false, lastWorkingDay: "2026-12-10", notes: "" };

  it("owner decision: she handles an exit like HR — checklist, salary settled, archive", async () => {
    const ops = appRouter.createCaller(staff("ops_manager"));
    await expect(ops.exit.upsert(checklist as never)).resolves.toBeDefined();
    expect(writes.length).toBeGreaterThan(0);
    for (const call of [() => ops.exit.markSettled({ traineeCode: "T-1", settled: true } as never), () => ops.exit.archive({ traineeCode: "T-1" } as never)]) {
      const code = await call().then(() => "ok", (e: { code?: string }) => e.code);
      expect(code).not.toBe("FORBIDDEN"); // past the role guard; what happens next depends on the record
    }
  });

  it("a role that is still refused is told who can, and who they are", async () => {
    await expect(appRouter.createCaller(staff("team_lead")).exit.upsert(checklist as never)).rejects.toMatchObject({ code: "FORBIDDEN", message: "You do not have required permission (10002) — only HR, Manager, Ops Manager or the owner can do this. You are signed in as Team Lead." });
    await expect(appRouter.createCaller(staff("bd")).exit.markSettled({ traineeCode: "T-1", settled: true } as never)).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/only Finance, HR, Manager, Ops Manager or the owner can do this\. You are signed in as Business Dev\./) });
  });

  it("owner decisions of 11 Dec: password reset, rehire, swaps and resignations", async () => {
    const { PROCEDURE_ROLES } = await import("../shared/procedureRoles.generated");
    expect(PROCEDURE_ROLES["agent.resetPassword"]).toEqual(["admin", "manager", "hr", "ops_manager", "team_lead"]);
    expect(PROCEDURE_ROLES["workforce.rehire"]).toEqual(["admin", "manager", "hr", "ops_manager", "team_lead"]);
    expect(PROCEDURE_ROLES["scheduleChange.managerApprove"]).toEqual(["admin", "manager", "hr", "ops_manager", "team_lead"]);
    expect(PROCEDURE_ROLES["separation.approveResignation"]).toEqual(["admin", "manager", "hr", "ops_manager", "team_lead"]);
    for (const p of ["exit.upsert", "exit.archive"]) expect(PROCEDURE_ROLES[p], p).toEqual(["admin", "manager", "hr", "ops_manager"]);
    expect(PROCEDURE_ROLES["exit.markSettled"]).toEqual(["admin", "manager", "hr", "ops_manager", "finance"]);
    // not touched: deleting a warning stays with the owner / system admin until the owner says otherwise
    expect(PROCEDURE_ROLES["warnings.delete"]).toEqual(["admin"]);
    expect(read("../client/src/pages/Requests.tsx")).toContain('const canDecide = canDo("scheduleChange.managerApprove");');
  });

  it("a page that is switched off names the page to tick in Settings", async () => {
    await expect(appRouter.createCaller(withPages("hr", ["/my-profile"])).exit.upsert(checklist as never)).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/^You don't have access to this section\. Ask the owner to enable it for you in Settings\. It needs one of these pages: Agents\.$/) });
  });

  it("the screens switch a button off, with who can, instead of offering it", () => {
    const ops = read("../client/src/pages/Operations.tsx");
    expect(ops).toContain('data-testid="exit-who-does-what"');
    expect(ops).toContain('!canDo("exit.markSettled") || markSettled.isPending');
    expect(ops).toContain('title={whoCan("exit.archive") ?? whoCan("exit.upsert")}');
    expect(ops).toContain('!canDo("separation.terminate") || !!decisionProblem("terminated"');
    expect(read("../client/src/pages/WarningsAdmin.tsx")).toContain('title={whoCan("warnings.delete")}');
    expect(read("../client/src/pages/FormerAgents.tsx")).toContain('disabled={!canDo("workforce.rehire")}');
    expect(read("../client/src/components/DashboardLayout.tsx")).toContain("setAccessRole((user as { role?: string } | null)?.role);");
    // every screen that uses the helper imports it
    for (const f of ["pages/Operations.tsx", "pages/AgentProfilePage.tsx", "pages/LeaveManagement.tsx", "pages/Requests.tsx", "pages/Clients.tsx", "pages/Training.tsx"]) expect(read(`../client/src/${f}`), f).toContain('from "@/lib/access"');
  });
});

describe("management set their own payment preference", () => {
  const me = { id: 50, traineeCode: "MGMT-50", fullName: "Malak", openId: "self" };
  const method = (id: number, code: string, more: Row = {}) => ({ id, traineeCode: code, type: "wallet", walletProvider: "vodafone_cash", walletPhone: "01000000000", walletName: "Malak", bankName: null, bankAccountOrPhone: null, bankFullName: null, isPreferred: false, adminComment: null, ...more });
  beforeEach(() => { tables.set(workforceAgents, [me, { id: 51, traineeCode: "T-51", fullName: "Other", openId: "other" }]); tables.set(agentPaymentMethods, []); });

  it("the first method is saved to their own record and becomes the preferred one; it is logged", async () => {
    const out = await appRouter.createCaller(staff("hr")).employees.saveMyPaymentMethod({ type: "wallet", walletProvider: "vodafone_cash", walletPhone: "01000000000", walletName: "Malak" });
    expect(out).toEqual({ ok: true, warnings: [] });
    expect(written(agentPaymentMethods, "insert")[0]!.values).toMatchObject({ traineeCode: "MGMT-50", type: "wallet", walletPhone: "01000000000", isPreferred: true });
    expect(audit.writeAudit.mock.calls.some(c => JSON.stringify(c).includes("own_payment_method_add"))).toBe(true);
  });

  it("a second method does not silently move the salary: the preferred one stays, and that is said", async () => {
    tables.set(agentPaymentMethods, [method(1, "MGMT-50", { isPreferred: true })]);
    const out = await appRouter.createCaller(staff("manager")).employees.saveMyPaymentMethod({ type: "bank", bankName: "CIB", bankAccountOrPhone: "1000", bankFullName: "Malak A" });
    expect(out.warnings[0]).toMatch(/Your preferred method did not change/);
    expect(written(agentPaymentMethods, "insert")[0]!.values).toMatchObject({ type: "bank", bankName: "CIB", isPreferred: false });
    expect(written(agentPaymentMethods, "insert")[0]!.values).not.toHaveProperty("walletPhone", "01000000000");
  });

  it("only their own: someone else's method cannot be edited, preferred or removed", async () => {
    tables.set(agentPaymentMethods, [method(1, "MGMT-50", { isPreferred: true }), method(2, "T-51")]);
    const mine = appRouter.createCaller(staff("hr"));
    expect((await mine.employees.myPaymentMethods()).methods.map(m => m.id)).toEqual([1]);
    await expect(mine.employees.saveMyPaymentMethod({ id: 2, type: "wallet", walletProvider: "orange_cash", walletPhone: "0111", walletName: "X" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(mine.employees.setMyPreferredPaymentMethod({ id: 2 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(mine.employees.deleteMyPaymentMethod({ id: 2 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(writes).toHaveLength(0);
  });

  it("removing the preferred or the last one is said out loud; a half-filled form is refused", async () => {
    tables.set(agentPaymentMethods, [method(1, "MGMT-50", { isPreferred: true }), method(3, "MGMT-50")]);
    const mine = appRouter.createCaller(staff("hr"));
    expect((await mine.employees.deleteMyPaymentMethod({ id: 1 })).warnings[0]).toMatch(/That was your preferred method/);
    tables.set(agentPaymentMethods, [method(1, "MGMT-50", { isPreferred: true })]);
    expect((await mine.employees.deleteMyPaymentMethod({ id: 1 })).warnings[0]).toMatch(/no payment method on record/);
    await expect(mine.employees.saveMyPaymentMethod({ type: "wallet", walletProvider: "vodafone_cash", walletPhone: "", walletName: "M" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(mine.employees.saveMyPaymentMethod({ type: "bank", bankName: "CIB" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("a login with no employee record: the box is not shown, and a save is refused with the reason", async () => {
    const stranger = appRouter.createCaller(staff("finance", "nobody"));
    expect(await stranger.employees.myPaymentMethods()).toEqual({ linked: false, methods: [] });
    await expect(stranger.employees.saveMyPaymentMethod({ type: "bank", bankName: "CIB", bankAccountOrPhone: "1", bankFullName: "N" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });

  it("it works for a login with payroll switched off and only My Profile — it is their own", async () => {
    const perms = ["/my-profile"];
    expect(isPayBlocked({ role: "ops_manager", permissions: perms })).toBe(true);
    for (const p of ["employees.myPaymentMethods", "employees.saveMyPaymentMethod", "employees.setMyPreferredPaymentMethod", "employees.deleteMyPaymentMethod"]) {
      expect(SELF_SERVICE_PROCEDURES.has(p), p).toBe(true);
      expect(moduleAccessAllowed({ role: "ops_manager", permissions: perms }, p), p).toBe(true);
    }
    await expect(appRouter.createCaller(withPages("ops_manager", perms)).employees.saveMyPaymentMethod({ type: "bank", bankName: "CIB", bankAccountOrPhone: "1", bankFullName: "N" })).resolves.toMatchObject({ ok: true });
    // …and it does not open anyone else's: the staff-wide list is still refused for that login
    await expect(appRouter.createCaller(withPages("ops_manager", perms)).paymentMethods.listAll()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("My Profile shows the box to linked staff, not to office support", () => {
    const page = read("../client/src/pages/MyProfile.tsx");
    expect(page).toContain("{!officeOnly && !isAdminSource && <MyPaymentPreference />}");
    const box = read("../client/src/components/MyPaymentPreference.tsx");
    expect(box).toContain("Finance pays to the one marked <b>Preferred</b>");
    expect(box).toContain("Check the number twice");
  });
});
