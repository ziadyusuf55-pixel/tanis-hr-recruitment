import { assertTeamAssignment, nextTeamId } from "./teamAssignments";
import { payBlockedNow as payBlockedNowSync } from "./_core/payScope";
import { assertWorkforceEmailNotStaffLogin } from "./workforceEmail";
import { and, asc, desc, eq, getTableColumns, gte, inArray, isNotNull, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { drizzle } from "drizzle-orm/mysql2";
import {
  InsertUser,
  PipelineStage,
  activityLog,
  agentRequests,
  batchCandidates,
  candidates,
  cycleDeductions,
  cycleOT,
  cycleStats,
  interviews,
  stageNotes,
  trainingBatches,
  users,
} from "../drizzle/schema";
import { ENV } from "./_core/env";
import {
  bulkAssignCandidates, candidateAssignmentLookup, candidateAssignmentOptions,
  EMPTY_CANDIDATE_ASSIGNMENT, hasCandidateAssignmentPatch, validateCandidateAssignment,
  type BulkAssignClientInput,
} from "./candidateAssignments";

let _db: ReturnType<typeof drizzle> | null = null;
let _pool: import("mysql2/promise").Pool | null = null;

export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      // Explicit pool instead of the library defaults: bounded connections, a connect
      // timeout (a hung TCP dial must not freeze a request forever) and keep-alive so
      // idle connections survive the cloud LB. TLS stays whatever the URL says.
      const mysql = await import("mysql2/promise");
      _pool = mysql.createPool({
        uri: process.env.DATABASE_URL,
        connectionLimit: Number(process.env.DB_POOL_SIZE ?? 10),
        connectTimeout: 10_000,
        enableKeepAlive: true,
        keepAliveInitialDelay: 10_000,
        multipleStatements: false,
      });
      _db = drizzle(_pool as unknown as import("mysql2").Pool) as unknown as typeof _db;
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
      _pool = null;
    }
  }
  return _db;
}

/** Close the pool on graceful shutdown. */
export async function closeDbPool() {
  if (_pool) { await _pool.end(); _pool = null; _db = null; }
}

// ─── Users ────────────────────────────────────────────────────────────────────

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new TRPCError({ code: "BAD_REQUEST", message: "User openId is required for upsert" });
  const db = await getDb();
  if (!db) return;

  const values: InsertUser = { openId: user.openId };
  const updateSet: Record<string, unknown> = {};
  const textFields = ["name", "email", "loginMethod"] as const;

  for (const field of textFields) {
    const value = user[field];
    if (value === undefined) continue;
    const normalized = value ?? null;
    values[field] = normalized;
    updateSet[field] = normalized;
  }

  if (user.lastSignedIn !== undefined) {
    values.lastSignedIn = user.lastSignedIn;
    updateSet.lastSignedIn = user.lastSignedIn;
  }
  if (user.role !== undefined) {
    values.role = user.role;
    updateSet.role = user.role;
  } else if (user.openId === ENV.ownerOpenId) {
    // First-ever sign-in of the project owner's account: start as admin. This runs on EVERY authenticated request
    // (authenticateRequest refreshes lastSignedIn), so it must never write the role of an account that already
    // exists — doing so silently turned an "owner" back into "admin" (22 Nov 2026).
    values.role = "admin";
  }

  if (!values.lastSignedIn) values.lastSignedIn = new Date();
  if (Object.keys(updateSet).length === 0) updateSet.lastSignedIn = new Date();

  await db.insert(users).values(values).onDuplicateKeyUpdate({ set: updateSet });
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result[0] ?? undefined;
}

export async function getUserByEmail(email: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return result[0] ?? undefined;
}

/** Batch 37 (Settings audit S01/S02): THE rule for attaching a Hub login to an employee record.
 *  - the owner's login is never attached or re-roled from these paths;
 *  - one login belongs to one employee: a login already linked to someone else is refused. */
export async function assertLoginCanBeLinked(
  login: { openId: string; role?: string | null; name?: string | null; email?: string | null },
  traineeCode: string,
  exec?: DbExec,
  opts: { allowOwner?: boolean } = {},
): Promise<void> {
  const db = exec ?? await getDb();
  if (!db) throw new Error("DB unavailable");
  const { workforceAgents } = await import("../drizzle/schema");
  const who = login.name || login.email || "That login";
  if (login.role === "owner" && !opts.allowOwner) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `${who} is an owner login. It can't be linked or given another role from here.` });
  }
  const others = await db.select({ traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName })
    .from(workforceAgents).where(eq(workforceAgents.openId, login.openId));
  const other = others.find(o => o.traineeCode !== traineeCode);
  if (other) {
    throw new TRPCError({ code: "CONFLICT", message: `${who} is already linked to ${other.fullName || other.traineeCode}. Unlink that first.` });
  }
}

/**
 * Promote an agent to a Hub role. Atomically:
 *  1. Revokes all agent-portal sessions (sessionRevokedAt = now)
 *  2. Disables portal login (isActive = false)
 *  3. Marks the record as promoted (promotedAt = now)
 *  4. Updates employeeType to reflect the new Hub role
 *  5. Deletes agent credentials so portal login is fully cut
 *  6. If a Hub user with the supplied email exists, sets their Hub role
 *     and links workforceAgents.openId to that Hub user.
 */
export async function promoteAgentToHub(
  traineeCode: string,
  hubRole: "team_lead" | "manager" | "hr" | "ops_manager" | "finance" | "it" | "admin",
  email?: string | null,
): Promise<{ hubUserFound: boolean; hubUserEmail: string | null }> {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const { workforceAgents, agentCredentials } = await import("../drizzle/schema");

  const now = Date.now();

  // Batch 37 (Settings audit S02): check the login BEFORE changing anything. This step used to set the role of
  // whichever Hub user held the typed email — including the owner — and attach this employee to that login.
  if (email) {
    const target = await getUserByEmail(email);
    if (target) await assertLoginCanBeLinked(target, traineeCode, db);
  }

  // 1-4: Update the workforce agent record
  await db.update(workforceAgents)
    .set({
      isActive: false,
      sessionRevokedAt: now,
      promotedAt: now,
      employeeType: hubRole,
    })
    .where(eq(workforceAgents.traineeCode, traineeCode));

  // 5: Delete portal credentials (fully cuts portal access)
  await db.delete(agentCredentials).where(eq(agentCredentials.traineeCode, traineeCode));
  const { invalidateAgentSessionCache } = await import("./_core/agentAuth");
  invalidateAgentSessionCache(traineeCode);

  // 6: Optionally link to Hub user by email
  let hubUserFound = false;
  let hubUserEmail: string | null = null;

  if (email) {
    const hubUser = await getUserByEmail(email);
    if (hubUser) {
      hubUserFound = true;
      hubUserEmail = hubUser.email ?? email;
      // Assign Hub role
      await db.update(users)
        .set({ role: hubRole })
        .where(eq(users.openId, hubUser.openId));
      // Link the workforce record to their Hub account
      await db.update(workforceAgents)
        .set({ openId: hubUser.openId })
        .where(eq(workforceAgents.traineeCode, traineeCode));
    }
  }

  return { hubUserFound, hubUserEmail };
}

/**
 * When a Hub user logs in via OAuth, check if their email matches a
 * promoted workforce agent that hasn't been linked yet. If so, auto-assign
 * the employeeType role and link the openId.
 */
export async function applyPendingHubPromotion(openId: string, email: string | null): Promise<void> {
  if (!email) return;
  const db = await getDb();
  if (!db) return;
  const { workforceAgents } = await import("../drizzle/schema");
  const { isNotNull, isNull } = await import("drizzle-orm");

  // Find a promoted agent whose email matches and hasn't been linked yet
  const [pending] = await db.select({
    traineeCode: workforceAgents.traineeCode,
    employeeType: workforceAgents.employeeType,
    openId: workforceAgents.openId,
  })
    .from(workforceAgents)
    .where(and(
      eq(workforceAgents.email, email),
      isNotNull(workforceAgents.promotedAt),
      isNull(workforceAgents.openId),
    ))
    .limit(1);

  if (!pending) return;
  // Batch 37 (S02): never re-role the owner, and never attach a second employee to a login that already has one.
  const [login] = await db.select({ role: users.role }).from(users).where(eq(users.openId, openId)).limit(1);
  if (!login || login.role === "owner") return;
  const [taken] = await db.select({ traineeCode: workforceAgents.traineeCode }).from(workforceAgents).where(eq(workforceAgents.openId, openId)).limit(1);
  if (taken) return;

  const role = pending.employeeType as "team_lead" | "manager" | "hr" | "ops_manager" | "finance" | "admin" | "agent" | "it" | "office_admin";
  // Batch 38: "Admin (office support)" is a position with NO Hub access — signing in never gives it a role.
  if (role === "office_admin") return;
  const hubRole = role === "agent" ? "user" : role;

  await Promise.all([
    // Assign role in Hub
    db.update(users).set({ role: hubRole as any }).where(eq(users.openId, openId)),
    // Link workforce record to Hub user
    db.update(workforceAgents)
      .set({ openId })
      .where(eq(workforceAgents.traineeCode, pending.traineeCode)),
  ]);
}

// ─── Candidates ───────────────────────────────────────────────────────────────

export async function listCandidates() {
  const db = await getDb();
  if (!db) return [];
  const { clients, campaigns, clientPositions } = await import("../drizzle/schema");
  const rows = await db
    .select({
      id: candidates.id,
      name: candidates.name,
      email: candidates.email,
      phone: candidates.phone,
      positionApplied: candidates.positionApplied,
      status: candidates.status,
      age: candidates.age,
      location: candidates.location,
      source: candidates.source,
      voiceNoteRating: candidates.voiceNoteRating,
      screeningNotes: candidates.screeningNotes,
      cvUrl: candidates.cvUrl,
      cvFileName: candidates.cvFileName,
      wave: candidates.wave,
      blacklistReason: candidates.blacklistReason,
      appliedAt: candidates.appliedAt,
      acceptedAt: candidates.acceptedAt,
      notes: candidates.notes,
      resumeLink: candidates.resumeLink,
      meetLink: candidates.meetLink,
      teamsLink: candidates.teamsLink,
      targetClientId: candidates.targetClientId,
      targetCampaignId: candidates.targetCampaignId,
      targetPositionId: candidates.targetPositionId,
      targetCampaignName: campaigns.name,
      targetPositionName: clientPositions.name,
      createdAt: candidates.createdAt,
      updatedAt: candidates.updatedAt,
      clientName: clients.name,
      clientColor: clients.colorHex,
      clientShortCode: clients.shortCode,
    })
    .from(candidates)
    .leftJoin(clients, eq(candidates.targetClientId, clients.id))
    .leftJoin(campaigns, and(eq(candidates.targetCampaignId, campaigns.id), eq(campaigns.clientId, candidates.targetClientId)))
    .leftJoin(clientPositions, and(eq(candidates.targetPositionId, clientPositions.id), eq(clientPositions.clientId, candidates.targetClientId)))
    .orderBy(desc(candidates.createdAt));
  return rows;
}

export async function getCandidateById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const { clients, campaigns, clientPositions } = await import("../drizzle/schema");
  const result = await db
    .select({
      id: candidates.id,
      name: candidates.name,
      email: candidates.email,
      phone: candidates.phone,
      positionApplied: candidates.positionApplied,
      status: candidates.status,
      age: candidates.age,
      location: candidates.location,
      source: candidates.source,
      voiceNoteRating: candidates.voiceNoteRating,
      screeningNotes: candidates.screeningNotes,
      cvUrl: candidates.cvUrl,
      cvFileName: candidates.cvFileName,
      wave: candidates.wave,
      blacklistReason: candidates.blacklistReason,
      appliedAt: candidates.appliedAt,
      acceptedAt: candidates.acceptedAt,
      notes: candidates.notes,
      resumeLink: candidates.resumeLink,
      meetLink: candidates.meetLink,
      teamsLink: candidates.teamsLink,
      targetClientId: candidates.targetClientId,
      targetCampaignId: candidates.targetCampaignId,
      targetPositionId: candidates.targetPositionId,
      targetCampaignName: campaigns.name,
      targetPositionName: clientPositions.name,
      createdAt: candidates.createdAt,
      updatedAt: candidates.updatedAt,
      clientName: clients.name,
      clientColor: clients.colorHex,
      clientShortCode: clients.shortCode,
    })
    .from(candidates)
    .leftJoin(clients, eq(candidates.targetClientId, clients.id))
    .leftJoin(campaigns, and(eq(candidates.targetCampaignId, campaigns.id), eq(campaigns.clientId, candidates.targetClientId)))
    .leftJoin(clientPositions, and(eq(candidates.targetPositionId, clientPositions.id), eq(clientPositions.clientId, candidates.targetClientId)))
    .where(eq(candidates.id, id))
    .limit(1);
  return result[0] ?? undefined;
}

export async function getCandidateAssignmentOptions() {
  const db = await getDb();
  if (!db) return { clients: [], campaigns: [], positions: [] };
  return candidateAssignmentOptions(db);
}

export async function bulkAssignClient(input: BulkAssignClientInput, performedBy?: string) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });
  return bulkAssignCandidates(db, input, performedBy);
}

export async function createCandidate(data: {
  name: string;
  email?: string;
  phone?: string;
  positionApplied?: string;
  resumeLink?: string;
  notes?: string;
  status?: PipelineStage;
  age?: number;
  location?: string;
  source?: "linkedin" | "email" | "referral" | "walk_in" | "other";
  wave?: number;
  targetClientId?: number | null;
  targetCampaignId?: number | null;
  targetPositionId?: number | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const now = Date.now();
  return db.transaction(async (tx) => {
    const assignment = await validateCandidateAssignment(data, EMPTY_CANDIDATE_ASSIGNMENT, candidateAssignmentLookup(tx));
    return tx.insert(candidates).values({
      name: data.name,
      email: data.email,
      phone: data.phone ?? null,
      positionApplied: data.positionApplied ?? "Call Center Agent",
      resumeLink: data.resumeLink ?? null,
      notes: data.notes ?? null,
      status: data.status ?? "applied",
      appliedAt: now,
      age: data.age ?? null,
      location: data.location ?? null,
      source: data.source ?? null,
      wave: data.wave ?? null,
      ...assignment,
    });
  });
}

export async function updateCandidate(
  id: number,
  data: {
    name?: string;
    email?: string;
    phone?: string | null;
    positionApplied?: string;
    resumeLink?: string | null;
    notes?: string | null;
    meetLink?: string | null;
    teamsLink?: string | null;
    age?: number | null;
    location?: string | null;
    source?: "linkedin" | "email" | "referral" | "walk_in" | "other" | null;
    voiceNoteRating?: number | null;
    screeningNotes?: string | null;
    wave?: number | null;
    targetClientId?: number | null;
    targetCampaignId?: number | null;
    targetPositionId?: number | null;
    cvUrl?: string | null;
    cvFileName?: string | null;
    callAttempts?: number;
  }
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  if (!hasCandidateAssignmentPatch(data)) {
    await db.update(candidates).set(data).where(eq(candidates.id, id));
    return;
  }
  await db.transaction(async (tx) => {
    const [current] = await tx.select({ targetClientId: candidates.targetClientId,
      targetCampaignId: candidates.targetCampaignId, targetPositionId: candidates.targetPositionId })
      .from(candidates).where(eq(candidates.id, id)).for("update").limit(1);
    if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "Candidate not found" });
    const assignment = await validateCandidateAssignment(data, current, candidateAssignmentLookup(tx));
    await tx.update(candidates).set({ ...data, ...assignment }).where(eq(candidates.id, id));
  });
}

export async function updateCandidateStatus(id: number, status: PipelineStage) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const extra: Record<string, unknown> = { status };
  if (status === "accepted") {
    // Stamp acceptedAt ONCE — re-entering the stage must not rewrite history
    // (time-to-hire averages read this field).
    const [cur] = await db.select({ acceptedAt: candidates.acceptedAt }).from(candidates).where(eq(candidates.id, id)).limit(1);
    if (!cur?.acceptedAt) extra.acceptedAt = Date.now();
  }
  await db.update(candidates).set(extra).where(eq(candidates.id, id));
}

export async function deleteCandidate(id: number, onlyTraineeCode?: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // Audit 18 Nov 2026 (A02): management records all carry candidateId 0. Deleting "candidate 0" used to
  // erase EVERY management employee. A non-positive id is only accepted together with the one staff code to remove.
  if ((!Number.isSafeInteger(id) || id <= 0) && !onlyTraineeCode) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "This record has no candidate behind it and can't be deleted from here." });
  }
  const schema = await import("../drizzle/schema");
  const {
    stageNotes, interviews, activityLog, batchCandidates, agentNotifications, referrals,
    workforceAgents, agentCredentials, breakSchedules, scheduleChangeRequests, overtimeAvailability,
    agentRequests: arT, leaveRequests: lrT, leaveBalances: lbT, attendanceExceptions: aeT,
    agentShifts: shT, agentPresence: apT, agentAuxLogs: auxT, agentDocuments: adT,
    agentPaymentMethods: pmT, agentComments: acT, agentContracts: ctT, exitProcess: epT,
    agentSeparations: sepT, agentAdvances: advT, academyAssignments: aaT, academyProgress: apgT,
    englishScores: esT,
  } = schema;
  // Batch 73: every staff code this delete removes is retired in the ledger afterwards — never reusable.
  const retired: string[] = [];
  // ONE transaction: a crash mid-way used to leave orphaned bank details,
  // national IDs and documents pointing at a deleted candidate.
  await db.transaction(async (tx) => {
    // If this candidate was promoted to Operations, delete the workforce row and all linked data first
    const wfRows = await tx.select({ traineeCode: workforceAgents.traineeCode })
      .from(workforceAgents).where(onlyTraineeCode
        ? and(eq(workforceAgents.candidateId, id), eq(workforceAgents.traineeCode, onlyTraineeCode))
        : eq(workforceAgents.candidateId, id));
    for (const wf of wfRows) {
      const code = wf.traineeCode;
      retired.push(code);
      await tx.delete(agentCredentials).where(eq(agentCredentials.traineeCode, code));
      await tx.delete(breakSchedules).where(eq(breakSchedules.agentCode, code));
      await tx.delete(scheduleChangeRequests).where(eq(scheduleChangeRequests.requesterCode, code));
      await tx.delete(scheduleChangeRequests).where(eq(scheduleChangeRequests.targetCode, code));
      await tx.delete(overtimeAvailability).where(eq(overtimeAvailability.traineeCode, code));
      await tx.delete(arT).where(eq(arT.traineeCode, code));
      await tx.delete(lrT).where(eq(lrT.traineeCode, code));
      await tx.delete(lbT).where(eq(lbT.traineeCode, code));
      await tx.delete(aeT).where(eq(aeT.traineeCode, code));
      await tx.delete(shT).where(eq(shT.traineeCode, code));
      await tx.delete(apT).where(eq(apT.traineeCode, code));
      await tx.delete(auxT).where(eq(auxT.traineeCode, code));
      await tx.delete(adT).where(eq(adT.traineeCode, code));
      await tx.delete(pmT).where(eq(pmT.traineeCode, code));
      await tx.delete(acT).where(eq(acT.traineeCode, code));
      await tx.delete(ctT).where(eq(ctT.traineeCode, code));
      await tx.delete(epT).where(eq(epT.traineeCode, code));
      await tx.delete(sepT).where(eq(sepT.agentCode, code));
      await tx.delete(advT).where(eq(advT.traineeCode, code));
      await tx.delete(aaT).where(eq(aaT.traineeCode, code));
      await tx.delete(apgT).where(eq(apgT.traineeCode, code));
      await tx.delete(esT).where(eq(esT.traineeCode, code));
      await tx.delete(workforceAgents).where(eq(workforceAgents.traineeCode, code));
    }
    if (id <= 0) return; // synthetic id (management): there is no candidate row or candidate-keyed data to remove
    // Credentials can also be keyed by candidateId (pre-promotion trainees).
    for (const c of await tx.select({ traineeCode: agentCredentials.traineeCode }).from(agentCredentials).where(eq(agentCredentials.candidateId, id))) if (c.traineeCode) retired.push(c.traineeCode);
    for (const b of await tx.select({ traineeCode: batchCandidates.traineeCode }).from(batchCandidates).where(eq(batchCandidates.candidateId, id))) if (b.traineeCode) retired.push(b.traineeCode);
    await tx.delete(agentCredentials).where(eq(agentCredentials.candidateId, id));
    // Delete all child records before the candidate row
    await tx.delete(stageNotes).where(eq(stageNotes.candidateId, id));
    await tx.delete(interviews).where(eq(interviews.candidateId, id));
    await tx.delete(activityLog).where(eq(activityLog.candidateId, id));
    await tx.delete(batchCandidates).where(eq(batchCandidates.candidateId, id));
    await tx.delete(agentNotifications).where(eq(agentNotifications.candidateId, id));
    // Delete referrals where this candidate is the referrer OR the created candidate
    await tx.delete(referrals).where(eq(referrals.referrerCandidateId, id));
    await tx.delete(referrals).where(eq(referrals.createdCandidateId, id));
    // Finally delete the candidate
    await tx.delete(candidates).where(eq(candidates.id, id));
  });
  for (const code of Array.from(new Set(retired))) {
    try { await releaseTraineeCode(code); } catch (error) { console.error("[deleteCandidate] could not retire agent ID", code, error); }
  }
}

/** True when a workforce agent has money history (payroll, adjustments, commissions) —
 *  such an agent must never be hard-deleted, or the books stop reconciling. */
export async function agentHasPayrollHistory(traineeCode: string): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const { workforceAgents, payrollRecords, payrollAdjustments, commissions, agentAdvances, paymentEvents } = await import("../drizzle/schema");
  const [ag] = await db.select({ id: workforceAgents.id, crdts: workforceAgents.crdts }).from(workforceAgents)
    .where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
  // Batch 10 (DATA-04): a leaver's number is relabelled "N (k)" while their pay rows stay on "N", so looking up
  // by the current number misses them. The immutable owner id (workforceAgentId) does not.
  if (ag) {
    const [p] = await db.select({ id: payrollRecords.id }).from(payrollRecords).where(eq(payrollRecords.workforceAgentId, ag.id)).limit(1);
    if (p) return true;
    const [a] = await db.select({ id: payrollAdjustments.id }).from(payrollAdjustments).where(eq(payrollAdjustments.workforceAgentId, ag.id)).limit(1);
    if (a) return true;
    const [c] = await db.select({ id: commissions.id }).from(commissions).where(eq(commissions.workforceAgentId, ag.id)).limit(1);
    if (c) return true;
    const [e] = await db.select({ id: paymentEvents.id }).from(paymentEvents).where(eq(paymentEvents.workforceAgentId, ag.id)).limit(1);
    if (e) return true;
  }
  const [adv] = await db.select({ id: agentAdvances.id }).from(agentAdvances).where(eq(agentAdvances.traineeCode, traineeCode)).limit(1);
  if (adv) return true;
  // The bare number behind an archived label ("114063 (1)" → "114063") also counts.
  const cands = ag?.crdts ? Array.from(new Set(crdtsCandidates(ag.crdts).flatMap(c => [c, c.replace(/\s*\(\d+\)\s*$/, "")]))) : [];
  const [byCode] = await db.select({ id: payrollRecords.id }).from(payrollRecords)
    .where(eq(payrollRecords.agentCode, traineeCode)).limit(1);
  if (byCode) return true;
  // Batch 31: people with no dialer number (management, manual payroll) have their older adjustments and
  // commission filed under the STAFF CODE in the crdts column, with no owner id. That is money history too.
  const [adjByCode] = await db.select({ id: payrollAdjustments.id }).from(payrollAdjustments).where(eq(payrollAdjustments.crdts, traineeCode)).limit(1);
  if (adjByCode) return true;
  const [commByCode] = await db.select({ id: commissions.id }).from(commissions).where(eq(commissions.crdts, traineeCode)).limit(1);
  if (commByCode) return true;
  if (cands.length) {
    const [p] = await db.select({ id: payrollRecords.id }).from(payrollRecords).where(inArray(payrollRecords.crdts, cands)).limit(1);
    if (p) return true;
    const [a] = await db.select({ id: payrollAdjustments.id }).from(payrollAdjustments).where(inArray(payrollAdjustments.crdts, cands)).limit(1);
    if (a) return true;
    const [c] = await db.select({ id: commissions.id }).from(commissions).where(inArray(commissions.crdts, cands)).limit(1);
    if (c) return true;
  }
  return false;
}

/**
 * Check if a phone number already exists in the candidates table.
 * Returns the existing candidate record (with their latest stage notes) or null.
 */
export async function checkDuplicateByPhone(phone: string) {
  const db = await getDb();
  if (!db) return null;
  const normalized = phone.replace(/[^\d]/g, "");
  if (!normalized) return null;
  // Match on last 9 digits to handle country code variations
  const suffix = normalized.slice(-9);
  const all = await db.select().from(candidates);
  const match = all.find((c) => {
    if (!c.phone) return false;
    const cp = c.phone.replace(/[^\d]/g, "");
    return cp.endsWith(suffix);
  });
  if (!match) return null;
  // Fetch rejection notes if rejected
  const notes = match.status === "rejected"
    ? await db.select().from(stageNotes)
        .where(and(eq(stageNotes.candidateId, match.id), eq(stageNotes.stage, "rejected")))
        .orderBy(desc(stageNotes.createdAt))
        .limit(3)
    : [];
  return { candidate: match, rejectionNotes: notes };
}

/**
 * Returns all candidates whose phone number matches a previously rejected candidate.
 * Used for the Re-applicants tab.
 */
export async function getReApplicants() {
  const db = await getDb();
  if (!db) return [];
  // Find all rejected candidates
  const rejected = await db.select().from(candidates).where(eq(candidates.status, "rejected"));
  if (rejected.length === 0) return [];
  // Normalize phones
  const rejectedPhones = rejected
    .filter((c) => c.phone)
    .map((c) => c.phone!.replace(/[^\d]/g, "").slice(-9));
  if (rejectedPhones.length === 0) return [];
  // Find active candidates whose phone suffix matches a rejected one
  const all = await db.select().from(candidates).orderBy(desc(candidates.createdAt));
  return all.filter((c) => {
    if (!c.phone) return false;
    const suffix = c.phone.replace(/[^\d]/g, "").slice(-9);
    return rejectedPhones.includes(suffix);
  });
}

export async function bulkInsertCandidates(
  rows: Array<{
    name: string;
    email?: string;
    phone?: string;
    positionApplied?: string;
    resumeLink?: string;
    notes?: string;
    age?: number;
    location?: string;
    source?: "linkedin" | "email" | "referral" | "walk_in" | "other";
    wave?: number;
    targetClientId?: number;
  }>
): Promise<{ inserted: number; skipped: number; skippedNames: string[] }> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const now = Date.now();

  // Load existing candidates for dedup
  const existing = await db.select({ id: candidates.id, email: candidates.email, phone: candidates.phone }).from(candidates);
  const emailSet = new Set(existing.filter(c => c.email).map(c => c.email!.toLowerCase()));
  const phoneSet = new Set(existing.filter(c => c.phone).map(c => c.phone!.replace(/\D/g, "").slice(-9)));

  const toInsert: typeof rows = [];
  const skippedNames: string[] = [];

  for (const r of rows) {
    const emailMatch = r.email && emailSet.has(r.email.toLowerCase());
    const phoneMatch = r.phone && phoneSet.has(r.phone.replace(/\D/g, "").slice(-9));
    if (emailMatch || phoneMatch) {
      skippedNames.push(r.name);
      continue;
    }
    toInsert.push(r);
    // Add to sets to catch duplicates within the same file
    if (r.email) emailSet.add(r.email.toLowerCase());
    if (r.phone) phoneSet.add(r.phone.replace(/\D/g, "").slice(-9));
  }

  if (toInsert.length > 0) {
    await db.insert(candidates).values(
      toInsert.map((r) => ({
        name: r.name,
        email: r.email ?? undefined,
        phone: r.phone ?? null,
        positionApplied: r.positionApplied ?? "Call Center Agent",
        resumeLink: r.resumeLink ?? null,
        notes: r.notes ?? null,
        age: r.age ?? null,
        location: r.location ?? null,
        source: r.source ?? null,
        wave: r.wave ?? null,
        targetClientId: r.targetClientId ?? null,
        status: "applied" as PipelineStage,
        appliedAt: now,
      }))
    );
  }

  return { inserted: toInsert.length, skipped: skippedNames.length, skippedNames };
}

// ─── Activity Log ─────────────────────────────────────────────────────────────

export async function logActivity(data: {
  candidateId: number;
  action: string;
  fromStage?: string;
  toStage?: string;
  detail?: string;
  performedBy?: string;
}) {
  const db = await getDb();
  if (!db) return;
  await db.insert(activityLog).values({
    candidateId: data.candidateId,
    action: data.action,
    fromStage: data.fromStage ?? null,
    toStage: data.toStage ?? null,
    detail: data.detail ?? null,
    performedBy: data.performedBy ?? null,
  });
}

export async function listActivityByCandidateId(candidateId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(activityLog)
    .where(eq(activityLog.candidateId, candidateId))
    .orderBy(desc(activityLog.createdAt));
}

export async function listAllActivity(limit = 200) {
  const db = await getDb();
  if (!db) return [];
  const rows = await db
    .select({
      id: activityLog.id,
      candidateId: activityLog.candidateId,
      action: activityLog.action,
      fromStage: activityLog.fromStage,
      toStage: activityLog.toStage,
      detail: activityLog.detail,
      performedBy: activityLog.performedBy,
      createdAt: activityLog.createdAt,
      candidateName: candidates.name,
    })
    .from(activityLog)
    .leftJoin(candidates, eq(activityLog.candidateId, candidates.id))
    .orderBy(desc(activityLog.createdAt))
    .limit(limit);
  return rows;
}

// ─── Stage Notes ──────────────────────────────────────────────────────────────

export async function listNotesByCandidateId(candidateId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(stageNotes)
    .where(eq(stageNotes.candidateId, candidateId))
    .orderBy(desc(stageNotes.createdAt));
}

export async function addStageNote(data: {
  candidateId: number;
  stage: PipelineStage;
  note: string;
  recruiterName?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.insert(stageNotes).values({
    candidateId: data.candidateId,
    stage: data.stage,
    note: data.note,
    recruiterName: data.recruiterName ?? null,
  });
}

// ─── Interviews ───────────────────────────────────────────────────────────────

export async function listInterviewsByCandidateId(candidateId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(interviews)
    .where(eq(interviews.candidateId, candidateId))
    .orderBy(desc(interviews.scheduledAt));
}

export async function createInterview(data: {
  candidateId: number;
  scheduledAt: number;
  location?: string;
  interviewerName?: string;
  notes?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.insert(interviews).values({
    candidateId: data.candidateId,
    scheduledAt: data.scheduledAt,
    location: data.location ?? null,
    interviewerName: data.interviewerName ?? null,
    notes: data.notes ?? null,
    notificationSent: 0,
  });
}

export async function markInterviewNotificationSent(interviewId: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(interviews)
    .set({ notificationSent: 1 })
    .where(eq(interviews.id, interviewId));
}

export async function getInterviewsScheduledSince(sinceMs: number) {
  const db = await getDb();
  if (!db) return 0;
  const query = db.select({ count: sql<number>`count(*)`.mapWith(Number) }).from(interviews);
  const result = sinceMs > 0
    ? await query.where(gte(interviews.createdAt, new Date(sinceMs)))
    : await query;
  return result[0]?.count ?? 0;
}

// ─── Dashboard KPIs ───────────────────────────────────────────────────────────

export async function getPipelineCounts(period: "week" | "month" | "all") {
  const db = await getDb();
  if (!db) return [];
  const now = Date.now();
  let sinceMs: number | null = null;
  if (period === "week") sinceMs = now - 7 * 24 * 60 * 60 * 1000;
  else if (period === "month") sinceMs = now - 30 * 24 * 60 * 60 * 1000;

  const query = db
    .select({
      status: candidates.status,
      count: sql<number>`count(*)`.mapWith(Number),
    })
    .from(candidates)
    .groupBy(candidates.status);

  const result = sinceMs !== null
    ? await query.where(gte(candidates.createdAt, new Date(sinceMs)))
    : await query;

  return result;
}

export async function getNoAnswerCount() {
  const db = await getDb();
  if (!db) return 0;
  try {
    // Use raw SQL since subStatus column may not exist yet in DB
    const result = await db.execute(
      sql`SELECT COUNT(*) as count FROM candidates WHERE subStatus = 'no_answer'`
    );
    const rows = (result as unknown as Array<Array<{ count: number }>>)[0] ?? [];
    return Number(rows[0]?.count ?? 0);
  } catch {
    return 0; // Column doesn't exist yet
  }
}

export async function setSubStatus(id: number, subStatus: string | null) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  try {
    // Use raw SQL since subStatus column may not exist yet in DB
    if (subStatus === null) {
      await db.execute(sql`UPDATE candidates SET subStatus = NULL WHERE id = ${id}`);
    } else {
      await db.execute(sql`UPDATE candidates SET subStatus = ${subStatus} WHERE id = ${id}`);
    }
  } catch (err) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "No Answer feature requires DB migration. Please contact support." });
  }
}

