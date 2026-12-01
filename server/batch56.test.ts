/**
 * Batch 56 — the independent re-audit of 29 Nov 2026 (N01, N03, N04, N05, N06, N07, N08, R29-01, R29-02, C01) and its
 * process finding: "fixes are applied to one route while adjacent routes keep different rules".
 *
 * So these tests are written per RULE, not per screen: each rule is exercised on every route that reads or writes
 * the same thing, including a login linked to two employee records, late (backdated) approvals and direct setters.
 *
 * No database — but unlike the earlier fakes, this one HONOURS simple WHERE conditions (`eq`, `and`, `or`,
 * `inArray`), so "whose row is this" is really decided by the query and not by what the test happened to load.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentAuxLogs, agentCredentials, agentNotifications, agentShifts, appraisals, campaigns, clientFeedback, leaveBalances,
  leaveCarryOvers, leaveRequests, users, workforceAgents,
} from "../drizzle/schema";
import { dayByDayDeficit, exportDayMinutes } from "./attendanceDeficit";
import { ledgerProblem } from "../shared/leaveCarryOver";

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

const person = (id: number, code: string, openId: string | null, over: Row = {}): Row => ({
  id, traineeCode: code, fullName: `Person ${code}`, agentStatus: "active", candidateId: id * 10, campaignId: 1, openId,
  employeeType: "agent", isDemo: false, crdts: null, teamLeader: null, email: null, shiftHours: "9:00 AM - 5:00 PM", offDay1: 5, offDay2: 6, joinDate: null, ...over,
});
/** The three ways a login can be linked: to nobody, to one record, to two records by mistake. */
const LINKS = {
  nobody: [person(1, "T-1", "someone-else"), person(2, "T-2", null)],
  one: [person(7, "T-7", "self", { employeeType: "hr" }), person(2, "T-2", null)],
  two: [person(7, "T-7", "self", { employeeType: "hr" }), person(8, "T-8", "self", { employeeType: "hr" }), person(2, "T-2", null)],
};

describe("the fake database really filters (so the tests below mean something)", () => {
  it("a query for one login returns only that login's rows", async () => {
    tables.set(workforceAgents, LINKS.two);
    const { getDb } = await import("./db");
    const { eq, and, inArray } = await import("drizzle-orm");
    const db = (await getDb())!;
    expect((await db.select().from(workforceAgents).where(eq(workforceAgents.openId, "self"))).map(r => r.traineeCode)).toEqual(["T-7", "T-8"]);
    expect((await db.select().from(workforceAgents).where(and(eq(workforceAgents.openId, "self"), eq(workforceAgents.traineeCode, "T-8")))).map(r => r.id)).toEqual([8]);
    expect((await db.select().from(workforceAgents).where(inArray(workforceAgents.id, [2, 8]))).map(r => r.id)).toEqual([8, 2]);
    expect(await db.select().from(workforceAgents).where(eq(workforceAgents.openId, "nobody-at-all"))).toEqual([]);
  });
});

describe("RULE: nobody reads a held appraisal about themselves — on every list, however the login is linked (N01)", () => {
  const drafts = [
    { id: 5, workforceAgentId: 7, title: "Annual", body: "PRIVATE_DRAFT_7", releasedAt: null },
    { id: 6, workforceAgentId: 8, title: "Annual", body: "PRIVATE_DRAFT_8", releasedAt: null },
    { id: 9, workforceAgentId: 7, title: "Mid-year", body: "released", releasedAt: 1 },
    { id: 10, workforceAgentId: 2, title: "Other", body: "OTHER_PERSON_DRAFT", releasedAt: null },
  ];
  beforeEach(() => tables.set(appraisals, drafts));

  it.each(["hr", "manager"])("%s linked to TWO records sees neither of their own drafts", async (role) => {
    tables.set(workforceAgents, LINKS.two);
    const me = appRouter.createCaller(staff(role));
    const all = JSON.stringify(await me.appraisals.listAll());
    expect(all).not.toContain("PRIVATE_DRAFT_7");
    expect(all).not.toContain("PRIVATE_DRAFT_8");
    expect(all).toContain("OTHER_PERSON_DRAFT"); // other people's drafts are still their job
    expect(JSON.stringify(await me.appraisals.listFor({ workforceAgentId: 7 }))).not.toContain("PRIVATE_DRAFT_7");
    expect(JSON.stringify(await me.appraisals.listFor({ workforceAgentId: 8 }))).not.toContain("PRIVATE_DRAFT_8");
  });

  it("linked to ONE record: own draft hidden; linked to NOBODY: nothing hidden; the owner sees everything", async () => {
    tables.set(workforceAgents, LINKS.one);
    const one = JSON.stringify(await appRouter.createCaller(staff("hr")).appraisals.listAll());
    expect(one).not.toContain("PRIVATE_DRAFT_7");
    expect(one).toContain("PRIVATE_DRAFT_8");
    tables.set(workforceAgents, LINKS.nobody);
    expect(await appRouter.createCaller(staff("hr")).appraisals.listAll()).toHaveLength(4);
    tables.set(workforceAgents, LINKS.two);
    expect(await appRouter.createCaller(staff("owner")).appraisals.listAll()).toHaveLength(4);
  });
});

