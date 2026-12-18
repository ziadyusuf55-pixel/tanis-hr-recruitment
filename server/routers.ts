import { calcNet } from "../shared/pay";
import { createManagementPayrollEntry, getPayrollMonthsByWorkforceCode, getPayrollRecordByWorkforceCode } from "./batch29Payroll";
import { withdrawPendingResignation } from "./withdrawResignation";
import { assertTeamCanBeDeleted } from "./teamAssignments";
import { COOKIE_NAME, AUX_TYPES } from "@shared/const";
import { finalPay as calcFinalPay, remainingOwed, validatePayrollRow } from "@shared/pay";
import { and, isNull, sql as drizzleSql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { isExcused } from "@shared/attendanceExcuse";
import { canAccessPath } from "../client/src/lib/roleTabs";
import { EMPLOYEE_FILE_SECTIONS, type EmployeeFileSection, type EmployeeFileSheetKey, type EmployeeFileSheetStatus } from "@shared/employeeFile";
import { isRealDay } from "@shared/realDay";
import { parse as parseCookieHeader } from "cookie";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { staffProcedure, protectedProcedure, adminProcedure, roleProcedure, agentProcedure, agentOrStaffProcedure, publicProcedure, router, isStaff, isFullAccess, canSeeMoney, canSeePay } from "./_core/trpc";
import {
  bulkAssignClientInput, candidateAssignmentFields,
  hasCandidateAssignmentPatch, requireCandidateAssignmentWriteRole,
} from "./candidateAssignments";

// ─── PII / money redaction ────────────────────────────────────────────────────
// Identity and pay data leaves the server only for MONEY_ROLES (owner/admin/manager/hr/finance).
// Other staff (ops_manager, team_lead, bd) get the operational fields with these nulled.
const SENSITIVE_AGENT_FIELDS = [
  "nationalId", "nationalIdExpiry", "dateOfBirth", "address",
  "emergencyContactName", "emergencyContactPhone", "emergencyContactRelation",
  "dialerCredentials",
  "rehireNote", // Batch 10: carries the blacklist reason — HR / money roles only
] as const;
function redactAgentRow<T extends Record<string, unknown>>(row: T, role?: string | null): T {
  if (canSeeMoney(role)) return row;
  const copy: Record<string, unknown> = { ...row };
  for (const k of SENSITIVE_AGENT_FIELDS) if (k in copy) copy[k] = null;
  return copy as T;
}
/** Audit 18 Nov 2026 (A09): the same lock-out rule the staff middleware applies (permissions = null, owner exempt). */
function staffLockedOut(user: { role?: string | null; permissions?: unknown } | null | undefined): boolean {
  return !!user && user.role !== "owner" && user.permissions === null;
}
/** Audit 18 Nov 2026 (A03): an agent record must never carry the email of someone who holds a Hub staff role —
 *  the login check treats that match as "this login is an ordinary agent" and removes their access. */
async function assertEmailNotStaffLogin(email: string | null | undefined) {
  const e = String(email ?? "").trim();
  if (!e) return;
  const db = await getDb();
  if (!db) return;
  const { users } = await import("../drizzle/schema");
  const { sql: sqlOp } = await import("drizzle-orm");
  const hits = await db.select({ openId: users.openId, role: users.role }).from(users).where(sqlOp`LOWER(${users.email}) = LOWER(${e})`);
  if (hits.some(u => isStaff(u.role))) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "That email belongs to a Hub staff login. Use the employee's own email." });
  }
}
/** Batch 31: whoever sets a portal password receives it and could sign in as that person and read their payslip.
 *  For management staff (anyone who is not an ordinary agent) that is HR and the owner only. */
async function assertPortalLoginAllowed(role: string | null | undefined, traineeCode: string) {
  const { canSeeManagementPay, managementPayrollIdentity } = await import("./db");
  if (canSeeManagementPay(role)) return;
  const m = await managementPayrollIdentity();
  if (m.codes.has(traineeCode)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Portal logins for management staff are set by HR or the owner." });
  }
}
function redactAgentRows<T extends Record<string, unknown>>(rows: T[], role?: string | null): T[] {
  if (canSeeMoney(role)) return rows;
  return rows.map(r => redactAgentRow(r, role));
}
import { requireAgent, invalidateAgentSessionCache } from "./_core/agentAuth";
import { AGENT_SESSION_SECONDS, agentSessionRemainingMs, signAgentSessionToken } from "./_core/agentSessionToken";
import {
  getDb,
  type TeamTransaction,
  addStageNote,
  assignCandidateToBatch,
  bulkInsertCandidates,
  checkDuplicateByPhone,
  bulkAssignClient,
  getCandidateAssignmentOptions,
  createBatch,
  createCandidate,
  createInterview,
  deleteBatch,
  deleteCandidate,
  getAvgTimeToHire,
  getBatchById,
  getCandidateBatch,
  getCandidatesAddedSince,
  getInterviewsScheduledSince,
  getPipelineCounts,
  getTurnoverRate,
  getCandidateById,
  getReApplicants,
  listActivityByCandidateId,
  listAllActivity,
  listBatches,
  listCandidatesInBatch,
  listInterviewsByCandidateId,
  listNotesByCandidateId,
  logActivity,
  markInterviewNotificationSent,
  getAllBatchAssignments,
  removeCandidateFromBatch,
  setTraineeCode,
  toggleSlackJoined,
  updateBatch,
  updateCandidate,
  updateCandidateStatus,
  getNoAnswerCount,
  setSubStatus,
  listCandidates,
  getAgentCredentialByCandidateId,
  getAgentCredentialByTraineeCode,
  upsertAgentCredential,
  changeAgentPassword,
  getPayrollByCandidateId,
  upsertPayrollRecordLegacy,
  deletePayrollRecord,
  upsertPayrollFromExcel,
  getPayrollMonths,
  getPayrollByMonth,
  getPayrollByAgentCode,
  getPayrollMonthsByAgentCode,
  getPerformanceByCandidateId,
  upsertPerformanceRecord,
  deletePerformanceRecord,
  createAgentRequest,
  listAgentRequestsByCandidate,
  listAllAgentRequests,
  updateAgentRequestStatus,
  getAgentRequestById,
  // Admin accounts
  getAdminByEmail,
  getAdminById,
  createAdminAccount,
  listAdminAccounts,
  setAdminActive,
  updateAdminPassword,
  // Admin invites
  createAdminInvite,
  getAdminInviteByToken,
  markAdminInviteUsed,
  // Rate limiting
  isLockedOut,
  recordFailedLogin,
  countRecentFailedLogins,
  clearLoginAttempts,
  // Referrals
  createReferral,
  getReferralsByReferrer,
  listAllReferrals,
  updateReferralStatus,
  getReferralById,
  // Request unread tracking
  countUnreadAgentRequests,
  markAllAgentRequestsRead,
  // Notifications
  createAgentNotification,
  getNotificationsByCandidate,
  markNotificationsRead,
  countUnreadNotifications,
  // Clients
  listClients,
  createClient,
  updateClient,
  assignCampaignToClient,
  // Campaigns
  listCampaigns,
  getCampaignById,
  createCampaign,
  updateCampaign,
  deleteCampaign,
  // Workforce agents
  listWorkforceAgents,
  getWorkforceAgentByCode,
  getEligibleCandidatesForOps,
  createWorkforceAgent,
  updateWorkforceAgent,
  // Payment methods
  getPaymentMethodsByCode,
  listAllPaymentMethods,
  upsertPaymentMethod,
  setPaymentMethodPreferred,
  addPaymentMethodComment,
  deletePaymentMethod,
  // Documents
  getDocumentsByCode,
  listAllDocuments,
  upsertAgentDocument,
  reviewAgentDocument,
  // Schedule change requests
  createScheduleChangeRequest,
  listScheduleChangeRequestsByCode,
  listAllScheduleChangeRequests,
  updateScheduleChangeRequest,
  // Overtime
  getHeadcountForecast,
  // Agent comments
  getCommentsByCode,
  addAgentComment,
  deleteAgentComment,
  bulkReplaceBreaks,
  getBreakSchedulesByAgent,
  getBreakSchedulesByDateRange,
  deleteBreakSchedule,
  // Separations
  markAgentResignedOnSpot,
  terminateAgent,
  approveResignationRequest,
  getSeparationsByAgent,
  scheduleResignation,
  cancelScheduledSeparation,
  getPendingSeparationForAgent,
  // Payroll v2
  upsertPayrollRecordV2,
  getPayrollStatusPage,
  setPayrollStatus,
  getMyPayrollMonthsByCrdts,
  getMyPayrollRecordByCrdts,
  // Orientation
  markOrientationShown,
  resetOrientation,
  getOrientationStatus,
  // Violations
  bulkInsertViolations,
  listViolations,
  // Performance v2
  bulkUpsertPerformance,
  getPerformanceByMonth,
  getPerformanceMonths,
  // Adherence
  // Quality
  // Cycle Tracker
  getCurrentCycleKey,
  getCycleKeyForDate,
  getCycleDateRange,
  upsertCycleStats,
  upsertCycleDeductions,
  upsertCycleOT,
  getCycleTrackerForAgent,
  // New Round 61
  listAllAgentsInTraining,
  blacklistCandidate,
  listPaymentMethodsGrouped,
  // New Round 62
  bulkUpsertClientLogouts,
  getClientLogoutsByCycle,
  getClientLogoutsByAgent,
  getAgentQualityFlagsByAgent,
  getCommissionMonthData,
  getAvailableCommissionMonths,
  getAgentPerformanceHistory,
  getCampaignRanking,
  getPendingDeletionAgents,
  getNextAvailableTraineeCode,
  revokeAgentSessions,
} from "./db";
import { notifyOwner } from "./_core/notification";
import { sendInterviewNotification } from "./email";
import { ENV } from "./_core/env";
import crypto from "crypto";
import jwt from "jsonwebtoken";

const ADMIN_COOKIE = "tanis_admin_session";
const ADMIN_LOCKOUT_MAX = 5;

const PIPELINE_STAGES_ZOD = z.enum([
  "applied",
  "whatsapp_sent",
  "no_answer",
  "voice_note_reviewed",
  "interview_scheduled",
  "accepted",
  "whatsapp_group_added",
  "rejected",
  "blacklisted",
  "resigned",
  "terminated",
]);

const authRouter = router({
  me: publicProcedure.query((opts) => opts.ctx.user),
  logout: publicProcedure.mutation(({ ctx }) => {
    const cookieOptions = getSessionCookieOptions(ctx.req);
    ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
    return { success: true } as const;
  }),

  // ── Central permissions (tab-level roles on the Google-login users) ──
  // List everyone who has signed in, with their current role — for the Settings role manager.
  listAppUsers: staffProcedure.query(async ({ ctx }) => {
    if (ctx.user?.role !== "admin" && ctx.user?.role !== "owner") throw new TRPCError({ code: "FORBIDDEN" });
    const { getDb } = await import("./db");
    const { desc } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return [];
    const { users } = await import("../drizzle/schema");
    const rows = await db.select({
      openId: users.openId, name: users.name, email: users.email,
      role: users.role, permissions: users.permissions, lastSignedIn: users.lastSignedIn,
    }).from(users).orderBy(desc(users.lastSignedIn));
    return rows;
  }),

  /** Batch 26: list all role permission defaults. */
  getRoleDefaults: adminProcedure.query(async ({ ctx }) => {
    if (ctx.user?.role !== "owner") throw new TRPCError({ code: "FORBIDDEN", message: "Only the owner can view role defaults" });
    const { rolePermissionDefaults } = await import("../drizzle/schema");
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return [];
    return db.select().from(rolePermissionDefaults);
  }),

  /** Batch 26: owner sets default permissions for a role. */
  updateRoleDefault: staffProcedure
    .input(z.object({
      role: z.string().min(1),
      permissions: z.array(z.string()),
      /** Batch 37 (S04): also add the newly ticked pages to, and remove the unticked pages from, everyone who
       *  already holds this role and has their own page list. People on full access are left alone. */
      applyToExisting: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.user?.role !== "owner") throw new TRPCError({ code: "FORBIDDEN", message: "Only the owner can change role defaults" });
      const { rolePermissionDefaults } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      // Upsert: insert or update
      const [existing] = await db.select().from(rolePermissionDefaults).where(eq(rolePermissionDefaults.role, input.role)).limit(1);
      if (existing) {
        await db.update(rolePermissionDefaults).set({ permissions: input.permissions }).where(eq(rolePermissionDefaults.role, input.role));
      } else {
        await db.insert(rolePermissionDefaults).values({ role: input.role, permissions: input.permissions });
      }
      let updatedUsers = 0;
      if (input.applyToExisting && input.role !== "owner" && !input.permissions.includes("*")) {
        const before = Array.isArray(existing?.permissions) ? (existing!.permissions as unknown[]).filter((p): p is string => typeof p === "string") : [];
        const { changedPages, applyPageChange } = await import("./rolePages");
        const change = changedPages(before, input.permissions);
        if (change.added.length || change.removed.length) {
          const { users } = await import("../drizzle/schema");
          const holders = await db.select({ openId: users.openId, permissions: users.permissions }).from(users).where(eq(users.role, input.role as never));
          for (const h of holders) {
            const next = applyPageChange(h.permissions, change);
            if (!next) continue;
            await db.update(users).set({ permissions: next }).where(eq(users.openId, h.openId));
            updatedUsers++;
          }
        }
      }
      await auditEntry(ctx.user, "update_role_default", "role_default", input.role, JSON.stringify({ permissions: input.permissions, applyToExisting: !!input.applyToExisting, updatedUsers }));
      return { ok: true, updatedUsers } as const;
    }),

  /** Batch 24: owner sets per-user module access. */
  updateUserPermissions: adminProcedure
    .input(z.object({
      openId: z.string().min(1),
      permissions: z.array(z.string()).nullable(),
    }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.user?.role !== "owner") throw new TRPCError({ code: "FORBIDDEN", message: "Only the owner can manage permissions" });
      const { users } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.update(users).set({ permissions: input.permissions }).where(eq(users.openId, input.openId));
      await auditEntry(ctx.user, "update_user_permissions", "user", input.openId, JSON.stringify(input.permissions));
      return { ok: true } as const;
    }),

  // Owner/admin sets another user's role. Can't demote yourself out of full access by accident.
  setUserRole: roleProcedure("hr")
    .input(z.object({ openId: z.string(), role: z.enum(["owner", "admin", "manager", "hr", "ops_manager", "team_lead", "finance", "bd", "it", "office_admin", "viewer", "user"]) }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.user?.role !== "admin" && ctx.user?.role !== "owner") throw new TRPCError({ code: "FORBIDDEN" });
      // Only an owner may create another owner, and only an owner may change an owner's role.
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { users } = await import("../drizzle/schema");
      const [target] = await db.select({ role: users.role, email: users.email }).from(users).where(eq(users.openId, input.openId)).limit(1);
      if ((input.role === "owner" || target?.role === "owner") && ctx.user?.role !== "owner") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only an owner can grant or change the owner role." });
      }
      if (target?.email && input.role !== "user" && input.role !== "viewer") {
        const { workforceAgents } = await import("../drizzle/schema");
        const { and, eq: dbEq, isNull, or } = await import("drizzle-orm");
        const [ordinaryAgent] = await db.select({ traineeCode: workforceAgents.traineeCode })
          .from(workforceAgents)
          .where(and(
            dbEq(workforceAgents.employeeType, "agent"),
            isNull(workforceAgents.promotedAt),
            or(dbEq(workforceAgents.email, target.email), dbEq(workforceAgents.openId, input.openId)),
          ))
          .limit(1);
        if (ordinaryAgent) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Ordinary agents cannot receive Hub staff access. Promote the agent to a management role first.",
          });
        }
      }
      if (input.openId === ctx.user?.openId && input.role !== "owner" && input.role !== "admin") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "You can't remove your own full access. Ask another owner to change your role." });
      }
      await db.update(users).set({ role: input.role }).where(eq(users.openId, input.openId));
      // Batch 26: Only owner-triggered assignments may override permissions with role defaults.
      // Admin-triggered staff assignments preserve owner-set permissions.
      if (ctx.user?.role === "owner" && input.role !== "owner" && input.role !== "user" && input.role !== "viewer") {
        try {
          const { rolePermissionDefaults } = await import("../drizzle/schema");
          const [roleDefault] = await db.select().from(rolePermissionDefaults).where(eq(rolePermissionDefaults.role, input.role)).limit(1);
          if (roleDefault?.permissions) {
            await db.update(users).set({ permissions: roleDefault.permissions }).where(eq(users.openId, input.openId));
          } else {
            // Batch 38: a role with no saved default used to leave the person's page list as it was — for someone
            // new that meant "has a role, opens nothing". Fall back to the role's built-in pages.
            const { ROLE_PATHS } = await import("../client/src/lib/roleTabs");
            const builtIn = ROLE_PATHS[input.role];
            const [cur] = await db.select({ permissions: users.permissions }).from(users).where(eq(users.openId, input.openId)).limit(1);
            if (builtIn?.length && !Array.isArray(cur?.permissions)) {
              await db.update(users).set({ permissions: builtIn }).where(eq(users.openId, input.openId));
            }
          }
        } catch (_e) { /* role defaults table may not exist yet during migration */ }
      } else if (input.role === "viewer" || input.role === "user") {
        // Lock out: set permissions to null
        await db.update(users).set({ permissions: null }).where(eq(users.openId, input.openId));
      }
      if (input.role === "viewer") {
        // F01: explicit demotion to viewer revokes any BD link too.
        const { bdUsers: _srBd } = await import("../drizzle/schema");
        await db.update(_srBd).set({ active: false }).where(eq(_srBd.openId, input.openId));
      } else if (input.role === "bd") {
        // Reinstating someone as BD re-activates the BD profile that removal switched off.
        const { bdUsers: _srBd } = await import("../drizzle/schema");
        await db.update(_srBd).set({ active: true }).where(eq(_srBd.openId, input.openId));
      }
      await auditEntry(ctx.user, "set_user_role", "user", input.openId, JSON.stringify({ from: target?.role ?? null, to: input.role, email: target?.email ?? null }));
      return { ok: true } as const;
    }),

  removeUser: adminProcedure
    .input(z.object({ openId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.user?.role !== "owner" && ctx.user?.role !== "admin") throw new TRPCError({ code: "FORBIDDEN" });
      if (ctx.user?.openId === input.openId) throw new TRPCError({ code: "BAD_REQUEST", message: "You cannot remove yourself." });
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { users } = await import("../drizzle/schema");
      const { users: _ruUsers } = await import("../drizzle/schema");
      const [_ruTarget] = await db.select({ role: _ruUsers.role, email: _ruUsers.email }).from(_ruUsers).where(eq(_ruUsers.openId, input.openId)).limit(1);
      if (_ruTarget?.role === "owner" && ctx.user?.role !== "owner") throw new TRPCError({ code: "FORBIDDEN", message: "Only an owner can remove an owner." });
      // Set to "viewer" (no access) — preserves login history and audit trail.
      // F01: also deactivate any BD link in the same transaction so removal fully revokes access.
      const { bdUsers: _ruBd } = await import("../drizzle/schema");
      await db.transaction(async (tx) => {
        // Lock the user row to prevent concurrent role changes
        const [_ruLocked] = await tx.select({ id: users.id })
          .from(users)
          .where(eq(users.openId, input.openId))
          .for("update")
          .limit(1);
        if (!_ruLocked) throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
        // Batch 37 (S07): one meaning for "remove" — no role AND no page list, the same as choosing "No access".
        await tx.update(users).set({ role: "viewer", permissions: null }).where(eq(users.openId, input.openId));
        await tx.update(_ruBd).set({ active: false }).where(eq(_ruBd.openId, input.openId));
      });
      await auditEntry(ctx.user, "remove_user", "user", input.openId, JSON.stringify({ hadRole: _ruTarget?.role ?? null, email: _ruTarget?.email ?? null }));
      return { ok: true } as const;
    }),

  // ── Batch 44 (owner decision 25 Nov 2026): payroll access for HR logins ──
  // An HR login either holds the payroll pages (sees and enters all pay, management included) or holds none of them
  // (sees no pay anywhere). The owner, or an HR login that HAS payroll access, can switch it for ANOTHER HR login.
  listHrPayAccess: roleProcedure("hr").query(async ({ ctx }) => {
    const { isPayBlocked } = await import("./_core/payScope");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const { users } = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const rows = await db.select({ openId: users.openId, name: users.name, email: users.email, role: users.role, permissions: users.permissions }).from(users).where(eq(users.role, "hr"));
    const canManage = ctx.user?.role === "owner" || (ctx.user?.role === "hr" && !isPayBlocked(ctx.user));
    return {
      canManage,
      people: rows.map(r => ({
        openId: r.openId, name: r.name, email: r.email,
        hasPayroll: !isPayBlocked(r), fullAccess: Array.isArray(r.permissions) && (r.permissions as unknown[]).includes("*"),
        isMe: r.openId === ctx.user?.openId,
      })),
    };
  }),
  setHrPayAccess: roleProcedure("hr")
    .input(z.object({ openId: z.string().min(1), allow: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { isPayBlocked, MONEY_PAGES } = await import("./_core/payScope");
      if (ctx.user?.role !== "owner" && !(ctx.user?.role === "hr" && !isPayBlocked(ctx.user))) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only the owner or an HR login that has payroll access can change this." });
      }
      if (input.openId === ctx.user?.openId) throw new TRPCError({ code: "FORBIDDEN", message: "You can't change your own payroll access." });
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { users } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const { ALL_MODULE_PATHS, ALWAYS_ON_PAGE } = await import("../client/src/lib/roleTabs");
      return db.transaction(async (tx) => {
        const [target] = await tx.select({ openId: users.openId, role: users.role, name: users.name, email: users.email, permissions: users.permissions })
          .from(users).where(eq(users.openId, input.openId)).for("update").limit(1);
        if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "That login was not found." });
        if (target.role !== "hr") throw new TRPCError({ code: "BAD_REQUEST", message: "This switch is for HR logins only." });
        if (target.permissions === null) throw new TRPCError({ code: "BAD_REQUEST", message: "This login has no access at all. Give it a role first." });
        const current = Array.isArray(target.permissions) ? (target.permissions as unknown[]).filter((p): p is string => typeof p === "string") : [];
        const base = current.includes("*") ? [...ALL_MODULE_PATHS] : current;
        const money = MONEY_PAGES as readonly string[];
        const next = input.allow
          ? Array.from(new Set([...base, ...money]))
          : base.filter(p => !money.includes(p));
        if (!next.includes(ALWAYS_ON_PAGE)) next.push(ALWAYS_ON_PAGE);
        await tx.update(users).set({ permissions: next }).where(eq(users.openId, input.openId));
        await auditEntry(ctx.user, input.allow ? "hr_payroll_access_given" : "hr_payroll_access_removed", "user", input.openId, JSON.stringify({ name: target.name ?? null, email: target.email ?? null }));
        return { ok: true, hasPayroll: input.allow } as const;
      });
    }),

  /** Batch 55: every active team, and whether it is paid by Manual Entry instead of the uploaded file. */
  manualPayrollTeams: staffProcedure.query(async ({ ctx }) => {
    if (!["owner", "admin", "hr", "finance"].includes(ctx.user.role)) throw new TRPCError({ code: "FORBIDDEN", message: "Not authorised for manual payroll" });
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const { teams, clients, workforceAgents } = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const mp = await import("./manualPayrollEligibility");
    const [list, manual, people] = await Promise.all([
      db.select({ id: teams.id, name: teams.name, clientId: teams.clientId, clientName: clients.name }).from(teams).leftJoin(clients, eq(clients.id, teams.clientId)).where(eq(teams.isActive, true)),
      mp.manualPayrollTeamIds(db),
      db.select({ teamId: workforceAgents.teamId, agentStatus: workforceAgents.agentStatus, isDemo: workforceAgents.isDemo, employeeType: workforceAgents.employeeType }).from(workforceAgents),
    ]);
    return list.map(t => ({
      id: t.id, name: t.name, clientName: t.clientName ?? null, manual: manual.has(t.id),
      /** A team of a client that is not file-paid is entered by hand anyway — the switch changes nothing for it. */
      alwaysManual: !!t.clientName && !mp.isFilePaidClient(t.clientName),
      /** Only HR and the owner change the switch; finance sees it. */
      canChange: ["owner", "admin", "hr"].includes(ctx.user.role),
      agents: people.filter(p => p.teamId === t.id && !p.isDemo && (!p.employeeType || p.employeeType === "agent") && !["resigned", "terminated", "blacklisted"].includes(String(p.agentStatus ?? ""))).length,
    })).sort((a, b) => a.name.localeCompare(b.name));
  }),
  /**
   * Batch 55 (owner request 1 Dec 2026): switch a team to Manual Entry (or back to the uploaded file). HR and the
   * owner. From then on the team's agents are offered on the Manual Entry form and LEFT OUT of file uploads.
   * It changes no existing salary row; anything unusual comes back as a warning.
   */
  setManualPayrollTeam: roleProcedure("hr")
    .input(z.object({ teamId: z.number().int().positive(), manual: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { teams, manualPayrollTeams, workforceAgents, payrollRecords } = await import("../drizzle/schema");
      const { eq, and, inArray } = await import("drizzle-orm");
      const [team] = await db.select({ id: teams.id, name: teams.name, isActive: teams.isActive }).from(teams).where(eq(teams.id, input.teamId)).limit(1);
      if (!team) throw new TRPCError({ code: "NOT_FOUND", message: "Team not found" });
      if (!team.isActive && input.manual) throw new TRPCError({ code: "BAD_REQUEST", message: `Team ${team.name} is switched off.` });
      try {
        const [existing] = await db.select({ teamId: manualPayrollTeams.teamId }).from(manualPayrollTeams).where(eq(manualPayrollTeams.teamId, input.teamId)).limit(1);
        if (input.manual && !existing) await db.insert(manualPayrollTeams).values({ teamId: input.teamId, setByName: ctx.user.name ?? ctx.user.email ?? null, setAt: Date.now() });
        if (!input.manual && existing) await db.delete(manualPayrollTeams).where(eq(manualPayrollTeams.teamId, input.teamId));
      } catch (error) {
        const text = String((error as { cause?: { message?: string } })?.cause?.message ?? "") + " " + String((error as Error)?.message ?? "");
        if (text.includes("manual_payroll_teams") && /doesn't exist|does not exist|no such table|Unknown table/i.test(text)) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This needs a database table that has not been created yet (manual_payroll_teams). Run the Batch 55 database statement first." });
        }
        throw error;
      }
      // Warnings: what this month already holds for the team's people.
      const warnings: string[] = [];
      const members = (await db.select({ id: workforceAgents.id, agentStatus: workforceAgents.agentStatus }).from(workforceAgents).where(eq(workforceAgents.teamId, input.teamId)))
        .filter(m => !["resigned", "terminated", "blacklisted"].includes(String(m.agentStatus ?? "")));
      const month = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);
      if (members.length) {
        const rows = await db.select({ id: payrollRecords.id }).from(payrollRecords).where(and(eq(payrollRecords.month, month), inArray(payrollRecords.workforceAgentId, members.map(m => m.id))));
        if (rows.length && input.manual) warnings.push(`${rows.length} of ${team.name}'s agents already have a salary row for ${month}. Those rows stay exactly as they are — edit them on Payment Status if needed. Manual Entry will refuse a second row for the same person and month.`);
        if (rows.length && !input.manual) warnings.push(`${rows.length} of ${team.name}'s agents already have a salary row for ${month}. The next file upload will UPDATE those rows with the file's figures, unless they are already paid.`);
      } else if (input.manual) {
        warnings.push(`Team ${team.name} has no agents yet, so nobody new appears on Manual Entry until agents are added to it.`);
      }
      await auditEntry(ctx.user, input.manual ? "manual_payroll_team_on" : "manual_payroll_team_off", "team", String(input.teamId), JSON.stringify({ name: team.name, agents: members.length }));
      return { ok: true, manual: input.manual, warnings };
    }),

  listManualPayrollAgents: staffProcedure.query(async ({ ctx }) => {
    if (!["owner", "admin", "hr", "finance"].includes(ctx.user.role)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Not authorised for manual payroll" });
    }
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    // Batch 38 (owner decision 23 Nov 2026): Manual Entry is for EVERY agent who is not paid from the Apello file.
    const { manualPayrollCandidates } = await import("./manualPayrollEligibility");
    const rows = await manualPayrollCandidates(db);
    // Batch 31: management staff are offered to HR and the owner only.
    const { hideManagementPayRows } = await import("./db");
    const visible = await hideManagementPayRows(ctx.user.role, rows.map(r => ({ ...r, workforceAgentId: r.id })));
    return visible.map(r => ({ traineeCode: r.traineeCode, fullName: r.fullName, campaignName: r.campaignName }));
  }),
  /**
   * Batch 52 (owner request 28 Nov 2026): everyone Manual Entry is for, for one month, with what has been entered —
   * so the people still WAITING for an entry are in front of you, not only the ones already done.
   * People who have left are listed only when they have a row that month.
   */
  manualPayrollMonth: staffProcedure
    .input(z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }))
    .query(async ({ ctx, input }) => {
      if (!["owner", "admin", "hr", "finance"].includes(ctx.user.role)) throw new TRPCError({ code: "FORBIDDEN", message: "Not authorised for manual payroll" });
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { manualPayrollCandidates } = await import("./manualPayrollEligibility");
      const { hideManagementPayRows } = await import("./db");
      const { payrollRecords, workforceAgents } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const people = await hideManagementPayRows(ctx.user.role, (await manualPayrollCandidates(db)).map(r => ({ ...r, workforceAgentId: r.id })));
      const [rows, statuses] = await Promise.all([
        db.select({ id: payrollRecords.id, workforceAgentId: payrollRecords.workforceAgentId, agentCode: payrollRecords.agentCode, netPay: payrollRecords.netPay, commissionEgp: payrollRecords.commissionEgp, paymentStatus: payrollRecords.paymentStatus }).from(payrollRecords).where(eq(payrollRecords.month, input.month)),
        db.select({ id: workforceAgents.id, agentStatus: workforceAgents.agentStatus }).from(workforceAgents),
      ]);
      const statusOf = new Map(statuses.map(s => [s.id, s.agentStatus]));
      const list = people.map(p => {
        const row = rows.find(r => r.workforceAgentId === p.id) ?? rows.find(r => r.workforceAgentId == null && r.agentCode === p.traineeCode) ?? null;
        const agentStatus = statusOf.get(p.id) ?? null;
        return {
          traineeCode: p.traineeCode, fullName: p.fullName, campaignName: p.campaignName, clientName: p.clientName, agentStatus,
          hasLeft: ["resigned", "terminated", "blacklisted"].includes(String(agentStatus ?? "")),
          entry: row ? { id: row.id, netPay: row.netPay, commissionEgp: row.commissionEgp, paymentStatus: row.paymentStatus } : null,
        };
      }).filter(p => p.entry || !p.hasLeft);
      return { month: input.month, people: list, entered: list.filter(p => p.entry).length, waiting: list.filter(p => !p.entry).length };
    }),
  /** Batch 24: manual payroll entry for campaigns with manualPayroll flag. */
  createManualPayrollRecord: roleProcedure("hr", "finance")
    .input(z.object({
      agentCode: z.string().min(1),
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      baseSalary: z.string().regex(/^\d+(\.\d{1,2})?$/),
      commissionEgp: z.string().regex(/^\d+(\.\d{1,2})?$/).default("0"),
      coachingBonus: z.string().regex(/^\d+(\.\d{1,2})?$/).default("0"),
      totalDeductions: z.string().regex(/^\d+(\.\d{1,2})?$/).default("0"),
      netPay: z.string().regex(/^\d+(\.\d{1,2})?$/),
      notes: z.string().max(1000).optional(),
      /** Batch 63 (F03): the person saving confirms an unowned row with this dialer number is someone else's. */
      unownedRowIsSomeoneElse: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      // Role check handled by roleProcedure("hr", "finance") — owner/admin pass automatically
      const { payrollRecords, workforceAgents, campaigns } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      // Use the same typed eligibility condition as the picker; unknown agents fail closed.
      const { eq, and, or } = await import("drizzle-orm");
      void workforceAgents; void campaigns;
      // Batch 38: the same rule as the picker — any agent not paid from the Apello file. Unknown codes fail closed.
      const { manualPayrollCandidates } = await import("./manualPayrollEligibility");
      const _mpHit = (await manualPayrollCandidates(db, input.agentCode))[0];
      const _mpRow = _mpHit ? { waId: _mpHit.id, waCandidateId: _mpHit.candidateId, waCrdts: _mpHit.crdts } : undefined;
      if (!_mpRow) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This employee is not entered here. Apello agents are paid from the uploaded payroll file; management is entered in the management form." });
      }
      // Batch 31: a management employee's pay is entered by HR or the owner only.
      await (await import("./db")).assertManagementPayAllowed(ctx.user.role, { workforceAgentId: _mpRow.waId });
      const maxAmount = 10 ** 8 - 0.01; // payroll_records DECIMAL(10,2)
      if (![input.baseSalary, input.coachingBonus, input.commissionEgp, input.totalDeductions].every(value => Number.isFinite(Number(value)) && Number(value) <= maxAmount)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Payroll amounts exceed the supported range" });
      }
      const computedNet = calcNet(input);
      if (!Number.isFinite(computedNet) || computedNet < 0 || computedNet > maxAmount) throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid payroll amounts: net pay must be within the supported nonnegative range" });
      // Batch 28: keep the existing unique index and return an actionable duplicate error.
      const [existing] = await db.select({ id: payrollRecords.id }).from(payrollRecords)
        // Batch 38: the same PERSON may already have a row for the month under their dialer number (an uploaded
        // file) — match on the owner id as well as the code, or they would be paid twice.
        .where(and(eq(payrollRecords.month, input.month), or(eq(payrollRecords.agentCode, input.agentCode), eq(payrollRecords.workforceAgentId, _mpRow.waId))))
        .limit(1);
      if (existing) throw new TRPCError({ code: "CONFLICT", message: "Payroll record already exists for " + input.agentCode + " in " + input.month + ". Edit the existing record instead." });
      // Batch 63 (re-audit 6 Dec 2026, F03): an older salary row for the same month that carries this employee's
      // dialer number but NO owner may be the same person's pay — saving another row would pay them twice. The
      // Hub stops and asks. It never merges by itself: a dialer number is reused, so the row may be someone else's.
      if (_mpRow.waCrdts) {
        const { isNull: isNullOwner } = await import("drizzle-orm");
        const unowned = (await db.select({ id: payrollRecords.id, crdts: payrollRecords.crdts, alias: payrollRecords.alias, netPay: payrollRecords.netPay, workforceAgentId: payrollRecords.workforceAgentId, month: payrollRecords.month })
          .from(payrollRecords).where(and(eq(payrollRecords.month, input.month), eq(payrollRecords.crdts, _mpRow.waCrdts), isNullOwner(payrollRecords.workforceAgentId))))
          .filter(r => r.workforceAgentId == null && r.crdts === _mpRow.waCrdts && r.month === input.month);
        if (unowned.length && !input.unownedRowIsSomeoneElse) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: `UNOWNED_SALARY_ROW: ${input.month} already has a salary row for dialer number ${_mpRow.waCrdts} with no employee attached (${unowned.map(r => `${r.alias || "no alias"}, net EGP ${r.netPay ?? "?"}`).join("; ")}). If it is ${input.agentCode}'s pay, do not enter another salary — open Payroll and use Move on that row. If it belongs to someone who held the number before, confirm that and save again.` });
        }
        if (unowned.length) await auditEntry(ctx.user, "manual_payroll_unowned_row_confirmed_other", "payroll", input.agentCode, JSON.stringify({ month: input.month, crdts: _mpRow.waCrdts, rows: unowned.map(r => r.id) }));
      }
      const now = Date.now();
      await db.insert(payrollRecords).values({
        agentCode: input.agentCode,
        workforceAgentId: _mpRow.waId, // A04: owner id, so adjustments and payments follow the person
        candidateId: _mpRow?.waCandidateId ?? null,
        // Batch 52: a hand-entered row is found by its owner. A dialer number is stamped on it only for an Apello
        // agent — on anyone else it went stale the moment the number was given to the next agent.
        crdts: (await import("./manualPayrollEligibility")).isFilePaidClient(_mpHit!.clientName) ? (_mpRow?.waCrdts ?? null) : null,
        month: input.month,
        baseSalary: input.baseSalary,
        commissionEgp: input.commissionEgp,
        coachingBonus: input.coachingBonus,
        totalDeductions: input.totalDeductions,
        netPay: computedNet.toFixed(2),
        notes: input.notes ?? null,
        uploadedBy: (ctx.user as { name?: string }).name ?? "Admin (manual)",
        uploadedAt: now,
        recordUpdatedAt: now,
        paymentStatus: "pending",
        status: "pending",
      });
      await auditEntry(ctx.user, "manual_payroll_entry", "payroll", input.agentCode + "/" + input.month, JSON.stringify({ ...input, netPay: computedNet.toFixed(2) }));
      return { ok: true } as const;
    }),

  /** Batch 32: the people the management payroll form may be filled in for — HR and the owner only. */
  listManagementPayrollStaff: roleProcedure("hr").query(async ({ ctx }) => {
    if (ctx.user.role !== "hr" && ctx.user.role !== "owner") {
      throw new TRPCError({ code: "FORBIDDEN", message: "Only HR and Owner can add management payroll" });
    }
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const { workforceAgents } = await import("../drizzle/schema");
    const { sql: sqlOp } = await import("drizzle-orm");
    const rows = await db.select({ traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, employeeType: workforceAgents.employeeType, jobTitle: workforceAgents.jobTitle, agentStatus: workforceAgents.agentStatus, isDemo: workforceAgents.isDemo })
      .from(workforceAgents).where(sqlOp`${workforceAgents.employeeType} <> 'agent'`).orderBy(workforceAgents.fullName);
    return rows.filter(r => !r.isDemo && !["resigned", "terminated", "blacklisted"].includes(String(r.agentStatus ?? "")))
      .map(r => ({ traineeCode: r.traineeCode, fullName: r.fullName, employeeType: r.employeeType, jobTitle: r.jobTitle ?? null }));
  }),
  /** Management payroll uses an existing stable staff code; HR/owner only. */
  createManagementPayroll: roleProcedure("hr")
    .input(z.object({
      staffCode: z.string().trim().min(1).max(100),
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      baseSalary: z.number().finite().nonnegative(),
      bonuses: z.number().finite().nonnegative().default(0),
      deductions: z.number().finite().nonnegative().default(0),
      netPay: z.number().finite().nonnegative().optional(),
      notes: z.string().max(1000).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      // Standard role middleware admits admins, but this feature is explicitly HR/owner only.
      if (ctx.user.role !== "hr" && ctx.user.role !== "owner") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only HR and Owner can add management payroll" });
      }
      return createManagementPayrollEntry(input, ctx.user);
    }),
});


const batchesRouter = router({
    list: staffProcedure.query(() => listBatches()),

    get: staffProcedure
      .input(z.object({ id: z.number() }))
      .query(({ input }) => getBatchById(input.id)),

    create: staffProcedure
      .input(z.object({
        name: z.string().min(1),
        trainerName: z.string().optional(),
        startDate: z.number().optional(),
        notes: z.string().optional(),
      }))
      .mutation(({ input }) => createBatch(input)),

    update: staffProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().min(1).optional(),
        trainerName: z.string().nullable().optional(),
        startDate: z.number().nullable().optional(),
        notes: z.string().nullable().optional(),
      }))
      .mutation(({ input: { id, ...data } }) => updateBatch(id, data)),

    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => deleteBatch(input.id)),

    listCandidates: staffProcedure
      .input(z.object({ batchId: z.number() }))
      .query(({ input }) => listCandidatesInBatch(input.batchId)),

    assignCandidate: staffProcedure
      .input(z.object({ batchId: z.number(), candidateId: z.number() }))
      .mutation(({ input }) => assignCandidateToBatch(input.batchId, input.candidateId)),

    removeCandidate: staffProcedure
      .input(z.object({ batchId: z.number(), candidateId: z.number() }))
      .mutation(async ({ input }) => {
        await removeCandidateFromBatch(input.batchId, input.candidateId);
        // Batch 10 (HR-11): out of training → out of the portal (unless they are already a live agent).
        const { revokeTraineePortalAccess } = await import("./db");
        await revokeTraineePortalAccess(input.candidateId);
      }),

    /** Clear a trainee's ID (retires it — it can never be reused). Manual codes are no longer accepted. */
    setTraineeCode: staffProcedure
      .input(z.object({ batchId: z.number(), candidateId: z.number(), code: z.string().nullable() }))
      .mutation(async ({ input }) => {
        if (input.code != null) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Agent IDs are generated, not typed — use Generate ID." });
        }
        const { getDb, releaseTraineeCode } = await import("./db");
        const { batchCandidates: bc } = await import("../drizzle/schema");
        const { eq, and } = await import("drizzle-orm");
        const db = await getDb();
        if (db) {
          const [cur] = await db.select({ code: bc.traineeCode }).from(bc).where(and(eq(bc.batchId, input.batchId), eq(bc.candidateId, input.candidateId))).limit(1);
          if (cur?.code) {
            const { workforceAgents, agentCredentials } = await import("../drizzle/schema");
            const [wa] = await db.select({ x: workforceAgents.id }).from(workforceAgents).where(eq(workforceAgents.traineeCode, cur.code)).limit(1);
            const [cr] = await db.select({ x: agentCredentials.id }).from(agentCredentials).where(eq(agentCredentials.traineeCode, cur.code)).limit(1);
            if (wa || cr) throw new TRPCError({ code: "CONFLICT", message: `${cur.code} is a live agent ID and cannot be cleared here.` });
            await releaseTraineeCode(cur.code);
          }
        }
        return setTraineeCode(input.batchId, input.candidateId, null);
      }),

    /**
     * Generate (or regenerate) a trainee's agent ID. Random T-NNNNN, ledger-backed: never a duplicate,
     * never a previously used code. The old code (if any) is retired for good.
     */
    assignTraineeCode: staffProcedure
      .input(z.object({ batchId: z.number(), candidateId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb, allocateTraineeCode, releaseTraineeCode } = await import("./db");
        const { batchCandidates: bc, workforceAgents, agentCredentials } = await import("../drizzle/schema");
        const { eq, and } = await import("drizzle-orm");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
        const [cur] = await db.select({ code: bc.traineeCode }).from(bc).where(and(eq(bc.batchId, input.batchId), eq(bc.candidateId, input.candidateId))).limit(1);
        if (!cur) throw new TRPCError({ code: "NOT_FOUND", message: "Trainee not in this batch" });
        if (cur.code) {
          // Once the ID is live (agent exists / has portal credentials) it is their identity — do not regenerate here.
          const [wa] = await db.select({ x: workforceAgents.id }).from(workforceAgents).where(eq(workforceAgents.traineeCode, cur.code)).limit(1);
          const [cr] = await db.select({ x: agentCredentials.id }).from(agentCredentials).where(eq(agentCredentials.traineeCode, cur.code)).limit(1);
          if (wa || cr) throw new TRPCError({ code: "CONFLICT", message: `${cur.code} is already a live agent ID (portal/Operations) and cannot be regenerated.` });
        }
        const code = await allocateTraineeCode(input.candidateId, "training");
        await setTraineeCode(input.batchId, input.candidateId, code);
        await releaseTraineeCode(cur.code);
        await auditEntry(ctx.user, "assign_trainee_code", "batch_candidate", String(input.candidateId), JSON.stringify({ batchId: input.batchId, from: cur.code, to: code }));
        return { code, previous: cur.code ?? null };
      }),

    getUsedCodes: staffProcedure.query(async () => {
      // Returns all T-codes currently in use (active agents + trainees)
      const { getDb } = await import("./db");
      const { workforceAgents, batchCandidates: bc } = await import("../drizzle/schema");
      const { isNotNull } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return { usedByActive: [], usedByTrainees: [] };
      const active = await db.select({ traineeCode: workforceAgents.traineeCode })
        .from(workforceAgents).where(isNotNull(workforceAgents.traineeCode));
      const trainees = await db.select({ traineeCode: bc.traineeCode })
        .from(bc).where(isNotNull(bc.traineeCode));
      return {
        usedByActive: active.map(a => a.traineeCode).filter(Boolean) as string[],
        usedByTrainees: trainees.map(t => t.traineeCode).filter(Boolean) as string[],
      };
    }),

    getCandidateBatch: staffProcedure
      .input(z.object({ candidateId: z.number() }))
      .query(({ input }) => getCandidateBatch(input.candidateId)),

    toggleSlackJoined: staffProcedure
      .input(z.object({ batchId: z.number(), candidateId: z.number(), value: z.boolean() }))
      .mutation(({ input }) => toggleSlackJoined(input.batchId, input.candidateId, input.value)),

  allAssignments: staffProcedure
    .query(() => getAllBatchAssignments()),
  // Bulk generate credentials for all agents in a batch
  /**
   * Generate portal passwords for a batch. SKIPS trainees who already have credentials —
   * regenerating them would silently lock out everyone already using the portal. Pass
   * force:true (behind a confirm dialog) to regenerate those too.
   */
  bulkGenerateCredentials: roleProcedure("hr", "manager")
    .input(z.object({ batchId: z.number(), force: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      const candidates = await listCandidatesInBatch(input.batchId);
      const { getAgentCredentialByCandidateId } = await import("./db");
      const results: Array<{ candidateId: number; traineeCode: string; password: string }> = [];
      let skippedExisting = 0;
      for (const c of candidates) {
        if (!c.traineeCode) continue; // skip trainees without an agent ID
        const existing = await getAgentCredentialByCandidateId(c.id);
        if (existing && !input.force) { skippedExisting++; continue; }
        const plainPassword = generatePassword(c.traineeCode);
        const passwordHash = await bcrypt.hash(plainPassword, 10);
        await upsertAgentCredential(c.id, c.traineeCode, passwordHash);
        results.push({ candidateId: c.id, traineeCode: c.traineeCode, password: plainPassword });
      }
      await auditEntry(ctx.user, "bulk_generate_credentials", "batch", String(input.batchId), JSON.stringify({ generated: results.length, skippedExisting, force: !!input.force }));
      return { generated: results.length, skippedExisting, credentials: results };
    }),
});

const candidatesRouter = router({
  list: staffProcedure.query(() => listCandidates()),

  assignmentOptions: staffProcedure.query(() => getCandidateAssignmentOptions()),

  bulkAssignClient: roleProcedure("hr", "manager")
    .input(bulkAssignClientInput)
    .mutation(({ input, ctx }) => bulkAssignClient(input, ctx.user.name ?? ctx.user.openId)),

    get: staffProcedure
      .input(z.object({ id: z.number() }))
      .query(({ input }) => getCandidateById(input.id)),

    create: staffProcedure
      .input(
        z.object({
          name: z.string().min(1),
          email: z.string().email().optional(),
          phone: z.string().optional(),
          positionApplied: z.string().optional(),
          resumeLink: z.string().optional(),
          notes: z.string().optional(),
          status: PIPELINE_STAGES_ZOD.optional(),
          age: z.number().int().min(16).max(80).optional(),
          location: z.string().optional(),
          source: z.enum(["linkedin", "email", "referral", "walk_in", "other"]).optional(),
          wave: z.number().int().min(1).optional(),
          ...candidateAssignmentFields,
        })
      )
      .mutation(async ({ input, ctx }) => {
        if (hasCandidateAssignmentPatch(input)) requireCandidateAssignmentWriteRole(ctx.user.role);
        const result = await createCandidate(input);
        const insertId = (result as unknown as { insertId: number }).insertId;
        if (insertId) {
          await logActivity({
            candidateId: insertId,
            action: "candidate_created",
            toStage: input.status ?? "applied",
            performedBy: ctx.user?.name ?? undefined,
          });
        }
        return result;
      }),

    update: staffProcedure
      .input(
        z.object({
          id: z.number(),
          name: z.string().min(1).optional(),
          email: z.string().email().optional(),
          phone: z.string().nullable().optional(),
          positionApplied: z.string().optional(),
          resumeLink: z.string().nullable().optional(),
          notes: z.string().nullable().optional(),
          meetLink: z.string().nullable().optional(),
          teamsLink: z.string().nullable().optional(),
          age: z.number().int().min(16).max(80).nullable().optional(),
          location: z.string().nullable().optional(),
          source: z.enum(["linkedin", "email", "referral", "walk_in", "other"]).nullable().optional(),
          voiceNoteRating: z.number().int().min(1).max(5).nullable().optional(),
          screeningNotes: z.string().nullable().optional(),
          wave: z.number().int().min(1).nullable().optional(),
          ...candidateAssignmentFields,
        })
      )
      .mutation(({ input, ctx }) => {
        if (hasCandidateAssignmentPatch(input)) requireCandidateAssignmentWriteRole(ctx.user.role);
        const { id, ...data } = input;
        return updateCandidate(id, data);
      }),

    updateStatus: staffProcedure
      .input(z.object({
        id: z.number(),
        status: PIPELINE_STAGES_ZOD,
        fromStage: PIPELINE_STAGES_ZOD.optional(), // kept optional for backward compat — frontend always sends it
        detail: z.string().optional(), // the notes (required when rejecting or blacklisting)
        /** Batch 47: required when the new stage is rejected or blacklisted. */
        reasonCode: z.string().max(40).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        // Batch 47 (owner decision 25 Nov 2026): nobody is rejected or blacklisted without a reason AND notes.
        if (input.status === "rejected" || input.status === "blacklisted") {
          const { decisionProblem, decisionText } = await import("../shared/decisionReasons");
          const problem = decisionProblem(input.status, input.reasonCode, input.detail);
          if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
          input.detail = decisionText(input.status, input.reasonCode!, input.detail!);
        }
        // The REAL previous stage comes from the row — the client's fromStage is
        // display-only (a stale tab used to skip or mis-log the batch cascade).
        // Audit 18 Nov 2026 (A08): blacklisting is HR / manager only everywhere — not through a stage change.
        if (input.status === "blacklisted" && !["owner", "admin", "hr", "manager"].includes(ctx.user.role)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Only HR and managers can blacklist a candidate." });
        }
        const current = await getCandidateById(input.id);
        const fromStage = (current?.status as string | undefined) ?? input.fromStage;
        // A candidate who became a LIVE agent is managed from Operations, not the
        // pipeline. Relabeling them here (e.g. "rejected"/"blacklisted") left the
        // workforce row active — portal access, payroll, headcount — while the
        // ATS claimed they were gone, and nothing could set 'hired' back.
        if (fromStage === "hired") {
          const { getDb } = await import("./db");
          const dbg = await getDb();
          if (dbg) {
            const { workforceAgents } = await import("../drizzle/schema");
            const { eq: eqOp } = await import("drizzle-orm");
            const [wf] = await dbg.select({ traineeCode: workforceAgents.traineeCode, agentStatus: workforceAgents.agentStatus })
              .from(workforceAgents).where(eqOp(workforceAgents.candidateId, input.id)).limit(1);
            if (wf && !["resigned", "terminated", "blacklisted"].includes(wf.agentStatus ?? "")) {
              throw new TRPCError({ code: "BAD_REQUEST", message: `This candidate is a live agent (${wf.traineeCode}). Use Operations (terminate / resign / blacklist) — that updates both sides.` });
            }
          }
        }
        await updateCandidateStatus(input.id, input.status);
        if (input.status === "blacklisted" && input.detail) {
          // keep the reason on the candidate record itself, like the Blacklist button does
          const { getDb: _gdb } = await import("./db");
          const _dbb = await _gdb();
          if (_dbb) {
            const { candidates: _cand } = await import("../drizzle/schema");
            const { eq: _eq } = await import("drizzle-orm");
            await _dbb.update(_cand).set({ blacklistReason: input.detail }).where(_eq(_cand.id, input.id));
          }
        }
        // Cascade: remove from batch when moving away from whatsapp_group_added OR when rejected/blacklisted
        const removeFromBatchStages = ["whatsapp_group_added"];
        const shouldRemove = (fromStage && removeFromBatchStages.includes(fromStage) && !removeFromBatchStages.includes(input.status))
          || ["rejected", "blacklisted"].includes(input.status);
        if (shouldRemove) {
          const batch = await getCandidateBatch(input.id);
          if (batch) {
            await removeCandidateFromBatch(batch.id, input.id);
          }
          // Batch 10 (HR-11): rejected / blacklisted / sent back out of training → no more portal login.
          // (Training is the last pipeline stage; someone who already has a live agent record keeps their login.)
          {
            const { revokeTraineePortalAccess } = await import("./db");
            await revokeTraineePortalAccess(input.id);
          }
        }
        await logActivity({
          candidateId: input.id,
          action: "stage_change",
          fromStage: fromStage as typeof input.fromStage,
          toStage: input.status,
          detail: input.detail,
          performedBy: ctx.user?.name ?? undefined,
        });
        return { success: true };
      }),

    /** Mark/unmark a candidate as "No Answer" (phone call not answered) */
    setSubStatus: staffProcedure
      .input(z.object({
        id: z.number(),
        subStatus: z.enum(["no_answer"]).nullable(),
      }))
      .mutation(async ({ input, ctx }) => {
        await setSubStatus(input.id, input.subStatus);
        await logActivity({
          candidateId: input.id,
          action: "stage_change",
          detail: input.subStatus === "no_answer" ? "Marked as No Answer" : "No Answer cleared",
          performedBy: ctx.user?.name ?? undefined,
        });
        return { success: true };
      }),

    /** Increment call attempt counter — for candidates in no_answer stage */
    incrementCallAttempt: staffProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const row = await getCandidateById(input.id);
        if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Candidate not found" });
        const prev = (row as Record<string, unknown>).callAttempts as number ?? 0;
        const next = prev + 1;
        await updateCandidate(input.id, { callAttempts: next });
        // If not already in no_answer, move them there
        if (row.status !== "no_answer") {
          await updateCandidateStatus(input.id, "no_answer");
        }
        await logActivity({
          candidateId: input.id,
          action: "stage_change",
          detail: `Call attempt #${next} — no answer`,
          performedBy: ctx.user?.name ?? undefined,
        });
        return { success: true, callAttempts: next };
      }),

    delete: roleProcedure("hr", "manager")
      .input(z.object({ id: z.number().int().positive() })) // A02: never the synthetic id 0 that management records share
      .mutation(async ({ ctx, input }) => {
        // A candidate promoted to Operations is deleted through the workforce
        // force-delete flow (payroll guard + full cascade), never from the pipeline.
        const { getDb } = await import("./db");
        const db = await getDb();
        if (db) {
          const { workforceAgents } = await import("../drizzle/schema");
          const { eq } = await import("drizzle-orm");
          const [wf] = await db.select({ traineeCode: workforceAgents.traineeCode })
            .from(workforceAgents).where(eq(workforceAgents.candidateId, input.id)).limit(1);
          if (wf) throw new TRPCError({ code: "BAD_REQUEST", message: `This candidate is in Operations (${wf.traineeCode}). Remove them from Workforce first.` });
        }
        await deleteCandidate(input.id);
        await auditEntry(ctx.user, "delete_candidate", "candidate", String(input.id), undefined);
        return { success: true };
      }),
    blacklist: roleProcedure("hr", "manager")
      .input(z.object({ id: z.number(), reason: z.string().min(1), reasonCode: z.string().max(40).optional() }))
      .mutation(async ({ input, ctx }) => {
        // Batch 47: a reason from the list AND notes — `reason` carries the notes.
        {
          const { decisionProblem, decisionText } = await import("../shared/decisionReasons");
          const problem = decisionProblem("blacklisted", input.reasonCode, input.reason);
          if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
          input.reason = decisionText("blacklisted", input.reasonCode!, input.reason);
        }
        // Same guard as updateStatus: a live agent is blacklisted from Operations
        // (full cascade: status, credentials, sessions, candidate label) — doing
        // it here would blacklist the ATS label while the agent stays active.
        {
          const { getDb } = await import("./db");
          const dbg = await getDb();
          if (dbg) {
            const { workforceAgents } = await import("../drizzle/schema");
            const { eq: eqOp } = await import("drizzle-orm");
            const [wf] = await dbg.select({ traineeCode: workforceAgents.traineeCode, agentStatus: workforceAgents.agentStatus })
              .from(workforceAgents).where(eqOp(workforceAgents.candidateId, input.id)).limit(1);
            if (wf && !["resigned", "terminated", "blacklisted"].includes(wf.agentStatus ?? "")) {
              throw new TRPCError({ code: "BAD_REQUEST", message: `This candidate is a live agent (${wf.traineeCode}). Blacklist them from Operations instead — that updates both sides.` });
            }
          }
        }
        await blacklistCandidate(input.id, input.reason);
        await logActivity({
          candidateId: input.id,
          action: "stage_change",
          toStage: "blacklisted",
          detail: input.reason,
          performedBy: ctx.user?.name ?? undefined,
        });
        return { success: true };
      }),

    bulkImport: staffProcedure
      .input(
        z.array(
          z.object({
            name: z.string().min(1),
            email: z.string().optional(),
            phone: z.string().optional(),
            positionApplied: z.string().optional(),
            resumeLink: z.string().optional(),
            notes: z.string().optional(),
            age: z.number().int().min(16).max(80).optional(),
            location: z.string().optional(),
            source: z.enum(["linkedin", "email", "referral", "walk_in", "other"]).optional(),
            wave: z.number().int().min(1).optional(),
            targetClientId: z.number().int().positive().optional(),
          })
        ).max(500)
      )
      .mutation(async ({ input, ctx }) => {
        // Batch 70 (audit F06): a client column in the file is a client assignment — the same rule as everywhere
        // else (HR, managers, owner/admin), and only to a client that exists and is active.
        const clientIds = Array.from(new Set(input.map(r => r.targetClientId).filter((v): v is number => v != null)));
        if (clientIds.length) {
          try { requireCandidateAssignmentWriteRole(ctx.user.role); }
          catch { throw new TRPCError({ code: "FORBIDDEN", message: "This file assigns candidates to a client. Only HR, managers or the owner can do that — remove the client column and import again, or ask one of them to import it. Nothing was imported." }); }
          const { getDb } = await import("./db");
          const { clients } = await import("../drizzle/schema");
          const { inArray } = await import("drizzle-orm");
          const db = await getDb();
          if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
          const found = (await db.select({ id: clients.id, name: clients.name, isActive: clients.isActive }).from(clients).where(inArray(clients.id, clientIds))).filter(c => clientIds.includes(c.id));
          for (const id of clientIds) {
            const c = found.find(x => x.id === id);
            if (!c) throw new TRPCError({ code: "BAD_REQUEST", message: `The file points to a client that does not exist (id ${id}). Nothing was imported.` });
            if (!c.isActive) throw new TRPCError({ code: "BAD_REQUEST", message: `${c.name} is not an active client, so candidates cannot be assigned to it. Nothing was imported.` });
          }
        }
        return bulkInsertCandidates(input);
      }),

    /** Check if a phone number already exists — used for duplicate prevention */
    checkDuplicate: staffProcedure
      .input(z.object({ phone: z.string() }))
      .query(({ input }) => checkDuplicateByPhone(input.phone)),

    /** Returns all candidates whose phone matches a previously rejected candidate */
    reApplicants: staffProcedure
      .query(() => getReApplicants()),

    /** Upload a CV file and attach it to a candidate */
    uploadCv: staffProcedure
      .input(
        z.object({
          id: z.number(),
          fileBase64: z.string(),   // base64-encoded file content
          fileName: z.string(),
          mimeType: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        const { storagePut } = await import("./storage");
        // Same validation as every other upload: MIME whitelist + magic bytes + cap.
        const { buf: buffer, ext } = validateUpload(input.fileBase64, input.mimeType, { maxBytes: 10 * 1024 * 1024 });
        const key = `cvs/${input.id}-${Date.now()}.${ext}`;
        const { url } = await storagePut(key, buffer, input.mimeType);
        await updateCandidate(input.id, { cvUrl: url, cvFileName: input.fileName });
        return { url, fileName: input.fileName };
      }),

    /** Remove CV attachment from a candidate */
  removeCv: staffProcedure
    .input(z.object({ id: z.number() }))
    .mutation(({ input }) => updateCandidate(input.id, { cvUrl: null, cvFileName: null })),
});

const activityRouter = router({
    list: staffProcedure
      .input(z.object({ candidateId: z.number() }))
      .query(({ input }) => listActivityByCandidateId(input.candidateId)),

  listAll: staffProcedure
    .input(z.object({ limit: z.number().optional() }))
    .query(({ input }) => listAllActivity(input.limit ?? 200)),
});

const notesRouter = router({
    list: staffProcedure
      .input(z.object({ candidateId: z.number() }))
      .query(({ input }) => listNotesByCandidateId(input.candidateId)),

  add: staffProcedure
    .input(
      z.object({
        candidateId: z.number(),
        stage: PIPELINE_STAGES_ZOD,
        note: z.string().min(1),
        recruiterName: z.string().optional(),
      })
    )
    .mutation(({ input, ctx }) =>
      addStageNote({
        ...input,
        recruiterName: input.recruiterName ?? ctx.user?.name ?? undefined,
      })
    ),
});

const interviewsRouter = router({
    listByCandidate: staffProcedure
      .input(z.object({ candidateId: z.number() }))
      .query(({ input }) => listInterviewsByCandidateId(input.candidateId)),

    schedule: staffProcedure
      .input(
        z.object({
          candidateId: z.number(),
          scheduledAt: z.number(), // UTC ms
          location: z.string().optional(),
          interviewerName: z.string().optional(),
          notes: z.string().optional(),
          recruiterEmail: z.string().email().optional(),
          candidateName: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        await createInterview({
          candidateId: input.candidateId,
          scheduledAt: input.scheduledAt,
          location: input.location,
          interviewerName: input.interviewerName,
          notes: input.notes,
        });

        // Scheduling an interview IS the stage change — move the candidate and
        // log it, so the pipeline and the activity feed reflect reality.
        try {
          const cand = await getCandidateById(input.candidateId);
          if (cand && !["interview_scheduled", "accepted", "whatsapp_group_added", "hired", "rejected", "blacklisted"].includes(String(cand.status))) {
            await updateCandidateStatus(input.candidateId, "interview_scheduled");
            await logActivity({
              candidateId: input.candidateId,
              action: "stage_change",
              fromStage: cand.status as Parameters<typeof logActivity>[0]["fromStage"],
              toStage: "interview_scheduled",
              detail: `Interview scheduled for ${new Date(input.scheduledAt).toLocaleString("en-GB", { timeZone: "Africa/Cairo" })} (Cairo)`,
              performedBy: ctx.user?.name ?? undefined,
            });
          } else {
            await logActivity({
              candidateId: input.candidateId,
              action: "note",
              detail: `Interview scheduled for ${new Date(input.scheduledAt).toLocaleString("en-GB", { timeZone: "Africa/Cairo" })} (Cairo)`,
              performedBy: ctx.user?.name ?? undefined,
            });
          }
        } catch (e) { console.warn("[interviews] stage/activity update failed:", e); }

        // Send email notification to recruiter
        const recruiterEmail = input.recruiterEmail ?? ctx.user?.email ?? undefined;
        if (recruiterEmail) {
          try {
            await sendInterviewNotification({
              recruiterEmail,
              candidateName: input.candidateName ?? "Candidate",
              scheduledAt: input.scheduledAt,
              location: input.location,
              notes: input.notes,
            });
          } catch (err) {
            console.error("[Email] Failed to send interview notification:", err);
          }
        }

        return { success: true };
      }),
});

const dashboardRouter = router({
    /**
     * Batch 57 (owner request 2 Dec 2026): how many employees the company has, and how that changed month by month.
     * Everyone on the books counts — agents, team leads and management — demo accounts never.
     */
    headcount: roleProcedure("hr", "manager", "ops_manager", "finance")
      .input(z.object({ months: z.number().int().min(1).max(36).default(12) }).optional())
      .query(async ({ input }) => {
        const { getDb } = await import("./db");
        const { workforceAgents, campaigns, clients, teams, agentSeparations, auditLog } = await import("../drizzle/schema");
        const { headcountSeries, isFormerStatus } = await import("@shared/headcount");
        const { eq: eqAction } = await import("drizzle-orm");
        const cairoDateKey = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
        const [rows, campRows, clientRows, teamRows, sepRows, rehireRows] = await Promise.all([
          db.select({
            id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, agentStatus: workforceAgents.agentStatus,
            employeeType: workforceAgents.employeeType, isDemo: workforceAgents.isDemo, joinDate: workforceAgents.joinDate, createdAt: workforceAgents.createdAt,
            campaignId: workforceAgents.campaignId, teamId: workforceAgents.teamId,
          }).from(workforceAgents),
          db.select({ id: campaigns.id, clientId: campaigns.clientId }).from(campaigns),
          db.select({ id: clients.id, name: clients.name }).from(clients),
          db.select({ id: teams.id, name: teams.name, isActive: teams.isActive }).from(teams),
          db.select({ agentCode: agentSeparations.agentCode, lastWorkingDay: agentSeparations.lastWorkingDay, effectiveAt: agentSeparations.effectiveAt, appliedAt: agentSeparations.appliedAt }).from(agentSeparations),
          // Batch 63 (re-audit F07): the day someone was taken back is in the audit log ("rehire_agent").
          db.select({ targetId: auditLog.targetId, createdAt: auditLog.createdAt, action: auditLog.action }).from(auditLog).where(eqAction(auditLog.action, "rehire_agent")),
        ]);
        const todayKey = cairoDateKey(Date.now());
        const dayOf = (ms: number | Date | null | undefined) => (ms == null ? null : cairoDateKey(typeof ms === "number" ? ms : new Date(ms).getTime()));
        // Exits that really took effect (a scheduled resignation that has not been applied is not an exit yet).
        // For someone who is a leaver TODAY every recorded exit counts, as before.
        const exitsOf = new Map<string, string[]>();
        const statusOf = new Map(rows.map(r => [r.traineeCode, r.agentStatus]));
        for (const sp of sepRows) {
          if (sp.appliedAt == null && !isFormerStatus(statusOf.get(sp.agentCode))) continue;
          const d = sp.lastWorkingDay ?? dayOf(sp.effectiveAt) ?? dayOf(sp.appliedAt);
          if (d) exitsOf.set(sp.agentCode, [...(exitsOf.get(sp.agentCode) ?? []), d]);
        }
        const returnsOf = new Map<string, string[]>();
        for (const r of rehireRows) {
          const d = r.action === "rehire_agent" && r.targetId ? dayOf(r.createdAt as unknown as Date) : null;
          if (d && r.targetId) returnsOf.set(r.targetId, [...(returnsOf.get(r.targetId) ?? []), d]);
        }
        const real = rows.filter(r => !r.isDemo);
        const people = real.map(r => ({
          code: r.traineeCode, name: r.fullName, status: r.agentStatus,
          startKey: dayOf(r.joinDate) ?? dayOf(r.createdAt) ?? todayKey,
          startIsGuess: r.joinDate == null,
          leftKey: null,
          exits: exitsOf.get(r.traineeCode) ?? [],
          returns: returnsOf.get(r.traineeCode) ?? [],
        }));
        const series = headcountSeries(people, { todayKey, months: input?.months ?? 12 });

        const clientOfCampaign = new Map(campRows.map(c => [c.id, c.clientId]));
        const clientName = new Map(clientRows.map(c => [c.id, c.name]));
        const teamName = new Map(teamRows.filter(t => t.isActive).map(t => [t.id, t.name]));
        // Batch 63 (re-audit F07): someone whose first day is still ahead is PLANNED, not working now.
        const planned = new Set(series.plannedStarters.map(p => p.code));
        const working = real.filter(r => r.agentStatus === "active" && !planned.has(r.traineeCode));
        const onHold = real.filter(r => (r.agentStatus === "frozen" || r.agentStatus === "inactive") && !planned.has(r.traineeCode));
        const kind = (t: string | null) => (t === "agent" || !t ? "agents" : t === "team_lead" ? "teamLeads" : "management");
        const byType = { agents: 0, teamLeads: 0, management: 0 };
        const groups = new Map<string, { client: string; team: string; count: number }>();
        for (const r of working) {
          byType[kind(r.employeeType)]++;
          const cid = r.campaignId != null ? clientOfCampaign.get(r.campaignId) : null;
          const client = kind(r.employeeType) === "management" ? "Management" : cid != null ? (clientName.get(cid) ?? "No client") : "No client";
          const team = kind(r.employeeType) === "management" ? "—" : (r.teamId != null ? teamName.get(r.teamId) : undefined) ?? "Tanis";
          const key = `${client}\u0000${team}`;
          const g = groups.get(key) ?? { client, team, count: 0 };
          g.count++; groups.set(key, g);
        }
        // Anything unusual is said, never hidden (owner rule).
        const names = (list: Array<{ code: string; name: string | null }>) => list.slice(0, 15).map(p => `${p.name ?? "?"} (${p.code})`).join(", ") + (list.length > 15 ? ` and ${list.length - 15} more` : "");
        const warnings: string[] = [];
        if (series.unknownLeft.length) warnings.push(`${series.unknownLeft.length} former employee${series.unknownLeft.length === 1 ? " has" : "s have"} no last working day, so the monthly history leaves them out: ${names(series.unknownLeft)}.`);
        if (series.guessedStart.length) warnings.push(`${series.guessedStart.length} employee${series.guessedStart.length === 1 ? " has" : "s have"} no join date. The day their record was created is used instead — type the real date on their profile if it differs: ${names(series.guessedStart)}.`);
        if (series.guessedReturn.length) warnings.push(`${series.guessedReturn.length} employee${series.guessedReturn.length === 1 ? "" : "s"} left and came back, and the day they came back is not recorded. The day after their last working day is used: ${names(series.guessedReturn)}.`);
        return {
          asOf: todayKey,
          working: working.length, onHold: onHold.length, byType,
          plannedStarters: series.plannedStarters.map(p => ({ code: p.code, name: p.name, startKey: p.startKey })).sort((a, b) => a.startKey.localeCompare(b.startKey)),
          groups: Array.from(groups.values()).sort((a, b) => a.client.localeCompare(b.client) || a.team.localeCompare(b.team)),
          months: series.months, warnings,
        };
      }),

    pipelineCounts: staffProcedure
      .input(z.object({ period: z.enum(["week", "month", "all"]).default("month") }))
      .query(({ input }) => getPipelineCounts(input.period)),

    kpis: staffProcedure
      .input(z.object({ period: z.enum(["week", "month", "all"]).default("month") }))
      .query(async ({ input }) => {
        const { period } = input;
        const now = Date.now();
        let sinceMs = 0;
        if (period === "week") sinceMs = now - 7 * 24 * 60 * 60 * 1000;
        else if (period === "month") sinceMs = now - 30 * 24 * 60 * 60 * 1000;

        // Turnover rate: always computed for the current calendar month
        const monthStart = new Date();
        monthStart.setDate(1);
        monthStart.setHours(0, 0, 0, 0);
        const monthStartMs = monthStart.getTime();
        const [newCandidates, scheduledInterviews, pipelineCounts, avgTimeToHire, turnoverData] =
          await Promise.all([
            getCandidatesAddedSince(sinceMs),
            getInterviewsScheduledSince(sinceMs),
            getPipelineCounts(period),
            getAvgTimeToHire(sinceMs),
            getTurnoverRate(),
          ]);

        const totalInPipeline = pipelineCounts.reduce((sum, p) => sum + p.count, 0);
        const appliedCount = pipelineCounts.find((p) => p.status === "applied")?.count ?? 0;
        const whatsappCount = pipelineCounts.find((p) => p.status === "whatsapp_sent")?.count ?? 0;
        const voiceNoteCount = pipelineCounts.find((p) => p.status === "voice_note_reviewed")?.count ?? 0;
        const interviewCount = pipelineCounts.find((p) => p.status === "interview_scheduled")?.count ?? 0;
        const acceptedCount = pipelineCounts.find((p) => p.status === "accepted")?.count ?? 0;
        const whatsappGroupCount = pipelineCounts.find((p) => p.status === "whatsapp_group_added")?.count ?? 0;
        // no_answer is now a real pipeline stage — count from pipelineCounts like all other stages
        const noAnswerCount = pipelineCounts.find((p) => p.status === "no_answer")?.count ?? 0;
        // Rejected/blacklisted: always fetch all-time counts (not period-filtered)
        const allTimeCounts = period !== "all" ? await getPipelineCounts("all") : pipelineCounts;
        const rejectedCount = allTimeCounts.find((p) => p.status === "rejected")?.count ?? 0;
        const blacklistedCount = allTimeCounts.find((p) => p.status === "blacklisted")?.count ?? 0;

        // Conversion rate: Applied → Accepted among candidates still in play.
        // Sum the ACTIVE stages of the SAME period — subtracting all-time
        // rejected/blacklisted from a period total went negative, and it kept
        // hired/resigned/terminated rows in the denominator.
        const ACTIVE_STAGES = new Set(["applied", "whatsapp_sent", "no_answer", "voice_note_reviewed", "interview_scheduled", "accepted", "whatsapp_group_added"]);
        const activeTotal = pipelineCounts.filter(p => ACTIVE_STAGES.has(String(p.status))).reduce((sum, p) => sum + p.count, 0);
        const conversionRate = activeTotal > 0 ? Math.round((acceptedCount + whatsappGroupCount) / activeTotal * 100) : 0;

        // WhatsApp response rate: whatsapp_sent+ / applied+
        // Batch 49 (audit N08): numerator and denominator are the SAME period. Adding all-time rejections to a
        // period's candidates produced figures like 1,050%.
        const periodRejected = pipelineCounts.find((p) => p.status === "rejected")?.count ?? 0;
        const respondedToWhatsApp = whatsappCount + noAnswerCount + voiceNoteCount + interviewCount + acceptedCount + whatsappGroupCount + periodRejected;
        const whatsappResponseRate = newCandidates > 0 ? Math.min(100, Math.round(respondedToWhatsApp / newCandidates * 100)) : 0;

        // Voice note pass rate
        // Batch 63 (re-audit F04): the rate exists whenever its OWN denominator has people in it. It used to be
        // switched off when nobody was still waiting at the earlier stage — so ten accepted candidates showed 0%.
        // With nobody to measure, the answer is "no data" (null), not 0%.
        const passed = voiceNoteCount + interviewCount + acceptedCount + whatsappGroupCount;
        const voiceNotePassRate = whatsappCount + passed > 0 ? Math.round(passed / (whatsappCount + passed) * 100) : null;

        // Interview show rate (those who reached interview stage)
        const showed = interviewCount + acceptedCount + whatsappGroupCount;
        const interviewShowRate = voiceNoteCount + showed > 0 ? Math.round(showed / (voiceNoteCount + showed) * 100) : null;

        return {
          // Top cards
          totalInPipeline,
          newCandidates,
          whatsappGroupAdded: whatsappGroupCount,
          avgTimeToHireDays: avgTimeToHire,
          // Rates
          conversionRate,
          whatsappResponseRate,
          voiceNotePassRate,
          interviewShowRate,
          // Stage counts for funnel
          stageCounts: {
            applied: appliedCount,
            whatsapp_sent: whatsappCount,
            no_answer: noAnswerCount,
            voice_note_reviewed: voiceNoteCount,
            interview_scheduled: interviewCount,
            accepted: acceptedCount,
            whatsapp_group_added: whatsappGroupCount,
            rejected: rejectedCount,
            blacklisted: blacklistedCount,
          },
          // Scheduled interviews
          scheduledInterviews,
          // Turnover rate: (separations this month / avg headcount) * 100
          turnoverRate: turnoverData.rate,
          turnoverSeparations: turnoverData.separationsThisMonth,
          turnoverHeadcount: turnoverData.currentHeadcount,
        };
      }),
  /** Operational snapshot for the dashboard: money this cycle vs last, quality/
   *  adherence flags, OT + coaching spend, and logout repeat-offenders.
   *  Cycle runs the 26th → 25th, matching payroll. */
  opsSnapshot: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const { and, gte, lte, eq } = await import("drizzle-orm");
    const db = await getDb();
    const empty = {
      cycleKey: "", prevCycleKey: "",
      revenue: 0, profit: 0, prevRevenue: 0, prevProfit: 0,
      violationsToday: 0, violationsCycle: 0, repeatOffenders: [] as { crdts: string; alias: string | null; n: number }[],
      otHours: 0, otEgp: 0, coachingHours: 0, coachingEgp: 0,
      logoutFlags: [] as { crdts: string; alias: string | null; n: number; level: "warn" | "danger" }[],
    };
    if (!db) return empty;
    const { cycleStats, agentViolations, cycleOT, coachingSessions, clientLogouts, workforceAgents } = await import("../drizzle/schema");

    // ONE cycle definition (server/_core/time.ts): 26th→25th, named after the END month, business-time "today".
    const { businessDateKey, cycleKeyFor, cycleDateRangeFor } = await import("./_core/time");
    const todayIso = businessDateKey();
    const cycleKey = cycleKeyFor(todayIso);
    const [cy, cm] = cycleKey.split("-").map(Number);
    const prevCycleKey = `${cm === 1 ? cy - 1 : cy}-${String(cm === 1 ? 12 : cm - 1).padStart(2, "0")}`;
    const cycleStartIso = cycleDateRangeFor(cycleKey).from;

    const [stats, prevStats, viol, ot, coaching, logouts, agents] = await Promise.all([
      db.select().from(cycleStats).where(eq(cycleStats.cycleKey, cycleKey)),
      db.select().from(cycleStats).where(eq(cycleStats.cycleKey, prevCycleKey)),
      db.select().from(agentViolations).where(and(gte(agentViolations.date, cycleStartIso), lte(agentViolations.date, todayIso))).then(rows => rows.filter(v => v.status !== "rejected")) /* Batch 10 (OPS-05): a rejected violation is not an offence */,
      db.select().from(cycleOT).where(and(eq(cycleOT.cycleKey, cycleKey), eq(cycleOT.status, "approved"))),
      db.select().from(coachingSessions).where(and(eq(coachingSessions.cycleKey, cycleKey), eq(coachingSessions.status, "approved"))),
      db.select().from(clientLogouts).where(eq(clientLogouts.cycleKey, cycleKey)),
      db.select().from(workforceAgents),
    ]);

    const n = (v: unknown) => Number(v || 0);
    const sum = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((s, r) => s + f(r), 0);
    const aliasOf = new Map(agents.map(a => [a.crdts ?? "", a.alias || a.fullName || a.crdts]));

    // Agents flagged 3+ times this cycle — the ones worth coaching.
    const byAgent = new Map<string, number>();
    viol.forEach(v => { if (v.crdts) byAgent.set(v.crdts, (byAgent.get(v.crdts) ?? 0) + 1); });
    const repeatOffenders = Array.from(byAgent.entries())
      .filter(([, c]) => c >= 3)
      .sort((a, b) => b[1] - a[1])
      .map(([crdts, c]) => ({ crdts, alias: aliasOf.get(crdts) ?? null, n: c }));

    // Logouts: 4+ in a cycle is the danger line, 3 is the early warning.
    const byLogout = new Map<string, number>();
    logouts.forEach(l => byLogout.set(l.crdts, (byLogout.get(l.crdts) ?? 0) + 1));
    const logoutFlags = Array.from(byLogout.entries())
      .filter(([, c]) => c >= 3)
      .sort((a, b) => b[1] - a[1])
      .map(([crdts, c]) => ({ crdts, alias: aliasOf.get(crdts) ?? null, n: c, level: (c >= 4 ? "danger" : "warn") as "warn" | "danger" }));

    return {
      cycleKey, prevCycleKey,
      revenue: sum(stats, s => n(s.revenue)), profit: sum(stats, s => n(s.profit)),
      prevRevenue: sum(prevStats, s => n(s.revenue)), prevProfit: sum(prevStats, s => n(s.profit)),
      violationsToday: viol.filter(v => v.date === todayIso).length,
      violationsCycle: viol.length,
      repeatOffenders,
      otHours: sum(ot, o => n(o.hours)), otEgp: sum(ot, o => n(o.egpAmount)),
      coachingHours: sum(coaching, c => n(c.coachingHours)), coachingEgp: sum(coaching, c => n(c.bonusAmount)),
      logoutFlags,
    };
  }),

  // Overview: pending deletion count + recent separations
  overview: staffProcedure
    .query(async () => {
      const pending = await getPendingDeletionAgents();
      return {
        pendingDeletionCount: pending.length,
        pendingDeletionAgents: pending,
      };
    }),
});

/// ─── Agent Portal Router ─────────────────────────────────────────────────────
const AGENT_COOKIE = "tanis_agent_session";
// Helper: parse a named cookie from req.headers.cookie (no cookie-parser needed)
// Portal lock: ONE truth in _core/portalLock (DB-backed, 30s cache) shared with
// agentAuth session resolution and /api/portal-status.
async function isPortalLocked(): Promise<{ locked: boolean; message: string }> {
  const { getPortalLock } = await import("./_core/portalLock");
  return getPortalLock();
}

/** Validate a base64-uploaded file: size cap, MIME whitelist, magic-byte sniff.
 *  Returns the buffer + a server-chosen safe extension. Mirrors /api/upload-doc. */
const UPLOAD_MIME_EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png",
  "image/webp": "webp", "image/gif": "gif", "application/pdf": "pdf",
};
function validateUpload(fileBase64: string, mimeType: string, opts: { maxBytes: number; imagesOnly?: boolean }) {
  const mime = mimeType.toLowerCase();
  const ext = UPLOAD_MIME_EXT[mime];
  if (!ext || (opts.imagesOnly && ext === "pdf")) {
    throw new TRPCError({ code: "BAD_REQUEST", message: opts.imagesOnly ? "Only JPEG, PNG, WebP or GIF images are allowed." : "Only JPEG, PNG, WebP, GIF or PDF files are allowed." });
  }
  const buf = Buffer.from(fileBase64, "base64");
  if (buf.length === 0) throw new TRPCError({ code: "BAD_REQUEST", message: "Empty file." });
  if (buf.length > opts.maxBytes) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `File too large (max ${Math.round(opts.maxBytes / (1024 * 1024))}MB).` });
  }
  // Never trust the client's MIME: sniff the magic bytes.
  const hex = buf.subarray(0, 4).toString("hex");
  const magicOk =
    ext === "jpg"  ? hex.startsWith("ffd8ff") :
    ext === "png"  ? hex === "89504e47" :
    ext === "gif"  ? hex.startsWith("474946") :
    ext === "webp" ? buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP" :
    ext === "pdf"  ? buf.subarray(0, 5).toString("ascii") === "%PDF-" : false;
  if (!magicOk) throw new TRPCError({ code: "BAD_REQUEST", message: "File content does not match its type." });
  return { buf, ext };
}

/** Cryptographically random one-time password: <code>-<6 chars, no ambiguous glyphs>. */
function generatePassword(traineeCode: string): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) out += alphabet[bytes[i] % alphabet.length];
  return `${traineeCode}-${out}`;
}

/** Agent-facing: an agent's OWN adherence / quality / coaching / OT records.
 *  Pushed nightly from the sheets — DISPLAY ONLY, no payroll effect. */
const agentMyRecordsProcedure = agentProcedure.query(async ({ ctx }) => {
  const empty = { adherence: [], quality: [], coaching: [], ot: [] };
  const traineeCode = ctx.agent.traineeCode;

  const { getDb } = await import("./db");
  const { eq, or, desc } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) return empty;
  const { workforceAgents, agentViolations, cycleOT, coachingSessions } = await import("../drizzle/schema");

  const [wf] = await db.select().from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode));
  const crdts = wf?.crdts || traineeCode;

  const [viol, ot, coaching] = await Promise.all([
    db.select().from(agentViolations)
      .where(or(eq(agentViolations.crdts, crdts), eq(agentViolations.agentCode, traineeCode)))
      .orderBy(desc(agentViolations.date)),
    db.select().from(cycleOT).where(eq(cycleOT.crdts, crdts)).orderBy(desc(cycleOT.date)),
    db.select().from(coachingSessions).where(eq(coachingSessions.crdts, crdts)).orderBy(desc(coachingSessions.sessionDate)),
  ]);

  return {
    adherence: viol.filter(v => v.category === "attendance"),
    quality: viol.filter(v => v.category === "quality"),
    coaching,
    ot,
  };
});

const agentRouter = router({
  // The agent's own adherence / quality / coaching / OT (synced from the sheets)
  myRecords: agentMyRecordsProcedure,
  // Generate credentials for a candidate — called by admin from CandidateDetail
  generateCredentials: roleProcedure("manager", "hr")
    .input(z.object({ candidateId: z.number(), traineeCode: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      await assertPortalLoginAllowed(ctx.user.role, input.traineeCode); // Batch 31
      const plainPassword = generatePassword(input.traineeCode);
      const passwordHash = await bcrypt.hash(plainPassword, 10);
      await upsertAgentCredential(input.candidateId, input.traineeCode, passwordHash);
      await revokeAgentSessions(input.traineeCode); // any old session dies with the old password
      await auditEntry(ctx.user, "generate_credentials", "agent", input.traineeCode, "{}");
      // Return plain password ONCE — admin must share it with agent
      return { traineeCode: input.traineeCode, password: plainPassword };
    }),

  // Check if credentials exist for a candidate
  hasCredentials: staffProcedure
    .input(z.object({ candidateId: z.number() }))
    .query(async ({ input }) => {
      const cred = await getAgentCredentialByCandidateId(input.candidateId);
      return {
        exists: !!cred,
        traineeCode: cred?.traineeCode ?? null,
        mustChangePassword: cred?.mustChangePassword ?? null,
        firstLoginAt: cred?.firstLoginAt ?? null,
        lastLoginAt: cred?.lastLoginAt ?? null,
        passwordResetAt: cred?.passwordResetAt ?? null,
      };
    }),

  // Agent login — public procedure (no admin auth needed)
  login: publicProcedure
    .input(z.object({ traineeCode: z.string().min(1), password: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      // Global portal lock — check env AND DB setting
      const { locked: _isLocked, message: _lockMsg } = await isPortalLocked();
      if (_isLocked) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: _lockMsg || "The agent portal is temporarily locked. Please contact your manager.",
        });
      }
      // Lockout is keyed on code+IP so a stranger hammering a code cannot lock the real agent out.
      const _loginIp = (ctx.req.ip ?? ctx.req.headers["x-forwarded-for"] ?? "?").toString().split(",")[0].trim();
      const _lockKey = `${input.traineeCode}|${_loginIp}`;
      const lockoutStatus = await isLockedOut(_lockKey, "agent");
      if (lockoutStatus.locked) {
        const remainingMins = Math.ceil(lockoutStatus.remainingMs / 60000);
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `Account locked due to too many failed attempts. Try again in ${remainingMins} minute${remainingMins !== 1 ? "s" : ""}.`,
        });
      }
      const cred = await getAgentCredentialByTraineeCode(input.traineeCode);
      if (!cred) {
        await recordFailedLogin(_lockKey, "agent", _loginIp);
        const attempts = await countRecentFailedLogins(_lockKey, "agent");
        const remaining = Math.max(0, 5 - attempts);
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: remaining > 0
            ? `Invalid Trainee ID or password. ${remaining} attempt${remaining !== 1 ? "s" : ""} remaining.`
            : "Invalid Trainee ID or password.",
        });
      }
      const valid = await bcrypt.compare(input.password, cred.passwordHash);
      if (!valid) {
        await recordFailedLogin(_lockKey, "agent", _loginIp);
        const attempts = await countRecentFailedLogins(_lockKey, "agent");
        const remaining = Math.max(0, 5 - attempts);
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: remaining > 0
            ? `Invalid Trainee ID or password. ${remaining} attempt${remaining !== 1 ? "s" : ""} remaining.`
            : "Account locked. Too many failed attempts.",
        });
      }
      // Password is right — NOW the status gate (saying "no longer active" before the password
      // check let anyone probe which codes exist). Frozen / notice-period agents keep portal
      // access (owner's decision); only the terminal statuses are blocked.
      {
        const { getDb: _lgGdb } = await import("./db");
        const { eq: _lgEq } = await import("drizzle-orm");
        const _lgDb = await _lgGdb();
        if (_lgDb) {
          const { workforceAgents: _lgWa } = await import("../drizzle/schema");
          const [_lgAgent] = await _lgDb.select({ agentStatus: _lgWa.agentStatus })
            .from(_lgWa).where(_lgEq(_lgWa.traineeCode, input.traineeCode)).limit(1);
          if (_lgAgent?.agentStatus && ["resigned", "terminated", "blacklisted"].includes(_lgAgent.agentStatus)) {
            throw new TRPCError({ code: "FORBIDDEN", message: "This account is no longer active. Please contact HR." });
          }
          // Owner decision 18 Nov 2026: frozen agents have no portal access (agents working a notice keep it).
          if (_lgAgent?.agentStatus === "frozen") {
            throw new TRPCError({ code: "FORBIDDEN", message: "Your account is frozen. Please contact HR." });
          }
        }
      }
      // Successful login — clear failed attempts
      await clearLoginAttempts(_lockKey, "agent");
      // Track first login and last login timestamps
      {
        const { getDb } = await import("./db");
        const { eq: eqOp } = await import("drizzle-orm");
        const db = await getDb();
        if (db) {
          const { agentCredentials } = await import("../drizzle/schema");
          const now = Date.now();
          await db.update(agentCredentials)
            .set({
              lastLoginAt: now,
              ...(cred.firstLoginAt == null ? { firstLoginAt: now } : {}),
            })
            .where(eqOp(agentCredentials.candidateId, cred.candidateId));
        }
      }
      // Only a successful NEW login starts a versioned, absolute 24-hour session.
      const sessionDeadline = (Math.floor(Date.now() / 1000) + AGENT_SESSION_SECONDS) * 1000;
      const token = signAgentSessionToken(
        { candidateId: cred.candidateId, traineeCode: cred.traineeCode }, sessionDeadline,
      );
      const agentCookieOpts = getSessionCookieOptions(ctx.req);
      ctx.res.cookie(AGENT_COOKIE, token, {
        ...agentCookieOpts,
        maxAge: agentSessionRemainingMs(sessionDeadline),
      });
      return { success: true, traineeCode: cred.traineeCode, candidateId: cred.candidateId, mustChangePassword: cred.mustChangePassword };
    }),

  // Reset agent password — admin only, generates a new random password
  // Batch 67 (owner decision 11 Dec 2026): operations managers and team leads reset a portal password, like HR.
  resetPassword: roleProcedure("manager", "hr", "ops_manager", "team_lead")
    .input(z.object({ candidateId: z.number().optional(), traineeCode: z.string().optional(), crdts: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      // Look up credentials by traineeCode first (more reliable for Operations agents),
      // fall back to candidateId for legacy Training-flow agents
      let cred = input.traineeCode
        ? await getAgentCredentialByTraineeCode(input.traineeCode)
        : input.candidateId
          ? await getAgentCredentialByCandidateId(input.candidateId)
          : null;

      let resolvedTraineeCode = input.traineeCode ?? cred?.traineeCode;
      let resolvedCandidateId = input.candidateId ?? cred?.candidateId ?? 0;

      // If still no traineeCode, try to look up from workforce table by crdts
      if (!resolvedTraineeCode && input.crdts) {
        const { getDb } = await import("./db");
        const { eq: eqOp } = await import("drizzle-orm");
        const db = await getDb();
        if (db) {
          const { workforceAgents } = await import("../drizzle/schema");
          const wa = await db.select({ traineeCode: workforceAgents.traineeCode, candidateId: workforceAgents.candidateId })
            .from(workforceAgents)
            .where(eqOp(workforceAgents.crdts, input.crdts))
            .limit(1);
          if (wa[0]?.traineeCode) {
            resolvedTraineeCode = wa[0].traineeCode;
            resolvedCandidateId = wa[0].candidateId ?? resolvedCandidateId;
          }
        }
      }

      // Last resort: use crdts itself as the traineeCode identifier
      if (!resolvedTraineeCode && input.crdts) {
        resolvedTraineeCode = input.crdts;
      }

      if (!resolvedTraineeCode) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "traineeCode is required" });
      }
      await assertPortalLoginAllowed(ctx.user.role, resolvedTraineeCode); // Batch 31

      const newPassword = generatePassword(resolvedTraineeCode);
      const passwordHash = await bcrypt.hash(newPassword, 10);

      // Upsert — creates credentials if they don't exist yet, and repairs a candidateId that no longer
      // matches the workforce record (Batch 6 item 8), so the reset actually lets the agent back in.
      try { await upsertAgentCredential(resolvedCandidateId, resolvedTraineeCode, passwordHash); }
      catch (e) { throw toTrpcError(e, "Could not reset the password"); }

      // Track reset timestamp
      {
        const { getDb } = await import("./db");
        const { eq: eqOp } = await import("drizzle-orm");
        const db = await getDb();
        if (db) {
          const { agentCredentials } = await import("../drizzle/schema");
          await db.update(agentCredentials)
            .set({ passwordResetAt: Date.now() })
            .where(eqOp(agentCredentials.traineeCode, resolvedTraineeCode));
        }
      }
      await revokeAgentSessions(resolvedTraineeCode); // an HR reset must kill any live session
      await auditEntry(ctx.user, "reset_agent_password", "agent", resolvedTraineeCode, "{}");
      return { traineeCode: resolvedTraineeCode, password: newPassword };
    }),
  // Agent logout
  logout: publicProcedure.mutation(async ({ ctx }) => {
    ctx.res.clearCookie(AGENT_COOKIE, { path: "/" });
    return { success: true };
  }),
  /**
   * Batch 50 (owner decision 27 Nov 2026): the OWNER opens an employee's portal to see what they see — view only.
   * Returns a one-time link, valid for 60 seconds, that starts a 30-minute view-only session on the agent link.
   * Owner only: not system admins, not HR. No password is involved and none is revealed.
   */
  openAsOwner: protectedProcedure
    .input(z.object({ traineeCode: z.string().min(1).max(100) }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.user.role !== "owner") throw new TRPCError({ code: "FORBIDDEN", message: "Only the owner can open an employee's hub." });
      const person = await getWorkforceAgentByCode(input.traineeCode);
      if (!person) throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found" });
      const { NO_PORTAL_STATUSES } = await import("./_core/agentAuth");
      if (person.agentStatus && NO_PORTAL_STATUSES.includes(person.agentStatus)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `${person.fullName} is ${person.agentStatus} and has no portal to open.` });
      }
      const cred = await getAgentCredentialByTraineeCode(input.traineeCode);
      if (!cred) throw new TRPCError({ code: "BAD_REQUEST", message: `${person.fullName} has no portal login yet. Generate their portal credentials first.` });
      const { signViewHandoff, VIEW_HANDOFF_SECONDS, VIEW_SESSION_MINUTES } = await import("./_core/ownerView");
      const { AGENT_PORTAL_ORIGIN, portalKindForHost } = await import("../shared/portalHost");
      const token = signViewHandoff({ traineeCode: cred.traineeCode, candidateId: cred.candidateId }, { openId: ctx.user.openId, name: ctx.user.name ?? ctx.user.email });
      // On the live staff link the portal is on the agent link; anywhere else (preview, local) it is this same site.
      const host = String(ctx.req.headers["x-forwarded-host"] ?? ctx.req.headers.host ?? "");
      const origin = portalKindForHost(host) === "admin" ? AGENT_PORTAL_ORIGIN : "";
      await auditEntry(ctx.user, "owner_view_hub_start", "agent", input.traineeCode, JSON.stringify({ name: person.fullName, linkSeconds: VIEW_HANDOFF_SECONDS, viewMinutes: VIEW_SESSION_MINUTES }));
      return { url: `${origin}/api/agent/view?token=${encodeURIComponent(token)}`, name: person.fullName, minutes: VIEW_SESSION_MINUTES };
    }),
  // Change password — agent must be logged in. Requires the CURRENT password (except on the
  // forced first-login change), kills every other session, and keeps this one alive.
  changePassword: agentProcedure
    .input(z.object({ currentPassword: z.string().optional(), newPassword: z.string().min(8, "At least 8 characters") }))
    .mutation(async ({ input, ctx }) => {
      const requireRemainingLifetime = () => {
        const remaining = agentSessionRemainingMs(ctx.agent.sessionDeadline);
        if (!remaining) {
          ctx.res.clearCookie(AGENT_COOKIE, { path: "/" });
          throw new TRPCError({ code: "UNAUTHORIZED", message: "Agent session expired. Please sign in again." });
        }
        return remaining;
      };
      requireRemainingLifetime(); // Never infer a new deadline from iat or a legacy context.
      const cred = await getAgentCredentialByTraineeCode(ctx.agent.traineeCode);
      if (!cred) throw new TRPCError({ code: "UNAUTHORIZED" });
      if (!cred.mustChangePassword) {
        if (!input.currentPassword) throw new TRPCError({ code: "BAD_REQUEST", message: "Enter your current password" });
        const ok = await bcrypt.compare(input.currentPassword, cred.passwordHash);
        requireRemainingLifetime();
        if (!ok) throw new TRPCError({ code: "UNAUTHORIZED", message: "Current password is incorrect" });
      }
      const newHash = await bcrypt.hash(input.newPassword, 10);
      requireRemainingLifetime(); // bcrypt may finish after the original session has expired.
      await changeAgentPassword(ctx.agent.candidateId, newHash);
      // Revoke every session, then re-issue THIS one so the agent is not logged out mid-flow.
      await revokeAgentSessions(ctx.agent.traineeCode);
      // The forced-change flag is cached with the session lookup — drop it so the portal unlocks now.
      const { invalidateAgentSessionCache } = await import("./_core/agentAuth");
      invalidateAgentSessionCache(ctx.agent.traineeCode);
      requireRemainingLifetime();
      const freshToken = signAgentSessionToken(
        { candidateId: ctx.agent.candidateId, traineeCode: ctx.agent.traineeCode }, ctx.agent.sessionDeadline!,
      );
      ctx.res.cookie(AGENT_COOKIE, freshToken, { ...getSessionCookieOptions(ctx.req), maxAge: requireRemainingLifetime() });
      return { success: true };
    }),
  // Get current agent session info (from cookie))
  me: publicProcedure.query(async ({ ctx }) => {
    // Cookie verification (signature, revocation, agent status, env lock) happens once per
    // request in resolveAgentSession — any failed check strips the cookie, so ctx.agent is
    // null here and the portal treats it as logged out. DB errors inside the resolver fall
    // back to token-only trust, so infrastructure trouble never logs anyone out.
    if (!ctx.agent) {
      ctx.res.clearCookie(AGENT_COOKIE, { path: "/" });
      return null;
    }
    // DB-backed portal lock — kicks active sessions within one poll cycle
    const { locked: _meLocked, message: _meMsg } = await isPortalLocked();
    if (_meLocked) {
      throw new TRPCError({ code: "FORBIDDEN", message: _meMsg || "The agent portal is temporarily locked. Please contact your manager." });
    }
    const payload = {
      candidateId: ctx.agent.candidateId,
      traineeCode: ctx.agent.traineeCode,
      iat: ctx.agent.issuedAt ? Math.floor(ctx.agent.issuedAt / 1000) : undefined,
    };
    {
      // Owner decision 18 Nov 2026: a portal login lasts 24 hours from sign-in and is NOT renewed by use.
      const candidate = await getCandidateById(payload.candidateId);
      if (!candidate) {
        const { getDb: _cGdb } = await import("./db");
        if (!(await _cGdb())) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable — please retry" });
        return null; // candidate really gone
      }
      // Get batch info
      const batch = await getCandidateBatch(payload.candidateId);
      let batchDetail = null;
      if (batch) {
        const batchCands = await listCandidatesInBatch(batch.id);
        const myEntry = batchCands.find((c) => (c as Record<string, unknown>).candidateId === payload.candidateId);
        batchDetail = {
          id: batch.id,
          name: batch.name,
          trainerName: batch.trainerName,
          startDate: batch.startDate,
          notes: batch.notes,
          traineeCode: myEntry?.traineeCode ?? payload.traineeCode,
          assignedAt: ((myEntry as Record<string, unknown>)?.assignedAt as Date | null) ?? null, // join date = when assigned to batch
          attendedSessions: ((myEntry as Record<string, unknown>)?.attendedSessions as number | null) ?? null,
          totalSessions: ((myEntry as Record<string, unknown>)?.totalSessions as number | null) ?? null,
          trainerNotes: ((myEntry as Record<string, unknown>)?.trainerNotes as string | null) ?? null,
        };
      }
      return {
        candidateId: payload.candidateId,
        traineeCode: payload.traineeCode,
        name: candidate.name,
        phone: candidate.phone,
        email: candidate.email,
        positionApplied: candidate.positionApplied,
        location: candidate.location,
        age: candidate.age,
        createdAt: candidate.createdAt,
        batch: batchDetail,
        /** Batch 6 item 8: the portal sends the agent to /agent/change-password while this is true. */
        mustChangePassword: !!ctx.agent.mustChangePassword,
        /** Batch 50: true while the OWNER is viewing this hub. The portal shows a banner; the server refuses changes. */
        viewOnly: !!ctx.agent.viewOnlyBy,
        viewOnlyByName: ctx.agent.viewOnlyBy ? (ctx.agent.viewOnlyByName ?? "Owner") : null,
      };
    }
  }),

  // Payroll — the agent reads their own; a staff login needs a money role AND payroll on its own login.
  getPayroll: publicProcedure
    .input(z.object({ candidateId: z.number() }))
    .query(async ({ input, ctx }) => {
      const isOwnRecord = !!ctx.agent && ctx.agent.candidateId === input.candidateId;
      if (isOwnRecord) {
        if (ctx.agent!.mustChangePassword) throw new TRPCError({ code: "FORBIDDEN", message: "You must change your password before using the portal." });
        return getPayrollByCandidateId(input.candidateId);
      }
      // Batch 64 (security re-audit 7 Dec 2026, S01): this is a public route, so none of the staff guards ran
      // before it — an HR login cut down to My Profile could read anyone's salary here. The staff branch now
      // asks for everything the payroll pages ask for: a money role, access not revoked, payroll not blocked
      // on this login, and a page that unlocks this call. The rest runs inside the login's pay scope.
      const user = ctx.user as { role?: string | null; permissions?: unknown } | null;
      const { isPayBlocked, runWithPayScope } = await import("./_core/payScope");
      const { moduleAccessAllowed, modulePermissionsEnforced } = await import("./_core/modulePermissions");
      const staffMoney = !!user && canSeeMoney(user.role) && !staffLockedOut(user) && !isPayBlocked(user)
        && (!modulePermissionsEnforced() || moduleAccessAllowed(user, "agent.getPayroll"));
      if (!staffMoney) throw new TRPCError(user ? { code: "FORBIDDEN", message: "Payroll is not available on your login." } : { code: "UNAUTHORIZED" });
      return runWithPayScope(user, async () => {
        const rows = await getPayrollByCandidateId(input.candidateId);
        // Batch 31: a staff login reading by candidate number never receives management salaries unless HR / owner
        // (all management records share one candidate number, so this read would otherwise return every one of them).
        return (await import("./db")).hideManagementPayRows(user!.role ?? undefined, rows);
      });
    }),

  // Batch 10 (FIN-13): the old payroll write endpoints (agent.upsertPayroll / deletePayroll / uploadPayroll /
  // deletePayrollForMonth) were removed — they bypassed every payroll control and the UI no longer used them.
  getPayrollMonths: roleProcedure("finance", "hr", "manager")
    .query(async () => {
      return getPayrollMonths();
    }),
  getPayrollByMonth: roleProcedure("finance", "hr", "manager")
    .input(z.object({ month: z.string() }))
    .query(async ({ input, ctx }) => {
      const rows = await getPayrollByMonth(input.month);
      return (await import("./db")).hideManagementPayRows(ctx.user.role, rows);
    }),
  // Agent-facing payroll procedures
  getMyPayrollMonths: agentProcedure
    .query(async ({ ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      return getPayrollMonthsByAgentCode(traineeCode);
    }),
  getMyPayrollRecord: agentProcedure
    .input(z.object({ month: z.string() }))
    .query(async ({ input, ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      const records = await getPayrollByAgentCode(traineeCode);
      return records.find(r => r.month === input.month) ?? null;
    }),
  // Performance — the agent reads their own; a staff login needs a page that shows it.
  // Batch 64 (security re-audit 7 Dec 2026, S02): this was a public route that only asked "is this a staff role?",
  // so a login that may open My Profile only (office support, IT, a cut-down HR) could read anyone's performance
  // notes by number. It now goes through the shared agent-or-staff guard: a staff login whose pages do not
  // include one that uses this call has no staff standing here, and is refused.
  getPerformance: agentOrStaffProcedure
    .input(z.object({ candidateId: z.number() }))
    .query(async ({ input, ctx }) => {
      const isOwnRecord = !!ctx.agent && ctx.agent.candidateId === input.candidateId;
      const staffOk = !!ctx.user && isStaff((ctx.user as { role?: string }).role) && !staffLockedOut(ctx.user);
      if (!isOwnRecord && !staffOk) throw new TRPCError({ code: "FORBIDDEN", message: "You can only see your own performance." });
      return getPerformanceByCandidateId(input.candidateId);
    }),

  upsertPerformance: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({
      candidateId: z.number(),
      period: z.string().regex(/^\d{4}-\d{2}$/),
      callsMade: z.number().nullable().optional(),
      leadsGenerated: z.number().nullable().optional(),
      targetsHit: z.number().nullable().optional(),
      totalTargets: z.number().nullable().optional(),
      qualityScore: z.number().nullable().optional(),
      attendanceRate: z.number().nullable().optional(),
      notes: z.string().nullable().optional(),
    }))
    .mutation(async ({ input }) => {
      await upsertPerformanceRecord(input);
      return { success: true };
    }),

  deletePerformance: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await deletePerformanceRecord(input.id);
      return { success: true };
    }),
});

/**
 * THE one place a request-centre decision is applied. Used by requests.updateStatus and by the Slack
 * reaction handler, so leave balances / Time Tracking stay in step no matter where the click happened.
 *  - leave / paid_leave / day_off → decides the mirrored leave_requests row (balances, Time Tracking, agent view)
 *  - late_arrival / early_departure → records a reviewed attendance exception (once)
 *  - everything else → plain status update
 */
/** The day(s) a late-arrival / early-departure request is about, as YYYY-MM-DD. */
function attendanceDatesOf(req: { requestedDates?: string | null; requestedDate?: number | Date | null }): string[] {
  const parsed: string[] = (() => { try { return req.requestedDates ? JSON.parse(req.requestedDates) : []; } catch { return []; } })();
  const single = req.requestedDate ? new Date(req.requestedDate as number).toISOString().slice(0, 10) : null;
  return Array.from(new Set((parsed.length ? parsed : [single]).filter((d): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d))));
}

export async function applyAgentRequestDecision(opts: {
  id: number;
  status: "pending" | "in_progress" | "resolved" | "rejected";
  adminReply?: string | null;
  leaveType?: "casual" | "annual" | "unpaid";
  decidedBy: string;
  actor?: { name?: string | null; openId?: string | null } | null;
}) {
  const req = await getAgentRequestById(opts.id);
  if (!req) throw new TRPCError({ code: "NOT_FOUND", message: "Request not found" });
  if (req.type === "resignation") {
    const { applyResignationRequestDecision } = await import("./resignationDecision");
    return applyResignationRequestDecision(opts);
  }
  const final = opts.status === "resolved" || opts.status === "rejected";
  const alreadyFinal = req.status === "resolved" || req.status === "rejected";
  // A decided request with SIDE EFFECTS (leave balance burned, separation
  // scheduled) must not be re-decided or re-opened one-sided from here — that
  // used to flip the request to "rejected" while the approved leave and the
  // burned balance stood. Same status again (reply edit) is fine.
  const sideEffectType = ["leave", "paid_leave", "day_off", "sick_note", "resignation"].includes(req.type);
  if (alreadyFinal && sideEffectType && opts.status !== req.status) {
    throw new TRPCError({ code: "CONFLICT", message: `This ${req.type.replace(/_/g, " ")} request was already decided. To undo it, cancel the leave in Leave Management (or manage the separation in Operations) — that updates both sides.` });
  }
  const { getDb } = await import("./db");
  const db = await getDb();
  const leaveClashNotes: string[] = [];

  if (db && final && !alreadyFinal && (req.type === "leave" || req.type === "paid_leave" || req.type === "day_off" || req.type === "sick_note")) {
    const { decideLeaveRequest } = await import("./db");
    const { leaveRequests } = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const [lr] = await db.select().from(leaveRequests).where(eq(leaveRequests.agentRequestId, req.id)).limit(1);
    // The leave row is the source of truth. If it was already decided or
    // cancelled elsewhere, do NOT silently resolve the request and tell the
    // agent "approved" for a leave that no longer exists.
    if (lr && lr.status !== "pending") {
      throw new TRPCError({ code: "CONFLICT", message: `This leave was already ${lr.status} in Leave Management — nothing to decide here.` });
    }
    if (lr && lr.status === "pending") {
      // day_off and sick_note never consume casual/annual balance → unpaid unless HR explicitly picks a type.
      const leaveType = opts.leaveType ?? (req.type === "day_off" || req.type === "sick_note" ? "unpaid" as const : undefined);
      if (opts.status === "resolved" && !leaveType) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Choose the leave type (casual / annual / unpaid) to approve this leave." });
      }
      const { LEAVE_DEFAULTS } = await import("@shared/const");
      await decideLeaveRequest({ id: lr.id, decision: opts.status === "resolved" ? "approved" : "rejected", leaveType, decidedBy: opts.decidedBy, defaults: LEAVE_DEFAULTS });
      await auditEntry(opts.actor, opts.status === "resolved" ? "leave_approved" : "leave_rejected", "leave_request", String(lr.id), JSON.stringify({ via: "request_center", agentRequestId: req.id, leaveType }));
      if (opts.status === "resolved") leaveClashNotes.push(...await leaveApprovalClashWarnings(lr.id));
    }
  }

  // Batch 66 (owner decisions 10 Dec 2026): an APPROVED late arrival / early departure is EXCUSED lateness. It stays
  // on record and is not counted against the person. Taking the approval back takes the excuse back.
  const attendanceType = req.type === "late_arrival" || req.type === "early_departure";
  const attendanceNotes: string[] = [];
  let attendanceStatusSaved = false;
  if (db && attendanceType && opts.status !== req.status) {
    // Nobody decides their own request (the same rule as leave and overtime).
    await assertNotOwnRecord(opts.actor, req.traineeCode, "decide your own attendance request");
    const { attendanceExceptions } = await import("../drizzle/schema");
    const { eq, and } = await import("drizzle-orm");
    const { excusedNote, excusedByRequest, withoutExcuse, attendanceMinutes } = await import("@shared/attendanceExcuse");
    // Batch 69 (CTO re-audit 14 Dec 2026, finding 04): the excuse and the request's status are ONE change. The request
    // row is locked, every affected day and the status are written in the same transaction, and nothing outside it
    // (audit entry, notification) happens until it has committed. A failure leaves neither half behind.
    const dates = attendanceDatesOf(req);
    const exceptionType = req.type === "late_arrival" ? "late" : "early_departure";
    const { agentRequests } = await import("../drizzle/schema");
    await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(agentRequests).where(eq(agentRequests.id, req.id)).for("update").limit(1);
      if (!locked) throw new TRPCError({ code: "NOT_FOUND", message: "Request not found" });
      if (locked.status !== req.status) throw new TRPCError({ code: "CONFLICT", message: `This request was changed to "${locked.status}" a moment ago by someone else. Refresh and look again.` });
      if (opts.status === "resolved") {
        const sched = req.message.match(/Scheduled (\d{2}:\d{2})/)?.[1] ?? null;
        const actual = req.message.match(/Actual (\d{2}:\d{2})/)?.[1] ?? null;
        const minutes = attendanceMinutes(req.type as "late_arrival" | "early_departure", sched, actual);
        if (minutes === null) attendanceNotes.push("The request has no usable times, so the excused record carries no minutes.");
        const agent = dates.length ? await getWorkforceAgentByCode(req.traineeCode) : null;
        const text = `${req.subject}${opts.adminReply ? ` — ${opts.adminReply}` : ""}`;
        // One record per requested date. If the day already has a record (seen by time tracking, or typed by staff)
        // THAT record becomes excused — the approval is about the lateness, whoever wrote it down first.
        for (const date of dates) {
          const [existing] = await tx.select().from(attendanceExceptions)
            .where(and(eq(attendanceExceptions.traineeCode, req.traineeCode), eq(attendanceExceptions.date, date), eq(attendanceExceptions.exceptionType, exceptionType))).limit(1);
          if (existing) {
            await tx.update(attendanceExceptions).set({ note: excusedNote(req.id, existing.note ? `${withoutExcuse(existing.note)} · ${text}` : text), status: "reviewed", reviewedBy: opts.decidedBy,
              scheduledTime: existing.scheduledTime ?? sched, actualTime: existing.actualTime ?? actual, minutesLate: existing.minutesLate ?? minutes }).where(eq(attendanceExceptions.id, existing.id));
            continue;
          }
          await tx.insert(attendanceExceptions).values({
            traineeCode: req.traineeCode, workforceAgentId: agent?.id ?? null, agentName: agent?.fullName ?? null, date, exceptionType,
            scheduledTime: sched, actualTime: actual, minutesLate: minutes,
            note: excusedNote(req.id, text),
            status: "reviewed", reviewedBy: opts.decidedBy, createdAt: Date.now(),
          });
        }
      } else if (req.status === "resolved") {
        // The approval is being taken back: the lateness is on record again, no longer excused.
        for (const date of dates) {
          const rows = await tx.select().from(attendanceExceptions)
            .where(and(eq(attendanceExceptions.traineeCode, req.traineeCode), eq(attendanceExceptions.date, date), eq(attendanceExceptions.exceptionType, exceptionType)));
          for (const row of rows) {
            if (excusedByRequest(row.note) !== req.id) continue;
            await tx.update(attendanceExceptions).set({ note: withoutExcuse(row.note) }).where(eq(attendanceExceptions.id, row.id));
            attendanceNotes.push(`${date}: the lateness is no longer excused and counts again.`);
          }
        }
      }
      const decided = opts.status === "resolved" || opts.status === "rejected";
      await tx.update(agentRequests).set({
        status: opts.status,
        ...(opts.adminReply !== undefined && opts.adminReply !== null ? { adminReply: opts.adminReply } : {}),
        ...(decided && opts.decidedBy ? { resolvedBy: opts.decidedBy, resolvedAt: Date.now() } : {}),
      }).where(eq(agentRequests.id, req.id));
    });
    attendanceStatusSaved = true;
    if (opts.status === "resolved" || req.status === "resolved") {
      await auditEntry(opts.actor, opts.status === "resolved" ? "attendance_request_excused" : "attendance_request_excuse_removed", "agent", req.traineeCode, JSON.stringify({ requestId: req.id, type: req.type, dates }));
    }
  }

  // Always stamp status / reply / resolvedBy / resolvedAt on the request itself.
  if (!attendanceStatusSaved) await updateAgentRequestStatus(opts.id, opts.status, opts.adminReply ?? undefined, opts.decidedBy);

  // Tell the agent the outcome where they will see it (portal notifications).
  if (final && !alreadyFinal && req.candidateId) {
    try {
      const outcome = opts.status === "resolved" ? (attendanceType ? "approved — it is recorded as excused" : "approved") : "rejected";
      await createAgentNotification({
        candidateId: req.candidateId,
        message: `Your ${req.type.replace(/_/g, " ")} request "${req.subject}" was ${outcome}${opts.adminReply ? ` — ${opts.adminReply}` : ""}`.slice(0, 500),
        type: "request_reply",
        relatedId: req.id,
      });
    } catch { /* notification failure never blocks the decision */ }
  }
  return { warnings: [...attendanceNotes, ...leaveClashNotes] };
}

const requestsRouter = router({
  // Agent: submit a new request
  submit: agentProcedure
    .input(z.object({
      type: z.enum(["leave", "paid_leave", "salary", "schedule", "complaint", "resignation", "day_off", "sick_note", "hr_letter", "late_arrival", "early_departure", "other"]),
      subject: z.string().min(1).max(255),
      /** late_arrival / early_departure: scheduled vs actual time, HH:MM */
      scheduledTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
      actualTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
      message: z.string().min(1),
      requestedDate: z.number().optional(), // UTC ms timestamp (single date)
      requestedDates: z.array(z.string()).max(30).optional(), // multiple date strings for multi-day requests
      attachmentUrl: z.string().url().optional(), // S3 URL of uploaded file
      hrLetterPurpose: z.string().optional(), // purpose for hr_letter type
      hrLetterLanguage: z.enum(["arabic", "english"]).optional(), // language for hr_letter type
    }))
    .mutation(async ({ input, ctx }) => {
      const payload = ctx.agent;
      // Late arrival / early departure: a date is required, no advance-notice rule, and the times are
      // kept in the message so the approver (and the attendance record) see them.
      if (input.type === "late_arrival" || input.type === "early_departure") {
        if (!input.requestedDate && !(input.requestedDates && input.requestedDates.length)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Please select the date" });
        }
        // Batch 66 (owner decision 10 Dec 2026): it can be reported after the fact, up to 14 days back.
        const { requestDayProblem, attendanceMinutes, isClock } = await import("@shared/attendanceExcuse");
        const { businessDateKey } = await import("./_core/time");
        const days = attendanceDatesOf({ requestedDates: input.requestedDates ? JSON.stringify(input.requestedDates) : null, requestedDate: input.requestedDate ?? null });
        if (days.length === 0 || days.some(d => !isRealDay(d))) throw new TRPCError({ code: "BAD_REQUEST", message: "That date is not valid." });
        for (const d of days) { const problem = requestDayProblem(d, businessDateKey()); if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem }); }
        if (!isClock(input.scheduledTime) || !isClock(input.actualTime)) throw new TRPCError({ code: "BAD_REQUEST", message: "Enter the scheduled time and the actual time, like 16:00." });
        if (attendanceMinutes(input.type, input.scheduledTime, input.actualTime) === null) {
          throw new TRPCError({ code: "BAD_REQUEST", message: input.type === "late_arrival" ? "The actual arrival must be later than the scheduled start." : "The actual departure must be earlier than the scheduled end." });
        }
        // One live request per day and kind — a second one would be approved with nothing left to record.
        const mine = await listAgentRequestsByCandidate(payload.candidateId);
        const clash = mine.find(r => r.traineeCode === payload.traineeCode && r.type === input.type && (r.status === "pending" || r.status === "in_progress" || r.status === "resolved") && attendanceDatesOf(r as never).some(d => days.includes(d)));
        if (clash) throw new TRPCError({ code: "CONFLICT", message: `You already have a ${input.type.replace("_", " ")} request for that day (${clash.status === "resolved" ? "approved" : "waiting"}).` });
        const bits = [input.scheduledTime ? `Scheduled ${input.scheduledTime}` : null, input.actualTime ? `Actual ${input.actualTime}` : null].filter(Boolean);
        if (bits.length) input.message = `${bits.join(" · ")}\n${input.message}`;
      }
      // Enforce 2-week minimum for date-based requests (compare calendar dates, not ms)
      const dateRequiredTypes = ["leave", "paid_leave", "day_off", "sick_note", "resignation"];
      if (dateRequiredTypes.includes(input.type)) {
        const hasDates = (input.requestedDates && input.requestedDates.length > 0) || input.requestedDate;
        if (!hasDates) throw new TRPCError({ code: "BAD_REQUEST", message: "Please select the date(s) for this request" });
        // Unpaid day off and sick notes can be for any date (no advance notice required)
        if (input.type !== "day_off" && input.type !== "sick_note") {
          // Earliest selected date must be ≥14 CAIRO calendar days from the Cairo
          // business "today" — string math, no server-TZ off-by-one after midnight.
          const { businessDateKey } = await import("./_core/time");
          const todayKey = businessDateKey();
          const t = new Date(`${todayKey}T00:00:00Z`);
          t.setUTCDate(t.getUTCDate() + 14);
          const minKey = t.toISOString().slice(0, 10);
          // F14: normalise BOTH input forms (epoch-ms timestamp or YYYY-MM-DD list) to one Cairo
          // date key. A malformed date is REJECTED, never silently skipped.
          const checkKey = earliestRequestDateKey(input.requestedDates, input.requestedDate);
          if (!checkKey) throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid date" });
          if (checkKey < minKey) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "Date must be at least 2 weeks from today" });
          }
        }
      }
      const reqData = {
        candidateId: payload.candidateId,
        traineeCode: payload.traineeCode,
        type: input.type,
        subject: input.subject,
        message: input.message,
        requestedDate: input.requestedDate ?? null,
        requestedDates: input.requestedDates ? JSON.stringify(input.requestedDates) : null,
        attachmentUrl: input.attachmentUrl ?? null,
        hrLetterPurpose: input.hrLetterPurpose ?? null,
        hrLetterLanguage: input.hrLetterLanguage ?? null,
      };
      // Leave requests ALSO land in leave_requests so Leave Management + balances see them
      // (one leave system). F11: both rows are written in ONE transaction — an overlap or bad
      // date rolls back the request-centre row too, and Slack is only notified after commit.
      let leave: Parameters<typeof import("./db").createAgentRequestWithLeave>[1] = null;
      if (input.type === "leave" || input.type === "paid_leave" || input.type === "day_off" || input.type === "sick_note") {
        const { businessDateKey } = await import("./_core/time");
        const dates = (input.requestedDates ?? []).filter(Boolean).sort();
        const single = input.requestedDate ? businessDateKey(input.requestedDate) : null;
        const startDate = dates[0] ?? single;
        const endDate = dates[dates.length - 1] ?? single;
        if (startDate && endDate) {
          const tag = input.type === "day_off" ? "[unpaid] " : input.type === "sick_note" ? "[sick] " : "";
          leave = {
            traineeCode: payload.traineeCode,
            startDate, endDate,
            // EXACT dates: days = count of picked dates (Mon+Fri = 2), not the calendar span (5).
            dates: dates.length ? dates : [startDate],
            reason: `${tag}${input.subject}${input.message ? ` — ${input.message}` : ""}`.slice(0, 2000),
          };
        }
      }
      const { createAgentRequestWithLeave } = await import("./db");
      try {
        await createAgentRequestWithLeave(reqData, leave);
      } catch (e) {
        if (e instanceof TRPCError) throw e;
        throw new TRPCError({ code: "BAD_REQUEST", message: e instanceof Error ? e.message : "Could not submit request" });
      }
      return { success: true };
    }),

  /** Batch 32 — agent: withdraw my resignation. An undecided request is withdrawn on the spot; an approved one
   *  becomes a request to HR (only staff can undo a scheduled resignation). */
  withdrawResignation: agentProcedure
    .input(z.object({ requestId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const { agentWithdrawResignation } = await import("./resignationWithdrawal");
      const out = await agentWithdrawResignation({ traineeCode: ctx.agent.traineeCode, candidateId: ctx.agent.candidateId }, input.requestId);
      await auditEntry({ name: ctx.agent.traineeCode, openId: null, role: "agent" }, out.outcome === "withdrawn" ? "agent_withdraw_resignation_request" : "agent_ask_withdraw_resignation", "agent", ctx.agent.traineeCode, JSON.stringify({ requestId: input.requestId, outcome: out.outcome }));
      return out;
    }),

  // Agent: list own requests
  listMine: agentProcedure.query(({ ctx }) => listAgentRequestsByCandidate(ctx.agent.candidateId)),

  // Admin: list all requests
  listAll: roleProcedure("hr", "manager", "ops_manager", "team_lead").query(() => listAllAgentRequests()),

  // Admin: update status and/or reply
  updateStatus: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({
      id: z.number(),
      status: z.enum(["pending", "in_progress", "resolved", "rejected"]),
      adminReply: z.string().optional(),
      /** Required when resolving a leave / paid_leave request (day_off defaults to unpaid). */
      leaveType: z.enum(["casual", "annual", "unpaid"]).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const decidedBy = ctx.user?.name ?? ctx.user?.email ?? "Admin";
      try {
        const out = await applyAgentRequestDecision({ id: input.id, status: input.status, adminReply: input.adminReply, leaveType: input.leaveType, decidedBy, actor: ctx.user });
        return { ok: true, warnings: (out as { warnings?: string[] } | undefined)?.warnings ?? [] };
      } catch (e) { throw toTrpcError(e, "Failed to update request"); }
    }),

  // Admin: count unread requests (for red dot badge)
  countUnread: staffProcedure.query(({ ctx }) => countUnreadAgentRequests(ctx.user?.openId ?? undefined)),

  /** Open (pending/in_progress) requests — what the Dashboard tile should show. */
  countOpen: staffProcedure.query(async () => {
    const { countOpenAgentRequests } = await import("./db");
    return countOpenAgentRequests();
  }),

  // Admin: mark all requests as read (called when admin opens the Requests page)
  markAllRead: staffProcedure.mutation(({ ctx }) => markAllAgentRequestsRead(ctx.user?.openId ?? undefined)),

  // Agent: upload an attachment file (returns S3 URL)
  uploadAttachment: agentProcedure
    .input(z.object({
      fileBase64: z.string(), // base64-encoded file content
      fileName: z.string().max(255),
      mimeType: z.string().max(100),
    }))
    .mutation(async ({ input }) => {
      const { storagePut } = await import("./storage");
      const { buf, ext } = validateUpload(input.fileBase64, input.mimeType, { maxBytes: 16 * 1024 * 1024 });
      const key = `agent-attachments/${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${ext}`;
      const { url } = await storagePut(key, buf, input.mimeType);
      return { url };
    }),
});

// ─── Admin Auth Router ────────────────────────────────────────────────────────
const adminAuthRouter = router({
  // Invite a new admin (owner only)
  invite: adminProcedure
    .input(z.object({ email: z.string().email(), name: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      const existing = await getAdminByEmail(input.email);
      if (existing) throw new TRPCError({ code: "CONFLICT", message: "An admin with this email already exists" });
      const token = crypto.randomBytes(48).toString("hex");
      const expiresAt = Date.now() + 48 * 60 * 60 * 1000;
      await createAdminInvite({
        email: input.email, name: input.name, token, expiresAt,
        invitedBy: ctx.user?.name ?? ctx.user?.email ?? "owner",
      });
      // Return the invite link (frontend will display it)
      const inviteUrl = `${input.email}|||${token}`; // frontend constructs URL
      return { token, expiresAt, inviteUrl: token };
    }),

  // Regenerate an existing invite — resets token + expiry + clears usedAt
  regenerateInvite: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const { regenerateAdminInviteById } = await import("./db");
      const result = await regenerateAdminInviteById(input.id);
      return { token: result.token, expiresAt: result.expiresAt };
    }),

  // Validate invite token (public)
  validateInvite: publicProcedure
    .input(z.object({ token: z.string() }))
    .query(async ({ input }) => {
      const invite = await getAdminInviteByToken(input.token);
      if (!invite) throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });
      if (invite.usedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Invite already used" });
      if (Date.now() > invite.expiresAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Invite has expired" });
      return { email: invite.email, name: invite.name };
    }),

  // Accept invite and set password (public)
  acceptInvite: publicProcedure
    .input(z.object({ token: z.string(), password: z.string().min(8) }))
    .mutation(async ({ input }) => {
      const invite = await getAdminInviteByToken(input.token);
      if (!invite || invite.usedAt || Date.now() > invite.expiresAt)
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid or expired invite" });
      const existing = await getAdminByEmail(invite.email);
      if (existing) {
        // Account already exists — mark invite as used and tell frontend to redirect to login
        await markAdminInviteUsed(input.token);
        return { success: true, email: invite.email, accountAlreadyExists: true };
      }
      const passwordHash = await bcrypt.hash(input.password, 12);
      await createAdminAccount({ email: invite.email, name: invite.name, passwordHash, invitedBy: invite.invitedBy });
      await markAdminInviteUsed(input.token);
      return { success: true, email: invite.email };
    }),

  // Admin email/password login (public)
  login: publicProcedure
    .input(z.object({ email: z.string().email(), password: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      const ip = ctx.req.ip ?? ctx.req.headers["x-forwarded-for"]?.toString() ?? "unknown";
      // Rate limit check
      const attempts = await countRecentFailedLogins(input.email, "admin");
      if (attempts >= ADMIN_LOCKOUT_MAX)
        throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many failed attempts. Please wait 15 minutes." });
      const admin = await getAdminByEmail(input.email);
      if (!admin || !admin.isActive) {
        await recordFailedLogin(input.email, "admin", ip);
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Invalid email or password" });
      }
      const valid = await bcrypt.compare(input.password, admin.passwordHash);
      if (!valid) {
        await recordFailedLogin(input.email, "admin", ip);
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Invalid email or password" });
      }
      await clearLoginAttempts(input.email, "admin");
      const token = jwt.sign(
        { adminId: admin.id, email: admin.email, name: admin.name, type: "admin_account" },
        ENV.cookieSecret,
        { expiresIn: "7d" }
      );
      ctx.res.cookie(ADMIN_COOKIE, token, {
        httpOnly: true, secure: process.env.NODE_ENV === "production",
        sameSite: "lax", maxAge: 7 * 24 * 60 * 60 * 1000, path: "/",
      });
      return { success: true, name: admin.name, email: admin.email };
    }),

  // Admin logout
  logout: publicProcedure.mutation(async ({ ctx }) => {
    ctx.res.clearCookie(ADMIN_COOKIE, { path: "/" });
    return { success: true };
  }),

  // List all admins (owner only)
  list: adminProcedure.query(() => listAdminAccounts()),

  // Deactivate / reactivate admin (owner only)
  setActive: adminProcedure
    .input(z.object({ id: z.number(), isActive: z.boolean() }))
    .mutation(({ input }) => setAdminActive(input.id, input.isActive)),
});

// ─── Referrals Router ─────────────────────────────────────────────────────────
const referralsRouter = router({
  // Agent submits a referral
  submit: agentProcedure
    .input(z.object({
      referrerCandidateId: z.number().optional(),
      refereeName: z.string().min(1).max(255),
      refereePhone: z.string().min(5).max(40),
      refereeNote: z.string().max(1000).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      // The referrer is ALWAYS the logged-in agent — never whoever the body names.
      const referrerCandidateId = ctx.agent.candidateId;
      const insertResult = await createCandidate({
        name: input.refereeName,
        phone: input.refereePhone,
        source: "referral",
        notes: `Referred by agent ${ctx.agent.traineeCode} (candidateId: ${referrerCandidateId}). Note: ${input.refereeNote ?? ""}`,
      });
      const createdCandidateId = (insertResult as { insertId?: number })?.insertId ?? null;
      await createReferral({
        referrerCandidateId,
        refereeName: input.refereeName,
        refereePhone: input.refereePhone,
        refereeNote: input.refereeNote ?? null,
        createdCandidateId,
      });
      return { success: true };
    }),

  // Agent views own referrals
  listMine: agentProcedure
    .input(z.object({ candidateId: z.number().optional() }).optional())
    .query(({ ctx }) => getReferralsByReferrer(ctx.agent.candidateId)),

  // Admin views all referrals
  listAll: staffProcedure.query(() => listAllReferrals()),

  // Transfer referral into the recruitment pipeline
  transferToPipeline: staffProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const referralRow = await getReferralById(input.id);
      if (!referralRow) throw new TRPCError({ code: "NOT_FOUND", message: "Referral not found" });
      if (referralRow.createdCandidateId) {
        // Already in pipeline — just return the existing candidate id
        return { success: true, candidateId: referralRow.createdCandidateId, alreadyExists: true };
      }
      // Create the candidate
      const insertResult = await createCandidate({
        name: referralRow.refereeName,
        phone: referralRow.refereePhone,
        source: "referral" as const,
        notes: `Transferred from referral #${referralRow.id}. ${referralRow.refereeNote ?? ""}`.trim(),
      });
      const candidateId = (insertResult as { insertId?: number })?.insertId ?? null;
      // Link the candidate to the referral and mark as contacted
      const { getDb } = await import("./db");
      const db = await getDb();
      if (db && candidateId) {
        const { referrals } = await import("../drizzle/schema");
        const { eq: eqOp } = await import("drizzle-orm");
        await db.update(referrals).set({ createdCandidateId: candidateId, status: "contacted" }).where(eqOp(referrals.id, input.id));
      }
      // Notify the referring agent
      if (referralRow.referrerCandidateId) {
        await createAgentNotification({
          candidateId: referralRow.referrerCandidateId,
          message: "Your referral has been transferred to the recruitment pipeline!",
          type: "referral_update",
          relatedId: input.id,
        });
      }
      if (candidateId) {
        await logActivity({
          candidateId,
          action: "candidate_created",
          toStage: "applied",
          detail: `Transferred from referral #${referralRow.id}`,
          performedBy: ctx.user?.name ?? undefined,
        });
      }
      return { success: true, candidateId, alreadyExists: false };
    }),

  // Admin updates referral status
  updateStatus: staffProcedure
    .input(z.object({
      id: z.number(),
      status: z.enum(["pending", "contacted", "hired", "rejected"]),
    }))
    .mutation(async ({ input }) => {
      // Notification target comes from the referral row itself — a client-supplied
      // candidateId could spoof notifications to any agent.
      const referralRow = await getReferralById(input.id);
      if (!referralRow) throw new TRPCError({ code: "NOT_FOUND", message: "Referral not found" });
      await updateReferralStatus(input.id, input.status);
      if (referralRow.referrerCandidateId) {
        const statusLabel = { pending: "Pending", contacted: "Contacted", hired: "Hired! \u{1F389}", rejected: "Not selected" }[input.status];
        await createAgentNotification({
          candidateId: referralRow.referrerCandidateId,
          message: `Your referral status has been updated: ${statusLabel}`,
          type: "referral_update",
          relatedId: input.id,
        });
      }
      return { success: true };
    }),
});

// ─── Notifications Router ─────────────────────────────────────────────────────
const notificationsRouter = router({
  // All three are scoped to the logged-in agent; the candidateId input is ignored (kept for client compat).
  listMine: agentProcedure
    .input(z.object({ candidateId: z.number().optional() }).optional())
    .query(({ ctx }) => getNotificationsByCandidate(ctx.agent.candidateId)),

  countUnread: agentProcedure
    .input(z.object({ candidateId: z.number().optional() }).optional())
    .query(({ ctx }) => countUnreadNotifications(ctx.agent.candidateId)),

  markRead: agentProcedure
    .input(z.object({ candidateId: z.number().optional() }).optional())
    .mutation(({ ctx }) => markNotificationsRead(ctx.agent.candidateId)),
});

// ─── Campaigns Router ────────────────────────────────────────────────────────
const campaignsRouter = router({
  list: staffProcedure.query(() => listCampaigns()),

  getById: agentOrStaffProcedure
    .input(z.object({ id: z.number() }))
    .query(({ input }) => getCampaignById(input.id)),

  create: staffProcedure
    .input(z.object({
      name: z.string().min(1),
      clientId: z.number().int().positive().nullable().optional(),
      minHeadcount: z.number().int().min(1),
      workDays: z.enum(["all", "weekdays"]),
      notes: z.string().optional(),
      /** Batch 50: the team the new campaign is given to. Omitted / null = the client's default team (Tanis). */
      teamId: z.number().int().positive().nullable().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      // Batch 50 (owner report 27 Nov 2026): a campaign created from Operations was saved with NO client, so it
      // vanished from the client's page. It is now created under its client and handed to the chosen team.
      const { teamId, ...data } = input;
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { campaigns, clients, teams } = await import("../drizzle/schema");
      const { eq, and, sql: sqlOp } = await import("drizzle-orm");
      const name = data.name.trim();
      if (data.clientId != null) {
        const [client] = await db.select({ id: clients.id }).from(clients).where(eq(clients.id, data.clientId)).limit(1);
        if (!client) throw new TRPCError({ code: "NOT_FOUND", message: "Client not found" });
        const [twin] = await db.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.clientId, data.clientId), sqlOp`LOWER(${campaigns.name}) = LOWER(${name})`)).limit(1);
        if (twin) throw new TRPCError({ code: "CONFLICT", message: `This client already has a campaign named "${name}".` });
      }
      let team: { id: number; name: string; clientId: number | null; isActive: boolean | null; campaignIds: unknown } | undefined;
      if (teamId != null) {
        if (data.clientId == null) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose the client before giving the campaign to a team." });
        if (!["owner", "admin", "hr", "manager", "ops_manager"].includes(ctx.user.role)) throw new TRPCError({ code: "FORBIDDEN", message: "Only HR, managers and operations managers can give a campaign to a team." });
        [team] = await db.select({ id: teams.id, name: teams.name, clientId: teams.clientId, isActive: teams.isActive, campaignIds: teams.campaignIds }).from(teams).where(eq(teams.id, teamId)).limit(1);
        if (!team) throw new TRPCError({ code: "NOT_FOUND", message: "Team not found" });
        if (team.clientId !== data.clientId) throw new TRPCError({ code: "BAD_REQUEST", message: "That team belongs to another client." });
        if (!team.isActive) throw new TRPCError({ code: "BAD_REQUEST", message: "That team is switched off." });
      }
      const id = await createCampaign({ ...data, name });
      // A team with no campaign list already covers every campaign of its client; one with a list gets this added.
      if (team && id != null) {
        const { cleanCampaignIds } = await import("./teamAssignments");
        const current = cleanCampaignIds(team.campaignIds);
        if (current.length > 0) await db.update(teams).set({ campaignIds: [...current, id] }).where(eq(teams.id, team.id));
      }
      await auditEntry(ctx.user, "create_campaign", "campaign", String(id ?? name), JSON.stringify({ name, clientId: data.clientId ?? null, teamId: team?.id ?? null, minHeadcount: data.minHeadcount, workDays: data.workDays }));
      return { id: id ?? null, teamName: team?.name ?? null };
    }),

  update: staffProcedure
    .input(z.object({
      id: z.number(),
      name: z.string().min(1).optional(),
      clientId: z.number().int().positive().nullable().optional(),
      minHeadcount: z.number().int().min(1).optional(),
      workDays: z.enum(["all", "weekdays"]).optional(),
      notes: z.string().optional(),
    }))
    .mutation(({ input, ctx }) => {
      const { id, ...rest } = input;
      // Only ownership changes need team-write roles; ordinary campaign edits stay staff-accessible.
      const canChangeOwner = ["owner", "admin", "hr", "manager", "ops_manager"].includes(ctx.user.role);
      return updateCampaign(id, rest, canChangeOwner);
    }),

  delete: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      // Refuse to orphan agents: a campaign with active agents must be emptied first.
      const { getDb } = await import("./db");
      const { eq, and, sql: rawSql } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { workforceAgents } = await import("../drizzle/schema");
      // Batch 10 (DATA-06): not only "active" — frozen / inactive agents and leavers still owed pay also point here,
      // and would drop out of every client view if the campaign vanished under them.
      const [{ n }] = await db.select({ n: rawSql<number>`count(*)` }).from(workforceAgents)
        .where(and(eq(workforceAgents.campaignId, input.id),
          rawSql`(${workforceAgents.agentStatus} NOT IN ('resigned','terminated','blacklisted') OR ${workforceAgents.salarySettled} = 0)`));
      if (Number(n) > 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `This campaign still has ${n} agent(s) on it (active, frozen, inactive, or a leaver not yet settled). Transfer or settle them first.` });
      await auditEntry(ctx.user, "delete_campaign", "campaign", String(input.id));
      return deleteCampaign(input.id);
    }),

  headcountForecast: staffProcedure
    .input(z.object({ campaignId: z.number(), days: z.number().int().min(1).max(90).optional(), teamId: z.number().int().positive().optional(), noTeam: z.boolean().optional() }))
    .query(async ({ input }) => {
      // Batch 10 (OPS-08): honour one-week swaps exactly like the Operation Plan.
      const __ovF = await loadScheduleOverrideMap();
      // Batch 32: a team id narrows the forecast to that team's agents (the team must be in this campaign).
      return getHeadcountForecast(input.campaignId, input.days ?? 30,
        (a, date, dow) => isOffWithOverride(a, { date, dayOfWeek: dow }, __ovF),
        // Batch 46: the default team (Tanis) is "agents in no team" — it used to fall through to everyone.
        input.teamId ?? (input.noTeam ? "none" : null));
    }),


  // Dynamic operation plan: 7-day grid (Mon-Sun) showing each agent's work/off status
  getOperationPlanMonth: agentOrStaffProcedure
    .input(z.object({ campaignId: z.number(), year: z.number().int(), month: z.number().int().min(1).max(12), teamId: z.number().int().positive().optional(), noTeam: z.boolean().optional() }))
    .query(async ({ input }) => {
      const __ov = await loadScheduleOverrideMap(); // Batch 6 item 12: dated swap overrides
      const allAgentsMonth = await listWorkforceAgents(input.campaignId);
      const agents = allAgentsMonth.filter((a: { agentStatus?: string | null; isActive?: boolean | null; isDemo?: boolean | null; teamId?: number | null }) => {
        const st = a.agentStatus;
        if (!inPickedTeam(a, input)) return false; // Batch 32: one team only · Batch 46: or the default team only
        return !a.isDemo && st !== "resigned" && st !== "terminated" && st !== "blacklisted" && st !== "frozen" && st !== "inactive" && a.isActive !== false;
      });
      const campaign = await getCampaignById(input.campaignId);
      const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      // Build all days in the month
      const daysInMonth = new Date(input.year, input.month, 0).getDate();
      const days = Array.from({ length: daysInMonth }, (_, i) => {
        const d = new Date(input.year, input.month - 1, i + 1);
        return { date: d.toISOString().split("T")[0], dayOfWeek: d.getDay(), label: DAY_NAMES[d.getDay()], dayNum: i + 1 };
      });
      // For each agent, determine work/off status per day
      const grid = agents.map(agent => ({
        traineeCode: agent.traineeCode,
        fullName: agent.fullName,
        alias: agent.alias,
        teamLeader: agent.teamLeader,
        days: days.map(day => {
          const isOff = isOffWithOverride(agent as { traineeCode?: unknown; offDay1?: unknown; offDay2?: unknown }, day as { date: unknown; dayOfWeek: number }, __ov);
          const isCampaignOff = campaign?.workDays === "weekdays" && (day.dayOfWeek === 0 || day.dayOfWeek === 6);
          const overtime = isOvertimeDay(agent, day as { date: unknown }, __ov);
          return { date: day.date, label: day.label, dayNum: day.dayNum, status: (isOff || (isCampaignOff && !overtime)) ? "off" : "work" as "off" | "work", overtime };
        }),
      }));
      return { campaign, year: input.year, month: input.month, days, grid };
    }),
  getOperationPlan: agentOrStaffProcedure
    .input(z.object({ campaignId: z.number(), weekOffset: z.number().int().optional(), teamId: z.number().int().positive().optional(), noTeam: z.boolean().optional() }))
    .query(async ({ input }) => {
      const __ov = await loadScheduleOverrideMap(); // Batch 6 item 12: dated swap overrides
      const allAgents = (await listWorkforceAgents(input.campaignId))
        .filter((a: { teamId?: number | null }) => inPickedTeam(a, input)); // Batch 32: one team only · Batch 46: or the default team only
      // The Operation Plan is a live shift schedule — anyone who has LEFT the floor
      // (resigned / terminated / blacklisted / frozen) does not belong here, even if
      // their final pay is still being settled. Settlement is tracked in the exit flow.
      const agents = allAgents.filter((a: { agentStatus?: string | null; isActive?: boolean | null; isDemo?: boolean | null }) => {
        const st = a.agentStatus;
        return !a.isDemo && st !== "resigned" && st !== "terminated" && st !== "blacklisted" && st !== "frozen" && st !== "inactive" && a.isActive !== false;
      });
      const campaign = await getCampaignById(input.campaignId);
      // Build the Mon-Sun week starting from weekOffset weeks from current Monday
      const now = new Date();
      const dayOfWeek = now.getDay(); // 0=Sun, 1=Mon, ...
      const daysToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
      const monday = new Date(now);
      monday.setDate(now.getDate() + daysToMonday + (input.weekOffset ?? 0) * 7);
      monday.setHours(0, 0, 0, 0);
      const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const FULL_DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
      // Build 7-day array Mon(1) through Sun(0)
      const weekDays = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        return { date: d, dayOfWeek: d.getDay(), label: DAY_NAMES[d.getDay()], fullLabel: FULL_DAY_NAMES[d.getDay()] };
      });
      // For each agent, determine work/off status per day
      const grid = agents.map(agent => ({
        traineeCode: agent.traineeCode,
        fullName: agent.fullName,
        alias: agent.alias,
        teamLeader: agent.teamLeader,
        shiftHours: agent.shiftHours,
        days: weekDays.map(day => {
          const isOff = isOffWithOverride(agent as { traineeCode?: unknown; offDay1?: unknown; offDay2?: unknown }, day as { date: unknown; dayOfWeek: number }, __ov);
          // Also check campaign workDays — if weekdays only, Sat(6) and Sun(0) are off
          const isCampaignOff = campaign?.workDays === "weekdays" && (day.dayOfWeek === 0 || day.dayOfWeek === 6);
          const overtime = isOvertimeDay(agent, day as { date: unknown }, __ov);
          return { date: day.date.toISOString().split("T")[0], label: day.label, fullLabel: day.fullLabel, status: (isOff || (isCampaignOff && !overtime)) ? "off" : "work" as "off" | "work", overtime };
        }),
      }));
      return {
        campaign,
        weekStart: monday.toISOString().split("T")[0],
        weekDays: weekDays.map(d => ({ date: d.date.toISOString().split("T")[0], label: d.label, fullLabel: d.fullLabel })),
        grid,
      };
    }),
});

// ─── Workforce Router ─────────────────────────────────────────────────────────
const workforceRouter = router({
  /** AUDIT: Payroll reconciliation — compare payroll_records vs what agents would see */
  auditPayrollReconciliation: staffProcedure
    .input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }))
    .query(async ({ ctx, input }) => {
      if (ctx.user?.role !== "admin" && ctx.user?.role !== "owner") throw new TRPCError({ code: "FORBIDDEN" });
      const { getDb } = await import("./db");
      const { payrollRecords, payrollAdjustments, workforceAgents } = await import("../drizzle/schema");
      const { eq, and, or, isNull } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const [records, agents] = await Promise.all([
        db.select().from(payrollRecords).where(eq(payrollRecords.month, input.month)),
        db.select({ traineeCode: workforceAgents.traineeCode, crdts: workforceAgents.crdts, alias: workforceAgents.alias, fullName: workforceAgents.fullName, agentStatus: workforceAgents.agentStatus })
          .from(workforceAgents).where(or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false))),
      ]);
      const { toSubunit, fromSubunit } = await import("../shared/money");
      const agentByCrdts = new Map(agents.map(a => [a.crdts ?? "", a]));
      const agentByCode = new Map(agents.map(a => [a.traineeCode ?? "", a]));
      // Management salaries: HR and the owner only (admins are excluded by the owner's decision, 18 Nov 2026).
      const { canSeeManagementPay: _rcCan, managementPayrollIdentity: _rcId, isManagementPayrollRow: _rcIs } = await import("./db");
      const _rcM = _rcCan(ctx.user?.role) ? null : await _rcId();
      return records.filter(r => !_rcM || !_rcIs(r, _rcM)).map(r => {
        const agent = agentByCrdts.get(r.crdts ?? "") ?? agentByCode.get(r.agentCode ?? "");
        // Use integer-subunit arithmetic (piasters) to avoid floating-point drift
        const netSub = toSubunit(r.netPay ?? 0);
        const commSub = toSubunit(r.commissionEgp ?? 0);
        const coachingSub = toSubunit(r.coachingBonus ?? 0);
        const dedSub = toSubunit(r.totalDeductions ?? 0);
        const expectedNetSub = toSubunit(r.baseSalary ?? 0)
          + toSubunit(r.ot1x5Pay ?? 0)
          + toSubunit(r.ot2xPay ?? 0)
          + toSubunit(r.ot3xPay ?? 0)
          + coachingSub - dedSub;
        const discrepancy = Math.abs(netSub - expectedNetSub) > 50; // 0.50 EGP = 50 piasters
        return {
          id: r.id,
          crdts: r.crdts,
          agentCode: r.agentCode,
          alias: r.alias || agent?.alias || null,
          fullName: agent?.fullName || null,
          agentStatus: agent?.agentStatus || "unknown",
          netPay: parseFloat(fromSubunit(netSub)),
          commissionEgp: parseFloat(fromSubunit(commSub)),
          baseSalary: parseFloat(fromSubunit(toSubunit(r.baseSalary ?? 0))),
          totalDeductions: parseFloat(fromSubunit(dedSub)),
          paymentStatus: r.paymentStatus,
          discrepancy,
          expectedNet: parseFloat(fromSubunit(expectedNetSub)),
        };
      });
    }),

  /** AUDIT: Check which agents can still log into portal despite being terminated */
  auditPortalAccess: staffProcedure.query(async ({ ctx }) => {
    if (ctx.user?.role !== "admin" && ctx.user?.role !== "owner") throw new TRPCError({ code: "FORBIDDEN" });
    const { getDb } = await import("./db");
    const { agentCredentials, workforceAgents } = await import("../drizzle/schema");
    const { eq, ne, and, or, inArray } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return [];
    // Find agents with credentials that are NOT active
    const creds = await db.select({ traineeCode: agentCredentials.traineeCode }).from(agentCredentials);
    const codes = creds.map(c => c.traineeCode ?? "").filter(Boolean);
    if (codes.length === 0) return [];
    const risks = await db.select({
      traineeCode: workforceAgents.traineeCode,
      alias: workforceAgents.alias,
      fullName: workforceAgents.fullName,
      agentStatus: workforceAgents.agentStatus,
      isActive: workforceAgents.isActive,
    }).from(workforceAgents)
      .where(and(
        inArray(workforceAgents.traineeCode, codes),
        ne(workforceAgents.agentStatus, "active")
      ));
    return risks;
  }),

  /** All agents for display purposes — includes former agents, returns name/alias/status only */
  listForDisplay: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const { workforceAgents } = await import("../drizzle/schema");
    const { or, isNull, eq } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return [];
    return db.select({
      traineeCode: workforceAgents.traineeCode,
      crdts: workforceAgents.crdts,
      fullName: workforceAgents.fullName,
      alias: workforceAgents.alias,
      agentStatus: workforceAgents.agentStatus,
      isDemo: workforceAgents.isDemo,
    }).from(workforceAgents)
      .where(or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false)));
  }),

  /** Global search — by name, alias, T-code, or CRDTS */
  globalSearch: staffProcedure
    .input(z.object({ q: z.string().min(1).max(100) }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { workforceAgents } = await import("../drizzle/schema");
      const { or, like, eq, and, isNull } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const q = `%${input.q.trim()}%`;
      return db.select({
        traineeCode: workforceAgents.traineeCode,
        fullName: workforceAgents.fullName,
        alias: workforceAgents.alias,
        crdts: workforceAgents.crdts,
        agentStatus: workforceAgents.agentStatus,
      }).from(workforceAgents)
        .where(and(
          or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false)),
          or(like(workforceAgents.fullName, q), like(workforceAgents.alias, q), like(workforceAgents.traineeCode, q), like(workforceAgents.crdts, q))
        )).limit(15);
    }),

  // Manual "Mark as settled" — flips salarySettled; used when final pay is confirmed (exit checklist gates the full archive)
  // Unified HR profile: update address + emergency contact
  // F03: same profile-write policy as workforce.update (HR / manager / ops manager; owner/admin always).
  updateHrInfo: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({ traineeCode: z.string(), address: z.string().optional(), emergencyContactName: z.string().optional(), emergencyContactPhone: z.string().optional(), emergencyContactRelation: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { workforceAgents } = await import("../drizzle/schema");
      const { traineeCode, ...rest } = input;
      await db.update(workforceAgents).set(rest).where(eq(workforceAgents.traineeCode, traineeCode));
      await auditEntry(ctx.user, "update_hr_info", "agent", traineeCode, JSON.stringify(rest));
      return { ok: true };
    }),
  markSettled: roleProcedure("finance", "hr", "manager")
    .input(z.object({ traineeCode: z.string(), settled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { settleAgent } = await import("./db");
      await settleAgent(input.traineeCode, input.settled);
      await auditEntry(ctx.user, input.settled ? "mark_settled" : "mark_unsettled", "agent", input.traineeCode, undefined);
      return { ok: true };
    }),
  /** Bring a former agent back. The ONLY sanctioned way to reactivate a leaver. */
  // Batch 67 (owner decision 11 Dec 2026): "rehire should be all can do it" — everyone who manages agents.
  rehire: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({ traineeCode: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { workforceAgents, candidates: candT, agentSeparations } = await import("../drizzle/schema");
      const { eq, and, isNull } = await import("drizzle-orm");
      const [ag] = await db.select().from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1);
      if (!ag) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
      if (!["resigned", "terminated", "inactive", "frozen"].includes(ag.agentStatus ?? "")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: ag.agentStatus === "blacklisted" ? "Blacklisted agents cannot be rehired." : `Agent is ${ag.agentStatus} — nothing to rehire.` });
      }
      if (ag.rehireEligible === false) {
        // Batch 69 (CTO re-audit, finding 03): the note is HR / money-role information (SENSITIVE_AGENT_FIELDS). When
        // rehire was opened to operations managers and team leads, this refusal started showing it to them.
        const mayReadNote = canSeeMoney(ctx.user?.role);
        throw new TRPCError({ code: "BAD_REQUEST", message: mayReadNote
          ? `This agent is marked NOT eligible for rehire${ag.rehireNote ? ` — ${ag.rehireNote}` : ""}. Clear the flag on their HR profile first.`
          : "This agent is marked NOT eligible for rehire. Only HR can review that — please speak to HR." });
      }
      // Batch 10 (DATA-07): a candidate blacklisted in Recruitment is never rehired, whatever the workforce record says.
      if (ag.candidateId) {
        const [cand] = await db.select({ status: candT.status }).from(candT).where(eq(candT.id, ag.candidateId)).limit(1);
        if (cand?.status === "blacklisted") throw new TRPCError({ code: "BAD_REQUEST", message: "This person is blacklisted in Recruitment and cannot be rehired." });
      }
      await db.update(workforceAgents)
        .set({ agentStatus: "active", isActive: true, updatedAt: new Date() })
        .where(eq(workforceAgents.traineeCode, input.traineeCode));
      // Clear any still-pending scheduled separation so it can't fire later.
      await db.delete(agentSeparations)
        .where(and(eq(agentSeparations.agentCode, input.traineeCode), isNull(agentSeparations.appliedAt)));
      if (ag.candidateId) {
        try { await db.update(candT).set({ status: "hired", updatedAt: new Date() }).where(eq(candT.id, ag.candidateId)); } catch { /* label only */ }
      }
      // Batch 10 (HR-06): a rehire starts a fresh exit checklist — the old one (completed, cleared, settled)
      // must not carry over to their next exit.
      {
        const { exitProcess } = await import("../drizzle/schema");
        await db.update(exitProcess).set({ exitType: null, exitInterview: false, clearance: false, assetsReturned: false, lastWorkingDay: null, settlementDone: false, completedAt: null, updatedAt: Date.now() } as never)
          .where(eq(exitProcess.traineeCode, input.traineeCode));
      }
      await auditEntry(ctx.user, "rehire_agent", "agent", input.traineeCode, JSON.stringify({ previousStatus: ag.agentStatus }));
      // Credentials were deleted at separation — the UI reminds HR to regenerate.
      const { getAgentCredentialByCandidateId } = await import("./db");
      const hasCreds = ag.candidateId ? !!(await getAgentCredentialByCandidateId(ag.candidateId)) : false;
      return { ok: true, hasCredentials: hasCreds };
    }),
  list: staffProcedure
    .input(z.object({ campaignId: z.number().optional(), teamLeader: z.string().optional(), includeFormer: z.boolean().optional() }))
    .query(async ({ ctx, input }) => redactAgentRows(await listWorkforceAgents(input.campaignId, input.teamLeader, input.includeFormer), ctx.user?.role)),
  /** Active agents missing required personal info — for Slack pings. */
  incompleteProfiles: staffProcedure
    .query(async () => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const { workforceAgents } = await import("../drizzle/schema");
      const agents = await db.select({
        traineeCode: workforceAgents.traineeCode,
        fullName: workforceAgents.fullName,
        alias: workforceAgents.alias,
        phone: workforceAgents.phone,
        email: workforceAgents.email,
        nationalId: workforceAgents.nationalId,
        dateOfBirth: workforceAgents.dateOfBirth,
        gender: workforceAgents.gender,
        nationality: workforceAgents.nationality,
        emergencyContactName: workforceAgents.emergencyContactName,
        emergencyContactPhone: workforceAgents.emergencyContactPhone,
      }).from(workforceAgents).where(eq(workforceAgents.agentStatus, "active"));
      // PII values stay server-side: the page only needs WHICH fields are missing.
      const REQUIRED = [
        { key: "phone", label: "Phone" },
        { key: "email", label: "Email" },
        { key: "nationalId", label: "National ID" },
        { key: "dateOfBirth", label: "Date of Birth" },
        { key: "gender", label: "Gender" },
        { key: "nationality", label: "Nationality" },
        { key: "emergencyContactName", label: "Emergency Contact" },
        { key: "emergencyContactPhone", label: "Emergency Phone" },
      ] as const;
      return agents
        .map(a => {
          const missing = REQUIRED.filter(f => !a[f.key as keyof typeof a]).map(f => f.label);
          return { traineeCode: a.traineeCode, fullName: a.fullName, alias: a.alias, missing };
        })
        .filter(a => a.missing.length > 0)
        .sort((a, b) => b.missing.length - a.missing.length);
    }),
  allInTraining: staffProcedure
    .query(() => listAllAgentsInTraining()),
  // Preview of a free random agent ID (nothing reserved — workforce.create claims it atomically)
  nextTraineeCode: staffProcedure
    .query(() => getNextAvailableTraineeCode()),

  create: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({
      traineeCode: z.string().min(1),
      candidateId: z.number(),
      fullName: z.string().min(1),
      alias: z.string().optional(),
      email: z.string().email().optional(),
      phone: z.string().optional(),
      campaignId: z.number().optional(),
      teamId: z.number().int().positive().nullable().optional(),
      shiftHours: z.string().optional(),
      teamLeader: z.string().optional(),
      jobTitle: z.string().max(150).optional(),
      offDay1: z.number().int().min(0).max(6).optional(),
      offDay2: z.number().int().min(0).max(6).optional(),
      joinDate: z.number().optional(),
      dialerCredentials: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
            // ── Campaign Required Guard ──────────────────────────────────────────
      if (!input.campaignId) throw new TRPCError({ code: "BAD_REQUEST", message: "Campaign is required when adding an agent" });
      await assertEmailNotStaffLogin(input.email); // A03

      // ── Trainee Code Reuse Guard ──────────────────────────────────────────
      // Block reuse of any traineeCode that was ever assigned — regardless of
      // current status (active, resigned, terminated, inactive).
      const { getDb } = await import("./db");
      const { eq: eqGuard } = await import("drizzle-orm");
      const dbGuard = await getDb();
      if (dbGuard) {
        const { workforceAgents: waTable, candidates: candGuard } = await import("../drizzle/schema");
        // Batch 10 (DATA-07): one person = one workforce record, and a blacklisted candidate is never hired.
        {
          const { and: andG, ne: neG } = await import("drizzle-orm");
          const [cand] = await dbGuard.select({ status: candGuard.status }).from(candGuard).where(eqGuard(candGuard.id, input.candidateId)).limit(1);
          if (!cand) throw new TRPCError({ code: "NOT_FOUND", message: "Candidate not found." });
          if (cand.status === "blacklisted") throw new TRPCError({ code: "BAD_REQUEST", message: "This candidate is blacklisted and can't be hired." });
          const [other] = await dbGuard.select({ traineeCode: waTable.traineeCode, agentStatus: waTable.agentStatus }).from(waTable)
            .where(andG(eqGuard(waTable.candidateId, input.candidateId), neG(waTable.traineeCode, input.traineeCode))).limit(1);
          if (other) {
            throw new TRPCError({ code: "CONFLICT", message: `This person already has an agent record (${other.traineeCode}, ${other.agentStatus}). ${["resigned", "terminated", "inactive", "frozen"].includes(other.agentStatus ?? "") ? "Use Rehire on the Former Agents page" : "Edit that record"} instead of creating a second one.` });
          }
        }
        let existing = await dbGuard.select({
          fullName: waTable.fullName,
          agentStatus: waTable.agentStatus,
          isActive: waTable.isActive,
          alias: waTable.alias,
          campaignId: waTable.campaignId,
          candidateId: waTable.candidateId,
        }).from(waTable).where(eqGuard(waTable.traineeCode, input.traineeCode)).limit(1);
        // Batch 7: an auto-generated sequential ID (T-<n>) that someone else saved first is not an error —
        // the new agent simply gets the next free number. Hand-typed / legacy codes keep the strict guard.
        if (existing.length > 0 && existing[0]!.candidateId !== input.candidateId && /^T-\d+$/.test(input.traineeCode)) {
          const { allocateTraineeCode } = await import("./db");
          input.traineeCode = await allocateTraineeCode(input.candidateId, "operations");
          existing = [];
        }
        if (existing.length > 0) {
          const ex = existing[0];
          // Only a plain INACTIVE row may be silently restored here. A leaver
          // (resigned/terminated/blacklisted) goes through workforce.rehire,
          // which checks rehire eligibility — this path used to reactivate them
          // unchecked and wipe alias/campaign.
          // Batch 10 (DATA-08): never "restore" someone else's record under a new person's name.
          if (ex.candidateId !== input.candidateId) {
            throw new TRPCError({ code: "CONFLICT", message: `"${input.traineeCode}" belongs to ${ex.fullName}. Agent IDs can't be moved to a different person.` });
          }
          if (ex.agentStatus !== "inactive") {
            throw new TRPCError({
              code: "CONFLICT",
              message: ex.agentStatus === "active"
                ? `"${input.traineeCode}" is already assigned to an active agent (${ex.fullName}). Free the T-code first.`
                : `"${input.traineeCode}" belongs to a ${ex.agentStatus} agent (${ex.fullName}). Use Rehire on the Former Agents page instead.`,
            });
          }
          await updateWorkforceAgent(input.traineeCode, {
            fullName: input.fullName ?? ex.fullName,
            alias: input.alias ?? ex.alias ?? undefined,
            agentStatus: "active",
            isActive: true,
            campaignId: input.campaignId ?? ex.campaignId,
            teamId: input.teamId,
          });
          // Skip the createWorkforceAgent call below — record already updated
          return { restored: true, traineeCode: input.traineeCode };
        }
        // Also check agentCredentials to catch soft-deleted agents
        const { agentCredentials: acTable } = await import("../drizzle/schema");
        const existingCred = await dbGuard.select({ traineeCode: acTable.traineeCode })
          .from(acTable).where(eqGuard(acTable.traineeCode, input.traineeCode)).limit(1);
        if (existingCred.length > 0) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `"${input.traineeCode}" has existing credentials in the system and cannot be reassigned. Agent IDs are permanently retired.`,
          });
        }
      }
      // ─────────────────────────────────────────────────────────────────────
      // Ledger: the code must be unowned, or already this candidate's (assigned in Training). Never a retired one.
      {
        const { reserveTraineeCode } = await import("./db");
        try { await reserveTraineeCode(input.traineeCode, input.candidateId, "operations"); }
        catch (e) {
          // Batch 7: two people saved with the same previewed sequential ID → the second one simply gets the
          // next number instead of an error. Hand-typed or legacy codes still refuse.
          if (/^T-\d+$/.test(input.traineeCode)) {
            const { allocateTraineeCode } = await import("./db");
            input.traineeCode = await allocateTraineeCode(input.candidateId, "operations");
          } else {
            throw new TRPCError({ code: "CONFLICT", message: e instanceof Error ? e.message : "Agent ID unavailable" });
          }
        }
      }
      if (input.shiftHours && input.shiftHours.trim() !== "") {
        const { parseShiftHours, normalizeShiftHours } = await import("../shared/shiftHours");
        if (!parseShiftHours(input.shiftHours)) throw new TRPCError({ code: "BAD_REQUEST", message: `Shift hours "${input.shiftHours}" not understood — use e.g. "9:00 AM - 5:00 PM" or "4pm - 1am".` });
        input.shiftHours = normalizeShiftHours(input.shiftHours);
      }
      // Position-based client → position required and must be in the client's list; otherwise no position stored.
      if (input.campaignId != null) {
        const dbc = await getDb();
        if (dbc) {
          const { campaigns, clients, clientPositions } = await import("../drizzle/schema");
          const { eq, and, sql: sqlOp } = await import("drizzle-orm");
          const [cl] = await dbc.select({ id: clients.id, name: clients.name, positionBased: clients.positionBased }).from(campaigns).innerJoin(clients, eq(clients.id, campaigns.clientId)).where(eq(campaigns.id, input.campaignId)).limit(1);
          if (cl?.positionBased) {
            const title = (input.jobTitle ?? "").trim();
            if (!title) throw new TRPCError({ code: "BAD_REQUEST", message: `${cl.name} is position-based — pick a position.` });
            const [pos] = await dbc.select({ id: clientPositions.id }).from(clientPositions).where(and(eq(clientPositions.clientId, cl.id), eq(clientPositions.isActive, true), sqlOp`LOWER(${clientPositions.name}) = LOWER(${title})`)).limit(1);
            if (!pos) throw new TRPCError({ code: "BAD_REQUEST", message: `"${title}" is not in ${cl.name}'s position list.` });
            input.jobTitle = title; input.teamLeader = undefined;
          } else {
            input.jobTitle = undefined;
          }
        }
      }
      // Batch 45: an agent hired straight into a team takes the team's team lead and off days, unless the form
      // gave its own.
      if (input.teamId != null) {
        const dbt = await getDb();
        if (dbt) {
          const { teams } = await import("../drizzle/schema");
          const { eq } = await import("drizzle-orm");
          const [team] = await dbt.select({ teamLeader: teams.teamLeader, offDay1: teams.offDay1, offDay2: teams.offDay2 }).from(teams).where(eq(teams.id, input.teamId)).limit(1);
          if (team) {
            const fromTeam = (await import("./teamDefaults")).agentChangesFromTeam(team);
            if (!input.teamLeader && fromTeam.teamLeader) input.teamLeader = fromTeam.teamLeader;
            if (input.offDay1 === undefined && fromTeam.offDay1 !== undefined) {
              input.offDay1 = fromTeam.offDay1;
              if (input.offDay2 === undefined && fromTeam.offDay2 != null) input.offDay2 = fromTeam.offDay2;
            }
          }
        }
      } else if (input.campaignId != null) {
        // Batch 47: hired with no team = the client's default team (Tanis), which has its own team lead and off days.
        const dbt = await getDb();
        if (dbt) {
          const { defaultTeamForCampaign } = await import("./defaultTeam");
          const saved = await defaultTeamForCampaign(dbt, input.campaignId);
          if (saved) {
            const fromTeam = (await import("./teamDefaults")).agentChangesFromTeam(saved);
            if (!input.teamLeader && fromTeam.teamLeader) input.teamLeader = fromTeam.teamLeader;
            if (input.offDay1 === undefined && fromTeam.offDay1 !== undefined) {
              input.offDay1 = fromTeam.offDay1;
              if (input.offDay2 === undefined && fromTeam.offDay2 != null) input.offDay2 = fromTeam.offDay2;
            }
          }
        }
      }
      await createWorkforceAgent(input);
      // Auto-create leave balance for new agent (shared day-one defaults)
      try {
        const { getDb: getDbLb } = await import("./db");
        const { leaveBalances: lbTable } = await import("../drizzle/schema");
        const { eq: eqLb, and: andLb } = await import("drizzle-orm");
        const { LEAVE_DEFAULTS: lbDefaults } = await import("@shared/const");
        const dbLb = await getDbLb();
        const year = new Date().getFullYear();
        if (dbLb) {
          const existing = await dbLb.select({ id: lbTable.id }).from(lbTable).where(andLb(eqLb(lbTable.traineeCode, input.traineeCode), eqLb(lbTable.year, year))).limit(1);
          if (!existing[0]) {
            await dbLb.insert(lbTable).values({ traineeCode: input.traineeCode, year, casualTotal: lbDefaults.casualTotal, annualTotal: lbDefaults.annualTotal, casualUsed: 0, annualUsed: 0, updatedAt: Date.now() });
          }
        }
      } catch (e) { console.error("[LeaveBalance] Auto-init failed:", e); }
      // Send campaign assignment notification if a campaign was specified
      if (input.campaignId) {
        try {
          const campaign = await getCampaignById(input.campaignId);
          const campaignName = campaign?.name ?? `Campaign #${input.campaignId}`;
          await createAgentNotification({
            candidateId: input.candidateId,
            type: "campaign_assigned",
            message: `You have been assigned to the "${campaignName}" campaign. Welcome to the operations team!`,
            relatedId: input.campaignId,
          });
        } catch (e) {
          console.error("[Notification] Failed to send campaign assignment notification:", e);
        }
      }
    }),
  update: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({
      traineeCode: z.string(),
      fullName: z.string().optional(),
      alias: z.string().optional(),
      email: z.string().email().optional(),
      phone: z.string().optional(),
      campaignId: z.number().optional(),
      teamId: z.number().int().positive().nullable().optional(),
      shiftHours: z.string().optional(),
      teamLeader: z.string().optional(),
      offDay1: z.number().int().min(0).max(6).optional(),
      offDay2: z.number().int().min(0).max(6).optional(),
      joinDate: z.number().optional(),
      isActive: z.boolean().optional(),
      dialerCredentials: z.string().optional(),
      crdts: z.string().optional(),
      nestingStatus: z.enum(["nesting", "active", "senior"]).optional(),
      workLocation: z.enum(["office", "wfh"]).optional(),
      nationalId: z.string().max(50).optional(),
      nationalIdExpiry: z.string().max(20).optional(),
      contractEndDate: z.string().max(20).optional(),
      probationEndDate: z.string().max(20).optional(),
      isOnProbation: z.boolean().optional(),
      rehireEligible: z.boolean().optional(),
      rehireNote: z.string().max(500).optional(),
      dateOfBirth: z.string().max(20).optional(),
      gender: z.enum(["male", "female"]).optional(),
      nationality: z.string().max(100).optional(),
      maritalStatus: z.enum(["single", "married", "divorced", "widowed"]).optional(),
      militaryStatus: z.enum(["completed", "exempt", "postponed", "not_applicable"]).optional(),
      jobTitle: z.string().max(150).optional(),
      city: z.string().max(120).optional(),
      address: z.string().max(500).optional(),
      emergencyContactName: z.string().max(255).optional(),
      emergencyContactPhone: z.string().max(64).optional(),
      emergencyContactRelation: z.string().max(100).optional(),
      profileLocked: z.boolean().optional(),
      agentStatus: z.enum(["active", "inactive", "frozen", "resigned", "terminated", "blacklisted"]).optional(),
    }))
     .mutation(async ({ ctx, input }) => {
      // Keep the handler's role guard aligned with the workforce.update middleware.
      const allowedRoles = ["hr", "admin", "owner", "ops_manager", "manager", "team_lead"];
      if (!allowedRoles.includes(ctx.user?.role ?? "")) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only HR, managers and team leaders can edit agent profiles." });
      }
      // Status rules (Batch 6 item 1): terminal statuses need the Separation flow, and a leaver
      // (resigned/terminated/blacklisted) can ONLY come back through workforce.rehire.
      const _before = await getWorkforceAgentByCode(input.traineeCode);
      if (!_before) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
      // Batch 49 (owner decision 27 Nov 2026): a team lead changes the team lead, shift and off days — nothing else.
      // A form that sends the other fields unchanged is fine; a different value is refused, by name.
      if (ctx.user?.role === "team_lead") {
        const text = (v: unknown) => v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? "").trim();
        const same = (a: unknown, b: unknown) => text(a) === text(b) || (/^\d{4}-\d{2}-\d{2}/.test(text(a)) && text(a).slice(0, 10) === text(b).slice(0, 10));
        const blocked = Object.keys(input).filter(k => k !== "traineeCode" && !TEAM_LEAD_EDITABLE.has(k)
          && (input as Record<string, unknown>)[k] !== undefined && !same((input as Record<string, unknown>)[k], (_before as Record<string, unknown>)[k]));
        if (blocked.length) throw new TRPCError({ code: "FORBIDDEN", message: `Team leads can change only the team lead, shift and off days. Ask HR to change: ${blocked.join(", ")}.` });
      }
      const { profileStatusChangeError } = await import("./_core/policy");
      if (input.email !== undefined && input.email !== _before.email) { // A03 — ordinary agent records only; a manager's own record keeps their login email
        const { getDb: _a3Db } = await import("./db");
        const _a3 = await _a3Db();
        if (_a3) {
          const { workforceAgents: _a3Wa } = await import("../drizzle/schema");
          const { eq: _a3Eq } = await import("drizzle-orm");
          const [_a3Row] = await _a3.select({ employeeType: _a3Wa.employeeType, promotedAt: _a3Wa.promotedAt }).from(_a3Wa).where(_a3Eq(_a3Wa.traineeCode, input.traineeCode)).limit(1);
          if (_a3Row?.employeeType === "agent" && _a3Row.promotedAt == null) await assertEmailNotStaffLogin(input.email);
        }
      }
      const statusErr = profileStatusChangeError(_before.agentStatus, { agentStatus: input.agentStatus, isActive: input.isActive });
      if (statusErr) throw new TRPCError({ code: isTerminalStatusValue(_before.agentStatus) ? "FORBIDDEN" : "BAD_REQUEST", message: statusErr });
      const { traineeCode, ...rest } = input;
      // Clearing a text field in the dialog sends "" — store NULL, not an empty
      // string (an "" crdts or team leader broke lookups and groupings).
      const CLEARABLE = ["alias", "phone", "teamLeader", "dialerCredentials", "crdts", "nationalId", "nationalIdExpiry", "contractEndDate", "probationEndDate", "rehireNote", "dateOfBirth", "nationality", "jobTitle", "city", "address", "emergencyContactName", "emergencyContactPhone", "emergencyContactRelation", "shiftHours"] as const;
      for (const k of CLEARABLE) {
        if ((rest as Record<string, unknown>)[k] === "") (rest as Record<string, unknown>)[k] = null;
      }
      // Fields a role can't SEE (redacted to null in the list) it can't CLEAR — otherwise saving the edit form
      // would wipe them (the form loads null and sends it back as ""). Setting a new value still works.
      if (!canSeeMoney(ctx.user?.role)) for (const k of SENSITIVE_AGENT_FIELDS) {
        if ((rest as Record<string, unknown>)[k] === null) delete (rest as Record<string, unknown>)[k];
      }
      // Shift hours: store one canonical form ("9:00 AM - 5:00 PM") so Monthly Hours can always read it.
      if (typeof rest.shiftHours === "string" && rest.shiftHours.trim() !== "") {
        const { parseShiftHours, normalizeShiftHours } = await import("../shared/shiftHours");
        if (!parseShiftHours(rest.shiftHours)) throw new TRPCError({ code: "BAD_REQUEST", message: `Shift hours "${rest.shiftHours}" not understood — use e.g. "9:00 AM - 5:00 PM" or "4pm - 1am".` });
        rest.shiftHours = normalizeShiftHours(rest.shiftHours);
      }
      // Position-based client: the position must come from the client's managed list (no free-text typos).
      if (input.jobTitle !== undefined && input.jobTitle.trim() !== "") {
        const { getDb } = await import("./db");
        const db = await getDb();
        if (db) {
          const { workforceAgents, campaigns, clients, clientPositions } = await import("../drizzle/schema");
          const { eq, and, sql: sqlOp } = await import("drizzle-orm");
          const campaignId = input.campaignId ?? (await getWorkforceAgentByCode(traineeCode))?.campaignId ?? null;
          if (campaignId != null) {
            const [cl] = await db.select({ id: clients.id, positionBased: clients.positionBased }).from(campaigns).innerJoin(clients, eq(clients.id, campaigns.clientId)).where(eq(campaigns.id, campaignId)).limit(1);
            if (cl?.positionBased) {
              const [pos] = await db.select({ id: clientPositions.id }).from(clientPositions)
                .where(and(eq(clientPositions.clientId, cl.id), eq(clientPositions.isActive, true), sqlOp`LOWER(${clientPositions.name}) = LOWER(${input.jobTitle.trim()})`)).limit(1);
              if (!pos) throw new TRPCError({ code: "BAD_REQUEST", message: `"${input.jobTitle}" is not in this client's position list. Add it under Manage positions first.` });
            }
          }
        }
      }
      // Batch 52 (owner decision 28 Nov 2026): only Apello agents hold a CRDTS. Anything unusual is returned as a
      // warning for the screen to show — never silently done.
      const warnings: string[] = [];
      {
        const dbc = await getDb();
        if (dbc) {
          const rules = await import("./crdtsRules");
          const r = rest as Record<string, unknown>;
          const before = _before as { id: number; crdts?: string | null; campaignId?: number | null; fullName?: string | null };
          const nextCampaignId = (r.campaignId !== undefined ? r.campaignId : before.campaignId) as number | null | undefined;
          const campaignChanged = r.campaignId !== undefined && r.campaignId !== before.campaignId;
          const oldCrdts = String(before.crdts ?? "").trim();
          const typed = typeof r.crdts === "string" ? r.crdts.trim() : "";
          const { allowed, clientName } = await rules.crdtsAllowedForCampaign(dbc, nextCampaignId);
          if (typed && typed !== oldCrdts) {
            // Batch 54: a name typed into the CRDTS box ("Kenzy") is refused.
            const badFormat = rules.crdtsFormatProblem(typed);
            if (badFormat) throw new TRPCError({ code: "BAD_REQUEST", message: badFormat });
            if (allowed === "no") throw new TRPCError({ code: "BAD_REQUEST", message: `Only Apello agents have a CRDTS. ${before.fullName ?? traineeCode} is on ${clientName} — leave CRDTS empty.` });
            const holder = await rules.crdtsHolder(dbc, typed, before.id);
            if (holder) throw new TRPCError({ code: "CONFLICT", message: `CRDTS ${typed} is held by ${holder.fullName ?? holder.traineeCode} (${holder.traineeCode}). Clear it from them first.` });
            if (allowed === "unknown") warnings.push(`This agent's campaign has no client set, so the Hub could not check that a CRDTS is allowed here. Set the campaign's client in Operations.`);
          } else if (campaignChanged && allowed === "no" && oldCrdts && (r.crdts === undefined || typed === oldCrdts)) {
            // (a form that resends the same number with the campaign change counts as "not changed")
            // Moved to a client that does not use the dialer: the number is released so it can be given to someone else.
            r.crdts = null;
            warnings.push(`CRDTS ${oldCrdts} was removed from ${before.fullName ?? traineeCode}: only Apello agents have one, and they are now on ${clientName}.`);
          }
        }
      }
      // Batch 73 (owner rule 16 Dec 2026): a number that changes hands never carries anyone's records with it. The
      // save itself applies the rule; what it did is said here, and stays on screen.
      const numberNotes: { by?: string | null; changes?: import("./crdtsOwnership").NumberChanges } = { by: ctx.user?.name ?? ctx.user?.email ?? null };
      const result = await updateWorkforceAgent(traineeCode, rest, numberNotes);
      for (const m of numberNotes.changes?.messages ?? []) warnings.push(m);
      // Batch 6 item 14: before/after of exactly the fields that changed.
      const _changed = Object.keys(rest).filter(k => (rest as Record<string, unknown>)[k] !== undefined);
      await auditEntry(ctx.user, "update_agent_profile", "agent", traineeCode, undefined, {
        before: Object.fromEntries(_changed.map(k => [k, (_before as Record<string, unknown>)[k] ?? null])),
        after: Object.fromEntries(_changed.map(k => [k, (rest as Record<string, unknown>)[k] ?? null])),
      });
      // Batch 56 (re-audit R29-01): the employee is told about a move only AFTER it is saved — a refused change
      // (a CRDTS that is not allowed, a failed save) used to notify them of a move that never happened.
      if (input.campaignId !== undefined) {
        try {
          const existing = _before;
          if (existing && existing.campaignId !== input.campaignId) {
            const campaign = await getCampaignById(input.campaignId);
            const campaignName = campaign?.name ?? `Campaign #${input.campaignId}`;
            const { getDb: _nGdb } = await import("./db");
            const _nDb = await _nGdb();
            let positionBased = false;
            if (_nDb && campaign?.clientId) {
              const { clients: _nCl } = await import("../drizzle/schema");
              const { eq: _nEq } = await import("drizzle-orm");
              const [c] = await _nDb.select({ positionBased: _nCl.positionBased, name: _nCl.name }).from(_nCl).where(_nEq(_nCl.id, campaign.clientId)).limit(1);
              positionBased = !!c?.positionBased;
            }
            await createAgentNotification({
              candidateId: existing.candidateId,
              type: "campaign_assigned",
              message: positionBased ? `Your assignment has been updated${input.jobTitle ? ` — position: ${input.jobTitle}` : ""}.` : `You have been reassigned to the "${campaignName}" campaign.`,
              relatedId: input.campaignId,
            });
          }
        } catch (e) {
          console.error("[Notification] Failed to send campaign reassignment notification:", e);
        }
      }
      // Batch 11 (ASSIGN-01): log campaign / team-leader changes to assignment_history
      try {
        const { assignmentHistory } = await import("../drizzle/schema");
        const { getDb: _ahDb } = await import("./db");
        const _ahd = await _ahDb();
        if (_ahd) {
          const changedBy = ctx.user?.name ?? ctx.user?.email ?? "admin";
          const now = Date.now();
          if (input.campaignId !== undefined && _before.campaignId !== input.campaignId) {
            const prevCampaign = _before.campaignId ? (await getCampaignById(_before.campaignId))?.name ?? String(_before.campaignId) : null;
            const newCampaign = (await getCampaignById(input.campaignId))?.name ?? String(input.campaignId);
            await _ahd.insert(assignmentHistory).values({ traineeCode, changeType: "campaign", previousValue: prevCampaign, newValue: newCampaign, changedBy, changedAt: now });
          }
          if (input.teamLeader !== undefined && (_before.teamLeader ?? null) !== (input.teamLeader || null)) {
            await _ahd.insert(assignmentHistory).values({ traineeCode, changeType: "team_leader", previousValue: _before.teamLeader ?? null, newValue: input.teamLeader || null, changedBy, changedAt: now });
          }
        }
      } catch (e) { console.error("[AssignmentHistory] Failed to log:", e); }
      // Batch 52: warnings travel back to the screen. With none, the reply is unchanged.
      return warnings.length ? { warnings } : result;
    }),
  // Batch 11 (ASSIGN-01): query assignment history for an agent
  assignmentHistory: staffProcedure
    .input(z.object({ traineeCode: z.string() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { assignmentHistory } = await import("../drizzle/schema");
      const { eq, desc } = await import("drizzle-orm");
      return db.select().from(assignmentHistory).where(eq(assignmentHistory.traineeCode, input.traineeCode)).orderBy(desc(assignmentHistory.changedAt));
    }),
  getMyProfile: agentProcedure.query(({ ctx }) => getWorkforceAgentByCode(ctx.agent.traineeCode)),
  // Agent: upload my profile picture (stores the file + saves the URL on my record)
  setMyAvatar: agentProcedure
    .input(z.object({ fileBase64: z.string(), fileName: z.string().max(255), mimeType: z.string().max(100) }))
    .mutation(async ({ input, ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { buf: buffer, ext } = validateUpload(input.fileBase64, input.mimeType, { maxBytes: 5 * 1024 * 1024, imagesOnly: true });
      const key = `agent-avatars/${traineeCode}-${Date.now()}.${ext}`;
      const { storagePut } = await import("./storage");
      const { url } = await storagePut(key, buffer, input.mimeType);
      await updateWorkforceAgent(traineeCode, { avatarUrl: url });
      return { url };
    }),
  // Agent: fill my personal profile ONCE. After submitting it locks; further edits go through HR.
  updateMyProfile: agentProcedure
    .input(z.object({
      // HR-only fields (contractEndDate, probationEndDate, isOnProbation, rehireEligible, rehireNote)
      // are deliberately NOT accepted here — they come from HR, never from the agent.
      nationalId: z.string().max(50).optional(),
      nationalIdExpiry: z.string().max(20).optional(),
      dateOfBirth: z.string().max(20).optional(),
      gender: z.enum(["male", "female"]).optional(),
      nationality: z.string().max(100).optional(),
      maritalStatus: z.enum(["single", "married", "divorced", "widowed"]).optional(),
      militaryStatus: z.enum(["completed", "exempt", "postponed", "not_applicable"]).optional(),
      city: z.string().max(120).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      const me = await getWorkforceAgentByCode(traineeCode);
      if (!me) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
      if (me.profileLocked) throw new TRPCError({ code: "FORBIDDEN", message: "Your profile is already submitted. Please request an update from HR." });
      await updateWorkforceAgent(traineeCode, { ...input, profileLocked: true });
      return { success: true };
    }),

  getCampaignAgents: agentOrStaffProcedure
    .input(z.object({ campaignId: z.number() }))
    .query(async ({ input }) => {
      // agentOrStaffProcedure already guarantees a staff login or a verified agent session.
      // Return limited fields only — no national ID, DOB, salary, emergency contacts.
      // Same roster filter as the admin operation plan: no demo accounts, no one
      // who has left the floor (agents could see resigned ex-colleagues here).
      const agents = (await listWorkforceAgents(input.campaignId) as Array<Record<string,unknown>>)
        .filter(a => {
          const st = a.agentStatus as string | null;
          return !a.isDemo && st !== "resigned" && st !== "terminated" && st !== "blacklisted" && st !== "frozen" && st !== "inactive" && a.isActive !== false;
        });
      return agents.map(a => ({
        traineeCode: a.traineeCode,
        alias: a.alias,
        fullName: a.fullName,
        agentStatus: a.agentStatus,
        isActive: a.isActive,
        campaignId: a.campaignId,
        teamLeader: a.teamLeader,
        offDay1: a.offDay1,
        offDay2: a.offDay2,
        shiftHours: a.shiftHours,
        crdts: a.crdts,
        avatarUrl: a.avatarUrl,
      }));
    }),
  getEligibleCandidates: staffProcedure.query(() => getEligibleCandidatesForOps()),
  getAgentFullProfile: staffProcedure
    // Batch 72: `withPay: false` skips every pay query (the employee-file export asks for only what was ticked).
    .input(z.object({ traineeCode: z.string(), withPay: z.boolean().optional() }))
    .query(async ({ ctx, input }) => {
      const lookup = decodeURIComponent(input.traineeCode).trim();
      // Try exact traineeCode match first
      let agent = await getWorkforceAgentByCode(lookup);
      if (!agent) {
        const { getDb } = await import("./db");
        const { workforceAgents } = await import("../drizzle/schema");
        const { eq, sql: sqlOp } = await import("drizzle-orm");
        const db = await getDb();
        if (db) {
          // Try CRDTS match (agent clicked by CRDTS instead of T-code)
          const [byCrdts] = await db.select({ traineeCode: workforceAgents.traineeCode })
            .from(workforceAgents).where(eq(workforceAgents.crdts, lookup)).limit(1);
          if (byCrdts?.traineeCode) {
            agent = await getWorkforceAgentByCode(byCrdts.traineeCode);
          }
          // Try case-insensitive / trimmed match (handles encoding differences)
          if (!agent) {
            const [byLike] = await db.select({ traineeCode: workforceAgents.traineeCode })
              .from(workforceAgents).where(sqlOp`LOWER(${workforceAgents.traineeCode}) = LOWER(${lookup})`).limit(1); // AP-09: exact, never a % wildcard
            if (byLike?.traineeCode) {
              agent = await getWorkforceAgentByCode(byLike.traineeCode);
            }
          }
        }
      }
      if (!agent) return null;
      // Use the resolved traineeCode for sub-queries
      const resolvedCode = agent.traineeCode ?? lookup;
      // Batch 74 (engineering audit S4, P2): bank and wallet details are pay data. They are read only when pay is asked
      // for AND this login may see this person's pay — the same rule on the profile, the lists and the download.
      const _isManagement = !!(agent as { employeeType?: string | null }).employeeType && (agent as { employeeType?: string | null }).employeeType !== "agent";
      const _mayReadBank = input.withPay !== false && canSeeMoney(ctx.user?.role) && canSeePay(ctx.user?.role)
        && (!_isManagement || (await import("./db")).canSeeManagementPay(ctx.user?.role));
      const [documents, paymentMethods, comments] = await Promise.all([
        getDocumentsByCode(resolvedCode),
        _mayReadBank ? getPaymentMethodsByCode(resolvedCode) : Promise.resolve([] as Awaited<ReturnType<typeof getPaymentMethodsByCode>>),
        getCommentsByCode(resolvedCode),
      ]);
      // Payroll: the live v2 pipeline inserts rows with candidateId NULL and keys
      // them by CRDTS — fetching by candidateId only returned dead v1 rows, so
      // the profile's Payroll/Commission tabs said "no records" while the History
      // tab (crdts-keyed) listed every month. Union both sources, dedupe by id.
      const candidate = agent.candidateId ? await getCandidateById(agent.candidateId) : undefined;
      const wantPay = input.withPay !== false;
      // Batch 72 (CTO review 15 Dec 2026): true when a pay lookup failed — the rows below are then NOT the whole
      // history, and whoever shows or exports them must say so. It used to be swallowed as "non-fatal".
      let payIncomplete = false;
      let payroll = wantPay && agent.candidateId ? await getPayrollByCandidateId(agent.candidateId) : [];
      // Fetch manual adjustments (bonus/deduction entries) for this agent
      let adjustments: Array<{ id: number; crdts: string; month: string; type: string; amount: string; label: string; createdAt: number; createdBy: string | null }> = [];
      try {
        const { getDb, expandCrdtsIdentity, ownedBy, adjOwnedBy } = await import("./db");
        const { payrollRecords, payrollAdjustments } = await import("../drizzle/schema");
        const { desc } = await import("drizzle-orm");
        const db = await getDb();
        if (wantPay && !db) payIncomplete = true;
        if (wantPay && db && agent.crdts) {
          const identity = new Set(await expandCrdtsIdentity(agent.crdts));
          const ids = Array.from(identity);
          if (ids.length) {
            // Batch 6 item 13: this agent's rows (owner id), plus unowned legacy rows by CRDTS — never another agent's.
            const v2rows = await db.select().from(payrollRecords)
              .where(ownedBy(payrollRecords, agent.id, ids)).orderBy(desc(payrollRecords.month));
            payroll = [...payroll.filter(p => !v2rows.some(v => v.id === p.id)), ...v2rows]
              .sort((a, b) => String(b.month ?? "").localeCompare(String(a.month ?? "")));
            // Adjustments under ANY of the agent's identity forms — same widened
            // rule as the payslip and the mark-paid math (exact-string match
            // showed ZERO adjustments for every multi-CRDTS agent).
            adjustments = (await db.select().from(payrollAdjustments))
              .filter(a => adjOwnedBy(a, agent.id, identity)) as typeof adjustments;
          }
        }
      } catch (error) {
        payIncomplete = true;
        console.error("[getAgentFullProfile] pay lookup failed for", agent.traineeCode, error);
      }
      // Identity documents, bank details and pay only leave for MONEY_ROLES.
      if (!canSeeMoney(ctx.user?.role)) {
        return {
          agent: redactAgentRow(agent as unknown as Record<string, unknown>, ctx.user?.role) as typeof agent,
          documents: [] as typeof documents, paymentMethods: [] as typeof paymentMethods, comments,
          candidate: (candidate ? redactAgentRow(candidate as unknown as Record<string, unknown>, ctx.user?.role) : null) as typeof candidate | null,
          payroll: ([] as typeof payroll), adjustments: [] as typeof adjustments, payIncomplete: false,
        };
      }
      // Batch 44: a login with no payroll access keeps identity details and documents, but gets no pay and no
      // bank / wallet details.
      if (!canSeePay(ctx.user?.role)) {
        return { agent, documents, paymentMethods: [] as typeof paymentMethods, comments, candidate: candidate ?? null, payroll: ([] as typeof payroll), adjustments: [] as typeof adjustments, payIncomplete: false };
      }
      // Batch 31: a management employee's pay leaves for HR and the owner only.
      if ((agent as { employeeType?: string | null }).employeeType && (agent as { employeeType?: string | null }).employeeType !== "agent"
        && !(await import("./db")).canSeeManagementPay(ctx.user?.role)) {
        return { agent, documents, paymentMethods: [] as typeof paymentMethods, comments, candidate: candidate ?? null, payroll: ([] as typeof payroll), adjustments: [] as typeof adjustments, payIncomplete: false, payWithheld: "management" as const };
      }
      return { agent, documents, paymentMethods, comments, candidate: candidate ?? null, payroll: payroll ?? [], adjustments, payIncomplete: wantPay && payIncomplete };
    }),

  getMyOperationPlan: agentProcedure
    .input(z.object({ weekOffset: z.number().int().optional() }))
    .query(async ({ ctx, input }) => {
      const __ov = await loadScheduleOverrideMap(); // Batch 6 item 12: dated swap overrides
      const _opCode = ctx.agent.traineeCode;
      const agent = await getWorkforceAgentByCode(_opCode);
      if (!agent || !agent.campaignId) return null;
      // Only show op plan for active agents — resigned/terminated don't appear here
      if (agent.agentStatus && !["active", "inactive", "frozen"].includes(agent.agentStatus)) return null;
      const campaign = await getCampaignById(agent.campaignId as number);
      const now = new Date();
      const dayOfWeek = now.getDay();
      const daysToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
      const monday = new Date(now);
      monday.setDate(now.getDate() + daysToMonday + (input.weekOffset ?? 0) * 7);
      monday.setHours(0, 0, 0, 0);
      const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const FULL_DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
      const weekDays = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        return { date: d, dayOfWeek: d.getDay(), label: DAY_NAMES[d.getDay()], fullLabel: FULL_DAY_NAMES[d.getDay()] };
      });
      const days = weekDays.map(day => {
        const isOff = isOffWithOverride(agent as { traineeCode?: unknown; offDay1?: unknown; offDay2?: unknown }, day as { date: unknown; dayOfWeek: number }, __ov);
        const isCampaignOff = campaign?.workDays === "weekdays" && (day.dayOfWeek === 0 || day.dayOfWeek === 6);
        const overtime = isOvertimeDay(agent, day as { date: unknown }, __ov);
          return { date: day.date.toISOString().split("T")[0], label: day.label, fullLabel: day.fullLabel, status: (isOff || (isCampaignOff && !overtime)) ? "off" : "work" as "off" | "work", overtime };
      });
      return {
        weekStart: monday.toISOString().split("T")[0],
        weekDays: weekDays.map(d => ({ date: d.date.toISOString().split("T")[0], label: d.label, fullLabel: d.fullLabel })),
        days,
        shiftHours: agent.shiftHours,
      };
    }),
  getFullCampaignPlan: agentProcedure
    .input(z.object({ weekOffset: z.number().int().optional() }))
    .query(async ({ ctx, input }) => {
      const __ov = await loadScheduleOverrideMap(); // Batch 6 item 12: dated swap overrides
      const _code = ctx.agent.traineeCode;
      const me = await getWorkforceAgentByCode(_code);
      if (!me || !me.campaignId) return null;
      const campaignId = me.campaignId as number;
      // Same roster filter as the admin operation plan — the agent-facing grid
      // used to include demo accounts, frozen agents and unsettled leavers.
      const agents = (await listWorkforceAgents(campaignId) as Array<Record<string, unknown>>)
        .filter(a => {
          const st = a.agentStatus as string | null;
          return !a.isDemo && st !== "resigned" && st !== "terminated" && st !== "blacklisted" && st !== "frozen" && st !== "inactive" && a.isActive !== false;
        }) as Awaited<ReturnType<typeof listWorkforceAgents>>;
      const campaign = await getCampaignById(campaignId);
      const now = new Date();
      const dayOfWeek = now.getDay();
      const daysToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
      const monday = new Date(now);
      monday.setDate(now.getDate() + daysToMonday + (input.weekOffset ?? 0) * 7);
      monday.setHours(0, 0, 0, 0);
      const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const weekDays = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        return { date: d.toISOString().split("T")[0], dayOfWeek: d.getDay(), label: DAY_NAMES[d.getDay()] };
      });
      const grid = agents.map(agent => ({
        traineeCode: agent.traineeCode,
        fullName: agent.fullName,
        alias: agent.alias,
        teamLeader: agent.teamLeader,
        isMe: agent.traineeCode === _code,
        days: weekDays.map(day => {
          const isOff = isOffWithOverride(agent as { traineeCode?: unknown; offDay1?: unknown; offDay2?: unknown }, day as { date: unknown; dayOfWeek: number }, __ov);
          const isCampaignOff = campaign?.workDays === "weekdays" && (day.dayOfWeek === 0 || day.dayOfWeek === 6);
          const overtime = isOvertimeDay(agent, day as { date: unknown }, __ov);
          return { date: day.date, label: day.label, status: (isOff || (isCampaignOff && !overtime)) ? "off" : "work" as "off" | "work", overtime };
        }),
      }));
      return {
        campaignName: campaign?.name ?? "",
        weekStart: monday.toISOString().split("T")[0],
        weekDays: weekDays.map(d => ({ date: d.date, label: d.label })),
        grid,
        myCode: _code,
      };
    }),
  bulkGenerateCredentials: roleProcedure("manager", "hr")
    .input(z.object({ campaignId: z.number().optional(), force: z.boolean().optional() }))
    .mutation(async ({ input, ctx }) => {
      const agents = await listWorkforceAgents(input.campaignId);
      // One UNIQUE random password per agent (never a shared default), must be changed on first login.
      // Agents who ALREADY have credentials are skipped — regenerating silently
      // locked out everyone mid-shift. force:true (behind a confirm) resets them too.
      const { getAgentCredentialByCandidateId, canSeeManagementPay, managementPayrollIdentity } = await import("./db");
      // Batch 31: a management employee's portal login is issued by HR or the owner only (see assertPortalLoginAllowed).
      const _mgmtCodes = canSeeManagementPay(ctx.user.role) ? null : (await managementPayrollIdentity()).codes;
      const results: Array<{ fullName: string; traineeCode: string; password: string }> = [];
      let skippedExisting = 0;
      for (const agent of agents) {
        if (!agent.traineeCode || !agent.candidateId) continue;
        if (_mgmtCodes?.has(agent.traineeCode)) continue;
        const existing = await getAgentCredentialByCandidateId(agent.candidateId);
        if (existing && !input.force) { skippedExisting++; continue; }
        const pw = generatePassword(agent.traineeCode);
        const passwordHash = await bcrypt.hash(pw, 10);
        await upsertAgentCredential(agent.candidateId, agent.traineeCode, passwordHash, true);
        if (existing) { try { await revokeAgentSessions(agent.traineeCode); } catch { /* non-fatal */ } }
        results.push({ fullName: agent.fullName, traineeCode: agent.traineeCode, password: pw });
      }
      await auditEntry(ctx.user, "bulk_generate_credentials", "campaign", String(input.campaignId ?? "all"), JSON.stringify({ count: results.length, skippedExisting, force: !!input.force }));
      return { generated: results.length, skippedExisting, credentials: results };
    }),
  // Permanently delete an agent and their candidate record (test data / duplicates).
  // Batch 7: HR, managers and OPS MANAGERS may do this (owner/admin always). The money guard below stays:
  // anyone with payroll or commission history must go through resign/terminate, never be erased.
  forceDelete: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({ traineeCode: z.string() }))
    .mutation(async ({ input, ctx }) => {
      // Order matters: VERIFY first — the old version released the T-code and
      // wrote the audit entry before checking the agent even existed.
      const { getDb, agentHasPayrollHistory, releaseTraineeCode } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { workforceAgents } = await import("../drizzle/schema");
      const agent = await db.select({ candidateId: workforceAgents.candidateId })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1);
      if (!agent[0]) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
      const _snapshot = await getWorkforceAgentByCode(input.traineeCode);
      // Money history must survive: an agent with payroll/commission records is
      // archived through the separation flow, never erased.
      if (await agentHasPayrollHistory(input.traineeCode)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This agent has payroll/commission history and cannot be force-deleted. Use the separation flow (resign/terminate + settle) instead." });
      }
      // Audit 18 Nov 2026 (A02): management records share candidateId 0 — remove ONLY this staff code.
      const _cid = agent[0].candidateId;
      await deleteCandidate(_cid, _cid > 0 ? undefined : input.traineeCode);
      await releaseTraineeCode(input.traineeCode);
      await auditEntry(ctx.user, "force_delete_agent", "agent", input.traineeCode, undefined, { before: _snapshot });
      return { success: true };
    }),

  // Batch 7: show the NEXT sequential agent ID without using it up. The code is claimed only when the
  // agent is actually saved (workforce.create), so clicking "Generate" and cancelling leaves no gap.
  generateUniqueId: staffProcedure
    .mutation(async () => {
      const { getNextAvailableTraineeCode } = await import("./db");
      return { code: await getNextAvailableTraineeCode() };
    }),

  /**
   * Promote an agent to a Hub role.
   * - Fully cuts agent portal access (deletes credentials, revokes sessions)
   * - Removes agent from the Operations roster (promotedAt flag)
   * - If the agent's email matches an existing Hub user, auto-assigns their Hub role
   * - Otherwise they should sign in to Hub and the role will be auto-assigned on first login
   */
  promoteToHub: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({
      traineeCode: z.string(),
      hubRole: z.enum(["team_lead", "manager", "hr", "ops_manager", "finance", "it", "admin"]),
      email: z.string().email().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.user?.role !== "admin" && ctx.user?.role !== "owner") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only admins and owners can promote agents." });
      }
      // AP-04: the person must exist and still be employed, and the promotion is logged.
      const before = await getWorkforceAgentByCode(input.traineeCode);
      if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
      if (isTerminalStatusValue(before.agentStatus)) throw new TRPCError({ code: "BAD_REQUEST", message: `${before.fullName} is ${before.agentStatus} — rehire them first.` });
      const { promoteAgentToHub } = await import("./db");
      const result = await promoteAgentToHub(input.traineeCode, input.hubRole, input.email);
      await auditEntry(ctx.user, "promote_to_hub", "agent", input.traineeCode, JSON.stringify({ hubRole: input.hubRole, email: input.email ?? null, hubUserFound: result.hubUserFound }), { before: { employeeType: (before as { employeeType?: string | null }).employeeType ?? null } });
      return result;
    }),
});
// ─── Agent Comments Router ────────────────────────────────────────────────────
const agentCommentsRouter = router({
  // Comments/warnings are supervisory records — the approval layer reads and
  // writes them (hr/managers/ops/team leads); BD and other staff do not.
  listByCode: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({ traineeCode: z.string() }))
    .query(({ input }) => getCommentsByCode(input.traineeCode)),
  listMine: agentProcedure.query(({ ctx }) => getCommentsByCode(ctx.agent.traineeCode)),
  /** Agent confirms they have READ a warning. Own warnings only, stamped once. */
  acknowledge: agentProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { agentComments } = await import("../drizzle/schema");
      const { eq, and, isNull } = await import("drizzle-orm");
      const r = await db.update(agentComments)
        .set({ acknowledgedAt: Date.now() })
        .where(and(
          eq(agentComments.id, input.id),
          eq(agentComments.traineeCode, ctx.agent.traineeCode),
          eq(agentComments.tag, "warning"),
          isNull(agentComments.acknowledgedAt),
        ));
      const affected = (r as unknown as [{ affectedRows?: number }])[0]?.affectedRows ?? 0;
      if (!affected) throw new TRPCError({ code: "BAD_REQUEST", message: "Warning not found or already acknowledged." });
      return { ok: true };
    }),
  add: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({
      traineeCode: z.string(),
      content: z.string().trim().min(1).max(5000),
      tag: z.enum(["note", "warning", "resolved"]).default("note"),
    }))
    .mutation(async ({ input, ctx }) => {
      const out = await addAgentComment({
        traineeCode: input.traineeCode,
        adminName: ctx.user.name ?? ctx.user.email ?? "Admin",
        content: input.content,
        tag: input.tag,
      });
      await auditEntry(ctx.user, "agent_comment_add", "agent", input.traineeCode, JSON.stringify({ tag: input.tag, content: input.content })); // AP-02
      return out;
    }),
  delete: roleProcedure("hr", "manager")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      // AP-02: a deleted comment (it may be a warning the agent already acknowledged) leaves its full text in the log.
      const { getDb } = await import("./db");
      const { agentComments } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      const [before] = db ? await db.select().from(agentComments).where(eq(agentComments.id, input.id)).limit(1) : [];
      if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "Comment not found" });
      const out = await deleteAgentComment(input.id);
      await auditEntry(ctx.user, "agent_comment_delete", "agent", before.traineeCode, undefined, { before });
      return out;
    }),
});

// ─── Payment Methods Router ───────────────────────────────────────────────────
const paymentMethodsRouter = router({
  listMine: agentProcedure.query(({ ctx }) => getPaymentMethodsByCode(ctx.agent.traineeCode)),

  // Batch 74 (engineering audit S4): a management employee's bank and wallet details are part of their pay — HR and
  // the owner only, on every screen. Managers and finance get the same lists without those people.
  listAll: roleProcedure("hr", "finance", "manager").query(async ({ ctx }) => {
    const rows = await listAllPaymentMethods();
    return (await import("./db")).hideManagementPayRows(ctx.user.role, rows.map(r => ({ ...r, agentCode: r.traineeCode }))).then(kept => kept.map(({ agentCode: _a, ...r }) => r));
  }),
  listGrouped: roleProcedure("hr", "finance", "manager").query(async ({ ctx }) => {
    const groups = await listPaymentMethodsGrouped();
    const { canSeeManagementPay, managementPayrollIdentity } = await import("./db");
    if (canSeeManagementPay(ctx.user.role)) return groups;
    const m = await managementPayrollIdentity();
    return groups.filter(g => !m.codes.has((g as { traineeCode: string }).traineeCode));
  }),

  upsert: agentProcedure
    .input(z.object({
      id: z.number().optional(),
      type: z.enum(["wallet", "bank"]),
      walletProvider: z.enum(["vodafone_cash", "orange_cash"]).optional(),
      walletPhone: z.string().optional(),
      walletName: z.string().optional(),
      bankName: z.string().optional(),
      bankAccountOrPhone: z.string().optional(),
      bankFullName: z.string().optional(),
      isPreferred: z.boolean().optional(),
    }))
    .mutation(({ ctx, input }) => {
      const _pmUCode = ctx.agent.traineeCode;
      return upsertPaymentMethod({ ...input, traineeCode: _pmUCode });
    }),

  setPreferred: agentProcedure
    .input(z.object({ id: z.number() }))
    .mutation(({ ctx, input }) => {
      const _pmPCode = ctx.agent.traineeCode;
      return setPaymentMethodPreferred(input.id, _pmPCode);
    }),

  delete: agentProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const _pmDCode = ctx.agent.traineeCode;
      // Verify ownership — only delete if this payment method belongs to the caller
      const { getDb } = await import("./db");
      const { agentPaymentMethods } = await import("../drizzle/schema");
      const { eq, and } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [pm] = await db.select({ id: agentPaymentMethods.id }).from(agentPaymentMethods)
        .where(and(eq(agentPaymentMethods.id, input.id), eq(agentPaymentMethods.traineeCode, _pmDCode))).limit(1);
      if (!pm) throw new TRPCError({ code: "FORBIDDEN", message: "You can only delete your own payment methods." });
      const out = await deletePaymentMethod(input.id);
      // Batch 75 (R9): say what the Hub actually did with the preferred method.
      const warnings = out.left === 0 ? ["You now have no payment method on record. Add one so your salary can be paid."]
        : out.switched ? [`That was your preferred method. Your salary is now set to go to ${out.nowPreferred} — the Hub picked it because it is the one you have left${out.left > 1 ? " that was added first" : ""}. Check that it is right, or choose another one as preferred.`] : [];
      return { ok: true, warnings };
    }),

  addComment: roleProcedure("hr", "finance", "manager")
    .input(z.object({ id: z.number(), comment: z.string().max(2000) }))
    .mutation(async ({ ctx, input }) => {
      const before = await paymentMethodById(input.id);
      if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "Payment method not found" });
      await (await import("./db")).assertManagementPayAllowed(ctx.user.role, { agentCode: before.traineeCode }); // Batch 74 (S4)
      await addPaymentMethodComment(input.id, input.comment);
      await auditEntry(ctx.user, "payment_method_comment", "agent", before.traineeCode, JSON.stringify({ id: input.id, comment: input.comment }));
    }),
  // Agent-profile audit AP-01 (27 Nov 2026): where someone is paid must never change without a trace. Every staff
  // change to a payment method is logged with what it was before.
  adminUpsert: roleProcedure("hr", "finance", "manager")
    .input(z.object({
      id: z.number().optional(),
      traineeCode: z.string().min(1),
      type: z.enum(["wallet", "bank"]),
      walletProvider: z.enum(["vodafone_cash", "orange_cash"]).optional(),
      walletPhone: z.string().max(64).optional(),
      walletName: z.string().max(255).optional(),
      bankName: z.string().max(255).optional(),
      bankAccountOrPhone: z.string().max(255).optional(),
      bankFullName: z.string().max(255).optional(),
      isPreferred: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      if (!(await getWorkforceAgentByCode(input.traineeCode))) throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found" });
      await (await import("./db")).assertManagementPayAllowed(ctx.user.role, { agentCode: input.traineeCode }); // Batch 74 (S4)
      const before = input.id ? await paymentMethodById(input.id) : null;
      await upsertPaymentMethod(input);
      await auditEntry(ctx.user, input.id ? "payment_method_update" : "payment_method_add", "agent", input.traineeCode, undefined, { before, after: input });
    }),
  adminDelete: roleProcedure("hr", "finance", "manager")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      // The old guard here compared the payroll table's dialer number with the staff code, so it never matched for
      // dialer agents and blocked nothing. Deleting is allowed; it is logged with the full record that was removed.
      const before = await paymentMethodById(input.id);
      if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "Payment method not found" });
      await (await import("./db")).assertManagementPayAllowed(ctx.user.role, { agentCode: before.traineeCode }); // Batch 74 (S4)
      const out = await deletePaymentMethod(input.id);
      await auditEntry(ctx.user, "payment_method_delete", "agent", before.traineeCode, JSON.stringify({ wasPreferred: out.wasPreferred, left: out.left, switchedPreferred: out.switched }), { before });
      // Batch 75 (R9): the employee did not choose the method that is now preferred — the person deleting is told.
      const warnings = out.left === 0 ? [`${before.traineeCode} now has no payment method on record.`]
        : out.switched ? [`That was ${before.traineeCode}'s preferred method. The Hub has made ${out.nowPreferred} their preferred one because it is what is left — the employee did NOT choose it. Confirm it with them before paying.`] : [];
      return { ok: true, warnings };
    }),
  adminSetPreferred: roleProcedure("hr", "finance", "manager")
    .input(z.object({ id: z.number(), traineeCode: z.string() }))
    .mutation(async ({ ctx, input }) => {
      // The method must be this person's — otherwise the old code cleared their preferred method and set none.
      const target = await paymentMethodById(input.id);
      if (!target || target.traineeCode !== input.traineeCode) throw new TRPCError({ code: "NOT_FOUND", message: "Payment method not found for this employee" });
      await (await import("./db")).assertManagementPayAllowed(ctx.user.role, { agentCode: input.traineeCode }); // Batch 74 (S4)
      await setPaymentMethodPreferred(input.id, input.traineeCode);
      await auditEntry(ctx.user, "payment_method_set_preferred", "agent", input.traineeCode, JSON.stringify({ id: input.id }));
    }),
});

/** Batch 49: the only fields a team lead may change on an agent's record. */
const TEAM_LEAD_EDITABLE = new Set(["teamLeader", "shiftHours", "offDay1", "offDay2"]);

/** One payment method row, for the audit trail. */
async function paymentMethodById(id: number) {
  const { getDb } = await import("./db");
  const { agentPaymentMethods } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) return null;
  const [row] = await db.select().from(agentPaymentMethods).where(eq(agentPaymentMethods.id, id)).limit(1);
  return row ?? null;
}

// ─── Documents Router ─────────────────────────────────────────────────────────
const documentsRouter = router({
  listMine: agentProcedure.query(({ ctx }) => getDocumentsByCode(ctx.agent.traineeCode)),

  listAll: roleProcedure("hr", "manager").query(() => listAllDocuments()),

  /** Get/set agent portal lock state — admin/owner only */
  getPortalLock: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const { appSettings } = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return { locked: false, message: "" };
    const [row] = await db.select().from(appSettings).where(eq(appSettings.key, "portal_locked")).limit(1);
    const [msgRow] = await db.select().from(appSettings).where(eq(appSettings.key, "portal_lock_message")).limit(1);
    return { locked: row?.value === "true", message: msgRow?.value ?? "" };
  }),

  setPortalLock: adminProcedure
    .input(z.object({ locked: z.boolean(), message: z.string().max(200).optional() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { appSettings } = await import("../drizzle/schema");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const now = Date.now();
      await db.insert(appSettings).values({ key: "portal_locked", value: String(input.locked), updatedAt: now, updatedBy: ctx.user?.name ?? ctx.user?.email ?? "admin" })
        .onDuplicateKeyUpdate({ set: { value: String(input.locked), updatedAt: now, updatedBy: ctx.user?.name ?? ctx.user?.email ?? "admin" } });
      if (input.message !== undefined) {
        await db.insert(appSettings).values({ key: "portal_lock_message", value: input.message, updatedAt: now, updatedBy: ctx.user?.name ?? ctx.user?.email ?? "admin" })
          .onDuplicateKeyUpdate({ set: { value: input.message, updatedAt: now } });
      }
      // Bust the shared 30s cache so the lock takes effect on the NEXT request,
      // not up to half a minute later (and unlock doesn't keep kicking agents).
      const { invalidatePortalLockCache } = await import("./_core/portalLock");
      invalidatePortalLockCache();
      await auditEntry(ctx.user, input.locked ? "portal_locked" : "portal_unlocked", "system", "portal", JSON.stringify({ message: input.message, by: ctx.user?.name }));
      return { ok: true };
    }),

  /** Batch 6 item 3: HR/manager (owner/admin via the central policy). Dates are validated and must be
   *  chronological; any field not listed here is REJECTED (strict schema), never silently dropped. */
  markContractSigned: roleProcedure("hr", "manager")
    .input(z.object({
      traineeCodes: z.array(z.string().min(1).max(100)).min(1).max(500),
      contractStartDate: z.string().max(20).optional(),
      contractEndDate: z.string().max(20).optional(),
      probationEndDate: z.string().max(20).optional(),
      isOnProbation: z.boolean().optional(),
    }).strict())
    .mutation(async ({ ctx, input }) => {
      const { contractDatesError } = await import("./_core/policy");
      const start = input.contractStartDate || null;
      const end = input.contractEndDate || null;
      const probationEnd = input.probationEndDate || null;
      const dateErr = contractDatesError({ start, end, probationEnd });
      if (dateErr) throw new TRPCError({ code: "BAD_REQUEST", message: dateErr });
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const { workforceAgents } = await import("../drizzle/schema");
      const { inArray } = await import("drizzle-orm");
      const codes = Array.from(new Set(input.traineeCodes));
      const before = await db.select({ traineeCode: workforceAgents.traineeCode, contractSigned: workforceAgents.contractSigned, contractStartDate: workforceAgents.contractStartDate, contractEndDate: workforceAgents.contractEndDate, probationEndDate: workforceAgents.probationEndDate, isOnProbation: workforceAgents.isOnProbation })
        .from(workforceAgents).where(inArray(workforceAgents.traineeCode, codes));
      const missing = codes.filter(c => !before.some(b => b.traineeCode === c));
      if (missing.length) throw new TRPCError({ code: "NOT_FOUND", message: `Unknown agent code(s): ${missing.slice(0, 10).join(", ")}` });
      const updates: Record<string, unknown> = { contractSigned: true };
      if (input.contractStartDate !== undefined) updates.contractStartDate = start;
      if (input.contractEndDate !== undefined) updates.contractEndDate = end;
      if (input.probationEndDate !== undefined) updates.probationEndDate = probationEnd;
      if (input.isOnProbation !== undefined) updates.isOnProbation = input.isOnProbation;
      await db.update(workforceAgents).set(updates as never).where(inArray(workforceAgents.traineeCode, codes));
      await auditEntry(ctx.user, "mark_contract_signed", "workforce_agents", codes.join(",").slice(0, 100), JSON.stringify({ count: codes.length }), { before, after: updates });
      return { updated: codes.length };
    }),

  listByAgent: roleProcedure("hr", "manager")
    .input(z.object({ traineeCode: z.string() }))
    .query(({ input }) => getDocumentsByCode(input.traineeCode)),

  upload: agentProcedure
    .input(z.object({
      id: z.number().optional(),
      docType: z.string().min(1),
      fileUrl: z.string().url(),
      fileName: z.string().optional(),
    }))
    .mutation(({ ctx, input }) => {
      const _docUCode = ctx.agent.traineeCode;
      return upsertAgentDocument({ ...input, traineeCode: _docUCode });
    }),

  uploadFile: agentProcedure
    .input(z.object({
      id: z.number().optional(),
      docType: z.string().min(1),
      fileBase64: z.string(),
      fileName: z.string(),
      mimeType: z.string().default("application/octet-stream"),
    }))
    .mutation(async ({ ctx, input }) => {
      const _docFCode = ctx.agent.traineeCode;
      const { storagePut } = await import("./storage");
      const { buf, ext } = validateUpload(input.fileBase64, input.mimeType, { maxBytes: 10 * 1024 * 1024 });
      const safeDocType = input.docType.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
      const key = `agent-docs/${_docFCode}/${safeDocType}-${Date.now()}.${ext}`;
      const { url } = await storagePut(key, buf, input.mimeType);
      await upsertAgentDocument({ id: input.id, traineeCode: _docFCode, docType: input.docType, fileUrl: url, fileName: input.fileName });
      return { url };
    }),

  review: roleProcedure("hr", "manager")
    .input(z.object({
      id: z.number(),
      status: z.enum(["approved", "rejected"]),
      adminComment: z.string().optional(),
    }))
    .mutation(({ input }) => reviewAgentDocument(input.id, input.status, input.adminComment)),

  /** Admin uploads a document on behalf of an agent (no agent cookie required). */
  uploadForAgent: roleProcedure("hr", "manager")
    .input(z.object({
      traineeCode: z.string().min(1),
      docType: z.string().min(1),
      fileBase64: z.string(),
      fileName: z.string(),
      mimeType: z.string().default("application/octet-stream"),
    }))
    .mutation(async ({ ctx, input }) => {
      const { storagePut } = await import("./storage");
      const { buf, ext } = validateUpload(input.fileBase64, input.mimeType, { maxBytes: 10 * 1024 * 1024 });
      const safeCode = input.traineeCode.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
      const safeDocType = input.docType.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
      const key = `agent-docs/${safeCode}/${safeDocType}-${Date.now()}.${ext}`;
      const { url } = await storagePut(key, buf, input.mimeType);
      await upsertAgentDocument({ traineeCode: input.traineeCode, docType: input.docType, fileUrl: url, fileName: input.fileName });
      await auditEntry(ctx.user, "admin_upload_document", "agent", input.traineeCode, JSON.stringify({ docType: input.docType, fileName: input.fileName }));
      return { url };
    }),
});

// ─── Schedule Change Router ───────────────────────────────────────────────────
/** Batch 6 item 13: workforce_agents.id for a trainee code (null when the agent has no workforce row). */
async function workforceIdByCode(exec: any, traineeCode: string): Promise<number | null> {
  const { workforceAgents } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const [r] = await exec.select({ id: workforceAgents.id }).from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
  return r?.id ?? null;
}

// ─── Schedule overrides (Batch 6 item 12) ─────────────────────────────────────
/** traineeCode → (Monday YYYY-MM-DD → off days) for overrides from 8 weeks back onward. */
async function loadScheduleOverrideMap(fromKey?: string): Promise<Map<string, Map<string, { offDay1: number | null; offDay2: number | null }>>> {
  const out = new Map<string, Map<string, { offDay1: number | null; offDay2: number | null }>>();
  try {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return out;
    const { scheduleOverrides } = await import("../drizzle/schema");
    const { gte, and, isNull } = await import("drizzle-orm");
    const { businessDateKey } = await import("./_core/time");
    const { mondayOf } = await import("./_core/policy");
    const from = new Date(`${mondayOf(fromKey ?? businessDateKey())}T00:00:00Z`); if (!fromKey) from.setUTCDate(from.getUTCDate() - 56);
    const rows = await db.select().from(scheduleOverrides).where(and(gte(scheduleOverrides.weekOf, from.toISOString().slice(0, 10)), isNull(scheduleOverrides.cancelledAt)));
    for (const r of rows) {
      const m = out.get(r.traineeCode) ?? new Map();
      m.set(r.weekOf, { offDay1: r.offDay1, offDay2: r.offDay2 });
      out.set(r.traineeCode, m);
    }
  } catch { /* table absent before migration 0029 — fall back to permanent off days */ }
  // Batch 63 (owner decision 7 Dec 2026): approved overtime = the employee works on their day off. The day is
  // carried in the same map under "work:<date>", so EVERY screen that asks "is this day off?" (operation plan,
  // headcount forecast, attendance, time export, dialer check) answers "no, working" without its own rule.
  try {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (db) {
      const { overtimeRequests } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const rows = await db.select({ traineeCode: overtimeRequests.traineeCode, workDate: overtimeRequests.workDate, status: overtimeRequests.status }).from(overtimeRequests).where(eq(overtimeRequests.status, "approved"));
      for (const r of rows) {
        if (r.status !== "approved") continue;
        const m = out.get(r.traineeCode) ?? new Map();
        m.set(OVERTIME_DAY(r.workDate), { offDay1: null, offDay2: null });
        out.set(r.traineeCode, m);
      }
    }
  } catch { /* table overtime_requests not created yet — nobody has overtime */ }
  return out;
}
const OVERTIME_DAY = (day: string) => `work:${day}`;
/** true when this employee has APPROVED overtime on this day (their day off is cancelled). */
function isOvertimeDay(agent: { traineeCode?: unknown }, day: { date: unknown }, ov: Map<string, Map<string, { offDay1: number | null; offDay2: number | null }>>): boolean {
  const key = day.date instanceof Date ? day.date.toISOString().slice(0, 10) : String(day.date).slice(0, 10);
  return !!ov.get(String(agent.traineeCode ?? ""))?.has(OVERTIME_DAY(key));
}
function isOffWithOverride(agent: { traineeCode?: unknown; offDay1?: unknown; offDay2?: unknown }, day: { date: unknown; dayOfWeek: number }, ov: Map<string, Map<string, { offDay1: number | null; offDay2: number | null }>>): boolean {
  if (isOvertimeDay(agent, day, ov)) return false; // approved overtime: a working day
  const key = day.date instanceof Date ? day.date.toISOString().slice(0, 10) : String(day.date).slice(0, 10);
  const weekMap = ov.get(String(agent.traineeCode ?? ""));
  if (weekMap && weekMap.size) {
    const d = new Date(`${key}T00:00:00Z`); const dow = d.getUTCDay();
    d.setUTCDate(d.getUTCDate() + (dow === 0 ? -6 : 1 - dow));
    const o = weekMap.get(d.toISOString().slice(0, 10));
    if (o) return day.dayOfWeek === o.offDay1 || day.dayOfWeek === o.offDay2;
  }
  return agent.offDay1 === day.dayOfWeek || agent.offDay2 === day.dayOfWeek;
}

const scheduleChangeRouter = router({
  request: agentProcedure
    .input(z.object({
      targetCode: z.string().min(1),
      requesterNewOff1: z.number().int().min(0).max(6).optional(),
      requesterNewOff2: z.number().int().min(0).max(6).optional(),
      targetNewOff1: z.number().int().min(0).max(6).optional(),
      targetNewOff2: z.number().int().min(0).max(6).optional(),
      message: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const _scCode = ctx.agent.traineeCode;
      await createScheduleChangeRequest({ ...input, requesterCode: _scCode });
      // Notify target agent
      const target = await getWorkforceAgentByCode(input.targetCode);
      if (target) {
        await createAgentNotification({
          candidateId: target.candidateId,
          message: `${_scCode} has requested a schedule swap with you. Please review in the portal.`,
          type: "general",
          relatedId: null,
        });
      }
      return { success: true };
    }),

  listMine: agentProcedure.query(({ ctx }) => listScheduleChangeRequestsByCode(ctx.agent.traineeCode)),

  // Active colleagues an agent can pick to swap with (excludes self + resigned).
  listColleagues: agentProcedure.query(async ({ ctx }) => {
    const _me = ctx.agent.traineeCode;
    const all = await listWorkforceAgents();
    // Same client only (Quantum agents swap with Quantum agents), never demo accounts.
    const { getAgentTimeTrackingAccess } = await import("./db");
    const myAccess = await getAgentTimeTrackingAccess(_me);
    const campaignClient = new Map((await listCampaigns()).map(c => [c.id, c.clientId ?? null]));
    return (all as Array<Record<string, unknown>>)
      .filter(a => a.traineeCode && a.traineeCode !== _me && a.agentStatus === "active" && a.isActive !== false && !a.isDemo)
      .filter(a => myAccess.clientId == null || campaignClient.get(a.campaignId as number) === myAccess.clientId)
      .map(a => ({
        traineeCode: a.traineeCode as string,
        name: (a.fullName as string) || (a.alias as string) || (a.traineeCode as string),
        alias: (a.alias as string) || "",
        offDay1: (a.offDay1 as number | null) ?? null,
        offDay2: (a.offDay2 as number | null) ?? null,
      }))
      .sort((x, y) => x.name.localeCompare(y.name));
  }),

  listAll: staffProcedure.query(() => listAllScheduleChangeRequests()),

  peerApprove: agentProcedure
    .input(z.object({ id: z.number(), approve: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const _scCallerCode = ctx.agent.traineeCode;
      const reqs = await listAllScheduleChangeRequests();
      const req = reqs.find(r => r.id === input.id);
      if (!req) throw new TRPCError({ code: "NOT_FOUND", message: "Swap request not found" });
      // Verify caller is the target of this swap request
      if (_scCallerCode !== req.targetCode) {
        throw new TRPCError({ code: "FORBIDDEN", message: "You can only approve schedule swaps where you are the target agent." });
      }
      if (req.status !== "pending_peer") {
        throw new TRPCError({ code: "BAD_REQUEST", message: `This swap is already ${req.status.replace(/_/g, " ")}.` });
      }
      if (input.approve) {
        await updateScheduleChangeRequest(input.id, {
          status: "pending_manager",
          peerApprovedAt: Date.now(),
        });
        // Notify admin that peer has approved and manager review is needed
        if (req) {
          await notifyOwner({
            title: "Schedule Change Needs Your Approval",
            content: `${req.requesterCode} and ${req.targetCode} have agreed to swap schedules. Peer approval complete — please review and approve or reject in the Request Center.`,
          }).catch(() => {});
          // Also ping the management Slack channel so it surfaces in real time.
          const _mgmtHook = process.env.SLACK_MANAGEMENT_WEBHOOK || process.env.SLACK_ADMIN_WEBHOOK;
          if (_mgmtHook) {
            fetch(_mgmtHook, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                text: `:calendar: *Schedule Change Needs Approval*\n${req.requesterCode} and ${req.targetCode} have agreed to swap schedules. Peer approval is complete — review and approve/reject in the Request Center.`,
              }),
            }).catch(() => {});
          }
        }
      } else {
        await updateScheduleChangeRequest(input.id, { status: "rejected" });
        // Peer declined → close it and tell the requester (A). It never reaches admin.
        if (req) {
          const requester = await getWorkforceAgentByCode(req.requesterCode);
          if (requester) {
            await createAgentNotification({
              candidateId: requester.candidateId,
              message: `${req.targetCode} declined your schedule swap request. It has been closed and was not sent to the admin.`,
              type: "general",
              relatedId: null,
            }).catch(() => {});
          }
        }
      }
      return { success: true };
    }),

  /**
   * Batch 6 item 12: HR / manager / ops manager only (owner/admin via policy). ONE transaction with the
   * request row locked. Approval records a one-week override per agent (schedule_overrides) for the swap
   * week — permanent off days are never overwritten, and a future week's swap only takes effect that week.
   */
  // Batch 67 (owner decision 11 Dec 2026): a team lead approves a schedule swap as well.
  managerApprove: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({
      id: z.number().int().positive(),
      approve: z.boolean(),
      managerComment: z.string().max(1000).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { scheduleChangeRequests: scT, scheduleOverrides: soT } = await import("../drizzle/schema");
      const { eq, and, inArray, isNull } = await import("drizzle-orm");
      const { businessDateKey } = await import("./_core/time");
      const { mondayOf } = await import("./_core/policy");
      const decidedBy = ctx.user.name ?? ctx.user.email ?? "manager";
      const now = Date.now();
      const { isDuplicateKeyError, isRetryableTxError } = await import("./paymentEvents");
      const outcome = await db.transaction(async (tx) => {
        const [req] = await tx.select().from(scT).where(eq(scT.id, input.id)).for("update").limit(1);
        if (!req) throw new TRPCError({ code: "NOT_FOUND", message: "Swap request not found" });
        if (req.status !== "pending_manager") {
          throw new TRPCError({ code: "BAD_REQUEST", message: `This swap is already ${req.status.replace(/_/g, " ")}.` });
        }
        if (!input.approve) {
          await tx.update(scT).set({ status: "rejected", managerComment: input.managerComment ?? null }).where(eq(scT.id, input.id));
          return { req, approved: false as const, weekOf: null as string | null };
        }
        // The swap week: the requested week when it has not ended yet; a week already over becomes
        // the CURRENT week (Cairo). A future week stays in the future — nothing changes until then.
        const thisWeek = mondayOf(businessDateKey());
        const asked = req.swapWeekOf ? mondayOf(String(req.swapWeekOf).slice(0, 10)) : null;
        const weekOf = asked && asked >= thisWeek ? asked : thisWeek;
        const rows: Array<typeof soT.$inferInsert> = [];
        if (req.requesterNewOff1 != null) rows.push({ traineeCode: req.requesterCode, weekOf, offDay1: req.requesterNewOff1, offDay2: req.requesterNewOff2 ?? null, sourceRequestId: req.id, createdBy: decidedBy, createdAt: now });
        if (req.targetNewOff1 != null) rows.push({ traineeCode: req.targetCode, weekOf, offDay1: req.targetNewOff1, offDay2: req.targetNewOff2 ?? null, sourceRequestId: req.id, createdBy: decidedBy, createdAt: now });
        if (!rows.length) throw new TRPCError({ code: "BAD_REQUEST", message: "This swap has no new off days to apply." });
        const clash = await tx.select({ traineeCode: soT.traineeCode }).from(soT)
          .where(and(inArray(soT.traineeCode, rows.map(r => r.traineeCode)), eq(soT.weekOf, weekOf), isNull(soT.cancelledAt))).for("update");
        if (clash.length) throw new TRPCError({ code: "CONFLICT", message: `${clash.map(c => c.traineeCode).join(", ")} already has a schedule change for the week of ${weekOf}.` });
        await tx.insert(soT).values(rows);
        await tx.update(scT).set({ status: "approved", swapWeekOf: weekOf, managerApprovedAt: now, managerComment: input.managerComment ?? null }).where(eq(scT.id, input.id));
        return { req, approved: true as const, weekOf };
      }).catch((e: unknown) => {
        // Two different swaps for the same agent+week approved at the same moment: one wins, the other is a clean conflict.
        if (isDuplicateKeyError(e) || isRetryableTxError(e)) throw new TRPCError({ code: "CONFLICT", message: "Another schedule change for this week was approved at the same time. Refresh and review." });
        throw e;
      });
      await auditEntry(ctx.user, outcome.approved ? "schedule_swap_approved" : "schedule_swap_rejected", "schedule_change_request", String(input.id),
        JSON.stringify({ weekOf: outcome.weekOf }), { before: { status: "pending_manager" }, after: { status: outcome.approved ? "approved" : "rejected", weekOf: outcome.weekOf } });
      // Notifications only after the decision is committed.
      const { req } = outcome;
      const requester = await getWorkforceAgentByCode(req.requesterCode);
      if (outcome.approved) {
        const target = await getWorkforceAgentByCode(req.targetCode);
        const msg = `Your schedule change for the week of ${outcome.weekOf} has been approved.`;
        if (requester) await createAgentNotification({ candidateId: requester.candidateId, message: msg, type: "general", relatedId: input.id });
        if (target) await createAgentNotification({ candidateId: target.candidateId, message: `A schedule change involving you for the week of ${outcome.weekOf} has been approved.`, type: "general", relatedId: input.id });
      } else if (requester) {
        await createAgentNotification({ candidateId: requester.candidateId, message: "Your schedule change request was rejected.", type: "general", relatedId: input.id });
      }
      return { success: true, weekOf: outcome.weekOf };
    }),
});

// ─── Overtime Router ──────────────────────────────────────────────────────────
// ─── Break Schedule Router ────────────────────────────────────────────────────
const breakScheduleRouter = router({
  // Admin: replace all break slots for multiple agent+date combinations
  upsert: staffProcedure
    .input(z.object({
      entries: z.array(z.object({
        agentCode: z.string(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        slots: z.array(z.object({
          breakStart: z.string().regex(/^\d{2}:\d{2}$/),
          breakEnd: z.string().regex(/^\d{2}:\d{2}$/),
        })).max(50),
      })).max(500),
    }))
    .mutation(({ input }) => bulkReplaceBreaks(input.entries)),
  // Admin: get breaks for a specific agent in a date range
  getByAgent: staffProcedure
    .input(z.object({
      agentCode: z.string(),
      startDate: z.string(),
      endDate: z.string(),
    }))
    .query(({ input }) => getBreakSchedulesByAgent(input.agentCode, input.startDate, input.endDate)),
  // Admin: get all breaks in a date range (for overview)
  getByDateRange: staffProcedure
    .input(z.object({ startDate: z.string(), endDate: z.string() }))
    .query(({ input }) => getBreakSchedulesByDateRange(input.startDate, input.endDate)),
  // Admin: delete a specific break entry
  delete: staffProcedure
    .input(z.object({ agentCode: z.string(), date: z.string() }))
    .mutation(({ input }) => deleteBreakSchedule(input.agentCode, input.date)),
  // Agent: get own breaks for current week
  getMyBreaks: agentProcedure
    .input(z.object({ startDate: z.string(), endDate: z.string() }))
    .query(async ({ input, ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      return getBreakSchedulesByAgent(traineeCode, input.startDate, input.endDate);
    }),
});

// ─── Separation Router ────────────────────────────────────────────
/**
 * Batch 48 (owner decision 27 Nov 2026): a working employee is never terminated, and a resignation is never
 * recorded, without a reason from the list AND written notes — the same rule as rejecting or blacklisting a
 * candidate. Returns the text saved on the separation record ("<Reason> — <notes>").
 * Also: nobody ends their OWN employment with these buttons (agent-profile audit AP-05).
 */
async function exitReasonText(user: { openId?: string | null; role?: string | null } | null | undefined, agentCode: string, kind: "terminated" | "resigned", reasonCode: string | undefined, notes: string): Promise<string> {
  const { decisionProblem, decisionText } = await import("../shared/decisionReasons");
  const problem = decisionProblem(kind, reasonCode, notes);
  if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
  await assertNotOwnRecord(user, agentCode, kind === "terminated" ? "terminate yourself" : "record your own resignation");
  // Batch 49 (owner decision 27 Nov 2026): a management employee's exit is for HR and the owner only — the same
  // people who handle management pay. Managers and operations managers still handle agents.
  const person = await getWorkforceAgentByCode(agentCode);
  const type = (person as { employeeType?: string | null } | undefined)?.employeeType ?? "agent";
  if (person && type !== "agent" && !["hr", "owner", "admin"].includes(user?.role ?? "")) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Only HR or the owner can end a management employee's employment." });
  }
  return decisionText(kind, reasonCode!, notes);
}
/** The employee record behind `agentCode` must not be the signed-in person's own. */
async function assertNotOwnRecord(user: { openId?: string | null } | null | undefined, agentCode: string, what: string): Promise<void> {
  if (!user?.openId) return;
  const mine = await allWorkforceRowsForLogin(user.openId);
  if (mine.some(m => m.traineeCode === agentCode)) throw new TRPCError({ code: "FORBIDDEN", message: `You cannot ${what}. Ask HR or the owner.` });
}

const separationRouter = router({
  // Admin: mark agent as resigned on-spot (status resigned; candidate labeled resigned)
  resignOnSpot: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({ agentCode: z.string(), reason: z.string().min(1), reasonCode: z.string().max(40).optional() }))
    .mutation(async ({ input, ctx }) => {
      if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED" });
      const adminName = ctx.user.name ?? ctx.user.email ?? "Unknown Admin";
      input.reason = await exitReasonText(ctx.user, input.agentCode, "resigned", input.reasonCode, input.reason);
      await markAgentResignedOnSpot(input.agentCode, input.reason, adminName);
      await auditEntry(ctx.user, "resign_on_spot", "agent", input.agentCode, JSON.stringify({ reasonCode: input.reasonCode, reason: input.reason })); // A06
      // markAgentResignedOnSpot already handles: status update, credential deletion,
      // session revocation, candidate status, exit process row, CRDTS archiving.
      // Just invalidate the in-memory session cache here.
      invalidateAgentSessionCache(input.agentCode);
      return { success: true };
    }),

  // Admin: terminate agent
  terminate: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({ agentCode: z.string(), reason: z.string().min(1), reasonCode: z.string().max(40).optional() }))
    .mutation(async ({ input, ctx }) => {
      if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED" });
      const adminName = ctx.user.name ?? ctx.user.email ?? "Unknown Admin";
      input.reason = await exitReasonText(ctx.user, input.agentCode, "terminated", input.reasonCode, input.reason);
      await terminateAgent(input.agentCode, input.reason, adminName);
      await auditEntry(ctx.user, "terminate_agent", "agent", input.agentCode, JSON.stringify({ reasonCode: input.reasonCode, reason: input.reason })); // A06
      // terminateAgent already handles: status update, credential deletion,
      // session revocation, candidate status, exit process row, CRDTS archiving.
      // Just invalidate the in-memory session cache here.
      invalidateAgentSessionCache(input.agentCode);
      return { success: true };
    }),

  // Admin: approve a resignation request submitted by agent
  // Batch 67 (owner decision 11 Dec 2026): a team lead approves a resignation request as well.
  approveResignation: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({
      agentCode: z.string(),
      requestId: z.number(),
      adminReply: z.string().optional(),
      adminLastWorkingDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), // YYYY-MM-DD set by admin
    }))
    .mutation(async ({ input, ctx }) => {
      const adminName = ctx.user?.name ?? ctx.user?.email ?? "Unknown Admin";
      // Batch 10 (HR-17): no immediate logout. An agent working their notice keeps the portal (schedule, payslip,
      // requests) until the last working day; the separation cascade removes access on that day — or right now
      // when the last day has already passed (approveResignationRequest → alreadyDue).
      const { approveResignationRequestSerialized } = await import("./resignationDecision");
      await approveResignationRequestSerialized({ ...input, decidedBy: adminName, actor: ctx.user });
      return { success: true };
    }),

  // Admin/Agent: get separation history for an agent
  getByAgent: staffProcedure
    .input(z.object({ agentCode: z.string() }))
    .query(({ input }) => getSeparationsByAgent(input.agentCode)),
  /** Full list of resigned + terminated + archived agents with all their data. */
  listFormerAgents: staffProcedure
    .query(async ({ ctx }) => {
      const money = canSeeMoney(ctx.user?.role);
      const pay$ = canSeePay(ctx.user?.role); // Batch 44: identity details follow the role; pay follows payroll access
      const { getDb, canSeeManagementPay: _faCan } = await import("./db");
      const { eq, or, inArray, desc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const { workforceAgents, agentRequests, payrollRecords, cycleStats, agentViolations, coachingSessions, clientLogouts } = await import("../drizzle/schema");
      // Former = TERMINAL statuses only. Frozen/inactive/on-notice agents are still
      // on the roster — listing them here invited "Rehire" on people who never left.
      const agents = await db.select().from(workforceAgents).where(
        inArray(workforceAgents.agentStatus, ["resigned", "terminated", "blacklisted"])
      );
      if (agents.length === 0) return [];
      const codes = agents.map(a => a.traineeCode);
      // Fetch supporting data in parallel
      const crdtsList = agents.map(a => a.crdts ?? "").filter(Boolean);
      const [requests, payroll, cycles, violations, coaching, logouts] = await Promise.all([
        db.select().from(agentRequests).where(inArray(agentRequests.traineeCode, codes)).orderBy(desc(agentRequests.createdAt)),
        db.select().from(payrollRecords).where(inArray(payrollRecords.agentCode, codes)).orderBy(desc(payrollRecords.month)),
        crdtsList.length > 0 ? db.select().from(cycleStats).where(inArray(cycleStats.crdts, crdtsList)) : [],
        db.select().from(agentViolations).where(inArray(agentViolations.agentCode, codes)),
        db.select().from(coachingSessions).where(inArray(coachingSessions.agentCode, codes)),
        crdtsList.length > 0 ? db.select().from(clientLogouts).where(inArray(clientLogouts.crdts, crdtsList)) : [],
      ]);
      // Group by traineeCode
      const reqByCode = requests.reduce((m, r) => { (m[r.traineeCode] = m[r.traineeCode] ?? []).push(r); return m; }, {} as Record<string, typeof requests>);
      const payByCode = payroll.reduce((m, r) => { const k = r.agentCode ?? ""; (m[k] = m[k] ?? []).push(r); return m; }, {} as Record<string, typeof payroll>);
      const violByCode = violations.reduce((m, r) => { const k = r.agentCode ?? ""; (m[k] = m[k] ?? []).push(r); return m; }, {} as Record<string, typeof violations>);
      const coachByCode = coaching.reduce((m, r) => { const k = r.agentCode ?? ""; (m[k] = m[k] ?? []).push(r); return m; }, {} as Record<string, typeof coaching>);
      const crdtsCycles = (cycles as typeof cycleStats.$inferSelect[]).reduce((m, r) => { (m[r.crdts] = m[r.crdts] ?? []).push(r); return m; }, {} as Record<string, typeof cycleStats.$inferSelect[]>);
      const logoutsByCrdts = (logouts as typeof clientLogouts.$inferSelect[]).reduce((m, r) => { const k = r.crdts ?? ""; (m[k] = m[k] ?? []).push(r); return m; }, {} as Record<string, typeof clientLogouts.$inferSelect[]>);
      // Money + PII redaction for non-money roles (team leads/ops see the roster
      // and history, never salaries or ID fields) — same rule as the live roster.
      return agents.map(a => {
        // A former manager's pay history is for HR and the owner only.
        const pay = (a.employeeType !== "agent" && !_faCan(ctx.user?.role)) ? [] : (payByCode[a.traineeCode] ?? []);
        return {
          agent: money ? a : redactAgentRow(a as unknown as Record<string, unknown>, ctx.user?.role) as typeof a,
          requests: reqByCode[a.traineeCode] ?? [],
          payroll: pay$ ? pay : ([] as typeof pay),
          performance: crdtsCycles[a.crdts ?? ""] ?? [],
          violations: violByCode[a.traineeCode] ?? [],
          coaching: coachByCode[a.traineeCode] ?? [],
          logouts: logoutsByCrdts[a.crdts ?? ""] ?? [],
          // "Total paid" = money that actually LEFT: amountPaid when recorded
          // (full finalPay incl. commission/adjustments, and partials count),
          // falling back to net+commission for legacy paid rows with no amount.
          totalPaidEgp: pay$ ? pay.reduce((s, p) => {
            const paid = parseFloat(String(p.amountPaid ?? 0)) || 0;
            if (paid > 0) return s + paid;
            if (p.paymentStatus === "paid") {
              return s + (parseFloat(String(p.netPay ?? 0)) || 0)
                + (parseFloat(String((p as { commissionEgp?: string | null; commission?: string | null }).commissionEgp ?? (p as { commission?: string | null }).commission ?? 0)) || 0);
            }
            return s;
          }, 0) : 0,
          totalCycles: (crdtsCycles[a.crdts ?? ""] ?? []).length,
          totalRevenue: (crdtsCycles[a.crdts ?? ""] ?? []).reduce((s, r) => s + parseFloat(String(r.revenue ?? 0)), 0),
          totalProfit: (crdtsCycles[a.crdts ?? ""] ?? []).reduce((s, r) => s + parseFloat(String(r.profit ?? 0)), 0),
        };
      });
    }),
  // Admin: get all terminated/resigned agents pending deletion
  pendingDeletion: staffProcedure
    .query(() => getPendingDeletionAgents()),
  // Get pending (scheduled, not yet applied) separation for an agent
  getPendingForAgent: staffProcedure
    .input(z.object({ agentCode: z.string() }))
    .query(({ input }) => getPendingSeparationForAgent(input.agentCode)),
  // Schedule a future resignation (stays active until effectiveDate)
  scheduleResignation: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({
      agentCode: z.string(),
      effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      reason: z.string().min(1),
      reasonCode: z.string().max(40).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const adminName = ctx.user?.name ?? ctx.user?.email ?? "Unknown Admin";
      input.reason = await exitReasonText(ctx.user, input.agentCode, "resigned", input.reasonCode, input.reason);
      await scheduleResignation(input.agentCode, input.effectiveDate, input.reason, adminName);
      await auditEntry(ctx.user, "schedule_resignation", "agent", input.agentCode, JSON.stringify({ effectiveDate: input.effectiveDate, reasonCode: input.reasonCode, reason: input.reason })); // A06
      return { success: true };
    }),
  /** Withdraw only an identified, unapplied resignation; applied exits require rehire. */
  withdrawResignation: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({
      traineeCode: z.string().trim().min(1).max(100),
      separationId: z.number().int().positive(),
      reason: z.string().trim().max(1000).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const out = await withdrawPendingResignation(input, ctx.user);
      // Batch 32 (audit B13): the agent's own request must stop saying "approved", and they are told.
      try {
        const { reflectResignationWithdrawn } = await import("./resignationWithdrawal");
        const { businessDateKey } = await import("./_core/time");
        const seen = await reflectResignationWithdrawn(input.traineeCode, ctx.user.name ?? ctx.user.email ?? "HR", businessDateKey());
        if (seen.candidateId && seen.candidateId > 0) {
          await createAgentNotification({ candidateId: seen.candidateId, message: "Your resignation was withdrawn. You remain employed.", type: "request_reply", relatedId: seen.updatedRequestIds[0] ?? null });
        }
      } catch (e) { console.warn("[withdrawResignation] request centre not updated", e); }
      return out;
    }),

  // Cancel a pending scheduled separation
  cancelScheduled: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({ agentCode: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const _pending = await getPendingSeparationForAgent(input.agentCode);
      await cancelScheduledSeparation(input.agentCode);
      await auditEntry(ctx.user, "cancel_scheduled_separation", "agent", input.agentCode, undefined, { before: _pending }); // A06
      return { success: true };
    }),
});
/** F14: earliest requested date as a Cairo YYYY-MM-DD key, from either input form; null if malformed. */
function earliestRequestDateKey(dates: string[] | undefined, ts: number | undefined): string | null {
  const keys: string[] = [];
  for (const d of dates ?? []) {
    const k = String(d).trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !Number.isFinite(Date.parse(`${k}T00:00:00Z`))) return null;
    keys.push(k);
  }
  if (ts !== undefined) {
    if (!Number.isFinite(ts) || ts <= 0) return null;
    // Same Cairo calendar day the rest of the app uses (DST-aware).
    keys.push(new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ts)));
  }
  return keys.sort()[0] ?? null;
}

// ─── Payroll v2 Router ───────────────────────────────────────────────────────
/** Batch 6 item 5: every payment action carries a client-generated idempotency key. */
const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9:_-]{8,100}$/, "A valid idempotency key is required");
/** Run a payment transaction; if a concurrent retry hit the unique (key, record) index, run once more —
 *  the second attempt finds the committed event and replays it instead of paying twice. */
async function runPaymentTx<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  const { getDb } = await import("./db");
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  const { isDuplicateKeyError, isRetryableTxError } = await import("./paymentEvents");
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(fn);
    } catch (e) {
      // Duplicate key = a concurrent retry committed first (next attempt replays it).
      // Deadlock / write conflict = lock contention between payments (next attempt re-runs cleanly).
      if (attempt < 3 && (isDuplicateKeyError(e) || isRetryableTxError(e))) { await new Promise(r => setTimeout(r, 20 * (attempt + 1))); continue; }
      throw e;
    }
  }
}
/** F07: every payroll mutation advances the edit version so open edit forms detect it. */
async function payrollVersionBump() {
  const { sql } = await import("drizzle-orm");
  const { payrollRecords } = await import("../drizzle/schema");
  return sql`GREATEST(COALESCE(${payrollRecords.recordUpdatedAt}, 0) + 1, ${Date.now()})`;
}
/** F08: strict money/number parsing — "100abc", "EGP 10000", "Infinity", "#VALUE!" are all rejected. */
function strictNumber(raw: string): number | null {
  const clean = raw.replace(/[,\s]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(clean)) return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}
const finiteMoney = () => z.number().finite();

const sqlFnVer = drizzleSql;
/** Batch 36: the ONE employee record linked to this login, or null. A login linked to two employee records is a
 *  data error — show nobody's pay rather than guess. */
async function ownWorkforceRowForLogin(openId: string | null | undefined) {
  if (!openId) return null;
  const { getDb } = await import("./db");
  const { workforceAgents } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(workforceAgents).where(eq(workforceAgents.openId, openId)).limit(2);
  return rows.length === 1 ? rows[0]! : null;
}
/**
 * Batch 56 (re-audit N01 / C01): EVERY employee record linked to this login. A "you cannot act on your own record"
 * rule must hold for all of them — when a login is linked to two records by mistake, `ownWorkforceRowForLogin`
 * answers "nobody", which is right for showing pay (show nothing) and wrong for a guard (it let everything through).
 */
async function allWorkforceRowsForLogin(openId: string | null | undefined): Promise<Array<{ id: number; traineeCode: string }>> {
  if (!openId) return [];
  const { getDb } = await import("./db");
  const { workforceAgents } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) return [];
  const rows = await db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, openId: workforceAgents.openId }).from(workforceAgents).where(eq(workforceAgents.openId, openId)).limit(50);
  return rows.filter(r => r.openId === openId); // checked again here: a guard never trusts a row that is not this login's
}

// ─── Client feedback (Batch 47, owner decision 25 Nov 2026) ──────────────────
// What the client said about each agent in the weekly meeting. Entered by operations management; each agent reads
// their own in the portal. One entry per agent per week (saving again replaces it; saving empty text removes it).
/**
 * Batch 49 (audit N01): an appraisal that is still held is hidden from the person it is about on EVERY list — an HR
 * or manager could read a held appraisal of themselves through the management lists. The owner sees everything.
 */
async function hideOwnHeldAppraisals<T extends { workforceAgentId: number; releasedAt: number | null }>(user: { openId?: string | null; role?: string | null } | null | undefined, rows: T[]): Promise<T[]> {
  if (!user || user.role === "owner") return rows;
  const mine = new Set((await allWorkforceRowsForLogin(user.openId)).map(m => m.id));
  if (!mine.size) return rows;
  return rows.filter(r => !(mine.has(r.workforceAgentId) && !r.releasedAt));
}

/**
 * Batch 49 (audit C01): nobody approves or rejects their OWN leave request. The owner is the exception.
 */
async function assertNotOwnLeave(user: { openId?: string | null; role?: string | null } | null | undefined, requestId: number): Promise<void> {
  if (!user?.openId || user.role === "owner") return;
  const { getDb } = await import("./db");
  const { leaveRequests } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) return;
  const [request] = await db.select({ traineeCode: leaveRequests.traineeCode }).from(leaveRequests).where(eq(leaveRequests.id, requestId)).limit(1);
  if (!request) return; // the decision itself reports "not found"
  const mine = await allWorkforceRowsForLogin(user.openId);
  if (request.traineeCode === `STAFF-${user.openId}` || mine.some(m => m.traineeCode === request.traineeCode)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "You cannot decide your own leave request. Ask another approver or the owner." });
  }
}

const feedbackWriteProcedure = roleProcedure("hr", "manager", "ops_manager", "team_lead");
const WEEK_KEY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isRealDay, "That date does not exist");
/** The Monday (YYYY-MM-DD) of the week a date falls in — every entry of a week is filed under it. */
export function mondayOf(dateKey: string): string {
  const d = new Date(`${dateKey}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7; // Mon → 0 … Sun → 6
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}
const clientFeedbackRouter = router({
  /** The client's current agents, each with their entry for that week (or none). */
  week: feedbackWriteProcedure
    .input(z.object({ clientId: z.number().int().positive(), weekOf: WEEK_KEY }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { clientFeedback, workforceAgents, campaigns } = await import("../drizzle/schema");
      const { and, eq, inArray } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const weekOf = mondayOf(input.weekOf);
      const agents = await db.select({
        id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, jobTitle: workforceAgents.jobTitle,
        agentStatus: workforceAgents.agentStatus, isDemo: workforceAgents.isDemo, employeeType: workforceAgents.employeeType, campaignName: campaigns.name,
      }).from(workforceAgents).innerJoin(campaigns, eq(workforceAgents.campaignId, campaigns.id)).where(eq(campaigns.clientId, input.clientId));
      const entries = await db.select().from(clientFeedback).where(and(eq(clientFeedback.clientId, input.clientId), eq(clientFeedback.weekOf, weekOf)));
      const byAgent = new Map(entries.map(e => [e.workforceAgentId, e]));
      const roster = agents
        .filter(a => !a.isDemo && a.employeeType === "agent" && (a.agentStatus === "active" || byAgent.has(a.id)))
        .map(a => ({ id: a.id, traineeCode: a.traineeCode, fullName: a.fullName, jobTitle: a.jobTitle, campaignName: a.campaignName, agentStatus: a.agentStatus, entry: byAgent.get(a.id) ?? null, movedAway: false }));
      // Batch 56 (re-audit N04): a note written for this client stays on this client's week even after the agent
      // moves to another client. It is shown read-only, marked as moved.
      const onRoster = new Set(roster.map(a => a.id));
      const movedIds = entries.map(e => e.workforceAgentId).filter(id => !onRoster.has(id));
      const moved = movedIds.length
        ? (await db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, jobTitle: workforceAgents.jobTitle, agentStatus: workforceAgents.agentStatus })
            .from(workforceAgents).where(inArray(workforceAgents.id, movedIds)))
            .filter(a => !onRoster.has(a.id) && byAgent.has(a.id))
            .map(a => ({ id: a.id, traineeCode: a.traineeCode, fullName: a.fullName, jobTitle: a.jobTitle, campaignName: null as string | null, agentStatus: a.agentStatus, entry: byAgent.get(a.id) ?? null, movedAway: true }))
        : [];
      return {
        weekOf,
        agents: [...roster, ...moved].sort((a, b) => String(a.fullName ?? "").localeCompare(String(b.fullName ?? ""))),
      };
    }),

  save: feedbackWriteProcedure
    .input(z.object({
      clientId: z.number().int().positive(), workforceAgentId: z.number().int().positive(), weekOf: WEEK_KEY,
      sentiment: z.enum(["positive", "neutral", "needs_improvement"]).default("neutral"),
      feedback: z.string().trim().max(5000),
    }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { clientFeedback, workforceAgents, campaigns } = await import("../drizzle/schema");
      const { and, eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const weekOf = mondayOf(input.weekOf);
      // The agent must belong to this client — feedback is never filed under the wrong account.
      const [agent] = await db.select({ id: workforceAgents.id, fullName: workforceAgents.fullName, clientId: campaigns.clientId })
        .from(workforceAgents).innerJoin(campaigns, eq(workforceAgents.campaignId, campaigns.id)).where(eq(workforceAgents.id, input.workforceAgentId)).limit(1);
      if (!agent) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found." });
      if (agent.clientId !== input.clientId) throw new TRPCError({ code: "BAD_REQUEST", message: "This agent does not work for that client." });
      // Batch 49 (audit N04): one note per CLIENT per week. An agent who moved client mid-week keeps the old client's note.
      const where = and(eq(clientFeedback.workforceAgentId, input.workforceAgentId), eq(clientFeedback.weekOf, weekOf), eq(clientFeedback.clientId, input.clientId));
      const [existing] = await db.select({ id: clientFeedback.id }).from(clientFeedback).where(where).limit(1);
      const now = Date.now();
      // Batch 59 (owner decision 2 Dec 2026): Quantum feedback is constructive — Overview, Areas of strength and
      // Areas of improvement are all required, whichever screen or file it comes from.
      if (input.feedback) {
        const { clients } = await import("../drizzle/schema");
        const { isPolicyClient } = await import("@shared/quantumPolicy");
        const { parseFeedback, feedbackFormatProblem } = await import("@shared/feedbackFormat");
        const [client] = await db.select({ name: clients.name }).from(clients).where(eq(clients.id, input.clientId)).limit(1);
        const problem = isPolicyClient(client?.name) ? feedbackFormatProblem(parseFeedback(input.feedback)) : null;
        if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: `${client?.name} feedback has three parts — Overview, Areas of strength, Areas of improvement. ${problem}` });
      }
      if (!input.feedback) {
        if (existing) {
          await db.delete(clientFeedback).where(eq(clientFeedback.id, existing.id));
          await auditEntry(ctx.user, "client_feedback_delete", "agent", String(agent.id), JSON.stringify({ weekOf, agent: agent.fullName ?? null }));
        }
        return { ok: true, saved: false } as const;
      }
      const writtenByName = ctx.user?.name ?? ctx.user?.email ?? null;
      if (existing) {
        await db.update(clientFeedback).set({ sentiment: input.sentiment, feedback: input.feedback, writtenByName, updatedAt: now }).where(eq(clientFeedback.id, existing.id));
      } else {
        await db.insert(clientFeedback).values({ clientId: input.clientId, workforceAgentId: input.workforceAgentId, weekOf, sentiment: input.sentiment, feedback: input.feedback, writtenByName, createdAt: now, updatedAt: now });
      }
      await auditEntry(ctx.user, existing ? "client_feedback_update" : "client_feedback_create", "agent", String(agent.id), JSON.stringify({ weekOf, agent: agent.fullName ?? null, sentiment: input.sentiment }));
      return { ok: true, saved: true } as const;
    }),

  /**
   * Batch 59: load a whole week of constructive feedback in one go (Overview / Areas of strength / Areas of
   * improvement per agent). Each agent must work for the client; anything that cannot be saved is returned with
   * the reason — nothing is skipped silently.
   */
  importWeek: feedbackWriteProcedure
    .input(z.object({
      clientId: z.number().int().positive(), weekOf: WEEK_KEY,
      rows: z.array(z.object({
        traineeCode: z.string().trim().max(100), // a line with no code is reported back, it does not fail the file
        sentiment: z.enum(["positive", "neutral", "needs_improvement"]).default("neutral"),
        overview: z.string().trim().max(1500), strengths: z.string().trim().max(1500), improvements: z.string().trim().max(1500),
      })).min(1).max(300),
    }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { clientFeedback, workforceAgents, campaigns } = await import("../drizzle/schema");
      const { composeFeedback, feedbackFormatProblem } = await import("@shared/feedbackFormat");
      const { and, eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const weekOf = mondayOf(input.weekOf);
      if (weekOf > mondayOf(cairoDayKey(Date.now()))) throw new TRPCError({ code: "BAD_REQUEST", message: "That week has not started yet. Feedback is loaded for the current week or an earlier one." });
      const people = await db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, campaignId: workforceAgents.campaignId }).from(workforceAgents);
      const clientOfCampaign = new Map((await db.select({ id: campaigns.id, clientId: campaigns.clientId }).from(campaigns)).map(c => [c.id, c.clientId]));
      const skipped: Array<{ traineeCode: string; why: string }> = [];
      const seen = new Set<string>();
      let saved = 0;
      const writtenByName = ctx.user?.name ?? ctx.user?.email ?? null;
      for (const row of input.rows) {
        const code = row.traineeCode.toUpperCase();
        const agent = people.find(p => p.traineeCode.toUpperCase() === code);
        const problem = !code ? "No code on this line."
          : !agent ? "No employee with this code."
          : seen.has(code) ? "Listed twice in the file — only the first line was used."
          : (agent.campaignId == null || clientOfCampaign.get(agent.campaignId) !== input.clientId) ? "Does not work for this client."
          : feedbackFormatProblem(row);
        if (problem || !agent) { skipped.push({ traineeCode: row.traineeCode, why: problem ?? "No employee with this code." }); continue; }
        seen.add(code);
        const feedback = composeFeedback(row);
        const [existing] = await db.select({ id: clientFeedback.id }).from(clientFeedback)
          .where(and(eq(clientFeedback.workforceAgentId, agent.id), eq(clientFeedback.weekOf, weekOf), eq(clientFeedback.clientId, input.clientId))).limit(1);
        const now = Date.now();
        if (existing) await db.update(clientFeedback).set({ sentiment: row.sentiment, feedback, writtenByName, updatedAt: now }).where(eq(clientFeedback.id, existing.id));
        else await db.insert(clientFeedback).values({ clientId: input.clientId, workforceAgentId: agent.id, weekOf, sentiment: row.sentiment, feedback, writtenByName, createdAt: now, updatedAt: now });
        saved++;
      }
      await auditEntry(ctx.user, "client_feedback_import", "client", String(input.clientId), JSON.stringify({ weekOf, saved, skipped }));
      return { ok: true, weekOf, saved, skipped };
    }),

  /**
   * Batch 59 (owner request 3 Dec 2026): insights over the weekly notes of one client — each week's tone counts,
   * each agent's tone week by week, and who needs attention (two "needs improvement" in a row, a tone that
   * dropped, the same point raised again, no note for two weeks). Read only.
   */
  insights: feedbackWriteProcedure
    .input(z.object({ clientId: z.number().int().positive(), weeks: z.number().int().min(2).max(26).default(8), upTo: WEEK_KEY.optional() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { clientFeedback, workforceAgents, campaigns } = await import("../drizzle/schema");
      const { feedbackInsights, weekRange } = await import("@shared/feedbackInsights");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const weeks = weekRange(mondayOf(input.upTo ?? cairoDayKey(Date.now())), input.weeks);
      const [entries, people, camps] = await Promise.all([
        db.select({ workforceAgentId: clientFeedback.workforceAgentId, weekOf: clientFeedback.weekOf, sentiment: clientFeedback.sentiment, feedback: clientFeedback.feedback, clientId: clientFeedback.clientId })
          .from(clientFeedback).where(eq(clientFeedback.clientId, input.clientId)),
        db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, campaignId: workforceAgents.campaignId, agentStatus: workforceAgents.agentStatus, employeeType: workforceAgents.employeeType, isDemo: workforceAgents.isDemo, joinDate: workforceAgents.joinDate, createdAt: workforceAgents.createdAt }).from(workforceAgents),
        db.select({ id: campaigns.id, clientId: campaigns.clientId }).from(campaigns),
      ]);
      const clientOfCampaign = new Map(camps.map(c => [c.id, c.clientId]));
      const mine = entries.filter(e => e.clientId === input.clientId);
      const noted = new Set(mine.map(e => e.workforceAgentId));
      const dayOf = (v: number | Date | null | undefined) => (v == null ? null : cairoDayKey(typeof v === "number" ? v : new Date(v).getTime()));
      const list = people.filter(p => !p.isDemo).map(p => ({
        id: p.id, traineeCode: p.traineeCode, fullName: p.fullName,
        // the same people the weekly page lists: active agents working for this client today
        active: p.agentStatus === "active" && p.employeeType === "agent" && p.campaignId != null && clientOfCampaign.get(p.campaignId) === input.clientId,
        startKey: dayOf(p.joinDate) ?? dayOf(p.createdAt),
      })).filter(p => p.active || noted.has(p.id));
      return feedbackInsights(list, mine, weeks);
    }),

  /** Every week recorded for one agent, newest first. */
  historyFor: feedbackWriteProcedure
    .input(z.object({ workforceAgentId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { clientFeedback } = await import("../drizzle/schema");
      const { eq, desc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      return db.select().from(clientFeedback).where(eq(clientFeedback.workforceAgentId, input.workforceAgentId)).orderBy(desc(clientFeedback.weekOf)).limit(104);
    }),

  /** The agent reads their OWN client feedback in the portal. The agent is taken from the portal session only. */
  mine: agentProcedure
    .query(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const { clientFeedback, workforceAgents } = await import("../drizzle/schema");
    const { eq, desc } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const [me] = await db.select({ id: workforceAgents.id }).from(workforceAgents).where(eq(workforceAgents.traineeCode, ctx.agent.traineeCode)).limit(1);
    if (!me) return [];
    return db.select({ id: clientFeedback.id, weekOf: clientFeedback.weekOf, sentiment: clientFeedback.sentiment, feedback: clientFeedback.feedback })
      .from(clientFeedback).where(eq(clientFeedback.workforceAgentId, me.id)).orderBy(desc(clientFeedback.weekOf)).limit(52);
  }),
});

// ─── Appraisals (Batch 43, owner decision 24 Nov 2026) ───────────────────────
// Written by the owner, managers and HR about MANAGEMENT staff (anyone who is not an agent). The person reads their
// own on My Profile; the owner, HR and managers read them on Management Profiles.
const appraisalsRouter = router({
  listFor: roleProcedure("hr", "manager")
    .input(z.object({ workforceAgentId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { appraisals } = await import("../drizzle/schema");
      const { eq, desc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const rows = await db.select().from(appraisals).where(eq(appraisals.workforceAgentId, input.workforceAgentId)).orderBy(desc(appraisals.createdAt));
      return hideOwnHeldAppraisals(ctx.user, rows);
    }),

  /** Batch 47: every appraisal, newest first, with the person's name — for the Appraisals page. */
  listAll: roleProcedure("hr", "manager").query(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const { appraisals, workforceAgents } = await import("../drizzle/schema");
    const { eq, desc } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const rows = await db.select({
      id: appraisals.id, workforceAgentId: appraisals.workforceAgentId, title: appraisals.title, period: appraisals.period,
      rating: appraisals.rating, body: appraisals.body, writtenByOpenId: appraisals.writtenByOpenId, writtenByName: appraisals.writtenByName,
      createdAt: appraisals.createdAt, releasedAt: appraisals.releasedAt,
      employeeName: workforceAgents.fullName, employeeType: workforceAgents.employeeType, employeeOpenId: workforceAgents.openId,
    }).from(appraisals).leftJoin(workforceAgents, eq(workforceAgents.id, appraisals.workforceAgentId)).orderBy(desc(appraisals.createdAt)).limit(500);
    return hideOwnHeldAppraisals(ctx.user, rows);
  }),

  create: roleProcedure("hr", "manager")
    .input(z.object({
      workforceAgentId: z.number().int().positive(),
      title: z.string().trim().min(1).max(255),
      period: z.string().trim().max(60).optional(),
      rating: z.number().int().min(1).max(5).nullable().optional(),
      body: z.string().trim().min(1).max(10000),
      /** Batch 45: an appraisal is held (hidden from the person) until released. Pass true to release at once. */
      releaseNow: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      if (!ctx.user?.openId) throw new TRPCError({ code: "UNAUTHORIZED" });
      const { getDb } = await import("./db");
      const { appraisals, workforceAgents } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const [subject] = await db.select({ id: workforceAgents.id, employeeType: workforceAgents.employeeType, openId: workforceAgents.openId, fullName: workforceAgents.fullName })
        .from(workforceAgents).where(eq(workforceAgents.id, input.workforceAgentId)).limit(1);
      if (!subject) throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found." });
      if (!subject.employeeType || subject.employeeType === "agent") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Appraisals are for management staff." });
      }
      if (subject.openId && subject.openId === ctx.user.openId) {
        throw new TRPCError({ code: "FORBIDDEN", message: "You can't write your own appraisal." });
      }
      const [res] = await db.insert(appraisals).values({
        workforceAgentId: subject.id, title: input.title, period: input.period || null, rating: input.rating ?? null, body: input.body,
        writtenByOpenId: ctx.user.openId, writtenByName: ctx.user.name ?? ctx.user.email ?? null, createdAt: Date.now(),
        releasedAt: input.releaseNow ? Date.now() : null,
      });
      const id = (res as { insertId?: number }).insertId ?? null;
      // The text itself is not copied into the audit log — only who wrote one about whom.
      await auditEntry(ctx.user, "appraisal_create", "agent", String(subject.id), JSON.stringify({ id, employee: subject.fullName ?? null, title: input.title, rating: input.rating ?? null }));
      return { ok: true, id } as const;
    }),

  /** Batch 45: release a held appraisal to the person (or take a released one back). The owner, or its writer. */
  setReleased: roleProcedure("hr", "manager")
    .input(z.object({ id: z.number().int().positive(), released: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { appraisals } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const [row] = await db.select().from(appraisals).where(eq(appraisals.id, input.id)).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Appraisal not found." });
      if (ctx.user?.role !== "owner" && row.writtenByOpenId !== ctx.user?.openId) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only the owner or the person who wrote it can release an appraisal." });
      }
      if (!!row.releasedAt === input.released) return { ok: true, changed: false } as const;
      await db.update(appraisals).set({ releasedAt: input.released ? Date.now() : null }).where(eq(appraisals.id, input.id));
      await auditEntry(ctx.user, input.released ? "appraisal_release" : "appraisal_unrelease", "agent", String(row.workforceAgentId), JSON.stringify({ id: row.id, title: row.title }));
      return { ok: true, changed: true } as const;
    }),

  /** The owner, or the person who wrote it. */
  delete: roleProcedure("hr", "manager")
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { appraisals } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const [row] = await db.select().from(appraisals).where(eq(appraisals.id, input.id)).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Appraisal not found." });
      if (ctx.user?.role !== "owner" && row.writtenByOpenId !== ctx.user?.openId) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only the owner or the person who wrote it can delete an appraisal." });
      }
      await db.delete(appraisals).where(eq(appraisals.id, input.id));
      await auditEntry(ctx.user, "appraisal_delete", "agent", String(row.workforceAgentId), JSON.stringify({ id: row.id, title: row.title, writtenBy: row.writtenByName }));
      return { ok: true } as const;
    }),

  /** A staff login reads ITS OWN appraisals. The employee is taken from the login only. */
  mine: staffProcedure.query(async ({ ctx }) => {
    const me = await ownWorkforceRowForLogin(ctx.user?.openId);
    if (!me) return [];
    const { getDb } = await import("./db");
    const { appraisals } = await import("../drizzle/schema");
    const { eq, desc } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const { and, isNotNull } = await import("drizzle-orm");
    // Batch 45: only RELEASED appraisals reach the person.
    return db.select({
      id: appraisals.id, title: appraisals.title, period: appraisals.period, rating: appraisals.rating, body: appraisals.body,
      writtenByName: appraisals.writtenByName, createdAt: appraisals.createdAt, releasedAt: appraisals.releasedAt,
    }).from(appraisals).where(and(eq(appraisals.workforceAgentId, me.id), isNotNull(appraisals.releasedAt))).orderBy(desc(appraisals.createdAt));
  }),
});

/** Batch 45 (owner decision 25 Nov 2026): someone promoted from agent keeps their record, so their whole history is
 *  theirs to read on My Profile — warnings, coaching, adherence and quality entries. Read-only, own record only. */
async function ownHistoryForLogin(openId: string | null | undefined) {
  const me = await ownWorkforceRowForLogin(openId);
  if (!me) return null;
  const { getDb } = await import("./db");
  const { agentWarnings, coachingSessions, agentViolations } = await import("../drizzle/schema");
  const { eq, or, desc } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  // Rows saved before the permanent owner id existed carry only the staff code — match either, never the dialer
  // number alone (it can be reused by someone else).
  const [warnings, coaching, violations] = await Promise.all([
    db.select({ id: agentWarnings.id, warningType: agentWarnings.warningType, reason: agentWarnings.reason, issuedBy: agentWarnings.issuedBy, issuedAt: agentWarnings.issuedAt, acknowledged: agentWarnings.acknowledged })
      .from(agentWarnings).where(eq(agentWarnings.traineeCode, me.traineeCode)).orderBy(desc(agentWarnings.issuedAt)).limit(200),
    db.select({ id: coachingSessions.id, sessionDate: coachingSessions.sessionDate, sessionType: coachingSessions.sessionType, coachingHours: coachingSessions.coachingHours, notes: coachingSessions.notes, status: coachingSessions.status })
      .from(coachingSessions).where(or(eq(coachingSessions.workforceAgentId, me.id), eq(coachingSessions.agentCode, me.traineeCode))).orderBy(desc(coachingSessions.sessionDate)).limit(200),
    db.select({ id: agentViolations.id, date: agentViolations.date, type: agentViolations.type, category: agentViolations.category, hours: agentViolations.hours, description: agentViolations.description, status: agentViolations.status })
      .from(agentViolations).where(or(eq(agentViolations.workforceAgentId, me.id), eq(agentViolations.agentCode, me.traineeCode))).orderBy(desc(agentViolations.date)).limit(300),
  ]);
  return {
    employee: { fullName: me.fullName ?? null, traineeCode: me.traineeCode, employeeType: me.employeeType, joinDate: me.joinDate ?? null, promotedAt: (me as { promotedAt?: number | null }).promotedAt ?? null },
    warnings, coaching,
    adherence: violations.filter(v => v.category === "attendance"),
    quality: violations.filter(v => v.category === "quality"),
  };
}

/** Batch 46: does this agent belong to the team the screen picked? A team id = that team; `noTeam` = the default
 *  team (Tanis: agents in no team); neither = everyone. Every team's plan and forecast is its own. */
export function inPickedTeam(agent: { teamId?: number | null }, picked: { teamId?: number | null; noTeam?: boolean | null }): boolean {
  if (picked.teamId != null) return agent.teamId === picked.teamId;
  if (picked.noTeam) return agent.teamId == null;
  return true;
}

/** Batch 53: one editable payroll amount — text, or null/absent for "leave it empty / unchanged". */
const payrollEditText = z.string().nullish().transform(v => v ?? undefined);

const payrollV2Router = router({
  uploadPayrollV2: roleProcedure("finance", "hr", "manager")
    .input(z.object({
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "That is not a real month. Use a month like 2026-11. Nothing was saved."), // YYYY-MM (Batch 70, audit F26)
      /** Batch 6 item 6: the sheet's header row, so the server can refuse a sheet missing a required column. */
      columns: z.array(z.string().max(200)).min(1).max(200),
      rows: z.array(z.object({
        crdts: z.string().trim().min(1, "CRDTS is required"),
        alias: z.string().optional(),
        agentCode: z.string().optional(),
        baseSalary: finiteMoney(),
        workingHours: finiteMoney(),
        ot1x5Hours: finiteMoney().optional(),
        ot1x5Pay: finiteMoney().optional(),
        ot2xHours: finiteMoney().optional(),
        ot2xPay: finiteMoney().optional(),
        ot3xHours: finiteMoney().optional(),
        ot3xPay: finiteMoney().optional(),
        coachingBonus: finiteMoney().optional(),
        commissionEgp: finiteMoney().optional(),
        qualityDeductions: finiteMoney().optional(),
        attendanceDeductions: finiteMoney().optional(),
        totalDeductions: finiteMoney(),
        netPay: finiteMoney(),
        qualityDetail: z.string().optional(),
        attendanceDetail: z.string().optional(),
      })).min(1).max(5000),
      /** Batch 54: the uploader has seen the alias differences and confirmed the file is right. */
      allowAliasMismatch: z.boolean().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const uploadedBy = ctx.user?.name ?? "admin";
      const uploadedAt = Date.now();
      // Batch 54 (owner report 29 Nov 2026): the file says WHO each row is for (its alias). When that is not the
      // person the Hub has on the number, the salary would be filed under the wrong person — so the upload stops
      // and says so. Nothing is saved until the CRDTS is corrected, or the uploader confirms the file is right.
      let confirmedMismatches: Array<{ crdts: string; fileAlias: string; hubAlias: string; hubName: string | null; traineeCode: string }> = [];
      {
        const dbm = await (await import("./db")).getDb();
        if (dbm) {
          const { workforceAgents: wa } = await import("../drizzle/schema");
          const roster = await dbm.select({ crdts: wa.crdts, alias: wa.alias, fullName: wa.fullName, traineeCode: wa.traineeCode, agentStatus: wa.agentStatus }).from(wa);
          const mismatches = (await import("./crdtsRules")).aliasMismatches(input.rows, roster);
          if (mismatches.length && !input.allowAliasMismatch) {
            const list = mismatches.slice(0, 8).map(m => `CRDTS ${m.crdts}: the file says "${m.fileAlias}", the Hub has it on ${m.hubName ?? m.traineeCode} (alias "${m.hubAlias}")`).join("\n");
            throw new TRPCError({ code: "PRECONDITION_FAILED", message: `ALIAS_MISMATCH\n${mismatches.length} row${mismatches.length === 1 ? "" : "s"} in the file ${mismatches.length === 1 ? "names" : "name"} a different person than the Hub has on that CRDTS — nothing was saved.\n${list}${mismatches.length > 8 ? `\n… +${mismatches.length - 8} more` : ""}\nUsually the CRDTS is on the wrong person in Operations: fix it there and upload again.` });
          }
          confirmedMismatches = mismatches;
        }
      }
      // Batch 70 (audit F26): a real month — 2026-00 and 2026-13 made payroll rows no screen could open.
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) throw new TRPCError({ code: "BAD_REQUEST", message: `"${input.month}" is not a real month. Use a month like 2026-11. Nothing was saved.` });

      // Batch 6 item 6: strict contract — every required column present, no duplicate employees.
      const { missingPayrollColumns, findDuplicatePayrollRows } = await import("../shared/payrollImport");
      const missingCols = missingPayrollColumns(input.columns);
      if (missingCols.length) throw new TRPCError({ code: "BAD_REQUEST", message: `Missing required column(s): ${missingCols.join(", ")} — nothing was saved.` });
      const dups = findDuplicatePayrollRows(input.rows);
      if (dups.length) throw new TRPCError({ code: "BAD_REQUEST", message: `${dups.length} duplicate employee row(s) — nothing was saved. ${dups.slice(0, 5).join("; ")}${dups.length > 5 ? ` … +${dups.length - 5} more` : ""}` });
      const dupWarnings: Array<{ crdts: string; alias: null; type: string; message: string }> = [];

      // Validate EVERY row before writing ANY. A bad number must never be stored and paid silently.
      const problems: Array<{ crdts: string; problems: string[] }> = [];
      for (const row of input.rows) {
        const p = validatePayrollRow(row);
        // F08: Base Salary is mandatory — a missing/unreadable salary must reject the batch, not store null.
        if (row.baseSalary == null) p.push("Base Salary is missing or not a number");
        if (p.length) problems.push({ crdts: row.crdts, problems: p });
      }
      if (problems.length) {
        const preview = problems.slice(0, 5).map(p => `${p.crdts}: ${p.problems.join("; ")}`).join(" | ");
        throw new TRPCError({ code: "BAD_REQUEST", message: `${problems.length} row(s) failed validation — nothing was saved. ${preview}${problems.length > 5 ? ` … +${problems.length - 5} more` : ""}` });
      }

      // Commission is NEVER auto-attached during payroll upload — HR enters it in the Salary tab.
      // One transaction: either the whole month lands or none of it does.
      const { upsertPayrollRecordsV2Batch } = await import("./db");
      // Batch 31: management salaries are entered by HR and the owner only. For any other role those rows are
      // left out of the upload and listed back (the same "skip and list" rule as unmatched commission rows).
      let uploadRows = input.rows;
      const managementSkipped: string[] = [];
      let skipManagement: Awaited<ReturnType<typeof import("./db")["managementPayrollIdentity"]>> | undefined;
      {
        const { canSeeManagementPay, managementPayrollIdentity, isManagementPayrollRow } = await import("./db");
        if (!canSeeManagementPay(ctx.user.role)) {
          const m = await managementPayrollIdentity();
          skipManagement = m; // checked again per row inside the upload transaction, after owner resolution
          uploadRows = input.rows.filter(r => {
            const mgmt = isManagementPayrollRow({ agentCode: r.agentCode ?? null, crdts: r.crdts }, m);
            if (mgmt) managementSkipped.push(r.crdts);
            return !mgmt;
          });
          if (!uploadRows.length) throw new TRPCError({ code: "FORBIDDEN", message: "Every row in this file belongs to management staff. Management salaries are uploaded by HR or the owner — nothing was saved." });
        }
      }
      // Batch 55 (owner request 1 Dec 2026): a team paid by Manual Entry is left out of the file upload and listed
      // back — otherwise its people would get a file row and a hand-entered row for the same month.
      const manualTeamSkipped: string[] = [];
      {
        const dbt = await (await import("./db")).getDb();
        if (dbt) {
          const mp = await import("./manualPayrollEligibility");
          const manualTeams = await mp.manualPayrollTeamIds(dbt);
          if (manualTeams.size) {
            const { workforceAgents: wa } = await import("../drizzle/schema");
            const roster = await dbt.select({ crdts: wa.crdts, teamId: wa.teamId, agentStatus: wa.agentStatus }).from(wa);
            const { keep, skipped } = mp.rowsOfManualTeams(uploadRows, roster, manualTeams);
            manualTeamSkipped.push(...skipped.map(r => r.crdts));
            uploadRows = keep;
            if (skipped.length) await auditEntry(ctx.user, "upload_payroll_manual_team_skipped", "payroll_month", input.month, JSON.stringify({ rows: skipped.length, crdts: manualTeamSkipped.slice(0, 200) }));
            if (!uploadRows.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Every row in this file belongs to a team that is paid by Manual Entry — nothing was saved. Enter them in Payroll → Manual Entry, or switch the team back to the file there." });
          }
        }
      }
      const batch = await upsertPayrollRecordsV2Batch(uploadRows.map(row => ({ ...row, month: input.month, uploadedBy, uploadedAt })), { skipManagement });
      managementSkipped.push(...batch.skippedManagement);
      await auditEntry(ctx.user, "upload_payroll", "payroll_month", input.month, JSON.stringify({ rows: uploadRows.length, ...batch, skippedPartPaid: batch.skippedPartPaid.length, skippedManagement: undefined, managementSkipped: managementSkipped.length }));

      // Anomaly detection
      const { getDb } = await import("./db");
      const { workforceAgents } = await import("../drizzle/schema");
      const db = await getDb();
      const warnings: Array<{ crdts: string; alias?: string; type: string; message: string }> = [];
      for (const m of confirmedMismatches) {
        warnings.push({ crdts: m.crdts, alias: m.fileAlias, type: "alias_mismatch", message: `Saved under ${m.hubName ?? m.traineeCode} (alias "${m.hubAlias}") although the file says "${m.fileAlias}" — you confirmed this.` });
      }
      if (confirmedMismatches.length) await auditEntry(ctx.user, "upload_payroll_alias_mismatch_confirmed", "payroll_month", input.month, JSON.stringify(confirmedMismatches));

      if (db) {
        const agents = await db.select({ crdts: workforceAgents.crdts, alias: workforceAgents.alias }).from(workforceAgents);
        const knownCrdts = new Set(agents.map(a => a.crdts).filter(Boolean) as string[]);
        const crdtsToAlias = new Map(agents.filter(a => a.crdts).map(a => [a.crdts!, a.alias ?? a.crdts!]));

        for (const row of uploadRows) {
          const alias = crdtsToAlias.get(row.crdts) ?? row.crdts;
          if (!knownCrdts.has(row.crdts)) {
            warnings.push({ crdts: row.crdts, alias, type: "unknown_agent", message: `CRDTS "${row.crdts}" not found in workforce roster` });
          }
          if (row.netPay !== undefined && row.netPay < 0) {
            warnings.push({ crdts: row.crdts, alias, type: "negative_net_pay", message: `Net pay is negative (${row.netPay.toFixed(2)} EGP) — check deductions` });
          }
          if (row.totalDeductions !== undefined && row.baseSalary !== undefined && row.baseSalary > 0 && row.totalDeductions > row.baseSalary) {
            warnings.push({ crdts: row.crdts, alias, type: "deductions_exceed_salary", message: `Total deductions (${row.totalDeductions.toFixed(0)} EGP) exceed base salary (${row.baseSalary.toFixed(0)} EGP)` });
          }
        }
      }

      if ((batch as { skippedPaid?: number }).skippedPaid) {
        warnings.push({ crdts: "—", type: "skipped_paid", message: `${(batch as { skippedPaid?: number }).skippedPaid} row(s) skipped: already PAID and were left unchanged. To correct a paid month, edit the row or add an adjustment — what was already paid is kept, and only the difference becomes due.` });
      }
      for (const c of batch.skippedPartPaid) {
        warnings.push({ crdts: c, type: "skipped_part_paid", message: "Row left unchanged: part of this month is already paid, and the file would lower the total below the amount paid. Recover the difference as a deduction next month, or reverse the payment first." });
      }
      if (manualTeamSkipped.length) {
        warnings.push({ crdts: "—", type: "manual_team_skipped", message: `${manualTeamSkipped.length} row(s) were NOT saved because their team is paid by Manual Entry (${manualTeamSkipped.slice(0, 10).join(", ")}${manualTeamSkipped.length > 10 ? "…" : ""}). Enter them in Payroll → Manual Entry.` });
      }
      if (managementSkipped.length) {
        warnings.push({ crdts: "—", type: "management_skipped", message: `${managementSkipped.length} row(s) for management staff were not saved (${managementSkipped.slice(0, 10).join(", ")}${managementSkipped.length > 10 ? ", …" : ""}). Management salaries are uploaded by HR or the owner.` });
      }
      const savedCount = uploadRows.length - batch.skippedPartPaid.length - batch.skippedManagement.length - ((batch as { skippedPaid?: number }).skippedPaid ?? 0);
      await auditEntry(ctx.user, "upload_payroll_v2", "payroll", input.month, JSON.stringify({ rows: uploadRows.length, created: (batch as { created?: number }).created ?? null, updated: (batch as { updated?: number }).updated ?? null, skippedPaid: (batch as { skippedPaid?: number }).skippedPaid ?? 0, skippedPartPaid: batch.skippedPartPaid.length, managementSkipped: managementSkipped.length }));
      return { success: true, count: savedCount, commissionCycle: "", commissionAttached: 0, warnings: [...dupWarnings, ...warnings] };
    }),

  getStatusPage: roleProcedure("finance", "hr", "manager")
    .input(z.object({ month: z.string() }))
    .query(async ({ input, ctx }) => {
      const rows = await getPayrollStatusPage(input.month);
      // Owner decision 18 Nov 2026: management salaries are visible to HR and the owner only.
      const { canSeeManagementPay } = await import("./db");
      return canSeeManagementPay(ctx.user.role) ? rows : rows.filter(r => !r.isManagement);
    }),

  setStatus: roleProcedure("finance", "hr", "manager")
    .input(z.object({
      id: z.number().int().positive(), status: z.enum(["pending", "paid"]), idempotencyKey: idempotencyKeySchema,
      /** Batch 10 (FIN-01): "Reverse payment" (status → pending) clears what was paid, so it needs a reason. */
      reason: z.string().trim().max(300).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      if (input.status === "pending" && (input.reason ?? "").length < 5) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Reversing a payment needs a reason (at least 5 characters). To correct an amount, edit the row or add an adjustment instead — that keeps what was already paid." });
      }
      await (await import("./db")).assertPayrollRecordsVisible(ctx.user.role, [input.id]);
      const out = await runPaymentTx(async (tx) => {
        const { applyPayment } = await import("./payments");
        return applyPayment(tx, input.id, { kind: input.status === "paid" ? "mark_paid" : "unmark_paid" }, input.idempotencyKey, ctx.user);
      });
      if (!out.replayed) await auditEntry(ctx.user, input.status === "paid" ? "mark_paid" : "reverse_payment", "payroll", String(input.id), JSON.stringify({ key: input.idempotencyKey, reason: input.reason ?? null }), { before: { amountPaid: out.prevPaid }, after: { amountPaid: out.totalPaid, owed: out.owed } });
      return { ok: true, replayed: out.replayed };
    }),

  /**
   * Batch 54 (owner report 29 Nov 2026): a salary row filed under the wrong person is moved to the right one from
   * the Payroll page — no database statement needed. HR and the owner only. Only a row with NOTHING paid on it
   * moves (a payment is a record of who was paid). The amounts never change. Logged with both people.
   */
  moveToEmployee: roleProcedure("hr")
    .input(z.object({ id: z.number().int().positive(), traineeCode: z.string().min(1).max(100), reason: z.string().trim().min(5, "Say why the row is being moved (at least 5 characters).").max(300) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb, assertPayrollRecordsVisible, assertManagementPayAllowed } = await import("./db");
      const { payrollRecords, payrollAdjustments, workforceAgents } = await import("../drizzle/schema");
      const { eq, and, ne } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await assertPayrollRecordsVisible(ctx.user.role, [input.id]);
      const [target] = await db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, candidateId: workforceAgents.candidateId })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1);
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found" });
      await assertManagementPayAllowed(ctx.user.role, { workforceAgentId: target.id });
      const out = await db.transaction(async tx => {
        const [row] = await tx.select().from(payrollRecords).where(eq(payrollRecords.id, input.id)).for("update").limit(1);
        if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Payroll row not found" });
        if (row.workforceAgentId === target.id) throw new TRPCError({ code: "BAD_REQUEST", message: `This row already belongs to ${target.fullName ?? target.traineeCode}.` });
        if (row.paymentStatus === "paid" || Number(row.amountPaid ?? 0) > 0) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Money has already been paid on this row, so it cannot be moved. Reverse the payment first if it was paid to the wrong person." });
        }
        const [twin] = await tx.select({ id: payrollRecords.id }).from(payrollRecords)
          .where(and(eq(payrollRecords.month, row.month), eq(payrollRecords.workforceAgentId, target.id), ne(payrollRecords.id, row.id))).limit(1);
        if (twin) throw new TRPCError({ code: "CONFLICT", message: `${target.fullName ?? target.traineeCode} already has a salary row for ${row.month}. Delete or correct that one first.` });
        const before = { workforceAgentId: row.workforceAgentId ?? null, candidateId: row.candidateId ?? null, agentCode: row.agentCode ?? null };
        await tx.update(payrollRecords).set({
          workforceAgentId: target.id, candidateId: target.candidateId ?? null,
          // A hand-entered row is filed under a staff code; an uploaded row (no code) stays under its number.
          ...(row.agentCode ? { agentCode: target.traineeCode } : {}),
          recordUpdatedAt: Date.now(),
        }).where(eq(payrollRecords.id, row.id));
        // Bonuses / deductions that were filed with this row for the same month follow it.
        if (before.workforceAgentId != null) {
          await tx.update(payrollAdjustments).set({ workforceAgentId: target.id })
            .where(and(eq(payrollAdjustments.month, row.month), eq(payrollAdjustments.workforceAgentId, before.workforceAgentId)));
        }
        return { before, month: row.month };
      });
      await auditEntry(ctx.user, "payroll_row_moved", "payroll", String(input.id), JSON.stringify({ to: target.traineeCode, toName: target.fullName, month: out.month, reason: input.reason }), { before: out.before, after: { workforceAgentId: target.id } });
      return { ok: true, movedTo: target.fullName ?? target.traineeCode };
    }),

  updateRecord: roleProcedure("finance", "hr", "manager")
    .input(z.object({
      id: z.number(),
      lastKnownPaidAt: z.number().nullable().optional(),
      lastKnownRecordUpdatedAt: z.number().nullable().optional(),
      // Batch 53: an empty box may arrive as null (older screens sent the row's null straight back) — same as "".
      data: z.object({
        baseSalary: payrollEditText,
        workingHours: payrollEditText,
        ot1x5Hours: payrollEditText,
        ot1x5Pay: payrollEditText,
        ot2xHours: payrollEditText,
        ot2xPay: payrollEditText,
        ot3xHours: payrollEditText,
        ot3xPay: payrollEditText,
        coachingBonus: payrollEditText,
        commissionEgp: payrollEditText,
        totalDeductions: payrollEditText,
        netPay: payrollEditText,
      }),
    }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { payrollRecords } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await (await import("./db")).assertPayrollRecordsVisible(ctx.user.role, [input.id]);
      // F08: validate every number BEFORE touching the database.
      const updates: Record<string, string | null> = {};
      const NUMERIC_FIELDS = ["baseSalary","ot1x5Hours","ot1x5Pay","ot2xHours","ot2xPay","ot3xHours","ot3xPay","coachingBonus","commissionEgp","totalDeductions","netPay","workingHours"];
      for (const [k, v] of Object.entries(input.data)) {
        if (v === undefined) continue;
        const val = v.trim() === "" ? null : v;
        if (val !== null && NUMERIC_FIELDS.includes(k)) {
          const num = strictNumber(val);
          if (num === null) throw new TRPCError({ code: "BAD_REQUEST", message: `${k} must be a plain number (got "${val}")` });
          if (num < 0) throw new TRPCError({ code: "BAD_REQUEST", message: `${k} cannot be negative` });
          // Batch 31: the columns are DECIMAL(…,2). Round here so the part-paid floor below is checked on
          // exactly the amounts that get stored, not on a longer number the database would round afterwards.
          updates[k] = (Math.round(num * 100) / 100).toFixed(2);
        } else {
          updates[k] = val;
        }
      }
      // F07: check-and-write happen under ONE row lock, so two saves from the same version
      // can't both pass. A version is always advanced (never null after the first edit).
      await db.transaction(async (tx) => {
        const [cur] = await tx.select().from(payrollRecords).where(eq(payrollRecords.id, input.id)).for("update").limit(1);
        if (!cur) throw new TRPCError({ code: "NOT_FOUND", message: "Record not found" });
        const curVer = (cur as { recordUpdatedAt?: number | null }).recordUpdatedAt ?? null;
        if (input.lastKnownRecordUpdatedAt !== undefined) {
          if (curVer !== (input.lastKnownRecordUpdatedAt ?? null)) {
            throw new TRPCError({ code: "CONFLICT", message: "Record was updated by someone else — please refresh and try again." });
          }
        } else if (input.lastKnownPaidAt !== undefined && (cur.paidAt ?? null) !== (input.lastKnownPaidAt ?? null)) {
          // Legacy fallback for clients that only send lastKnownPaidAt
          throw new TRPCError({ code: "CONFLICT", message: "Record was updated by someone else — please refresh and try again." });
        }
        // Batch 34 (audit A03, owner decision 23 Nov 2026): net pay is never taken on trust.
        //   net = base + overtime pay + coaching bonus − deductions   (commission and adjustments are added on top)
        //  - a part changed → the net must equal the formula; a net that is left out is calculated;
        //  - only the net changed → it must equal the formula too;
        //  - nothing that feeds the net changed → the stored net stays exactly as it was (an uploaded payroll file
        //    may carry its own net, and editing e.g. the commission must not rewrite it).
        // Anything else goes in as a labelled bonus or deduction, which is visible and audited.
        {
          const cents = (v: unknown) => Math.round((parseFloat(String(v ?? "0")) || 0) * 100);
          const NET_PARTS = ["baseSalary", "ot1x5Pay", "ot2xPay", "ot3xPay", "coachingBonus", "totalDeductions"] as const;
          const merged = { ...cur, ...updates } as Record<string, unknown>;
          const formulaCents = cents(merged.baseSalary) + cents(merged.ot1x5Pay) + cents(merged.ot2xPay) + cents(merged.ot3xPay) + cents(merged.coachingBonus) - cents(merged.totalDeductions);
          const curRow = cur as unknown as Record<string, unknown>;
          const partChanged = NET_PARTS.some(k => k in updates && cents(updates[k]) !== cents(curRow[k]));
          const netGiven = typeof updates.netPay === "string" && updates.netPay !== "";
          const netCleared = "netPay" in updates && !netGiven;
          const netChanged = netGiven && cents(updates.netPay) !== cents(cur.netPay);
          if (netGiven && (partChanged || netChanged) && cents(updates.netPay) !== formulaCents) {
            throw new TRPCError({ code: "BAD_REQUEST", message: `Net pay (EGP ${(cents(updates.netPay) / 100).toFixed(2)}) doesn't match base + overtime + coaching bonus − deductions (EGP ${(formulaCents / 100).toFixed(2)}). Fix the amounts, or add the difference as a bonus or deduction.` });
          }
          if (!netGiven && (partChanged || netCleared)) updates.netPay = (formulaCents / 100).toFixed(2);
          else if (!netGiven) delete updates.netPay;
        }
        // Audit 18 Nov 2026 (A05): same rule the commission screen already enforces. Money that has left is
        // never edited underneath: a PAID row is not editable, and a PART-paid row can't be lowered below
        // what was already paid. Corrections go in as an adjustment (or reverse the payment first).
        {
          const paidSoFar = parseFloat(String(cur.amountPaid ?? "0")) || 0;
          if (cur.paymentStatus === "paid") {
            throw new TRPCError({ code: "CONFLICT", message: "This month is already paid for this employee. Add an adjustment in the next open month, or reverse the payment first." });
          }
          if (paidSoFar > 0) {
            const { getPayrollRecordWithAdjustments } = await import("./db");
            const full = await getPayrollRecordWithAdjustments(input.id, tx as never);
            const newOwed = calcFinalPay({ ...cur, ...updates }, full?.adjustments ?? []);
            if (Math.round(newOwed * 100) < Math.round(paidSoFar * 100)) {
              throw new TRPCError({ code: "CONFLICT", message: `EGP ${paidSoFar.toFixed(2)} was already paid on this row; this edit would lower the total to EGP ${newOwed.toFixed(2)}. Recover the difference as a deduction next month instead.` });
            }
          }
        }
        const nextVer = Math.max((curVer ?? 0) + 1, Date.now());
        (updates as Record<string, unknown>).recordUpdatedAt = nextVer;
        await tx.update(payrollRecords).set(updates).where(eq(payrollRecords.id, input.id));
        // Amounts may have changed on a record already marked paid — re-derive status (same tx).
        const { recomputePaymentStatus } = await import("./db");
        await recomputePaymentStatus(input.id, tx as never);
      });
      await auditEntry(ctx.user, "edit_payroll_record", "payroll", String(input.id), JSON.stringify({ changes: updates }));
      return { success: true };
    }),

  // Agent portal: derive CRDTS from cookie automatically
  getMyMonthsFromCookie: agentProcedure.query(async ({ ctx }) => {
    const agent = await getWorkforceAgentByCode(ctx.agent.traineeCode);
    if (!agent) return [];
    if (agent.crdts?.trim()) return getMyPayrollMonthsByCrdts(agent.crdts, agent.id);
    return getPayrollMonthsByWorkforceCode(agent);
  }),
  getMyRecordFromCookie: agentProcedure
    .input(z.object({ month: z.string() }))
    .query(async ({ ctx, input }) => {
      const agent = await getWorkforceAgentByCode(ctx.agent.traineeCode);
      if (!agent) return null;
      if (agent.crdts?.trim()) return getMyPayrollRecordByCrdts(agent.crdts, input.month, agent.id);
      return getPayrollRecordByWorkforceCode(agent, input.month);
    }),
  // Batch 36 (owner decision 23 Nov 2026): a staff login reads ITS OWN payslip on My Profile. The employee is
  // taken from the login only — there is no input that names a person, so nobody can ask for someone else's.
  // Same lookup rules as the agent portal payslip.
  getMyStaffMonths: staffProcedure.query(async ({ ctx }) => {
    const me = await ownWorkforceRowForLogin(ctx.user?.openId);
    if (!me) return [];
    if (me.crdts?.trim()) return getMyPayrollMonthsByCrdts(me.crdts, me.id);
    return getPayrollMonthsByWorkforceCode(me, { strict: true });
  }),
  getMyStaffRecord: staffProcedure
    .input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }))
    .query(async ({ ctx, input }) => {
      const me = await ownWorkforceRowForLogin(ctx.user?.openId);
      if (!me) return null;
      if (me.crdts?.trim()) return getMyPayrollRecordByCrdts(me.crdts, input.month, me.id);
      return getPayrollRecordByWorkforceCode(me, input.month, { strict: true });
    }),
  // Admin: get all payroll records for a specific agent by CRDTS
  getAgentPayrollHistory: roleProcedure("finance", "hr", "manager")
    .input(z.object({ crdts: z.string(), traineeCode: z.string().max(100).optional() }))
    .query(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const { payrollRecords } = await import("../drizzle/schema");
      const { eq, asc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      // Batch 6 item 13: rows owned by the agent behind this CRDTS, plus unowned legacy rows under it.
      const { workforceIdForCrdtsField, ownedBy, crdtsCandidates } = await import("./db");
      // Batch 49 (owner decision 27 Nov 2026): an employee with no dialer number (position-based clients such as
      // Quantum) is found by their staff code, so their pay history shows too.
      const ownerId = (input.crdts ? await workforceIdForCrdtsField(input.crdts) : null)
        ?? (input.traineeCode ? await workforceIdByCode(db, input.traineeCode) : null);
      if (!input.crdts && ownerId == null) return [];
      const rows = await db.select().from(payrollRecords)
        .where(ownedBy(payrollRecords, ownerId, input.crdts ? crdtsCandidates(input.crdts).filter(x => !x.includes(",")) : [input.traineeCode ?? ""]))
        .orderBy(asc(payrollRecords.month));
      void eq;
      const { canSeeManagementPay, managementPayrollIdentity, isManagementPayrollRow } = await import("./db");
      if (!canSeeManagementPay(ctx.user.role)) { const m = await managementPayrollIdentity(); return rows.filter(r => !isManagementPayrollRow(r, m)).reverse(); }
      return rows.reverse(); // newest first
    }),

  /** Bulk mark selected payroll IDs as paid (Batch 6 item 5: idempotent, ledgered, row-locked). */
  bulkMarkPaid: roleProcedure("finance", "hr", "manager")
    .input(z.object({ ids: z.array(z.number().int().positive()).min(1).max(1000), month: z.string(), idempotencyKey: idempotencyKeySchema }))
    .mutation(async ({ ctx, input }) => {
      const ids = Array.from(new Set(input.ids)).sort((a, b) => a - b); // fixed lock order avoids deadlocks
      await (await import("./db")).assertPayrollRecordsVisible(ctx.user.role, ids);
      const outs = await runPaymentTx(async (tx) => {
        const { applyPayment } = await import("./payments");
        const res = [];
        for (const id of ids) res.push(await applyPayment(tx, id, { kind: "bulk_mark_paid" }, input.idempotencyKey, ctx.user));
        return res;
      });
      const replayed = outs.every(o => o.replayed);
      const paidBy = ctx.user.name ?? ctx.user.email ?? "Unknown Admin";
      // Batch 10: rows that were left alone, and why (overpaid / nothing owed / legacy-paid / already paid).
      const skipped = outs.filter(o => o.skipped).map(o => ({ id: o.recordId, reason: o.skipReason ?? "already_paid", owed: o.owed, paid: o.prevPaid }));
      const count = outs.filter(o => !o.skipped).length;
      if (!replayed) await auditEntry(ctx.user, "bulk_mark_paid", "payroll", input.month, JSON.stringify({ ids, count, skipped: skipped.length, paidBy, key: input.idempotencyKey }), { after: outs.map(o => ({ id: o.recordId, before: o.prevPaid, after: o.totalPaid })) });
      return { ok: true, count, skipped, paidBy, replayed };
    }),

  /** Bulk partial pay — a fixed amount to each selected agent (idempotent, ledgered, row-locked). */
  bulkPartialPay: roleProcedure("finance", "hr", "manager")
    .input(z.object({ ids: z.array(z.number().int().positive()).min(1).max(1000), amountEach: z.number().positive().finite(), month: z.string(), idempotencyKey: idempotencyKeySchema }))
    .mutation(async ({ ctx, input }) => {
      const ids = Array.from(new Set(input.ids)).sort((a, b) => a - b); // de-dupe + fixed lock order
      await (await import("./db")).assertPayrollRecordsVisible(ctx.user.role, ids);
      const outs = await runPaymentTx(async (tx) => {
        const { applyPayment } = await import("./payments");
        const res = [];
        for (const id of ids) res.push(await applyPayment(tx, id, { kind: "bulk_partial", amount: input.amountEach }, input.idempotencyKey, ctx.user));
        return res;
      });
      const applied = outs.filter(o => !o.skipped).map(o => ({ id: o.recordId, applied: o.applied, replayed: o.replayed }));
      const replayed = outs.length > 0 && outs.every(o => o.replayed || o.skipped) && outs.some(o => o.replayed);
      const paidBy = ctx.user.name ?? ctx.user.email ?? "Unknown Admin";
      if (!replayed) await auditEntry(ctx.user, "bulk_partial_pay", "payroll", input.month, JSON.stringify({ ids, amountEach: input.amountEach, count: applied.length, paidBy, key: input.idempotencyKey }), { after: applied });
      return { ok: true, count: applied.length, paidBy, applied, replayed };
    }),

  /** Partial pay: record a partial amount paid and who paid it (idempotent, ledgered, row-locked).
   *  Status stays "pending" until the full amount owed is reached (then auto-flips to paid). */
  partialPay: roleProcedure("finance", "hr", "manager")
    .input(z.object({ id: z.number().int().positive(), amountPaid: z.number().positive().finite(), idempotencyKey: idempotencyKeySchema }))
    .mutation(async ({ ctx, input }) => {
      await (await import("./db")).assertPayrollRecordsVisible(ctx.user.role, [input.id]);
      const out = await runPaymentTx(async (tx) => {
        const { applyPayment } = await import("./payments");
        return applyPayment(tx, input.id, { kind: "partial", amount: input.amountPaid }, input.idempotencyKey, ctx.user);
      });
      const paidBy = ctx.user.name ?? ctx.user.email ?? "Unknown Admin";
      if (!out.replayed) await auditEntry(ctx.user, "partial_pay", "payroll", String(input.id), JSON.stringify({ amountPaid: input.amountPaid, key: input.idempotencyKey }), { before: { amountPaid: out.prevPaid }, after: { amountPaid: out.totalPaid, owed: out.owed } });
      return { ok: true, totalPaid: out.totalPaid, remaining: Math.max(0, Math.round((out.owed - out.totalPaid) * 100) / 100), fullyPaid: out.fullyPaid, paidBy, replayed: out.replayed };
    }),

  /** Pay the remaining balance on a partially-paid record (idempotent, ledgered, row-locked). */
  payRemaining: roleProcedure("finance", "hr", "manager")
    .input(z.object({ id: z.number().int().positive(), idempotencyKey: idempotencyKeySchema }))
    .mutation(async ({ ctx, input }) => {
      await (await import("./db")).assertPayrollRecordsVisible(ctx.user.role, [input.id]);
      const out = await runPaymentTx(async (tx) => {
        const { applyPayment } = await import("./payments");
        return applyPayment(tx, input.id, { kind: "pay_remaining" }, input.idempotencyKey, ctx.user);
      });
      const paidBy = ctx.user.name ?? ctx.user.email ?? "Unknown Admin";
      if (!out.replayed) await auditEntry(ctx.user, "pay_remaining", "payroll", String(input.id), JSON.stringify({ paidBy, key: input.idempotencyKey }), { before: { amountPaid: out.prevPaid }, after: { amountPaid: out.totalPaid } });
      return { ok: true, paidBy, replayed: out.replayed };
    }),

  /** The immutable payment history of one payroll record. */
  paymentHistory: roleProcedure("finance", "hr", "manager")
    .input(z.object({ id: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      await (await import("./db")).assertPayrollRecordsVisible(ctx.user.role, [input.id]);
      const { listPaymentEvents } = await import("./paymentEvents");
      return listPaymentEvents(db as never, input.id);
    }),

  /** Monthly payroll stats and insights. */
  statsForMonth: roleProcedure("finance", "hr", "manager")
    .input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }))
    .query(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return null;
      const { payrollRecords } = await import("../drizzle/schema");
      let rows = await db.select().from(payrollRecords).where(eq(payrollRecords.month, input.month));
      {
        // Management salaries count in the totals for HR and the owner only.
        const { canSeeManagementPay, managementPayrollIdentity, isManagementPayrollRow } = await import("./db");
        if (!canSeeManagementPay(ctx.user.role)) { const m = await managementPayrollIdentity(); rows = rows.filter(r => !isManagementPayrollRow(r, m)); }
      }
      if (rows.length === 0) return null;
      const n = (v: unknown) => parseFloat(String(v ?? "0")) || 0;
      const paid = rows.filter(r => r.paymentStatus === "paid");
      const pending = rows.filter(r => r.paymentStatus !== "paid");
      const totalNetPay = rows.reduce((s, r) => s + n(r.netPay), 0);
      const totalBaseSalary = rows.reduce((s, r) => s + n(r.baseSalary), 0);
      const totalOTPay = rows.reduce((s, r) => s + n(r.ot1x5Pay) + n(r.ot2xPay) + n(r.ot3xPay), 0);
      const totalOTHours = rows.reduce((s, r) => s + n(r.ot1x5Hours) + n(r.ot2xHours) + n(r.ot3xHours), 0);
      const totalDeductions = rows.reduce((s, r) => s + n(r.totalDeductions), 0);
      const totalCommission = rows.reduce((s, r) => s + n(r.commissionEgp), 0);
      const totalCoachingBonus = rows.reduce((s, r) => s + n(r.coachingBonus), 0);
      const totalQualityDeductions = rows.reduce((s, r) => s + n(r.qualityDeductions), 0);
      const totalAttendanceDeductions = rows.reduce((s, r) => s + n(r.attendanceDeductions), 0);
      const paidByMap = paid.reduce((m, r) => { const raw = (r as Record<string, unknown>).paidBy as string | null; const k = raw && raw.trim() ? raw.trim() : "Bulk Import / Legacy"; m[k] = (m[k] ?? 0) + 1; return m; }, {} as Record<string, number>);
      // Final totals = net + commission + manual adjustments (what is actually
      // owed/paid). Adjustments join by the ONE widened-identity rule (same as
      // the payslip, the status table, and the mark-paid math).
      const { payrollAdjustments: adjT, workforceAgents: waT } = await import("../drizzle/schema");
      const { isNotNull: notNullOp } = await import("drizzle-orm");
      const allAdj = await db.select().from(adjT).where(eq(adjT.month, input.month));
      const { widenCrdtsAgainst, adjMatchesIdentity } = await import("./db");
      const rosterCrdts = (await db.select({ crdts: waT.crdts }).from(waT).where(notNullOp(waT.crdts))).map(a => a.crdts);
      const adjFor = (r: typeof rows[number]) => {
        const identity = widenCrdtsAgainst(String(r.crdts ?? ""), rosterCrdts);
        return allAdj.filter(a => adjMatchesIdentity(a.crdts, identity));
      };
      const totalFinalPay = rows.reduce((s, r) => s + calcFinalPay(r, adjFor(r)), 0);
      // Batch 10 (FIN-15): ONE "paid" rule, identical to the Status tab — the money that actually left
      // (amountPaid, partials included); only legacy rows marked paid with no recorded amount count as their total.
      const paidOfRow = (r: typeof rows[number]) => {
        const amt = n((r as Record<string, unknown>).amountPaid);
        if (amt > 0) return amt;
        return r.paymentStatus === "paid" ? calcFinalPay(r, adjFor(r)) : 0;
      };
      const totalPaidAmount = rows.reduce((s, r) => s + paidOfRow(r), 0);
      const totalOutstanding = Math.max(0, totalFinalPay - totalPaidAmount);
      // Highest earner
      const sorted = [...rows].sort((a, b) => n(b.netPay) - n(a.netPay));
      return {
        month: input.month,
        headcount: rows.length,
        paidCount: paid.length,
        pendingCount: pending.length,
        totalFinalPay, totalPaidAmount, totalOutstanding,
        totalNetPay, totalBaseSalary, totalOTPay, totalOTHours,
        totalDeductions, totalCommission, totalCoachingBonus,
        totalQualityDeductions, totalAttendanceDeductions,
        avgNetPay: totalNetPay / rows.length,
        maxNetPay: n(sorted[0]?.netPay),
        minNetPay: n(sorted[sorted.length - 1]?.netPay),
        paidByBreakdown: paidByMap,
        otAgentCount: rows.filter(r => n(r.ot1x5Pay) + n(r.ot2xPay) + n(r.ot3xPay) > 0).length,
        commissionAgentCount: rows.filter(r => n(r.commissionEgp) > 0).length,
        topEarner: sorted[0] ? { crdts: sorted[0].crdts, alias: sorted[0].alias, netPay: n(sorted[0].netPay) } : null,
        partiallyPaidCount: rows.filter(r => { const a = n((r as Record<string, unknown>).amountPaid); return a > 0 && r.paymentStatus !== "paid"; }).length,
      };
    }),

  // Admin: delete all payroll V2 rows for a specific month (undo a bad import)
  deleteForMonth: adminProcedure
    .input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { eq: eqOp } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { payrollRecords, paymentEvents } = await import("../drizzle/schema");
      // Batch 10 (FIN-12): a month that has money paid against it can't be deleted — that would erase paid
      // history and leave the payment ledger pointing at nothing. Unpaid rows (a bad import) still can.
      const { sql: sqlOp, inArray: inArr } = await import("drizzle-orm");
      // Batch 33 (audit A04): the check and the delete are ONE transaction on locked rows. Payments lock the same
      // payroll row first, so exactly one side wins: a payment that commits first is seen here and blocks the delete;
      // a delete that locks first makes the waiting payment find no row. Only the verified ids are deleted — never
      // "everything in the month", which could take rows that appeared after the check.
      const outcome = await db.transaction(async (tx) => {
        const allMonthRows = await tx.select({ id: payrollRecords.id, paymentStatus: payrollRecords.paymentStatus, amountPaid: payrollRecords.amountPaid, workforceAgentId: payrollRecords.workforceAgentId, agentCode: payrollRecords.agentCode, crdts: payrollRecords.crdts })
          .from(payrollRecords).where(eqOp(payrollRecords.month, input.month)).orderBy(payrollRecords.id).for("update");
        // Batch 31: an admin clears only the rows an admin can see. Management salaries stay unless HR / the owner deletes.
        const monthRows = await (await import("./db")).hideManagementPayRows(ctx.user.role, allMonthRows, tx as never);
        const keptManagement = allMonthRows.length - monthRows.length;
        const ids = monthRows.map(r => r.id);
        const withMoney = monthRows.filter(r => r.paymentStatus === "paid" || (parseFloat(String(r.amountPaid ?? "0")) || 0) > 0).length;
        const [ev] = ids.length ? await tx.select({ c: sqlOp<number>`COUNT(*)` }).from(paymentEvents).where(inArr(paymentEvents.payrollRecordId, ids)) : [{ c: 0 }];
        if (withMoney > 0 || Number(ev?.c ?? 0) > 0) {
          throw new TRPCError({ code: "CONFLICT", message: `${input.month} has ${withMoney} row(s) with payments recorded. A month with payments can't be deleted — correct rows individually instead.` });
        }
        if (!ids.length) return { deleted: 0, keptManagement };
        const result = await tx.delete(payrollRecords).where(inArr(payrollRecords.id, ids));
        return { deleted: affectedRows(result), keptManagement };
      });
      if (outcome.deleted > 0) await auditEntry(ctx.user, "delete_payroll_month", "payroll", input.month, JSON.stringify(outcome));
      return outcome;
    }),
});
// ─── Orientation Router ────────────────────────────────────────────────────────
const orientationRouter = router({
  getStatus: agentProcedure.query(async ({ ctx }) => {
    const shown = await getOrientationStatus(ctx.agent.traineeCode);
    return { shown };
  }),
  markShown: agentProcedure.mutation(async ({ ctx }) => {
    await markOrientationShown(ctx.agent.traineeCode);
  }),
  reset: staffProcedure
    .input(z.object({ traineeCode: z.string() }))
    .mutation(({ input }) => resetOrientation(input.traineeCode)),
});

// ─── Violations Router ────────────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════
// OT (read-only) — data is pushed nightly from the sheets. DISPLAY ONLY:
// payroll is calculated in Python from the same sheets, so the Hub never
// writes any of this to a payslip.
// ════════════════════════════════════════════════════════════════════════════
/**
 * Batch 63 (owner decisions 7 Dec 2026) — OVERTIME REQUESTS.
 *  - OVERTIME MEANS WORKING ON YOUR DAY OFF: the day off is cancelled and becomes a working day. It is never
 *    "extra hours" on a day that is already a working day.
 *  - Only the employee asks (from their portal).
 *  - (Batch 70) Anyone who may open the Requests page decides — see canDecideOvertime.
 *  - Only their TEAM LEAD decides (the owner and system admin can too). HR, managers and finance can read.
 *  - Approved overtime is a reminder for payroll. Nothing here writes to a salary row.
 */
const DAY_KEY_LATE = () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-02").refine(isRealDay, "That date does not exist");
/** The ONE employee record linked to a staff login. `must`: refuse (with the reason) when there is none or several. */
async function ownEmployeeRecord(user: { openId?: string | null } | null | undefined, must: boolean): Promise<{ id: number; traineeCode: string } | null> {
  const mine = user?.openId ? await allWorkforceRowsForLogin(user.openId) : [];
  if (mine.length === 1) return mine[0]!;
  if (!must) return null;
  if (mine.length === 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: NOT_LINKED_PROFILE_MSG });
  throw new TRPCError({ code: "CONFLICT", message: "Your login is linked to more than one employee record, so this cannot be saved. Ask HR to fix the link (Settings → Management)." });
}
const NOT_LINKED_PROFILE_MSG = "Your login is not linked to an employee record yet, so there is nowhere to save these details. Ask HR or the owner to link it (Settings → Management).";
const OVERTIME_TABLE_MISSING = "Overtime requests are not switched on in the database yet (table overtime_requests). Ask the owner to run the Batch 63 statement.";
async function overtimeRows<T>(run: () => Promise<T>, whenMissing: T): Promise<{ ready: boolean; value: T }> {
  try { return { ready: true, value: await run() }; }
  catch (error) {
    if ((await import("./defaultTeam")).isMissingTable(error, "overtime_requests")) return { ready: false, value: whenMissing };
    throw error;
  }
}
/**
 * Batch 70 (owner decision 14 Dec 2026): "anyone approving it as long as he has access to the Requests page".
 * Overtime is no longer tied to a team or to the Team Lead role: whoever may open Requests approves, refuses or
 * withdraws — for any employee, never for themselves. The earlier name / e-mail team matching (Batches 67–69) is
 * gone with it; nobody is left looking at a request they cannot decide because of how a name was typed.
 */
const OVERTIME_ROLES = ["team_lead", "ops_manager", "hr", "manager", "finance"] as const;
function canDecideOvertime(user: { role?: string | null; permissions?: unknown } | null | undefined): boolean {
  if (!user?.role) return false;
  if (user.role === "owner") return true;
  if (user.permissions === null) return false; // access revoked
  if (user.role !== "admin" && !(OVERTIME_ROLES as readonly string[]).includes(user.role)) return false;
  return canAccessPath(user.role, "/requests", user.permissions as string[] | undefined);
}

/**
 * Batch 70 (audit F11, owner decision 14 Dec 2026): approved leave and approved overtime for the same person on the
 * same day are ALLOWED, but never silently — whoever approves the second one is told, and the warning stays on screen.
 * Read-only: nothing is changed in leave balance, the operation plan or payroll.
 */
async function approvedLeaveDays(traineeCode: string): Promise<Set<string>> {
  const { getDb } = await import("./db");
  const { leaveRequests } = await import("../drizzle/schema");
  const { leaveDatesOf } = await import("./leaveDates");
  const { and, eq } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) return new Set();
  const leaves = (await db.select().from(leaveRequests).where(and(eq(leaveRequests.traineeCode, traineeCode), eq(leaveRequests.status, "approved"))))
    .filter(l => l.traineeCode === traineeCode && l.status === "approved");
  return new Set(leaves.flatMap(l => leaveDatesOf(l as never)));
}
async function approvedOvertimeDays(traineeCode: string): Promise<Set<string>> {
  const { getDb } = await import("./db");
  const { overtimeRequests } = await import("../drizzle/schema");
  const { and, eq } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) return new Set();
  const ot = await overtimeRows(() => db.select({ traineeCode: overtimeRequests.traineeCode, workDate: overtimeRequests.workDate, status: overtimeRequests.status }).from(overtimeRequests)
    .where(and(eq(overtimeRequests.traineeCode, traineeCode), eq(overtimeRequests.status, "approved"))), []);
  return new Set(ot.value.filter(r => r.traineeCode === traineeCode && r.status === "approved").map(r => r.workDate));
}
function leaveOvertimeClashText(name: string, days: string[]): string[] {
  if (!days.length) return [];
  return [`${name} now has BOTH approved leave and approved overtime on ${days.join(", ")}. The Hub allows it but does not choose for you: the day shows as a working day on the operation plan and as leave in attendance, and any leave balance stays deducted. Cancel one of the two if that is not what you want.`];
}
/** The same check, starting from a leave request that was just approved. */
async function leaveApprovalClashWarnings(leaveRequestId: number): Promise<string[]> {
  try {
    const { getDb } = await import("./db");
    const { leaveRequests } = await import("../drizzle/schema");
    const { leaveDatesOf } = await import("./leaveDates");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return [];
    const [lr] = await db.select().from(leaveRequests).where(eq(leaveRequests.id, leaveRequestId)).limit(1);
    // Called only after the approval was saved, so the row's own status is not asked again.
    if (!lr || lr.id !== leaveRequestId) return [];
    const { workforceAgents } = await import("../drizzle/schema");
    const [person] = await db.select({ traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName }).from(workforceAgents).where(eq(workforceAgents.traineeCode, lr.traineeCode)).limit(1);
    const overtime = await approvedOvertimeDays(lr.traineeCode);
    return leaveOvertimeClashText(person?.traineeCode === lr.traineeCode ? person.fullName : lr.traineeCode, leaveDatesOf(lr as never).filter(d => overtime.has(d)).sort());
  } catch (error) {
    // A warning that cannot be worked out must not undo a decision that was already saved.
    console.error("[leave/overtime clash check]", error);
    return ["The Hub could not check whether this leave overlaps an approved overtime day. Look at the Overtime list for this person."];
  }
}

const overtimeRequestsRouter = router({
  /** The employee asks to work on one of their days off. */
  request: agentProcedure
    .input(z.object({ workDate: DAY_KEY_LATE(), reason: z.string().trim().min(3).max(500) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { overtimeRequests, workforceAgents, campaigns, leaveRequests } = await import("../drizzle/schema");
      const { leaveDatesOf } = await import("./leaveDates");
      const { and, eq, inArray } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const today = cairoDayKey(Date.now());
      const daysAway = Math.round((Date.parse(`${input.workDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
      if (daysAway < -7) throw new TRPCError({ code: "BAD_REQUEST", message: "Overtime can be requested for the last 7 days at most. For an older day, speak to your team lead." });
      if (daysAway > 31) throw new TRPCError({ code: "BAD_REQUEST", message: "Overtime can be requested up to one month ahead." });
      const [me] = await db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, teamLeader: workforceAgents.teamLeader, offDay1: workforceAgents.offDay1, offDay2: workforceAgents.offDay2, campaignId: workforceAgents.campaignId })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, ctx.agent.traineeCode)).limit(1);
      if (!me) throw new TRPCError({ code: "NOT_FOUND", message: "Your employee record was not found." });
      const existing = await overtimeRows(() => db.select({ id: overtimeRequests.id, traineeCode: overtimeRequests.traineeCode, workDate: overtimeRequests.workDate, status: overtimeRequests.status }).from(overtimeRequests)
        .where(and(eq(overtimeRequests.traineeCode, ctx.agent.traineeCode), eq(overtimeRequests.workDate, input.workDate), inArray(overtimeRequests.status, ["pending", "approved"]))), []);
      if (!existing.ready) throw new TRPCError({ code: "PRECONDITION_FAILED", message: OVERTIME_TABLE_MISSING });
      // A day off can be cancelled once.
      const live = existing.value.find(r => r.traineeCode === ctx.agent.traineeCode && r.workDate === input.workDate && (r.status === "pending" || r.status === "approved"));
      if (live) throw new TRPCError({ code: "CONFLICT", message: live.status === "approved" ? `Your overtime for ${input.workDate} is already approved.` : `You already asked for overtime on ${input.workDate}. It is waiting for approval.` });
      // Overtime is ONLY for a day off (owner decision): the employee's own off day, or a day their campaign is closed.
      const dow = new Date(`${input.workDate}T00:00:00Z`).getUTCDay();
      const [camp] = me.campaignId != null ? await db.select({ id: campaigns.id, workDays: campaigns.workDays }).from(campaigns).where(eq(campaigns.id, me.campaignId)).limit(1) : [];
      const campaignClosed = camp?.workDays === "weekdays" && (dow === 0 || dow === 6);
      const ownDayOff = isOffWithOverride(me, { date: input.workDate, dayOfWeek: dow }, await loadScheduleOverrideMap(input.workDate));
      if (!ownDayOff && !campaignClosed) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `${input.workDate} is a working day for you. Overtime means working on your day off — choose one of your days off.` });
      }
      const myLeave = await db.select().from(leaveRequests).where(and(eq(leaveRequests.traineeCode, ctx.agent.traineeCode), eq(leaveRequests.status, "approved")));
      // Batch 70 (audit F11, owner decision 14 Dec 2026): leave and overtime on the same day are ALLOWED — and said out loud.
      const onLeave = myLeave.some(l => l.traineeCode === ctx.agent.traineeCode && l.status === "approved" && leaveDatesOf(l as never).includes(input.workDate));
      await db.insert(overtimeRequests).values({ traineeCode: ctx.agent.traineeCode, workforceAgentId: me.id, workDate: input.workDate, reason: input.reason, status: "pending", createdAt: Date.now() });
      return { ok: true, warnings: onLeave ? [`You also have approved leave on ${input.workDate}. The request was sent — whoever approves it will see both and decide which one stands.`] : [] as string[] };
    }),

  /** The employee's own requests, newest first. */
  myList: agentProcedure.query(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const { overtimeRequests } = await import("../drizzle/schema");
    const { eq, desc } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return { ready: false, rows: [] as Array<typeof overtimeRequests.$inferSelect> };
    const out = await overtimeRows(() => db.select().from(overtimeRequests).where(eq(overtimeRequests.traineeCode, ctx.agent.traineeCode)).orderBy(desc(overtimeRequests.workDate)).limit(60), []);
    return { ready: out.ready, rows: out.value.filter(r => r.traineeCode === ctx.agent.traineeCode) };
  }),

  /** The employee withdraws a request that has not been decided yet. */
  cancelMine: agentProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const { getDb } = await import("./db");
    const { overtimeRequests } = await import("../drizzle/schema");
    const { and, eq } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    // Batch 64 (security re-audit S03): the same row lock the team lead's decision takes, and an UPDATE that only
    // touches a row that is still pending and still theirs. A cancel that arrives while the team lead is
    // approving waits; whichever lands second is refused — an approval can never be overwritten by the employee.
    await db.transaction(async (tx) => {
      const [row] = await tx.select().from(overtimeRequests).where(eq(overtimeRequests.id, input.id)).for("update").limit(1);
      if (!row || row.traineeCode !== ctx.agent.traineeCode) throw new TRPCError({ code: "NOT_FOUND", message: "Request not found" });
      if (row.status !== "pending") throw new TRPCError({ code: "CONFLICT", message: `This request is already ${row.status}. Speak to your manager.` });
      const result = await tx.update(overtimeRequests).set({ status: "cancelled", decidedAt: Date.now() })
        .where(and(eq(overtimeRequests.id, input.id), eq(overtimeRequests.traineeCode, ctx.agent.traineeCode), eq(overtimeRequests.status, "pending")));
      const changed = Number((Array.isArray(result) ? (result[0] as { affectedRows?: number } | undefined)?.affectedRows : (result as { affectedRows?: number }).affectedRows) ?? 0);
      if (changed !== 1) throw new TRPCError({ code: "CONFLICT", message: "This request was decided a moment ago. Refresh to see it." });
    });
    return { ok: true };
  }),

  /** Staff list: every request, for every role that may read it. */
  list: roleProcedure(...OVERTIME_ROLES)
    .input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional(), status: z.enum(["pending", "approved", "rejected", "cancelled"]).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { overtimeRequests, workforceAgents } = await import("../drizzle/schema");
      const { desc } = await import("drizzle-orm");
      const db = await getDb();
      const canDecide = canDecideOvertime(ctx.user);
      if (!db) return { ready: false, canDecide: false, rows: [] as never[], mine: [] as number[] };
      const out = await overtimeRows(() => db.select().from(overtimeRequests).orderBy(desc(overtimeRequests.workDate)), []);
      const people = await db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, teamLeader: workforceAgents.teamLeader, openId: workforceAgents.openId }).from(workforceAgents);
      const byCode = new Map(people.map(p => [p.traineeCode, p]));
      const rows = out.value
        .filter(r => (!input?.month || r.workDate.startsWith(input.month)) && (!input?.status || r.status === input.status))
        .map(r => ({ ...r, fullName: byCode.get(r.traineeCode)?.fullName ?? null, teamLeader: byCode.get(r.traineeCode)?.teamLeader ?? null }));
      // the reader's own requests: shown, but someone else decides them
      const own = new Set(people.filter(p => !!ctx.user?.openId && p.openId === ctx.user.openId).map(p => p.traineeCode));
      return { ready: out.ready, canDecide, rows, mine: rows.filter(r => own.has(r.traineeCode)).map(r => r.id) };
    }),

  /** How many requests are waiting for THIS login to decide — the number on the Requests menu item. */
  countWaiting: staffProcedure.query(async ({ ctx }) => {
    if (!canDecideOvertime(ctx.user)) return 0;
    const { getDb } = await import("./db");
    const { overtimeRequests } = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return 0;
    const out = await overtimeRows(() => db.select({ traineeCode: overtimeRequests.traineeCode, status: overtimeRequests.status }).from(overtimeRequests).where(eq(overtimeRequests.status, "pending")), []);
    const waiting = out.value.filter(r => r.status === "pending");
    if (waiting.length === 0) return 0;
    const own = new Set((ctx.user?.openId ? await allWorkforceRowsForLogin(ctx.user.openId) : []).map(r => r.traineeCode));
    return waiting.filter(r => !own.has(r.traineeCode)).length; // not their own: someone else decides those
  }),

  /**
   * Approve or refuse a waiting request, or WITHDRAW an approval (the day goes back to a day off).
   * Anyone who may open the Requests page — for any employee, never for themselves.
   */
  decide: roleProcedure(...OVERTIME_ROLES)
    .input(z.object({ id: z.number().int().positive(), decision: z.enum(["approved", "rejected", "withdrawn"]), note: z.string().trim().max(500).optional() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { overtimeRequests, workforceAgents } = await import("../drizzle/schema");
      const { and, eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      if (!canDecideOvertime(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Overtime is approved by whoever can open the Requests page. That page is not switched on for your login — ask the owner to enable it in Settings." });
      if (input.decision !== "approved" && !(input.note ?? "").trim()) throw new TRPCError({ code: "BAD_REQUEST", message: input.decision === "rejected" ? "Write why the request is refused, so the employee can read it." : "Write why the approval is withdrawn, so the employee can read it." });
      const result = await db.transaction(async (tx) => {
        const [row] = await tx.select().from(overtimeRequests).where(eq(overtimeRequests.id, input.id)).for("update").limit(1);
        if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Request not found" });
        const needs = input.decision === "withdrawn" ? "approved" : "pending";
        if (row.status !== needs) throw new TRPCError({ code: "CONFLICT", message: input.decision === "withdrawn" ? `Only an approved overtime can be withdrawn; this one is ${row.status}.` : `This request was already ${row.status}${row.decidedByName ? ` by ${row.decidedByName}` : ""}.` });
        const [person] = await tx.select({ traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, teamLeader: workforceAgents.teamLeader }).from(workforceAgents).where(eq(workforceAgents.traineeCode, row.traineeCode)).limit(1);
        await assertNotOwnRecord(ctx.user, row.traineeCode, "decide your own overtime request");
        const done = await tx.update(overtimeRequests).set({ status: input.decision === "withdrawn" ? "cancelled" : input.decision, decidedByName: ctx.user?.name ?? ctx.user?.email ?? null, decidedByOpenId: ctx.user?.openId ?? null, decidedAt: Date.now(), decisionNote: input.note?.trim() || null }).where(and(eq(overtimeRequests.id, row.id), eq(overtimeRequests.status, needs)));
        const changed = Number((Array.isArray(done) ? (done[0] as { affectedRows?: number } | undefined)?.affectedRows : (done as { affectedRows?: number }).affectedRows) ?? 0);
        if (changed !== 1) throw new TRPCError({ code: "CONFLICT", message: "This request changed a moment ago. Refresh to see it." });
        return { row, name: person?.fullName ?? row.traineeCode };
      });
      await auditEntry(ctx.user, `overtime_request_${input.decision}`, "agent", result.row.traineeCode, JSON.stringify({ id: result.row.id, workDate: result.row.workDate, note: input.note ?? null }));
      // Approved overtime changes the operation plan — and nothing in payroll.
      const warnings = input.decision === "approved" ? [`${result.row.workDate} is now a WORKING day for ${result.name} on the operation plan (their day off is cancelled). Nothing was changed in payroll — whoever prepares pay adds the overtime day from the approved list.`,
        ...leaveOvertimeClashText(result.name, await approvedLeaveDays(result.row.traineeCode).then(days => days.has(result.row.workDate) ? [result.row.workDate] : [], () => [] as string[]))]
        : input.decision === "withdrawn" ? [`${result.row.workDate} is a day off again for ${result.name} on the operation plan. If the overtime day was already added to their pay, remove it by hand.`] : [] as string[];
      return { ok: true, warnings };
    }),
});

const otRouter = router({
  list: staffProcedure
    .input(z.object({ crdts: z.string().optional(), month: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { and, eq, desc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const { cycleOT } = await import("../drizzle/schema");
      const conds = [];
      if (input?.crdts) conds.push(eq(cycleOT.crdts, input.crdts));
      if (input?.month) conds.push(eq(cycleOT.cycleKey, input.month));
      const q = db.select().from(cycleOT).$dynamic();
      if (conds.length) q.where(and(...conds));
      return q.orderBy(desc(cycleOT.date));
    }),
});

// ════════════════════════════════════════════════════════════════════════════
// EMPLOYEES — managers/admins as people, not just logins.
// Managers get an employee record, link their Hub login to it, and can edit
// their own profile ("My Profile").
// ════════════════════════════════════════════════════════════════════════════
const NON_AGENT_TYPES = ["team_lead", "manager", "hr", "ops_manager", "finance", "admin", "it", "office_admin"] as const;

/* ══════════════════════════════════════════════════════════════════════════
 * TANIS ACADEMY — courses, assignments, progress, and data-driven suggestions.
 * ══════════════════════════════════════════════════════════════════════════ */
const academyRouter = router({
  // ---- Courses -----------------------------------------------------------
  listCourses: staffProcedure
    .input(z.object({ publishedOnly: z.boolean().optional() }).optional())
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq, desc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const { academyCourses } = await import("../drizzle/schema");
      const q = db.select().from(academyCourses).$dynamic();
      if (input?.publishedOnly) q.where(eq(academyCourses.isPublished, true));
      return q.orderBy(desc(academyCourses.createdAt));
    }),

  createCourse: roleProcedure("hr", "manager")
    .input(z.object({
      title: z.string().min(1).max(255),
      description: z.string().optional(),
      category: z.string().max(100).optional(),
      remediesViolation: z.string().max(150).optional(),
      isMandatory: z.boolean().optional(),
      passMark: z.number().int().min(0).max(100).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { academyCourses } = await import("../drizzle/schema");
      await db.insert(academyCourses).values({
        title: input.title,
        description: input.description ?? null,
        category: input.category ?? null,
        remediesViolation: input.remediesViolation ?? null,
        isMandatory: input.isMandatory ?? false,
        passMark: input.passMark ?? 0,
        isPublished: false,
        createdBy: ctx.user?.email ?? ctx.user?.openId ?? null,
        createdAt: Date.now(),
      } as never);
      return { ok: true } as const;
    }),

  publishCourse: roleProcedure("hr", "manager")
    .input(z.object({ id: z.number(), isPublished: z.boolean() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { academyCourses } = await import("../drizzle/schema");
      await db.update(academyCourses).set({ isPublished: input.isPublished, updatedAt: Date.now() })
        .where(eq(academyCourses.id, input.id));
      return { ok: true } as const;
    }),

  // ---- Modules -----------------------------------------------------------
  listModules: staffProcedure
    .input(z.object({ courseId: z.number() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq, asc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const { academyModules } = await import("../drizzle/schema");
      return db.select().from(academyModules)
        .where(eq(academyModules.courseId, input.courseId))
        .orderBy(asc(academyModules.sortOrder));
    }),

  addModule: roleProcedure("hr", "manager")
    .input(z.object({
      courseId: z.number(),
      title: z.string().min(1).max(255),
      contentType: z.enum(["video", "pdf", "link", "text"]),
      contentUrl: z.string().optional(),
      body: z.string().optional(),
      durationMins: z.number().int().min(0).optional(),
      sortOrder: z.number().int().optional(),
    }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { academyModules } = await import("../drizzle/schema");
      await db.insert(academyModules).values({
        courseId: input.courseId,
        title: input.title,
        contentType: input.contentType,
        contentUrl: input.contentUrl ?? null,
        body: input.body ?? null,
        durationMins: input.durationMins ?? 0,
        sortOrder: input.sortOrder ?? 0,
        createdAt: Date.now(),
      } as never);
      return { ok: true } as const;
    }),

  // ---- Assignments -------------------------------------------------------
  listAssignments: staffProcedure
    .input(z.object({ courseId: z.number().optional(), traineeCode: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq, and, desc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const { academyAssignments } = await import("../drizzle/schema");
      const conds = [];
      if (input?.courseId) conds.push(eq(academyAssignments.courseId, input.courseId));
      if (input?.traineeCode) conds.push(eq(academyAssignments.traineeCode, input.traineeCode));
      const q = db.select().from(academyAssignments).$dynamic();
      if (conds.length) q.where(and(...conds));
      return q.orderBy(desc(academyAssignments.assignedAt));
    }),

  assign: roleProcedure("hr", "manager")
    .input(z.object({
      courseId: z.number(),
      traineeCodes: z.array(z.string()).min(1).max(1000),
      dueDate: z.string().optional(),
      reason: z.string().max(255).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { and, eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { academyAssignments } = await import("../drizzle/schema");
      let created = 0;
      for (const code of input.traineeCodes) {
        // Don't double-assign the same course to the same person.
        const existing = await db.select().from(academyAssignments).where(and(
          eq(academyAssignments.courseId, input.courseId),
          eq(academyAssignments.traineeCode, code),
        )).limit(1);
        if (existing.length) continue;
        await db.insert(academyAssignments).values({
          courseId: input.courseId, traineeCode: code,
          dueDate: input.dueDate ?? null,
          assignedBy: ctx.user?.email ?? null,
          status: "assigned", reason: input.reason ?? null,
          assignedAt: Date.now(),
        } as never);
        created++;
      }
      return { ok: true, created } as const;
    }),

  /** Suggestions — driven by the Hub's own data rather than guesswork:
   *  repeat violations, repeat client logouts, and repeat coaching sessions all
   *  point at agents who need training, matched to a course where possible. */
  suggestions: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const { gte } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return [];
    const { agentViolations, clientLogouts, coachingSessions, workforceAgents, academyCourses } = await import("../drizzle/schema");

    // Look back over the last 60 days — recent enough to be actionable.
    const since = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
    const [viol, logouts, coaching, agents, courses] = await Promise.all([
      db.select().from(agentViolations).where(gte(agentViolations.date, since)).then(rows => rows.filter(v => v.status !== "rejected")) /* Batch 10 (OPS-05): a rejected violation is not an offence */,
      db.select().from(clientLogouts).where(gte(clientLogouts.date, since)),
      db.select().from(coachingSessions).where(gte(coachingSessions.sessionDate, since)),
      db.select().from(workforceAgents),
      db.select().from(academyCourses),
    ]);

    const byCrdts = new Map(agents.filter(a => a.crdts).map(a => [a.crdts as string, a]));
    const out: { traineeCode: string; crdts: string; alias: string | null; reason: string; courseId: number | null; courseTitle: string | null; count: number }[] = [];

    // 3+ of the SAME violation type → suggest the course that remedies it.
    const vKey = new Map<string, number>();
    viol.forEach(v => { if (v.crdts) vKey.set(`${v.crdts}||${v.type}`, (vKey.get(`${v.crdts}||${v.type}`) ?? 0) + 1); });
    vKey.forEach((count, k) => {
      if (count < 3) return;
      const [crdts, type] = k.split("||");
      const a = byCrdts.get(crdts);
      if (!a) return;
      const course = courses.find(c => c.remediesViolation && c.remediesViolation.toLowerCase() === (type || "").toLowerCase());
      out.push({
        traineeCode: a.traineeCode, crdts, alias: a.alias ?? a.fullName ?? null,
        reason: `${count}× ${type}`, courseId: course?.id ?? null, courseTitle: course?.title ?? null, count,
      });
    });

    // 3+ client logouts → reliability/performance training.
    const lKey = new Map<string, number>();
    logouts.forEach(l => { if (l.crdts) lKey.set(l.crdts, (lKey.get(l.crdts) ?? 0) + 1); });
    lKey.forEach((count, crdts) => {
      if (count < 3) return;
      const a = byCrdts.get(crdts);
      if (!a) return;
      out.push({
        traineeCode: a.traineeCode, crdts, alias: a.alias ?? a.fullName ?? null,
        reason: `${count} client logouts`, courseId: null, courseTitle: null, count,
      });
    });

    // 3+ coaching sessions → the floor already flagged them; formalise it.
    const cKey = new Map<string, number>();
    coaching.forEach(c => { if (c.crdts) cKey.set(c.crdts, (cKey.get(c.crdts) ?? 0) + 1); });
    cKey.forEach((count, crdts) => {
      if (count < 3) return;
      const a = byCrdts.get(crdts);
      if (!a) return;
      out.push({
        traineeCode: a.traineeCode, crdts, alias: a.alias ?? a.fullName ?? null,
        reason: `${count} coaching sessions`, courseId: null, courseTitle: null, count,
      });
    });

    return out.sort((a, b) => b.count - a.count);
  }),

  // ---- Agent-facing ------------------------------------------------------
  /** The logged-in agent's own courses + per-module progress. */
  myCourses: agentProcedure.query(async ({ ctx }) => {
    const traineeCode = ctx.agent.traineeCode;

    const { getDb } = await import("./db");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return { assignments: [], courses: [], modules: [], progress: [] };
    const { academyAssignments, academyCourses, academyModules, academyProgress } = await import("../drizzle/schema");

    const assignments = await db.select().from(academyAssignments).where(eq(academyAssignments.traineeCode, traineeCode));
    const [courses, modules, progress] = await Promise.all([
      db.select().from(academyCourses).where(eq(academyCourses.isPublished, true)),
      db.select().from(academyModules),
      db.select().from(academyProgress).where(eq(academyProgress.traineeCode, traineeCode)),
    ]);
    return { assignments, courses, modules, progress };
  }),

  /** Agent marks one module done; the course auto-completes when all are done. */
  completeModule: agentProcedure
    .input(z.object({ courseId: z.number(), moduleId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const traineeCode = ctx.agent.traineeCode;

      const { getDb } = await import("./db");
      const { and, eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { academyProgress, academyModules, academyAssignments } = await import("../drizzle/schema");

      // F16: the module must belong to the course, and the course must be assigned to THIS agent.
      const [mod] = await db.select({ id: academyModules.id }).from(academyModules)
        .where(and(eq(academyModules.id, input.moduleId), eq(academyModules.courseId, input.courseId))).limit(1);
      if (!mod) throw new TRPCError({ code: "BAD_REQUEST", message: "That module is not part of this course." });
      const [assigned] = await db.select({ id: academyAssignments.id }).from(academyAssignments)
        .where(and(eq(academyAssignments.traineeCode, traineeCode), eq(academyAssignments.courseId, input.courseId))).limit(1);
      if (!assigned) throw new TRPCError({ code: "FORBIDDEN", message: "This course is not assigned to you." });

      const already = await db.select().from(academyProgress).where(and(
        eq(academyProgress.traineeCode, traineeCode),
        eq(academyProgress.moduleId, input.moduleId),
      )).limit(1);
      if (!already.length) {
        await db.insert(academyProgress).values({
          traineeCode, courseId: input.courseId, moduleId: input.moduleId, completedAt: Date.now(),
        } as never);
      }

      const [mods, done] = await Promise.all([
        db.select().from(academyModules).where(eq(academyModules.courseId, input.courseId)),
        db.select().from(academyProgress).where(and(
          eq(academyProgress.traineeCode, traineeCode),
          eq(academyProgress.courseId, input.courseId),
        )),
      ]);
      // F16: completion = every module ID of the course is in the agent's progress (a set check,
      // not a row count that unrelated/duplicate rows could inflate).
      const doneIds = new Set(done.filter(d => d.courseId === input.courseId).map(d => d.moduleId));
      if (mods.length > 0 && mods.every(m => doneIds.has(m.id))) {
        // If the course has a quiz (passMark > 0 AND questions exist), finishing
        // modules only unlocks the assessment — completion happens in submitQuiz.
        const { academyCourses, academyQuizQuestions } = await import("../drizzle/schema");
        const [courseRow] = await db.select().from(academyCourses).where(eq(academyCourses.id, input.courseId)).limit(1);
        const questions = await db.select({ id: academyQuizQuestions.id }).from(academyQuizQuestions)
          .where(eq(academyQuizQuestions.courseId, input.courseId));
        const hasQuiz = (courseRow?.passMark ?? 0) > 0 && questions.length > 0;
        if (!hasQuiz) {
          await db.update(academyAssignments)
            .set({ status: "completed", completedAt: Date.now() })
            .where(and(
              eq(academyAssignments.traineeCode, traineeCode),
              eq(academyAssignments.courseId, input.courseId),
            ));
        }
      }
      return { ok: true } as const;
    }),

  // ---- CEFR English Assessment (admin toggle + score storage) ---------------
  /** Is the English Level assessment enabled for agents? Default: true */
  getCefrEnabled: publicProcedure.query(async () => {
    const { getDb } = await import("./db");
    const { appSettings } = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return true;
    const [row] = await db.select().from(appSettings).where(eq(appSettings.key, "cefr_enabled")).limit(1);
    return row ? row.value !== "false" : true;
  }),
  setCefrEnabled: roleProcedure("hr", "manager")
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { appSettings } = await import("../drizzle/schema");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      // ORM upsert — replaces raw SQL
      await db.insert(appSettings).values({
        key: "cefr_enabled",
        value: input.enabled ? "true" : "false",
        updatedAt: Date.now(),
        updatedBy: ctx.user?.name ?? "admin",
      }).onDuplicateKeyUpdate({
        set: {
          value: input.enabled ? "true" : "false",
          updatedAt: Date.now(),
          updatedBy: ctx.user?.name ?? "admin",
        },
      });
      return { ok: true };
    }),
  /** Agent submits their CEFR result (called after they see their score). */
  submitCefrScore: agentProcedure
    .input(z.object({ level: z.string().optional(), score: z.number().int().min(0).max(60), totalQuestions: z.number().int().optional() }))
    .mutation(async ({ ctx, input }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { getDb } = await import("./db");
      const { englishScores } = await import("../drizzle/schema");
      const { and, eq, gte } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      // F16: this is an unproctored SELF-ASSESSMENT. The level is derived on the server from the
      // score (same thresholds as the portal) — a client-sent level is ignored — and at most one
      // attempt per 24h is stored. Never treat it as verified hiring evidence.
      const sc = input.score;
      const level = sc >= 57 ? "C2" : sc >= 47 ? "C1" : sc >= 37 ? "B2" : sc >= 27 ? "B1" : sc >= 17 ? "A2" : "A1";
      const recent = await db.select({ id: englishScores.id }).from(englishScores)
        .where(and(eq(englishScores.traineeCode, traineeCode), gte(englishScores.takenAt, Date.now() - 24 * 3600_000))).limit(1);
      if (recent[0]) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "You can take the English assessment once every 24 hours." });
      await db.insert(englishScores).values({ traineeCode, level, score: sc, totalQuestions: 60, takenAt: Date.now() });
      return { ok: true, level };
    }),
  /** Admin: all CEFR scores (latest per agent). */
  listCefrScores: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const { englishScores, workforceAgents } = await import("../drizzle/schema");
    const { desc } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return [];
    const allScores = await db.select().from(englishScores).orderBy(desc(englishScores.takenAt));
    const agents = await db.select({ traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, alias: workforceAgents.alias }).from(workforceAgents);
    const agentMap = new Map(agents.map(a => [a.traineeCode, a]));
    // Keep latest per agent
    const seen = new Set<string>();
    const latest = allScores.filter(s => { if (seen.has(s.traineeCode)) return false; seen.add(s.traineeCode); return true; });
    return latest.map(s => ({ ...s, fullName: agentMap.get(s.traineeCode)?.fullName ?? s.traineeCode, alias: agentMap.get(s.traineeCode)?.alias ?? null }));
  }),
  // ---- Quiz (assessment) -------------------------------------------------
  /** Admin: list a course's questions WITH correct answers (builder view). */
  listQuizQuestions: staffProcedure
    .input(z.object({ courseId: z.number() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq, asc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const { academyQuizQuestions } = await import("../drizzle/schema");
      const rows = await db.select().from(academyQuizQuestions)
        .where(eq(academyQuizQuestions.courseId, input.courseId))
        .orderBy(asc(academyQuizQuestions.sortOrder), asc(academyQuizQuestions.id));
      return rows.map(r => ({ ...r, options: JSON.parse(r.options) as string[] }));
    }),

  addQuizQuestion: roleProcedure("hr", "manager")
    .input(z.object({
      courseId: z.number(),
      question: z.string().min(1).max(2000),
      options: z.array(z.string().min(1).max(500)).min(2).max(6),
      correctIndex: z.number().int().min(0),
      sortOrder: z.number().int().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      if (input.correctIndex >= input.options.length) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "correctIndex out of range" });
      }
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { academyQuizQuestions } = await import("../drizzle/schema");
      await db.insert(academyQuizQuestions).values({
        courseId: input.courseId,
        question: input.question,
        options: JSON.stringify(input.options),
        correctIndex: input.correctIndex,
        sortOrder: input.sortOrder ?? 0,
        createdBy: ctx.user?.email ?? ctx.user?.openId ?? null,
        createdAt: Date.now(),
      } as never);
      return { ok: true } as const;
    }),

  deleteQuizQuestion: roleProcedure("hr", "manager")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { academyQuizQuestions } = await import("../drizzle/schema");
      await db.delete(academyQuizQuestions).where(eq(academyQuizQuestions.id, input.id));
      return { ok: true } as const;
    }),

  /** Admin: set/change a course's pass mark (0 disables the quiz gate). */
  setPassMark: roleProcedure("hr", "manager")
    .input(z.object({ courseId: z.number(), passMark: z.number().int().min(0).max(100) }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { academyCourses } = await import("../drizzle/schema");
      await db.update(academyCourses).set({ passMark: input.passMark, updatedAt: Date.now() })
        .where(eq(academyCourses.id, input.courseId));
      return { ok: true } as const;
    }),

  /** Agent: fetch quiz questions for a course — correct answers stripped. */
  getQuiz: agentProcedure
    .input(z.object({ courseId: z.number() }))
    .query(async ({ ctx, input }) => {

      const { getDb } = await import("./db");
      const { eq, asc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return { passMark: 0, questions: [] as { id: number; question: string; options: string[] }[] };
      const { academyCourses, academyQuizQuestions } = await import("../drizzle/schema");
      const [courseRow] = await db.select().from(academyCourses).where(eq(academyCourses.id, input.courseId)).limit(1);
      const rows = await db.select().from(academyQuizQuestions)
        .where(eq(academyQuizQuestions.courseId, input.courseId))
        .orderBy(asc(academyQuizQuestions.sortOrder), asc(academyQuizQuestions.id));
      return {
        passMark: courseRow?.passMark ?? 0,
        questions: rows.map(r => ({ id: r.id, question: r.question, options: JSON.parse(r.options) as string[] })),
      };
    }),

  /** Agent: submit answers — graded server-side. Writes score to the assignment;
   *  marks it completed only when score >= passMark. Retakes allowed until pass. */
  submitQuiz: agentProcedure
    .input(z.object({
      courseId: z.number(),
      answers: z.array(z.object({ questionId: z.number(), answerIndex: z.number().int().min(0) })).max(100),
    }))
    .mutation(async ({ ctx, input }) => {
      const traineeCode = ctx.agent.traineeCode;

      const { getDb } = await import("./db");
      const { and, eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { academyCourses, academyQuizQuestions, academyModules, academyProgress, academyAssignments } = await import("../drizzle/schema");

      // Assessment unlocks only after all modules are done (also enforced in UI).
      const [mods, done] = await Promise.all([
        db.select({ id: academyModules.id }).from(academyModules).where(eq(academyModules.courseId, input.courseId)),
        db.select({ id: academyProgress.id }).from(academyProgress).where(and(
          eq(academyProgress.traineeCode, traineeCode),
          eq(academyProgress.courseId, input.courseId),
        )),
      ]);
      if (mods.length > 0 && done.length < mods.length) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Finish all modules before taking the assessment" });
      }

      const [courseRow] = await db.select().from(academyCourses).where(eq(academyCourses.id, input.courseId)).limit(1);
      const questions = await db.select().from(academyQuizQuestions)
        .where(eq(academyQuizQuestions.courseId, input.courseId));
      if (!questions.length) throw new TRPCError({ code: "NOT_FOUND", message: "This course has no assessment" });

      const answerMap = new Map(input.answers.map(a => [a.questionId, a.answerIndex]));
      let correct = 0;
      for (const q of questions) {
        if (answerMap.get(q.id) === q.correctIndex) correct++;
      }
      const score = Math.round((correct / questions.length) * 100);
      const passMark = courseRow?.passMark ?? 0;
      const passed = score >= passMark;

      await db.update(academyAssignments)
        .set(passed
          ? { score, status: "completed" as const, completedAt: Date.now() }
          : { score, status: "in_progress" as const })
        .where(and(
          eq(academyAssignments.traineeCode, traineeCode),
          eq(academyAssignments.courseId, input.courseId),
        ));

      return { score, passed, passMark, correctCount: correct, totalQuestions: questions.length } as const;
    }),
});

const employeesRouter = router({
  /** Complete profile bundle for one agent — everything in one call:
   *  salary history, commission history, performance, joining/training dates.
   *  Money sections are visible to all roles EXCEPT bd (checked on the client too). */
  profileFull: staffProcedure
    .input(z.object({ crdts: z.string(), traineeCode: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { eq, or, desc, asc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return null;
      const { payrollRecords, commissions, commissionLeaderboard, cycleStats, candidates, workforceAgents } = await import("../drizzle/schema");
      const crdts = input.crdts;

      const { workforceIdForCrdtsField, ownedBy: _owned } = await import("./db");
      const _ownerId = await workforceIdForCrdtsField(crdts); // Batch 6 item 13
      const [payroll, commissionRows, leaderboard, perf, wf] = await Promise.all([
        db.select().from(payrollRecords).where(_owned(payrollRecords, _ownerId, [crdts])).orderBy(desc(payrollRecords.month)),
        db.select().from(commissions).where(eq(commissions.crdts, crdts)).orderBy(desc(commissions.performanceMonth)),
        db.select().from(commissionLeaderboard).where(eq(commissionLeaderboard.crdts, crdts)).orderBy(desc(commissionLeaderboard.cycleKey)),
        db.select().from(cycleStats).where(eq(cycleStats.crdts, crdts)).orderBy(asc(cycleStats.cycleKey)),
        db.select().from(workforceAgents).where(eq(workforceAgents.crdts, crdts)).limit(1),
      ]);

      // Recruitment dates: joined-training (candidate.createdAt) + joined-ops (workforce.joinDate)
      let candidate = null as unknown;
      const wfRow = wf[0];
      if (wfRow?.candidateId) {
        const cand = await db.select().from(candidates).where(eq(candidates.id, wfRow.candidateId)).limit(1);
        candidate = cand[0] ?? null;
      }

      // Money and client-revenue data only for MONEY_ROLES — enforced here, not just in the client.
      if (!canSeeMoney(ctx.user?.role)) {
        const perfNoMoney = perf.map(r => ({ ...r, revenue: null, profit: null, commissionEgp: null }));
        return {
          payroll: [] as typeof payroll, commissions: [] as typeof commissionRows, leaderboard: [] as typeof leaderboard,
          performance: perfNoMoney as unknown as typeof perf,
          candidate: (candidate ? redactAgentRow(candidate as Record<string, unknown>, ctx.user?.role) : candidate) as typeof candidate,
          joinDate: wfRow?.joinDate ?? null,
        };
      }
      // Batch 44: a login with no payroll access keeps the profile but gets no pay, commission or revenue figures.
      if (!canSeePay(ctx.user?.role)) {
        return {
          payroll: [] as typeof payroll, commissions: [] as typeof commissionRows, leaderboard: [] as typeof leaderboard,
          performance: perf.map(r => ({ ...r, revenue: null, profit: null, commissionEgp: null })) as unknown as typeof perf,
          candidate, joinDate: wfRow?.joinDate ?? null,
        };
      }
      // Batch 31: management pay (salary rows and commission) leaves for HR and the owner only.
      {
        const { canSeeManagementPay, managementPayrollIdentity, isManagementPayrollRow } = await import("./db");
        if (!canSeeManagementPay(ctx.user?.role)) {
          const m = await managementPayrollIdentity();
          const personIsManagement = (wfRow ? m.ids.has(wfRow.id) : false) || isManagementPayrollRow({ crdts }, m)
            || (!!input.traineeCode && m.codes.has(input.traineeCode));
          return {
            payroll: personIsManagement ? ([] as typeof payroll) : payroll.filter(r => !isManagementPayrollRow(r, m)),
            commissions: personIsManagement ? ([] as typeof commissionRows) : commissionRows,
            leaderboard, performance: personIsManagement ? (perf.map(r => ({ ...r, commissionEgp: null })) as unknown as typeof perf) : perf,
            candidate, joinDate: wfRow?.joinDate ?? null,
          };
        }
      }
      return {
        payroll, commissions: commissionRows, leaderboard, performance: perf,
        candidate, joinDate: wfRow?.joinDate ?? null,
      };
    }),

  /** Everyone — agents AND management. Used by the Employee Profiles tab. */
  list: staffProcedure
    .input(z.object({ type: z.string().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { eq, desc, or, isNull } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const { workforceAgents } = await import("../drizzle/schema");
      const q = db.select().from(workforceAgents)
        .where(or(eq(workforceAgents.isDemo, false), isNull(workforceAgents.isDemo)))
        .$dynamic();
      if (input?.type) q.where(eq(workforceAgents.employeeType, input.type as "agent"));
      return redactAgentRows(await q.orderBy(desc(workforceAgents.createdAt)), ctx.user?.role);
    }),

  /** Create a management employee record (Settings → Management). */
  addManagement: roleProcedure("hr", "manager")
    .input(z.object({
      fullName: z.string().min(1).max(255),
      alias: z.string().max(100).optional(),
      email: z.union([z.string().email(), z.literal(""), z.null()]).optional().transform(v => v || null),
      phone: z.string().max(50).optional(),
      jobTitle: z.string().max(100).optional(),
      employeeType: z.enum(NON_AGENT_TYPES),
      joinDate: z.string().optional(),
      /** Batch 42: create the record already linked to this Hub login (same checks as Link a login). */
      openId: z.string().min(1).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { workforceAgents } = await import("../drizzle/schema");
      let linkedLogin: { email: string | null } | null = null;
      if (input.openId) {
        // Linking decides whose profile and payslip a login sees — HR, the owner and the system admin only.
        if (!["owner", "admin", "hr"].includes(String(ctx.user?.role))) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Only HR or the owner can link a login to an employee record." });
        }
        const { assertLoginCanBeLinked } = await import("./db");
        const { users } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const [login] = await db.select({ openId: users.openId, role: users.role, name: users.name, email: users.email }).from(users).where(eq(users.openId, input.openId)).limit(1);
        if (!login) throw new TRPCError({ code: "NOT_FOUND", message: "That login was not found." });
        await assertLoginCanBeLinked(login, "", db, { allowOwner: ctx.user?.role === "owner" });
        linkedLogin = { email: login.email ?? null };
      }
      // Management records get a synthetic staff code — they have no dialer CRDTS.
      const { allocateManagementCode } = await import("./db");
      const code = await allocateManagementCode(); // Batch 7: MGMT-1, MGMT-2, … (was timestamp digits)
      await db.insert(workforceAgents).values({
        traineeCode: code,
        candidateId: 0, // management records have no candidate; the column is NOT NULL
        fullName: input.fullName,
        alias: input.alias ?? input.fullName,
        email: input.email ?? null,
        phone: input.phone ?? null,
        jobTitle: input.jobTitle ?? null,
        employeeType: input.employeeType,
        joinDate: input.joinDate ?? null,
        agentStatus: "active",
        ...(input.openId ? { openId: input.openId } : {}),
      } as never);
      if (input.openId) {
        await auditEntry(ctx.user, "link_login", "agent", code, JSON.stringify({ employee: input.fullName, loginEmail: linkedLogin?.email ?? null, createdWithRecord: true }));
      }
      return { ok: true, traineeCode: code } as const;
    }),

  /** Link a Hub login to an employee record. Since Batch 36 the link decides whose profile AND payslip that login
   *  sees, so (Batch 37, Settings audit S01) it is checked, confirmed and audited:
   *  HR / owner / system admin only · the employee and the login must exist · one login ↔ one employee ·
   *  an employee who already has a login must be unlinked first · an owner login only by an owner. */
  linkLogin: roleProcedure("hr")
    .input(z.object({ traineeCode: z.string().min(1), openId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb, assertLoginCanBeLinked } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { workforceAgents, users } = await import("../drizzle/schema");
      await db.transaction(async (tx) => {
        const [emp] = await tx.select({ id: workforceAgents.id, fullName: workforceAgents.fullName, openId: workforceAgents.openId })
          .from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).for("update").limit(1);
        if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "Employee record not found." });
        const [login] = await tx.select({ openId: users.openId, role: users.role, name: users.name, email: users.email })
          .from(users).where(eq(users.openId, input.openId)).for("update").limit(1);
        if (!login) throw new TRPCError({ code: "NOT_FOUND", message: "That login was not found." });
        if (emp.openId && emp.openId !== input.openId) {
          throw new TRPCError({ code: "CONFLICT", message: `${emp.fullName || input.traineeCode} already has a login linked. Unlink it first.` });
        }
        await assertLoginCanBeLinked(login, input.traineeCode, tx as never, { allowOwner: ctx.user?.role === "owner" });
        await tx.update(workforceAgents).set({ openId: input.openId }).where(eq(workforceAgents.id, emp.id));
        await auditEntry(ctx.user, "link_login", "agent", input.traineeCode, JSON.stringify({ employee: emp.fullName ?? null, loginEmail: login.email ?? null, loginName: login.name ?? null }));
      });
      return { ok: true } as const;
    }),

  /** Remove the link between an employee record and its Hub login (Batch 37). The login keeps its role. */
  unlinkLogin: roleProcedure("hr")
    .input(z.object({ traineeCode: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { workforceAgents, users } = await import("../drizzle/schema");
      const [emp] = await db.select({ id: workforceAgents.id, fullName: workforceAgents.fullName, openId: workforceAgents.openId })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1);
      if (!emp) throw new TRPCError({ code: "NOT_FOUND", message: "Employee record not found." });
      if (!emp.openId) return { ok: true, changed: false } as const;
      const [login] = await db.select({ role: users.role, email: users.email }).from(users).where(eq(users.openId, emp.openId)).limit(1);
      if (login?.role === "owner" && ctx.user?.role !== "owner") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only an owner can unlink an owner login." });
      }
      await db.update(workforceAgents).set({ openId: null }).where(eq(workforceAgents.id, emp.id));
      await auditEntry(ctx.user, "unlink_login", "agent", input.traineeCode, JSON.stringify({ employee: emp.fullName ?? null, loginEmail: login?.email ?? null }));
      return { ok: true, changed: true } as const;
    }),

  /** Batch 45: the logged-in person's OWN history (warnings, coaching, adherence, quality). */
  myHistory: staffProcedure.query(({ ctx }) => ownHistoryForLogin(ctx.user?.openId)),

  /** The logged-in person's OWN employee record (null if their login isn't linked). */
  myProfile: staffProcedure.query(async ({ ctx }) => {
    const openId = ctx.user?.openId;
    if (!openId) return null;
    const { getDb } = await import("./db");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return null;
    const { workforceAgents, users } = await import("../drizzle/schema");
    // 1. Try workforce_agents (agents, TLs, managers with employee records)
    const [agentRow] = await db.select().from(workforceAgents).where(eq(workforceAgents.openId, openId));
    if (agentRow) return { ...agentRow, _source: "workforce" as const };
    // 2. Fall back to users table (admins/owners who have no workforce record)
    const [userRow] = await db.select().from(users).where(eq(users.openId, openId));
    if (userRow) return {
      fullName: userRow.name ?? null,
      alias: null,
      email: userRow.email ?? null,
      phone: (userRow as Record<string,unknown>).phone as string ?? null,
      role: userRow.role,
      employeeType: userRow.role,
      _source: "admin" as const,
    };
    return null;
  }),

  /**
   * Batch 67 (owner request 11 Dec 2026): management set their own payment preference, as agents do in the portal.
   * It is the same store finance already reads (Payment Preferences), keyed by the employee record linked to the
   * login. Where someone is paid never changes without a trace: every change is logged with what it was before.
   */
  myPaymentMethods: staffProcedure.query(async ({ ctx }) => {
    const me = await ownEmployeeRecord(ctx.user, false);
    if (!me) return { linked: false, methods: [] as Awaited<ReturnType<typeof getPaymentMethodsByCode>> };
    return { linked: true, methods: await getPaymentMethodsByCode(me.traineeCode) };
  }),
  saveMyPaymentMethod: staffProcedure
    .input(z.object({
      id: z.number().int().positive().optional(),
      type: z.enum(["wallet", "bank"]),
      walletProvider: z.enum(["vodafone_cash", "orange_cash"]).optional(),
      walletPhone: z.string().trim().max(20).optional(),
      walletName: z.string().trim().max(255).optional(),
      bankName: z.string().trim().max(255).optional(),
      bankAccountOrPhone: z.string().trim().max(100).optional(),
      bankFullName: z.string().trim().max(255).optional(),
      isPreferred: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const me = (await ownEmployeeRecord(ctx.user, true))!;
      if (input.type === "wallet" && (!input.walletProvider || !input.walletPhone || !input.walletName)) throw new TRPCError({ code: "BAD_REQUEST", message: "For a wallet, choose the provider and enter the wallet number and the name on it." });
      if (input.type === "bank" && (!input.bankName || !input.bankAccountOrPhone || !input.bankFullName)) throw new TRPCError({ code: "BAD_REQUEST", message: "For a bank, enter the bank name, the account number and the account holder's full name." });
      const existing = await getPaymentMethodsByCode(me.traineeCode);
      const before = input.id ? existing.find(m => m.id === input.id) ?? null : null;
      if (input.id && !before) throw new TRPCError({ code: "NOT_FOUND", message: "That payment method is not yours." });
      // Only the fields of the chosen kind are sent; upsertPaymentMethod clears the other kind's columns (Batch 69).
      const clean = input.type === "wallet"
        ? { type: "wallet" as const, walletProvider: input.walletProvider, walletPhone: input.walletPhone, walletName: input.walletName, bankName: undefined, bankAccountOrPhone: undefined, bankFullName: undefined }
        : { type: "bank" as const, bankName: input.bankName, bankAccountOrPhone: input.bankAccountOrPhone, bankFullName: input.bankFullName, walletProvider: undefined, walletPhone: undefined, walletName: undefined };
      const first = existing.length === 0;
      await upsertPaymentMethod({ ...clean, id: input.id, traineeCode: me.traineeCode, isPreferred: input.id ? before!.isPreferred : first });
      if (input.isPreferred && input.id) await setPaymentMethodPreferred(input.id, me.traineeCode);
      await auditEntry(ctx.user, input.id ? "own_payment_method_update" : "own_payment_method_add", "employee", me.traineeCode, undefined, { before, after: { ...clean, id: input.id ?? null } });
      // A first method becomes the preferred one; otherwise say plainly that the preferred one did not change.
      const warnings = first || input.id ? [] : ["Saved. Your preferred method did not change — press “Make preferred” on this one if you want to be paid there."];
      return { ok: true, warnings };
    }),
  setMyPreferredPaymentMethod: staffProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const me = (await ownEmployeeRecord(ctx.user, true))!;
    const existing = await getPaymentMethodsByCode(me.traineeCode);
    if (!existing.some(m => m.id === input.id)) throw new TRPCError({ code: "NOT_FOUND", message: "That payment method is not yours." });
    await setPaymentMethodPreferred(input.id, me.traineeCode);
    await auditEntry(ctx.user, "own_payment_method_set_preferred", "employee", me.traineeCode, JSON.stringify({ id: input.id, was: existing.find(m => m.isPreferred)?.id ?? null }));
    return { ok: true };
  }),
  deleteMyPaymentMethod: staffProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const me = (await ownEmployeeRecord(ctx.user, true))!;
    const existing = await getPaymentMethodsByCode(me.traineeCode);
    const before = existing.find(m => m.id === input.id);
    if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "That payment method is not yours." });
    const out = await deletePaymentMethod(input.id);
    await auditEntry(ctx.user, "own_payment_method_delete", "employee", me.traineeCode, JSON.stringify({ wasPreferred: out.wasPreferred, left: out.left, switchedPreferred: out.switched }), { before });
    // Batch 75 (R9): the old text said "choose another" while the Hub had already made another one preferred.
    const warnings = out.left === 0 || existing.length <= 1 ? ["You now have no payment method on record. Add one so your salary can be paid."]
      : out.switched ? [`That was your preferred method. Your salary is now set to go to ${out.nowPreferred} — the Hub picked it because it is the one you have left${out.left > 1 ? " that was added first" : ""}. Check that it is right, or choose another one as preferred.`] : [];
    return { ok: true, warnings };
  }),

  /** Edit your OWN profile — personal details only. Can't touch salary/status/role. */
  updateMyProfile: staffProcedure
    .input(z.object({
      phone: z.string().max(50).optional(),
      address: z.string().max(500).optional(),
      emergencyContactName: z.string().max(255).optional(),
      emergencyContactPhone: z.string().max(64).optional(),
      emergencyContactRelation: z.string().max(100).optional(),
      dateOfBirth: z.string().optional(),
      city: z.string().max(100).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const openId = ctx.user?.openId;
      if (!openId) throw new TRPCError({ code: "FORBIDDEN", message: NOT_LINKED_PROFILE_MSG });
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { workforceAgents } = await import("../drizzle/schema");
      // Batch 65 (owner report 7 Dec 2026: "it doesn't save"): a login with NO employee record linked to it was
      // told "Profile updated" while nothing was written — the UPDATE simply matched no row. It is now refused
      // with the reason, and a login linked to several records is refused instead of overwriting all of them.
      const mine = (await db.select({ id: workforceAgents.id, openId: workforceAgents.openId }).from(workforceAgents).where(eq(workforceAgents.openId, openId))).filter(r => r.openId === openId);
      if (mine.length === 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: NOT_LINKED_PROFILE_MSG });
      if (mine.length > 1) throw new TRPCError({ code: "CONFLICT", message: "Your login is linked to more than one employee record, so your details cannot be saved. Ask HR to fix the link (Settings → Management)." });
      const clean = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v).trim() || null]));
      if (clean.dateOfBirth && !isRealDay(String(clean.dateOfBirth))) throw new TRPCError({ code: "BAD_REQUEST", message: "That date of birth is not a real date." });
      if (Object.keys(clean).length === 0) return { ok: true } as const;
      const result = await db.update(workforceAgents).set(clean).where(eq(workforceAgents.id, mine[0]!.id));
      const matched = Number((Array.isArray(result) ? (result[0] as { affectedRows?: number } | undefined)?.affectedRows : (result as { affectedRows?: number }).affectedRows) ?? 0);
      // affectedRows counts MATCHED rows on this connection; 0 means the record disappeared between the two steps.
      if (matched < 1) throw new TRPCError({ code: "CONFLICT", message: "Your details were not saved — your employee record changed a moment ago. Refresh the page and try again." });
      await auditEntry(ctx.user, "own_profile_updated", "employee", String(mine[0]!.id), JSON.stringify({ fields: Object.keys(clean) }));
      return { ok: true } as const;
    }),
});

const violationsRouter = router({
  bulkInsert: roleProcedure("hr", "manager", "ops_manager")
    .input(z.array(z.object({
      agentCode: z.string(),
      crdts: z.string().optional(),
      date: z.string(),
      type: z.string(),
      category: z.enum(["attendance", "quality"]),
      hours: z.number().optional(),
      deduction: z.number().optional(),
      description: z.string().optional(),
      month: z.string().optional(),
    })).max(500))
    .mutation(async ({ input, ctx }) => {
      const uploadedBy = ctx.user?.name ?? "admin";
      const uploadedAt = Date.now();
      await bulkInsertViolations(input.map(r => ({ ...r, uploadedBy, uploadedAt })));
      return { success: true };
    }),

  list: staffProcedure
    .input(z.object({
      agentCode: z.string().optional(),
      crdts: z.string().optional(),
      month: z.string().optional(),
      category: z.enum(["attendance", "quality"]).optional(),
    }))
    .query(({ input }) => listViolations(input)),

  // Agent: own violations only — identity comes from the session, never from input.
  myViolations: agentProcedure
    .input(z.object({ month: z.string().optional() }).optional())
    .query(({ input, ctx }) => listViolations({ agentCode: ctx.agent.traineeCode, month: input?.month })),
});

// ─── Performance v2 Router ────────────────────────────────────────────────────
const performanceV2Router = router({
  bulkUpsert: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({
      month: z.string(),
      rows: z.array(z.object({
        crdts: z.string(),
        alias: z.string().optional(),
        agentCode: z.string().optional(),
        loginHours: z.number().optional(),
        revenue: z.number().optional(),
        cost: z.number().optional(),
        profit: z.number().optional(),
        revPerHour: z.number().optional(),
      })).max(500),
    }))
    .mutation(async ({ input, ctx }) => {
      const uploadedBy = ctx.user?.name ?? "admin";
      const uploadedAt = Date.now();
      await bulkUpsertPerformance(input.rows.map(r => ({ ...r, month: input.month, uploadedBy, uploadedAt })));
      return { success: true };
    }),

  getByMonth: staffProcedure
    .input(z.object({ month: z.string() }))
    .query(({ input }) => getPerformanceByMonth(input.month)),

  getMonths: staffProcedure
    .query(() => getPerformanceMonths()),
});

// ─── Adherence Router ─────────────────────────────────────────────────────────

// ─── Cycle Tracker Router ────────────────────────────────────────────────────
const cycleTrackerRouter = router({
  // Admin: upload stats Excel rows
  uploadStats: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({
      rows: z.array(z.object({
        crdts: z.string(),
        agentCode: z.string().optional(),
        alias: z.string().optional(),
        date: z.string(),          // YYYY-MM-DD
        loginHours: z.number().default(0),
        totalCalls: z.number().default(0),
        revenue: z.number().default(0),
        cost: z.number().default(0),
        profit: z.number().default(0),
        revPerHr: z.number().default(0),
      })).max(500)
    }))
    .mutation(async ({ input }) => {
      const cycleKey = getCurrentCycleKey();
      const rows = input.rows.map(r => ({ ...r, cycleKey: getCycleKeyForDate(r.date) }));
      await upsertCycleStats(rows);

      // Anomaly detection
      const { getDb } = await import("./db");
      const { workforceAgents } = await import("../drizzle/schema");
      const { cycleStats: cycleStatsTable } = await import("../drizzle/schema");
      const db = await getDb();
      const warnings: Array<{ crdts: string; alias?: string; type: string; message: string }> = [];

      if (db) {
        // Load known CRDTS from workforce
        const agents = await db.select({ crdts: workforceAgents.crdts, alias: workforceAgents.alias }).from(workforceAgents);
        const knownCrdts = new Set(agents.map(a => a.crdts).filter(Boolean) as string[]);
        const crdtsToAlias = new Map(agents.filter(a => a.crdts).map(a => [a.crdts!, a.alias ?? a.crdts!]));

        // Load historical averages for revenue spike detection
        const { avg } = await import("drizzle-orm");
        const allStats = await db.select({ crdts: cycleStatsTable.crdts, revenue: cycleStatsTable.revenue }).from(cycleStatsTable);
        const avgByAgent = new Map<string, number>();
        const grouped = new Map<string, number[]>();
        for (const s of allStats) {
          if (!s.crdts) continue;
          if (!grouped.has(s.crdts)) grouped.set(s.crdts, []);
          const rev = parseFloat(s.revenue ?? "0");
          if (rev > 0) grouped.get(s.crdts)!.push(rev);
        }
        Array.from(grouped.entries()).forEach(([crdts, revs]) => {
          if (revs.length > 0) avgByAgent.set(crdts, revs.reduce((a: number, b: number) => a + b, 0) / revs.length);
        });

        for (const row of rows) {
          const alias = crdtsToAlias.get(row.crdts) ?? row.alias ?? row.crdts;
          // Unknown CRDTS
          if (!knownCrdts.has(row.crdts)) {
            warnings.push({ crdts: row.crdts, alias, type: "unknown_agent", message: `CRDTS "${row.crdts}" not found in workforce roster` });
          }
          // Zero login hours with revenue
          if (row.loginHours === 0 && row.revenue > 0) {
            warnings.push({ crdts: row.crdts, alias, type: "zero_hours_revenue", message: `Revenue $${row.revenue} recorded with 0 login hours` });
          }
          // Revenue spike: > 3x historical average
          const histAvg = avgByAgent.get(row.crdts);
          if (histAvg && row.revenue > histAvg * 3) {
            warnings.push({ crdts: row.crdts, alias, type: "revenue_spike", message: `Revenue $${row.revenue} is ${(row.revenue / histAvg).toFixed(1)}x above historical average ($${histAvg.toFixed(0)})` });
          }
        }
      }

      return { count: rows.length, cycleKey, warnings };
    }),

  // Admin: upload deductions Excel rows
  uploadDeductions: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({
      rows: z.array(z.object({
        crdts: z.string(),
        agentCode: z.string().optional(),
        alias: z.string().optional(),
        date: z.string(),
        violationType: z.string(),
        hours: z.number().default(0),
        deductionAmount: z.number().default(0),
        status: z.enum(["approved", "rejected"]).default("approved"),
      })).max(500)
    }))
    .mutation(async ({ input }) => {
      const cycleKey = getCurrentCycleKey();
      const rows = input.rows.map(r => ({ ...r, cycleKey: getCycleKeyForDate(r.date) }));
      await upsertCycleDeductions(rows);
      return { count: rows.length, cycleKey };
    }),

  // Admin: upload OT Excel rows
  uploadOT: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({
      rows: z.array(z.object({
        crdts: z.string(),
        agentCode: z.string().optional(),
        alias: z.string().optional(),
        date: z.string(),
        otType: z.string(),        // "1.5x" | "2x" | "3x"
        hours: z.number().default(0),
        egpAmount: z.number().default(0),
      })).max(500)
    }))
    .mutation(async ({ input }) => {
      const cycleKey = getCurrentCycleKey();
      const rows = input.rows.map(r => ({ ...r, cycleKey: getCycleKeyForDate(r.date) }));
      await upsertCycleOT(rows);
      return { count: rows.length, cycleKey };
    }),

  // Agent: get their own cycle tracker data
  getMyTracker: agentProcedure
    .query(async ({ ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      // Get CRDTS from workforce profile
      const { workforceAgents } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const dbConn = await getDb();
      if (!dbConn) return null;
      const { eq } = await import("drizzle-orm");
      const agent = await dbConn.select({ crdts: workforceAgents.crdts })
        .from(workforceAgents)
        .where(eq(workforceAgents.traineeCode, traineeCode))
        .limit(1);
      const crdts = agent[0]?.crdts;
      if (!crdts) return null;
      const cycleKey = getCurrentCycleKey();
      const dateRange = getCycleDateRange(cycleKey);
      const data = await getCycleTrackerForAgent(crdts, cycleKey);
      return { ...data, cycleKey, dateRange };
    }),

  // Admin: get current cycle key
  getCurrentCycle: staffProcedure
    .query(async () => {
      const cycleKey = getCurrentCycleKey();
      const dateRange = getCycleDateRange(cycleKey);
      return { cycleKey, dateRange };
    }),

  // Admin: get team performance summary for a cycle
  getTeamStats: staffProcedure
    .input(z.object({ cycleKey: z.union([z.string().regex(/^\d{4}-\d{2}$/), z.literal("")]).optional() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { cycleStats } = await import("../drizzle/schema");
      const { eq, and } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      // Empty or missing cycleKey = all-time (no date filter)
      const { ne } = await import("drizzle-orm");
      const DEMO_CRDTS = "999999";
      const rows = input.cycleKey
        ? await db.select().from(cycleStats).where(and(eq(cycleStats.cycleKey, input.cycleKey), ne(cycleStats.crdts, DEMO_CRDTS)))
        : await db.select().from(cycleStats).where(ne(cycleStats.crdts, DEMO_CRDTS));
      // Pull teamLeader from workforce_agents for TL filter
      const { workforceAgents } = await import("../drizzle/schema");
      const agentRows = await db.select({ crdts: workforceAgents.crdts, teamLeader: workforceAgents.teamLeader, fullName: workforceAgents.fullName, alias: workforceAgents.alias }).from(workforceAgents);
      const tlByCrdts = new Map(agentRows.map(a => [a.crdts, a.teamLeader ?? null]));
      const nameByCrdts = new Map(agentRows.map(a => [a.crdts, { fullName: a.fullName ?? null, alias: a.alias ?? null }]));
      // Aggregate by CRDTS
      const byAgent = new Map<string, {
        crdts: string; agentCode: string | null; alias: string | null; fullName: string | null; teamLeader: string | null;
        totalRevenue: number; totalCalls: number; totalLoginHours: number;
        totalProfit: number; totalRevPerHr: number; days: number;
      }>();
      for (const row of rows) {
        const existing = byAgent.get(row.crdts);
        if (existing) {
          existing.totalRevenue += Number(row.revenue ?? 0);
          existing.totalCalls += Number(row.totalCalls ?? 0);
          existing.totalLoginHours += Number(row.loginHours ?? 0);
          existing.totalProfit += Number(row.profit ?? 0);
          existing.totalRevPerHr += Number(row.revPerHr ?? 0);
          existing.days += 1;
          if (!existing.alias && row.alias) existing.alias = row.alias;
          if (!existing.agentCode && row.agentCode) existing.agentCode = row.agentCode;
        } else {
          byAgent.set(row.crdts, {
            crdts: row.crdts,
            agentCode: row.agentCode ?? null,
            alias: row.alias || nameByCrdts.get(row.crdts)?.alias || null,
            fullName: nameByCrdts.get(row.crdts)?.fullName || null,
            teamLeader: tlByCrdts.get(row.crdts) ?? null,
            totalRevenue: Number(row.revenue ?? 0),
            totalCalls: Number(row.totalCalls ?? 0),
            totalLoginHours: Number(row.loginHours ?? 0),
            totalProfit: Number(row.profit ?? 0),
            totalRevPerHr: Number(row.revPerHr ?? 0),
            days: 1,
          });
        }
      }
      return Array.from(byAgent.values()).map(a => ({
        ...a,
        avgRevPerHr: a.totalLoginHours > 0 ? a.totalRevenue / a.totalLoginHours : 0,
      }));
    }),

  /** Calendar-month view of team stats (26th→25th cycle vs Jan 1st→31st month). */
  getMonthlyTeamStats: staffProcedure
    .input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { cycleStats, workforceAgents } = await import("../drizzle/schema");
      const { sql, ne: neMonth } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const rows = await db.select().from(cycleStats).where(sql`LEFT(${cycleStats.date}, 7) = ${input.month} AND ${cycleStats.crdts} != '999999'`);
      const agentRows = await db.select({ crdts: workforceAgents.crdts, teamLeader: workforceAgents.teamLeader, fullName: workforceAgents.fullName, alias: workforceAgents.alias }).from(workforceAgents);
      const tlByCrdts = new Map(agentRows.map(a => [a.crdts, a.teamLeader ?? null]));
      const nameByCrdts = new Map(agentRows.map(a => [a.crdts, { fullName: a.fullName ?? null, alias: a.alias ?? null }]));
      const byAgent = new Map<string, {
        crdts: string; agentCode: string | null; alias: string | null; fullName: string | null; teamLeader: string | null;
        totalRevenue: number; totalCalls: number; totalLoginHours: number;
        totalProfit: number; totalRevPerHr: number; days: number;
      }>();
      for (const row of rows) {
        const existing = byAgent.get(row.crdts);
        if (existing) {
          existing.totalRevenue += Number(row.revenue ?? 0);
          existing.totalCalls += Number(row.totalCalls ?? 0);
          existing.totalLoginHours += Number(row.loginHours ?? 0);
          existing.totalProfit += Number(row.profit ?? 0);
          existing.totalRevPerHr += Number(row.revPerHr ?? 0);
          existing.days += 1;
          if (!existing.alias && row.alias) existing.alias = row.alias;
          if (!existing.agentCode && row.agentCode) existing.agentCode = row.agentCode;
        } else {
          byAgent.set(row.crdts, {
            crdts: row.crdts, agentCode: row.agentCode ?? null, alias: row.alias || nameByCrdts.get(row.crdts)?.alias || null,
            fullName: nameByCrdts.get(row.crdts)?.fullName || null, teamLeader: tlByCrdts.get(row.crdts) ?? null,
            totalRevenue: Number(row.revenue ?? 0), totalCalls: Number(row.totalCalls ?? 0),
            totalLoginHours: Number(row.loginHours ?? 0), totalProfit: Number(row.profit ?? 0),
            totalRevPerHr: Number(row.revPerHr ?? 0), days: 1,
          });
        }
      }
      return Array.from(byAgent.values()).map(a => ({
        ...a, avgRevPerHr: a.totalLoginHours > 0 ? a.totalRevenue / a.totalLoginHours : 0,
      }));
    }),

  // Agent: get list of all cycle keys that have data for this agent
  getMyTrackerHistory: agentProcedure
    .query(async ({ ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { workforceAgents, cycleStats } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const dbConn = await getDb();
      if (!dbConn) return [];
      const { eq, asc } = await import("drizzle-orm");
      const agent = await dbConn.select({ crdts: workforceAgents.crdts, id: workforceAgents.id })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
      const crdts = agent[0]?.crdts;
      if (!crdts) return [];
      const rows = await dbConn.selectDistinct({ cycleKey: cycleStats.cycleKey })
        .from(cycleStats).where(eq(cycleStats.crdts, crdts)).orderBy(asc(cycleStats.cycleKey));
      return rows.map(r => r.cycleKey).reverse(); // newest first
    }),

  // Agent: get cycle tracker data for a specific cycle (by cookie)
  getMyTrackerByCycle: agentProcedure
    .input(z.object({ cycleKey: z.string().regex(/^\d{4}-\d{2}$/) }))
    .query(async ({ ctx, input }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { workforceAgents } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const dbConn = await getDb();
      if (!dbConn) return null;
      const { eq } = await import("drizzle-orm");
      const agent = await dbConn.select({ crdts: workforceAgents.crdts, id: workforceAgents.id })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
      const crdts = agent[0]?.crdts;
      if (!crdts) return null;
      const dateRange = getCycleDateRange(input.cycleKey);
      const data = await getCycleTrackerForAgent(crdts, input.cycleKey);
      // Manual payroll adjustments (admin-added) for this cycle -> shown to the
      // agent as "Other Bonuses" / "Other Deductions". Same widened-identity
      // matching rule as every other payroll↔adjustment join.
      const { payrollAdjustments } = await import("../drizzle/schema");
      const { expandCrdtsIdentity, adjOwnedBy } = await import("./db");
      const identity = new Set(await expandCrdtsIdentity(crdts));
      const monthAdj = await dbConn.select().from(payrollAdjustments)
        .where(eq(payrollAdjustments.month, input.cycleKey));
      const adjustments = monthAdj.filter(a => adjOwnedBy(a, agent[0]?.id ?? null, identity)); // Batch 6 item 13
      const safeData = {
        stats: Array.isArray(data?.stats) ? data.stats : [],
        todayStats: Array.isArray(data?.todayStats) ? data.todayStats : [],
        deductions: Array.isArray(data?.deductions) ? data.deductions : [],
        ot: Array.isArray(data?.ot) ? data.ot : [],
      };
      return { ...safeData, adjustments, cycleKey: input.cycleKey, dateRange };
    }),

  // Admin: get all cycle history for a specific agent by CRDTS
  getAgentHistory: staffProcedure
    .input(z.object({ crdts: z.string() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { cycleStats, cycleDeductions, cycleOT } = await import("../drizzle/schema");
      const { eq, asc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      // Fetch ALL rows for this agent in 3 queries (not N+1)
      const [allStats, allDeds, allOTs] = await Promise.all([
        db.select().from(cycleStats).where(eq(cycleStats.crdts, input.crdts)).orderBy(asc(cycleStats.date)),
        db.select().from(cycleDeductions).where(eq(cycleDeductions.crdts, input.crdts)),
        db.select().from(cycleOT).where(eq(cycleOT.crdts, input.crdts)),
      ]);
      // Group by cycleKey in memory
      const cycleKeys = Array.from(new Set(allStats.map(r => r.cycleKey))).sort().reverse();
      return cycleKeys.map(cycleKey => {
        const stats = allStats.filter(r => r.cycleKey === cycleKey);
        const deds  = allDeds.filter(r => r.cycleKey === cycleKey);
        const ots   = allOTs.filter(r => r.cycleKey === cycleKey);
        const totalRevenue = stats.reduce((s, r) => s + Number(r.revenue ?? 0), 0);
        const totalCalls = stats.reduce((s, r) => s + Number(r.totalCalls ?? 0), 0);
        const totalLoginHours = stats.reduce((s, r) => s + Number(r.loginHours ?? 0), 0);
        const totalProfit = stats.reduce((s, r) => s + Number(r.profit ?? 0), 0);
        const totalDeductions = deds.reduce((s, r) => s + Number(r.deductionAmount ?? 0), 0);
        // Money/hours totals count APPROVED OT only; pending shows separately, rejected never counts.
        const approvedOts = ots.filter(r => r.status === "approved");
        const totalOTHours = approvedOts.reduce((s, r) => s + Number(r.hours ?? 0), 0);
        const totalOTEgp = approvedOts.reduce((s, r) => s + Number(r.egpAmount ?? 0), 0);
        const pendingOTHours = ots.filter(r => r.status === "pending").reduce((s, r) => s + Number(r.hours ?? 0), 0);
        const revPerHr = totalLoginHours > 0 ? totalRevenue / totalLoginHours : 0;
        const dateRange = getCycleDateRange(cycleKey);
        return { cycleKey, dateRange, totalRevenue, totalCalls, totalLoginHours, totalProfit, totalDeductions, totalOTHours, totalOTEgp, pendingOTHours, revPerHr, days: stats.length };
      });
    }),

  // Admin: delete all stats rows for a specific date (undo a bad upload)
  deleteStatsForDate: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq: eqOp } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { cycleStats, cycleDeductions, cycleOT, coachingSessions } = await import("../drizzle/schema");
      const [statsRes, dedRes, otRes, coachRes] = await Promise.all([
        db.delete(cycleStats).where(eqOp(cycleStats.date, input.date)),
        db.delete(cycleDeductions).where(eqOp(cycleDeductions.date, input.date)),
        db.delete(cycleOT).where(eqOp(cycleOT.date, input.date)),
        db.delete(coachingSessions).where(eqOp(coachingSessions.sessionDate, input.date)),
      ]);
      const total = (
        (affectedRows(statsRes)) +
        (affectedRows(dedRes)) +
        (affectedRows(otRes)) +
        (affectedRows(coachRes))
      );
      return { deleted: total };
    }),
  // Admin: delete all stats for a specific cycle month (e.g. "2026-05")
  deleteStatsForCycle: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({ cycleKey: z.string().regex(/^\d{4}-\d{2}$/) }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq: eqOp } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { cycleStats, cycleDeductions, cycleOT, coachingSessions } = await import("../drizzle/schema");
      const [statsRes, dedRes, otRes, coachRes] = await Promise.all([
        db.delete(cycleStats).where(eqOp(cycleStats.cycleKey, input.cycleKey)),
        db.delete(cycleDeductions).where(eqOp(cycleDeductions.cycleKey, input.cycleKey)),
        db.delete(cycleOT).where(eqOp(cycleOT.cycleKey, input.cycleKey)),
        db.delete(coachingSessions).where(eqOp(coachingSessions.cycleKey, input.cycleKey)),
      ]);
      const total = (
        (affectedRows(statsRes)) +
        (affectedRows(dedRes)) +
        (affectedRows(otRes)) +
        (affectedRows(coachRes))
      );
            return { deleted: total };
    }),
  // ─── Client Logouts ───────────────────────────────────────────────────────
  uploadClientLogouts: staffProcedure
    .input(z.object({
      rows: z.array(z.object({
        crdts: z.string(),
        agentCode: z.string().optional(),
        alias: z.string().optional(),
        date: z.string(), // YYYY-MM-DD
        cycleKey: z.string(),
      })).max(500)
    }))
    .mutation(({ input }) => bulkUpsertClientLogouts(input.rows)),
  getClientLogoutsByCycle: staffProcedure
    .input(z.object({ cycleKey: z.string() }))
    .query(({ input }) => getClientLogoutsByCycle(input.cycleKey)),
  getMyClientLogouts: staffProcedure
    .query(async ({ ctx }) => {
      if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
      const { getDb } = await import('./db');
      const { workforceAgents } = await import('../drizzle/schema');
      const { eq } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      const traineeCode = ctx.user.openId; // agent uses their code
      const agent = await db.select({ crdts: workforceAgents.crdts })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
      const crdts = agent[0]?.crdts;
      if (!crdts) return [];
      return getClientLogoutsByAgent(crdts);
    }),
  // ─── Commission Month ──────────────────────────────────────────────────────
  getCommissionMonth: staffProcedure
    .input(z.object({ crdts: z.string(), month: z.string() }))
    .query(({ input }) => getCommissionMonthData(input.crdts, input.month)),
  getAvailableCommissionMonths: staffProcedure
    .input(z.object({ crdts: z.string() }))
    .query(({ input }) => getAvailableCommissionMonths(input.crdts)),
  getMyCommissionMonths: staffProcedure
    .query(async ({ ctx }) => {
      if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
      const { getDb } = await import('./db');
      const { workforceAgents } = await import('../drizzle/schema');
      const { eq } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      const agent = await db.select({ crdts: workforceAgents.crdts })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, ctx.user.openId)).limit(1);
      const crdts = agent[0]?.crdts;
      if (!crdts) return [];
      return getAvailableCommissionMonths(crdts);
    }),
  getMyCommissionMonth: staffProcedure
    .input(z.object({ month: z.string() }))
    .query(async ({ input, ctx }) => {
      if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
      const { getDb } = await import('./db');
      const { workforceAgents } = await import('../drizzle/schema');
      const { eq } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return null;
      const agent = await db.select({ crdts: workforceAgents.crdts })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, ctx.user.openId)).limit(1);
      const crdts = agent[0]?.crdts;
      if (!crdts) return null;
      return getCommissionMonthData(crdts, input.month);
    }),
  // ─── Performance History ──────────────────────────────────────────────────
  getMyPerformanceHistory: staffProcedure
    .query(async ({ ctx }) => {
      if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
      const { getDb } = await import('./db');
      const { workforceAgents } = await import('../drizzle/schema');
      const { eq } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      const agent = await db.select({ crdts: workforceAgents.crdts })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, ctx.user.openId)).limit(1);
      const crdts = agent[0]?.crdts;
      if (!crdts) return [];
      return getAgentPerformanceHistory(crdts);
    }),
  getAgentPerformanceHistory: staffProcedure
    .input(z.object({ crdts: z.string() }))
    .query(({ input }) => getAgentPerformanceHistory(input.crdts)),
  // ─── Campaign Ranking ─────────────────────────────────────────────────────
  getMyCampaignRanking: staffProcedure
    .input(z.object({ cycleKey: z.string() }))
    .query(async ({ input, ctx }) => {
      if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
      const { getDb } = await import('./db');
      const { workforceAgents } = await import('../drizzle/schema');
      const { eq } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return null;
      const agent = await db.select({ crdts: workforceAgents.crdts })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, ctx.user.openId)).limit(1);
      const crdts = agent[0]?.crdts;
      if (!crdts) return null;
      return getCampaignRanking(crdts, input.cycleKey);
    }),
  // ─── Agent (cookie-based) versions ─────────────────────────────────────────
  getMyClientLogoutsAgent: agentProcedure
    .query(async ({ ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { workforceAgents } = await import('../drizzle/schema');
      const { getDb } = await import('./db');
      const dbConn = await getDb();
      if (!dbConn) return [];
      const { eq } = await import('drizzle-orm');
      const agent = await dbConn.select({ crdts: workforceAgents.crdts })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
      const crdts = agent[0]?.crdts;
      if (!crdts) return [];
      return getClientLogoutsByAgent(crdts);
    }),

  getMyQualityFlagsAgent: agentProcedure
    .query(async ({ ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { workforceAgents } = await import('../drizzle/schema');
      const { getDb } = await import('./db');
      const dbConn = await getDb();
      if (!dbConn) return [];
      const { eq } = await import('drizzle-orm');
      const agent = await dbConn.select({ crdts: workforceAgents.crdts })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
      const crdts = agent[0]?.crdts;
      if (!crdts) return [];
      return getAgentQualityFlagsByAgent(crdts);
    }),
  getMyCommissionMonthsAgent: agentProcedure
    .query(async ({ ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { workforceAgents } = await import('../drizzle/schema');
      const { getDb } = await import('./db');
      const dbConn = await getDb();
      if (!dbConn) return [] as string[];
      const { eq } = await import('drizzle-orm');
      const agent = await dbConn.select({ crdts: workforceAgents.crdts })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
      const crdts = agent[0]?.crdts;
      if (!crdts) return [] as string[];
      return getAvailableCommissionMonths(crdts);
    }),
  getMyCommissionMonthAgent: agentProcedure
    .input(z.object({ month: z.string() }))
    .query(async ({ ctx, input }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { workforceAgents } = await import('../drizzle/schema');
      const { getDb } = await import('./db');
      const dbConn = await getDb();
      if (!dbConn) return null;
      const { eq } = await import('drizzle-orm');
      const agent = await dbConn.select({ crdts: workforceAgents.crdts })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
      const crdts = agent[0]?.crdts;
      if (!crdts) return null;
      return getCommissionMonthData(crdts, input.month);
    }),
  getMyCampaignRankingAgent: agentProcedure
    .input(z.object({ cycleKey: z.string() }))
    .query(async ({ ctx, input }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { workforceAgents } = await import('../drizzle/schema');
      const { getDb } = await import('./db');
      const dbConn = await getDb();
      if (!dbConn) return null;
      const { eq } = await import('drizzle-orm');
      const agent = await dbConn.select({ crdts: workforceAgents.crdts })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
      const crdts = agent[0]?.crdts;
      if (!crdts) return null;
      return getCampaignRanking(crdts, input.cycleKey);
    }),

  // Admin: per-day stats for a specific agent + cycle (for line charts with logout markers)
  getAgentDailyStats: staffProcedure
    .input(z.object({ crdts: z.string(), cycleKey: z.string().regex(/^\d{4}-\d{2}$/), viewMode: z.enum(["cycle", "month"]).default("cycle") }))
    .query(async ({ input }) => {
      const { getDb } = await import('./db');
      const { cycleStats, clientLogouts } = await import('../drizzle/schema');
      const { eq, and, sql } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return { daily: [], logoutDates: [] };
      const dateFilter = input.viewMode === "month"
        ? and(eq(cycleStats.crdts, input.crdts), sql`LEFT(${cycleStats.date}, 7) = ${input.cycleKey}`)
        : and(eq(cycleStats.crdts, input.crdts), eq(cycleStats.cycleKey, input.cycleKey));
      const daily = await db.select({
        date: cycleStats.date, loginHours: cycleStats.loginHours,
        revenue: cycleStats.revenue, totalCalls: cycleStats.totalCalls, profit: cycleStats.profit,
      }).from(cycleStats).where(dateFilter).orderBy(cycleStats.date);
      const logoutFilter = input.viewMode === "month"
        ? and(eq(clientLogouts.crdts, input.crdts), sql`LEFT(${clientLogouts.date}, 7) = ${input.cycleKey}`)
        : and(eq(clientLogouts.crdts, input.crdts), eq(clientLogouts.cycleKey, input.cycleKey));
      const logouts = await db.select({ date: clientLogouts.date }).from(clientLogouts).where(logoutFilter);
      return {
        daily: daily.map(r => ({
          date: r.date, loginHours: Number(r.loginHours ?? 0),
          revenue: Number(r.revenue ?? 0), totalCalls: Number(r.totalCalls ?? 0), profit: Number(r.profit ?? 0),
        })),
        logoutDates: logouts.map(l => l.date),
      };
    }),

  // Agent: full performance history per cycle (uses JWT cookie)
  getMyPerformanceHistoryAgent: agentProcedure
    .query(async ({ ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { workforceAgents } = await import('../drizzle/schema');
      const { getDb } = await import('./db');
      const { eq } = await import('drizzle-orm');
      const dbConn = await getDb();
      if (!dbConn) return [];
      const agentRow = await dbConn.select({ crdts: workforceAgents.crdts })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
      const crdts = agentRow[0]?.crdts;
      if (!crdts) return [];
      return getAgentPerformanceHistory(crdts);
    }),

  // Agent: per-day stats for own data (uses JWT cookie)
  getMyDailyStats: agentProcedure
    .input(z.object({ cycleKey: z.string().regex(/^\d{4}-\d{2}$/), viewMode: z.enum(["cycle","month"]).default("cycle") }))
    .query(async ({ ctx, input }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { workforceAgents } = await import('../drizzle/schema');
      const { getDb } = await import('./db');
      const { eq, and, sql } = await import('drizzle-orm');
      const dbConn = await getDb();
      if (!dbConn) return { daily: [], logoutDates: [] };
      const agentRow = await dbConn.select({ crdts: workforceAgents.crdts })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
      const crdts = agentRow[0]?.crdts;
      if (!crdts) return { daily: [], logoutDates: [] };
      const { cycleStats, clientLogouts } = await import('../drizzle/schema');
      const dateFilter = input.viewMode === "month"
        ? and(eq(cycleStats.crdts, crdts), sql`LEFT(${cycleStats.date},7) = ${input.cycleKey}`)
        : and(eq(cycleStats.crdts, crdts), eq(cycleStats.cycleKey, input.cycleKey));
      const daily = await dbConn.select({
        date: cycleStats.date,
        loginHours: cycleStats.loginHours,
        revenue: cycleStats.revenue,
        totalCalls: cycleStats.totalCalls,
        profit: cycleStats.profit,
      }).from(cycleStats).where(dateFilter).orderBy(cycleStats.date);
      const logoutFilter = input.viewMode === "month"
        ? and(eq(clientLogouts.crdts, crdts), sql`LEFT(${clientLogouts.date},7) = ${input.cycleKey}`)
        : and(eq(clientLogouts.crdts, crdts), eq(clientLogouts.cycleKey, input.cycleKey));
      const logouts = await dbConn.select({ date: clientLogouts.date })
        .from(clientLogouts).where(logoutFilter);
      return {
        daily: daily.map(r => ({
          date: r.date,
          loginHours: Number(r.loginHours ?? 0),
          revenue: Number(r.revenue ?? 0),
          totalCalls: Number(r.totalCalls ?? 0),
          profit: Number(r.profit ?? 0),
        })),
        logoutDates: logouts.map(l => l.date),
      };
    }),
});
// ─── Coaching Router ────────────────────────────────────────────────────────
const coachingRouter = router({
  // Upload coaching sessions from sheet
  upload: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({
      cycleKey: z.string().regex(/^\d{4}-\d{2}$/),
      sessions: z.array(z.object({
        crdts: z.string(),
        agentCode: z.string().optional(),
        alias: z.string().optional(),
        sessionDate: z.string(),
        coachingHours: z.number().default(0),
        bonusAmount: z.number().default(0),
        sessionType: z.string().optional(),
        notes: z.string().optional(),
      })).max(500)
    }))
    .mutation(async ({ input }) => {
      const { getDb, resolveCrdtsForWrite } = await import("./db");
      const { cycleKeyFor } = await import("./_core/time");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { coachingSessions } = await import("../drizzle/schema");
      const { inArray } = await import("drizzle-orm");
      const now = Date.now();
      const rows = [] as Array<Record<string, unknown> & { crdts: string; sessionDate: string; cycleKey: string }>;
      for (const sIn of input.sessions) {
        // The pay cycle comes from the SESSION DATE (26th→25th rule), not the picker —
        // a late-cycle session used to land in the wrong month's bonus.
        const derivedCycle = /^\d{4}-\d{2}-\d{2}/.test(sIn.sessionDate) ? cycleKeyFor(sIn.sessionDate) : input.cycleKey;
        rows.push({
          // Batch 73: filed under whoever held the number on the session's own date (a named employee is respected).
          crdts: sIn.agentCode ? await resolveCrdtsForWrite(sIn.crdts, sIn.agentCode) : ((await (await import("./db")).fileRowsByOwner([{ crdts: sIn.crdts }], () => sIn.sessionDate))[0]?.crdts ?? sIn.crdts),
          agentCode: sIn.agentCode ?? null,
          alias: sIn.alias ?? null,
          sessionDate: sIn.sessionDate,
          cycleKey: derivedCycle,
          coachingHours: String(sIn.coachingHours),
          bonusAmount: String(sIn.bonusAmount),
          sessionType: sIn.sessionType ?? null,
          notes: sIn.notes ?? null,
          status: "pending" as const,
          uploadedAt: now,
        });
      }
      // Batch 35 (audit A07): a session is identified by agent + date. Two rows for the same agent and date in ONE
      // file used to be inserted twice (and both could be approved for a bonus). The file is refused instead, with
      // the duplicates listed, so nothing is merged or dropped silently.
      {
        const seen = new Map<string, number>();
        for (const r of rows) { const k = `${r.crdts}|${r.sessionDate}`; seen.set(k, (seen.get(k) ?? 0) + 1); }
        const dups = Array.from(seen.entries()).filter(([, n]) => n > 1);
        if (dups.length) {
          const list = dups.slice(0, 10).map(([k, n]) => { const [c, d] = k.split("|"); return `${c} on ${d} (${n} rows)`; }).join("; ");
          throw new TRPCError({ code: "BAD_REQUEST", message: `The file has more than one session for the same agent and date: ${list}${dups.length > 10 ? "; …" : ""}. Combine them into one row per agent per day (add the hours and the bonus) and upload again. Nothing was saved.` });
        }
      }
      // Re-upload safe: replace PENDING rows for the same (crdts, sessionDate); never
      // touch approved/rejected history, and skip incoming duplicates of approved rows.
      let inserted = 0, replaced = 0, skippedApproved = 0;
      await db.transaction(async (tx) => {
        const keys = rows.map(r => r.crdts);
        const existing = keys.length ? await tx.select({
          id: coachingSessions.id, crdts: coachingSessions.crdts,
          sessionDate: coachingSessions.sessionDate, status: coachingSessions.status,
        }).from(coachingSessions).where(inArray(coachingSessions.crdts, Array.from(new Set(keys)))).for("update") : [];
        const byKey = new Map<string, Array<typeof existing[number]>>();
        for (const e of existing) {
          const k = `${e.crdts}|${e.sessionDate}`;
          if (!byKey.has(k)) byKey.set(k, []);
          byKey.get(k)!.push(e);
        }
        for (const r of rows) {
          const hits = byKey.get(`${r.crdts}|${r.sessionDate}`) ?? [];
          if (hits.some(h => h.status === "approved")) { skippedApproved++; continue; }
          const pendingIds = hits.filter(h => h.status === "pending").map(h => h.id);
          if (pendingIds.length) {
            await tx.delete(coachingSessions).where(inArray(coachingSessions.id, pendingIds));
            replaced++;
          } else {
            inserted++;
          }
          await tx.insert(coachingSessions).values(r as typeof coachingSessions.$inferInsert);
        }
      });
      return { inserted, replaced, skippedApproved };
    }),

  // List coaching sessions for a cycle
  listByCycle: staffProcedure
    .input(z.object({ cycleKey: z.string().regex(/^\d{4}-\d{2}$/), viewMode: z.enum(["cycle","month"]).default("cycle") }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq: eqOp, sql } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const { coachingSessions } = await import("../drizzle/schema");
      const filter = input.viewMode === "month"
        ? sql`LEFT(${coachingSessions.sessionDate}, 7) = ${input.cycleKey}`
        : eqOp(coachingSessions.cycleKey, input.cycleKey);
      return db.select().from(coachingSessions).where(filter);
    }),

  // List coaching sessions for a specific agent (by CRDTS)
  listByCrdts: staffProcedure
    .input(z.object({ crdts: z.string(), agentCode: z.string().optional() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq: eqOp, desc, or: orOp } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const { coachingSessions } = await import("../drizzle/schema");
      // Search by CRDTS first, also try agentCode as fallback for uploads with CRDTS mismatch
      const conditions = input.agentCode
        ? orOp(eqOp(coachingSessions.crdts, input.crdts), eqOp(coachingSessions.agentCode, input.agentCode))
        : eqOp(coachingSessions.crdts, input.crdts);
      return db.select().from(coachingSessions)
        .where(conditions)
        .orderBy(desc(coachingSessions.sessionDate));
    }),

  // Approve / reject a session (pays a bonus → money roles only)
  updateStatus: roleProcedure("finance", "hr", "manager")
    .input(z.object({ id: z.number(), status: z.enum(["pending", "approved", "rejected"]) }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq: eqOp } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { coachingSessions } = await import("../drizzle/schema");
      await db.update(coachingSessions).set({ status: input.status }).where(eqOp(coachingSessions.id, input.id));
      return { ok: true };
    }),

  // Delete all sessions for a cycle (undo upload)
  deleteForCycle: roleProcedure("finance", "hr", "manager")
    .input(z.object({ cycleKey: z.string().regex(/^\d{4}-\d{2}$/) }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq: eqOp } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { coachingSessions } = await import("../drizzle/schema");
      const result = await db.delete(coachingSessions).where(eqOp(coachingSessions.cycleKey, input.cycleKey));
      return { deleted: affectedRows(result) };
    }),

  // Get coaching bonus total for an agent in a cycle (for payslip)
  getBonusForAgent: staffProcedure
    .input(z.object({ crdts: z.string(), cycleKey: z.string() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { and, eq: eqOp } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return { total: 0, sessions: [] };
      const { coachingSessions } = await import("../drizzle/schema");
      const sessions = await db.select().from(coachingSessions)
        .where(and(
          eqOp(coachingSessions.crdts, input.crdts),
          eqOp(coachingSessions.cycleKey, input.cycleKey),
          eqOp(coachingSessions.status, "approved")
        ));
      const total = sessions.reduce((sum, s) => sum + parseFloat(String(s.bonusAmount ?? 0)), 0);
      return { total, sessions };
    }),

  // Agent: get my coaching sessions
  getMyCoachingSessions: agentProcedure
    .input(z.object({ cycleKey: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      try {
        const p = { candidateId: ctx.agent.candidateId };
        const { getDb } = await import("./db");
        const { and, eq: eqOp } = await import("drizzle-orm");
        const db = await getDb();
        if (!db) return [];
        const { coachingSessions, workforceAgents } = await import("../drizzle/schema");
        const wf = await db.select({ crdts: workforceAgents.crdts })
          .from(workforceAgents)
          .where(eqOp(workforceAgents.candidateId, p.candidateId))
          .limit(1);
        if (!wf.length || !wf[0].crdts) return [];
        const crdts = wf[0].crdts;
        const conditions = [eqOp(coachingSessions.crdts, crdts)];
        if (input.cycleKey) conditions.push(eqOp(coachingSessions.cycleKey, input.cycleKey));
        return db.select().from(coachingSessions).where(and(...conditions));
      } catch { return []; }
    }),
});

// ─── Settings Router ────────────────────────────────────────────────────────
const settingsRouter = router({
  // Team Leaders
  listTeamLeaders: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const { teamLeaders } = await import("../drizzle/schema");
    const db = await getDb();
    if (!db) return [];
    return db.select().from(teamLeaders).orderBy(teamLeaders.name);
  }),
  addTeamLeader: roleProcedure("hr", "manager")
    .input(z.object({ name: z.string().min(1), email: z.string().email().optional(), phone: z.string().optional() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { teamLeaders } = await import("../drizzle/schema");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.insert(teamLeaders).values({ name: input.name, email: input.email, phone: input.phone });
      return { success: true };
    }),
  updateTeamLeader: roleProcedure("hr", "manager")
    .input(z.object({ id: z.number(), name: z.string().min(1).optional(), email: z.string().email().optional(), phone: z.string().optional(), isActive: z.boolean().optional() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { teamLeaders } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { id, ...rest } = input;
      await db.update(teamLeaders).set(rest).where(eq(teamLeaders.id, id));
      return { success: true };
    }),
  deleteTeamLeader: roleProcedure("hr", "manager")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      // Soft delete: agents may still reference this leader by name — deactivate instead.
      const { getDb } = await import("./db");
      const { teamLeaders } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.update(teamLeaders).set({ isActive: false }).where(eq(teamLeaders.id, input.id));
      return { success: true };
    }),
});

// ─── Coaching Cases Router (admin-only, NOT visible to agents) ───────────────
const COACHING_STATUSES = ["pending", "in_progress", "improved", "no_change", "escalated", "terminated"] as const;
type CoachingStatus = typeof COACHING_STATUSES[number];

const coachingCasesRouter = router({
  // Create a new coaching case
  create: staffProcedure
    .input(z.object({
      agentId: z.number(),
      agentCrdts: z.string(),
      agentAlias: z.string().optional(),
      nestingLabel: z.string().optional(),
      assignedBy: z.string().min(1),
      cycleKey: z.string().regex(/^\d{4}-\d{2}$/),
      followUpDate: z.string().optional(),
      coachingReason: z.string().min(1),
      whatHappened: z.string().optional(),
      afterCoaching: z.string().optional(),
      nextSteps: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { coachingCases, coachingCaseStatusLog } = await import("../drizzle/schema");
      const result = await db.insert(coachingCases).values({
        agentId: input.agentId,
        agentCrdts: input.agentCrdts,
        agentAlias: input.agentAlias ?? null,
        nestingLabel: input.nestingLabel ?? null,
        assignedBy: input.assignedBy,
        cycleKey: input.cycleKey,
        followUpDate: input.followUpDate ?? null,
        coachingReason: input.coachingReason,
        whatHappened: input.whatHappened ?? null,
        afterCoaching: input.afterCoaching ?? null,
        nextSteps: input.nextSteps ?? null,
        status: "pending",
      });
      const caseId = (result as { insertId?: number }).insertId ?? 0;
      await db.insert(coachingCaseStatusLog).values({
        caseId,
        fromStatus: null,
        toStatus: "pending",
        note: "Case created",
        changedBy: input.assignedBy,
      });
      return { id: caseId };
    }),

  list: staffProcedure
    .input(z.object({
      cycleKey: z.string().optional(),
      status: z.string().optional(),
      nestingLabel: z.string().optional(),
      agentId: z.number().optional(),
    }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { and, eq: eqOp, desc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const { coachingCases } = await import("../drizzle/schema");
      const conditions = [];
      if (input.cycleKey) conditions.push(eqOp(coachingCases.cycleKey, input.cycleKey));
      if (input.status) conditions.push(eqOp(coachingCases.status, input.status as CoachingStatus));
      if (input.nestingLabel) conditions.push(eqOp(coachingCases.nestingLabel, input.nestingLabel));
      if (input.agentId) conditions.push(eqOp(coachingCases.agentId, input.agentId));
      return db.select().from(coachingCases)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(coachingCases.createdAt));
    }),

  getById: staffProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq: eqOp, desc, and } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "NOT_FOUND", message: "DB unavailable" });
      const { coachingCases, coachingCaseStatusLog, cycleStats, qualityLog } = await import("../drizzle/schema");
      const [caseRow] = await db.select().from(coachingCases).where(eqOp(coachingCases.id, input.id)).limit(1);
      if (!caseRow) throw new TRPCError({ code: "NOT_FOUND", message: "Case not found" });
      const statusLog = await db.select().from(coachingCaseStatusLog)
        .where(eqOp(coachingCaseStatusLog.caseId, input.id))
        .orderBy(desc(coachingCaseStatusLog.createdAt));
      const stats = await db.select().from(cycleStats)
        .where(and(eqOp(cycleStats.crdts, caseRow.agentCrdts), eqOp(cycleStats.cycleKey, caseRow.cycleKey)))
        .orderBy(desc(cycleStats.date)).limit(30);
      const totalRevenue = stats.reduce((s, r) => s + parseFloat(String(r.revenue ?? 0)), 0);
      const totalCalls = stats.reduce((s, r) => s + Number(r.totalCalls ?? 0), 0);
      const totalLoginHours = stats.reduce((s, r) => s + parseFloat(String(r.loginHours ?? 0)), 0);
      const avgRevPerHr = totalLoginHours > 0 ? totalRevenue / totalLoginHours : 0;
      let qualityScore: number | null = null;
      try {
        const qRows = await db.select({ score: qualityLog.score }).from(qualityLog)
          .where(eqOp(qualityLog.crdts, caseRow.agentCrdts))
          .orderBy(desc(qualityLog.createdAt)).limit(1);
        if (qRows.length) qualityScore = parseFloat(String(qRows[0].score ?? 0));
      } catch { /* ignore */ }
      return { ...caseRow, statusLog, performanceSnapshot: { totalRevenue, totalCalls, totalLoginHours, avgRevPerHr, days: stats.length }, qualityScore };
    }),

  update: staffProcedure
    .input(z.object({
      id: z.number(),
      followUpDate: z.string().optional(),
      coachingReason: z.string().optional(),
      whatHappened: z.string().optional(),
      afterCoaching: z.string().optional(),
      nextSteps: z.string().optional(),
      nestingLabel: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq: eqOp } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { coachingCases } = await import("../drizzle/schema");
      const { id, ...fields } = input;
      await db.update(coachingCases).set(fields).where(eqOp(coachingCases.id, id));
      return { ok: true };
    }),

  updateStatus: staffProcedure
    .input(z.object({
      id: z.number(),
      status: z.enum(COACHING_STATUSES),
      note: z.string().optional(),
      changedBy: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq: eqOp } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { coachingCases, coachingCaseStatusLog } = await import("../drizzle/schema");
      const [existing] = await db.select({ status: coachingCases.status }).from(coachingCases).where(eqOp(coachingCases.id, input.id)).limit(1);
      await db.update(coachingCases).set({ status: input.status, statusNote: input.note ?? null }).where(eqOp(coachingCases.id, input.id));
      await db.insert(coachingCaseStatusLog).values({ caseId: input.id, fromStatus: existing?.status ?? null, toStatus: input.status, note: input.note ?? null, changedBy: input.changedBy ?? null });
      return { ok: true };
    }),

  delete: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq: eqOp } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { coachingCases, coachingCaseStatusLog } = await import("../drizzle/schema");
      await db.delete(coachingCaseStatusLog).where(eqOp(coachingCaseStatusLog.caseId, input.id));
      await db.delete(coachingCases).where(eqOp(coachingCases.id, input.id));
      return { ok: true };
    }),
});

// ─── HubSpot Router ──────────────────────────────────────────────────────────
const hubspotRouter = router({
  // Preview contacts from HubSpot — returns new/duplicate/conflict lists
  previewContacts: staffProcedure
    .input(z.object({
      limit: z.number().min(1).max(200).default(100),
      after: z.string().optional(), // pagination cursor
    }))
    .query(async () => {
      const token = ENV.hubspotApiToken;
      if (!token) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "HubSpot token not configured" });

      // Fetch contacts from HubSpot v3 API
      const url = `https://api.hubapi.com/crm/v3/objects/contacts?limit=100&properties=firstname,lastname,email,phone,lifecyclestage,hs_lead_status,createdate,jobtitle`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      });
      if (!res.ok) {
        const err = await res.text();
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: `HubSpot API error: ${err}` });
      }
      const data = await res.json() as { results: Array<{ id: string; properties: Record<string, string> }>; paging?: { next?: { after: string } } };

      // Load existing candidates for dedup check
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { candidates: candidatesTable } = await import("../drizzle/schema");
      const existing = await db.select({
        id: candidatesTable.id,
        email: candidatesTable.email,
        phone: candidatesTable.phone,
        name: candidatesTable.name,
      }).from(candidatesTable);

      const emailSet = new Map(existing.filter(c => c.email).map(c => [c.email!.toLowerCase(), c]));
      const phoneSet = new Map(existing.filter(c => c.phone).map(c => [c.phone!.replace(/\D/g, ""), c]));

      // Stage mapping: HubSpot lifecycle → Tanis pipeline
      const STAGE_MAP: Record<string, string> = {
        subscriber: "applied",
        lead: "applied",
        marketingqualifiedlead: "applied",
        salesqualifiedlead: "whatsapp_sent",
        opportunity: "interview_scheduled",
        customer: "accepted",
        other: "applied",
      };

      const contacts = data.results.map(c => {
        const p = c.properties;
        const name = [p.firstname, p.lastname].filter(Boolean).join(" ") || "Unknown";
        const email = p.email?.toLowerCase() || "";
        const phone = p.phone?.replace(/\D/g, "") || "";
        const stage = STAGE_MAP[p.lifecyclestage?.toLowerCase() ?? ""] ?? "applied";

        let status: "new" | "duplicate" | "conflict" = "new";
        let matchedId: number | undefined;
        if (email && emailSet.has(email)) {
          status = "duplicate";
          matchedId = emailSet.get(email)!.id;
        } else if (phone && phoneSet.has(phone)) {
          status = "duplicate";
          matchedId = phoneSet.get(phone)!.id;
        }

        return {
          hubspotId: c.id,
          name,
          email: p.email || "",
          phone: p.phone || "",
          stage,
          lifecycleStage: p.lifecyclestage || "",
          createdAt: p.createdate || "",
          status,
          matchedId,
        };
      });

      return {
        contacts,
        hasMore: !!data.paging?.next?.after,
        nextCursor: data.paging?.next?.after,
        total: contacts.length,
        newCount: contacts.filter(c => c.status === "new").length,
        duplicateCount: contacts.filter(c => c.status === "duplicate").length,
      };
    }),

  // Import selected HubSpot contacts as candidates
  importContacts: staffProcedure
    .input(z.object({
      contacts: z.array(z.object({
        hubspotId: z.string(),
        name: z.string(),
        email: z.string(),
        phone: z.string(),
        stage: z.string(),
      })).max(500),
    }))
    .mutation(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { candidates: candidatesTable } = await import("../drizzle/schema");
      const now = Date.now();
      let imported = 0;

      // Load existing phones/emails for final dedup guard
      const existing = await db.select({ email: candidatesTable.email, phone: candidatesTable.phone }).from(candidatesTable);
      const existingEmails = new Set(existing.filter(c => c.email).map(c => c.email!.toLowerCase()));
      const existingPhones = new Set(existing.filter(c => c.phone).map(c => c.phone!.replace(/\D/g, "").slice(-9)));

      for (const c of input.contacts) {
        // Normalize phone to Egyptian format (01XXXXXXXXX)
        const rawPhone = c.phone?.replace(/\D/g, "") || "";
        let normalizedPhone: string | null = null;
        if (rawPhone) {
          // Strip country code: +20 or 0020 → 0
          const local = rawPhone.startsWith("20") ? "0" + rawPhone.slice(2) : rawPhone;
          normalizedPhone = local.startsWith("0") ? local : "0" + local;
          // Validate: Egyptian mobile is 11 digits starting with 01
          if (!/^01[0-9]{9}$/.test(normalizedPhone)) normalizedPhone = rawPhone || null;
        }

        // Final dedup guard
        const emailKey = c.email?.toLowerCase() || "";
        const phoneKey = normalizedPhone?.replace(/\D/g, "").slice(-9) || "";
        if ((emailKey && existingEmails.has(emailKey)) || (phoneKey && existingPhones.has(phoneKey))) continue;

        await db.insert(candidatesTable).values({
          name: c.name,
          email: c.email || null,
          phone: normalizedPhone,
          status: (c.stage as any) || "applied",
          positionApplied: "Call Center Agent",
          source: "other" as const,
          appliedAt: now,
          notes: `Imported from HubSpot`,
        });
        if (emailKey) existingEmails.add(emailKey);
        if (phoneKey) existingPhones.add(phoneKey);
        imported++;
      }
      return { imported };
    }),
});

// ─── Integrations Router ──────────────────────────────────────────────────────
const integrationsRouter = router({
  // Get connection status for all integrations
  // Batch 6 item 11: the CALLER's own connection only.
  getStatus: staffProcedure.query(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return { google: false, hubspot: false };
    const { hasOwnToken } = await import("./integrationTokens");
    return {
      google: await hasOwnToken(db, "google", ctx.user.openId),
      hubspot: !!ENV.hubspotApiToken,
    };
  }),

  // Disconnect — ONLY the caller's own token (Batch 6 item 11). The legacy shared token is handled
  // by claimLegacyToken below, never deleted or used implicitly.
  disconnectGoogle: staffProcedure.mutation(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return { ok: false };
    const { deleteOwnToken } = await import("./integrationTokens");
    await deleteOwnToken(db, "google", ctx.user.openId);
    await auditEntry(ctx.user, "integration_disconnect", "integration", "google");
    return { ok: true };
  }),
  disconnectMicrosoft: staffProcedure.mutation(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return { ok: false };
    const { deleteOwnToken } = await import("./integrationTokens");
    await deleteOwnToken(db, "microsoft", ctx.user.openId);
    await auditEntry(ctx.user, "integration_disconnect", "integration", "microsoft");
    return { ok: true };
  }),
  /** Documented legacy migration (owner/admin only): take ownership of the pre-per-user token
   *  (userId NULL) for a provider. Refused if the caller already has their own. See server/integrationTokens.ts. */
  claimLegacyToken: adminProcedure
    .input(z.object({ provider: z.enum(["google", "microsoft"]) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { claimLegacyToken } = await import("./integrationTokens");
      const claimed = await claimLegacyToken(db, input.provider, ctx.user.openId);
      await auditEntry(ctx.user, "integration_claim_legacy_token", "integration", input.provider, JSON.stringify({ claimed }));
      return { claimed };
    }),

  // Debug: inspect raw Google Calendar data
  /** Import candidates from Microsoft/Outlook calendar events */
  importMicrosoftCalendarEvents: staffProcedure
    .input(z.object({
      startDate: z.string(),
      endDate: z.string(),
      keywords: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      // Batch 6 item 11: the caller's own Microsoft token only — no shared/legacy fallback.
      const { getOwnToken, saveRefreshedToken } = await import("./integrationTokens");
      const tokenRow = await getOwnToken(db, "microsoft", ctx.user.openId);
      if (!tokenRow) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Microsoft Calendar not connected. Please connect your Outlook account in the Recruitment page." });

      // Refresh token if expired
      let accessToken = tokenRow.accessToken;
      if (tokenRow.expiresAt && tokenRow.expiresAt < Date.now() + 60000) {
        const refreshRes = await fetch(`https://login.microsoftonline.com/${process.env.MICROSOFT_TENANT_ID ?? "common"}/oauth2/v2.0/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: process.env.MICROSOFT_CLIENT_ID ?? "",
            client_secret: process.env.MICROSOFT_CLIENT_SECRET ?? "",
            refresh_token: tokenRow.refreshToken || "",
            grant_type: "refresh_token",
            scope: "Calendars.Read User.Read offline_access",
          }),
        });
        const refreshData = await refreshRes.json() as { access_token?: string; expires_in?: number };
        if (refreshData.access_token) {
          accessToken = refreshData.access_token;
          await saveRefreshedToken(db, "microsoft", ctx.user.openId, tokenRow.id, refreshData.access_token, refreshData.expires_in);
        }
      }

      // Fetch events from Microsoft Graph API
      const graphUrl = new URL("https://graph.microsoft.com/v1.0/me/calendarView");
      graphUrl.searchParams.set("startDateTime", new Date(input.startDate).toISOString());
      graphUrl.searchParams.set("endDateTime", new Date(input.endDate + "T23:59:59").toISOString());
      graphUrl.searchParams.set("$select", "subject,attendees,body,start,end,organizer");
      graphUrl.searchParams.set("$top", "50");
      const eventsRes = await fetch(graphUrl.toString(), {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const eventsData = await eventsRes.json() as { value?: Array<Record<string,unknown>> };
      const events = eventsData.value ?? [];

      // Extract candidates from attendees — filter by keyword
      const keywords = (input.keywords ?? "interview,tanis,hiring,candidate").toLowerCase().split(",").map(k => k.trim());
      const { candidates: candidatesTable } = await import("../drizzle/schema");
      const { eq: eqC } = await import("drizzle-orm");
      let imported = 0;
      for (const event of events) {
        const subject = String(event.subject ?? "").toLowerCase();
        if (keywords.length > 0 && !keywords.some(k => subject.includes(k))) continue;
        const attendees = (event.attendees as Array<Record<string,unknown>>) ?? [];
        for (const att of attendees) {
          const emailAddress = (att.emailAddress as Record<string,unknown>) ?? {};
          const email = String(emailAddress.address ?? "");
          const name = String(emailAddress.name ?? "");
          if (!email) continue;
          const existing = await db.select({ id: candidatesTable.id }).from(candidatesTable).where(eqC(candidatesTable.email, email)).limit(1);
          if (existing.length === 0) {
            await db.insert(candidatesTable).values({
              name: name || email.split("@")[0],
              email,
              phone: null,
              status: "new_lead",
              source: "microsoft_calendar",
              notes: `Imported from Outlook: ${event.subject}`,
              createdAt: new Date(),
              updatedAt: new Date(),
            } as never);
            imported++;
          }
        }
      }
      return { imported, total: events.length };
    }),

  debugCalendar: staffProcedure.mutation(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const { getOwnToken, saveRefreshedToken } = await import("./integrationTokens");
    const tokenRow = await getOwnToken(db, "google", ctx.user.openId); // Batch 6 item 11
    if (!tokenRow) return { error: "No Google token stored. Please connect in Settings > Integrations.", calendars: [], sampleEvents: [] };
    let accessToken = tokenRow.accessToken;
    // Refresh if needed
    if (tokenRow.expiresAt && tokenRow.expiresAt < Date.now() + 60_000) {
      const { ENV } = await import("./_core/env");
      const refreshRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: ENV.googleClientId, client_secret: ENV.googleClientSecret, refresh_token: tokenRow.refreshToken || "", grant_type: "refresh_token" }),
      });
      const rd = await refreshRes.json() as { access_token?: string; error?: string; expires_in?: number };
      if (rd.access_token) { accessToken = rd.access_token; await saveRefreshedToken(db, "google", ctx.user.openId, tokenRow.id, rd.access_token, rd.expires_in); }
      else return { error: `Token refresh failed: ${rd.error}`, calendars: [], sampleEvents: [] };
    }
    // List calendars
    const listRes = await fetch("https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=50", { headers: { Authorization: `Bearer ${accessToken}` } });
    const listText = await listRes.text();
    if (!listRes.ok) return { error: `calendarList failed (${listRes.status}): ${listText}`, calendars: [], sampleEvents: [] };
    const listData = JSON.parse(listText) as { items: Array<{ id: string; summary: string; accessRole: string }> };
    const calendars = (listData.items || []).map(c => ({ id: c.id, summary: c.summary, accessRole: c.accessRole }));
    // Fetch today's events from each calendar
    const today = new Date();
    const timeMin = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0).toISOString();
    const timeMax = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59).toISOString();
    const sampleEvents: Array<{ calendarId: string; calendarName: string; eventId: string; summary: string; start: string; attendeeCount: number; hasPhone: boolean }> = [];
    for (const cal of calendars) {
      try {
        const evRes = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.id)}/events?timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&maxResults=50&singleEvents=true`, { headers: { Authorization: `Bearer ${accessToken}` } });
        if (!evRes.ok) continue;
        const evData = await evRes.json() as { items: Array<{ id: string; summary?: string; start?: { dateTime?: string }; attendees?: unknown[]; description?: string }> };
        for (const ev of (evData.items || [])) {
          sampleEvents.push({ calendarId: cal.id, calendarName: cal.summary, eventId: ev.id, summary: ev.summary || "(no title)", start: ev.start?.dateTime || "", attendeeCount: (ev.attendees || []).length, hasPhone: !!(ev.description && /[Pp]hone|\d{10,}/.test(ev.description)) });
        }
      } catch { /* skip */ }
    }
    return { error: null, tokenExpiresAt: tokenRow.expiresAt, calendars, sampleEvents, timeMin, timeMax };
  }),

  // Preview Google Calendar events as candidate imports
  previewCalendarEvents: staffProcedure
    .input(z.object({
      dateFrom: z.string().optional(), // ISO date string, e.g. "2026-05-19"
      dateTo: z.string().optional(),   // ISO date string, e.g. "2026-05-21"
    }).optional())
    .mutation(async ({ input, ctx }) => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const { candidates: candidatesTable } = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");

    // Batch 6 item 11: the caller's own Google token only — the shared "first token" fallback is gone.
    const { getOwnToken, saveRefreshedToken } = await import("./integrationTokens");
    const tokenRow = await getOwnToken(db, "google", ctx.user.openId);
    if (!tokenRow) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Google Calendar not connected. Please connect your own Google account in Settings > Integrations." });

    // Refresh token if needed
    let accessToken = tokenRow.accessToken;
    if (tokenRow.expiresAt && tokenRow.expiresAt < Date.now() + 60_000) {
      if (!tokenRow.refreshToken) throw new TRPCError({ code: "UNAUTHORIZED", message: "Google token expired. Please reconnect in Settings > Integrations." });
      const refreshRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: ENV.googleClientId,
          client_secret: ENV.googleClientSecret,
          refresh_token: tokenRow.refreshToken,
          grant_type: "refresh_token",
        }),
      });
      const refreshData = await refreshRes.json() as { access_token?: string; expires_in?: number };
      if (!refreshData.access_token) throw new TRPCError({ code: "UNAUTHORIZED", message: "Failed to refresh Google token. Please reconnect." });
      accessToken = refreshData.access_token;
      // Was: UPDATE … WHERE provider = 'google' — overwrote EVERY user's Google token.
      await saveRefreshedToken(db, "google", ctx.user.openId, tokenRow.id, accessToken, refreshData.expires_in);
    }

    // Fetch calendar events — use provided date range or default to last 90 days + next 30 days
    // F18: real Cairo day bounds (UTC+2 in winter, UTC+3 in summer) instead of a fixed +03:00.
    const { businessDayBounds: _cairoDay } = await import("./_core/time");
    const timeMin = input?.dateFrom
      ? new Date(_cairoDay(input.dateFrom).start).toISOString()
      : new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
    const timeMax = input?.dateTo
      ? new Date(_cairoDay(input.dateTo).end - 1000).toISOString()
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    // Step 1: List all calendars the user has access to
    const calListRes = await fetch("https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=50", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!calListRes.ok) {
      const errText = await calListRes.text();
      let errMsg = `Google Calendar API error (${calListRes.status}): ${errText}`;
      if (calListRes.status === 401) errMsg = "Google token expired or revoked. Please disconnect and reconnect Google Calendar in Settings > Integrations.";
      if (calListRes.status === 403) errMsg = "Google Calendar access denied. Make sure the app has calendar read permission.";
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: errMsg });
    }
    const calListData = await calListRes.json() as { items: Array<{ id: string; summary: string; accessRole: string }> };
    // Use all calendars where user has at least reader access
    const calendarIds = (calListData.items || []).map(c => c.id);
    if (calendarIds.length === 0) calendarIds.push("primary"); // fallback

    // Step 2: Fetch events from all calendars in parallel
    type CalEvent = {
      id: string;
      summary?: string;
      description?: string;
      start?: { dateTime?: string; date?: string };
      end?: { dateTime?: string; date?: string };
      attendees?: Array<{ email: string; displayName?: string; self?: boolean; responseStatus?: string }>;
      hangoutLink?: string;
    };
    const allItems: CalEvent[] = [];
    const seenEventIds = new Set<string>();
    await Promise.all(calendarIds.map(async (calId) => {
      try {
        const calUrl = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events?timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&maxResults=250&singleEvents=true&orderBy=startTime`;
        const calRes = await fetch(calUrl, { headers: { Authorization: `Bearer ${accessToken}` } });
        if (!calRes.ok) return; // skip calendars we can't read
        const calData = await calRes.json() as { items: CalEvent[] };
        for (const ev of (calData.items || [])) {
          if (!seenEventIds.has(ev.id)) {
            seenEventIds.add(ev.id);
            allItems.push(ev);
          }
        }
      } catch { /* skip individual calendar errors */ }
    }));
    const calData = { items: allItems };

    // Load existing candidates for dedup
    const existing = await db.select({ id: candidatesTable.id, email: candidatesTable.email, phone: candidatesTable.phone }).from(candidatesTable);
    const emailSet = new Map(existing.filter(c => c.email).map(c => [c.email!.toLowerCase(), c.id]));
    const phoneSet = new Map(existing.filter(c => c.phone).map(c => [c.phone!.replace(/\D/g, ""), c.id]));

    // Parse events — extract candidate from attendees (non-self) and phone from description
    const events: Array<{
      eventId: string;
      candidateName: string;
      candidateEmail: string;
      candidatePhone: string;
      interviewDate: string;
      meetLink: string;
      status: "new" | "duplicate";
      matchedId?: number;
    }> = [];

    for (const ev of calData.items) {
      // Extract phone from description first (HubSpot-created events may have phone but no attendees)
      let phone = "";
      if (ev.description) {
        // Match "Phone number: 00201026616750" or "Phone: +201026616750" or standalone long numbers
        const phoneMatch = ev.description.match(/[Pp]hone\s*(?:number)?\s*[:\-]?\s*([+\d][\d\s\-]{8,20})/)
          || ev.description.match(/(00\d{11,13}|\+\d{10,14}|0\d{10})/);
        if (phoneMatch) phone = phoneMatch[1].trim();
      }

      // Find candidate from attendees (non-self) — may be absent for HubSpot events
      const candidate = ev.attendees?.find(a => !a.self);

      // Skip events with no useful data: need either a candidate attendee OR a phone in description
      if (!candidate && !phone) continue;

      const email = candidate?.email?.toLowerCase() || "";
      const cleanPhone = phone.replace(/\D/g, "");
      let status: "new" | "duplicate" = "new";
      let matchedId: number | undefined;

      if (email && emailSet.has(email)) { status = "duplicate"; matchedId = emailSet.get(email); }
      else if (cleanPhone && phoneSet.has(cleanPhone)) { status = "duplicate"; matchedId = phoneSet.get(cleanPhone); }

      // Build candidate name: prefer attendee display name, then event title, then email prefix
      const candidateName = candidate?.displayName || ev.summary || email.split("@")[0] || "Unknown";

      events.push({
        eventId: ev.id,
        candidateName,
        candidateEmail: candidate?.email || "",
        candidatePhone: phone,
        interviewDate: ev.start?.dateTime || ev.start?.date || "",
        meetLink: ev.hangoutLink || "",
        status,
        matchedId,
      });
    }

    return {
      events,
      total: events.length,
      newCount: events.filter(e => e.status === "new").length,
      duplicateCount: events.filter(e => e.status === "duplicate").length,
    };
  }),

  // Import selected calendar events as candidates
  importCalendarEvents: staffProcedure
    .input(z.object({
      events: z.array(z.object({
        eventId: z.string(),
        candidateName: z.string(),
        candidateEmail: z.string(),
        candidatePhone: z.string(),
        interviewDate: z.string(),
        meetLink: z.string(),
      })).max(200),
    }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { candidates: candidatesTable } = await import("../drizzle/schema");
      const now = Date.now();
      let imported = 0;

      // Load existing phones/emails for final dedup guard
      const existing = await db.select({ email: candidatesTable.email, phone: candidatesTable.phone }).from(candidatesTable);
      const existingEmails = new Set(existing.filter(c => c.email).map(c => c.email!.toLowerCase()));
      const existingPhones = new Set(existing.filter(c => c.phone).map(c => c.phone!.replace(/\D/g, "").slice(-9)));

      for (const e of input.events) {
        // Normalize phone to Egyptian format (01XXXXXXXXX)
        const rawPhone = e.candidatePhone?.replace(/\D/g, "") || "";
        let normalizedPhone: string | null = null;
        if (rawPhone) {
          const local = rawPhone.startsWith("20") ? "0" + rawPhone.slice(2) : rawPhone;
          normalizedPhone = local.startsWith("0") ? local : "0" + local;
          if (!/^01[0-9]{9}$/.test(normalizedPhone)) normalizedPhone = rawPhone || null;
        }

        // Final dedup guard
        const emailKey = e.candidateEmail?.toLowerCase() || "";
        const phoneKey = normalizedPhone?.replace(/\D/g, "").slice(-9) || "";
        if ((emailKey && existingEmails.has(emailKey)) || (phoneKey && existingPhones.has(phoneKey))) continue;

        const interviewTs = e.interviewDate ? new Date(e.interviewDate).getTime() : null;
        await db.insert(candidatesTable).values({
          name: e.candidateName,
          email: e.candidateEmail || null,
          phone: normalizedPhone,
          status: "interview_scheduled" as const,
          positionApplied: "Call Center Agent",
          source: "other" as const,
          meetLink: e.meetLink || null,
          appliedAt: interviewTs ?? now,
          notes: `Imported from Google Calendar. Interview: ${e.interviewDate}`,
        });
        if (emailKey) existingEmails.add(emailKey);
        if (phoneKey) existingPhones.add(phoneKey);
        imported++;
      }
      return { imported };
    }),
});

// Trainer salaries were removed in Batch 34 (owner decision 23 Nov 2026). The table and its rows are kept.

// ─── Commission Router ────────────────────────────────────────────────────────
// ─── Payroll Adjustments Router ──────────────────────────────────────────────
const adjustmentsRouter = router({
  // Agent: get own adjustments for a pay cycle
  getForAgent: agentProcedure
    .input(z.object({ month: z.string() }))
    .query(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const { payrollAdjustments } = await import("../drizzle/schema");
      const { eq, and } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const agent = await getWorkforceAgentByCode(ctx.agent.traineeCode);
      const crdts = agent?.crdts || ctx.agent.traineeCode;
      // F10: same roster-widened identity rule as the payslip, not exact string equality.
      const { expandCrdtsIdentity, adjMatchesIdentity } = await import("./db");
      const identity = new Set(await expandCrdtsIdentity(crdts));
      void and;
      const monthAdj = await db.select().from(payrollAdjustments).where(eq(payrollAdjustments.month, input.month));
      // Batch 6 item 13: owned rows by workforce id; unowned legacy rows by the widened CRDTS identity.
      return monthAdj.filter(a => a.workforceAgentId != null ? a.workforceAgentId === agent?.id : adjMatchesIdentity(a.crdts, identity));
    }),
  // F02: salary adjustments are money data — MONEY_ROLES only (owner/admin/manager/hr/finance).
  getForMonth: roleProcedure("finance", "hr", "manager")
    .input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }))
    .query(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { payrollAdjustments } = await import("../drizzle/schema");
      const { eq, asc } = await import("drizzle-orm");
      const all = await db.select().from(payrollAdjustments)
        .where(eq(payrollAdjustments.month, input.month))
        .orderBy(asc(payrollAdjustments.createdAt));
      return (await import("./db")).hideManagementPayRows(ctx.user.role, all);
    }),

  add: roleProcedure("finance", "hr", "manager")
    .input(z.object({
      crdts: z.string().min(1),
      month: z.string().regex(/^\d{4}-\d{2}$/),
      type: z.enum(["bonus", "deduction"]),
      label: z.string().min(1).max(255),
      amount: z.number().positive(),
    }))
    .mutation(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { payrollAdjustments } = await import("../drizzle/schema");
      const { resolveCrdtsForWrite } = await import("./db");
      const crdts = await resolveCrdtsForWrite(input.crdts);
      const { resolveWorkforceAgentIdForWrite } = await import("./db");
      // Batch 6 item 13. A04: agents with no dialer number are entered by staff code — resolve that to the owner too.
      const workforceAgentId = await resolveWorkforceAgentIdForWrite(crdts, crdts, undefined, input.month); // Batch 74: owned by whoever held the number in THAT month
      // Batch 31: bonuses and deductions on a management employee are entered by HR or the owner only.
      await (await import("./db")).assertManagementPayAllowed(ctx.user.role, { workforceAgentId, crdts });
      const result = await db.insert(payrollAdjustments).values({
        workforceAgentId,
        crdts,
        month: input.month,
        type: input.type,
        label: input.label,
        amount: String(input.amount),
        createdAt: Date.now(),
        createdBy: (ctx as { user?: { name?: string } }).user?.name ?? "Admin",
      });
      // The owed total changed — a record already marked paid may now owe more.
      const { recomputePaymentStatusByCrdtsMonth } = await import("./db");
      await recomputePaymentStatusByCrdtsMonth(crdts, input.month);
      const newId = (result as unknown as Array<{ insertId?: number }>)[0]?.insertId ?? (result as { insertId?: number }).insertId ?? 0;
      await auditEntry(ctx.user, "adjustment_add", "payroll_adjustment", String(newId), undefined, { after: { crdts, workforceAgentId, month: input.month, type: input.type, label: input.label, amount: input.amount } });
      return { id: newId };
    }),

  update: roleProcedure("finance", "hr", "manager")
    .input(z.object({
      id: z.number(),
      type: z.enum(["bonus", "deduction"]).optional(),
      label: z.string().min(1).max(255).optional(),
      amount: z.number().positive().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { payrollAdjustments } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const updates: Record<string, unknown> = {};
      if (input.type !== undefined) updates.type = input.type;
      if (input.label !== undefined) updates.label = input.label;
      if (input.amount !== undefined) updates.amount = String(input.amount);
      const [row] = await db.select().from(payrollAdjustments).where(eq(payrollAdjustments.id, input.id)).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND" });
      await (await import("./db")).assertManagementPayAllowed(ctx.user.role, { workforceAgentId: row.workforceAgentId, crdts: row.crdts }); // Batch 31
      await db.update(payrollAdjustments).set(updates).where(eq(payrollAdjustments.id, input.id));
      const { recomputePaymentStatusByCrdtsMonth } = await import("./db");
      await recomputePaymentStatusByCrdtsMonth(row.crdts, row.month);
      await auditEntry(ctx.user, "adjustment_update", "payroll_adjustment", String(input.id), undefined, { before: { type: row.type, label: row.label, amount: row.amount }, after: updates });
      return { success: true };
    }),

  delete: roleProcedure("finance", "hr", "manager")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { payrollAdjustments } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const [row] = await db.select().from(payrollAdjustments).where(eq(payrollAdjustments.id, input.id)).limit(1);
      if (row) await (await import("./db")).assertManagementPayAllowed(ctx.user.role, { workforceAgentId: row.workforceAgentId, crdts: row.crdts }); // Batch 31
      await db.delete(payrollAdjustments).where(eq(payrollAdjustments.id, input.id));
      if (row) {
        const { recomputePaymentStatusByCrdtsMonth } = await import("./db");
        await recomputePaymentStatusByCrdtsMonth(row.crdts, row.month);
        await auditEntry(ctx.user, "adjustment_delete", "payroll_adjustment", String(input.id), undefined, { before: row });
      }
      return { success: true };
    }),
});

const commissionRouter = router({
  // Get all commission records for a given payment cycle (YYYY-MM)
  getForMonth: roleProcedure("finance", "hr", "manager")
    .input(z.object({ month: z.string() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { commissions } = await import("../drizzle/schema");
      return db.select().from(commissions).where(eq(commissions.paymentCycle, input.month)).orderBy(commissions.crdts);
    }),

  // Upload commission records from parsed Excel rows
  upload: roleProcedure("finance", "hr", "manager")
    .input(z.object({
      paymentCycle: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Payment cycle must be a real month, written YYYY-MM"), // Batch 75 (R3): 2026-13 is not a month
      rows: z.array(z.object({
        crdts: z.string(),
        alias: z.string().optional(),
        commissionEgp: z.number(),
        performanceMonth: z.string().optional(),
        row: z.number().int().min(1).max(100000).optional(), // Batch 77: its row in the workbook, so a held row can be found again
      })).max(2000),
      // Batch 77 (finding 2): rows the page left out before sending (no usable number, or an amount of zero or less),
      // so the reconciliation is against the workbook, not against what the browser chose to send.
      leftOutByPage: z.object({ rows: z.number().int().min(0).max(100000), egp: z.number() }).optional(),
      uploadedBy: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const { getDb, batchResolveCrdtsForWrite, writeCommissionToPayroll } = await import("./db");
      const { toSubunit } = await import("../shared/money");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      // Validate: warn if performanceMonth is missing or looks wrong
      const warnings: { crdts: string; type: string; message: string }[] = [];
      const hasPerformanceMonth = input.rows.some(r => r.performanceMonth && r.performanceMonth.trim());
      if (!hasPerformanceMonth) {
        warnings.push({ crdts: "—", type: "missing_performance_month", message: "No performance month provided — commission rows will store paymentCycle as reference only. Upload the Manus tab from the commission file to include performance months." });
      }
      const { commissions } = await import("../drizzle/schema");
      const { sql } = await import("drizzle-orm");
      const now = Date.now();
      const uploader = input.uploadedBy || (ctx as { user?: { name?: string } }).user?.name || "admin";

      // Owner decision 18 Nov 2026: commission is REFERENCE DATA. It is never copied into payroll — the
      // amount is typed on the payroll row by hand, and the Payroll page shows an alarm when the two differ.
      const candidateRows = input.rows.filter(r => r.crdts && r.commissionEgp > 0);
      // Batch 73 (owner rule 16 Dec 2026): commission is paid months after it was earned, and by then the client may
      // have given the number to someone else. Each row is filed under whoever held the number in the month it was
      // EARNED (the performance month; the payment cycle only when the file gives no performance month).
      const ownership = await import("./crdtsOwnership");
      const snap = await ownership.loadSnapshot(db);
      const fileOwner = await ownership.makeOwnerResolver(db, undefined, snap);
      /** More than one person has held this number, so only the month it was EARNED can say whose a commission is. */
      const reused = (crdts: string) => { const h = ownership.holdersIn(snap, ownership.bareNumber(String(crdts).trim())); return h.holders.length + h.ghosts.length > 1; };
      const noEarningMonth = new Set<typeof candidateRows[number]>();
      const legacyMap = await batchResolveCrdtsForWrite(candidateRows.map(r => r.crdts));
      const ownerOf = new Map<typeof candidateRows[number], import("./crdtsOwnership").Ownership>();
      const crdtsMap = { get: (raw: string) => legacyMap.get(raw) };
      for (const r of candidateRows) {
        // Batch 77 (findings 1 and 5): ONE reader of the earning month, shared with the repair. It understands what
        // the page really sends — "March 2026" — which Batch 75 refused, holding every row of a reused number.
        const earned = ownership.earningMonthKey(r.performanceMonth);
        const period = earned ?? input.paymentCycle;
        const own = fileOwner(r.crdts, period);
        ownerOf.set(r, own);
        // Batch 75 (R3): commission is paid months after it is earned. On a reused number the PAYMENT month would
        // hand a May commission paid in August to whoever holds the number in August — so without the earning
        // month the row is held for Finance, per row, whatever the rest of the file has.
        if (!earned && reused(r.crdts)) {
          noEarningMonth.add(r);
          warnings.push({ crdts: r.crdts, type: "earning_month_missing", message: `NOT SAVED — Finance must check: the row for CRDTS ${r.crdts}${r.alias ? ` (${r.alias})` : ""} has ${String(r.performanceMonth ?? "").trim() ? `an earning month the Hub cannot read ("${String(r.performanceMonth).trim()}")` : "no earning month"}, and ${r.crdts} has been held by more than one person. The payment month cannot say who earned EGP ${r.commissionEgp}. Put the month it was earned (YYYY-MM) on this row and upload again.` });
        } else if (own.why === "two-people") {
          warnings.push({ crdts: r.crdts, type: "number_changed_hands", message: `NOT SAVED: CRDTS ${r.crdts} changed hands during ${period} — ${own.other?.fullName ?? own.other?.traineeCode ?? "the previous holder"} and ${own.holder?.fullName ?? own.holder?.traineeCode ?? "the present holder"} both worked under it. The file has ONE figure (EGP ${r.commissionEgp}) and the Hub cannot split it, so nothing was saved and no employee sees it. Decide each person's share and type it on each person's payroll row by hand — the Hub keeps no commission record for this period.` });
        } else if (own.why === "nobody" || (own.why === "no-period" && own.workforceAgentId == null && own.holder)) {
          warnings.push({ crdts: r.crdts, type: "nobody_held_number", message: `NOT SAVED: nobody the Hub knows held CRDTS ${r.crdts} in ${period ?? "that period"} (it was between two people then), so EGP ${r.commissionEgp} was not saved. If a join date or a last working day is wrong, correct it and upload again.` });
        } else if (own.why === "previous" && own.holder) {
          warnings.push({ crdts: r.crdts, type: "previous_holder", message: `CRDTS ${r.crdts} for ${period} was earned by ${own.holder.fullName ?? own.holder.traineeCode} (${own.holder.traineeCode}), who held the number then — EGP ${r.commissionEgp} is filed under them, not under the person who holds ${r.crdts} today.` });
        }
      }
      /** What a row is stored under: its owner's label when the Hub knows who held the number then. */
      const storedAs = (row: typeof candidateRows[number]) => {
        const own = ownerOf.get(row);
        return own && (own.why === "previous" || own.why === "current") ? own.crdts : (legacyMap.get(row.crdts) ?? row.crdts);
      };
      /** Ambiguous or nobody's: kept out of the commission ledger altogether (engineering audit S2). */
      const undecided = (row: typeof candidateRows[number]) => { const own = ownerOf.get(row); return noEarningMonth.has(row) || !!own && (own.why === "two-people" || own.why === "nobody" || (own.why === "no-period" && own.workforceAgentId == null && !!own.holder)); };
      // Rows that match no agent (current number or a leaver's archived label) are skipped and listed.
      const { workforceAgents: _cuWa } = await import("../drizzle/schema");
      const { crdtsCandidates: _cuCands } = await import("./db");
      const _cuRoster = await db.select({ crdts: _cuWa.crdts }).from(_cuWa);
      const knownIds = new Set<string>();
      for (const a of _cuRoster) if (a.crdts) for (const id of _cuCands(String(a.crdts))) knownIds.add(id);
      // A row for a month in which NOBODY the Hub knows held the number is not saved under today's holder.
      const isKnown = (row: typeof candidateRows[number]) => knownIds.has(String(row.crdts).trim()) || knownIds.has(crdtsMap.get(row.crdts) ?? "") || knownIds.has(storedAs(row));
      const decided = candidateRows.filter(r => !undecided(r));
      const heldBack = candidateRows.filter(undecided);
      // A row already on file for the same number and cycle that is tied to a DIFFERENT person is never overwritten.
      const onFile = await db.select({ crdts: commissions.crdts, paymentCycle: commissions.paymentCycle, workforceAgentId: commissions.workforceAgentId, commissionEgp: commissions.commissionEgp }).from(commissions).where((await import("drizzle-orm")).eq(commissions.paymentCycle, input.paymentCycle));
      const otherOwner = (row: typeof candidateRows[number]) => {
        const mineId = ownerOf.get(row)?.workforceAgentId ?? null;
        const there = onFile.find(o => o.crdts === storedAs(row) && o.paymentCycle === input.paymentCycle);
        return !!there && there.workforceAgentId != null && mineId != null && there.workforceAgentId !== mineId;
      };
      const conflicting = decided.filter(r => isKnown(r) && otherOwner(r));
      for (const r of conflicting) warnings.push({ crdts: r.crdts, type: "owner_conflict", message: `NOT SAVED: a commission for CRDTS ${r.crdts} in ${input.paymentCycle} is already on file for a different person. EGP ${r.commissionEgp} was not saved and the existing record was not changed — check both by hand.` });
      const accepted = decided.filter(r => isKnown(r) && !otherOwner(r));
      const unmatched = decided.filter(r => !isKnown(r));
      // Batch 77 (finding 2): the ledger holds ONE commission per number and payment cycle. Two rows of the file that
      // land on the same one used to be counted as two saved amounts while the second silently replaced the first.
      // Same amount and month → one is saved, the repeats are counted as repeats. Different → none is saved.
      const rowNo = (r: typeof candidateRows[number]) => (r.row != null ? `Row ${r.row}: ` : "");
      const sameTarget = new Map<string, typeof accepted>();
      for (const r of accepted) sameTarget.set(storedAs(r), [...(sameTarget.get(storedAs(r)) ?? []), r]);
      const repeats: typeof accepted = [], disagreeing: typeof accepted = [];
      for (const [label, group] of Array.from(sameTarget)) {
        if (group.length < 2) continue;
        const first = group[0]!;
        if (group.every(g => Number(g.commissionEgp) === Number(first.commissionEgp) && (ownership.earningMonthKey(g.performanceMonth) ?? "") === (ownership.earningMonthKey(first.performanceMonth) ?? ""))) repeats.push(...group.slice(1));
        else {
          disagreeing.push(...group);
          warnings.push({ crdts: label, type: "duplicate_rows", message: `NOT SAVED — Finance must check: ${group.length} rows of this file are for the same commission (CRDTS ${label}, ${input.paymentCycle})${group.some(g => g.row != null) ? ` — rows ${group.map(g => g.row ?? "?").join(", ")}` : ""} with different amounts or months: EGP ${group.map(g => g.commissionEgp).join(", ")}. The Hub keeps one commission per number and payment cycle, so none of them was saved. Keep the right row (or one row with the total) and upload again.` });
        }
      }
      for (const r of repeats) warnings.push({ crdts: r.crdts, type: "repeated_row", message: `${rowNo(r)}CRDTS ${r.crdts} appears more than once in this file with the same amount (EGP ${r.commissionEgp}). It was saved ONCE, not added twice.` });
      const validRows = accepted.filter(r => !repeats.includes(r) && !disagreeing.includes(r));
      heldBack.push(...disagreeing);
      for (const r of unmatched) {
        warnings.push({ crdts: r.crdts, type: "unmatched_agent", message: `Skipped: no agent holds "${r.crdts}"${r.alias ? ` (${r.alias})` : ""} — EGP ${r.commissionEgp} was NOT saved. Fix the number on the agent's profile or in the file and upload again.` });
      }

      let count = 0;
      let failedToWrite: typeof validRows = [];
      const CHUNK = 100;
      for (let i = 0; i < validRows.length; i += CHUNK) {
        const chunk = validRows.slice(i, i + CHUNK);
        const values = chunk.map(row => ({
          crdts: storedAs(row),
          workforceAgentId: ownerOf.get(row)?.workforceAgentId ?? null,
          alias: row.alias ?? null,
          commissionEgp: String(row.commissionEgp),
          performanceMonth: row.performanceMonth ?? null,
          paymentCycle: input.paymentCycle,
          paymentStatus: "pending" as const,
          uploadedBy: uploader,
          uploadedAt: now,
        }));
        try {
          await db.insert(commissions).values(values).onDuplicateKeyUpdate({
            set: {
              alias: sql`VALUES(alias)`,
              commissionEgp: sql`VALUES(commissionEgp)`,
              performanceMonth: sql`VALUES(performanceMonth)`,
              uploadedBy: sql`VALUES(uploadedBy)`,
              uploadedAt: sql`VALUES(uploadedAt)`,
            },
          });
          count += chunk.length;
        } catch (err) {
          // Batch 74 (engineering audit S8): the database's own error text can carry row data — it goes to the server log.
          const ref = crypto.randomBytes(4).toString("hex").toUpperCase();
          console.error(`[commission upload ${ref}]`, err);
          failedToWrite = failedToWrite.concat(chunk);
          warnings.push({ crdts: chunk.map(r => r.crdts).join(", "), type: "insert_error", message: `NOT SAVED: these rows could not be written (reference ${ref}). Nothing was saved for them — upload again; if it repeats, give the owner this reference.` });
        }
      }
      void writeCommissionToPayroll; void toSubunit; // no longer used here (kept exported for the data-repair script)
      await auditEntry(ctx.user, "commission_upload", "commission", input.paymentCycle, JSON.stringify({ count, skippedUnmatched: unmatched.map(r => r.crdts), warnings: warnings.length, uploadedBy: ctx.user?.name ?? ctx.user?.email }));
      // Batch 75 (R3 / A06): every row of the file is counted exactly once, with its amount, so the file can be
      // reconciled: saved + held + not saved + ignored = rows in the file.
      const egp = (rows: Array<{ commissionEgp: number }>) => Math.round(rows.reduce((n, r) => n + (Number(r.commissionEgp) || 0), 0) * 100) / 100;
      const saved = validRows.filter(r => !failedToWrite.includes(r));
      const rejected = [...unmatched, ...conflicting, ...failedToWrite];
      const ignored = input.rows.filter(r => !candidateRows.includes(r));
      // Batch 77 (finding 2): "saved" is checked against what is actually in the ledger now, not against what was sent.
      // Each saved row is new, replaces an amount that was on file, or leaves the same amount as before.
      const before = new Map(onFile.map(o => [o.crdts, Number(o.commissionEgp)]));
      const isNew = saved.filter(r => !before.has(storedAs(r)));
      const replaced = saved.filter(r => before.has(storedAs(r)) && before.get(storedAs(r)) !== Number(r.commissionEgp));
      const unchanged = saved.filter(r => before.has(storedAs(r)) && before.get(storedAs(r)) === Number(r.commissionEgp));
      let ledgerEgp: number | null = null, ledgerRows: number | null = null;
      try {
        const labels = Array.from(new Set(saved.map(storedAs)));
        const { and: andOp, eq: eqOp, inArray: inArr } = await import("drizzle-orm");
        let there: Array<{ crdts: string; commissionEgp: string | null }> = [];
        for (let i = 0; i < labels.length; i += 200) there = there.concat(await db.select({ crdts: commissions.crdts, commissionEgp: commissions.commissionEgp }).from(commissions).where(andOp(eqOp(commissions.paymentCycle, input.paymentCycle), inArr(commissions.crdts, labels.slice(i, i + 200)))));
        ledgerRows = there.length;
        ledgerEgp = Math.round(there.reduce((n, r) => n + (Number(r.commissionEgp) || 0), 0) * 100) / 100;
      } catch (error) { console.error("[commission upload] read-back", error); }
      const counted = saved.length + repeats.length + heldBack.length + rejected.length + ignored.length === input.rows.length;
      const inLedger = ledgerEgp != null && ledgerRows === saved.length && Math.abs(ledgerEgp - egp(saved)) < 0.005;
      const summary = {
        rows: input.rows.length + (input.leftOutByPage?.rows ?? 0), fileEgp: Math.round((egp(input.rows) + (input.leftOutByPage?.egp ?? 0)) * 100) / 100,
        saved: saved.length, savedEgp: egp(saved),
        savedNew: isNew.length, savedNewEgp: egp(isNew),
        savedReplaced: replaced.length, savedReplacedEgp: egp(replaced), replacedWasEgp: Math.round(replaced.reduce((n, r) => n + (before.get(storedAs(r)) ?? 0), 0) * 100) / 100,
        savedUnchanged: unchanged.length, savedUnchangedEgp: egp(unchanged),
        repeated: repeats.length, repeatedEgp: egp(repeats), // the same row twice in the file: saved once
        held: heldBack.length, heldEgp: egp(heldBack),
        rejected: rejected.length, rejectedEgp: egp(rejected),
        ignored: ignored.length + (input.leftOutByPage?.rows ?? 0), // no number, or an amount of zero or less
        ledgerRows, ledgerEgp, // what the ledger holds for the saved rows, read back after the upload
        balanced: counted && inLedger,
      };
      // Batch 77 (finding 3): rows that were not saved must not vanish when the window is closed. Until there is a
      // review queue, each upload's exceptions are written to the audit log — row, number, amount and reason.
      const exceptions = [
        ...heldBack.map(r => ({ r, status: "held" })), ...rejected.map(r => ({ r, status: "not saved" })),
      ].map(({ r, status }) => ({ row: r.row ?? null, crdts: r.crdts, alias: r.alias ?? null, egp: r.commissionEgp, month: r.performanceMonth ?? null, status, reason: warnings.find(w => w.crdts === r.crdts || w.crdts === storedAs(r))?.type ?? "see warnings" }));
      let exceptionsRecorded = exceptions.length === 0;
      if (exceptions.length) {
        exceptionsRecorded = await (await import("./audit")).writeAudit(ctx.user, "commission_upload_exceptions", "commission", input.paymentCycle, JSON.stringify({ paymentCycle: input.paymentCycle, held: heldBack.length, heldEgp: egp(heldBack), notSaved: rejected.length, notSavedEgp: egp(rejected), rows: exceptions.slice(0, 400) })).then(ok => ok === true, () => false);
      }
      return { count, skipped: unmatched.length + heldBack.length + conflicting.length, warnings, summary, exceptions, exceptionsRecorded };
    }),

  // Update a single commission record amount. Reference data only — payroll is never touched (owner decision 18 Nov 2026).
  updateCommission: roleProcedure("finance", "hr", "manager")
    .input(z.object({
      id: z.number(),
      commissionEgp: z.number().min(0),
    }))
    .mutation(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { commissions } = await import("../drizzle/schema");
      const comm = await db.transaction(async (tx) => {
        const [c] = await tx.select().from(commissions).where(eq(commissions.id, input.id)).for("update").limit(1);
        if (!c) throw new TRPCError({ code: "NOT_FOUND", message: "Commission record not found" });
        await tx.update(commissions).set({ commissionEgp: String(input.commissionEgp) }).where(eq(commissions.id, input.id));
        return c;
      });
      await auditEntry(ctx.user, "commission_update", "commission", String(input.id), JSON.stringify({ crdts: comm.crdts, cycle: comm.paymentCycle }),
        { before: { commissionEgp: comm.commissionEgp }, after: { commissionEgp: String(input.commissionEgp) } });
      return { ok: true, payrollSynced: false };
    }),

  // Change the payment cycle (and performance month) on an existing commission record. Payroll is never touched.
  changeCycle: roleProcedure("finance", "hr", "manager")
    .input(z.object({
      id: z.number(),
      newPaymentCycle: z.string().regex(/^\d{4}-\d{2}$/),
      newPerformanceMonth: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const { eq, and } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { commissions } = await import("../drizzle/schema");
      const old = await db.transaction(async (tx) => {
        const [o] = await tx.select().from(commissions).where(eq(commissions.id, input.id)).for("update").limit(1);
        if (!o) throw new TRPCError({ code: "NOT_FOUND", message: "Commission record not found" });
        const [clash] = await tx.select({ id: commissions.id }).from(commissions)
          .where(and(eq(commissions.crdts, o.crdts), eq(commissions.paymentCycle, input.newPaymentCycle))).limit(1);
        if (clash && clash.id !== o.id) throw new TRPCError({ code: "CONFLICT", message: `${o.crdts} already has a commission record in ${input.newPaymentCycle}. Edit that one instead.` });
        await tx.update(commissions).set({
          paymentCycle: input.newPaymentCycle,
          ...(input.newPerformanceMonth ? { performanceMonth: input.newPerformanceMonth } : {}),
        }).where(eq(commissions.id, input.id));
        return o;
      });
      await auditEntry(ctx.user, "commission_change_cycle", "commission", String(input.id), JSON.stringify({ crdts: old.crdts }),
        { before: { paymentCycle: old.paymentCycle, performanceMonth: old.performanceMonth }, after: { paymentCycle: input.newPaymentCycle, performanceMonth: input.newPerformanceMonth ?? old.performanceMonth } });
      return { ok: true, payrollSynced: false };
    }),

  // BULK move an ENTIRE commission cycle (all records + leaderboard rows) to a different pay cycle. Payroll is never touched.
  reassignCycle: roleProcedure("finance", "hr", "manager")
    .input(z.object({
      fromCycle: z.string().regex(/^\d{4}-\d{2}$/),
      toCycle: z.string().regex(/^\d{4}-\d{2}$/),
      newPerformanceMonth: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const { eq, and, inArray } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      if (input.fromCycle === input.toCycle) throw new TRPCError({ code: "BAD_REQUEST", message: "From and To cycles are the same." });
      const { commissions, commissionLeaderboard } = await import("../drizzle/schema");
      const recs = await db.select().from(commissions).where(eq(commissions.paymentCycle, input.fromCycle));
      if (recs.length) {
        const clash = await db.select({ crdts: commissions.crdts }).from(commissions)
          .where(and(eq(commissions.paymentCycle, input.toCycle), inArray(commissions.crdts, recs.map(r => r.crdts))));
        if (clash.length) throw new TRPCError({ code: "CONFLICT", message: `${clash.length} agent(s) already have commission in ${input.toCycle} (${clash.slice(0, 5).map(c => c.crdts).join(", ")}${clash.length > 5 ? "…" : ""}). Clear or edit those first.` });
      }
      await db.transaction(async (tx) => {
        await tx.update(commissions).set({
          paymentCycle: input.toCycle,
          ...(input.newPerformanceMonth ? { performanceMonth: input.newPerformanceMonth } : {}),
        }).where(eq(commissions.paymentCycle, input.fromCycle));
        await tx.update(commissionLeaderboard).set({ cycleKey: input.toCycle })
          .where(eq(commissionLeaderboard.cycleKey, input.fromCycle));
      });
      await auditEntry(ctx.user, "commission_reassign_cycle", "commission_cycle", input.fromCycle, JSON.stringify({ moved: recs.length }),
        { before: { cycle: input.fromCycle }, after: { cycle: input.toCycle, performanceMonth: input.newPerformanceMonth ?? null } });
      return { ok: true, moved: recs.length, from: input.fromCycle, to: input.toCycle };
    }),

  // Get full leaderboard for a cycle (all campaigns)
  getFullLeaderboard: roleProcedure("finance", "hr", "manager")
    .input(z.object({ cycleKey: z.string() }))
    .query(async ({ input }) => {
      const { getFullLeaderboard } = await import("./db");
      return getFullLeaderboard(input.cycleKey);
    }),

  // Agent-facing: get full leaderboard for a cycle (login required — this is client revenue data)
  getFullLeaderboardAgent: agentOrStaffProcedure
    .input(z.object({ cycleKey: z.string() }))
    .query(async ({ input }) => {
      const { getFullLeaderboard } = await import("./db");
      return getFullLeaderboard(input.cycleKey);
    }),

  // Upload leaderboard rows from Campaign tabs of the commission file
  uploadLeaderboard: roleProcedure("finance", "hr", "manager")
    .input(z.object({
      cycleKey: z.string(),
      rows: z.array(z.object({
        campaignName: z.string(),
        crdts: z.string(),
        alias: z.string().optional(),
        rank: z.number(),
        loginHours: z.number().optional(),
        revenue: z.number().optional(),
        profit: z.number().optional(),
        commissionEgp: z.number().optional(),
        performanceMonth: z.string().optional(),
      })).max(500),
    }))
    .mutation(async ({ input }) => {
      const { upsertCommissionLeaderboard } = await import("./db");
      const count = await upsertCommissionLeaderboard(input.cycleKey, input.rows);
      return { count };
    }),

  // Agent-facing: get upcoming commission for the logged-in agent (by traineeCode)
  getMyUpcomingCommission: agentProcedure
    .query(async ({ ctx }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { commissions } = await import("../drizzle/schema");
      const { eq, or } = await import("drizzle-orm");
      const agent = await getWorkforceAgentByCode(ctx.agent.traineeCode);
      const crdts = agent?.crdts || ctx.agent.traineeCode;
      // Batch 75 (R4): commission is read by the PERSON. A row tied to this person is theirs under any number or
      // label (it no longer disappears when their number changes). A row tied to someone else never is. An old row
      // tied to nobody is matched by the number ONLY while that number has had a single holder — once a number has
      // been reused, an untied row could be anyone's and is shown to no one until the repair ties it.
      const ownership = await import("./crdtsOwnership");
      const myNumbers = Array.from(new Set(String(crdts).split(",").map(x => x.trim()).filter(Boolean).concat(ctx.agent.traineeCode)));
      // Batch 77 (performance): every portal request used to read the whole roster, every separation, the hand-over
      // list and the salary history just to answer "has anyone else ever held my number?". That is now asked for
      // this person's own numbers only, with three narrow reads, and only when an untied row has to be judged.
      const { workforceAgents: wa, crdtsArchive: ca, payrollRecords: pr } = await import("../drizzle/schema");
      const { like: likeOp, and: andHolder, ne: neOp, isNotNull: notNull } = await import("drizzle-orm");
      const singleCache = new Map<string, boolean>();
      const onlyMine = async (num: string): Promise<boolean> => {
        if (!num) return false;
        try {
          const roster = await db.select({ id: wa.id, crdts: wa.crdts }).from(wa).where(likeOp(wa.crdts, `%${num}%`));
          if (roster.some(a => a.id !== agent?.id && String(a.crdts ?? "").split(",").some(e => ownership.bareNumber(e.trim()) === num))) return false;
          const handed = await db.select({ crdts: ca.crdts, previousAgentId: ca.previousAgentId, newAgentId: ca.newAgentId }).from(ca).where(likeOp(ca.crdts, `${num}%`));
          if (handed.some(h => ownership.bareNumber(String(h.crdts)) === num && [h.previousAgentId, h.newAgentId].some(id => id != null && id !== agent?.id))) return false;
          const paid = await db.select({ id: pr.id }).from(pr).where(andHolder(eq(pr.crdts, num), notNull(pr.workforceAgentId), ...(agent?.id != null ? [neOp(pr.workforceAgentId, agent.id)] : []))).limit(1);
          return paid.length === 0;
        } catch (error) { console.error("[getMyUpcomingCommission] holder check", error); return false; } // cannot tell: an untied row is not shown
      };
      const single = (label: string | null | undefined) => singleCache.get(ownership.bareNumber(String(label ?? "").trim())) === true;
      const judge = async (rows: Array<{ workforceAgentId?: number | null; crdts?: string | null }>) => {
        for (const r of rows) {
          const n = ownership.bareNumber(String(r.crdts ?? "").trim());
          if (r.workforceAgentId == null && n && !singleCache.has(n)) singleCache.set(n, await onlyMine(n));
        }
      };
      const mine = <T extends { workforceAgentId?: number | null; crdts?: string | null }>(r: T) =>
        r.workforceAgentId != null ? (agent?.id != null && r.workforceAgentId === agent.id) : (myNumbers.includes(String(r.crdts ?? "").trim()) && single(r.crdts));
      const { inArray: inArr, and: andOp } = await import("drizzle-orm");
      const match = agent?.id != null ? or(inArr(commissions.crdts, myNumbers), eq(commissions.workforceAgentId, agent.id)) : inArr(commissions.crdts, myNumbers);
      const found = await db.select().from(commissions).where(match).orderBy(commissions.paymentCycle);
      await judge(found);
      const rows = found.filter(mine);
      // Batch 10 (FIN-07): a commission is "upcoming" only until the payroll month it rides on is paid.
      // Nothing marks commission rows paid, so without this every past commission showed as "due" forever.
      const { payrollRecords } = await import("../drizzle/schema");
      const months = Array.from(new Set(rows.map(r => r.paymentCycle).filter(Boolean)));
      if (!months.length) return rows;
      // The paid salary row is matched by the person too: someone else's paid salary never hides this person's
      // commission, and their own still counts after their number changed.
      const paidRows = await db.select({ month: payrollRecords.month, crdts: payrollRecords.crdts, workforceAgentId: payrollRecords.workforceAgentId }).from(payrollRecords)
        .where(andOp(inArr(payrollRecords.month, months), eq(payrollRecords.paymentStatus, "paid"), agent?.id != null ? or(inArr(payrollRecords.crdts, myNumbers), eq(payrollRecords.workforceAgentId, agent.id)) : inArr(payrollRecords.crdts, myNumbers)));
      await judge(paidRows);
      const paid = paidRows.filter(mine);
      const paidMonths = new Set(paid.map(p => p.month));
      return rows
        .filter(r => !paidMonths.has(r.paymentCycle))
        .map(r => ({ ...r, paymentStatus: r.paymentStatus === "paid" ? "paid" : "pending" }));
    }),

  // Get available cycle keys that have leaderboard data (login required)
  getLeaderboardCycles: agentOrStaffProcedure
    .query(async () => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [] as { cycleKey: string; performanceMonth: string | null }[];
      const { commissionLeaderboard } = await import("../drizzle/schema");
      const { sql } = await import("drizzle-orm");
      const rows = await db.select({
        cycleKey: commissionLeaderboard.cycleKey,
        performanceMonth: sql<string | null>`MAX(${commissionLeaderboard.performanceMonth})`,
      })
        .from(commissionLeaderboard)
        .groupBy(commissionLeaderboard.cycleKey)
        .orderBy(sql`${commissionLeaderboard.cycleKey} DESC`);
      // The dropdown shows the performance-month LABEL. When the same month was uploaded under two cycle
      // keys (e.g. "2026-09" then re-uploaded as "2026-10"), keep only the newest key per label so the
      // agent never sees "SEPTEMBER 2026" twice.
      const seen = new Set<string>();
      const out: { cycleKey: string; performanceMonth: string | null }[] = [];
      for (const r of rows) {
        const label = (r.performanceMonth ?? r.cycleKey).trim().toLowerCase().replace(/\s+/g, " ");
        if (seen.has(label)) continue;
        seen.add(label);
        out.push({ cycleKey: r.cycleKey, performanceMonth: (r.performanceMonth ?? null) as string | null });
      }
      return out;
    }),

  // Delete a single commission record by id. Reference data only — payroll is never touched.
  deleteCommissionRecord: roleProcedure("finance", "hr", "manager")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { commissions } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const rec = await db.transaction(async (tx) => {
        const [r] = await tx.select().from(commissions).where(eq(commissions.id, input.id)).for("update").limit(1);
        if (!r) return null;
        await tx.delete(commissions).where(eq(commissions.id, input.id));
        return r;
      });
      if (rec) await auditEntry(ctx.user, "commission_delete", "commission", String(input.id), JSON.stringify({ crdts: rec.crdts, cycle: rec.paymentCycle }), { before: rec });
      return { success: true };
    }),

  // Clear all commission records AND leaderboard rows for a given pay cycle. Payroll is never touched.
  clearCommissionCycle: roleProcedure("finance", "hr", "manager")
    .input(z.object({ cycleKey: z.string().regex(/^\d{4}-\d{2}$/) }))
    .mutation(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { commissions, commissionLeaderboard } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const recs = await db.select().from(commissions).where(eq(commissions.paymentCycle, input.cycleKey));
      await db.transaction(async (tx) => {
        await tx.delete(commissions).where(eq(commissions.paymentCycle, input.cycleKey));
        await tx.delete(commissionLeaderboard).where(eq(commissionLeaderboard.cycleKey, input.cycleKey));
      });
      await auditEntry(ctx.user, "clear_commission_cycle", "commission_cycle", input.cycleKey, JSON.stringify({ records: recs.length }), { before: recs.map(r => ({ crdts: r.crdts, commissionEgp: r.commissionEgp })) });
      return { ok: true, cleared: recs.length };
    }),
});

// ─── Admin Invites Router ───────────────────────────────────────────────────
// (Removed) the unused `invites` router: the client uses adminAuth.* for the
// whole invite flow, and the dead router's `use` endpoint was a second,
// unmonitored path to the admin role.

// ─── API Keys Router ─────────────────────────────────────────────────────────
const apiKeysRouter = router({
  // Generate a new API key (admin only)
  generate: adminProcedure
    .input(z.object({ name: z.string().min(1).max(100) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { apiKeys } = await import("../drizzle/schema");
      const { randomBytes, createHash } = await import("crypto");
      const rawKey = `tanis_${randomBytes(32).toString("hex")}`;
      const keyHash = createHash("sha256").update(rawKey).digest("hex");
      const keyPrefix = rawKey.slice(0, 12);
      await db.insert(apiKeys).values({
        name: input.name,
        keyHash,
        keyPrefix,
        createdBy: ctx.user.name ?? ctx.user.openId,
        createdAt: Date.now(),
      });
      // Return the raw key ONCE — it will never be shown again
      return { rawKey, keyPrefix, name: input.name };
    }),

  // List all API keys (admin only) — never returns raw key, only prefix
  list: adminProcedure
    .query(async ({ ctx }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { apiKeys } = await import("../drizzle/schema");
      const { desc } = await import("drizzle-orm");
      const rows = await db.select({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        createdBy: apiKeys.createdBy,
        lastUsedAt: apiKeys.lastUsedAt,
        revokedAt: apiKeys.revokedAt,
        createdAt: apiKeys.createdAt,
      }).from(apiKeys).orderBy(desc(apiKeys.createdAt));
      return rows;
    }),

  // Revoke an API key (admin only)
  revoke: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { apiKeys } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      await db.update(apiKeys).set({ revokedAt: Date.now() }).where(eq(apiKeys.id, input.id));
      return { ok: true };
    }),

  // Delete an API key permanently (admin only)
  delete: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { apiKeys } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      await db.delete(apiKeys).where(eq(apiKeys.id, input.id));
      return { ok: true };
    }),
});

// ─── #2 Business Development CRM Router ──────────────────────────────────────
// ─── HR Router: lifecycle (settle/archive) + exit process + leave management ──
const hrRouter = router({
  // Mark a former agent's salary as fully paid → they drop out of Operations.
  markSettled: roleProcedure("finance", "hr", "manager")
    .input(z.object({ traineeCode: z.string(), settled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { settleAgent } = await import("./db");
      await settleAgent(input.traineeCode, input.settled);
      await auditEntry(ctx.user, input.settled ? "mark_settled" : "mark_unsettled", "agent", input.traineeCode, undefined);
      return { ok: true };
    }),
  // Exit checklist — read (auto-creates a blank one)
  getExit: staffProcedure
    .input(z.object({ traineeCode: z.string() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return null;
      const { exitProcess } = await import("../drizzle/schema");
      const rows = await db.select().from(exitProcess).where(eq(exitProcess.traineeCode, input.traineeCode)).limit(1);
      return rows[0] ?? null;
    }),
  updateExit: roleProcedure("hr", "manager")
    .input(z.object({
      traineeCode: z.string(),
      exitType: z.enum(["resignation", "termination", "contract_end"]).optional(),
      exitInterview: z.boolean().optional(), clearance: z.boolean().optional(),
      assetsReturned: z.boolean().optional(), lastWorkingDay: z.string().optional(),
      settlementDone: z.boolean().optional(), notes: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      await auditEntry(ctx.user, "exit_process_update", "agent", input.traineeCode, JSON.stringify({ exitType: input.exitType, settlementDone: input.settlementDone }));
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { exitProcess } = await import("../drizzle/schema");
      const { traineeCode, settlementDone: _ignoreSettle, ...rest } = input;
      // settlementDone is written ONLY through settleAgent (markSettled) so the
      // checklist can never drift from workforce_agents.salarySettled.
      void _ignoreSettle;
      const now = Date.now();
      const existing = await db.select().from(exitProcess).where(eq(exitProcess.traineeCode, traineeCode)).limit(1);
      if (existing[0]) await db.update(exitProcess).set({ ...rest, updatedAt: now }).where(eq(exitProcess.traineeCode, traineeCode));
      else await db.insert(exitProcess).values({ traineeCode, ...rest, updatedAt: now });
      // If lastWorkingDay is being set, move the scheduled exit to it (Cairo end of day).
      if (input.lastWorkingDay) await syncScheduledExitDay(traineeCode, input.lastWorkingDay);
      return { ok: true };
    }),
  // Archive: exit checklist must be complete → labels the linked candidate + closes out the agent.
  archiveAgent: roleProcedure("hr", "manager")
    .input(z.object({ traineeCode: z.string(), status: z.enum(["resigned", "terminated", "blacklisted"]) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { workforceAgents, exitProcess, candidates } = await import("../drizzle/schema");
      const ex = (await db.select().from(exitProcess).where(eq(exitProcess.traineeCode, input.traineeCode)).limit(1))[0];
      const complete = ex && ex.exitType && ex.exitInterview && ex.clearance && ex.assetsReturned && !!ex.lastWorkingDay && ex.settlementDone;
      if (!complete) throw new TRPCError({ code: "BAD_REQUEST", message: "Exit checklist incomplete — finish all items (type, interview, clearance, assets, last day, settlement) before archiving." });
      const ag = (await db.select().from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1))[0];
      if (!ag) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
      // Batch 10 (HR-06): archiving closes out a LEAVER. An agent who is still active / frozen / inactive must
      // be separated first (terminate or resign) — that is what removes their login and archives their number.
      if (!["resigned", "terminated", "blacklisted"].includes(ag.agentStatus ?? "")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `${ag.fullName} is still ${ag.agentStatus}. Terminate or resign them first; archiving only closes out someone who has left.` });
      }
      // A blacklisted leaver stays blacklisted — archiving can't quietly turn them into "resigned" (which would clear the rehire block).
      const finalStatus = ag.agentStatus === "blacklisted" ? "blacklisted" : input.status;
      await db.update(workforceAgents).set({ agentStatus: finalStatus, salarySettled: true }).where(eq(workforceAgents.traineeCode, input.traineeCode));
      await db.update(exitProcess).set({ completedAt: Date.now(), updatedAt: Date.now() }).where(eq(exitProcess.traineeCode, input.traineeCode));
      if (ag.candidateId) {
        try { await db.update(candidates).set({ status: finalStatus }).where(eq(candidates.id, ag.candidateId)); } catch (_) { /* candidate table label optional */ }
      }
      await auditEntry(ctx.user, "archive_agent", "agent", input.traineeCode, JSON.stringify({ status: finalStatus }));
      return { ok: true };
    }),
  // ── Leave ──
  listBalances: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return [];
    const { leaveBalances } = await import("../drizzle/schema");
    return db.select().from(leaveBalances);
  }),
  // Mass-add: set/increment balances for ALL active agents for a year.
  massSetBalances: adminProcedure
    .input(z.object({ year: z.number().int().min(2020).max(2100), casualTotal: z.number().min(0).max(365), annualTotal: z.number().min(0).max(365) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { eq, and } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { leaveBalances, workforceAgents } = await import("../drizzle/schema");
      // SAME set as leave.massAdd: non-terminal employees (frozen/on-notice
      // included), demo excluded — active-only used to skip frozen agents that
      // massAdd credited, so the two endpoints disagreed on who exists.
      const { notInArray: nin3, or: or3, isNull: isNull3 } = await import("drizzle-orm");
      const agents = await db.select({ traineeCode: workforceAgents.traineeCode }).from(workforceAgents)
        .where(and(
          nin3(workforceAgents.agentStatus, ["resigned", "terminated", "blacklisted"]),
          or3(isNull3(workforceAgents.isDemo), eq(workforceAgents.isDemo, false)),
        ));
      const now = Date.now();
      let updated = 0;
      const skipped: string[] = [];
      // Batch 49 (audit N07): the number typed here is the BASE allowance. Days HR approved to carry from last year
      // stay on top of it — a mass reset used to wipe them while the approval still showed.
      const carried = await approvedCarryByCode(db, input.year - 1);
      // Batch 63 (re-audit F01): and days already carried OUT of this year cannot be taken back by a reset.
      const carriedOut = await approvedCarryByCode(db, input.year);
      const { ledgerProblem: massLedgerProblem } = await import("@shared/leaveCarryOver");
      const blocked: Array<{ traineeCode: string; why: string }> = [];
      for (const a of agents) {
        const ex = (await db.select().from(leaveBalances).where(and(eq(leaveBalances.traineeCode, a.traineeCode), eq(leaveBalances.year, input.year))).limit(1))[0];
        const annualTotal = input.annualTotal + (carried.get(a.traineeCode) ?? 0);
        const carryIssue = massLedgerProblem({ year: input.year, annualTotal, annualUsed: ex?.annualUsed ?? 0, carriedOut: carriedOut.get(a.traineeCode) ?? 0, carriedIn: carried.get(a.traineeCode) ?? 0 });
        if (carryIssue) { skipped.push(a.traineeCode); blocked.push({ traineeCode: a.traineeCode, why: carryIssue }); continue; }
        // Merge, never clobber: used days survive, and an agent whose used days
        // already exceed the new totals is skipped and reported instead of going negative.
        if (ex && (ex.casualUsed > input.casualTotal || ex.annualUsed > annualTotal)) {
          skipped.push(a.traineeCode);
          continue;
        }
        if (ex) await db.update(leaveBalances).set({ casualTotal: input.casualTotal, annualTotal, updatedAt: now }).where(eq(leaveBalances.id, ex.id));
        else await db.insert(leaveBalances).values({ traineeCode: a.traineeCode, year: input.year, casualTotal: input.casualTotal, annualTotal, updatedAt: now });
        updated++;
      }
      await auditEntry(ctx.user, "mass_set_leave_balances", "leave", String(input.year), JSON.stringify({ ...input, agents: updated, skipped: skipped.length, blocked }));
      return { ok: true, agents: updated, skipped, blocked };
    }),
  setBalance: roleProcedure("hr", "manager")
    .input(z.object({ traineeCode: z.string(), year: z.number().int().min(2020).max(2100), casualTotal: z.number().min(0).max(365).optional(), annualTotal: z.number().min(0).max(365).optional(), casualUsed: z.number().min(0).max(365).optional(), annualUsed: z.number().min(0).max(365).optional() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { eq, and } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { leaveBalances } = await import("../drizzle/schema");
      const { traineeCode, year, ...rest } = input;
      const now = Date.now();
      const ex = (await db.select().from(leaveBalances).where(and(eq(leaveBalances.traineeCode, traineeCode), eq(leaveBalances.year, year))).limit(1))[0];
      // used may never exceed total (check the merged result, not just the patch)
      const merged = {
        casualTotal: rest.casualTotal ?? ex?.casualTotal ?? 0,
        annualTotal: rest.annualTotal ?? ex?.annualTotal ?? 0,
        casualUsed: rest.casualUsed ?? ex?.casualUsed ?? 0,
        annualUsed: rest.annualUsed ?? ex?.annualUsed ?? 0,
      };
      if (merged.casualUsed > merged.casualTotal || merged.annualUsed > merged.annualTotal) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Used days cannot exceed the total allowance." });
      }
      // Batch 56 (re-audit N07): the number typed here is the FINAL annual allowance, carried days included. It is
      // checked against the carry-over approvals on both sides, and the screen is told when carried days are part
      // of it — an edit used to drop them silently while the approval still showed.
      const { carriedDays } = await import("./db");
      const { ledgerProblem } = await import("@shared/leaveCarryOver");
      const [carriedIn, carriedOut] = await Promise.all([carriedDays(db as never, traineeCode, year - 1), carriedDays(db as never, traineeCode, year)]);
      const problem = ledgerProblem({ year, annualTotal: merged.annualTotal, annualUsed: merged.annualUsed, carriedOut, carriedIn });
      if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
      const warnings: string[] = [];
      if (carriedIn > 0 && rest.annualTotal !== undefined && rest.annualTotal !== (ex?.annualTotal ?? null)) {
        warnings.push(`${traineeCode}: the ${year} annual allowance is now ${merged.annualTotal} days in total — ${merged.annualTotal - carriedIn} for the year plus ${carriedIn} carried from ${year - 1}. If you meant ${merged.annualTotal} for the year alone, set it to ${merged.annualTotal + carriedIn}.`);
      }
      if (ex) await db.update(leaveBalances).set({ ...rest, updatedAt: now }).where(eq(leaveBalances.id, ex.id));
      else await db.insert(leaveBalances).values({ traineeCode, year, ...merged, updatedAt: now });
      await auditEntry(ctx.user, "set_leave_balance", "agent", traineeCode, JSON.stringify({ year, ...rest, carriedIn, carriedOut, before: ex ? { casualTotal: ex.casualTotal, annualTotal: ex.annualTotal, casualUsed: ex.casualUsed, annualUsed: ex.annualUsed } : null }));
      return { ok: true, warnings };
    }),
  listLeaveRequests: staffProcedure
    .input(z.object({ status: z.enum(["pending", "approved", "rejected", "cancelled"]).optional() }).optional())
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { leaveRequests } = await import("../drizzle/schema");
      const { eq, desc } = await import("drizzle-orm");
      if (input?.status) return db.select().from(leaveRequests).where(eq(leaveRequests.status, input.status)).orderBy(desc(leaveRequests.createdAt));
      return db.select().from(leaveRequests).orderBy(desc(leaveRequests.createdAt));
    }),
  // Agent submits a request (no type — HR classifies). Identity from session.
  requestLeave: agentProcedure
    .input(z.object({ traineeCode: z.string().optional(), startDate: z.string(), endDate: z.string(), days: z.number().min(1).optional(), reason: z.string().optional() }))
    .mutation(async ({ input, ctx }) => {
      // days is computed server-side from the dates (createLeaveRequestRow) — the client's value is ignored.
      const { createLeaveRequestRow } = await import("./db");
      await createLeaveRequestRow({ traineeCode: ctx.agent.traineeCode, startDate: input.startDate, endDate: input.endDate, reason: input.reason ?? null });
      return { ok: true };
    }),

  /** Staff/admin submits their OWN leave request */
  requestMyLeave: staffProcedure
    .input(z.object({ startDate: z.string(), endDate: z.string(), days: z.number().int().min(1).optional(), reason: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      // days is computed server-side from the dates — the client's value is ignored.
      const { createLeaveRequestRow } = await import("./db");
      // Batch 56 (re-audit N05): a staff login that has an employee record requests leave ON that record — the
      // same balance HR sees, seeds and carries over. Only a login with no employee record keeps the STAFF- code.
      const owner = await leaveOwnerForLogin(ctx.user?.openId);
      if (owner.problem) throw new TRPCError({ code: "CONFLICT", message: owner.problem });
      await createLeaveRequestRow({ traineeCode: owner.code, requesterName: ctx.user?.name ?? null, startDate: input.startDate, endDate: input.endDate, reason: input.reason ?? null,
        // Batch 63 (re-audit F02): a request still under the old staff code blocks the same day here.
        alsoCheckCodes: owner.code === owner.staffCode ? [] : [owner.staffCode] });
      return { ok: true };
    }),

  /** Get own leave requests + balance (staff/admin) */
  getMyLeaves: staffProcedure.query(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return { requests: [], balance: null, warnings: [] as string[] };
    const { leaveRequests, leaveBalances } = await import("../drizzle/schema");
    const { eq, desc, inArray } = await import("drizzle-orm");
    // Batch 56 (re-audit N05): ONE balance per person. With an employee record, My Profile reads that record's
    // balance and requests (plus any older requests filed under the STAFF- code, so nothing disappears).
    const owner = await leaveOwnerForLogin(ctx.user?.openId);
    const codes = Array.from(new Set([owner.code, owner.staffCode]));
    const [requests, balRows, oldBalRows] = await Promise.all([
      db.select().from(leaveRequests).where(inArray(leaveRequests.traineeCode, codes)).orderBy(desc(leaveRequests.createdAt)),
      db.select().from(leaveBalances).where(eq(leaveBalances.traineeCode, owner.code)).orderBy(desc(leaveBalances.year)).limit(5),
      owner.code === owner.staffCode ? Promise.resolve([]) : db.select().from(leaveBalances).where(eq(leaveBalances.traineeCode, owner.staffCode)).limit(5),
    ]);
    const thisYear = cairoYear();
    const balance = balRows.find(b => b.year === thisYear) ?? balRows[0] ?? null;
    const warnings: string[] = [];
    if (owner.problem) warnings.push(owner.problem);
    const oldUsed = oldBalRows.filter(b => (b.casualUsed ?? 0) + (b.annualUsed ?? 0) > 0);
    if (oldUsed.length) warnings.push("Some of your earlier leave was recorded on an older staff balance and is not counted in the numbers above. Ask HR to check your balance.");
    return { requests, balance, warnings };
  }),

  /** Decide on staff leave — only admin/owner can approve */
  decideMyLeave: roleProcedure("hr", "manager")
    .input(z.object({ id: z.number(), decision: z.enum(["approved", "rejected"]), leaveType: z.enum(["casual", "annual", "unpaid"]).optional() }))
    .mutation(async ({ ctx, input }) => {
      const { decideLeaveRequest } = await import("./db");
      const { LEAVE_DEFAULTS } = await import("@shared/const");
      await assertNotOwnLeave(ctx.user, input.id);
      try {
        // Same day-one defaults as every other decide path — passing none made
        // this path fail with "No casual leave balance on file" where the others
        // auto-create the 6/21 balance.
        await decideLeaveRequest({ id: input.id, decision: input.decision, leaveType: input.leaveType, decidedBy: ctx.user.name ?? ctx.user.email ?? "admin", defaults: LEAVE_DEFAULTS });
      } catch (e) {
        throw toTrpcError(e, "Failed to decide leave");
      }
      await auditEntry(ctx.user, `staff_leave_${input.decision}`, "leave_request", String(input.id), JSON.stringify({ role: ctx.user?.role }));
      return { ok: true, warnings: input.decision === "approved" ? await leaveApprovalClashWarnings(input.id) : [] as string[] };
    }),
  myLeaveRequests: staffProcedure
    .input(z.object({ traineeCode: z.string() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { leaveRequests } = await import("../drizzle/schema");
      const { eq, desc } = await import("drizzle-orm");
      return db.select().from(leaveRequests).where(eq(leaveRequests.traineeCode, input.traineeCode)).orderBy(desc(leaveRequests.createdAt));
    }),
  // HR decides: classify type + approve (deducts balance) or reject. Same transactional path as leave.decide.
  decideLeave: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({ id: z.number(), decision: z.enum(["approved", "rejected"]), leaveType: z.enum(["casual", "annual", "unpaid"]).optional(), decidedBy: z.string().optional() }))
    .mutation(async ({ input, ctx }) => {
      const { decideLeaveRequest } = await import("./db");
      const { LEAVE_DEFAULTS } = await import("@shared/const");
      try {
        const r = await decideLeaveRequest({ id: input.id, decision: input.decision, leaveType: input.leaveType, decidedBy: ctx.user.name ?? input.decidedBy ?? ctx.user.email ?? "admin", defaults: LEAVE_DEFAULTS });
        await auditEntry(ctx.user, input.decision === "approved" ? "leave_approved" : "leave_rejected", "leave_request", String(input.id), JSON.stringify({ decidedBy: ctx.user?.name, leaveType: input.leaveType, traineeCode: r.traineeCode }));
        return { ok: true, warnings: input.decision === "approved" ? await leaveApprovalClashWarnings(input.id) : [] as string[] };
      } catch (e) {
        throw toTrpcError(e, "Failed to decide leave");
      }
    }),
});

/** BD view-only enforcement: Hub users with role "bd" may VIEW every pipeline
 *  but can only modify deals they own. Admin/owner/other roles are unaffected.
 *  Throws FORBIDDEN when a bd-role user touches someone else's deal. */
async function assertBdDealOwnership(ctx: { user?: { role?: string; openId?: string } | null }, dealId: number) {
  const hubRole = ctx.user?.role;
  if (hubRole !== "bd") return; // admins & staff roles keep full control
  const openId = ctx.user?.openId;
  if (!openId) throw new TRPCError({ code: "UNAUTHORIZED", message: "No authenticated user" });
  const { getDb } = await import("./db");
  const { eq, sql: rawSql } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  const { bdUsers, bdDeals } = await import("../drizzle/schema");
  // Single atomic join query — eliminates the read/check race condition
  // where deal ownership could change between the two separate reads
  const [result] = await db.select({
    dealOwnerId: bdDeals.ownerId,
    requesterId: bdUsers.id,
    ownerName: rawSql<string>`(SELECT name FROM bd_users WHERE id = ${bdDeals.ownerId})`,
  }).from(bdDeals)
    .leftJoin(bdUsers, eq(bdUsers.openId, openId))
    .where(eq(bdDeals.id, dealId))
    .limit(1);
  if (!result) throw new TRPCError({ code: "NOT_FOUND", message: "Deal not found" });
  if (!result.requesterId) throw new TRPCError({ code: "FORBIDDEN", message: "Link your BD profile first" });
  if (result.dealOwnerId !== result.requesterId) {
    throw new TRPCError({ code: "FORBIDDEN", message: `View-only: this deal belongs to ${result.ownerName ?? "another BD user"}` });
  }
}

/**
 * Map a thrown db-layer error onto a valid tRPC code.
 *  1. If the error carries an explicit tRPC-compatible .code → use it.
 *  2. If not, classify by message text (covers plain "throw new Error(…)" from db.ts).
 *  3. Everything else → INTERNAL_SERVER_ERROR (sanitised in production — correct).
 */
function toTrpcError(e: unknown, fallback = "Request failed"): TRPCError {
  const err = e as { code?: string; message?: string };
  const ok = new Set(["BAD_REQUEST", "NOT_FOUND", "FORBIDDEN", "UNAUTHORIZED", "CONFLICT", "PRECONDITION_FAILED"]);
  // 1. Explicit code (Object.assign pattern from db.ts)
  if (err.code && ok.has(err.code)) {
    return new TRPCError({ code: err.code as "BAD_REQUEST", message: err.message ?? fallback });
  }
  // 2. Classify by message text for plain Error objects
  const msg = err.message ?? "";
  const lo = msg.toLowerCase();
  if (lo.includes("not found"))
    return new TRPCError({ code: "NOT_FOUND", message: msg });
  if (lo.includes("already ") || lo.includes("cannot ") || lo.includes("capped at")
      || lo.includes("invalid ") || lo.includes("before start") || lo.includes("missing or")
      || lo.includes("already covers") || lo.includes("must be"))
    return new TRPCError({ code: "BAD_REQUEST", message: msg });
  // 3. Unrecognised → 500 with a safe fallback (onError sanitises in prod)
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: fallback });
}

const isTerminalStatusValue = (s: string | null | undefined) => s === "resigned" || s === "terminated" || s === "blacklisted";

// ─── Audit log helper ─────────────────────────────────────────────────────────
/** Batch 10 (FIN-04): inside a commission transaction, a payroll month that turned out paid (or part-paid with
 *  the commission going down) aborts the whole move — the pre-checks run before the lock and can be raced. */
function mustSyncCommission(r: { status: string } | null | undefined, crdts: string, month: string): void {
  if (r?.status === "paid") throw new TRPCError({ code: "CONFLICT", message: `Payroll ${month} for ${crdts} is already paid (or part-paid) — commission there can't be reduced or moved. Correct it with an adjustment in the next open month.` });
}
/** Batch 10 (DATA-21): rows a delete/update touched. mysql2 returns [ResultSetHeader, …] — never `.rowsAffected`. */
function affectedRows(result: unknown): number {
  const head = Array.isArray(result) ? result[0] : result;
  const n = (head as { affectedRows?: number; rowsAffected?: number } | null | undefined);
  return Number(n?.affectedRows ?? n?.rowsAffected ?? 0) || 0;
}

/** Batch 10 (HR-19 / DATA-22): one place moves a scheduled (not yet applied) exit to a new last working day,
 *  firing at the END of that day in Cairo — not the server's local clock. */
async function syncScheduledExitDay(traineeCode: string, lastWorkingDay: string) {
  const { getDb } = await import("./db");
  const db = await getDb();
  if (!db) return;
  const { agentSeparations } = await import("../drizzle/schema");
  const { eq: eqS, and: andS, isNull: isNullS } = await import("drizzle-orm");
  const { businessDayEndMs } = await import("./_core/time");
  await db.update(agentSeparations)
    .set({ effectiveAt: businessDayEndMs(lastWorkingDay), lastWorkingDay })
    .where(andS(eqS(agentSeparations.agentCode, traineeCode), isNullS(agentSeparations.appliedAt)));
}

async function auditEntry(actor: { name?: string | null; openId?: string | null; role?: string | null } | null | undefined, action: string, targetType: string, targetId: string, detail?: string, change?: { before?: unknown; after?: unknown }) {
  // Batch 6 item 14: request ID + before/after, and failures are logged/counted/alerted (server/audit.ts).
  const { writeAudit } = await import("./audit");
  await writeAudit(actor, action, targetType, targetId, detail, change);
}

const bdRouter = router({
  // ── Role & login linking ──
  me: protectedProcedure.query(async ({ ctx }) => {
    const role = (ctx.user as { role?: string })?.role;
    const openId = (ctx.user as { openId?: string })?.openId ?? "";
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return { kind: "admin" as const };
    const { bdUsers } = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    if (openId) {
      const linked = await db.select().from(bdUsers).where(eq(bdUsers.openId, openId)).limit(1);
      if (linked[0]) return { kind: "bd" as const, bdUser: linked[0] };
    }
    if (role === "admin" || role === "owner") return { kind: "admin" as const };
    // Only users whose Hub role is explicitly "bd" should see the link-login screen.
    // All other roles (manager, hr, ops_manager, team_lead, finance, viewer, user)
    // get read-only admin-style access so they can view the BD pipeline without
    // being prompted to claim a BD identity.
    if (role !== "bd") return { kind: "admin" as const };
    const unlinked = await db.select().from(bdUsers);
    return { kind: "unlinked" as const, candidates: unlinked.filter(u => !u.openId) };
  }),
  linkLogin: staffProcedure
    .input(z.object({ bdUserId: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const openId = (ctx.user as { openId?: string })?.openId;
      {
        // Same rule as linkMyLogin: self-link needs a matching email unless you are a Hub admin.
        const { getDb: _g } = await import("./db"); const { eq: _e } = await import("drizzle-orm");
        const _db = await _g(); const { bdUsers: _bu } = await import("../drizzle/schema");
        const _t = _db ? (await _db.select().from(_bu).where(_e(_bu.id, input.bdUserId)).limit(1))[0] : null;
        const _isAdmin = ctx.user.role === "admin" || ctx.user.role === "owner";
        const _match = !!_t?.email && !!ctx.user.email && _t.email.trim().toLowerCase() === ctx.user.email.trim().toLowerCase();
        if (_t && !_isAdmin && (!_match || _t.role === "admin")) throw new TRPCError({ code: "FORBIDDEN", message: "This BD profile can only be linked to your login by an admin." });
      }
      if (!openId) throw new TRPCError({ code: "BAD_REQUEST", message: "No login id on session" });
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdUsers } = await import("../drizzle/schema");
      const target = await db.select().from(bdUsers).where(eq(bdUsers.id, input.bdUserId)).limit(1);
      if (!target[0]) throw new TRPCError({ code: "NOT_FOUND", message: "BD user not found" });
      if (target[0].openId && target[0].openId !== openId) throw new TRPCError({ code: "BAD_REQUEST", message: "That BD user is already linked to another login" });
      await db.update(bdUsers).set({ openId }).where(eq(bdUsers.id, input.bdUserId));
      if (ctx.user.role === "user" || ctx.user.role === "viewer") {
        const { users } = await import("../drizzle/schema");
        await db.update(users).set({ role: "bd" }).where(eq(users.openId, openId));
      }
      return { ok: true };
    }),
  unlinkLogin: adminProcedure
    .input(z.object({ bdUserId: z.number() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdUsers } = await import("../drizzle/schema");
      await db.update(bdUsers).set({ openId: null }).where(eq(bdUsers.id, input.bdUserId));
      return { ok: true };
    }),
  // ── In-Hub bell: reminders due today/overdue (bd users see their own; admin sees all) ──
  dueReminders: staffProcedure.query(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return [];
    const { bdDeals, bdUsers } = await import("../drizzle/schema");
    const { eq, and, lte, notInArray, isNotNull } = await import("drizzle-orm");
    const { businessDateKey: _bdkBd } = await import("./_core/time");
    const today = _bdkBd(); // Cairo — same "today" the BD page uses
    const openId = (ctx.user as { openId?: string })?.openId ?? "";
    let ownerFilter: number | null = null;
    if (openId) {
      const linked = await db.select().from(bdUsers).where(eq(bdUsers.openId, openId)).limit(1);
      if (linked[0]) ownerFilter = linked[0].id;
    }
    const base = and(isNotNull(bdDeals.reminderDate), lte(bdDeals.reminderDate, today), notInArray(bdDeals.stage, ["closed_won", "closed_lost"]));
    const rows = ownerFilter
      ? await db.select().from(bdDeals).where(and(base, eq(bdDeals.ownerId, ownerFilter)))
      : await db.select().from(bdDeals).where(base);
    return rows.map(d => ({ id: d.id, title: d.title, reminderDate: d.reminderDate, reminderNote: d.reminderNote, ownerId: d.ownerId }));
  }),
  // ── Tasks per deal ──
  listTasks: staffProcedure
    .input(z.object({ dealId: z.number() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { bdDealTasks } = await import("../drizzle/schema");
      const { eq, asc } = await import("drizzle-orm");
      return db.select().from(bdDealTasks).where(eq(bdDealTasks.dealId, input.dealId)).orderBy(asc(bdDealTasks.done), asc(bdDealTasks.dueDate));
    }),
  addTask: staffProcedure
    .input(z.object({ dealId: z.number(), title: z.string().min(1), dueDate: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      await assertBdDealOwnership(ctx, input.dealId);
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdDealTasks } = await import("../drizzle/schema");
      await db.insert(bdDealTasks).values({ ...input, done: false, createdAt: Date.now() });
      return { ok: true };
    }),
  toggleTask: staffProcedure
    .input(z.object({ id: z.number(), done: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdDealTasks } = await import("../drizzle/schema");
      const [task] = await db.select().from(bdDealTasks).where(eq(bdDealTasks.id, input.id)).limit(1);
      if (!task) throw new TRPCError({ code: "NOT_FOUND", message: "Task not found" });
      await assertBdDealOwnership(ctx, task.dealId);
      await db.update(bdDealTasks).set({ done: input.done, doneAt: input.done ? Date.now() : null }).where(eq(bdDealTasks.id, input.id));
      return { ok: true };
    }),
  deleteTask: staffProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdDealTasks } = await import("../drizzle/schema");
      const [task] = await db.select().from(bdDealTasks).where(eq(bdDealTasks.id, input.id)).limit(1);
      if (!task) throw new TRPCError({ code: "NOT_FOUND", message: "Task not found" });
      await assertBdDealOwnership(ctx, task.dealId);
      await db.delete(bdDealTasks).where(eq(bdDealTasks.id, input.id));
      return { ok: true };
    }),
  // Seed the BD team (Ziad / Malak / Ali). Safe to run repeatedly.
  seedUsers: staffProcedure.mutation(async () => {
    const { getDb } = await import("./db");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const { bdUsers } = await import("../drizzle/schema");
    const now = Date.now();
    const seed: { name: string; role: "lead" | "bd" }[] = [
      { name: "Ziad", role: "lead" }, { name: "Malak", role: "bd" }, { name: "Ali", role: "bd" },
    ];
    for (const s of seed) {
      const ex = await db.select().from(bdUsers).where(eq(bdUsers.name, s.name)).limit(1);
      if (!ex[0]) await db.insert(bdUsers).values({ name: s.name, role: s.role, active: true, createdAt: now });
    }
    return { ok: true };
  }),
  listUsers: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return [];
    const { bdUsers } = await import("../drizzle/schema");
    return db.select().from(bdUsers);
  }),
  // ── Companies (top of the BD tree: company → contacts → deals) ──
  /** Lists companies. First call auto-backfills from legacy free-text company
   *  names on contacts, then links contacts + deals to their new companyId. */
  listCompanies: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return [];
    const { bdCompanies, bdContacts, bdDeals } = await import("../drizzle/schema");
    const { eq, desc, isNull } = await import("drizzle-orm");

    let companies = await db.select().from(bdCompanies);
    const orphanContacts = await db.select().from(bdContacts).where(isNull(bdContacts.companyId));
    if (orphanContacts.length > 0) {
      const now = Date.now();
      // Create any missing companies from distinct legacy names (case-insensitive)
      const byName = new Map(companies.map(c => [c.name.trim().toLowerCase(), c.id]));
      for (const ct of orphanContacts) {
        const key = (ct.company ?? "").trim().toLowerCase();
        if (!key) continue;
        if (!byName.has(key)) {
          const res = await db.insert(bdCompanies).values({
            name: ct.company.trim(), website: ct.website ?? null, source: ct.source ?? null,
            createdAt: now, updatedAt: now,
          });
          const newId = (res as unknown as { insertId: number }).insertId ?? 0;
          byName.set(key, newId);
        }
        const companyId = byName.get(key)!;
        await db.update(bdContacts).set({ companyId }).where(eq(bdContacts.id, ct.id));
      }
      // Link deals to their contact's company
      const allContacts = await db.select().from(bdContacts);
      const contactCompany = new Map(allContacts.map(c => [c.id, c.companyId]));
      const orphanDeals = await db.select().from(bdDeals).where(isNull(bdDeals.companyId));
      for (const d of orphanDeals) {
        const cid = d.contactId ? contactCompany.get(d.contactId) : null;
        if (cid) await db.update(bdDeals).set({ companyId: cid }).where(eq(bdDeals.id, d.id));
      }
      companies = await db.select().from(bdCompanies);
    }
    return companies.sort((a, b) => b.updatedAt - a.updatedAt);
  }),
  addCompany: staffProcedure
    .input(z.object({ name: z.string().min(1).max(255), website: z.string().optional(), industry: z.string().optional(), country: z.string().optional(), source: z.string().optional(), notes: z.string().optional() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdCompanies } = await import("../drizzle/schema");
      const now = Date.now();
      const res = await db.insert(bdCompanies).values({ ...input, createdAt: now, updatedAt: now });
      return { ok: true, id: (res as unknown as { insertId: number }).insertId ?? 0 };
    }),
  updateCompany: staffProcedure
    .input(z.object({ id: z.number(), name: z.string().min(1).max(255).optional(), website: z.string().optional(), industry: z.string().optional(), country: z.string().optional(), source: z.string().optional(), notes: z.string().optional() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdCompanies, bdContacts } = await import("../drizzle/schema");
      const { id, ...rest } = input;
      await db.update(bdCompanies).set({ ...rest, updatedAt: Date.now() }).where(eq(bdCompanies.id, id));
      // Keep legacy free-text in sync when a company is renamed
      if (rest.name) await db.update(bdContacts).set({ company: rest.name }).where(eq(bdContacts.companyId, id));
      return { ok: true };
    }),
  /** Deleting a company is blocked while it still has contacts or open deals. */
  deleteCompany: staffProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdCompanies, bdContacts, bdDeals } = await import("../drizzle/schema");
      const [contacts, deals] = await Promise.all([
        db.select({ id: bdContacts.id }).from(bdContacts).where(eq(bdContacts.companyId, input.id)),
        db.select({ id: bdDeals.id }).from(bdDeals).where(eq(bdDeals.companyId, input.id)),
      ]);
      if (contacts.length || deals.length) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Company still has ${contacts.length} contact(s) and ${deals.length} deal(s) — move or delete them first` });
      }
      await db.delete(bdCompanies).where(eq(bdCompanies.id, input.id));
      return { ok: true };
    }),
  /** Open deals with no logged activity for 14+ days — the "going cold" list. */
  staleDeals: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return [];
    const { bdDeals } = await import("../drizzle/schema");
    const { and, notInArray, isNull, or, sql } = await import("drizzle-orm");
    // Exclude ignored deals. An ignore is "active" when coldIgnoredAt is set AND
    // no newer activity has been logged since (lastContactedAt > coldIgnoredAt resets it).
    const deals = await db.select().from(bdDeals).where(
      and(
        notInArray(bdDeals.stage, ["closed_won", "closed_lost"]),
        or(
          isNull(bdDeals.coldIgnoredAt),
          // New activity logged after the ignore → deal can go cold again
          sql`${bdDeals.lastContactedAt} > ${bdDeals.coldIgnoredAt}`
        )
      )
    );
    const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
    return deals
      .map(d => {
        const last = d.lastContactedAt ?? d.createdAt;
        return { ...d, lastTouch: last, daysStale: Math.floor((Date.now() - last) / (24 * 60 * 60 * 1000)) };
      })
      .filter(d => d.lastTouch < cutoff)
      .sort((a, b) => a.lastTouch - b.lastTouch);
  }),

  /** Permanently ignore a deal's "going cold" alert. Resets automatically if new activity is logged. */
  ignoreStale: staffProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdDeals } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      await db.update(bdDeals)
        .set({ coldIgnoredAt: Date.now(), updatedAt: Date.now() })
        .where(eq(bdDeals.id, input.id));
      return { ok: true } as const;
    }),
  /** One-shot backfill: create bd_companies rows from legacy free-text contact
   *  company names and link contacts to them. Idempotent — safe to re-run. */
  backfillCompanies: adminProcedure.mutation(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const { bdCompanies, bdContacts } = await import("../drizzle/schema");
    const { eq, isNull, and, sql: sqlOp } = await import("drizzle-orm");
    const unlinked = await db.select().from(bdContacts).where(and(isNull(bdContacts.companyId), sqlOp`TRIM(${bdContacts.company}) <> ''`));
    const existing = await db.select({ id: bdCompanies.id, name: bdCompanies.name }).from(bdCompanies);
    const byName = new Map(existing.map(c => [c.name.trim().toLowerCase(), c.id]));
    let created = 0, linked = 0;
    for (const c of unlinked) {
      const key = c.company.trim().toLowerCase();
      let companyId = byName.get(key);
      if (!companyId) {
        const now = Date.now();
        const [ins] = await db.insert(bdCompanies).values({ name: c.company.trim(), createdAt: now, updatedAt: now } as typeof bdCompanies.$inferInsert).$returningId();
        companyId = ins?.id;
        if (companyId) byName.set(key, companyId);
        created++;
      }
      if (companyId) {
        await db.update(bdContacts).set({ companyId, updatedAt: Date.now() }).where(eq(bdContacts.id, c.id));
        linked++;
      }
    }
    await auditEntry(ctx.user, "bd_backfill_companies", "bd", "all", JSON.stringify({ created, linked }));
    return { created, linked };
  }),
  /** Full company timeline: its own notes + every activity on its deals. */
  listCompanyActivity: staffProcedure
    .input(z.object({ companyId: z.number() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { bdDealActivity, bdDeals } = await import("../drizzle/schema");
      const { eq, inArray } = await import("drizzle-orm");
      const companyDeals = await db.select().from(bdDeals).where(eq(bdDeals.companyId, input.companyId));
      const dealIds = companyDeals.map(d => d.id);
      const dealTitle = new Map(companyDeals.map(d => [d.id, d.title]));
      const [companyNotes, dealNotes] = await Promise.all([
        db.select().from(bdDealActivity).where(eq(bdDealActivity.companyId, input.companyId)),
        dealIds.length ? db.select().from(bdDealActivity).where(inArray(bdDealActivity.dealId, dealIds)) : Promise.resolve([]),
      ]);
      return [...companyNotes, ...dealNotes]
        .map(a => ({ ...a, dealTitle: a.dealId ? (dealTitle.get(a.dealId) ?? null) : null }))
        .sort((a, b) => b.createdAt - a.createdAt);
    }),
  addCompanyActivity: staffProcedure
    .input(z.object({ companyId: z.number(), note: z.string().min(1), createdBy: z.number().optional() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdDealActivity } = await import("../drizzle/schema");
      await db.insert(bdDealActivity).values({ companyId: input.companyId, note: input.note, createdBy: input.createdBy, createdAt: Date.now() } as never);
      return { ok: true };
    }),
  // ── Contacts (shared across the team) ──
  listContacts: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return [];
    const { bdContacts } = await import("../drizzle/schema");
    const { desc } = await import("drizzle-orm");
    return db.select().from(bdContacts).orderBy(desc(bdContacts.updatedAt));
  }),
  addContact: staffProcedure
    .input(z.object({ companyId: z.number().optional(), company: z.string().optional(), contactName: z.string().optional(), jobTitle: z.string().optional(), email: z.string().optional(), phone: z.string().optional(), website: z.string().optional(), source: z.string().optional(), notes: z.string().optional(), createdBy: z.number().optional() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdContacts, bdCompanies } = await import("../drizzle/schema");
      // Keep the legacy free-text company column in sync with the linked company
      let companyName = input.company ?? "";
      if (input.companyId) {
        const [c] = await db.select().from(bdCompanies).where(eq(bdCompanies.id, input.companyId)).limit(1);
        if (!c) throw new TRPCError({ code: "NOT_FOUND", message: "Company not found" });
        companyName = c.name;
      }
      if (!companyName) throw new TRPCError({ code: "BAD_REQUEST", message: "companyId or company name is required" });
      const now = Date.now();
      const result = await db.insert(bdContacts).values({ ...input, company: companyName, createdAt: now, updatedAt: now });
      const insertId = (result as unknown as { insertId: number }).insertId;
      return { ok: true, id: insertId ?? 0 };
    }),
  updateContact: staffProcedure
    .input(z.object({ id: z.number(), companyId: z.number().optional(), company: z.string().optional(), contactName: z.string().optional(), jobTitle: z.string().optional(), email: z.string().optional(), phone: z.string().optional(), website: z.string().optional(), source: z.string().optional(), notes: z.string().optional() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdContacts } = await import("../drizzle/schema");
      const { id, ...rest } = input;
      await db.update(bdContacts).set({ ...rest, updatedAt: Date.now() }).where(eq(bdContacts.id, id));
      return { ok: true };
    }),
  deleteContact: staffProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdContacts } = await import("../drizzle/schema");
      await db.delete(bdContacts).where(eq(bdContacts.id, input.id));
      return { ok: true };
    }),
  // ── Deals (per-owner pipeline) ──
  listDeals: staffProcedure
    .input(z.object({ ownerId: z.number().optional() }).optional())
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { bdDeals } = await import("../drizzle/schema");
      const { eq, desc } = await import("drizzle-orm");
      if (input?.ownerId) return db.select().from(bdDeals).where(eq(bdDeals.ownerId, input.ownerId)).orderBy(desc(bdDeals.updatedAt));
      return db.select().from(bdDeals).orderBy(desc(bdDeals.updatedAt));
    }),
  addDeal: staffProcedure
    .input(z.object({ title: z.string().min(1), ownerId: z.number(), companyId: z.number().optional(), contactId: z.number().optional(), stage: z.enum(["follow_up", "negotiations", "review", "partners_consultants", "closed_won", "closed_lost"]).optional(), serviceType: z.string().optional(), seats: z.number().optional(), value: z.string().optional(), notes: z.string().optional(), expectedCloseDate: z.string().optional() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdDeals } = await import("../drizzle/schema");
      const now = Date.now();
      await db.insert(bdDeals).values({ ...input, stage: input.stage ?? "follow_up", createdAt: now, updatedAt: now });
      return { ok: true };
    }),
  updateDeal: staffProcedure
    .input(z.object({ id: z.number(), title: z.string().optional(), ownerId: z.number().optional(), companyId: z.number().optional(), contactId: z.number().optional(), serviceType: z.string().optional(), seats: z.number().optional(), value: z.string().optional(), notes: z.string().optional(), expectedCloseDate: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      await assertBdDealOwnership(ctx, input.id);
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdDeals } = await import("../drizzle/schema");
      const { id, ...rest } = input;
      await db.update(bdDeals).set({ ...rest, updatedAt: Date.now() }).where(eq(bdDeals.id, id));
      return { ok: true };
    }),
  moveStage: staffProcedure
    .input(z.object({ id: z.number(), stage: z.enum(["follow_up", "negotiations", "review", "partners_consultants", "closed_won", "closed_lost"]), reason: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      await assertBdDealOwnership(ctx, input.id);
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdDeals } = await import("../drizzle/schema");
      const closed = input.stage === "closed_won" || input.stage === "closed_lost";
      await db.update(bdDeals).set({
        stage: input.stage, updatedAt: Date.now(), stageChangedAt: Date.now(),
        // Closing stamps the outcome; REOPENING clears it, so a revived deal
        // doesn't keep a stale closedAt/outcomeReason from its previous life.
        ...(closed ? { closedAt: Date.now(), outcomeReason: input.reason ?? null } : { closedAt: null, outcomeReason: null }),
      }).where(eq(bdDeals.id, input.id));
      return { ok: true };
    }),
  // Activity log — a timestamped note; also refreshes the deal's last-contacted date
  addActivity: staffProcedure
    .input(z.object({ dealId: z.number(), note: z.string().min(1), createdBy: z.number().optional() }))
    .mutation(async ({ ctx, input }) => {
      await assertBdDealOwnership(ctx, input.dealId);
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdDealActivity, bdDeals } = await import("../drizzle/schema");
      const now = Date.now();
      await db.insert(bdDealActivity).values({ dealId: input.dealId, note: input.note, createdBy: input.createdBy, createdAt: now });
      await db.update(bdDeals).set({ lastContactedAt: now, updatedAt: now }).where(eq(bdDeals.id, input.dealId));
      return { ok: true };
    }),
  listActivity: staffProcedure
    .input(z.object({ dealId: z.number() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { bdDealActivity } = await import("../drizzle/schema");
      const { eq, desc } = await import("drizzle-orm");
      return db.select().from(bdDealActivity).where(eq(bdDealActivity.dealId, input.dealId)).orderBy(desc(bdDealActivity.createdAt));
    }),
  setReminder: staffProcedure
    .input(z.object({ id: z.number(), reminderDate: z.string().optional(), reminderNote: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      await assertBdDealOwnership(ctx, input.id);
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdDeals } = await import("../drizzle/schema");
      await db.update(bdDeals).set({ reminderDate: input.reminderDate ?? null, reminderNote: input.reminderNote ?? null, updatedAt: Date.now() }).where(eq(bdDeals.id, input.id));
      return { ok: true };
    }),
  deleteDeal: staffProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await assertBdDealOwnership(ctx, input.id);
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdDeals } = await import("../drizzle/schema");
      await db.delete(bdDeals).where(eq(bdDeals.id, input.id));
      return { ok: true };
    }),
  // ── Login linking + role (route gate reads this) ──
  myRole: publicProcedure.query(async ({ ctx }) => {
    const openId = ctx.user?.openId;
    if (!openId) return { linked: false as const, role: null, bdUserId: null, name: null };
    const { getDb } = await import("./db");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return { linked: false as const, role: null, bdUserId: null, name: null };
    const { bdUsers } = await import("../drizzle/schema");
    const rows = await db.select().from(bdUsers).where(eq(bdUsers.openId, openId)).limit(1);
    if (!rows[0]) return { linked: false as const, role: null, bdUserId: null, name: null };
    return { linked: true as const, role: rows[0].role, bdUserId: rows[0].id, name: rows[0].name };
  }),
  linkMyLogin: staffProcedure
    .input(z.object({ bdUserId: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const openId = ctx.user.openId;
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { bdUsers } = await import("../drizzle/schema");
      const target = (await db.select().from(bdUsers).where(eq(bdUsers.id, input.bdUserId)).limit(1))[0];
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "BD user not found" });
      if (target.openId && target.openId !== openId) throw new TRPCError({ code: "BAD_REQUEST", message: target.name + " is already linked to another login." });
      // Self-service linking is only allowed when the BD profile's email matches the login's email.
      // Anything else (no email on file, mismatch, or claiming a BD admin) must be done by a Hub admin via bd.linkLogin.
      const isHubAdmin = ctx.user.role === "admin" || ctx.user.role === "owner";
      const emailsMatch = !!target.email && !!ctx.user.email && target.email.trim().toLowerCase() === ctx.user.email.trim().toLowerCase();
      if (!isHubAdmin && (!emailsMatch || target.role === "admin")) {
        throw new TRPCError({ code: "FORBIDDEN", message: "This BD profile can only be linked to your login by an admin." });
      }
      await db.update(bdUsers).set({ openId }).where(eq(bdUsers.id, input.bdUserId));
      // Give the Hub login the matching role so the server-side staff gate admits them.
      if (ctx.user.role === "user" || ctx.user.role === "viewer") {
        const { users } = await import("../drizzle/schema");
        await db.update(users).set({ role: "bd" }).where(eq(users.openId, openId));
      }
      await auditEntry(ctx.user, "bd_link_login", "bd_user", String(input.bdUserId), JSON.stringify({ self: !isHubAdmin }));
      return { ok: true, name: target.name };
    }),
  // Bell: count + list of due/overdue reminders and tasks for an owner (or all)
  dueItems: staffProcedure
    .input(z.object({ ownerId: z.number().optional() }).optional())
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return { count: 0, items: [] as { kind: string; dealId: number; title: string; due: string }[] };
      const { bdDeals, bdDealTasks: bdTasks } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const { businessDateKey: _bdkBd2 } = await import("./_core/time");
      const today = _bdkBd2(); // Cairo — the bell and the BD page now agree on "due today"
      const deals = input?.ownerId ? await db.select().from(bdDeals).where(eq(bdDeals.ownerId, input.ownerId)) : await db.select().from(bdDeals);
      const dealIds = new Set(deals.map(d => d.id));
      const open = deals.filter(d => d.stage !== "closed_won" && d.stage !== "closed_lost");
      const items: { kind: string; dealId: number; title: string; due: string }[] = [];
      open.forEach(d => { if (d.reminderDate && d.reminderDate <= today) items.push({ kind: "reminder", dealId: d.id, title: d.title + (d.reminderNote ? " — " + d.reminderNote : ""), due: d.reminderDate }); });
      const tasks = await db.select().from(bdTasks).where(eq(bdTasks.done, false));
      tasks.forEach(t => { if (dealIds.has(t.dealId) && t.dueDate && t.dueDate <= today) items.push({ kind: "task", dealId: t.dealId, title: t.title, due: t.dueDate }); });
      items.sort((a, b) => (a.due < b.due ? -1 : 1));
      return { count: items.length, items };
    }),
});

// ─── #5 CRDTS reuse check + archive Router ───────────────────────────────────
// ─── Presence Router ─────────────────────────────────────────────────────────
/**
 * Presence rows seen within `windowMs`. Demo/test agents never appear. An AGENT only sees colleagues of
 * their own client (Quantum agents don't see Apello and vice-versa); staff see everyone.
 */
async function presenceRows(ctx: { agent: { traineeCode: string } | null; user: unknown }, windowMs: number) {
  const { getDb } = await import("./db");
  const { agentPresence, workforceAgents, campaigns } = await import("../drizzle/schema");
  const { gte, eq, and, or, isNull, inArray } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) return [];
  const since = Date.now() - windowMs;
  const rows = await db.select({ p: agentPresence, isDemo: workforceAgents.isDemo, clientId: campaigns.clientId })
    .from(agentPresence)
    .leftJoin(workforceAgents, eq(workforceAgents.traineeCode, agentPresence.traineeCode))
    .leftJoin(campaigns, eq(campaigns.id, agentPresence.campaignId))
    .where(and(gte(agentPresence.lastSeen, since), or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false))));
  void inArray;
  const staffRole = (ctx.user as { role?: string } | null | undefined)?.role;
  if (ctx.agent && !(ctx.user && isStaff(staffRole))) {
    const me = rows.find(r => r.p.traineeCode === ctx.agent!.traineeCode);
    let myClient: number | null = me?.clientId ?? null;
    if (myClient == null) {
      const [w] = await db.select({ clientId: campaigns.clientId }).from(workforceAgents).innerJoin(campaigns, eq(campaigns.id, workforceAgents.campaignId)).where(eq(workforceAgents.traineeCode, ctx.agent.traineeCode)).limit(1);
      myClient = w?.clientId ?? null;
    }
    return rows.filter(r => myClient == null ? r.p.traineeCode === ctx.agent!.traineeCode : r.clientId === myClient).map(r => r.p);
  }
  return rows.map(r => r.p);
}

const presenceRouter = router({
  /** Agent calls this every 60s to mark themselves online. Identity comes from the session cookie. */
  heartbeat: agentProcedure
    .input(z.object({ traineeCode: z.string().optional(), status: z.enum(["available","on_break","on_call","away"]).optional(), customNote: z.string().max(30).optional() }))
    .mutation(async ({ input, ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { getDb } = await import("./db");
      const { agentPresence, workforceAgents, agentAuxLogs } = await import("../drizzle/schema");
      const { eq, and, isNull: isNullOp, desc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return { ok: false };
      const [agent] = await db.select({ alias: workforceAgents.alias, fullName: workforceAgents.fullName, campaignId: workforceAgents.campaignId, avatarUrl: workforceAgents.avatarUrl })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
      // Presence mirrors AUX: an open AUX row always wins over the self-reported status.
      const [openAux] = await db.select({ auxType: agentAuxLogs.auxType }).from(agentAuxLogs)
        .where(and(eq(agentAuxLogs.traineeCode, traineeCode), isNullOp(agentAuxLogs.endTime)))
        .orderBy(desc(agentAuxLogs.startTime)).limit(1);
      const status = openAux ? (openAux.auxType === "break" || openAux.auxType === "lunch" || openAux.auxType === "bathroom" ? "on_break" : "away") : (input.status ?? "available");
      await db.insert(agentPresence).values({
        traineeCode,
        alias: agent?.alias ?? null,
        fullName: agent?.fullName ?? null,
        avatarUrl: agent?.avatarUrl ?? null,
        status,
        customNote: input.customNote ?? null,
        lastSeen: Date.now(),
        campaignId: agent?.campaignId ?? null,
      }).onDuplicateKeyUpdate({
        set: {
          status,
          customNote: input.customNote ?? null,
          lastSeen: Date.now(),
          alias: agent?.alias ?? null,
          fullName: agent?.fullName ?? null,
          avatarUrl: agent?.avatarUrl ?? null,
          campaignId: agent?.campaignId ?? null, // follows transferCampaign
        }
      });
      return { ok: true };
    }),

  /** Currently online agents (seen within last 5 minutes). Agents and staff only. */
  list: agentOrStaffProcedure.query(async ({ ctx }) => presenceRows(ctx, 5 * 60 * 1000)),

  /** All agents presence (online + recent offline) for the directory. Agents and staff only. */
  listAll: agentOrStaffProcedure.query(async ({ ctx }) => presenceRows(ctx, 60 * 60 * 1000)),

  /** Agent sets their own status */
  setStatus: agentProcedure
    .input(z.object({ traineeCode: z.string().optional(), status: z.enum(["available","on_break","on_call","away"]), customNote: z.string().max(30).optional() }))
    .mutation(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const { agentPresence } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return { ok: false };
      await db.update(agentPresence).set({ status: input.status, customNote: input.customNote ?? null, lastSeen: Date.now() }).where(eq(agentPresence.traineeCode, ctx.agent.traineeCode));
      return { ok: true };
    }),

  /** Agent goes offline */
  offline: agentProcedure
    .input(z.object({ traineeCode: z.string().optional() }).optional())
    .mutation(async ({ ctx }) => {
      const { getDb } = await import("./db");
      const { agentPresence } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return { ok: false };
      await db.update(agentPresence).set({ lastSeen: 0 }).where(eq(agentPresence.traineeCode, ctx.agent.traineeCode));
      return { ok: true };
    }),
});

// ─── Warnings Router ─────────────────────────────────────────────────────────
// ── Batch 59: Quantum conduct policy helpers ────────────────────────────────────────────────────────────────────
const cairoDayKey = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
// Batch 63 (re-audit F08): a real calendar day. "2026-02-31" used to pass (JavaScript reads it as 3 March), which
// put the warning in March and its KPI deduction in February.
/** Batch 70 (audit F12): the longest period one time export covers — a full year. Longer ranges are refused, never cut. */
const TIME_EXPORT_MAX_DAYS = 366;
const DAY_KEY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-02").refine(isRealDay, "That date does not exist");

/** The client an employee works for today (through their campaign), or null. */
async function clientNameOfEmployee(traineeCode: string): Promise<string | null> {
  const { getDb } = await import("./db");
  const { workforceAgents, campaigns, clients } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) return null;
  const [me] = await db.select({ campaignId: workforceAgents.campaignId }).from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
  if (me?.campaignId == null) return null;
  const [camp] = await db.select({ clientId: campaigns.clientId }).from(campaigns).where(eq(campaigns.id, me.campaignId)).limit(1);
  if (camp?.clientId == null) return null;
  const [client] = await db.select({ name: clients.name }).from(clients).where(eq(clients.id, camp.clientId)).limit(1);
  return client?.name ?? null;
}

/** Violation details, tolerant of the table not existing yet (then: no details, and `ready` is false). */
async function loadWarningViolations(filter?: { traineeCode?: string; includeOrphans?: boolean }) {
  const { getDb } = await import("./db");
  const { warningViolations, agentWarnings } = await import("../drizzle/schema");
  const { eq, inArray } = await import("drizzle-orm");
  const { isMissingTable } = await import("./defaultTeam");
  const db = await getDb();
  type Row = typeof warningViolations.$inferSelect;
  if (!db) return { ready: false, rows: [] as Row[], orphans: [] as Row[] };
  try {
    const all = filter?.traineeCode
      ? await db.select().from(warningViolations).where(eq(warningViolations.traineeCode, filter.traineeCode))
      : await db.select().from(warningViolations);
    if (filter?.includeOrphans || all.length === 0) return { ready: true, rows: all, orphans: [] as Row[] };
    // Batch 63 (re-audit F06): details whose warning no longer exists are never counted — not in a month's
    // step count, not in the KPI figure. They are returned apart so a screen can say they exist.
    const ids = Array.from(new Set(all.map(r => r.warningId)));
    const alive = new Set((await db.select({ id: agentWarnings.id }).from(agentWarnings).where(inArray(agentWarnings.id, ids))).map(w => w.id));
    return { ready: true, rows: all.filter(r => alive.has(r.warningId)), orphans: all.filter(r => !alive.has(r.warningId)) };
  } catch (error) {
    if (isMissingTable(error, "warning_violations")) return { ready: false, rows: [] as Row[], orphans: [] as Row[] };
    throw error;
  }
}
/** The policy part of a warning as the screens show it. */
function policyView(d: { violation: string; incidentDate: string; occurrence: number; suggestedAction: string | null; actionTaken: string; suggestedKpiPct: number | null; kpiPct: number } | undefined, labelOf: (code: string) => string) {
  return d ? { violation: d.violation, violationLabel: labelOf(d.violation), incidentDate: d.incidentDate, occurrence: d.occurrence, suggestedAction: d.suggestedAction, actionTaken: d.actionTaken, suggestedKpiPct: d.suggestedKpiPct, kpiPct: d.kpiPct } : null;
}

const warningsRouter = router({
  /**
   * Batch 59: what the Quantum lists say for THIS person, THIS violation, on THIS day — before anything is saved.
   * `applies` is false for anyone who does not work for Quantum.
   */
  policyFor: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({ traineeCode: z.string().min(1), violation: z.string().optional(), date: DAY_KEY.optional() }))
    .query(async ({ input }) => {
      const { isPolicyClient, suggestFor, conductKpi, violationByCode } = await import("@shared/quantumPolicy");
      const clientName = await clientNameOfEmployee(input.traineeCode);
      if (!isPolicyClient(clientName)) return { applies: false as const, clientName };
      const date = input.date ?? cairoDayKey(Date.now());
      const month = date.slice(0, 7);
      const { ready, rows } = await loadWarningViolations({ traineeCode: input.traineeCode });
      const thisMonth = rows.filter(r => r.traineeCode === input.traineeCode && r.incidentDate.startsWith(month));
      const kpi = conductKpi(thisMonth.map(r => r.kpiPct));
      const same = input.violation ? thisMonth.filter(r => r.violation === input.violation) : [];
      const suggestion = input.violation && violationByCode(input.violation) ? suggestFor(input.violation, same.length + 1) : null;
      const notes = [...(suggestion?.notes ?? [])];
      if (!ready) notes.unshift("The violation list is not switched on in the database yet (table warning_violations). Ask the owner to run the Batch 59 statement.");
      if (same.some(r => r.incidentDate > date)) notes.push(`There is already a later "${violationByCode(input.violation!)?.label}" this month. Adding an earlier one changes which was the first — check the other entry too.`);
      if (suggestion?.kpiPct && kpi.rawPct + suggestion.kpiPct > 100) notes.push(`This month's KPI deductions already total ${kpi.rawPct}%. The conduct KPI cannot go below zero, so only ${Math.max(0, 100 - kpi.rawPct)}% is left to lose.`);
      return { applies: true as const, clientName, ready, date, month, suggestion, notes, monthSoFar: { violations: thisMonth.length, ...kpi } };
    }),

  /**
   * Batch 59: the month's conduct KPI for every Quantum employee with a recorded violation — a REMINDER for whoever
   * types payroll. It is never written to a salary row (owner rule).
   */
  kpiMonth: roleProcedure("hr", "manager", "ops_manager", "finance")
    .input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { workforceAgents } = await import("../drizzle/schema");
      const { conductKpi, violationByCode, KPI_CONDUCT_EGP, KPI_PERFORMANCE_EGP } = await import("@shared/quantumPolicy");
      const db = await getDb();
      const { ready, rows, orphans } = await loadWarningViolations();
      const inMonth = rows.filter(r => r.incidentDate.startsWith(input.month));
      const lost = orphans.filter(r => r.incidentDate.startsWith(input.month));
      const people = db && inMonth.length ? await db.select({ traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName }).from(workforceAgents) : [];
      const nameOf = new Map(people.map(p => [p.traineeCode, p.fullName]));
      const codes = Array.from(new Set(inMonth.map(r => r.traineeCode)));
      return {
        ready, month: input.month, conductEgp: KPI_CONDUCT_EGP, performanceEgp: KPI_PERFORMANCE_EGP,
        // Anything unusual is said (owner rule): deductions whose warning was deleted are NOT counted below.
        warnings: lost.length ? [`${lost.length} KPI deduction record(s) in ${input.month} belong to a warning that no longer exists (${lost.map(r => `${r.traineeCode} ${r.incidentDate} −${r.kpiPct}%`).join(", ")}). They are not counted here. Tell the owner so they can be cleaned up.`] : [] as string[],
        people: codes.map(code => {
          const mine = inMonth.filter(r => r.traineeCode === code).sort((a, b) => a.incidentDate.localeCompare(b.incidentDate));
          return {
            traineeCode: code, fullName: nameOf.get(code) ?? null, ...conductKpi(mine.map(r => r.kpiPct)),
            items: mine.map(r => ({ date: r.incidentDate, violation: violationByCode(r.violation)?.label ?? r.violation, occurrence: r.occurrence, action: r.actionTaken, kpiPct: r.kpiPct })),
          };
        }).sort((a, b) => b.pct - a.pct || String(a.fullName ?? "").localeCompare(String(b.fullName ?? ""))),
      };
    }),

  /** List all warnings for an agent */
  list: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({ traineeCode: z.string() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { agentWarnings } = await import("../drizzle/schema");
      const { eq, desc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const rows = await db.select().from(agentWarnings).where(eq(agentWarnings.traineeCode, input.traineeCode)).orderBy(desc(agentWarnings.issuedAt));
      const { violationByCode } = await import("@shared/quantumPolicy");
      const details = new Map((await loadWarningViolations({ traineeCode: input.traineeCode })).rows.map(d => [d.warningId, d]));
      return rows.map(r => ({ ...r, policy: policyView(details.get(r.id), c => violationByCode(c)?.label ?? c) }));
    }),

  /** Batch 38: how many formal warnings an employee has — a number only, for the profile header and tab. */
  countFor: staffProcedure
    .input(z.object({ traineeCode: z.string().min(1) }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const { agentWarnings } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return { total: 0, unacknowledged: 0 };
      const rows = await db.select({ acknowledged: agentWarnings.acknowledged }).from(agentWarnings).where(eq(agentWarnings.traineeCode, input.traineeCode));
      return { total: rows.length, unacknowledged: rows.filter(r => !r.acknowledged).length };
    }),

  /** Batch 38 (owner decision 23 Nov 2026): the agent sees their OWN formal warnings in the portal. The agent is
   *  taken from the portal session only. The internal follow-up note is not sent. */
  mine: agentProcedure.query(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const { agentWarnings } = await import("../drizzle/schema");
    const { eq, desc } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const rows = await db.select({
      id: agentWarnings.id, warningType: agentWarnings.warningType, reason: agentWarnings.reason,
      issuedBy: agentWarnings.issuedBy, issuedAt: agentWarnings.issuedAt,
      acknowledged: agentWarnings.acknowledged, acknowledgedAt: agentWarnings.acknowledgedAt,
    }).from(agentWarnings).where(eq(agentWarnings.traineeCode, ctx.agent.traineeCode)).orderBy(desc(agentWarnings.issuedAt));
    // Batch 59: the employee also sees which violation it was, which time that month, the action and the KPI share.
    const { violationByCode } = await import("@shared/quantumPolicy");
    const details = new Map((await loadWarningViolations({ traineeCode: ctx.agent.traineeCode })).rows.filter(d => d.traineeCode === ctx.agent.traineeCode).map(d => [d.warningId, d]));
    return rows.map(r => ({ ...r, policy: policyView(details.get(r.id), c => violationByCode(c)?.label ?? c) }));
  }),

  /** Batch 38: the agent confirms they have read one of THEIR OWN warnings. Someone else's id changes nothing. */
  acknowledgeMine: agentProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { agentWarnings } = await import("../drizzle/schema");
      const { and, eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const [own] = await db.select({ id: agentWarnings.id, acknowledged: agentWarnings.acknowledged }).from(agentWarnings)
        .where(and(eq(agentWarnings.id, input.id), eq(agentWarnings.traineeCode, ctx.agent.traineeCode))).limit(1);
      if (!own) throw new TRPCError({ code: "NOT_FOUND", message: "Warning not found." });
      if (own.acknowledged) return { ok: true, changed: false } as const;
      await db.update(agentWarnings).set({ acknowledged: true, acknowledgedAt: Date.now() })
        .where(and(eq(agentWarnings.id, input.id), eq(agentWarnings.traineeCode, ctx.agent.traineeCode)));
      return { ok: true, changed: true } as const;
    }),

  /** List ALL warnings using the existing warning-read role policy. */
  listAll: roleProcedure("hr", "manager", "ops_manager", "team_lead").query(async () => {
    const { getDb } = await import("./db");
    const { agentWarnings, workforceAgents } = await import("../drizzle/schema");
    const { desc, eq } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return [];
    const rows = await db.select({
      id: agentWarnings.id,
      traineeCode: agentWarnings.traineeCode,
      warningType: agentWarnings.warningType,
      reason: agentWarnings.reason,
      issuedBy: agentWarnings.issuedBy,
      issuedAt: agentWarnings.issuedAt,
      acknowledged: agentWarnings.acknowledged,
      note: agentWarnings.note,
      agentName: workforceAgents.fullName,
      agentAlias: workforceAgents.alias,
    }).from(agentWarnings)
      .leftJoin(workforceAgents, eq(agentWarnings.traineeCode, workforceAgents.traineeCode))
      .orderBy(desc(agentWarnings.issuedAt));
    const { violationByCode } = await import("@shared/quantumPolicy");
    const details = new Map((await loadWarningViolations()).rows.map(d => [d.warningId, d]));
    return rows.map(r => ({ ...r, policy: policyView(details.get(r.id), c => violationByCode(c)?.label ?? c) }));
  }),

  /** Issue a warning — HR/manager only */
  issue: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({
      traineeCode: z.string(),
      warningType: z.enum(["verbal", "written", "final", "investigation", "deduction"]),
      reason: z.string().min(10),
      note: z.string().optional(),
      // Batch 59 (owner, 2 Dec 2026): the day it HAPPENED — the Hub no longer assumes today.
      date: DAY_KEY.optional(),
      // Batch 59: a violation from the Quantum lists, with what the person confirmed. Never applied to payroll.
      violation: z.string().optional(),
      actionTaken: z.string().trim().max(200).optional(),
      kpiPct: z.number().int().min(0).max(100).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { agentWarnings, warningViolations } = await import("../drizzle/schema");
      const { isPolicyClient, suggestFor, violationByCode, conductKpi, POLICY_CLIENT_NAME } = await import("@shared/quantumPolicy");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // AP-06: the warning must be for a real employee, and nobody issues one to themselves.
      if (!(await getWorkforceAgentByCode(input.traineeCode))) throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found" });
      await assertNotOwnRecord(ctx.user, input.traineeCode, "issue a warning to yourself");
      const today = cairoDayKey(Date.now());
      const date = input.date ?? today;
      if (date > today) throw new TRPCError({ code: "BAD_REQUEST", message: "The date is in the future. A warning is recorded for a day that has already happened." });
      const issuedAt = date === today ? Date.now() : Date.parse(`${date}T10:00:00Z`); // midday in Cairo on that day
      const warnings: string[] = [];

      // The policy part is worked out and checked BEFORE anything is saved.
      let detail: null | { violation: string; occurrence: number; suggestedAction: string | null; actionTaken: string; suggestedKpiPct: number | null; kpiPct: number } = null;
      if (input.violation) {
        const v = violationByCode(input.violation);
        if (!v) throw new TRPCError({ code: "BAD_REQUEST", message: "That violation is not in the deduction list." });
        const clientName = await clientNameOfEmployee(input.traineeCode);
        if (!isPolicyClient(clientName)) throw new TRPCError({ code: "BAD_REQUEST", message: `The deduction list is for ${POLICY_CLIENT_NAME} employees only. This employee works for ${clientName ?? "no client"} — issue an ordinary warning instead.` });
        const { ready, rows } = await loadWarningViolations({ traineeCode: input.traineeCode });
        if (!ready) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The violation list is not switched on in the database yet (table warning_violations). Ask the owner to run the Batch 59 statement, then try again." });
        const thisMonth = rows.filter(r => r.traineeCode === input.traineeCode && r.incidentDate.startsWith(date.slice(0, 7)));
        const same = thisMonth.filter(r => r.violation === v.code);
        const suggestion = suggestFor(v.code, same.length + 1)!;
        const actionTaken = (input.actionTaken ?? "").trim();
        if (!actionTaken) throw new TRPCError({ code: "BAD_REQUEST", message: "Write the action taken (the list's suggestion, or your own decision)." });
        const kpiPct = input.kpiPct ?? 0;
        const before = conductKpi(thisMonth.map(r => r.kpiPct));
        warnings.push(...suggestion.notes);
        if (suggestion.action && suggestion.action !== "Manager judgment" && actionTaken.toLowerCase() !== suggestion.action.toLowerCase()) warnings.push(`Recorded action "${actionTaken}" is different from the list (${suggestion.action}) for a ${suggestion.occurrence === 1 ? "first" : `number ${suggestion.occurrence}`} "${v.label}" this month.`);
        if (suggestion.kpiPct !== null && kpiPct !== suggestion.kpiPct) warnings.push(`Recorded KPI deduction ${kpiPct}% is different from the list (${suggestion.kpiPct}%).`);
        if (before.rawPct + kpiPct > 100) warnings.push(`KPI deductions for ${date.slice(0, 7)} now add up to ${before.rawPct + kpiPct}%. The conduct KPI stops at zero (100%).`);
        if (same.some(r => r.incidentDate > date)) warnings.push(`There is already a later "${v.label}" this month, recorded as an earlier step. Check that entry.`);
        if (kpiPct > 0 || /day/i.test(actionTaken)) warnings.push("Nothing was changed in payroll. Type the day deduction on the salary row yourself; the KPI figure is on Warnings → Quantum KPI this month.");
        detail = { violation: v.code, occurrence: suggestion.occurrence, suggestedAction: suggestion.action, actionTaken, suggestedKpiPct: suggestion.kpiPct, kpiPct };
      } else if (input.actionTaken || input.kpiPct) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Choose the violation first: an action and a KPI deduction belong to a violation from the list." });
      }

      // The warning and its violation details are saved together or not at all — a failure half-way used to be
      // possible, and a retry would then have counted the same violation twice.
      await db.transaction(async (tx) => {
        const inserted = await tx.insert(agentWarnings).values({
          traineeCode: input.traineeCode,
          warningType: input.warningType,
          reason: input.reason,
          issuedBy: ctx.user?.name ?? ctx.user?.email ?? "HR",
          issuedAt,
          note: input.note ?? null,
        });
        if (!detail) return;
        const warningId = Number((inserted as unknown as Array<{ insertId?: number }>)[0]?.insertId ?? 0);
        if (!warningId) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The warning could not be linked to its violation details, so nothing was saved. Try again; if it repeats, tell the owner." });
        await tx.insert(warningViolations).values({ warningId, traineeCode: input.traineeCode, incidentDate: date, createdAt: Date.now(), ...detail });
      });
      if (date !== today) warnings.push(`Recorded for ${date}, not today.`);
      if (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`) > 60 * 86400000) warnings.push(`${date} is more than 60 days ago. Check the year and month are right.`);
      await auditEntry(ctx.user, `warning_issued_${input.warningType}`, "agent", input.traineeCode, JSON.stringify({ reason: input.reason, issuedBy: ctx.user?.name, date, recordedOn: today, ...(detail ?? {}) }));
      return { ok: true, warnings };
    }),

  /** Delete a warning — admin/owner only */
  delete: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.user?.role !== "admin" && ctx.user?.role !== "owner") throw new TRPCError({ code: "FORBIDDEN" });
      const { getDb } = await import("./db");
      const { agentWarnings } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // AP-02: a deleted warning leaves its full text in the audit log.
      const [before] = await db.select().from(agentWarnings).where(eq(agentWarnings.id, input.id)).limit(1);
      if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "Warning not found" });
      // Batch 63 (re-audit F06): the warning and its violation details are removed TOGETHER or not at all. A failure
      // between the two used to leave a KPI deduction with no warning, which a retry could not remove.
      const { warningViolations } = await import("../drizzle/schema");
      const violation = (await loadWarningViolations({ traineeCode: before.traineeCode, includeOrphans: true })).rows.find(d => d.warningId === input.id) ?? null;
      await db.transaction(async (tx) => {
        if (violation) await tx.delete(warningViolations).where(eq(warningViolations.warningId, input.id));
        await tx.delete(agentWarnings).where(eq(agentWarnings.id, input.id));
      });
      await auditEntry(ctx.user, "warning_deleted", "agent", before.traineeCode, undefined, { before: { ...before, violation } });
      const warnings: string[] = [];
      if (violation) {
        const { violationByCode } = await import("@shared/quantumPolicy");
        const later = (await loadWarningViolations({ traineeCode: before.traineeCode })).rows.filter(d => d.warningId !== input.id && d.traineeCode === before.traineeCode && d.violation === violation.violation && d.incidentDate.startsWith(violation.incidentDate.slice(0, 7)) && d.occurrence > violation.occurrence);
        if (later.length) warnings.push(`${later.length} later "${violationByCode(violation.violation)?.label ?? violation.violation}" entr${later.length === 1 ? "y" : "ies"} in ${violation.incidentDate.slice(0, 7)} still show${later.length === 1 ? "s" : ""} the step recorded at the time (${later.map(d => `${d.incidentDate}: time ${d.occurrence}`).join(", ")}). Delete and re-enter them if the action or KPI should change.`);
      }
      return { ok: true, warnings };
    }),
});

/** Batch 73: every dialer number the Hub has ever seen on a person — the present ones and the set-aside labels. */
async function everyKnownNumber(db: NonNullable<Awaited<ReturnType<typeof getDb>>>): Promise<string[]> {
  const { workforceAgents, crdtsArchive } = await import("../drizzle/schema");
  const { bareNumber } = await import("./crdtsOwnership");
  const out = new Set<string>();
  for (const a of await db.select({ crdts: workforceAgents.crdts }).from(workforceAgents)) {
    for (const e of String(a.crdts ?? "").split(",").map(x => x.trim()).filter(Boolean)) out.add(bareNumber(e));
  }
  try { for (const r of await db.select({ crdts: crdtsArchive.crdts }).from(crdtsArchive)) if (r.crdts) out.add(bareNumber(r.crdts)); }
  catch (error) { if (!(await import("./defaultTeam")).isMissingTable(error, "crdts_archive")) throw error; } // only "no such table" is empty; any other failure is a failure
  return Array.from(out).filter(n => /^\d{3,12}$/.test(n)).sort();
}

const crdtsArchiveRouter = router({
  /**
   * Batch 73 (owner rule 16 Dec 2026): read-only. For every dialer number, are there records still filed under the
   * bare number that belong to someone who held it BEFORE the present holder? Changes nothing.
   */
  independenceCheck: roleProcedure("hr", "manager").query(async () => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The Hub could not reach its database, so nothing was checked." });
    const { refileNumber, loadSnapshot, reportVersion, holdersIn, tenuresOf, preloadRows } = await import("./crdtsOwnership");
    const numbers = await everyKnownNumber(db);
    // Batch 74 (engineering audit P1, S3): who held what is read ONCE for the whole check; a number that cannot be
    // read is listed as failed, never as clean; the preview shows everything the repair would do, ties included.
    let snapshot;
    try { snapshot = await loadSnapshot(db); }
    catch (error) { console.error("[independenceCheck]", error); throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The Hub could not read who held which number, so nothing was checked. This is not the same as finding nothing — try again." }); }
    for (const n of Array.from(snapshot.untraced.keys())) if (!numbers.includes(n)) numbers.push(n);
    // Batch 76: the live check took 75 seconds reading number by number. Only a number more than one person has
    // held can carry someone else's records, so only those are examined; their rows are read ONCE per table; and
    // the previews (each its own rolled-back transaction, on disjoint rows) run four at a time.
    const reusedNumbers = numbers.filter(n => { const h = holdersIn(snapshot, n); return h.holders.length + h.ghosts.length > 1; });
    let rows: Awaited<ReturnType<typeof preloadRows>> | undefined;
    try { rows = await preloadRows(db, snapshot, reusedNumbers); }
    catch (error) { console.error("[independenceCheck] preload", error); rows = undefined; } // fall back to reading per number, where a failed table marks only that number
    const reports: Array<Awaited<ReturnType<typeof refileNumber>>> = new Array(reusedNumbers.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, reusedNumbers.length) }, async () => {
      for (;;) { const at = next++; if (at >= reusedNumbers.length) return; reports[at] = await refileNumber(db, reusedNumbers[at]!, { dryRun: true, snapshot, rows }); }
    }));
    const found = [];
    for (const r of reports) {
      const n = r.number;
      if (!(r.failed || r.moved || r.tied || r.clashes || r.twoPeople || r.unowned || r.aside || r.differs || r.review)) continue;
      // Batch 75 (R1): the dates the rule is using for this number are shown, so a wrong one can be seen and corrected.
      const { holders, ghosts } = holdersIn(snapshot, n);
      const times = tenuresOf(holders.concat(ghosts)).map(h => ({ agentId: h.agentId, traineeCode: h.traineeCode, name: h.fullName ?? h.traineeCode, from: h.from, to: h.to, current: h.current, joined: h.startDay, givenRecorded: !!h.givenDay }));
      found.push({ ...r, version: reportVersion(r), times });
    }
    // Staff codes (T-…): one code must mean one person, and one person should have one record.
    const { workforceAgents, agentCredentials, batchCandidates } = await import("../drizzle/schema");
    const people = await db.select({ traineeCode: workforceAgents.traineeCode, candidateId: workforceAgents.candidateId, fullName: workforceAgents.fullName, nationalId: workforceAgents.nationalId, agentStatus: workforceAgents.agentStatus }).from(workforceAgents);
    const owners = new Map<string, Set<number>>();
    const claim = (code: string | null, candidateId: number | null) => { if (!code || candidateId == null || candidateId === 0) return; const k = code.trim().toUpperCase(); owners.set(k, (owners.get(k) ?? new Set()).add(candidateId)); };
    for (const p of people) claim(p.traineeCode, p.candidateId);
    for (const c of await db.select({ traineeCode: agentCredentials.traineeCode, candidateId: agentCredentials.candidateId }).from(agentCredentials)) claim(c.traineeCode, c.candidateId);
    for (const b of await db.select({ traineeCode: batchCandidates.traineeCode, candidateId: batchCandidates.candidateId }).from(batchCandidates)) claim(b.traineeCode, b.candidateId);
    const sharedCodes = Array.from(owners.entries()).filter(([, who]) => who.size > 1).map(([code, who]) => ({ code, people: who.size })).sort((a, b) => a.code.localeCompare(b.code));
    // The opposite mistake: ONE person entered twice (re-hired as a new record instead of "Rehire"), so their history
    // is split over two codes. Same national ID is certain; same full name is only a pointer to look at.
    const groups = new Map<string, { why: "same national ID" | "same name"; rows: typeof people }>();
    for (const p of people) {
      const id = String(p.nationalId ?? "").replace(/\D/g, "");
      const name = String(p.fullName ?? "").trim().toLowerCase().replace(/\s+/g, " ");
      const key = id.length >= 10 ? `id:${id}` : name ? `name:${name}` : "";
      if (!key) continue;
      const g = groups.get(key) ?? { why: id.length >= 10 ? "same national ID" as const : "same name" as const, rows: [] };
      g.rows.push(p); groups.set(key, g);
    }
    const twice = Array.from(groups.values()).filter(g => g.rows.length > 1)
      .map(g => ({ why: g.why, name: g.rows[0]!.fullName ?? "", records: g.rows.map(r => ({ code: r.traineeCode, status: r.agentStatus ?? "" })) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { checked: numbers.length, found, sharedCodes, twice };
  }),
  /**
   * Moves those records to the people they belong to. Owner / admin only; no amount is changed, nothing is deleted.
   * Batch 74 (engineering audit S3): it applies only what the person REVIEWED — each number comes with the version
   * shown on the check; a number that changed since is skipped and said so. Each number is one transaction (all or
   * nothing) and is written to the audit log as soon as it is done, not at the end.
   */
  independenceFix: adminProcedure
    .input(z.object({ reviewed: z.array(z.object({ number: z.string().regex(/^\d{3,12}$/), version: z.string().max(80) })).min(1).max(1000) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The Hub could not reach its database, so nothing was changed." });
      const { refileNumber, loadSnapshot } = await import("./crdtsOwnership");
      const { auditLog } = await import("../drizzle/schema");
      const { currentRequestId } = await import("./_core/requestContext");
      const done = [];
      const skipped: Array<{ number: string; why: string }> = [];
      // Batch 75 (R7): who held what is read once and re-read only after a repair that added a hand-over row.
      let snapshot: Awaited<ReturnType<typeof loadSnapshot>> | null = null;
      for (const item of input.reviewed) {
        if (!snapshot) {
          try { snapshot = await loadSnapshot(db); }
          catch (error) { console.error("[independenceFix]", error); skipped.push({ number: item.number, why: "the list of who held this number could not be read" }); continue; }
        }
        // Batch 75 (R2): the plan is built, executed and compared with the reviewed version inside ONE transaction;
        // if it is not exactly the plan that was reviewed — a different row, owner, date or outcome — nothing is
        // committed. The audit record is written in that same transaction: no record, no change.
        const r = await refileNumber(db, item.number, {
          snapshot, expect: item.version,
          record: async (tx, report) => {
            await tx.insert(auditLog).values({
              actorName: ctx.user?.name ?? "system", actorOpenId: ctx.user?.openId ?? null, actorRole: ctx.user?.role ?? null,
              action: "crdts_independence_fix", targetType: "crdts", targetId: item.number, requestId: currentRequestId(), createdAt: Date.now(),
              detail: JSON.stringify({ version: report.version, moved: report.moved, tied: report.tied, setAside: report.aside, setAsideDifferentFigures: report.differs, commissionForFinance: report.review, clashes: report.clashes, unowned: report.unowned, twoPeople: report.twoPeople, to: report.to, tables: report.tables.filter(x => x.moved || x.tied || x.clashes || x.aside || x.differs || x.review) }),
            } as never);
          },
        });
        if (snapshot.untraced.has(item.number)) snapshot = null;
        if (r.failed) { skipped.push({ number: item.number, why: r.failed }); continue; }
        done.push(r);
      }
      return { checked: input.reviewed.length, found: done, skipped };
    }),
  /**
   * Batch 75 (R1): the first day the present holder actually used a number. The Hub records the day the number was
   * TYPED IN; when the person was using it before that (HR entered it late), those days are otherwise nobody's.
   * HR, manager, admin, owner; audited. It moves nothing — "Reused numbers check" then shows what it changes.
   */
  /**
   * Batch 77 (finding 6): are the records already set aside really copies? Compares each with its owner's record
   * for the same period. Read-only; HR, manager, admin, owner.
   */
  setAsideReview: roleProcedure("hr", "manager").query(async () => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The Hub could not reach its database. Nothing was compared — try again." });
    const { reviewSetAside } = await import("./crdtsOwnership");
    try { return await reviewSetAside(db); }
    catch (error) {
      console.error("[setAsideReview]", error);
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The set-aside records could not be read, so nothing was compared. This is NOT the same as \"all identical\" — try again." });
    }
  }),
  setUsedSince: roleProcedure("hr", "manager")
    .input(z.object({ traineeCode: z.string().min(1).max(40), number: z.string().regex(/^\d{3,12}$/), day: DAY_KEY }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The Hub could not reach its database, so nothing was changed." });
      const { isRealDay } = await import("@shared/realDay");
      const { cairoDayOf, middayOf, GIVEN } = await import("./crdtsOwnership");
      const { crdtsArchive } = await import("../drizzle/schema");
      const { and, eq, desc } = await import("drizzle-orm");
      if (!isRealDay(input.day)) throw new TRPCError({ code: "BAD_REQUEST", message: `${input.day} is not a real date.` });
      const who = await getWorkforceAgentByCode(input.traineeCode);
      if (!who) throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found" });
      if (!String(who.crdts ?? "").split(",").map(x => x.trim()).includes(input.number)) throw new TRPCError({ code: "BAD_REQUEST", message: `${who.fullName ?? who.traineeCode} does not hold CRDTS ${input.number} today.` });
      const today = cairoDayOf(Date.now())!;
      if (input.day > today) throw new TRPCError({ code: "BAD_REQUEST", message: "The first day of use cannot be in the future." });
      const joined = cairoDayOf((who as { joinDate?: number | null }).joinDate ?? null);
      if (joined && input.day < joined) throw new TRPCError({ code: "BAD_REQUEST", message: `${who.fullName ?? who.traineeCode} joined on ${joined}. They cannot have used the number before that — if the join date is wrong, correct it first.` });
      const rows = await db.select({ id: crdtsArchive.id, archivedAt: crdtsArchive.archivedAt }).from(crdtsArchive)
        .where(and(eq(crdtsArchive.crdts, input.number), eq(crdtsArchive.newAgentId, who.id), eq(crdtsArchive.previousStatus, GIVEN))).orderBy(desc(crdtsArchive.archivedAt));
      const before = rows[0] ? cairoDayOf(rows[0].archivedAt) : null;
      const by = ctx.user?.name ?? ctx.user?.email ?? null;
      if (rows[0]) await db.update(crdtsArchive).set({ archivedAt: middayOf(input.day), archivedBy: by }).where(eq(crdtsArchive.id, rows[0].id));
      else await db.insert(crdtsArchive).values({ crdts: input.number, newAgentId: who.id, newAgentCode: who.traineeCode, newAgentName: who.fullName, previousStatus: GIVEN, archivedBy: by, archivedAt: middayOf(input.day) });
      await auditEntry(ctx.user, "crdts_used_since", "agent", who.traineeCode, JSON.stringify({ number: input.number }), { before: { usedSince: before }, after: { usedSince: input.day } });
      return { ok: true, before, after: input.day };
    }),
  // Is this CRDTS already held by another agent? Flags if that agent is resigned/terminated.
  checkReuse: staffProcedure
    .input(z.object({ crdts: z.string(), excludeCode: z.string().optional() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db || !input.crdts.trim()) return { conflict: false as const };
      const { workforceAgents } = await import("../drizzle/schema");
      const { sql } = await import("drizzle-orm");
      const rows = await db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, alias: workforceAgents.alias, agentStatus: workforceAgents.agentStatus }).from(workforceAgents).where(sql`${workforceAgents.crdts} = ${input.crdts.trim()}`);
      const holder = rows.find(r => r.traineeCode !== input.excludeCode);
      if (!holder) return { conflict: false as const };
      const inactive = ["resigned", "terminated", "blacklisted"].includes(holder.agentStatus ?? "");
      return { conflict: true as const, inactive, holder };
    }),
  listArchive: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return [];
    const { crdtsArchive } = await import("../drizzle/schema");
    const { desc } = await import("drizzle-orm");
    return db.select().from(crdtsArchive).orderBy(desc(crdtsArchive.archivedAt));
  }),
  // Record a handover on override, then clear CRDTS off the previous holder so it
  // points to the new agent going forward. Previous agent's records are untouched.
  archiveHandover: roleProcedure("hr", "manager")
    .input(z.object({ crdts: z.string(), previousCode: z.string().optional(), newCode: z.string().optional(), archivedBy: z.string().optional() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { sql, eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { workforceAgents, crdtsArchive } = await import("../drizzle/schema");
      const prevRows = input.previousCode
        ? await db.select().from(workforceAgents).where(eq(workforceAgents.traineeCode, input.previousCode)).limit(1)
        : await db.select().from(workforceAgents).where(sql`${workforceAgents.crdts} = ${input.crdts}`).limit(1);
      const prev = prevRows[0] || null;
      const nextRows = input.newCode ? await db.select().from(workforceAgents).where(eq(workforceAgents.traineeCode, input.newCode)).limit(1) : [];
      const next = nextRows[0] || null;
      await db.insert(crdtsArchive).values({
        crdts: input.crdts,
        previousAgentId: prev?.id ?? null,
        previousAgentCode: prev?.traineeCode ?? input.previousCode ?? null,
        previousAgentName: prev?.fullName ?? null,
        previousAgentAlias: prev?.alias ?? null,
        previousStatus: prev?.agentStatus ?? null,
        newAgentId: next?.id ?? null,
        newAgentCode: next?.traineeCode ?? input.newCode ?? null,
        newAgentName: next?.fullName ?? null,
        archivedBy: input.archivedBy ?? null,
        archivedAt: Date.now(),
      });
      if (prev?.traineeCode) {
        // Relabel instead of NULLing: archiveAgentCrdts renames the number to
        // "N (k)" across the previous holder's row AND every history table, so
        // the new holder does not inherit the old agent's payroll/performance
        // rows (which stayed keyed to the bare number when we just cleared it).
        const { archiveAgentCrdts } = await import("./db");
        await archiveAgentCrdts(prev.traineeCode);
      }
      return { ok: true };
    }),
});


// ═══ LEAVE MANAGEMENT — casual (عارضة) / annual (اعتيادية) ═══
/** Batch 47: approved carry-over days per employee code for one year. Empty until the table exists. */
async function approvedCarryByCode(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, fromYear: number): Promise<Map<string, number>> {
  const { leaveCarryOvers } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  try {
    const rows = await db.select({ traineeCode: leaveCarryOvers.traineeCode, days: leaveCarryOvers.days }).from(leaveCarryOvers).where(eq(leaveCarryOvers.fromYear, fromYear));
    return new Map(rows.map(r => [r.traineeCode, r.days]));
  } catch (error) {
    if ((await import("./defaultTeam")).isMissingTable(error, "leave_carry_overs")) return new Map();
    throw error;
  }
}

/**
 * Batch 56 (re-audit N05): whose leave a staff login's requests are filed under.
 *  - exactly one employee record → that record's code (the balance HR manages);
 *  - no employee record → "STAFF-<login>" as before;
 *  - two or more → refused with a message, never guessed.
 */
async function leaveOwnerForLogin(openId: string | null | undefined): Promise<{ code: string; staffCode: string; problem: string | null }> {
  const staffCode = `STAFF-${openId ?? "unknown"}`;
  const mine = await allWorkforceRowsForLogin(openId);
  if (mine.length === 1) return { code: mine[0]!.traineeCode, staffCode, problem: null };
  if (mine.length > 1) return { code: staffCode, staffCode, problem: `Your login is linked to ${mine.length} employee records (${mine.map(m => m.traineeCode).join(", ")}), so the Hub cannot tell which leave balance is yours. Ask HR to fix the link, then request leave again.` };
  return { code: staffCode, staffCode, problem: null };
}

/** The current calendar year in Cairo. */
function cairoYear(now = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric" }).format(now));
}

const leaveRouter = router({
  mine: agentProcedure.query(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return [];
    const { leaveRequests } = await import("../drizzle/schema");
    const { eq, desc } = await import("drizzle-orm");
    return db.select().from(leaveRequests).where(eq(leaveRequests.traineeCode, ctx.agent.traineeCode)).orderBy(desc(leaveRequests.createdAt));
  }),
  // Staff: one agent's requests (used by the HR profile page).
  myRequests: staffProcedure
    .input(z.object({ traineeCode: z.string() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { leaveRequests } = await import("../drizzle/schema");
      const { eq, desc } = await import("drizzle-orm");
      return db.select().from(leaveRequests).where(eq(leaveRequests.traineeCode, input.traineeCode)).orderBy(desc(leaveRequests.createdAt));
    }),
  listRequests: staffProcedure
    .input(z.object({ status: z.enum(["pending", "approved", "rejected", "cancelled"]).optional() }).optional())
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { leaveRequests } = await import("../drizzle/schema");
      const { eq, desc } = await import("drizzle-orm");
      if (input?.status) return db.select().from(leaveRequests).where(eq(leaveRequests.status, input.status)).orderBy(desc(leaveRequests.createdAt));
      return db.select().from(leaveRequests).orderBy(desc(leaveRequests.createdAt));
    }),
  // HR decides: classify the type + approve/reject. ONE transactional path (see db.decideLeaveRequest).
  decide: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({ id: z.number(), status: z.enum(["approved", "rejected"]), leaveType: z.enum(["casual", "annual", "unpaid"]).optional() }))
    .mutation(async ({ input, ctx }) => {
      const { decideLeaveRequest } = await import("./db");
      const { LEAVE_DEFAULTS } = await import("@shared/const");
      await assertNotOwnLeave(ctx.user, input.id);
      try {
        const r = await decideLeaveRequest({ id: input.id, decision: input.status, leaveType: input.leaveType, decidedBy: ctx.user.name ?? ctx.user.email ?? "admin", defaults: LEAVE_DEFAULTS });
        await auditEntry(ctx.user, input.status === "approved" ? "leave_approved" : "leave_rejected", "leave_request", String(input.id), JSON.stringify({ leaveType: input.leaveType, traineeCode: r.traineeCode, days: r.days }));
        return { ok: true, warnings: input.status === "approved" ? await leaveApprovalClashWarnings(input.id) : [] as string[] };
      } catch (e) {
        throw toTrpcError(e, "Failed to decide leave");
      }
    }),
  /** HR cancels a request. Cancelling an APPROVED casual/annual leave re-credits the days. */
  cancel: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const { cancelLeaveRequest } = await import("./db");
      try {
        const r = await cancelLeaveRequest({ id: input.id, cancelledBy: ctx.user.name ?? ctx.user.email ?? "admin" });
        await auditEntry(ctx.user, "leave_cancelled", "leave_request", String(input.id), JSON.stringify({ traineeCode: r.traineeCode, days: r.days, reCredited: r.wasApproved }));
        return { ok: true };
      } catch (e) {
        throw toTrpcError(e, "Failed to cancel leave");
      }
    }),
  /** Agent withdraws their OWN still-pending request. */
  cancelMine: agentProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const { cancelLeaveRequest } = await import("./db");
      try {
        await cancelLeaveRequest({ id: input.id, cancelledBy: ctx.agent.traineeCode, byAgent: ctx.agent.traineeCode });
        return { ok: true };
      } catch (e) {
        throw toTrpcError(e, "Failed to cancel leave");
      }
    }),
  listBalances: staffProcedure
    .input(z.object({ year: z.number().optional() }).optional())
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { leaveBalances } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const y = input?.year ?? new Date().getFullYear();
      return db.select().from(leaveBalances).where(eq(leaveBalances.year, y));
    }),
  // Admin: mass-add balances to ALL active agents (adds on top of existing totals)
  massAdd: roleProcedure("manager", "hr")
    .input(z.object({ casual: z.number().min(0), annual: z.number().min(0) }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq, and, sql, notInArray } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { leaveBalances, workforceAgents } = await import("../drizzle/schema");
      const year = new Date().getFullYear();
      // SAME set as leave.massSetBalances: every non-terminal employee (frozen /
      // on-notice agents are still employees and keep accruing), demo accounts
      // excluded — the two mass endpoints used to disagree on who exists.
      const { or: orOp2, isNull: isNull2, eq: eq2 } = await import("drizzle-orm");
      const agents = await db.select({ traineeCode: workforceAgents.traineeCode }).from(workforceAgents)
        .where(and(
          notInArray(workforceAgents.agentStatus, ["resigned", "terminated", "blacklisted"]),
          orOp2(isNull2(workforceAgents.isDemo), eq2(workforceAgents.isDemo, false)),
        ));
      let created = 0, updated = 0;
      for (const a of agents) {
        if (!a.traineeCode) continue;
        const ex = await db.select().from(leaveBalances).where(and(eq(leaveBalances.traineeCode, a.traineeCode), eq(leaveBalances.year, year))).limit(1);
        if (ex[0]) { await db.update(leaveBalances).set({ casualTotal: sql`${leaveBalances.casualTotal} + ${input.casual}`, annualTotal: sql`${leaveBalances.annualTotal} + ${input.annual}`, updatedAt: Date.now() }).where(eq(leaveBalances.id, ex[0].id)); updated++; }
        else { await db.insert(leaveBalances).values({ traineeCode: a.traineeCode, year, casualTotal: input.casual, annualTotal: input.annual, casualUsed: 0, annualUsed: 0, updatedAt: Date.now() }); created++; }
      }
      return { ok: true, created, updated };
    }),

  // ─── Leave Policy: per-client leave configuration ───────────────────────────
  getPolicy: staffProcedure
    .input(z.object({ clientId: z.number().int().positive().optional() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return null;
      const { leavePolicies } = await import("../drizzle/schema");
      const { eq, isNull } = await import("drizzle-orm");
      // If clientId given, look for client-specific policy; fall back to global (clientId IS NULL)
      if (input.clientId) {
        const [clientPolicy] = await db.select().from(leavePolicies).where(eq(leavePolicies.clientId, input.clientId)).limit(1);
        if (clientPolicy) return clientPolicy;
      }
      const [globalPolicy] = await db.select().from(leavePolicies).where(isNull(leavePolicies.clientId)).limit(1);
      return globalPolicy ?? null;
    }),

  setPolicy: adminProcedure
    .input(z.object({
      clientId: z.number().int().positive().nullable(),
      annualDays: z.number().int().min(0).max(365),
      casualDays: z.number().int().min(0).max(365),
      probationMonths: z.number().int().min(0).max(24).default(0),
      prorateEnabled: z.boolean().default(true),
      carryOverEnabled: z.boolean().default(false),
      carryOverMaxDays: z.number().int().min(0).max(365).default(0),
    }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { leavePolicies } = await import("../drizzle/schema");
      const { eq, isNull } = await import("drizzle-orm");
      const now = Date.now();
      const who = ctx.user?.name ?? ctx.user?.email ?? "unknown";
      const cond = input.clientId ? eq(leavePolicies.clientId, input.clientId) : isNull(leavePolicies.clientId);
      const [existing] = await db.select().from(leavePolicies).where(cond).limit(1);
      if (existing) {
        await db.update(leavePolicies).set({
          annualDays: input.annualDays, casualDays: input.casualDays,
          probationMonths: input.probationMonths, prorateEnabled: input.prorateEnabled,
          carryOverEnabled: input.carryOverEnabled, carryOverMaxDays: input.carryOverMaxDays,
          updatedAt: now, updatedBy: who,
        }).where(eq(leavePolicies.id, existing.id));
      } else {
        await db.insert(leavePolicies).values({
          clientId: input.clientId, annualDays: input.annualDays, casualDays: input.casualDays,
          probationMonths: input.probationMonths, prorateEnabled: input.prorateEnabled,
          carryOverEnabled: input.carryOverEnabled, carryOverMaxDays: input.carryOverMaxDays,
          updatedAt: now, updatedBy: who,
        });
      }
      await auditEntry(ctx.user, "leave_policy_update", "client", String(input.clientId ?? "global"),
        JSON.stringify({ annualDays: input.annualDays, casualDays: input.casualDays, probationMonths: input.probationMonths }));
      return { ok: true } as const;
    }),

  /** Seed year balances with optional proration based on agent join date.
   *  Uses the client's leave policy if available, otherwise LEAVE_DEFAULTS. */
  seedBalances: roleProcedure("hr", "manager")
    .input(z.object({
      clientId: z.number().int().positive().optional(),
      year: z.number().int().min(2020).max(2099).optional(),
      overwriteExisting: z.boolean().default(false),
    }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { leavePolicies, leaveBalances, workforceAgents, campaigns } = await import("../drizzle/schema");
      const { eq, and, notInArray, or: orOp, isNull: isNull2, inArray } = await import("drizzle-orm");
      const year = input.year ?? new Date().getFullYear();

      // Get policy: client-specific → global → LEAVE_DEFAULTS
      const { LEAVE_DEFAULTS } = await import("@shared/const");
      // Batch 35 (audit A09): ONE rule for every employee, whether one client or all are seeded —
      // their own client's policy, else the global policy, else the built-in defaults. (Seeding "all clients" used
      // to skip even a saved global policy and hand everyone 21 / 6.)
      type SeedPolicy = { annualDays: number; casualDays: number; prorateEnabled: boolean; probationMonths: number };
      const builtIn: SeedPolicy = { annualDays: LEAVE_DEFAULTS.annualTotal, casualDays: LEAVE_DEFAULTS.casualTotal, prorateEnabled: true, probationMonths: 0 };
      const allPolicies = await db.select().from(leavePolicies);
      const globalPolicy: SeedPolicy = allPolicies.find(p => p.clientId == null) ?? builtIn;
      const policyByClient = new Map<number, SeedPolicy>();
      for (const p of allPolicies) if (p.clientId != null) policyByClient.set(p.clientId, p);
      const allCampaigns = await db.select({ id: campaigns.id, clientId: campaigns.clientId }).from(campaigns);
      const clientByCampaign = new Map(allCampaigns.map(c => [c.id, c.clientId]));
      const policyFor = (campaignId: number | null | undefined): SeedPolicy => {
        const clientId = input.clientId ?? (campaignId != null ? clientByCampaign.get(campaignId) ?? null : null);
        return (clientId != null ? policyByClient.get(clientId) : undefined) ?? globalPolicy;
      };
      const headline = input.clientId ? policyFor(null) : globalPolicy;
      const annualDays = headline.annualDays, casualDays = headline.casualDays, prorateEnabled = headline.prorateEnabled;
      void isNull2;

      // Get agents — either for this client or all active agents
      let agentFilter = and(
        notInArray(workforceAgents.agentStatus, ["resigned", "terminated", "blacklisted"]),
        orOp(isNull2(workforceAgents.isDemo), eq(workforceAgents.isDemo, false)),
      );
      if (input.clientId) {
        const clientCamps = await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.clientId, input.clientId));
        if (clientCamps.length === 0) return { ok: true, created: 0, updated: 0, skipped: 0, blocked: [] as Array<{ traineeCode: string; why: string }> };
        agentFilter = and(agentFilter, inArray(workforceAgents.campaignId, clientCamps.map(c => c.id)));
      }
      const agents = await db.select({
        traineeCode: workforceAgents.traineeCode,
        createdAt: workforceAgents.createdAt,
        joinDate: workforceAgents.joinDate,
        campaignId: workforceAgents.campaignId,
      }).from(workforceAgents).where(agentFilter);

      // Batch 47: annual days HR approved to carry from last year are part of this year's allowance.
      const carried = await approvedCarryByCode(db, year - 1);
      // Batch 63 (re-audit F01): an overwrite may not cut into days already carried out of this year, nor drop
      // below the days already used. Such a person is left as they are and listed.
      const seedCarriedOut = await approvedCarryByCode(db, year);
      const { ledgerProblem: seedLedgerProblem } = await import("@shared/leaveCarryOver");
      const blocked: Array<{ traineeCode: string; why: string }> = [];
      let created = 0, updated = 0, skipped = 0;
      for (const a of agents) {
        if (!a.traineeCode) continue;
        const [existing] = await db.select().from(leaveBalances)
          .where(and(eq(leaveBalances.traineeCode, a.traineeCode), eq(leaveBalances.year, year))).limit(1);
        if (existing && !input.overwriteExisting) { skipped++; continue; }

        // Proration: if the employee JOINED in the seed year, prorate on the remaining months. Batch 35 (A09): the
        // employment date decides; the date the record was typed into the Hub is only a fallback when it is unknown
        // (a long-serving employee imported this month keeps their full allowance).
        const pol = policyFor(a.campaignId);
        const probationMonths = pol.probationMonths;
        let proratedAnnual = pol.annualDays;
        let proratedCasual = pol.casualDays;
        const startedAt = a.joinDate ?? a.createdAt;
        if (pol.prorateEnabled && startedAt) {
          const joinDate = new Date(typeof startedAt === "number" ? startedAt : Number(startedAt));
          if (joinDate.getFullYear() === year) {
            const joinMonth = joinDate.getMonth() + 1; // 1-based
            // Check probation: if probation months > remaining months, no leave eligible
            const remainingMonths = 12 - joinMonth + 1;
            if (probationMonths > 0 && remainingMonths <= probationMonths) {
              proratedAnnual = 0;
              proratedCasual = 0;
            } else {
              const eligibleMonths = remainingMonths - probationMonths;
              proratedAnnual = Math.ceil(pol.annualDays * eligibleMonths / 12);
              proratedCasual = Math.ceil(pol.casualDays * eligibleMonths / 12);
            }
          }
        }

        if (existing) {
          const newAnnual = proratedAnnual + (carried.get(a.traineeCode) ?? 0);
          const why = existing.annualUsed > newAnnual || existing.casualUsed > proratedCasual
            ? `Already used ${existing.annualUsed} annual and ${existing.casualUsed} casual days in ${year}; the new allowance (${newAnnual} annual, ${proratedCasual} casual) is lower than that.`
            : seedLedgerProblem({ year, annualTotal: newAnnual, annualUsed: existing.annualUsed, carriedOut: seedCarriedOut.get(a.traineeCode) ?? 0, carriedIn: carried.get(a.traineeCode) ?? 0 });
          if (why) { blocked.push({ traineeCode: a.traineeCode, why }); skipped++; continue; }
          await db.update(leaveBalances).set({
            casualTotal: proratedCasual, annualTotal: newAnnual, updatedAt: Date.now(),
          }).where(eq(leaveBalances.id, existing.id));
          updated++;
        } else {
          await db.insert(leaveBalances).values({
            traineeCode: a.traineeCode, year,
            casualTotal: proratedCasual, annualTotal: proratedAnnual + (carried.get(a.traineeCode) ?? 0),
            casualUsed: 0, annualUsed: 0, updatedAt: Date.now(),
          });
          created++;
        }
      }
      await auditEntry(ctx.user, "leave_seed_balances", "leave", String(input.clientId ?? "all"),
        JSON.stringify({ year, annualDays, casualDays, prorateEnabled, created, updated, skipped, blocked }));
      return { ok: true, created, updated, skipped, blocked };
    }),

  /** Batch 47: everyone's unused annual leave for a year, the most the policy lets HR carry, and what is approved. */
  /**
   * Batch 57 (re-audit N05, second half): leave that staff took under the old "STAFF-<login>" code. Batch 56 moved
   * NEW requests onto the employee record; this lists what is still on the old code so HR can move it across,
   * one person and one year at a time. Nothing is added up automatically.
   */
  staffBalances: roleProcedure("hr")
    .query(async () => {
      const { getDb } = await import("./db");
      const { leaveBalances, leaveRequests, workforceAgents, users } = await import("../drizzle/schema");
      const { like, inArray } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const [balances, requests, people, logins] = await Promise.all([
        db.select().from(leaveBalances).where(like(leaveBalances.traineeCode, "STAFF-%")),
        db.select({ id: leaveRequests.id, traineeCode: leaveRequests.traineeCode, startDate: leaveRequests.startDate, status: leaveRequests.status }).from(leaveRequests).where(like(leaveRequests.traineeCode, "STAFF-%")),
        db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, openId: workforceAgents.openId }).from(workforceAgents),
        db.select({ openId: users.openId, name: users.name }).from(users),
      ]);
      const staffBalances = balances.filter(b => b.traineeCode.startsWith("STAFF-"));
      const staffRequests = requests.filter(r => r.traineeCode.startsWith("STAFF-"));
      const keys = new Set<string>([...staffBalances.map(b => `${b.traineeCode}|${b.year}`), ...staffRequests.map(r => `${r.traineeCode}|${String(r.startDate).slice(0, 4)}`)]);
      const employeeCodes = Array.from(new Set(people.filter(p => p.openId).map(p => p.traineeCode)));
      const employeeBalances = employeeCodes.length ? await db.select().from(leaveBalances).where(inArray(leaveBalances.traineeCode, employeeCodes)) : [];
      const out = Array.from(keys).map(key => {
        const [staffCode, yearText] = key.split("|") as [string, string];
        const year = Number(yearText);
        const openId = staffCode.slice("STAFF-".length);
        const linked = people.filter(p => p.openId === openId);
        const old = staffBalances.find(b => b.traineeCode === staffCode && b.year === year) ?? null;
        const mine = staffRequests.filter(r => r.traineeCode === staffCode && String(r.startDate).slice(0, 4) === yearText);
        const employee = linked.length === 1 ? linked[0]! : null;
        const target = employee ? employeeBalances.find(b => b.traineeCode === employee.traineeCode && b.year === year) ?? null : null;
        return {
          staffCode, year,
          name: logins.find(u => u.openId === openId)?.name ?? employee?.fullName ?? null,
          link: (linked.length === 1 ? "one" : linked.length === 0 ? "none" : "many") as "one" | "none" | "many",
          employeeCode: employee?.traineeCode ?? null,
          linkedCodes: linked.map(p => p.traineeCode),
          old: old ? { casualTotal: old.casualTotal, casualUsed: old.casualUsed, annualTotal: old.annualTotal, annualUsed: old.annualUsed } : null,
          target: target ? { casualTotal: target.casualTotal, casualUsed: target.casualUsed, annualTotal: target.annualTotal, annualUsed: target.annualUsed } : null,
          requests: mine.length, pendingRequests: mine.filter(r => r.status === "pending").length,
        };
      })
        // A line is finished when no used days and no requests remain on the old code.
        .filter(r => (r.old?.casualUsed ?? 0) + (r.old?.annualUsed ?? 0) > 0 || r.requests > 0)
        .sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")) || a.year - b.year);
      return out;
    }),

  /** Move one person's old staff leave for one year onto their employee record. HR confirms the days to add. */
  mergeStaffBalance: roleProcedure("hr")
    .input(z.object({ staffCode: z.string().regex(/^STAFF-.+/), year: z.number().int().min(2020).max(2100), addCasualUsed: z.number().int().min(0).max(366), addAnnualUsed: z.number().int().min(0).max(366) }))
    .mutation(async ({ input, ctx }) => {
      const { getDb, carriedDays } = await import("./db");
      const { leaveBalances, leaveRequests } = await import("../drizzle/schema");
      const { ledgerProblem } = await import("@shared/leaveCarryOver");
      const { and, eq, inArray } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const openId = input.staffCode.slice("STAFF-".length);
      if (ctx.user.role !== "owner" && openId === ctx.user.openId) throw new TRPCError({ code: "FORBIDDEN", message: "You cannot move your own leave balance. Ask another HR user or the owner." });
      const linked = await allWorkforceRowsForLogin(openId);
      if (linked.length === 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No employee record is linked to this login, so there is nothing to move the leave to." });
      if (linked.length > 1) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `This login is linked to ${linked.length} employee records (${linked.map(l => l.traineeCode).join(", ")}). Fix the link first.` });
      const employee = linked[0]!;
      const result = await db.transaction(async (tx) => {
        const [old] = await tx.select().from(leaveBalances).where(and(eq(leaveBalances.traineeCode, input.staffCode), eq(leaveBalances.year, input.year))).for("update").limit(1);
        const [target] = await tx.select().from(leaveBalances).where(and(eq(leaveBalances.traineeCode, employee.traineeCode), eq(leaveBalances.year, input.year))).for("update").limit(1);
        const oldCasual = old?.casualUsed ?? 0, oldAnnual = old?.annualUsed ?? 0;
        if (input.addCasualUsed > oldCasual || input.addAnnualUsed > oldAnnual) {
          throw new TRPCError({ code: "BAD_REQUEST", message: `The old balance shows ${oldCasual} casual and ${oldAnnual} annual day(s) used in ${input.year}. You cannot move more than that.` });
        }
        // Batch 63 (re-audit F05): a request that runs across the year end belongs to BOTH years. Moving one year
        // took the whole request with it, so cancelling it later refunded the wrong balance. Such a request is
        // refused here with what to do; a request inside one year moves as before.
        const { leaveDatesOf } = await import("./leaveDates");
        const allOld = await tx.select().from(leaveRequests).where(eq(leaveRequests.traineeCode, input.staffCode));
        const yearsOf = (r: (typeof allOld)[number]) => Array.from(new Set(leaveDatesOf(r as never).map(d => d.slice(0, 4))));
        const crossing = allOld.filter(r => r.traineeCode === input.staffCode && r.status !== "rejected" && r.status !== "cancelled" && yearsOf(r).length > 1 && yearsOf(r).includes(String(input.year)));
        if (crossing.length) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${crossing.length} leave request(s) on the old code run across the year end (${crossing.map(r => `${r.startDate} to ${r.endDate}`).join("; ")}). Moving one year would split the request from the balance that paid for it. Cancel and re-enter it as two requests (one per year), or ask the owner to move both years together.` });
        }
        const adding = input.addCasualUsed + input.addAnnualUsed > 0;
        if (adding && !target) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${employee.traineeCode} has no leave balance for ${input.year} yet. Create it on the Balances tab first, then move the days.` });
        if (adding && target) {
          const casualUsed = target.casualUsed + input.addCasualUsed, annualUsed = target.annualUsed + input.addAnnualUsed;
          if (casualUsed > target.casualTotal || annualUsed > target.annualTotal) {
            throw new TRPCError({ code: "BAD_REQUEST", message: `That would make ${employee.traineeCode} use ${casualUsed} of ${target.casualTotal} casual and ${annualUsed} of ${target.annualTotal} annual days in ${input.year} — more than the allowance. Raise the allowance first, or move fewer days.` });
          }
          const [carriedIn, carriedOut] = await Promise.all([carriedDays(tx as never, employee.traineeCode, input.year - 1), carriedDays(tx as never, employee.traineeCode, input.year)]);
          const problem = ledgerProblem({ year: input.year, annualTotal: target.annualTotal, annualUsed, carriedOut, carriedIn });
          if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
          await tx.update(leaveBalances).set({ casualUsed, annualUsed, updatedAt: Date.now() }).where(eq(leaveBalances.id, target.id));
        }
        if (old) await tx.update(leaveBalances).set({ casualUsed: 0, annualUsed: 0, updatedAt: Date.now() }).where(eq(leaveBalances.id, old.id));
        // The requests of that year follow the person: history stays readable in one place, and a pending one is
        // decided against the employee balance.
        const moved = (await tx.select({ id: leaveRequests.id, startDate: leaveRequests.startDate }).from(leaveRequests).where(eq(leaveRequests.traineeCode, input.staffCode)))
          .filter(r => String(r.startDate).slice(0, 4) === String(input.year)).map(r => r.id);
        if (moved.length) await tx.update(leaveRequests).set({ traineeCode: employee.traineeCode, workforceAgentId: employee.id }).where(inArray(leaveRequests.id, moved));
        return { oldCasual, oldAnnual, moved: moved.length, before: target ? { casualUsed: target.casualUsed, annualUsed: target.annualUsed } : null };
      });
      const warnings: string[] = [];
      const dropped = (result.oldCasual - input.addCasualUsed) + (result.oldAnnual - input.addAnnualUsed);
      if (dropped > 0) warnings.push(`${dropped} day(s) used on the old balance were NOT added to ${employee.traineeCode} (${result.oldCasual - input.addCasualUsed} casual, ${result.oldAnnual - input.addAnnualUsed} annual). The old balance is now cleared, so they are no longer counted anywhere.`);
      await auditEntry(ctx.user, "staff_leave_balance_moved", "agent", employee.traineeCode, JSON.stringify({ staffCode: input.staffCode, year: input.year, added: { casual: input.addCasualUsed, annual: input.addAnnualUsed }, oldUsed: { casual: result.oldCasual, annual: result.oldAnnual }, before: result.before, requestsMoved: result.moved }));
      return { ok: true, employeeCode: employee.traineeCode, requestsMoved: result.moved, warnings };
    }),

  carryOverList: roleProcedure("hr", "manager")
    .input(z.object({ fromYear: z.number().int().min(2020).max(2099) }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return { fromYear: input.fromYear, toYear: input.fromYear + 1, rows: [] };
      const { leaveBalances, leavePolicies, workforceAgents, campaigns } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const { unusedAnnual, carryLimit } = await import("@shared/leaveCarryOver");
      const [balances, policies, people, camps, carried] = await Promise.all([
        db.select().from(leaveBalances).where(eq(leaveBalances.year, input.fromYear)),
        db.select().from(leavePolicies),
        db.select({ traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, employeeType: workforceAgents.employeeType, campaignId: workforceAgents.campaignId, agentStatus: workforceAgents.agentStatus, isDemo: workforceAgents.isDemo }).from(workforceAgents),
        db.select({ id: campaigns.id, clientId: campaigns.clientId }).from(campaigns),
        approvedCarryByCode(db, input.fromYear),
      ]);
      const clientOf = new Map(camps.map(c => [c.id, c.clientId]));
      const globalPolicy = policies.find(p => p.clientId == null) ?? null;
      const balanceOf = new Map(balances.map(b => [b.traineeCode, b]));
      const rows = people
        .filter(p => p.traineeCode && !p.isDemo && !["resigned", "terminated", "blacklisted"].includes(String(p.agentStatus ?? "")))
        .map(p => {
          const clientId = p.campaignId != null ? clientOf.get(p.campaignId) ?? null : null;
          const policy = (clientId != null ? policies.find(x => x.clientId === clientId) : undefined) ?? globalPolicy;
          const unused = unusedAnnual(balanceOf.get(p.traineeCode));
          return {
            traineeCode: p.traineeCode, fullName: p.fullName, employeeType: p.employeeType,
            hasBalance: balanceOf.has(p.traineeCode), unused, limit: carryLimit(unused, policy),
            policyAllows: !!policy?.carryOverEnabled, approved: carried.has(p.traineeCode) ? carried.get(p.traineeCode)! : null,
          };
        })
        .filter(r => r.unused > 0 || r.approved != null)
        .sort((a, b) => String(a.fullName ?? "").localeCompare(String(b.fullName ?? "")));
      return { fromYear: input.fromYear, toYear: input.fromYear + 1, rows };
    }),

  /** Batch 47: HR approves how many unused annual days one person carries into the next year. Nothing carries
   *  without this. Approving again replaces the number; 0 removes it. The next year's allowance moves with it. */
  approveCarryOver: roleProcedure("hr", "manager")
    .input(z.object({ traineeCode: z.string().min(1).max(100), fromYear: z.number().int().min(2020).max(2099), days: z.number().int().min(0).max(365) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { leaveBalances, leaveCarryOvers, leavePolicies, workforceAgents, campaigns } = await import("../drizzle/schema");
      const { eq, and, isNull } = await import("drizzle-orm");
      const { unusedAnnual, carryProblem } = await import("@shared/leaveCarryOver");
      // Batch 49 (audit N06): only a year that has ENDED can be carried. Approving early let the same days be used
      // in December and still arrive in January. Removing an approval (0 days) is always allowed.
      if (input.days > 0 && input.fromYear >= cairoYear()) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Carry-over for ${input.fromYear} can be approved from 1 January ${input.fromYear + 1}, when the year's leave is final.` });
      }
      const [person] = await db.select({ traineeCode: workforceAgents.traineeCode, campaignId: workforceAgents.campaignId, openId: workforceAgents.openId })
        .from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1);
      if (!person) throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found" });
      if (person.openId && person.openId === ctx.user?.openId && ctx.user?.role !== "owner") {
        throw new TRPCError({ code: "FORBIDDEN", message: "You cannot approve your own carry-over. Ask another HR or the owner." });
      }
      let clientId: number | null = null;
      if (person.campaignId != null) {
        const [camp] = await db.select({ clientId: campaigns.clientId }).from(campaigns).where(eq(campaigns.id, person.campaignId)).limit(1);
        clientId = camp?.clientId ?? null;
      }
      const [clientPolicy] = clientId != null ? await db.select().from(leavePolicies).where(eq(leavePolicies.clientId, clientId)).limit(1) : [];
      const [globalPolicy] = clientPolicy ? [clientPolicy] : await db.select().from(leavePolicies).where(isNull(leavePolicies.clientId)).limit(1);
      const policy = clientPolicy ?? globalPolicy ?? null;
      const result = await db.transaction(async tx => {
        const [from] = await tx.select().from(leaveBalances).where(and(eq(leaveBalances.traineeCode, input.traineeCode), eq(leaveBalances.year, input.fromYear))).for("update").limit(1);
        const unused = unusedAnnual(from);
        const problem = carryProblem(input.days, unused, policy);
        if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
        const [existing] = await tx.select().from(leaveCarryOvers).where(and(eq(leaveCarryOvers.traineeCode, input.traineeCode), eq(leaveCarryOvers.fromYear, input.fromYear))).for("update").limit(1);
        const before = existing?.days ?? 0;
        const delta = input.days - before;
        // The next year's allowance follows the approval when that year has already been set up. If it has not,
        // the days are added when its balances are seeded.
        const [next] = await tx.select().from(leaveBalances).where(and(eq(leaveBalances.traineeCode, input.traineeCode), eq(leaveBalances.year, input.fromYear + 1))).for("update").limit(1);
        if (next && delta !== 0) {
          const total = next.annualTotal + delta;
          if (total < next.annualUsed) throw new TRPCError({ code: "BAD_REQUEST", message: `They have already used ${next.annualUsed} annual days in ${input.fromYear + 1}; lowering the carry-over to ${input.days} would leave them below that.` });
          // Batch 63 (re-audit F01): a three-year chain. Taking days back from next year must not leave next
          // year short of what IT has already carried on to the year after.
          if (delta < 0) {
            const { carriedDays } = await import("./db");
            const { ledgerProblem } = await import("@shared/leaveCarryOver");
            const onward = await carriedDays(tx as never, input.traineeCode, input.fromYear + 1);
            const chain = ledgerProblem({ year: input.fromYear + 1, annualTotal: total, annualUsed: next.annualUsed, carriedOut: onward, carriedIn: input.days });
            if (chain) throw new TRPCError({ code: "BAD_REQUEST", message: chain });
          }
          await tx.update(leaveBalances).set({ annualTotal: total, updatedAt: Date.now() }).where(eq(leaveBalances.id, next.id));
        }
        const now = Date.now();
        const who = { approvedByName: ctx.user?.name ?? ctx.user?.email ?? null, approvedByOpenId: ctx.user?.openId ?? null };
        if (input.days === 0) { if (existing) await tx.delete(leaveCarryOvers).where(eq(leaveCarryOvers.id, existing.id)); }
        else if (existing) await tx.update(leaveCarryOvers).set({ days: input.days, unusedAtApproval: unused, ...who, updatedAt: now }).where(eq(leaveCarryOvers.id, existing.id));
        else await tx.insert(leaveCarryOvers).values({ traineeCode: input.traineeCode, fromYear: input.fromYear, days: input.days, unusedAtApproval: unused, ...who, createdAt: now, updatedAt: now });
        return { before, unused, addedToNextYear: next ? delta : 0, nextYearReady: !!next };
      });
      await auditEntry(ctx.user, "leave_carry_over_approve", "leave", input.traineeCode, JSON.stringify({ fromYear: input.fromYear, days: input.days, ...result }));
      return { ok: true, ...result };
    }),
});

// ═══ EXIT PROCESS — required checklist before an agent is archived ═══
const exitRouter = router({
  get: staffProcedure
    .input(z.object({ traineeCode: z.string() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return null;
      const { exitProcess } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const rows = await db.select().from(exitProcess).where(eq(exitProcess.traineeCode, input.traineeCode)).limit(1);
      return rows[0] ?? null;
    }),
  // List all agents settled but not yet archived (exit checklist pending)
  pendingChecklist: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return [];
    const { workforceAgents, exitProcess } = await import("../drizzle/schema");
    const { inArray } = await import("drizzle-orm");
    const agents = await db.select({
      traineeCode: workforceAgents.traineeCode,
      fullName: workforceAgents.fullName,
      agentStatus: workforceAgents.agentStatus,
      salarySettled: workforceAgents.salarySettled,
      crdts: workforceAgents.crdts,
    }).from(workforceAgents)
      // Blacklisted leavers can be owed money too — all three terminal statuses
      // go through the same Settle & Exit flow (matches Operations' banner).
      .where(inArray(workforceAgents.agentStatus, ["resigned", "terminated", "blacklisted"]));
    if (!agents.length) return [];
    const settled = agents.filter(a => a.salarySettled);
    if (!settled.length) return [];
    const codes = settled.map(a => a.traineeCode);
    const eps = await db.select().from(exitProcess).where(inArray(exitProcess.traineeCode, codes));
    const epMap = new Map(eps.map(e => [e.traineeCode, e]));
    return settled
      .filter(a => {
        const ep = epMap.get(a.traineeCode);
        return !ep || !ep.completedAt;
      })
      .map(a => ({ ...a, exitProcess: epMap.get(a.traineeCode) ?? null }));
  }),
  // List all agents pending settlement (separated but not yet salary-settled)
  pendingSettlement: staffProcedure.query(async () => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return [];
    const { workforceAgents, exitProcess } = await import("../drizzle/schema");
    const { eq, inArray, or, isNull } = await import("drizzle-orm");
    const agents = await db.select({
      traineeCode: workforceAgents.traineeCode,
      fullName: workforceAgents.fullName,
      agentStatus: workforceAgents.agentStatus,
      salarySettled: workforceAgents.salarySettled,
    }).from(workforceAgents)
      // Same three terminal statuses as pendingChecklist / the Dashboard count.
      .where(inArray(workforceAgents.agentStatus, ["resigned", "terminated", "blacklisted"]));
    if (!agents.length) return [];
    const codes = agents.map(a => a.traineeCode);
    const eps = await db.select().from(exitProcess).where(inArray(exitProcess.traineeCode, codes));
    const epMap = new Map(eps.map(e => [e.traineeCode, e]));
    return agents
      .filter(a => !a.salarySettled)
      .map(a => ({ ...a, exitProcess: epMap.get(a.traineeCode) ?? null }));
  }),
  // Mark salary settled (BEFORE checklist — step 2 in lifecycle)
  // Batch 67 (owner decision 11 Dec 2026): the operations manager handles an exit "like HR" — checklist, settled, archive.
  markSettled: roleProcedure("finance", "hr", "manager", "ops_manager")
    .input(z.object({ traineeCode: z.string(), settled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { settleAgent } = await import("./db");
      await settleAgent(input.traineeCode, input.settled);
      await auditEntry(ctx.user, input.settled ? "mark_settled" : "mark_unsettled", "agent", input.traineeCode, undefined);
      return { ok: true };
    }),
  upsert: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({
      traineeCode: z.string(),
      exitType: z.enum(["resignation", "termination", "contract_end"]).optional(),
      exitInterview: z.boolean().optional(), clearance: z.boolean().optional(),
      assetsReturned: z.boolean().optional(), lastWorkingDay: z.string().optional(),
      settlementDone: z.boolean().optional(), notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { exitProcess } = await import("../drizzle/schema");
      const { traineeCode, settlementDone: _ignoreSettle2, ...rest } = input;
      // settlementDone is written ONLY through settleAgent (markSettled).
      void _ignoreSettle2;
      const now = Date.now();
      const ex = await db.select().from(exitProcess).where(eq(exitProcess.traineeCode, traineeCode)).limit(1);
      if (ex[0]) await db.update(exitProcess).set({ ...rest, updatedAt: now }).where(eq(exitProcess.traineeCode, traineeCode));
      else await db.insert(exitProcess).values({ traineeCode, ...rest, updatedAt: now });
      // Batch 10 (HR-19): the checklist's last working day is the one the scheduled exit uses — keep them equal.
      if (input.lastWorkingDay) await syncScheduledExitDay(traineeCode, input.lastWorkingDay);
      return { ok: true };
    }),
  // Archive: requires salary settled AND checklist complete (interview, clearance, assets, last day)
  archive: roleProcedure("hr", "manager", "ops_manager")
    .input(z.object({ traineeCode: z.string() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { exitProcess, workforceAgents, candidates } = await import("../drizzle/schema");
      const rows = await db.select().from(exitProcess).where(eq(exitProcess.traineeCode, input.traineeCode)).limit(1);
      const ep = rows[0];
      if (!ep?.settlementDone) throw new TRPCError({ code: "BAD_REQUEST", message: "Salary must be settled before archiving." });
      const checklistComplete = ep.exitType && ep.exitInterview && ep.clearance && ep.assetsReturned && ep.lastWorkingDay;
      if (!checklistComplete) throw new TRPCError({ code: "BAD_REQUEST", message: "Exit checklist incomplete — finish all items (type, interview, clearance, assets, last day) before archiving." });
      // Mark agent as archived in workforce (keep row, just mark completedAt)
      const ag = (await db.select().from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1))[0];
      // Batch 10 (HR-06): only a leaver can be archived.
      if (!ag || !["resigned", "terminated", "blacklisted"].includes(ag.agentStatus ?? "")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Only someone who has left (resigned / terminated / blacklisted) can be archived." });
      }
      await db.update(exitProcess).set({ completedAt: Date.now(), updatedAt: Date.now() }).where(eq(exitProcess.traineeCode, input.traineeCode));
      if (ag?.candidateId) {
        try { await db.update(candidates).set({ status: ag.agentStatus as "resigned" | "terminated" }).where(eq(candidates.id, ag.candidateId)); } catch (e) { console.warn("[Separation] Failed to update candidates table:", e instanceof Error ? e.message : e); }
      }
      return { ok: true };
    }),
  /** Transfer an agent to a different campaign (and thus potentially a different client) */
  transferCampaign: roleProcedure("hr")
    .input(z.object({
      traineeCode: z.string().min(1),
      campaignId: z.number().int().positive(),
      /** For position-based clients (e.g. Quantum) — also update the agent's jobTitle */
      jobTitle: z.string().min(1).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { updateWorkforceAgent, getDb } = await import("./db");
      // The target campaign must exist — otherwise the agent is orphaned and loses AUX/time-tracking access.
      const target = await getCampaignById(input.campaignId);
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Target campaign not found" });
      // AP-07: only someone who exists and is still employed can be transferred.
      const moving = await getWorkforceAgentByCode(input.traineeCode);
      if (!moving) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
      if (isTerminalStatusValue(moving.agentStatus)) throw new TRPCError({ code: "BAD_REQUEST", message: `${moving.fullName} is ${moving.agentStatus} and cannot be transferred.` });
      // Position-based target client: a position from its managed list is REQUIRED; moving to a campaign-based
      // client clears any old position.
      let targetPositionBased = false;
      {
        const dbp = await getDb();
        if (dbp && target.clientId) {
          const { clients, clientPositions } = await import("../drizzle/schema");
          const { eq, and, sql: sqlOp } = await import("drizzle-orm");
          const [cl] = await dbp.select({ positionBased: clients.positionBased, name: clients.name }).from(clients).where(eq(clients.id, target.clientId)).limit(1);
          targetPositionBased = !!cl?.positionBased;
          if (targetPositionBased) {
            if (!input.jobTitle?.trim()) throw new TRPCError({ code: "BAD_REQUEST", message: `${cl?.name} is position-based — pick a position.` });
            const [pos] = await dbp.select({ id: clientPositions.id }).from(clientPositions)
              .where(and(eq(clientPositions.clientId, target.clientId), eq(clientPositions.isActive, true), sqlOp`LOWER(${clientPositions.name}) = LOWER(${input.jobTitle.trim()})`)).limit(1);
            if (!pos) throw new TRPCError({ code: "BAD_REQUEST", message: `"${input.jobTitle}" is not in ${cl?.name}'s position list.` });
          }
        }
      }
      // Batch 52: only Apello agents hold a CRDTS — a transfer to any other client releases the number.
      const transferWarnings: string[] = [];
      let releaseCrdts = false;
      {
        const dbc = await getDb();
        const oldCrdts = String(moving.crdts ?? "").trim();
        if (dbc && oldCrdts && moving.campaignId !== input.campaignId) {
          const { allowed, clientName } = await (await import("./crdtsRules")).crdtsAllowedForCampaign(dbc, input.campaignId);
          if (allowed === "no") {
            releaseCrdts = true;
            transferWarnings.push(`CRDTS ${oldCrdts} was removed from ${moving.fullName}: only Apello agents have one, and they are now on ${clientName}.`);
          }
        }
      }
      const transferNumbers: { by?: string | null; changes?: import("./crdtsOwnership").NumberChanges } = { by: ctx.user?.name ?? ctx.user?.email ?? null };
      await updateWorkforceAgent(input.traineeCode, {
        campaignId: input.campaignId,
        jobTitle: targetPositionBased ? input.jobTitle!.trim() : "",
        ...(releaseCrdts ? { crdts: null as unknown as string } : {}),
      }, transferNumbers);
      for (const m of transferNumbers.changes?.messages ?? []) transferWarnings.push(m);
      // Keep presence in step so the directory shows the new campaign immediately.
      const db = await getDb();
      if (db) {
        const { agentPresence } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        await db.update(agentPresence).set({ campaignId: input.campaignId }).where(eq(agentPresence.traineeCode, input.traineeCode));
      }
      invalidateAgentSessionCache(input.traineeCode);
      // AP-07: the move shows in the person's assignment history, like a campaign change made from Operations.
      if (db && moving.campaignId !== input.campaignId) {
        try {
          const { assignmentHistory } = await import("../drizzle/schema");
          const previous = moving.campaignId ? (await getCampaignById(moving.campaignId))?.name ?? String(moving.campaignId) : null;
          await db.insert(assignmentHistory).values({ traineeCode: input.traineeCode, changeType: "campaign", previousValue: previous, newValue: target.name ?? String(input.campaignId), changedBy: ctx.user?.name ?? ctx.user?.email ?? "HR", changedAt: Date.now() });
        } catch (e) { console.error("[AssignmentHistory] transfer not logged:", e); }
      }
      await auditEntry(ctx.user, "transfer_campaign", "agent", input.traineeCode, JSON.stringify({ campaignId: input.campaignId, jobTitle: input.jobTitle }), { before: { campaignId: moving.campaignId ?? null, ...(releaseCrdts ? { crdts: moving.crdts ?? null } : {}) } });
      return { ok: true, warnings: transferWarnings };
    }),
});

const sessionRouter = router({
  list: adminProcedure.query(async ({ ctx }) => {
    const { listSessionLogs } = await import("./sessionLog");
    return listSessionLogs();
  }),
  revoke: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const { revokeSessionLog, getSessionLogById } = await import("./sessionLog");
      const row = await getSessionLogById(input.id);
      await revokeSessionLog(input.id, ctx.user.name || ctx.user.openId);
      // Actually enforce it: every Hub token that user holds dies now.
      if (row?.userId) {
        const { getDb } = await import("./db");
        const db = await getDb();
        if (db) {
          const { users } = await import("../drizzle/schema");
          const { eq } = await import("drizzle-orm");
          await db.update(users).set({ sessionsRevokedAt: Date.now() }).where(eq(users.openId, row.userId));
        }
      }
      await auditEntry(ctx.user, "revoke_session", "user", row?.userId ?? String(input.id), "{}");
      return { ok: true } as const;
    }),
});

// ─── Clients Router ───────────────────────────────────────────────────────────
const clientsRouter = router({
  list: staffProcedure.query(() => listClients()),

  /**
   * Batch 9: the Client/Campaign picker can choose a client that has no campaign yet. On save the form
   * asks for that client's campaign; one is created (named after the client) if none exists. Same roles
   * that can create a campaign or add an agent.
   */
  ensureCampaign: staffProcedure
    .input(z.object({ clientId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      const { ensureClientCampaign } = await import("./db");
      const r = await ensureClientCampaign(input.clientId);
      if (!r) throw new TRPCError({ code: "NOT_FOUND", message: "Client not found." });
      if (r.created) {
        await auditEntry(ctx.user, "create_default_campaign", "campaign", String(r.campaignId),
          JSON.stringify({ clientId: input.clientId }), { after: { campaignId: r.campaignId, clientId: input.clientId } });
      }
      return r;
    }),

  create: roleProcedure("manager")
    .input(z.object({
      name: z.string().min(1),
      shortCode: z.string().min(1).max(20),
      colorHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
    }))
    .mutation(({ input }) => createClient(input)),

  update: roleProcedure("manager")
    .input(z.object({
      id: z.number().int().positive(),
      name: z.string().min(1).optional(),
      shortCode: z.string().min(1).max(20).optional(),
      colorHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
      isActive: z.boolean().optional(),
      timeTrackingEnabled: z.boolean().optional(),
      positionBased: z.boolean().optional(),
    }))
    .mutation(({ input }) => { const { id, ...rest } = input; return updateClient(id, rest); }),

  /**
   * Batch 7: delete a client. Manager (owner/admin always). Refused while any of its campaigns still has
   * ACTIVE agents — move them first. Its campaigns are kept (unassigned) so their history stays intact;
   * its managed positions are removed. Audited with the full before-state.
   */
  delete: roleProcedure("manager")
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { clients: clT, campaigns: caT, clientPositions: cpT, workforceAgents: waT, teams: teamsT } = await import("../drizzle/schema");
      const { eq, and, or, asc, inArray, sql: rawSql } = await import("drizzle-orm");
      const result = await db.transaction(async (tx) => {
        const [client] = await tx.select().from(clT).where(eq(clT.id, input.id)).for("update").limit(1);
        if (!client) throw new TRPCError({ code: "NOT_FOUND", message: "Client not found" });
        const camps = await tx.select({ id: caT.id, name: caT.name }).from(caT)
          .where(eq(caT.clientId, input.id)).orderBy(asc(caT.id)).for("update");
        // Current read after parent locks: all teams count, including inactive/empty ones and stale client links.
        const [team] = await tx.select({ id: teamsT.id }).from(teamsT)
          .where(camps.length
            ? or(eq(teamsT.clientId, input.id), inArray(teamsT.campaignId, camps.map(c => c.id)))
            : eq(teamsT.clientId, input.id))
          .for("update").limit(1);
        if (team) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${client.name} still has teams linked to it or its campaigns. Move or delete all teams before deleting the client.` });
        if (camps.length) {
          const [{ n }] = await tx.select({ n: rawSql<number>`count(*)` }).from(waT)
            .where(and(inArray(waT.campaignId, camps.map(c => c.id)), eq(waT.agentStatus, "active")));
          if (Number(n) > 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${client.name} still has ${n} active agent(s) in its campaigns. Move them to another campaign first.` });
          await tx.update(caT).set({ clientId: null } as never).where(eq(caT.clientId, input.id));
        }
        const positions = await tx.select().from(cpT).where(eq(cpT.clientId, input.id));
        await tx.delete(cpT).where(eq(cpT.clientId, input.id));
        await tx.delete(clT).where(eq(clT.id, input.id));
        return { client, campaigns: camps, positions };
      });
      await auditEntry(ctx.user, "client_delete", "client", String(input.id), JSON.stringify({ name: result.client.name, campaignsUnassigned: result.campaigns.length }), { before: result });
      return { ok: true, campaignsUnassigned: result.campaigns.length };
    }),

  // The existing role guard matches team-write roles (owner/admin are included by roleProcedure).
  assignCampaign: roleProcedure("manager", "ops_manager", "hr")
    .input(z.object({
      campaignId: z.number().int().positive(),
      clientId: z.number().int().positive().nullable(),
    }))
    .mutation(({ input }) => assignCampaignToClient(input.campaignId, input.clientId)),

  // ─── Positions / roles per client (Quantum) ────────────────────────────────
  /** Positions of one client, with live headcount per position (demo agents excluded). */
  positions: staffProcedure
    .input(z.object({ clientId: z.number().int().positive(), includeInactive: z.boolean().optional() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { clientPositions, workforceAgents, campaigns } = await import("../drizzle/schema");
      const { eq, and, or, isNull, asc } = await import("drizzle-orm");
      const rows = await db.select().from(clientPositions)
        .where(input.includeInactive ? eq(clientPositions.clientId, input.clientId) : and(eq(clientPositions.clientId, input.clientId), eq(clientPositions.isActive, true)))
        .orderBy(asc(clientPositions.sortOrder), asc(clientPositions.name));
      const agents = await db.select({ jobTitle: workforceAgents.jobTitle, isActive: workforceAgents.isActive, agentStatus: workforceAgents.agentStatus })
        .from(workforceAgents).innerJoin(campaigns, eq(campaigns.id, workforceAgents.campaignId))
        .where(and(eq(campaigns.clientId, input.clientId), or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false))));
      const count = new Map<string, number>();
      for (const a of agents) {
        if (!a.isActive || (a.agentStatus && a.agentStatus !== "active")) continue;
        const k = (a.jobTitle ?? "").trim().toLowerCase();
        count.set(k, (count.get(k) ?? 0) + 1);
      }
      return rows.map(r => ({ ...r, headcount: count.get(r.name.trim().toLowerCase()) ?? 0 }));
    }),

  createPosition: roleProcedure("manager", "ops_manager", "hr")
    .input(z.object({ clientId: z.number().int().positive(), name: z.string().trim().min(1).max(150), targetHeadcount: z.number().int().min(0).nullable().optional() }))
    .mutation(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { clientPositions } = await import("../drizzle/schema");
      const { eq, and, sql: sqlOp } = await import("drizzle-orm");
      const [dup] = await db.select({ id: clientPositions.id, isActive: clientPositions.isActive }).from(clientPositions)
        .where(and(eq(clientPositions.clientId, input.clientId), sqlOp`LOWER(${clientPositions.name}) = LOWER(${input.name})`)).limit(1);
      if (dup) {
        if (!dup.isActive) { await db.update(clientPositions).set({ isActive: true, name: input.name }).where(eq(clientPositions.id, dup.id)); return { id: dup.id, reactivated: true }; }
        throw new TRPCError({ code: "CONFLICT", message: `Position "${input.name}" already exists for this client.` });
      }
      const [ins] = await db.insert(clientPositions).values({ clientId: input.clientId, name: input.name, targetHeadcount: input.targetHeadcount ?? null, createdAt: Date.now() }).$returningId();
      await auditEntry(ctx.user, "create_position", "client_position", String(ins.id), JSON.stringify(input));
      return { id: ins.id, reactivated: false };
    }),

  /** Rename / retarget / deactivate. Renaming cascades to every agent of that client holding the old title. */
  updatePosition: roleProcedure("manager", "ops_manager", "hr")
    .input(z.object({ id: z.number().int().positive(), name: z.string().trim().min(1).max(150).optional(), targetHeadcount: z.number().int().min(0).nullable().optional(), isActive: z.boolean().optional(), sortOrder: z.number().int().optional() }))
    .mutation(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { clientPositions, workforceAgents, campaigns } = await import("../drizzle/schema");
      const { eq, and, inArray, sql: sqlOp } = await import("drizzle-orm");
      const [row] = await db.select().from(clientPositions).where(eq(clientPositions.id, input.id)).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Position not found" });
      const patch: Partial<typeof row> = {};
      if (input.name !== undefined && input.name !== row.name) {
        const [dup] = await db.select({ id: clientPositions.id }).from(clientPositions)
          .where(and(eq(clientPositions.clientId, row.clientId), sqlOp`LOWER(${clientPositions.name}) = LOWER(${input.name})`)).limit(1);
        if (dup && dup.id !== row.id) throw new TRPCError({ code: "CONFLICT", message: `Position "${input.name}" already exists.` });
        patch.name = input.name;
        // cascade to agents of this client
        const camps = await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.clientId, row.clientId));
        if (camps.length) {
          await db.update(workforceAgents).set({ jobTitle: input.name })
            .where(and(inArray(workforceAgents.campaignId, camps.map(c => c.id)), sqlOp`LOWER(TRIM(${workforceAgents.jobTitle})) = LOWER(${row.name})`));
        }
      }
      if (input.targetHeadcount !== undefined) patch.targetHeadcount = input.targetHeadcount;
      if (input.isActive === false && row.isActive) {
        const camps = await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.clientId, row.clientId));
        if (camps.length) {
          // Same predicate as the positions headcount column (isActive AND
          // agentStatus active) — isActive alone let a frozen agent block
          // retiring a position whose displayed headcount was already 0.
          const [held] = await db.select({ id: workforceAgents.id }).from(workforceAgents)
            .where(and(inArray(workforceAgents.campaignId, camps.map(c => c.id)), eq(workforceAgents.isActive, true), eq(workforceAgents.agentStatus, "active"), sqlOp`LOWER(TRIM(${workforceAgents.jobTitle})) = LOWER(${row.name})`)).limit(1);
          if (held) throw new TRPCError({ code: "CONFLICT", message: `"${row.name}" still has active agents — move them to another position first.` });
        }
      }
      if (input.isActive !== undefined) patch.isActive = input.isActive;
      if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder;
      if (Object.keys(patch).length) await db.update(clientPositions).set(patch).where(eq(clientPositions.id, input.id));
      await auditEntry(ctx.user, "update_position", "client_position", String(input.id), JSON.stringify({ before: row, patch }));
      return { ok: true };
    }),

  getDashboard: staffProcedure
    .input(z.object({
      clientId: z.number().int().positive(),
      month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    }))
    .query(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");

      // Default to the CURRENT PAY CYCLE (26th→25th Cairo) — payroll rows are
      // keyed by cycle, so a UTC calendar-month default showed last cycle's
      // payroll as "current" from the 26th to month-end.
      const { cycleKeyFor: ckf, businessDateKey: bdk, businessDayBounds: bdb } = await import("./_core/time");
      const month = input.month || ckf(bdk());
      const { clients, campaigns, payrollRecords, adherenceLog } = await import("../drizzle/schema");
      const { eq, and, inArray } = await import("drizzle-orm");

      // Get client
      const [client] = await db.select().from(clients).where(eq(clients.id, input.clientId)).limit(1);
      if (!client) throw new Error("Client not found");

      // Get campaigns for this client
      const clientCampaigns = await db.select().from(campaigns).where(eq(campaigns.clientId, input.clientId));

      // Get agents via db helper
      const { listWorkforceAgentsByClient } = await import("./db");
      const activeAgents = await listWorkforceAgentsByClient(input.clientId);
      const allAgents = await listWorkforceAgentsByClient(input.clientId, true);

      // Payroll for this month. V2 rows are keyed by CRDTS and agentCode is often
      // NULL, so match on EITHER key (comma-split crdts included) — matching on
      // agentCode alone silently dropped most of the month.
      const agentCodes = allAgents.map(a => a.traineeCode).filter((c): c is string => Boolean(c));
      const payrollCrdts = Array.from(new Set(allAgents.flatMap(a =>
        String((a as { crdts?: string | null }).crdts ?? "").split(",").map(x => x.trim()).filter(Boolean)
      )));
      let payroll: typeof payrollRecords.$inferSelect[] = [];
      if (canSeePay(ctx.user?.role) && (agentCodes.length > 0 || payrollCrdts.length > 0)) {
        const { or: orOp } = await import("drizzle-orm");
        const keyMatch = agentCodes.length && payrollCrdts.length
          ? orOp(inArray(payrollRecords.agentCode, agentCodes), inArray(payrollRecords.crdts, payrollCrdts))
          : agentCodes.length ? inArray(payrollRecords.agentCode, agentCodes)
          : inArray(payrollRecords.crdts, payrollCrdts);
        payroll = await db.select().from(payrollRecords)
          .where(and(eq(payrollRecords.month, month), keyMatch));
        // Batch 31: management salaries are in this client's numbers for HR and the owner only.
        payroll = await (await import("./db")).hideManagementPayRows(ctx.user?.role, payroll);
      }
      // Per-row FINAL total (net + commission + adjustments) computed with the
      // shared formula — the client renders these instead of re-deriving money.
      let payrollWithTotals: Array<typeof payrollRecords.$inferSelect & { finalTotal: number }> = [];
      if (payroll.length) {
        const { payrollAdjustments: adjT2, workforceAgents: waT2 } = await import("../drizzle/schema");
        const { isNotNull: nn2 } = await import("drizzle-orm");
        const { widenCrdtsAgainst, adjMatchesIdentity } = await import("./db");
        const allAdj2 = await db.select().from(adjT2).where(eq(adjT2.month, month));
        const roster2 = (await db.select({ crdts: waT2.crdts }).from(waT2).where(nn2(waT2.crdts))).map(a => a.crdts);
        payrollWithTotals = payroll.map(r => {
          const identity = widenCrdtsAgainst(String(r.crdts ?? ""), roster2);
          return { ...r, finalTotal: calcFinalPay(r, allAdj2.filter(a => adjMatchesIdentity(a.crdts, identity))) };
        });
      }

      // Adherence for this month. adherence_log has no live writer any more, so the dashboard reads the
      // two tables that ARE written: self-logged attendance exceptions (late / early_departure) and the
      // nightly attendance violations from the sheets. Shape is normalised to { agentCode, date, type }.
      const agentCodesList = allAgents.map(a => a.traineeCode).filter((c): c is string => Boolean(c));
      const crdtsList = allAgents.map(a => (a as { crdts?: string | null }).crdts).filter((c): c is string => Boolean(c));
      let adherence: Array<{ id: number; agentCode: string; date: string; type: string; source: "exception" | "violation" }> = [];
      if (agentCodesList.length > 0) {
        const { attendanceExceptions, agentViolations } = await import("../drizzle/schema");
        const { like, or } = await import("drizzle-orm");
        const [exc, viol] = await Promise.all([
          db.select().from(attendanceExceptions).where(and(inArray(attendanceExceptions.traineeCode, agentCodesList), like(attendanceExceptions.date, `${month}-%`))),
          db.select().from(agentViolations).where(and(
            eq(agentViolations.category, "attendance"),
            like(agentViolations.date, `${month}-%`),
            crdtsList.length ? or(inArray(agentViolations.agentCode, agentCodesList), inArray(agentViolations.crdts, crdtsList)) : inArray(agentViolations.agentCode, agentCodesList),
          )).then(rows => rows.filter(v => v.status !== "rejected")) /* Batch 10 (OPS-05): a rejected violation is not an offence */,
        ]);
        const crdtsToCode = new Map(allAgents.map(a => [(a as { crdts?: string | null }).crdts ?? "", a.traineeCode]));
        adherence = [
          // Batch 66: excused lateness (an approved request) is on record but is not an adherence issue.
          ...exc.filter(e => !isExcused(e.note)).map(e => ({ id: e.id, agentCode: e.traineeCode, date: e.date, type: e.exceptionType, source: "exception" as const })),
          ...viol.map(v => ({ id: v.id, agentCode: crdtsToCode.get(v.crdts ?? "") ?? v.agentCode, date: v.date, type: /late|tardi/i.test(v.type) ? "late" : /early/i.test(v.type) ? "early_departure" : v.type, source: "violation" as const })),
        ];
      }
      void adherenceLog;

      // Monthly attrition = separations whose last working day falls in the month ÷ headcount at the start of
      // the month (active then = active now + those who left during the month).
      let separationsThisMonth = 0;
      if (agentCodesList.length > 0) {
        const { agentSeparations } = await import("../drizzle/schema");
        const { like, or, isNull, gte, lt } = await import("drizzle-orm");
        // Cairo month bounds — same clock as getTurnoverRate, so the two
        // attrition numbers bucket a midnight-boundary separation identically.
        const [y, m] = month.split("-").map(Number);
        const nextKey = m === 12 ? `${y! + 1}-01` : `${y}-${String(m! + 1).padStart(2, "0")}`;
        const monthStartMs = bdb(`${month}-01`).start;
        const monthEndMs = bdb(`${nextKey}-01`).start;
        const seps = await db.select({ agentCode: agentSeparations.agentCode }).from(agentSeparations)
          .where(and(inArray(agentSeparations.agentCode, agentCodesList),
            or(like(agentSeparations.lastWorkingDay, `${month}-%`), and(isNull(agentSeparations.lastWorkingDay), gte(agentSeparations.effectiveAt, monthStartMs), lt(agentSeparations.effectiveAt, monthEndMs)))));
        separationsThisMonth = new Set(seps.map(x => x.agentCode)).size;
      }
      const activeNow = activeAgents.filter(a => a.agentStatus === "active").length;
      const monthlyAttritionPct = activeNow + separationsThisMonth > 0 ? Math.round((separationsThisMonth / (activeNow + separationsThisMonth)) * 1000) / 10 : 0;

      return {
        client,
        campaigns: clientCampaigns,
        activeAgents,
        allAgents,
        payroll: payrollWithTotals.length ? payrollWithTotals : payroll,
        adherence,
        month,
        separationsThisMonth,
        monthlyAttritionPct,
      };
    }),

  // ─── Scorecard manual KPI entries ─────────────────────────────────────────────
  getScorecardEntries: staffProcedure
    .input(z.object({
      clientId: z.number().int().positive(),
      month: z.string().regex(/^\d{4}-\d{2}$/),
    }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { scorecardEntries } = await import("../drizzle/schema");
      const { eq, and } = await import("drizzle-orm");
      return db.select().from(scorecardEntries)
        .where(and(eq(scorecardEntries.clientId, input.clientId), eq(scorecardEntries.month, input.month)));
    }),

  saveScorecardEntry: roleProcedure("manager", "hr", "ops_manager")
    .input(z.object({
      clientId: z.number().int().positive(),
      month: z.string().regex(/^\d{4}-\d{2}$/),
      kpiKey: z.string().min(1).max(100),
      value: z.string().min(1).max(100),
    }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { scorecardEntries } = await import("../drizzle/schema");
      const { eq, and } = await import("drizzle-orm");
      const now = Date.now();
      const who = ctx.user?.name ?? ctx.user?.email ?? "unknown";
      const [existing] = await db.select().from(scorecardEntries)
        .where(and(eq(scorecardEntries.clientId, input.clientId), eq(scorecardEntries.month, input.month), eq(scorecardEntries.kpiKey, input.kpiKey))).limit(1);
      if (existing) {
        await db.update(scorecardEntries).set({ value: input.value, updatedBy: who, updatedAt: now })
          .where(eq(scorecardEntries.id, existing.id));
      } else {
        await db.insert(scorecardEntries).values({
          clientId: input.clientId, month: input.month, kpiKey: input.kpiKey,
          value: input.value, updatedBy: who, updatedAt: now,
        });
      }
      return { ok: true } as const;
    }),
});

// ─── Salary Advances (سلفة) ───────────────────────────────────────────────────
const advancesRouter = router({
  /** HR: list all advances (optional filter by traineeCode). */
  list: roleProcedure("hr", "finance", "manager")
    .input(z.object({ traineeCode: z.string().optional() }))
    .query(async ({ input }) => {
      const { listAdvances } = await import("./db");
      return listAdvances(input.traineeCode);
    }),

  /** Agent portal: list own advances (reads agent JWT cookie). */
  listMine: agentProcedure
    .query(async ({ ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { listAdvances } = await import("./db");
      return listAdvances(traineeCode);
    }),

  /** HR: create a new salary advance. */
  create: roleProcedure("hr", "finance", "manager")
    .input(z.object({
      traineeCode: z.string().min(1),
      amountEgp:   z.string().regex(/^\d+(\.\d{1,2})?$/, "Must be a valid amount"),
      issuedDate:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD"),
      reason:      z.string().max(500).nullable().optional(),
      deductCycle: z.string().regex(/^\d{4}-\d{2}$/).nullable().optional(),
      notes:       z.string().max(2000).nullable().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { createAdvance } = await import("./db");
      await createAdvance({ ...input, createdBy: ctx.user?.name ?? ctx.user?.email ?? "unknown" });
      await auditEntry(ctx.user, "advance_create", "agent", input.traineeCode, JSON.stringify({ amountEgp: input.amountEgp, issuedDate: input.issuedDate }));
      return { ok: true } as const;
    }),

  /** HR: TAG an advance as deducted. Tag only — it never creates a payroll deduction (owner decision 23 Nov 2026). */
  deduct: roleProcedure("hr", "finance", "manager")
    .input(z.object({
      id:          z.number().int().positive(),
      deductCycle: z.string().regex(/^\d{4}-\d{2}$/),
    }))
    .mutation(async ({ ctx, input }) => {
      const { deductAdvance } = await import("./db");
      // Batch 34: a tag only. Refusals (not found, already tagged, management staff) reach the user as written.
      await deductAdvance(input.id, input.deductCycle, ctx.user?.name ?? ctx.user?.email ?? "unknown", ctx.user?.role);
      await auditEntry(ctx.user, "advance_deduct", "advance", String(input.id), JSON.stringify({ deductCycle: input.deductCycle }));
      return { ok: true } as const;
    }),

  /** HR: cancel / write off a pending advance. */
  cancel: roleProcedure("hr", "finance", "manager")
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const { cancelAdvance } = await import("./db");
      try {
        await cancelAdvance(input.id);
      } catch (e) {
        throw new TRPCError({ code: "CONFLICT", message: (e as Error).message });
      }
      await auditEntry(ctx.user, "advance_cancel", "advance", String(input.id), "{}");
      return { ok: true } as const;
    }),
});

// ─── Contracts ────────────────────────────────────────────────────────────────
/** F02: contract PII (free-text notes, insurance flags) only for owner/admin/hr/manager. */
function redactContract<T extends Record<string, unknown>>(row: T, role: string | null | undefined): T {
  if (role === "owner" || role === "admin" || role === "hr" || role === "manager") return row;
  const out: Record<string, unknown> = { ...row };
  if ("notes" in out) out.notes = null;
  if ("isMedicallyInsured" in out) out.isMedicallyInsured = null;
  if ("isSociallyInsured" in out) out.isSociallyInsured = null;
  return out as T;
}

const contractsRouter = router({
  /** Create or update a contract for an agent. */
  upsert: roleProcedure("hr", "manager")
    .input(z.object({
      traineeCode:        z.string().min(1),
      contractType:       z.enum(["permanent", "fixed_term", "freelance"]),
      startDate:          z.string().nullable().optional(),
      endDate:            z.string().nullable().optional(),
      probationEndDate:   z.string().nullable().optional(),
      isMedicallyInsured: z.boolean(),
      isSociallyInsured:  z.boolean(),
      notes:              z.string().max(2000).nullable().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { upsertAgentContract, getWorkforceAgentByCode: getWa } = await import("./db");
      // Validation the table never had: the agent must exist, dates must be ordered,
      // and a fixed-term contract needs an end date.
      if (!(await getWa(input.traineeCode))) throw new TRPCError({ code: "NOT_FOUND", message: `No agent with code ${input.traineeCode}` });
      for (const [label, v] of [["Start date", input.startDate], ["End date", input.endDate], ["Probation end", input.probationEndDate]] as const) {
        if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new TRPCError({ code: "BAD_REQUEST", message: `${label} must be YYYY-MM-DD` });
      }
      if (input.startDate && input.endDate && input.endDate < input.startDate) throw new TRPCError({ code: "BAD_REQUEST", message: "End date is before start date" });
      if (input.contractType === "fixed_term" && !input.endDate) throw new TRPCError({ code: "BAD_REQUEST", message: "A fixed-term contract needs an end date" });
      const actorName = ctx.user?.name ?? ctx.user?.email ?? "unknown";
      await upsertAgentContract({ ...input, actorName });
      await auditEntry(ctx.user, "contract_upsert", "agent", input.traineeCode, JSON.stringify({ contractType: input.contractType }));
      return { ok: true } as const;
    }),

  /** Get contract for a specific agent (by traineeCode).
   *  F02: HR/manager see everything; team leads get dates/status only (notes + insurance redacted). */
  getByCode: roleProcedure("hr", "manager", "team_lead")
    .input(z.object({ traineeCode: z.string() }))
    .query(async ({ ctx, input }) => {
      const { getContractByCode } = await import("./db");
      const c = await getContractByCode(input.traineeCode);
      return c ? redactContract(c, ctx.user.role) : c;
    }),

  /** List all contracts with agent info joined. */
  listAll: roleProcedure("hr", "manager", "team_lead")
    .query(async ({ ctx }) => {
      const { listAllContracts } = await import("./db");
      const rows = await listAllContracts();
      return rows.map((r) => redactContract(r, ctx.user.role));
    }),

  /** List active agents who have no contract yet. */
  listMissing: roleProcedure("hr", "manager", "team_lead")
    .query(async () => {
      const { listAgentsWithoutContracts } = await import("./db");
      return listAgentsWithoutContracts();
    }),

  /** Agent portal: get own contract (reads agent JWT cookie). */
  getMine: agentProcedure
    .query(async ({ ctx }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { getContractByCode } = await import("./db");
      return getContractByCode(traineeCode);
    }),
});

// ─── Time Tracking Router ──────────────────────────────────────────────────────
// Clock-in/out, AUX, PTO and attendance exceptions for clients with the
// `timeTrackingEnabled` flag. Identity ALWAYS comes from ctx.agent (session), the
// feature gate is enforced on every agent write, and "today" is the business
// (Cairo) calendar day — see server/_core/time.ts.

/** Safety net: an AUX row left open this long is auto-closed (an agent forgot to end a break). */
const AUX_MAX_OPEN_MS = 12 * 60 * 60 * 1000;
/** AUX entries shorter than this are treated as accidental clicks and excluded from aggregations. */
const AUX_MIN_DURATION_MS = 30 * 1000;
/** Shifts open longer than scheduledHours + 2 h are auto-closed (Batch 20b). Auto-closed entries
 *  are flagged with autoClosedAt and appear in the "Needs Review" tab for admin correction. */
const SHIFT_GRACE_MS = 60 * 60 * 1000; // 60 min grace after scheduled end

async function assertTimeTrackingAccess(traineeCode: string) {
  const { getAgentTimeTrackingAccess } = await import("./db");
  const access = await getAgentTimeTrackingAccess(traineeCode);
  if (!access.allowed) throw new TRPCError({ code: "FORBIDDEN", message: "Time tracking is not enabled for your client." });
  // Batch 11 (AUX-01): agents flagged with mustLogAux use the management AUX system instead
  const { getDb } = await import("./db");
  const db = await getDb();
  if (db) {
    const { workforceAgents } = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const [wf] = await db.select({ mustLogAux: workforceAgents.mustLogAux }).from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
    if (wf?.mustLogAux) throw new TRPCError({ code: "FORBIDDEN", message: "Your attendance is managed by your supervisor. Please check in with them." });
  }
  return access;
}

/** Auto-close AUX rows left open past the safety cap. If the agent has a closed shift,
 *  endTime is capped at min(shift.clockOut, startTime + AUX_MAX_OPEN_MS) so AUX
 *  never exceeds the shift it belongs to. Sets autoClosedAt for admin review. */
async function closeStaleOpenRows(traineeCode: string) {
  const { getDb } = await import("./db");
  const db = await getDb();
  if (!db) return;
  const { agentAuxLogs, agentShifts } = await import("../drizzle/schema");
  const { eq, and, isNull, lt, desc } = await import("drizzle-orm");
  const now = Date.now();
  // Fetch all open AUX rows past the safety cap
  const stale = await db.select().from(agentAuxLogs)
    .where(and(eq(agentAuxLogs.traineeCode, traineeCode), isNull(agentAuxLogs.endTime), lt(agentAuxLogs.startTime, now - AUX_MAX_OPEN_MS)));
  if (stale.length === 0) return;
  // Find the most recent closed shift for this agent — its clockOut caps AUX endTime
  const [lastShift] = await db.select({ clockOut: agentShifts.clockOut }).from(agentShifts)
    .where(and(eq(agentShifts.traineeCode, traineeCode), eq(agentShifts.clockOut, agentShifts.clockOut))) // clockOut IS NOT NULL
    .orderBy(desc(agentShifts.clockOut)).limit(1);
  const shiftEnd = lastShift?.clockOut ?? null;
  for (const row of stale) {
    const fallback = row.startTime + AUX_MAX_OPEN_MS;
    // Cap at shift clockOut if it's after the AUX start, otherwise use the 12h fallback
    const endTime = shiftEnd && shiftEnd > row.startTime && shiftEnd < fallback ? shiftEnd : fallback;
    const durMs = Math.max(0, endTime - row.startTime);
    const note = ((row.note ?? "") + " [auto-closed]").trim();
    await db.update(agentAuxLogs).set({ endTime, durationMs: durMs, note, autoClosedAt: now }).where(eq(agentAuxLogs.id, row.id));
  }
}

/** Auto-close shifts left open beyond scheduledHours + 2 h grace.
 *  Falls back to 12 h if no shiftHours is configured. Sets autoClosedAt for admin review. */
async function closeStaleOpenShifts(traineeCode: string) {
  const { getDb } = await import("./db");
  const db = await getDb();
  if (!db) return;
  const { agentShifts, agentAuxLogs, workforceAgents } = await import("../drizzle/schema");
  const { eq, and, isNull } = await import("drizzle-orm");
  const { shiftHoursPerDay } = await import("../shared/shiftHours");
  const now = Date.now();
  // Get the agent's scheduled hours
  const [agent] = await db.select({ shiftHours: workforceAgents.shiftHours }).from(workforceAgents)
    .where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
  const dailyHrs = shiftHoursPerDay(agent?.shiftHours ?? null);
  // Use scheduled hours + 2h grace; if no schedule configured, fall back to 12h
  const DEFAULT_SHIFT_MS = 9 * 3600000; // 9h default when no schedule configured
    const maxOpenMs = dailyHrs > 0 ? (dailyHrs * 3600000) + SHIFT_GRACE_MS : DEFAULT_SHIFT_MS + SHIFT_GRACE_MS;
  const stale = await db.select().from(agentShifts)
    .where(and(eq(agentShifts.traineeCode, traineeCode), isNull(agentShifts.clockOut)));
  for (const shift of stale) {
    if (now - shift.clockIn < maxOpenMs) continue; // still within grace
    // Cap endTime at clockIn + scheduled shift duration (without grace)
    const capMs = dailyHrs > 0 ? dailyHrs * 3600000 : DEFAULT_SHIFT_MS;
    const clockOut = shift.clockIn + capMs;
    const durMs = capMs;
    // Close any open AUX entries for this shift too, capped at the shift's clockOut
    const openAux = await db.select().from(agentAuxLogs)
      .where(and(eq(agentAuxLogs.traineeCode, traineeCode), isNull(agentAuxLogs.endTime)));
    for (const aux of openAux) {
      if (aux.startTime >= shift.clockIn) {
        const auxEnd = Math.min(clockOut, aux.startTime + AUX_MAX_OPEN_MS);
        const auxDur = Math.max(0, auxEnd - aux.startTime);
        const note = ((aux.note ?? "") + " [auto-closed]").trim();
        await db.update(agentAuxLogs).set({ endTime: auxEnd, durationMs: auxDur, note, autoClosedAt: now }).where(eq(agentAuxLogs.id, aux.id));
      }
    }
    await db.update(agentShifts).set({ clockOut, durationMs: durMs, autoClosedAt: now }).where(eq(agentShifts.id, shift.id));
  }
}

/** F17: every shift/AUX transition for one agent is serialised on their workforce row
 *  (same lock clockIn uses), so two tabs can never interleave start/change/end/clock-out. */
async function lockAgentRow(tx: { execute: (q: never) => Promise<unknown> }, traineeCode: string) {
  const { sql } = await import("drizzle-orm");
  await tx.execute(sql`SELECT id FROM workforce_agents WHERE traineeCode = ${traineeCode} FOR UPDATE` as never);
}

/** Set the agent_presence status to mirror the current AUX state. */
async function syncPresenceFromState(traineeCode: string, auxType: string | null) {
  const { getDb } = await import("./db");
  const db = await getDb();
  if (!db) return;
  const { agentPresence } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const status = !auxType ? "available" : (auxType === "break" || auxType === "lunch" || auxType === "bathroom") ? "on_break" : "away";
  await db.update(agentPresence).set({ status, lastSeen: Date.now() }).where(eq(agentPresence.traineeCode, traineeCode));
}

// Time-tracking data is operational: HR / managers / ops / team leads / finance read it; BD does not.
// Batch 11 (FIN-RO): finance added for read-only access to operations pages.
const opsReadProcedure = roleProcedure("hr", "manager", "ops_manager", "team_lead", "finance");
// Mutating shifts / AUX is reserved for HR, managers and ops managers (team leads read only).
const opsWriteProcedure = roleProcedure("hr", "manager", "ops_manager");

// Batch 11 (TL-SCOPE): team leads only see agents in their own team.
// Returns the TL's fullName if the user is a team_lead, else null (= no filter).
async function resolveTeamLeadFilter(ctx: { user?: { role?: string; openId?: string } | null }): Promise<string | null> {
  if (ctx.user?.role !== "team_lead") return null;
  const openId = ctx.user.openId;
  if (!openId) return "__NO_MATCH__";
  const { getDb } = await import("./db");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) return "__NO_MATCH__";
  const { workforceAgents } = await import("../drizzle/schema");
  const [wf] = await db.select({ fullName: workforceAgents.fullName }).from(workforceAgents).where(eq(workforceAgents.openId, openId)).limit(1);
  return wf?.fullName ?? "__NO_MATCH__";
}
/**
 * Batch 63 (owner request 7 Dec 2026): who should be on the dialer today, and who is missing. The team lead pastes
 * what the dialer shows; nothing is saved. A team lead is given their own team only.
 */
const dialerCheckRouter = router({
  run: opsReadProcedure
    .input(z.object({ pasted: z.string().max(200000), date: DAY_KEY_LATE().optional(), teamLeader: z.string().max(255).optional(), clientId: z.number().int().positive().optional() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { workforceAgents, campaigns, clients, leaveRequests } = await import("../drizzle/schema");
      const { dialerCheck } = await import("@shared/dialerCheck");
      const { leaveDatesOf } = await import("./leaveDates");
      const { ttDateKey } = await import("./_core/time");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      // The working day is the US-Eastern calendar day, the same day the time and schedule screens use.
      const date = input.date ?? ttDateKey(Date.now());
      const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
      const [people, camps, clientRows, leaves, overrides] = await Promise.all([
        db.select({ traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, alias: workforceAgents.alias, crdts: workforceAgents.crdts, teamLeader: workforceAgents.teamLeader,
          shiftHours: workforceAgents.shiftHours, offDay1: workforceAgents.offDay1, offDay2: workforceAgents.offDay2, agentStatus: workforceAgents.agentStatus, isDemo: workforceAgents.isDemo,
          campaignId: workforceAgents.campaignId, employeeType: workforceAgents.employeeType, joinDate: workforceAgents.joinDate }).from(workforceAgents),
        db.select({ id: campaigns.id, clientId: campaigns.clientId, workDays: campaigns.workDays }).from(campaigns),
        db.select({ id: clients.id, name: clients.name }).from(clients),
        db.select().from(leaveRequests).where(eq(leaveRequests.status, "approved")),
        loadScheduleOverrideMap(date),
      ]);
      const campById = new Map(camps.map(c => [c.id, c]));
      const tl = await resolveTeamLeadFilter(ctx);
      const wantLead = tl ?? (input.teamLeader?.trim() || null);
      const onLeave = new Set(leaves.filter(l => l.status === "approved" && leaveDatesOf(l as never).includes(date)).map(l => l.traineeCode));
      const FORMER = ["resigned", "terminated", "blacklisted"];
      const inScope = people.filter(p => !p.isDemo && (p.employeeType ?? "agent") === "agent")
        .filter(p => wantLead === null || (p.teamLeader ?? "") === wantLead)
        .filter(p => input.clientId == null || (p.campaignId != null && campById.get(p.campaignId)?.clientId === input.clientId));
      // Only some clients work on the dialer (owner rule: dialer numbers are for Apello). An employee of another
      // client who has no number is not "unchecked" — they are simply not on the dialer, and are only counted.
      const { isFilePaidClient } = await import("./manualPayrollEligibility");
      const clientNameOf = (campaignId: number | null) => { const c = campaignId != null ? campById.get(campaignId) : undefined; return c ? clientRows.find(x => x.id === c.clientId)?.name ?? null : null; };
      const offDialer = inScope.filter(p => p.agentStatus === "active" && !p.crdts && !isFilePaidClient(clientNameOf(p.campaignId)));
      const offDialerCodes = new Set(offDialer.map(p => p.traineeCode));
      const list = inScope.filter(p => !offDialerCodes.has(p.traineeCode))
        // someone frozen or inactive is not expected; a leaver is kept only to catch their number still logged in
        .filter(p => p.agentStatus === "active" || FORMER.includes(p.agentStatus ?? ""))
        .map(p => {
          const camp = p.campaignId != null ? campById.get(p.campaignId) : undefined;
          const weekend = camp?.workDays === "weekdays" && (dow === 0 || dow === 6);
          const started = !p.joinDate || ttDateKey(p.joinDate as never) <= date;
          return {
            traineeCode: p.traineeCode, fullName: p.fullName, alias: p.alias, crdts: p.crdts ? String(p.crdts).trim() : null, teamLeader: p.teamLeader, shiftHours: p.shiftHours,
            former: FORMER.includes(p.agentStatus ?? ""),
            scheduled: started && !(weekend && !isOvertimeDay(p, { date }, overrides)) && !isOffWithOverride({ traineeCode: p.traineeCode, offDay1: p.offDay1, offDay2: p.offDay2 }, { date, dayOfWeek: dow }, overrides),
            onLeave: onLeave.has(p.traineeCode),
          };
        });
      const result = dialerCheck(list, input.pasted);
      const warnings: string[] = [];
      if (result.numbersRead === 0) warnings.push("No numbers were found in what you pasted. Paste the list of logged-in agents from the dialer, with their user numbers.");
      if (result.noNumber.length) warnings.push(`${result.noNumber.length} scheduled employee(s) have no dialer number in the Hub, so they cannot be checked: ${result.noNumber.slice(0, 12).map(p => p.fullName ?? p.traineeCode).join(", ")}.`);
      if (result.sharedNumbers.length) warnings.push(`The same dialer number is on more than one current employee: ${result.sharedNumbers.map(x => `${x.crdts} (${x.people.join(", ")})`).join("; ")}. Fix it in Operations.`);
      if (result.formerLoggedIn.length) warnings.push(`A dialer number of someone who has LEFT is logged in: ${result.formerLoggedIn.map(p => `${p.crdts} (${p.fullName ?? p.traineeCode})`).join(", ")}.`);
      return { date, scope: { teamLeader: wantLead, clientName: input.clientId != null ? clientRows.find(c => c.id === input.clientId)?.name ?? null : null }, notOnDialer: offDialer.length, ...result, warnings };
    }),
});

const timeTrackingRouter = router({
  /** Whether the current agent's client has time tracking enabled. */
  checkAccess: publicProcedure.query(async ({ ctx }) => {
    if (!ctx.agent) return { allowed: false, clientName: null as string | null, clientId: null as number | null, positionBased: false, portalMode: "full" as string, schedule: null as unknown };
    const { getAgentTimeTrackingAccess } = await import("./db");
    return getAgentTimeTrackingAccess(ctx.agent.traineeCode);
  }),

  startAux: agentProcedure
    .input(z.object({ auxType: z.enum(AUX_TYPES), note: z.string().max(500).optional() }))
    .mutation(async ({ ctx, input }) => {
      const traineeCode = ctx.agent.traineeCode;
      await assertTimeTrackingAccess(traineeCode);
      await closeStaleOpenRows(traineeCode);
      await closeStaleOpenShifts(traineeCode);
      const { agentAuxLogs, agentShifts } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq, and, isNull } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const now = Date.now();
      const row = await db.transaction(async (tx) => {
        await lockAgentRow(tx as never, traineeCode); // F17
        // Must be clocked in (checked under the lock).
        const [shift] = await tx.select({ id: agentShifts.id }).from(agentShifts)
          .where(and(eq(agentShifts.traineeCode, traineeCode), isNull(agentShifts.clockOut))).limit(1);
        if (!shift) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Clock in before starting AUX." });
        // Exactly one open AUX at a time — a double-click or second tab must not create a second row.
        const [open] = await tx.select({ id: agentAuxLogs.id, auxType: agentAuxLogs.auxType }).from(agentAuxLogs)
          .where(and(eq(agentAuxLogs.traineeCode, traineeCode), isNull(agentAuxLogs.endTime))).limit(1);
        if (open) throw new TRPCError({ code: "CONFLICT", message: `You are already in ${open.auxType}. End it first.` });
        const [r] = await tx.insert(agentAuxLogs).values({ traineeCode, workforceAgentId: await workforceIdByCode(tx, traineeCode), auxType: input.auxType, startTime: now, note: input.note ?? null, createdAt: now }).$returningId();
        return r;
      });
      await syncPresenceFromState(traineeCode, input.auxType);
      return { ok: true, id: row?.id ?? null };
    }),

  /**
   * ONE call to change state while clocked in: "available" ends any open AUX; any AUX type ends the
   * current AUX (if different) and starts the new one. This is what the unified My Shift card uses.
   */
  setState: agentProcedure
    .input(z.object({ state: z.enum(["available", ...AUX_TYPES]) }))
    .mutation(async ({ ctx, input }) => {
      const traineeCode = ctx.agent.traineeCode;
      await assertTimeTrackingAccess(traineeCode);
      await closeStaleOpenRows(traineeCode);
      const { agentAuxLogs, agentShifts } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq, and, isNull, desc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const now = Date.now();
      // Transaction + row lock: two quick taps must never leave two open AUX rows.
      const changed = await db.transaction(async (tx) => {
        await lockAgentRow(tx as never, traineeCode); // F17: same lock as clockIn/clockOut
        const [shift] = await tx.select({ id: agentShifts.id }).from(agentShifts)
          .where(and(eq(agentShifts.traineeCode, traineeCode), isNull(agentShifts.clockOut))).limit(1);
        if (!shift) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Clock in first." });
        const open = await tx.select().from(agentAuxLogs)
          .where(and(eq(agentAuxLogs.traineeCode, traineeCode), isNull(agentAuxLogs.endTime))).orderBy(desc(agentAuxLogs.startTime)).for("update");
        const current = open[0];
        if (current && current.auxType === input.state && open.length === 1) return false;
        for (const row of open) {
          await tx.update(agentAuxLogs).set({ endTime: now, durationMs: Math.max(0, Math.min(now - row.startTime, AUX_MAX_OPEN_MS)) }).where(eq(agentAuxLogs.id, row.id));
        }
        if (input.state !== "available") {
          await tx.insert(agentAuxLogs).values({ traineeCode, workforceAgentId: await workforceIdByCode(tx, traineeCode), auxType: input.state, startTime: now, createdAt: now });
        }
        return true;
      });
      await syncPresenceFromState(traineeCode, input.state === "available" ? null : input.state);
      return { ok: true, state: input.state, changed };
    }),

  endAux: agentProcedure
    .input(z.object({ id: z.number().int().positive().optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const traineeCode = ctx.agent.traineeCode;
      const { agentAuxLogs } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq, and, isNull, desc } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      // Close the row the client named, else the NEWEST open row (never the oldest).
      const where = input?.id
        ? and(eq(agentAuxLogs.id, input.id), eq(agentAuxLogs.traineeCode, traineeCode), isNull(agentAuxLogs.endTime))
        : and(eq(agentAuxLogs.traineeCode, traineeCode), isNull(agentAuxLogs.endTime));
      const durationMs = await db.transaction(async (tx) => {
        await lockAgentRow(tx as never, traineeCode); // F17
        const [active] = await tx.select().from(agentAuxLogs).where(where).orderBy(desc(agentAuxLogs.startTime)).limit(1);
        if (!active) return 0;
        const endTime = Date.now();
        const d = Math.max(0, Math.min(endTime - active.startTime, AUX_MAX_OPEN_MS));
        await tx.update(agentAuxLogs).set({ endTime, durationMs: d }).where(and(eq(agentAuxLogs.id, active.id), isNull(agentAuxLogs.endTime)));
        return d;
      });
      await syncPresenceFromState(traineeCode, null);
      return { ok: true, durationMs };
    }),

  /** Today's AUX rows (business-day window). `date` lets the client pass its own local day. */
  myAuxLogs: agentProcedure
    .input(z.object({ date: DAY_KEY.optional() }).optional())
    .query(async ({ ctx, input }) => {
      const { agentAuxLogs } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq, and, gte, lt, or, isNull } = await import("drizzle-orm");
      const { ttDateKey, ttDayBounds } = await import("./_core/time");
      const db = await getDb();
      if (!db) return [];
      // The agent's browser is in Cairo; the time-tracking day is US Eastern → ignore the client's date.
      void input;
      const { start, end } = ttDayBounds(ttDateKey());
      // Include any still-open row even if it started yesterday (overnight shifts).
      return db.select().from(agentAuxLogs)
        .where(and(eq(agentAuxLogs.traineeCode, ctx.agent.traineeCode),
          or(and(gte(agentAuxLogs.startTime, start), lt(agentAuxLogs.startTime, end)), isNull(agentAuxLogs.endTime))))
        .orderBy(agentAuxLogs.startTime);
    }),

  /** Full AUX history for this agent. */
  myAuxLogsAll: agentProcedure.query(async ({ ctx }) => {
    const { agentAuxLogs } = await import("../drizzle/schema");
    const { getDb } = await import("./db");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return [];
    return db.select().from(agentAuxLogs).where(eq(agentAuxLogs.traineeCode, ctx.agent.traineeCode)).orderBy(agentAuxLogs.startTime);
  }),

  myPtoRequests: agentProcedure.query(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return [];
    const { leaveRequests } = await import("../drizzle/schema");
    const { eq, desc } = await import("drizzle-orm");
    const rows = await db.select().from(leaveRequests).where(eq(leaveRequests.traineeCode, ctx.agent.traineeCode)).orderBy(desc(leaveRequests.createdAt));
    // Shape compatible with the old pto_requests rows the page renders.
    return rows.map(r => ({
      id: r.id, traineeCode: r.traineeCode, agentName: r.requesterName,
      requestType: r.leaveType ?? (r.reason?.match(/^\[(\w+)/)?.[1] ?? "leave"),
      startDate: r.startDate, endDate: r.endDate,
      status: r.status, reason: r.reason, reviewedBy: r.decidedBy, reviewedAt: r.decidedAt, createdAt: r.createdAt,
    }));
  }),

  /** PTO LOG for time-tracking clients: decided (approved / rejected) leave. Pending requests live in the Request Center. */
  allPtoRequests: opsReadProcedure
    .input(z.object({ status: z.enum(["pending", "approved", "rejected", "all", "decided"]).optional() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) return [];
      const { leaveRequests, workforceAgents, campaigns, clients } = await import("../drizzle/schema");
      const { eq, desc, and, inArray, or, isNull } = await import("drizzle-orm");
      // Only agents of time-tracking clients
      const codesRows = await db.select({ code: workforceAgents.traineeCode }).from(workforceAgents)
        .innerJoin(campaigns, eq(campaigns.id, workforceAgents.campaignId))
        .innerJoin(clients, eq(clients.id, campaigns.clientId))
        .where(and(eq(clients.timeTrackingEnabled, true), or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false))));
      const codes = codesRows.map(r => r.code);
      if (!codes.length) return [];
      const statusCond = !input.status || input.status === "decided"
        ? inArray(leaveRequests.status, ["approved", "rejected"])
        : input.status === "all" ? undefined : eq(leaveRequests.status, input.status);
      const rows = await db.select().from(leaveRequests)
        .where(statusCond ? and(inArray(leaveRequests.traineeCode, codes), statusCond) : inArray(leaveRequests.traineeCode, codes))
        .orderBy(desc(leaveRequests.createdAt));
      return rows.map(r => ({
        id: r.id, traineeCode: r.traineeCode, agentName: r.requesterName,
        requestType: r.leaveType ?? (r.reason?.match(/^\[(\w+)/)?.[1] ?? "leave"),
        startDate: r.startDate, endDate: r.endDate,
        status: r.status, reason: r.reason, reviewedBy: r.decidedBy, reviewedAt: r.decidedAt, createdAt: r.createdAt,
        days: r.days, leaveType: r.leaveType,
      }));
    }),

  allExceptions: opsReadProcedure
    .input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional(), status: z.enum(["pending", "reviewed"]).optional() }))
    .query(async ({ input }) => {
      const { attendanceExceptions } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { and, like, eq, or, isNull } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      const conds = [];
      if (input.month) conds.push(like(attendanceExceptions.date, `${input.month}-%`));
      if (input.status) conds.push(eq(attendanceExceptions.status, input.status));
      const q = db.select().from(attendanceExceptions);
      const all = conds.length ? await q.where(and(...conds)).orderBy(attendanceExceptions.date) : await q.orderBy(attendanceExceptions.date);
      // Only agents of time-tracking clients
      const { workforceAgents, campaigns, clients } = await import("../drizzle/schema");
      const codesRows = await db.select({ code: workforceAgents.traineeCode }).from(workforceAgents)
        .innerJoin(campaigns, eq(campaigns.id, workforceAgents.campaignId))
        .innerJoin(clients, eq(clients.id, campaigns.clientId))
        .where(and(eq(clients.timeTrackingEnabled, true), or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false))));
      const codes = new Set(codesRows.map(r => r.code));
      return all.filter(e => codes.has(e.traineeCode));
    }),

  /** Staff marks an exception as reviewed (closes the loop that was never closed). */
  reviewException: roleProcedure("hr", "manager", "ops_manager", "team_lead")
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const { attendanceExceptions } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.update(attendanceExceptions).set({ status: "reviewed", reviewedBy: ctx.user.name ?? ctx.user.email ?? "staff" }).where(eq(attendanceExceptions.id, input.id));
      return { ok: true };
    }),

  /** Admin: delete an AUX entry (test rows, mis-clicks). Audited. */
  deleteAux: opsWriteProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const { agentAuxLogs } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const [row] = await db.select().from(agentAuxLogs).where(eq(agentAuxLogs.id, input.id)).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "AUX entry not found" });
      await db.delete(agentAuxLogs).where(eq(agentAuxLogs.id, input.id));
      if (!row.endTime) await syncPresenceFromState(row.traineeCode, null);
      await auditEntry(ctx.user, "delete_aux", "agent_aux_log", String(input.id), JSON.stringify({ traineeCode: row.traineeCode, auxType: row.auxType, startTime: row.startTime, endTime: row.endTime }));
      return { ok: true };
    }),

  /** Admin: adjust an AUX entry (type / start / end). Audited. */
  updateAux: opsWriteProcedure
    .input(z.object({ id: z.number().int().positive(), auxType: z.enum(AUX_TYPES).optional(), startTime: z.number().optional(), endTime: z.number().nullable().optional(), note: z.string().max(500).nullable().optional() }))
    .mutation(async ({ ctx, input }) => {
      const { agentAuxLogs } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const [row] = await db.select().from(agentAuxLogs).where(eq(agentAuxLogs.id, input.id)).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "AUX entry not found" });
      const startTime = input.startTime ?? row.startTime;
      const endTime = input.endTime === undefined ? row.endTime : input.endTime;
      if (endTime != null && endTime <= startTime) throw new TRPCError({ code: "BAD_REQUEST", message: "End must be after start" });
      // A closed AUX can never be re-opened from here: an open row (endTime NULL) drives the agent's live state.
      if (endTime == null && row.endTime != null) throw new TRPCError({ code: "BAD_REQUEST", message: "Enter an end time — a closed AUX cannot be re-opened" });
      await db.update(agentAuxLogs).set({
        auxType: input.auxType ?? row.auxType,
        startTime, endTime,
        durationMs: endTime != null ? endTime - startTime : null,
        note: input.note === undefined ? row.note : input.note,
      }).where(eq(agentAuxLogs.id, input.id));
      await auditEntry(ctx.user, "update_aux", "agent_aux_log", String(input.id), JSON.stringify({ before: row, after: input }));
      return { ok: true };
    }),

  /** Admin: delete a shift (test rows). Audited. */
  deleteShift: opsWriteProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const { agentShifts } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const [row] = await db.select().from(agentShifts).where(eq(agentShifts.id, input.id)).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Shift not found" });
      await db.delete(agentShifts).where(eq(agentShifts.id, input.id));
      if (!row.clockOut) {
        // Deleting an OPEN shift must not strand the agent inside an AUX (setState would then refuse "Clock in first").
        const { agentAuxLogs } = await import("../drizzle/schema");
        const { and, isNull } = await import("drizzle-orm");
        const now = Date.now();
        const open = await db.select().from(agentAuxLogs).where(and(eq(agentAuxLogs.traineeCode, row.traineeCode), isNull(agentAuxLogs.endTime)));
        for (const a of open) await db.update(agentAuxLogs).set({ endTime: now, durationMs: Math.max(0, now - a.startTime) }).where(eq(agentAuxLogs.id, a.id));
        await syncPresenceFromState(row.traineeCode, null);
      }
      await auditEntry(ctx.user, "delete_shift", "agent_shift", String(input.id), JSON.stringify(row));
      return { ok: true };
    }),

  /** Admin: everyone currently clocked in (and for how long), with their current AUX state. */
  openShifts: opsReadProcedure.query(async () => {
    const { agentShifts, agentAuxLogs, workforceAgents } = await import("../drizzle/schema");
    const { getDb } = await import("./db");
    const { eq, isNull, inArray, and, or } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return [];
    const shifts = await db.select({ id: agentShifts.id, traineeCode: agentShifts.traineeCode, clockIn: agentShifts.clockIn, date: agentShifts.date, fullName: workforceAgents.fullName, jobTitle: workforceAgents.jobTitle })
      .from(agentShifts).leftJoin(workforceAgents, eq(workforceAgents.traineeCode, agentShifts.traineeCode))
      .where(and(isNull(agentShifts.clockOut), or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false)))).orderBy(agentShifts.clockIn);
    if (!shifts.length) return [];
    const codes = shifts.map(s => s.traineeCode);
    const openAux = await db.select().from(agentAuxLogs).where(and(inArray(agentAuxLogs.traineeCode, codes), isNull(agentAuxLogs.endTime)));
    const auxBy = new Map(openAux.map(a => [a.traineeCode, a]));
    return shifts.map(s => ({ ...s, state: auxBy.get(s.traineeCode)?.auxType ?? "available", auxSince: auxBy.get(s.traineeCode)?.startTime ?? null }));
  }),

  /** Admin: clock an agent out (forgot to clock out). Ends any open AUX too. Audited. */
  adminClockOut: opsWriteProcedure
    .input(z.object({ shiftId: z.number().int().positive(), at: z.number().optional(), reason: z.string().min(1, "Edit reason is required").max(500).default("Admin clock-out") }))
    .mutation(async ({ ctx, input }) => {
      const { agentShifts, agentAuxLogs } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq, and, isNull } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const [shift] = await db.select().from(agentShifts).where(and(eq(agentShifts.id, input.shiftId), isNull(agentShifts.clockOut))).limit(1);
      if (!shift) throw new TRPCError({ code: "NOT_FOUND", message: "No open shift with that id" });
      const at = Math.max(shift.clockIn, Math.min(input.at ?? Date.now(), Date.now()));
      const open = await db.select().from(agentAuxLogs).where(and(eq(agentAuxLogs.traineeCode, shift.traineeCode), isNull(agentAuxLogs.endTime)));
      for (const a of open) await db.update(agentAuxLogs).set({ endTime: at, durationMs: Math.max(0, at - a.startTime) }).where(eq(agentAuxLogs.id, a.id));
      await db.update(agentShifts).set({ clockOut: at, durationMs: Math.max(0, at - shift.clockIn) }).where(eq(agentShifts.id, shift.id));
      await syncPresenceFromState(shift.traineeCode, null);
      await auditEntry(ctx.user, "admin_clock_out", "agent_shift", String(shift.id), JSON.stringify({ traineeCode: shift.traineeCode, before: { clockOut: null, durationMs: null }, at, reason: input.reason }));
      return { ok: true };
    }),

  /** Admin AUX log. The date filter applies with OR without a traineeCode; a date is required when no agent is named. */
  auxLogs: opsReadProcedure
    .input(z.object({
      traineeCode: z.string().optional(),
      date: DAY_KEY.optional(),
      /** Optional range (inclusive) — used by the export; overrides `date`. */
      from: DAY_KEY.optional(),
      to: DAY_KEY.optional(),
    }).refine(i => (!!i.from === !!i.to) && (!i.from || !i.to || i.from <= i.to), { message: "from/to must both be set and from <= to" }))
    .query(async ({ ctx, input }) => {
      const { agentAuxLogs, workforceAgents, campaigns, clients } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq, and, gte, lt, or, isNull } = await import("drizzle-orm");
      const { ttDateKey, ttDayBounds } = await import("./_core/time");
      const db = await getDb();
      if (!db) return [];

      // Batch 11 (TL-SCOPE): team leads only see their own team
      const tlFilter = await resolveTeamLeadFilter(ctx);

      const conds = [];
      if (input.traineeCode) conds.push(eq(agentAuxLogs.traineeCode, input.traineeCode));
      // Days are US-Eastern calendar days (Quantum works US hours) so an overnight shift's AUX stays on one day.
      if (input.from && input.to) {
        conds.push(gte(agentAuxLogs.startTime, ttDayBounds(input.from).start), lt(agentAuxLogs.startTime, ttDayBounds(input.to).end));
      } else {
        const date = input.date ?? (input.traineeCode ? null : ttDateKey());
        if (date) { const { start, end } = ttDayBounds(date); conds.push(gte(agentAuxLogs.startTime, start), lt(agentAuxLogs.startTime, end)); }
      }
      // Batch 11 (TL-SCOPE): if team lead, restrict to their agents
      if (tlFilter) conds.push(eq(workforceAgents.teamLeader, tlFilter));

      return db.select({
        id: agentAuxLogs.id, traineeCode: agentAuxLogs.traineeCode, auxType: agentAuxLogs.auxType,
        startTime: agentAuxLogs.startTime, endTime: agentAuxLogs.endTime, durationMs: agentAuxLogs.durationMs, note: agentAuxLogs.note,
        fullName: workforceAgents.fullName, jobTitle: workforceAgents.jobTitle, clientName: clients.name,
      }).from(agentAuxLogs)
        .leftJoin(workforceAgents, eq(workforceAgents.traineeCode, agentAuxLogs.traineeCode))
        .leftJoin(campaigns, eq(campaigns.id, workforceAgents.campaignId))
        .leftJoin(clients, eq(clients.id, campaigns.clientId))
        // AUX is a time-tracking (Quantum) feature: only agents of time-tracking clients, never demo rows.
        // Rows whose agent no longer exists are kept (left join) so nothing is silently hidden from the admin.
        .where(and(...conds,
          or(isNull(workforceAgents.traineeCode), eq(clients.timeTrackingEnabled, true)),
          or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false))))
        .orderBy(agentAuxLogs.startTime)
        .limit(20000);
    }),

  // ─── Clock In / Clock Out ────────────────────────────────────────────────────
  clockIn: agentProcedure.mutation(async ({ ctx }) => {
    const traineeCode = ctx.agent.traineeCode;
    await assertTimeTrackingAccess(traineeCode);
    await closeStaleOpenRows(traineeCode);
    await closeStaleOpenShifts(traineeCode);
    const { agentShifts } = await import("../drizzle/schema");
    const { getDb } = await import("./db");
    const { eq, and, isNull } = await import("drizzle-orm");
    const { ttDateKey } = await import("./_core/time");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    // Race-proof double clock-in: serialize per agent by locking their
    // workforce row (TiDB pessimistic FOR UPDATE) around the check + insert.
    const { sql: sqlLock } = await import("drizzle-orm");
    const now = Date.now();
    const shiftId = await db.transaction(async (tx) => {
      await tx.execute(sqlLock`SELECT id FROM workforce_agents WHERE traineeCode = ${traineeCode} FOR UPDATE`);
      const [open] = await tx.select({ id: agentShifts.id }).from(agentShifts)
        .where(and(eq(agentShifts.traineeCode, traineeCode), isNull(agentShifts.clockOut))).limit(1);
      if (open) throw new TRPCError({ code: "CONFLICT", message: "Already clocked in" });
      const [inserted] = await tx.insert(agentShifts).values({ traineeCode, workforceAgentId: await workforceIdByCode(tx, traineeCode), clockIn: now, date: ttDateKey(now), createdAt: now }).$returningId();
      return inserted?.id ?? null;
    });
    await syncPresenceFromState(traineeCode, null);
    return { ok: true, shiftId };
  }),

  clockOut: agentProcedure.mutation(async ({ ctx }) => {
    const traineeCode = ctx.agent.traineeCode;
    const { agentShifts, agentAuxLogs } = await import("../drizzle/schema");
    const { getDb } = await import("./db");
    const { eq, and, isNull, desc } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    // F17: one locked transaction — close EVERY open AUX and the shift together.
    const durationMs = await db.transaction(async (tx) => {
      await lockAgentRow(tx as never, traineeCode);
      const [active] = await tx.select().from(agentShifts)
        .where(and(eq(agentShifts.traineeCode, traineeCode), isNull(agentShifts.clockOut)))
        .orderBy(desc(agentShifts.clockIn)).limit(1);
      if (!active) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Not clocked in" });
      const clockOut = Date.now();
      // Clocking out also ends any open AUX so nothing dangles overnight.
      const openAux = await tx.select().from(agentAuxLogs)
        .where(and(eq(agentAuxLogs.traineeCode, traineeCode), isNull(agentAuxLogs.endTime)));
      for (const a of openAux) {
        await tx.update(agentAuxLogs).set({ endTime: clockOut, durationMs: Math.max(0, Math.min(clockOut - a.startTime, AUX_MAX_OPEN_MS)) }).where(eq(agentAuxLogs.id, a.id));
      }
      const d = Math.max(0, clockOut - active.clockIn);
      await tx.update(agentShifts).set({ clockOut, durationMs: d }).where(eq(agentShifts.id, active.id));
      return d;
    });
    await syncPresenceFromState(traineeCode, null);
    return { ok: true, durationMs };
  }),

  /** The agent's open shift, else today's most recent shift, else null. */
  myShiftToday: agentProcedure
    .input(z.object({ date: DAY_KEY.optional() }).optional())
    .query(async ({ ctx, input }) => {
      const traineeCode = ctx.agent.traineeCode;
      await closeStaleOpenRows(traineeCode);
      await closeStaleOpenShifts(traineeCode);
      const { agentShifts } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq, and, isNull, desc } = await import("drizzle-orm");
      const { ttDateKey } = await import("./_core/time");
      const db = await getDb();
      if (!db) return null;
      void input; // time-tracking day is US Eastern, not the agent's browser day
      const [open] = await db.select().from(agentShifts)
        .where(and(eq(agentShifts.traineeCode, traineeCode), isNull(agentShifts.clockOut))).orderBy(desc(agentShifts.clockIn)).limit(1);
      if (open) return open;
      const [shift] = await db.select().from(agentShifts)
        .where(and(eq(agentShifts.traineeCode, traineeCode), eq(agentShifts.date, ttDateKey())))
        .orderBy(desc(agentShifts.clockIn)).limit(1);
      return shift ?? null;
    }),

  /**
   * Admin summary of productive (worked) hours per agent for a date range.
   * Productive = shift time − all AUX time. Open records are capped at now.
   */
  /**
   * Batch 9: AUX day by day for ONE agent (Time Tracking → AUX → "Agent by day"). Same attribution rules as the
   * monthly report, split per US-Eastern day, plus that day's schedule state (off day / approved leave).
   * Range is capped at 62 days.
   */
  auxByDay: opsReadProcedure
    .input(z.object({
      traineeCode: z.string().min(1),
      from: DAY_KEY,
      to: DAY_KEY,
    }).refine(i => i.from <= i.to, { message: "from must be on or before to" })
      .refine(i => (Date.parse(i.to) - Date.parse(i.from)) / 86400000 <= 62, { message: "Pick 62 days or fewer." }))
    .query(async ({ ctx, input }) => {
      const { agentShifts, agentAuxLogs, workforceAgents, leaveRequests } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq, and, gte, lt, lte } = await import("drizzle-orm");
      const { ttDayBounds, ttDateKey } = await import("./_core/time");
      const { buildDailyAux } = await import("./auxDaily");
      const { leaveDatesOf } = await import("./leaveDates");
      const { shiftHoursPerDay } = await import("../shared/shiftHours");
      const db = await getDb();
      if (!db) return { agent: null, days: [] };
      const [agent] = await db.select({
        traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, jobTitle: workforceAgents.jobTitle,
        shiftHours: workforceAgents.shiftHours, offDay1: workforceAgents.offDay1, offDay2: workforceAgents.offDay2,
        teamLeader: workforceAgents.teamLeader,
      }).from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1);
      if (!agent) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found." });
      // Batch 11 (TL-SCOPE): team leads can only view their own agents
      const tlFilter = await resolveTeamLeadFilter(ctx);
      if (tlFilter && agent.teamLeader !== tlFilter) throw new TRPCError({ code: "FORBIDDEN", message: "You can only view agents on your team." });
      const AUX_WINDOW_MS = 20 * 3600000;
      const fromMs = ttDayBounds(input.from).start;
      const toMs = ttDayBounds(input.to).end;
      const shifts = await db.select({ clockIn: agentShifts.clockIn, clockOut: agentShifts.clockOut }).from(agentShifts)
        .where(and(eq(agentShifts.traineeCode, input.traineeCode), gte(agentShifts.clockIn, fromMs - AUX_WINDOW_MS), lt(agentShifts.clockIn, toMs)));
      const aux = await db.select({ auxType: agentAuxLogs.auxType, startTime: agentAuxLogs.startTime, endTime: agentAuxLogs.endTime, durationMs: agentAuxLogs.durationMs })
        .from(agentAuxLogs)
        .where(and(eq(agentAuxLogs.traineeCode, input.traineeCode), gte(agentAuxLogs.startTime, fromMs - AUX_WINDOW_MS), lt(agentAuxLogs.startTime, toMs + AUX_WINDOW_MS)));
      const openCapMs = Math.max(1, shiftHoursPerDay(agent.shiftHours) || 9) * 3600000;
      const days = buildDailyAux({ from: input.from, to: input.to, shifts, aux, now: Date.now(), openCapMs, dateKey: ttDateKey, auxWindowMs: AUX_WINDOW_MS });
      // Schedule state per day: approved leave (by type) and off days (honouring one-week swaps).
      const leaves = await db.select().from(leaveRequests).where(and(eq(leaveRequests.traineeCode, input.traineeCode), eq(leaveRequests.status, "approved"), lte(leaveRequests.startDate, input.to), gte(leaveRequests.endDate, input.from)));
      const leaveByDate = new Map<string, string>();
      for (const l of leaves) for (const d of leaveDatesOf(l)) leaveByDate.set(d, l.leaveType ?? "leave");
      const ov = await loadScheduleOverrideMap(input.from);
      return {
        agent: { traineeCode: agent.traineeCode, name: agent.fullName, role: agent.jobTitle ?? null, shiftHours: agent.shiftHours ?? null },
        days: days.map(d => ({
          ...d,
          offDay: isOffWithOverride(agent, { date: d.date, dayOfWeek: new Date(d.date + "T00:00:00Z").getUTCDay() }, ov),
          leaveType: leaveByDate.get(d.date) ?? null,
        })),
      };
    }),

  // ─── Batch 11: Management AUX (AUX-01) ───────────────────────────────────────
  /** Set the mustLogAux flag on a workforce agent (owner/admin only; can't flag owner/admin accounts). */
  setMustLogAux: adminProcedure
    .input(z.object({ traineeCode: z.string().min(1), mustLogAux: z.boolean() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { workforceAgents } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      // Prevent flagging owner/admin accounts
      const [agent] = await db.select({ openId: workforceAgents.openId }).from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1);
      if (!agent) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
      if (agent.openId && input.mustLogAux) {
        const { users } = await import("../drizzle/schema");
        const [u] = await db.select({ role: users.role }).from(users).where(eq(users.openId, agent.openId)).limit(1);
        if (u && (u.role === "owner" || u.role === "admin")) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot set mustLogAux on owner/admin accounts." });
        }
      }
      await db.update(workforceAgents).set({ mustLogAux: input.mustLogAux }).where(eq(workforceAgents.traineeCode, input.traineeCode));
      return { ok: true };
    }),

  // Batch 35 (audit A08): the supervisor-managed routes follow the SAME locked transitions as the agent's own
  // clock: lock the employee row, check, write — so two supervisors (or a supervisor and the agent) cannot both
  // clock in or both open a break; clocking out closes every open break; each action is audited.

  /** Management AUX: admin clocks in a mustLogAux agent. */
  mgmtAuxClockIn: opsWriteProcedure
    .input(z.object({ traineeCode: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { agentShifts, workforceAgents } = await import("../drizzle/schema");
      const { eq, and, isNull } = await import("drizzle-orm");
      const { ttDateKey } = await import("./_core/time");
      const now = Date.now();
      await db.transaction(async (tx) => {
        await lockAgentRow(tx as never, input.traineeCode);
        const [wf] = await tx.select({ mustLogAux: workforceAgents.mustLogAux }).from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1);
        if (!wf?.mustLogAux) throw new TRPCError({ code: "BAD_REQUEST", message: "Agent is not flagged for management AUX." });
        const [open] = await tx.select({ id: agentShifts.id }).from(agentShifts).where(and(eq(agentShifts.traineeCode, input.traineeCode), isNull(agentShifts.clockOut))).limit(1);
        if (open) throw new TRPCError({ code: "CONFLICT", message: "Agent already has an open shift." });
        await tx.insert(agentShifts).values({ traineeCode: input.traineeCode, workforceAgentId: await workforceIdByCode(tx, input.traineeCode), date: ttDateKey(now), clockIn: now, createdAt: now });
      });
      await auditEntry(ctx.user, "mgmt_aux_clock_in", "agent", input.traineeCode, JSON.stringify({ clockIn: now }));
      return { ok: true, clockIn: now };
    }),

  /** Management AUX: admin clocks out a mustLogAux agent. */
  mgmtAuxClockOut: opsWriteProcedure
    .input(z.object({ traineeCode: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { agentShifts, agentAuxLogs, workforceAgents } = await import("../drizzle/schema");
      const { eq, and, isNull, desc } = await import("drizzle-orm");
      const now = Date.now();
      const out = await db.transaction(async (tx) => {
        await lockAgentRow(tx as never, input.traineeCode);
        const [wf] = await tx.select({ mustLogAux: workforceAgents.mustLogAux }).from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1);
        if (!wf?.mustLogAux) throw new TRPCError({ code: "BAD_REQUEST", message: "Agent is not flagged for management AUX." });
        const [open] = await tx.select({ id: agentShifts.id, clockIn: agentShifts.clockIn }).from(agentShifts).where(and(eq(agentShifts.traineeCode, input.traineeCode), isNull(agentShifts.clockOut))).orderBy(desc(agentShifts.clockIn)).limit(1);
        if (!open) throw new TRPCError({ code: "NOT_FOUND", message: "No open shift to clock out." });
        // Clocking out also ends every open break, exactly like the agent's own clock-out.
        const openAux = await tx.select().from(agentAuxLogs).where(and(eq(agentAuxLogs.traineeCode, input.traineeCode), isNull(agentAuxLogs.endTime)));
        for (const a of openAux) {
          await tx.update(agentAuxLogs).set({ endTime: now, durationMs: Math.max(0, Math.min(now - a.startTime, AUX_MAX_OPEN_MS)) }).where(eq(agentAuxLogs.id, a.id));
        }
        const durationMs = Math.max(0, now - open.clockIn);
        await tx.update(agentShifts).set({ clockOut: now, durationMs }).where(eq(agentShifts.id, open.id));
        return { durationMs, closedBreaks: openAux.length };
      });
      await auditEntry(ctx.user, "mgmt_aux_clock_out", "agent", input.traineeCode, JSON.stringify({ clockOut: now, ...out }));
      return { ok: true, clockOut: now, durationMs: out.durationMs };
    }),

  /** Management AUX: admin starts a break for a mustLogAux agent. */
  mgmtAuxStartBreak: opsWriteProcedure
    .input(z.object({ traineeCode: z.string().min(1), auxType: z.enum(["break", "meeting", "coaching", "prayer", "other"]).default("break") }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { agentAuxLogs, workforceAgents } = await import("../drizzle/schema");
      const { eq, and, isNull } = await import("drizzle-orm");
      const now = Date.now();
      await db.transaction(async (tx) => {
        await lockAgentRow(tx as never, input.traineeCode);
        const [wf] = await tx.select({ mustLogAux: workforceAgents.mustLogAux }).from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1);
        if (!wf?.mustLogAux) throw new TRPCError({ code: "BAD_REQUEST", message: "Agent is not flagged for management AUX." });
        const [openAux] = await tx.select({ id: agentAuxLogs.id }).from(agentAuxLogs).where(and(eq(agentAuxLogs.traineeCode, input.traineeCode), isNull(agentAuxLogs.endTime))).limit(1);
        if (openAux) throw new TRPCError({ code: "CONFLICT", message: "Agent already has an open break." });
        await tx.insert(agentAuxLogs).values({ traineeCode: input.traineeCode, workforceAgentId: await workforceIdByCode(tx, input.traineeCode), auxType: input.auxType, startTime: now, note: `Managed by ${ctx.user?.name ?? ctx.user?.email ?? "admin"}`, createdAt: now });
      });
      await auditEntry(ctx.user, "mgmt_aux_start_break", "agent", input.traineeCode, JSON.stringify({ auxType: input.auxType, startTime: now }));
      return { ok: true, startTime: now };
    }),

  /** Management AUX: admin ends a break for a mustLogAux agent. */
  mgmtAuxEndBreak: opsWriteProcedure
    .input(z.object({ traineeCode: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { agentAuxLogs, workforceAgents } = await import("../drizzle/schema");
      const { eq, and, isNull, desc } = await import("drizzle-orm");
      const now = Date.now();
      const durationMs = await db.transaction(async (tx) => {
        await lockAgentRow(tx as never, input.traineeCode);
        const [wf] = await tx.select({ mustLogAux: workforceAgents.mustLogAux }).from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1);
        if (!wf?.mustLogAux) throw new TRPCError({ code: "BAD_REQUEST", message: "Agent is not flagged for management AUX." });
        const [openAux] = await tx.select({ id: agentAuxLogs.id, startTime: agentAuxLogs.startTime }).from(agentAuxLogs).where(and(eq(agentAuxLogs.traineeCode, input.traineeCode), isNull(agentAuxLogs.endTime))).orderBy(desc(agentAuxLogs.startTime)).limit(1);
        if (!openAux) throw new TRPCError({ code: "NOT_FOUND", message: "No open break to end." });
        const d = Math.max(0, Math.min(now - openAux.startTime, AUX_MAX_OPEN_MS));
        await tx.update(agentAuxLogs).set({ endTime: now, durationMs: d }).where(eq(agentAuxLogs.id, openAux.id));
        return d;
      });
      await auditEntry(ctx.user, "mgmt_aux_end_break", "agent", input.traineeCode, JSON.stringify({ endTime: now, durationMs }));
      return { ok: true, endTime: now, durationMs };
    }),

  /** Management AUX: list mustLogAux agents with their current clock/break state. */
  mgmtAuxAgents: opsReadProcedure.query(async () => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return [];
    const { workforceAgents, agentShifts, agentAuxLogs } = await import("../drizzle/schema");
    const { eq, and, isNull, or } = await import("drizzle-orm");
    const FORMER = ["resigned", "terminated", "blacklisted"];
    const agents = await db.select({
      traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName,
      jobTitle: workforceAgents.jobTitle, agentStatus: workforceAgents.agentStatus,
      teamLeader: workforceAgents.teamLeader,
    }).from(workforceAgents).where(and(eq(workforceAgents.mustLogAux, true), or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false))));
    // Filter out former agents
    const active = agents.filter(a => !a.agentStatus || !FORMER.includes(a.agentStatus));
    // For each agent, get their current shift and break status
    const result = await Promise.all(active.map(async (a) => {
      const [openShift] = await db.select({ id: agentShifts.id, clockIn: agentShifts.clockIn }).from(agentShifts).where(and(eq(agentShifts.traineeCode, a.traineeCode), isNull(agentShifts.clockOut))).limit(1);
      const [openBreak] = await db.select({ id: agentAuxLogs.id, startTime: agentAuxLogs.startTime, auxType: agentAuxLogs.auxType }).from(agentAuxLogs).where(and(eq(agentAuxLogs.traineeCode, a.traineeCode), isNull(agentAuxLogs.endTime))).limit(1);
      return { ...a, clockedIn: !!openShift, clockInTime: openShift?.clockIn ?? null, onBreak: !!openBreak, breakStartTime: openBreak?.startTime ?? null, breakType: openBreak?.auxType ?? null };
    }));
    return result;
  }),

  workedSummary: opsReadProcedure
    .input(z.object({
      clientId: z.number().int().positive().optional(),
      traineeCode: z.string().optional(),
      from: DAY_KEY,
      to: DAY_KEY,
    }))
    .query(async ({ ctx, input }) => {
      const { agentShifts, agentAuxLogs, workforceAgents } = await import("../drizzle/schema");
      const { getDb, listWorkforceAgentsByClient } = await import("./db");
      const { eq, and, gte, lt, inArray, or, isNull } = await import("drizzle-orm");
      const { ttDayBounds, ttDateKey: ttDateKeyFn } = await import("./_core/time");
      const db = await getDb();
      if (!db) return [];

      // Batch 11 (TL-SCOPE): team leads only see their own team
      const tlFilter = await resolveTeamLeadFilter(ctx);

      // Range is in US-Eastern calendar days (Quantum works US hours).
      const fromMs = ttDayBounds(input.from).start;
      const toMs = ttDayBounds(input.to).end;

      type AgentRow = { traineeCode: string; fullName: string; shiftHours: string | null; offDay1: number | null; offDay2: number | null; jobTitle: string | null; joinDate: number | null; agentStatus: string | null; nestingStatus: string | null; campaignId: number | null; teamLeader: string | null };
      const cols = { traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, shiftHours: workforceAgents.shiftHours, offDay1: workforceAgents.offDay1, offDay2: workforceAgents.offDay2, jobTitle: workforceAgents.jobTitle, joinDate: workforceAgents.joinDate, agentStatus: workforceAgents.agentStatus, nestingStatus: workforceAgents.nestingStatus, campaignId: workforceAgents.campaignId, teamLeader: workforceAgents.teamLeader };
      const notDemo = or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false));
      let agents: AgentRow[];
      if (input.traineeCode) {
        const [wa] = await db.select(cols).from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1);
        agents = wa ? [wa] : [];
      } else if (input.clientId) {
        const rows = await listWorkforceAgentsByClient(input.clientId, true); // former agents too — the drop rules below decide
        agents = rows.map(r => ({ traineeCode: r.traineeCode, fullName: r.fullName, shiftHours: r.shiftHours ?? null, offDay1: r.offDay1 ?? null, offDay2: r.offDay2 ?? null, jobTitle: (r as { jobTitle?: string | null }).jobTitle ?? null, joinDate: r.joinDate ?? null, agentStatus: r.agentStatus ?? null, nestingStatus: (r as { nestingStatus?: string | null }).nestingStatus ?? null, campaignId: r.campaignId ?? null, teamLeader: (r as { teamLeader?: string | null }).teamLeader ?? null }));
      } else {
        // Time tracking is a per-client feature: the monthly report only ever covers agents of clients that
        // have it enabled (Quantum). Apello agents are never listed here.
        const { campaigns: campT, clients: clT } = await import("../drizzle/schema");
        const rows = await db.select(cols).from(workforceAgents)
          .innerJoin(campT, eq(campT.id, workforceAgents.campaignId))
          .innerJoin(clT, eq(clT.id, campT.clientId))
          .where(and(notDemo, eq(clT.timeTrackingEnabled, true)));
        agents = rows;
      }
      // Batch 11 (TL-SCOPE): filter to own team only
      if (tlFilter) agents = agents.filter(a => a.teamLeader === tlFilter);
      if (agents.length === 0) return [];
      const traineeCodes = agents.map(a => a.traineeCode);

      // Client name per campaign (for the "Quantum Client" column)
      const { campaigns, clients, leaveRequests, attendanceExceptions } = await import("../drizzle/schema");
      const campRows = await db.select({ id: campaigns.id, clientName: clients.name, workDays: campaigns.workDays }).from(campaigns).leftJoin(clients, eq(campaigns.clientId, clients.id));
      const clientByCampaign = new Map(campRows.map(c => [c.id, c.clientName ?? null]));
      const weekdaysOnly = new Set(campRows.filter(c => c.workDays === "weekdays").map(c => c.id));

      // Shifts in range own the hours. Shifts that started up to 20h BEFORE the range are fetched too, only so
      // their AUX can be attributed to them (and therefore excluded here) — they are never counted.
      const AUX_WINDOW_MS = 20 * 3600000;
      const shiftsWide = await db.select().from(agentShifts).where(and(inArray(agentShifts.traineeCode, traineeCodes), gte(agentShifts.clockIn, fromMs - AUX_WINDOW_MS), lt(agentShifts.clockIn, toMs)));
      const shifts = shiftsWide.filter(s => s.clockIn >= fromMs);
      const shiftsByCode = new Map<string, typeof shiftsWide>();
      for (const sh of shiftsWide) { const arr = shiftsByCode.get(sh.traineeCode) ?? []; arr.push(sh); shiftsByCode.set(sh.traineeCode, arr); }
      // Pre-index shifts in range by traineeCode for O(1) lookup
      const shiftsByCodeInRange = new Map<string, typeof shifts>();
      for (const sh of shifts) { const arr = shiftsByCodeInRange.get(sh.traineeCode) ?? []; arr.push(sh); shiftsByCodeInRange.set(sh.traineeCode, arr); }
      // AUX belongs to the SHIFT it falls inside: an overnight shift's late AUX counts against that shift's day,
      // not the next day. Fetch a wider window, keep rows inside one of the range's shifts, plus orphan rows
      // (no shift at all) that start inside the range.
      const auxRaw = await db.select().from(agentAuxLogs).where(and(inArray(agentAuxLogs.traineeCode, traineeCodes), gte(agentAuxLogs.startTime, fromMs), lt(agentAuxLogs.startTime, toMs + AUX_WINDOW_MS)));
      const nowForAttr = Date.now();
      // Exclusive ownership: an AUX belongs to the (single) shift it falls inside; it is counted here iff that
      // shift is in range. An orphan AUX (no shift) counts iff it starts inside the range. Never double-counted
      // across adjacent months.
      const auxLogs = auxRaw.filter(l => {
        const owner = (shiftsByCode.get(l.traineeCode) ?? []).find(s => l.startTime >= s.clockIn && l.startTime < (s.clockOut ?? Math.min(nowForAttr, s.clockIn + AUX_WINDOW_MS)));
        if (owner) return owner.clockIn >= fromMs && owner.clockIn < toMs;
        return l.startTime >= fromMs && l.startTime < toMs;
      });
      // Pre-index AUX logs by traineeCode for O(1) lookup
      const auxByCode = new Map<string, typeof auxLogs>();
      for (const l of auxLogs) { const arr = auxByCode.get(l.traineeCode) ?? []; arr.push(l); auxByCode.set(l.traineeCode, arr); }
      // Approved leave overlapping the range → PTO hours; reviewed/pending late-early exceptions → count
      const { lte: lteOp, like } = await import("drizzle-orm");
      const leaves = await db.select().from(leaveRequests).where(and(inArray(leaveRequests.traineeCode, traineeCodes), eq(leaveRequests.status, "approved"), lteOp(leaveRequests.startDate, input.to), gte(leaveRequests.endDate, input.from)));
      const excs = await db.select({ traineeCode: attendanceExceptions.traineeCode, date: attendanceExceptions.date, note: attendanceExceptions.note }).from(attendanceExceptions).where(and(inArray(attendanceExceptions.traineeCode, traineeCodes), gte(attendanceExceptions.date, input.from), lteOp(attendanceExceptions.date, input.to)));
      // Pre-index leaves and exceptions by traineeCode for O(1) lookup
      const leavesByCode = new Map<string, typeof leaves>();
      for (const l of leaves) { const arr = leavesByCode.get(l.traineeCode) ?? []; arr.push(l); leavesByCode.set(l.traineeCode, arr); }
      const excCountByCode = new Map<string, number>();
      for (const e of excs) { if (isExcused(e.note)) continue; /* Batch 66: excused lateness is not counted */ excCountByCode.set(e.traineeCode, (excCountByCode.get(e.traineeCode) ?? 0) + 1); }
      // Last working day of former agents (resigned / terminated) so their scheduled hours stop there.
      const { agentSeparations } = await import("../drizzle/schema");
      const seps = await db.select({ agentCode: agentSeparations.agentCode, lastWorkingDay: agentSeparations.lastWorkingDay, effectiveAt: agentSeparations.effectiveAt }).from(agentSeparations).where(inArray(agentSeparations.agentCode, traineeCodes));
      const lastDayByCode = new Map<string, string>();
      for (const sp of seps) {
        const d = sp.lastWorkingDay ?? (sp.effectiveAt ? new Date(sp.effectiveAt).toISOString().slice(0, 10) : null);
        if (!d) continue;
        const prev = lastDayByCode.get(sp.agentCode);
        if (!prev || d > prev) lastDayByCode.set(sp.agentCode, d);
      }
      const FORMER = new Set(["resigned", "terminated", "blacklisted"]);

      const { shiftHoursPerDay } = await import("../shared/shiftHours");
      const parseDailyHours = (shiftHours: string | null): number => shiftHoursPerDay(shiftHours);
      // Batch 6 item 12: scheduled days honour one-week swap overrides.
      const __ovSummary = await loadScheduleOverrideMap(input.from); // every override in the report range
      function countWorkingDays(from: string, to: string, offDay1: number | null, offDay2: number | null, traineeCode?: string, campaignWeekdaysOnly = false): number {
        let count = 0;
        const cur = new Date(from + "T00:00:00Z"); const end = new Date(to + "T00:00:00Z");
        while (cur <= end) {
          const key = cur.toISOString().slice(0, 10);
          const dow = cur.getUTCDay();
          // Batch 10 (OPS-18): same rule as the Operation Plan — a weekdays-only campaign is off Sat & Sun.
          const campaignOff = campaignWeekdaysOnly && (dow === 0 || dow === 6);
          if (!campaignOff && !isOffWithOverride({ traineeCode, offDay1, offDay2 }, { date: key, dayOfWeek: dow }, __ovSummary)) count++;
          cur.setUTCDate(cur.getUTCDate() + 1);
        }
        return count;
      }

      const { leaveDatesOf } = await import("./leaveDates");
      const { scheduledDates, dayByDayDeficit } = await import("./attendanceDeficit");

      const now = Date.now();
      const rowsOut = agents.map(agent => {
        const myShifts = shiftsByCodeInRange.get(agent.traineeCode) ?? [];
        const myAux = auxByCode.get(agent.traineeCode) ?? [];
        // Scheduled window = report range clipped to [join date, last working day]. A mid-month joiner or
        // leaver is only scheduled for the days they were actually employed.
        const joinKey = agent.joinDate ? ttDateKeyFn(agent.joinDate) : null;
        const isFormer = FORMER.has(agent.agentStatus ?? "");
        const lastKey = isFormer ? (lastDayByCode.get(agent.traineeCode) ?? null) : null;
        const schedFrom = joinKey && joinKey > input.from ? joinKey : input.from;
        // Batch 10 (OPS-02): days that haven't happened yet are not "unplanned" — the schedule stops at yesterday
        // (US-Eastern), so the current month isn't shown as mostly absent. Today's work still counts as worked.
        const yesterdayKey = (() => { const d = new Date(`${ttDateKeyFn(Date.now())}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
        let schedTo = lastKey && lastKey < input.to ? lastKey : input.to;
        if (schedTo > yesterdayKey) schedTo = yesterdayKey;
        // Batch 10 (OPS-18): a frozen or inactive agent isn't scheduled (they'd pile up "unplanned" hours).
        // Only for a range that reaches the present: today's status says nothing about last month, when they may
        // well have been active (a past report must keep showing their real absences).
        const notScheduled = (agent.agentStatus === "frozen" || agent.agentStatus === "inactive") && input.to >= yesterdayKey;
        // Batch 35 (A10/A13): the scheduled DAYS themselves, by the one calendar rule (campaign weekdays-only +
        // one-week swaps). Leave and absence below are judged against exactly these days.
        const campaignWeekdaysOnly = agent.campaignId != null && weekdaysOnly.has(agent.campaignId);
        const schedList = notScheduled || schedTo < schedFrom ? [] : scheduledDates(schedFrom, schedTo, (date, dow) => {
          if (campaignWeekdaysOnly && (dow === 0 || dow === 6)) return false;
          return !isOffWithOverride({ traineeCode: agent.traineeCode, offDay1: agent.offDay1, offDay2: agent.offDay2 }, { date, dayOfWeek: dow }, __ovSummary);
        });
        const schedDays = schedList.length;
        const hadActivity = myShifts.length > 0 || myAux.length > 0;
        // Former agents with no scheduled days AND no activity in the range do not belong in this month's report.
        if (isFormer && schedDays === 0 && !hadActivity) return null;
        // A former agent whose last day is unknown and who has no activity this month: also drop (they left earlier).
        if (isFormer && !lastKey && !hadActivity) return null;
        const dailyHrsForPto = parseDailyHours(agent.shiftHours);
        // F12: count only the dates actually requested (Mon+Fri = 2 days, not the Mon–Fri span).
        // Batch 6 item 2: only PAID leave (casual/annual) is PTO. Approved UNPAID leave is reported on its own
        // and, per the existing policy (unplanned = scheduled − worked − PTO), stays inside unplanned hours.
        const myLeaves = leavesByCode.get(agent.traineeCode) ?? [];
        // PTO is counted over the same window as the schedule (future leave isn't "covering" anything yet), and —
        // Batch 35 (A10) — only on days the schedule itself counts as working days.
        const lateEarly = excCountByCode.get(agent.traineeCode) ?? 0;
        // Open (forgotten) shifts count at most one scheduled day, never days of phantom hours.
        const openCapMs = Math.max(1, dailyHrsForPto || 9) * 3600000;
        const shiftDur = (s: typeof myShifts[number]) => s.clockOut ? Math.max(0, s.clockOut - s.clockIn) : Math.min(Math.max(0, now - s.clockIn), openCapMs);
        const shiftMs = myShifts.reduce((acc, s) => acc + shiftDur(s), 0);
        // Batch 35 (A13): productive time per DAY (the day the shift started), so a missed day is not hidden by
        // hours worked on another day.
        const shiftMsByDay = new Map<string, number>();
        for (const s of myShifts) { const d = ttDateKeyFn(s.clockIn); shiftMsByDay.set(d, (shiftMsByDay.get(d) ?? 0) + shiftDur(s)); }
        const auxMsByDay = new Map<string, number>();
        const auxByType: Record<string, number> = {};
        for (const log of myAux) {
          // An abandoned open AUX never counts more than one scheduled day (same cap as an open shift).
          const durMs = log.durationMs ?? (log.endTime != null ? Math.max(0, log.endTime - log.startTime) : Math.min(Math.max(0, now - log.startTime), openCapMs));
          if (durMs < AUX_MIN_DURATION_MS) continue; // skip accidental clicks
          auxByType[log.auxType] = (auxByType[log.auxType] ?? 0) + durMs;
          const owner = (shiftsByCode.get(log.traineeCode) ?? []).find(s => log.startTime >= s.clockIn && log.startTime < (s.clockOut ?? Math.min(nowForAttr, s.clockIn + AUX_WINDOW_MS)));
          const day = ttDateKeyFn(owner ? owner.clockIn : log.startTime);
          auxMsByDay.set(day, (auxMsByDay.get(day) ?? 0) + durMs);
        }
        const workedMsByDay = new Map<string, number>();
        shiftMsByDay.forEach((ms, d) => workedMsByDay.set(d, Math.max(0, ms - (auxMsByDay.get(d) ?? 0))));
        const perDay = dayByDayDeficit({
          scheduled: schedList,
          dailyHours: dailyHrsForPto,
          workedMsByDay,
          paidLeaveDates: myLeaves.filter(l => l.leaveType !== "unpaid").flatMap(l => leaveDatesOf(l)),
          unpaidLeaveDates: myLeaves.filter(l => l.leaveType === "unpaid").flatMap(l => leaveDatesOf(l)),
        });
        const ptoHrs = Math.round(perDay.ptoDays * dailyHrsForPto * 100) / 100;
        const unpaidLeaveHrs = Math.round(perDay.unpaidLeaveDays * dailyHrsForPto * 100) / 100;
        const totalAuxMs = Object.values(auxByType).reduce((a, b) => a + b, 0);
        const productiveMs = Math.max(0, shiftMs - totalAuxMs);
        const scheduledHrs = Math.round(parseDailyHours(agent.shiftHours) * schedDays * 100) / 100;
        const auxMinutes: Record<string, number> = {};
        for (const [type, ms] of Object.entries(auxByType)) auxMinutes[type] = Math.round((ms / 60000) * 100) / 100;
        const workedHrs = Math.round((productiveMs / 3600000) * 100) / 100;
        // Unplanned = for each scheduled day, the part not covered by that day's work or by paid leave.
        // Summed day by day (owner decision 23 Nov 2026): work on another day never cancels a missed day.
        const unplannedHrs = perDay.unplannedHours;
        const statusLabel = (() => {
          const base = agent.agentStatus ? agent.agentStatus.charAt(0).toUpperCase() + agent.agentStatus.slice(1) : "—";
          if (agent.agentStatus === "active" && agent.nestingStatus === "nesting") return "Active (training)";
          return base;
        })();
        return {
          traineeCode: agent.traineeCode, name: agent.fullName, scheduledHrs,
          workedHrs,
          shiftHrs: Math.round((shiftMs / 3600000) * 100) / 100,
          auxMinutes,
          // Roster / client-report columns
          clientName: agent.campaignId != null ? (clientByCampaign.get(agent.campaignId) ?? null) : null,
          role: agent.jobTitle ?? null,
          startDate: agent.joinDate ? new Date(agent.joinDate).toISOString().slice(0, 10) : null,
          ptoHrs,
          unpaidLeaveHrs,
          unplannedHrs,
          lateEarly,
          status: statusLabel,
          agentStatus: agent.agentStatus,
        };
      });
      return rowsOut.filter((r): r is NonNullable<typeof r> => r !== null);
    }),

  /** Entries auto-closed by the system that an admin should review and possibly correct. */
  needsReview: opsReadProcedure
    .input(z.object({
      from: DAY_KEY,
      to: DAY_KEY,
    }))
    .query(async ({ input }) => {
      const { agentAuxLogs, agentShifts, workforceAgents, campaigns, clients } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq, and, gte, lt, isNotNull, or, isNull } = await import("drizzle-orm");
      const { ttDayBounds } = await import("./_core/time");
      const db = await getDb();
      if (!db) return { auxEntries: [], shiftEntries: [] };
      const fromMs = ttDayBounds(input.from).start;
      const toMs = ttDayBounds(input.to).end;
      const notDemo = or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false));
      // Auto-closed AUX entries
      const auxEntries = await db.select({
        id: agentAuxLogs.id, traineeCode: agentAuxLogs.traineeCode, auxType: agentAuxLogs.auxType,
        startTime: agentAuxLogs.startTime, endTime: agentAuxLogs.endTime, durationMs: agentAuxLogs.durationMs,
        note: agentAuxLogs.note, autoClosedAt: agentAuxLogs.autoClosedAt,
        fullName: workforceAgents.fullName, clientName: clients.name,
      }).from(agentAuxLogs)
        .leftJoin(workforceAgents, eq(workforceAgents.traineeCode, agentAuxLogs.traineeCode))
        .leftJoin(campaigns, eq(campaigns.id, workforceAgents.campaignId))
        .leftJoin(clients, eq(clients.id, campaigns.clientId))
        .where(and(
          isNotNull(agentAuxLogs.autoClosedAt),
          gte(agentAuxLogs.startTime, fromMs), lt(agentAuxLogs.startTime, toMs),
          notDemo
        ))
        .orderBy(agentAuxLogs.startTime)
        .limit(5000);
      // Auto-closed shift entries
      const shiftEntries = await db.select({
        id: agentShifts.id, traineeCode: agentShifts.traineeCode,
        clockIn: agentShifts.clockIn, clockOut: agentShifts.clockOut, durationMs: agentShifts.durationMs,
        date: agentShifts.date, autoClosedAt: agentShifts.autoClosedAt,
        fullName: workforceAgents.fullName, clientName: clients.name,
      }).from(agentShifts)
        .leftJoin(workforceAgents, eq(workforceAgents.traineeCode, agentShifts.traineeCode))
        .leftJoin(campaigns, eq(campaigns.id, workforceAgents.campaignId))
        .leftJoin(clients, eq(clients.id, campaigns.clientId))
        .where(and(
          or(isNotNull(agentShifts.autoClosedAt), gte(agentShifts.durationMs, 39600000)),
          gte(agentShifts.clockIn, fromMs), lt(agentShifts.clockIn, toMs),
          notDemo
        ))
        .orderBy(agentShifts.clockIn)
        .limit(5000);
      return { auxEntries, shiftEntries };
    }),

  /**
   * Comprehensive time-data export: one CSV with DAY rows (per agent per day)
   * and AUX rows (per AUX entry). Covers all time-tracking agents.
   */
  timeExport: opsReadProcedure
    .input(z.object({
      from: DAY_KEY,
      to: DAY_KEY,
    })
      // Batch 70 (audit F12): the export used to stop quietly after 400 days and hand over a file that looked whole.
      .refine(i => i.from <= i.to, { message: "The start date is after the end date." })
      .refine(i => (Date.parse(i.to) - Date.parse(i.from)) / 86400000 < TIME_EXPORT_MAX_DAYS, { message: `Pick ${TIME_EXPORT_MAX_DAYS} days or fewer for one export. For a longer period, export it in parts — nothing is left out that way.` }))
    .query(async ({ input }) => {
      const { agentShifts, agentAuxLogs, workforceAgents, campaigns, clients, leaveRequests, attendanceExceptions, auditLog } = await import("../drizzle/schema");
      const { getDb, listWorkforceAgentsByClient } = await import("./db");
      const { eq, and, gte, lt, lte, inArray, or, isNull, isNotNull, desc } = await import("drizzle-orm");
      const { ttDayBounds, ttDateKey: ttDateKeyFn, TIME_TRACKING_TZ } = await import("./_core/time");
      const { shiftHoursPerDay } = await import("../shared/shiftHours");
      const { leaveWorkingDaysInRange, leaveDatesOf } = await import("./leaveDates");
      const db = await getDb();
      // Batch 70 (audit F28): a database that cannot be reached is an error, not "no data for this range".
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The Hub could not reach its database, so nothing was exported. This is not an empty period — try again in a minute." });

      const fromMs = ttDayBounds(input.from).start;
      const toMs = ttDayBounds(input.to).end;

      // ── Agents ──
      const { campaigns: campT, clients: clT } = await import("../drizzle/schema");
      const notDemo = or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false));
      const agentRows = await db.select({
        traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName,
        shiftHours: workforceAgents.shiftHours, offDay1: workforceAgents.offDay1,
        offDay2: workforceAgents.offDay2, jobTitle: workforceAgents.jobTitle,
        campaignId: workforceAgents.campaignId,
        joinDate: workforceAgents.joinDate, agentStatus: workforceAgents.agentStatus,
      }).from(workforceAgents)
        .innerJoin(campT, eq(campT.id, workforceAgents.campaignId))
        .innerJoin(clT, eq(clT.id, campT.clientId))
        .where(and(notDemo, eq(clT.timeTrackingEnabled, true)));
      if (!agentRows.length) return { csv: "", filename: "" };
      const traineeCodes = agentRows.map(a => a.traineeCode);
      // Client name per campaign
      const campRows = await db.select({ id: campaigns.id, clientName: clients.name, workDays: campaigns.workDays }).from(campaigns).leftJoin(clients, eq(campaigns.clientId, clients.id));
      const clientByCampaign = new Map(campRows.map(c => [c.id, c.clientName ?? ""]));
      // Batch 56 (re-audit N03): the export uses the SAME calendar as the Monthly Hours screen — campaign
      // weekdays-only rule, one-week off-day swaps, join date, last working day, and "up to yesterday".
      const weekdaysOnly = new Set(campRows.filter(c => c.workDays === "weekdays").map(c => c.id));
      const overrides = await loadScheduleOverrideMap(input.from);
      const { agentSeparations } = await import("../drizzle/schema");
      const seps = await db.select({ agentCode: agentSeparations.agentCode, lastWorkingDay: agentSeparations.lastWorkingDay, effectiveAt: agentSeparations.effectiveAt }).from(agentSeparations).where(inArray(agentSeparations.agentCode, traineeCodes));
      const lastDayByCode = new Map<string, string>();
      for (const sp of seps) {
        const d = sp.lastWorkingDay ?? (sp.effectiveAt ? new Date(sp.effectiveAt).toISOString().slice(0, 10) : null);
        if (!d) continue;
        const prev = lastDayByCode.get(sp.agentCode);
        if (!prev || d > prev) lastDayByCode.set(sp.agentCode, d);
      }
      const FORMER = new Set(["resigned", "terminated", "blacklisted"]);
      const yesterdayKey = (() => { const d = new Date(`${ttDateKeyFn(Date.now())}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
      const { exportDayMinutes } = await import("./attendanceDeficit");

      // ── Shifts + AUX in range ──
      const shifts = await db.select().from(agentShifts).where(and(
        inArray(agentShifts.traineeCode, traineeCodes),
        gte(agentShifts.clockIn, fromMs), lt(agentShifts.clockIn, toMs)
      )).orderBy(agentShifts.clockIn);
      // AUX is fetched a little past the range so an overnight shift's late breaks still count against that shift;
      // only AUX that starts inside the range gets its own line.
      const EXPORT_AUX_WINDOW_MS = 20 * 3600000;
      const auxWide = await db.select().from(agentAuxLogs).where(and(
        inArray(agentAuxLogs.traineeCode, traineeCodes),
        gte(agentAuxLogs.startTime, fromMs), lt(agentAuxLogs.startTime, toMs + EXPORT_AUX_WINDOW_MS)
      )).orderBy(agentAuxLogs.startTime);
      const auxAll = auxWide.filter(a => a.startTime < toMs);
      const auxWideByCode = new Map<string, typeof auxWide>();
      for (const a of auxWide) { const arr = auxWideByCode.get(a.traineeCode) ?? []; arr.push(a); auxWideByCode.set(a.traineeCode, arr); }

      // ── PTO (approved leave in range) ──
      const leaves = await db.select().from(leaveRequests).where(and(
        inArray(leaveRequests.traineeCode, traineeCodes),
        eq(leaveRequests.status, "approved"),
        lte(leaveRequests.startDate, input.to), gte(leaveRequests.endDate, input.from)
      ));
      // Build a set of (traineeCode, date) pairs with approved PTO
      // Batch 56 (re-audit N03): only PAID leave (casual / annual) is PTO. Approved UNPAID leave is kept apart —
      // it used to be written into the PTO column with nothing unpaid.
      const ptoSet = new Set<string>();
      const unpaidLeaveSet = new Set<string>();
      for (const lv of leaves) {
        const dates = leaveDatesOf(lv);
        for (const d of dates) {
          if (d >= input.from && d <= input.to) (lv.leaveType === "unpaid" ? unpaidLeaveSet : ptoSet).add(lv.traineeCode + ":" + d);
        }
      }

      // ── Attendance exceptions (late / left early) ──
      const excs = await db.select().from(attendanceExceptions).where(and(
        inArray(attendanceExceptions.traineeCode, traineeCodes),
        gte(attendanceExceptions.date, input.from), lte(attendanceExceptions.date, input.to)
      ));
      // Map: traineeCode:date → { lateMins, earlyMins }
      const excMap = new Map<string, { lateMins: number; earlyMins: number }>();
      for (const ex of excs) {
        if (isExcused(ex.note)) continue; // Batch 66: excused minutes are not shown as late / left early
        const key = ex.traineeCode + ":" + ex.date;
        const cur = excMap.get(key) ?? { lateMins: 0, earlyMins: 0 };
        if (ex.exceptionType === "late") cur.lateMins += ex.minutesLate ?? 0;
        if (ex.exceptionType === "early_departure") cur.earlyMins += ex.minutesLate ?? 0;
        excMap.set(key, cur);
      }

      // ── Audit log for edits (AUX + shift) ──
      const auxIds = auxAll.map(a => String(a.id));
      const shiftIds = shifts.map(s => String(s.id));
      const auditRows = auxIds.length + shiftIds.length > 0
        ? await db.select().from(auditLog).where(and(
            or(
              ...(auxIds.length ? [and(eq(auditLog.targetType, "agent_aux_log"), inArray(auditLog.targetId, auxIds))] : []),
              ...(shiftIds.length ? [and(eq(auditLog.targetType, "agent_shift"), inArray(auditLog.targetId, shiftIds))] : [])
            )
          )).orderBy(desc(auditLog.createdAt))
        : [];
      // Latest edit per target
      type EditInfo = { edited: boolean; originalValue: string; editReason: string; editedBy: string };
      const auxEdits = new Map<number, EditInfo>();
      const shiftEdits = new Map<number, EditInfo>();
      for (const al of auditRows) {
        const id = Number(al.targetId);
        if (al.targetType === "agent_aux_log" && (al.action === "update_aux") && !auxEdits.has(id)) {
          let origVal = "";
          let reason = "";
          try {
            const d = JSON.parse(al.detail ?? "{}");
            if (d.before?.durationMs != null) origVal = String(Math.round(d.before.durationMs / 1000));
            else if (d.before?.endTime != null && d.before?.startTime != null) origVal = String(Math.round((d.before.endTime - d.before.startTime) / 1000));
            if (d.reason) reason = d.reason;
          } catch {}
          auxEdits.set(id, { edited: true, originalValue: origVal, editReason: reason, editedBy: al.actorName });
        }
        if (al.targetType === "agent_shift" && ((al.action === "admin_clock_out" || al.action === "update_shift")) && !shiftEdits.has(id)) {
          let origVal = "";
          let reason = "";
          try {
            const d = JSON.parse(al.detail ?? "{}");
            if (d.before?.clockOut != null) origVal = fmtET(d.before.clockOut);
            else if (d.at) origVal = fmtET(d.at);
            if (d.reason) reason = d.reason;
          } catch {}
          shiftEdits.set(id, { edited: true, originalValue: origVal, editReason: reason, editedBy: al.actorName });
        }
      }

      // ── ET formatter (server-side) ──
      function fmtET(ms: number | null | undefined): string {
        if (ms == null) return "";
        return new Date(ms).toLocaleString("en-US", {
          timeZone: TIME_TRACKING_TZ,
          year: "numeric", month: "2-digit", day: "2-digit",
          hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
        }).replace(/(\d{2})\/(\d{2})\/(\d{4}),\s*/, "$3-$1-$2 ");
      }

      // ── Build CSV rows ──
      const esc = (v: string) => '"' + v.replace(/"/g, '""'  ) + '"';
      const HEADER = [
        "Record","Entry ID","Employee ID","Employee","Client","Role","Shift date",
        "Clock in","Clock out","AUX type","Start","End","Status",
        "Duration (sec)","Scheduled (min)","Shift (min)","AUX (min)","Worked (min)","PTO (min)","Unpaid (min)",
        "Late (min)","Left early (min)",
        "Edited","Original value","Edit reason","Edited by"
      ];
      const csvLines: string[] = [HEADER.map(esc).join(",")];

      // Group shifts by traineeCode + ET date
      const shiftsByAgentDate = new Map<string, typeof shifts>();
      for (const s of shifts) {
        const dateKey = ttDateKeyFn(s.clockIn);
        const key = s.traineeCode + ":" + dateKey;
        const arr = shiftsByAgentDate.get(key) ?? [];
        arr.push(s);
        shiftsByAgentDate.set(key, arr);
      }
      // Group AUX by traineeCode + ET date
      const auxByAgentDate = new Map<string, typeof auxAll>();
      for (const a of auxAll) {
        const dateKey = ttDateKeyFn(a.startTime);
        const key = a.traineeCode + ":" + dateKey;
        const arr = auxByAgentDate.get(key) ?? [];
        arr.push(a);
        auxByAgentDate.set(key, arr);
      }

      // Enumerate every date in range
      const allDates: string[] = [];
      { const cur = new Date(input.from + "T00:00:00Z"); const end = new Date(input.to + "T00:00:00Z");
        let guard = 0;
        while (cur <= end && guard++ < TIME_EXPORT_MAX_DAYS) {
          allDates.push(cur.toISOString().slice(0, 10));
          cur.setUTCDate(cur.getUTCDate() + 1);
        }
      }

      for (const agent of agentRows) {
        const clientName = agent.campaignId != null ? (clientByCampaign.get(agent.campaignId) ?? "") : "";
        const dailyHrs = shiftHoursPerDay(agent.shiftHours ?? null);
        const dailyMin = Math.round(dailyHrs * 60);
        const joinKey = agent.joinDate ? ttDateKeyFn(agent.joinDate) : null;
        const isFormer = FORMER.has(agent.agentStatus ?? "");
        const lastKey = isFormer ? (lastDayByCode.get(agent.traineeCode) ?? null) : null;
        const campaignWeekdaysOnly = agent.campaignId != null && weekdaysOnly.has(agent.campaignId);
        const notScheduled = (agent.agentStatus === "frozen" || agent.agentStatus === "inactive") && input.to >= yesterdayKey;
        const myAuxWide = auxWideByCode.get(agent.traineeCode) ?? [];
        /** A scheduled working day for this person — the one rule the screen uses. */
        const isScheduledDay = (dateKey: string, dow: number): boolean => {
          if (notScheduled || dailyMin === 0) return false;
          if (joinKey && dateKey < joinKey) return false;
          if (lastKey && dateKey > lastKey) return false;
          if (dateKey > yesterdayKey) return false; // a day that has not happened yet is not an absence
          if (campaignWeekdaysOnly && (dow === 0 || dow === 6)) return false;
          return !isOffWithOverride({ traineeCode: agent.traineeCode, offDay1: agent.offDay1, offDay2: agent.offDay2 }, { date: dateKey, dayOfWeek: dow }, overrides);
        };

        for (const dateKey of allDates) {
          const dow = new Date(dateKey + "T00:00:00Z").getUTCDay();
          const scheduledDay = isScheduledDay(dateKey, dow);
          const isPto = ptoSet.has(agent.traineeCode + ":" + dateKey);
          const isUnpaidLeave = unpaidLeaveSet.has(agent.traineeCode + ":" + dateKey);
          const dayShifts = shiftsByAgentDate.get(agent.traineeCode + ":" + dateKey) ?? [];
          const dayAux = auxByAgentDate.get(agent.traineeCode + ":" + dateKey) ?? [];

          // Nothing scheduled and nothing happened → no line.
          if (!scheduledDay && dayShifts.length === 0 && dayAux.length === 0) continue;

          // Each shift's own minutes; the DAY's scheduled / PTO / unpaid minutes are worked out once for the whole
          // day and written on its FIRST line, so the columns can be added up without counting a day twice.
          const perShift = dayShifts.map(sh => {
            const shiftMs = sh.clockOut ? Math.max(0, sh.clockOut - sh.clockIn) : null;
            const shiftMin = shiftMs != null ? Math.round(shiftMs / 60000) : null;
            let auxTotalMs = 0;
            for (const a of myAuxWide) {
              if (a.startTime >= sh.clockIn && a.startTime < (sh.clockOut ?? sh.clockIn + EXPORT_AUX_WINDOW_MS)) {
                const d = a.durationMs ?? (a.endTime ? Math.max(0, a.endTime - a.startTime) : 0);
                if (d >= AUX_MIN_DURATION_MS) auxTotalMs += d;
              }
            }
            const auxMin = Math.round(auxTotalMs / 60000);
            return { sh, shiftMin, auxMin, workedMin: shiftMin != null ? Math.max(0, shiftMin - auxMin) : null };
          });
          const dayWorked = perShift.some(x => x.workedMin === null) ? null : perShift.reduce((n, x) => n + (x.workedMin ?? 0), 0);
          const day = exportDayMinutes({ scheduled: scheduledDay, dailyMinutes: dailyMin, workedMinutes: dayShifts.length ? dayWorked : 0, paidLeave: isPto, unpaidLeave: isUnpaidLeave });

          // DAY row
          if (dayShifts.length > 0) {
            perShift.forEach(({ sh, shiftMin, auxMin, workedMin }, index) => {
              const first = index === 0;
              const status = sh.autoClosedAt ? "auto-closed" : sh.clockOut ? "closed" : "open";
              const se = shiftEdits.get(sh.id);
              const exc = first ? (excMap.get(agent.traineeCode + ":" + dateKey) ?? { lateMins: 0, earlyMins: 0 }) : { lateMins: 0, earlyMins: 0 };
              csvLines.push([
                esc("DAY"), esc("day-" + sh.id), esc(agent.traineeCode),
                esc(agent.fullName), esc(clientName), esc(agent.jobTitle ?? ""),
                esc(dateKey),
                esc(fmtET(sh.clockIn)), esc(fmtET(sh.clockOut)),
                esc(""), esc(""), esc(""),
                esc(status),
                esc(""),
                esc(String(first ? day.scheduledMin : 0)), esc(shiftMin != null ? String(shiftMin) : ""), esc(String(auxMin)), esc(workedMin != null ? String(workedMin) : ""),
                esc(String(first ? day.ptoMin : 0)), esc(first ? (day.unpaidMin != null ? String(day.unpaidMin) : "") : "0"),
                esc(String(exc.lateMins || "")), esc(String(exc.earlyMins || "")),
                esc(se?.edited ? "Y" : "N"), esc(se?.originalValue ?? ""), esc(se?.editReason ?? ""), esc(se?.editedBy ?? "")
              ].join(","));
            });
          } else if (scheduledDay) {
            // A scheduled day with no shift: paid leave, unpaid leave, or absent.
            const stableId = "abs-" + Buffer.from(agent.traineeCode + ":" + dateKey).toString("base64url").slice(0, 12);
            const exc = day.status === "pto" ? { lateMins: 0, earlyMins: 0 } : (excMap.get(agent.traineeCode + ":" + dateKey) ?? { lateMins: 0, earlyMins: 0 });
            csvLines.push([
              esc("DAY"), esc(stableId), esc(agent.traineeCode),
              esc(agent.fullName), esc(clientName), esc(agent.jobTitle ?? ""),
              esc(dateKey),
              esc(""), esc(""),
              esc(""), esc(""), esc(""),
              esc(day.status),
              esc(""),
              esc(String(day.scheduledMin)), esc(""), esc("0"), esc(""),
              esc(String(day.ptoMin)), esc(String(day.unpaidMin ?? 0)),
              esc(String(exc.lateMins || "")), esc(String(exc.earlyMins || "")),
              esc("N"), esc(""), esc(""), esc("")
            ].join(","));
          }

          // AUX rows for this day
          for (const a of dayAux) {
            const durMs = a.durationMs ?? (a.endTime ? Math.max(0, a.endTime - a.startTime) : 0);
            if (a.endTime != null && durMs < 30000) continue; // skip sub-30s accidental clicks
            const durSec = Math.round(durMs / 1000);
            const status = a.autoClosedAt ? "auto-closed" : a.endTime ? "closed" : "open";
            const ae = auxEdits.get(a.id);
            csvLines.push([
              esc("AUX"), esc("aux-" + a.id), esc(agent.traineeCode),
              esc(agent.fullName), esc(clientName), esc(agent.jobTitle ?? ""),
              esc(dateKey),
              esc(""), esc(""),
              esc(a.auxType.replace(/_/g, " ")), esc(fmtET(a.startTime)), esc(a.endTime ? fmtET(a.endTime) : ""),
              esc(status),
              esc(String(durSec)),
              esc(""), esc(""), esc(""), esc(""), esc(""), esc(""),
              esc(""), esc(""),
              esc(ae?.edited ? "Y" : "N"), esc(ae?.originalValue ?? ""), esc(ae?.editReason ?? ""), esc(ae?.editedBy ?? "")
            ].join(","));
          }
        }
      }

      const filename = "tanis_time_" + input.from + "_to_" + input.to + ".csv";
      return { csv: csvLines.join("\n"), filename };
    }),

  /** Admin: edit clock-in / clock-out of a CLOSED shift. Audited with before/after. */
  updateShift: opsWriteProcedure
    .input(z.object({
      shiftId: z.number().int().positive(),
      clockIn: z.number().optional(),
      clockOut: z.number().optional(),
      reason: z.string().min(1).max(500),
    }))
    .mutation(async ({ ctx, input }) => {
      const { agentShifts } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const [shift] = await db.select().from(agentShifts).where(eq(agentShifts.id, input.shiftId)).limit(1);
      if (!shift) throw new TRPCError({ code: "NOT_FOUND", message: "Shift not found" });
      if (!shift.clockOut) throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot edit an open shift — clock the agent out first" });
      const newClockIn = input.clockIn ?? shift.clockIn;
      const newClockOut = input.clockOut ?? shift.clockOut;
      if (newClockOut <= newClockIn) throw new TRPCError({ code: "BAD_REQUEST", message: "Clock-out must be after clock-in" });
      if (newClockOut - newClockIn > 24 * 60 * 60 * 1000) throw new TRPCError({ code: "BAD_REQUEST", message: "Shift cannot exceed 24 hours" });
      const before = { clockIn: shift.clockIn, clockOut: shift.clockOut, durationMs: shift.durationMs };
      const after = { clockIn: newClockIn, clockOut: newClockOut, durationMs: newClockOut - newClockIn };
      await db.update(agentShifts).set({
        clockIn: newClockIn,
        clockOut: newClockOut,
        durationMs: newClockOut - newClockIn,
      }).where(eq(agentShifts.id, input.shiftId));
      await auditEntry(ctx.user, "update_shift", "agent_shift", String(input.shiftId), JSON.stringify({ before, after, reason: input.reason }));
      return { ok: true };
    }),

  /** Admin: list shifts for a date range with agent details. */
  shiftsByDate: opsReadProcedure
    .input(z.object({
      date: DAY_KEY,
      traineeCode: z.string().optional(),
    }))
    .query(async ({ input }) => {
      const { agentShifts, workforceAgents, campaigns, clients } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq, and, gte, lt, or, isNull } = await import("drizzle-orm");
      const { ttDayBounds } = await import("./_core/time");
      const db = await getDb();
      if (!db) return [];
      const { start, end } = ttDayBounds(input.date);
      const conds = [gte(agentShifts.clockIn, start), lt(agentShifts.clockIn, end)];
      if (input.traineeCode) conds.push(eq(agentShifts.traineeCode, input.traineeCode));
      return db.select({
        id: agentShifts.id, traineeCode: agentShifts.traineeCode,
        clockIn: agentShifts.clockIn, clockOut: agentShifts.clockOut,
        durationMs: agentShifts.durationMs, date: agentShifts.date,
        autoClosedAt: agentShifts.autoClosedAt,
        fullName: workforceAgents.fullName, jobTitle: workforceAgents.jobTitle,
        clientName: clients.name,
      }).from(agentShifts)
        .leftJoin(workforceAgents, eq(workforceAgents.traineeCode, agentShifts.traineeCode))
        .leftJoin(campaigns, eq(campaigns.id, workforceAgents.campaignId))
        .leftJoin(clients, eq(clients.id, campaigns.clientId))
        .where(and(...conds,
          or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false))))
        .orderBy(agentShifts.clockIn)
        .limit(2000);
    }),

  /* ══════════ LIVE OPERATIONS ══════════════════════════════════════ */

  /** List campaigns eligible for time tracking, with their schedule. */
  campaignsWithSchedule: opsReadProcedure
    .query(async () => {
      const { campaigns, clients } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      return db.select({
        id: campaigns.id, name: campaigns.name,
        clientName: clients.name, schedule: campaigns.schedule,
      }).from(campaigns)
        .leftJoin(clients, eq(clients.id, campaigns.clientId))
        .where(eq(clients.timeTrackingEnabled, true));
    }),

  /** Read one campaign's schedule. */
  getCampaignSchedule: opsReadProcedure
    .input(z.object({ campaignId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const { campaigns } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return { schedule: null };
      const [row] = await db.select({ schedule: campaigns.schedule })
        .from(campaigns).where(eq(campaigns.id, input.campaignId));
      return { schedule: row?.schedule ?? null };
    }),

  /** Set or clear a campaign's schedule. */
  updateCampaignSchedule: opsWriteProcedure
    .input(z.object({
      campaignId: z.number().int().positive(),
      schedule: z.object({
        shiftStart: z.string().regex(/^\d{2}:\d{2}$/),
        shiftEnd: z.string().regex(/^\d{2}:\d{2}$/),
        gracePeriodMin: z.number().int().min(0).max(60).default(5),
        breaks: z.array(z.object({
          label: z.string().min(1).max(100),
          start: z.string().regex(/^\d{2}:\d{2}$/),
          end: z.string().regex(/^\d{2}:\d{2}$/),
          required: z.boolean().default(true),
        })).max(10),
      }).nullable(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { campaigns } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.update(campaigns).set({ schedule: input.schedule }).where(eq(campaigns.id, input.campaignId));
      await auditEntry(ctx.user, "update_campaign_schedule", "campaign", String(input.campaignId),
        JSON.stringify(input.schedule));
      return { ok: true };
    }),

  /** Set schedule for one or more agents. Pass null to clear. */
  updateAgentSchedule: opsWriteProcedure
    .input(z.object({
      traineeCodes: z.array(z.string().min(1)).min(1).max(200),
      schedule: z.object({
        shiftStart: z.string().regex(/^\d{2}:\d{2}$/),
        shiftEnd: z.string().regex(/^\d{2}:\d{2}$/),
        gracePeriodMin: z.number().int().min(0).max(60).default(5),
        breaks: z.array(z.object({
          label: z.string().min(1).max(100),
          start: z.string().regex(/^\d{2}:\d{2}$/),
          end: z.string().regex(/^\d{2}:\d{2}$/),
          required: z.boolean().default(true),
        })).max(10),
      }).nullable(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { workforceAgents } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { inArray } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.update(workforceAgents).set({ schedule: input.schedule })
        .where(inArray(workforceAgents.traineeCode, input.traineeCodes));
      await auditEntry(ctx.user, "update_agent_schedule", "workforce_agent",
        input.traineeCodes.length === 1 ? input.traineeCodes[0] : input.traineeCodes.length + " agents",
        JSON.stringify({ traineeCodes: input.traineeCodes, schedule: input.schedule }));
      return { ok: true, count: input.traineeCodes.length };
    }),

  /** Live operations — real-time agent status vs schedule. */
  liveOperations: opsReadProcedure
    .input(z.object({ campaignId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const { agentShifts, agentAuxLogs, workforceAgents, campaigns, clients } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq, and, gte, lt, inArray, or, isNull, isNotNull } = await import("drizzle-orm");
      const { ttDayBounds, ttDateKey: ttDateKeyFn, TIME_TRACKING_TZ } = await import("./_core/time");
      const { shiftHoursPerDay } = await import("../shared/shiftHours");
      const db = await getDb();
      if (!db) return { agents: [], campaignName: "", now: Date.now(), nowET: "" };

      // Campaign + schedule
      const [camp] = await db.select({ name: campaigns.name, schedule: campaigns.schedule, clientName: clients.name })
        .from(campaigns).leftJoin(clients, eq(clients.id, campaigns.clientId))
        .where(eq(campaigns.id, input.campaignId));
      if (!camp) return { agents: [], campaignName: "", now: Date.now(), nowET: "" };

      // Per-agent schedule — read from each agent's record inside the map.

      // Agents
      const notDemo = or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false));
      const agentRows = await db.select({
        traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName,
        jobTitle: workforceAgents.jobTitle, offDay1: workforceAgents.offDay1,
        offDay2: workforceAgents.offDay2,
        schedule: workforceAgents.schedule,
      }).from(workforceAgents).where(and(eq(workforceAgents.campaignId, input.campaignId), notDemo));
      if (!agentRows.length) return { agents: [], campaignName: camp.name, now: Date.now(), nowET: "" };
      const codes = agentRows.map(a => a.traineeCode);

      // Today's data
      const now = Date.now();
      const todayKey = ttDateKeyFn(now);
      const { start: dayStart, end: dayEnd } = ttDayBounds(todayKey);

      const todayShifts = await db.select().from(agentShifts).where(and(
        inArray(agentShifts.traineeCode, codes),
        gte(agentShifts.clockIn, dayStart), lt(agentShifts.clockIn, dayEnd)
      ));
      const allAux = await db.select().from(agentAuxLogs).where(and(
        inArray(agentAuxLogs.traineeCode, codes),
        gte(agentAuxLogs.startTime, dayStart), lt(agentAuxLogs.startTime, dayEnd)
      ));

      // Index by traineeCode
      const shiftMap = new Map<string, typeof todayShifts>();
      for (const s of todayShifts) { const a = shiftMap.get(s.traineeCode) ?? []; a.push(s); shiftMap.set(s.traineeCode, a); }
      const openAuxMap = new Map<string, (typeof allAux)[0]>();
      const closedAuxMap = new Map<string, typeof allAux>();
      for (const a of allAux) {
        if (!a.endTime) { openAuxMap.set(a.traineeCode, a); }
        else { const arr = closedAuxMap.get(a.traineeCode) ?? []; arr.push(a); closedAuxMap.set(a.traineeCode, arr); }
      }

      // Time helpers
      const toMin = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
      const etFmt = new Intl.DateTimeFormat("en-US", { timeZone: TIME_TRACKING_TZ, hour: "2-digit", minute: "2-digit", hour12: false });
      const nowET = etFmt.format(new Date(now)).replace(/^24:/, "00:");
      const nowMin = toMin(nowET);

      const dow = new Date(todayKey + "T12:00:00Z").getUTCDay();

      const result = agentRows.map(agent => {
        const shifts = shiftMap.get(agent.traineeCode) ?? [];
        const latest = shifts.length ? shifts[shifts.length - 1] : null;
        const curAux = openAuxMap.get(agent.traineeCode) ?? null;
        const doneAux = closedAuxMap.get(agent.traineeCode) ?? [];
        const schedule = agent.schedule as { shiftStart: string; shiftEnd: string; gracePeriodMin: number; breaks: Array<{ label: string; start: string; end: string; required: boolean }> } | null;
        const isOffDay = dow === agent.offDay1 || dow === agent.offDay2;

        let status = "off_shift";
        const alerts: string[] = [];
        let clockIn: number | null = null;
        let clockOut: number | null = null;
        let breakType: string | null = null;
        let breakStart: number | null = null;
        let breakScheduled = false;

        if (isOffDay && !latest) {
          status = "day_off";
        } else if (latest) {
          clockIn = latest.clockIn;
          clockOut = latest.clockOut ?? null;
          if (latest.clockOut) {
            // Clocked out
            if (schedule && nowMin < toMin(schedule.shiftEnd)) {
              status = "early_departure";
              alerts.push("Clocked out before shift end");
            } else { status = "off_shift"; }
          } else if (curAux) {
            // On break
            status = "on_break";
            breakType = curAux.auxType.replace(/_/g, " ");
            breakStart = curAux.startTime;
            if (schedule) {
              const bStartET = etFmt.format(new Date(curAux.startTime)).replace(/^24:/, "00:");
              const bStartMin = toMin(bStartET);
              const inWindow = schedule.breaks.some(b => bStartMin >= toMin(b.start) && bStartMin < toMin(b.end));
              breakScheduled = inWindow;
              if (!inWindow) alerts.push("Break outside scheduled window");
              // Check extended break
              for (const b of schedule.breaks) {
                if (bStartMin >= toMin(b.start) && nowMin > toMin(b.end)) {
                  const durMin = Math.round((now - curAux.startTime) / 60000);
                  const windowMin = toMin(b.end) - toMin(b.start);
                  if (durMin > windowMin + 5) alerts.push("Extended " + b.label + " (" + durMin + " min vs " + windowMin + " min window)");
                }
              }
            }
          } else {
            status = "working";
            if (schedule && nowMin > toMin(schedule.shiftEnd)) status = "overtime";
            // Check late clock-in
            if (schedule) {
              const ciET = etFmt.format(new Date(latest.clockIn)).replace(/^24:/, "00:");
              const lateMin = toMin(ciET) - toMin(schedule.shiftStart);
              if (lateMin > (schedule.gracePeriodMin ?? 5)) alerts.push("Clocked in " + lateMin + " min late");
            }
          }
          // Check missed required breaks
          if (schedule && !latest.clockOut) {
            for (const b of schedule.breaks) {
              if (b.required && nowMin > toMin(b.end)) {
                const allAgentAux = [...doneAux, ...(curAux ? [curAux] : [])];
                const taken = allAgentAux.some(a => {
                  const st = etFmt.format(new Date(a.startTime)).replace(/^24:/, "00:");
                  return toMin(st) >= toMin(b.start) - 5 && toMin(st) < toMin(b.end) + 5;
                });
                if (!taken) alerts.push("Missed " + b.label + " (" + b.start + "\u2013" + b.end + ")");
              }
            }
          }
        } else if (schedule) {
          // No shift today — should they be here?
          if (nowMin >= toMin(schedule.shiftStart) && nowMin <= toMin(schedule.shiftEnd)) {
            const lateMin = nowMin - toMin(schedule.shiftStart);
            if (lateMin <= (schedule.gracePeriodMin ?? 5)) {
              status = "late";
              alerts.push(lateMin + " min past shift start");
            } else {
              status = "absent";
              alerts.push("Not clocked in (" + lateMin + " min late)");
            }
          } else if (nowMin < toMin(schedule.shiftStart)) {
            status = "not_started";
          }
        } else {
          status = "no_schedule";
        }

        return {
          traineeCode: agent.traineeCode, fullName: agent.fullName,
          jobTitle: agent.jobTitle, status, clockIn, clockOut,
          breakType, breakStart, breakScheduled, alerts, isOffDay,
          hasSchedule: schedule != null,
        };
      });

      // Sort: alerts first, then by status priority
      const prio: Record<string, number> = { absent: 0, late: 1, on_break: 2, early_departure: 3, overtime: 4, working: 5, not_started: 6, day_off: 7, off_shift: 8, no_schedule: 9 };
      result.sort((a, b) => {
        if (a.alerts.length && !b.alerts.length) return -1;
        if (!a.alerts.length && b.alerts.length) return 1;
        return (prio[a.status] ?? 99) - (prio[b.status] ?? 99);
      });

      return { agents: result, campaignName: camp.name, now, nowET };
    }),
});


// ─── Teams ────────────────────────────────────────────────────────────────────
async function teamCampaignOwner(tx: TeamTransaction, campaignId: number, suppliedClientId?: number | null) {
  const { campaigns, clients } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const [campaign] = await tx.select({ id: campaigns.id, clientId: campaigns.clientId })
    .from(campaigns).where(eq(campaigns.id, campaignId)).for("update").limit(1);
  if (!campaign || !campaign.clientId) throw new TRPCError({ code: "BAD_REQUEST", message: "Select a campaign linked to a client" });
  const [client] = await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, campaign.clientId)).for("update").limit(1);
  if (!client || (suppliedClientId !== undefined && suppliedClientId !== campaign.clientId)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Campaign does not belong to the selected client" });
  }
  return campaign.clientId;
}

/** Batch 41: a team belongs to a CLIENT. Returns the client and the cleaned list of campaigns it works on —
 *  every one of which must be a campaign of that client. `legacyCampaignId` only helps find the client. */
async function teamOwner(tx: TeamTransaction, o: { clientId?: number | null; legacyCampaignId?: number | null; campaignIds?: unknown }) {
  const { campaigns, clients } = await import("../drizzle/schema");
  const { eq, inArray } = await import("drizzle-orm");
  const { cleanCampaignIds } = await import("./teamAssignments");
  let clientId = o.clientId ?? null;
  if (o.legacyCampaignId) clientId = await teamCampaignOwner(tx, o.legacyCampaignId, o.clientId ?? undefined);
  if (!clientId) throw new TRPCError({ code: "BAD_REQUEST", message: "A team needs a client" });
  const [client] = await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId)).for("update").limit(1);
  if (!client) throw new TRPCError({ code: "BAD_REQUEST", message: "Client not found" });
  const campaignIds = cleanCampaignIds(o.campaignIds);
  if (campaignIds.length) {
    const found = await tx.select({ id: campaigns.id, clientId: campaigns.clientId }).from(campaigns).where(inArray(campaigns.id, campaignIds));
    const ok = new Set(found.filter(c => c.clientId === clientId).map(c => c.id));
    if (campaignIds.some(id => !ok.has(id))) throw new TRPCError({ code: "BAD_REQUEST", message: "Every campaign given to a team must belong to the team's client" });
  }
  return { clientId, campaignIds };
}

const teamsRouter = router({
  list: staffProcedure
    .input(z.object({ clientId: z.number().optional(), campaignId: z.number().optional() }).optional())
    .query(async ({ input }) => {
      const { eq, and } = await import("drizzle-orm");
      const { teams } = await import("../drizzle/schema");
      const db = await getDb();
      if (!db) return [];
      const conditions = [];
      if (input?.clientId) conditions.push(eq(teams.clientId, input.clientId));
      if (input?.campaignId) conditions.push(eq(teams.campaignId, input.campaignId));
      const where = conditions.length ? and(...conditions) : undefined;
      try {
        return await db.select().from(teams).where(where);
      } catch (error) {
        // Batch 39: the team lead / off-day columns are added by drizzle/0039. If the code is live before that
        // statement has been run, keep Operations working with the columns the table already has.
        if (!/teamLeader|offDay1|offDay2|campaignIds|Unknown column/i.test(String((error as { cause?: { message?: string }; message?: string })?.cause?.message ?? (error as Error)?.message ?? ""))) throw error;
        const rows = await db.select({
          id: teams.id, name: teams.name, clientId: teams.clientId, campaignId: teams.campaignId, minHeadcount: teams.minHeadcount,
          notes: teams.notes, isActive: teams.isActive, createdAt: teams.createdAt, updatedAt: teams.updatedAt,
        }).from(teams).where(where);
        return rows.map(r => ({ ...r, teamLeader: null as string | null, offDay1: null as number | null, offDay2: null as number | null, campaignIds: null as number[] | null }));
      }
    }),
  create: opsWriteProcedure
    .input(z.object({
      name: z.string().trim().min(1).max(255), clientId: z.number().int().positive().optional(),
      // Batch 41: a team belongs to the client. `campaignId` is the old single-campaign form, still accepted.
      campaignId: z.number().int().positive().optional(), campaignIds: z.array(z.number().int().positive()).max(100).optional(),
      minHeadcount: z.number().int().min(1).default(1),
      notes: z.string().max(5000).optional(),
      teamLeader: z.string().trim().max(255).nullable().optional(),
      offDay1: z.number().int().min(0).max(6).nullable().optional(), offDay2: z.number().int().min(0).max(6).nullable().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      (await import("./teamDefaults")).assertTeamOffDays(input.offDay1, input.offDay2);
      const { teams } = await import("../drizzle/schema");
      const created = await db.transaction(async tx => {
        const { clientId, campaignIds } = await teamOwner(tx, { clientId: input.clientId, legacyCampaignId: input.campaignId, campaignIds: input.campaignIds ?? (input.campaignId ? [input.campaignId] : []) });
        const { campaignId: _legacy, ...rest } = input;
        const [result] = await tx.insert(teams).values({ ...rest, clientId, campaignId: null, campaignIds });
        return { id: result.insertId, clientId };
      });
      await auditEntry(ctx.user, "create_team", "team", String(created.id), JSON.stringify({ ...input, clientId: created.clientId }));
      return { id: created.id };
    }),
  update: opsWriteProcedure
    .input(z.object({
      id: z.number().int().positive(), name: z.string().trim().min(1).max(255).optional(),
      clientId: z.number().int().positive().optional(), campaignId: z.number().int().positive().optional(),
      campaignIds: z.array(z.number().int().positive()).max(100).optional(),
      minHeadcount: z.number().int().min(1).optional(), notes: z.string().max(5000).optional(), isActive: z.boolean().optional(),
      teamLeader: z.string().trim().max(255).nullable().optional(),
      offDay1: z.number().int().min(0).max(6).nullable().optional(), offDay2: z.number().int().min(0).max(6).nullable().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { eq } = await import("drizzle-orm");
      const { teams, workforceAgents } = await import("../drizzle/schema");
      const values = await db.transaction(async tx => {
        const [team] = await tx.select().from(teams).where(eq(teams.id, input.id)).for("update").limit(1);
        if (!team) throw new TRPCError({ code: "NOT_FOUND", message: "Team not found" });
        (await import("./teamDefaults")).assertTeamOffDays(
          input.offDay1 !== undefined ? input.offDay1 : team.offDay1,
          input.offDay2 !== undefined ? input.offDay2 : team.offDay2,
        );
        // Batch 41: the team stays with its client; its campaigns are a list. A team saved the old way (one campaign)
        // keeps that campaign as its list until someone changes it.
        const previousCampaigns = Array.isArray(team.campaignIds) ? team.campaignIds : (team.campaignId ? [team.campaignId] : []);
        const { clientId, campaignIds } = await teamOwner(tx, {
          clientId: input.clientId ?? team.clientId, legacyCampaignId: input.campaignId,
          campaignIds: input.campaignIds ?? (input.campaignId ? [input.campaignId] : previousCampaigns),
        });
        const campaignId = null;
        const [linked] = await tx.select({ id: workforceAgents.id }).from(workforceAgents)
          .where(eq(workforceAgents.teamId, input.id)).for("update").limit(1);
        if (linked && (clientId !== team.clientId || input.isActive === false)) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Unassign all agents before moving this team to another client or deactivating it" });
        }
        const { id, ...rest } = input;
        const update = { ...rest, campaignId, clientId, campaignIds };
        await tx.update(teams).set(update).where(eq(teams.id, id));
        return update;
      });
      await auditEntry(ctx.user, "update_team", "team", String(input.id), JSON.stringify(values));
      return { ok: true };
    }),
  delete: adminProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { eq } = await import("drizzle-orm");
      const { teams, workforceAgents } = await import("../drizzle/schema");
      await db.transaction(async tx => {
        const [team] = await tx.select({ id: teams.id }).from(teams).where(eq(teams.id, input.id)).for("update").limit(1);
        if (!team) throw new TRPCError({ code: "NOT_FOUND", message: "Team not found" });
        // Current read includes inactive, former and demo rows; the team lock serializes assignments.
        const linked = await tx.select({ id: workforceAgents.id }).from(workforceAgents)
          .where(eq(workforceAgents.teamId, input.id)).for("update");
        assertTeamCanBeDeleted(linked.length);
        await tx.delete(teams).where(eq(teams.id, input.id));
      });
      await auditEntry(ctx.user, "delete_team", "team", String(input.id));
      return { ok: true };
    }),
  assignAgent: opsWriteProcedure
    .input(z.object({ traineeCode: z.string().min(1), teamId: z.number().int().positive().nullable() }))
    .mutation(async ({ ctx, input }) => {
      // Batch 39: joining a team brings the team's team lead and off days with it (when the team has them set).
      let inherited: Record<string, unknown> = {};
      if (input.teamId != null) {
        const db = await getDb();
        if (db) { // no database → nothing to inherit; the assignment below reports the real failure
          const { eq } = await import("drizzle-orm");
          const { teams } = await import("../drizzle/schema");
          const [team] = await db.select({ teamLeader: teams.teamLeader, offDay1: teams.offDay1, offDay2: teams.offDay2 }).from(teams).where(eq(teams.id, input.teamId)).limit(1);
          if (team) inherited = (await import("./teamDefaults")).agentChangesFromTeam(team);
        }
      } else {
        // Batch 47: back to the default team (Tanis) — it has its own team lead and off days too, when set.
        const db = await getDb();
        if (db) {
          const { eq } = await import("drizzle-orm");
          const { workforceAgents } = await import("../drizzle/schema");
          const [agent] = await db.select({ campaignId: workforceAgents.campaignId }).from(workforceAgents).where(eq(workforceAgents.traineeCode, input.traineeCode)).limit(1);
          const saved = await (await import("./defaultTeam")).defaultTeamForCampaign(db, agent?.campaignId ?? null);
          if (saved) inherited = (await import("./teamDefaults")).agentChangesFromTeam(saved);
        }
      }
      await updateWorkforceAgent(input.traineeCode, { teamId: input.teamId, ...inherited });
      await auditEntry(ctx.user, "assign_agent_team", "team", String(input.teamId), JSON.stringify({ traineeCode: input.traineeCode, inherited }));
      return { ok: true, inherited: Object.keys(inherited) };
    }),
  /** Batch 39: give the team's team lead and off days to everyone already in the team. */
  applyDefaults: opsWriteProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { eq } = await import("drizzle-orm");
      const { teams, workforceAgents } = await import("../drizzle/schema");
      const [team] = await db.select().from(teams).where(eq(teams.id, input.id)).limit(1);
      if (!team) throw new TRPCError({ code: "NOT_FOUND", message: "Team not found" });
      const changes = (await import("./teamDefaults")).agentChangesFromTeam(team);
      if (Object.keys(changes).length === 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This team has no team lead or off days set yet." });
      }
      const members = await db.select({ traineeCode: workforceAgents.traineeCode, agentStatus: workforceAgents.agentStatus })
        .from(workforceAgents).where(eq(workforceAgents.teamId, input.id));
      const current = members.filter(m => !["resigned", "terminated", "blacklisted"].includes(String(m.agentStatus ?? "")));
      for (const m of current) await updateWorkforceAgent(m.traineeCode, changes);
      await auditEntry(ctx.user, "apply_team_defaults", "team", String(input.id), JSON.stringify({ changes, agents: current.length }));
      return { ok: true, updated: current.length };
    }),
  /** Batch 47: the settings of a client's default team (Tanis). Null when nothing is saved yet. */
  defaultSettings: staffProcedure
    .input(z.object({ clientId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return null;
      return (await import("./defaultTeam")).defaultTeamFor(db, input.clientId);
    }),
  /** Batch 47: save them, and optionally give the team lead and off days to everyone already in the default team. */
  saveDefaultSettings: opsWriteProcedure
    .input(z.object({
      clientId: z.number().int().positive(),
      minHeadcount: z.number().int().min(1).max(100000).nullable(),
      teamLeader: z.string().trim().max(255).nullable(),
      offDay1: z.number().int().min(0).max(6).nullable(), offDay2: z.number().int().min(0).max(6).nullable(),
      applyToAgents: z.boolean().default(false),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { assertTeamOffDays, agentChangesFromTeam } = await import("./teamDefaults");
      assertTeamOffDays(input.offDay1, input.offDay2);
      const { eq, and, inArray, isNull } = await import("drizzle-orm");
      const { clients, campaigns, defaultTeamSettings, teams, workforceAgents } = await import("../drizzle/schema");
      const [client] = await db.select({ id: clients.id }).from(clients).where(eq(clients.id, input.clientId)).limit(1);
      if (!client) throw new TRPCError({ code: "NOT_FOUND", message: "Client not found" });
      const values = {
        minHeadcount: input.minHeadcount, teamLeader: input.teamLeader?.trim() || null,
        offDay1: input.offDay1, offDay2: input.offDay1 == null ? null : input.offDay2,
        updatedAt: Date.now(), updatedBy: ctx.user?.name ?? ctx.user?.email ?? null,
      };
      try {
        const [existing] = await db.select({ clientId: defaultTeamSettings.clientId }).from(defaultTeamSettings).where(eq(defaultTeamSettings.clientId, input.clientId)).limit(1);
        if (existing) await db.update(defaultTeamSettings).set(values).where(eq(defaultTeamSettings.clientId, input.clientId));
        else await db.insert(defaultTeamSettings).values({ clientId: input.clientId, ...values });
      } catch (error) {
        if ((await import("./defaultTeam")).isMissingTable(error, "default_team_settings")) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "These settings need a database table that has not been created yet (default_team_settings). Run the Batch 47 database statement first." });
        }
        throw error;
      }
      let updated = 0;
      const changes = agentChangesFromTeam(values);
      if (input.applyToAgents && Object.keys(changes).length > 0) {
        const camps = await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.clientId, input.clientId));
        if (camps.length) {
          // The default team = no team, or a team that has been switched off.
          const offTeams = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.clientId, input.clientId), eq(teams.isActive, false)));
          const offIds = new Set(offTeams.map(t => t.id));
          void isNull;
          const rows = await db.select({ traineeCode: workforceAgents.traineeCode, teamId: workforceAgents.teamId, agentStatus: workforceAgents.agentStatus, isDemo: workforceAgents.isDemo })
            .from(workforceAgents).where(inArray(workforceAgents.campaignId, camps.map(c => c.id)));
          const members = rows.filter(r => (r.teamId == null || offIds.has(r.teamId)) && !r.isDemo && !["resigned", "terminated", "blacklisted"].includes(String(r.agentStatus ?? "")));
          for (const m of members) await updateWorkforceAgent(m.traineeCode, changes);
          updated = members.length;
        }
      }
      await auditEntry(ctx.user, "save_default_team_settings", "client", String(input.clientId), JSON.stringify({ ...values, appliedTo: updated }));
      return { ok: true, updated };
    }),
});


// ════════════════════════════════════════════════════════════════════════════
// EMPLOYEE FILE — Batch 71 (owner decisions 15 Dec 2026): download everything the Hub holds about one employee,
// or about all of them. Anyone who can open the Agents tab may download.
//
// The rule that keeps this safe: the file is built ONLY by asking the Hub's existing screens' endpoints, as the
// person who pressed the button. So a file can never hold more than that login already sees on screen — national ID,
// documents, pay and bank details follow exactly the rules they follow everywhere else, and a part the login may
// not see is left out and NAMED in the file. Every download is written to the audit log.
// ════════════════════════════════════════════════════════════════════════════
const EMPLOYEE_FILE_MAX_PEOPLE = 1000;

type FileRows = Array<Record<string, unknown>>;
/** The existing endpoints the file is built from — called as the signed-in person, so their rules apply unchanged. */
type EmployeeFileSource = {
  workforce: {
    getAgentFullProfile(i: { traineeCode: string; withPay?: boolean }): Promise<null | { agent: Record<string, unknown> | null; candidate?: Record<string, unknown> | null; documents?: FileRows; comments?: FileRows; paymentMethods?: FileRows; payroll?: FileRows; adjustments?: FileRows; payIncomplete?: boolean }>;
    list(i: { includeFormer?: boolean }): Promise<FileRows>;
  };
  leave: { listRequests(): Promise<FileRows>; listBalances(): Promise<FileRows> };
  warnings: { listAll(): Promise<FileRows> };
  timeTracking: { allExceptions(i: Record<string, never>): Promise<FileRows> };
  overtimeRequests: { list(i: Record<string, never>): Promise<{ rows: FileRows }> };
  appraisals: { listAll(): Promise<FileRows> };
  separation: { getByAgent(i: { agentCode: string }): Promise<FileRows> };
};
/** Set once, right after the app router exists (it cannot name itself while it is being built). */
let employeeFileSource: ((ctx: unknown) => EmployeeFileSource) | null = null;
/** How many employees' profiles are read at the same time for an all-employees file. */
const EMPLOYEE_FILE_BATCH = 5;

function canDownloadEmployeeFile(user: { role?: string | null; permissions?: unknown } | null | undefined): boolean {
  if (!user?.role) return false;
  if (user.role === "owner") return true;
  if (user.permissions === null) return false; // access revoked
  // "The Agents tab" (Operations → Agents) — and HR's own list of the same people, Agent Profiles, which opens the
  // same profile page. Without the second, HR could not download by default.
  const pages = user.permissions as string[] | undefined;
  return canAccessPath(user.role, "/operations", pages) || canAccessPath(user.role, "/agent-profiles", pages);
}

const employeeFileRouter = router({
  /** A mutation on purpose: every call is a release of personal data and is audited; nothing refetches it. */
  download: staffProcedure
    .input(z.object({
      /** One employee. Leave out for everyone the login can see on the Agents tab. */
      traineeCode: z.string().trim().min(1).max(100).optional(),
      includeFormer: z.boolean().optional(),
      sections: z.array(z.enum(EMPLOYEE_FILE_SECTIONS)).min(1).max(EMPLOYEE_FILE_SECTIONS.length),
    }))
    .mutation(async ({ ctx, input }) => {
      if (!canDownloadEmployeeFile(ctx.user)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Employee files are downloaded by whoever can open the Agents tab (or HR's Agent Profiles). Neither is switched on for your login — ask the owner to enable one in Settings." });
      }
      const want = new Set<EmployeeFileSection>(input.sections);
      if (!employeeFileSource) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The Hub is still starting. Try again in a moment." });
      // Written inner["router"]["procedure"] on purpose: the page-map generator reads dotted router.procedure chains
      // in every file the client shell can reach (this one included, through the client's type import) and would
      // re-classify these endpoints as open to every staff page. Bracket access keeps their page rules intact.
      const inner = employeeFileSource(ctx);
      const role = ctx.user?.role ?? null;
      /** Parts that are not (fully) in the file, each with the reason — shown on screen and written into the file. */
      const leftOut: string[] = [];
      const note = (text: string) => { if (!leftOut.includes(text)) leftOut.push(text); };
      /**
       * Batch 72 (CTO review 15 Dec 2026): what each sheet's emptiness MEANS. "withheld" = the login may not see it;
       * "incomplete" = it could not be read, so rows are missing; "partial" = some people's rows or some fields are
       * left out on purpose. A sheet with no entry here is complete — empty then really means "no records".
       */
      const sheetStatus: Partial<Record<EmployeeFileSheetKey, EmployeeFileSheetStatus>> = {};
      const mark = (keys: EmployeeFileSheetKey[], status: EmployeeFileSheetStatus) => {
        for (const k of keys) if (sheetStatus[k] !== "incomplete") sheetStatus[k] = status; // "incomplete" is never downgraded
      };
      const refused = (e: unknown) => e instanceof TRPCError && (e.code === "FORBIDDEN" || e.code === "UNAUTHORIZED");
      /** Ask an existing endpoint; a refusal or a failure leaves that part out and says which of the two it was. */
      const ask = async <T>(label: string, keys: EmployeeFileSheetKey[], run: () => Promise<T>, empty: T): Promise<T> => {
        try { return await run(); }
        catch (e) {
          if (refused(e)) { mark(keys, "withheld"); note(`${label}: not included — your login is not allowed to see it in the Hub.`); }
          else { console.error("[employee file]", label, e); mark(keys, "incomplete"); note(`${label}: could not be read just now, so it is MISSING from this file — not empty. Download again; if it repeats, tell the owner.`); }
          return empty;
        }
      };

      // Who: one named employee, or everyone on the login's own Agents list.
      type Person = Record<string, unknown> & { id: number; traineeCode: string; fullName?: string | null };
      let people: Person[] = [];
      if (input.traineeCode) {
        const full = await inner["workforce"]["getAgentFullProfile"]({ traineeCode: input.traineeCode, withPay: false });
        if (!full?.agent) throw new TRPCError({ code: "NOT_FOUND", message: `No employee was found for "${input.traineeCode}". Nothing was downloaded.` });
        people = [full.agent as Person];
      } else {
        people = (await inner["workforce"]["list"]({ includeFormer: input.includeFormer ?? false })) as Person[];
        if (people.length > EMPLOYEE_FILE_MAX_PEOPLE) throw new TRPCError({ code: "BAD_REQUEST", message: `There are ${people.length} employees — more than one file can carry (${EMPLOYEE_FILE_MAX_PEOPLE}). Nothing was downloaded; tell the owner.` });
      }
      const codes = new Set(people.map(p => p.traineeCode));
      const mine = <T extends { traineeCode?: unknown }>(rows: T[]) => rows.filter(r => typeof r.traineeCode === "string" && codes.has(r.traineeCode));

      // Lists that exist once for everybody are read once and cut down to the people in this file.
      const leaveRequests = want.has("leave") ? mine(await ask("Leave requests", ["leaveRequests"], () => inner["leave"]["listRequests"](), [])) : [];
      const leaveBalances = want.has("leave") ? mine(await ask("Leave balances", ["leaveBalances"], () => inner["leave"]["listBalances"](), [])) : [];
      const warningRows = want.has("warnings") ? mine(await ask("Warnings", ["warnings"], () => inner["warnings"]["listAll"](), [])) : [];
      const attendance = want.has("attendance") ? mine(await ask("Attendance exceptions (late / left early)", ["attendance"], () => inner["timeTracking"]["allExceptions"]({}), [])) : [];
      const overtime = want.has("overtime") ? mine(await ask("Overtime requests", ["overtime"], async () => (await inner["overtimeRequests"]["list"]({})).rows, [])) : [];
      const ids = new Set(people.map(p => p.id));
      const appraisals = want.has("appraisals")
        ? (await ask("Appraisals", ["appraisals"], () => inner["appraisals"]["listAll"](), [])).filter(a => typeof a.workforceAgentId === "number" && ids.has(a.workforceAgentId))
        : [];

      // Per person. The full profile is asked for only when a ticked part needs it, and its pay queries only when
      // Pay is ticked — a documents-only file reads no pay table at all. People are read a few at a time.
      const perPerson = want.has("profile") || want.has("documents") || want.has("comments") || want.has("pay");
      const seesManagementPay = (await import("./db")).canSeeManagementPay(role);
      const PERSON_SHEETS: EmployeeFileSheetKey[] = [
        ...(want.has("profile") ? ["employees", "recruitment"] as EmployeeFileSheetKey[] : []),
        ...(want.has("documents") ? ["documents"] as EmployeeFileSheetKey[] : []),
        ...(want.has("comments") ? ["comments"] as EmployeeFileSheetKey[] : []),
        ...(want.has("pay") ? ["payroll", "adjustments", "paymentMethods"] as EmployeeFileSheetKey[] : []),
      ];
      let managementPayWithheld = 0;
      const readPerson = async (person: Person) => {
        const code = person.traineeCode;
        const full = perPerson
          ? await ask(`Profile of ${code}`, PERSON_SHEETS, () => inner["workforce"]["getAgentFullProfile"]({ traineeCode: code, withPay: want.has("pay") }), null)
          : null;
        const agentRow: Record<string, unknown> = full?.agent ?? person;
        // A looked-up profile must be the person asked for — never somebody else's row under this code.
        const sameRow = !!full?.agent && full.agent.traineeCode === code;
        const exit = want.has("exit") ? await ask("Exit / separation records", ["exit"], () => inner["separation"]["getByAgent"]({ agentCode: code }), []) : [];
        if (want.has("pay") && sameRow && full?.payIncomplete) {
          mark(["payroll", "adjustments"], "incomplete");
          note(`Pay of ${String(agentRow.fullName ?? code)} (${code}): a payroll lookup failed, so the payslips and adjustments shown for them are INCOMPLETE. Do not treat this file as their full pay history; download again.`);
        }
        // Batch 72 (CTO review 15 Dec 2026): when a management employee's pay is withheld from this login, their
        // bank and wallet details are withheld WITH it — the Pay part is all-or-nothing per person.
        const management = !!agentRow.employeeType && agentRow.employeeType !== "agent";
        const payAllowed = want.has("pay") && sameRow && canSeeMoney(role) && canSeePay(role) && (!management || seesManagementPay);
        if (want.has("pay") && sameRow && canSeeMoney(role) && canSeePay(role) && management && !seesManagementPay) managementPayWithheld++;
        return {
          workforceAgentId: person.id, traineeCode: code, fullName: String(agentRow.fullName ?? code),
          profile: want.has("profile") && sameRow ? agentRow : null,
          candidate: want.has("profile") && sameRow ? (full?.candidate ?? null) : null,
          documents: want.has("documents") && sameRow ? (full?.documents ?? []) : [],
          comments: want.has("comments") && sameRow ? (full?.comments ?? []) : [],
          exit: exit.filter(x => x.agentCode === code),
          paymentMethods: payAllowed ? (full?.paymentMethods ?? []) : [],
          payroll: payAllowed ? (full?.payroll ?? []) : [],
          adjustments: payAllowed ? (full?.adjustments ?? []) : [],
        };
      };
      const employees: Array<Awaited<ReturnType<typeof readPerson>>> = [];
      for (let i = 0; i < people.length; i += EMPLOYEE_FILE_BATCH) {
        employees.push(...await Promise.all(people.slice(i, i + EMPLOYEE_FILE_BATCH).map(readPerson)));
      }

      // The standing privacy rules, said in words — so an empty sheet is never mistaken for "there is nothing".
      if (!canSeeMoney(role)) {
        if (want.has("profile")) { mark(["employees", "recruitment"], "partial"); note("Profile: national ID, bank and other private identity fields are blank — the Hub shows them to HR, managers, finance and the owner only."); }
        if (want.has("documents")) { mark(["documents"], "withheld"); note("Documents: not included — identity documents are for HR, managers, finance and the owner only."); }
        if (want.has("pay")) { mark(["payroll", "adjustments", "paymentMethods"], "withheld"); note("Pay: not included — salaries, payslips and payment details are for the people who handle pay only."); }
      } else if (!canSeePay(role)) {
        if (want.has("pay")) { mark(["payroll", "adjustments", "paymentMethods"], "withheld"); note("Pay: not included — your login has no payroll access."); }
      } else if (managementPayWithheld > 0) {
        mark(["payroll", "adjustments", "paymentMethods"], managementPayWithheld === employees.length ? "withheld" : "partial");
        note(`Pay of management employees (${managementPayWithheld} in this file): not included — their salaries, payslips, bank and wallet details are for HR and the owner only.`);
      }

      const counts = {
        employees: employees.length, documents: employees.reduce((n, e) => n + e.documents.length, 0),
        payrollMonths: employees.reduce((n, e) => n + e.payroll.length, 0),
      };
      // Batch 72 (CTO review 15 Dec 2026): nothing is released unless the release is on record. The audit row is
      // written FIRST and must succeed; if the log cannot be written, the person gets an error and no data.
      // What is recorded is that the Hub handed the data to this login — it cannot know if a file was then saved.
      const reference = crypto.randomBytes(5).toString("hex").toUpperCase();
      const { writeAudit } = await import("./audit");
      const recorded = await writeAudit(ctx.user, input.traineeCode ? "employee_file_download" : "employee_file_download_all", "agent", input.traineeCode ? employees[0]!.traineeCode : "ALL",
        JSON.stringify({ reference, sections: input.sections, includeFormer: input.includeFormer ?? false, ...counts, leftOut: leftOut.length, incomplete: Object.values(sheetStatus).filter(v => v === "incomplete").length }));
      if (recorded !== true) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The Hub could not record this download in its audit log, so nothing was released. Try again in a minute; if it repeats, tell the owner." });
      }

      return {
        generatedAt: Date.now(),
        generatedBy: ctx.user?.name ?? ctx.user?.email ?? "unknown",
        reference,
        scope: input.traineeCode ? "one" as const : "all" as const,
        sections: input.sections,
        employees, leaveRequests, leaveBalances, warnings: warningRows, appraisals, attendance, overtime,
        leftOut, sheetStatus,
      };
    }),
});

export const appRouter = router({
  auth: authRouter,
  candidates: candidatesRouter,
  notes: notesRouter,
  interviews: interviewsRouter,
  activity: activityRouter,
  dashboard: dashboardRouter,
  batches: batchesRouter,
  system: systemRouter,
  agent: agentRouter,
  requests: requestsRouter,
  adminAuth: adminAuthRouter,
  referrals: referralsRouter,
  notifications: notificationsRouter,
  campaigns: campaignsRouter,
  teams: teamsRouter,
  workforce: workforceRouter,
  paymentMethods: paymentMethodsRouter,
  agentComments: agentCommentsRouter,
  documents: documentsRouter,
  scheduleChange: scheduleChangeRouter,
  // overtimeRouter removed
  breakSchedule: breakScheduleRouter,
  separation: separationRouter,
  auditLog: router({
    list: adminProcedure
      .input(z.object({ limit: z.number().int().min(1).max(200).default(100), action: z.string().optional() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import("./db");
        const { auditLog } = await import("../drizzle/schema");
        const { desc, eq } = await import("drizzle-orm");
        const db = await getDb();
        if (!db) return [];
        const rows = input.action
          ? await db.select().from(auditLog).where(eq(auditLog.action, input.action)).orderBy(desc(auditLog.createdAt)).limit(input.limit)
          : await db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(input.limit);
        // Batch 31: pay details of management staff are blanked for everyone except HR and the owner.
        const { redactManagementPayAudit } = await import("./managementPayAudit");
        return redactManagementPayAudit(ctx.user.role, rows);
      }),
  }),
  slack: router({
    sendReminders: staffProcedure
      .input(z.object({ type: z.enum(["incomplete_profile", "missing_payment_prefs"]) }))
      .mutation(async ({ ctx, input }) => {
        const { ENV } = await import("./_core/env");
        if (!ENV.slackBotToken) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Set SLACK_BOT_TOKEN in environment variables first." });
        const { getDb } = await import("./db");
        const { eq } = await import("drizzle-orm");
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
        const { workforceAgents, slackPingLog, agentCredentials } = await import("../drizzle/schema");
        const FIVE_DAYS = 5 * 24 * 60 * 60 * 1000;
        const cutoff = Date.now() - FIVE_DAYS;

        const activeAgents = await db.select({
          traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, email: workforceAgents.email,
          phone: workforceAgents.phone, nationalId: workforceAgents.nationalId, dateOfBirth: workforceAgents.dateOfBirth,
          gender: workforceAgents.gender, nationality: workforceAgents.nationality, emergencyContactName: workforceAgents.emergencyContactName,
        }).from(workforceAgents).where(eq(workforceAgents.agentStatus, "active"));

        const creds = await db.select({ traineeCode: agentCredentials.traineeCode, firstLoginAt: agentCredentials.firstLoginAt }).from(agentCredentials);
        const credMap = new Map(creds.map(c => [c.traineeCode, c.firstLoginAt ?? 0]));
        const recentPings = await db.select({ traineeCode: slackPingLog.traineeCode, sentAt: slackPingLog.sentAt, reason: slackPingLog.reason }).from(slackPingLog);
        const lastPing = new Map<string, number>();
        recentPings.filter(p => p.reason === input.type).forEach(p => {
          const existing = lastPing.get(p.traineeCode) ?? 0;
          if (p.sentAt > existing) lastPing.set(p.traineeCode, p.sentAt);
        });

        let targets: { traineeCode: string; fullName: string; email: string | null }[] = [];
        if (input.type === "incomplete_profile") {
          const REQUIRED = ["phone","email","nationalId","dateOfBirth","gender","nationality","emergencyContactName"] as const;
          targets = activeAgents
            .filter(a => (credMap.get(a.traineeCode) ?? 0) < cutoff)
            .filter(a => REQUIRED.some(f => !a[f as keyof typeof a]))
            .filter(a => (lastPing.get(a.traineeCode) ?? 0) < cutoff)
            .map(a => ({ traineeCode: a.traineeCode, fullName: a.fullName, email: a.email }));
        } else {
          // Only agents who have NOT saved any payment method get the nag.
          const { agentPaymentMethods } = await import("../drizzle/schema");
          const pmRows = await db.select({ traineeCode: agentPaymentMethods.traineeCode }).from(agentPaymentMethods);
          const withSet = new Set(pmRows.map(r => r.traineeCode));
          targets = activeAgents
            .filter(a => !withSet.has(a.traineeCode) && (credMap.get(a.traineeCode) ?? 0) < cutoff)
            .filter(a => (lastPing.get(a.traineeCode) ?? 0) < cutoff)
            .map(a => ({ traineeCode: a.traineeCode, fullName: a.fullName, email: a.email }));
        }

        if (targets.length === 0) return { ok: true, sent: 0, skipped: 0, targets: 0 };
        const msgText = input.type === "incomplete_profile"
          ? "👋 Hi! Your personal info on *Tanis Hub* is incomplete. Please log in and complete your profile — it helps HR and payroll run smoothly. Thank you! 🙏"
          : "👋 Hi! You haven't added your payment preferences on *Tanis Hub* yet. Please log in and add your wallet or bank details so your salary can be processed on time. Thank you! 🙏";

        let sent = 0; let skipped = 0;
        for (const t of targets) {
          try {
            let channelId: string | null = null;
            if (t.email) {
              const lu = await fetch(`https://slack.com/api/users.lookupByEmail?email=${encodeURIComponent(t.email)}`, { headers: { Authorization: `Bearer ${ENV.slackBotToken}` } });
              const luData = await lu.json() as { ok: boolean; user?: { id: string } };
              if (luData.ok && luData.user?.id) {
                const open = await fetch("https://slack.com/api/conversations.open", { method: "POST", headers: { Authorization: `Bearer ${ENV.slackBotToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ users: luData.user.id }) });
                const openData = await open.json() as { ok: boolean; channel?: { id: string } };
                if (openData.ok && openData.channel?.id) channelId = openData.channel.id;
              }
            }
            const targetChannel = channelId ?? ENV.slackChannelId;
            if (!targetChannel) { skipped++; continue; }
            const finalMsg = channelId ? msgText : `📌 *${t.fullName}* (${t.traineeCode}): ${msgText}`;
            const msg = await fetch("https://slack.com/api/chat.postMessage", { method: "POST", headers: { Authorization: `Bearer ${ENV.slackBotToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ channel: targetChannel, text: finalMsg }) });
            const msgData = await msg.json() as { ok: boolean; error?: string; ts?: string };
            if (!msgData.ok) {
              // A failed send must NOT be logged as sent — that started a 5-day
              // suppression window for a message nobody ever received.
              console.warn("[slack] reminder send failed for", t.traineeCode, msgData.error);
              skipped++;
              continue;
            }
            await db.insert(slackPingLog).values({ traineeCode: t.traineeCode, reason: input.type, sentAt: Date.now(), messageTs: msgData.ts ?? null });
            sent++;
          } catch { skipped++; }
        }
        await auditEntry(ctx.user, "slack_reminder", input.type, "batch", JSON.stringify({ sent, skipped, targets: targets.length }));
        return { ok: true, sent, skipped, targets: targets.length };
      }),
  }),
  payrollV2: payrollV2Router,
  orientation: orientationRouter,
  violations: violationsRouter,
  ot: otRouter,
  overtimeRequests: overtimeRequestsRouter,
  employeeFile: employeeFileRouter,
  dialerCheck: dialerCheckRouter,
  employees: employeesRouter,
  academy: academyRouter,
  performanceV2: performanceV2Router,
  // adherenceRouter + qualityRouter removed
  cycleTracker: cycleTrackerRouter,
  coaching: coachingRouter,
  coachingCases: coachingCasesRouter,
  settings: settingsRouter,
  hubspot: hubspotRouter,
  integrations: integrationsRouter,
  commission: commissionRouter,
  adjustments: adjustmentsRouter,
  apiKeys: apiKeysRouter,
  bd: bdRouter,
  warnings: warningsRouter,
  appraisals: appraisalsRouter,
  clientFeedback: clientFeedbackRouter,
  presence: presenceRouter,
  crdtsArchive: crdtsArchiveRouter,
  hr: hrRouter,
  leave: leaveRouter,
  exit: exitRouter,
  session: sessionRouter,
  contracts: contractsRouter,
  advances: advancesRouter,
  clients: clientsRouter,
  timeTracking: timeTrackingRouter,
});

employeeFileSource = (ctx) => appRouter.createCaller(ctx as never) as unknown as EmployeeFileSource;
export type AppRouter = typeof appRouter;
