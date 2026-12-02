/**
 * Batch 57 — company headcount and monthly growth, moving old staff leave onto the employee record (re-audit N05,
 * second half), the commission template, and step 1 of Arabic for the admin Hub (language switch + menu).
 * No database: the same filtering fake as Batch 56 (it honours eq / and / or / inArray).
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentSeparations, campaigns, clients, leaveBalances, leaveCarryOvers, leaveRequests, teams, users, workforceAgents } from "../drizzle/schema";
import { headcountSeries, lastMonths, monthEndKey, type HeadcountPerson } from "../shared/headcount";
import { AR, translate } from "../client/src/lib/i18n";
import { PROCEDURE_PAGES } from "../shared/procedurePages.generated";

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

const p = (code: string, startKey: string, over: Partial<HeadcountPerson> = {}): HeadcountPerson => ({ code, name: code, status: "active", startKey, startIsGuess: false, leftKey: null, ...over });

describe("the headcount rule", () => {
  it("month helpers", () => {
    expect(monthEndKey("2026-02")).toBe("2026-02-28");
    expect(monthEndKey("2024-02")).toBe("2024-02-29");
    expect(lastMonths("2026-02-10", 4)).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
  });

  it("counts joiners and leavers in the month they happened, and every row adds up", () => {
    const people = [
      p("A", "2026-01-05"), p("B", "2026-01-20"),
      p("C", "2026-02-01"),
      p("D", "2026-02-10", { status: "resigned", leftKey: "2026-02-25" }), // joined and left the same month
      p("E", "2025-06-01", { status: "terminated", leftKey: "2026-03-03" }),
      p("F", "2026-03-15"),
    ];
    const { months } = headcountSeries(people, { todayKey: "2026-03-20", months: 3 });
    expect(months).toEqual([
      { month: "2026-01", start: 1, joined: 2, left: 0, end: 3, net: 2 },
      { month: "2026-02", start: 3, joined: 2, left: 1, end: 4, net: 1 },
      { month: "2026-03", start: 4, joined: 1, left: 1, end: 4, net: 0 },
    ]);
    for (const m of months) expect(m.end).toBe(m.start + m.joined - m.left);
    for (let i = 1; i < months.length; i++) expect(months[i]!.start).toBe(months[i - 1]!.end);
  });

  it("the current month stops at today: someone starting next week is not counted yet", () => {
    const { months } = headcountSeries([p("A", "2026-03-01"), p("B", "2026-03-28"), p("C", "2026-03-10", { status: "resigned", leftKey: "2026-03-30" })], { todayKey: "2026-03-20", months: 1 });
    expect(months[0]).toMatchObject({ joined: 2, left: 0, end: 2 }); // C has not left yet on the 20th
  });

  it("nothing is guessed silently", () => {
    const out = headcountSeries([
      p("A", "2026-01-05"),
      p("GONE", "2025-01-01", { status: "terminated", leftKey: null }), // leaver with no last day
      p("NODATE", "2026-02-02", { startIsGuess: true }),
      p("ODD", "2026-02-10", { status: "resigned", leftKey: "2026-01-01" }), // last day before the start day
    ], { todayKey: "2026-02-20", months: 2 });
    expect(out.unknownLeft.map(x => x.code)).toEqual(["GONE"]);
    expect(out.guessedStart.map(x => x.code)).toEqual(["NODATE"]);
    expect(out.months).toEqual([
      { month: "2026-01", start: 0, joined: 1, left: 0, end: 1, net: 1 },
      { month: "2026-02", start: 1, joined: 2, left: 1, end: 2, net: 1 }, // ODD: in and out the same day
    ]);
  });

  it("adds up for many random companies", () => {
    let seed = 11;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const day = () => `2026-${String(1 + Math.floor(rand() * 6)).padStart(2, "0")}-${String(1 + Math.floor(rand() * 28)).padStart(2, "0")}`;
    for (let round = 0; round < 100; round++) {
      const people = Array.from({ length: 40 }, (_, i) => rand() > 0.6 ? p(`P${i}`, day(), { status: "resigned", leftKey: rand() > 0.1 ? day() : null }) : p(`P${i}`, day()));
      const { months } = headcountSeries(people, { todayKey: "2026-06-18", months: 8 });
      for (const m of months) { expect(m.end).toBe(m.start + m.joined - m.left); expect(m.end).toBeGreaterThanOrEqual(0); }
      for (let i = 1; i < months.length; i++) expect(months[i]!.start).toBe(months[i - 1]!.end);
    }
  });
});

describe("dashboard.headcount", () => {
  const ms = (d: string) => Date.parse(`${d}T10:00:00Z`);
  const w = (id: number, code: string, over: Row = {}): Row => ({ id, traineeCode: code, fullName: `Person ${code}`, agentStatus: "active", employeeType: "agent", isDemo: false, joinDate: ms("2026-01-10"), createdAt: new Date(ms("2026-01-01")), campaignId: 1, teamId: null, openId: null, ...over });
  beforeEach(() => {
    tables.set(campaigns, [{ id: 1, clientId: 1 }, { id: 2, clientId: 2 }]);
    tables.set(clients, [{ id: 1, name: "Apello" }, { id: 2, name: "Quantum" }]);
    tables.set(teams, [{ id: 5, name: "MEM", isActive: true }, { id: 6, name: "Closed team", isActive: false }]);
    tables.set(agentSeparations, [{ agentCode: "T-9", lastWorkingDay: "2026-02-15", effectiveAt: null, appliedAt: null }]);
    tables.set(workforceAgents, [
      w(1, "T-1"), w(2, "T-2", { teamId: 5 }), w(3, "T-3", { teamId: 6 }), w(4, "T-4", { campaignId: 2 }),
      w(5, "TL-1", { employeeType: "team_lead", teamId: 5 }),
      w(6, "M-1", { employeeType: "hr", campaignId: null }), w(7, "M-2", { employeeType: "finance", campaignId: null, joinDate: null }),
      w(8, "T-8", { agentStatus: "frozen" }),
      w(9, "T-9", { agentStatus: "resigned" }), w(10, "T-10", { agentStatus: "terminated" }),
      w(11, "DEMO", { isDemo: true }), w(12, "T-12", { campaignId: null }),
    ]);
  });

  it("counts everyone working, split by kind, client and team — demo and leavers out", async () => {
    const out = await appRouter.createCaller(staff("hr")).dashboard.headcount({ months: 3 });
    expect(out.working).toBe(8);
    expect(out.onHold).toBe(1);
    expect(out.byType).toEqual({ agents: 5, teamLeads: 1, management: 2 });
    expect(out.byType.agents + out.byType.teamLeads + out.byType.management).toBe(out.working);
    expect(out.groups).toEqual([
      { client: "Apello", team: "MEM", count: 2 },      // T-2 and the team lead
      { client: "Apello", team: "Tanis", count: 2 },    // T-1, and T-3 whose team was closed
      { client: "Management", team: "—", count: 2 },
      { client: "No client", team: "Tanis", count: 1 },
      { client: "Quantum", team: "Tanis", count: 1 },
    ]);
    expect(out.groups.reduce((n, g) => n + g.count, 0)).toBe(out.working);
    expect(JSON.stringify(out)).not.toContain("DEMO");
  });

  it("says what it could not place: a leaver with no last day, an employee with no join date", async () => {
    const out = await appRouter.createCaller(staff("owner")).dashboard.headcount();
    expect(out.months).toHaveLength(12);
    expect(out.warnings.join(" ")).toMatch(/1 former employee has no last working day.*Person T-10 \(T-10\)/);
    expect(out.warnings.join(" ")).toMatch(/1 employee has no join date.*Person M-2 \(M-2\)/);
    for (const m of out.months) expect(m.end).toBe(m.start + m.joined - m.left);
  });

  it("is for HR, management, finance and the owner — bound to the Dashboard page", async () => {
    for (const role of ["hr", "manager", "ops_manager", "finance", "owner", "admin"]) await expect(appRouter.createCaller(staff(role)).dashboard.headcount()).resolves.toBeTruthy();
    for (const role of ["team_lead", "trainer", "viewer"]) await expect(appRouter.createCaller(staff(role)).dashboard.headcount()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(PROCEDURE_PAGES["dashboard.headcount"]).toEqual(["/"]);
    expect(read("../client/src/pages/Dashboard.tsx")).toContain("<HeadcountCard />");
    expect(read("../client/src/components/HeadcountCard.tsx")).toMatch(/if \(isError\) return null/);
  });
});

describe("old staff leave is moved onto the employee record by HR, one person and one year at a time", () => {
  const link = (id: number, code: string, openId: string | null): Row => ({ id, traineeCode: code, fullName: `Person ${code}`, openId, agentStatus: "active" });
  const bal = (id: number, code: string, year: number, cu: number, au: number, ct = 6, at = 21): Row => ({ id, traineeCode: code, year, casualTotal: ct, casualUsed: cu, annualTotal: at, annualUsed: au });
  beforeEach(() => {
    tables.set(users, [{ openId: "u-sara", name: "Sara HR" }, { openId: "u-omar", name: "Omar" }, { openId: "u-two", name: "Two Links" }, { openId: "self", name: "Me" }]);
    tables.set(workforceAgents, [link(7, "T-7", "u-sara"), link(8, "T-8", "u-two"), link(9, "T-9", "u-two"), link(3, "T-3", "self"), link(2, "T-2", null)]);
    tables.set(leaveBalances, [
      bal(1, "STAFF-u-sara", 2026, 2, 5), bal(2, "T-7", 2026, 1, 3),
      bal(3, "STAFF-u-omar", 2026, 1, 0),                // no employee record
      bal(4, "STAFF-u-two", 2026, 0, 4),                 // linked twice
      bal(5, "STAFF-u-done", 2026, 0, 0),                // nothing used: not listed
      bal(6, "STAFF-self", 2026, 1, 1), bal(7, "T-3", 2026, 0, 0),
      bal(8, "T-2", 2026, 3, 3),
    ]);
    tables.set(leaveRequests, [
      { id: 1, traineeCode: "STAFF-u-sara", startDate: "2026-03-02", status: "approved" },
      { id: 2, traineeCode: "STAFF-u-sara", startDate: "2026-12-20", status: "pending" },
      { id: 3, traineeCode: "STAFF-u-sara", startDate: "2025-08-01", status: "approved" },
      { id: 4, traineeCode: "T-2", startDate: "2026-03-02", status: "approved" },
    ]);
  });

  it("the list shows the old and the employee balance side by side, and why a line cannot be moved", async () => {
    const rows = await appRouter.createCaller(staff("hr")).leave.staffBalances();
    const sara = rows.find(r => r.staffCode === "STAFF-u-sara" && r.year === 2026)!;
    expect(sara).toMatchObject({ name: "Sara HR", link: "one", employeeCode: "T-7", requests: 2, pendingRequests: 1, old: { casualUsed: 2, annualUsed: 5 }, target: { casualUsed: 1, annualUsed: 3 } });
    expect(rows.find(r => r.staffCode === "STAFF-u-sara" && r.year === 2025)).toMatchObject({ old: null, requests: 1 });
    expect(rows.find(r => r.staffCode === "STAFF-u-omar")).toMatchObject({ link: "none", employeeCode: null });
    expect(rows.find(r => r.staffCode === "STAFF-u-two")).toMatchObject({ link: "many", linkedCodes: ["T-8", "T-9"] });
    expect(rows.some(r => r.staffCode === "STAFF-u-done")).toBe(false);
    expect(rows.some(r => !r.staffCode.startsWith("STAFF-"))).toBe(false);
  });

  it("moving adds the used days, clears the old balance, moves that year's requests, and logs before and after", async () => {
    const out = await appRouter.createCaller(staff("hr")).leave.mergeStaffBalance({ staffCode: "STAFF-u-sara", year: 2026, addCasualUsed: 2, addAnnualUsed: 5 });
    expect(out).toEqual({ ok: true, employeeCode: "T-7", requestsMoved: 2, warnings: [] });
    const updates = written(leaveBalances, "update").map(u => u.values);
    expect(updates[0]).toMatchObject({ casualUsed: 3, annualUsed: 8 }); // 1+2 and 3+5 on T-7
    expect(updates[1]).toMatchObject({ casualUsed: 0, annualUsed: 0 }); // old balance cleared
    expect(written(leaveRequests, "update")[0]!.values).toEqual({ traineeCode: "T-7", workforceAgentId: 7 });
    const logged = JSON.stringify(audit.writeAudit.mock.calls);
    expect(logged).toContain("staff_leave_balance_moved");
    expect(logged).toMatch(/requestsMoved\\?":2/);
  });

  it("moving fewer days than were used is allowed, and says exactly what was dropped", async () => {
    const out = await appRouter.createCaller(staff("hr")).leave.mergeStaffBalance({ staffCode: "STAFF-u-sara", year: 2026, addCasualUsed: 2, addAnnualUsed: 3 });
    expect(out.warnings.join(" ")).toMatch(/2 day\(s\) used on the old balance were NOT added to T-7 \(0 casual, 2 annual\)/);
  });

  it.each([
    ["more than the old balance shows", { staffCode: "STAFF-u-sara", year: 2026, addCasualUsed: 3, addAnnualUsed: 5 }, "BAD_REQUEST", /cannot move more than that/],
    ["no employee record", { staffCode: "STAFF-u-omar", year: 2026, addCasualUsed: 1, addAnnualUsed: 0 }, "PRECONDITION_FAILED", /No employee record/],
    ["linked to two records", { staffCode: "STAFF-u-two", year: 2026, addCasualUsed: 0, addAnnualUsed: 4 }, "PRECONDITION_FAILED", /T-8, T-9/],
    ["your own balance", { staffCode: "STAFF-self", year: 2026, addCasualUsed: 1, addAnnualUsed: 1 }, "FORBIDDEN", /your own/],
  ])("refused: %s", async (_label, input, code, message) => {
    await expect(appRouter.createCaller(staff("hr")).leave.mergeStaffBalance(input)).rejects.toMatchObject({ code, message: expect.stringMatching(message) });
    expect(writes).toHaveLength(0);
  });

  it("refused when the employee has no balance for that year, or the days would pass the allowance or cut into carried days", async () => {
    const me = appRouter.createCaller(staff("hr"));
    tables.set(leaveBalances, [bal(1, "STAFF-u-sara", 2026, 2, 5)]);
    await expect(me.leave.mergeStaffBalance({ staffCode: "STAFF-u-sara", year: 2026, addCasualUsed: 2, addAnnualUsed: 5 })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringMatching(/no leave balance for 2026/) });
    tables.set(leaveBalances, [bal(1, "STAFF-u-sara", 2026, 2, 5), bal(2, "T-7", 2026, 5, 3)]);
    await expect(me.leave.mergeStaffBalance({ staffCode: "STAFF-u-sara", year: 2026, addCasualUsed: 2, addAnnualUsed: 5 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/7 of 6 casual/) });
    tables.set(leaveBalances, [bal(1, "STAFF-u-sara", 2026, 0, 5), bal(2, "T-7", 2026, 0, 3)]);
    tables.set(leaveCarryOvers, [{ id: 1, traineeCode: "T-7", fromYear: 2026, days: 15 }]); // 18 unused were partly carried into 2027
    await expect(me.leave.mergeStaffBalance({ staffCode: "STAFF-u-sara", year: 2026, addCasualUsed: 0, addAnnualUsed: 5 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/already carried from 2026 into 2027/) });
    expect(writes).toHaveLength(0);
  });

  it("with nothing to add it still moves the requests and needs no employee balance", async () => {
    const out = await appRouter.createCaller(staff("hr")).leave.mergeStaffBalance({ staffCode: "STAFF-u-sara", year: 2025, addCasualUsed: 0, addAnnualUsed: 0 });
    expect(out).toMatchObject({ ok: true, requestsMoved: 1, warnings: [] });
    expect(written(leaveBalances)).toHaveLength(0);
  });

  it("only HR and the owner; the owner may move their own; bound to Leave Management", async () => {
    for (const role of ["manager", "ops_manager", "finance", "team_lead"]) {
      await expect(appRouter.createCaller(staff(role)).leave.staffBalances()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(appRouter.createCaller(staff(role)).leave.mergeStaffBalance({ staffCode: "STAFF-u-sara", year: 2026, addCasualUsed: 0, addAnnualUsed: 0 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(appRouter.createCaller(staff("owner")).leave.mergeStaffBalance({ staffCode: "STAFF-self", year: 2026, addCasualUsed: 1, addAnnualUsed: 1 })).resolves.toMatchObject({ ok: true, employeeCode: "T-3" });
    expect(PROCEDURE_PAGES["leave.staffBalances"]).toEqual(["/leave-management"]);
    expect(PROCEDURE_PAGES["leave.mergeStaffBalance"]).toEqual(["/leave-management"]);
  });

  it("the screen confirms before moving and keeps warnings until closed", () => {
    const page = read("../client/src/pages/LeaveManagement.tsx");
    expect(page).toContain("<OldStaffBalances />");
    expect(page).toMatch(/window\.confirm\(`Add \$\{casual\} casual/);
    expect(page).toMatch(/for \(const w of res\.warnings\) toast\.warning\(w, \{ duration: Infinity, closeButton: true \}\)/);
  });
});

describe("the commission template can be uploaded as it is", () => {
  const page = read("../client/src/pages/CommissionAdmin.tsx");
  it("its tab is the one the upload reads", () => {
    expect(page).toContain('XLSX.utils.book_append_sheet(wb2, ws, "Manus Upload")');
    const template = page.slice(page.indexOf("function downloadTemplate()"), page.indexOf("function exportRecords()"));
    expect(template).toContain('"Manus Upload"');
    expect(template).not.toContain('ws, "Commission")');
    // the reader's rule, unchanged: a tab whose name is "manus upload" (spaces and case ignored)
    expect(page).toContain('n.toLowerCase().replace(/\\s/g, "") === "manusupload"');
  });
  it("the help text no longer says commission goes onto the payslip", () => {
    expect(page).not.toContain("commission appears on the agent's payslip");
    expect(page).toContain("It is NOT added to payroll");
  });
});

describe("Arabic for the admin Hub — step 1", () => {
  it("unknown text stays in English; English mode changes nothing", () => {
    expect(translate("ar", "Sign out")).toBe("تسجيل الخروج");
    expect(translate("ar", "Some text nobody translated")).toBe("Some text nobody translated");
    expect(translate("en", "Sign out")).toBe("Sign out");
  });

  it("every menu entry has an Arabic name", () => {
    const layout = read("../client/src/components/DashboardLayout.tsx");
    const nav = layout.slice(layout.indexOf("type NavLeaf"), layout.indexOf("label: \"Settings\"") + 40);
    const labels = Array.from(nav.matchAll(/label: "([^"]+)"/g), m => m[1]!);
    expect(labels.length).toBeGreaterThanOrEqual(35);
    expect(labels.filter(l => !AR[l])).toEqual([]);
    for (const l of labels) expect(AR[l]).toMatch(/[\u0600-\u06FF]/);
  });

  it("the menu and the switch use it, and every phrase the new screens ask for is translated", () => {
    const layout = read("../client/src/components/DashboardLayout.tsx");
    expect(layout).toContain("{t(item.label)}");
    expect(layout).toContain("{t(group.label)}");
    expect(layout).toContain('data-testid="language-switch"');
    for (const file of ["../client/src/components/HeadcountCard.tsx", "../client/src/pages/LeaveManagement.tsx"]) {
      const asked = Array.from(read(file).matchAll(/\bt\("([^"]+)"\)/g), m => m[1]!);
      expect(asked.length).toBeGreaterThan(5);
      expect(asked.filter(k => !AR[k])).toEqual([]);
    }
    expect(Object.keys(AR)).toContain("Operations agents");
  });
});