export async function getCandidatesAddedSince(sinceMs: number) {
  const db = await getDb();
  if (!db) return 0;
  const query = db.select({ count: sql<number>`count(*)`.mapWith(Number) }).from(candidates);
  const result = sinceMs > 0
    ? await query.where(gte(candidates.createdAt, new Date(sinceMs)))
    : await query;
  return result[0]?.count ?? 0;
}

export async function getAvgTimeToHire(sinceMs: number) {
  // Average days from appliedAt to acceptedAt for accepted/teams_invitation_sent candidates
  const db = await getDb();
  if (!db) return null;
  const conditions = [
    isNotNull(candidates.acceptedAt),
    isNotNull(candidates.appliedAt),
  ];
  if (sinceMs > 0) {
    conditions.push(gte(candidates.createdAt, new Date(sinceMs)));
  }
  // appliedAt/acceptedAt are epoch-MILLISECOND bigints — the old
  // UNIX_TIMESTAMP(...) math treated them as datetimes and returned nonsense.
  const result = await db
    .select({
      avgMs: sql<number>`AVG(${candidates.acceptedAt} - ${candidates.appliedAt})`.mapWith(Number),
    })
    .from(candidates)
    .where(and(...conditions, sql`${candidates.acceptedAt} >= ${candidates.appliedAt}`));
  const avgMs = result[0]?.avgMs ?? null;
  if (!avgMs) return null;
  return Math.round(avgMs / (1000 * 60 * 60 * 24)); // convert to days
}

export async function getStageDropoff(period: "week" | "month" | "all") {
  // Returns count per stage for funnel visualization
  return getPipelineCounts(period);
}

// ─── Training Batches ─────────────────────────────────────────────────────────

export async function listBatches() {
  const db = await getDb();
  if (!db) return [];
  const batches = await db.select().from(trainingBatches).orderBy(desc(trainingBatches.createdAt));
  // Get candidate counts per batch
  const counts = await db
    .select({
      batchId: batchCandidates.batchId,
      count: sql<number>`count(*)`.mapWith(Number),
    })
    .from(batchCandidates)
    .groupBy(batchCandidates.batchId);
  const countMap = Object.fromEntries(counts.map((c) => [c.batchId, c.count]));
  return batches.map((b) => ({ ...b, candidateCount: countMap[b.id] ?? 0 }));
}

export async function getBatchById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(trainingBatches).where(eq(trainingBatches.id, id)).limit(1);
  return result[0] ?? undefined;
}

export async function createBatch(data: {
  name: string;
  trainerName?: string;
  startDate?: number;
  notes?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(trainingBatches).values({
    name: data.name,
    trainerName: data.trainerName ?? null,
    startDate: data.startDate ?? null,
    notes: data.notes ?? null,
  });
  return result;
}

export async function updateBatch(id: number, data: {
  name?: string;
  trainerName?: string | null;
  startDate?: number | null;
  notes?: string | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(trainingBatches).set(data).where(eq(trainingBatches.id, id));
}

export async function deleteBatch(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // Remove all candidate assignments first
  await db.delete(batchCandidates).where(eq(batchCandidates.batchId, id));
  await db.delete(trainingBatches).where(eq(trainingBatches.id, id));
}

export async function listCandidatesInBatch(batchId: number) {
  const db = await getDb();
  if (!db) return [];
  // Join batch_candidates with candidates to get full candidate info
  const rows = await db
    .select()
    .from(batchCandidates)
    .where(eq(batchCandidates.batchId, batchId));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.candidateId);
  const cands = await db.select().from(candidates).where(inArray(candidates.id, ids));
  // Merge traineeCode and slackJoined from batchCandidates into each candidate row
  return cands.map((c) => ({
    ...c,
    traineeCode: rows.find((r) => r.candidateId === c.id)?.traineeCode ?? null,
    slackJoined: rows.find((r) => r.candidateId === c.id)?.slackJoined ?? false,
  }));
}

export async function setTraineeCode(batchId: number, candidateId: number, code: string | null) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db
    .update(batchCandidates)
    .set({ traineeCode: code })
    .where(and(eq(batchCandidates.batchId, batchId), eq(batchCandidates.candidateId, candidateId)));
}

export async function toggleSlackJoined(batchId: number, candidateId: number, value: boolean) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db
    .update(batchCandidates)
    .set({ slackJoined: value })
    .where(and(eq(batchCandidates.batchId, batchId), eq(batchCandidates.candidateId, candidateId)));
}

export async function assignCandidateToBatch(batchId: number, candidateId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // One batch per candidate. MOVE = update the existing row so the trainee's
  // assigned ID and slackJoined flag survive — delete+insert used to wipe both.
  await db.transaction(async (tx) => {
    const [existing] = await tx.select({ id: batchCandidates.id, batchId: batchCandidates.batchId })
      .from(batchCandidates).where(eq(batchCandidates.candidateId, candidateId)).limit(1);
    if (existing) {
      if (existing.batchId !== batchId) {
        await tx.update(batchCandidates).set({ batchId }).where(eq(batchCandidates.id, existing.id));
      }
    } else {
      await tx.insert(batchCandidates).values({ batchId, candidateId });
    }
  });
}

export async function removeCandidateFromBatch(batchId: number, candidateId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db
    .delete(batchCandidates)
    .where(and(eq(batchCandidates.batchId, batchId), eq(batchCandidates.candidateId, candidateId)));
}

/**
 * Batch 10 (HR-11): a trainee who is rejected, blacklisted or taken out of training loses portal access.
 * Their login is removed unless they are (or are about to be) a live agent — someone with a non-leaver
 * workforce record keeps theirs. Returns the trainee code whose login was removed, if any.
 */
export async function revokeTraineePortalAccess(candidateId: number): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const { agentCredentials, workforceAgents } = await import("../drizzle/schema");
  const [wf] = await db.select({ agentStatus: workforceAgents.agentStatus }).from(workforceAgents)
    .where(eq(workforceAgents.candidateId, candidateId)).limit(1);
  if (wf && !["resigned", "terminated", "blacklisted"].includes(wf.agentStatus ?? "")) return null;
  const [cred] = await db.select({ id: agentCredentials.id, traineeCode: agentCredentials.traineeCode }).from(agentCredentials)
    .where(eq(agentCredentials.candidateId, candidateId)).limit(1);
  if (!cred) return null;
  await db.delete(agentCredentials).where(eq(agentCredentials.id, cred.id));
  try { const { invalidateAgentSessionCache } = await import("./_core/agentAuth"); invalidateAgentSessionCache(cred.traineeCode ?? undefined); } catch { /* cache is best-effort */ }
  return cred.traineeCode ?? null;
}

export async function getCandidateBatch(candidateId: number) {
  const db = await getDb();
  if (!db) return null;
  const row = await db
    .select()
    .from(batchCandidates)
    .where(eq(batchCandidates.candidateId, candidateId))
    .limit(1);
  if (!row[0]) return null;
  const batch = await db
    .select()
    .from(trainingBatches)
    .where(eq(trainingBatches.id, row[0].batchId))
    .limit(1);
  return batch[0] ?? null;
}

export async function getAllBatchAssignments(): Promise<Record<number, string>> {
  const db = await getDb();
  if (!db) return {};
  const rows = await db
    .select({
      candidateId: batchCandidates.candidateId,
      batchName: trainingBatches.name,
    })
    .from(batchCandidates)
    .innerJoin(trainingBatches, eq(batchCandidates.batchId, trainingBatches.id));
  const map: Record<number, string> = {};
  for (const row of rows) {
    map[row.candidateId] = row.batchName;
  }
  return map;
}

// ─── Agent Credentials ────────────────────────────────────────────────────────

export async function getAgentCredentialByCandidateId(candidateId: number) {
  const db = await getDb();
  if (!db) return null;
  const { agentCredentials } = await import("../drizzle/schema");
  const result = await db.select().from(agentCredentials).where(eq(agentCredentials.candidateId, candidateId)).limit(1);
  return result[0] ?? null;
}

export async function getAgentCredentialByTraineeCode(traineeCode: string) {
  const db = await getDb();
  if (!db) return null;
  const { agentCredentials } = await import("../drizzle/schema");
  const result = await db.select().from(agentCredentials).where(eq(agentCredentials.traineeCode, traineeCode)).limit(1);
  return result[0] ?? null;
}

export async function upsertAgentCredential(candidateId: number, traineeCode: string, passwordHash: string, mustChangePassword = true) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { agentCredentials, workforceAgents } = await import("../drizzle/schema");
  // Batch 6 item 8: sessions now require token candidateId == credential == workforce candidateId.
  // The workforce row is authoritative, so an HR reset REPAIRS a mismatched credential instead of
  // leaving the agent locked out.
  const [wf] = await db.select({ candidateId: workforceAgents.candidateId }).from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
  const cid = wf?.candidateId ?? candidateId;
  await db.transaction(async (tx) => {
    const [byCode] = await tx.select().from(agentCredentials).where(eq(agentCredentials.traineeCode, traineeCode)).for("update").limit(1);
    const [byCid] = await tx.select().from(agentCredentials).where(eq(agentCredentials.candidateId, cid)).for("update").limit(1);
    if (byCode) {
      if (byCode.candidateId !== cid && byCid && byCid.id !== byCode.id) {
        throw Object.assign(new Error(`Candidate ${cid} already has portal credentials under ${byCid.traineeCode}. Fix that agent's record first.`), { code: "CONFLICT" });
      }
      await tx.update(agentCredentials).set({ candidateId: cid, passwordHash, mustChangePassword }).where(eq(agentCredentials.id, byCode.id));
    } else if (byCid) {
      await tx.update(agentCredentials).set({ traineeCode, passwordHash, mustChangePassword }).where(eq(agentCredentials.id, byCid.id));
    } else {
      await tx.insert(agentCredentials).values({ candidateId: cid, traineeCode, passwordHash, mustChangePassword });
    }
  });
}
/** Kill every live portal session for an agent (used after an HR password reset / regeneration). */
export async function revokeAgentSessions(traineeCode: string) {
  const db = await getDb();
  if (!db) return;
  const { workforceAgents } = await import("../drizzle/schema");
  await db.update(workforceAgents).set({ sessionRevokedAt: Date.now() }).where(eq(workforceAgents.traineeCode, traineeCode));
  const { invalidateAgentSessionCache } = await import("./_core/agentAuth");
  invalidateAgentSessionCache(traineeCode);
}

export async function changeAgentPassword(candidateId: number, newPasswordHash: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { agentCredentials } = await import("../drizzle/schema");
  await db.update(agentCredentials)
    .set({ passwordHash: newPasswordHash, mustChangePassword: false })
    .where(eq(agentCredentials.candidateId, candidateId));
}

// ─── Payroll Records ──────────────────────────────────────────────────────────

export async function getPayrollByCandidateId(candidateId: number) {
  const db = await getDb();
  if (!db) return [];
  const { payrollRecords } = await import("../drizzle/schema");
  return db.select().from(payrollRecords)
    .where(eq(payrollRecords.candidateId, candidateId))
    .orderBy(desc(payrollRecords.month));
}

