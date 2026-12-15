/**
 * Batch 71 (owner decisions 15 Dec 2026): turns what `employeeFile.download` returns into spreadsheet sheets.
 * Pure — no browser, no database — so the exact content of a file is testable.
 * Rules: a part that was asked for but is empty still gets its sheet, saying "No records"; a part the login may not
 * see is named on the first sheet; nothing is guessed or filled in.
 */
import { safeZipName, uniqueZipPaths } from "./zipStore";

export const EMPLOYEE_FILE_SECTIONS = ["profile", "documents", "leave", "warnings", "appraisals", "attendance", "overtime", "exit", "comments", "pay"] as const;
export type EmployeeFileSection = typeof EMPLOYEE_FILE_SECTIONS[number];
export const EMPLOYEE_FILE_SECTION_LABELS: Record<EmployeeFileSection, string> = {
  profile: "Personal details (incl. national ID where your login may see it)",
  documents: "Documents",
  leave: "Leave balances and requests",
  warnings: "Warnings",
  appraisals: "Appraisals",
  attendance: "Late arrivals / early departures",
  overtime: "Overtime requests",
  exit: "Resignation / termination records",
  comments: "Comments on the profile",
  pay: "Salary, payslips and payment method (only if your login may see pay)",
};

type Row = Record<string, unknown>;
/** One key per sheet of the workbook (the Read me sheet aside). */
export type EmployeeFileSheetKey = "employees" | "recruitment" | "documents" | "leaveBalances" | "leaveRequests" | "warnings" | "appraisals" | "attendance" | "overtime" | "exit" | "comments" | "payroll" | "adjustments" | "paymentMethods";
/**
 * Batch 72 (CTO review 15 Dec 2026): what a sheet's emptiness means. No status = complete, so empty is "no records".
 * withheld = the login may not see it; incomplete = it could not be read (rows are MISSING); partial = some people's
 * rows or some fields are left out on purpose.
 */
export type EmployeeFileSheetStatus = "withheld" | "incomplete" | "partial";
export type EmployeeFilePerson = {
  /** The employee's permanent Hub id — carried whether or not the personal-details part was ticked. */
  workforceAgentId: number;
  traineeCode: string; fullName: string;
  profile: Row | null; candidate: Row | null;
  documents: Row[]; comments: Row[]; exit: Row[];
  paymentMethods: Row[]; payroll: Row[]; adjustments: Row[];
};
export type EmployeeFilePayload = {
  generatedAt: number; generatedBy: string; scope: "one" | "all"; sections: EmployeeFileSection[];
  /** Ties this file to its row in the audit log. */
  reference: string;
  sheetStatus: Partial<Record<EmployeeFileSheetKey, EmployeeFileSheetStatus>>;
  employees: EmployeeFilePerson[];
  leaveRequests: Row[]; leaveBalances: Row[]; warnings: Row[]; appraisals: Row[]; attendance: Row[]; overtime: Row[];
  leftOut: string[];
};
export type Cell = string | number | boolean;
export type Sheet = { name: string; rows: Cell[][] };

const TIME_KEY = /(At|Date|On|Until|Since)$/;
/** One value as a spreadsheet cell. Times stored as milliseconds become readable UTC text; nothing else is changed. */
export function fileCell(key: string, value: unknown): Cell {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString().replace("T", " ").slice(0, 19) + " UTC" : "";
  if (typeof value === "number") {
    if (TIME_KEY.test(key) && Number.isInteger(value) && value > 946684800000 && value < 4102444800000) return new Date(value).toISOString().replace("T", " ").slice(0, 19) + " UTC";
    return Number.isFinite(value) ? value : "";
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "object") { try { return JSON.stringify(value).slice(0, 32000); } catch { return ""; } }
  return String(value).slice(0, 32000); // Excel's limit for one cell
}

/** A table: the given lead columns, then every other field any row carries, in first-seen order. */
export function tableOf(rows: Array<{ lead: Cell[]; row: Row }>, leadHeaders: string[], skip: string[] = []): Cell[][] {
  if (rows.length === 0) return [["No records"]];
  const keys: string[] = [];
  for (const r of rows) for (const k of Object.keys(r.row)) if (!skip.includes(k) && !keys.includes(k)) keys.push(k);
  return [[...leadHeaders, ...keys], ...rows.map(r => [...r.lead, ...keys.map(k => fileCell(k, r.row[k]))])];
}

