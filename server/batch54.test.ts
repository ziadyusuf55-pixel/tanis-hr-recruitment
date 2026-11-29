/**
 * Batch 54 — owner report of 29 Nov 2026. One agent's November salary was filed under another: the first agent's
 * CRDTS box held a NAME ("Kenzy") instead of the number, the number was still on its previous holder, and the
 * uploaded file — which said who the row was for — was trusted by number alone.
 * Four safeguards: a CRDTS is digits only · the upload stops when the file names someone else · the Payroll page
 * flags such rows · a wrongly filed row can be moved to the right person.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { payrollAdjustments, payrollRecords, workforceAgents } from "../drizzle/schema";
import { aliasMismatches, crdtsFormatProblem, sameAlias } from "./crdtsRules";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
const audit = vi.hoisted(() => ({ writeAudit: vi.fn(async (..._a: unknown[]) => true) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => audit);

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
const writes: Array<{ op: string; table: unknown; values?: Row }> = [];
function chainFor(op: string, initialTable?: unknown) {
  let table = initialTable;
  let payload: Row | undefined;
  const chain: Record<string, unknown> = {};
  for (const m of ["where", "orderBy", "limit", "for", "innerJoin", "leftJoin", "groupBy"]) chain[m] = () => chain;
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.set = (v: Row) => { payload = v; return chain; };
  chain.values = (v: Row) => { payload = v; return chain; };
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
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
const staff = (role: string, openId = "writer") => ({ user: { id: 1, openId, role, name: `The ${role}`, email: `${role}@x.test`, permissions: ["*"] }, agent: null, req: { headers: {} }, res } as never);
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const logged = () => JSON.stringify(audit.writeAudit.mock.calls);
/** Two rows = "this login is linked to nobody in particular" for the fake, which ignores WHERE. */
const someoneElse = (over: Row = {}) => [
  { id: 9, traineeCode: "T-9", fullName: "Omar Said", agentStatus: "active", candidateId: 5, campaignId: 3, openId: "other-login", employeeType: "agent", ...over },
  { id: 10, traineeCode: "T-10", fullName: "Second Row", agentStatus: "active", candidateId: 6, campaignId: 3, openId: null, employeeType: "agent" },
];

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


const kenzy = { id: 780002, traineeCode: "T-68", fullName: "Kenzy Hosny", alias: "Lilly", crdts: "114098", agentStatus: "active", candidateId: 1, employeeType: "agent" };
const abdo = { id: 1530004, traineeCode: "T-106", fullName: "Abdelrahman Ahmed", alias: "Evan", crdts: null, agentStatus: "active", candidateId: 4410003, employeeType: "agent" };

describe("a CRDTS is the dialer number", () => {
  it("digits only — a name typed into the box is refused", () => {
    expect(crdtsFormatProblem("Kenzy")).toContain('"Kenzy" is not a CRDTS');
    expect(crdtsFormatProblem("114098")).toBeNull();
    expect(crdtsFormatProblem("114063, 114070")).toBeNull();
    expect(crdtsFormatProblem("114063,114070")).toBeNull();
    expect(crdtsFormatProblem("  114098 ")).toBeNull();
    expect(crdtsFormatProblem("")).toBeNull(); // empty = no CRDTS
    for (const bad of ["114098 Kenzy", "T-68", "11", "114098;114099", "114098,", "١١٤٠٩٨x"]) expect(crdtsFormatProblem(bad), bad).not.toBeNull();
    expect(read("./routers.ts")).toContain("const badFormat = rules.crdtsFormatProblem(typed);");
  });
});

describe("the upload stops when the file names someone else", () => {
  it("aliases are compared however they are written", () => {
    expect(sameAlias("Evan (114098)", " evan ")).toBe(true);
    expect(sameAlias("Lilly", "Lilly Rose")).toBe(true);
    expect(sameAlias("Evan", "Lilly")).toBe(false);
    expect(sameAlias("Evan", null)).toBe(true); // nothing to compare is not a mismatch
    expect(sameAlias("", "Lilly")).toBe(true);
  });

  it("the real case: the file says Evan, the Hub has 114098 on Lilly", () => {
    const found = aliasMismatches([{ crdts: "114098", alias: "Evan" }, { crdts: "114070", alias: "Sam" }], [kenzy, { ...abdo, crdts: "Kenzy" }, { id: 3, traineeCode: "T-3", fullName: "Sam Adel", alias: "Sam", crdts: "114063,114070", agentStatus: "active" }]);
    expect(found).toEqual([{ crdts: "114098", fileAlias: "Evan", hubAlias: "Lilly", hubName: "Kenzy Hosny", traineeCode: "T-68" }]);
  });

  it("someone still employed is the holder, not a leaver who once had the number; unknown numbers are not this check's job", () => {
    const roster = [{ ...kenzy, agentStatus: "resigned" }, { ...abdo, crdts: "114098" }];
    expect(aliasMismatches([{ crdts: "114098", alias: "Evan" }], roster)).toEqual([]);
    expect(aliasMismatches([{ crdts: "999999", alias: "Nobody" }], roster)).toEqual([]);
  });

  it("nothing is saved until the uploader fixes the CRDTS or confirms the file", () => {
    const src = read("./routers.ts");
    const upload = src.slice(src.indexOf("allowAliasMismatch: z.boolean().optional(),"), src.indexOf("const batch = await upsertPayrollRecordsV2Batch("));
    expect(upload).toContain("if (mismatches.length && !input.allowAliasMismatch) {");
    expect(upload).toContain('code: "PRECONDITION_FAILED"');
    expect(upload).toContain("nothing was saved");
    expect(src).toContain("upload_payroll_alias_mismatch_confirmed");
    const page = read("../client/src/pages/Payroll.tsx");
    expect(page).toContain('if (e.message.startsWith("ALIAS_MISMATCH")) {');
    expect(page).toContain("allowAliasMismatch: true");
    expect(page).toContain("Stop — I will fix the CRDTS first");
  });
});