export async function upsertPayrollRecordLegacy(data: {
  candidateId: number;
  month: string;
  grossSalary?: number | null;
  deductions?: number | null;
  netPay?: number | null;
  paymentDate?: number | null;
  status?: "pending" | "paid" | "on_hold";
  notes?: string | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { payrollRecords } = await import("../drizzle/schema");
  const existing = await db.select({ id: payrollRecords.id })
    .from(payrollRecords)
    .where(and(eq(payrollRecords.candidateId, data.candidateId), eq(payrollRecords.month, data.month)))
    .limit(1);
  if (existing[0]) {
    await db.update(payrollRecords).set({
      grossSalary: data.grossSalary != null ? String(data.grossSalary) : null,
      deductions: data.deductions != null ? String(data.deductions) : null,
      netPay: data.netPay != null ? String(data.netPay) : null,
      paymentDate: data.paymentDate ?? null,
      status: data.status ?? "pending",
      notes: data.notes ?? null,
    }).where(eq(payrollRecords.id, existing[0].id));
  } else {
    await db.insert(payrollRecords).values({
      candidateId: data.candidateId,
      month: data.month,
      grossSalary: data.grossSalary != null ? String(data.grossSalary) : null,
      deductions: data.deductions != null ? String(data.deductions) : null,
      netPay: data.netPay != null ? String(data.netPay) : null,
      paymentDate: data.paymentDate ?? null,
      status: data.status ?? "pending",
      notes: data.notes ?? null,
    });
  }
}

export async function deletePayrollRecord(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { payrollRecords } = await import("../drizzle/schema");
  await db.delete(payrollRecords).where(eq(payrollRecords.id, id));
}

// ─── Performance Records ──────────────────────────────────────────────────────

export async function getPerformanceByCandidateId(candidateId: number) {
  const db = await getDb();
  if (!db) return [];
  const { performanceRecords } = await import("../drizzle/schema");
  return db.select().from(performanceRecords)
    .where(eq(performanceRecords.candidateId, candidateId))
    .orderBy(desc(performanceRecords.period));
}

export async function upsertPerformanceRecord(data: {
  candidateId: number;
  period: string;
  callsMade?: number | null;
  leadsGenerated?: number | null;
  targetsHit?: number | null;
  totalTargets?: number | null;
  qualityScore?: number | null;
  attendanceRate?: number | null;
  notes?: string | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { performanceRecords } = await import("../drizzle/schema");
  const existing = await db.select({ id: performanceRecords.id })
    .from(performanceRecords)
    .where(and(eq(performanceRecords.candidateId, data.candidateId), eq(performanceRecords.period, data.period)))
    .limit(1);
  const values = {
    callsMade: data.callsMade ?? null,
    leadsGenerated: data.leadsGenerated ?? null,
    targetsHit: data.targetsHit ?? null,
    totalTargets: data.totalTargets ?? null,
    qualityScore: data.qualityScore != null ? String(data.qualityScore) : null,
    attendanceRate: data.attendanceRate != null ? String(data.attendanceRate) : null,
    notes: data.notes ?? null,
  };
  if (existing[0]) {
    await db.update(performanceRecords).set(values).where(eq(performanceRecords.id, existing[0].id));
  } else {
    await db.insert(performanceRecords).values({ candidateId: data.candidateId, period: data.period, ...values });
  }
}

export async function deletePerformanceRecord(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { performanceRecords } = await import("../drizzle/schema");
  await db.delete(performanceRecords).where(eq(performanceRecords.id, id));
}

// ─── Agent Requests ────────────────────────────────────────────────────────

export async function createAgentRequest(data: {
  candidateId: number;
  traineeCode: string;
  type: "leave" | "paid_leave" | "salary" | "schedule" | "complaint" | "resignation" | "day_off" | "sick_note" | "hr_letter" | "late_arrival" | "early_departure" | "other";
  subject: string;
  message: string;
  requestedDate?: number | null;
  requestedDates?: string | null; // JSON array of date strings
  attachmentUrl?: string | null;
  hrLetterPurpose?: string | null;
  hrLetterLanguage?: "arabic" | "english" | null;
}, opts?: { exec?: DbExec; deferNotify?: boolean }) {
  const db = opts?.exec ?? await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(agentRequests).values({
    candidateId: data.candidateId,
    traineeCode: data.traineeCode,
    type: data.type,
    subject: data.subject,
    message: data.message,
    requestedDate: data.requestedDate ?? null,
    requestedDates: data.requestedDates ?? null,
    attachmentUrl: data.attachmentUrl ?? null,
    hrLetterPurpose: data.hrLetterPurpose ?? null,
    hrLetterLanguage: data.hrLetterLanguage ?? null,
    status: "pending",
  });
  const newId = (result as unknown as Array<{ insertId?: number }>)[0]?.insertId;
  // F11: callers inside a transaction notify only AFTER commit (notifyNewAgentRequest).
  if (!opts?.deferNotify) notifyNewAgentRequest(newId, data);
  return result;
}

/** Notify the admin Slack channel (fire-and-forget). With a bot token + channel we post via
 *  chat.postMessage so we can capture the message ts and enable react-to-action on the alert. */
export function notifyNewAgentRequest(newId: number | undefined, data: { traineeCode: string; type: string; subject: string; message: string }) {
  const botToken = process.env.SLACK_BOT_TOKEN;
  const channelId = process.env.SLACK_ADMIN_CHANNEL_ID;
  const hook = process.env.SLACK_ADMIN_WEBHOOK;
  if (botToken || hook) {
    const typeLabel = data.type.replace(/_/g, " ");
    getWorkforceAgentByCode(data.traineeCode).then(async (wf) => {
      const nm = String(wf?.fullName ?? "").trim();
      const al = String(wf?.alias ?? "").trim();
      const cr = String(wf?.crdts ?? "").trim();
      const jt = String((wf as { jobTitle?: string | null } | null | undefined)?.jobTitle ?? "").trim();
      // Position-based clients (Quantum) have no CRDTS — show client + role instead.
      let tail = cr ? `   *CRDTS:* ${cr}` : "";
      try {
        const access = await getAgentTimeTrackingAccess(data.traineeCode);
        if (access.positionBased) tail = `   *Client:* ${access.clientName ?? "—"}${jt ? `   *Role:* ${jt}` : ""}`;
      } catch { /* keep CRDTS form */ }
      const who =
        `*Name:* ${nm || "—"}${al ? `   *Alias:* ${al}` : ""}\n` +
        `*Code:* ${data.traineeCode}${tail}`;
      const text = `:bell: *New ${typeLabel} request*\n${who}\n*${data.subject}*\n${data.message}\n_React :white_check_mark: resolved · :eyes: in progress · :x: rejected_`;
      if (botToken && channelId) {
        const resp = await fetch("https://slack.com/api/chat.postMessage", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${botToken}` },
          body: JSON.stringify({ channel: channelId, text }),
        });
        const j = (await resp.json()) as { ok?: boolean; ts?: string };
        if (j.ok && j.ts && newId) await setRequestSlackMessageTs(newId, j.ts);
      } else if (hook) {
        await fetch(hook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
      }
    }).catch(() => {});
  }
}

/** F11: request-centre row + Leave Management row in ONE transaction; Slack only after commit. */
export async function createAgentRequestWithLeave(
  data: Parameters<typeof createAgentRequest>[0],
  leave: Omit<Parameters<typeof createLeaveRequestRow>[0], "agentRequestId"> | null,
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  let newId: number | undefined;
  await db.transaction(async (tx) => {
    const res = await createAgentRequest(data, { exec: tx as unknown as DbExec, deferNotify: true });
    newId = (res as unknown as Array<{ insertId?: number }>)[0]?.insertId;
    if (leave) await createLeaveRequestRow({ ...leave, agentRequestId: newId ?? null }, tx as unknown as DbExec);
  });
  notifyNewAgentRequest(newId, data);
  return newId ?? null;
}

export async function listAgentRequestsByCandidate(candidateId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(agentRequests)
    .where(eq(agentRequests.candidateId, candidateId))
    .orderBy(desc(agentRequests.createdAt));
}

export async function listAllAgentRequests() {
  const db = await getDb();
  if (!db) return [];
  const { workforceAgents } = await import("../drizzle/schema");
  return db
    .select({ ...getTableColumns(agentRequests), fullName: workforceAgents.fullName, alias: workforceAgents.alias })
    .from(agentRequests)
    .leftJoin(workforceAgents, eq(agentRequests.traineeCode, workforceAgents.traineeCode))
    .orderBy(desc(agentRequests.createdAt));
}

export async function updateAgentRequestStatus(
  id: number,
  status: "pending" | "in_progress" | "resolved" | "rejected",
  adminReply?: string | null,
  resolvedBy?: string | null
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const isResolved = status === "resolved" || status === "rejected";
  await db
    .update(agentRequests)
    .set({
      status,
      ...(adminReply !== undefined ? { adminReply } : {}),
      ...(isResolved && resolvedBy ? { resolvedBy, resolvedAt: Date.now() } : {}),
    })
    .where(eq(agentRequests.id, id));
}

export async function setRequestSlackMessageTs(id: number, ts: string) {
  const db = await getDb();
  if (!db) return;
  await db.update(agentRequests).set({ slackMessageTs: ts }).where(eq(agentRequests.id, id));
}

export async function getRequestBySlackMessageTs(ts: string) {
  const db = await getDb();
  if (!db) return null;
  const [row] = await db.select().from(agentRequests).where(eq(agentRequests.slackMessageTs, ts)).limit(1);
  return row ?? null;
}

export async function countOpenAgentRequests() {
  const db = await getDb();
  if (!db) return 0;
  const rows = await db.select({ id: agentRequests.id }).from(agentRequests)
    .where(inArray(agentRequests.status, ["pending", "in_progress"]));
  return rows.length;
}

export async function countUnreadAgentRequests(openId?: string) {
  const db = await getDb();
  if (!db) return 0;
  if (openId) {
    // Per-user: count requests where this user's openId is NOT in readByUsers
    // Batch 7 fix: execute() resolves to [rows, fields] — rows[0] used to be the whole row array, so the
    // per-user unread badge always counted 0.
    const [first] = rowsOf<{ count: number | string }>(await db.execute(sql`
      SELECT COUNT(*) as count FROM agent_requests
      WHERE NOT JSON_CONTAINS(COALESCE(readByUsers, JSON_ARRAY()), ${JSON.stringify(openId)}, '$')
    `));
    return Number(first?.count ?? 0);
  }
  // Legacy fallback
  const rows = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(agentRequests)
    .where(eq(agentRequests.isAdminRead, false));
  return Number(rows[0]?.count ?? 0);
}

export async function markAllAgentRequestsRead(openId?: string) {
  const db = await getDb();
  if (!db) return;
  if (openId) {
    // Per-user: append openId to readByUsers JSON array for unread requests
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`
      UPDATE agent_requests
      SET isAdminRead = true,
          readByUsers = JSON_ARRAY_APPEND(COALESCE(readByUsers, JSON_ARRAY()), '$', ${openId})
      WHERE NOT JSON_CONTAINS(COALESCE(readByUsers, JSON_ARRAY()), ${JSON.stringify(openId)}, '$')
    `);
  } else {
    // Legacy fallback — mark all globally
    await db.update(agentRequests).set({ isAdminRead: true }).where(eq(agentRequests.isAdminRead, false));
  }
}

// ─── Admin Accounts ───────────────────────────────────────────────────────────
export async function getAdminByEmail(email: string) {
  const db = await getDb();
  if (!db) return null;
  const { adminAccounts } = await import("../drizzle/schema");
  // Case-insensitive lookup — normalize both sides to lowercase
  const { sql: rawSql } = await import("drizzle-orm");
  const rows = await db.select().from(adminAccounts)
    .where(rawSql`LOWER(${adminAccounts.email}) = LOWER(${email})`)
    .limit(1);
  return rows[0] ?? null;
}
export async function getAdminById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const { adminAccounts } = await import("../drizzle/schema");
  const rows = await db.select().from(adminAccounts).where(eq(adminAccounts.id, id)).limit(1);
  return rows[0] ?? null;
}
export async function createAdminAccount(data: {
  email: string; name: string; passwordHash: string; invitedBy: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { adminAccounts } = await import("../drizzle/schema");
  await db.insert(adminAccounts).values({
    email: data.email.toLowerCase(), name: data.name, passwordHash: data.passwordHash,
    invitedBy: data.invitedBy, forcePasswordChange: false, isActive: true,
  });
}
export async function listAdminAccounts() {
  const db = await getDb();
  if (!db) return [];
  const { adminAccounts } = await import("../drizzle/schema");
  return db.select({
    id: adminAccounts.id, email: adminAccounts.email, name: adminAccounts.name,
    role: adminAccounts.role, isActive: adminAccounts.isActive,
    invitedBy: adminAccounts.invitedBy, createdAt: adminAccounts.createdAt,
  }).from(adminAccounts).orderBy(desc(adminAccounts.createdAt));
}
export async function setAdminActive(id: number, isActive: boolean) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { adminAccounts } = await import("../drizzle/schema");
  await db.update(adminAccounts).set({ isActive }).where(eq(adminAccounts.id, id));
}
export async function updateAdminPassword(id: number, passwordHash: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { adminAccounts } = await import("../drizzle/schema");
  await db.update(adminAccounts).set({ passwordHash, forcePasswordChange: false }).where(eq(adminAccounts.id, id));
}

// ─── Admin Invites ────────────────────────────────────────────────────────────
export async function createAdminInvite(data: { email: string; name: string; token: string; expiresAt: number; invitedBy: string }) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { adminInvites } = await import("../drizzle/schema");
  await db.insert(adminInvites).values(data);
}
export async function getAdminInviteByToken(token: string) {
  const db = await getDb();
  if (!db) return null;
  const { adminInvites } = await import("../drizzle/schema");
  const rows = await db.select().from(adminInvites).where(eq(adminInvites.token, token)).limit(1);
  return rows[0] ?? null;
}
export async function markAdminInviteUsed(token: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { adminInvites } = await import("../drizzle/schema");
  await db.update(adminInvites).set({ usedAt: Date.now() }).where(eq(adminInvites.token, token));
}
export async function regenerateAdminInviteById(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { adminInvites } = await import("../drizzle/schema");
  const { randomBytes } = await import("crypto");
  const newToken = randomBytes(48).toString("hex");
  const newExpiresAt = Date.now() + 48 * 60 * 60 * 1000;
  await db.update(adminInvites)
    .set({ token: newToken, expiresAt: newExpiresAt, usedAt: null })
    .where(eq(adminInvites.id, id));
  return { token: newToken, expiresAt: newExpiresAt };
}

// ─── Login Rate Limiting ──────────────────────────────────────────────────────
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ATTEMPTS = 5;
export async function recordFailedLogin(identifier: string, attemptType: "agent" | "admin", ipAddress?: string) {
  const db = await getDb();
  if (!db) return;
  const { loginAttempts } = await import("../drizzle/schema");
  await db.insert(loginAttempts).values({ identifier, attemptType, failedAt: Date.now(), ipAddress: ipAddress ?? null });
}
export async function isLockedOut(identifier: string, attemptType: "agent" | "admin"): Promise<{ locked: boolean; remainingMs: number }> {
  const db = await getDb();
  if (!db) return { locked: false, remainingMs: 0 };
  const { loginAttempts } = await import("../drizzle/schema");
  const since = Date.now() - LOCKOUT_WINDOW_MS;
  const rows = await db.select({ id: loginAttempts.id, failedAt: loginAttempts.failedAt })
    .from(loginAttempts)
    .where(and(
      eq(loginAttempts.identifier, identifier),
      eq(loginAttempts.attemptType, attemptType),
      gte(loginAttempts.failedAt, since)
    ))
    .orderBy(loginAttempts.failedAt)
    .limit(MAX_ATTEMPTS + 1);
  if (rows.length >= MAX_ATTEMPTS) {
    // Find the oldest attempt in the window — lockout expires LOCKOUT_WINDOW_MS after it
    const oldestAttempt = rows[0].failedAt;
    const lockoutExpiry = (oldestAttempt as number) + LOCKOUT_WINDOW_MS;
    const remainingMs = Math.max(0, lockoutExpiry - Date.now());
    return { locked: true, remainingMs };
  }
  return { locked: false, remainingMs: 0 };
}
export async function countRecentFailedLogins(identifier: string, attemptType: "agent" | "admin"): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const { loginAttempts } = await import("../drizzle/schema");
  const since = Date.now() - LOCKOUT_WINDOW_MS;
  // Push date filter into SQL instead of fetching all rows and filtering in JS
  const [result] = await db.select({ count: sql<number>`count(*)` })
    .from(loginAttempts)
    .where(and(
      eq(loginAttempts.identifier, identifier),
      eq(loginAttempts.attemptType, attemptType),
      gte(loginAttempts.failedAt, since)
    ));
  return Number(result?.count ?? 0);
}
export async function clearLoginAttempts(identifier: string, attemptType: "agent" | "admin") {
  const db = await getDb();
  if (!db) return;
  const { loginAttempts } = await import("../drizzle/schema");
  await db.delete(loginAttempts).where(and(eq(loginAttempts.identifier, identifier), eq(loginAttempts.attemptType, attemptType)));
}

// ─── Referrals ────────────────────────────────────────────────────────────────
export async function createReferral(data: {
  referrerCandidateId: number; refereeName: string; refereePhone: string;
  refereeNote?: string | null; createdCandidateId?: number | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { referrals } = await import("../drizzle/schema");
  const result = await db.insert(referrals).values({
    referrerCandidateId: data.referrerCandidateId,
    refereeName: data.refereeName,
    refereePhone: data.refereePhone,
    refereeNote: data.refereeNote ?? null,
    createdCandidateId: data.createdCandidateId ?? null,
  });
  return result;
}
export async function getReferralsByReferrer(referrerCandidateId: number) {
  const db = await getDb();
  if (!db) return [];
  const { referrals } = await import("../drizzle/schema");
  return db.select().from(referrals)
    .where(eq(referrals.referrerCandidateId, referrerCandidateId))
    .orderBy(desc(referrals.createdAt));
}
export async function listAllReferrals() {
  const db = await getDb();
  if (!db) return [];
  const { referrals, candidates } = await import("../drizzle/schema");
  const rows = await db
    .select({
      id: referrals.id,
      refereeName: referrals.refereeName,
      refereePhone: referrals.refereePhone,
      refereeNote: referrals.refereeNote,
      status: referrals.status,
      createdAt: referrals.createdAt,
      createdCandidateId: referrals.createdCandidateId,
      referrerCandidateId: referrals.referrerCandidateId,
      referrerName: candidates.name,
    })
    .from(referrals)
    .leftJoin(candidates, eq(referrals.referrerCandidateId, candidates.id))
    .orderBy(desc(referrals.createdAt));
  return rows.map(r => ({ ...r, referrerAlias: null as string | null }));
}
export async function updateReferralStatus(id: number, status: "pending" | "contacted" | "hired" | "rejected") {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { referrals } = await import("../drizzle/schema");
  await db.update(referrals).set({ status }).where(eq(referrals.id, id));
}

export async function getReferralById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const { referrals } = await import("../drizzle/schema");
  const rows = await db.select().from(referrals).where(eq(referrals.id, id)).limit(1);
  return rows[0] ?? null;
}

// ─── Agent Notifications ──────────────────────────────────────────────────────
export async function createAgentNotification(data: {
  candidateId: number; message: string;
  type: "request_reply" | "referral_update" | "general" | "campaign_assigned"; relatedId?: number | null;
}) {
  const db = await getDb();
  if (!db) return;
  const { agentNotifications } = await import("../drizzle/schema");
  await db.insert(agentNotifications).values({
    candidateId: data.candidateId, message: data.message,
    type: data.type, relatedId: data.relatedId ?? null,
  });
}
export async function getNotificationsByCandidate(candidateId: number) {
  const db = await getDb();
  if (!db) return [];
  const { agentNotifications } = await import("../drizzle/schema");
  return db.select().from(agentNotifications)
    .where(eq(agentNotifications.candidateId, candidateId))
    .orderBy(desc(agentNotifications.createdAt))
    .limit(50);
}
export async function markNotificationsRead(candidateId: number) {
  const db = await getDb();
  if (!db) return;
  const { agentNotifications } = await import("../drizzle/schema");
  await db.update(agentNotifications).set({ isRead: true })
    .where(eq(agentNotifications.candidateId, candidateId));
}
export async function countUnreadNotifications(candidateId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const { agentNotifications } = await import("../drizzle/schema");
  const rows = await db.select({ id: agentNotifications.id })
    .from(agentNotifications)
    .where(and(eq(agentNotifications.candidateId, candidateId), eq(agentNotifications.isRead, false)));
  return rows.length;
}


// ─── Campaigns ────────────────────────────────────────────────────────────────

export async function listCampaigns() {
  const db = await getDb();
  if (!db) return [];
  const { campaigns, clients } = await import("../drizzle/schema");
  const rows = await db
    .select({
      id: campaigns.id,
      name: campaigns.name,
      clientId: campaigns.clientId,
      clientName: clients.name,
      minHeadcount: campaigns.minHeadcount,
      workDays: campaigns.workDays,
      notes: campaigns.notes,
    })
    .from(campaigns)
    .leftJoin(clients, eq(campaigns.clientId, clients.id))
    .orderBy(clients.name, campaigns.name);
  return rows;
}

export async function getCampaignById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const { campaigns } = await import("../drizzle/schema");
  const rows = await db.select().from(campaigns).where(eq(campaigns.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function createCampaign(data: { name: string; clientId?: number | null; minHeadcount: number; workDays: "all" | "weekdays"; notes?: string }) {
  const db = await getDb();
  if (!db) return;
  const { campaigns } = await import("../drizzle/schema");
  const [result] = await db.insert(campaigns).values(data);
  // Batch 50: the new id, so the campaign can be handed to a team in the same step.
  const id = Number((result as { insertId?: number } | undefined)?.insertId);
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

/**
 * Batch 9: the campaign an agent is placed on when the picker chose a CLIENT that has no campaign yet
 * (e.g. a client added minutes ago). Returns the client's first campaign, creating one named after the
 * client if it has none. The client row is locked so two simultaneous saves create only one campaign.
 */
export async function ensureClientCampaign(clientId: number): Promise<{ campaignId: number; created: boolean } | null> {
  const db = await getDb();
  if (!db) return null;
  const { campaigns, clients } = await import("../drizzle/schema");
  return db.transaction(async (tx) => {
    const [cl] = await tx.select({ id: clients.id, name: clients.name, isActive: clients.isActive })
      .from(clients).where(eq(clients.id, clientId)).for("update").limit(1);
    if (!cl) return null;
    const [existing] = await tx.select({ id: campaigns.id }).from(campaigns)
      .where(eq(campaigns.clientId, clientId)).orderBy(asc(campaigns.id)).limit(1);
    if (existing) return { campaignId: existing.id, created: false };
    const [res] = await tx.insert(campaigns).values({ name: cl.name, clientId, minHeadcount: 1, workDays: "all" });
    return { campaignId: Number((res as { insertId: number }).insertId), created: true };
  });
}

export async function updateCampaign(id: number, data: Partial<{ name: string; clientId: number | null; minHeadcount: number; workDays: "all" | "weekdays"; notes: string }>, allowClientReassignment = true) {
  const db = await getDb();
  if (!db) return;
  const { campaigns, clients, teams } = await import("../drizzle/schema");
  if (data.clientId === undefined) {
    await db.update(campaigns).set(data).where(eq(campaigns.id, id));
    return;
  }
  await db.transaction(async (tx) => {
    const [campaign] = await tx.select({ id: campaigns.id, clientId: campaigns.clientId })
      .from(campaigns).where(eq(campaigns.id, id)).for("update").limit(1);
    if (!campaign) throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found" });
    if (data.clientId !== campaign.clientId) {
      // Check the actual ownership change under the lock, not a stale route-level read.
      if (!allowClientReassignment) throw new TRPCError({ code: "FORBIDDEN", message: "Your role cannot change campaign ownership." });
      // Current read: even an inactive or empty team must keep its campaign/client parents.
      const [team] = await tx.select({ id: teams.id }).from(teams)
        .where(eq(teams.campaignId, id)).for("update").limit(1);
      if (team) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This campaign still has teams. Move or delete all teams before changing its client." });
      if (data.clientId !== null && data.clientId !== undefined) {
        // Serialize assignment with client deletion; team writes also hold this parent lock.
        const [client] = await tx.select({ id: clients.id }).from(clients)
          .where(eq(clients.id, data.clientId)).for("update").limit(1);
        if (!client) throw new TRPCError({ code: "NOT_FOUND", message: "Client not found" });
      }
    }
    await tx.update(campaigns).set(data).where(eq(campaigns.id, id));
  });
}

export async function deleteCampaign(id: number) {
  const db = await getDb();
  if (!db) return;
  const { campaigns, teams } = await import("../drizzle/schema");
  await db.transaction(async (tx) => {
    const [campaign] = await tx.select({ id: campaigns.id }).from(campaigns)
      .where(eq(campaigns.id, id)).for("update").limit(1);
    if (!campaign) return;
    const [team] = await tx.select({ id: teams.id }).from(teams)
      .where(eq(teams.campaignId, id)).for("update").limit(1);
    if (team) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This campaign still has teams. Move or delete all teams before deleting the campaign." });
    await tx.delete(campaigns).where(eq(campaigns.id, id));
  });
}

// ─── Clients ──────────────────────────────────────────────────────────────────

export async function listClients() {
  const db = await getDb();
  if (!db) return [];
  const { clients } = await import("../drizzle/schema");
  return db.select().from(clients).orderBy(clients.name);
}

export async function createClient(data: { name: string; shortCode: string; colorHex?: string }) {
  const db = await getDb();
  if (!db) return;
  const { clients } = await import("../drizzle/schema");
  await db.insert(clients).values({
    name: data.name,
    shortCode: data.shortCode,
    colorHex: data.colorHex ?? "#6366f1",
  });
}

export async function updateClient(id: number, data: Partial<{ name: string; shortCode: string; colorHex: string; isActive: boolean; timeTrackingEnabled: boolean; positionBased: boolean }>) {
  const db = await getDb();
  if (!db) return;
  const { clients } = await import("../drizzle/schema");
  await db.update(clients).set(data).where(eq(clients.id, id));
}

export async function assignCampaignToClient(campaignId: number, clientId: number | null) {
  return updateCampaign(campaignId, { clientId });
}

export async function listWorkforceAgentsByClient(clientId: number, includeFormer?: boolean) {
  const db = await getDb();
  if (!db) return [];
  const { workforceAgents, campaigns } = await import("../drizzle/schema");
  const rows = await db.select({
    id: workforceAgents.id,
    traineeCode: workforceAgents.traineeCode,
    candidateId: workforceAgents.candidateId,
    campaignId: workforceAgents.campaignId,
    teamId: workforceAgents.teamId,
    campaignName: campaigns.name,
    fullName: workforceAgents.fullName,
    alias: workforceAgents.alias,
    email: workforceAgents.email,
    phone: workforceAgents.phone,
    shiftHours: workforceAgents.shiftHours,
    teamLeader: workforceAgents.teamLeader,
    offDay1: workforceAgents.offDay1,
    offDay2: workforceAgents.offDay2,
    joinDate: workforceAgents.joinDate,
    isActive: workforceAgents.isActive,
    createdAt: workforceAgents.createdAt,
    dialerCredentials: workforceAgents.dialerCredentials,
    crdts: workforceAgents.crdts,
    agentStatus: workforceAgents.agentStatus,
    salarySettled: workforceAgents.salarySettled,
    address: workforceAgents.address,
    emergencyContactName: workforceAgents.emergencyContactName,
    emergencyContactPhone: workforceAgents.emergencyContactPhone,
    emergencyContactRelation: workforceAgents.emergencyContactRelation,
    nestingStatus: workforceAgents.nestingStatus,
    workLocation: workforceAgents.workLocation,
    avatarUrl: workforceAgents.avatarUrl,
    nationalId: workforceAgents.nationalId,
    nationalIdExpiry: workforceAgents.nationalIdExpiry,
    dateOfBirth: workforceAgents.dateOfBirth,
    gender: workforceAgents.gender,
    nationality: workforceAgents.nationality,
    maritalStatus: workforceAgents.maritalStatus,
    militaryStatus: workforceAgents.militaryStatus,
    jobTitle: workforceAgents.jobTitle,
    city: workforceAgents.city,
    profileLocked: workforceAgents.profileLocked,
    promotedAt: workforceAgents.promotedAt,
    employeeType: workforceAgents.employeeType,
  }).from(workforceAgents)
    .innerJoin(campaigns, eq(workforceAgents.campaignId, campaigns.id))
    .where(and(eq(campaigns.clientId, clientId), or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false))))
    .orderBy(workforceAgents.fullName);
  return _wfFilterFormer(rows, includeFormer);
}

/**
 * Time-tracking (clock-in / AUX / PTO) is a per-CLIENT feature flag — never a
 * substring match on the client name. Returns the agent's client and whether
 * the feature is enabled for it.
 */
export async function getAgentTimeTrackingAccess(traineeCode: string): Promise<{ allowed: boolean; clientId: number | null; clientName: string | null; positionBased: boolean; portalMode: string; schedule: unknown }> {
  const db = await getDb();
  if (!db) return { allowed: false, clientId: null, clientName: null, positionBased: false, portalMode: "full", schedule: null };
  const { workforceAgents, campaigns, clients } = await import("../drizzle/schema");
  const rows = await db
    .select({ clientId: clients.id, clientName: clients.name, enabled: clients.timeTrackingEnabled, isActive: clients.isActive, positionBased: clients.positionBased, portalMode: clients.portalMode, schedule: workforceAgents.schedule })
    .from(workforceAgents)
    .innerJoin(campaigns, eq(workforceAgents.campaignId, campaigns.id))
    .innerJoin(clients, eq(campaigns.clientId, clients.id))
    .where(eq(workforceAgents.traineeCode, traineeCode))
    .limit(1);
  const r = rows[0];
  if (!r) return { allowed: false, clientId: null, clientName: null, positionBased: false, portalMode: "full", schedule: null };
  return { allowed: !!r.enabled && !!r.isActive, clientId: r.clientId, clientName: r.clientName, positionBased: !!r.positionBased, portalMode: (r.portalMode as string) ?? "full", schedule: r.schedule ?? null };
}

// ─── Workforce Agents ─────────────────────────────────────────────────────────

export async function listWorkforceAgents(campaignId?: number, teamLeader?: string, includeFormer?: boolean) {
  const db = await getDb();
  if (!db) return [];
  const { workforceAgents, campaigns } = await import("../drizzle/schema");
  const base = db.select({
    id: workforceAgents.id,
    traineeCode: workforceAgents.traineeCode,
    candidateId: workforceAgents.candidateId,
    campaignId: workforceAgents.campaignId,
    teamId: workforceAgents.teamId,
    campaignName: campaigns.name,
    fullName: workforceAgents.fullName,
    alias: workforceAgents.alias,
    email: workforceAgents.email,
    phone: workforceAgents.phone,
    shiftHours: workforceAgents.shiftHours,
    teamLeader: workforceAgents.teamLeader,
    offDay1: workforceAgents.offDay1,
    offDay2: workforceAgents.offDay2,
    joinDate: workforceAgents.joinDate,
    isActive: workforceAgents.isActive,
    createdAt: workforceAgents.createdAt,
    dialerCredentials: workforceAgents.dialerCredentials,
    crdts: workforceAgents.crdts,
    agentStatus: workforceAgents.agentStatus,
    salarySettled: workforceAgents.salarySettled,
    address: workforceAgents.address,
    emergencyContactName: workforceAgents.emergencyContactName,
    emergencyContactPhone: workforceAgents.emergencyContactPhone,
    emergencyContactRelation: workforceAgents.emergencyContactRelation,
    nestingStatus: workforceAgents.nestingStatus,
    workLocation: workforceAgents.workLocation,
    avatarUrl: workforceAgents.avatarUrl,
    nationalId: workforceAgents.nationalId,
    nationalIdExpiry: workforceAgents.nationalIdExpiry,
    dateOfBirth: workforceAgents.dateOfBirth,
    gender: workforceAgents.gender,
    nationality: workforceAgents.nationality,
    maritalStatus: workforceAgents.maritalStatus,
    militaryStatus: workforceAgents.militaryStatus,
    jobTitle: workforceAgents.jobTitle,
    city: workforceAgents.city,
    profileLocked: workforceAgents.profileLocked,
    promotedAt: workforceAgents.promotedAt,
    employeeType: workforceAgents.employeeType,
    isDemo: workforceAgents.isDemo,
    // Batch 10 (HR-02/HR-03): the Dashboard compliance tiles and the Operations edit form read these.
    contractSigned: workforceAgents.contractSigned,
    contractStartDate: workforceAgents.contractStartDate,
    contractEndDate: workforceAgents.contractEndDate,
    isOnProbation: workforceAgents.isOnProbation,
    probationEndDate: workforceAgents.probationEndDate,
    rehireEligible: workforceAgents.rehireEligible,
    rehireNote: workforceAgents.rehireNote,
    mustLogAux: workforceAgents.mustLogAux,
  }).from(workforceAgents)
    .leftJoin(campaigns, eq(workforceAgents.campaignId, campaigns.id))
    .orderBy(workforceAgents.fullName);
  if (campaignId && teamLeader) {
    return _wfFilterFormer(await base.where(and(eq(workforceAgents.campaignId, campaignId), eq(workforceAgents.teamLeader, teamLeader))), includeFormer);
  }
  if (campaignId) return _wfFilterFormer(await base.where(eq(workforceAgents.campaignId, campaignId)), includeFormer);
  if (teamLeader) return _wfFilterFormer(await base.where(eq(workforceAgents.teamLeader, teamLeader)), includeFormer);
  return _wfFilterFormer(await base, includeFormer);
}

// Lifecycle rule: resigned/terminated/blacklisted/promoted agents leave Operations and all
// counts/plans — UNLESS their salary hasn't been settled yet (they stay visible,
// flagged, until "Mark as settled"). Pass includeFormer=true to get everyone (HR views).
function _wfFilterFormer<T extends { agentStatus?: string | null; salarySettled?: boolean | null; promotedAt?: number | null }>(rows: T[], includeFormer?: boolean): T[] {
  if (includeFormer) return rows;
  return rows.filter(r => {
    // Promoted agents are moved to Hub — hidden from agent roster
    if (r.promotedAt) return false;
    const former = r.agentStatus === "resigned" || r.agentStatus === "terminated" || r.agentStatus === "blacklisted";
    if (!former) return true;
    return r.salarySettled === false;   // unpaid former agent stays until settled
  });
}

/**
 * Returns all candidates currently in any training batch with their batch info.
 */
export async function listAllAgentsInTraining() {
  const db = await getDb();
  if (!db) return [];
  const { batchCandidates: bc, trainingBatches, candidates: cands } = await import("../drizzle/schema");
  return db
    .select({
      candidateId: bc.candidateId,
      traineeCode: bc.traineeCode,
      slackJoined: bc.slackJoined,
      assignedAt: bc.assignedAt,
      batchId: trainingBatches.id,
      batchName: trainingBatches.name,
      trainerName: trainingBatches.trainerName,
      batchStartDate: trainingBatches.startDate,
      candidateName: cands.name,
      candidatePhone: cands.phone,
      candidateStatus: cands.status,
    })
    .from(bc)
    .innerJoin(trainingBatches, eq(bc.batchId, trainingBatches.id))
    .innerJoin(cands, eq(bc.candidateId, cands.id))
    .orderBy(trainingBatches.name, cands.name);
}

/**
 * Blacklist a candidate — sets status to 'blacklisted' and stores the reason.
 */
export async function blacklistCandidate(id: number, reason: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(candidates).set({ status: "blacklisted", blacklistReason: reason, updatedAt: new Date() }).where(eq(candidates.id, id));
  // Batch 10 (HR-03 / DATA-07): blacklisting a FORMER agent must reach their workforce record too —
  // otherwise Rehire (which reads the workforce record) still lets them back in.
  const { workforceAgents } = await import("../drizzle/schema");
  await db.update(workforceAgents)
    .set({ agentStatus: "blacklisted", rehireEligible: false, rehireNote: reason.slice(0, 500), isActive: false, updatedAt: new Date() } as never)
    .where(and(eq(workforceAgents.candidateId, id), inArray(workforceAgents.agentStatus, ["resigned", "terminated", "blacklisted", "inactive"])));
  await revokeTraineePortalAccess(id);
}

/**
 * Returns payment methods grouped by agent (traineeCode).
 * Each group includes the agent's name (from workforce_agents if available) and all their methods.
 */
export async function listPaymentMethodsGrouped() {
  const db = await getDb();
  if (!db) return [];
  const { agentPaymentMethods, workforceAgents } = await import("../drizzle/schema");
  const rows = await db
    .select({
      id: agentPaymentMethods.id,
      traineeCode: agentPaymentMethods.traineeCode,
      type: agentPaymentMethods.type,
      walletProvider: agentPaymentMethods.walletProvider,
      walletPhone: agentPaymentMethods.walletPhone,
      walletName: agentPaymentMethods.walletName,
      bankName: agentPaymentMethods.bankName,
      bankAccountOrPhone: agentPaymentMethods.bankAccountOrPhone,
      bankFullName: agentPaymentMethods.bankFullName,
      isPreferred: agentPaymentMethods.isPreferred,
      adminComment: agentPaymentMethods.adminComment,
      createdAt: agentPaymentMethods.createdAt,
      agentFullName: workforceAgents.fullName,
      agentAlias: workforceAgents.alias,
    })
    .from(agentPaymentMethods)
    .leftJoin(workforceAgents, eq(agentPaymentMethods.traineeCode, workforceAgents.traineeCode))
    .orderBy(agentPaymentMethods.traineeCode, agentPaymentMethods.isPreferred);
  // Group by traineeCode
  const grouped = new Map<string, {
    traineeCode: string;
    agentFullName: string | null;
    agentAlias: string | null;
    methods: typeof rows;
  }>();
  for (const row of rows) {
    const existing = grouped.get(row.traineeCode);
    if (existing) {
      existing.methods.push(row);
    } else {
      grouped.set(row.traineeCode, {
        traineeCode: row.traineeCode,
        agentFullName: row.agentFullName ?? null,
        agentAlias: row.agentAlias ?? null,
        methods: [row],
      });
    }
  }
  return Array.from(grouped.values());
}

/**
 * Returns candidates eligible to be added to Operations:
 * 1. Candidates currently in training batches (in_training stage)
 * 2. Existing workforce agents (for re-assignment)
 */
export async function getEligibleCandidatesForOps() {
  const db = await getDb();
  if (!db) return [];
  const { candidates: candidatesTable, workforceAgents, batchCandidates } = await import("../drizzle/schema");
  // Get all agents already in Operations
  const existingOpsIds = await db.select({ candidateId: workforceAgents.candidateId }).from(workforceAgents);
  const opsIdSet = new Set(existingOpsIds.map(r => r.candidateId));
  // Get candidates who passed mock call (slackJoined = true in batchCandidates)
  const passedMock = await db.select({
    candidateId: batchCandidates.candidateId,
    traineeCode: batchCandidates.traineeCode,
  }).from(batchCandidates)
    .where(eq(batchCandidates.slackJoined, true));
  const passedIds = Array.from(new Set(passedMock.map(r => r.candidateId)));
  if (!passedIds.length) return [];
  // Get candidate details for passed mock call candidates
  const eligible = await db.select({
    candidateId: candidatesTable.id,
    traineeCode: batchCandidates.traineeCode,
    name: candidatesTable.name,
    phone: candidatesTable.phone,
    source: sql<string>`'accepted'`,
  }).from(candidatesTable)
    .innerJoin(batchCandidates, eq(batchCandidates.candidateId, candidatesTable.id))
    .where(and(
      inArray(candidatesTable.id, passedIds),
      eq(batchCandidates.slackJoined, true),
      // Rejected / blacklisted / already-left candidates are NOT promotable,
      // even if they once passed the mock call.
      notInArray(candidatesTable.status, ["rejected", "blacklisted", "resigned", "terminated"]),
    ));
  // Filter out those already in Operations
  return eligible
    .filter(r => !opsIdSet.has(r.candidateId))
    .sort((a, b) => a.name.localeCompare(b.name));
}
export async function getWorkforceAgentByCode(traineeCode: string) {
  const db = await getDb();
  if (!db) return null;
  const { workforceAgents, campaigns } = await import("../drizzle/schema");
  const rows = await db.select({
    id: workforceAgents.id,
    traineeCode: workforceAgents.traineeCode,
    candidateId: workforceAgents.candidateId,
    campaignId: workforceAgents.campaignId,
    campaignName: campaigns.name,
    campaignMinHeadcount: campaigns.minHeadcount,
    campaignWorkDays: campaigns.workDays,
    candEmail: candidates.email,
    candPhone: candidates.phone,
    fullName: workforceAgents.fullName,
    alias: workforceAgents.alias,
    email: workforceAgents.email,
    phone: workforceAgents.phone,
    shiftHours: workforceAgents.shiftHours,
    teamLeader: workforceAgents.teamLeader,
    offDay1: workforceAgents.offDay1,
    offDay2: workforceAgents.offDay2,
    joinDate: workforceAgents.joinDate,
    isActive: workforceAgents.isActive,
    dialerCredentials: workforceAgents.dialerCredentials,
    crdts: workforceAgents.crdts,
    agentStatus: workforceAgents.agentStatus,
    nestingStatus: workforceAgents.nestingStatus,
    workLocation: workforceAgents.workLocation,
    avatarUrl: workforceAgents.avatarUrl,
    // Batch 72: the profile's "management pay is for HR and the owner only" rule (Batch 31) reads this field. It was
    // never selected here, so on a real database the rule saw "not management" for everyone and withheld nothing.
    employeeType: workforceAgents.employeeType,
    nationalId: workforceAgents.nationalId,
    nationalIdExpiry: workforceAgents.nationalIdExpiry,
    dateOfBirth: workforceAgents.dateOfBirth,
    gender: workforceAgents.gender,
    nationality: workforceAgents.nationality,
    maritalStatus: workforceAgents.maritalStatus,
    militaryStatus: workforceAgents.militaryStatus,
    jobTitle: workforceAgents.jobTitle,
    city: workforceAgents.city,
    profileLocked: workforceAgents.profileLocked,
  }).from(workforceAgents)
    .leftJoin(campaigns, eq(workforceAgents.campaignId, campaigns.id))
    .leftJoin(candidates, eq(workforceAgents.candidateId, candidates.id))
    .where(eq(workforceAgents.traineeCode, traineeCode))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  // Fall back to the candidate's hiring email/phone when the workforce record's
  // own fields are blank, so agents always see their contact info in the portal.
  const { candEmail, candPhone, ...rest } = r;
  return { ...rest, email: rest.email ?? candEmail ?? null, phone: rest.phone ?? candPhone ?? null };
}

export type TeamTransaction = Parameters<Parameters<NonNullable<Awaited<ReturnType<typeof getDb>>>["transaction"]>[0]>[0];

/** Hold parent and team locks through the assignment write; team mutations use the same locks. */
export async function validateWorkforceTeam(tx: TeamTransaction, teamId: number | null | undefined, campaignId?: number | null) {
  if (teamId == null) return;
  const { teams, campaigns, clients } = await import("../drizzle/schema");
  const [campaign] = campaignId ? await tx.select({ clientId: campaigns.clientId }).from(campaigns)
    .where(eq(campaigns.id, campaignId)).for("update").limit(1) : [];
  const [client] = campaign?.clientId ? await tx.select({ id: clients.id }).from(clients)
    .where(eq(clients.id, campaign.clientId)).for("update").limit(1) : [];
  const [team] = await tx.select().from(teams).where(eq(teams.id, teamId)).for("update").limit(1);
  assertTeamAssignment(team, campaignId, client?.id);
}

/** Batch 41: is this team under the same client as the campaign? (No locks — a pre-check before validating.) */
async function workforceTeamFitsCampaign(tx: TeamTransaction, teamId: number, campaignId?: number | null): Promise<boolean> {
  const { teams, campaigns } = await import("../drizzle/schema");
  const { teamFitsClient } = await import("./teamAssignments");
  const [campaign] = campaignId ? await tx.select({ clientId: campaigns.clientId }).from(campaigns).where(eq(campaigns.id, campaignId)).limit(1) : [];
  const [team] = await tx.select({ clientId: teams.clientId }).from(teams).where(eq(teams.id, teamId)).limit(1);
  return teamFitsClient(team, campaign?.clientId ?? null);
}

export async function createWorkforceAgent(data: {
  traineeCode: string; candidateId: number; fullName: string;
  alias?: string; email?: string; phone?: string; campaignId?: number; teamId?: number | null;
  shiftHours?: string; teamLeader?: string; offDay1?: number; offDay2?: number; joinDate?: number;
  dialerCredentials?: string; crdts?: string; jobTitle?: string;
}) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  const { workforceAgents, batchCandidates } = await import("../drizzle/schema");
  await db.transaction(async tx => {
    // Resolve inheritance in the transaction: validate the email actually inserted,
    // not just the optional email supplied by the promotion form.
    const [cand] = await tx.select({ phone: candidates.phone, email: candidates.email, status: candidates.status })
      .from(candidates).where(eq(candidates.id, data.candidateId)).for("update").limit(1);
    const values = {
      ...data,
      phone: data.phone ?? cand?.phone ?? undefined,
      email: data.email ?? cand?.email ?? undefined,
    };
    const identity = values as typeof workforceAgents.$inferInsert;
    await assertWorkforceEmailNotStaffLogin(tx, {
      employeeType: identity.employeeType ?? "agent",
      promotedAt: identity.promotedAt ?? null,
    }, values.email);
    await validateWorkforceTeam(tx, data.teamId, data.campaignId);
    await tx.insert(workforceAgents).values(values);
  });
  // Batch 73: a new employee created WITH a dialer number starts clean — anything older under it goes to its owner.
  if (data.crdts) {
    const ownership = await import("./crdtsOwnership");
    const [made] = await db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, alias: workforceAgents.alias, agentStatus: workforceAgents.agentStatus })
      .from(workforceAgents).where(eq(workforceAgents.traineeCode, data.traineeCode)).limit(1);
    if (made && made.traineeCode === data.traineeCode) {
      await ownership.setAsideLeaversHolding(db, data.crdts, made.id);
      await ownership.numberChanged(db, made, null, data.crdts, null);
    }
  }
  // Promotion = hired: label the pipeline row and close out training.
  try {
    await db.update(candidates).set({ status: "hired", updatedAt: new Date() }).where(eq(candidates.id, data.candidateId));
    // Off the training roster: the batch row's job is done once they're in Operations.
    await db.delete(batchCandidates).where(eq(batchCandidates.candidateId, data.candidateId));
  } catch { /* labels only — the workforce row is already in */ }
}

export async function updateWorkforceAgent(traineeCode: string, data: Partial<{
  fullName: string; alias: string; email: string; phone: string; campaignId: number; teamId: number | null;
  shiftHours: string; teamLeader: string; offDay1: number; offDay2: number | null; joinDate: number; isActive: boolean;
  dialerCredentials: string; crdts: string; agentStatus: "active" | "inactive" | "frozen" | "resigned" | "terminated" | "blacklisted";
  workLocation: "office" | "wfh"; avatarUrl: string;
  nationalId: string; nationalIdExpiry: string; dateOfBirth: string; gender: "male" | "female";
  nationality: string; maritalStatus: "single" | "married" | "divorced" | "widowed";
  militaryStatus: "completed" | "exempt" | "postponed" | "not_applicable"; city: string; jobTitle: string;
  profileLocked: boolean;
}>, numbers?: { by?: string | null; changes?: import("./crdtsOwnership").NumberChanges }) {
  // Batch 73 (owner rule 16 Dec 2026): a reused dialer number never carries the previous person's records. EVERY
  // save that changes someone's CRDTS — the profile form, a campaign move, a transfer — passes through here, so the
  // rule cannot be skipped by a route that forgot it.
  if (data.crdts === undefined) return saveWorkforceAgent(traineeCode, data);
  const db0 = await getDb();
  if (!db0) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  const { workforceAgents: wa0 } = await import("../drizzle/schema");
  const [who] = await db0.select({ id: wa0.id, traineeCode: wa0.traineeCode, fullName: wa0.fullName, alias: wa0.alias, agentStatus: wa0.agentStatus, crdts: wa0.crdts })
    .from(wa0).where(eq(wa0.traineeCode, traineeCode)).limit(1);
  const ownership = await import("./crdtsOwnership");
  if (who && who.traineeCode === traineeCode) await ownership.setAsideLeaversHolding(db0, data.crdts, who.id);
  await saveWorkforceAgent(traineeCode, data);
  if (!who || who.traineeCode !== traineeCode) return;
  const changes = await ownership.numberChanged(db0, who, who.crdts, data.crdts, numbers?.by ?? null);
  if (numbers) numbers.changes = changes;
}

async function saveWorkforceAgent(traineeCode: string, data: Parameters<typeof updateWorkforceAgent>[1]) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  const { workforceAgents } = await import("../drizzle/schema");
  if (data.teamId === undefined && data.campaignId === undefined && data.email === undefined) {
    await db.update(workforceAgents).set(data).where(eq(workforceAgents.traineeCode, traineeCode));
    return;
  }
  await db.transaction(async tx => {
    const [previous] = await tx.select({
      campaignId: workforceAgents.campaignId, teamId: workforceAgents.teamId,
      employeeType: workforceAgents.employeeType, promotedAt: workforceAgents.promotedAt,
    })
      .from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).for("update").limit(1);
    if (!previous) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
    // The displayed email may be coalesced from the candidate. Every supplied
    // email is a write, even when it appears unchanged; omitted email stays untouched.
    if (data.email !== undefined) await assertWorkforceEmailNotStaffLogin(tx, previous, data.email);
    if (data.teamId !== undefined || data.campaignId !== undefined) {
      let teamId = nextTeamId(previous, data);
      // Batch 41: a team covers the whole client, so changing campaign keeps the team. Only a move to ANOTHER
      // client's campaign drops a team that was not explicitly chosen in this save.
      if (data.teamId === undefined && teamId != null && !(await workforceTeamFitsCampaign(tx, teamId, data.campaignId ?? previous.campaignId))) teamId = null;
      await validateWorkforceTeam(tx, teamId, data.campaignId ?? previous.campaignId);
      await tx.update(workforceAgents).set({ ...data, teamId }).where(eq(workforceAgents.traineeCode, traineeCode));
    } else {
      await tx.update(workforceAgents).set(data).where(eq(workforceAgents.traineeCode, traineeCode));
    }
  });
}

// ─── Agent Separations ────────────────────────────────────────────
export async function createSeparationRecord(data: {
  agentCode: string;
  type: "resignation_request" | "on_spot" | "termination";
  reason?: string;
  lastWorkingDay?: string;
  requestedAt?: number;
  effectiveAt?: number;
  approvedBy?: string;
  approvedAt?: number;
}) {
  const db = await getDb();
  if (!db) return;
  const { agentSeparations } = await import("../drizzle/schema");
  await db.insert(agentSeparations).values(data);
}

export async function getSeparationsByAgent(agentCode: string) {
  const db = await getDb();
  if (!db) return [];
  const { agentSeparations } = await import("../drizzle/schema");
  return db.select().from(agentSeparations)
    .where(eq(agentSeparations.agentCode, agentCode))
    .orderBy(desc(agentSeparations.createdAt));
}

/**
 * Mark agent as resigned on-spot:
 * 1. Stores an applied separation record
 * 2. Sets workforce status resigned (row KEPT for history), deletes portal
 *    credentials, revokes sessions, labels the candidate resigned, archives CRDTS
 */
/** Batch 10 (HR-06): the exit checklist for THIS exit — created, or started over if the row left behind by an
 *  earlier (completed) exit is still there. A checklist already in progress is left as it is. */
async function freshExitChecklist(agentCode: string, exitType: "resignation" | "termination" | "contract_end", lastWorkingDay: string | null, now: number, exec?: DbExec) {
  const db = exec ?? await getDb();
  if (!db) return;
  const { exitProcess } = await import("../drizzle/schema");
  const [ep] = await db.select({ id: exitProcess.id, completedAt: exitProcess.completedAt }).from(exitProcess).where(eq(exitProcess.traineeCode, agentCode)).limit(1);
  if (!ep) {
    await db.insert(exitProcess).values({ traineeCode: agentCode, exitType, settlementDone: false, lastWorkingDay, updatedAt: now });
  } else if (ep.completedAt) {
    await db.update(exitProcess).set({ exitType, exitInterview: false, clearance: false, assetsReturned: false, lastWorkingDay, settlementDone: false, completedAt: null, updatedAt: now } as never)
      .where(eq(exitProcess.id, ep.id));
  }
}

/**
 * Batch 40 (audit of 18 Nov 2026, A12) — everything that happens when someone leaves, on ONE connection, so it is
 * all saved or none of it is. These used to be eight separate saves: a failure part-way left a person "terminated"
 * with a working portal login, or gone from the roster with no settlement row and their dialer number still live.
 *
 * Must be called inside a transaction that already holds the employee's row lock.
 */
async function applySeparationCascade(tx: DbExec, a: {
  agentCode: string; candidateId: number | null; status: "resigned" | "terminated"; now: number;
  /** "fresh": an immediate exit — start a new checklist. "due": a notice period ending — keep the one opened at approval. */
  checklist: { mode: "fresh"; exitType: "resignation" | "termination" } | { mode: "due"; exitType: "resignation" | "termination"; lastWorkingDay: string | null };
}): Promise<void> {
  const { workforceAgents, agentCredentials, exitProcess } = await import("../drizzle/schema");
  // Status + session revocation in one write: deleting credentials alone does not end a signed-in session.
  await tx.update(workforceAgents)
    .set({ agentStatus: a.status, salarySettled: false, isActive: false, sessionRevokedAt: a.now, updatedAt: new Date() })
    .where(eq(workforceAgents.traineeCode, a.agentCode));
  await tx.delete(agentCredentials).where(eq(agentCredentials.traineeCode, a.agentCode));
  // The candidate id is retired for good.
  if (a.candidateId) await tx.update(candidates).set({ status: a.status, updatedAt: new Date() }).where(eq(candidates.id, a.candidateId));
  if (a.checklist.mode === "fresh") {
    await freshExitChecklist(a.agentCode, a.checklist.exitType, null, a.now, tx);
  } else {
    const [existing] = await tx.select({ id: exitProcess.id }).from(exitProcess).where(eq(exitProcess.traineeCode, a.agentCode)).limit(1);
    if (!existing) {
      await tx.insert(exitProcess).values({ traineeCode: a.agentCode, exitType: a.checklist.exitType, settlementDone: false, lastWorkingDay: a.checklist.lastWorkingDay, updatedAt: a.now });
    } else {
      await tx.update(exitProcess).set({ exitType: a.checklist.exitType, lastWorkingDay: a.checklist.lastWorkingDay, updatedAt: a.now }).where(eq(exitProcess.traineeCode, a.agentCode));
    }
  }
  await archiveAgentCrdts(a.agentCode, tx);
}

/** The session cache lives in memory, outside the database — clear it only AFTER the exit has been committed. */
async function forgetAgentSession(agentCode: string): Promise<void> {
  try { (await import("./_core/agentAuth")).invalidateAgentSessionCache(agentCode); } catch { /* non-fatal */ }
}

/** An exit decided now (on the spot / termination): guard, record and cascade in one transaction. */
async function separateNow(agentCode: string, reason: string, adminName: string, kind: "on_spot" | "termination"): Promise<void> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });
  const { workforceAgents, agentSeparations } = await import("../drizzle/schema");
  const now = Date.now();
  const status = kind === "termination" ? "terminated" as const : "resigned" as const;
  await db.transaction(async (tx0) => {
    const tx = tx0 as unknown as DbExec;
    // Lock the employee: two people pressing the button, or the daily notice job, cannot both run the exit.
    const [agent] = await tx.select({ candidateId: workforceAgents.candidateId, agentStatus: workforceAgents.agentStatus })
      .from(workforceAgents).where(eq(workforceAgents.traineeCode, agentCode)).for("update").limit(1);
    if (!agent) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
    // Someone who already left is never separated again: it would re-open settlement, overwrite the candidate
    // label and stack a duplicate separation row.
    if (["resigned", "terminated", "blacklisted"].includes(agent.agentStatus ?? "")) {
      throw new TRPCError({ code: "BAD_REQUEST", message: kind === "termination"
        ? `Agent is already ${agent.agentStatus} — cannot terminate again.`
        : `Agent is already ${agent.agentStatus} — nothing to resign.` });
    }
    // Batch 10 (DATA-02): a scheduled (notice-period) exit must not fire later and overwrite this one.
    await tx.delete(agentSeparations).where(and(eq(agentSeparations.agentCode, agentCode), isNull(agentSeparations.appliedAt)));
    await tx.insert(agentSeparations).values({ agentCode, type: kind, reason, effectiveAt: now, approvedBy: adminName, approvedAt: now, appliedAt: now });
    await applySeparationCascade(tx, {
      agentCode, candidateId: agent.candidateId ?? null, status, now,
      checklist: { mode: "fresh", exitType: kind === "termination" ? "termination" : "resignation" },
    });
  });
  await forgetAgentSession(agentCode);
}

export async function markAgentResignedOnSpot(agentCode: string, reason: string, adminName: string) {
  await separateNow(agentCode, reason, adminName, "on_spot");
}

/**
 * Terminate agent: sets the status, stores the separation record, removes portal access, retires the candidate id,
 * opens the exit checklist and archives the dialer number — all in one transaction (Batch 40).
 */
export async function terminateAgent(agentCode: string, reason: string, adminName: string) {
  await separateNow(agentCode, reason, adminName, "termination");
}

/**
 * Approve resignation request:
 * 1. Sets agentStatus = 'resigned', isActive = false
 * 2. Stores separation record with lastWorkingDay
 */
export async function approveResignationRequest(agentCode: string, lastWorkingDay: string, reason: string, adminName: string, requestedAt: number, exec?: DbExec) {
  const db = exec ?? await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });
  const { workforceAgents, agentSeparations, agentCredentials, exitProcess } = await import("../drizzle/schema");
  const now = Date.now();
  // Guards: the agent must exist and not already be gone — "approving" a
  // terminated/resigned agent used to stack duplicate separation records.
  const agent = await db.select({ candidateId: workforceAgents.candidateId, agentStatus: workforceAgents.agentStatus })
    .from(workforceAgents).where(eq(workforceAgents.traineeCode, agentCode)).limit(1);
  if (!agent[0]) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
  if (["resigned", "terminated", "blacklisted"].includes(agent[0].agentStatus ?? "")) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `Agent is already ${agent[0].agentStatus} — nothing to approve.` });
  }
  // One pending separation per agent: replace any unapplied schedule.
  await db.delete(agentSeparations)
    .where(and(eq(agentSeparations.agentCode, agentCode), isNull(agentSeparations.appliedAt)));
  // effectiveAt = end of the last working day in CAIRO time (the server may run in any TZ).
  const { businessDayBounds } = await import("./_core/time");
  const lwdMs = /^\d{4}-\d{2}-\d{2}/.test(lastWorkingDay) ? businessDayBounds(lastWorkingDay.slice(0, 10)).end - 1 : now;
  const alreadyDue = lwdMs <= now;
  await db.insert(agentSeparations).values({
    agentCode, type: "resignation_request", reason, lastWorkingDay,
    requestedAt, effectiveAt: lwdMs, approvedBy: adminName, approvedAt: now,
    appliedAt: alreadyDue && !exec ? now : null, // transaction caller runs the due cascade after commit
  });
  if (alreadyDue && !exec) {
    // LWD passed → full cascade now (mirror of processDueSeparations).
    await db.update(workforceAgents).set({ agentStatus: "resigned", salarySettled: false, isActive: false, updatedAt: new Date() })
      .where(eq(workforceAgents.traineeCode, agentCode));
    await db.delete(agentCredentials).where(eq(agentCredentials.traineeCode, agentCode));
    try { await revokeAgentSessions(agentCode); } catch { /* non-fatal */ }
    await db.update(candidates).set({ status: "resigned", updatedAt: new Date() }).where(eq(candidates.id, agent[0].candidateId));
    await archiveAgentCrdts(agentCode);
  } else {
    // NOTICE PERIOD: the agent keeps working until the LWD — they stay fully
    // ACTIVE (schedule, headcount, portal) exactly like the Request-Center path
    // (scheduleResignation). Setting "inactive" here used to make them vanish
    // from the operation plan weeks before their last day while the other
    // approval path kept them on it. The pending agentSeparations row is the
    // single marker of the notice; processDueSeparations runs the cascade on the day.
    // Batch 10 (DATA-03): their status is left exactly as it is — approving a notice must not re-activate a
    // frozen or inactive agent. (An active agent simply stays active until the last working day.)
  }
  // Exit checklist row so the agent appears in the Settle & Exit flow either way.
  const epExist3 = await db.select({ id: exitProcess.id, completedAt: exitProcess.completedAt }).from(exitProcess).where(eq(exitProcess.traineeCode, agentCode)).limit(1);
  if (!epExist3[0]) {
    await db.insert(exitProcess).values({ traineeCode: agentCode, exitType: "resignation", lastWorkingDay, settlementDone: false, updatedAt: now });
  } else if (epExist3[0].completedAt) {
    // Batch 10 (HR-06): a checklist completed for an EARLIER exit starts over for this one.
    await db.update(exitProcess).set({ exitType: "resignation", exitInterview: false, clearance: false, assetsReturned: false, lastWorkingDay, settlementDone: false, completedAt: null, updatedAt: now } as never)
      .where(eq(exitProcess.traineeCode, agentCode));
  } else {
    // Update lastWorkingDay if admin set one
    await db.update(exitProcess).set({ lastWorkingDay, updatedAt: now }).where(eq(exitProcess.traineeCode, agentCode));
  }
  if (exec) return { alreadyDue };
}

// ─── Agent Payment Methods ────────────────────────────────────────────────────

export async function getPaymentMethodsByCode(traineeCode: string) {
  const db = await getDb();
  if (!db) return [];
  const { agentPaymentMethods } = await import("../drizzle/schema");
  return db.select().from(agentPaymentMethods)
    .where(eq(agentPaymentMethods.traineeCode, traineeCode))
    .orderBy(desc(agentPaymentMethods.isPreferred), agentPaymentMethods.createdAt);
}

export async function listAllPaymentMethods() {
  const db = await getDb();
  if (!db) return [];
  const { agentPaymentMethods } = await import("../drizzle/schema");
  return db.select().from(agentPaymentMethods).orderBy(agentPaymentMethods.traineeCode);
}

export async function upsertPaymentMethod(data: {
  id?: number; traineeCode: string; type: "wallet" | "bank";
  walletProvider?: "vodafone_cash" | "orange_cash"; walletPhone?: string; walletName?: string;
  bankName?: string; bankAccountOrPhone?: string; bankFullName?: string; isPreferred?: boolean;
}) {
  const db = await getDb();
  if (!db) return;
  const { agentPaymentMethods } = await import("../drizzle/schema");
  // Batch 69 (CTO re-audit 14 Dec 2026, finding 06): a method is a wallet OR a bank account. The columns of the other
  // kind are written as NULL — leaving them out of the statement kept the old number in the row after a switch.
  const other = data.type === "wallet"
    ? { bankName: null, bankAccountOrPhone: null, bankFullName: null }
    : { walletProvider: null, walletPhone: null, walletName: null };
  // Batch 74 (engineering audit, 16 Dec 2026): the write and the "exactly one preferred" check are ONE transaction
  // on the person's locked rows. A crash between the two can no longer leave two preferred methods or none; a lock
  // clash with another save for the same person rolls the whole thing back and it is run again.
  await retryOnLockClash(() => db.transaction(async (tx) => {
    await tx.select({ id: agentPaymentMethods.id }).from(agentPaymentMethods).where(eq(agentPaymentMethods.traineeCode, data.traineeCode)).for("update");
    let rowId: number | undefined = data.id;
    if (data.id) {
      const { id, ...rest } = data;
      // Owner check: the row must already belong to this traineeCode (prevents overwriting another agent's bank details).
      const r = await tx.update(agentPaymentMethods).set({ ...rest, ...other })
        .where(and(eq(agentPaymentMethods.id, id), eq(agentPaymentMethods.traineeCode, data.traineeCode)));
      const affected = (r as unknown as [{ affectedRows?: number }])[0]?.affectedRows;
      if (affected === 0) throw new TRPCError({ code: "FORBIDDEN", message: "Payment method not found for this agent" });
    } else {
      const r = await tx.insert(agentPaymentMethods).values({ ...data, ...other });
      const newId = (r as unknown as [{ insertId?: number }])[0]?.insertId;
      rowId = typeof newId === "number" && newId > 0 ? newId : undefined;
    }
    await keepOnePreferredPaymentMethod(data.traineeCode, data.isPreferred === true ? rowId : undefined, tx as unknown as DbExec);
  }));
}

/**
 * After any change to a person's payment methods: exactly ONE is preferred (none only when they have no method).
 * `prefer` wins when it is one of theirs; otherwise the method already preferred stays (the oldest, if several);
 * otherwise their oldest method. The person's rows are locked, so two changes at once are settled one after the other.
 */
export async function keepOnePreferredPaymentMethod(traineeCode: string, prefer?: number, exec?: DbExec) {
  const db = await getDb();
  if (!db) return;
  const { agentPaymentMethods } = await import("../drizzle/schema");
  const inside = async (tx: Pick<DbExec, "select" | "update">) => {
    const mine = (await tx.select({ id: agentPaymentMethods.id, traineeCode: agentPaymentMethods.traineeCode, isPreferred: agentPaymentMethods.isPreferred }).from(agentPaymentMethods)
      .where(eq(agentPaymentMethods.traineeCode, traineeCode)).for("update")).filter(m => m.traineeCode === traineeCode);
    if (mine.length === 0) return;
    const ids = mine.map(m => m.id).sort((a, b) => a - b);
    const preferred = mine.filter(m => !!m.isPreferred).map(m => m.id).sort((a, b) => a - b);
    const keep = prefer !== undefined && ids.includes(prefer) ? prefer : (preferred[0] ?? ids[0]!);
    if (mine.every(m => !!m.isPreferred === (m.id === keep))) return; // already exactly one, and the right one
    await tx.update(agentPaymentMethods).set({ isPreferred: sql`${agentPaymentMethods.id} = ${keep}` as unknown as boolean })
      .where(eq(agentPaymentMethods.traineeCode, traineeCode));
  };
  if (exec) return inside(exec); // already inside the caller's transaction, on rows the caller locked
  const settle = () => db.transaction(async (tx) => inside(tx as unknown as DbExec));
  // Found by the real-database test: several saves for one person at the same moment make the database cancel one
  // of these as a deadlock — after that save's own row was already stored. The check is safe to repeat, so it is
  // repeated; the save is not reported as failed for a tidy-up the next attempt completes.
  await retryOnLockClash(settle);
}
const PREFERRED_RETRIES = 6;
/** Runs a self-contained transaction again when the database cancelled it for a lock clash (nothing was saved by it). */
async function retryOnLockClash<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await run(); }
    catch (error) {
      if (attempt >= PREFERRED_RETRIES || !isLockClash(error)) throw error;
      await new Promise(resolve => setTimeout(resolve, 15 * attempt + Math.floor(Math.random() * 25)));
    }
  }
}
/** MySQL / TiDB: deadlock (1213), lock wait timeout (1205), TiDB write conflict (9007) — all mean "try again". */
function isLockClash(error: unknown): boolean {
  for (let e = error as { errno?: number; code?: string; cause?: unknown } | undefined, depth = 0; e && depth < 4; e = e.cause as typeof e, depth++) {
    if (e.errno === 1213 || e.errno === 1205 || e.errno === 9007 || e.code === "ER_LOCK_DEADLOCK" || e.code === "ER_LOCK_WAIT_TIMEOUT") return true;
  }
  return false;
}

export async function setPaymentMethodPreferred(id: number, traineeCode: string) {
  const db = await getDb();
  if (!db) return;
  const { agentPaymentMethods } = await import("../drizzle/schema");
  // Batch 69 (CTO re-audit 14 Dec 2026, finding 05): this used to clear every "preferred" and then set one, as two
  // separate writes — an interruption left NONE, two people at once could leave TWO. Now the person's methods are
  // locked, the chosen one is checked to be theirs, and ONE statement sets every row to "is this the chosen one?".
  // Batch 72: a lock clash with another save for the same person is retried (the cancelled attempt saved nothing).
  await retryOnLockClash(() => db.transaction(async (tx) => {
    const mine = await tx.select({ id: agentPaymentMethods.id, traineeCode: agentPaymentMethods.traineeCode }).from(agentPaymentMethods)
      .where(eq(agentPaymentMethods.traineeCode, traineeCode)).for("update");
    if (!mine.some(m => m.id === id && m.traineeCode === traineeCode)) throw new TRPCError({ code: "NOT_FOUND", message: "Payment method not found for this person — nothing was changed." });
    await tx.update(agentPaymentMethods).set({ isPreferred: sql`${agentPaymentMethods.id} = ${id}` as unknown as boolean })
      .where(eq(agentPaymentMethods.traineeCode, traineeCode));
  }));
}

export async function addPaymentMethodComment(id: number, comment: string) {
  const db = await getDb();
  if (!db) return;
  const { agentPaymentMethods } = await import("../drizzle/schema");
  await db.update(agentPaymentMethods).set({ adminComment: comment }).where(eq(agentPaymentMethods.id, id));
}

/** "Vodafone Cash ending 4321" / "CIB account ending 4000" — enough to recognise a method, never the full number. */
export function maskedPaymentMethod(m: { type?: string | null; walletProvider?: string | null; walletPhone?: string | null; bankName?: string | null; bankAccountOrPhone?: string | null }): string {
  const tail = (v: string | null | undefined) => { const d = String(v ?? "").replace(/\s/g, ""); return d.length > 4 ? d.slice(-4) : d ? "…" : ""; };
  if (m.type === "bank") return `${m.bankName || "bank"} account ending ${tail(m.bankAccountOrPhone) || "?"}`;
  const provider = m.walletProvider === "vodafone_cash" ? "Vodafone Cash" : m.walletProvider === "orange_cash" ? "Orange Cash" : "wallet";
  return `${provider} ending ${tail(m.walletPhone) || "?"}`;
}
/**
 * Batch 75 (R9): returns what the delete actually left behind — read inside the same transaction — so the screen
 * can say where the salary will go now instead of "choose another" while the Hub has already chosen.
 */
export type PaymentDeleteResult = { wasPreferred: boolean; left: number; nowPreferred: string | null; switched: boolean };
export async function deletePaymentMethod(id: number): Promise<PaymentDeleteResult> {
  const none: PaymentDeleteResult = { wasPreferred: false, left: 0, nowPreferred: null, switched: false };
  const db = await getDb();
  if (!db) return none;
  const { agentPaymentMethods } = await import("../drizzle/schema");
  const [row] = await db.select({ id: agentPaymentMethods.id, traineeCode: agentPaymentMethods.traineeCode }).from(agentPaymentMethods).where(eq(agentPaymentMethods.id, id)).limit(1);
  if (!row || row.id !== id || !row.traineeCode) { await db.delete(agentPaymentMethods).where(eq(agentPaymentMethods.id, id)); return none; }
  // Batch 72 / 74: deleting the preferred method must not leave the person with methods but none preferred — the
  // delete and the check are one transaction on the person's locked rows.
  const code = row.traineeCode;
  return retryOnLockClash(() => db.transaction(async (tx) => {
    const before = (await tx.select().from(agentPaymentMethods).where(eq(agentPaymentMethods.traineeCode, code)).for("update")).filter(m => m.traineeCode === code);
    const wasPreferred = !!before.find(m => m.id === id)?.isPreferred;
    await tx.delete(agentPaymentMethods).where(eq(agentPaymentMethods.id, id));
    await keepOnePreferredPaymentMethod(code, undefined, tx as unknown as DbExec);
    const after = (await tx.select().from(agentPaymentMethods).where(eq(agentPaymentMethods.traineeCode, code))).filter(m => m.traineeCode === code);
    const now = after.find(m => !!m.isPreferred);
    return { wasPreferred, left: after.length, nowPreferred: now ? maskedPaymentMethod(now) : null, switched: wasPreferred && !!now };
  }));
}

// ─── Agent Documents ──────────────────────────────────────────────────────────

export async function getDocumentsByCode(traineeCode: string) {
  const db = await getDb();
  if (!db) return [];
  const { agentDocuments } = await import("../drizzle/schema");
  return db.select().from(agentDocuments)
    .where(eq(agentDocuments.traineeCode, traineeCode))
    .orderBy(agentDocuments.docType);
}

export async function listAllDocuments() {
  const db = await getDb();
  if (!db) return [];
  const { agentDocuments } = await import("../drizzle/schema");
  return db.select().from(agentDocuments).orderBy(agentDocuments.traineeCode, agentDocuments.docType);
}

export async function upsertAgentDocument(data: {
  id?: number; traineeCode: string; docType: string; fileUrl: string; fileName?: string;
}) {
  const db = await getDb();
  if (!db) return;
  const { agentDocuments } = await import("../drizzle/schema");
  if (data.id) {
    // Owner check: an agent may only replace their OWN document.
    const r = await db.update(agentDocuments).set({ fileUrl: data.fileUrl, fileName: data.fileName ?? null, status: "pending", adminComment: null })
      .where(and(eq(agentDocuments.id, data.id), eq(agentDocuments.traineeCode, data.traineeCode)));
    const affected = (r as unknown as [{ affectedRows?: number }])[0]?.affectedRows;
    if (affected === 0) throw new TRPCError({ code: "FORBIDDEN", message: "Document not found for this agent" });
  } else {
    await db.insert(agentDocuments).values({ ...data, status: "pending" });
  }
}

export async function reviewAgentDocument(id: number, status: "approved" | "rejected", adminComment?: string) {
  const db = await getDb();
  if (!db) return;
  const { agentDocuments } = await import("../drizzle/schema");
  await db.update(agentDocuments).set({ status, adminComment: adminComment ?? null }).where(eq(agentDocuments.id, id));
}

// ─── Schedule Change Requests ─────────────────────────────────────────────────

export async function createScheduleChangeRequest(data: {
  requesterCode: string; targetCode: string;
  requesterNewOff1?: number; requesterNewOff2?: number;
  targetNewOff1?: number; targetNewOff2?: number; message?: string;
  swapWeekOf?: string; // YYYY-MM-DD of Monday of the swap week
}) {
  const db = await getDb();
  if (!db) return;
  const { scheduleChangeRequests } = await import("../drizzle/schema");
  // Default swapWeekOf to next Monday — computed from the CAIRO business date,
  // not server-local time (around midnight Cairo the two disagree and the swap
  // could pin to the wrong week, letting the hourly revert job undo it early).
  const swapWeekOf = data.swapWeekOf ?? (() => {
    const todayKey = _businessDateKey();
    const d = new Date(`${todayKey}T00:00:00Z`); // pure calendar math on the Cairo date
    const day = d.getUTCDay();
    const daysToMonday = day === 0 ? 1 : (8 - day) % 7 || 7;
    d.setUTCDate(d.getUTCDate() + daysToMonday);
    return d.toISOString().slice(0, 10);
  })();
  await db.insert(scheduleChangeRequests).values({ ...data, swapWeekOf, status: "pending_peer" });
}

export async function listScheduleChangeRequestsByCode(traineeCode: string) {
  const db = await getDb();
  if (!db) return [];
  const { scheduleChangeRequests } = await import("../drizzle/schema");
  return db.select().from(scheduleChangeRequests)
    .where(sql`${scheduleChangeRequests.requesterCode} = ${traineeCode} OR ${scheduleChangeRequests.targetCode} = ${traineeCode}`)
    .orderBy(desc(scheduleChangeRequests.createdAt));
}

export async function listAllScheduleChangeRequests() {
  const db = await getDb();
  if (!db) return [];
  const { scheduleChangeRequests, workforceAgents } = await import("../drizzle/schema");
  const reqs = await db.select().from(scheduleChangeRequests).orderBy(desc(scheduleChangeRequests.createdAt));
  if (!reqs.length) return reqs;
  // Attach requester/target name, alias and CRDTS (matched by code = traineeCode)
  const agents = await db.select({
    traineeCode: workforceAgents.traineeCode,
    fullName: workforceAgents.fullName,
    alias: workforceAgents.alias,
    crdts: workforceAgents.crdts,
  }).from(workforceAgents);
  const byCode: Record<string, { fullName: string | null; alias: string | null; crdts: string | null }> = {};
  for (const a of agents) { if (a.traineeCode) byCode[a.traineeCode] = { fullName: a.fullName, alias: a.alias, crdts: a.crdts }; }
  return reqs.map((r) => ({
    ...r,
    requesterName: byCode[r.requesterCode]?.fullName ?? null,
    requesterAlias: byCode[r.requesterCode]?.alias ?? null,
    requesterCrdts: byCode[r.requesterCode]?.crdts ?? null,
    targetName: byCode[r.targetCode]?.fullName ?? null,
    targetAlias: byCode[r.targetCode]?.alias ?? null,
    targetCrdts: byCode[r.targetCode]?.crdts ?? null,
  }));
}

export async function updateScheduleChangeRequest(id: number, data: Partial<{
  status: "pending_peer" | "pending_manager" | "approved" | "rejected";
  peerApprovedAt: number; managerApprovedAt: number; managerComment: string;
}>) {
  const db = await getDb();
  if (!db) return;
  const { scheduleChangeRequests } = await import("../drizzle/schema");
  await db.update(scheduleChangeRequests).set(data).where(eq(scheduleChangeRequests.id, id));
}

// ─── Overtime Availability — REMOVED (Overtime Alert feature retired; overtime_availability table kept for history) ─
// Logic: total active agents - agents with approved leave/sick_note/day_off on that date.

/**
 * Batch 10 (OPS-08): 30-day staffing forecast for a campaign.
 *  - leave comes from APPROVED leave requests only (a cancelled or rejected leave no longer removes anyone);
 *  - a leave day that falls on the agent's off day doesn't reduce capacity twice;
 *  - one-week swaps (passed in as `isOff`) and a weekdays-only campaign are honoured, like the Operation Plan;
 *  - dates are Cairo calendar days.
 */
export async function getHeadcountForecast(campaignId: number, days = 30,
  isOff?: (agent: { traineeCode: string; offDay1: number | null; offDay2: number | null }, date: string, dow: number) => boolean,
  /** Batch 32: narrow the forecast to one team of this campaign.
   *  Batch 46: "none" = the default team (Tanis) — only agents who are in NO team. */
  teamId?: number | "none" | null) {
  const db = await getDb();
  if (!db) return [];
  const { workforceAgents, leaveRequests, campaigns } = await import("../drizzle/schema");
  const agents = await db.select({
    traineeCode: workforceAgents.traineeCode,
    offDay1: workforceAgents.offDay1,
    offDay2: workforceAgents.offDay2,
  }).from(workforceAgents)
    .where(and(eq(workforceAgents.campaignId, campaignId), eq(workforceAgents.isActive, true),
      eq(workforceAgents.agentStatus, "active"), // frozen/on-notice-inactive agents are not available capacity
      or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false)),
      ...(teamId === "none" ? [isNull(workforceAgents.teamId)] : teamId != null ? [eq(workforceAgents.teamId, teamId)] : [])));
  const [camp] = await db.select({ workDays: campaigns.workDays }).from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
  const weekdaysOnly = camp?.workDays === "weekdays";
  const { businessDateKey } = await import("./_core/time");
  const { leaveDatesOf } = await import("./leaveDates");
  const startKey = businessDateKey();
  const dateKeys = Array.from({ length: days }, (_, i) => { const d = new Date(`${startKey}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + i); return d.toISOString().slice(0, 10); });
  const lastKey = dateKeys[dateKeys.length - 1] ?? startKey;
  const codes = agents.map(a => a.traineeCode);
  const leaves = codes.length ? await db.select().from(leaveRequests).where(and(
    eq(leaveRequests.status, "approved"), inArray(leaveRequests.traineeCode, codes),
    lte(leaveRequests.startDate, lastKey), gte(leaveRequests.endDate, startKey),
  )) : [];
  const leaveDays = new Map<string, Set<string>>(); // date → agents on approved leave
  for (const l of leaves) for (const d of leaveDatesOf(l)) {
    if (!leaveDays.has(d)) leaveDays.set(d, new Set());
    leaveDays.get(d)!.add(l.traineeCode);
  }
  const off = isOff ?? ((a: { offDay1: number | null; offDay2: number | null }, _d: string, dow: number) => a.offDay1 === dow || a.offDay2 === dow);
  return dateKeys.map(dateStr => {
    const dow = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
    const campaignOff = weekdaysOnly && (dow === 0 || dow === 6);
    const working = campaignOff ? [] : agents.filter(a => !off(a, dateStr, dow));
    const onLeave = leaveDays.get(dateStr);
    const approvedLeaves = onLeave ? working.filter(a => onLeave.has(a.traineeCode)).length : 0;
    return { date: dateStr, dayOfWeek: dow, scheduled: working.length, approvedLeaves, projected: Math.max(0, working.length - approvedLeaves) };
  });
}


// ─── Agent Comments ───────────────────────────────────────────────────────────
export async function getCommentsByCode(traineeCode: string) {
  const db = await getDb();
  if (!db) return [];
  const { agentComments } = await import("../drizzle/schema");
  return db.select().from(agentComments)
    .where(eq(agentComments.traineeCode, traineeCode))
    .orderBy(desc(agentComments.createdAt));
}

export async function addAgentComment(data: {
  traineeCode: string;
  adminName: string;
  content: string;
  tag: "note" | "warning" | "resolved";
}) {
  const db = await getDb();
  if (!db) return null;
  const { agentComments } = await import("../drizzle/schema");
  const [result] = await db.insert(agentComments).values(data);
  return result;
}

export async function deleteAgentComment(id: number) {
  const db = await getDb();
  if (!db) return;
  const { agentComments } = await import("../drizzle/schema");
  await db.delete(agentComments).where(eq(agentComments.id, id));
}

// ─── Payroll (Excel Upload) ───────────────────────────────────────────────────
export async function upsertPayrollFromExcel(rows: Array<{
  agentCode: string;
  agentName: string;
  baseSalary: number | null;
  workingHours: number | null;
  overtimeHours: number | null;
  commission: number | null;
  deductions: number | null;
  netPay: number | null;
  month: string; // YYYY-MM
  uploadedBy: string;
}>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { payrollRecords, workforceAgents } = await import("../drizzle/schema");
  const uploadedAt = Date.now();
  const results: Array<{ agentCode: string; status: "ok" | "not_found" }> = [];

  // Batch-fetch all candidateIds AND aliases in one query (avoid N+1)
  const codes = Array.from(new Set(rows.map(r => r.agentCode)));
  const agentRows = await db.select({ traineeCode: workforceAgents.traineeCode, candidateId: workforceAgents.candidateId, alias: workforceAgents.alias, fullName: workforceAgents.fullName })
    .from(workforceAgents).where(inArray(workforceAgents.traineeCode, codes));
  const candidateIdMap = new Map(agentRows.map(a => [a.traineeCode, a.candidateId ?? 0]));
  const aliasByCrdts = new Map(agentRows.map(a => [a.traineeCode, a.alias || a.fullName || a.traineeCode]));

  // Wrap all inserts/updates in a transaction — if any row fails, nothing is committed
  await db.transaction(async (tx) => {
    for (const row of rows) {
      const candidateId = candidateIdMap.get(row.agentCode) ?? 0;
      const values = {
        agentCode: row.agentCode,
        month: row.month,
        candidateId,
        // If agentName not provided (CRDTS-only push), look up alias from workforce
        alias: row.agentName || aliasByCrdts.get(row.agentCode) || row.agentCode,
        baseSalary: row.baseSalary != null ? String(row.baseSalary) : null,
        workingHours: row.workingHours != null ? String(row.workingHours) : null,
        overtimeHours: row.overtimeHours != null ? String(row.overtimeHours) : null,
        commission: row.commission != null ? String(row.commission) : "0",
        deductions: row.deductions != null ? String(row.deductions) : "0",
        netPay: row.netPay != null ? String(row.netPay) : null,
        uploadedBy: row.uploadedBy,
        uploadedAt,
      };
      // upsert: update if exists, insert if not — prevents duplicates
      await tx.insert(payrollRecords).values({ ...values })
        .onDuplicateKeyUpdate({ set: { ...values, uploadedAt } });
      results.push({ agentCode: row.agentCode, status: "ok" });
    }
  });
  return results;
}

export async function getPayrollMonths(): Promise<string[]> {
  const db = await getDb();
  if (!db) return [];
  const { payrollRecords } = await import("../drizzle/schema");
  const rows = await db.selectDistinct({ month: payrollRecords.month })
    .from(payrollRecords)
    .where(sql`agentCode IS NOT NULL`)
    .orderBy(desc(payrollRecords.month));
  return rows.map(r => r.month);
}

export async function getPayrollByMonth(month: string) {
  const db = await getDb();
  if (!db) return [];
  const { payrollRecords } = await import("../drizzle/schema");
  return db.select().from(payrollRecords)
    .where(and(eq(payrollRecords.month, month), sql`agentCode IS NOT NULL`))
    .orderBy(payrollRecords.agentCode);
}

export async function getPayrollByAgentCode(agentCode: string) {
  const db = await getDb();
  if (!db) return [];
  const { payrollRecords } = await import("../drizzle/schema");
  return db.select().from(payrollRecords)
    .where(and(eq(payrollRecords.agentCode, agentCode), sql`agentCode IS NOT NULL`))
    .orderBy(desc(payrollRecords.month));
}

export async function getPayrollMonthsByAgentCode(agentCode: string): Promise<string[]> {
  const db = await getDb();
  if (!db) return [];
  const { payrollRecords } = await import("../drizzle/schema");
  const rows = await db.selectDistinct({ month: payrollRecords.month })
    .from(payrollRecords)
    .where(and(eq(payrollRecords.agentCode, agentCode), sql`agentCode IS NOT NULL`))
    .orderBy(desc(payrollRecords.month));
  return rows.map(r => r.month);
}

// ─── Break Schedules ──────────────────────────────────────────────────────────
/**
 * Replace all break slots for a given agent+date.
 * Deletes existing entries for that date, then inserts the new set.
 */
export async function replaceBreaksForDate(
  agentCode: string,
  date: string,
  slots: Array<{ breakStart: string; breakEnd: string }>
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { breakSchedules } = await import("../drizzle/schema");
  await db.delete(breakSchedules)
    .where(and(eq(breakSchedules.agentCode, agentCode), eq(breakSchedules.date, date)));
  if (slots.length > 0) {
    await db.insert(breakSchedules).values(
      slots.map((s, i) => ({ agentCode, date, breakIndex: i, breakStart: s.breakStart, breakEnd: s.breakEnd }))
    );
  }
}

/**
 * Bulk replace breaks for multiple agent+date combinations.
 */
export async function bulkReplaceBreaks(entries: Array<{
  agentCode: string;
  date: string;
  slots: Array<{ breakStart: string; breakEnd: string }>;
}>) {
  for (const entry of entries) {
    await replaceBreaksForDate(entry.agentCode, entry.date, entry.slots);
  }
  return { count: entries.length };
}

export async function getBreakSchedulesByAgent(agentCode: string, startDate: string, endDate: string) {
  const db = await getDb();
  if (!db) return [];
  const { breakSchedules } = await import("../drizzle/schema");
  return db.select().from(breakSchedules)
    .where(and(
      eq(breakSchedules.agentCode, agentCode),
      sql`date >= ${startDate}`,
      sql`date <= ${endDate}`
    ))
    .orderBy(breakSchedules.date);
}

export async function getBreakSchedulesByDateRange(startDate: string, endDate: string) {
  const db = await getDb();
  if (!db) return [];
  const { breakSchedules } = await import("../drizzle/schema");
  return db.select().from(breakSchedules)
    .where(and(sql`date >= ${startDate}`, sql`date <= ${endDate}`))
    .orderBy(breakSchedules.agentCode, breakSchedules.date);
}

export async function deleteBreakSchedule(agentCode: string, date: string) {
  const db = await getDb();
  if (!db) return;
  const { breakSchedules } = await import("../drizzle/schema");
  await db.delete(breakSchedules)
    .where(and(eq(breakSchedules.agentCode, agentCode), eq(breakSchedules.date, date)));
}

export async function getAgentRequestById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(agentRequests).where(eq(agentRequests.id, id)).limit(1);
  return rows[0] ?? null;
}

// ─── Payroll v2 Helpers (Python-output, CRDTS-matched) ────────────────────────
type PayrollV2Input = {
  crdts: string; alias?: string; agentCode?: string; month: string;
  baseSalary?: number; workingHours?: number;
  ot1x5Hours?: number; ot1x5Pay?: number;
  ot2xHours?: number; ot2xPay?: number;
  ot3xHours?: number; ot3xPay?: number;
  coachingBonus?: number;
  commissionEgp?: number; qualityDeductions?: number; attendanceDeductions?: number;
  totalDeductions?: number; netPay?: number;
  qualityDetail?: string; attendanceDetail?: string;
  uploadedBy?: string; uploadedAt?: number;
};

export type DbExec = Awaited<ReturnType<typeof getDb>> extends infer D ? NonNullable<D> : never;

/**
 * Upsert ONE payroll row. Matches an existing row by (crdts, month) OR by
 * (agentCode, month) — the unique index is on agentCode+month, so a CRDTS
 * change mid-month must update the same row instead of colliding on insert.
 * Pass `exec` to run inside a transaction.
 */
async function upsertPayrollRecordV2With(exec: DbExec, data: PayrollV2Input, opts?: { skipManagement?: ManagementPayrollIdentity }) {
  const { payrollRecords } = await import("../drizzle/schema");
  // Leaver-safe keying: a bare CRDTS whose history was archived resolves to its label.
  data = { ...data, crdts: await resolveCrdtsForWrite(data.crdts, data.agentCode, exec) };
  // Batch 6 item 13: decide the OWNER first, then only ever update that owner's row (or an unowned legacy
  // row). A reused CRDTS must never overwrite — or be skipped because of — a leaver's row for the month.
  const workforceAgentId = await resolveWorkforceAgentIdForWrite(data.crdts, data.agentCode, exec, data.month);
  const mineOrUnowned = workforceAgentId != null
    ? or(eq(payrollRecords.workforceAgentId, workforceAgentId), isNull(payrollRecords.workforceAgentId))
    : isNull(payrollRecords.workforceAgentId);
  const byOwner = workforceAgentId != null
    ? await exec.select({ id: payrollRecords.id }).from(payrollRecords)
        .where(and(eq(payrollRecords.workforceAgentId, workforceAgentId), eq(payrollRecords.month, data.month))).limit(1)
    : [];
  const byCrdts = !byOwner.length ? await exec.select({ id: payrollRecords.id }).from(payrollRecords)
    .where(and(eq(payrollRecords.crdts, data.crdts), eq(payrollRecords.month, data.month), mineOrUnowned)).limit(1) : [];
  const byCode = !byOwner.length && !byCrdts.length && data.agentCode
    ? await exec.select({ id: payrollRecords.id }).from(payrollRecords)
        .where(and(eq(payrollRecords.agentCode, data.agentCode), eq(payrollRecords.month, data.month), mineOrUnowned)).limit(1)
    : [];
  const existingId = byOwner[0]?.id ?? byCrdts[0]?.id ?? byCode[0]?.id ?? null;
  // Batch 31: the uploader may not handle management pay. Checked HERE — after the dialer number was resolved to
  // its archived label and its owner, and against the row that would actually be written — so a bare number that
  // only turns out to be a (former) manager's after resolution is caught as well.
  if (opts?.skipManagement) {
    const m = opts.skipManagement;
    let mgmt = isManagementPayrollRow({ workforceAgentId, agentCode: data.agentCode ?? null, crdts: data.crdts }, m);
    if (!mgmt && existingId != null) {
      const [target] = await exec.select({ workforceAgentId: payrollRecords.workforceAgentId, agentCode: payrollRecords.agentCode, crdts: payrollRecords.crdts })
        .from(payrollRecords).where(eq(payrollRecords.id, existingId)).limit(1);
      mgmt = !!target && isManagementPayrollRow(target, m);
    }
    if (mgmt) return { id: existingId, created: false, skippedManagement: true };
  }
  // Every amount column is DECIMAL(…,2). Round here, once, so what is checked below is exactly what is stored.
  const toStr = (v?: number) => v != null ? (Math.round(v * 100) / 100).toFixed(2) : null;
  const vals = {
    workforceAgentId,
    crdts: data.crdts,
    alias: data.alias,
    agentCode: data.agentCode,
    month: data.month,
    baseSalary: toStr(data.baseSalary),
    workingHours: toStr(data.workingHours),
    ot1x5Hours: toStr(data.ot1x5Hours),
    ot1x5Pay: toStr(data.ot1x5Pay),
    ot2xHours: toStr(data.ot2xHours),
    ot2xPay: toStr(data.ot2xPay),
    ot3xHours: toStr(data.ot3xHours),
    ot3xPay: toStr(data.ot3xPay),
    coachingBonus: toStr(data.coachingBonus),
    commissionEgp: toStr(data.commissionEgp),
    qualityDeductions: toStr(data.qualityDeductions),
    attendanceDeductions: toStr(data.attendanceDeductions),
    totalDeductions: toStr(data.totalDeductions),
    netPay: toStr(data.netPay),
    qualityDetail: data.qualityDetail,
    attendanceDetail: data.attendanceDetail,
    uploadedBy: data.uploadedBy,
    uploadedAt: data.uploadedAt,
  };
  if (existingId != null) {
    // Commission is entered manually in the Salary tab — a payroll re-upload must never wipe it.
    // An ABSENT commission column keeps the stored value; an explicit number (including 0) is a correction and wins.
    // Row lock: a payment landing at the same moment must be seen before the amounts are replaced.
    const [existingFull] = await exec.select({ commissionEgp: payrollRecords.commissionEgp, coachingBonus: payrollRecords.coachingBonus, paymentStatus: payrollRecords.paymentStatus, workforceAgentId: payrollRecords.workforceAgentId, amountPaid: payrollRecords.amountPaid })
      .from(payrollRecords).where(eq(payrollRecords.id, existingId)).for("update").limit(1);
    // A row already marked PAID is settled history — a re-upload must not rewrite
    // what the agent was paid against. Unmark it first if a correction is really needed.
    if (existingFull?.paymentStatus === "paid") {
      return { id: existingId, created: false, skippedPaid: true };
    }
    const commissionEgp = data.commissionEgp == null ? (existingFull?.commissionEgp ?? null) : toStr(data.commissionEgp);
    const coachingBonus = data.coachingBonus == null ? (existingFull?.coachingBonus ?? null) : toStr(data.coachingBonus);
    // F09: the incoming row was validated WITHOUT the preserved coaching bonus, so its NET PAY
    // excludes it. Fold the preserved bonus into net so stored components and net agree.
    let netPay = vals.netPay;
    const preservedBonus = data.coachingBonus == null ? Number(existingFull?.coachingBonus ?? 0) || 0 : 0;
    if (preservedBonus && data.netPay != null) netPay = (Math.round((data.netPay + preservedBonus) * 100) / 100).toFixed(2);
    // Batch 31: money that has left is never edited underneath. A PART-paid row may be re-uploaded, but not
    // to a total below what was already paid — same floor as the edit dialog. Such a row is left unchanged
    // and reported, like an already-paid row.
    const paidSoFar = Number(existingFull?.amountPaid ?? 0) || 0;
    if (paidSoFar > 0) {
      const full = await getPayrollRecordWithAdjustments(existingId, exec);
      const { finalPay: owedTotal } = await import("@shared/pay");
      const newOwed = owedTotal({ ...vals, netPay, commissionEgp, coachingBonus }, full?.adjustments ?? []);
      if (Math.round(newOwed * 100) < Math.round(paidSoFar * 100)) {
        return { id: existingId, created: false, skippedPartPaid: true };
      }
    }
    await exec.update(payrollRecords)
      .set({ ...vals, workforceAgentId: existingFull?.workforceAgentId ?? vals.workforceAgentId, netPay, commissionEgp, coachingBonus, recordUpdatedAt: sql`GREATEST(COALESCE(${payrollRecords.recordUpdatedAt}, 0) + 1, ${Date.now()})` } as never)
      .where(eq(payrollRecords.id, existingId));
    // A partially-paid row whose owed total changed must get its status re-derived.
    await recomputePaymentStatus(existingId, exec);
    return { id: existingId, created: false };
  }
  const [ins] = await exec.insert(payrollRecords).values({ ...vals, candidateId: null }).$returningId();
  return { id: ins?.id ?? null, created: true };
}

export async function upsertPayrollRecordV2(data: PayrollV2Input) {
  const db = await getDb();
  if (!db) return;
  return upsertPayrollRecordV2With(db, data);
}

/** All-or-nothing upload of a month's rows in ONE transaction. */
export async function upsertPayrollRecordsV2Batch(rows: PayrollV2Input[], opts?: { skipManagement?: ManagementPayrollIdentity }) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  let created = 0, updated = 0, skippedPaid = 0;
  const skippedPartPaid: string[] = [];
  const skippedManagement: string[] = [];
  await db.transaction(async (tx) => {
    for (const row of rows) {
      const r = await upsertPayrollRecordV2With(tx as unknown as DbExec, row, opts);
      if ((r as { skippedManagement?: boolean }).skippedManagement) skippedManagement.push(row.crdts);
      else if ((r as { skippedPaid?: boolean }).skippedPaid) skippedPaid++;
      else if ((r as { skippedPartPaid?: boolean }).skippedPartPaid) skippedPartPaid.push(row.crdts);
      else if (r.created) created++;
      else updated++;
    }
  });
  return { created, updated, skippedPaid, skippedPartPaid, skippedManagement };
}

/** Record + its manual adjustments, for final-pay math.
 *  F06: pass `exec` (a transaction) so every nested read runs on the SAME connection —
 *  calling back into the global pool while holding a row lock can exhaust the pool. */
export async function getPayrollRecordWithAdjustments(id: number, exec?: DbExec) {
  const db = exec ?? await getDb();
  if (!db) return null;
  const { payrollRecords, payrollAdjustments } = await import("../drizzle/schema");
  const [rec] = await db.select().from(payrollRecords).where(eq(payrollRecords.id, id)).limit(1);
  if (!rec) return null;
  // ONE matching rule everywhere: widen through the workforce roster so a bonus
  // stored under a sibling dialer id of the same agent still counts here.
  const identity = new Set(await expandCrdtsIdentity(rec.crdts ?? "", db));
  // Audit 18 Nov 2026 (A04): a row with NO CRDTS (manual / management payroll) used to get no adjustments
  // at all here, so Mark paid ignored bonuses and deductions the payslip showed. Such a row is identified
  // by its owner id, or — for unowned rows — by the exact staff code the adjustment was filed under.
  const monthAdj = await db.select().from(payrollAdjustments).where(eq(payrollAdjustments.month, rec.month));
  // Rows written before owner ids were stamped: a no-CRDTS row's owner is whoever holds its staff code.
  let ownerId = rec.workforceAgentId ?? null;
  if (ownerId == null && !identity.size && rec.agentCode) {
    const { workforceAgents } = await import("../drizzle/schema");
    const [w] = await db.select({ id: workforceAgents.id }).from(workforceAgents).where(eq(workforceAgents.traineeCode, rec.agentCode)).limit(1);
    ownerId = w?.id ?? null;
  }
  const adjustments = monthAdj.filter(a => adjBelongsToRecord(a, { ...rec, workforceAgentId: ownerId }, identity));
  return { record: rec, adjustments };
}

/**
 * Re-derive paymentStatus from what has actually been paid vs what is NOW owed.
 * Call after ANYTHING changes the owed total on a record that may already be
 * marked paid: manual adjustments, commission sync, record edits, re-uploads.
 * A "paid" record whose owed total grew flips back to pending (the extra is
 * still owed); amountPaid is never touched — it is the money that left.
 * Pass `exec` to run inside the caller's transaction.
 */
export async function recomputePaymentStatus(recordId: number, exec?: DbExec): Promise<void> {
  if (!exec) {
    // Called outside a transaction (adjustment / commission edits): take the row lock first so a
    // concurrent partial payment can't be judged against stale amounts.
    const pool = await getDb();
    if (!pool) return;
    const { payrollRecords: pr } = await import("../drizzle/schema");
    await pool.transaction(async (tx) => {
      await tx.select({ id: pr.id }).from(pr).where(eq(pr.id, recordId)).for("update").limit(1);
      await recomputePaymentStatus(recordId, tx as unknown as DbExec);
    });
    return;
  }
  const db = exec;
  const full = await getPayrollRecordWithAdjustments(recordId, db);
  if (!full) return;
  const { finalPay, num } = await import("@shared/pay");
  const owed = finalPay(full.record, full.adjustments);
  const paid = num((full.record as { amountPaid?: string | null }).amountPaid);
  const { payrollRecords } = await import("../drizzle/schema");
  const cur = (full.record as { paymentStatus?: string | null }).paymentStatus ?? "pending";
  // Legacy/bulk-import rows were marked paid WITHOUT an amountPaid — flipping
  // them back to pending on any touch would queue them for a SECOND payment.
  // Treat "paid with no recorded amount" as settled history and leave it alone.
  if (cur === "paid" && paid <= 0) return;
  const fully = paid >= owed - 0.005;
  const next = fully && paid > 0 ? "paid" : "pending";
  if (next !== cur) {
    await db.update(payrollRecords).set({ paymentStatus: next, recordUpdatedAt: sql`GREATEST(COALESCE(${payrollRecords.recordUpdatedAt}, 0) + 1, ${Date.now()})` } as never).where(eq(payrollRecords.id, recordId));
  }
}

/**
 * Batch 10 (FIN-04): the ONE way a commission amount reaches payroll. Refuses to touch a month that is
 * already PAID for that agent (a correction after payday goes in as an adjustment in the next open month),
 * recomputes payment status after the write, and reports what it did so the caller can audit it.
 *  - "no_row":  no payroll row yet for that CRDTS + month (nothing written)
 *  - "paid":    a matching row is already paid, or part-paid and the commission would go DOWN (nothing written)
 *  - "updated": rows updated; `before` = their previous commission amounts
 */
export async function writeCommissionToPayroll(exec: DbExec, crdts: string, month: string, amount: string | null):
  Promise<{ status: "no_row" | "paid" | "updated"; ids: number[]; before: Array<{ id: number; commissionEgp: string | null }> }> {
  const { payrollRecords } = await import("../drizzle/schema");
  const rows = await exec.select({ id: payrollRecords.id, paymentStatus: payrollRecords.paymentStatus, commissionEgp: payrollRecords.commissionEgp, amountPaid: payrollRecords.amountPaid })
    .from(payrollRecords).where(and(eq(payrollRecords.crdts, crdts), eq(payrollRecords.month, month))).for("update");
  const ids = rows.map(r => r.id);
  const before = rows.map(r => ({ id: r.id, commissionEgp: r.commissionEgp ?? null }));
  if (!rows.length) return { status: "no_row", ids, before };
  if (rows.some(r => r.paymentStatus === "paid")) return { status: "paid", ids, before };
  // A PART-paid month can still receive more commission, but never less: lowering it could leave the agent
  // overpaid and recomputePaymentStatus would then quietly flip the row to "paid", hiding the overpayment.
  const newAmt = parseFloat(amount ?? "0") || 0;
  if (rows.some(r => (parseFloat(String(r.amountPaid ?? "0")) || 0) > 0 && newAmt < (parseFloat(String(r.commissionEgp ?? "0")) || 0) - 0.005)) {
    return { status: "paid", ids, before };
  }
  await exec.update(payrollRecords)
    .set({ commissionEgp: amount ?? "0", recordUpdatedAt: sql`GREATEST(COALESCE(${payrollRecords.recordUpdatedAt}, 0) + 1, ${Date.now()})` } as never)
    .where(inArray(payrollRecords.id, ids));
  for (const id of ids) await recomputePaymentStatus(id, exec);
  return { status: "updated", ids, before };
}

/** Batch 10 (FIN-04): is the payroll month for this CRDTS already paid? (pre-check before multi-step moves) */
export async function payrollMonthIsPaid(exec: DbExec, crdts: string, month: string): Promise<boolean> {
  const { payrollRecords } = await import("../drizzle/schema");
  const [r] = await exec.select({ id: payrollRecords.id }).from(payrollRecords)
    .where(and(eq(payrollRecords.crdts, crdts), eq(payrollRecords.month, month), eq(payrollRecords.paymentStatus, "paid"))).limit(1);
  return !!r;
}

/** recomputePaymentStatus for every record of the AGENT behind a CRDTS+month pair (used after
 *  adjustment writes). F10: widened through the roster, so a bonus stored under 114063 also
 *  re-derives the payroll row stored under the sibling id 114070. */
export async function recomputePaymentStatusByCrdtsMonth(crdts: string, month: string, exec?: DbExec): Promise<void> {
  const db = exec ?? await getDb();
  if (!db) return;
  const { payrollRecords } = await import("../drizzle/schema");
  const identity = new Set(await expandCrdtsIdentity(crdts, db));
  if (!identity.size) return;
  const monthRows = await db.select({ id: payrollRecords.id, crdts: payrollRecords.crdts, agentCode: payrollRecords.agentCode }).from(payrollRecords)
    .where(eq(payrollRecords.month, month));
  for (const r of monthRows) {
    const noCrdtsRow = !String(r.crdts ?? "").trim() && String(r.agentCode ?? "") === String(crdts).trim(); // A04
    if (noCrdtsRow || adjMatchesIdentity(r.crdts, identity)) await recomputePaymentStatus(r.id, exec); // no exec → locks per row
  }
}

export async function getPayrollStatusPage(month: string) {
  const db = await getDb();
  if (!db) return [];
  const { payrollRecords, workforceAgents } = await import("../drizzle/schema");
  const rows = await db.select({
    id: payrollRecords.id,
    crdts: payrollRecords.crdts,
    alias: payrollRecords.alias,
    agentCode: payrollRecords.agentCode,
    baseSalary: payrollRecords.baseSalary,
    workingHours: payrollRecords.workingHours,
    ot1x5Hours: payrollRecords.ot1x5Hours,
    ot1x5Pay: payrollRecords.ot1x5Pay,
    ot2xHours: payrollRecords.ot2xHours,
    ot2xPay: payrollRecords.ot2xPay,
    ot3xHours: payrollRecords.ot3xHours,
    ot3xPay: payrollRecords.ot3xPay,
    coachingBonus: payrollRecords.coachingBonus,
    qualityDeductions: payrollRecords.qualityDeductions,
    attendanceDeductions: payrollRecords.attendanceDeductions,
    totalDeductions: payrollRecords.totalDeductions,
    netPay: payrollRecords.netPay,
    commissionEgp: payrollRecords.commissionEgp,
    qualityDetail: payrollRecords.qualityDetail,
    attendanceDetail: payrollRecords.attendanceDetail,
    paymentStatus: payrollRecords.paymentStatus,
    paidAt: payrollRecords.paidAt,
    paidBy: payrollRecords.paidBy,
    amountPaid: payrollRecords.amountPaid,
    month: payrollRecords.month,
    uploadedBy: payrollRecords.uploadedBy,
    uploadedAt: payrollRecords.uploadedAt,
    recordUpdatedAt: payrollRecords.recordUpdatedAt, // M-13: required for optimistic-lock in updateRecord
    workforceAgentId: payrollRecords.workforceAgentId, // Batch 6 item 13
  })
  .from(payrollRecords)
  .where(eq(payrollRecords.month, month));
  // F10: match payroll rows to agents by ANY of their dialer ids (not exact string equality),
  // so "114070" finds the agent stored as "114063,114070". F19: roster fetched ONCE and indexed.
  // Audit 18 Nov 2026 (A04): the WHOLE roster — rows with no CRDTS (manual / management payroll) are matched by
  // owner id or staff code, and used to show with no name on this page.
  const rosterAll = await db.select({ id: workforceAgents.id, crdts: workforceAgents.crdts, traineeCode: workforceAgents.traineeCode, agentStatus: workforceAgents.agentStatus, fullName: workforceAgents.fullName, alias: workforceAgents.alias })
    .from(workforceAgents);
  const roster = rosterAll.filter(a => !!String(a.crdts ?? "").trim());
  const agentByWid = new Map(rosterAll.map(a => [a.id, a]));
  const agentByCode = new Map(rosterAll.map(a => [a.traineeCode, a]));
  const agentById = new Map<string, typeof roster[number]>();
  for (const a of roster) for (const id of crdtsCandidates(String(a.crdts))) if (!agentById.has(id)) agentById.set(id, a);
  const rosterCrdtsList = roster.map(a => a.crdts);
  // attach any pending (scheduled, not-yet-effective) separation so Payroll can
  // label leavers — useful because money may still be owed after they go.
  const { agentSeparations: sepT } = await import("../drizzle/schema");
  const pend = await db.select({ agentCode: sepT.agentCode, effectiveAt: sepT.effectiveAt, lastWorkingDay: sepT.lastWorkingDay })
    .from(sepT).where(isNull(sepT.appliedAt));
  const pendMap = new Map(pend.map(p => [p.agentCode, p]));
  // Attach manual adjustments (bonuses / deductions) so the admin status view can
  // fold them into each agent's adjusted total — widened-identity rule, the SAME
  // one the mark-paid math and the payslip use, so all three agree.
  const { payrollAdjustments: adjT, workforceAgents: waT } = await import("../drizzle/schema");
  void waT;
  const allAdj = await db.select().from(adjT).where(eq(adjT.month, month));
  // F19: index adjustments by each id they can match, instead of filtering the whole list per row.
  const adjById = new Map<string, Array<typeof allAdj[number]>>();
  for (const a of allAdj) for (const id of crdtsCandidates(String(a.crdts ?? ""))) {
    if (!adjById.has(id)) adjById.set(id, []);
    adjById.get(id)!.push(a);
  }
  // Salary advances scheduled against THIS pay cycle (or still pending from earlier) are a TAG for the
  // inputter — nothing is deducted automatically. Payroll shows "Took salary advance · EGP X" on the row.
  const { agentAdvances: advT } = await import("../drizzle/schema");
  let advRows: Array<typeof advT.$inferSelect> = [];
  try {
    advRows = await db.select().from(advT)
      .where(and(eq(advT.status, "pending"), or(eq(advT.deductCycle, month), isNull(advT.deductCycle), sql`${advT.deductCycle} < ${month}`)));
  } catch { advRows = []; /* advances table absent on this env — payroll must still load */ }
  // Owner decision 18 Nov 2026: commission is typed on the payroll row by hand. The uploaded commission is
  // shown NEXT to it as an alarm (never copied). Records match by dialer number, or by staff code (older
  // uploads were saved under the staff code).
  const { commissions: commT } = await import("../drizzle/schema");
  let commRows: Array<{ id: number; crdts: string; commissionEgp: string | null }> = [];
  try { commRows = await db.select({ id: commT.id, crdts: commT.crdts, commissionEgp: commT.commissionEgp }).from(commT).where(eq(commT.paymentCycle, month)); } catch { commRows = []; }
  const commByKey = new Map<string, typeof commRows>();
  for (const c of commRows) for (const k of crdtsCandidates(String(c.crdts ?? ""))) { if (!commByKey.has(k)) commByKey.set(k, []); commByKey.get(k)!.push(c); }
  const mgmt = await managementPayrollIdentity(db);
  const advByCode = new Map<string, Array<typeof advRows[number]>>();
  for (const a of advRows) { if (!advByCode.has(a.traineeCode)) advByCode.set(a.traineeCode, []); advByCode.get(a.traineeCode)!.push(a); }
  return rows.map(r0 => {
    const own = crdtsCandidates(String(r0.crdts ?? ""));
    // Batch 6 item 13: an owned row maps to its owner — never to whoever holds the number now.
    const wid = (r0 as { workforceAgentId?: number | null }).workforceAgentId ?? null;
    const agent = (wid != null ? agentByWid.get(wid) : own.map(id => agentById.get(id)).find(Boolean))
      ?? (!own.length && r0.agentCode ? agentByCode.get(r0.agentCode) : undefined) ?? null;
    const r = { ...r0, traineeCode: agent?.traineeCode ?? null, agentStatus: agent?.agentStatus ?? null, fullName: agent?.fullName ?? null };
    // Batch 52 (owner report 28 Nov 2026): the alias and dialer number SHOWN on a row come from the person the row
    // belongs to. The page used to look them up by the row's CRDTS, and for a row with no CRDTS that matched the
    // first person in the roster who had none — so five people showed someone else's alias and "Terminated".
    const ownerCrdtsIds = crdtsCandidates(String(agent?.crdts ?? ""));
    /** The row was saved with a dialer number its owner no longer holds (they changed client, or it was reassigned). */
    const staleCrdts = wid != null && !!agent && own.length > 0 && !own.some(id => ownerCrdtsIds.includes(id));
    // ONE widening rule — identical to getPayrollRecordWithAdjustments / mark-paid math.
    const identity = widenCrdtsAgainst(String(r0.crdts ?? ""), rosterCrdtsList);
    const seen = new Set<number>();
    const adjustments: typeof allAdj = [];
    identity.forEach(id => (adjById.get(id) ?? []).forEach(a => {
      if (seen.has(a.id)) return;
      if (a.workforceAgentId != null && a.workforceAgentId !== (wid ?? agent?.id ?? -1)) return; // someone else's
      seen.add(a.id); adjustments.push(a);
    }));
    for (const a of allAdj) { // owned adjustments whose CRDTS no longer matches (e.g. stored under a later label)
      if (a.workforceAgentId != null && a.workforceAgentId === (wid ?? agent?.id) && !seen.has(a.id)) { seen.add(a.id); adjustments.push(a); }
    }
    if (!identity.size) for (const a of allAdj) { // A04: row with no CRDTS — unowned adjustments filed under its staff code
      if (!seen.has(a.id) && adjBelongsToRecord(a, { ...r0, workforceAgentId: wid ?? agent?.id ?? null }, identity)) { seen.add(a.id); adjustments.push(a); }
    }
    const advances = (r.traineeCode ? advByCode.get(r.traineeCode) : undefined) ?? [];
    const commSeen = new Set<number>();
    let commissionOnFileEgp = 0;
    // An owned row follows its OWNER's current number — a stale stored number would pull in whoever holds it now.
    for (const k of [...(staleCrdts ? ownerCrdtsIds : own), ...(r.traineeCode ? [r.traineeCode] : []), ...(r0.agentCode ? [r0.agentCode] : [])]) {
      for (const c of commByKey.get(k) ?? []) { if (!commSeen.has(c.id)) { commSeen.add(c.id); commissionOnFileEgp += Number(c.commissionEgp ?? 0) || 0; } }
    }
    return {
      ...r,
      commissionOnFileEgp: Math.round(commissionOnFileEgp * 100) / 100,
      commissionOnFile: commSeen.size > 0,
      /** No agent in the roster holds this row's number / staff code — shown as an alarm on the Payroll page. */
      unknownAgent: !agent,
      ownerAlias: (agent as { alias?: string | null } | null)?.alias ?? null,
      ownerCrdts: agent ? (String(agent.crdts ?? "").trim() || null) : null,
      staleCrdts,
      // Classified on the row's STORED identity (owner id, staff code, dialer number) — never on an inferred
      // current holder of the number, which would let an ordinary agent's id mask a management staff code.
      // A legacy row that merely DISPLAYS as a management person is treated as management too.
      isManagement: payrollListRowIsManagement({ workforceAgentId: wid, agentCode: r0.agentCode, crdts: r0.crdts }, agent?.id ?? null, mgmt),
      pendingLeave: r.traineeCode ? (pendMap.get(r.traineeCode) ?? null) : null,
      adjustments,
      advances: advances.map(a => ({ id: a.id, amountEgp: a.amountEgp, issuedDate: a.issuedDate, deductCycle: a.deductCycle, reason: a.reason })),
      advanceTotalEgp: advances.reduce((s, a) => s + Number(a.amountEgp || 0), 0),
    };
  });
}

// ─── Management salaries (owner decision 18 Nov 2026): visible to HR and the owner only ───
export type ManagementPayrollIdentity = { ids: Set<number>; codes: Set<string>; crdts: Set<string> };
export const canSeeManagementPay = (role?: string | null) => {
  if (payBlockedNowSync()) return false; // Batch 44: an HR login with no payroll page handles no pay at all
  return role === "hr" || role === "owner";
};
export const MANAGEMENT_PAY_FORBIDDEN = "Management salaries are handled by HR and the owner only.";
/** Workforce ids, staff codes and dialer numbers of everyone who is NOT an ordinary agent (team leads, managers, HR, …).
 *  Batch 31: dialer numbers are included so legacy payroll rows that carry only a CRDTS are recognised too. */
export async function managementPayrollIdentity(exec?: DbExec): Promise<ManagementPayrollIdentity> {
  const db = exec ?? await getDb();
  const out: ManagementPayrollIdentity = { ids: new Set(), codes: new Set(), crdts: new Set() };
  if (!db) return out;
  const { workforceAgents } = await import("../drizzle/schema");
  const rows = await db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, crdts: workforceAgents.crdts }).from(workforceAgents)
    .where(sql`${workforceAgents.employeeType} <> 'agent'`);
  for (const r of rows) {
    out.ids.add(r.id); out.codes.add(r.traineeCode);
    for (const c of crdtsCandidates(String(r.crdts ?? ""))) out.crdts.add(c);
  }
  return out;
}
/** One rule for "is this money row a management salary": owner id, staff code, or (legacy rows) dialer number.
 *  Adjustments for people with no dialer number store the staff code in `crdts`, so that column is checked against codes too. */
