/**
 * Batch 72 — CTO review of 15 Dec 2026 (Batches 69–71): the employee file is released only when the release is on
 * record; a management employee's bank details go with their pay; a failed pay lookup is said, never read as "no
 * records"; every document path in the sheet exists once in the zip; codes without the personal part; fewer reads;
 * exactly one preferred payment method after every write. No database: the filtering fake from Batch 60.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentDocuments, agentPaymentMethods, appraisals, payrollAdjustments, payrollRecords, workforceAgents } from "../drizzle/schema";
import { uniqueZipPaths, zipStore } from "@shared/zipStore";
import { DOC_LIST_ONLY, DOC_NOT_FETCHED, allocateDocumentPaths, employeeFileSheets, withStatus, type EmployeeFilePayload } from "@shared/employeeFile";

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



const ALL = ["profile", "documents", "leave", "warnings", "appraisals", "attendance", "overtime", "exit", "comments", "pay"] as const;
const person = (id: number, code: string, name: string, extra: Row = {}) => ({ id, traineeCode: code, fullName: name, candidateId: null, crdts: null, nationalId: `2990101${id}`, phone: "0100", agentStatus: "active", employeeType: "agent", teamLeader: "Amr Ahmed", openId: null, ...extra });
const wallet = (id: number, code: string, preferred = true) => ({ id, traineeCode: code, type: "wallet", walletProvider: "vodafone_cash", walletPhone: `0100000000${id}`, isPreferred: preferred });
/** A table whose every read is counted — or fails, like a lost connection in the middle of a lookup. */
function watched(rows: Row[], fail = false) {
  const state = { reads: 0 };
  const list = [...rows] as Row[] & { filter: unknown };
  list.filter = ((fn: (r: Row) => boolean) => { state.reads++; if (fail) throw new Error("connection lost"); return Array.prototype.filter.call(rows, fn); }) as never;
  return { list: list as Row[], state };
}

function seed() {
  tables.set(workforceAgents, [person(1, "T-1", "Hossam Ahmed", { crdts: "114001" }), person(2, "T-2", "Jana Ehab", { crdts: "114002" }), person(3, "MGMT-3", "Ahd Moustafa", { employeeType: "manager", crdts: "900003" })]);
  tables.set(agentPaymentMethods, [wallet(1, "T-1"), wallet(2, "MGMT-3"), { id: 3, traineeCode: "MGMT-3", type: "bank", bankName: "CIB", bankAccountOrPhone: "1000200030004000", bankFullName: "Ahd Moustafa", isPreferred: false }]);
  tables.set(agentDocuments, [{ id: 1, traineeCode: "T-1", docType: "national_id", fileUrl: "https://files.example/a/scan.jpg", fileName: "scan.jpg", status: "approved" }]);
  tables.set(payrollRecords, []);
  tables.set(payrollAdjustments, []);
}

describe("finding 1 — nothing is released unless the release is on record", () => {
  beforeEach(seed);

  it("the audit row is written once, carries who / whom / what / how many and a reference, and the file carries the same reference", async () => {
    const out = await appRouter.createCaller(staff("hr")).employeeFile.download({ traineeCode: "T-1", sections: ["profile", "documents"] });
    expect(audit.writeAudit).toHaveBeenCalledTimes(1);
    const [actor, action, kind, target, detail] = audit.writeAudit.mock.calls[0]! as [{ role: string }, string, string, string, string];
    expect([actor.role, action, kind, target]).toEqual(["hr", "employee_file_download", "agent", "T-1"]);
    const logged = JSON.parse(detail);
    expect(logged).toMatchObject({ sections: ["profile", "documents"], employees: 1, documents: 1, leftOut: 0, incomplete: 0 });
    expect(logged.reference).toMatch(/^[0-9A-F]{10}$/);
    expect(out.reference).toBe(logged.reference);
  });

  it("an audit log that cannot be written: an error, and NO employee data comes back — one employee and all employees", async () => {
    audit.writeAudit.mockResolvedValue(false);
    try {
      const hr = appRouter.createCaller(staff("hr"));
      for (const input of [{ traineeCode: "T-1", sections: [...ALL] }, { sections: [...ALL] }]) {
        const result = await hr.employeeFile.download(input).then(v => ({ data: v }), e => ({ error: e as { code: string; message: string } }));
        expect("data" in result).toBe(false);
        expect((result as { error: { code: string; message: string } }).error).toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: expect.stringMatching(/could not record this download.*nothing was released/) });
        expect(JSON.stringify(result)).not.toMatch(/Hossam|2990101|scan\.jpg|0100000000/);
      }
      const owner = { user: { id: 1, openId: "o", role: "owner", name: "Owner", email: "o@x.test", permissions: undefined }, agent: null, req: { headers: {} }, res } as never;
      await expect(appRouter.createCaller(owner).employeeFile.download({ sections: [...ALL] })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    } finally { audit.writeAudit.mockResolvedValue(true); }
  });

  it("an audit writer that throws or answers nothing is treated the same as one that fails", async () => {
    audit.writeAudit.mockResolvedValue(undefined as never);
    try {
      await expect(appRouter.createCaller(staff("hr")).employeeFile.download({ traineeCode: "T-1", sections: ["profile"] })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    } finally { audit.writeAudit.mockResolvedValue(true); }
  });

  it("the screen no longer claims the file was saved — it says the data was handed over, with the reference", () => {
    const ui = read("../client/src/components/EmployeeFileDownload.tsx");
    expect(ui).not.toMatch(/The download was recorded/);
    expect(ui).toMatch(/recorded that the data was handed to you \(reference \$\{file\.reference\}\)/);
    expect(ui).toMatch(/hands over nothing if that record cannot be written/);
    const readme = employeeFileSheets(file()).find(s => s.name === "Read me")!.rows.map(r => r.join(" | ")).join("\n");
    expect(readme).toMatch(/Audit reference \| REF1234567/);
    expect(readme).toMatch(/cannot know whether the file was then saved/);
  });
});