describe("a wrongly filed salary row can be moved to the right person", () => {
  const row = { id: 240017, month: "2026-11", crdts: "114098", alias: "Evan", agentCode: null, workforceAgentId: 780002, candidateId: 1, netPay: "5065.75", paymentStatus: "pending", amountPaid: null };
  const input = { id: 240017, traineeCode: "T-106", reason: "CRDTS was on the wrong person at upload" };

  it("the move code changes the owner only — no amount — and logs it", async () => {
    tables.set(workforceAgents, [abdo]);
    tables.set(payrollRecords, [row]);
    // (the fake returns the same row for the "does the target already have one" check — so use the owner path below)
    const src = read("./routers.ts");
    const move = src.slice(src.indexOf("  moveToEmployee: roleProcedure(\"hr\")"), src.indexOf("  updateRecord: roleProcedure("));
    expect(move).toContain("workforceAgentId: target.id, candidateId: target.candidateId ?? null,");
    expect(move).not.toMatch(/netPay|baseSalary|commissionEgp|totalDeductions/); // no amount is touched
    expect(move).toContain('"payroll_row_moved"');
    expect(move).toContain(".update(payrollAdjustments).set({ workforceAgentId: target.id })");
    expect(payrollAdjustments).toBeDefined();
  });

  it("a row with money already paid on it does not move", async () => {
    tables.set(workforceAgents, [abdo]);
    tables.set(payrollRecords, [{ ...row, paymentStatus: "paid", amountPaid: "5065.75" }]);
    await expect(appRouter.createCaller(staff("hr")).payrollV2.moveToEmployee(input)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("already been paid") });
    tables.set(payrollRecords, [{ ...row, amountPaid: "1000" }]); // part-paid
    await expect(appRouter.createCaller(staff("hr")).payrollV2.moveToEmployee(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toHaveLength(0);
  });

  it("refused: moving to the same person, to someone who already has a row that month, to an unknown code, or without a reason", async () => {
    tables.set(workforceAgents, [{ ...abdo, id: 780002 }]);
    tables.set(payrollRecords, [row]);
    await expect(appRouter.createCaller(staff("hr")).payrollV2.moveToEmployee(input)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("already belongs") });
    tables.set(workforceAgents, [abdo]);
    await expect(appRouter.createCaller(staff("hr")).payrollV2.moveToEmployee(input)).rejects.toMatchObject({ code: "CONFLICT" }); // the fake's "another row that month"
    tables.set(workforceAgents, []);
    await expect(appRouter.createCaller(staff("hr")).payrollV2.moveToEmployee(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(appRouter.createCaller(staff("hr")).payrollV2.moveToEmployee({ ...input, reason: "x" })).rejects.toBeTruthy();
    expect(writes).toHaveLength(0);
  });

  it("only HR and the owner: finance, managers and team leads cannot move a salary", async () => {
    tables.set(workforceAgents, [abdo]);
    tables.set(payrollRecords, [row]);
    for (const role of ["finance", "manager", "ops_manager", "team_lead", "it"]) {
      await expect(appRouter.createCaller(staff(role)).payrollV2.moveToEmployee(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(writes).toHaveLength(0);
    const page = read("../client/src/pages/Payroll.tsx");
    expect(page).toContain('const canMoveRows = ["owner", "admin", "hr"].includes(');
    expect(page).toContain("{canMoveRows && r.paymentStatus !== \"paid\" &&");
  });
});

describe("the Payroll page says when a row may be under the wrong person", () => {
  it("the file's alias against the owner's alias, in the Check-before-paying box", () => {
    const page = read("../client/src/pages/Payroll.tsx");
    expect(page).toContain("may be filed under the wrong person");
    expect(page).toContain("if (!stale.length && !nobody.length && !wrongPerson.length) return null;");
  });
});