const STATUS_LINE: Record<EmployeeFileSheetStatus, string> = {
  withheld: "NOT INCLUDED — your login may not see this part in the Hub. This is not the same as having no records. See the Read me sheet.",
  incomplete: "INCOMPLETE — this part could not be read fully. Rows are MISSING from this sheet; do not rely on it. See the Read me sheet.",
  partial: "PARTLY LEFT OUT — some people's rows or some private fields are left out on purpose. See the Read me sheet.",
};
/** A sheet's rows with its status said on the sheet itself, so the warning travels with the file. */
export function withStatus(rows: Cell[][], status: EmployeeFileSheetStatus | undefined): Cell[][] {
  if (!status) return rows;
  const empty = rows.length === 1 && rows[0]!.length === 1 && rows[0]![0] === "No records";
  if (empty && status !== "partial") return [[STATUS_LINE[status]]];
  return [[STATUS_LINE[status]], [""], ...rows];
}

/** Where a document would sit inside the zip: "Documents/<type> - <name>". Use allocateDocumentPaths for a whole list. */
export function documentZipPath(doc: Row): string {
  const type = safeZipName(String(doc.docType ?? "document"));
  const fromUrl = (() => { try { return decodeURIComponent(new URL(String(doc.fileUrl ?? "")).pathname.split("/").pop() ?? ""); } catch { return ""; } })();
  const name = safeZipName(String(doc.fileName ?? "") || fromUrl || "file");
  return `Documents/${type} - ${name}`;
}

/**
 * Batch 72 (CTO review 15 Dec 2026): the FINAL path of every document, decided once. The zip and the Documents sheet
 * both use this list, so two scans with the same name get "… (2)" in both places and a listed path always exists.
 */
export function allocateDocumentPaths(docs: Row[]): string[] {
  return uniqueZipPaths(docs.map(documentZipPath));
}

export const DOC_NOT_FETCHED = "NOT IN THE ZIP — the file could not be fetched. Open it from the link in this row.";
export const DOC_LIST_ONLY = "Not downloaded (list only) — open it from the link in this row.";

export type EmployeeFileSheetOptions = {
  /**
   * One-employee download with files: for each of that employee's documents, in order, the path it was written to in
   * the zip — or null when the file could not be fetched. Leave out when no files were fetched (list only).
   */
  documentPaths?: Array<string | null>;
  /** Things found while building the download (a document that could not be fetched…) — written on the Read me sheet. */
  notes?: string[];
};

