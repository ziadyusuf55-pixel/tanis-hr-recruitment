/**
 * Batch 44 (owner decision 25 Nov 2026) — a login with NO payroll access sees no pay anywhere.
 *
 * Until now "can this person see pay?" was decided by ROLE alone (HR, finance, manager…). Unticking the payroll
 * pages only hid the pages: salary figures still came through on other screens (an agent's profile, employee
 * lists), and management salaries were tied to the HR role itself.
 *
 * The rule now: someone with their own page list that contains NONE of the four payroll pages is "pay-blocked".
 * For that login, for the whole request:
 *   - every PAY check answers "no" (canSeePay, canSeeManagementPay) — identity details such as national ID and
 *     address still follow the role, because an HR login without payroll still needs them;
 *   - every call in the payroll groups is refused, whatever page it is tied to — except reading their OWN payslip.
 *
 * The owner and anyone on full access are never pay-blocked. Nothing changes for a login that holds at least one
 * payroll page.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { TRPCError } from "@trpc/server";
import { SELF_SERVICE_PROCEDURES } from "./modulePermissions";

export const MONEY_PAGES = ["/payroll", "/commission", "/payment-preferences", "/advances"] as const;
/** Routers whose calls are all about pay. */
export const PAY_ROUTERS: ReadonlySet<string> = new Set(["payrollV2", "commission", "adjustments", "advances", "paymentMethods"]);
/**
 * Batch 55 (self-audit): the hand-entry payroll endpoints live in the `auth` group for historical reasons, so the
 * group test above did not cover them. They are pay endpoints and a pay-blocked login is refused on each of them.
 */
export const PAY_PROCEDURES: ReadonlySet<string> = new Set([
  "auth.listManualPayrollAgents", "auth.manualPayrollMonth", "auth.createManualPayrollRecord",
  "auth.manualPayrollTeams", "auth.setManualPayrollTeam",
  "auth.listManagementPayrollStaff", "auth.createManagementPayroll",
]);
export const PAY_BLOCKED_MSG = "Payroll is not available on your login.";

type PayUser = { role?: string | null; permissions?: unknown } | null | undefined;

export function isPayBlocked(user: PayUser): boolean {
  if (!user || user.role === "owner") return false;
  const perms = user.permissions;
  if (!Array.isArray(perms) || perms.includes("*")) return false;
  return !MONEY_PAGES.some(page => perms.includes(page));
}

const scope = new AsyncLocalStorage<boolean>();

/** Run the rest of a request knowing whether its staff login is pay-blocked. */
export function runWithPayScope<T>(user: PayUser, fn: () => T): T {
  return scope.run(isPayBlocked(user), fn);
}

/** True only inside a request made by a pay-blocked login. Outside any request (jobs, tests) it is false. */
export function payBlockedNow(): boolean {
  return scope.getStore() === true;
}

/** Refuse a pay-blocked login on every call of the payroll groups, except reading their own payslip. */
export function assertPayAccess(user: PayUser, path: string): void {
  if (!isPayBlocked(user)) return;
  if (SELF_SERVICE_PROCEDURES.has(path)) return;
  const router = path.includes(".") ? path.slice(0, path.indexOf(".")) : path;
  if (PAY_ROUTERS.has(router) || PAY_PROCEDURES.has(path)) throw new TRPCError({ code: "FORBIDDEN", message: PAY_BLOCKED_MSG });
}
