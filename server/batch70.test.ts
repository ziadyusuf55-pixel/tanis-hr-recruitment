/**
 * Batch 70 (owner decision 14 Dec 2026): "should be anyone approving it as long as he has access to the Requests
 * page". The case: a request showed "TL Amr Ahmed" and Amr still had no Approve button — his login's role was not
 * Team Lead. Overtime is now decided by any login that may open Requests, for any employee, never for themselves.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { candidates, clients, leaveRequests, overtimeRequests, workforceAgents } from "../drizzle/schema";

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
const request = (id: number, code: string, status = "pending") => ({ id, traineeCode: code, workforceAgentId: 2, workDate: "2026-12-12", reason: "ottt", status, decidedByName: null, decidedByOpenId: null, decidedAt: null, decisionNote: null, createdAt: 1 });

describe("anyone with the Requests page decides overtime", () => {
  beforeEach(() => {
    tables.set(workforceAgents, [{ id: 2, traineeCode: "T-62", fullName: "Hossam Ahmed", teamLeader: "Amr Ahmed", openId: null }, { id: 9, traineeCode: "MGMT-9", fullName: "Amr Ahmed", teamLeader: null, openId: "amr" }]);
    tables.set(overtimeRequests, [request(1, "T-62")]);
  });

  it.each(["ops_manager", "manager", "hr", "team_lead", "finance"])("THE CASE: Amr signed in as %s sees the Approve button and can approve", async (role) => {
    const amr = appRouter.createCaller(login(role, ["*"], "amr"));
    const list = await amr.overtimeRequests.list({});
    expect(list).toMatchObject({ ready: true, canDecide: true, mine: [] });
    expect(list.rows.map(r => [r.fullName, r.teamLeader, r.status])).toEqual([["Hossam Ahmed", "Amr Ahmed", "pending"]]);
    expect(await amr.overtimeRequests.countWaiting()).toBe(1);
    await expect(amr.overtimeRequests.decide({ id: 1, decision: "approved" })).resolves.toMatchObject({ ok: true });
    expect(written(overtimeRequests, "update")[0]!.values).toMatchObject({ status: "approved", decidedByOpenId: "amr" });
  });

  it("the team does not matter any more: a login with no team, no link and no list entry decides", async () => {
    tables.set(workforceAgents, [{ id: 2, traineeCode: "T-62", fullName: "Hossam Ahmed", teamLeader: null, openId: null }]);
    await expect(appRouter.createCaller(login("team_lead", ["*"], "nobody")).overtimeRequests.decide({ id: 1, decision: "approved" })).resolves.toMatchObject({ ok: true });
  });

  it("the Requests page is the key: without it the list is readable (from the Overtime page) but nothing can be decided", async () => {
    const noRequests = appRouter.createCaller(login("hr", ["/ot", "/my-profile"]));
    const list = await noRequests.overtimeRequests.list({});
    expect(list.canDecide).toBe(false);
    expect(await noRequests.overtimeRequests.countWaiting()).toBe(0);
    await expect(noRequests.overtimeRequests.decide({ id: 1, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/whoever can open the Requests page/) });
    expect(writes).toHaveLength(0);
    // with the page, and nothing else: yes
    await expect(appRouter.createCaller(login("hr", ["/requests"])).overtimeRequests.decide({ id: 1, decision: "approved" })).resolves.toMatchObject({ ok: true });
  });

  it("revoked access decides nothing; roles outside the list are refused whatever pages they hold", async () => {
    await expect(appRouter.createCaller(login("hr", null)).overtimeRequests.decide({ id: 1, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const role of ["bd", "it", "office_admin"]) await expect(appRouter.createCaller(login(role, ["*"])).overtimeRequests.decide({ id: 1, decision: "approved" }), role).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toHaveLength(0);
  });

  it("never their own: it is shown as theirs, not counted for them, and refused if tried", async () => {
    tables.set(overtimeRequests, [request(1, "T-62"), request(2, "MGMT-9")]);
    const amr = appRouter.createCaller(login("ops_manager", ["*"], "amr"));
    expect((await amr.overtimeRequests.list({})).mine).toEqual([2]);
    expect(await amr.overtimeRequests.countWaiting()).toBe(1);
    await expect(amr.overtimeRequests.decide({ id: 2, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(login("hr", ["*"])).overtimeRequests.decide({ id: 2, decision: "approved" })).resolves.toMatchObject({ ok: true }); // someone else does
  });

  it("refusing and withdrawing still need a reason; payroll is still not touched", async () => {
    const hr = appRouter.createCaller(login("hr", ["*"]));
    await expect(hr.overtimeRequests.decide({ id: 1, decision: "rejected" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const out = await hr.overtimeRequests.decide({ id: 1, decision: "approved" });
    expect(out.warnings[0]).toMatch(/Nothing was changed in payroll/);
    expect(writes.map(w => w.table).filter(t => t !== overtimeRequests)).toEqual([]);
  });

  it("the screens say it", () => {
    const panel = read("../client/src/components/OvertimeRequestsPanel.tsx");
    expect(panel).toContain("Anyone who can open this Requests page approves or refuses — but never their own request.");
    expect(panel).toContain("Your own request — someone else decides it");
    expect(panel).not.toContain("Approving and refusing is for the employee's team lead");
    expect(panel).not.toContain("ot-not-linked");
    expect(read("../client/src/pages/AgentPortal.tsx")).toContain("your team lead or manager approves or refuses");
  });
});

/* ── Add-ons from the 14 Dec 2026 whole-Hub audit ─────────────────────────────────────────────────────────── */
const leaveRow = (id: number, code: string, day: string, status = "approved") => ({ id, traineeCode: code, status, startDate: day, endDate: day, leaveDates: null, days: 1, leaveType: "unpaid", agentRequestId: null });