describe("finding 2 — a management employee's bank and wallet details go with their pay", () => {
  beforeEach(seed);

  it("a manager's file for a management employee: no payslips AND no bank or wallet details, and the notice says exactly that", async () => {
    const out = await appRouter.createCaller(staff("manager")).employeeFile.download({ traineeCode: "MGMT-3", sections: ["profile", "pay"] });
    expect(out.employees[0]!.payroll).toEqual([]);
    expect(out.employees[0]!.paymentMethods).toEqual([]);
    expect(JSON.stringify(out)).not.toMatch(/1000200030004000|CIB|01000000002/);
    expect(out.leftOut.join("\n")).toMatch(/Pay of management employees \(1 in this file\): not included — their salaries, payslips, bank and wallet details are for HR and the owner only/);
    expect(out.sheetStatus).toMatchObject({ payroll: "withheld", adjustments: "withheld", paymentMethods: "withheld" });
  });

  it("finance is treated the same; HR and the owner, who handle management pay, get the details", async () => {
    const fin = await appRouter.createCaller(staff("finance")).employeeFile.download({ traineeCode: "MGMT-3", sections: ["pay"] });
    expect(fin.employees[0]!.paymentMethods).toEqual([]);
    const hr = await appRouter.createCaller(staff("hr")).employeeFile.download({ traineeCode: "MGMT-3", sections: ["pay"] });
    expect(hr.employees[0]!.paymentMethods.map(m => m.type).sort()).toEqual(["bank", "wallet"]);
    expect(hr.leftOut).toEqual([]);
    expect(hr.sheetStatus).toEqual({});
  });

  it("all employees, as a manager: agents keep their payment method, the management employee's is left out, and the sheets are marked partly left out", async () => {
    const out = await appRouter.createCaller(staff("manager")).employeeFile.download({ sections: ["pay"] });
    const by = Object.fromEntries(out.employees.map(e => [e.traineeCode, e]));
    expect(by["T-1"]!.paymentMethods).toHaveLength(1);
    expect(by["MGMT-3"]!.paymentMethods).toEqual([]);
    expect(out.sheetStatus).toMatchObject({ payroll: "partial", paymentMethods: "partial" });
    const sheet = employeeFileSheets(out as unknown as EmployeeFilePayload).find(s => s.name === "Payment methods")!;
    expect(sheet.rows[0]![0]).toMatch(/^PARTLY LEFT OUT/);
    expect(JSON.stringify(sheet.rows)).not.toMatch(/CIB|1000200030004000/);
  });
});