describe("RULE: nobody decides their own leave or acts on their own record — every route, every link (C01)", () => {
  const request = (id: number, code: string): Row => ({ id, traineeCode: code, status: "pending", startDate: "2026-12-10", endDate: "2026-12-10", days: 1, leaveDates: null, agentRequestId: null });
  beforeEach(() => tables.set(leaveRequests, [request(1, "T-7"), request(2, "T-8"), request(3, "STAFF-self"), request(4, "T-2")]));

  it.each([1, 2, 3])("a login linked to two records cannot decide its own request #%i on either decision route", async (id) => {
    tables.set(workforceAgents, LINKS.two);
    const me = appRouter.createCaller(staff("hr"));
    await expect(me.hr.decideMyLeave({ id, decision: "approved", leaveType: "unpaid" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(me.leave.decide({ id, status: "approved", leaveType: "unpaid" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(written(leaveRequests)).toHaveLength(0);
  });

  it("someone else's request is decided normally, and the owner may decide their own", async () => {
    tables.set(workforceAgents, LINKS.two);
    await expect(appRouter.createCaller(staff("hr")).leave.decide({ id: 4, status: "approved", leaveType: "unpaid" })).resolves.toMatchObject({ ok: true });
    await expect(appRouter.createCaller(staff("owner")).hr.decideMyLeave({ id: 1, decision: "approved", leaveType: "unpaid" })).resolves.toMatchObject({ ok: true });
  });

  it("the same login cannot terminate, or warn, either of its own records", async () => {
    tables.set(workforceAgents, LINKS.two);
    const me = appRouter.createCaller(staff("hr"));
    for (const agentCode of ["T-7", "T-8"]) {
      await expect(me.separation.terminate({ agentCode, reason: "Left without notice for a week", reasonCode: "attendance" } as never)).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("yourself") });
    }
    expect(written(workforceAgents)).toHaveLength(0);
  });
});

describe("RULE: one person, one leave balance (N05)", () => {
  const dates = { startDate: "2026-12-14", endDate: "2026-12-15" };

  it("a staff login WITH an employee record requests leave on that record", async () => {
    tables.set(workforceAgents, LINKS.one);
    await appRouter.createCaller(staff("hr")).hr.requestMyLeave(dates);
    const [saved] = written(leaveRequests, "insert");
    expect(saved!.values).toMatchObject({ traineeCode: "T-7", workforceAgentId: 7, days: 2, status: "pending" });
  });

  it("with no employee record it stays on the STAFF- code; with two it is refused and names both", async () => {
    tables.set(workforceAgents, LINKS.nobody);
    await appRouter.createCaller(staff("hr")).hr.requestMyLeave(dates);
    expect(written(leaveRequests, "insert")[0]!.values).toMatchObject({ traineeCode: "STAFF-self", workforceAgentId: null });
    writes.length = 0;
    tables.set(workforceAgents, LINKS.two);
    await expect(appRouter.createCaller(staff("hr")).hr.requestMyLeave(dates)).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/T-7, T-8/) });
    expect(written(leaveRequests)).toHaveLength(0);
  });

  it("My Profile shows the SAME balance HR manages, and keeps older STAFF- requests in view", async () => {
    tables.set(workforceAgents, LINKS.one);
    const year = new Date().getFullYear();
    tables.set(leaveBalances, [
      { id: 1, traineeCode: "T-7", year, casualTotal: 6, casualUsed: 1, annualTotal: 30, annualUsed: 5 },
      { id: 2, traineeCode: "T-7", year: year - 1, casualTotal: 6, casualUsed: 6, annualTotal: 21, annualUsed: 21 },
      { id: 3, traineeCode: "T-2", year, casualTotal: 6, casualUsed: 0, annualTotal: 99, annualUsed: 0 },
    ]);
    tables.set(leaveRequests, [{ id: 1, traineeCode: "T-7" }, { id: 2, traineeCode: "STAFF-self" }, { id: 3, traineeCode: "T-2" }]);
    const mine = await appRouter.createCaller(staff("hr")).hr.getMyLeaves();
    expect(mine.balance).toMatchObject({ traineeCode: "T-7", year, annualTotal: 30, annualUsed: 5 });
    expect(mine.requests.map(r => r.id).sort()).toEqual([1, 2]);
    expect(mine.warnings).toEqual([]);
  });

  it("anything unusual is said on the screen: days used on an old staff balance, or a login linked twice", async () => {
    tables.set(workforceAgents, LINKS.one);
    tables.set(leaveBalances, [{ id: 9, traineeCode: "STAFF-self", year: 2026, casualTotal: 6, casualUsed: 2, annualTotal: 21, annualUsed: 0 }]);
    expect((await appRouter.createCaller(staff("hr")).hr.getMyLeaves()).warnings.join(" ")).toMatch(/older staff balance/);
    tables.set(workforceAgents, LINKS.two);
    expect((await appRouter.createCaller(staff("hr")).hr.getMyLeaves()).warnings.join(" ")).toMatch(/linked to 2 employee records/);
  });
});

describe("RULE: carried days are never spent twice and never vanish — whichever screen writes the balance (N06, N07)", () => {
  it("the rule itself", () => {
    const base = { year: 2025, annualTotal: 21, annualUsed: 0, carriedOut: 0, carriedIn: 0 };
    expect(ledgerProblem(base)).toBeNull();
    expect(ledgerProblem({ ...base, carriedOut: 21 })).toBeNull();
    expect(ledgerProblem({ ...base, annualUsed: 1, carriedOut: 21 })).toMatch(/already carried from 2025 into 2026/);
    expect(ledgerProblem({ ...base, year: 2026, annualTotal: 4, carriedIn: 5 })).toMatch(/cannot be less than 5/);
    expect(ledgerProblem({ ...base, year: 2026, annualTotal: 26, annualUsed: 26, carriedIn: 5 })).toBeNull();
  });

  const lateRequest = { id: 1, traineeCode: "T-2", status: "pending", startDate: "2025-12-01", endDate: "2025-12-21", days: 21, leaveDates: null, agentRequestId: null };
  beforeEach(() => {
    tables.set(workforceAgents, LINKS.nobody);
    tables.set(leaveRequests, [lateRequest]);
    tables.set(leaveBalances, [
      { id: 1, traineeCode: "T-2", year: 2025, casualTotal: 6, casualUsed: 0, annualTotal: 21, annualUsed: 0 },
      { id: 2, traineeCode: "T-2", year: 2026, casualTotal: 6, casualUsed: 0, annualTotal: 42, annualUsed: 0 },
    ]);
  });

  it.each(["leave.decide", "hr.decideMyLeave"])("a LATE approval of last year's leave is refused once those days were carried — %s", async (route) => {
    tables.set(leaveCarryOvers, [{ id: 1, traineeCode: "T-2", fromYear: 2025, days: 21 }]);
    const me = appRouter.createCaller(staff("hr"));
    const call = route === "leave.decide"
      ? me.leave.decide({ id: 1, status: "approved", leaveType: "annual" })
      : me.hr.decideMyLeave({ id: 1, decision: "approved", leaveType: "annual" });
    await expect(call).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/already carried from 2025 into 2026.*Lower the carry-over first/) });
    expect(written(leaveBalances)).toHaveLength(0);
    expect(written(leaveRequests)).toHaveLength(0);
  });

  it("the same approval goes through when nothing was carried, or as unpaid, or when enough stays unused", async () => {
    await expect(appRouter.createCaller(staff("hr")).leave.decide({ id: 1, status: "approved", leaveType: "annual" })).resolves.toMatchObject({ ok: true });
    writes.length = 0;
    tables.set(leaveCarryOvers, [{ id: 1, traineeCode: "T-2", fromYear: 2025, days: 21 }]);
    await expect(appRouter.createCaller(staff("hr")).leave.decide({ id: 1, status: "approved", leaveType: "unpaid" })).resolves.toMatchObject({ ok: true });
    writes.length = 0;
    tables.set(leaveRequests, [{ ...lateRequest, endDate: "2025-12-05", days: 5 }]);
    tables.set(leaveCarryOvers, [{ id: 1, traineeCode: "T-2", fromYear: 2025, days: 16 }]);
    await expect(appRouter.createCaller(staff("hr")).leave.decide({ id: 1, status: "approved", leaveType: "annual" })).resolves.toMatchObject({ ok: true });
  });

  it("editing ONE balance cannot cut into carried days, on either side of the year end", async () => {
    tables.set(leaveCarryOvers, [{ id: 1, traineeCode: "T-2", fromYear: 2025, days: 5 }]);
    const me = appRouter.createCaller(staff("hr"));
    // 2026 holds 5 carried days: its total cannot go below 5.
    await expect(me.hr.setBalance({ traineeCode: "T-2", year: 2026, annualTotal: 4 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/cannot be less than 5/) });
    // 2025 gave 5 days away: its unused days cannot drop below 5.
    await expect(me.hr.setBalance({ traineeCode: "T-2", year: 2025, annualUsed: 17 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/already carried from 2025 into 2026/) });
    await expect(me.hr.setBalance({ traineeCode: "T-2", year: 2025, annualTotal: 4 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(written(leaveBalances)).toHaveLength(0);
  });

  it("an allowed edit is saved, says that carried days are part of the number, and logs before and after", async () => {
    tables.set(leaveCarryOvers, [{ id: 1, traineeCode: "T-2", fromYear: 2025, days: 5 }]);
    const out = await appRouter.createCaller(staff("hr")).hr.setBalance({ traineeCode: "T-2", year: 2026, annualTotal: 21 });
    expect(out.ok).toBe(true);
    expect(out.warnings.join(" ")).toMatch(/21 days in total — 16 for the year plus 5 carried from 2025.*set it to 26/);
    expect(written(leaveBalances, "update")).toHaveLength(1);
    const logged = JSON.stringify(audit.writeAudit.mock.calls);
    expect(logged).toContain("set_leave_balance");
    expect(logged).toMatch(/carriedIn\\?":5/);
    expect(logged).toMatch(/annualTotal\\?":42/); // the value before
  });

  it("with no carry-over there is nothing to warn about", async () => {
    const out = await appRouter.createCaller(staff("hr")).hr.setBalance({ traineeCode: "T-2", year: 2026, annualTotal: 21 });
    expect(out).toEqual({ ok: true, warnings: [] });
  });

  it("the edit screen shows the warning and keeps it until it is closed", () => {
    expect(read("../client/src/pages/LeaveManagement.tsx")).toMatch(/res\?\.warnings \?\? \[\]\) toast\.warning\(w, \{ duration: Infinity, closeButton: true \}\)/);
  });
});

describe("RULE: an employee is told about a move only after it is saved (R29-01)", () => {
  const apelloAgent = person(2, "T-2", null, { campaignId: 1, crdts: "114200" });
  beforeEach(() => {
    tables.set(workforceAgents, [apelloAgent]);
    tables.set(campaigns, [{ id: 1, name: "Apello Main", clientId: 1, clientName: "Apello", positionBased: false }, { id: 2, name: "Quantum Desk", clientId: 2, clientName: "Quantum", positionBased: false }]);
  });

  it("a refused change sends nothing: a CRDTS typed as a name, and a save that fails", async () => {
    const me = appRouter.createCaller(staff("hr"));
    await expect(me.workforce.update({ traineeCode: "T-2", campaignId: 2, crdts: "Kenzy" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(written(agentNotifications)).toHaveLength(0);
    expect(written(workforceAgents)).toHaveLength(0);
    const update = vi.spyOn(database, "update").mockImplementation(() => { throw new Error("database is down"); });
    const transaction = vi.spyOn(database, "transaction").mockImplementation(async () => { throw new Error("database is down"); });
    try {
      await expect(me.workforce.update({ traineeCode: "T-2", campaignId: 2 })).rejects.toThrow();
    } finally { update.mockRestore(); transaction.mockRestore(); }
    expect(written(agentNotifications)).toHaveLength(0);
  });

  it("a saved move sends exactly one, after the save", async () => {
    await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-2", campaignId: 2 });
    expect(written(agentNotifications, "insert")).toHaveLength(1);
    expect(written(agentNotifications, "insert")[0]!.values).toMatchObject({ type: "campaign_assigned", relatedId: 2, candidateId: 20 });
    const order = writes.map(w => (w.table === workforceAgents ? "save" : w.table === agentNotifications ? "notify" : "other"));
    expect(order.indexOf("save")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("save")).toBeLessThan(order.indexOf("notify"));
  });

  it("saving with the campaign unchanged sends nothing", async () => {
    await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-2", campaignId: 1, phone: "0100" });
    expect(written(agentNotifications)).toHaveLength(0);
  });
});

describe("RULE: the owner's view of a hub lasts only while they are the owner (R29-02)", () => {
  const cookieFor = async () => {
    const { signViewSession } = await import("./_core/ownerView");
    const { AGENT_COOKIE } = await import("./_core/agentAuth");
    return `${AGENT_COOKIE}=${signViewSession({ traineeCode: "T-9", candidateId: 90, by: "owner-1", byName: "Ziad" }).token}`;
  };
  const resolve = async () => {
    const { resolveAgentSession, invalidateAgentSessionCache } = await import("./_core/agentAuth");
    invalidateAgentSessionCache("T-9");
    return resolveAgentSession({ headers: { cookie: await cookieFor() } } as never);
  };
  beforeEach(() => {
    tables.set(workforceAgents, [person(9, "T-9", null, { sessionRevokedAt: null })]);
    tables.set(agentCredentials, [{ traineeCode: "T-9", candidateId: 90, mustChangePassword: false }]);
  });

  it("while the viewer is the owner, the view-only session works", async () => {
    tables.set(users, [{ id: 1, openId: "owner-1", role: "owner" }]);
    expect(await resolve()).toMatchObject({ traineeCode: "T-9", viewOnlyBy: "owner-1" });
  });

  it.each([
    ["demoted", [{ id: 1, openId: "owner-1", role: "viewer" }]],
    ["made an HR", [{ id: 1, openId: "owner-1", role: "hr" }]],
    ["removed", []],
    ["a different owner exists, but not this one", [{ id: 2, openId: "owner-2", role: "owner" }]],
  ])("the same cookie stops working the moment the viewer is %s", async (_label, userRows) => {
    tables.set(users, userRows as Row[]);
    expect(await resolve()).toBeNull();
  });

  it("a lookup that fails counts as 'not the owner', and an unredeemed link is checked the same way", async () => {
    const { viewerIsStillOwner } = await import("./_core/agentAuth");
    expect(await viewerIsStillOwner(null)).toBe(false);
    expect(await viewerIsStillOwner("owner-1")).toBe(false); // no such user loaded
    const route = read("./_core/ownerView.ts");
    expect(route.indexOf("viewerIsStillOwner(handoff.by)")).toBeGreaterThan(0);
    expect(route.indexOf("viewerIsStillOwner(handoff.by)")).toBeLessThan(route.indexOf("signViewSession(handoff)"));
  });

  it("an ordinary agent session is not affected by any of this", async () => {
    const { signAgentSessionToken } = await import("./_core/agentSessionToken");
    const { resolveAgentSession, invalidateAgentSessionCache, AGENT_COOKIE } = await import("./_core/agentAuth");
    invalidateAgentSessionCache("T-9");
    const token = signAgentSessionToken({ candidateId: 90, traineeCode: "T-9" }, (Math.floor(Date.now() / 1000) + 3600) * 1000);
    expect(await resolveAgentSession({ headers: { cookie: `${AGENT_COOKIE}=${token}` } } as never)).toMatchObject({ traineeCode: "T-9" });
  });
});

describe("RULE: the time export and the Monthly Hours screen count a day the same way (N03)", () => {
  const day = (over: Partial<Parameters<typeof exportDayMinutes>[0]> = {}) => exportDayMinutes({ scheduled: true, dailyMinutes: 480, workedMinutes: 0, paidLeave: false, unpaidLeave: false, ...over });

  it("the three cases the audit reproduced", () => {
    // approved UNPAID leave is not PTO
    expect(day({ unpaidLeave: true })).toEqual({ scheduledMin: 480, ptoMin: 0, unpaidMin: 480, status: "unpaid-leave" });
    // two four-hour shifts on an eight-hour day leave nothing unpaid
    expect(day({ workedMinutes: 240 + 240 })).toEqual({ scheduledMin: 480, ptoMin: 0, unpaidMin: 0, status: "worked" });
    // a day the campaign does not work is not an absence
    expect(day({ scheduled: false })).toEqual({ scheduledMin: 0, ptoMin: 0, unpaidMin: 0, status: "not-scheduled" });
  });

  it("the other day types", () => {
    expect(day({ paidLeave: true })).toEqual({ scheduledMin: 480, ptoMin: 480, unpaidMin: 0, status: "pto" });
    expect(day()).toMatchObject({ unpaidMin: 480, status: "absent" });
    expect(day({ workedMinutes: 300 })).toMatchObject({ unpaidMin: 180, status: "worked" });
    expect(day({ workedMinutes: 600 })).toMatchObject({ unpaidMin: 0 }); // overtime never goes negative
    expect(day({ workedMinutes: null })).toMatchObject({ unpaidMin: null, status: "worked" }); // an open shift: not final
    expect(day({ scheduled: false, workedMinutes: 120 })).toMatchObject({ scheduledMin: 0, unpaidMin: 0, status: "worked" });
    expect(day({ paidLeave: true, unpaidLeave: true })).toMatchObject({ ptoMin: 480, unpaidMin: 0 }); // paid wins, as on the screen
  });

  it("added up over a month, the export's minutes equal the screen's hours — for many mixed months", () => {
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let round = 0; round < 200; round++) {
      const dates = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);
      const scheduled = dates.filter(() => rand() > 0.25);
      const paid = dates.filter(() => rand() > 0.9);
      const unpaid = dates.filter(() => rand() > 0.9);
      const workedMin = new Map(dates.filter(() => rand() > 0.3).map(d => [d, Math.floor(rand() * 600)]));
      const screen = dayByDayDeficit({
        scheduled, dailyHours: 8, workedMsByDay: new Map(Array.from(workedMin, ([d, m]) => [d, m * 60000])), paidLeaveDates: paid, unpaidLeaveDates: unpaid,
      });
      let unpaidTotal = 0, ptoTotal = 0;
      for (const d of dates) {
        const out = exportDayMinutes({ scheduled: scheduled.includes(d), dailyMinutes: 480, workedMinutes: workedMin.get(d) ?? 0, paidLeave: paid.includes(d), unpaidLeave: unpaid.includes(d) });
        unpaidTotal += out.unpaidMin ?? 0; ptoTotal += out.ptoMin;
      }
      expect(unpaidTotal / 60).toBeCloseTo(screen.unplannedHours, 1);
      expect(ptoTotal / 480).toBe(screen.ptoDays);
    }
  });

  describe("in the file itself", () => {
    // Monday 2 Nov 2026 … Sunday 8 Nov 2026 (US-Eastern days). Off days Fri + Sat on the record; the campaign works weekdays only.
    const at = (date: string, hour: number) => Date.parse(`${date}T${String(hour + 5).padStart(2, "0")}:00:00Z`); // EST = UTC-5
    const lines = async () => {
      const out = await appRouter.createCaller(staff("ops_manager")).timeTracking.timeExport({ from: "2026-11-02", to: "2026-11-08" });
      const rows = out.csv.split("\n").map(l => l.split('","').map(c => c.replace(/^"|"$/g, "")));
      const head = rows[0]!;
      return rows.slice(1).filter(r => r[0] === "DAY").map(r => Object.fromEntries(head.map((h, i) => [h, r[i]])));
    };
    beforeEach(() => {
      tables.set(workforceAgents, [person(2, "T-2", null, { offDay1: 5, offDay2: 6, joinDate: null })]);
      tables.set(campaigns, [{ id: 1, name: "Quantum Desk", clientName: "Quantum", workDays: "weekdays", clientId: 2 }]);
    });

    it("two four-hour shifts on one day: scheduled once, nothing unpaid", async () => {
      tables.set(agentShifts, [
        { id: 1, traineeCode: "T-2", clockIn: at("2026-11-02", 9), clockOut: at("2026-11-02", 13), autoClosedAt: null },
        { id: 2, traineeCode: "T-2", clockIn: at("2026-11-02", 14), clockOut: at("2026-11-02", 18), autoClosedAt: null },
      ]);
      const monday = (await lines()).filter(r => r["Shift date"] === "2026-11-02");
      expect(monday).toHaveLength(2);
      expect(monday.map(r => r["Worked (min)"])).toEqual(["240", "240"]);
      expect(monday.map(r => r["Scheduled (min)"])).toEqual(["480", "0"]);
      expect(monday.map(r => r["Unpaid (min)"])).toEqual(["0", "0"]);
      expect(monday.map(r => r["PTO (min)"])).toEqual(["0", "0"]);
    });

    it("approved unpaid leave is unpaid, not PTO; paid leave is PTO", async () => {
      tables.set(leaveRequests, [
        { id: 1, traineeCode: "T-2", status: "approved", leaveType: "unpaid", startDate: "2026-11-03", endDate: "2026-11-03", days: 1, leaveDates: null },
        { id: 2, traineeCode: "T-2", status: "approved", leaveType: "annual", startDate: "2026-11-04", endDate: "2026-11-04", days: 1, leaveDates: null },
      ]);
      const rows = await lines();
      expect(rows.find(r => r["Shift date"] === "2026-11-03")).toMatchObject({ Status: "unpaid-leave", "PTO (min)": "0", "Unpaid (min)": "480" });
      expect(rows.find(r => r["Shift date"] === "2026-11-04")).toMatchObject({ Status: "pto", "PTO (min)": "480", "Unpaid (min)": "0" });
    });

    it("a weekdays-only campaign has no absent line on Saturday or Sunday, and plain absences are still listed", async () => {
      const rows = await lines();
      const dates = rows.map(r => r["Shift date"]);
      expect(dates).not.toContain("2026-11-07");
      expect(dates).not.toContain("2026-11-08");
      expect(rows.filter(r => r.Status === "absent").map(r => r["Shift date"])).toEqual(["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"]);
    });

    it("no line before the join date", async () => {
      tables.set(workforceAgents, [person(2, "T-2", null, { offDay1: 5, offDay2: 6, joinDate: at("2026-11-04", 9) })]);
      expect((await lines()).map(r => r["Shift date"])).toEqual(["2026-11-04", "2026-11-05"]);
    });
  });
});

describe("RULE: a client's weekly feedback keeps what was written for that client (N04)", () => {
  it("someone who has left the client's agent list still shows on the week their note was written, read only", async () => {
    // T-2 is on the client's list today. T-5 is not any more (the fake cannot join tables, so "not on the list" is
    // modelled by a record the list leaves out; in the database the same path is taken when the campaign changes).
    tables.set(workforceAgents, [person(2, "T-2", null), person(5, "T-5", null, { campaignId: 9, employeeType: "team_lead" })]);
    tables.set(clientFeedback, [
      { id: 1, clientId: 1, workforceAgentId: 5, weekOf: "2026-11-23", sentiment: "positive", feedback: "Client A liked the handover", writtenByName: "Ops" },
      { id: 2, clientId: 2, workforceAgentId: 5, weekOf: "2026-11-23", sentiment: "neutral", feedback: "Client B note" },
      { id: 3, clientId: 1, workforceAgentId: 5, weekOf: "2026-11-16", sentiment: "neutral", feedback: "an earlier week" },
    ]);
    const week = await appRouter.createCaller(staff("ops_manager")).clientFeedback.week({ clientId: 1, weekOf: "2026-11-25" });
    const moved = week.agents.find(a => a.id === 5)!;
    expect(moved).toMatchObject({ movedAway: true, traineeCode: "T-5" });
    expect(week.agents.find(a => a.id === 2)).toMatchObject({ movedAway: false, entry: null });
    expect(moved.entry).toMatchObject({ feedback: "Client A liked the handover", clientId: 1 });
    expect(JSON.stringify(week)).not.toContain("Client B note");
    expect(JSON.stringify(week)).not.toContain("an earlier week");
    expect(read("../client/src/pages/ClientFeedback.tsx")).toMatch(/if \(agent\.movedAway\) return/);
  });
});

describe("the wording of the recruitment rate says what it measures (N08)", () => {
  it("it is a stage count, not measured replies", () => {
    const page = read("../client/src/pages/Dashboard.tsx");
    expect(page).toContain('title="Moved past Applied"');
    expect(page).not.toContain('description="Replied to intro"');
  });
});
