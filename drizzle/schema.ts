import {
  int,
  index,
  mysqlEnum,
  mysqlTable,
  text, json,
  timestamp,
  varchar,
  bigint,
  decimal,
  boolean,
  uniqueIndex,
} from "drizzle-orm/mysql-core";

/**
 * Core user table backing auth flow.
 * All users are recruiters — no candidate-facing portal or admin role.
 */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin", "owner", "manager", "hr", "ops_manager", "team_lead", "finance", "bd", "viewer", "it", "office_admin"]).default("user").notNull(),
  /** Hub JWTs issued BEFORE this instant are rejected — set by "revoke sessions" / password events. */
  sessionsRevokedAt: bigint("sessionsRevokedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  permissions: json("permissions"),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

/** Per-role permission defaults — owner-editable. When assigning a role, the user gets these permissions. */
export const rolePermissionDefaults = mysqlTable("role_permission_defaults", {
  role: varchar("role", { length: 20 }).primaryKey(),
  permissions: json("permissions").notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type RolePermissionDefault = typeof rolePermissionDefaults.$inferSelect;


/**
 * Tanis recruitment pipeline stages (in order):
 * applied → whatsapp_sent → voice_note_reviewed → interview_scheduled → accepted → teams_invitation_sent
 * rejected is a universal exit at any stage
 */
export const PIPELINE_STAGES = [
  "applied",
  "whatsapp_sent",
  "no_answer",
  "voice_note_reviewed",
  "interview_scheduled",
  "accepted",
  "whatsapp_group_added",
  "hired",
  "rejected",
  "blacklisted",
  // Separation statuses — ID permanently retired, never reusable
  "resigned",
  "terminated",
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

/**
 * Candidate profiles — core entity of the ATS.
 */
export const candidates = mysqlTable("candidates", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  email: varchar("email", { length: 320 }),
  phone: varchar("phone", { length: 64 }),
  positionApplied: varchar("positionApplied", { length: 255 }).notNull().default("Call Center Agent"),
  resumeLink: text("resumeLink"),
  notes: text("notes"),
  meetLink: text("meetLink"),       // Google Meet link for interview
  teamsLink: text("teamsLink"),     // Microsoft Teams training link
  status: mysqlEnum("status", [
    "applied",
    "whatsapp_sent",
    "no_answer",
    "voice_note_reviewed",
    "interview_scheduled",
    "accepted",
    "whatsapp_group_added",
    "hired",
    "rejected",
    "blacklisted",
    // Separation statuses — ID permanently retired, never reusable
    "resigned",
    "terminated",
  ])
    .default("applied")
    .notNull(),
  // subStatus column pending DB migration — do not add here until ALTER TABLE succeeds
  // subStatus: varchar("subStatus", { length: 50 }),
  // Extended profile fields
  age: int("age"),
  location: varchar("location", { length: 255 }),
  source: mysqlEnum("source", ["linkedin", "email", "referral", "walk_in", "other"]),
  voiceNoteRating: int("voiceNoteRating"),   // 1-5 stars
  screeningNotes: text("screeningNotes"),
  cvUrl: varchar("cvUrl", { length: 1024 }),
  cvFileName: varchar("cvFileName", { length: 255 }),
  wave: int("wave"),                         // recruitment wave number (1, 2, 3...)
  targetClientId: int("targetClientId"),     // which client this candidate is being recruited for
  targetCampaignId: int("targetCampaignId"), // optional campaign for campaign-based clients
  targetPositionId: int("targetPositionId"), // optional managed position for position-based clients
  callAttempts: int("callAttempts").notNull().default(0), // how many times we tried calling and got no answer
  blacklistReason: text("blacklistReason"),   // reason for blacklisting (set when status → blacklisted from resigned/terminated)
  // Track when candidate reached each key stage (UTC ms) for time-to-hire KPI
  appliedAt: bigint("appliedAt", { mode: "number" }),
  acceptedAt: bigint("acceptedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => ({
  phoneIdx: index("idx_cand_phone").on(t.phone),
  statusIdx: index("idx_cand_status").on(t.status),
}));

export type Candidate = typeof candidates.$inferSelect;
export type InsertCandidate = typeof candidates.$inferInsert;

/**
 * Per-stage notes — recruiters can log notes at any pipeline stage.
 * Multiple notes per candidate per stage are supported.
 */
export const stageNotes = mysqlTable("stage_notes", {
  id: int("id").autoincrement().primaryKey(),
  candidateId: int("candidateId").notNull(),
  stage: mysqlEnum("stage", [
    "applied",
    "whatsapp_sent",
    "no_answer",
    "voice_note_reviewed",
    "interview_scheduled",
    "accepted",
    "whatsapp_group_added",
    "hired",
    "rejected",
    "blacklisted",
    "resigned",
    "terminated",
  ]).notNull(),
  note: text("note").notNull(),
  recruiterName: varchar("recruiterName", { length: 255 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type StageNote = typeof stageNotes.$inferSelect;
export type InsertStageNote = typeof stageNotes.$inferInsert;

/**
 * Interview scheduling — kept for email notification history.
 */
export const interviews = mysqlTable("interviews", {
  id: int("id").autoincrement().primaryKey(),
  candidateId: int("candidateId").notNull(),
  scheduledAt: bigint("scheduledAt", { mode: "number" }).notNull(),
  location: varchar("location", { length: 255 }),
  interviewerName: varchar("interviewerName", { length: 255 }),
  notes: text("notes"),
  notificationSent: int("notificationSent").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Interview = typeof interviews.$inferSelect;
export type InsertInterview = typeof interviews.$inferInsert;

/**
 * Activity log — records every stage change and key action on a candidate.
 * Provides the full audit trail shown in the candidate's Activity Timeline.
 */
export const activityLog = mysqlTable("activity_log", {
  id: int("id").autoincrement().primaryKey(),
  candidateId: int("candidateId").notNull(),
  action: varchar("action", { length: 128 }).notNull(), // e.g. 'stage_change', 'note_added', 'interview_scheduled'
  fromStage: varchar("fromStage", { length: 64 }),
  toStage: varchar("toStage", { length: 64 }),
  detail: text("detail"),          // optional extra context (e.g. rejection reason)
  performedBy: varchar("performedBy", { length: 255 }), // recruiter name
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type ActivityLog = typeof activityLog.$inferSelect;
export type InsertActivityLog = typeof activityLog.$inferInsert;

/**
 * Training batches — groups of accepted candidates assigned to a training cohort.
 * Trainers create batches; recruiters assign candidates to them.
 */
export const trainingBatches = mysqlTable("training_batches", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),          // e.g. "Batch 1", "Wave 2 - June"
  trainerName: varchar("trainerName", { length: 255 }),      // name of the trainer running the batch
  startDate: bigint("startDate", { mode: "number" }),        // UTC ms timestamp of training start
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type TrainingBatch = typeof trainingBatches.$inferSelect;
export type InsertTrainingBatch = typeof trainingBatches.$inferInsert;

/**
 * Junction table linking candidates to training batches.
 * A candidate can only be in one batch at a time (enforced at app level).
 */
export const batchCandidates = mysqlTable("batch_candidates", {
  // traineeCode is assigned by the trainer after the agent joins the batch
  id: int("id").autoincrement().primaryKey(),
  batchId: int("batchId").notNull(),
  candidateId: int("candidateId").notNull(),
  traineeCode: varchar("traineeCode", { length: 100 }),
  slackJoined: boolean("slackJoined").default(false).notNull(),
  assignedAt: timestamp("assignedAt").defaultNow().notNull(),
}, (t) => ({
  batchIdx: index("idx_bc_batch").on(t.batchId),
  candidateIdx: index("idx_bc_candidate").on(t.candidateId),
  uqBatchCandidate: uniqueIndex("uq_bc_batch_candidate").on(t.batchId, t.candidateId),
}));

export type BatchCandidate = typeof batchCandidates.$inferSelect;
export type InsertBatchCandidate = typeof batchCandidates.$inferInsert;

/**
 * Agent credentials — stores hashed password for agent portal login.
 * Trainee code is the username; password is auto-generated and shown once.
 */
export const agentCredentials = mysqlTable("agent_credentials", {
  id: int("id").autoincrement().primaryKey(),
  candidateId: int("candidateId").notNull().unique(), // FK to candidates.id
  traineeCode: varchar("traineeCode", { length: 100 }).notNull().unique(), // login username
  passwordHash: varchar("passwordHash", { length: 255 }).notNull(),
  mustChangePassword: boolean("mustChangePassword").default(true).notNull(), // force password change on first login
  firstLoginAt: bigint("firstLoginAt", { mode: "number" }), // null = never logged in
  lastLoginAt: bigint("lastLoginAt", { mode: "number" }), // last successful login timestamp
  passwordResetAt: bigint("passwordResetAt", { mode: "number" }), // when password was last reset by admin
  generatedAt: timestamp("generatedAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type AgentCredential = typeof agentCredentials.$inferSelect;
export type InsertAgentCredential = typeof agentCredentials.$inferInsert;

/**
 * Payroll records — monthly payroll entries per agent.
 * Admin fills these in; agents can view their own records in the portal.
 */
export const payrollRecords = mysqlTable("payroll_records", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  candidateId: int("candidateId"),                              // optional legacy link — nullable
  agentCode: varchar("agentCode", { length: 100 }),             // traineeCode (company ID)
  crdts: varchar("crdts", { length: 100 }),                     // dialer ID — primary matching key
  alias: varchar("alias", { length: 100 }),
  month: varchar("month", { length: 7 }).notNull(),             // format: "2025-06"
  baseSalary: decimal("baseSalary", { precision: 10, scale: 2 }),
  workingHours: decimal("workingHours", { precision: 8, scale: 2 }),
  ot1x5Hours: decimal("ot1x5Hours", { precision: 8, scale: 2 }).default("0"),  // OT 1.5x hours
  ot1x5Pay: decimal("ot1x5Pay", { precision: 10, scale: 2 }).default("0"),     // OT 1.5x pay (EGP)
  ot2xHours: decimal("ot2xHours", { precision: 8, scale: 2 }).default("0"),    // OT 2x hours
  ot2xPay: decimal("ot2xPay", { precision: 10, scale: 2 }).default("0"),       // OT 2x pay (EGP)
  ot3xHours: decimal("ot3xHours", { precision: 8, scale: 2 }).default("0"),    // OT 3x hours
  ot3xPay: decimal("ot3xPay", { precision: 10, scale: 2 }).default("0"),       // OT 3x pay (EGP)
  coachingBonus: decimal("coachingBonus", { precision: 10, scale: 2 }).default("0"), // Coaching bonus (EGP)
  commissionEgp: decimal("commissionEgp", { precision: 10, scale: 2 }).default("0"),
  qualityDeductions: decimal("qualityDeductions", { precision: 10, scale: 2 }).default("0"),
  attendanceDeductions: decimal("attendanceDeductions", { precision: 10, scale: 2 }).default("0"),
  totalDeductions: decimal("totalDeductions", { precision: 10, scale: 2 }).default("0"),
  netPay: decimal("netPay", { precision: 10, scale: 2 }),
  qualityDetail: text("qualityDetail"),                         // itemized quality violations
  attendanceDetail: text("attendanceDetail"),                   // itemized attendance incidents
  paymentStatus: mysqlEnum("paymentStatus", ["pending", "paid"]).default("pending").notNull(),
  paidAt: bigint("paidAt", { mode: "number" }),                 // UTC ms — when admin marked as paid
  paidBy: varchar("paidBy", { length: 255 }),                  // name of the admin who clicked "Paid"
  amountPaid: decimal("amountPaid", { precision: 10, scale: 2 }),  // partial pay: amount actually paid so far
  uploadedBy: varchar("uploadedBy", { length: 255 }),
  uploadedAt: bigint("uploadedAt", { mode: "number" }),
  recordUpdatedAt: bigint("recordUpdatedAt", { mode: "number" }),  // UTC ms — updated on every manual edit, used for optimistic locking
  // legacy fields kept for backward compat
  overtimeHours: decimal("overtimeHours", { precision: 8, scale: 2 }),
  commission: decimal("commission", { precision: 10, scale: 2 }).default("0"),
  deductions: decimal("deductions", { precision: 10, scale: 2 }).default("0"),
  grossSalary: decimal("grossSalary", { precision: 10, scale: 2 }),
  paymentDate: bigint("paymentDate", { mode: "number" }),
  status: mysqlEnum("status", ["pending", "paid", "on_hold"]).default("pending").notNull(),
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => ({
  uqAgentCodeMonth: uniqueIndex("uq_payroll_agentcode_month").on(t.agentCode, t.month),
  crdtsMonth: index("idx_payroll_crdts_month").on(t.crdts, t.month),
}));
export type PayrollRecord = typeof payrollRecords.$inferSelect;
export type InsertPayrollRecord = typeof payrollRecords.$inferInsert;

// ─── Coaching Sessions ────────────────────────────────────────────────────────
export const coachingSessions = mysqlTable("coaching_sessions", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  crdts: varchar("crdts", { length: 100 }).notNull(),           // agent dialer ID
  agentCode: varchar("agentCode", { length: 100 }),             // traineeCode
  alias: varchar("alias", { length: 100 }),
  sessionDate: varchar("sessionDate", { length: 10 }).notNull(), // YYYY-MM-DD
  cycleKey: varchar("cycleKey", { length: 7 }).notNull(),       // YYYY-MM
  coachingHours: decimal("coachingHours", { precision: 8, scale: 2 }).default("0"),
  bonusAmount: decimal("bonusAmount", { precision: 10, scale: 2 }).default("0"), // EGP
  sessionType: varchar("sessionType", { length: 100 }),         // e.g. "Quality Coaching"
  notes: text("notes"),
  status: mysqlEnum("status", ["pending", "approved", "rejected"]).default("pending").notNull(),
  uploadedAt: bigint("uploadedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type CoachingSession = typeof coachingSessions.$inferSelect;
export type InsertCoachingSession = typeof coachingSessions.$inferInsert;

/**
 * Performance records — monthly operational KPIs per agent (post-training).
 * Admin fills these in; agents can view their own records in the portal.
 */
export const performanceRecords = mysqlTable("performance_records", {
  id: int("id").autoincrement().primaryKey(),
  candidateId: int("candidateId").notNull(),
  period: varchar("period", { length: 7 }).notNull(), // format: "2025-06"
  callsMade: int("callsMade"),
  leadsGenerated: int("leadsGenerated"),
  targetsHit: int("targetsHit"),
  totalTargets: int("totalTargets"),
  qualityScore: decimal("qualityScore", { precision: 4, scale: 1 }), // e.g. 8.5 out of 10
  attendanceRate: decimal("attendanceRate", { precision: 5, scale: 2 }), // e.g. 95.50 (%)
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type PerformanceRecord = typeof performanceRecords.$inferSelect;
export type InsertPerformanceRecord = typeof performanceRecords.$inferInsert;

/**
 * Agent requests — submitted by agents via the Request Center in their portal.
 * Admin can view, update status, and reply.
 */
export const agentRequests = mysqlTable("agent_requests", {
  id: int("id").autoincrement().primaryKey(),
  candidateId: int("candidateId").notNull(), // FK to candidates.id
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  type: mysqlEnum("type", ["leave", "salary", "schedule", "complaint", "resignation", "day_off", "paid_leave", "sick_note", "hr_letter", "late_arrival", "early_departure", "other"]).notNull(),
  subject: varchar("subject", { length: 255 }).notNull(),
  message: text("message").notNull(),
  requestedDate: bigint("requestedDate", { mode: "number" }), // UTC ms timestamp for date-based requests (leave, day_off, resignation last day)
  requestedDates: text("requestedDates"), // JSON array of date strings for multi-day requests
  attachmentUrl: varchar("attachmentUrl", { length: 1024 }), // S3 URL for sick note or supporting doc
  hrLetterPurpose: varchar("hrLetterPurpose", { length: 500 }), // purpose for hr_letter requests
  hrLetterLanguage: mysqlEnum("hrLetterLanguage", ["arabic", "english"]), // language for hr_letter requests
  status: mysqlEnum("status", ["pending", "in_progress", "resolved", "rejected"]).default("pending").notNull(),
   isAdminRead: boolean("isAdminRead").default(false).notNull(), // true once any admin has viewed this request
  readByUsers: text("readByUsers"),  // JSON array of openIds who have read — for per-user unread tracking
  adminReply: text("adminReply"),
  slackMessageTs: varchar("slackMessageTs", { length: 50 }),   // Slack message ts of the request alert (for react-to-action)
  adminLastWorkingDay: varchar("adminLastWorkingDay", { length: 10 }), // YYYY-MM-DD — admin sets this when approving resignation
  resolvedBy: varchar("resolvedBy", { length: 255 }),      // who decided (column added in 0009; was missing here so Drizzle silently dropped the write)
  resolvedAt: bigint("resolvedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => ({
  traineeCreated: index("idx_req_trainee_created").on(t.traineeCode, t.createdAt),
  statusCreated: index("idx_req_status_created").on(t.status, t.createdAt),
  slackTs: index("idx_req_slack_ts").on(t.slackMessageTs),
}));
export type AgentRequest = typeof agentRequests.$inferSelect;
export type InsertAgentRequest = typeof agentRequests.$inferInsert;

/**
 * Admin accounts — email/password admins invited by the owner.
 * The Manus OAuth owner is separate; these are additional admins.
 */
export const adminAccounts = mysqlTable("admin_accounts", {
  id: int("id").autoincrement().primaryKey(),
  email: varchar("email", { length: 255 }).notNull().unique(),
  name: varchar("name", { length: 255 }).notNull(),
  passwordHash: varchar("passwordHash", { length: 255 }).notNull(),
  role: mysqlEnum("role", ["admin", "viewer"]).default("admin").notNull(),
  isActive: boolean("isActive").default(true).notNull(),
  forcePasswordChange: boolean("forcePasswordChange").default(true).notNull(),
  invitedBy: varchar("invitedBy", { length: 255 }), // email of inviter
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type AdminAccount = typeof adminAccounts.$inferSelect;
export type InsertAdminAccount = typeof adminAccounts.$inferInsert;

/**
 * Admin invites — one-time tokens sent to new admins.
 * Token expires in 48 hours; usedAt is set when accepted.
 */
export const adminInvites = mysqlTable("admin_invites", {
  id: int("id").autoincrement().primaryKey(),
  email: varchar("email", { length: 255 }).notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  token: varchar("token", { length: 128 }).notNull().unique(),
  expiresAt: bigint("expiresAt", { mode: "number" }).notNull(), // UTC ms
  usedAt: bigint("usedAt", { mode: "number" }), // null = not yet used
  invitedBy: varchar("invitedBy", { length: 255 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type AdminInvite = typeof adminInvites.$inferSelect;
export type InsertAdminInvite = typeof adminInvites.$inferInsert;

/**
 * Login attempts — tracks failed agent/admin logins for rate limiting.
 */
export const loginAttempts = mysqlTable("login_attempts", {
  id: int("id").autoincrement().primaryKey(),
  identifier: varchar("identifier", { length: 255 }).notNull(), // traineeCode or email
  attemptType: mysqlEnum("attemptType", ["agent", "admin"]).notNull(),
  failedAt: bigint("failedAt", { mode: "number" }).notNull(), // UTC ms
  ipAddress: varchar("ipAddress", { length: 64 }),
}, (t) => ({
  identTypeAt: index("idx_login_ident_type_at").on(t.identifier, t.attemptType, t.failedAt),
}));
export type LoginAttempt = typeof loginAttempts.$inferSelect;

/**
 * Referrals — agents refer external candidates to join Tanis.
 * A candidate record is auto-created with source="referred" when submitted.
 */
export const referrals = mysqlTable("referrals", {
  id: int("id").autoincrement().primaryKey(),
  referrerCandidateId: int("referrerCandidateId").notNull(), // agent who referred
  refereeName: varchar("refereeName", { length: 255 }).notNull(),
  refereePhone: varchar("refereePhone", { length: 50 }).notNull(),
  refereeNote: text("refereeNote"),
  createdCandidateId: int("createdCandidateId"), // FK to candidates.id once created
  status: mysqlEnum("status", ["pending", "contacted", "hired", "rejected"]).default("pending").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type Referral = typeof referrals.$inferSelect;
export type InsertReferral = typeof referrals.$inferInsert;

/**
 * Agent notifications — in-app alerts for agents (request replied, referral status changed).
 */
export const agentNotifications = mysqlTable("agent_notifications", {
  id: int("id").autoincrement().primaryKey(),
  candidateId: int("candidateId").notNull(), // FK to candidates.id
  message: varchar("message", { length: 500 }).notNull(),
  type: mysqlEnum("type", ["request_reply", "referral_update", "general", "campaign_assigned", "profile_incomplete", "payment_missing"]).default("general").notNull(),
  relatedId: int("relatedId"), // requestId or referralId
  isRead: boolean("isRead").default(false).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => ({
  candRead: index("idx_notif_cand_read").on(t.candidateId, t.isRead),
}));
export type AgentNotification = typeof agentNotifications.$inferSelect;
export type InsertAgentNotification = typeof agentNotifications.$inferInsert;

/**
 * Clients — companies Tanis provides BPO services to.
 */
export const clients = mysqlTable("clients", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  shortCode: varchar("shortCode", { length: 20 }).notNull(),
  colorHex: varchar("colorHex", { length: 7 }).notNull().default("#6366f1"),
  isActive: boolean("isActive").notNull().default(true),
  /** Feature flag: clock-in/out, AUX timer and PTO for this client's agents. */
  timeTrackingEnabled: boolean("timeTrackingEnabled").notNull().default(false),
  /** Position-based client (e.g. Quantum): agents are grouped by jobTitle, not by campaign. */
  positionBased: boolean("positionBased").notNull().default(false),
  portalMode: varchar("portalMode", { length: 20 }).notNull().default("full"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type Client = typeof clients.$inferSelect;

/** Managed positions / roles per (position-based) client. Agents' jobTitle is picked from this list. */
export const clientPositions = mysqlTable("client_positions", {
  id: int("id").autoincrement().primaryKey(),
  clientId: int("clientId").notNull(),
  name: varchar("name", { length: 150 }).notNull(),
  sortOrder: int("sortOrder").notNull().default(0),
  isActive: boolean("isActive").notNull().default(true),
  targetHeadcount: int("targetHeadcount"),
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
}, (t) => ({
  uq: uniqueIndex("uq_client_position").on(t.clientId, t.name),
}));
export type ClientPosition = typeof clientPositions.$inferSelect;
export type InsertClient = typeof clients.$inferInsert;

/**
 * Campaigns — operational client campaigns that workforce agents are assigned to.
 * minHeadcount is the minimum number of agents that must be logged in daily.
 * workDays: 'all' = 7 days, 'weekdays' = Mon-Fri only.
 */
export const campaigns = mysqlTable("campaigns", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  clientId: int("clientId"),
  minHeadcount: int("minHeadcount").notNull().default(1),
  workDays: mysqlEnum("workDays", ["all", "weekdays"]).default("all").notNull(),
  notes: text("notes"),
  manualPayroll: boolean("manualPayroll").notNull().default(false),
  schedule: json("schedule"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type Campaign = typeof campaigns.$inferSelect;
export type InsertCampaign = typeof campaigns.$inferInsert;

/** Teams — grouping layer under campaigns. Client → Campaign → Team → Agents. */
export const teams = mysqlTable("teams", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  clientId: int("clientId"),
  campaignId: int("campaignId"),
  minHeadcount: int("minHeadcount").notNull().default(1),
  notes: text("notes"),
  /** Batch 39: the team's own team lead and weekly off days. Given to an agent when they join the team. */
  teamLeader: varchar("teamLeader", { length: 255 }),
  /** Batch 41: the campaigns this team works on (ids). A team belongs to the client and may cover several. */
  campaignIds: json("campaignIds").$type<number[]>(),
  offDay1: int("offDay1"),                             // 0-6 (Sun-Sat)
  offDay2: int("offDay2"),                             // 0-6 (Sun-Sat)
  isActive: boolean("isActive").notNull().default(true),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type Team = typeof teams.$inferSelect;
export type InsertTeam = typeof teams.$inferInsert;


/**
 * Workforce agents — agents who have passed mock call and joined operations.
 * Separate from training; linked to a candidate record by traineeCode.
 * offDay1 / offDay2: day-of-week numbers (0=Sunday, 1=Monday, ... 6=Saturday).
 */
export const workforceAgents = mysqlTable("workforce_agents", {
  id: int("id").autoincrement().primaryKey(),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull().unique(),
  candidateId: int("candidateId").notNull(),
  teamId: int("teamId"),
  campaignId: int("campaignId"),
  fullName: varchar("fullName", { length: 255 }).notNull(),
  alias: varchar("alias", { length: 100 }),           // English alias used on campaign
  email: varchar("email", { length: 320 }),
  phone: varchar("phone", { length: 64 }),
  shiftHours: varchar("shiftHours", { length: 100 }), // e.g. "9:00 AM - 5:00 PM"
  teamLeader: varchar("teamLeader", { length: 255 }),
  offDay1: int("offDay1"),                             // 0-6 (Sun-Sat)
  offDay2: int("offDay2"),                             // 0-6 (Sun-Sat)
  joinDate: bigint("joinDate", { mode: "number" }),   // UTC ms — date joined operations
  dialerCredentials: varchar("dialerCredentials", { length: 500 }), // dialer/hub login credentials (admin fills manually)
  crdts: varchar("crdts", { length: 500 }),                         // CRDTS field — admin fills manually
  agentStatus: mysqlEnum("agentStatus", ["active", "inactive", "frozen", "resigned", "terminated", "blacklisted"]).default("active").notNull(),
  employeeType: mysqlEnum("employeeType", ["agent", "team_lead", "manager", "hr", "ops_manager", "finance", "admin", "it", "office_admin"]).default("agent").notNull(),
  openId: varchar("openId", { length: 255 }),   // links a Hub login to this employee record
  salarySettled: boolean("salarySettled").default(true).notNull(),   // false = former agent still owed pay → stays visible in Operations
  address: varchar("address", { length: 500 }),
  emergencyContactName: varchar("emergencyContactName", { length: 255 }),
  emergencyContactPhone: varchar("emergencyContactPhone", { length: 64 }),
  emergencyContactRelation: varchar("emergencyContactRelation", { length: 100 }),
  settledAt: bigint("settledAt", { mode: "number" }),   // when salary was marked settled
  nestingStatus: mysqlEnum("nestingStatus", ["nesting", "active", "senior"]).default("nesting").notNull(),
  workLocation: mysqlEnum("workLocation", ["office", "wfh"]).default("office").notNull(),  // office vs work-from-home
  avatarUrl: varchar("avatarUrl", { length: 1024 }),                                        // agent profile picture (uploaded via portal)
  // ── Personal profile (agent self-fills once; then locked, edits go through HR) ──
  nationalId: varchar("nationalId", { length: 50 }),
  nationalIdExpiry: varchar("nationalIdExpiry", { length: 20 }),       // YYYY-MM-DD
  contractEndDate: varchar("contractEndDate", { length: 20 }),          // YYYY-MM-DD — for fixed-term contracts
  contractStartDate: varchar("contractStartDate", { length: 20 }),        // YYYY-MM-DD — contract start date
  contractSigned: boolean("contractSigned").default(false),               // HR marks as signed
  probationEndDate: varchar("probationEndDate", { length: 20 }),              // YYYY-MM-DD — 3-month probation end date
  isOnProbation: boolean("isOnProbation").default(false),                      // true = still in probation period
  rehireEligible: boolean("rehireEligible").default(true),                     // false = do not rehire (blacklist for future)
  rehireNote: varchar("rehireNote", { length: 500 }),                          // reason for rehire ineligibility
  dateOfBirth: varchar("dateOfBirth", { length: 20 }),                 // YYYY-MM-DD
  gender: mysqlEnum("gender", ["male", "female"]),
  nationality: varchar("nationality", { length: 100 }),
  maritalStatus: mysqlEnum("maritalStatus", ["single", "married", "divorced", "widowed"]),
  militaryStatus: mysqlEnum("militaryStatus", ["completed", "exempt", "postponed", "not_applicable"]),
  jobTitle: varchar("jobTitle", { length: 150 }),
  city: varchar("city", { length: 120 }),
  profileLocked: boolean("profileLocked").default(false).notNull(),    // true after the agent's one-time self-edit
  isActive: boolean("isActive").default(true).notNull(),
  orientationShown: boolean("orientationShown").default(false).notNull(), // true after agent completes orientation tour
  sessionRevokedAt: bigint("sessionRevokedAt", { mode: "number" }),    // set on terminate/resign — any session JWT issued BEFORE this timestamp is rejected
  isDemo: boolean("isDemo").default(false), // demo/test accounts — excluded from all reports and headcount
  promotedAt: bigint("promotedAt", { mode: "number" }),               // set when agent is promoted to a Hub role — removes from roster, revokes portal access
  // Batch 11 (AUX-01): management staff who must clock in/out via AUX tab instead of Time Tracking.
  mustLogAux: boolean("mustLogAux").default(false).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  schedule: json("schedule"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => ({
  candidateIdx: index("idx_wa_candidate").on(t.candidateId),
  campaignStatus: index("idx_wa_campaign_status").on(t.campaignId, t.agentStatus),
  openIdIdx: index("idx_wa_openid").on(t.openId),
}));
export type WorkforceAgent = typeof workforceAgents.$inferSelect;
export type InsertWorkforceAgent = typeof workforceAgents.$inferInsert;

/**
 * Agent payment methods — wallet or bank account for salary disbursement.
 * Agents add/edit; admin can add comments (e.g. "name mismatch").
 */
export const agentPaymentMethods = mysqlTable("agent_payment_methods", {
  id: int("id").autoincrement().primaryKey(),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  type: mysqlEnum("type", ["wallet", "bank"]).notNull(),
  // Wallet fields
  walletProvider: mysqlEnum("walletProvider", ["vodafone_cash", "orange_cash"]),
  walletPhone: varchar("walletPhone", { length: 20 }),
  walletName: varchar("walletName", { length: 255 }),
  // Bank fields
  bankName: varchar("bankName", { length: 255 }),
  bankAccountOrPhone: varchar("bankAccountOrPhone", { length: 100 }),
  bankFullName: varchar("bankFullName", { length: 255 }),
  isPreferred: boolean("isPreferred").default(false).notNull(),
  adminComment: text("adminComment"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => ({
  traineeIdx: index("idx_apm_trainee").on(t.traineeCode),
}));
export type AgentPaymentMethod = typeof agentPaymentMethods.$inferSelect;
export type InsertAgentPaymentMethod = typeof agentPaymentMethods.$inferInsert;

/**
 * Agent documents — required docs for contract (national ID, certificate, CV, etc.).
 * Agents upload; admin reviews and sets status per document.
 */
export const agentDocuments = mysqlTable("agent_documents", {
  id: int("id").autoincrement().primaryKey(),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  docType: varchar("docType", { length: 100 }).notNull(), // e.g. 'national_id', 'certificate', 'cv', etc.
  fileUrl: varchar("fileUrl", { length: 1024 }).notNull(),
  fileName: varchar("fileName", { length: 255 }),
  status: mysqlEnum("status", ["pending", "approved", "rejected"]).default("pending").notNull(),
  adminComment: text("adminComment"),
  uploadedAt: timestamp("uploadedAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => ({
  traineeIdx: index("idx_adoc_trainee").on(t.traineeCode),
}));
export type AgentDocument = typeof agentDocuments.$inferSelect;
export type InsertAgentDocument = typeof agentDocuments.$inferInsert;

/**
 * Schedule change requests — agent requests to swap off days with another agent.
 * Flow: agent submits → target agent approves → manager approves → off days updated.
 */
export const scheduleChangeRequests = mysqlTable("schedule_change_requests", {
  id: int("id").autoincrement().primaryKey(),
  requesterCode: varchar("requesterCode", { length: 100 }).notNull(),
  targetCode: varchar("targetCode", { length: 100 }).notNull(),
  // Proposed new off days for each party (0-6)
  requesterNewOff1: int("requesterNewOff1"),
  requesterNewOff2: int("requesterNewOff2"),
  targetNewOff1: int("targetNewOff1"),
  targetNewOff2: int("targetNewOff2"),
  message: text("message"),
  swapWeekOf: varchar("swapWeekOf", { length: 10 }),              // YYYY-MM-DD of the Monday of the swap week
  // Original off days stored at approval time — used for auto-revert after swap week
  requesterOrigOff1: int("requesterOrigOff1"),
  requesterOrigOff2: int("requesterOrigOff2"),
  targetOrigOff1: int("targetOrigOff1"),
  targetOrigOff2: int("targetOrigOff2"),
  revertedAt: bigint("revertedAt", { mode: "number" }),           // set when auto-revert fires
  status: mysqlEnum("status", ["pending_peer", "pending_manager", "approved", "rejected", "reverted"]).default("pending_peer").notNull(),
  peerApprovedAt: bigint("peerApprovedAt", { mode: "number" }),
  managerApprovedAt: bigint("managerApprovedAt", { mode: "number" }),
  managerComment: text("managerComment"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type ScheduleChangeRequest = typeof scheduleChangeRequests.$inferSelect;
export type InsertScheduleChangeRequest = typeof scheduleChangeRequests.$inferInsert;

/**
 * Batch 6 item 12 (migration 0029): a ONE-WEEK off-day override created when a swap is approved.
 * Permanent off days on workforce_agents are never overwritten by a swap; schedules read
 * "override for that week, else permanent". A future week's swap therefore has no effect
 * until that week arrives, and nothing needs reverting afterwards.
 */
export const scheduleOverrides = mysqlTable("schedule_overrides", {
  id: int("id").autoincrement().primaryKey(),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  weekOf: varchar("weekOf", { length: 10 }).notNull(),           // Monday YYYY-MM-DD the override applies to
  offDay1: int("offDay1"),
  offDay2: int("offDay2"),
  sourceRequestId: int("sourceRequestId"),                        // schedule_change_requests.id
  createdBy: varchar("createdBy", { length: 255 }),
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
  cancelledAt: bigint("cancelledAt", { mode: "number" }),
}, (t) => ({
  uqAgentWeek: uniqueIndex("uq_sched_override_agent_week").on(t.traineeCode, t.weekOf),
  weekIdx: index("idx_sched_override_week").on(t.weekOf),
}));
export type ScheduleOverride = typeof scheduleOverrides.$inferSelect;

/**
 * Overtime availability — agents respond to overtime alerts for specific dates.
 */
export const overtimeAvailability = mysqlTable("overtime_availability", {
  id: int("id").autoincrement().primaryKey(),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  campaignId: int("campaignId").notNull(),
  date: varchar("date", { length: 10 }).notNull(), // format: "2025-06-15" (YYYY-MM-DD)
  status: mysqlEnum("status", ["available", "unavailable"]).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type OvertimeAvailability = typeof overtimeAvailability.$inferSelect;

/**
 * Batch 63 (owner decisions 7 Dec 2026): OVERTIME = WORKING ON YOUR DAY OFF (the day off is cancelled) — never
 * extra hours on a working day. The employee asks, their team lead decides. An approved request turns that day
 * into a working day on the operation plan, and is a reminder for whoever prepares pay — the Hub never adds it
 * to a salary by itself.
 */
export const overtimeRequests = mysqlTable("overtime_requests", {
  id:              int("id").autoincrement().primaryKey(),
  traineeCode:     varchar("traineeCode", { length: 100 }).notNull(),
  workforceAgentId: int("workforceAgentId"),
  workDate:        varchar("workDate", { length: 10 }).notNull(),        // YYYY-MM-DD — the day off to be worked
  reason:          varchar("reason", { length: 500 }).notNull(),
  status:          varchar("status", { length: 12 }).notNull().default("pending"), // pending | approved | rejected | cancelled
  decidedByName:   varchar("decidedByName", { length: 255 }),
  decidedByOpenId: varchar("decidedByOpenId", { length: 255 }),
  decidedAt:       bigint("decidedAt", { mode: "number" }),
  decisionNote:    varchar("decisionNote", { length: 500 }),
  createdAt:       bigint("createdAt", { mode: "number" }).notNull(),
}, (t) => ({ byPersonDay: index("overtime_requests_person_day").on(t.traineeCode, t.workDate), byStatus: index("overtime_requests_status").on(t.status) }));
export type OvertimeRequest = typeof overtimeRequests.$inferSelect;
export type InsertOvertimeAvailability = typeof overtimeAvailability.$inferInsert;

/**
 * Agent comments — admin-written notes/issues visible to the agent in their portal.
 */
export const agentComments = mysqlTable("agent_comments", {
  id: int("id").autoincrement().primaryKey(),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  adminName: varchar("adminName", { length: 255 }).notNull(),
  content: text("content").notNull(),
  tag: mysqlEnum("tag", ["note", "warning", "resolved"]).default("note").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  acknowledgedAt: bigint("acknowledgedAt", { mode: "number" }),   // agent tapped "Acknowledge" on a warning
});
export type AgentComment = typeof agentComments.$inferSelect;
export type InsertAgentComment = typeof agentComments.$inferInsert;

/**
 * Break schedules — admin assigns daily break times per agent.
 * Times stored in HH:MM 24-hour format; displayed as 12-hour in UI.
 */
export const breakSchedules = mysqlTable("break_schedules", {
  id: int("id").autoincrement().primaryKey(),
  agentCode: varchar("agentCode", { length: 100 }).notNull(),
  breakIndex: int("breakIndex").notNull().default(0), // 0-based index per agent per day
  date: varchar("date", { length: 10 }).notNull(), // YYYY-MM-DD
  breakStart: varchar("breakStart", { length: 5 }).notNull(), // HH:MM (24h)
  breakEnd: varchar("breakEnd", { length: 5 }).notNull(),     // HH:MM (24h)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => ({
  uniqueAgentDateIdx: uniqueIndex("break_schedules_agent_date_idx_unique").on(t.agentCode, t.date, t.breakIndex),
}));
export type BreakSchedule = typeof breakSchedules.$inferSelect;
export type InsertBreakSchedule = typeof breakSchedules.$inferInsert;

/**
 * Agent separations — records of resignations (on-spot or request) and terminations.
 */
export const agentSeparations = mysqlTable("agent_separations", {
  id: int("id").autoincrement().primaryKey(),
  agentCode: varchar("agentCode", { length: 100 }).notNull(),
  type: mysqlEnum("type", ["resignation_request", "on_spot", "termination"]).notNull(),
  reason: text("reason"),
  lastWorkingDay: varchar("lastWorkingDay", { length: 10 }),  // YYYY-MM-DD
  requestedAt: bigint("requestedAt", { mode: "number" }),     // UTC ms — when agent submitted request
  effectiveAt: bigint("effectiveAt", { mode: "number" }),     // UTC ms — when separation took effect
  approvedBy: varchar("approvedBy", { length: 255 }),         // admin name who approved/processed
  approvedAt: bigint("approvedAt", { mode: "number" }),       // UTC ms
  appliedAt: bigint("appliedAt", { mode: "number" }),        // UTC ms — when the deactivation actually executed (null = scheduled, pending)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type AgentSeparation = typeof agentSeparations.$inferSelect;
export type InsertAgentSeparation = typeof agentSeparations.$inferInsert;

/**
 * Agent violations — deductions logged by TL or QA, approved by manager.
 * Feeds into payroll automatically via Python script.
 */
export const agentViolations = mysqlTable("agent_violations", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  agentCode: varchar("agentCode", { length: 100 }).notNull(),   // traineeCode
  crdts: varchar("crdts", { length: 100 }),                     // dialer ID
  date: varchar("date", { length: 10 }).notNull(),              // YYYY-MM-DD
  type: varchar("type", { length: 100 }).notNull(),             // e.g. 'lateness', 'wrong_disposition'
  category: mysqlEnum("category", ["attendance", "quality"]).notNull(),
  hours: decimal("hours", { precision: 6, scale: 2 }),          // for attendance violations
  deduction: decimal("deduction", { precision: 10, scale: 2 }), // EGP amount
  description: text("description"),
  status: mysqlEnum("status", ["pending", "approved", "rejected"]).default("pending").notNull(),
  approvedBy: varchar("approvedBy", { length: 255 }),
  approvedAt: bigint("approvedAt", { mode: "number" }),
  month: varchar("month", { length: 7 }),                       // YYYY-MM — derived from date
  uploadedAt: bigint("uploadedAt", { mode: "number" }),
  details: text("details"),                                     // what happened (always captured)
  offenseNo: int("offenseNo"),                                  // which offense this cycle (auto-counted)
  overrideHours: decimal("overrideHours", { precision: 6, scale: 2 }),  // manual override of the matrix
  loggedBy: varchar("loggedBy", { length: 255 }),               // auto: whoever is logged in
  loggedAt: bigint("loggedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => ({
  uqViolationAgentDateType: uniqueIndex("uq_violation_agent_date_type").on(t.agentCode, t.date, t.type),
}));
export type AgentViolation = typeof agentViolations.$inferSelect;
export type InsertAgentViolation = typeof agentViolations.$inferInsert;

/**
 * Agent performance — monthly KPIs from Vicidial export (Python-generated).
 * Matched by CRDTS. Admin uploads Excel monthly.
 */
export const agentPerformance = mysqlTable("agent_performance", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  agentCode: varchar("agentCode", { length: 100 }),             // traineeCode (resolved from CRDTS)
  crdts: varchar("crdts", { length: 100 }).notNull(),           // primary matching key
  alias: varchar("alias", { length: 100 }),
  month: varchar("month", { length: 7 }).notNull(),             // YYYY-MM
  loginHours: decimal("loginHours", { precision: 8, scale: 2 }),
  revenue: decimal("revenue", { precision: 12, scale: 2 }),
  cost: decimal("cost", { precision: 12, scale: 2 }),
  profit: decimal("profit", { precision: 12, scale: 2 }),
  revPerHour: decimal("revPerHour", { precision: 10, scale: 2 }),
  uploadedBy: varchar("uploadedBy", { length: 255 }),
  uploadedAt: bigint("uploadedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type AgentPerformance = typeof agentPerformance.$inferSelect;
export type InsertAgentPerformance = typeof agentPerformance.$inferInsert;

/**
 * Adherence log — attendance violations logged by TL in real time.
 * Downloaded from Google Sheets as Excel at month end, uploaded to Hub.
 */
export const adherenceLog = mysqlTable("adherence_log", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  agentCode: varchar("agentCode", { length: 100 }),
  crdts: varchar("crdts", { length: 100 }),
  alias: varchar("alias", { length: 100 }),
  date: varchar("date", { length: 10 }).notNull(),              // YYYY-MM-DD
  month: varchar("month", { length: 7 }),                       // YYYY-MM
  type: varchar("type", { length: 100 }).notNull(),             // lateness, NSNC, early_exit, etc.
  hours: decimal("hours", { precision: 6, scale: 2 }),
  deduction: decimal("deduction", { precision: 10, scale: 2 }),
  status: mysqlEnum("status", ["pending", "approved", "rejected"]).default("approved").notNull(),
  notes: text("notes"),
  uploadedBy: varchar("uploadedBy", { length: 255 }),
  uploadedAt: bigint("uploadedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => ({
  uqAdherenceAgentDateType: uniqueIndex("uq_adherence_agent_date_type").on(t.agentCode, t.date, t.type),
}));
export type AdherenceLog = typeof adherenceLog.$inferSelect;
export type InsertAdherenceLog = typeof adherenceLog.$inferInsert;

/**
 * Quality log — QA evaluations logged weekly.
 * Downloaded from Google Sheets as Excel at month end, uploaded to Hub.
 */
export const qualityLog = mysqlTable("quality_log", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  agentCode: varchar("agentCode", { length: 100 }),
  crdts: varchar("crdts", { length: 100 }),
  alias: varchar("alias", { length: 100 }),
  date: varchar("date", { length: 10 }).notNull(),              // YYYY-MM-DD
  month: varchar("month", { length: 7 }),                       // YYYY-MM
  type: varchar("type", { length: 100 }).notNull(),             // wrong_disposition, misleading_customer, etc.
  score: decimal("score", { precision: 5, scale: 2 }),
  penalty: decimal("penalty", { precision: 10, scale: 2 }),
  notes: text("notes"),
  uploadedBy: varchar("uploadedBy", { length: 255 }),
  uploadedAt: bigint("uploadedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => ({
  uqQualityAgentDateType: uniqueIndex("uq_quality_agent_date_type").on(t.agentCode, t.date, t.type),
}));
export type QualityLog = typeof qualityLog.$inferSelect;
export type InsertQualityLog = typeof qualityLog.$inferInsert;

// ─── Live Cycle Tracker ───────────────────────────────────────────────────────
/**
 * cycle_stats — agent performance stats uploaded every ~2 hours.
 * One row per agent per date. Upserted on each upload by (crdts, date).
 */
export const cycleStats = mysqlTable("cycle_stats", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  crdts: varchar("crdts", { length: 100 }).notNull(),           // agent CRDTS
  agentCode: varchar("agentCode", { length: 100 }),             // T-XXXX
  alias: varchar("alias", { length: 100 }),
  date: varchar("date", { length: 10 }).notNull(),              // YYYY-MM-DD
  cycleKey: varchar("cycleKey", { length: 7 }).notNull(),       // YYYY-MM (cycle month, 26th prev → 25th this)
  loginHours: decimal("loginHours", { precision: 8, scale: 2 }).default("0"),
  totalCalls: int("totalCalls").default(0),
  revenue: decimal("revenue", { precision: 12, scale: 2 }).default("0"),
  cost: decimal("cost", { precision: 12, scale: 2 }).default("0"),
  profit: decimal("profit", { precision: 12, scale: 2 }).default("0"),
  revPerHr: decimal("revPerHr", { precision: 10, scale: 2 }).default("0"),
  uploadedAt: bigint("uploadedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => ({
  // onDuplicateKeyUpdate in db.upsertCycleStats relies on THIS key — without it every re-upload duplicates rows.
  uqCrdtsDate: uniqueIndex("uq_cycle_stats_crdts_date").on(t.crdts, t.date),
  cycle: index("idx_cycle_stats_cycle").on(t.cycleKey),
}));
export type CycleStats = typeof cycleStats.$inferSelect;
export type InsertCycleStats = typeof cycleStats.$inferInsert;

/**
 * cycle_deductions — approved adherence violations for the current cycle.
 * Upserted on each adherence upload by (crdts, date, violationType).
 * status: approved → shown; rejected → hidden from agent view.
 */
export const cycleDeductions = mysqlTable("cycle_deductions", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  crdts: varchar("crdts", { length: 100 }).notNull(),
  agentCode: varchar("agentCode", { length: 100 }),
  alias: varchar("alias", { length: 100 }),
  date: varchar("date", { length: 10 }).notNull(),              // YYYY-MM-DD
  cycleKey: varchar("cycleKey", { length: 7 }).notNull(),
  violationType: varchar("violationType", { length: 200 }).notNull(),
  hours: decimal("hours", { precision: 8, scale: 2 }).default("0"),
  deductionAmount: decimal("deductionAmount", { precision: 10, scale: 2 }).default("0"),
  status: mysqlEnum("status", ["approved", "rejected"]).default("approved").notNull(),
  uploadedAt: bigint("uploadedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => ({
  uqCrdtsDateType: uniqueIndex("uq_cycle_deductions_crdts_date_type").on(t.crdts, t.date, t.violationType),
  cycle: index("idx_cycle_deductions_cycle").on(t.cycleKey),
}));
export type CycleDeductions = typeof cycleDeductions.$inferSelect;
export type InsertCycleDeductions = typeof cycleDeductions.$inferInsert;

/**
 * cycle_ot — overtime events for the current cycle.
 * Upserted on each OT upload by (crdts, date, otType).
 */
export const cycleOT = mysqlTable("cycle_ot", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  crdts: varchar("crdts", { length: 100 }).notNull(),
  agentCode: varchar("agentCode", { length: 100 }),
  alias: varchar("alias", { length: 100 }),
  date: varchar("date", { length: 10 }).notNull(),              // YYYY-MM-DD
  cycleKey: varchar("cycleKey", { length: 7 }).notNull(),
  otType: varchar("otType", { length: 20 }).notNull(),          // "1.5x" | "2x" | "3x"
  hours: decimal("hours", { precision: 8, scale: 2 }).default("0"),
  egpAmount: decimal("egpAmount", { precision: 10, scale: 2 }).default("0"),
  uploadedAt: bigint("uploadedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  // Workflow fields (added 2026-07)
  details: text("details"),                                     // why the OT was worked
  status: mysqlEnum("status", ["pending", "approved", "rejected"]).notNull().default("pending"),
  loggedBy: varchar("loggedBy", { length: 255 }),               // auto: whoever is logged in
  loggedAt: bigint("loggedAt", { mode: "number" }),
  approvedBy: varchar("approvedBy", { length: 255 }),
  approvedAt: bigint("approvedAt", { mode: "number" }),
}, (t) => ({
  uqCrdtsDateType: uniqueIndex("uq_cycle_ot_crdts_date_type").on(t.crdts, t.date, t.otType),
  cycle: index("idx_cycle_ot_cycle").on(t.cycleKey),
}));
export type CycleOT = typeof cycleOT.$inferSelect;
export type InsertCycleOT = typeof cycleOT.$inferInsert;

/**
 * team_leaders — fixed list of TL names managed in Settings.
 * Used to populate the TL dropdown when editing agents in Operations.
 */
export const teamLeaders = mysqlTable("team_leaders", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull().unique(),
  email: varchar("email", { length: 320 }),
  phone: varchar("phone", { length: 64 }),
  isActive: boolean("isActive").default(true).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type TeamLeader = typeof teamLeaders.$inferSelect;
export type InsertTeamLeader = typeof teamLeaders.$inferInsert;

/**
 * coaching_cases — admin-only coaching records linked to Operations agents.
 * NOT visible to agents on their portal.
 * Each case tracks one coaching engagement from trigger to resolution.
 */
export const coachingCases = mysqlTable("coaching_cases", {
  id: int("id").autoincrement().primaryKey(),
  // Agent identity (from Operations workforce)
  agentId: int("agentId").notNull(),                              // workforce.id
  agentCrdts: varchar("agentCrdts", { length: 100 }).notNull(),
  agentAlias: varchar("agentAlias", { length: 100 }),
  nestingLabel: varchar("nestingLabel", { length: 50 }),          // Nesting | Active | Senior
  // Coaching metadata
  assignedBy: varchar("assignedBy", { length: 255 }).notNull(),   // manager / TL name
  cycleKey: varchar("cycleKey", { length: 7 }).notNull(),         // YYYY-MM
  followUpDate: varchar("followUpDate", { length: 10 }),          // YYYY-MM-DD
  // Coaching content
  coachingReason: text("coachingReason").notNull(),               // what triggered this session
  whatHappened: text("whatHappened"),                             // notes from the session
  afterCoaching: text("afterCoaching"),                           // observed improvement / response
  nextSteps: text("nextSteps"),                                   // action items
  // Status
  status: mysqlEnum("status", ["pending", "in_progress", "improved", "no_change", "escalated", "terminated"])
    .default("pending").notNull(),
  statusNote: text("statusNote"),                                 // note attached to latest status change
  // Timestamps
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type CoachingCase = typeof coachingCases.$inferSelect;
export type InsertCoachingCase = typeof coachingCases.$inferInsert;

/**
 * client_logouts — dates when a client logged out an agent due to poor performance.
 * Uploaded by admin (CRDTS + Date). Upserted on (crdts, date).
 */
export const clientLogouts = mysqlTable("client_logouts", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  crdts: varchar("crdts", { length: 100 }).notNull(),
  agentCode: varchar("agentCode", { length: 100 }),
  alias: varchar("alias", { length: 100 }),
  date: varchar("date", { length: 10 }).notNull(),              // YYYY-MM-DD
  cycleKey: varchar("cycleKey", { length: 7 }).notNull(),       // YYYY-MM
  uploadedAt: bigint("uploadedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type ClientLogout = typeof clientLogouts.$inferSelect;
export type InsertClientLogout = typeof clientLogouts.$inferInsert;

/**
 * agent_quality_flags — per-call QA results pushed from the Quality sheet for
 * AGENT VISIBILITY ONLY. This is intentionally separate from agent_violations and
 * is NEVER read by payroll. deductionEgp/hours are shown for the agent's awareness.
 */
export const agentQualityFlags = mysqlTable("agent_quality_flags", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  crdts: varchar("crdts", { length: 100 }).notNull(),
  agentCode: varchar("agentCode", { length: 100 }),
  alias: varchar("alias", { length: 100 }),
  date: varchar("date", { length: 10 }).notNull(),              // YYYY-MM-DD
  violation: varchar("violation", { length: 255 }),
  score: decimal("score", { precision: 5, scale: 1 }),          // TOTAL /100
  deductionEgp: decimal("deductionEgp", { precision: 10, scale: 2 }).default("0"), // informational only
  hours: decimal("hours", { precision: 6, scale: 2 }).default("0"),                // informational only
  cycleKey: varchar("cycleKey", { length: 7 }).notNull(),       // YYYY-MM
  uploadedAt: bigint("uploadedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type AgentQualityFlag = typeof agentQualityFlags.$inferSelect;
export type InsertAgentQualityFlag = typeof agentQualityFlags.$inferInsert;

/**
 * coaching_case_status_log — audit trail of status changes on a coaching case.
 */
export const coachingCaseStatusLog = mysqlTable("coaching_case_status_log", {
  id: int("id").autoincrement().primaryKey(),
  caseId: int("caseId").notNull(),                               // coachingCases.id
  fromStatus: varchar("fromStatus", { length: 50 }),
  toStatus: varchar("toStatus", { length: 50 }).notNull(),
  note: text("note"),
  changedBy: varchar("changedBy", { length: 255 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type CoachingCaseStatusLog = typeof coachingCaseStatusLog.$inferSelect;
export type InsertCoachingCaseStatusLog = typeof coachingCaseStatusLog.$inferInsert;

/**
 * integrations_tokens — stores OAuth tokens for third-party integrations (Google Calendar, etc.)
 */
export const integrationsTokens = mysqlTable("integrations_tokens", {
  id:           int("id").autoincrement().primaryKey(),
  provider:     varchar("provider", { length: 50 }).notNull(),
  userId:       varchar("userId", { length: 64 }),   // openId of the user who connected — NULL = legacy shared token
  accessToken:  text("access_token").notNull(),
  refreshToken: text("refresh_token"),
  expiresAt:    bigint("expires_at", { mode: "number" }),
  scope:        text("scope"),
  createdAt:    bigint("created_at", { mode: "number" }).notNull(),
  updatedAt:    bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => ({
  uqProviderUser: uniqueIndex("uq_integration_provider_user").on(t.provider, t.userId),
}));
export type IntegrationsToken = typeof integrationsTokens.$inferSelect;

/**
 * commissions — standalone commission records uploaded by admin, separate from payroll.
 * paymentCycle: YYYY-MM of the pay cycle (when it's paid)
 * performanceMonth: human-readable label of the performance period (e.g. "March 2026")
 */
export const commissions = mysqlTable("commissions", {
  id:               int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. */
  workforceAgentId: int("workforceAgentId"),
  crdts:            varchar("crdts", { length: 50 }).notNull(),
  alias:            varchar("alias", { length: 255 }),
  commissionEgp:    decimal("commissionEgp", { precision: 10, scale: 2 }).notNull().default("0"),
  performanceMonth: varchar("performanceMonth", { length: 100 }),
  paymentCycle:     varchar("paymentCycle", { length: 7 }).notNull(),   // YYYY-MM
  paymentStatus:    varchar("paymentStatus", { length: 50 }).default("pending"),
  uploadedBy:       varchar("uploadedBy", { length: 255 }),
  uploadedAt:       bigint("uploadedAt", { mode: "number" }).notNull(),
  createdAt:        timestamp("createdAt").defaultNow().notNull(),
  updatedAt:        timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => ({
  uqCrdtsCycle: uniqueIndex("uq_commissions_crdts_cycle").on(t.crdts, t.paymentCycle),
}));
export type Commission = typeof commissions.$inferSelect;
export type InsertCommission = typeof commissions.$inferInsert;

/**
 * commissionLeaderboard — leaderboard rows parsed from Campaign tabs of the commission file.
 * Stored separately from cycleStats (Vicidial data) so the official curated rankings
 * from the commission file are the source of truth for the agent portal leaderboard.
 * cycleKey: YYYY-MM matching the paymentCycle of the commission upload.
 */
export const commissionLeaderboard = mysqlTable("commission_leaderboard", {
  id:              int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. */
  workforceAgentId: int("workforceAgentId"),
  cycleKey:        varchar("cycleKey", { length: 7 }).notNull(),   // YYYY-MM
  campaignName:    varchar("campaignName", { length: 100 }).notNull(),
  crdts:           varchar("crdts", { length: 50 }).notNull(),
  alias:           varchar("alias", { length: 255 }),
  rank:            int("rank").notNull(),
  loginHours:      decimal("loginHours", { precision: 10, scale: 2 }).default("0"),
  revenue:         decimal("revenue", { precision: 14, scale: 2 }).default("0"),
  profit:          decimal("profit", { precision: 14, scale: 2 }).default("0"),
  commissionEgp:   decimal("commissionEgp", { precision: 10, scale: 2 }).default("0"),
  performanceMonth: varchar("performanceMonth", { length: 100 }),
  uploadedAt:      bigint("uploadedAt", { mode: "number" }).notNull(),
}, (t) => ({
  uqLeaderboard: uniqueIndex("uq_commission_leaderboard_cycle_crdts").on(t.cycleKey, t.crdts),
}));
export type CommissionLeaderboard = typeof commissionLeaderboard.$inferSelect;
export type InsertCommissionLeaderboard = typeof commissionLeaderboard.$inferInsert;

/**
 * payrollAdjustments — manual bonus or deduction entries per agent per pay cycle.
 * Added by admin from the Payroll tab. Included in net pay calculation.
 * type: 'bonus' | 'deduction'
 * month: YYYY-MM (pay cycle)
 */
export const payrollAdjustments = mysqlTable("payroll_adjustments", {
  id:          int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  crdts:       varchar("crdts", { length: 50 }).notNull(),
  month:       varchar("month", { length: 7 }).notNull(),   // YYYY-MM pay cycle
  type:        mysqlEnum("type", ["bonus", "deduction"]).notNull(),
  label:       varchar("label", { length: 255 }).notNull(), // e.g. "Overtime bonus", "Equipment deduction"
  amount:      decimal("amount", { precision: 10, scale: 2 }).notNull(),
  createdAt:   bigint("createdAt", { mode: "number" }).notNull(),
  createdBy:   varchar("createdBy", { length: 255 }),       // admin name
}, (t) => ({
  crdtsMonth: index("idx_padj_crdts_month").on(t.crdts, t.month),
}));
export type PayrollAdjustment = typeof payrollAdjustments.$inferSelect;

/**
 * Batch 6 item 5 (migration 0028): IMMUTABLE ledger of every payment action on a payroll record.
 * Append-only — the application never updates or deletes rows (server/paymentEvents.ts exposes
 * insert/select only, and a test enforces that). (idempotencyKey, payrollRecordId) is unique, so a
 * retried request can never record the same payment twice.
 */
export const paymentEvents = mysqlTable("payment_events", {
  id: int("id").autoincrement().primaryKey(),
  payrollRecordId: int("payrollRecordId").notNull(),
  workforceAgentId: int("workforceAgentId"),
  crdts: varchar("crdts", { length: 500 }),
  month: varchar("month", { length: 7 }),
  eventType: mysqlEnum("eventType", ["partial", "bulk_partial", "mark_paid", "bulk_mark_paid", "pay_remaining", "unmark_paid"]).notNull(),
  /** Money that moved in this action (negative for unmark_paid). */
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  totalPaidAfter: decimal("totalPaidAfter", { precision: 12, scale: 2 }).notNull(),
  owedAtEvent: decimal("owedAtEvent", { precision: 12, scale: 2 }),
  idempotencyKey: varchar("idempotencyKey", { length: 100 }).notNull(),
  actorOpenId: varchar("actorOpenId", { length: 64 }),
  actorName: varchar("actorName", { length: 255 }),
  requestId: varchar("requestId", { length: 64 }),
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
}, (t) => ({
  uqKeyRecord: uniqueIndex("uq_payment_event_key_record").on(t.idempotencyKey, t.payrollRecordId),
  recordIdx: index("idx_payment_event_record").on(t.payrollRecordId, t.createdAt),
  agentIdx: index("idx_payment_event_agent").on(t.workforceAgentId),
}));
export type PaymentEvent = typeof paymentEvents.$inferSelect;
export type InsertPayrollAdjustment = typeof payrollAdjustments.$inferInsert;

/**
 * trainerSalaries — manually entered salary records for trainers.
 * Managed from the Payroll tab and Commission tab.
 * month: YYYY-MM (pay cycle)
 */
export const trainerSalaries = mysqlTable("trainer_salaries", {
  id:          int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. */
  workforceAgentId: int("workforceAgentId"),
  crdts:       varchar("crdts", { length: 50 }),             // linked agent CRDTS
  trainerName: varchar("trainerName", { length: 255 }).notNull(),
  month:       varchar("month", { length: 7 }).notNull(),   // YYYY-MM pay cycle
  salaryEgp:   decimal("salaryEgp", { precision: 10, scale: 2 }).notNull().default("0"),
  notes:       varchar("notes", { length: 500 }),
  createdAt:   bigint("createdAt", { mode: "number" }).notNull(),
  updatedAt:   bigint("updatedAt", { mode: "number" }).notNull(),
});
export type TrainerSalary = typeof trainerSalaries.$inferSelect;
export type InsertTrainerSalary = typeof trainerSalaries.$inferInsert;

/**
 * API keys — for programmatic REST API access.
 * Admin generates keys; each key is hashed before storage.
 */
export const apiKeys = mysqlTable("api_keys", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  keyHash: varchar("key_hash", { length: 255 }).notNull().unique(),
  keyPrefix: varchar("key_prefix", { length: 16 }).notNull(),
  createdBy: varchar("created_by", { length: 255 }).notNull(),
  lastUsedAt: bigint("last_used_at", { mode: "number" }),
  revokedAt: bigint("revoked_at", { mode: "number" }),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type ApiKey = typeof apiKeys.$inferSelect;
export type InsertApiKey = typeof apiKeys.$inferInsert;

// ═══════════════════════════════════════════════════════════════════════════
// #5 — CRDTS REUSE ARCHIVE
// When a CRDTS that belonged to a resigned/terminated agent is reassigned to a
// NEW agent, the handover is recorded here. Nothing is ever deleted — the
// previous agent keeps all of their payroll/performance records; this table just
// documents who held the CRDTS before and when it changed hands.
// ═══════════════════════════════════════════════════════════════════════════
export const crdtsArchive = mysqlTable("crdts_archive", {
  id: int("id").autoincrement().primaryKey(),
  crdts: varchar("crdts", { length: 100 }).notNull(),
  previousAgentId: int("previousAgentId"),
  previousAgentCode: varchar("previousAgentCode", { length: 100 }),
  previousAgentName: varchar("previousAgentName", { length: 255 }),
  previousAgentAlias: varchar("previousAgentAlias", { length: 100 }),
  previousStatus: varchar("previousStatus", { length: 30 }),   // resigned / terminated
  newAgentId: int("newAgentId"),
  newAgentCode: varchar("newAgentCode", { length: 100 }),
  newAgentName: varchar("newAgentName", { length: 255 }),
  archivedBy: varchar("archivedBy", { length: 255 }),
  archivedAt: bigint("archivedAt", { mode: "number" }).notNull(),
});
export type CrdtsArchive = typeof crdtsArchive.$inferSelect;
export type InsertCrdtsArchive = typeof crdtsArchive.$inferInsert;

// ═══════════════════════════════════════════════════════════════════════════
// #2 — BUSINESS DEVELOPMENT CRM
// Contacts are SHARED across the BD team; each deal has an owner (You / Malak /
// Ali) so each person sees their own pipeline while the contact database is common.
// ═══════════════════════════════════════════════════════════════════════════
export const bdUsers = mysqlTable("bd_users", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  email: varchar("email", { length: 320 }),
  role: mysqlEnum("role", ["lead", "bd", "admin"]).default("bd").notNull(),
  openId: varchar("openId", { length: 64 }),   // linked Hub login once they sign in
  active: boolean("active").default(true).notNull(),
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
});
export type BdUser = typeof bdUsers.$inferSelect;
export type InsertBdUser = typeof bdUsers.$inferInsert;

/** Companies are the top level of the BD tree: one company → many contacts →
 *  many deals. Backfilled automatically from the old free-text company names. */
export const bdCompanies = mysqlTable("bd_companies", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  website: varchar("website", { length: 320 }),
  industry: varchar("industry", { length: 150 }),       // vertical: solar, debt, insurance…
  country: varchar("country", { length: 100 }),
  source: varchar("source", { length: 120 }),
  notes: text("notes"),
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
  updatedAt: bigint("updatedAt", { mode: "number" }).notNull(),
});
export type BdCompany = typeof bdCompanies.$inferSelect;
export type InsertBdCompany = typeof bdCompanies.$inferInsert;

export const bdContacts = mysqlTable("bd_contacts", {
  id: int("id").autoincrement().primaryKey(),
  company: varchar("company", { length: 255 }).notNull(), // legacy free-text — kept for backfill; companyId is the truth now
  companyId: int("companyId"),                            // bdCompanies.id (null only until backfill runs)
  contactName: varchar("contactName", { length: 255 }),
  jobTitle: varchar("jobTitle", { length: 150 }),
  email: varchar("email", { length: 320 }),
  phone: varchar("phone", { length: 64 }),
  website: varchar("website", { length: 320 }),
  source: varchar("source", { length: 120 }),          // where the lead came from
  notes: text("notes"),
  createdBy: int("createdBy"),                          // bdUsers.id
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
  updatedAt: bigint("updatedAt", { mode: "number" }).notNull(),
});
export type BdContact = typeof bdContacts.$inferSelect;
export type InsertBdContact = typeof bdContacts.$inferInsert;

export const bdDeals = mysqlTable("bd_deals", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 255 }).notNull(),  // deal name
  companyId: int("companyId"),                         // bdCompanies.id — the deal's company
  contactId: int("contactId"),                         // bdContacts.id (shared) — primary contact on the deal
  ownerId: int("ownerId").notNull(),                   // bdUsers.id — whose pipeline
  stage: mysqlEnum("stage", ["follow_up", "negotiations", "review", "partners_consultants", "closed_won", "closed_lost"]).default("follow_up").notNull(),
  serviceType: varchar("serviceType", { length: 150 }), // call-center service being sold
  seats: int("seats"),                                  // e.g. number of agents/seats
  value: varchar("value", { length: 60 }),              // monetary value (free text — currency varies)
  notes: text("notes"),
  expectedCloseDate: varchar("expectedCloseDate", { length: 20 }), // YYYY-MM-DD
  lastContactedAt: bigint("lastContactedAt", { mode: "number" }),  // updated whenever an activity is logged
  reminderDate: varchar("reminderDate", { length: 20 }),           // YYYY-MM-DD follow-up
  reminderNote: varchar("reminderNote", { length: 255 }),
  outcomeReason: varchar("outcomeReason", { length: 255 }),        // why won / lost
  stageChangedAt: bigint("stageChangedAt", { mode: "number" }),    // for time-in-stage
  coldIgnoredAt: bigint("coldIgnoredAt", { mode: "number" }),      // when user hit "Ignore" on cold alert; null = not ignored
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
  updatedAt: bigint("updatedAt", { mode: "number" }).notNull(),
  closedAt: bigint("closedAt", { mode: "number" }),
});
export type BdDeal = typeof bdDeals.$inferSelect;
export type InsertBdDeal = typeof bdDeals.$inferInsert;

// Activity log — timestamped notes on a deal ("left VM", "sent proposal", …)
// or directly on a company (dealId null, companyId set). A company's timeline
// shows its own notes PLUS every activity on its deals.
export const bdDealActivity = mysqlTable("bd_deal_activity", {
  id: int("id").autoincrement().primaryKey(),
  dealId: int("dealId"),                // null for company-level notes
  companyId: int("companyId"),          // set on company-level notes (bdCompanies.id)
  note: text("note").notNull(),
  createdBy: int("createdBy"),          // bdUsers.id (optional)
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
});
export type BdDealActivity = typeof bdDealActivity.$inferSelect;
export type InsertBdDealActivity = typeof bdDealActivity.$inferInsert;

// ═══════════════════════════════════════════════════════════════════════════
// LEAVE MANAGEMENT — casual (عارضة) + annual (اعتيادية) only.
// Agents never see balances; HR classifies each request on approval.
// ═══════════════════════════════════════════════════════════════════════════
export const leaveBalances = mysqlTable("leave_balances", {
  id: int("id").autoincrement().primaryKey(),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  year: int("year").notNull(),
  casualTotal: int("casualTotal").default(0).notNull(),   // إجازة عارضة
  annualTotal: int("annualTotal").default(0).notNull(),   // إجازة اعتيادية
  casualUsed: int("casualUsed").default(0).notNull(),
  annualUsed: int("annualUsed").default(0).notNull(),
  updatedAt: bigint("updatedAt", { mode: "number" }).notNull(),
}, (t) => ({
  uqTraineeYear: uniqueIndex("uq_leave_balance").on(t.traineeCode, t.year),
}));
export type LeaveBalance = typeof leaveBalances.$inferSelect;

export const leaveRequests = mysqlTable("leave_requests", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  requesterName: varchar("requesterName", { length: 255 }),   // display name — set for staff/admin leave requests
  startDate: varchar("startDate", { length: 20 }).notNull(),  // YYYY-MM-DD
  endDate: varchar("endDate", { length: 20 }).notNull(),
  days: int("days").default(1).notNull(),
  reason: text("reason"),
  leaveType: mysqlEnum("leaveType", ["casual", "annual", "unpaid"]),    // NULL until HR classifies; "unpaid" = no balance deduction
  status: mysqlEnum("status", ["pending", "approved", "rejected", "cancelled"]).default("pending").notNull(),
  decidedBy: varchar("decidedBy", { length: 255 }),
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
  decidedAt: bigint("decidedAt", { mode: "number" }),
  /** When the request originated in the agent portal's request centre, the agent_requests.id it mirrors. */
  agentRequestId: int("agentRequestId"),
  /** F12 (migration 0025): JSON array of the EXACT YYYY-MM-DD dates requested. NULL = legacy contiguous span. */
  leaveDates: text("leaveDates"),
}, (t) => ({
  traineeStatus: index("idx_leave_trainee_status").on(t.traineeCode, t.status),
  agentRequest: index("idx_leave_agent_request").on(t.agentRequestId),
}));
export type LeaveRequest = typeof leaveRequests.$inferSelect;

// ═══════════════════════════════════════════════════════════════════════════
// EXIT PROCESS — required checklist before a former agent can be archived.
// ═══════════════════════════════════════════════════════════════════════════
export const exitProcess = mysqlTable("exit_process", {
  id: int("id").autoincrement().primaryKey(),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull().unique(),
  exitType: mysqlEnum("exitType", ["resignation", "termination", "contract_end"]),  // استقالة / فصل / انتهاء عقد
  exitInterview: boolean("exitInterview").default(false).notNull(),
  clearance: boolean("clearance").default(false).notNull(),
  assetsReturned: boolean("assetsReturned").default(false).notNull(),   // استلام العهد
  lastWorkingDay: varchar("lastWorkingDay", { length: 20 }),            // آخر يوم عمل
  settlementDone: boolean("settlementDone").default(false).notNull(),
  notes: text("notes"),
  completedAt: bigint("completedAt", { mode: "number" }),
  updatedAt: bigint("updatedAt", { mode: "number" }).notNull(),
});
export type ExitProcess = typeof exitProcess.$inferSelect;

// ═══════════════════════════════════════════════════════════════════════════
// BD TASKS — per-deal to-dos with due dates (HubSpot-style).
// ═══════════════════════════════════════════════════════════════════════════
// (bd_tasks removed — it never existed in the database; bd_deal_tasks below is the real table.)


// ═══ BD deal tasks ("send proposal by Thu") ═══
export const bdDealTasks = mysqlTable("bd_deal_tasks", {
  id: int("id").autoincrement().primaryKey(),
  dealId: int("dealId").notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  dueDate: varchar("dueDate", { length: 20 }),
  done: boolean("done").default(false).notNull(),
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
  doneAt: bigint("doneAt", { mode: "number" }),
});
export type BdDealTask = typeof bdDealTasks.$inferSelect;

/**
 * escalation_matrix — editable penalty tiers per violation type.
 * Offense count RESETS EACH CYCLE. Editable from Settings (no code change).
 */
/* ────────────────────────────────────────────────────────────────────────────
 * TANIS ACADEMY — internal L&D
 * Courses hold modules; modules hold the actual material (video/PDF/text).
 * Agents are assigned courses (individually or in bulk) and their progress is
 * tracked per module so "70% complete" is real, not guessed.
 * ──────────────────────────────────────────────────────────────────────────── */

export const academyCourses = mysqlTable("academy_courses", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description"),
  category: varchar("category", { length: 100 }),        // e.g. "Compliance", "Sales", "Systems"
  coverUrl: text("coverUrl"),
  // Links a course to the violation type it remedies, so the Hub can suggest it
  // automatically (e.g. 3× "Skipping Script" → suggest the script course).
  remediesViolation: varchar("remediesViolation", { length: 150 }),
  isMandatory: boolean("isMandatory").default(false).notNull(),
  isPublished: boolean("isPublished").default(false).notNull(),
  passMark: int("passMark").default(0),                  // % needed, 0 = no quiz
  createdBy: varchar("createdBy", { length: 255 }),
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
  updatedAt: bigint("updatedAt", { mode: "number" }),
});

export const academyModules = mysqlTable("academy_modules", {
  id: int("id").autoincrement().primaryKey(),
  courseId: int("courseId").notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  contentType: mysqlEnum("contentType", ["video", "pdf", "link", "text"]).default("text").notNull(),
  contentUrl: text("contentUrl"),                        // video/PDF/link target
  body: text("body"),                                    // for plain-text lessons
  durationMins: int("durationMins").default(0),
  sortOrder: int("sortOrder").default(0).notNull(),
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
});

export const academyAssignments = mysqlTable("academy_assignments", {
  id: int("id").autoincrement().primaryKey(),
  courseId: int("courseId").notNull(),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  crdts: varchar("crdts", { length: 100 }),
  dueDate: varchar("dueDate", { length: 10 }),           // YYYY-MM-DD
  assignedBy: varchar("assignedBy", { length: 255 }),
  // "suggested" = raised automatically from violations/logouts, not yet assigned
  status: mysqlEnum("status", ["suggested", "assigned", "in_progress", "completed"]).default("assigned").notNull(),
  reason: varchar("reason", { length: 255 }),            // why it was suggested
  assignedAt: bigint("assignedAt", { mode: "number" }).notNull(),
  completedAt: bigint("completedAt", { mode: "number" }),
  score: int("score"),
});

export const academyProgress = mysqlTable("academy_progress", {
  id: int("id").autoincrement().primaryKey(),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  courseId: int("courseId").notNull(),
  moduleId: int("moduleId").notNull(),
  completedAt: bigint("completedAt", { mode: "number" }).notNull(),
});

/** Multiple-choice quiz questions attached to a course (used when passMark > 0).
 *  Options are stored as a JSON array of strings; correctIndex points into it.
 *  Grading happens server-side only — correct answers are never sent to agents. */
export const academyQuizQuestions = mysqlTable("academy_quiz_questions", {
  id: int("id").autoincrement().primaryKey(),
  courseId: int("courseId").notNull(),
  question: text("question").notNull(),
  options: text("options").notNull(),                    // JSON string[] (2–6 choices)
  correctIndex: int("correctIndex").notNull(),           // 0-based index into options
  sortOrder: int("sortOrder").default(0).notNull(),
  createdBy: varchar("createdBy", { length: 255 }),
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
});

// ─── Session Logs ────────────────────────────────────────────────────────────
export const sessionLogs = mysqlTable("session_logs", {
  id: int("id").autoincrement().primaryKey(),
  userId: varchar("userId", { length: 255 }).notNull(),
  userName: varchar("userName", { length: 255 }),
  userRole: varchar("userRole", { length: 100 }),
  ip: varchar("ip", { length: 64 }),
  country: varchar("country", { length: 100 }),
  city: varchar("city", { length: 100 }),
  lat: decimal("lat", { precision: 9, scale: 6 }),
  lng: decimal("lng", { precision: 9, scale: 6 }),
  deviceType: mysqlEnum("deviceType", ["desktop", "mobile", "tablet", "unknown"]).default("unknown").notNull(),
  browser: varchar("browser", { length: 100 }),
  os: varchar("os", { length: 100 }),
  userAgent: text("userAgent"),
  loggedInAt: bigint("loggedInAt", { mode: "number" }).notNull(),
  lastSeenAt: bigint("lastSeenAt", { mode: "number" }),
  revokedAt: bigint("revokedAt", { mode: "number" }),
  revokedBy: varchar("revokedBy", { length: 255 }),
}, (t) => ({
  userIdx: index("idx_session_user").on(t.userId),
}));

// ─── App Settings (key-value feature flags) ───────────────────────────────────
export const appSettings = mysqlTable("app_settings", {
  key: varchar("key", { length: 100 }).primaryKey(),
  value: text("value").notNull(),
  updatedAt: bigint("updatedAt", { mode: "number" }).notNull(),
  updatedBy: varchar("updatedBy", { length: 255 }),
});

// ─── English (CEFR) Assessment Scores ────────────────────────────────────────
/** One row per agent per attempt. The latest row is the current score. */
export const englishScores = mysqlTable("english_scores", {
  id: int("id").autoincrement().primaryKey(),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  level: varchar("level", { length: 4 }).notNull(),   // A1 A2 B1 B2 C1 C2
  score: int("score").notNull(),                       // 0–60 raw correct answers
  totalQuestions: int("totalQuestions").default(60).notNull(),
  takenAt: bigint("takenAt", { mode: "number" }).notNull(),
});
export type EnglishScore = typeof englishScores.$inferSelect;

// ─── Audit Log ────────────────────────────────────────────────────────────────
/** Immutable record of every sensitive action taken in the Hub. */
export const auditLog = mysqlTable("audit_log", {
  id: int("id").autoincrement().primaryKey(),
  actorName: varchar("actorName", { length: 255 }).notNull(),   // who did it
  actorOpenId: varchar("actorOpenId", { length: 255 }),
  action: varchar("action", { length: 100 }).notNull(),          // e.g. "terminate_agent"
  targetType: varchar("targetType", { length: 60 }),             // e.g. "agent"
  targetId: varchar("targetId", { length: 100 }),                // traineeCode / id
  detail: text("detail"),                                        // JSON or description
  /** Batch 6 (migration 0027): request correlation + structured before/after values. */
  actorRole: varchar("actorRole", { length: 40 }),
  requestId: varchar("requestId", { length: 64 }),
  beforeJson: text("beforeJson"),
  afterJson: text("afterJson"),
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
}, (t) => ({
  createdIdx: index("idx_audit_created").on(t.createdAt),
  requestIdx: index("idx_audit_request").on(t.requestId),
  actionCreated: index("idx_audit_action_created").on(t.action, t.createdAt),
}));
export type AuditLogEntry = typeof auditLog.$inferSelect;

// ─── Slack Notifications Queue ────────────────────────────────────────────────
/** Tracks which agents have been pinged about incomplete info / missing payment prefs. */
export const slackPingLog = mysqlTable("slack_ping_log", {
  id: int("id").autoincrement().primaryKey(),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  reason: varchar("reason", { length: 100 }).notNull(),   // "incomplete_profile" | "missing_payment_prefs"
  sentAt: bigint("sentAt", { mode: "number" }).notNull(),
  messageTs: varchar("messageTs", { length: 100 }),       // Slack message timestamp for threading
});

// ─── Appraisals (Batch 43) ──────────────────────────────────────────────────
/** A written appraisal of a management employee by someone above them. The person reads their own on My Profile. */
export const appraisals = mysqlTable("appraisals", {
  id:               int("id").autoincrement().primaryKey(),
  workforceAgentId: int("workforceAgentId").notNull(),            // who it is about (permanent employee id)
  title:            varchar("title", { length: 255 }).notNull(),
  period:           varchar("period", { length: 60 }),            // free text, e.g. "Q4 2026"
  rating:           int("rating"),                                // 1-5, optional
  body:             text("body").notNull(),
  writtenByOpenId:  varchar("writtenByOpenId", { length: 255 }).notNull(),
  writtenByName:    varchar("writtenByName", { length: 255 }),
  createdAt:        bigint("createdAt", { mode: "number" }).notNull(),
  /** Batch 45: null = held (the person cannot see it yet); a time = released to them. */
  releasedAt:       bigint("releasedAt", { mode: "number" }),
});
export type Appraisal = typeof appraisals.$inferSelect;

// ─── Client Feedback (Batch 47) ─────────────────────────────────────────────
/** What the CLIENT said about one agent in the weekly meeting. One entry per agent per week. */
export const clientFeedback = mysqlTable("client_feedback", {
  id:               int("id").autoincrement().primaryKey(),
  clientId:         int("clientId").notNull(),
  workforceAgentId: int("workforceAgentId").notNull(),
  weekOf:           varchar("weekOf", { length: 10 }).notNull(),   // the Monday of that week, YYYY-MM-DD
  sentiment:        mysqlEnum("sentiment", ["positive", "neutral", "needs_improvement"]).notNull().default("neutral"),
  feedback:         text("feedback").notNull(),
  writtenByName:    varchar("writtenByName", { length: 255 }),
  createdAt:        bigint("createdAt", { mode: "number" }).notNull(),
  updatedAt:        bigint("updatedAt", { mode: "number" }).notNull(),
}, (t) => ({ uniqAgentWeekClient: uniqueIndex("client_feedback_agent_week_client").on(t.workforceAgentId, t.weekOf, t.clientId) })); // Batch 49: per client
export type ClientFeedback = typeof clientFeedback.$inferSelect;

// ─── Teams paid by Manual Entry (Batch 55) ──────────────────────────────────
/** A team listed here is paid through Payroll → Manual Entry, not the uploaded file — even under the file-paid
 *  client. One row per team switched on; no row = paid the normal way for its client. */
export const manualPayrollTeams = mysqlTable("manual_payroll_teams", {
  teamId:    int("teamId").primaryKey(),
  setByName: varchar("setByName", { length: 255 }),
  setAt:     bigint("setAt", { mode: "number" }).notNull(),
});

// ─── Default team settings (Batch 47) ───────────────────────────────────────
/** The default team of a client ("Tanis" — everyone not put in another team) has its own minimum headcount, team
 *  lead and off days, like any other team. One row per client; no row = nothing set. */
export const defaultTeamSettings = mysqlTable("default_team_settings", {
  clientId:     int("clientId").primaryKey(),
  minHeadcount: int("minHeadcount"),
  teamLeader:   varchar("teamLeader", { length: 255 }),
  offDay1:      int("offDay1"),
  offDay2:      int("offDay2"),
  updatedAt:    bigint("updatedAt", { mode: "number" }).notNull(),
  updatedBy:    varchar("updatedBy", { length: 255 }),
});
export type DefaultTeamSettings = typeof defaultTeamSettings.$inferSelect;

// ─── Leave carry-over (Batch 47) ────────────────────────────────────────────
/** Annual leave carried from `fromYear` into the next year. Nothing carries until HR approves a number. */
export const leaveCarryOvers = mysqlTable("leave_carry_overs", {
  id:               int("id").autoincrement().primaryKey(),
  traineeCode:      varchar("traineeCode", { length: 100 }).notNull(),
  fromYear:         int("fromYear").notNull(),
  days:             int("days").notNull(),
  unusedAtApproval: int("unusedAtApproval").notNull().default(0),
  approvedByName:   varchar("approvedByName", { length: 255 }),
  approvedByOpenId: varchar("approvedByOpenId", { length: 255 }),
  createdAt:        bigint("createdAt", { mode: "number" }).notNull(),
  updatedAt:        bigint("updatedAt", { mode: "number" }).notNull(),
}, (t) => ({ uq: uniqueIndex("uq_leave_carry_over").on(t.traineeCode, t.fromYear) }));
export type LeaveCarryOver = typeof leaveCarryOvers.$inferSelect;

// ─── Agent Warnings (Disciplinary) ──────────────────────────────────────────
export const agentWarnings = mysqlTable("agent_warnings", {
  id:           int("id").autoincrement().primaryKey(),
  traineeCode:  varchar("traineeCode", { length: 100 }).notNull(),
  warningType:  mysqlEnum("warningType", ["verbal", "written", "final", "investigation", "deduction"]).notNull(),
  reason:       text("reason").notNull(),
  issuedBy:     varchar("issuedBy", { length: 255 }),
  issuedAt:     bigint("issuedAt", { mode: "number" }).notNull(),
  acknowledged: boolean("acknowledged").default(false),       // agent acknowledged in portal
  acknowledgedAt: bigint("acknowledgedAt", { mode: "number" }),
  note:         varchar("note", { length: 500 }),             // follow-up notes
});
export type AgentWarning = typeof agentWarnings.$inferSelect;

// ─── Quantum conduct policy details of a warning (Batch 59) ─────────────────
/** One row per warning that was issued for a violation in the Quantum deduction list: which violation, on which
 *  day, which time that month, what the list suggested and what the person confirmed. Payroll is never written. */
export const warningViolations = mysqlTable("warning_violations", {
  warningId:       int("warningId").primaryKey(),
  traineeCode:     varchar("traineeCode", { length: 100 }).notNull(),
  violation:       varchar("violation", { length: 40 }).notNull(),
  incidentDate:    varchar("incidentDate", { length: 10 }).notNull(),   // YYYY-MM-DD
  occurrence:      int("occurrence").notNull(),                          // 1 = first time that month
  suggestedAction: varchar("suggestedAction", { length: 120 }),
  actionTaken:     varchar("actionTaken", { length: 200 }).notNull(),
  suggestedKpiPct: int("suggestedKpiPct"),
  kpiPct:          int("kpiPct").notNull().default(0),                   // percent of the 5,000 conduct KPI
  createdAt:       bigint("createdAt", { mode: "number" }).notNull(),
}, (t) => ({ byPersonMonth: index("warning_violations_person_date").on(t.traineeCode, t.incidentDate) }));
export type WarningViolation = typeof warningViolations.$inferSelect;

// ─── Agent Presence ───────────────────────────────────────────────────────────
export const agentPresence = mysqlTable("agent_presence", {
  traineeCode: varchar("traineeCode", { length: 100 }).primaryKey(),
  alias:       varchar("alias", { length: 100 }),
  fullName:    varchar("fullName", { length: 255 }),
  avatarUrl:   varchar("avatarUrl", { length: 1024 }),
  status:      mysqlEnum("status", ["available", "on_break", "on_call", "away"]).default("available").notNull(),
  customNote:  varchar("customNote", { length: 30 }),
  lastSeen:    bigint("lastSeen", { mode: "number" }).notNull(),
  campaignId:  int("campaignId"),
}, (t) => ({
  lastSeenIdx: index("idx_presence_lastseen").on(t.lastSeen),
}));
export type AgentPresence = typeof agentPresence.$inferSelect;

// ─── Agent Contracts ─────────────────────────────────────────────────────────
/** One row per agent — updated in place. Tracks employment contract metadata. */
export const agentContracts = mysqlTable("agent_contracts", {
  id:                 int("id").autoincrement().primaryKey(),
  traineeCode:        varchar("traineeCode", { length: 100 }).notNull().unique(),
  contractType:       mysqlEnum("contractType", ["permanent", "fixed_term", "freelance"]).notNull(),
  startDate:          varchar("startDate", { length: 10 }),          // YYYY-MM-DD
  endDate:            varchar("endDate", { length: 10 }),             // YYYY-MM-DD (null for permanent/open)
  probationEndDate:   varchar("probationEndDate", { length: 10 }),    // YYYY-MM-DD
  isMedicallyInsured: boolean("isMedicallyInsured").default(false).notNull(),
  isSociallyInsured:  boolean("isSociallyInsured").default(false).notNull(),
  notes:              text("notes"),
  createdBy:          varchar("createdBy", { length: 255 }),
  updatedBy:          varchar("updatedBy", { length: 255 }),
  createdAt:          bigint("createdAt", { mode: "number" }).notNull(),
  updatedAt:          bigint("updatedAt", { mode: "number" }).notNull(),
});
export type AgentContract = typeof agentContracts.$inferSelect;

// ─── Agent Salary Advances (سلفة) ────────────────────────────────────────────
/**
 * agentAdvances — tracks money borrowed by an agent from the company.
 * HR creates the record; when the advance is recovered via payroll,
 * status moves to 'deducted'. 'cancelled' = forgiven / written off.
 */
/**
 * trainee_code_ledger — every agent ID ever issued. PK = atomic allocation; released codes stay forever
 * so an ID is never reused. See server/db.ts allocateTraineeCode / reserveTraineeCode / releaseTraineeCode.
 */
export const traineeCodeLedger = mysqlTable("trainee_code_ledger", {
  code:        varchar("code", { length: 100 }).primaryKey(),
  candidateId: int("candidateId"),
  source:      varchar("source", { length: 40 }).default("backfill").notNull(),
  assignedAt:  bigint("assignedAt", { mode: "number" }).notNull(),
  releasedAt:  bigint("releasedAt", { mode: "number" }),
});

export const agentAdvances = mysqlTable("agent_advances", {
  id:          int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  amountEgp:   decimal("amountEgp", { precision: 10, scale: 2 }).notNull(),
  issuedDate:  varchar("issuedDate", { length: 10 }).notNull(),   // YYYY-MM-DD
  reason:      varchar("reason", { length: 500 }),                // why the advance was granted
  status:      mysqlEnum("status", ["pending", "deducted", "cancelled"]).default("pending").notNull(),
  deductCycle: varchar("deductCycle", { length: 7 }),             // YYYY-MM — pay cycle it will/was deducted from
  deductedAt:  bigint("deductedAt", { mode: "number" }),          // timestamp when marked deducted
  notes:       text("notes"),
  createdBy:   varchar("createdBy", { length: 255 }),
  createdAt:   bigint("createdAt", { mode: "number" }).notNull(),
  updatedAt:   bigint("updatedAt", { mode: "number" }).notNull(),
}, (t) => ({
  traineeCreated: index("idx_adv_trainee_created").on(t.traineeCode, t.createdAt),
  statusCycle:    index("idx_adv_status_cycle").on(t.status, t.deductCycle),
  created:        index("idx_adv_created").on(t.createdAt),
}));
export type AgentAdvance = typeof agentAdvances.$inferSelect;

// ─── Time Tracking ────────────────────────────────────────────────────────────

/**
 * agent_aux_logs — agents log their AUX time (breaks, training, etc.)
 */
export const agentAuxLogs = mysqlTable("agent_aux_logs", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  auxType: varchar("auxType", { length: 50 }).notNull(),
  startTime: bigint("startTime", { mode: "number" }).notNull(),
  endTime: bigint("endTime", { mode: "number" }),
  durationMs: bigint("durationMs", { mode: "number" }),
  note: text("note"),
  /** UTC epoch ms when this entry was auto-closed by the system (null = manual or still open). */
  autoClosedAt: bigint("autoClosedAt", { mode: "number" }),
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
}, (t) => ({
  traineeStart: index("idx_aux_trainee_start").on(t.traineeCode, t.startTime),
  openRows: index("idx_aux_trainee_end").on(t.traineeCode, t.endTime),
}));
export type AgentAuxLog = typeof agentAuxLogs.$inferSelect;
export type InsertAgentAuxLog = typeof agentAuxLogs.$inferInsert;

// pto_requests — LEGACY table, unused: PTO lives in leave_requests via Request Center. Left in the DB for history, not mapped.

/**
 * attendance_exceptions — lateness / early departure records submitted by agents.
 */
export const attendanceExceptions = mysqlTable("attendance_exceptions", {
  id: int("id").autoincrement().primaryKey(),
  /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
  workforceAgentId: int("workforceAgentId"),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  agentName: varchar("agentName", { length: 255 }),
  date: varchar("date", { length: 10 }).notNull(),
  exceptionType: varchar("exceptionType", { length: 50 }).notNull(),
  scheduledTime: varchar("scheduledTime", { length: 8 }),
  actualTime: varchar("actualTime", { length: 8 }),
  minutesLate: int("minutesLate"),
  note: text("note"),
  status: mysqlEnum("exStatus", ["pending", "reviewed"]).default("pending").notNull(),
  reviewedBy: varchar("reviewedBy", { length: 255 }),
  createdAt: bigint("createdAt", { mode: "number" }).notNull(),
}, (t) => ({
  traineeDateType: index("idx_attx_trainee_date_type").on(t.traineeCode, t.date, t.exceptionType),
  uqException: uniqueIndex("uq_att_exception").on(t.traineeCode, t.date, t.exceptionType),
}));
export type AttendanceException = typeof attendanceExceptions.$inferSelect;
export type InsertAttendanceException = typeof attendanceExceptions.$inferInsert;

// ---------------------------------------------------------------------------
// agent_shifts — clock-in / clock-out per Quantum agent work session
// ---------------------------------------------------------------------------
export const agentShifts = mysqlTable(
  "agent_shifts",
  {
    id: int("id").autoincrement().primaryKey(),
    /** Batch 6 item 13 (migration 0030): immutable owner — workforce_agents.id. CRDTS can be reused; this cannot. */
    workforceAgentId: int("workforceAgentId"),
    traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
    /** UTC epoch ms when the agent clocked in */
    clockIn: bigint("clockIn", { mode: "number" }).notNull(),
    /** UTC epoch ms when the agent clocked out; NULL means still clocked in */
    clockOut: bigint("clockOut", { mode: "number" }),
    /** YYYY-MM-DD — used for day-based grouping */
    date: varchar("date", { length: 10 }).notNull(),
    /** Milliseconds of shift duration; populated on clockOut */
    durationMs: bigint("durationMs", { mode: "number" }),
    /** UTC epoch ms when this shift was auto-closed by the system (null = manual or still open). */
    autoClosedAt: bigint("autoClosedAt", { mode: "number" }),
    createdAt: bigint("createdAt", { mode: "number" }).notNull(),
  },
  (t) => ({
    traineeDate: index("idx_agent_shifts_trainee_date").on(t.traineeCode, t.date),
    openOnly: index("idx_shift_open").on(t.clockOut),
    traineeClockIn: index("idx_shift_trainee_clockin").on(t.traineeCode, t.clockIn),
  })
);
export type AgentShift = typeof agentShifts.$inferSelect;
export type InsertAgentShift = typeof agentShifts.$inferInsert;

// ── Assignment history ───────────────────────────────────────────────────────
// Batch 11 (ASSIGN-01): tracks campaign and team-leader changes over time.
export const assignmentHistory = mysqlTable("assignment_history", {
  id: int("id").autoincrement().primaryKey(),
  traineeCode: varchar("traineeCode", { length: 100 }).notNull(),
  /** "campaign" or "team_leader" */
  changeType: mysqlEnum("changeType", ["campaign", "team_leader"]).notNull(),
  previousValue: varchar("previousValue", { length: 255 }),
  newValue: varchar("newValue", { length: 255 }),
  changedBy: varchar("changedBy", { length: 255 }),       // name/email of the user who made the change
  changedAt: bigint("changedAt", { mode: "number" }).notNull(),
  note: varchar("note", { length: 500 }),
}, (t) => ({
  traineeIdx: index("idx_assign_hist_trainee").on(t.traineeCode),
  changedAtIdx: index("idx_assign_hist_date").on(t.changedAt),
}));
export type AssignmentHistoryRow = typeof assignmentHistory.$inferSelect;

// ─── Leave policies — per-client leave configuration ─────────────────────────
export const leavePolicies = mysqlTable("leave_policies", {
  id: int("id").autoincrement().primaryKey(),
  clientId: int("clientId"),                                     // null = global default
  annualDays: int("annualDays").notNull().default(21),           // اعتيادية
  casualDays: int("casualDays").notNull().default(6),            // عارضة
  probationMonths: int("probationMonths").notNull().default(0),  // months before eligible
  prorateEnabled: boolean("prorateEnabled").notNull().default(true),
  carryOverEnabled: boolean("carryOverEnabled").notNull().default(false),
  carryOverMaxDays: int("carryOverMaxDays").notNull().default(0),// 0 = unlimited when carry-over on
  updatedAt: bigint("updatedAt", { mode: "number" }).notNull(),
  updatedBy: varchar("updatedBy", { length: 255 }),
}, (t) => ({
  uqClient: uniqueIndex("uq_leave_policy_client").on(t.clientId),
}));
export type LeavePolicy = typeof leavePolicies.$inferSelect;

// ─── Scorecard entries — manual KPI values per client per month ──────────────
export const scorecardEntries = mysqlTable("scorecard_entries", {
  id: int("id").autoincrement().primaryKey(),
  clientId: int("clientId").notNull(),
  month: varchar("month", { length: 7 }).notNull(),              // YYYY-MM
  kpiKey: varchar("kpiKey", { length: 100 }).notNull(),
  value: varchar("value", { length: 100 }).notNull(),
  updatedBy: varchar("updatedBy", { length: 255 }),
  updatedAt: bigint("updatedAt", { mode: "number" }).notNull(),
}, (t) => ({
  uqEntry: uniqueIndex("uq_scorecard_entry").on(t.clientId, t.month, t.kpiKey),
}));
export type ScorecardEntry = typeof scorecardEntries.$inferSelect;