describe("finding 3 — a pay lookup that failed is said, never shown as an empty history", () => {
  beforeEach(seed);

  it("the profile itself reports it, instead of swallowing the error", async () => {
    tables.set(payrollRecords, watched([], true).list);
    const full = await appRouter.createCaller(staff("hr")).workforce.getAgentFullProfile({ traineeCode: "T-1" });
    expect(full!.payIncomplete).toBe(true);
    tables.set(payrollRecords, []);
    expect((await appRouter.createCaller(staff("hr")).workforce.getAgentFullProfile({ traineeCode: "T-1" }))!.payIncomplete).toBe(false);
    expect(read("./routers.ts")).not.toMatch(/catch \{ \/\* non-fatal \*\/ \}\s+\/\/ Identity documents/);
  });

  it("the file marks Payroll and Pay adjustments INCOMPLETE, names the employee, and the sheet's first row says rows are missing", async () => {
    tables.set(payrollRecords, watched([], true).list);
    const out = await appRouter.createCaller(staff("hr")).employeeFile.download({ traineeCode: "T-1", sections: ["profile", "pay"] });
    expect(out.sheetStatus).toMatchObject({ payroll: "incomplete", adjustments: "incomplete" });
    expect(out.sheetStatus.employees).toBeUndefined();
    expect(out.leftOut.join("\n")).toMatch(/Pay of Hossam Ahmed \(T-1\): a payroll lookup failed.*INCOMPLETE/);
    const sheets = employeeFileSheets(out as unknown as EmployeeFilePayload);
    expect(sheets.find(s => s.name === "Payroll")!.rows).toEqual([[expect.stringMatching(/^INCOMPLETE — this part could not be read fully\. Rows are MISSING/)]]);
    expect(sheets.find(s => s.name === "Employees")!.rows[0]![0]).toBe("Employee code");
    expect(JSON.parse((audit.writeAudit.mock.calls[0]! as string[])[4]!)).toMatchObject({ incomplete: 2 });
  });

  it("three different empties read three different ways: no records, not included, incomplete", () => {
    const none = [["No records"]];
    expect(withStatus(none, undefined)).toEqual([["No records"]]);
    expect(withStatus(none, "withheld")[0]![0]).toMatch(/^NOT INCLUDED — your login may not see this part/);
    expect(withStatus(none, "incomplete")[0]![0]).toMatch(/^INCOMPLETE/);
    const some = [["Employee code", "x"], ["T-1", 1]];
    expect(withStatus(some, undefined)).toBe(some);
    expect(withStatus(some, "incomplete")).toEqual([[expect.stringMatching(/^INCOMPLETE/)], [""], ...some]);
    expect(withStatus(none, "partial")).toEqual([[expect.stringMatching(/^PARTLY LEFT OUT/)], [""], ["No records"]]);
  });

  it("a team lead's file: the parts their role may not see say NOT INCLUDED, not 'No records'", async () => {
    const out = await appRouter.createCaller(staff("team_lead")).employeeFile.download({ traineeCode: "T-1", sections: ["profile", "documents", "pay"] });
    const sheets = employeeFileSheets(out as unknown as EmployeeFilePayload);
    expect(sheets.find(s => s.name === "Documents")!.rows).toEqual([[expect.stringMatching(/^NOT INCLUDED/)]]);
    expect(sheets.find(s => s.name === "Payroll")!.rows).toEqual([[expect.stringMatching(/^NOT INCLUDED/)]]);
    expect(sheets.find(s => s.name === "Employees")!.rows[0]![0]).toMatch(/^PARTLY LEFT OUT/);
  });

  it("a part that failed to load is never downgraded to merely 'not included'", async () => {
    const out = await appRouter.createCaller(staff("team_lead")).employeeFile.download({ traineeCode: "T-1", sections: ["appraisals"] });
    expect(out.sheetStatus.appraisals).toBe("withheld");
    expect(read("./routers.ts")).toMatch(/if \(sheetStatus\[k\] !== "incomplete"\) sheetStatus\[k\] = status;/);
  });
});

const file = (over: Partial<EmployeeFilePayload> = {}): EmployeeFilePayload => ({
  generatedAt: Date.UTC(2026, 11, 15, 9, 30), generatedBy: "Ziad", reference: "REF1234567", sheetStatus: {}, scope: "one", sections: ["documents"],
  employees: [{ workforceAgentId: 1, traineeCode: "T-1", fullName: "Hossam Ahmed", profile: null, candidate: null, comments: [], exit: [], paymentMethods: [], payroll: [], adjustments: [],
    documents: [
      { docType: "national_id", fileUrl: "https://files.example/a/scan.jpg", fileName: "scan.jpg" },
      { docType: "national_id", fileUrl: "https://files.example/b/scan.jpg", fileName: "scan.jpg" },
      { docType: "cv", fileUrl: "https://files.example/c/cv.pdf", fileName: "cv.pdf" },
    ] }],
  leaveRequests: [], leaveBalances: [], warnings: [], appraisals: [], attendance: [], overtime: [], leftOut: [], ...over,
});

