import { NOT_ADMIN_ERR_MSG, UNAUTHED_ERR_MSG } from '@shared/const';
import { initTRPC, TRPCError } from "@trpc/server";
import { allowedDuringForcedPasswordChange } from "./policy";
import { assertModuleAccess, moduleAccessAllowed, modulePermissionsEnforced } from "./modulePermissions";
import { ROLE_LABELS } from "../../client/src/lib/roleTabs";
import { assertPayAccess, payBlockedNow, runWithPayScope } from "./payScope";
import superjson from "superjson";
import { inputProblemText } from "@shared/inputProblem";
import type { TrpcContext } from "./context";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
  // Batch 71: a refused input reaches every screen as plain sentences, not as a block of technical text.
  errorFormatter({ shape, error }) {
    const plain = error.code === "BAD_REQUEST" ? inputProblemText(shape.message) : null;
    return plain ? { ...shape, message: plain } : shape;
  },
});

export const router = t.router;

/**
 * Batch 50: the owner's "Open their hub" session is VIEW ONLY. This runs before every procedure of every kind, so
 * no mutation — agent, shared or public — can be made while the request carries a view-only portal session.
 */
const base = t.procedure.use(async ({ ctx, next, path, type }) => {
  if (type === "mutation" && ctx.agent?.viewOnlyBy) {
    const { VIEW_ONLY_ALLOWED, VIEW_ONLY_MESSAGE } = await import("./ownerView");
    if (!VIEW_ONLY_ALLOWED.has(path)) throw new TRPCError({ code: "FORBIDDEN", message: VIEW_ONLY_MESSAGE });
  }
  return next();
});
export const publicProcedure = base;

// ─── Role model ───────────────────────────────────────────────────────────────
// Mirrors client/src/lib/roleTabs.ts. "user" (fresh OAuth login) and "viewer"
// (removed user) have NO access anywhere — the UI shows "Waiting for access".
// The server must enforce the same thing, otherwise anyone who can sign in
// with Google reaches the whole admin API.
export type HubRole =
  | "owner" | "admin" | "manager"
  | "hr" | "ops_manager" | "team_lead" | "finance" | "bd" | "it" | "office_admin"
  | "user" | "viewer";

export const FULL_ACCESS_ROLES: readonly HubRole[] = ["owner", "admin"];
/** Roles that may see salaries, bank details and identity documents (owner's decision, Oct 2026). */
export const MONEY_ROLES: readonly HubRole[] = ["owner", "admin", "manager", "hr", "finance"];
export function canSeeMoney(role?: string | null): boolean {
  return MONEY_ROLES.includes((role ?? "") as HubRole);
}
/**
 * Batch 44: may this request see PAY (salaries, payslips, commission amounts, bank details)?
 * `canSeeMoney` also guards identity details (national ID, address, emergency contact) that an HR login without
 * payroll access still needs, so it stays role-only. Pay is the role AND not being a pay-blocked login.
 */
export function canSeePay(role?: string | null): boolean {
  return canSeeMoney(role) && !payBlockedNow();
}
export const NO_ACCESS_ROLES: readonly HubRole[] = ["user", "viewer"];

export function isFullAccess(role?: string | null): boolean {
  return FULL_ACCESS_ROLES.includes(role as HubRole);
}
export function isStaff(role?: string | null): boolean {
  return !!role && !NO_ACCESS_ROLES.includes(role as HubRole);
}

// ─── Middlewares ──────────────────────────────────────────────────────────────
/** Any Hub login, including unassigned/removed users. Use ONLY for auth.me-style
 *  endpoints that the "Waiting for access" screen needs. */
const requireUser = t.middleware(async ({ ctx, next }) => {
  if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  return runWithPayScope(ctx.user, ((user) => () => next({ ctx: { ...ctx, user } }))(ctx.user));
});

/** Default for every admin-side endpoint: logged in AND holds an assigned role. */
const requireStaff = t.middleware(async ({ ctx, next, path }) => {
  if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  if (!isStaff(ctx.user.role)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Your account has not been given access yet. Ask an owner to assign your role." });
  }
  // Batch 24: per-user permissions — locked-out users (permissions = null) can't call staff APIs.
  // Owner always bypasses. Users with ["*"] or explicit paths pass through.
  if (ctx.user.role !== "owner" && ctx.user.permissions === null) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Your access has been revoked. Contact the owner." });
  }
  assertModuleAccess(ctx.user, path); assertPayAccess(ctx.user, path); // Batch 33 pages, Batch 44 payroll: page permissions are enforced here, not only in the menu
  return runWithPayScope(ctx.user, ((user) => () => next({ ctx: { ...ctx, user } }))(ctx.user));
});