export function isManagementPayrollRow(rec: { workforceAgentId?: number | null; agentCode?: string | null; crdts?: string | null }, m: ManagementPayrollIdentity): boolean {
  // An owned row belongs to its owner, whoever holds the dialer number today.
  if (rec.workforceAgentId != null) return m.ids.has(rec.workforceAgentId);
  if (rec.agentCode && m.codes.has(rec.agentCode)) return true;
  const c = String(rec.crdts ?? "").trim();
  if (!c) return false;
  if (m.codes.has(c)) return true;
  return crdtsCandidates(c).some(x => m.crdts.has(x));
}
/** The Payroll list's rule. `displayedAgentId` is whoever the list shows the row under (for an unowned legacy row,
 *  the current holder of the dialer number) — it can only ADD protection, never remove it. */
export function payrollListRowIsManagement(stored: { workforceAgentId?: number | null; agentCode?: string | null; crdts?: string | null }, displayedAgentId: number | null, m: ManagementPayrollIdentity): boolean {
  if (isManagementPayrollRow(stored, m)) return true;
  return stored.workforceAgentId == null && displayedAgentId != null && m.ids.has(displayedAgentId);
}
/** Drops management salary rows for every role except HR and the owner. */
export async function hideManagementPayRows<T extends { workforceAgentId?: number | null; agentCode?: string | null; crdts?: string | null }>(role: string | null | undefined, rows: T[], exec?: DbExec): Promise<T[]> {
  if (canSeeManagementPay(role) || !rows.length) return rows;
  const m = await managementPayrollIdentity(exec);
  if (!m.ids.size) return rows;
  return rows.filter(r => !isManagementPayrollRow(r, m));
}
/** Throws FORBIDDEN when this person (by owner id, staff code or dialer number) is management and the role may not handle their pay. */
export async function assertManagementPayAllowed(role: string | null | undefined, who: { workforceAgentId?: number | null; agentCode?: string | null; crdts?: string | null }, exec?: DbExec): Promise<void> {
  if (canSeeManagementPay(role)) return;
  const m = await managementPayrollIdentity(exec);
  if (isManagementPayrollRow(who, m)) throw new TRPCError({ code: "FORBIDDEN", message: MANAGEMENT_PAY_FORBIDDEN });
}
/** Throws FORBIDDEN when any of these payroll records is a management salary and the role may not see it. */
export async function assertPayrollRecordsVisible(role: string | null | undefined, ids: number[], exec?: DbExec): Promise<void> {
  if (canSeeManagementPay(role) || !ids.length) return;
  const db = exec ?? await getDb();
  if (!db) return;
  const { payrollRecords } = await import("../drizzle/schema");
  const m = await managementPayrollIdentity(db);
  if (!m.ids.size) return;
  const rows = await db.select({ id: payrollRecords.id, workforceAgentId: payrollRecords.workforceAgentId, agentCode: payrollRecords.agentCode, crdts: payrollRecords.crdts })
    .from(payrollRecords).where(inArray(payrollRecords.id, ids));
  if (rows.some(r => isManagementPayrollRow(r, m))) {
    throw new TRPCError({ code: "FORBIDDEN", message: MANAGEMENT_PAY_FORBIDDEN });
  }
}

