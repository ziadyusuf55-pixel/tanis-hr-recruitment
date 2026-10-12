/**
 * Pure policy rules shared by the server and its tests (Batch 6).
 * Nothing here touches the database or the network.
 */

// ─── Request size classes (audit item 9) ─────────────────────────────────────
export const SMALL_BODY_BYTES = 512 * 1024;          // 512 KB
export const UPLOAD_BODY_BYTES = 50 * 1024 * 1024;   // 50 MB

/** tRPC procedures that legitimately carry a file or a large import. EXACT names — never prefixes. */
export const TRPC_UPLOAD_PROCEDURES: ReadonlySet<string> = new Set([
  "candidates.uploadCv",
  "candidates.bulkImport",
  "requests.uploadAttachment",
  "documents.uploadFile",
  "documents.uploadForAgent",
  "workforce.setMyAvatar",
  "payrollV2.uploadPayrollV2",
  "agent.uploadPayroll",
  "commission.upload",
  "commission.uploadLeaderboard",
  "coaching.upload",
  "cycleTracker.uploadStats",
  "cycleTracker.uploadDeductions",
  "cycleTracker.uploadOT",
  "cycleTracker.uploadClientLogouts",
  "violations.bulkInsert",
  "performanceV2.bulkUpsert",
  "hubspot.importContacts",
  "academy.addModule",
]);

/** Procedure names in a tRPC URL path ("/api/trpc/a.b,c.d" → ["a.b","c.d"]). */
export function trpcProceduresFromPath(path: string): string[] {
  if (!path.startsWith("/api/trpc/")) return [];
  return path.slice("/api/trpc/".length).split("?")[0]!.split(",").map(p => decodeURIComponent(p).trim()).filter(Boolean);
}

/**
 * The ONE body-size rule, used by BOTH the early Content-Length check and the JSON parser.
 * A batched tRPC call gets the upload limit only if EVERY procedure in it is an upload
 * procedure — otherwise a small procedure could smuggle a 50 MB body by batching.
 */
export function bodyLimitFor(path: string): number {
  if (path === "/api/upload-doc" || path.startsWith("/api/upload/")) return UPLOAD_BODY_BYTES;
  const procs = trpcProceduresFromPath(path);
  if (procs.length && procs.every(p => TRPC_UPLOAD_PROCEDURES.has(p))) return UPLOAD_BODY_BYTES;
  return SMALL_BODY_BYTES;
}

// ─── Multipart document upload (audit item 10) ───────────────────────────────
export const DOC_UPLOAD_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Whole multipart request: one 5 MB file plus a little room for boundaries and a few small fields. */
export const DOC_UPLOAD_MAX_REQUEST_BYTES = DOC_UPLOAD_MAX_FILE_BYTES + 64 * 1024;

// ─── Slack approvals (audit item 4) ──────────────────────────────────────────
/** Parse SLACK_APPROVER_USER_IDS. Only well-formed Slack user IDs count. */
export function parseSlackApprovers(raw: string | undefined | null): string[] {
  return String(raw ?? "").split(",").map(x => x.trim()).filter(x => /^[UW][A-Z0-9]{2,}$/.test(x));
}
/** Fail closed: with no approvers configured, NOBODY may decide by reaction. */
export function isSlackApprover(raw: string | undefined | null, reactor: string | undefined | null): boolean {
  const list = parseSlackApprovers(raw);
  return !!reactor && list.length > 0 && list.includes(reactor);
}

// ─── Employee status transitions (audit item 1) ──────────────────────────────
export const TERMINAL_STATUSES = ["resigned", "terminated", "blacklisted"] as const;
export const isTerminalStatus = (s: string | null | undefined) => !!s && (TERMINAL_STATUSES as readonly string[]).includes(s);

/**
 * May a plain profile edit (workforce.update) apply this status/isActive change?
 * Returns an error message, or null when allowed.
 *  - setting a terminal status needs the Separation flow;
 *  - leaving a terminal status (or setting isActive=true on a leaver) needs the Rehire flow.
 */
export function profileStatusChangeError(current: string | null | undefined, next: { agentStatus?: string; isActive?: boolean }): string | null {
  if (next.agentStatus && isTerminalStatus(next.agentStatus) && next.agentStatus !== current) {
    return "Use the Separation flow (resign/terminate) to set this status — a plain edit skips settlement and exit steps.";
  }
  if (isTerminalStatus(current)) {
    if (next.agentStatus && next.agentStatus !== current) return "This employee has left. Use Rehire to bring them back — a plain edit cannot reactivate a leaver.";
    if (next.isActive === true) return "This employee has left. Use Rehire to bring them back — a plain edit cannot reactivate a leaver.";
  }
  return null;
}

// ─── Contract dates (audit item 3) ───────────────────────────────────────────
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isValidDateKey(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const ms = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s;
}
/** Start ≤ probation end ≤ end (each only when present). Returns an error message or null. */
export function contractDatesError(d: { start?: string | null; end?: string | null; probationEnd?: string | null }): string | null {
  for (const [label, v] of [["Contract start", d.start], ["Contract end", d.end], ["Probation end", d.probationEnd]] as const) {
    if (v && !isValidDateKey(v)) return `${label} must be a real date in YYYY-MM-DD format`;
  }
  if (d.start && d.end && d.end < d.start) return "Contract end is before contract start";
  if (d.start && d.probationEnd && d.probationEnd < d.start) return "Probation end is before contract start";
  if (d.end && d.probationEnd && d.probationEnd > d.end) return "Probation end is after contract end";
  return null;
}

// ─── Forced password change (audit item 8) ───────────────────────────────────
/** The only agent procedures that work while mustChangePassword is set. */
export const PASSWORD_CHANGE_ALLOWED: ReadonlySet<string> = new Set([
  "agent.me", "agent.logout", "agent.changePassword",
]);
export const allowedDuringForcedPasswordChange = (path: string) => PASSWORD_CHANGE_ALLOWED.has(path);

// ─── Schedule swaps (audit item 12) ──────────────────────────────────────────
/** Monday (YYYY-MM-DD) of the week containing dateKey. */
export function mondayOf(dateKey: string): string {
  const d = new Date(`${dateKey}T00:00:00Z`);
  const dow = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() + (dow === 0 ? -6 : 1 - dow));
  return d.toISOString().slice(0, 10);
}
export type OffDays = { offDay1: number | null; offDay2: number | null };
/** Off days that apply on dateKey: the week's override if one exists, else the permanent ones. */
export function effectiveOffDays(permanent: OffDays, dateKey: string, overridesByWeek: Map<string, OffDays> | undefined): OffDays {
  return overridesByWeek?.get(mondayOf(dateKey)) ?? permanent;
}
export function isOffOn(permanent: OffDays, dateKey: string, overridesByWeek?: Map<string, OffDays>): boolean {
  const o = effectiveOffDays(permanent, dateKey, overridesByWeek);
  const dow = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
  return dow === o.offDay1 || dow === o.offDay2;
}

// ─── Payroll import (audit item 6) ───────────────────────────────────────────
export { PAYROLL_REQUIRED_COLUMNS, normHeader, missingPayrollColumns, findDuplicatePayrollRows } from "../../shared/payrollImport";
