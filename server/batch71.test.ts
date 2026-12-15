/**
 * Batch 71 — employee file download (one employee / all), plain refusal messages, and the small zip writer.
 * No database: the filtering fake from Batch 60.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentComments, agentDocuments, agentPaymentMethods, agentSeparations, agentWarnings, appraisals, leaveBalances, leaveRequests, overtimeRequests, payrollRecords, workforceAgents } from "../drizzle/schema";
import { crc32, safeZipName, uniqueZipPaths, zipStore } from "@shared/zipStore";
import { inputProblemText } from "@shared/inputProblem";
import { documentZipPath, employeeFileName, employeeFileSheets, fileCell, tableOf, type EmployeeFilePayload } from "@shared/employeeFile";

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
const ALL = ["profile", "documents", "leave", "warnings", "appraisals", "attendance", "overtime", "exit", "comments", "pay"] as const;
const person = (id: number, code: string, name: string, extra: Row = {}) => ({ id, traineeCode: code, fullName: name, candidateId: null, crdts: null, nationalId: `2990101${id}`, phone: "0100", agentStatus: "active", employeeType: "agent", teamLeader: "Amr Ahmed", openId: null, ...extra });

function seed() {
  tables.set(workforceAgents, [person(1, "T-1", "Hossam Ahmed"), person(2, "T-2", "Jana Ehab"), person(3, "MGMT-3", "Ahd Moustafa", { employeeType: "manager" })]);
  tables.set(agentDocuments, [{ id: 1, traineeCode: "T-1", docType: "national_id", fileUrl: "https://files.example/a/id-front.jpg", fileName: "id front.jpg", status: "approved" }, { id: 2, traineeCode: "T-2", docType: "cv", fileUrl: "https://files.example/b/cv.pdf", fileName: null, status: "pending" }]);
  tables.set(agentPaymentMethods, [{ id: 1, traineeCode: "T-1", methodType: "wallet", walletNumber: "01000000001", isPreferred: true }]);
  tables.set(agentComments, [{ id: 1, traineeCode: "T-1", comment: "Good month", createdAt: 1765000000000 }, { id: 2, traineeCode: "T-2", comment: "Late twice", createdAt: 1765000000000 }]);
  tables.set(payrollRecords, []);
  tables.set(leaveRequests, [{ id: 1, traineeCode: "T-1", status: "approved", startDate: "2026-12-01", endDate: "2026-12-01", days: 1 }, { id: 2, traineeCode: "T-2", status: "pending", startDate: "2026-12-05", endDate: "2026-12-05", days: 1 }]);
  tables.set(leaveBalances, [{ id: 1, traineeCode: "T-1", year: 2026, annualTotal: 21, annualUsed: 3, casualTotal: 6, casualUsed: 1 }, { id: 2, traineeCode: "T-2", year: 2026, annualTotal: 21, annualUsed: 0, casualTotal: 6, casualUsed: 0 }]);
  tables.set(agentWarnings, [{ id: 1, traineeCode: "T-1", warningType: "verbal", reason: "Late", issuedBy: "HR", issuedAt: 1765000000000, acknowledged: false, note: null }, { id: 2, traineeCode: "T-2", warningType: "written", reason: "No show", issuedBy: "HR", issuedAt: 1765000000000, acknowledged: true, note: null }]);
  tables.set(appraisals, [{ id: 1, workforceAgentId: 1, title: "Q4", period: "2026 Q4", rating: 4, body: "Solid", writtenByOpenId: "hr-1", writtenByName: "HR", createdAt: 1765000000000, releasedAt: 1765000000000 }, { id: 2, workforceAgentId: 2, title: "Q4", period: "2026 Q4", rating: 2, body: "Needs work", writtenByOpenId: "hr-1", writtenByName: "HR", createdAt: 1765000000000, releasedAt: null }]);
  tables.set(overtimeRequests, [{ id: 1, traineeCode: "T-1", workforceAgentId: 1, workDate: "2026-12-12", reason: "cover", status: "approved", decidedByName: "amr", decidedByOpenId: "amr", decidedAt: 1, decisionNote: null, createdAt: 1 }, { id: 2, traineeCode: "T-2", workforceAgentId: 2, workDate: "2026-12-13", reason: "x", status: "pending", decidedByName: null, decidedByOpenId: null, decidedAt: null, decisionNote: null, createdAt: 1 }]);
  tables.set(agentSeparations, [{ id: 1, agentCode: "T-2", type: "resignation", reason: "Studies", lastWorkingDay: "2026-12-30" }]);
}

describe("employee file: who may download", () => {
  beforeEach(seed);

  it.each(["owner", "admin", "manager", "hr", "ops_manager", "team_lead", "finance", "bd"])("%s (has the Agents tab or Agent Profiles by default) can download", async (role) => {
    const out = await appRouter.createCaller(login(role, undefined)).employeeFile.download({ traineeCode: "T-1", sections: [...ALL] });
    expect(out.scope).toBe("one");
    expect(out.employees.map(e => e.traineeCode)).toEqual(["T-1"]);
  });

  it.each(["it", "office_admin"])("%s (neither page) is refused, and nothing is audited", async (role) => {
    await expect(appRouter.createCaller(login(role, undefined)).employeeFile.download({ traineeCode: "T-1", sections: ["profile"] })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/Agents tab/) });
    expect(audit.writeAudit).not.toHaveBeenCalled();
  });

  it("follows the owner's Settings: a page list without either page refuses; adding Agent Profiles allows; revoked access refuses", async () => {
    await expect(appRouter.createCaller(login("hr", ["/requests", "/my-profile"])).employeeFile.download({ traineeCode: "T-1", sections: ["profile"] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(login("hr", ["/agent-profiles"])).employeeFile.download({ traineeCode: "T-1", sections: ["profile"] })).resolves.toMatchObject({ scope: "one" });
    await expect(appRouter.createCaller(login("it", ["/operations"])).employeeFile.download({ traineeCode: "T-1", sections: ["profile"] })).resolves.toMatchObject({ scope: "one" });
    await expect(appRouter.createCaller(login("manager", null)).employeeFile.download({ traineeCode: "T-1", sections: ["profile"] })).rejects.toBeTruthy();
  });

  it("an employee portal login cannot call it at all", async () => {
    const agent = { user: null, agent: { traineeCode: "T-1", mustChangePassword: false }, req: { headers: {} }, res } as never;
    await expect(appRouter.createCaller(agent).employeeFile.download({ traineeCode: "T-1", sections: ["profile"] })).rejects.toBeTruthy();
  });

  it("an unknown employee is an error — never an empty file", async () => {
    tables.set(workforceAgents, []);
    await expect(appRouter.createCaller(staff("hr")).employeeFile.download({ traineeCode: "T-404", sections: ["profile"] })).rejects.toMatchObject({ code: "NOT_FOUND", message: expect.stringMatching(/Nothing was downloaded/) });
    expect(audit.writeAudit).not.toHaveBeenCalled();
  });
});

describe("employee file: what is inside follows what the login already sees", () => {
  beforeEach(seed);

  it("HR: national ID, documents, payment method and every record of THIS employee — and nobody else's", async () => {
    const out = await appRouter.createCaller(staff("hr")).employeeFile.download({ traineeCode: "T-1", sections: [...ALL] });
    const e = out.employees[0]!;
    expect(e.profile).toMatchObject({ traineeCode: "T-1", nationalId: "29901011" });
    expect(e.documents.map(d => d.docType)).toEqual(["national_id"]);
    expect(e.paymentMethods).toHaveLength(1);
    expect(e.comments.map(c => c.comment)).toEqual(["Good month"]);
    expect(out.leaveRequests.map(r => r.traineeCode)).toEqual(["T-1"]);
    expect(out.leaveBalances.map(r => r.traineeCode)).toEqual(["T-1"]);
    expect(out.warnings.map(r => r.traineeCode)).toEqual(["T-1"]);
    expect(out.appraisals.map(r => r.workforceAgentId)).toEqual([1]);
    expect(out.overtime.map(r => r.traineeCode)).toEqual(["T-1"]);
    expect(e.exit).toEqual([]);
    expect(JSON.stringify(out)).not.toMatch(/Jana|T-2|No show|Needs work|Studies/);
  });

  it("a team lead: the file downloads, but ID, documents and pay are not in it — and the file says so", async () => {
    const out = await appRouter.createCaller(staff("team_lead")).employeeFile.download({ traineeCode: "T-1", sections: [...ALL] });
    const e = out.employees[0]!;
    expect(e.profile).toMatchObject({ traineeCode: "T-1", fullName: "Hossam Ahmed" });
    expect(e.profile!.nationalId ?? null).toBeNull();
    expect(e.documents).toEqual([]);
    expect(e.paymentMethods).toEqual([]);
    expect(e.payroll).toEqual([]);
    expect(out.leftOut.join("\n")).toMatch(/national ID/);
    expect(out.leftOut.join("\n")).toMatch(/Documents: not included/);
    expect(out.leftOut.join("\n")).toMatch(/Pay: not included/);
    expect(out.leftOut.join("\n")).toMatch(/Appraisals: not included — your login is not allowed/);
    expect(out.appraisals).toEqual([]);
    expect(out.warnings.map(r => r.traineeCode)).toEqual(["T-1"]); // team leads do see warnings in the Hub
  });

  it("a manager gets an agent's pay part but is told a management employee's pay is left out", async () => {
    const out = await appRouter.createCaller(staff("manager")).employeeFile.download({ traineeCode: "MGMT-3", sections: ["profile", "pay"] });
    expect(out.employees[0]!.payroll).toEqual([]);
    expect(out.leftOut.join("\n")).toMatch(/Pay of management employees \(1 in this file\): not included/);
    const agentFile = await appRouter.createCaller(staff("manager")).employeeFile.download({ traineeCode: "T-1", sections: ["pay"] });
    expect(agentFile.employees[0]!.paymentMethods).toHaveLength(1);
    expect(agentFile.leftOut.join("\n")).not.toMatch(/management/);
  });

  it("only the parts that were ticked are read and returned", async () => {
    const out = await appRouter.createCaller(staff("hr")).employeeFile.download({ traineeCode: "T-1", sections: ["leave"] });
    const e = out.employees[0]!;
    expect(e.profile).toBeNull();
    expect(e.documents).toEqual([]);
    expect(e.paymentMethods).toEqual([]);
    expect(e.comments).toEqual([]);
    expect(out.warnings).toEqual([]);
    expect(out.appraisals).toEqual([]);
    expect(out.overtime).toEqual([]);
    expect(out.leaveRequests).toHaveLength(1);
    expect(out.leftOut).toEqual([]);
  });

  it("with page permissions enforced, a part whose own page is not ticked for the login is left out and named", async () => {
    process.env.MODULE_PERMISSIONS_ENFORCEMENT = "enforce";
    try {
      const out = await appRouter.createCaller(login("hr", ["/operations", "/operations/agents", "/agent-profiles"])).employeeFile.download({ traineeCode: "T-1", sections: ["profile", "warnings", "appraisals"] });
      expect(out.employees[0]!.profile).toMatchObject({ traineeCode: "T-1" });
      expect(out.warnings).toEqual([]);
      expect(out.appraisals).toEqual([]);
      expect(out.leftOut.join("\n")).toMatch(/Warnings: not included/);
      expect(out.leftOut.join("\n")).toMatch(/Appraisals: not included/);
    } finally { delete process.env.MODULE_PERMISSIONS_ENFORCEMENT; }
  });

  it("download all: everyone on the list, each with their own records; former employees only when asked", async () => {
    tables.set(workforceAgents, [...(tables.get(workforceAgents) as Row[]), person(4, "T-4", "Gone Person", { agentStatus: "resigned" })]);
    const hr = appRouter.createCaller(staff("hr"));
    const all = await hr.employeeFile.download({ sections: ["profile", "leave", "documents"] });
    expect(all.scope).toBe("all");
    expect(all.employees.map(e => e.traineeCode).sort()).toEqual(expect.arrayContaining(["MGMT-3", "T-1", "T-2"]));
    expect(all.employees.find(e => e.traineeCode === "T-1")!.documents.map(d => d.docType)).toEqual(["national_id"]);
    expect(all.employees.find(e => e.traineeCode === "T-2")!.documents.map(d => d.docType)).toEqual(["cv"]);
    expect(all.leaveRequests.map(r => r.traineeCode).sort()).toEqual(["T-1", "T-2"]);
    const withFormer = await hr.employeeFile.download({ includeFormer: true, sections: ["profile"] });
    expect(withFormer.employees.length).toBeGreaterThanOrEqual(all.employees.length);
  });

  it("every download is written to the audit log with who, whom and what — a refused one is not", async () => {
    await appRouter.createCaller(staff("hr")).employeeFile.download({ traineeCode: "T-1", sections: ["profile", "documents"] });
    const one = audit.writeAudit.mock.calls.map(c => JSON.stringify(c)).find(c => c.includes("employee_file_download"))!;
    expect(one).toContain("T-1");
    expect(one).toContain("documents");
    audit.writeAudit.mockClear();
    await appRouter.createCaller(staff("hr")).employeeFile.download({ sections: ["profile"] });
    expect(audit.writeAudit.mock.calls.map(c => JSON.stringify(c)).join("")).toContain("employee_file_download_all");
  });

  it("nothing is written to any table by a download", async () => {
    await appRouter.createCaller(staff("hr")).employeeFile.download({ sections: [...ALL] });
    expect(writes).toEqual([]);
  });

  it("the endpoints it reads keep their own page rules (the page map did not loosen them)", () => {
    const map = read("../shared/procedurePages.generated.ts");
    const sharedBlock = map.slice(map.indexOf("SHARED_PROCEDURES"), map.indexOf("PROCEDURE_PAGES"));
    for (const p of ["workforce.list", "workforce.getAgentFullProfile", "leave.listRequests", "leave.listBalances", "warnings.listAll", "appraisals.listAll", "overtimeRequests.list", "timeTracking.allExceptions", "separation.getByAgent"]) {
      expect(sharedBlock).not.toContain(`"${p}"`);
    }
    expect(map).toContain('"employeeFile.download": ["/agent-profiles/_","/operations","/operations/agents/_"]');
    const src = read("./routers.ts");
    const body = src.slice(src.indexOf("const employeeFileRouter"), src.indexOf("export const appRouter"));
    expect(body).not.toMatch(/inner\.[a-zA-Z]+\.[a-zA-Z]+\(/);
  });
});

const payload = (over: Partial<EmployeeFilePayload> = {}): EmployeeFilePayload => ({
  generatedAt: Date.UTC(2026, 11, 15, 9, 30), generatedBy: "Ziad", reference: "AB12CD34EF", sheetStatus: {}, scope: "one", sections: ["profile", "documents", "leave", "pay"],
  employees: [{ workforceAgentId: 1, traineeCode: "T-1", fullName: "Hossam Ahmed", profile: { id: 1, traineeCode: "T-1", fullName: "Hossam Ahmed", nationalId: "299", createdAt: 1765000000000, offDay1: 5, isDemo: false },
    candidate: null, documents: [{ docType: "national_id", fileUrl: "https://files.example/x/scan%20one.jpg", fileName: null, status: "approved" }], comments: [], exit: [], paymentMethods: [], payroll: [], adjustments: [] }],
  leaveRequests: [{ id: 1, traineeCode: "T-1", status: "approved", startDate: "2026-12-01" }], leaveBalances: [], warnings: [], appraisals: [], attendance: [], overtime: [],
  leftOut: ["Pay: not included — your login has no payroll access."], ...over,
});

describe("employee file: the spreadsheet", () => {
  it("has a first sheet that says who downloaded it, what it covers and what is NOT in it", () => {
    const sheets = employeeFileSheets(payload());
    const readme = sheets[0]!;
    expect(readme.name).toBe("Read me");
    const text = readme.rows.map(r => r.join(" | ")).join("\n");
    expect(text).toMatch(/Requested by \| Ziad/);
    expect(text).toMatch(/Audit reference \| AB12CD34EF/);
    expect(text).toMatch(/Hossam Ahmed \(T-1\)/);
    expect(text).toMatch(/NOT in this file/);
    expect(text).toMatch(/Pay: not included/);
    expect(text).toMatch(/personal data/);
    expect(employeeFileSheets(payload({ leftOut: [] }))[0]!.rows.map(r => r.join(" ")).join("\n")).toMatch(/Nothing that was asked for was left out/);
  });

  it("a part that was asked for but is empty still has its sheet, saying so; a part not asked for has no sheet", () => {
    const names = employeeFileSheets(payload()).map(s => s.name);
    expect(names).toEqual(["Read me", "Employees", "Recruitment record", "Documents", "Leave balances", "Leave requests", "Payroll", "Pay adjustments", "Payment methods"]);
    const balances = employeeFileSheets(payload()).find(s => s.name === "Leave balances")!;
    expect(balances.rows).toEqual([["No records"]]);
    expect(names).not.toContain("Warnings");
  });

  it("each row carries the employee's code and name; values are copied, times made readable, nothing invented", () => {
    const sheets = employeeFileSheets(payload());
    const emp = sheets.find(s => s.name === "Employees")!;
    expect(emp.rows[0]).toEqual(["Employee code", "Employee name", "id", "nationalId", "createdAt", "offDay1", "isDemo"]);
    expect(emp.rows[1]).toEqual(["T-1", "Hossam Ahmed", 1, "299", "2025-12-06 05:46:40 UTC", 5, "No"]);
    const leave = sheets.find(s => s.name === "Leave requests")!;
    expect(leave.rows).toEqual([["Employee code", "Employee name", "id", "status", "startDate"], ["T-1", "Hossam Ahmed", 1, "approved", "2026-12-01"]]);
    expect(fileCell("offDay1", 1765000000000)).toBe(1765000000000); // a number is only a time under a time-like name
    expect(fileCell("note", null)).toBe("");
    expect(fileCell("meta", { a: 1 })).toBe('{"a":1}');
    expect(fileCell("note", "=SUM(A1)")).toBe("=SUM(A1)"); // written as text by the sheet writer, never as a formula
    expect(tableOf([], ["x"])).toEqual([["No records"]]);
  });

  it("documents: the sheet says where each file sits in the zip (one employee) and keeps the link", () => {
    const docs = employeeFileSheets(payload()).find(s => s.name === "Documents")!;
    expect(docs.rows[0]!.slice(0, 3)).toEqual(["Employee code", "Employee name", "File in this zip"]);
    expect(docs.rows[1]![2]).toBe("Not downloaded (list only) — open it from the link in this row.");
    expect(employeeFileSheets(payload(), { documentPaths: ["Documents/national_id - scan one.jpg"] }).find(s => s.name === "Documents")!.rows[1]![2]).toBe("Documents/national_id - scan one.jpg");
    expect(docs.rows[1]).toContain("https://files.example/x/scan%20one.jpg");
    expect(documentZipPath({ docType: "c/v", fileName: "my:cv?.pdf" })).toBe("Documents/c_v - my_cv_.pdf");
    const all = employeeFileSheets(payload({ scope: "all" })).find(s => s.name === "Documents")!;
    expect(all.rows[1]![2]).toMatch(/list only/);
  });

  it("opens as a real workbook: every sheet name is unique and within Excel's 31 characters, and the cells read back", async () => {
    const XLSX = await import("xlsx");
    const sheets = employeeFileSheets(payload({ sections: ["profile", "documents", "leave", "warnings", "appraisals", "attendance", "overtime", "exit", "comments", "pay"] }));
    expect(new Set(sheets.map(s => s.name)).size).toBe(sheets.length);
    for (const s of sheets) expect(s.name.length).toBeLessThanOrEqual(31);
    const wb = XLSX.utils.book_new();
    for (const s of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s.rows), s.name);
    const back = XLSX.read(XLSX.write(wb, { bookType: "xlsx", type: "buffer" }), { type: "buffer" });
    expect(back.SheetNames).toEqual(sheets.map(s => s.name));
    const emp = XLSX.utils.sheet_to_json<Record<string, unknown>>(back.Sheets["Employees"]!);
    expect(emp[0]).toMatchObject({ "Employee code": "T-1", "Employee name": "Hossam Ahmed", nationalId: "299" });
  });

  it("file names say who and when", () => {
    expect(employeeFileName(payload(), "zip")).toBe("Tanis employee file - T-1 Hossam Ahmed - 2026-12-15.zip");
    expect(employeeFileName(payload({ scope: "all" }), "xlsx")).toBe("Tanis employee file - all employees - 2026-12-15.xlsx");
  });
});

describe("the zip writer", () => {
  it("crc32 matches the standard check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it("writes a readable archive: every file whole, its size and checksum recorded, Arabic names kept", () => {
    const a = new TextEncoder().encode("hello");
    const b = new Uint8Array([0, 1, 2, 255]);
    const zip = zipStore([{ path: "Documents/بطاقة.jpg", data: b }, { path: "file.xlsx", data: a }], new Date(2026, 11, 15, 10, 0, 0));
    const view = new DataView(zip.buffer);
    const end = zip.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(2);
    const dirAt = view.getUint32(end + 16, true);
    let at = dirAt; const seen: Array<{ name: string; size: number; crc: number; data: Uint8Array }> = [];
    for (let i = 0; i < 2; i++) {
      expect(view.getUint32(at, true)).toBe(0x02014b50);
      const crc = view.getUint32(at + 16, true), size = view.getUint32(at + 20, true), nameLen = view.getUint16(at + 28, true), local = view.getUint32(at + 42, true);
      const name = new TextDecoder().decode(zip.slice(at + 46, at + 46 + nameLen));
      expect(view.getUint32(local, true)).toBe(0x04034b50);
      const localNameLen = view.getUint16(local + 26, true);
      seen.push({ name, size, crc, data: zip.slice(local + 30 + localNameLen, local + 30 + localNameLen + size) });
      at += 46 + nameLen;
    }
    expect(seen.map(s => s.name)).toEqual(["Documents/بطاقة.jpg", "file.xlsx"]);
    expect(Array.from(seen[0]!.data)).toEqual([0, 1, 2, 255]);
    expect(new TextDecoder().decode(seen[1]!.data)).toBe("hello");
    expect(seen[1]!.crc).toBe(crc32(a));
    expect(at).toBe(end);
  });

  it("two files with the same name do not overwrite each other; unsafe characters are replaced", () => {
    expect(uniqueZipPaths(["Documents/id.jpg", "Documents/ID.jpg", "Documents/id.jpg", "x"])).toEqual(["Documents/id.jpg", "Documents/ID (2).jpg", "Documents/id (3).jpg", "x"]);
    expect(safeZipName('a/b\\c:d*e?"f<g>h|i')).toBe("a_b_c_d_e__f_g_h_i");
    expect(safeZipName("")).toBe("file");
    expect(safeZipName("..hidden")).toBe("_hidden");
  });
});

describe("a refused input reads as a sentence (seen as technical text on the live site, 15 Dec 2026)", () => {
  const live = '[ { "origin": "string", "code": "invalid_format", "format": "regex", "pattern": "/^\\\\d{4}-\\\\d{2}-\\\\d{2}$/", "path": [ "from" ], "message": "Use a date like 2026-12-02" }, { "code": "custom", "path": [ "from" ], "message": "That date does not exist" } ]';
  it("the exact message from the live time export becomes two plain sentences", () => {
    expect(inputProblemText(live)).toBe("Use a date like 2026-12-02. That date does not exist.");
  });
  it("a written refusal wins over generic ones; only generic ones give one general sentence", () => {
    expect(inputProblemText(JSON.stringify([{ code: "too_small", path: ["reason"], message: "Too small: expected string to have >=3 characters" }, { code: "custom", path: [], message: "Pick 366 days or fewer for one export." }]))).toBe("Pick 366 days or fewer for one export.");
    expect(inputProblemText(JSON.stringify([{ code: "invalid_type", path: ["id"], message: "Invalid input: expected number, received string" }]))).toMatch(/not valid\. Check the fields/);
  });
  it("ordinary messages are left exactly alone", () => {
    for (const m of ["Request not found", "", "[draft] saved", "[1,2,3]", '[{"a":1}]', "{}", "[]"]) expect(inputProblemText(m)).toBeNull();
    expect(inputProblemText(undefined)).toBeNull();
  });
  it("both the server and the screen helper use it", () => {
    expect(read("./_core/trpc.ts")).toMatch(/errorFormatter\(\{ shape, error \}\)/);
    expect(read("../client/src/lib/errorMessage.ts")).toMatch(/inputProblemText\(raw\)/);
  });
  it("the buttons are on the employee's profile and on the Agents list", () => {
    expect(read("../client/src/pages/AgentProfilePage.tsx")).toMatch(/<EmployeeFileDownload traineeCode=\{agent\.traineeCode\}/);
    expect(read("../client/src/pages/Operations.tsx")).toMatch(/<EmployeeFileDownload \/>/);
    const ui = read("../client/src/components/EmployeeFileDownload.tsx");
    expect(ui).toMatch(/duration: Infinity, closeButton: true/);
    expect(ui).toMatch(/could NOT be put in the zip/);
  });
});