export async function setPayrollStatus(id: number, status: "pending" | "paid") {
  const db = await getDb();
  if (!db) return;
  const { payrollRecords } = await import("../drizzle/schema");
  await db.update(payrollRecords).set({
    paymentStatus: status,
    paidAt: status === "paid" ? Date.now() : null,
    recordUpdatedAt: sql`GREATEST(COALESCE(${payrollRecords.recordUpdatedAt}, 0) + 1, ${Date.now()})`,
  } as never).where(eq(payrollRecords.id, id));
}

/** Batch 6 item 13: a row belongs to an agent when it carries their workforce id, or — legacy rows
 *  with no owner yet — when its CRDTS matches. A row owned by SOMEONE ELSE never matches. */
export function ownedBy(table: { workforceAgentId: any; crdts: any }, workforceAgentId: number | null | undefined, ids: string[]) {
  const legacy = ids.length ? and(isNull(table.workforceAgentId), inArray(table.crdts, ids)) : undefined;
  if (workforceAgentId == null) return legacy ?? sql`1=0`;
  return legacy ? or(eq(table.workforceAgentId, workforceAgentId), legacy) : eq(table.workforceAgentId, workforceAgentId);
}
/** Audit 18 Nov 2026 (A04): THE rule for "does this adjustment belong to this payroll row?" — used by the
 *  mark-paid math, the status page and the payslip fallback so all three agree.
 *   - owned adjustment → same owner as the row (a row with no owner never takes someone else's);
 *   - unowned adjustment → the widened CRDTS identity, or, when the row has no CRDTS, the row's exact staff code. */
