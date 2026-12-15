/**
 * Batch 71 (owner decisions 15 Dec 2026): turns what `employeeFile.download` returns into spreadsheet sheets.
 * Pure — no browser, no database — so the exact content of a file is testable.
 * Rules: a part that was asked for but is empty still gets its sheet, saying "No records"; a part the login may not
 * see is named on the first sheet; nothing is guessed or filled in.
 */
import { safeZipName } from "./zipStore";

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
export type EmployeeFilePerson = {
  traineeCode: string; fullName: string;
  profile: Row | null; candidate: Row | null;
  documents: Row[]; comments: Row[]; exit: Row[];
  paymentMethods: Row[]; payroll: Row[]; adjustments: Row[];
};
export type EmployeeFilePayload = {
  generatedAt: number; generatedBy: string; scope: "one" | "all"; sections: EmployeeFileSection[];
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

/** Where each document sits inside the zip (single-employee download): "Documents/<type> - <name>". */
export function documentZipPath(doc: Row): string {
  const type = safeZipName(String(doc.docType ?? "document"));
  const fromUrl = (() => { try { return decodeURIComponent(new URL(String(doc.fileUrl ?? "")).pathname.split("/").pop() ?? ""); } catch { return ""; } })();
  const name = safeZipName(String(doc.fileName ?? "") || fromUrl || "file");
  return `Documents/${type} - ${name}`;
}

export function employeeFileSheets(file: EmployeeFilePayload): Sheet[] {
  const want = new Set(file.sections);
  const nameOf = new Map(file.employees.map(e => [e.traineeCode, e.fullName]));
  const idName = new Map(file.employees.filter(e => typeof e.profile?.id === "number").map(e => [e.profile!.id as number, e]));
  const LEAD = ["Employee code", "Employee name"];
  const byCode = (rows: Row[]) => rows.map(row => ({ lead: [String(row.traineeCode ?? ""), nameOf.get(String(row.traineeCode ?? "")) ?? ""] as Cell[], row }));
  const perPerson = (pick: (e: EmployeeFilePerson) => Row[]) => file.employees.flatMap(e => pick(e).map(row => ({ lead: [e.traineeCode, e.fullName] as Cell[], row })));

  const sheets: Sheet[] = [];
  sheets.push({
    name: "Read me",
    rows: [
      ["Tanis Hub — employee file"],
      ["Downloaded", fileCell("generatedAt", file.generatedAt)],
      ["Downloaded by", file.generatedBy],
      ["Covers", file.scope === "one" ? `${file.employees[0]?.fullName ?? ""} (${file.employees[0]?.traineeCode ?? ""})` : `${file.employees.length} employees`],
      ["Parts asked for", file.sections.map(s => EMPLOYEE_FILE_SECTION_LABELS[s]).join("; ")],
      [""],
      ["This file holds personal data. Keep it private, do not forward it, and delete it when you no longer need it. The download is recorded in the Hub's audit log."],
      [""],
      [file.leftOut.length ? "NOT in this file:" : "Nothing that was asked for was left out."],
      ...file.leftOut.map(t => ["", t] as Cell[]),
      [""],
      ["Times are shown in UTC. Field names are the Hub's own."],
    ],
  });
  if (want.has("profile")) {
    sheets.push({ name: "Employees", rows: tableOf(file.employees.filter(e => e.profile).map(e => ({ lead: [e.traineeCode, e.fullName], row: e.profile! })), LEAD, ["traineeCode", "fullName"]) });
    sheets.push({ name: "Recruitment record", rows: tableOf(file.employees.filter(e => e.candidate).map(e => ({ lead: [e.traineeCode, e.fullName], row: e.candidate! })), LEAD) });
  }
  if (want.has("documents")) {
    sheets.push({ name: "Documents", rows: tableOf(perPerson(e => e.documents).map(r => ({ lead: [...r.lead, file.scope === "one" ? documentZipPath(r.row) : ""], row: r.row })), [...LEAD, "File in this zip"], ["traineeCode"]) });
  }
  if (want.has("leave")) {
    sheets.push({ name: "Leave balances", rows: tableOf(byCode(file.leaveBalances), LEAD, ["traineeCode"]) });
    sheets.push({ name: "Leave requests", rows: tableOf(byCode(file.leaveRequests), LEAD, ["traineeCode"]) });
  }
  if (want.has("warnings")) sheets.push({ name: "Warnings", rows: tableOf(byCode(file.warnings), LEAD, ["traineeCode", "agentName"]) });
  if (want.has("appraisals")) {
    sheets.push({ name: "Appraisals", rows: tableOf(file.appraisals.map(row => { const e = idName.get(row.workforceAgentId as number); return { lead: [e?.traineeCode ?? "", e?.fullName ?? String(row.employeeName ?? "")] as Cell[], row }; }), LEAD, ["employeeName", "employeeOpenId", "writtenByOpenId"]) });
  }
  if (want.has("attendance")) sheets.push({ name: "Attendance", rows: tableOf(byCode(file.attendance), LEAD, ["traineeCode"]) });
  if (want.has("overtime")) sheets.push({ name: "Overtime", rows: tableOf(byCode(file.overtime), LEAD, ["traineeCode", "fullName", "decidedByOpenId"]) });
  if (want.has("exit")) sheets.push({ name: "Exit records", rows: tableOf(perPerson(e => e.exit), LEAD, ["agentCode"]) });
  if (want.has("comments")) sheets.push({ name: "Comments", rows: tableOf(perPerson(e => e.comments), LEAD, ["traineeCode"]) });
  if (want.has("pay")) {
    sheets.push({ name: "Payroll", rows: tableOf(perPerson(e => e.payroll), LEAD) });
    sheets.push({ name: "Pay adjustments", rows: tableOf(perPerson(e => e.adjustments), LEAD) });
    sheets.push({ name: "Payment methods", rows: tableOf(perPerson(e => e.paymentMethods), LEAD, ["traineeCode"]) });
  }
  return sheets;
}

export function employeeFileName(file: EmployeeFilePayload, ext: "xlsx" | "zip"): string {
  const day = new Date(file.generatedAt).toISOString().slice(0, 10);
  const who = file.scope === "one" ? safeZipName(`${file.employees[0]?.traineeCode ?? "employee"} ${file.employees[0]?.fullName ?? ""}`.trim()) : "all employees";
  return `Tanis employee file - ${who} - ${day}.${ext}`;
}