describe("F11: leave and overtime on the same day are allowed, and always said out loud", () => {
  beforeEach(() => {
    tables.set(workforceAgents, [{ id: 2, traineeCode: "T-62", fullName: "Hossam Ahmed", teamLeader: "Amr Ahmed", openId: null }]);
  });

  it("approving overtime on a day with approved leave: saved, with a second warning naming the person and the day", async () => {
    tables.set(overtimeRequests, [request(1, "T-62")]);
    tables.set(leaveRequests, [leaveRow(4, "T-62", "2026-12-12")]);
    const out = await appRouter.createCaller(staff("hr")).overtimeRequests.decide({ id: 1, decision: "approved" });
    expect(written(overtimeRequests, "update")[0]!.values).toMatchObject({ status: "approved" });
    expect(out.warnings).toHaveLength(2);
    expect(out.warnings[0]).toMatch(/WORKING day/);
    expect(out.warnings[1]).toMatch(/Hossam Ahmed now has BOTH approved leave and approved overtime on 2026-12-12/);
    expect(out.warnings[1]).toMatch(/Cancel one of the two/);
  });

  it("no leave that day, someone else's leave, a refused or pending leave: only the usual warning", async () => {
    tables.set(overtimeRequests, [request(1, "T-62")]);
    tables.set(leaveRequests, [leaveRow(5, "T-9", "2026-12-12"), leaveRow(6, "T-62", "2026-12-12", "rejected"), leaveRow(7, "T-62", "2026-12-13"), leaveRow(8, "T-62", "2026-12-12", "pending")]);
    const out = await appRouter.createCaller(staff("hr")).overtimeRequests.decide({ id: 1, decision: "approved" });
    expect(out.warnings).toHaveLength(1);
  });

  it("refusing or withdrawing overtime says nothing about leave", async () => {
    tables.set(overtimeRequests, [request(1, "T-62")]);
    tables.set(leaveRequests, [leaveRow(4, "T-62", "2026-12-12")]);
    const out = await appRouter.createCaller(staff("hr")).overtimeRequests.decide({ id: 1, decision: "rejected", note: "not needed" });
    expect(out.warnings.join(" ")).not.toMatch(/BOTH/);
  });

  it("approving leave on a day with approved overtime: saved, and the approver is warned", async () => {
    tables.set(leaveRequests, [leaveRow(4, "T-62", "2026-12-12", "pending")]);
    tables.set(overtimeRequests, [request(1, "T-62", "approved")]);
    const out = await appRouter.createCaller(staff("hr")).leave.decide({ id: 4, status: "approved", leaveType: "unpaid" });
    expect(written(leaveRequests, "update")[0]!.values).toMatchObject({ status: "approved" });
    expect(out.warnings).toEqual([expect.stringMatching(/Hossam Ahmed now has BOTH approved leave and approved overtime on 2026-12-12/)]);
  });

  it("leave with no overtime that day, someone else's overtime, or overtime not approved: no warning; refusing leave: no warning", async () => {
    const hr = appRouter.createCaller(staff("hr"));
    tables.set(leaveRequests, [leaveRow(4, "T-62", "2026-12-12", "pending")]);
    tables.set(overtimeRequests, [request(2, "T-9", "approved"), request(3, "T-62", "rejected"), request(5, "T-62", "pending"), { ...request(6, "T-62", "approved"), workDate: "2026-12-13" }]);
    expect((await hr.leave.decide({ id: 4, status: "approved", leaveType: "unpaid" })).warnings).toEqual([]);
    tables.set(overtimeRequests, [request(1, "T-62", "approved")]);
    expect((await hr.leave.decide({ id: 4, status: "rejected" })).warnings).toEqual([]);
  });

  it("nothing on the overtime list: the leave approval goes through with no warning", async () => {
    tables.set(leaveRequests, [leaveRow(4, "T-62", "2026-12-12", "pending")]);
    const out = await appRouter.createCaller(staff("hr")).leave.decide({ id: 4, status: "approved", leaveType: "unpaid" });
    expect(out).toMatchObject({ ok: true, warnings: [] });
  });

  it("both leave screens keep the warning on screen until closed", () => {
    expect(read("../client/src/pages/LeaveManagement.tsx").match(/out\?\.warnings \?\? \[\]\) toast\.warning\(w, \{ duration: Infinity, closeButton: true \}\)/g)).toHaveLength(2);
  });

  it("the employee may ask for overtime on a leave day and is told about the leave", async () => {
    const src = read("./routers.ts");
    expect(src).not.toMatch(/Overtime cannot be requested for a leave day/);
    expect(src).toMatch(/You also have approved leave on/);
  });
});