export function adjBelongsToRecord(
  a: { workforceAgentId?: number | null; crdts: string | null },
  rec: { workforceAgentId?: number | null; crdts?: string | null; agentCode?: string | null },
  identity: Set<string>,
): boolean {
  if (a.workforceAgentId != null) return rec.workforceAgentId != null && a.workforceAgentId === rec.workforceAgentId;
  if (identity.size) return adjMatchesIdentity(a.crdts, identity);
  const code = String(rec.agentCode ?? "").trim();
  return !String(rec.crdts ?? "").trim() && !!code && String(a.crdts ?? "") === code;
}
/** Adjustment ownership with the widened identity rule for legacy (unowned) rows. */
export function adjOwnedBy(a: { workforceAgentId?: number | null; crdts: string | null }, workforceAgentId: number | null | undefined, identity: Set<string>): boolean {
  if (a.workforceAgentId != null) return workforceAgentId != null && a.workforceAgentId === workforceAgentId;
  return adjMatchesIdentity(a.crdts, identity);
}

export async function getMyPayrollRecordByCrdts(crdts: string, month: string, workforceAgentId?: number | null) {
  const db = await getDb();
  if (!db) return null;
  const { payrollRecords, payrollAdjustments } = await import("../drizzle/schema");
  // An agent with several dialer ids ("114071,114032") may have the payroll row stored under
  // any one of them — try the full string and each id.
  // The salary row is looked up by the agent's OWN ids only (never widened through other roster
  // agents, so a reused dialer id can't surface someone else's payslip). Adjustments use the
  // roster-widened identity, the same rule as the admin table and mark-paid math.
  const cands = crdtsCandidates(crdts);
  if (!cands.length) return null;
  const identity = new Set(await expandCrdtsIdentity(crdts));
  const rows = await db.select().from(payrollRecords)
    .where(and(ownedBy(payrollRecords, workforceAgentId, cands), eq(payrollRecords.month, month)))
    .orderBy(desc(payrollRecords.id));
  if (rows.length > 1) {
    // Two salary rows for one agent in one cycle is a data error — never pick one arbitrarily.
    console.warn(`[payroll] ${rows.length} payroll rows for ${crdts} in ${month}: ids ${rows.map(r => r.id).join(",")}`);
  }
  const record = rows[0] ?? null;
  if (!record) return null;
  const monthAdj = await db.select().from(payrollAdjustments).where(eq(payrollAdjustments.month, month));
  const adjustments = monthAdj.filter(a => adjOwnedBy(a, workforceAgentId ?? record.workforceAgentId, identity));
  return { ...record, adjustments };
}

/** All CRDTS forms an agent may be stored under: the full string, each comma-separated id, and the first id. */
export function crdtsCandidates(crdts: string): string[] {
  const parts = String(crdts).split(",").map(x => x.trim()).filter(Boolean);
  return Array.from(new Set([String(crdts).trim(), ...parts].filter(Boolean)));
}

/**
 * Widen a CRDTS string to the agent's FULL identity using the workforce roster:
 * its own candidate forms plus the candidate forms of any workforce agent that
 * shares an id with it. This bridges the multi-id case — payroll row stored
 * under "114070", bonus stored under "114063", agent is "114063,114070" — where
 * the two strings alone never overlap. EVERY payroll↔adjustment join must use
 * this ONE rule so the payslip, the admin table, statsForMonth, and the
 * mark-paid math all agree on which adjustments belong to a record.
 */
export function widenCrdtsAgainst(crdts: string, agentCrdtsList: Array<string | null>): Set<string> {
  const set = new Set(crdtsCandidates(crdts));
  if (!set.size) return set;
  for (const a of agentCrdtsList) {
    if (!a) continue;
    const ac = crdtsCandidates(String(a));
    if (ac.some(x => set.has(x))) ac.forEach(x => set.add(x));
  }
  return set;
}

/** widenCrdtsAgainst with the roster fetched for you. Best-effort: on DB trouble it falls back to the plain candidates. */
export async function expandCrdtsIdentity(crdts: string, exec?: DbExec): Promise<string[]> {
  const base = crdtsCandidates(crdts);
  if (!base.length) return base;
  const db = exec ?? await getDb();
  if (!db) return base;
  try {
    const { workforceAgents } = await import("../drizzle/schema");
    const agents = await db.select({ crdts: workforceAgents.crdts }).from(workforceAgents).where(isNotNull(workforceAgents.crdts));
    return Array.from(widenCrdtsAgainst(crdts, agents.map(a => a.crdts)));
  } catch {
    return base;
  }
}

/** Does this adjustment row belong to this identity set? (Adjustment may itself be stored under a comma string.) */
export function adjMatchesIdentity(adjCrdts: string | null | undefined, identity: Set<string>): boolean {
  if (!adjCrdts) return false;
  return crdtsCandidates(String(adjCrdts)).some(x => identity.has(x));
}

export async function getMyPayrollMonthsByCrdts(crdts: string, workforceAgentId?: number | null) {
  const db = await getDb();
  if (!db) return [];
  const { payrollRecords } = await import("../drizzle/schema");
  const cands = crdtsCandidates(crdts); // same rule as the record read (agent's own ids)
  if (!cands.length) return [];
  const rows = await db.selectDistinct({ month: payrollRecords.month })
    .from(payrollRecords)
    .where(ownedBy(payrollRecords, workforceAgentId, cands))
    .orderBy(desc(payrollRecords.month));
  return rows.map(r => r.month);
}

// ─── Orientation Helpers ──────────────────────────────────────────────────────
export async function markOrientationShown(traineeCode: string) {
  const db = await getDb();
  if (!db) return;
  const { workforceAgents } = await import("../drizzle/schema");
  await db.update(workforceAgents).set({ orientationShown: true })
    .where(eq(workforceAgents.traineeCode, traineeCode));
}

export async function resetOrientation(traineeCode: string) {
  const db = await getDb();
  if (!db) return;
  const { workforceAgents } = await import("../drizzle/schema");
  await db.update(workforceAgents).set({ orientationShown: false })
    .where(eq(workforceAgents.traineeCode, traineeCode));
}

// ─── Violations Helpers ───────────────────────────────────────────────────────
export async function bulkInsertViolations(rows: Array<{
  agentCode: string; crdts?: string; date: string; type: string;
  category: "attendance" | "quality"; hours?: number; deduction?: number;
  description?: string; month?: string; uploadedAt?: number; uploadedBy?: string;
}>) {
  const db = await getDb();
  if (!db) return;
  const { agentViolations } = await import("../drizzle/schema");
  if (rows.length === 0) return;
  rows = await fileRowsByOwner(rows, r => r.date); // Batch 73: filed under whoever held the number on the row's own date
  const now = Date.now();
  for (const r of rows) {
    const vals = {
      agentCode: r.agentCode,
      crdts: r.crdts,
      date: r.date,
      type: r.type,
      category: r.category,
      status: "approved" as const,
      hours: r.hours != null ? String(r.hours) : null,
      deduction: r.deduction != null ? String(r.deduction) : null,
      description: r.description,
      month: r.month,
      uploadedAt: r.uploadedAt ?? now,
      uploadedBy: r.uploadedBy,
    };
    await db.insert(agentViolations).values(vals).onDuplicateKeyUpdate({
      set: {
        crdts: vals.crdts,
        category: vals.category,
        hours: vals.hours,
        deduction: vals.deduction,
        description: vals.description,
        month: vals.month,
        uploadedAt: vals.uploadedAt,
      }
    });
  }
}

export async function listViolations(filters: { agentCode?: string; crdts?: string; month?: string; category?: "attendance" | "quality" }) {
  const db = await getDb();
  if (!db) return [];
  const { agentViolations } = await import("../drizzle/schema");
  let q = db.select().from(agentViolations).$dynamic();
  const conditions = [];
  // Identity match: violations may be keyed under CRDTS or traineeCode inconsistently,
  // so match ANY provided id against EITHER column.
  const ids = [filters.crdts, filters.agentCode].filter((x): x is string => !!x);
  if (ids.length) {
    conditions.push(or(inArray(agentViolations.crdts, ids), inArray(agentViolations.agentCode, ids)));
  }
  if (filters.month) conditions.push(eq(agentViolations.month, filters.month));
  if (filters.category) conditions.push(eq(agentViolations.category, filters.category));
  if (conditions.length > 0) q = q.where(and(...conditions));
  return q.orderBy(desc(agentViolations.createdAt));
}

export async function getMyViolations(agentCode: string, month?: string) {
  const db = await getDb();
  if (!db) return [];
  const { agentViolations } = await import("../drizzle/schema");
  const conditions = [eq(agentViolations.agentCode, agentCode)];
  if (month) conditions.push(eq(agentViolations.month, month));
  return db.select().from(agentViolations)
    .where(and(...conditions))
    .orderBy(desc(agentViolations.createdAt));
}

// ─── Agent Performance Helpers ────────────────────────────────────────────────
export async function bulkUpsertPerformance(rows: Array<{
  crdts: string; alias?: string; agentCode?: string; month: string;
  loginHours?: number; revenue?: number; cost?: number; profit?: number; revPerHour?: number;
  uploadedBy?: string; uploadedAt?: number;
}>) {
  const db = await getDb();
  if (!db) return;
  const { agentPerformance } = await import("../drizzle/schema");
  rows = await fileRowsByOwner(rows, r => r.month); // Batch 73: filed under whoever held the number on the row's own date
  for (const row of rows) {
    const existing = await db.select({ id: agentPerformance.id })
      .from(agentPerformance)
      .where(and(eq(agentPerformance.crdts, row.crdts), eq(agentPerformance.month, row.month)))
      .limit(1);
    const rowStr = {
        ...row,
        loginHours: row.loginHours != null ? String(row.loginHours) : null,
        revenue: row.revenue != null ? String(row.revenue) : null,
        cost: row.cost != null ? String(row.cost) : null,
        profit: row.profit != null ? String(row.profit) : null,
        revPerHour: row.revPerHour != null ? String(row.revPerHour) : null,
      };
      if (existing.length > 0) {
        await db.update(agentPerformance).set(rowStr)
          .where(and(eq(agentPerformance.crdts, row.crdts), eq(agentPerformance.month, row.month)));
      } else {
        await db.insert(agentPerformance).values(rowStr);
      }
  }
}

export async function getPerformanceByMonth(month: string) {
  const db = await getDb();
  if (!db) return [];
  const { agentPerformance } = await import("../drizzle/schema");
  return db.select().from(agentPerformance)
    .where(eq(agentPerformance.month, month))
    .orderBy(agentPerformance.alias);
}

export async function getPerformanceMonths() {
  const db = await getDb();
  if (!db) return [];
  const { agentPerformance } = await import("../drizzle/schema");
  const rows = await db.selectDistinct({ month: agentPerformance.month })
    .from(agentPerformance).orderBy(desc(agentPerformance.month));
  return rows.map(r => r.month);
}

// ─── Adherence Log Helpers ────────────────────────────────────────────────────
export async function bulkInsertAdherence(rows: Array<{
  agentCode?: string; crdts?: string; alias?: string; date: string; month?: string;
  type: string; hours?: number; deduction?: number; notes?: string;
  uploadedBy?: string; uploadedAt?: number;
}>) {
  const db = await getDb();
  if (!db) return;
  const { adherenceLog } = await import("../drizzle/schema");
  if (rows.length === 0) return;
  rows = await fileRowsByOwner(rows, r => r.date); // Batch 73: filed under whoever held the number on the row's own date
  const now = Date.now();
  for (const r of rows) {
    const vals = {
      agentCode: r.agentCode,
      crdts: r.crdts,
      alias: r.alias,
      date: r.date,
      month: r.month,
      type: r.type,
      status: "approved" as const,
      hours: r.hours != null ? String(r.hours) : null,
      deduction: r.deduction != null ? String(r.deduction) : null,
      notes: r.notes,
      uploadedBy: r.uploadedBy,
      uploadedAt: r.uploadedAt ?? now,
    };
    await db.insert(adherenceLog).values(vals).onDuplicateKeyUpdate({
      set: {
        crdts: vals.crdts,
        alias: vals.alias,
        month: vals.month,
        hours: vals.hours,
        deduction: vals.deduction,
        notes: vals.notes,
        uploadedAt: vals.uploadedAt,
      }
    });
  }
}

export async function listAdherence(filters: { agentCode?: string; month?: string }) {
  const db = await getDb();
  if (!db) return [];
  const { adherenceLog } = await import("../drizzle/schema");
  let q = db.select().from(adherenceLog).$dynamic();
  const conditions = [];
  if (filters.agentCode) conditions.push(eq(adherenceLog.agentCode, filters.agentCode));
  if (filters.month) conditions.push(eq(adherenceLog.month, filters.month));
  if (conditions.length > 0) q = q.where(and(...conditions));
  return q.orderBy(desc(adherenceLog.createdAt));
}

export async function getAdherenceMonths() {
  const db = await getDb();
  if (!db) return [];
  const { adherenceLog } = await import("../drizzle/schema");
  const rows = await db.selectDistinct({ month: adherenceLog.month })
    .from(adherenceLog).orderBy(desc(adherenceLog.month));
  return rows.map(r => r.month).filter(Boolean) as string[];
}

// ─── Quality Log Helpers ──────────────────────────────────────────────────────
export async function bulkInsertQuality(rows: Array<{
  agentCode?: string; crdts?: string; alias?: string; date: string; month?: string;
  type: string; score?: number; penalty?: number; notes?: string;
  uploadedBy?: string; uploadedAt?: number;
}>) {
  const db = await getDb();
  if (!db) return;
  const { qualityLog } = await import("../drizzle/schema");
  if (rows.length === 0) return;
  rows = await fileRowsByOwner(rows, r => r.date); // Batch 73: filed under whoever held the number on the row's own date
  const now = Date.now();
  for (const r of rows) {
    const vals = {
      agentCode: r.agentCode,
      crdts: r.crdts,
      alias: r.alias,
      date: r.date,
      month: r.month,
      type: r.type,
      score: r.score != null ? String(r.score) : null,
      penalty: r.penalty != null ? String(r.penalty) : null,
      notes: r.notes,
      uploadedBy: r.uploadedBy,
      uploadedAt: r.uploadedAt ?? now,
    };
    await db.insert(qualityLog).values(vals).onDuplicateKeyUpdate({
      set: {
        crdts: vals.crdts,
        alias: vals.alias,
        month: vals.month,
        score: vals.score,
        penalty: vals.penalty,
        notes: vals.notes,
        uploadedAt: vals.uploadedAt,
      }
    });
  }
}

export async function listQuality(filters: { agentCode?: string; month?: string }) {
  const db = await getDb();
  if (!db) return [];
  const { qualityLog } = await import("../drizzle/schema");
  let q = db.select().from(qualityLog).$dynamic();
  const conditions = [];
  if (filters.agentCode) conditions.push(eq(qualityLog.agentCode, filters.agentCode));
  if (filters.month) conditions.push(eq(qualityLog.month, filters.month));
  if (conditions.length > 0) q = q.where(and(...conditions));
  return q.orderBy(desc(qualityLog.createdAt));
}

export async function getQualityMonths() {
  const db = await getDb();
  if (!db) return [];
  const { qualityLog } = await import("../drizzle/schema");
  const rows = await db.selectDistinct({ month: qualityLog.month })
    .from(qualityLog).orderBy(desc(qualityLog.month));
  return rows.map(r => r.month).filter(Boolean) as string[];
}

export async function getOrientationStatus(traineeCode: string): Promise<boolean> {
  const db = await getDb();
  if (!db) return true;
  const { workforceAgents } = await import("../drizzle/schema");
  const agent = await db
    .select({ orientationShown: workforceAgents.orientationShown })
    .from(workforceAgents)
    .where(eq(workforceAgents.traineeCode, traineeCode))
    .limit(1);
  return !!(agent[0]?.orientationShown);
}

// ─── Cycle Tracker Helpers ────────────────────────────────────────────────────
// ONE definition of the 26th→25th pay cycle lives in server/_core/time.ts.
// These wrappers keep the old names for existing callers.
import { cycleKeyFor as _cycleKeyFor, cycleDateRangeFor as _cycleDateRangeFor, businessDateKey as _businessDateKey } from "./_core/time";

/** Cycle key (YYYY-MM) that TODAY (business time) falls in. */
export function getCurrentCycleKey(): string {
  return _cycleKeyFor(_businessDateKey());
}

/** Cycle key (YYYY-MM) a given YYYY-MM-DD date belongs to. */
export function getCycleKeyForDate(dateStr: string): string {
  const iso = /^\d{4}-\d{2}-\d{2}/.test(dateStr) ? dateStr.slice(0, 10) : null;
  if (!iso) {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) throw new TRPCError({ code: "BAD_REQUEST", message: `Invalid date: ${dateStr}` });
    return _cycleKeyFor(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
  }
  return _cycleKeyFor(iso);
}

export function getCycleDateRange(cycleKey: string): { start: string; end: string } {
  const { from, to } = _cycleDateRangeFor(cycleKey);
  return { start: from, end: to };
}

export async function upsertCycleStats(rows: Array<{
  crdts: string; agentCode?: string; alias?: string;
  date: string; cycleKey: string;
  loginHours: number; totalCalls: number; revenue: number; cost: number; profit: number; revPerHr?: number;
}>) {
  const db = await getDb();
  if (!db || rows.length === 0) return;
  rows = await fileRowsByOwner(rows, r => r.date); // Batch 73: filed under whoever held the number on the row's own date
  const now = Date.now();
  for (const row of rows) {
    await db.insert(cycleStats).values({
      crdts: row.crdts,
      agentCode: row.agentCode,
      alias: row.alias,
      date: row.date,
      cycleKey: row.cycleKey,
      loginHours: String(row.loginHours),
      totalCalls: row.totalCalls,
      revenue: String(row.revenue),
      cost: String(row.cost),
      profit: String(row.profit),
      revPerHr: String(row.revPerHr ?? 0),
      uploadedAt: now,
    }).onDuplicateKeyUpdate({
      set: {
        agentCode: row.agentCode,
        alias: row.alias,
        loginHours: String(row.loginHours),
        totalCalls: row.totalCalls,
        revenue: String(row.revenue),
        cost: String(row.cost),
        profit: String(row.profit),
        revPerHr: String(row.revPerHr ?? 0),
        uploadedAt: now,
      }
    });
  }
}

export async function upsertCycleDeductions(rows: Array<{
  crdts: string; agentCode?: string; alias?: string;
  date: string; cycleKey: string;
  violationType: string; hours: number; deductionAmount: number;
  status: "approved" | "rejected";
}>) {
  const db = await getDb();
  if (!db || rows.length === 0) return;
  rows = await fileRowsByOwner(rows, r => r.date); // Batch 73: filed under whoever held the number on the row's own date
  const now = Date.now();
  for (const row of rows) {
    await db.insert(cycleDeductions).values({
      crdts: row.crdts,
      agentCode: row.agentCode,
      alias: row.alias,
      date: row.date,
      cycleKey: row.cycleKey,
      violationType: row.violationType,
      hours: String(row.hours),
      deductionAmount: String(row.deductionAmount),
      status: row.status,
      uploadedAt: now,
    }).onDuplicateKeyUpdate({
      set: {
        agentCode: row.agentCode,
        alias: row.alias,
        hours: String(row.hours),
        deductionAmount: String(row.deductionAmount),
        status: row.status,
        uploadedAt: now,
      }
    });
  }
}

export async function upsertCycleOT(rows: Array<{
  crdts: string; agentCode?: string; alias?: string;
  date: string; cycleKey: string;
  otType: string; hours: number; egpAmount: number;
}>) {
  const db = await getDb();
  if (!db || rows.length === 0) return;
  rows = await fileRowsByOwner(rows, r => r.date); // Batch 73: filed under whoever held the number on the row's own date
  const now = Date.now();
  for (const row of rows) {
    await db.insert(cycleOT).values({
      crdts: row.crdts,
      agentCode: row.agentCode,
      alias: row.alias,
      date: row.date,
      cycleKey: row.cycleKey,
      otType: row.otType,
      hours: String(row.hours),
      egpAmount: String(row.egpAmount),
      uploadedAt: now,
    }).onDuplicateKeyUpdate({
      set: {
        agentCode: row.agentCode,
        alias: row.alias,
        hours: String(row.hours),
        egpAmount: String(row.egpAmount),
        uploadedAt: now,
      }
    });
  }
}

export async function getCycleTrackerForAgent(crdts: string, cycleKey: string) {
  const db = await getDb();
  if (!db) return { stats: [], deductions: [], ot: [] };
  const crdtsList = String(crdts).split(",").map(x => x.trim()).filter(Boolean);
  if (!crdtsList.length) return { stats: [], todayStats: [], deductions: [], ot: [] };
  // "Today" on the portal card is the CAIRO business day — UTC lagged it by 2-3h
  // after midnight, showing yesterday's numbers labeled "today".
  const today = _businessDateKey();
  const [stats, deductions, ot] = await Promise.all([
    db.select().from(cycleStats)
      .where(and(inArray(cycleStats.crdts, crdtsList), eq(cycleStats.cycleKey, cycleKey)))
      .orderBy(cycleStats.date),
    db.select().from(cycleDeductions)
      .where(and(
        inArray(cycleDeductions.crdts, crdtsList),
        eq(cycleDeductions.cycleKey, cycleKey),
        eq(cycleDeductions.status, "approved")
      ))
      .orderBy(cycleDeductions.date),
    // Agents see only OT that will actually be paid (rejected OT is hidden).
    db.select().from(cycleOT)
      .where(and(inArray(cycleOT.crdts, crdtsList), eq(cycleOT.cycleKey, cycleKey), sql`${cycleOT.status} <> 'rejected'`))
      .orderBy(cycleOT.date),
  ]);
  // Today's stats (latest row for today)
  const todayStats = stats.filter(s => s.date === today);
  return { stats: Array.isArray(stats) ? stats : [], todayStats: Array.isArray(todayStats) ? todayStats : [], deductions: Array.isArray(deductions) ? deductions : [], ot: Array.isArray(ot) ? ot : [] };
}

export async function getTurnoverRate(): Promise<{ rate: number; separationsThisMonth: number; currentHeadcount: number }> {
  const db = await getDb();
  const { agentSeparations, workforceAgents } = await import("../drizzle/schema");
  // Month boundary in CAIRO business time, not the server's local timezone.
  const { businessDateKey, businessDayBounds } = await import("./_core/time");
  const monthStart = businessDayBounds(businessDateKey(Date.now()).slice(0, 7) + "-01").start;

  if (!db) return { rate: 0, separationsThisMonth: 0, currentHeadcount: 0 };
  const [separationsResult, headcountResult] = await Promise.all([
    db.select({ count: sql<number>`count(*)`.mapWith(Number) }).from(agentSeparations)
      .where(and(gte(agentSeparations.effectiveAt, monthStart), isNotNull(agentSeparations.appliedAt))),
    db.select({ count: sql<number>`count(*)`.mapWith(Number) }).from(workforceAgents).where(and(eq(workforceAgents.agentStatus, "active"), or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false)))),
  ]);

  const separationsThisMonth = Number(separationsResult[0]?.count ?? 0);
  const currentHeadcount = Number(headcountResult[0]?.count ?? 0);
  const avgHeadcount = currentHeadcount + separationsThisMonth / 2;
  const rate = avgHeadcount > 0 ? Math.round((separationsThisMonth / avgHeadcount) * 100 * 10) / 10 : 0;

  return { rate, separationsThisMonth, currentHeadcount };
}

// ─── Client Logouts ───────────────────────────────────────────────────────────
export async function bulkUpsertClientLogouts(rows: Array<{ crdts: string; agentCode?: string; alias?: string; date: string; cycleKey: string }>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { clientLogouts } = await import("../drizzle/schema");
  rows = await fileRowsByOwner(rows, r => r.date); // Batch 73: filed under whoever held the number on the row's own date
  const now = Date.now();
  let inserted = 0; let updated = 0;
  for (const row of rows) {
    const existing = await db.select({ id: clientLogouts.id }).from(clientLogouts)
      .where(and(eq(clientLogouts.crdts, row.crdts), eq(clientLogouts.date, row.date))).limit(1);
    if (existing[0]) {
      await db.update(clientLogouts).set({ ...row, uploadedAt: now }).where(eq(clientLogouts.id, existing[0].id));
      updated++;
    } else {
      await db.insert(clientLogouts).values({ ...row, uploadedAt: now });
      inserted++;
    }
  }
  return { inserted, updated };
}

export async function getClientLogoutsByCycle(cycleKey: string) {
  const db = await getDb();
  if (!db) return [];
  const { clientLogouts } = await import("../drizzle/schema");
  return db.select().from(clientLogouts).where(eq(clientLogouts.cycleKey, cycleKey)).orderBy(clientLogouts.date);
}

export async function getClientLogoutsByAgent(crdts: string) {
  const db = await getDb();
  if (!db) return [];
  const { clientLogouts } = await import("../drizzle/schema");
  return db.select().from(clientLogouts).where(eq(clientLogouts.crdts, crdts)).orderBy(desc(clientLogouts.date));
}

export async function bulkUpsertAgentQualityFlags(rows: Array<{ crdts: string; agentCode?: string; alias?: string; date: string; violation?: string; score?: string; deductionEgp?: string; hours?: string; cycleKey: string }>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { agentQualityFlags } = await import("../drizzle/schema");
  rows = await fileRowsByOwner(rows, r => r.date); // Batch 73: filed under whoever held the number on the row's own date
  const now = Date.now();
  let inserted = 0; let updated = 0;
  for (const row of rows) {
    const existing = await db.select({ id: agentQualityFlags.id }).from(agentQualityFlags)
      .where(and(eq(agentQualityFlags.crdts, row.crdts), eq(agentQualityFlags.date, row.date), eq(agentQualityFlags.violation, row.violation ?? ""))).limit(1);
    if (existing[0]) {
      await db.update(agentQualityFlags).set({ ...row, uploadedAt: now }).where(eq(agentQualityFlags.id, existing[0].id));
      updated++;
    } else {
      await db.insert(agentQualityFlags).values({ ...row, uploadedAt: now });
      inserted++;
    }
  }
  return { inserted, updated };
}
export async function getAgentQualityFlagsByAgent(crdts: string) {
  const db = await getDb();
  if (!db) return [];
  const { agentQualityFlags } = await import("../drizzle/schema");
  return db.select().from(agentQualityFlags).where(eq(agentQualityFlags.crdts, crdts)).orderBy(desc(agentQualityFlags.date));
}

