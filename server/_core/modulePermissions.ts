/**
 * Batch 33 (audit A02) — per-user page permissions are enforced on the SERVER, not only in the menu.
 *
 * Rule: a staff member with an explicit list of pages may call a procedure only if they may open at least one page
 * that uses it. "Which page uses which procedure" is generated from the client source
 * (shared/procedurePages.generated.ts — `pnpm gen:procedures`), so the server and the screens cannot disagree.
 *
 *  - owner: never restricted.                       - ["*"]: full access (the role check still applies).
 *  - null: locked out — handled by the role guards. - undefined: legacy rows/tests → role check only, as before.
 *  - procedures the signed-in shell uses (auth.me, notification counts, …) are never page-restricted.
 *  - a procedure no staff page uses is judged by its ROUTER: the caller needs one page that uses that router.
 *    A router no staff page touches at all (agent-portal only, public) is left to its role check.
 *
 * Emergency switch: MODULE_PERMISSIONS_ENFORCEMENT=off restores the previous behaviour (menu-only) without a deploy
 * of new code. Every refusal is logged with role and procedure name only — never request data.
 */
import { TRPCError } from "@trpc/server";
import { canAccessPath, PAGE_LABELS } from "../../client/src/lib/roleTabs";
import { PROCEDURE_PAGES, SHARED_PROCEDURES } from "@shared/procedurePages.generated";

export const MODULE_DENIED_MSG = "You don't have access to this section. Ask the owner to enable it for you in Settings.";

/**
 * Batch 37 (verification of 23 Nov 2026, A02) — hand-written rules that win over the generated map.
 *  - A CHANGE is never exempt just because the page frame imports it: the portal lock belongs to Settings.
 *  - A sensitive read that no page uses is listed here instead of inheriting "any page of its group".
 */
/** Pages that already show the list of employees. */
export const EMPLOYEE_LIST_PAGES: readonly string[] = ["/operations", "/agent-profiles", "/management-profiles", "/former-agents", "/payroll", "/leave-management", "/warnings", "/time-tracking"];
export const EXPLICIT_PAGES: Readonly<Record<string, readonly string[]>> = {
  "documents.setPortalLock": ["/settings"],
  "payrollV2.paymentHistory": ["/payroll", "/agent-profiles"],
  // Batch 60 (audit): the search box sits in the page frame, so it was open to EVERY signed-in role — a login
  // that may open My Profile only (IT, office support) could look up any employee's name, alias, CRDTS and
  // status. It now needs a page that already lists employees.
  "workforce.globalSearch": EMPLOYEE_LIST_PAGES,
};
/** Self-service calls (a person reading their OWN data). Allowed by their own page, but they never widen the
 *  fallback of the group they live in — being allowed to see your own payslip says nothing about Payroll. */
export const SELF_SERVICE_PROCEDURES: ReadonlySet<string> = new Set([
  "payrollV2.getMyStaffMonths", "payrollV2.getMyStaffRecord", "appraisals.mine", "employees.myHistory",
  // Batch 60 (audit): the rest of My Profile. Without these, opening My Profile unlocked every call of the `hr`
  // and `employees` groups that no page uses — a My-Profile-only login could read hr.listBalances,
  // hr.listLeaveRequests and hr.getExit (everyone's leave and exit records) by calling them directly.
  "employees.myProfile", "employees.updateMyProfile", "hr.getMyLeaves", "hr.requestMyLeave",
  // Batch 67: your own payment preference on My Profile.
  "employees.myPaymentMethods", "employees.saveMyPaymentMethod", "employees.setMyPreferredPaymentMethod", "employees.deleteMyPaymentMethod",
]);

const SHARED = new Set(SHARED_PROCEDURES);
const ROUTER_PAGES = new Map<string, Set<string>>();
for (const [procedure, pages] of Object.entries(PROCEDURE_PAGES)) {
  if (SELF_SERVICE_PROCEDURES.has(procedure)) continue;
  const routerName = procedure.slice(0, procedure.indexOf("."));
  if (!ROUTER_PAGES.has(routerName)) ROUTER_PAGES.set(routerName, new Set());
  for (const p of pages) ROUTER_PAGES.get(routerName)!.add(p);
}

export function modulePermissionsEnforced(): boolean {
  return String(process.env.MODULE_PERMISSIONS_ENFORCEMENT ?? "").toLowerCase() !== "off";
}

/** The pages that unlock this procedure, or null when it is not page-restricted. */
export function pagesForProcedure(path: string): readonly string[] | null {
  const explicit = EXPLICIT_PAGES[path];
  if (explicit) return explicit;
  if (SHARED.has(path)) return null;
  const own = PROCEDURE_PAGES[path];
  if (own) return own;
  const dot = path.indexOf(".");
  const viaRouter = dot > 0 ? ROUTER_PAGES.get(path.slice(0, dot)) : undefined;
  return viaRouter && viaRouter.size ? Array.from(viaRouter) : null;
}

/** Pure decision — exported for tests. */
export function moduleAccessAllowed(user: { role?: string | null; permissions?: unknown }, path: string): boolean {
  if (user.role === "owner") return true;
  const perms = user.permissions;
  if (!Array.isArray(perms)) return true;          // null is refused earlier by the role guards; undefined = legacy
  const list = perms.filter((p): p is string => typeof p === "string");
  if (list.includes("*")) return true;
  const pages = pagesForProcedure(path);
  if (!pages) return true;
  return pages.some(page => canAccessPath(user.role, page, list));
}

export function assertModuleAccess(user: { role?: string | null; permissions?: unknown }, path: string): void {
  if (!modulePermissionsEnforced()) return;
  if (moduleAccessAllowed(user, path)) return;
  console.warn(JSON.stringify({ level: "warn", event: "module_permission_denied", role: user.role ?? null, procedure: path }));
  // Batch 67: name the page(s) that unlock it, so the owner knows exactly which box to tick in Settings.
  const pages = (pagesForProcedure(path) ?? []).filter(p => !p.endsWith("/_")).map(p => PAGE_LABELS[p] ?? p);
  throw new TRPCError({ code: "FORBIDDEN", message: pages.length ? `${MODULE_DENIED_MSG} It needs one of these pages: ${Array.from(new Set(pages)).join(", ")}.` : MODULE_DENIED_MSG });
}