export function employeeFileSheets(file: EmployeeFilePayload, options: EmployeeFileSheetOptions = {}): Sheet[] {
  const want = new Set(file.sections);
  const status = file.sheetStatus ?? {};
  const nameOf = new Map(file.employees.map(e => [e.traineeCode, e.fullName]));
  const byId = new Map(file.employees.map(e => [e.workforceAgentId, e]));
  const LEAD = ["Employee code", "Employee name"];
  const byCode = (rows: Row[]) => rows.map(row => ({ lead: [String(row.traineeCode ?? ""), nameOf.get(String(row.traineeCode ?? "")) ?? ""] as Cell[], row }));
  const perPerson = (pick: (e: EmployeeFilePerson) => Row[]) => file.employees.flatMap(e => pick(e).map(row => ({ lead: [e.traineeCode, e.fullName] as Cell[], row })));
  const notes = [...file.leftOut, ...(options.notes ?? [])].filter((n, i, all) => all.indexOf(n) === i);

  const sheets: Sheet[] = [];
  const add = (key: EmployeeFileSheetKey, name: string, rows: Cell[][]) => { sheets.push({ name, rows: withStatus(rows, status[key]) }); };
  sheets.push({
    name: "Read me",
    rows: [
      ["Tanis Hub — employee file"],
      ["Requested", fileCell("generatedAt", file.generatedAt)],
      ["Requested by", file.generatedBy],
      ["Audit reference", file.reference],
      ["Covers", file.scope === "one" ? `${file.employees[0]?.fullName ?? ""} (${file.employees[0]?.traineeCode ?? ""})` : `${file.employees.length} employees`],
      ["Parts asked for", file.sections.map(s => EMPLOYEE_FILE_SECTION_LABELS[s]).join("; ")],
      [""],
      ["This file holds personal data. Keep it private, do not forward it, and delete it when you no longer need it."],
      ["The Hub's audit log records that this data was handed to the login above (find it by the audit reference). The Hub cannot know whether the file was then saved, opened or passed on."],
      [""],
      [notes.length ? "NOT in this file, or not complete:" : "Nothing that was asked for was left out."],
      ...notes.map(t => ["", t] as Cell[]),
      [""],
      ["An empty sheet that says \"No records\" means the Hub holds none. A sheet that is not included or not complete says so in its first row."],
      ["Times are shown in UTC. Field names are the Hub's own."],
    ],
  });
  if (want.has("profile")) {
    add("employees", "Employees", tableOf(file.employees.filter(e => e.profile).map(e => ({ lead: [e.traineeCode, e.fullName], row: e.profile! })), LEAD, ["traineeCode", "fullName"]));
    add("recruitment", "Recruitment record", tableOf(file.employees.filter(e => e.candidate).map(e => ({ lead: [e.traineeCode, e.fullName], row: e.candidate! })), LEAD));
  }
  if (want.has("documents")) {
    const fetched = file.scope === "one" ? options.documentPaths : undefined;
    let n = 0;
    add("documents", "Documents", tableOf(perPerson(e => e.documents).map(r => {
      const place = fetched ? (fetched[n] ?? DOC_NOT_FETCHED) : DOC_LIST_ONLY;
      n++;
      return { lead: [...r.lead, place], row: r.row };
    }), [...LEAD, "File in this zip"], ["traineeCode"]));
  }
  if (want.has("leave")) {
    add("leaveBalances", "Leave balances", tableOf(byCode(file.leaveBalances), LEAD, ["traineeCode"]));
    add("leaveRequests", "Leave requests", tableOf(byCode(file.leaveRequests), LEAD, ["traineeCode"]));
  }
  if (want.has("warnings")) add("warnings", "Warnings", tableOf(byCode(file.warnings), LEAD, ["traineeCode", "agentName"]));
  if (want.has("appraisals")) {
    // The employee's code comes from the file's own list of people, by permanent id — never from the personal-details part.
    add("appraisals", "Appraisals", tableOf(file.appraisals.map(row => { const e = byId.get(row.workforceAgentId as number); return { lead: [e?.traineeCode ?? "", e?.fullName ?? String(row.employeeName ?? "")] as Cell[], row }; }), LEAD, ["employeeName", "employeeOpenId", "writtenByOpenId"]));
  }
  if (want.has("attendance")) add("attendance", "Attendance", tableOf(byCode(file.attendance), LEAD, ["traineeCode"]));
  if (want.has("overtime")) add("overtime", "Overtime", tableOf(byCode(file.overtime), LEAD, ["traineeCode", "fullName", "decidedByOpenId"]));
  if (want.has("exit")) add("exit", "Exit records", tableOf(perPerson(e => e.exit), LEAD, ["agentCode"]));
  if (want.has("comments")) add("comments", "Comments", tableOf(perPerson(e => e.comments), LEAD, ["traineeCode"]));
  if (want.has("pay")) {
    add("payroll", "Payroll", tableOf(perPerson(e => e.payroll), LEAD));
    add("adjustments", "Pay adjustments", tableOf(perPerson(e => e.adjustments), LEAD));
    add("paymentMethods", "Payment methods", tableOf(perPerson(e => e.paymentMethods), LEAD, ["traineeCode"]));
  }
  return sheets;
}

export function employeeFileName(file: EmployeeFilePayload, ext: "xlsx" | "zip"): string {
  const day = new Date(file.generatedAt).toISOString().slice(0, 10);
  const who = file.scope === "one" ? safeZipName(`${file.employees[0]?.traineeCode ?? "employee"} ${file.employees[0]?.fullName ?? ""}`.trim()) : "all employees";
  return `Tanis employee file - ${who} - ${day}.${ext}`;
}