// ─── Commission Month (calendar-month grouping of cycle_stats) ────────────────
export async function getCommissionMonthData(crdts: string, month: string) {
  const db = await getDb();
  if (!db) return { rows: [] as Array<Record<string, unknown>>, totals: { loginHours: 0, totalCalls: 0, revenue: 0, cost: 0, profit: 0 } };
  const { cycleStats } = await import("../drizzle/schema");
  const rows = await db.select().from(cycleStats)
    .where(and(eq(cycleStats.crdts, crdts), sql`LEFT(${cycleStats.date}, 7) = ${month}`))
    .orderBy(cycleStats.date);
  const totals = rows.reduce((acc, r) => ({
    loginHours: acc.loginHours + Number(r.loginHours ?? 0),
    totalCalls: acc.totalCalls + Number(r.totalCalls ?? 0),
    revenue: acc.revenue + Number(r.revenue ?? 0),
    cost: acc.cost + Number(r.cost ?? 0),
    profit: acc.profit + Number(r.profit ?? 0),
  }), { loginHours: 0, totalCalls: 0, revenue: 0, cost: 0, profit: 0 });
  return { rows, totals };
}

export async function getAvailableCommissionMonths(crdts: string): Promise<string[]> {
  const db = await getDb();
  if (!db) return [];
  const { cycleStats } = await import("../drizzle/schema");
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  // Exclude impossible future months (e.g. a mis-parsed date landing in a month that hasn't happened yet)
  const result = await db.selectDistinct({ month: sql<string>`LEFT(${cycleStats.date}, 7)` })
    .from(cycleStats)
    .where(and(eq(cycleStats.crdts, crdts), sql`LEFT(${cycleStats.date}, 7) <= ${currentMonth}`))
    .orderBy(sql`LEFT(${cycleStats.date}, 7) DESC`);
  return result.map(r => r.month);
}

// ─── Performance History (per-cycle summary for an agent) ────────────────────
export async function getAgentPerformanceHistory(crdts: string) {
  const db = await getDb();
  if (!db) return [];
  const { cycleStats } = await import("../drizzle/schema");
  const rows = await db.select({
    cycleKey: cycleStats.cycleKey,
    loginHours: sql<number>`SUM(${cycleStats.loginHours})`.mapWith(Number),
    totalCalls: sql<number>`SUM(${cycleStats.totalCalls})`.mapWith(Number),
    revenue: sql<number>`SUM(${cycleStats.revenue})`.mapWith(Number),
    cost: sql<number>`SUM(${cycleStats.cost})`.mapWith(Number),
    profit: sql<number>`SUM(${cycleStats.profit})`.mapWith(Number),
    days: sql<number>`COUNT(DISTINCT ${cycleStats.date})`.mapWith(Number),
  }).from(cycleStats).where(eq(cycleStats.crdts, crdts))
    .groupBy(cycleStats.cycleKey).orderBy(sql`${cycleStats.cycleKey} DESC`);
  return rows.map(r => ({
    ...r,
    revPerHr: r.loginHours > 0 ? Math.round((r.revenue / r.loginHours) * 100) / 100 : 0,
  }));
}

// ─── Campaign Ranking ─────────────────────────────────────────────────────────
export async function getCampaignRanking(crdts: string, cycleKey: string) {
  const db = await getDb();
  if (!db) return { rank: null as number | null, total: 0, profit: 0, revPerHr: 0, top3: [] as Array<{ rank: number; profit: number; revPerHr: number }> };
  const { cycleStats, workforceAgents, campaigns } = await import("../drizzle/schema");
  const agentRow = await db.select({ campaignId: workforceAgents.campaignId, crdts: workforceAgents.crdts })
    .from(workforceAgents).where(eq(workforceAgents.crdts, crdts)).limit(1);
  if (!agentRow[0]) return { rank: null, total: 0, profit: 0, revPerHr: 0, top3: [], campaignName: null as string | null };
  const campaignId = agentRow[0].campaignId;
  let campaignName: string | null = null;
  if (campaignId) {
    const campRow = await db.select({ name: campaigns.name }).from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
    campaignName = campRow[0]?.name ?? null;
  }
  const campaignAgents = await db.select({ crdts: workforceAgents.crdts })
    .from(workforceAgents).where(campaignId ? eq(workforceAgents.campaignId, campaignId) : sql`1=1`);
  const campaignCrdts = campaignAgents.map(a => a.crdts).filter(Boolean) as string[];
  if (campaignCrdts.length === 0) return { rank: null, total: 0, profit: 0, revPerHr: 0, top3: [] };
  const stats = await db.select({
    crdts: cycleStats.crdts,
    profit: sql<number>`SUM(${cycleStats.profit})`.mapWith(Number),
    loginHours: sql<number>`SUM(${cycleStats.loginHours})`.mapWith(Number),
    revenue: sql<number>`SUM(${cycleStats.revenue})`.mapWith(Number),
  }).from(cycleStats)
    .where(and(eq(cycleStats.cycleKey, cycleKey), inArray(cycleStats.crdts, campaignCrdts)))
    .groupBy(cycleStats.crdts);
  const sorted = stats.map(s => ({
    crdts: s.crdts,
    profit: s.profit,
    revPerHr: s.loginHours > 0 ? Math.round((s.revenue / s.loginHours) * 100) / 100 : 0,
  })).sort((a, b) => b.profit - a.profit);
  const myIdx = sorted.findIndex(s => s.crdts === crdts);
  const myStats = sorted[myIdx] ?? { profit: 0, revPerHr: 0 };
  const top3 = sorted.slice(0, 3).map((s, i) => ({ rank: i + 1, profit: s.profit, revPerHr: s.revPerHr }));
  return {
    rank: myIdx >= 0 ? myIdx + 1 : null,
    total: sorted.length,
    profit: myStats.profit,
    revPerHr: myStats.revPerHr,
    top3,
    campaignName,
  };
}

// ─── Admin Hard Delete Agent (only after final pay confirmed) ─────────────────
export async function adminDeleteAgent(agentCode: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { workforceAgents, agentCredentials, breakSchedules, scheduleChangeRequests, overtimeAvailability } = await import("../drizzle/schema");
  await db.delete(agentCredentials).where(eq(agentCredentials.traineeCode, agentCode));
  await db.delete(breakSchedules).where(eq(breakSchedules.agentCode, agentCode));
  await db.delete(scheduleChangeRequests).where(eq(scheduleChangeRequests.requesterCode, agentCode));
  await db.delete(overtimeAvailability).where(eq(overtimeAvailability.traineeCode, agentCode));
  await db.delete(workforceAgents).where(eq(workforceAgents.traineeCode, agentCode));
  await releaseTraineeCode(agentCode); // Batch 73: a deleted person's ID is retired, never handed to anyone else
}

export async function getPendingDeletionAgents() {
  const db = await getDb();
  if (!db) return [];
  const { workforceAgents } = await import("../drizzle/schema");
  const { and, eq, isNull, or } = await import("drizzle-orm");
  // Only count agents who have left AND salary is not yet settled.
  // Blacklisted leavers can be owed money too — leaving them out made them
  // visible in Operations' banner but absent from this Dashboard count and the
  // Settle & Exit queues, i.e. un-settleable through the normal flow.
  return db.select({
    traineeCode: workforceAgents.traineeCode,
    fullName: workforceAgents.fullName,
    alias: workforceAgents.alias,
    agentStatus: workforceAgents.agentStatus,
    updatedAt: workforceAgents.updatedAt,
  }).from(workforceAgents)
    .where(and(
      sql`${workforceAgents.agentStatus} IN ('resigned', 'terminated', 'blacklisted')`,
      or(eq(workforceAgents.salarySettled, false), isNull(workforceAgents.salarySettled))
    ));
}

// ─── Full Leaderboard (all campaigns) ─────────────────────────────────────────
export async function getFullLeaderboard(cycleKey: string) {
  const db = await getDb();
  if (!db) return [];
  const { commissionLeaderboard } = await import("../drizzle/schema");
  const { eq, asc, and, ne } = await import("drizzle-orm");

  // Read from the commission leaderboard table (uploaded from commission file Campaign tabs)
  const rows = await db.select({
    id: commissionLeaderboard.id,
    cycleKey: commissionLeaderboard.cycleKey,
    campaignName: commissionLeaderboard.campaignName,
    crdts: commissionLeaderboard.crdts,
    alias: commissionLeaderboard.alias,
    rank: commissionLeaderboard.rank,
    loginHours: commissionLeaderboard.loginHours,
    revenue: commissionLeaderboard.revenue,
    profit: commissionLeaderboard.profit,
    commissionEgp: commissionLeaderboard.commissionEgp,
    performanceMonth: commissionLeaderboard.performanceMonth,
  }).from(commissionLeaderboard)
    .where(and(eq(commissionLeaderboard.cycleKey, cycleKey), ne(commissionLeaderboard.crdts, "999999")))
    .orderBy(asc(commissionLeaderboard.rank));

  return rows.map(r => ({
    crdts: r.crdts,
    alias: r.alias ?? r.crdts,
    campaignName: r.campaignName,
    rank: r.rank,
    loginHours: parseFloat(r.loginHours ?? "0"),
    revenue: parseFloat(r.revenue ?? "0"),
    profit: parseFloat(r.profit ?? "0"),
    commissionEgp: parseFloat(r.commissionEgp ?? "0"),
    performanceMonth: r.performanceMonth ?? "",
    revPerHr: parseFloat(r.loginHours ?? "0") > 0
      ? Math.round((parseFloat(r.revenue ?? "0") / parseFloat(r.loginHours ?? "0")) * 100) / 100
      : 0,
  }));
}

export async function upsertCommissionLeaderboard(
  cycleKey: string,
  rows: Array<{
    campaignName: string;
    crdts: string;
    alias?: string;
    rank: number;
    loginHours?: number;
    revenue?: number;
    profit?: number;
    commissionEgp?: number;
    performanceMonth?: string;
  }>
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { commissionLeaderboard } = await import("../drizzle/schema");
  rows = await fileRowsByOwner(rows, r => r.performanceMonth ?? cycleKey); // Batch 73: filed under whoever held the number on the row's own date
  const { eq } = await import("drizzle-orm");

  // Delete existing rows for this cycle first, then insert fresh
  await db.delete(commissionLeaderboard).where(eq(commissionLeaderboard.cycleKey, cycleKey));

  if (rows.length === 0) return 0;

  const now = Date.now();
  await db.insert(commissionLeaderboard).values(
    rows.map(r => ({
      cycleKey,
      campaignName: r.campaignName,
      crdts: r.crdts,
      alias: r.alias ?? null,
      rank: r.rank,
      loginHours: String(r.loginHours ?? 0),
      revenue: String(r.revenue ?? 0),
      profit: String(r.profit ?? 0),
      commissionEgp: String(r.commissionEgp ?? 0),
      performanceMonth: r.performanceMonth ?? null,
      uploadedAt: now,
    }))
  );
  return rows.length;
}

// ─── Get next available T- trainee code ─────────────────────────────────────
// Returns the next sequential T-{N} code (MAX+1 from ledger). Preview only —
// the Operations dialog shows it; allocateTraineeCode claims it atomically.
export async function getNextAvailableTraineeCode(): Promise<string> {
  return nextTraineeCode();
}

// ─── Generate unique trainee code (6-digit, not already in use) ───────────────
// ─── Agent IDs (trainee codes) ───────────────────────────────────────────────
// ONE format, ONE allocator. IDs are `T-` + 5 random digits (T-10000 … T-99999). They are never typed by
// hand and never reused: `trainee_code_ledger` holds every code ever issued (PK), so allocation is atomic
// and a released code can never be handed out again.

/** mysql2's execute() resolves to [rows, fields]; some drivers return rows directly. Return the rows. */
function rowsOf<T>(res: unknown): T[] {
  const r = res as unknown[];
  return (Array.isArray(r) && Array.isArray(r[0]) ? r[0] : r) as T[];
}

/**
 * Sequential agent ID — the SHORT series T-1, T-2, T-3 … (owner decision, Oct 2026).
 * Legacy codes were random T-10000…T-99999; they keep working and are never reused, but they do not
 * push the series up: only 1–4 digit codes count toward the next number. If the series ever reaches a
 * number that is already taken (e.g. T-10000 held by a legacy agent), it skips to the next free one.
 */
async function nextTraineeCode(): Promise<string> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { traineeCodeLedger } = await import("../drizzle/schema");
  const { sql } = await import("drizzle-orm");
  // Batch 7 fix: execute() resolves to [rows, fields] — the old code read it as the rows, so maxNum was
  // always undefined → every allocation computed T-1, collided, and finally failed.
  const [row] = rowsOf<{ maxNum: number | string | null }>(await db.execute(sql`
    SELECT MAX(CAST(SUBSTRING(code, 3) AS UNSIGNED)) AS maxNum
    FROM ${traineeCodeLedger}
    WHERE code REGEXP '^T-[0-9]{1,4}$'
  `));
  let n = Number(row?.maxNum ?? 0) + 1;
  for (let guard = 0; guard < 5000; guard++, n++) {
    const code = `T-${n}`;
    if (!(await traineeCodeInUse(code))) return code;
  }
  throw new Error("Could not find a free agent ID");
}

/** Codes present in ANY table (defensive — the ledger should already cover them after 0021). */
async function traineeCodeInUse(code: string): Promise<boolean> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { workforceAgents, agentCredentials, batchCandidates, traineeCodeLedger } = await import("../drizzle/schema");
  const [[a], [b], [c], [l]] = await Promise.all([
    db.select({ x: workforceAgents.id }).from(workforceAgents).where(eq(workforceAgents.traineeCode, code)).limit(1),
    db.select({ x: agentCredentials.id }).from(agentCredentials).where(eq(agentCredentials.traineeCode, code)).limit(1),
    db.select({ x: batchCandidates.id }).from(batchCandidates).where(eq(batchCandidates.traineeCode, code)).limit(1),
    db.select({ x: traineeCodeLedger.code }).from(traineeCodeLedger).where(eq(traineeCodeLedger.code, code)).limit(1),
  ]);
  return !!(a || b || c || l);
}

/**
 * Allocate a brand-new agent ID and record it in the ledger atomically.
 * `candidateId` may be null (Operations "Generate" before a candidate is picked).
 */
export async function allocateTraineeCode(candidateId: number | null, source: string): Promise<string> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { traineeCodeLedger } = await import("../drizzle/schema");
  // Sequential: get MAX+1, attempt insert. On a PK collision (concurrent race)
  // re-query MAX and increment — converges in O(contention) retries.
  for (let attempt = 0; attempt < 50; attempt++) {
    const code = await nextTraineeCode();
    try {
      await db.insert(traineeCodeLedger).values({ code, candidateId, source, assignedAt: Date.now() });
      return code; // PK insert succeeded → ours, exclusively
    } catch (e) {
      const err = e as { code?: string; errno?: number; cause?: { code?: string; errno?: number } };
      const dup = err?.code === "ER_DUP_ENTRY" || err?.errno === 1062 || err?.cause?.code === "ER_DUP_ENTRY" || err?.cause?.errno === 1062;
      if (!dup) throw e; // real failure (e.g. migration 0021 not applied) — surface it
      /* lost a race on the PK — re-query MAX and try again */
    }
  }
  throw new TRPCError({ code: "CONFLICT", message: "Could not allocate a unique agent ID — please try again" });
}

/**
 * Make sure `code` may be used for `candidateId` (promotion from Training / Operations create).
 * Accepts: a ledger row with no owner or the same candidate (claims it); a legacy code not in the ledger
 * (records it). Rejects a code owned by a different candidate or already released.
 */
export async function reserveTraineeCode(code: string, candidateId: number | null, source: string): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { traineeCodeLedger, workforceAgents, agentCredentials, batchCandidates } = await import("../drizzle/schema");
  // Batch 73 (owner rule 16 Dec 2026): a staff code is NEVER reused — not after a delete, not by a look-alike.
  // 1. The code must be written exactly as the Hub writes it (no spaces, capitals): "t-35" and "T-35 " are not new IDs.
  if (code !== code.trim() || code !== code.toUpperCase() || /\s/.test(code)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `"${code}" is not written the way agent IDs are (like T-123: capitals, no spaces). Use the ID the Hub generated.` });
  }
  // 2. A look-alike of a code that was ever issued (different capitals or spaces) is the same code to a person.
  const twins = rowsOf<{ code: string }>(await db.execute(sql`SELECT code FROM ${traineeCodeLedger} WHERE UPPER(TRIM(code)) = ${code} AND code <> ${code} LIMIT 1`));
  if (twins[0]) throw new TRPCError({ code: "CONFLICT", message: `Agent ID ${code} is the same as "${twins[0].code}", which was already issued. Agent IDs are never reused — generate a new one.` });
  const [row] = await db.select().from(traineeCodeLedger).where(eq(traineeCodeLedger.code, code)).limit(1);
  // 3. Someone else already carries this code anywhere in the Hub (records from before the ledger existed).
  const elsewhere = [
    ...(await db.select({ candidateId: workforceAgents.candidateId }).from(workforceAgents).where(eq(workforceAgents.traineeCode, code)).limit(5)),
    ...(await db.select({ candidateId: agentCredentials.candidateId }).from(agentCredentials).where(eq(agentCredentials.traineeCode, code)).limit(5)),
    ...(await db.select({ candidateId: batchCandidates.candidateId }).from(batchCandidates).where(eq(batchCandidates.traineeCode, code)).limit(5)),
  ].filter(r => r.candidateId != null && r.candidateId !== 0 && r.candidateId !== candidateId);
  if (elsewhere.length) throw new TRPCError({ code: "CONFLICT", message: `Agent ID ${code} already belongs to another person. Agent IDs are never reused — generate a new one.` });
  if (!row) {
    await db.insert(traineeCodeLedger).values({ code, candidateId, source, assignedAt: Date.now() });
    return;
  }
  if (row.releasedAt) throw new TRPCError({ code: "BAD_REQUEST", message: `Agent ID ${code} was retired and can never be reused — generate a new one.` });
  // 4. A code that belongs to a person cannot be claimed by a request that names nobody, or somebody else.
  if (row.candidateId != null && row.candidateId !== candidateId) {
    throw new TRPCError({ code: "CONFLICT", message: `Agent ID ${code} already belongs to another person. Agent IDs are never reused — generate a new one.` });
  }
  if (row.candidateId == null && candidateId != null) {
    await db.update(traineeCodeLedger).set({ candidateId }).where(eq(traineeCodeLedger.code, code));
  }
}

/** Retire a code forever (trainee regenerated, agent force-deleted). Never deletes the ledger row. */
export async function releaseTraineeCode(code: string | null | undefined): Promise<void> {
  if (!code) return;
  const db = await getDb();
  if (!db) return;
  const { traineeCodeLedger } = await import("../drizzle/schema");
  const [row] = await db.select({ code: traineeCodeLedger.code }).from(traineeCodeLedger).where(eq(traineeCodeLedger.code, code)).limit(1);
  if (row) await db.update(traineeCodeLedger).set({ releasedAt: Date.now() }).where(eq(traineeCodeLedger.code, code));
  else await db.insert(traineeCodeLedger).values({ code, candidateId: null, source: "released", assignedAt: Date.now(), releasedAt: Date.now() });
}

/**
 * Batch 7: sequential staff code for management/non-agent records: MGMT-1, MGMT-2, …
 * Legacy codes were "MGMT-" + 6 timestamp digits; only 1–5 digit codes count toward the sequence,
 * so the new numbers stay small and can never collide with a legacy one (the ledger PK guarantees it).
 */
export async function allocateManagementCode(): Promise<string> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { traineeCodeLedger } = await import("../drizzle/schema");
  const { sql } = await import("drizzle-orm");
  for (let attempt = 0; attempt < 50; attempt++) {
    const [row] = rowsOf<{ maxNum: number | string | null }>(await db.execute(sql`
      SELECT MAX(CAST(SUBSTRING(code, 6) AS UNSIGNED)) AS maxNum FROM ${traineeCodeLedger}
      WHERE code REGEXP '^MGMT-[0-9]{1,5}$'
    `));
    const code = `MGMT-${Number(row?.maxNum ?? 0) + 1}`;
    try {
      await db.insert(traineeCodeLedger).values({ code, candidateId: null, source: "management", assignedAt: Date.now() });
      return code;
    } catch (e) {
      const err = e as { code?: string; errno?: number; cause?: { code?: string; errno?: number } };
      const dup = err?.code === "ER_DUP_ENTRY" || err?.errno === 1062 || err?.cause?.code === "ER_DUP_ENTRY" || err?.cause?.errno === 1062;
      if (!dup) throw e;
    }
  }
  throw new Error("Could not allocate a staff code — please try again");
}

/** Legacy name kept for callers: allocates a new random ID (no owner yet). */
export async function generateUniqueTraineeCode(): Promise<string> {
  return allocateTraineeCode(null, "operations");
}

/**
 * THE single writer for salary settlement. Keeps workforce_agents.salarySettled,
 * settledAt and exit_process.settlementDone in step, in one transaction, and
 * CREATES the exit row when missing (scheduled leavers used to hit an
 * UPDATE-only mirror that silently did nothing, so archive refused forever).
 */
export async function settleAgent(traineeCode: string, settled: boolean): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const { workforceAgents, exitProcess } = await import("../drizzle/schema");
  const now = Date.now();
  await db.transaction(async (tx) => {
    const [ag] = await tx.select({ id: workforceAgents.id }).from(workforceAgents)
      .where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
    if (!ag) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
    await tx.update(workforceAgents)
      .set({ salarySettled: settled, settledAt: settled ? now : null })
      .where(eq(workforceAgents.traineeCode, traineeCode));
    const [ex] = await tx.select({ id: exitProcess.id }).from(exitProcess)
      .where(eq(exitProcess.traineeCode, traineeCode)).limit(1);
    if (ex) {
      await tx.update(exitProcess).set({ settlementDone: settled, updatedAt: now })
        .where(eq(exitProcess.traineeCode, traineeCode));
    } else {
      await tx.insert(exitProcess).values({ traineeCode, settlementDone: settled, updatedAt: now });
    }
  });
}

// ─── CRDTS archive + effective-dated separations ────────────────────────────
// Tables keyed by CRDTS whose history must be relabeled when a number is freed.
/** Batch 6 item 13: history that is attributed by workforceAgentId and must never be relabelled. */
const FINANCIAL_HISTORY_TABLES = new Set(["payrollRecords", "payrollAdjustments"]);

/**
 * Batch 6 item 13: the immutable owner (workforce_agents.id) a new history row belongs to.
 *  1. an explicit agent/trainee code that exists → that agent;
 *  2. otherwise the ONE non-leaver who currently holds any of the row's dialer ids;
 *  3. otherwise the ONE agent whose crdts field holds the exact (possibly archived) label;
 * ambiguous or unknown → null (never guess).
 */
export async function resolveWorkforceAgentIdForWrite(crdtsRaw: string | null | undefined, agentCode?: string | null, exec?: DbExec, periodKey?: string | null): Promise<number | null> {
  const db = exec ?? await getDb();
  if (!db) return null;
  const { workforceAgents, crdtsArchive } = await import("../drizzle/schema");
  const code = String(agentCode ?? "").trim();
  if (code) {
    const [byCode] = await db.select({ id: workforceAgents.id }).from(workforceAgents).where(eq(workforceAgents.traineeCode, code)).limit(1);
    if (byCode) return byCode.id;
  }
  const raw = String(crdtsRaw ?? "").trim();
  if (!raw) return null;
  const entries = crdtsCandidates(raw).filter(e => !e.includes(",")); // individual ids (the full string is also a candidate)
  // Batch 74 (engineering audit M1): ONE rule. Salary rows are owned exactly the way commission, dialer and quality
  // rows are — by whoever held the number during the row's period. An undated row on a reused number, a period two
  // people share, or a gap between two people has no owner: null, never a guess.
  const ownership = await import("./crdtsOwnership");
  const snap = await ownership.loadSnapshot(db);
  const period = ownership.periodDays(periodKey);
  const owners = new Set<number>();
  for (const e of entries.length ? entries : [raw]) {
    const num = ownership.bareNumber(e);
    const { holders, ghosts } = ownership.holdersIn(snap, num);
    if (e !== num) { // an archived label names its one holder
      const named = holders.filter(h => h.label === e);
      if (named.length !== 1) return null;
      owners.add(named[0]!.agentId); continue;
    }
    const everyone = holders.concat(ghosts);
    if (!everyone.length) return null;
    const own = ownership.ownerForPeriod(num, everyone, period);
    if (own.workforceAgentId == null) return null;
    owners.add(own.workforceAgentId);
  }
  return owners.size === 1 ? Array.from(owners)[0]! : null;
}

/** [start, end) of the period a history row covers: "YYYY-MM" = the 26th→25th pay cycle, "YYYY-MM-DD" = that day. */
export function periodSpanMs(periodKey: string | null | undefined): { start: number; end: number } | null {
  const k = String(periodKey ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(k)) { const s0 = Date.parse(`${k}T00:00:00Z`); return Number.isFinite(s0) ? { start: s0, end: s0 + 86_400_000 } : null; }
  if (/^\d{4}-\d{2}$/.test(k)) {
    const [y, m] = k.split("-").map(Number) as [number, number];
    return { start: Date.UTC(y, m - 2, 26), end: Date.UTC(y, m - 1, 26) };
  }
  return null;
}

/** The one workforce agent whose crdts field holds exactly these entries (null if none or several). */
export async function workforceIdForCrdtsField(crdts: string): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;
  const { workforceAgents } = await import("../drizzle/schema");
  const want = crdtsCandidates(crdts).filter(e => !e.includes(","));
  const rows = await db.select({ id: workforceAgents.id, crdts: workforceAgents.crdts }).from(workforceAgents).where(isNotNull(workforceAgents.crdts));
  const hits = rows.filter(r => want.length > 0 && want.every(w => crdtsCandidates(String(r.crdts)).includes(w)));
  return hits.length === 1 ? hits[0]!.id : null;
}

const CRDTS_DATA_TABLES = [
  "payrollRecords", "coachingSessions", "agentViolations", "agentPerformance",
  "adherenceLog", "qualityLog", "cycleStats", "cycleDeductions", "cycleOT",
  "clientLogouts", "commissions", "commissionLeaderboard", "payrollAdjustments",
  "trainerSalaries",
  // Batch 73: these three were never moved when someone left, so they followed the number to its next holder.
  "agentQualityFlags", "coachingCases", "academyAssignments",
];
/** The column a table keeps the dialer number in (one table calls it agentCrdts). */
const crdtsColumnOf = (tbl: any) => tbl?.crdts ?? tbl?.agentCrdts;

/**
 * Auto-archive an agent's CRDTS. Each of the agent's numbers (comma-split) is
 * renamed "114063" -> "114063 (1)" across workforce_agents AND every history
 * table, freeing the bare number for whoever the client assigns it to next.
 * Idempotent: numbers already suffixed "(n)" are left as-is.
 * Runs in ONE transaction: a crash can no longer leave history half-renamed.
 */
export async function archiveAgentCrdts(traineeCode: string, exec?: DbExec): Promise<void> {
  const db = exec ?? await getDb();
  if (!db) return;
  const schema = await import("../drizzle/schema");
  const { workforceAgents } = schema;
  const row = await db.select({ crdts: workforceAgents.crdts, id: workforceAgents.id })
    .from(workforceAgents).where(eq(workforceAgents.traineeCode, traineeCode)).limit(1);
  const raw = row[0]?.crdts;
  const leaverId = row[0]?.id ?? null;
  if (!raw) return;
  const nums = String(raw).split(",").map(x => x.trim()).filter(Boolean);
  // Batch 40: inside a caller's transaction the work joins it; on its own it still opens one.
  const run = async (tx: DbExec) => {
    const newNums: string[] = [];
    for (const num of nums) {
      if (/\(\d+\)\s*$/.test(num)) { newNums.push(num); continue; } // already archived
      let k = 1, label = `${num} (1)`;
      // find a free suffix (avoid clashing with an existing archived label)
      // eslint-disable-next-line no-constant-condition
      while (true) {
        label = `${num} (${k})`;
        const hit = await tx.select({ id: workforceAgents.id })
          .from(workforceAgents).where(eq(workforceAgents.crdts, label)).limit(1);
        if (!hit[0]) break;
        k++;
      }
      for (const t of CRDTS_DATA_TABLES) {
        const tbl: any = (schema as any)[t];
        const col = crdtsColumnOf(tbl);
        if (!tbl || !col) continue;
        // Batch 6 item 13: attribute the leaver's history to their IMMUTABLE workforce id while we still
        // know who held the number — before it can be reused.
        if (tbl.workforceAgentId && leaverId != null) {
          await tx.update(tbl).set({ workforceAgentId: leaverId }).where(and(eq(col, num), isNull(tbl.workforceAgentId)));
        }
        // Financial history is NEVER relabelled any more: payslips, payroll and adjustments resolve
        // ownership by workforceAgentId. Operational tables still get the legacy "(k)" label until
        // their reads are moved to workforceAgentId (documented in the Batch 6 report).
        if (FINANCIAL_HISTORY_TABLES.has(t)) continue;
        // A record already tied to SOMEONE ELSE is not the leaver's and is left for its owner.
        await tx.update(tbl).set({ [col.name]: label }).where(tbl.workforceAgentId && leaverId != null
          ? and(eq(col, num), or(isNull(tbl.workforceAgentId), eq(tbl.workforceAgentId, leaverId)))
          : eq(col, num));
      }
      newNums.push(label);
    }
    await tx.update(workforceAgents).set({ crdts: newNums.join(", "), updatedAt: new Date() })
      .where(eq(workforceAgents.traineeCode, traineeCode));
  };
  if (exec) await run(exec);
  else await (db as DbExec).transaction(async (tx) => run(tx as unknown as DbExec));
}

const TERMINAL_AGENT_STATUSES = ["resigned", "terminated", "blacklisted"];

/** Comma-aware: does a workforce crdts field ("114063, 114099 (1)") contain `entry` exactly? */
function crdtsFieldHas(field: string | null | undefined, entry: string): boolean {
  if (!field) return false;
  return String(field).split(",").map(x => x.trim()).some(x => x === entry);
}

/**
 * Resolve the CRDTS a payroll/commission/adjustment row should be WRITTEN under.
 * Sheets always carry the bare number ("114063"), but after a leaver's last day
 * their history is archived under "114063 (k)". Without this, a leaver's FINAL
 * month (uploaded after their exit) lands on the bare number — orphaned, or
 * credited to the number's next holder.
 *  1. If the row names the agent (trainee code) and that agent holds an archived
 *     label for this number, the money is theirs → their label.
 *  2. If a non-terminal agent currently holds the bare number → bare number.
 *  3. If only archived holders exist → the most recent label (highest suffix).
 *  4. Otherwise → bare number, unchanged.
 */
export async function resolveCrdtsForWrite(crdtsRaw: string, agentCode?: string | null, exec?: DbExec): Promise<string> {
  const num = (crdtsRaw ?? "").trim();
  if (!num || /\(\d+\)\s*$/.test(num)) return num; // empty, or caller already passed a label
  // Inside a transaction the caller MUST pass its tx: opening a second pool
  // connection from within an open transaction can exhaust the pool and hang.
  const db = exec ?? await getDb();
  if (!db) return num;
  const { workforceAgents } = await import("../drizzle/schema");
  const rows = await db.select({ traineeCode: workforceAgents.traineeCode, crdts: workforceAgents.crdts, agentStatus: workforceAgents.agentStatus })
    .from(workforceAgents).where(sql`${workforceAgents.crdts} LIKE ${"%" + num + "%"}`);
  const esc = num.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const labelRe = new RegExp(`^${esc} \\((\\d+)\\)$`);
  const labelsOf = (field: string | null) => String(field ?? "").split(",").map(x => x.trim())
    .map(x => { const m = labelRe.exec(x); return m ? { label: x, k: Number(m[1]) } : null; })
    .filter((x): x is { label: string; k: number } => !!x);
  if (agentCode) {
    const own = rows.find(r => r.traineeCode === agentCode);
    const ownLabels = own ? labelsOf(own.crdts) : [];
    if (ownLabels.length) return ownLabels.sort((a, b) => b.k - a.k)[0].label;
  }
  const activeHolder = rows.find(r => crdtsFieldHas(r.crdts, num) && !TERMINAL_AGENT_STATUSES.includes(r.agentStatus ?? ""));
  if (activeHolder) return num;
  const archived = rows.flatMap(r => labelsOf(r.crdts));
  if (archived.length) return archived.sort((a, b) => b.k - a.k)[0].label;
  return num;
}

