/**
 * Batch 55 — owner request of 1 Dec 2026: a team can be paid by Manual Entry instead of the uploaded payroll file
 * (first: MEM, a team under the file-paid client). Switched per team on Payroll → Manual Entry.
 * Its agents are offered on the Manual Entry form, and the file upload leaves their rows out and says so.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { manualPayrollTeams, payrollRecords, teams, workforceAgents } from "../drizzle/schema";
import { isManualPayrollEligible, rowsOfManualTeams } from "./manualPayrollEligibility";
import { PAY_PROCEDURES, assertPayAccess } from "./_core/payScope";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
const audit = vi.hoisted(() => ({ writeAudit: vi.fn(async (..._a: unknown[]) => true) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => audit);

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
const writes: Array<{ op: string; table: unknown; values?: Row }> = [];
let failTable: unknown = null;
function chainFor(op: string, initialTable?: unknown) {
  let table = initialTable;
  let payload: Row | undefined;
  const chain: Record<string, unknown> = {};
  for (const m of ["where", "orderBy", "limit", "for", "innerJoin", "leftJoin", "groupBy"]) chain[m] = () => chain;
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.set = (v: Row) => { payload = v; return chain; };
  chain.values = (v: Row) => { payload = v; return chain; };
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    if (table === failTable) return Promise.reject(Object.assign(new Error("Failed query"), { cause: { message: "Table 'hub.manual_payroll_teams' doesn't exist" } })).then(ok, bad);
    if (op === "select") return Promise.resolve(tables.get(table) ?? []).then(ok, bad);
    writes.push({ op, table, values: payload });
    return Promise.resolve([{ affectedRows: 1, insertId: 77 }]).then(ok, bad);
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
const staff = (role: string, permissions: unknown = ["*"]) => ({ user: { id: 1, openId: "writer", role, name: `The ${role}`, email: `${role}@x.test`, permissions }, agent: null, req: { headers: {} }, res } as never);
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const logged = () => JSON.stringify(audit.writeAudit.mock.calls);

let appRouter: typeof import("./routers")["appRouter"];
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  delete process.env.MODULE_PERMISSIONS_ENFORCEMENT;
  driver.database = database;
  tables.clear(); writes.length = 0; failTable = null; audit.writeAudit.mockClear();
  const db = await import("./db");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
});

const memAgent = { id: 1, traineeCode: "T-1", fullName: "Mem One", candidateId: 11, crdts: "114200", employeeType: "agent", isDemo: false, campaignName: "CMPN-1", clientName: "Apello", manualPayroll: false, teamId: 9, agentStatus: "active" };
const htgAgent = { ...memAgent, id: 2, traineeCode: "T-2", fullName: "Htg One", crdts: "114300", teamId: 4 };

describe("who Manual Entry is for", () => {
  it("an Apello agent is entered by hand only when their team is switched to Manual Entry", () => {
    const base = { employeeType: "agent", isDemo: false, clientName: "Apello", manualPayroll: false };
    expect(isManualPayrollEligible({ ...base, manualTeam: false })).toBe(false);
    expect(isManualPayrollEligible({ ...base, manualTeam: true })).toBe(true);
    // Unchanged: other clients are always by hand; management and demo accounts never are.
    expect(isManualPayrollEligible({ ...base, clientName: "Quantum", manualTeam: false })).toBe(true);
    expect(isManualPayrollEligible({ ...base, employeeType: "team_lead", manualTeam: true })).toBe(false);
    expect(isManualPayrollEligible({ ...base, isDemo: true, manualTeam: true })).toBe(false);
  });

  it("with MEM switched on, MEM's agents are on the form and HTG's are not", async () => {
    tables.set(workforceAgents, [memAgent, htgAgent]);
    tables.set(manualPayrollTeams, [{ teamId: 9, isActive: true }]);
    const list = await appRouter.createCaller(staff("hr")).auth.listManualPayrollAgents();
    expect(list.map(a => a.traineeCode)).toEqual(["T-1"]);
    tables.set(manualPayrollTeams, []);
    expect(await appRouter.createCaller(staff("hr")).auth.listManualPayrollAgents()).toEqual([]);
  });

  it("a switched-off team counts for nothing, and a missing table means 'no team switched on' — never an error", async () => {
    tables.set(workforceAgents, [memAgent]);
    tables.set(manualPayrollTeams, [{ teamId: 9, isActive: false }]);
    expect(await appRouter.createCaller(staff("hr")).auth.listManualPayrollAgents()).toEqual([]);
    failTable = manualPayrollTeams;
    expect(await appRouter.createCaller(staff("hr")).auth.listManualPayrollAgents()).toEqual([]);
  });
});

describe("the file upload leaves a Manual Entry team out", () => {
  const roster = [
    { crdts: "114200", teamId: 9, agentStatus: "active" },
    { crdts: "114300", teamId: 4, agentStatus: "active" },
    { crdts: "114063,114070", teamId: 9, agentStatus: "active" },
    { crdts: "114400", teamId: null, agentStatus: "active" },
    { crdts: "114500", teamId: 9, agentStatus: "resigned" },
    { crdts: "114500", teamId: 4, agentStatus: "active" }, // the number moved to an HTG agent
  ];
  const rows = ["114200", "114300", "114070", "114400", "114500", "999999"].map(crdts => ({ crdts }));

  it("only the rows of people in that team are held back", () => {
    const { keep, skipped } = rowsOfManualTeams(rows, roster, new Set([9]));
    expect(skipped.map(r => r.crdts)).toEqual(["114200", "114070"]);
    expect(keep.map(r => r.crdts)).toEqual(["114300", "114400", "114500", "999999"]); // other team, no team, reassigned number, unknown
  });

  it("nothing is held back when no team is switched on", () => {
    expect(rowsOfManualTeams(rows, roster, new Set())).toEqual({ keep: rows, skipped: [] });
  });

  it("the upload lists what it left out, logs it, and refuses a file that is entirely such rows", () => {
    const src = read("./routers.ts");
    const upload = src.slice(src.indexOf("const manualTeamSkipped: string[] = [];"), src.indexOf("// Anomaly detection"));
    expect(upload).toContain("uploadRows = keep;");
    expect(upload).toContain("upload_payroll_manual_team_skipped");
    expect(upload).toContain("Every row in this file belongs to a team that is paid by Manual Entry — nothing was saved.");
    expect(upload.indexOf("uploadRows = keep;")).toBeLessThan(upload.indexOf("const batch = await upsertPayrollRecordsV2Batch("));
    expect(src).toContain('type: "manual_team_skipped"');
  });
});

describe("switching a team", () => {
  it("HR switches MEM on: one row is written, it is logged, and existing salary rows are reported — not touched", async () => {
    tables.set(teams, [{ id: 9, name: "MEM", isActive: true }]);
    tables.set(workforceAgents, [{ id: 1, agentStatus: "active" }, { id: 3, agentStatus: "resigned" }]);
    tables.set(payrollRecords, [{ id: 500 }]);
    const out = await appRouter.createCaller(staff("hr")).auth.setManualPayrollTeam({ teamId: 9, manual: true });
    expect(out).toMatchObject({ ok: true, manual: true });
    expect(out.warnings).toHaveLength(1);
    expect(out.warnings[0]).toContain("already have a salary row");
    expect(writes).toEqual([expect.objectContaining({ op: "insert", table: manualPayrollTeams })]);
    expect(writes[0]!.values).toMatchObject({ teamId: 9, setByName: "The hr" });
    expect(logged()).toContain("manual_payroll_team_on");
  });

  it("switching back removes the row and warns that the next upload will update existing rows", async () => {
    tables.set(teams, [{ id: 9, name: "MEM", isActive: true }]);
    tables.set(manualPayrollTeams, [{ teamId: 9 }]);
    tables.set(workforceAgents, [{ id: 1, agentStatus: "active" }]);
    tables.set(payrollRecords, [{ id: 500 }]);
    const out = await appRouter.createCaller(staff("owner")).auth.setManualPayrollTeam({ teamId: 9, manual: false });
    expect(out.warnings[0]).toContain("next file upload will UPDATE");
    expect(writes).toEqual([expect.objectContaining({ op: "delete", table: manualPayrollTeams })]);
    expect(logged()).toContain("manual_payroll_team_off");
  });

  it("switching on twice writes nothing the second time; an empty team gets a warning", async () => {
    tables.set(teams, [{ id: 9, name: "MEM", isActive: true }]);
    tables.set(manualPayrollTeams, [{ teamId: 9 }]);
    const out = await appRouter.createCaller(staff("hr")).auth.setManualPayrollTeam({ teamId: 9, manual: true });
    expect(writes).toHaveLength(0);
    expect(out.warnings[0]).toContain("has no agents yet");
  });

  it("refused: an unknown team, a switched-off team, finance, managers, team leads", async () => {
    await expect(appRouter.createCaller(staff("hr")).auth.setManualPayrollTeam({ teamId: 9, manual: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    tables.set(teams, [{ id: 9, name: "MEM", isActive: false }]);
    await expect(appRouter.createCaller(staff("hr")).auth.setManualPayrollTeam({ teamId: 9, manual: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(teams, [{ id: 9, name: "MEM", isActive: true }]);
    for (const role of ["finance", "manager", "ops_manager", "team_lead", "it"]) {
      await expect(appRouter.createCaller(staff(role)).auth.setManualPayrollTeam({ teamId: 9, manual: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(writes).toHaveLength(0);
  });

  it("before the table exists the switch says what to run instead of failing mysteriously", async () => {
    tables.set(teams, [{ id: 9, name: "MEM", isActive: true }]);
    failTable = manualPayrollTeams;
    await expect(appRouter.createCaller(staff("hr")).auth.setManualPayrollTeam({ teamId: 9, manual: true })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("manual_payroll_teams") });
  });

  it("the list shows each team, who may change it, and marks teams that are by hand anyway", async () => {
    tables.set(teams, [{ id: 9, name: "MEM", clientId: 1, clientName: "Apello" }, { id: 12, name: "Leasing", clientId: 2, clientName: "Quantum" }]);
    tables.set(manualPayrollTeams, [{ teamId: 9, isActive: true }]);
    tables.set(workforceAgents, [{ teamId: 9, agentStatus: "active", isDemo: false, employeeType: "agent" }, { teamId: 9, agentStatus: "resigned", isDemo: false, employeeType: "agent" }]);
    const hr = await appRouter.createCaller(staff("hr")).auth.manualPayrollTeams();
    expect(hr).toEqual([
      { id: 12, name: "Leasing", clientName: "Quantum", manual: false, alwaysManual: true, canChange: true, agents: 0 },
      { id: 9, name: "MEM", clientName: "Apello", manual: true, alwaysManual: false, canChange: true, agents: 1 },
    ]);
    expect((await appRouter.createCaller(staff("finance")).auth.manualPayrollTeams()).every(t => t.canChange === false)).toBe(true);
    await expect(appRouter.createCaller(staff("manager")).auth.manualPayrollTeams()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("self-audit: the hand-entry payroll endpoints obey the HR pay block", () => {
  const blockedHr = { role: "hr", permissions: ["/candidates", "/leave-management"] }; // own page list, no payroll page
  it("every one of them is refused for a login with no payroll pages, and allowed otherwise", () => {
    for (const path of Array.from(PAY_PROCEDURES)) {
      expect(() => assertPayAccess(blockedHr, path), path).toThrow("Payroll is not available on your login.");
      expect(() => assertPayAccess({ role: "hr", permissions: ["/payroll"] }, path), path).not.toThrow();
      expect(() => assertPayAccess({ role: "owner", permissions: [] }, path), path).not.toThrow();
    }
    expect(Array.from(PAY_PROCEDURES)).toEqual(expect.arrayContaining(["auth.setManualPayrollTeam", "auth.createManualPayrollRecord", "auth.createManagementPayroll"]));
  });
  it("every name in the list is a real endpoint", () => {
    const src = read("./routers.ts");
    for (const path of Array.from(PAY_PROCEDURES)) expect(src, path).toContain(`  ${path.split(".")[1]}: `);
  });
});

describe("the screen and the database statement", () => {
  it("the switch is on the Manual Entry tab, asks first, and shows the server's warnings", () => {
    const form = read("../client/src/components/ManualPayrollEntry.tsx");
    expect(form).toContain("Teams paid by Manual Entry");
    expect(form).toContain("trpc.auth.setManualPayrollTeam.useMutation");
    expect(form).toContain('disabled={!canDo("auth.setManualPayrollTeam") || t.alwaysManual || !t.canChange || setTeam.isPending}'); // Batch 67
    expect(form).toContain("for (const w of res.warnings) toast.warning(w, { duration: Infinity, closeButton: true });");
  });
  it("creates one table only when missing and touches nothing else", () => {
    const sql = read("../drizzle/0045_manual_payroll_teams.sql");
    expect(sql.match(/CREATE TABLE IF NOT EXISTS/g)).toHaveLength(1);
    expect(sql).not.toMatch(/\b(DROP|ALTER|UPDATE|DELETE|TRUNCATE)\b/);
  });
});
