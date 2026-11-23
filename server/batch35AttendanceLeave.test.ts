/**
 * Batch 35 — audit of 23 Nov 2026, attendance and leave:
 *   A07 duplicate coaching rows · A08 supervisor-managed clock/breaks · A09 leave seeding policy ·
 *   A10 PTO on scheduled days only · A13 absence counted day by day · A18 concurrent leave requests.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentAuxLogs, agentSeparations, agentShifts, attendanceExceptions, campaigns, coachingSessions, leaveBalances,
  leavePolicies, leaveRequests, scheduleOverrides, workforceAgents,
} from "../drizzle/schema";
import { dayByDayDeficit, scheduledDates } from "./attendanceDeficit";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
const audit = vi.hoisted(() => ({ writeAudit: vi.fn(async (..._a: unknown[]) => true) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => audit);

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
/** Everything the code did, in order: "lock", "select:<table>", "insert:<table>", … with whether a transaction was open. */
const log: Array<{ op: string; table?: unknown; values?: Row; inTx: boolean }> = [];
let txDepth = 0;

function chainFor(op: string, initialTable?: unknown) {
  let table = initialTable;
  let payload: Row | undefined;
  const chain: Record<string, unknown> = {};
  for (const m of ["where", "orderBy", "limit", "for", "innerJoin", "leftJoin", "groupBy", "onDuplicateKeyUpdate"]) chain[m] = () => chain;
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.set = (v: Row) => { payload = v; return chain; };
  chain.values = (v: Row) => { payload = v; return chain; };
  chain.$returningId = async () => { log.push({ op, table, values: payload, inTx: txDepth > 0 }); return [{ id: 501 }]; };
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    log.push({ op, table, values: payload, inTx: txDepth > 0 });
    if (op === "select") return Promise.resolve(tables.get(table) ?? []).then(ok, bad);
    return Promise.resolve([{ affectedRows: 1, insertId: 501 }]).then(ok, bad);
  };
  return chain;
}
const database = {
  select: () => chainFor("select"),
  insert: (t: unknown) => chainFor("insert", t),
  update: (t: unknown) => chainFor("update", t),
  delete: (t: unknown) => chainFor("delete", t),
  execute: async (q: unknown) => { log.push({ op: /FOR UPDATE/i.test(JSON.stringify(q)) ? "lock" : "execute", inTx: txDepth > 0 }); return [[]]; },
  transaction: async (fn: (tx: unknown) => unknown) => { txDepth++; try { return await fn(database); } finally { txDepth--; } },
};
const staff = (role: string) => ({
  user: { id: 1, openId: `u-${role}`, role, name: role, email: `${role}@x.test`, permissions: ["*"] },
  agent: null, req: { headers: {} }, res: { cookie: () => {}, clearCookie: () => {} },
} as never);
const writesTo = (table: unknown) => log.filter(l => l.table === table && l.op !== "select");

let db: typeof import("./db");
let appRouter: typeof import("./routers")["appRouter"];
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  driver.database = database;
  tables.clear(); log.length = 0; audit.writeAudit.mockClear();
  db = await import("./db");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
});
afterEach(() => { vi.useRealTimers(); });

describe("A13 / A10 — absence is counted day by day, against the schedule's own calendar (pure)", () => {
  const H = 3600000;
  const weekdays = (date: string, dow: number) => dow !== 0 && dow !== 6;

  it("lists the scheduled days of a range", () => {
    expect(scheduledDates("2026-11-16", "2026-11-22", weekdays)).toEqual(["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20"]);
    expect(scheduledDates("2026-11-20", "2026-11-16", weekdays)).toEqual([]);
  });

  it("a missed day stays missed: hours worked on another day don't cancel it", () => {
    const out = dayByDayDeficit({ scheduled: ["2026-11-17"], dailyHours: 8, workedMsByDay: new Map([["2026-11-18", 8 * H]]), paidLeaveDates: [] });
    expect(out.unplannedHours).toBe(8);
  });

  it("overtime on one day doesn't make up for a short day", () => {
    const out = dayByDayDeficit({ scheduled: ["2026-11-16", "2026-11-17"], dailyHours: 8, workedMsByDay: new Map([["2026-11-16", 12 * H], ["2026-11-17", 5 * H]]), paidLeaveDates: [] });
    expect(out.unplannedHours).toBe(3);
  });

  it("a fully worked period has no unplanned hours, and a partly worked day counts only the gap", () => {
    expect(dayByDayDeficit({ scheduled: ["2026-11-16", "2026-11-17"], dailyHours: 8, workedMsByDay: new Map([["2026-11-16", 8 * H], ["2026-11-17", 8.5 * H]]), paidLeaveDates: [] }).unplannedHours).toBe(0);
    expect(dayByDayDeficit({ scheduled: ["2026-11-16"], dailyHours: 8, workedMsByDay: new Map([["2026-11-16", 6.25 * H]]), paidLeaveDates: [] }).unplannedHours).toBe(1.75);
  });

  it("paid leave covers its day; unpaid leave is reported but does not", () => {
    const out = dayByDayDeficit({ scheduled: ["2026-11-16", "2026-11-17", "2026-11-18"], dailyHours: 8, workedMsByDay: new Map([["2026-11-18", 8 * H]]), paidLeaveDates: ["2026-11-16"], unpaidLeaveDates: ["2026-11-17"] });
    expect(out).toEqual({ ptoDays: 1, unpaidLeaveDays: 1, unplannedHours: 8 });
  });

  it("leave on a day that was never scheduled is not PTO", () => {
    const out = dayByDayDeficit({ scheduled: ["2026-11-20"], dailyHours: 8, workedMsByDay: new Map([["2026-11-20", 8 * H]]), paidLeaveDates: ["2026-11-21", "2026-11-22"] });
    expect(out).toEqual({ ptoDays: 0, unpaidLeaveDays: 0, unplannedHours: 0 });
  });
});