/**
 * Batch 73 (owner rule 16 Dec 2026): an uploaded file always carries the BARE dialer number. Each row is filed under
 * whoever held that number on the row's own date — the present holder from their first day, a previous holder's label
 * before that — so a file uploaded after a hand-over can never put one person's figures on another.
 */
export async function fileRowsByOwner<T extends { crdts?: string | null }>(rows: T[], periodOf: (row: T) => string | null | undefined, exec?: DbExec): Promise<T[]> {
  const db = exec ?? await getDb();
  if (!db || rows.length === 0) return rows;
  const { makeOwnerResolver } = await import("./crdtsOwnership");
  const file = await makeOwnerResolver(db, rows.map(r => String(r.crdts ?? "")).filter(Boolean));
  return rows.map(r => {
    if (!r.crdts) return r;
    const own = file(r.crdts, periodOf(r));
    return { ...r, crdts: own.crdts, ...(own.workforceAgentId != null ? { workforceAgentId: own.workforceAgentId } : {}) };
  });
}

/** Schedule a resignation for a future effective date. The agent stays fully
 *  active (login + headcount) until that date; processDueSeparations applies it. */
export async function scheduleResignation(agentCode: string, effectiveDate: string, reason: string, adminName: string, exec?: DbExec) {
  const db = exec ?? await getDb();
  if (!db) throw new Error("Database not available");
  const { agentSeparations, workforceAgents } = await import("../drizzle/schema");
  const ag = await db.select({ id: workforceAgents.id })
    .from(workforceAgents).where(eq(workforceAgents.traineeCode, agentCode)).limit(1);
  if (!ag[0]) throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });
  const now = Date.now();
  // M-06: use Cairo local midnight (UTC+2, Egypt has no DST since 2011), not UTC.
  // F18: end of the effective date in REAL Cairo time (UTC+3 in summer since DST returned in 2023).
  const { businessDayEndMs } = await import("./_core/time");
  const effectiveAt = businessDayEndMs(effectiveDate);
  // replace any existing pending schedule for this agent
  await db.delete(agentSeparations)
    .where(and(eq(agentSeparations.agentCode, agentCode), isNull(agentSeparations.appliedAt)));
  await db.insert(agentSeparations).values({
    agentCode, type: "resignation_request", reason, lastWorkingDay: effectiveDate,
    requestedAt: now, effectiveAt, approvedBy: adminName, approvedAt: now, appliedAt: null,
  });
  if (effectiveAt <= now && !exec) await processDueSeparations(); // transaction caller applies due dates after commit
  return { effectiveAt };
}

/** Cancel a pending (not-yet-effective) scheduled separation. */
export async function cancelScheduledSeparation(agentCode: string) {
  const db = await getDb();
  if (!db) return;
  const { agentSeparations } = await import("../drizzle/schema");
  await db.delete(agentSeparations)
    .where(and(eq(agentSeparations.agentCode, agentCode), isNull(agentSeparations.appliedAt)));
}

/** The pending scheduled separation for an agent (if any), else null. */
export async function getPendingSeparationForAgent(agentCode: string) {
  const db = await getDb();
  if (!db) return null;
  const { agentSeparations } = await import("../drizzle/schema");
  const rows = await db.select().from(agentSeparations)
    .where(and(eq(agentSeparations.agentCode, agentCode), isNull(agentSeparations.appliedAt)))
    .orderBy(desc(agentSeparations.effectiveAt)).limit(1);
  return rows[0] ?? null;
}

/** Apply every scheduled separation whose effective date has arrived. Called
 *  lazily from admin reads, so leavers drop out exactly on their effective day.
 *  Full cascade — the same one the on-spot path runs: status, portal access,
 *  settlement queue, exit checklist row, session revoke, candidate label,
 *  CRDTS archive. The appliedAt CLAIM comes first, so two concurrent lazy
 *  callers can never double-process a row. */
export async function processDueSeparations(): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const { agentSeparations, workforceAgents, agentCredentials, exitProcess } = await import("../drizzle/schema");
  const now = Date.now();
  const due = await db.select().from(agentSeparations).where(and(
    isNull(agentSeparations.appliedAt),
    isNotNull(agentSeparations.effectiveAt),
    lte(agentSeparations.effectiveAt, now),
  ));
  let count = 0;
  for (const sep of due) {
    // Batch 40: the claim and the whole cascade are ONE transaction. If anything fails the claim is rolled back
    // with it, so the next run retries from a clean state — nothing is left half-applied, and there is no
    // separate "release the claim" step that could itself fail.
    try {
      const applied = await db.transaction(async (tx0) => {
        const tx = tx0 as unknown as DbExec;
        // Claim the row: only the caller that flips appliedAt runs the cascade.
        const claim = await tx.update(agentSeparations).set({ appliedAt: now })
          .where(and(eq(agentSeparations.id, sep.id), isNull(agentSeparations.appliedAt)));
        const claimed = (claim as unknown as [{ affectedRows?: number }])[0]?.affectedRows
          ?? (claim as { rowsAffected?: number }).rowsAffected ?? 1;
        if (!claimed) return false;
        const [ag] = await tx.select({ candidateId: workforceAgents.candidateId, agentStatus: workforceAgents.agentStatus })
          .from(workforceAgents).where(eq(workforceAgents.traineeCode, sep.agentCode)).for("update").limit(1);
        // Batch 10 (DATA-02): someone who already left (terminated / blacklisted / resigned on the spot) is never
        // re-separated — that turned "terminated" into "resigned" and re-opened a settled salary.
        if (!ag || ["resigned", "terminated", "blacklisted"].includes(ag.agentStatus ?? "")) return false;
        const terminated = sep.type === "termination";
        await applySeparationCascade(tx, {
          agentCode: sep.agentCode, candidateId: ag.candidateId ?? null, status: terminated ? "terminated" : "resigned", now,
          checklist: { mode: "due", exitType: terminated ? "termination" : "resignation", lastWorkingDay: sep.lastWorkingDay ?? null },
        });
        return true;
      });
      if (applied) { await forgetAgentSession(sep.agentCode); count++; }
    } catch (err) {
      console.error("[separations] cascade failed for", sep.agentCode, err);
    }
  }
  return count;
}

// ─── Agent Contracts ──────────────────────────────────────────────────────────

export async function upsertAgentContract(data: {
  traineeCode: string;
  contractType: "permanent" | "fixed_term" | "freelance";
  startDate?: string | null;
  endDate?: string | null;
  probationEndDate?: string | null;
  isMedicallyInsured: boolean;
  isSociallyInsured: boolean;
  notes?: string | null;
  actorName: string;
}) {
  const db = await getDb();
  if (!db) return;
  const { agentContracts } = await import("../drizzle/schema");
  const now = Date.now();
  const existing = await db.select({ id: agentContracts.id })
    .from(agentContracts)
    .where(eq(agentContracts.traineeCode, data.traineeCode))
    .limit(1);
  if (existing[0]) {
    await db.update(agentContracts).set({
      contractType: data.contractType,
      startDate: data.startDate ?? null,
      endDate: data.endDate ?? null,
      probationEndDate: data.probationEndDate ?? null,
      isMedicallyInsured: data.isMedicallyInsured,
      isSociallyInsured: data.isSociallyInsured,
      notes: data.notes ?? null,
      updatedBy: data.actorName,
      updatedAt: now,
    }).where(eq(agentContracts.traineeCode, data.traineeCode));
  } else {
    await db.insert(agentContracts).values({
      traineeCode: data.traineeCode,
      contractType: data.contractType,
      startDate: data.startDate ?? null,
      endDate: data.endDate ?? null,
      probationEndDate: data.probationEndDate ?? null,
      isMedicallyInsured: data.isMedicallyInsured,
      isSociallyInsured: data.isSociallyInsured,
      notes: data.notes ?? null,
      createdBy: data.actorName,
      updatedBy: data.actorName,
      createdAt: now,
      updatedAt: now,
    });
  }
  // Mirror onto workforce_agents so the Dashboard compliance cards and the hourly
  // probation / contract-expiry jobs (which read these columns) stay in step.
  {
    const { workforceAgents } = await import("../drizzle/schema");
    const todayKey = _businessDateKey(); // Cairo — same clock the hourly job that CLEARS the flag uses
    await db.update(workforceAgents).set({
      contractStartDate: data.startDate ?? null,
      contractEndDate: data.endDate ?? null,
      probationEndDate: data.probationEndDate ?? null,
      isOnProbation: !!(data.probationEndDate && data.probationEndDate >= todayKey),
      contractSigned: true,
    }).where(eq(workforceAgents.traineeCode, data.traineeCode));
  }
}

export async function getContractByCode(traineeCode: string) {
  const db = await getDb();
  if (!db) return null;
  const { agentContracts } = await import("../drizzle/schema");
  const rows = await db.select().from(agentContracts)
    .where(eq(agentContracts.traineeCode, traineeCode))
    .limit(1);
  return rows[0] ?? null;
}

export async function getAgentClientName(traineeCode: string): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const { workforceAgents, campaigns, clients } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const rows = await db
    .select({ clientName: clients.name })
    .from(workforceAgents)
    .innerJoin(campaigns, eq(workforceAgents.campaignId, campaigns.id))
    .innerJoin(clients, eq(campaigns.clientId, clients.id))
    .where(eq(workforceAgents.traineeCode, traineeCode))
    .limit(1);
  return rows[0]?.clientName ?? null;
}

export async function listAllContracts() {
  const db = await getDb();
  if (!db) return [];
  const { agentContracts, workforceAgents } = await import("../drizzle/schema");
  return db.select({
    id: agentContracts.id,
    traineeCode: agentContracts.traineeCode,
    contractType: agentContracts.contractType,
    startDate: agentContracts.startDate,
    endDate: agentContracts.endDate,
    probationEndDate: agentContracts.probationEndDate,
    isMedicallyInsured: agentContracts.isMedicallyInsured,
    isSociallyInsured: agentContracts.isSociallyInsured,
    notes: agentContracts.notes,
    createdBy: agentContracts.createdBy,
    updatedBy: agentContracts.updatedBy,
    updatedAt: agentContracts.updatedAt,
    alias: workforceAgents.alias,
    fullName: workforceAgents.fullName,
    campaignId: workforceAgents.campaignId,
    agentStatus: workforceAgents.agentStatus,
  }).from(agentContracts)
    .leftJoin(workforceAgents, eq(agentContracts.traineeCode, workforceAgents.traineeCode));
}

// ─── Agent Advances (سلفة) ───────────────────────────────────────────────────

export async function createAdvance(input: {
  traineeCode: string;
  amountEgp: string;
  issuedDate: string;
  reason?: string | null;
  deductCycle?: string | null;
  notes?: string | null;
  createdBy?: string | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const { agentAdvances } = await import("../drizzle/schema");
  const now = Date.now();
  const { workforceAgents: _waAdv } = await import("../drizzle/schema");
  const [_advOwner] = await db.select({ id: _waAdv.id }).from(_waAdv).where(eq(_waAdv.traineeCode, input.traineeCode)).limit(1);
  await db.insert(agentAdvances).values({
    workforceAgentId: _advOwner?.id ?? null, // Batch 6 item 13
    traineeCode: input.traineeCode,
    amountEgp:   input.amountEgp,
    issuedDate:  input.issuedDate,
    reason:      input.reason ?? null,
    status:      "pending",
    deductCycle: input.deductCycle ?? null,
    notes:       input.notes ?? null,
    createdBy:   input.createdBy ?? null,
    createdAt:   now,
    updatedAt:   now,
  });
}

export async function listAdvances(traineeCode?: string) {
  const db = await getDb();
  if (!db) return [];
  const { agentAdvances, workforceAgents } = await import("../drizzle/schema");
  const { eq, desc } = await import("drizzle-orm");
  const query = db
    .select({
      id:          agentAdvances.id,
      traineeCode: agentAdvances.traineeCode,
      amountEgp:   agentAdvances.amountEgp,
      issuedDate:  agentAdvances.issuedDate,
      reason:      agentAdvances.reason,
      status:      agentAdvances.status,
      deductCycle: agentAdvances.deductCycle,
      deductedAt:  agentAdvances.deductedAt,
      notes:       agentAdvances.notes,
      createdBy:   agentAdvances.createdBy,
      createdAt:   agentAdvances.createdAt,
      alias:       workforceAgents.alias,
      fullName:    workforceAgents.fullName,
    })
    .from(agentAdvances)
    .leftJoin(workforceAgents, eq(agentAdvances.traineeCode, workforceAgents.traineeCode))
    .orderBy(desc(agentAdvances.createdAt));
  if (traineeCode) {
    return query.where(eq(agentAdvances.traineeCode, traineeCode));
  }
  return query;
}

/**
 * Tag an advance as deducted. Batch 34 (owner decision 23 Nov 2026): this is a TAG ONLY. It never creates a
 * payroll deduction and never changes what anyone is owed or paid. A pending advance shows as an alarm on the
 * employee's Payroll row; the person running payroll makes the deduction by hand and then tags the advance here,
 * which clears the alarm. A non-pending advance is refused, so it cannot be tagged twice.
 */
export async function deductAdvance(id: number, deductCycle: string, actorName: string, actorRole?: string | null) {
  void actorName;
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const { agentAdvances, workforceAgents } = await import("../drizzle/schema");
  await db.transaction(async (tx) => {
    const [adv] = await tx.select().from(agentAdvances).where(eq(agentAdvances.id, id)).for("update").limit(1);
    if (!adv) throw new TRPCError({ code: "NOT_FOUND", message: "Advance not found" });
    if (adv.status !== "pending") throw new TRPCError({ code: "CONFLICT", message: `Advance is already ${adv.status}.` });
    const [person] = adv.workforceAgentId != null
      ? await tx.select({ id: workforceAgents.id }).from(workforceAgents).where(eq(workforceAgents.id, adv.workforceAgentId)).limit(1)
      : await tx.select({ id: workforceAgents.id }).from(workforceAgents).where(eq(workforceAgents.traineeCode, adv.traineeCode)).limit(1);
    // Management staff pay is handled by HR and the owner only (Batch 31) — that includes tagging their advances.
    if (person) await assertManagementPayAllowed(actorRole, { workforceAgentId: person.id }, tx as unknown as DbExec);
    await tx.update(agentAdvances)
      .set({ status: "deducted", deductCycle, deductedAt: Date.now(), updatedAt: Date.now(), workforceAgentId: adv.workforceAgentId ?? person?.id ?? null })
      .where(eq(agentAdvances.id, id));
  });
}
export async function cancelAdvance(id: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const { agentAdvances } = await import("../drizzle/schema");
  const { eq, and } = await import("drizzle-orm");
  const res = await db.update(agentAdvances)
    .set({ status: "cancelled", updatedAt: Date.now() })
    .where(and(eq(agentAdvances.id, id), eq(agentAdvances.status, "pending")));
  const affected = (res as unknown as [{ affectedRows?: number }])[0]?.affectedRows ?? (res as { rowsAffected?: number }).rowsAffected ?? 0;
  if (!affected) throw new TRPCError({ code: "CONFLICT", message: "Only a pending advance can be cancelled." });
}

// ─── Contracts (existing) ─────────────────────────────────────────────────────

/** Active workforce agents that do NOT yet have a contract row. */
export async function listAgentsWithoutContracts() {
  const db = await getDb();
  if (!db) return [];
  const { workforceAgents, agentContracts } = await import("../drizzle/schema");
  const { notInArray } = await import("drizzle-orm");
  const contracted = await db.select({ tc: agentContracts.traineeCode }).from(agentContracts);
  const contractedCodes = contracted.map(r => r.tc);
  const cols = {
    traineeCode: workforceAgents.traineeCode,
    alias: workforceAgents.alias,
    fullName: workforceAgents.fullName,
    campaignId: workforceAgents.campaignId,
  };
  if (contractedCodes.length === 0) {
    return db.select(cols).from(workforceAgents).where(eq(workforceAgents.agentStatus, "active"));
  }
  return db.select(cols).from(workforceAgents).where(
    and(eq(workforceAgents.agentStatus, "active"), notInArray(workforceAgents.traineeCode, contractedCodes))
  );
}

// ─── Leave: the ONE decision path ─────────────────────────────────────────────

export type LeaveDecisionInput = {
  id: number;
  decision: "approved" | "rejected";
  /** casual/annual deduct the matching balance; unpaid (sick, emergency, unpaid PTO) deducts nothing. */
  leaveType?: "casual" | "annual" | "unpaid";
  decidedBy: string;
  /** Default yearly allowance used when an agent has no balance row yet. */
  defaults?: { casualTotal: number; annualTotal: number };
};

/**
 * Approve or reject a leave request atomically:
 *   pending-check → (approve) balance-check → update request + balance in ONE transaction.
 * Also mirrors the decision back to the agent_requests row it came from, if any.
 * Throws TRPC-style errors ({ code, message }) that callers re-wrap.
 */
export async function decideLeaveRequest(input: LeaveDecisionInput) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  const { leaveRequests, leaveBalances, agentRequests } = await import("../drizzle/schema");
  const fail = (code: string, message: string) => new TRPCError({ code: code as "BAD_REQUEST", message });

  if (input.decision === "approved" && !input.leaveType) {
    throw fail("BAD_REQUEST", "Pick the leave type (casual/annual) before approving");
  }

  return db.transaction(async (tx) => {
    const [req] = await tx.select().from(leaveRequests).where(eq(leaveRequests.id, input.id)).for("update");
    if (!req) throw fail("NOT_FOUND", "Request not found");
    if (req.status !== "pending") throw fail("BAD_REQUEST", `This request was already ${req.status}.`);

    const now = Date.now();
    if (input.decision === "approved" && input.leaveType && input.leaveType !== "unpaid") {
      // F13: each day is debited to the balance of the year it is TAKEN in (Dec 31 → Dec, Jan 1 → Jan).
      const { leaveDaysByYear } = await import("./leaveDates");
      const isCasual = input.leaveType === "casual";
      const label = isCasual ? "casual" : "annual";
      for (const [year, daysThisYear] of Array.from(leaveDaysByYear(req).entries()).sort((a, b) => a[0] - b[0])) {
        const [bal] = await tx.select().from(leaveBalances)
          .where(and(eq(leaveBalances.traineeCode, req.traineeCode), eq(leaveBalances.year, year))).for("update");
        if (bal) {
          const available = isCasual ? bal.casualTotal - bal.casualUsed : bal.annualTotal - bal.annualUsed;
          if (available < daysThisYear) {
            throw fail("BAD_REQUEST", `Insufficient ${label} leave balance for ${year}. Available: ${available} day(s), requested: ${daysThisYear} day(s).`);
          }
          // Batch 56 (re-audit N06): a late approval for a year whose unused days were already carried forward
          // would spend the same days twice. Refuse it, and say what to do.
          if (!isCasual) {
            const carriedOut = await carriedDays(tx as unknown as DbExec, req.traineeCode, year);
            const { ledgerProblem } = await import("../shared/leaveCarryOver");
            const problem = ledgerProblem({ year, annualTotal: bal.annualTotal, annualUsed: bal.annualUsed + daysThisYear, carriedOut, carriedIn: 0 });
            if (problem) throw fail("BAD_REQUEST", problem);
          }
          await tx.update(leaveBalances)
            .set(isCasual ? { casualUsed: bal.casualUsed + daysThisYear, updatedAt: now } : { annualUsed: bal.annualUsed + daysThisYear, updatedAt: now })
            .where(eq(leaveBalances.id, bal.id));
        } else {
          const d = input.defaults ?? { casualTotal: 0, annualTotal: 0 };
          const available = isCasual ? d.casualTotal : d.annualTotal;
          if (available < daysThisYear) {
            throw fail("BAD_REQUEST", `No ${label} leave balance on file for ${year}. Set the agent's balance first.`);
          }
          await tx.insert(leaveBalances).values({
            traineeCode: req.traineeCode, year,
            casualTotal: d.casualTotal, annualTotal: d.annualTotal,
            casualUsed: isCasual ? daysThisYear : 0, annualUsed: isCasual ? 0 : daysThisYear,
            updatedAt: now,
          });
        }
      }
    }

    await tx.update(leaveRequests)
      .set({ status: input.decision, leaveType: input.leaveType ?? null, decidedBy: input.decidedBy, decidedAt: now })
      .where(eq(leaveRequests.id, input.id));

    // Mirror back to the request centre so the agent sees the outcome where they asked.
    if (req.agentRequestId) {
      await tx.update(agentRequests)
        .set({
          status: input.decision === "approved" ? "resolved" : "rejected",
          adminReply: `Leave ${input.decision}${input.leaveType ? ` (${input.leaveType})` : ""} by ${input.decidedBy}`,
        })
        .where(eq(agentRequests.id, req.agentRequestId));
    }
    return { ok: true as const, traineeCode: req.traineeCode, days: req.days, agentRequestId: req.agentRequestId ?? null };
  });
}

/**
 * Create a leave_requests row for an agent (optionally mirroring an agent_requests row).
 * Dates are YYYY-MM-DD; `days` defaults to the inclusive calendar span.
 */
/**
 * Cancel a leave request. A PENDING request just flips to rejected-style "cancelled".
 * An APPROVED casual/annual leave RE-CREDITS the days to the balance year it was
 * debited from — without this, cancelling kept the days burned forever.
 */
export async function cancelLeaveRequest(input: { id: number; cancelledBy: string; byAgent?: string }) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  const { leaveRequests, leaveBalances } = await import("../drizzle/schema");
  const fail = (code: string, message: string) => new TRPCError({ code: code as "BAD_REQUEST", message });
  return db.transaction(async (tx) => {
    const [req] = await tx.select().from(leaveRequests).where(eq(leaveRequests.id, input.id)).for("update");
    if (!req) throw fail("NOT_FOUND", "Request not found");
    if (input.byAgent && req.traineeCode !== input.byAgent) throw fail("FORBIDDEN", "Not your request");
    if (input.byAgent && req.status !== "pending") throw fail("BAD_REQUEST", "Only pending requests can be cancelled from the portal — ask HR.");
    if (req.status === "cancelled") throw fail("BAD_REQUEST", "Already cancelled");
    if (req.status === "rejected") throw fail("BAD_REQUEST", "Request was already rejected");
    const now = Date.now();
    if (req.status === "approved" && req.leaveType && req.leaveType !== "unpaid") {
      // F13: re-credit exactly what approval debited, year by year (same split function).
      const { leaveDaysByYear } = await import("./leaveDates");
      const isCasual = req.leaveType === "casual";
      for (const [year, daysThisYear] of Array.from(leaveDaysByYear(req).entries()).sort((a, b) => a[0] - b[0])) {
        const [bal] = await tx.select().from(leaveBalances)
          .where(and(eq(leaveBalances.traineeCode, req.traineeCode), eq(leaveBalances.year, year))).for("update");
        if (!bal) continue;
        await tx.update(leaveBalances)
          .set(isCasual
            ? { casualUsed: Math.max(0, bal.casualUsed - daysThisYear), updatedAt: now }
            : { annualUsed: Math.max(0, bal.annualUsed - daysThisYear), updatedAt: now })
          .where(eq(leaveBalances.id, bal.id));
      }
    }
    await tx.update(leaveRequests)
      .set({ status: "cancelled", decidedBy: input.cancelledBy, decidedAt: now })
      .where(eq(leaveRequests.id, input.id));
    // Mirror the cancellation to the linked Request-Center row, exactly like
    // decideLeaveRequest mirrors approve/reject. Without this the agent's
    // Request Center keeps showing "approved" (HR cancel) or keeps the request
    // open in the pending tile + Slack feed (agent cancel) — and resolving that
    // ghost later told the agent a no-longer-existing leave was "approved".
    if (req.agentRequestId) {
      const { agentRequests: arT } = await import("../drizzle/schema");
      await tx.update(arT)
        .set({
          status: "resolved",
          adminReply: input.byAgent
            ? "Request cancelled by the agent."
            : `Leave cancelled by ${input.cancelledBy}${req.status === "approved" ? " — the approved days were re-credited to the balance" : ""}.`,
          resolvedBy: input.cancelledBy,
          resolvedAt: now,
        })
        .where(eq(arT.id, req.agentRequestId));
    }
    return { ok: true as const, traineeCode: req.traineeCode, days: req.days, wasApproved: req.status === "approved" };
  });
}

/** Batch 56: annual days approved to carry OUT of `fromYear` for one employee (0 when none, or before the table exists). */
export async function carriedDays(exec: DbExec, traineeCode: string, fromYear: number): Promise<number> {
  const { leaveCarryOvers } = await import("../drizzle/schema");
  try {
    const rows = await exec.select({ days: leaveCarryOvers.days, traineeCode: leaveCarryOvers.traineeCode, fromYear: leaveCarryOvers.fromYear }).from(leaveCarryOvers)
      .where(and(eq(leaveCarryOvers.traineeCode, traineeCode), eq(leaveCarryOvers.fromYear, fromYear))).limit(1);
    // Batch 63: the answer is checked again here, so a row of another year can never be counted.
    const row = rows.find(r => r.traineeCode === traineeCode && r.fromYear === fromYear);
    return Number(row?.days ?? 0);
  } catch (error) {
    const { isMissingTable } = await import("./defaultTeam");
    if (isMissingTable(error, "leave_carry_overs")) return 0;
    throw error;
  }
}

type LeaveRequestRowInput = {
  traineeCode: string; requesterName?: string | null; startDate: string; endDate: string;
  days?: number; reason?: string | null; agentRequestId?: number | null;
  /** The EXACT dates requested (portal multi-date picker). When given, days =
   * number of distinct valid dates — NOT the calendar span. Mon+Fri selected is
   * 2 days, not 5. The dates themselves are validated and re-derive start/end,
   * so this is no more spoofable than the span: the dates ARE the request. */
  dates?: string[];
  /** Batch 63: other codes the SAME person's requests may be filed under (their old "STAFF-" code). */
  alsoCheckCodes?: string[];
};
/**
 * Batch 35 (audit A18): the overlap check and the insert are ONE locked step per employee. Two submissions for the
 * same person and date used to both read "no overlap" before either was saved. Every creation path comes through
 * here: inside the caller's transaction when there is one, otherwise in its own. The employee's workforce row is the
 * lock — the same row the time-tracking and payment paths serialize on. (A staff member with no workforce row has
 * nothing to lock and keeps the plain check.)
 */
export async function createLeaveRequestRow(input: LeaveRequestRowInput, exec?: DbExec) {
  // Batch 37 (A18): staff with no employee record request leave as "STAFF-<login id>". There is no workforce row to
  // lock for them, so two simultaneous requests both passed the overlap check. Lock their login row instead.
  const staffLogin = input.traineeCode.startsWith("STAFF-") ? input.traineeCode.slice("STAFF-".length) : null;
  const lockOwner = (tx: DbExec) => staffLogin
    ? tx.execute(sql`SELECT id FROM users WHERE openId = ${staffLogin} FOR UPDATE`)
    : tx.execute(sql`SELECT id FROM workforce_agents WHERE traineeCode = ${input.traineeCode} FOR UPDATE`);
  if (exec) { await lockOwner(exec); return createLeaveRequestRowLocked(input, exec); }
  const pool = await getDb();
  if (!pool) throw new Error("DB unavailable");
  return pool.transaction(async (tx) => {
    await lockOwner(tx as unknown as DbExec);
    return createLeaveRequestRowLocked(input, tx as unknown as DbExec);
  });
}
async function createLeaveRequestRowLocked(input: LeaveRequestRowInput, db: DbExec) {
  const { leaveRequests } = await import("../drizzle/schema");
  // Days are ALWAYS computed server-side — never trusted from a bare client
  // number (request 10 days, send days:1, burn 1 from balance).
  let days: number;
  let exactDates: string[] | null = null;
  const { normalizeLeaveDates, leaveDatesOf, leaveDatesIntersect, spanDates } = await import("./leaveDates");
  // Batch 63 (re-audit F08): every date must be a real calendar day ("2026-02-31" is not).
  const { isRealDay } = await import("../shared/realDay");
  const typed = input.dates && input.dates.length > 0 ? input.dates : [input.startDate, input.endDate];
  if (typed.some(d => !isRealDay(String(d).slice(0, 10)))) throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid leave dates" });
  if (input.dates && input.dates.length > 0) {
    const uniq = normalizeLeaveDates(input.dates);
    exactDates = uniq;
    input.startDate = uniq[0];
    input.endDate = uniq[uniq.length - 1];
    days = uniq.length;
    if (days > 60) throw new TRPCError({ code: "BAD_REQUEST", message: "Leave requests are capped at 60 days" });
  } else {
    const startMs = Date.parse(input.startDate), endMs = Date.parse(input.endDate);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid leave dates" });
    if (endMs < startMs) throw new TRPCError({ code: "BAD_REQUEST", message: "End date is before start date" });
    const span = Math.round((endMs - startMs) / 86_400_000) + 1;
    if (span > 60) throw new TRPCError({ code: "BAD_REQUEST", message: "Leave requests are capped at 60 days" });
    days = Math.max(1, span);
    // F13: store the span's dates too, so a Dec 30 → Jan 2 request is split across both years.
    exactDates = spanDates(input.startDate.slice(0, 10), input.endDate.slice(0, 10));
    if (exactDates.length !== days) exactDates = null; // malformed dates → keep legacy behaviour
  }
  // M-03 + F12: reject a request that shares an ACTUAL date with a pending/approved one.
  // Spans are only a pre-filter — Mon+Fri does not block a Wednesday request.
  const mine = exactDates ?? spanDates(input.startDate, input.endDate);
  const candidates = await db
    .select({ id: leaveRequests.id, startDate: leaveRequests.startDate, endDate: leaveRequests.endDate, leaveDates: leaveRequests.leaveDates })
    .from(leaveRequests)
    .where(
      and(
        // Batch 63 (re-audit F02): one person, one absence. A request still filed under the person's old
        // "STAFF-" code blocks the same day on their employee code, and the other way round.
        inArray(leaveRequests.traineeCode, [input.traineeCode, ...(input.alsoCheckCodes ?? [])]),
        inArray(leaveRequests.status, ["pending", "approved"]),
        lte(leaveRequests.startDate, input.endDate),
        gte(leaveRequests.endDate, input.startDate),
      ),
    )
    ;
  const overlap = candidates.find(c => leaveDatesIntersect(leaveDatesOf(c), mine));
  if (overlap) {
    throw new TRPCError({ code: "CONFLICT", message: "A pending or approved leave request already covers one of those dates for this agent" });
  }

  const { workforceAgents: _waLv } = await import("../drizzle/schema");
  const [_lvOwner] = await db.select({ id: _waLv.id }).from(_waLv).where(eq(_waLv.traineeCode, input.traineeCode)).limit(1);
  const [r] = await db.insert(leaveRequests).values({
    workforceAgentId: _lvOwner?.id ?? null, // Batch 6 item 13
    traineeCode: input.traineeCode,
    requesterName: input.requesterName ?? null,
    startDate: input.startDate, endDate: input.endDate, days,
    reason: input.reason ?? null,
    status: "pending", createdAt: Date.now(),
    agentRequestId: input.agentRequestId ?? null,
    leaveDates: exactDates ? JSON.stringify(exactDates) : null,
  }).$returningId();
  return r?.id ?? null;
}

// ─── Batch CRDTS Resolution ──────────────────────────────────────────────────

/**
 * Batch-resolve CRDTS codes to trainee codes in a single query.
 * Used by the commission upload to avoid N+1 per-row resolution.
 */
export async function batchResolveCrdtsForWrite(codes: string[]): Promise<Map<string, string>> {
  // Audit 18 Nov 2026 (A01): this used to return the agent's TRAINEE CODE, so every uploaded commission
  // was stored under "T-123" and could never be matched to its payroll row (keyed by the dialer CRDTS).
  // It now returns exactly what resolveCrdtsForWrite returns: the bare number, or a leaver's archived label.
  const map = new Map<string, string>();
  for (const code of Array.from(new Set(codes))) {
    const key = String(code ?? "").trim();
    map.set(code, key ? await resolveCrdtsForWrite(key) : key);
  }
  return map;
}
