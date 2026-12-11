/**
 * Batch 59 (owner decisions 2 Dec 2026) — the Quantum conduct policy (deduction list + compensation list), a
 * warning recorded for the day it happened, and constructive client feedback (Overview / Areas of strength /
 * Areas of improvement) with a whole-week import. Nothing here ever writes to payroll.
 * No database: the filtering fake from Batch 56 (it honours eq / and / or / inArray).
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentWarnings, campaigns, clientFeedback, clients, payrollRecords, warningViolations, workforceAgents } from "../drizzle/schema";
import { JUDGMENT, KPI_CONDUCT_EGP, KPI_PERFORMANCE_EGP, KPI_TOTAL_EGP, VIOLATIONS, conductKpi, isPolicyClient, suggestFor, warningKindFor } from "../shared/quantumPolicy";
import { composeFeedback, feedbackFormatProblem, parseFeedback } from "../shared/feedbackFormat";
import { PROCEDURE_PAGES } from "../shared/procedurePages.generated";
import { feedbackInsights, pointKey, shiftWeek, weekRange, type InsightEntry, type InsightPerson } from "../shared/feedbackInsights";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
const audit = vi.hoisted(() => ({ writeAudit: vi.fn(async (..._a: unknown[]) => true) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => audit);

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
let lastId = 500;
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
    return Promise.resolve([{ affectedRows: 1, insertId: ++lastId, id: lastId }]).then(ok, bad);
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
  tables.clear(); writes.length = 0; audit.writeAudit.mockClear(); lastId = 500;
  const db = await import("./db");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
  tables.set(clients, [{ id: 1, name: "Apello" }, { id: 2, name: "Quantum Leasing" }]);
  tables.set(campaigns, [{ id: 10, clientId: 1 }, { id: 20, clientId: 2 }]);
  tables.set(workforceAgents, [
    { id: 1, traineeCode: "Q-1", fullName: "Quinn One", campaignId: 20, openId: null, agentStatus: "active" },
    { id: 2, traineeCode: "Q-2", fullName: "Quinn Two", campaignId: 20, openId: null, agentStatus: "active" },
    { id: 3, traineeCode: "A-1", fullName: "Apello One", campaignId: 10, openId: null, agentStatus: "active" },
    { id: 4, traineeCode: "N-1", fullName: "No Campaign", campaignId: null, openId: null, agentStatus: "active" },
    { id: 5, traineeCode: "ME", fullName: "Myself", campaignId: 20, openId: "self", agentStatus: "active" },
  ]);
  tables.set(warningViolations, []);
});
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const dayInThisMonth = (n: number) => `${today().slice(0, 8)}${String(n).padStart(2, "0")}`;
const violation = (id: number, code: string, v: string, date: string, occurrence: number, kpiPct: number, actionTaken = "Warning"): Row =>
  ({ warningId: id, traineeCode: code, violation: v, incidentDate: date, occurrence, suggestedAction: actionTaken, actionTaken, suggestedKpiPct: kpiPct, kpiPct, createdAt: 1 });
/** Batch 63: a detail only counts while its warning exists, so the fake gets a warning for each detail. */
function seedViolations(list: Row[]) {
  tables.set(warningViolations, list);
  const have = tables.get(agentWarnings) ?? [];
  const ids = new Set(have.map(w => w.id));
  tables.set(agentWarnings, have.concat(list.filter(v => !ids.has(v.warningId)).map(v => ({ id: v.warningId, traineeCode: v.traineeCode, warningType: "written", reason: "seeded", issuedAt: 1 }))));
}
const base = { traineeCode: "Q-1", warningType: "written" as const, reason: "Came back late from the second break" };

describe("the two lists, exactly as sent to the team", () => {
  const row = (code: string) => VIOLATIONS.find(v => v.code === code)!;
  it("the deduction list", () => {
    expect(VIOLATIONS.map(v => v.label)).toEqual(["Exceeding break", "Lateness", "Attitude / Behavior", "Not following instructions", "No show, no call", "Abusing system", "Abusing AUX", "Call / task avoidance", "Side talks", "Skipping level", "Speaking Arabic", "Logout without permission"]);
    const ladder = ["Warning", "Half day", "1 day + final warning", "Termination"];
    for (const code of ["exceeding_break", "lateness", "abusing_system", "abusing_aux"]) expect(row(code).actions).toEqual(ladder);
    for (const code of ["attitude", "side_talks", "skipping_level", "speaking_arabic"]) expect(row(code).actions).toEqual(["Warning", JUDGMENT, null, null]);
    expect(row("not_following_instructions").actions).toEqual(["Half day", "1 day + final warning", null, null]);
    expect(row("no_show_no_call").actions).toEqual(["1 day + final warning", "3 days + termination", null, null]);
    expect(row("call_task_avoidance").actions).toEqual(["1 day + final warning", "3 days + termination", null, null]);
    expect(row("logout_without_permission").actions).toEqual(["1 day + final warning", "2 days + termination", null, null]);
  });
  it("the compensation list", () => {
    for (const code of ["exceeding_break", "abusing_system", "abusing_aux"]) expect(row(code).kpi).toEqual([25, 25, 25, 25]);
    expect(row("lateness").kpi).toEqual([50, 50, null, null]);
    expect(row("attitude").kpi).toEqual([JUDGMENT, null, null, null]);
    expect(row("not_following_instructions").kpi).toEqual([25, 25, 50, null]);
    expect(row("no_show_no_call").kpi).toEqual([100, null, null, null]);
    expect(row("call_task_avoidance").kpi).toEqual([50, 50, null, null]);
    expect(row("logout_without_permission").kpi).toEqual([100, null, null, null]);
    for (const code of ["side_talks", "skipping_level", "speaking_arabic"]) expect(row(code).kpi).toBeNull(); // not in that list
  });
  it("the KPI split: 10,000 = 5,000 conduct + 5,000 work performance; a percentage is of the conduct half", () => {
    expect([KPI_TOTAL_EGP, KPI_CONDUCT_EGP, KPI_PERFORMANCE_EGP]).toEqual([10000, 5000, 5000]);
    expect(conductKpi([25])).toEqual({ rawPct: 25, pct: 25, lostEgp: 1250, keptEgp: 3750 });
    expect(conductKpi([25, 25, 50])).toMatchObject({ pct: 100, keptEgp: 0 });
    expect(conductKpi([100, 50])).toEqual({ rawPct: 150, pct: 100, lostEgp: 5000, keptEgp: 0 }); // never below zero
    expect(conductKpi([])).toMatchObject({ pct: 0, keptEgp: 5000 });
  });
  it("Quantum only", () => {
    expect(isPolicyClient("Quantum")).toBe(true);
    expect(isPolicyClient("Quantum Leasing")).toBe(true);
    for (const name of ["Apello", "", null, undefined]) expect(isPolicyClient(name)).toBe(false);
  });
});

