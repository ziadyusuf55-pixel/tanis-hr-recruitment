/**
 * Batch 63 (7 Dec 2026) — the 6 Dec re-audit (F01–F08), overtime requests (employee asks, team lead decides),
 * the dialer attendance check, and the month a Quantum violation belongs to on payroll.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentWarnings, campaigns, clients, leaveBalances, leaveCarryOvers, leaveRequests, overtimeRequests, payrollRecords, scheduleOverrides, warningViolations, workforceAgents } from "../drizzle/schema";
import { isRealDay } from "../shared/realDay";
import { dialerCheck, dialerNumbersIn } from "../shared/dialerCheck";
import { headcountSeries, spellsOf } from "../shared/headcount";
import { ledgerProblem } from "../shared/leaveCarryOver";
import { PROCEDURE_PAGES } from "../shared/procedurePages.generated";
import { canAccessPath } from "../client/src/lib/roleTabs";
import { REQUEST_TYPE_COLORS, requestColor } from "../client/src/lib/requestColors";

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

const agent = (traineeCode: string) => ({ user: null, agent: { traineeCode, mustChangePassword: false }, req: { headers: {} }, res } as never);
const cairoToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const plusDays = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

describe("F08 — a date must exist", () => {
  it("31 February is refused, 29 February 2028 is accepted", () => {
    expect(isRealDay("2026-02-31")).toBe(false);
    expect(isRealDay("2027-02-29")).toBe(false);
    expect(isRealDay("2026-13-01")).toBe(false);
    expect(isRealDay("2028-02-29")).toBe(true);
    expect(isRealDay("2026-12-07")).toBe(true);
    expect(isRealDay(null)).toBe(false);
  });
  it("the server refuses it wherever a day is typed", async () => {
    const hr = appRouter.createCaller(staff("hr"));
    await expect(hr.warnings.policyFor({ traineeCode: "Q-1", date: "2026-02-31" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(appRouter.createCaller(agent("T-1")).overtimeRequests.request({ workDate: "2026-02-31", hours: 1, reason: "cover" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(hr.dialerCheck.run({ pasted: "114000", date: "2026-11-31" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("overtime = working on a day off; the employee asks, the team lead decides", () => {
  const tomorrow = () => plusDays(cairoToday(), 1);
  const dowOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
  const lead = { id: 1, traineeCode: "TL-1", fullName: "Lead One", teamLeader: null, openId: "tl-1", employeeType: "team_lead", offDay1: null, offDay2: null, campaignId: 10 };
  const mine = () => ({ id: 2, traineeCode: "T-1", fullName: "Agent One", teamLeader: "Lead One", openId: null, offDay1: dowOf(tomorrow()), offDay2: null, campaignId: 10 });
  const other = { id: 3, traineeCode: "T-2", fullName: "Agent Two", teamLeader: "Lead Two", openId: null, offDay1: null, offDay2: null, campaignId: 10 };
  const request = (id: number, code: string, status = "pending", workDate = "2026-12-08") => ({ id, traineeCode: code, workforceAgentId: 2, workDate, reason: "Cover the queue", status, decidedByName: null, decidedByOpenId: null, decidedAt: null, decisionNote: null, createdAt: 1 });
  beforeEach(() => {
    tables.set(workforceAgents, [lead, mine(), other]); tables.set(overtimeRequests, []);
    tables.set(campaigns, [{ id: 10, clientId: 1, workDays: "all" }]); tables.set(leaveRequests, []); tables.set(scheduleOverrides, []);
  });

  it("the employee asks to work one of their days off: saved as pending, with no hours", async () => {
    const out = await appRouter.createCaller(agent("T-1")).overtimeRequests.request({ workDate: tomorrow(), reason: "Cover the queue" });
    expect(out).toEqual({ ok: true, warnings: [] });
    const saved = written(overtimeRequests, "insert")[0]!.values!;
    expect(saved).toMatchObject({ traineeCode: "T-1", workforceAgentId: 2, workDate: tomorrow(), status: "pending" });
    expect(saved).not.toHaveProperty("minutes");
    expect(read("../drizzle/0048_overtime_requests.sql")).not.toMatch(/minutes|hours/);
  });

  it("refused on a working day — overtime is never extra hours on a day you already work", async () => {
    const me = appRouter.createCaller(agent("T-1"));
    await expect(me.overtimeRequests.request({ workDate: plusDays(cairoToday(), 2), reason: "stay late" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/is a working day for you\. Overtime means working on your day off/) });
    // @ts-expect-error hours are not part of an overtime request any more
    await me.overtimeRequests.request({ workDate: tomorrow(), reason: "two hours", hours: 2 });
    expect(written(overtimeRequests, "insert")[0]!.values).not.toHaveProperty("hours");
  });

  it("a one-week swap decides which day is off; a day the campaign is closed counts as a day off", async () => {
    const me = appRouter.createCaller(agent("T-1"));
    const day = tomorrow();
    const monday = (() => { const d = new Date(`${day}T00:00:00Z`); const w = d.getUTCDay(); d.setUTCDate(d.getUTCDate() + (w === 0 ? -6 : 1 - w)); return d.toISOString().slice(0, 10); })();
    // this week the off day was swapped away from tomorrow → tomorrow is a working day
    tables.set(scheduleOverrides, [{ id: 1, traineeCode: "T-1", weekOf: monday, offDay1: (dowOf(day) + 3) % 7, offDay2: null, cancelledAt: null }]);
    await expect(me.overtimeRequests.request({ workDate: day, reason: "swapped week" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(scheduleOverrides, []);
    // a weekdays-only campaign: the coming Saturday is closed, so it can be asked for
    const saturday = Array.from({ length: 7 }, (_, i) => plusDays(cairoToday(), i + 1)).find(d => dowOf(d) === 6)!;
    tables.set(workforceAgents, [{ ...mine(), offDay1: null }]);
    tables.set(campaigns, [{ id: 10, clientId: 1, workDays: "weekdays" }]);
    await expect(me.overtimeRequests.request({ workDate: saturday, reason: "weekend cover" })).resolves.toMatchObject({ ok: true });
  });

  it("refused: the same day twice, a leave day, a day too old or too far, staff asking for someone", async () => {
    const me = appRouter.createCaller(agent("T-1"));
    const day = tomorrow();
    tables.set(overtimeRequests, [request(5, "T-1", "pending", day)]);
    await expect(me.overtimeRequests.request({ workDate: day, reason: "again" })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/waiting for your team lead/) });
    tables.set(overtimeRequests, [request(5, "T-1", "approved", day)]);
    await expect(me.overtimeRequests.request({ workDate: day, reason: "again" })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/already approved/) });
    tables.set(overtimeRequests, [request(5, "T-1", "rejected", day), request(6, "T-2", "pending", day)]); // a refused one, or someone else's, does not block
    await expect(me.overtimeRequests.request({ workDate: day, reason: "again" })).resolves.toMatchObject({ ok: true });
    tables.set(overtimeRequests, []);
    tables.set(leaveRequests, [{ id: 1, traineeCode: "T-1", status: "approved", startDate: day, endDate: day, leaveDates: null }]);
    await expect(me.overtimeRequests.request({ workDate: day, reason: "on leave" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/approved leave/) });
    await expect(me.overtimeRequests.request({ workDate: plusDays(cairoToday(), -8), reason: "old day" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(me.overtimeRequests.request({ workDate: plusDays(cairoToday(), 32), reason: "far day" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(appRouter.createCaller(staff("hr")).overtimeRequests.request({ workDate: day, reason: "for them" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("an employee with no team lead on record is told so", async () => {
    tables.set(workforceAgents, [{ ...mine(), teamLeader: null }]);
    const out = await appRouter.createCaller(agent("T-1")).overtimeRequests.request({ workDate: tomorrow(), reason: "cover" });
    expect(out.warnings[0]).toMatch(/no team lead/);
  });

  it("the employee sees and cancels only their own pending request", async () => {
    tables.set(overtimeRequests, [request(5, "T-1"), request(6, "T-2"), request(7, "T-1", "approved")]);
    const me = appRouter.createCaller(agent("T-1"));
    expect((await me.overtimeRequests.myList()).rows.map(r => r.id)).toEqual([5, 7]);
    await expect(me.overtimeRequests.cancelMine({ id: 6 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(me.overtimeRequests.cancelMine({ id: 7 })).rejects.toMatchObject({ code: "CONFLICT" }); // Batch 64: already decided
    await me.overtimeRequests.cancelMine({ id: 5 });
    expect(written(overtimeRequests, "update")[0]!.values).toMatchObject({ status: "cancelled" });
  });

  it("the team lead approves their own team: the plan is said to change, payroll is not touched", async () => {
    tables.set(overtimeRequests, [request(5, "T-1")]);
    const out = await appRouter.createCaller(staff("team_lead", "tl-1")).overtimeRequests.decide({ id: 5, decision: "approved" });
    expect(out.warnings[0]).toMatch(/2026-12-08 is now a WORKING day for Agent One on the operation plan \(their day off is cancelled\)\. Nothing was changed in payroll/);
    expect(written(overtimeRequests, "update")[0]!.values).toMatchObject({ status: "approved", decidedByOpenId: "tl-1" });
    expect(writes.map(w => w.table).filter(t => t !== overtimeRequests)).toEqual([]);
    expect(audit.writeAudit).toHaveBeenCalled();
  });

  it("an approval can be withdrawn with a reason: the day is a day off again", async () => {
    const tl = appRouter.createCaller(staff("team_lead", "tl-1"));
    tables.set(overtimeRequests, [request(5, "T-1", "approved"), request(6, "T-1", "pending", "2026-12-09")]);
    await expect(tl.overtimeRequests.decide({ id: 5, decision: "withdrawn" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(tl.overtimeRequests.decide({ id: 6, decision: "withdrawn", note: "not needed" })).rejects.toMatchObject({ code: "CONFLICT" });
    const out = await tl.overtimeRequests.decide({ id: 5, decision: "withdrawn", note: "Queue is covered" });
    expect(out.warnings[0]).toMatch(/is a day off again for Agent One/);
    expect(written(overtimeRequests, "update")[0]!.values).toMatchObject({ status: "cancelled", decisionNote: "Queue is covered" });
  });

  it("refused: another team's request, their own, one already decided, a refusal with no reason", async () => {
    const tl = appRouter.createCaller(staff("team_lead", "tl-1"));
    tables.set(overtimeRequests, [request(6, "T-2"), request(7, "TL-1"), request(8, "T-1", "approved"), request(9, "T-1")]);
    await expect(tl.overtimeRequests.decide({ id: 6, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(tl.overtimeRequests.decide({ id: 7, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(tl.overtimeRequests.decide({ id: 8, decision: "rejected", note: "late" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(tl.overtimeRequests.decide({ id: 9, decision: "rejected" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(tl.overtimeRequests.decide({ id: 404, decision: "approved" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(writes).toHaveLength(0);
    await expect(appRouter.createCaller(staff("team_lead", "nobody")).overtimeRequests.decide({ id: 9, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("only the team lead decides (owner and system admin can); HR, managers and finance read", async () => {
    tables.set(overtimeRequests, [request(5, "T-1"), request(6, "T-2")]);
    for (const role of ["hr", "manager", "ops_manager", "finance", "bd", "office_admin", "it"]) {
      await expect(appRouter.createCaller(staff(role)).overtimeRequests.decide({ id: 5, decision: "approved" }), role).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(appRouter.createCaller(staff("owner")).overtimeRequests.decide({ id: 6, decision: "approved" })).resolves.toMatchObject({ ok: true });
    const forHr = await appRouter.createCaller(staff("hr")).overtimeRequests.list({});
    expect(forHr).toMatchObject({ ready: true, canDecide: false });
    expect(forHr.rows.map(r => r.id)).toEqual([5, 6]);
    const forLead = await appRouter.createCaller(staff("team_lead", "tl-1")).overtimeRequests.list({});
    expect(forLead.canDecide).toBe(true);
    expect(forLead.rows.map(r => [r.id, r.fullName])).toEqual([[5, "Agent One"]]);
    for (const role of ["bd", "office_admin", "it"]) await expect(appRouter.createCaller(staff(role)).overtimeRequests.list({}), role).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("the number on the Requests menu counts what THIS login can decide", async () => {
    tables.set(overtimeRequests, [request(5, "T-1"), request(6, "T-2"), request(7, "T-1", "approved"), request(8, "TL-1")]);
    expect(await appRouter.createCaller(staff("team_lead", "tl-1")).overtimeRequests.countWaiting()).toBe(1); // own team, not their own request
    expect(await appRouter.createCaller(staff("owner")).overtimeRequests.countWaiting()).toBe(3);
    expect(await appRouter.createCaller(staff("admin")).overtimeRequests.countWaiting()).toBe(3);
    for (const role of ["hr", "manager", "finance", "office_admin"]) expect(await appRouter.createCaller(staff(role)).overtimeRequests.countWaiting(), role).toBe(0);
    expect(await appRouter.createCaller(staff("team_lead", "nobody")).overtimeRequests.countWaiting()).toBe(0);
    expect(read("../client/src/components/DashboardLayout.tsx")).toContain("const unreadCount = Number(unreadRequests) + Number(overtimeWaiting);");
  });

  it("APPROVED overtime turns the day off into a working day on the operation plan — pending does not", async () => {
    const me = appRouter.createCaller(agent("T-1"));
    // the day the plan itself shows as this week's day off
    const day = (await me.workforce.getMyOperationPlan({ weekOffset: 0 }))!.days.find(d => d.status === "off")!.date;
    const statusOf = async () => (await me.workforce.getMyOperationPlan({ weekOffset: 0 }))!.days.find(d => d.date === day);
    expect(await statusOf()).toMatchObject({ status: "off", overtime: false });
    tables.set(overtimeRequests, [request(5, "T-1", "pending", day)]);
    expect(await statusOf()).toMatchObject({ status: "off", overtime: false });
    tables.set(overtimeRequests, [request(5, "T-1", "approved", day)]);
    expect(await statusOf()).toMatchObject({ status: "work", overtime: true });
    expect((await me.workforce.getMyOperationPlan({ weekOffset: 0 }))!.days.filter(d => d.overtime)).toHaveLength(1); // that day only
    tables.set(overtimeRequests, [request(5, "T-1", "cancelled", day), request(6, "T-2", "approved", day)]); // withdrawn, or someone else's
    expect(await statusOf()).toMatchObject({ status: "off", overtime: false });
  });

  it("every plan builder, and the screens, carry the overtime mark", () => {
    const src = read("./routers.ts");
    expect(src.match(/status: \(isOff \|\| \(isCampaignOff && !overtime\)\) \? "off" : "work" as "off" \| "work", overtime \}/g)).toHaveLength(4);
    expect(src).not.toMatch(/status: \(isOff \|\| isCampaignOff\) \?/);
    expect(src).toContain("if (isOvertimeDay(agent, day, ov)) return false; // approved overtime: a working day");
    expect(read("../client/src/pages/Operations.tsx")).toContain('day.status === "off" ? "Off" : day.overtime ? "OT" : "On"');
    const portal = read("../client/src/pages/AgentPortal.tsx");
    expect(portal).toContain('.overtime ? "Overtime" : isWork ? "Work" : "Off"');
    expect(portal).toContain("Overtime means working on one of your days off");
    expect(portal).not.toContain("Overtime hours");
  });

  it("before the table exists: the list says so, asking is refused clearly, and the plan still works", async () => {
    const missing = Object.assign(new Error("Table 'x.overtime_requests' doesn't exist"), { code: "ER_NO_SUCH_TABLE", errno: 1146 });
    const spy = vi.spyOn(database, "select").mockImplementation((() => {
      const chain = chainFor("select");
      const from = chain.from as (t: unknown) => unknown;
      chain.from = (t: unknown) => { if (t === overtimeRequests) { chain.then = (_ok: unknown, bad?: (e: unknown) => unknown) => Promise.reject(missing).then(undefined, bad); } return from(t); };
      return chain;
    }) as never);
    try {
      expect(await appRouter.createCaller(staff("hr")).overtimeRequests.list({})).toMatchObject({ ready: false, rows: [] });
      expect(await appRouter.createCaller(agent("T-1")).overtimeRequests.myList()).toMatchObject({ ready: false, rows: [] });
      await expect(appRouter.createCaller(agent("T-1")).overtimeRequests.request({ workDate: tomorrow(), reason: "cover" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect((await appRouter.createCaller(agent("T-1")).workforce.getMyOperationPlan({ weekOffset: 0 }))!.days).toHaveLength(7);
    } finally { spy.mockRestore(); }
  });

  it("the screens: the form is in the portal's Requests tab, the list on Requests and Overtime", () => {
    const portal = read("../client/src/pages/AgentPortal.tsx");
    expect(portal).toContain("<OvertimeRequestSection theme={theme} />");
    expect(portal).toContain("An approval is not a payment");
    expect(read("../client/src/pages/OTLog.tsx")).toContain("<OvertimeRequestsPanel />");
    expect(read("../client/src/pages/Requests.tsx")).toContain("<OvertimeRequestsPanel />"); // owner: "it should be added at Requests"
    expect(PROCEDURE_PAGES["overtimeRequests.decide"]).toEqual(["/ot", "/requests"]);
    expect(PROCEDURE_PAGES["overtimeRequests.list"]).toEqual(["/ot", "/requests"]);
    expect(canAccessPath("team_lead", "/ot")).toBe(true);
    expect(canAccessPath("team_lead", "/requests")).toBe(true);
    // no salary table is named anywhere in the overtime-request code
    const src = read("./routers.ts");
    const code = src.slice(src.indexOf("const overtimeRequestsRouter = router({"), src.indexOf("const otRouter = router({"));
    expect(code).not.toMatch(/payrollRecords|payrollAdjustments|cycleOT/);
  });
});

describe("every kind of request has its own colour", () => {
  it("overtime is green, sick is yellow, resignation is red — and every kind the Hub knows has one", () => {
    expect(REQUEST_TYPE_COLORS.overtime!.chip).toContain("emerald");
    expect(REQUEST_TYPE_COLORS.sick_note!.chip).toContain("yellow");
    expect(REQUEST_TYPE_COLORS.resignation!.chip).toContain("red");
    const page = read("../client/src/pages/Requests.tsx");
    const labels = page.slice(page.indexOf("const REQUEST_TYPE_LABELS"), page.indexOf("const LEAVE_TYPES"));
    const kinds = Array.from(labels.matchAll(/^  (\w+): "/gm)).map(m => m[1]!);
    expect(kinds.length).toBeGreaterThanOrEqual(12);
    for (const k of kinds) expect(REQUEST_TYPE_COLORS[k], k).toBeDefined();
    // no two kinds share a colour, and an unknown kind falls back to grey instead of breaking
    expect(new Set(Object.values(REQUEST_TYPE_COLORS).map(c => c.hex)).size).toBe(Object.keys(REQUEST_TYPE_COLORS).length);
    expect(requestColor("something_new")).toBe(REQUEST_TYPE_COLORS.other);
    // the colour never stands alone: the written name is always beside it
    expect(page).toContain("requestColor(req.type).chip}`}>{REQUEST_TYPE_LABELS[req.type] ?? req.type}");
    expect(read("../client/src/pages/AgentPortal.tsx")).toContain("requestColor(req.type).hex");
  });
});

describe("office support staff see their details and appraisals only", () => {
  it("the payslip, leave and history boxes are not shown to them; everyone else keeps the page", () => {
    const page = read("../client/src/pages/MyProfile.tsx");
    expect(page).toContain('const officeOnly = useAuth().user?.role === "office_admin";');
    expect(page).toContain("{!officeOnly && <MyPayslipSection />}");
    expect(page).toContain("{!officeOnly && <MyLeaveSection />}");
    expect(page).toContain("{!officeOnly && <MyHistorySection />}");
    expect(page).toMatch(/\n      <MyAppraisalsSection \/>/);
  });
});

describe("the dialer check — who is scheduled but not logged in", () => {
  const person = (code: string, crdts: string | null, more: Partial<Parameters<typeof dialerCheck>[0][number]> = {}) =>
    ({ traineeCode: code, fullName: `Name ${code}`, alias: null, crdts, teamLeader: "Lead One", shiftHours: null, scheduled: true, onLeave: false, former: false, ...more });

  it("reads the numbers out of whatever is pasted", () => {
    expect(dialerNumbersIn("114000 Ali READY 00:12\n114001\tMona INCALL\n114000 again, ext 12")).toEqual(["114000", "114001"]);
    expect(dialerNumbersIn("")).toEqual([]);
  });

  it("plan says 20, dialer shows 19 — the missing one is named", () => {
    const people = Array.from({ length: 20 }, (_, i) => person(`T-${i}`, String(114000 + i)));
    const pasted = people.slice(0, 19).map(p => `${p.crdts} ${p.fullName} READY`).join("\n");
    const out = dialerCheck(people, pasted);
    expect(out.expected).toBe(20);
    expect(out.present).toHaveLength(19);
    expect(out.missing.map(p => p.traineeCode)).toEqual(["T-19"]);
  });

  it("separates off days, leave, leavers, people with no number and unknown numbers", () => {
    const out = dialerCheck([
      person("A", "114001"), person("B", "114002"),
      person("C", "114003", { scheduled: false }),            // day off but logged in
      person("D", "114004", { onLeave: true }),               // on leave, not logged in
      person("E", "114005", { former: true }),                // left, number still logged in
      person("F", null),                                      // no dialer number
      person("G", "114007", { scheduled: false }),            // day off, not logged in: not mentioned
    ], "114001\n114003\n114005\n114999\n07\n2026");
    expect(out.present.map(p => p.traineeCode)).toEqual(["A"]);
    expect(out.missing.map(p => p.traineeCode)).toEqual(["B"]);
    expect(out.unexpected).toEqual([expect.objectContaining({ traineeCode: "C", why: "day off today" })]);
    expect(out.onLeave.map(p => p.traineeCode)).toEqual(["D"]);
    expect(out.formerLoggedIn.map(p => p.traineeCode)).toEqual(["E"]);
    expect(out.noNumber.map(p => p.traineeCode)).toEqual(["F"]);
    expect(out.unknownNumbers).toEqual(["114999"]); // "2026" is not the length of a dialer number
    expect(out.expected).toBe(2); // A and B — F has no number and is listed apart
  });

  it("a number reused by a current employee is theirs, not the leaver's; a shared number is said", () => {
    const out = dialerCheck([person("OLD", "114001", { former: true }), person("NEW", "114001"), person("X", "114002"), person("Y", "114002")], "114001");
    expect(out.present.map(p => p.traineeCode)).toEqual(["NEW"]);
    expect(out.formerLoggedIn).toEqual([]);
    expect(out.sharedNumbers).toEqual([{ crdts: "114002", people: ["Name X", "Name Y"] }]);
  });

  it("the server builds the day from schedule, leave and status — a team lead gets their own team only", async () => {
    const w = (id: number, code: string, crdts: string | null, more: Row = {}) => ({ id, traineeCode: code, fullName: `Name ${code}`, alias: null, crdts, teamLeader: "Lead One", shiftHours: "9-5", offDay1: null, offDay2: null, agentStatus: "active", isDemo: false, campaignId: 10, employeeType: "agent", joinDate: null, openId: null, ...more });
    tables.set(workforceAgents, [
      w(1, "TL-1", null, { fullName: "Lead One", openId: "tl-1", employeeType: "team_lead", teamLeader: null }),
      w(2, "A", "114001"), w(3, "B", "114002"),
      w(4, "C", "114003", { offDay1: 1 }),                       // 7 Dec 2026 is a Monday
      w(5, "D", "114004"),                                       // on approved leave
      w(6, "E", "114005", { agentStatus: "resigned" }),
      w(7, "Z", "114009", { teamLeader: "Lead Two" }),           // another team, missing
      w(8, "FROZEN", "114010", { agentStatus: "frozen" }),
      w(9, "DEMO", "114011", { isDemo: true }),
      w(10, "NEXT", "114012", { joinDate: new Date("2026-12-20T12:00:00Z") }), // starts later
      w(11, "Q", null, { campaignId: 20 }),                      // Quantum: no dialer, left out and counted
      w(12, "NONUM", null),                                      // Apello with no number: cannot be checked, said
    ]);
    tables.set(campaigns, [{ id: 10, clientId: 1, workDays: "all" }, { id: 20, clientId: 2, workDays: "all" }]);
    tables.set(clients, [{ id: 1, name: "Apello" }, { id: 2, name: "Quantum" }]);
    tables.set(leaveRequests, [{ id: 1, traineeCode: "D", status: "approved", startDate: "2026-12-07", endDate: "2026-12-08", leaveDates: null }, { id: 2, traineeCode: "B", status: "pending", startDate: "2026-12-07", endDate: "2026-12-07", leaveDates: null }]);
    tables.set(scheduleOverrides, []);
    tables.set(overtimeRequests, []);
    const pasted = "114001 READY\n114003 READY\n114005 PAUSED";
    const all = await appRouter.createCaller(staff("ops_manager")).dialerCheck.run({ pasted, date: "2026-12-07" });
    expect(all.missing.map(p => p.traineeCode)).toEqual(["B", "Z"]);
    expect(all.present.map(p => p.traineeCode)).toEqual(["A"]);
    expect(all.unexpected.map(p => p.traineeCode)).toEqual(["C"]);
    expect(all.onLeave.map(p => p.traineeCode)).toEqual(["D"]);
    expect(all.formerLoggedIn.map(p => p.traineeCode)).toEqual(["E"]);
    expect(all.warnings.join(" ")).toMatch(/someone who has LEFT is logged in: 114005/);
    expect(all.expected).toBe(3);
    expect(all.notOnDialer).toBe(1);
    expect(all.noNumber.map(p => p.traineeCode)).toEqual(["NONUM"]);
    const team = await appRouter.createCaller(staff("team_lead", "tl-1")).dialerCheck.run({ pasted, date: "2026-12-07", teamLeader: "Lead Two" });
    expect(team.scope.teamLeader).toBe("Lead One"); // a team lead cannot ask for another team
    expect(team.missing.map(p => p.traineeCode)).toEqual(["B"]);
    expect(writes).toHaveLength(0); // nothing is saved
    // C's Monday off is cancelled by approved overtime: C is now EXPECTED, not "off but logged in"
    tables.set(overtimeRequests, [{ id: 1, traineeCode: "C", workDate: "2026-12-07", status: "approved" }]);
    const withOt = await appRouter.createCaller(staff("ops_manager")).dialerCheck.run({ pasted, date: "2026-12-07" });
    expect(withOt.unexpected).toEqual([]);
    expect(withOt.present.map(p => p.traineeCode)).toEqual(["A", "C"]);
    expect((await appRouter.createCaller(staff("ops_manager")).dialerCheck.run({ pasted: "114001", date: "2026-12-07" })).missing.map(p => p.traineeCode)).toContain("C");
    const empty = await appRouter.createCaller(staff("hr")).dialerCheck.run({ pasted: "nothing here", date: "2026-12-07" });
    expect(empty.warnings[0]).toMatch(/No numbers were found/);
    for (const role of ["bd", "office_admin", "it"]) await expect(appRouter.createCaller(staff(role)).dialerCheck.run({ pasted }), role).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("is a tab on Time Tracking", () => {
    expect(read("../client/src/pages/TimeTrackingAdmin.tsx")).toContain('<TabsContent value="dialer" className="mt-4"><DialerCheckPanel /></TabsContent>');
    expect(PROCEDURE_PAGES["dialerCheck.run"]).toEqual(["/time-tracking"]);
    expect(read("../client/src/components/DialerCheckPanel.tsx")).toContain("Nothing is saved");
  });
});

describe("F03 — an older salary row with the same dialer number and no owner", () => {
  const entry = { agentCode: "T-9", month: "2026-11", baseSalary: "10000.00", coachingBonus: "0", commissionEgp: "0", totalDeductions: "0", netPay: "10000.00" };
  beforeEach(() => {
    tables.set(workforceAgents, [{ id: 5, traineeCode: "T-9", fullName: "Nine", candidateId: 7, crdts: "114000", employeeType: "agent", isDemo: false, campaignName: "Quantum Sales", clientName: "Quantum", manualPayroll: false }]);
    tables.set(payrollRecords, [{ id: 1, month: "2026-11", agentCode: "114000", crdts: "114000", workforceAgentId: null, alias: "Old Holder", netPay: "9000.00" }]);
  });
  it("stops and asks instead of paying twice", async () => {
    await expect(appRouter.createCaller(staff("hr")).auth.createManualPayrollRecord(entry)).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringMatching(/^UNOWNED_SALARY_ROW: 2026-11 already has a salary row for dialer number 114000 .*Old Holder/) });
    expect(written(payrollRecords, "insert")).toHaveLength(0);
  });
  it("saves a new record when the person confirms the row is someone else's (a reused number) — and that is audited", async () => {
    await expect(appRouter.createCaller(staff("hr")).auth.createManualPayrollRecord({ ...entry, unownedRowIsSomeoneElse: true })).resolves.toEqual({ ok: true });
    expect(written(payrollRecords, "insert")).toHaveLength(1);
    expect(audit.writeAudit.mock.calls.some(c => JSON.stringify(c).includes("manual_payroll_unowned_row_confirmed_other"))).toBe(true);
  });
  it("another month, or a row that has an owner, does not stop it", async () => {
    tables.set(payrollRecords, [{ id: 1, month: "2026-10", agentCode: "114000", crdts: "114000", workforceAgentId: null }, { id: 2, month: "2026-11", agentCode: "114000", crdts: "114000", workforceAgentId: 88 }]);
    await expect(appRouter.createCaller(staff("hr")).auth.createManualPayrollRecord(entry)).resolves.toEqual({ ok: true });
  });
  it("the form asks, and the confirm button resends with the flag", () => {
    const form = read("../client/src/components/ManualPayrollEntry.tsx");
    expect(form).toContain('error.message.startsWith("UNOWNED_SALARY_ROW:")');
    expect(form).toContain("submit.mutate({ ...payload(), unownedRowIsSomeoneElse: true })");
    expect(form).toContain("Nothing was saved.");
  });
});

describe("F06 — a deleted warning takes its KPI deduction with it", () => {
  const detail = (warningId: number, code: string, date: string, kpiPct = 50) => ({ warningId, traineeCode: code, violation: "lateness", incidentDate: date, occurrence: 1, suggestedAction: "Warning", actionTaken: "Warning", suggestedKpiPct: kpiPct, kpiPct, createdAt: 1 });
  it("a deduction whose warning is gone is not counted, and the month says so", async () => {
    tables.set(workforceAgents, [{ id: 1, traineeCode: "Q-1", fullName: "Quinn" }]);
    tables.set(agentWarnings, [{ id: 11, traineeCode: "Q-1", warningType: "written", reason: "x", issuedAt: 1 }]);
    tables.set(warningViolations, [detail(11, "Q-1", "2026-12-01", 25), detail(99, "Q-1", "2026-12-02", 50)]);
    const month = await appRouter.createCaller(staff("finance")).warnings.kpiMonth({ month: "2026-12" });
    expect(month.people).toHaveLength(1);
    expect(month.people[0]).toMatchObject({ traineeCode: "Q-1", pct: 25 });
    expect(month.warnings[0]).toMatch(/1 KPI deduction record\(s\) in 2026-12 belong to a warning that no longer exists \(Q-1 2026-12-02 −50%\)/);
    expect((await appRouter.createCaller(staff("finance")).warnings.kpiMonth({ month: "2026-11" })).warnings).toEqual([]);
  });
  it("the delete is one transaction: if the warning cannot be removed, the deduction stays", async () => {
    tables.set(agentWarnings, [{ id: 11, traineeCode: "Q-1", warningType: "written", reason: "x", issuedAt: 1 }]);
    tables.set(warningViolations, [detail(11, "Q-1", "2026-12-01")]);
    const src = read("./routers.ts");
    const at = src.indexOf("if (violation) await tx.delete(warningViolations).where(eq(warningViolations.warningId, input.id));");
    expect(at).toBeGreaterThan(0);
    expect(src.slice(at - 900, at)).toContain("await db.transaction(async");
    expect(src.slice(at, at + 400)).toMatch(/await tx\.delete\(agentWarnings\)/);
    const tx = vi.spyOn(database, "transaction").mockRejectedValueOnce(new Error("connection lost"));
    try {
      await expect(appRouter.createCaller(staff("hr")).warnings.delete({ id: 11 })).rejects.toThrow();
      expect(writes).toHaveLength(0);
      expect(audit.writeAudit.mock.calls.some(c => JSON.stringify(c).includes("warning_deleted"))).toBe(false);
    } finally { tx.mockRestore(); }
  });
  it("the reminder shows the note, and on Payroll it opens on the month BEFORE the payroll month", async () => {
    const box = read("../client/src/components/QuantumKpiMonth.tsx");
    expect(box).toContain("const notes = data?.warnings ?? [];");
    expect(box).toContain("go with the <b>next</b> payroll month");
    const { violationMonthForPayroll } = await import("../client/src/components/QuantumKpiMonth");
    expect(violationMonthForPayroll("2027-02")).toBe("2027-01"); // January's violations: February payroll, paid 1 March
    expect(violationMonthForPayroll("2027-01")).toBe("2026-12");
  });
});

describe("F01 — carried days survive a reset or a reseed", () => {
  it("the rule: a year cannot fall below what it carried out, or what was carried in", () => {
    expect(ledgerProblem({ year: 2026, annualTotal: 21, annualUsed: 18, carriedOut: 5, carriedIn: 0 })).toMatch(/5 annual days were already carried from 2026 into 2027/);
    expect(ledgerProblem({ year: 2027, annualTotal: 3, annualUsed: 0, carriedOut: 0, carriedIn: 5 })).toMatch(/cannot be less than 5/);
    expect(ledgerProblem({ year: 2026, annualTotal: 21, annualUsed: 16, carriedOut: 5, carriedIn: 0 })).toBeNull();
  });
  it("Reset all balances leaves a balance alone when the new figure would break carried days — and lists it", async () => {
    tables.set(workforceAgents, [{ id: 1, traineeCode: "T-1", agentStatus: "active" }, { id: 2, traineeCode: "T-2", agentStatus: "active" }]);
    tables.set(leaveBalances, [{ id: 9, traineeCode: "T-1", year: 2026, casualTotal: 6, casualUsed: 0, annualTotal: 21, annualUsed: 10 }, { id: 10, traineeCode: "T-2", year: 2026, casualTotal: 6, casualUsed: 0, annualTotal: 21, annualUsed: 0 }]);
    tables.set(leaveCarryOvers, [{ id: 1, traineeCode: "T-1", fromYear: 2026, days: 8 }]);
    const out = await appRouter.createCaller(staff("admin")).hr.massSetBalances({ year: 2026, casualTotal: 6, annualTotal: 15 }) as { blocked: Array<{ traineeCode: string; why: string }> };
    expect(out.blocked.map(b => b.traineeCode)).toEqual(["T-1"]);
    expect(out.blocked[0]!.why).toMatch(/already carried from 2026 into 2027/);
    const changed = written(leaveBalances, "update");
    expect(changed).toHaveLength(1); // only T-2
  });
  it("lowering a carry-over is refused when next year already carried those days onward (three-year chain)", async () => {
    const src = read("./routers.ts");
    expect(src).toContain("const onward = await carriedDays(tx as never, input.traineeCode, input.fromYear + 1);");
    expect(read("../client/src/pages/LeaveManagement.tsx")).toContain("balance(s) were NOT changed");
  });
});

describe("F07 — headcount history follows employment spells", () => {
  const base = { name: null, startIsGuess: false, leftKey: null };
  it("someone who left in June and came back in December left in June", () => {
    const p = { ...base, code: "T-1", status: "active", startKey: "2026-01-10", exits: ["2026-06-15"], returns: ["2026-12-01"] };
    expect(spellsOf(p).spells).toEqual([{ start: "2026-01-10", end: "2026-06-15" }, { start: "2026-12-01", end: null, returnIsGuess: false }]);
    const { months } = headcountSeries([p], { todayKey: "2026-12-07", months: 12 });
    const of = (m: string) => months.find(x => x.month === m)!;
    expect(of("2026-06")).toMatchObject({ left: 1, end: 0 });
    expect(of("2026-09")).toMatchObject({ start: 0, end: 0 });
    expect(of("2026-12")).toMatchObject({ joined: 1, end: 1 });
    for (const m of months) expect(m.end, m.month).toBe(m.start + m.joined - m.left);
  });
  it("a return with no recorded date is counted from the day after the exit, and listed", () => {
    const out = headcountSeries([{ ...base, code: "T-2", status: "active", startKey: "2026-01-10", exits: ["2026-06-15"] }], { todayKey: "2026-12-07", months: 12 });
    expect(out.guessedReturn.map(p => p.code)).toEqual(["T-2"]);
  });
  it("a leaver with no last day is listed, never guessed", () => {
    const out = headcountSeries([{ ...base, code: "T-3", status: "resigned", startKey: "2026-01-10" }], { todayKey: "2026-12-07", months: 3 });
    expect(out.unknownLeft.map(p => p.code)).toEqual(["T-3"]);
    expect(out.months.every(m => m.end === 0)).toBe(true);
  });
  it("the Dashboard card says who has not started yet", () => {
    expect(read("../client/src/components/HeadcountCard.tsx")).toContain("starting soon — not counted yet");
    expect(read("./routers.ts")).toContain('"rehire_agent"');
  });
});

describe("F02, F04, F05 — pinned in the code", () => {
  const src = () => read("./routers.ts");
  it("F02: a staff leave request is checked for overlap against the old staff code as well", () => {
    expect(read("./db.ts")).toMatch(/inArray\(leaveRequests\.traineeCode, \[.*alsoCheckCodes/s);
    expect(src()).toMatch(/alsoCheckCodes:/);
  });
  it("F04: a rate with nothing to divide by is 'no data', never 0%", () => {
    expect(read("../client/src/pages/Dashboard.tsx")).toContain("No data in this period");
  });
  it("F05: merging an old staff balance is refused while a request spans the year end", () => {
    const code = src().slice(src().indexOf("mergeStaffBalance: roleProcedure(\"hr\")"));
    expect(code.slice(0, 6000)).toMatch(/PRECONDITION_FAILED/);
  });
});