/** owner / admin only. */
const requireAdmin = t.middleware(async ({ ctx, next, path }) => {
  if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  if (!isFullAccess(ctx.user.role)) throw new TRPCError({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
  if (ctx.user.role !== "owner" && ctx.user.permissions === null) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Your access has been revoked. Contact the owner." });
  }
  assertModuleAccess(ctx.user, path); assertPayAccess(ctx.user, path); // Batch 33 pages, Batch 44 payroll
  return runWithPayScope(ctx.user, ((user) => () => next({ ctx: { ...ctx, user } }))(ctx.user));
});

/** Any of the listed roles (owner/admin always pass). */
export function requireRole(...roles: HubRole[]) {
  return t.middleware(async ({ ctx, next, path }) => {
    if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
    const role = ctx.user.role as HubRole;
    if (!isFullAccess(role) && !roles.includes(role)) {
      // Batch 67 (owner report 11 Dec 2026): a refusal says WHO can, and who is asking — never a bare code.
      const who = roles.map(r => ROLE_LABELS[r] ?? r).join(", ");
      throw new TRPCError({ code: "FORBIDDEN", message: `${NOT_ADMIN_ERR_MSG} — only ${who} or the owner can do this. You are signed in as ${ROLE_LABELS[role] ?? role}.` });
    }
    if (role !== "owner" && ctx.user.permissions === null) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Your access has been revoked. Contact the owner." });
    }
    assertModuleAccess(ctx.user, path); assertPayAccess(ctx.user, path); // Batch 33 pages, Batch 44 payroll
    return runWithPayScope(ctx.user, ((user) => () => next({ ctx: { ...ctx, user } }))(ctx.user));
  });
}

/** Agent-portal login (cookie already verified + revocation-checked in context). */
const PASSWORD_CHANGE_MSG = "You must change your password before using the portal.";
const requireAgentSession = t.middleware(async ({ ctx, next, path }) => {
  if (!ctx.agent) throw new TRPCError({ code: "UNAUTHORIZED", message: "Agent login required" });
  // Batch 6 item 8: a forced password change is enforced HERE, not just in the UI.
  if (ctx.agent.mustChangePassword && !allowedDuringForcedPasswordChange(path)) {
    throw new TRPCError({ code: "FORBIDDEN", message: PASSWORD_CHANGE_MSG });
  }
  return next({ ctx: { ...ctx, agent: ctx.agent } });
});

/** Agent-portal session OR a staff login — for shared read-only data (presence, leaderboard). */
const requireAgentOrStaff = t.middleware(async ({ ctx, next, path }) => {
  const staffRole = !!(ctx.user && isStaff(ctx.user.role));
  const revokedStaff = staffRole && ctx.user?.role !== "owner" && ctx.user?.permissions === null;
  const staffOk = staffRole && !revokedStaff;
  // A revoked Hub cookie cannot grant access or bypass an agent's forced-password change.
  if (!ctx.agent && revokedStaff) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Your access has been revoked. Contact the owner." });
  }
  if (!ctx.agent && !staffOk) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Login required" });
  }
  if (!staffOk && ctx.agent?.mustChangePassword && !allowedDuringForcedPasswordChange(path)) {
    throw new TRPCError({ code: "FORBIDDEN", message: PASSWORD_CHANGE_MSG });
  }
  // Batch 33: a staff login whose page permissions don't cover this procedure gets no STAFF standing here.
  // With no agent session that is a refusal; with one, the call continues as the agent only.
  if (staffOk && ctx.user && modulePermissionsEnforced() && !moduleAccessAllowed(ctx.user, path)) {
    if (!ctx.agent) assertModuleAccess(ctx.user, path);
    if (ctx.agent!.mustChangePassword && !allowedDuringForcedPasswordChange(path)) {
      throw new TRPCError({ code: "FORBIDDEN", message: PASSWORD_CHANGE_MSG });
    }
    return next({ ctx: { ...ctx, user: null } });
  }
  if (staffOk && ctx.user && !ctx.agent) assertPayAccess(ctx.user, path); // Batch 44
  return runWithPayScope(staffOk ? ctx.user : null, () => next({ ctx }));
});

// ─── Procedures ───────────────────────────────────────────────────────────────
/** Logged-in Hub user of ANY role (incl. "user"/"viewer"). Rarely what you want. */
export const protectedProcedure = base.use(requireUser);
/** Logged-in Hub user with an assigned role. The default for admin-side endpoints. */
export const staffProcedure = base.use(requireStaff);
/** owner / admin. */
export const adminProcedure = base.use(requireAdmin);
/** Build a procedure limited to specific roles, e.g. roleProcedure("hr", "manager"). */
export const roleProcedure = (...roles: HubRole[]) => base.use(requireRole(...roles));
/** Agent portal. ctx.agent is guaranteed non-null inside. */
export const agentProcedure = base.use(requireAgentSession);
/** Agent portal OR staff. Use for shared, non-sensitive reads. */
export const agentOrStaffProcedure = base.use(requireAgentOrStaff);
