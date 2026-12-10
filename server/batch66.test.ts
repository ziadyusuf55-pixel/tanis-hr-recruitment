/**
 * Batch 66 (owner decisions 10 Dec 2026) — late arrival / early departure requests: an approval means the
 * lateness is EXCUSED (on record, not counted); it can be reported up to 14 days back; any team lead may decide.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentRequests, attendanceExceptions, workforceAgents } from "../drizzle/schema";
import { attendanceMinutes, excusedByRequest, excusedNote, isExcused, requestDayProblem, withoutExcuse } from "../shared/attendanceExcuse";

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

const cairoToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const plusDays = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ms = (day: string) => Date.parse(`${day}T00:00:00Z`);
const agent = { user: null, agent: { traineeCode: "T-1", candidateId: 7, mustChangePassword: false }, req: { headers: {} }, res } as never;

describe("the rules", () => {
  it("minutes are counted the short way round the clock (shifts cross midnight)", () => {
    expect(attendanceMinutes("late_arrival", "16:00", "16:25")).toBe(25);
    expect(attendanceMinutes("early_departure", "01:00", "23:30")).toBe(90);   // was 0 before this batch
    expect(attendanceMinutes("late_arrival", "23:30", "00:10")).toBe(40);
    expect(attendanceMinutes("early_departure", "18:00", "17:15")).toBe(45);
    expect(attendanceMinutes("late_arrival", "16:00", "16:00")).toBeNull();     // not late
    expect(attendanceMinutes("late_arrival", "16:00", "15:40")).toBeNull();     // early is not late
    expect(attendanceMinutes("late_arrival", "16:00", "25:00")).toBeNull();
    expect(attendanceMinutes("late_arrival", null, "16:10")).toBeNull();
  });
  it("two weeks back and two weeks ahead, no further", () => {
    const today = "2026-12-10";
    expect(requestDayProblem("2026-12-08", today)).toBeNull();                  // "two days later" — the owner's case
    expect(requestDayProblem("2026-11-26", today)).toBeNull();                  // exactly 14 days back
    expect(requestDayProblem("2026-11-25", today)).toMatch(/up to 14 days back/);
    expect(requestDayProblem("2026-12-24", today)).toBeNull();
    expect(requestDayProblem("2026-12-25", today)).toMatch(/up to 14 days ahead/);
  });
  it("the excuse is a tag on the note that names the request", () => {
    const note = excusedNote(12, "Traffic — ok");
    expect(note).toBe("[excused · request #12] Traffic — ok");
    expect(isExcused(note)).toBe(true);
    expect(excusedByRequest(note)).toBe(12);
    expect(withoutExcuse(note)).toBe("Traffic — ok");
    expect(excusedNote(13, note)).toBe("[excused · request #13] Traffic — ok"); // never stacked
    expect(isExcused("Late by 20 minutes")).toBe(false);
    expect(isExcused(null)).toBe(false);
  });
});

describe("the employee reports it", () => {
  const ask = (more: Record<string, unknown> = {}) => appRouter.createCaller(agent).requests.submit({ type: "late_arrival", subject: "Late", message: "Traffic", scheduledTime: "16:00", actualTime: "16:25", requestedDate: ms(plusDays(cairoToday(), -2)), ...more } as never);
  beforeEach(() => { tables.set(agentRequests, []); tables.set(workforceAgents, [{ id: 2, traineeCode: "T-1", fullName: "Agent One", candidateId: 7 }]); });

  it("two days after the fact is accepted, and the times are kept in the message", async () => {
    await expect(ask()).resolves.toEqual({ success: true });
    const saved = written(agentRequests, "insert")[0]!.values!;
    expect(saved).toMatchObject({ type: "late_arrival", traineeCode: "T-1" });
    expect(String(saved.message)).toMatch(/^Scheduled 16:00 · Actual 16:25\nTraffic$/);
  });
  it("fourteen days back is accepted; fifteen back, or fifteen ahead, is refused", async () => {
    await expect(ask({ requestedDate: ms(plusDays(cairoToday(), -14)) })).resolves.toEqual({ success: true });
    await expect(ask({ requestedDate: ms(plusDays(cairoToday(), -15)) })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/14 days back/) });
    await expect(ask({ requestedDate: ms(plusDays(cairoToday(), 15)) })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/14 days ahead/) });
  });
  it("refused: no times, an arrival that is not late, a departure that is not early", async () => {
    await expect(ask({ scheduledTime: undefined })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(ask({ actualTime: "15:50" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/later than the scheduled start/) });
    await expect(ask({ type: "early_departure", scheduledTime: "01:00", actualTime: "01:30" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/earlier than the scheduled end/) });
    await expect(ask({ type: "early_departure", scheduledTime: "01:00", actualTime: "23:30" })).resolves.toEqual({ success: true });
    expect(written(agentRequests, "insert")).toHaveLength(1);
  });
  it("a second request for the same day and kind is refused; a rejected one, another kind or another day is not in the way", async () => {
    const day = plusDays(cairoToday(), -2);
    const old = (status: string, more: Record<string, unknown> = {}) => ({ id: 1, candidateId: 7, traineeCode: "T-1", type: "late_arrival", status, requestedDate: ms(day), requestedDates: null, subject: "Late", message: "x", ...more });
    tables.set(agentRequests, [old("pending")]);
    await expect(ask()).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/already have a late arrival request for that day \(waiting\)/) });
    tables.set(agentRequests, [old("resolved")]);
    await expect(ask()).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/approved/) });
    tables.set(agentRequests, [old("rejected"), old("pending", { id: 2, type: "early_departure" }), old("pending", { id: 3, requestedDate: ms(plusDays(day, -1)) })]);
    await expect(ask()).resolves.toEqual({ success: true });
  });
  it("the portal form: the date box is limited to the window, and says what an approval means", () => {
    const portal = read("../client/src/pages/AgentPortal.tsx");
    expect(portal).toContain("max={getMaxDateStr(form.type)}");
    expect(portal).toContain("d.setDate(d.getDate() - RETRO_DAYS)");
    expect(portal).toContain("the lateness is recorded as excused and is not counted against you");
  });
});

describe("staff decide it", () => {
  const request = (status = "pending", more: Record<string, unknown> = {}) => ({ id: 12, candidateId: 7, traineeCode: "T-1", type: "early_departure", status, subject: "Left early", message: "Scheduled 01:00 · Actual 23:30\nFamily matter", requestedDate: ms("2026-12-08"), requestedDates: null, ...more });
  beforeEach(() => {
    tables.set(agentRequests, [request()]); tables.set(attendanceExceptions, []);
    tables.set(workforceAgents, [{ id: 2, traineeCode: "T-1", fullName: "Agent One", candidateId: 7, teamLeader: "Lead Two", openId: null }, { id: 3, traineeCode: "TL-1", fullName: "Lead One", openId: "tl-1" }]);
  });

  it("approved = EXCUSED: one record for the day, tagged with the request, with the right minutes", async () => {
    const out = await appRouter.createCaller(staff("hr")).requests.updateStatus({ id: 12, status: "resolved", adminReply: "ok" });
    expect(out).toEqual({ ok: true, warnings: [] });
    const saved = written(attendanceExceptions, "insert");
    expect(saved).toHaveLength(1);
    expect(saved[0]!.values).toMatchObject({ traineeCode: "T-1", workforceAgentId: 2, date: "2026-12-08", exceptionType: "early_departure", minutesLate: 90, status: "reviewed", note: "[excused · request #12] Left early — ok" });
    expect(audit.writeAudit.mock.calls.some(c => JSON.stringify(c).includes("attendance_request_excused"))).toBe(true);
  });

  it("a team lead of ANOTHER team may decide it (owner: it stays open) — but nobody decides their own", async () => {
    await expect(appRouter.createCaller(staff("team_lead", "tl-1")).requests.updateStatus({ id: 12, status: "resolved" })).resolves.toMatchObject({ ok: true });
    tables.set(agentRequests, [request("pending", { traineeCode: "TL-1" })]);
    await expect(appRouter.createCaller(staff("team_lead", "tl-1")).requests.updateStatus({ id: 12, status: "resolved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const role of ["finance", "bd", "office_admin", "it"]) await expect(appRouter.createCaller(staff(role)).requests.updateStatus({ id: 12, status: "resolved" }), role).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("a lateness already on record for that day BECOMES excused — it is not left counting beside the approval", async () => {
    tables.set(attendanceExceptions, [{ id: 40, traineeCode: "T-1", date: "2026-12-08", exceptionType: "early_departure", minutesLate: 85, scheduledTime: null, actualTime: null, note: "Seen by time tracking", status: "pending" }]);
    await appRouter.createCaller(staff("hr")).requests.updateStatus({ id: 12, status: "resolved" });
    expect(written(attendanceExceptions, "insert")).toHaveLength(0);
    expect(written(attendanceExceptions, "update")[0]!.values).toMatchObject({ note: "[excused · request #12] Seen by time tracking · Left early", status: "reviewed", minutesLate: 85, scheduledTime: "01:00", actualTime: "23:30" });
  });

  it("taking the approval back takes the excuse back — only the one this request gave — and says so", async () => {
    tables.set(agentRequests, [request("resolved")]);
    tables.set(attendanceExceptions, [
      { id: 40, traineeCode: "T-1", date: "2026-12-08", exceptionType: "early_departure", note: "[excused · request #12] Left early", status: "reviewed" },
      { id: 41, traineeCode: "T-1", date: "2026-12-08", exceptionType: "late", note: "[excused · request #9] Late", status: "reviewed" },
    ]);
    const out = await appRouter.createCaller(staff("manager")).requests.updateStatus({ id: 12, status: "rejected", adminReply: "Approved by mistake" });
    expect(out.warnings).toEqual(["2026-12-08: the lateness is no longer excused and counts again."]);
    const changed = written(attendanceExceptions, "update");
    expect(changed).toHaveLength(1);
    expect(changed[0]!.values).toEqual({ note: "Left early" });
    expect(audit.writeAudit.mock.calls.some(c => JSON.stringify(c).includes("attendance_request_excuse_removed"))).toBe(true);
  });

  it("a rejection, or 'in progress', records nothing; saving the same status again changes nothing", async () => {
    await appRouter.createCaller(staff("hr")).requests.updateStatus({ id: 12, status: "in_progress" });
    await appRouter.createCaller(staff("hr")).requests.updateStatus({ id: 12, status: "rejected", adminReply: "No" });
    tables.set(agentRequests, [request("resolved")]);
    await appRouter.createCaller(staff("hr")).requests.updateStatus({ id: 12, status: "resolved", adminReply: "edited reply" });
    expect(written(attendanceExceptions, "insert")).toHaveLength(0);
    expect(written(attendanceExceptions, "update")).toHaveLength(0);
  });

  it("the employee is told it was recorded as excused, and the approver is told what Resolved means", async () => {
    await appRouter.createCaller(staff("hr")).requests.updateStatus({ id: 12, status: "resolved" });
    expect(writes.some(w => JSON.stringify(w.values ?? {}).includes("approved — it is recorded as excused"))).toBe(true);
    const page = read("../client/src/pages/Requests.tsx");
    expect(page).toContain('data-testid="attendance-decision-hint"');
    expect(page).toContain("for (const w of out?.warnings ?? []) toast.warning(w, { duration: Infinity, closeButton: true });");
  });
});

describe("excused lateness is on record but not counted", () => {
  it("the three places that count lateness skip it", () => {
    const src = read("./routers.ts");
    expect(src).toContain("...exc.filter(e => !isExcused(e.note)).map(e => ({ id: e.id, agentCode: e.traineeCode");
    expect(src).toContain("for (const e of excs) { if (isExcused(e.note)) continue;");
    expect(src).toContain("if (isExcused(ex.note)) continue; // Batch 66: excused minutes are not shown as late / left early");
    // the count query now reads the note it needs
    expect(src).toContain("date: attendanceExceptions.date, note: attendanceExceptions.note }).from(attendanceExceptions)");
  });
});