describe("finding 4 — every document path in the sheet exists exactly once in the zip", () => {
  it("two scans with the same name get different final paths, decided once and used by both the sheet and the zip", () => {
    const docs = file().employees[0]!.documents;
    const paths = allocateDocumentPaths(docs);
    expect(paths).toEqual(["Documents/national_id - scan.jpg", "Documents/national_id - scan (2).jpg", "Documents/cv - cv.pdf"]);
    expect(uniqueZipPaths(paths)).toEqual(paths); // the zip writer has nothing left to rename
    const sheet = employeeFileSheets(file(), { documentPaths: paths }).find(s => s.name === "Documents")!;
    const listed = sheet.rows.slice(1).map(r => r[2]);
    expect(listed).toEqual(paths);
    const zip = zipStore(paths.map((p, i) => ({ path: p, data: new Uint8Array([i]) })));
    const text = new TextDecoder().decode(zip);
    for (const p of paths) expect(text.split(p).length - 1).toBe(2); // once in the file's own header, once in the directory
  });

  it("a document that could not be fetched is listed as NOT in the zip, and the warning is written into the file", () => {
    const paths = allocateDocumentPaths(file().employees[0]!.documents);
    const note = "1 of 3 document file(s) could NOT be put in the zip (national_id).";
    const sheets = employeeFileSheets(file(), { documentPaths: [paths[0]!, null, paths[2]!], notes: [note] });
    const rows = sheets.find(s => s.name === "Documents")!.rows;
    expect(rows.slice(1).map(r => r[2])).toEqual([paths[0], DOC_NOT_FETCHED, paths[2]]);
    expect(rows[2]).toContain("https://files.example/b/scan.jpg"); // the link is still there
    expect(sheets[0]!.rows.map(r => r.join(" ")).join("\n")).toMatch(/NOT in this file, or not complete:[\s\S]*could NOT be put in the zip/);
  });

  it("list-only (files not asked for, or the all-employees file) says so on every row instead of naming a path", () => {
    expect(employeeFileSheets(file()).find(s => s.name === "Documents")!.rows.slice(1).map(r => r[2])).toEqual([DOC_LIST_ONLY, DOC_LIST_ONLY, DOC_LIST_ONLY]);
    expect(employeeFileSheets(file({ scope: "all" }), { documentPaths: ["x", "y", "z"] }).find(s => s.name === "Documents")!.rows.slice(1).map(r => r[2])).toEqual([DOC_LIST_ONLY, DOC_LIST_ONLY, DOC_LIST_ONLY]);
  });

  it("the screen fetches the documents first and only then writes the spreadsheet from the result", () => {
    const ui = read("../client/src/components/EmployeeFileDownload.tsx");
    const fetchAt = ui.indexOf("await fetch(");
    const bookAt = ui.indexOf("workbookBytes(file, { documentPaths: written, notes })");
    expect(fetchAt).toBeGreaterThan(0);
    expect(bookAt).toBeGreaterThan(fetchAt);
    expect(ui).toMatch(/const paths = allocateDocumentPaths\(docs\);/);
    expect(ui).toMatch(/written\.push\(null\);/);
    expect(ui).not.toMatch(/documentZipPath/);
  });
});

describe("finding 5 — the employee's code does not depend on the personal-details part", () => {
  it("an appraisals-only file for several people carries each one's code and name, and no private profile field", async () => {
    seed();
    tables.set(appraisals, [
      { id: 1, workforceAgentId: 1, title: "Q4", rating: 4, body: "Solid", writtenByOpenId: "hr-1", writtenByName: "HR", createdAt: 1765000000000 },
      { id: 2, workforceAgentId: 2, title: "Q4", rating: 2, body: "Needs work", writtenByOpenId: "hr-1", writtenByName: "HR", createdAt: 1765000000000 },
    ]);
    const out = await appRouter.createCaller(staff("hr")).employeeFile.download({ sections: ["appraisals"] });
    expect(out.employees.map(e => [e.workforceAgentId, e.traineeCode]).sort()).toEqual([[1, "T-1"], [2, "T-2"], [3, "MGMT-3"]]);
    expect(out.employees.every(e => e.profile === null)).toBe(true);
    const sheet = employeeFileSheets(out as unknown as EmployeeFilePayload).find(s => s.name === "Appraisals")!;
    expect(sheet.rows.slice(1).map(r => [r[0], r[1]]).sort()).toEqual([["T-1", "Hossam Ahmed"], ["T-2", "Jana Ehab"]]);
    expect(JSON.stringify(out)).not.toMatch(/2990101|nationalId/);
  });
});