describe("what the Hub suggests for each time", () => {
  it("follows the list step by step", () => {
    expect(suggestFor("lateness", 1)).toMatchObject({ action: "Warning", kpiPct: 50, warningType: "written", notes: [] });
    expect(suggestFor("lateness", 2)).toMatchObject({ action: "Half day", kpiPct: 50, warningType: "deduction" });
    expect(suggestFor("exceeding_break", 3)).toMatchObject({ action: "1 day + final warning", kpiPct: 25, warningType: "final" });
    expect(suggestFor("no_show_no_call", 1)).toMatchObject({ action: "1 day + final warning", kpiPct: 100 });
  });
  it("says so when the list is silent, leaves it to the manager, or says termination", () => {
    expect(suggestFor("lateness", 3)!).toMatchObject({ action: "1 day + final warning", kpiPct: null });
    expect(suggestFor("lateness", 3)!.notes.join(" ")).toMatch(/no KPI entry for a 3rd "Lateness"/);
    expect(suggestFor("attitude", 1)!.notes.join(" ")).toMatch(/KPI deduction for "Attitude \/ Behavior" to the manager's judgment/);
    expect(suggestFor("attitude", 2)!).toMatchObject({ action: JUDGMENT, kpiPct: null, warningType: "written" });
    expect(suggestFor("attitude", 3)!.notes.join(" ")).toMatch(/no entry for a 3rd/);
    expect(suggestFor("exceeding_break", 5)!).toMatchObject({ action: null, kpiPct: null });
    expect(suggestFor("exceeding_break", 4)!.notes.join(" ")).toMatch(/does not end anyone's employment by itself/);
    expect(suggestFor("side_talks", 1)!.notes.join(" ")).toMatch(/not in the compensation list/);
    expect(suggestFor("made_up", 1)).toBeNull();
    expect(warningKindFor("3 days + termination")).toBe("final");
  });
});

describe("warnings.policyFor — before anything is saved", () => {
  it("does not apply to anyone outside Quantum", async () => {
    const me = appRouter.createCaller(staff("hr"));
    expect(await me.warnings.policyFor({ traineeCode: "A-1", violation: "lateness" })).toEqual({ applies: false, clientName: "Apello" });
    expect(await me.warnings.policyFor({ traineeCode: "N-1" })).toEqual({ applies: false, clientName: null });
  });

  it("counts the same violation in the SAME month only, for the same person only", async () => {
    seedViolations([
      violation(1, "Q-1", "lateness", "2026-10-03", 1, 50), violation(2, "Q-1", "lateness", "2026-10-20", 2, 50, "Half day"),
      violation(3, "Q-1", "lateness", "2026-11-05", 1, 50),
      violation(4, "Q-1", "exceeding_break", "2026-11-06", 1, 25),
      violation(5, "Q-2", "lateness", "2026-11-07", 1, 50),
    ]);
    const me = appRouter.createCaller(staff("team_lead"));
    const nov = await me.warnings.policyFor({ traineeCode: "Q-1", violation: "lateness", date: "2026-11-20" });
    expect(nov).toMatchObject({ applies: true, month: "2026-11", suggestion: { occurrence: 2, action: "Half day", kpiPct: 50 }, monthSoFar: { violations: 2, pct: 75, lostEgp: 3750, keptEgp: 1250 } });
    expect((nov as { notes: string[] }).notes.join(" ")).toMatch(/already total 75%.*only 25% is left/);
    // a new month starts again from the first time
    const dec = await me.warnings.policyFor({ traineeCode: "Q-1", violation: "lateness", date: "2026-12-01" });
    expect(dec).toMatchObject({ suggestion: { occurrence: 1, action: "Warning" }, monthSoFar: { violations: 0, pct: 0, keptEgp: 5000 } });
    const oct = await me.warnings.policyFor({ traineeCode: "Q-1", violation: "lateness", date: "2026-10-25" });
    expect(oct).toMatchObject({ suggestion: { occurrence: 3, action: "1 day + final warning", kpiPct: null } });
  });

  it("warns when an earlier date is added behind a later entry", async () => {
    seedViolations([violation(1, "Q-1", "lateness", "2026-11-20", 1, 50)]);
    const out = await appRouter.createCaller(staff("hr")).warnings.policyFor({ traineeCode: "Q-1", violation: "lateness", date: "2026-11-03" });
    expect((out as { notes: string[] }).notes.join(" ")).toMatch(/already a later "Lateness" this month/);
  });
});

describe("warnings.issue — the date it happened", () => {
  it("records the chosen day, not today, and says so", async () => {
    const out = await appRouter.createCaller(staff("hr")).warnings.issue({ ...base, traineeCode: "A-1", date: "2026-11-18" });
    const saved = written(agentWarnings, "insert")[0]!.values!;
    expect(new Date(saved.issuedAt as number).toISOString()).toBe("2026-11-18T10:00:00.000Z"); // midday in Cairo
    expect(out.warnings).toEqual(["Recorded for 2026-11-18, not today."]);
    expect(JSON.stringify(audit.writeAudit.mock.calls)).toMatch(/2026-11-18/);
  });
  it("with no date, or today's date, it is now", async () => {
    const before = Date.now();
    await appRouter.createCaller(staff("hr")).warnings.issue({ ...base, traineeCode: "A-1" });
    await appRouter.createCaller(staff("hr")).warnings.issue({ ...base, traineeCode: "A-1", date: today() });
    for (const w of written(agentWarnings, "insert")) expect(w.values!.issuedAt as number).toBeGreaterThanOrEqual(before);
  });
  it("refuses a future or impossible date and saves nothing", async () => {
    const me = appRouter.createCaller(staff("hr"));
    await expect(me.warnings.issue({ ...base, date: "2099-01-01" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/future/) });
    await expect(me.warnings.issue({ ...base, date: "02/12/2026" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(me.warnings.issue({ ...base, date: "2026-13-45" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toHaveLength(0);
  });
});

describe("warnings.issue — a listed violation", () => {
  it("accepting the suggestion saves the warning and its details, linked together", async () => {
    const date = dayInThisMonth(1);
    const out = await appRouter.createCaller(staff("team_lead")).warnings.issue({ ...base, date, violation: "lateness", actionTaken: "Warning", kpiPct: 50 });
    expect(out.ok).toBe(true);
    const warning = written(agentWarnings, "insert");
    const detail = written(warningViolations, "insert");
    expect(warning).toHaveLength(1);
    expect(detail[0]!.values).toMatchObject({ warningId: 501, traineeCode: "Q-1", violation: "lateness", incidentDate: date, occurrence: 1, suggestedAction: "Warning", actionTaken: "Warning", suggestedKpiPct: 50, kpiPct: 50 });
    expect(out.warnings.join(" ")).toMatch(/Nothing was changed in payroll/);
    expect(out.warnings.join(" ")).not.toMatch(/different from the list/);
  });

  it("NEVER touches payroll, whatever is recorded", async () => {
    await appRouter.createCaller(staff("hr")).warnings.issue({ ...base, date: dayInThisMonth(1), violation: "no_show_no_call", actionTaken: "1 day + final warning", kpiPct: 100 });
    expect(writes.map(w => w.table).filter(t => t !== agentWarnings && t !== warningViolations)).toEqual([]);
    expect(written(payrollRecords)).toHaveLength(0);
    const issue = read("./routers.ts");
    const body = issue.slice(issue.indexOf("  /** Issue a warning — HR/manager only */"), issue.indexOf("  /** Delete a warning — admin/owner only */"));
    expect(body).not.toMatch(/payrollRecords|payrollAdjustments|payroll_records/);
  });

  it("the person may decide differently — it is saved, and the difference is said out loud", async () => {
    seedViolations([violation(1, "Q-1", "lateness", dayInThisMonth(1), 1, 50)]);
    const out = await appRouter.createCaller(staff("hr")).warnings.issue({ ...base, date: dayInThisMonth(2), violation: "lateness", actionTaken: "Written warning only", kpiPct: 10 });
    expect(written(warningViolations, "insert")[0]!.values).toMatchObject({ occurrence: 2, suggestedAction: "Half day", actionTaken: "Written warning only", suggestedKpiPct: 50, kpiPct: 10 });
    expect(out.warnings.join(" | ")).toMatch(/Recorded action "Written warning only" is different from the list \(Half day\)/);
    expect(out.warnings.join(" | ")).toMatch(/Recorded KPI deduction 10% is different from the list \(50%\)/);
  });

  it("says when the month's KPI passes 100%, and when the list says termination", async () => {
    seedViolations([1, 2, 3].map(n => violation(n, "Q-1", "exceeding_break", dayInThisMonth(1), n, 25)).concat([violation(4, "Q-1", "lateness", dayInThisMonth(1), 1, 50)]));
    const out = await appRouter.createCaller(staff("hr")).warnings.issue({ ...base, date: dayInThisMonth(2), violation: "exceeding_break", actionTaken: "Termination", kpiPct: 25 });
    expect(out.warnings.join(" | ")).toMatch(/now add up to 150%\. The conduct KPI stops at zero/);
    expect(out.warnings.join(" | ")).toMatch(/does not end anyone's employment by itself/);
    expect(written(workforceAgents)).toHaveLength(0); // nobody's status was changed
  });

  it.each([
    ["someone outside Quantum", { ...base, traineeCode: "A-1", violation: "lateness", actionTaken: "Warning", kpiPct: 50 }, "BAD_REQUEST", /Quantum employees only.*works for Apello/],
    ["a violation that is not in the list", { ...base, violation: "chewing_gum", actionTaken: "Warning" }, "BAD_REQUEST", /not in the deduction list/],
    ["no action written", { ...base, violation: "attitude", actionTaken: "  ", kpiPct: 0 }, "BAD_REQUEST", /Write the action taken/],
    ["an action or KPI with no violation", { ...base, kpiPct: 25 }, "BAD_REQUEST", /Choose the violation first/],
    ["a warning to yourself", { ...base, traineeCode: "ME", violation: "lateness", actionTaken: "Warning", kpiPct: 50 }, "FORBIDDEN", /yourself/],
  ])("refused, with nothing saved: %s", async (_label, input, code, message) => {
    await expect(appRouter.createCaller(staff("hr")).warnings.issue(input as never)).rejects.toMatchObject({ code, message: expect.stringMatching(message) });
    expect(writes).toHaveLength(0);
  });

  it("an ordinary warning still works for everyone, with no policy details", async () => {
    for (const traineeCode of ["A-1", "Q-1"]) await expect(appRouter.createCaller(staff("hr")).warnings.issue({ ...base, traineeCode })).resolves.toEqual({ ok: true, warnings: [] });
    expect(written(warningViolations)).toHaveLength(0);
  });

  it("before the table exists: ordinary warnings and lists work; a listed violation is refused with what to do", async () => {
    const missing = Object.assign(new Error("Table 'x.warning_violations' doesn't exist"), { code: "ER_NO_SUCH_TABLE", errno: 1146 });
    const select = database.select;
    database.select = () => { const c = select() as Record<string, unknown>; const from = c.from as (t: unknown) => unknown; c.from = (t: unknown) => { if (t === warningViolations) throw missing; return from(t); }; return c as never; };
    try {
      const me = appRouter.createCaller(staff("hr"));
      await expect(me.warnings.issue({ ...base })).resolves.toMatchObject({ ok: true });
      tables.set(agentWarnings, [{ id: 9, traineeCode: "Q-1", warningType: "written", reason: "x", issuedAt: 1 }]);
      expect((await me.warnings.list({ traineeCode: "Q-1" }))[0]).toMatchObject({ id: 9, policy: null });
      expect(await me.warnings.kpiMonth({ month: "2026-12" })).toMatchObject({ ready: false, people: [] });
      await expect(me.warnings.issue({ ...base, violation: "lateness", actionTaken: "Warning", kpiPct: 50 })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringMatching(/run the Batch 59 statement/) });
    } finally { database.select = select; }
  });
});

describe("reading it back — every list shows the same details", () => {
  beforeEach(() => {
    tables.set(agentWarnings, [
      { id: 11, traineeCode: "Q-1", warningType: "deduction", reason: "Late again", issuedBy: "TL", issuedAt: 5, acknowledged: false, note: "internal" },
      { id: 12, traineeCode: "Q-1", warningType: "verbal", reason: "Ordinary", issuedBy: "TL", issuedAt: 4, acknowledged: false, note: null },
      { id: 13, traineeCode: "Q-2", warningType: "written", reason: "Other person", issuedBy: "TL", issuedAt: 3, acknowledged: false, note: null },
    ]);
    seedViolations([violation(11, "Q-1", "lateness", "2026-12-02", 2, 50, "Half day"), violation(13, "Q-2", "abusing_aux", "2026-12-02", 1, 25)]);
  });
  const expected = { violation: "lateness", violationLabel: "Lateness", incidentDate: "2026-12-02", occurrence: 2, actionTaken: "Half day", kpiPct: 50 };

  it("staff lists", async () => {
    const me = appRouter.createCaller(staff("hr"));
    const one = await me.warnings.list({ traineeCode: "Q-1" });
    expect(one.find(w => w.id === 11)!.policy).toMatchObject(expected);
    expect(one.find(w => w.id === 12)!.policy).toBeNull();
    const all = await me.warnings.listAll();
    expect(all.find(w => w.id === 11)!.policy).toMatchObject(expected);
    expect(all.find(w => w.id === 13)!.policy).toMatchObject({ violationLabel: "Abusing AUX" });
  });

  it("the employee sees their own — and nobody else's; the internal note is not sent", async () => {
    const agent = { user: null, agent: { traineeCode: "Q-1", candidateId: 10 }, req: { headers: {} }, res } as never;
    const mine = await appRouter.createCaller(agent).warnings.mine();
    expect(mine.map(w => w.id).sort()).toEqual([11, 12]);
    expect(mine.find(w => w.id === 11)!.policy).toMatchObject(expected);
    // the internal note is not among the columns the portal query asks for (the fake returns whole rows)
    const src = read("./routers.ts");
    expect(src.slice(src.indexOf("  mine: agentProcedure.query(async ({ ctx }) => {\n    const { getDb } = await import(\"./db\");\n    const { agentWarnings }"), src.indexOf("acknowledgeMine:"))).not.toContain("agentWarnings.note");
    expect(JSON.stringify(mine)).not.toContain("Abusing AUX");
  });

  it("the month's KPI reminder adds each person up, worst first", async () => {
    seedViolations([
      violation(11, "Q-1", "lateness", "2026-12-02", 1, 50), violation(14, "Q-1", "exceeding_break", "2026-12-05", 1, 25),
      violation(13, "Q-2", "no_show_no_call", "2026-12-03", 1, 100, "1 day + final warning"), violation(15, "Q-2", "lateness", "2026-12-04", 1, 50),
      violation(16, "Q-1", "lateness", "2026-11-28", 1, 50),
    ]);
    const out = await appRouter.createCaller(staff("finance")).warnings.kpiMonth({ month: "2026-12" });
    expect(out).toMatchObject({ ready: true, conductEgp: 5000, performanceEgp: 5000 });
    expect(out.people.map(p => [p.traineeCode, p.fullName, p.pct, p.rawPct, p.keptEgp, p.items.length])).toEqual([["Q-2", "Quinn Two", 100, 150, 0, 2], ["Q-1", "Quinn One", 75, 75, 1250, 2]]);
    expect((await appRouter.createCaller(staff("finance")).warnings.kpiMonth({ month: "2026-10" })).people).toEqual([]);
  });

  it("deleting a warning removes its details too, and keeps both in the audit log", async () => {
    await appRouter.createCaller(staff("owner")).warnings.delete({ id: 11 });
    expect(written(agentWarnings, "delete")).toHaveLength(1);
    expect(written(warningViolations, "delete")).toHaveLength(1);
    expect(JSON.stringify(audit.writeAudit.mock.calls)).toMatch(/lateness/);
    writes.length = 0;
    await appRouter.createCaller(staff("owner")).warnings.delete({ id: 12 });
    expect(written(warningViolations, "delete")).toHaveLength(0);
  });

  it("who may do what", async () => {
    for (const role of ["team_lead", "ops_manager", "manager", "hr"]) await expect(appRouter.createCaller(staff(role)).warnings.policyFor({ traineeCode: "Q-1" })).resolves.toMatchObject({ applies: true });
    for (const role of ["finance", "trainer", "viewer"]) await expect(appRouter.createCaller(staff(role)).warnings.policyFor({ traineeCode: "Q-1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // the KPI money view is not for team leads
    await expect(appRouter.createCaller(staff("team_lead")).warnings.kpiMonth({ month: "2026-12" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // the KPI reminder is also on Payroll; issuing a warning is NOT reachable from the Payroll page
    expect(PROCEDURE_PAGES["warnings.kpiMonth"]).toEqual(["/payroll", "/warnings"]);
    expect(PROCEDURE_PAGES["warnings.policyFor"]).toContain("/warnings");
    expect(PROCEDURE_PAGES["warnings.issue"]).not.toContain("/payroll");
    expect(PROCEDURE_PAGES["warnings.policyFor"]).not.toContain("/payroll");
  });
});

describe("the screens", () => {
  const form = read("../client/src/components/IssueWarningForm.tsx");
  it("one form on both screens, with a date that is never assumed", () => {
    expect(read("../client/src/pages/WarningsAdmin.tsx")).toContain("<IssueWarningForm traineeCode={form.traineeCode}");
    expect(read("../client/src/pages/AgentProfilePage.tsx")).toContain("<IssueWarningForm traineeCode={traineeCode}");
    expect(form).toContain('<input id="warning-date" type="date" max={cairoToday()}');
    expect(form).toContain("This warning will be recorded for {date}, not today.");
    expect(form).toMatch(/issue\.mutate\(\{\s*traineeCode, warningType: type, reason: reason\.trim\(\), note: note\.trim\(\) \|\| undefined, date,/);
  });
  it("the suggestion can be changed, warnings stay until closed, and payroll is never promised", () => {
    expect(form).toContain("{policy?.applies && (");
    expect(form).toContain('id="warning-action"');
    expect(form).toContain('id="warning-kpi"');
    expect(form).toContain("for (const w of res.warnings) toast.warning(w, { duration: Infinity, closeButton: true });");
    expect(form).toContain("The Hub does not change payroll");
    expect(read("../client/src/components/QuantumPolicyPanel.tsx")).toContain("{canSeeKpi && <QuantumKpiMonth />}");
  });
  it("the employee sees the violation, the time and the action in the portal", () => {
    expect(read("../client/src/pages/AgentPortal.tsx")).toMatch(/w\.policy\.violationLabel\} · time number \{w\.policy\.occurrence\}/);
  });
});

describe("constructive feedback — Overview, Areas of strength, Areas of improvement", () => {
  const parts = { overview: "Solid week on the leasing queue.", strengths: "Clear notes.\nFast follow-ups.", improvements: "Confirm the callback time." };

  it("is stored as one note with the three headings, and reads back the same", () => {
    const text = composeFeedback(parts);
    expect(text).toBe("Overview:\nSolid week on the leasing queue.\n\nAreas of strength:\nClear notes.\nFast follow-ups.\n\nAreas of improvement:\nConfirm the callback time.");
    expect(parseFeedback(text)).toEqual({ ...parts, structured: true });
    expect(feedbackFormatProblem(parseFeedback(text))).toBeNull();
  });
  it("accepts the headings the way people type them, and treats an old note as an Overview", () => {
    expect(parseFeedback("OVERVIEW\nGood.\nStrengths:\nA\nAreas for improvement\nB")).toEqual({ overview: "Good.", strengths: "A", improvements: "B", structured: true });
    expect(parseFeedback("The client was happy this week.")).toEqual({ overview: "The client was happy this week.", strengths: "", improvements: "", structured: false });
    expect(parseFeedback(null)).toMatchObject({ overview: "", structured: false });
    expect(feedbackFormatProblem({ overview: "x", strengths: "", improvements: " " })).toBe("Fill in: Areas of strength, Areas of improvement.");
    expect(composeFeedback({ overview: "", strengths: "", improvements: "" })).toBe("");
  });

  it("Quantum notes must have all three parts on the one-by-one save; other clients are free text", async () => {
    const me = appRouter.createCaller(staff("ops_manager"));
    tables.set(workforceAgents, [{ id: 1, traineeCode: "Q-1", fullName: "Quinn One", campaignId: 20, clientId: 2 }]);
    await expect(me.clientFeedback.save({ clientId: 2, workforceAgentId: 1, weekOf: "2026-11-30", sentiment: "positive", feedback: "Just a line" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/three parts.*Fill in: Areas of strength, Areas of improvement/) });
    expect(written(clientFeedback)).toHaveLength(0);
    await expect(me.clientFeedback.save({ clientId: 2, workforceAgentId: 1, weekOf: "2026-11-30", sentiment: "positive", feedback: composeFeedback(parts) })).resolves.toMatchObject({ saved: true });
    tables.set(workforceAgents, [{ id: 3, traineeCode: "A-1", fullName: "Apello One", campaignId: 10, clientId: 1 }]);
    await expect(me.clientFeedback.save({ clientId: 1, workforceAgentId: 3, weekOf: "2026-11-30", sentiment: "neutral", feedback: "Just a line" })).resolves.toMatchObject({ saved: true });
  });

  it("a whole week is loaded in one go; every line that cannot be saved is returned with the reason", async () => {
    tables.set(clientFeedback, [{ id: 40, clientId: 2, workforceAgentId: 2, weekOf: "2026-11-30", sentiment: "neutral", feedback: "old" }]);
    const row = (traineeCode: string, over: Record<string, string> = {}) => ({ traineeCode, sentiment: "positive" as const, ...parts, ...over });
    const out = await appRouter.createCaller(staff("ops_manager")).clientFeedback.importWeek({
      clientId: 2, weekOf: "2026-12-02", // a Wednesday → filed under Monday 30 Nov
      rows: [row("Q-1"), row("q-2"), row("A-1"), row("ZZ-9"), row("Q-1", { overview: "second copy" }), row("ME", { strengths: "" }), row("")],
    });
    expect(out).toMatchObject({ ok: true, weekOf: "2026-11-30", saved: 2 });
    expect(out.skipped).toEqual([
      { traineeCode: "A-1", why: "Does not work for this client." },
      { traineeCode: "ZZ-9", why: "No employee with this code." },
      { traineeCode: "Q-1", why: "Listed twice in the file — only the first line was used." },
      { traineeCode: "ME", why: "Fill in: Areas of strength." },
      { traineeCode: "", why: "No code on this line." },
    ]);
    expect(written(clientFeedback, "insert")[0]!.values).toMatchObject({ clientId: 2, workforceAgentId: 1, weekOf: "2026-11-30", sentiment: "positive", feedback: composeFeedback(parts) });
    expect(written(clientFeedback, "update")).toHaveLength(1); // Q-2 already had a note that week: replaced
    expect(JSON.stringify(audit.writeAudit.mock.calls)).toContain("client_feedback_import");
    expect(PROCEDURE_PAGES["clientFeedback.importWeek"]).toEqual(["/client-feedback"]);
  });

  it("a week that has not started is refused", async () => {
    const next = shiftWeek(new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 10), 0);
    await expect(appRouter.createCaller(staff("ops_manager")).clientFeedback.importWeek({ clientId: 2, weekOf: next, rows: [{ traineeCode: "Q-1", sentiment: "neutral", ...parts }] }))
      .rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/has not started yet/) });
    expect(writes).toHaveLength(0);
  });

  it("the owner's three files are in the format the Hub reads", async () => {
    // The first data line of each file sent on 3 Dec 2026, as the page reads it.
    const rows = [
      { traineeCode: "T-12", sentiment: "neutral" as const, overview: "56.7 calls a day over three days.", strengths: "Took inbound for the first time and answered 59 calls", improvements: "Keep outbound near the 80-call minimum while taking inbound" },
      { traineeCode: "T-113", sentiment: "positive" as const, overview: "74 actions in 3 working days.", strengths: "Strong case knowledge\nSearches dockets himself", improvements: "No areas of improvement recorded this week" },
    ];
    tables.set(workforceAgents, [{ id: 12, traineeCode: "T-12", campaignId: 20 }, { id: 113, traineeCode: "T-113", campaignId: 20 }]);
    const out = await appRouter.createCaller(staff("ops_manager")).clientFeedback.importWeek({ clientId: 2, weekOf: "2026-11-23", rows });
    expect(out).toMatchObject({ saved: 2, skipped: [], weekOf: "2026-11-23" });
  });

  it("the page shows three boxes for Quantum, the import, and the lines that were not saved", () => {
    const page = read("../client/src/pages/ClientFeedback.tsx");
    expect(page).toContain("const structured = isPolicyClient(list.find(c => c.id === clientId)?.name);");
    expect(page).toContain("{structured && clientId != null && <ImportWeek clientId={clientId} weekOf={weekOf} />}");
    expect(page).toContain("line(s) were NOT saved:");
    expect(page).toContain('disabled={!canDo("clientFeedback.save") || !changed || save.isPending || !!formatProblem}'); // Batch 67
    expect(read("../client/src/pages/AgentPortal.tsx")).toContain("const parts = parseFeedback(r.feedback);");
    // typing by hand stays possible next to the file; an unrecognised tone is said before saving; any week can be reached
    expect(page).toContain("Or type each agent's feedback in the boxes below and press Save.");
    expect(page).toContain("They will be saved as Neutral");
    expect(page).toContain('aria-label="Go to the week containing this date"');
  });
});

describe("feedback insights — tracking the notes over the weeks", () => {
  const weeks = weekRange("2026-11-23", 4); // 2 Nov … 23 Nov
  // by default every week has its own improvement point, so nothing counts as "raised again" unless a test says so
  const WORDS: Record<string, string> = { "2026-10-05": "Greeting wording", "2026-11-02": "Callback timing", "2026-11-09": "Note clarity", "2026-11-16": "Escalation speed", "2026-11-23": "Mailbox follow-up" };
  const note = (id: number, weekOf: string, sentiment: InsightEntry["sentiment"], improvements = WORDS[weekOf]!): InsightEntry =>
    ({ workforceAgentId: id, weekOf, sentiment, feedback: composeFeedback({ overview: "o", strengths: "s", improvements }) });
  const who = (id: number, over: Partial<InsightPerson> = {}): InsightPerson => ({ id, traineeCode: `T-${id}`, fullName: `Agent ${id}`, active: true, startKey: "2026-01-01", ...over });

  it("week helpers", () => {
    expect(weeks).toEqual(["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23"]);
    expect(shiftWeek("2026-12-28", 1)).toBe("2027-01-04");
    expect(pointKey("Rebuild outbound (35, 22, 18)")).toBe(pointKey("Rebuild outbound (35, 22, 18, 17 over the last four reports)"));
    expect(pointKey("Hold total calls at 80 to 100 a day")).toBe("hold total calls at to a day");
  });

  it("counts each week's tones and who has no note", () => {
    const out = feedbackInsights([who(1), who(2), who(3, { startKey: "2026-11-20" })], [
      note(1, "2026-11-09", "positive"), note(2, "2026-11-09", "needs_improvement"),
      note(1, "2026-11-16", "neutral"), note(1, "2026-11-23", "positive"), note(2, "2026-11-23", "neutral"), note(3, "2026-11-23", "positive"),
      note(1, "2026-10-05", "needs_improvement"), // outside the window: not counted
    ], weeks);
    expect(out.perWeek).toEqual([
      { weekOf: "2026-11-02", positive: 0, neutral: 0, needsImprovement: 0, total: 0, missing: 2 }, // agent 3 had not started
      { weekOf: "2026-11-09", positive: 1, neutral: 0, needsImprovement: 1, total: 2, missing: 0 },
      { weekOf: "2026-11-16", positive: 0, neutral: 1, needsImprovement: 0, total: 1, missing: 2 }, // agent 3 started Fri 20 Nov
      { weekOf: "2026-11-23", positive: 2, neutral: 1, needsImprovement: 0, total: 3, missing: 0 },
    ]);
    expect(out.people.find(p => p.id === 1)).toMatchObject({ tones: [null, "positive", "neutral", "positive"], notes: 3, trend: "up", weeksSinceNote: 0, flags: [] });
  });

  it("flags what needs attention, and lists those agents first", () => {
    const out = feedbackInsights([who(1), who(2), who(3), who(4), who(5), who(6, { active: false }), who(7, { active: false })], [
      note(1, "2026-11-16", "needs_improvement"), note(1, "2026-11-23", "needs_improvement"),
      note(2, "2026-11-16", "positive"), note(2, "2026-11-23", "neutral"),
      note(3, "2026-11-16", "neutral", "Bring total calls to 80 to 100 a day\nRebuild outbound (35, 22, 18)"),
      note(3, "2026-11-23", "neutral", "Bring total calls to 80 to 100 a day\nRebuild outbound (35, 22, 18, 17 over the last four reports)\nSomething new"),
      note(4, "2026-11-02", "positive"),
      note(5, "2026-11-16", "positive", "No areas of improvement recorded this week"), note(5, "2026-11-23", "positive", "No areas of improvement recorded this week"),
      note(6, "2026-11-09", "neutral"),
    ], weeks);
    const flags = (id: number) => out.people.find(p => p.id === id)!.flags;
    expect(flags(1)).toEqual(["Needs improvement two notes in a row"]);
    expect(flags(2)).toEqual(["Tone dropped since the week of 2026-11-16"]);
    expect(flags(3)).toEqual(["Same point raised again: Bring total calls to 80 to 100 a day", "Same point raised again: Rebuild outbound (35, 22, 18, 17 over the last four reports)"]);
    expect(flags(4)).toEqual(["No note for the last 3 weeks"]);
    expect(flags(5)).toEqual([]); // "no areas of improvement" twice is not a repeated problem
    expect(flags(6)).toEqual([]); // not on the list any more: no "no note" flag, but still shown because of the old note
    expect(out.people.some(p => p.id === 7)).toBe(false); // never on a note and not on the list: not shown
    expect(out.attention).toBe(4);
    expect(out.people.slice(0, 4).map(p => p.id).sort()).toEqual([1, 2, 3, 4]);
  });

  it("the endpoint reads one client's notes only and marks who is on the list today", async () => {
    tables.set(workforceAgents, [
      { id: 1, traineeCode: "Q-1", fullName: "Quinn One", campaignId: 20, agentStatus: "active", employeeType: "agent", isDemo: false, joinDate: null, createdAt: new Date("2026-01-01") },
      { id: 2, traineeCode: "Q-2", fullName: "Quinn Two", campaignId: 10, agentStatus: "active", employeeType: "agent", isDemo: false, joinDate: null, createdAt: new Date("2026-01-01") }, // moved to Apello
      { id: 3, traineeCode: "A-1", fullName: "Apello One", campaignId: 10, agentStatus: "active", employeeType: "agent", isDemo: false, joinDate: null, createdAt: new Date("2026-01-01") },
      { id: 4, traineeCode: "DEMO", fullName: "Demo", campaignId: 20, agentStatus: "active", employeeType: "agent", isDemo: true, joinDate: null, createdAt: new Date("2026-01-01") },
    ]);
    tables.set(clientFeedback, [
      { clientId: 2, ...note(1, "2026-11-23", "positive") }, { clientId: 2, ...note(2, "2026-11-16", "neutral") },
      { clientId: 1, ...note(3, "2026-11-23", "needs_improvement") },
    ]);
    const out = await appRouter.createCaller(staff("ops_manager")).clientFeedback.insights({ clientId: 2, weeks: 4, upTo: "2026-11-25" });
    expect(out.weeks).toEqual(weeks);
    expect(out.people.map(p => [p.traineeCode, p.active, p.notes]).sort()).toEqual([["Q-1", true, 1], ["Q-2", false, 1]]);
    expect(out.perWeek[3]).toMatchObject({ positive: 1, needsImprovement: 0, total: 1 });
    expect(JSON.stringify(out)).not.toContain("Apello One");
    expect(PROCEDURE_PAGES["clientFeedback.insights"]).toEqual(["/client-feedback"]);
    await expect(appRouter.createCaller(staff("viewer")).clientFeedback.insights({ clientId: 2 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("the page has the Insights view", () => {
    const page = read("../client/src/pages/ClientFeedback.tsx");
    expect(page).toContain('{view === "insights" && clientId != null && <FeedbackInsights clientId={clientId} upTo={weekOf} />}');
    expect(page).toContain("P = Positive, N = Neutral, I = Needs improvement");
  });
});

describe("audit fixes made before release", () => {
  it("a warning and its violation details are saved together — if the details fail, nothing is kept", async () => {
    const src = read("./routers.ts");
    const body = src.slice(src.indexOf("  /** Issue a warning — HR/manager only */"), src.indexOf("  /** Delete a warning — admin/owner only */"));
    expect(body).toMatch(/await db\.transaction\(async \(tx\) => \{\s*const inserted = await tx\.insert\(agentWarnings\)/);
    expect(body).toContain("await tx.insert(warningViolations)");
    expect(body).not.toContain("await db.insert(");
  });

  it("a date far in the past is pointed out (a wrong year is an easy slip)", async () => {
    const out = await appRouter.createCaller(staff("hr")).warnings.issue({ ...base, traineeCode: "A-1", date: "2025-12-02" });
    expect(out.warnings.join(" | ")).toMatch(/2025-12-02 is more than 60 days ago/);
  });

  it("deleting a first-time entry says that later entries keep the step recorded at the time", async () => {
    tables.set(agentWarnings, [{ id: 11, traineeCode: "Q-1", warningType: "written", reason: "first", issuedAt: 1 }, { id: 12, traineeCode: "Q-1", warningType: "deduction", reason: "second", issuedAt: 2 }]);
    seedViolations([violation(11, "Q-1", "lateness", "2026-12-01", 1, 50), violation(12, "Q-1", "lateness", "2026-12-02", 2, 50, "Half day"), violation(13, "Q-1", "lateness", "2026-11-02", 2, 50)]);
    const out = await appRouter.createCaller(staff("owner")).warnings.delete({ id: 11 });
    expect(out.warnings).toHaveLength(1);
    expect(out.warnings[0]).toMatch(/1 later "Lateness" entry in 2026-12 still shows the step recorded at the time \(2026-12-02: time 2\)/);
    writes.length = 0;
    expect((await appRouter.createCaller(staff("owner")).warnings.delete({ id: 12 })).warnings).toEqual([]);
  });

  it("the Payroll page carries the KPI as a reminder only, hidden when nobody has a violation", () => {
    expect(read("../client/src/pages/Payroll.tsx")).toContain("<QuantumKpiMonth key={statusMonth} initialMonth={violationMonthForPayroll(statusMonth)} payrollMonth={statusMonth} quietWhenEmpty boxed />"); // Batch 63: the month before the payroll month
    const box = read("../client/src/components/QuantumKpiMonth.tsx");
    expect(box).toContain("Reminder only. The Hub never adds or removes anything on a salary row");
    expect(box).toContain("if (isError) return null;");
    expect(box).not.toContain("useMutation");
    // the box does not pull the warning form (and its mutation) into the Payroll page
    expect(box).not.toContain("IssueWarningForm");
  });
});