describe("A13 / A10 — the Monthly Hours report uses that rule", () => {
  const agent = { traineeCode: "T-7", fullName: "Ali", shiftHours: "9:00 AM - 5:00 PM", offDay1: 0, offDay2: 1, jobTitle: null, joinDate: null, agentStatus: "active", nestingStatus: null, campaignId: 3, teamLeader: null, isDemo: false };
  const run = async (range: { from: string; to: string }, extra: () => void) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-18T23:00:00Z")); // Wed 18 Nov, 6pm US Eastern
    tables.set(workforceAgents, [agent]);
    tables.set(campaigns, [{ id: 3, clientName: "Quantum", workDays: "weekdays" }]);
    for (const t of [agentShifts, agentAuxLogs, leaveRequests, attendanceExceptions, agentSeparations, scheduleOverrides]) tables.set(t, []);
    extra();
    const rows = await appRouter.createCaller(staff("hr")).timeTracking.workedSummary({ traineeCode: "T-7", ...range });
    return rows[0]!;
  };

  it("missed yesterday, worked today: yesterday's 8 hours are still unplanned", async () => {
    const row = await run({ from: "2026-11-17", to: "2026-11-18" }, () => {
      tables.set(agentShifts, [{ id: 1, traineeCode: "T-7", clockIn: Date.parse("2026-11-18T14:00:00Z"), clockOut: Date.parse("2026-11-18T22:00:00Z") }]);
    });
    expect(row.scheduledHrs).toBe(8);   // the schedule stops at yesterday
    expect(row.workedHrs).toBe(8);      // today's work is still shown as worked
    expect(row.unplannedHrs).toBe(8);   // …but it does not erase yesterday
  });

  it("approved leave on a campaign off day is not PTO hours", async () => {
    const row = await run({ from: "2026-11-14", to: "2026-11-14" }, () => { // Saturday, weekdays-only campaign
      tables.set(leaveRequests, [{ id: 1, traineeCode: "T-7", status: "approved", leaveType: "annual", startDate: "2026-11-14", endDate: "2026-11-14", leaveDates: JSON.stringify(["2026-11-14"]) }]);
    });
    expect(row.scheduledHrs).toBe(0);
    expect(row.ptoHrs).toBe(0);
  });

  it("approved leave on a scheduled day is PTO and is not counted as absence", async () => {
    const row = await run({ from: "2026-11-17", to: "2026-11-17" }, () => {
      tables.set(leaveRequests, [{ id: 1, traineeCode: "T-7", status: "approved", leaveType: "annual", startDate: "2026-11-17", endDate: "2026-11-17", leaveDates: JSON.stringify(["2026-11-17"]) }]);
    });
    expect(row.scheduledHrs).toBe(8);
    expect(row.ptoHrs).toBe(8);
    expect(row.unplannedHrs).toBe(0);
  });
});