describe("finding 6 — only what was ticked is read", () => {
  beforeEach(seed);

  it("a documents-only file for everyone reads no pay table at all; ticking Pay does", async () => {
    const records = watched([]); const adjustments = watched([]);
    tables.set(payrollRecords, records.list); tables.set(payrollAdjustments, adjustments.list);
    const hr = appRouter.createCaller(staff("hr"));
    await hr.employeeFile.download({ sections: ["documents", "profile", "comments"] });
    expect(records.state.reads).toBe(0);
    expect(adjustments.state.reads).toBe(0);
    await hr.employeeFile.download({ sections: ["pay"] });
    expect(records.state.reads).toBe(3);      // once per employee
    expect(adjustments.state.reads).toBe(3);
  });

  it("parts that need no profile (leave, warnings, overtime…) read no profile, documents or payment table", async () => {
    const docs = watched(tables.get(agentDocuments)!); const methods = watched(tables.get(agentPaymentMethods)!);
    tables.set(agentDocuments, docs.list); tables.set(agentPaymentMethods, methods.list);
    await appRouter.createCaller(staff("hr")).employeeFile.download({ sections: ["leave", "warnings", "overtime", "appraisals"] });
    expect(docs.state.reads).toBe(0);
    expect(methods.state.reads).toBe(0);
  });

  it("the profile screen still gets pay by default; withPay:false skips it", async () => {
    const records = watched([]);
    tables.set(payrollRecords, records.list);
    const hr = appRouter.createCaller(staff("hr")).workforce;
    await hr.getAgentFullProfile({ traineeCode: "T-1", withPay: false });
    expect(records.state.reads).toBe(0);
    await hr.getAgentFullProfile({ traineeCode: "T-1" });
    expect(records.state.reads).toBe(1);
  });

  it("people are read a few at a time, in order", async () => {
    tables.set(workforceAgents, Array.from({ length: 12 }, (_, i) => person(i + 1, `T-${i + 1}`, `Person ${i + 1}`)));
    const out = await appRouter.createCaller(staff("hr")).employeeFile.download({ sections: ["profile"] });
    expect(out.employees).toHaveLength(12);
    expect(read("./routers.ts")).toMatch(/const EMPLOYEE_FILE_BATCH = 5;/);
    expect(read("./routers.ts")).toMatch(/people\.slice\(i, i \+ EMPLOYEE_FILE_BATCH\)\.map\(readPerson\)/);
  });
});

describe("payment methods — exactly one preferred after every write", () => {
  it("two preferred on file: the next save puts it back to one (the oldest preferred), in one statement", async () => {
    tables.set(agentPaymentMethods, [wallet(5, "T-1", true), wallet(6, "T-1", true), wallet(9, "T-2", true)]);
    const { keepOnePreferredPaymentMethod } = await import("./db");
    await keepOnePreferredPaymentMethod("T-1");
    expect(written(agentPaymentMethods, "update")).toHaveLength(1);
    writes.length = 0;
    tables.set(agentPaymentMethods, [wallet(5, "T-1", true), wallet(6, "T-1", false)]);
    await keepOnePreferredPaymentMethod("T-1");
    expect(writes).toEqual([]); // already exactly one — nothing is touched
    tables.set(agentPaymentMethods, [wallet(5, "T-1", false), wallet(6, "T-1", false)]);
    await keepOnePreferredPaymentMethod("T-1");
    expect(written(agentPaymentMethods, "update")).toHaveLength(1); // none preferred → one is chosen
    writes.length = 0;
    tables.set(agentPaymentMethods, []);
    await keepOnePreferredPaymentMethod("T-1");
    expect(writes).toEqual([]);
  });

  it("every save and every delete ends with that check", () => {
    const db = read("./db.ts");
    const upsert = db.slice(db.indexOf("export async function upsertPaymentMethod"), db.indexOf("export async function keepOnePreferredPaymentMethod"));
    // Batch 74: the write and the check are ONE transaction on the person's locked rows.
    expect(upsert).toMatch(/await keepOnePreferredPaymentMethod\(data\.traineeCode, data\.isPreferred === true \? rowId : undefined, tx as unknown as DbExec\);\n  \}\)\);\n\}/);
    expect(upsert).toMatch(/await retryOnLockClash\(\(\) => db\.transaction\(async \(tx\) => \{\n    await tx\.select\(\{ id: agentPaymentMethods\.id \}\)[^\n]*\.for\("update"\);/);
    const del = db.slice(db.indexOf("export async function deletePaymentMethod"), db.indexOf("// ─── Agent Documents"));
    expect(del).toMatch(/await keepOnePreferredPaymentMethod\(code, undefined, tx as unknown as DbExec\)/);
    expect(db).toMatch(/\.for\("update"\)\)\.filter\(m => m\.traineeCode === traineeCode\)/);
  });
});