describe("F06: a client column in the candidate import is a client assignment", () => {
  const rows = (clientId?: number) => [{ name: "New Person", phone: "01000000001", ...(clientId ? { targetClientId: clientId } : {}) }];
  beforeEach(() => {
    tables.set(candidates, []);
    tables.set(clients, [{ id: 1, name: "Quantum", isActive: true }, { id: 2, name: "Old Client", isActive: false }]);
  });

  it.each(["team_lead", "ops_manager", "finance", "bd", "it"])("%s cannot route candidates to a client through the file — nothing is imported", async (role) => {
    await expect(appRouter.createCaller(staff(role)).candidates.bulkImport(rows(1))).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/Nothing was imported/) });
    expect(written(candidates, "insert")).toHaveLength(0);
  });

  it.each(["hr", "manager", "admin", "owner"])("%s can, to an active client", async (role) => {
    await expect(appRouter.createCaller(staff(role)).candidates.bulkImport(rows(1))).resolves.toMatchObject({ inserted: 1 });
  });

  it("a client that does not exist or is switched off refuses the whole file", async () => {
    const hr = appRouter.createCaller(staff("hr"));
    await expect(hr.candidates.bulkImport(rows(99))).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/does not exist/) });
    await expect(hr.candidates.bulkImport(rows(2))).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/Old Client is not an active client/) });
    expect(written(candidates, "insert")).toHaveLength(0);
  });

  it("a file with no client column imports for everyone who could import before", async () => {
    await expect(appRouter.createCaller(staff("team_lead")).candidates.bulkImport(rows())).resolves.toMatchObject({ inserted: 1 });
  });
});

describe("F12 / F26 / F27 / F28 / F34 / F36: dates, the export and two small leaks", () => {
  it("time export: a range over a year, a backwards range and an impossible date are refused — never cut short", async () => {
    const hr = appRouter.createCaller(staff("hr"));
    await expect(hr.timeTracking.timeExport({ from: "2025-01-01", to: "2026-12-31" })).rejects.toThrow(/366 days or fewer/);
    await expect(hr.timeTracking.timeExport({ from: "2026-12-10", to: "2026-12-01" })).rejects.toThrow(/start date is after the end date/);
    await expect(hr.timeTracking.timeExport({ from: "2026-02-31", to: "2026-03-05" })).rejects.toThrow(/does not exist/);
    // exactly one year is fine (no agents on file → an empty file, honestly empty)
    await expect(hr.timeTracking.timeExport({ from: "2026-01-01", to: "2026-12-31" })).resolves.toEqual({ csv: "", filename: "" });
  });

  it("time export: an unreachable database is an error, not an empty period", async () => {
    driver.database = undefined; delete process.env.DATABASE_URL;
    const db = await import("./db"); await db.closeDbPool();
    await expect(appRouter.createCaller(staff("hr")).timeTracking.timeExport({ from: "2026-12-01", to: "2026-12-05" })).rejects.toThrow(/could not reach its database/);
  });

  it("no time-tracking endpoint takes a date by shape alone any more", () => {
    const src = read("./routers.ts");
    const after = src.slice(src.indexOf("const DAY_KEY = z.string()") + 40);
    expect(after).not.toContain("z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/)");
    expect(src).toMatch(/guard\+\+ < TIME_EXPORT_MAX_DAYS/);
  });

  it("payroll upload: month 00 and month 13 are refused before anything is saved", async () => {
    const fin = appRouter.createCaller(staff("finance"));
    for (const month of ["2026-00", "2026-13", "2026-1", "26-11"]) {
      await expect(fin.payrollV2.uploadPayrollV2({ month, columns: ["CRDTS", "Base Salary (EGP)", "Working Hours", "Total Deductions (EGP)", "NET PAY (EGP)"], rows: [{ crdts: "1", baseSalary: 1000, workingHours: 160, totalDeductions: 0, netPay: 1000 }] })).rejects.toThrow(/not a real month/);
    }
    expect(writes).toHaveLength(0);
  });

  it("the password hint says 8, and the public health page no longer repeats the database's error", () => {
    const page = read("../client/src/pages/ChangePasswordPage.tsx");
    expect(page).toContain("At least 8 characters");
    expect(page).not.toContain("At least 6 characters");
    const index = read("./_core/index.ts");
    expect(index).toContain("res.status(503).json({ ok: false });");
    expect(index).not.toContain("error: (e as Error).message");
  });
});