describe("A08 — supervisor-managed clock and breaks use the agent's locked transitions", () => {
  const flagged = { id: 7, traineeCode: "M-7", mustLogAux: true };

  it("clock-in: locks the employee row, then checks, then writes — inside one transaction", async () => {
    tables.set(workforceAgents, [flagged]); tables.set(agentShifts, []);
    await appRouter.createCaller(staff("hr")).timeTracking.mgmtAuxClockIn({ traineeCode: "M-7" });
    const lockAt = log.findIndex(l => l.op === "lock");
    const checkAt = log.findIndex(l => l.op === "select" && l.table === agentShifts);
    const insertAt = log.findIndex(l => l.op === "insert" && l.table === agentShifts);
    expect(lockAt).toBeGreaterThan(-1);
    expect(lockAt).toBeLessThan(checkAt);
    expect(checkAt).toBeLessThan(insertAt);
    expect(log[lockAt]!.inTx && log[checkAt]!.inTx && log[insertAt]!.inTx).toBe(true);
    expect(audit.writeAudit.mock.calls.map(c => c[1])).toEqual(["mgmt_aux_clock_in"]);
  });

  it("clock-in is refused when a shift is already open (the second supervisor sees the first one's row)", async () => {
    tables.set(workforceAgents, [flagged]); tables.set(agentShifts, [{ id: 1, traineeCode: "M-7", clockIn: 1, clockOut: null }]);
    await expect(appRouter.createCaller(staff("hr")).timeTracking.mgmtAuxClockIn({ traineeCode: "M-7" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writesTo(agentShifts)).toHaveLength(0);
  });

  it("clock-out closes every open break together with the shift", async () => {
    tables.set(workforceAgents, [flagged]);
    tables.set(agentShifts, [{ id: 1, traineeCode: "M-7", clockIn: Date.now() - 3600000, clockOut: null }]);
    tables.set(agentAuxLogs, [{ id: 21, traineeCode: "M-7", startTime: Date.now() - 600000, endTime: null }, { id: 22, traineeCode: "M-7", startTime: Date.now() - 300000, endTime: null }]);
    await appRouter.createCaller(staff("hr")).timeTracking.mgmtAuxClockOut({ traineeCode: "M-7" });
    const auxUpdates = writesTo(agentAuxLogs).filter(l => l.op === "update");
    expect(auxUpdates).toHaveLength(2);
    for (const u of auxUpdates) { expect(u.values!.endTime).toBeTypeOf("number"); expect(u.inTx).toBe(true); }
    expect(writesTo(agentShifts).filter(l => l.op === "update")).toHaveLength(1);
    expect(log.some(l => l.op === "lock")).toBe(true);
    expect(JSON.stringify(audit.writeAudit.mock.calls[0])).toContain("\\\"closedBreaks\\\":2");
  });

  it("breaks: one open break at a time, started and ended under the same lock, both audited", async () => {
    tables.set(workforceAgents, [flagged]); tables.set(agentAuxLogs, []);
    await appRouter.createCaller(staff("hr")).timeTracking.mgmtAuxStartBreak({ traineeCode: "M-7", auxType: "break" });
    expect(log.findIndex(l => l.op === "lock")).toBeLessThan(log.findIndex(l => l.op === "insert" && l.table === agentAuxLogs));
    tables.set(agentAuxLogs, [{ id: 21, traineeCode: "M-7", startTime: Date.now() - 600000, endTime: null }]);
    await expect(appRouter.createCaller(staff("hr")).timeTracking.mgmtAuxStartBreak({ traineeCode: "M-7", auxType: "break" })).rejects.toMatchObject({ code: "CONFLICT" });
    await appRouter.createCaller(staff("hr")).timeTracking.mgmtAuxEndBreak({ traineeCode: "M-7" });
    expect(audit.writeAudit.mock.calls.map(c => c[1])).toEqual(["mgmt_aux_start_break", "mgmt_aux_end_break"]);
  });

  it("an employee who is not flagged for management AUX is refused, with nothing written", async () => {
    tables.set(workforceAgents, [{ ...flagged, mustLogAux: false }]);
    await expect(appRouter.createCaller(staff("hr")).timeTracking.mgmtAuxClockIn({ traineeCode: "M-7" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writesTo(agentShifts)).toHaveLength(0);
  });
});

describe("A18 — two leave requests for the same person cannot both pass the overlap check", () => {
  it("locks the employee row before reading existing requests, in a transaction of its own", async () => {
    tables.set(leaveRequests, []); tables.set(workforceAgents, [{ id: 7 }]);
    await db.createLeaveRequestRow({ traineeCode: "T-7", startDate: "2026-12-01", endDate: "2026-12-01", dates: ["2026-12-01"] });
    const lockAt = log.findIndex(l => l.op === "lock");
    const readAt = log.findIndex(l => l.op === "select" && l.table === leaveRequests);
    const insertAt = log.findIndex(l => l.op === "insert" && l.table === leaveRequests);
    expect(lockAt).toBeGreaterThan(-1);
    expect(lockAt).toBeLessThan(readAt);
    expect(readAt).toBeLessThan(insertAt);
    expect(log[lockAt]!.inTx && log[readAt]!.inTx && log[insertAt]!.inTx).toBe(true);
  });

  it("uses the caller's transaction when there is one, and still locks first", async () => {
    tables.set(leaveRequests, []); tables.set(workforceAgents, [{ id: 7 }]);
    await database.transaction(async (tx) => { await db.createLeaveRequestRow({ traineeCode: "T-7", startDate: "2026-12-02", endDate: "2026-12-02" }, tx as never); });
    expect(log.findIndex(l => l.op === "lock")).toBeLessThan(log.findIndex(l => l.op === "select" && l.table === leaveRequests));
  });

  it("the request that comes second sees the first and is refused", async () => {
    tables.set(leaveRequests, [{ id: 1, startDate: "2026-12-01", endDate: "2026-12-01", leaveDates: JSON.stringify(["2026-12-01"]) }]);
    await expect(db.createLeaveRequestRow({ traineeCode: "T-7", startDate: "2026-12-01", endDate: "2026-12-01", dates: ["2026-12-01"] })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writesTo(leaveRequests)).toHaveLength(0);
  });
});

describe("A09 — seeding leave balances follows the saved policy and the employment date", () => {
  const thisYear = new Date().getFullYear();
  const longServing = { traineeCode: "T-1", createdAt: Date.now(), joinDate: Date.parse("2019-03-01T00:00:00Z"), campaignId: 3 };
  const seed = async (policies: Row[], agents: Row[], clientId?: number) => {
    tables.set(leavePolicies, policies); tables.set(campaigns, [{ id: 3, clientId: 1 }, { id: 4, clientId: 2 }]);
    tables.set(workforceAgents, agents); tables.set(leaveBalances, []);
    await appRouter.createCaller(staff("hr")).leave.seedBalances({ year: thisYear, ...(clientId ? { clientId } : {}) });
    return writesTo(leaveBalances).filter(l => l.op === "insert").map(l => l.values!);
  };
  const policy = (clientId: number | null, annualDays: number, casualDays: number, over: Row = {}) => ({ clientId, annualDays, casualDays, prorateEnabled: true, probationMonths: 0, ...over });

  it("seeding ALL clients applies the saved global policy (it used to hand out 21 / 6)", async () => {
    const [bal] = await seed([policy(null, 30, 10)], [longServing]);
    expect(bal).toMatchObject({ traineeCode: "T-1", annualTotal: 30, casualTotal: 10 });
  });

  it("each employee gets their own client's policy, others fall back to the global one", async () => {
    const out = await seed([policy(null, 30, 10), policy(2, 15, 3)], [longServing, { ...longServing, traineeCode: "T-2", campaignId: 4 }]);
    expect(out.find(b => b.traineeCode === "T-1")).toMatchObject({ annualTotal: 30, casualTotal: 10 });
    expect(out.find(b => b.traineeCode === "T-2")).toMatchObject({ annualTotal: 15, casualTotal: 3 });
  });

  it("with no policy saved at all, the built-in 21 / 6 still applies", async () => {
    const [bal] = await seed([], [longServing]);
    expect(bal).toMatchObject({ annualTotal: 21, casualTotal: 6 });
  });

  it("a long-serving employee whose record was created this month keeps the full allowance", async () => {
    const [bal] = await seed([policy(null, 24, 6)], [{ ...longServing, createdAt: Date.now() }]);
    expect(bal).toMatchObject({ annualTotal: 24, casualTotal: 6 });
  });

  it("someone who really joined this year is still prorated", async () => {
    const joinedJuly = { traineeCode: "T-3", createdAt: Date.now(), joinDate: new Date(thisYear, 6, 10).getTime(), campaignId: 3 };
    const [bal] = await seed([policy(null, 24, 6)], [joinedJuly]);
    expect(bal).toMatchObject({ annualTotal: 12, casualTotal: 3 }); // July–December = 6 of 12 months
  });
});

describe("A07 — a coaching file with two rows for the same agent and day is refused", () => {
  const session = (crdts: string, sessionDate: string) => ({ crdts, sessionDate, coachingHours: 1, bonusAmount: 50 });

  it("refuses the whole file, names the duplicate, and saves nothing", async () => {
    tables.set(coachingSessions, []); tables.set(workforceAgents, []);
    await expect(appRouter.createCaller(staff("hr")).coaching.upload({ cycleKey: "2026-11", sessions: [session("114007", "2026-11-03"), session("114008", "2026-11-03"), session("114007", "2026-11-03")] as never }))
      .rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("114007 on 2026-11-03 (2 rows)") });
    expect(writesTo(coachingSessions)).toHaveLength(0);
  });

  it("a file with one row per agent per day is saved as before", async () => {
    tables.set(coachingSessions, []); tables.set(workforceAgents, []);
    const out = await appRouter.createCaller(staff("hr")).coaching.upload({ cycleKey: "2026-11", sessions: [session("114007", "2026-11-03"), session("114007", "2026-11-04"), session("114008", "2026-11-03")] as never });
    expect(out).toMatchObject({ inserted: 3, replaced: 0 });
    expect(writesTo(coachingSessions).filter(l => l.op === "insert")).toHaveLength(3);
  });
});
