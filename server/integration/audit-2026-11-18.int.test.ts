/**
 * Audit 18 Nov 2026 — regression tests for fixes A01–A09 (real database; see batch6.int.test.ts for setup).
 * Each test failed before the fix (the "before" versions are in the audit report).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";

const URL_ = process.env.TEST_DATABASE_URL;
const enabled = !!URL_ && /\/[A-Za-z0-9_]+_it(\?|$)/.test(URL_);
if (enabled) process.env.DATABASE_URL = URL_;
vi.mock("../_core/portalLock", () => ({ getPortalLock: vi.fn(async () => ({ locked: false })), invalidatePortalLockCache: vi.fn(), isPortalLocked: vi.fn(async () => ({ locked: false })) }));
const OWNER = { id: 1, openId: "owner-open-id", role: "owner", name: "Owner", email: "owner@tanis-eg.com", permissions: ["*"] };
vi.mock("../_core/sdk", () => ({ sdk: { authenticateRequest: vi.fn(async () => ({ ...OWNER })) } }));

let appRouter: typeof import("../routers")["appRouter"];
let raw: mysql.Connection;
const staff = (role: string, extra: Record<string, unknown> = {}) => ({ user: { id: 1, openId: `u-${role}`, role, name: `T ${role}`, email: `${role}@x.com`, ...extra }, agent: null, req: { headers: {}, protocol: "https" }, res: { cookie: () => {}, clearCookie: () => {} } } as never);
const asAgent = (candidateId: number, traineeCode: string) => ({ user: null, agent: { candidateId, traineeCode, issuedAt: Date.now(), mustChangePassword: false }, req: { headers: {}, protocol: "https" }, res: { cookie: () => {}, clearCookie: () => {} } } as never);
const q = async <T = Record<string, unknown>>(sql: string, a: unknown[] = []) => (await raw.query(sql, a))[0] as T[];
const one = async <T = Record<string, unknown>>(sql: string, a: unknown[] = []) => (await q<T>(sql, a))[0];
const ins = async (sql: string, a: unknown[] = []) => ((await raw.query(sql, a)) as unknown as [{ insertId: number }])[0].insertId;
const key = (p: string) => `${p}-${Math.random().toString(36).slice(2, 12)}`;
const TABLES = ["payment_events", "payroll_adjustments", "payroll_records", "commissions", "agent_credentials", "workforce_agents", "candidates",
  "campaigns", "clients", "agent_requests", "agent_separations", "exit_process", "audit_log", "agent_shifts", "leave_balances", "agent_payment_methods", "trainee_code_ledger"];

describe.skipIf(!enabled)("Audit 18 Nov 2026 fixes (real DB)", () => {
  beforeAll(async () => { raw = await mysql.createConnection({ uri: URL_! }); ({ appRouter } = await import("../routers")); });
  beforeEach(async () => { for (const t of TABLES) await raw.query(`DELETE FROM \`${t}\``).catch(() => {}); });
  afterAll(async () => { (await import("../db")).closeDbPool(); await raw?.end(); });

  it("A02: force-deleting one management record removes only that record; one with pay history is refused", async () => {
    for (const [code, name] of [["MGMT-1", "HR Manager"], ["MGMT-2", "Ops Manager"], ["MGMT-3", "Team Lead"]]) {
      await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, employeeType, agentStatus) VALUES (?, 0, ?, 'manager', 'active')", [code, name]);
    }
    const m1 = await one<{ id: number }>("SELECT id FROM workforce_agents WHERE traineeCode='MGMT-1'");
    await raw.query("INSERT INTO payroll_records (agentCode, workforceAgentId, month, baseSalary, netPay) VALUES ('MGMT-1', ?, '2026-10', 30000, 30000)", [m1!.id]);
    const ops = appRouter.createCaller(staff("ops_manager")).workforce;
    await ops.forceDelete({ traineeCode: "MGMT-3" });
    expect((await q<{ traineeCode: string }>("SELECT traineeCode FROM workforce_agents ORDER BY traineeCode")).map(r => r.traineeCode)).toEqual(["MGMT-1", "MGMT-2"]);
    await expect(ops.forceDelete({ traineeCode: "MGMT-1" })).rejects.toThrow(/payroll\/commission history/);
    await expect(appRouter.createCaller(staff("hr")).candidates.delete({ id: 0 })).rejects.toThrow();
    const { deleteCandidate } = await import("../db");
    await expect(deleteCandidate(0)).rejects.toThrow(/no candidate behind it/);
    expect((await q("SELECT id FROM workforce_agents")).length).toBe(2);
  });

  it("A04: a bonus on a payroll row with no CRDTS is on the payslip, on the Payroll page, AND in what Mark paid pays", async () => {
    const cid = await ins("INSERT INTO candidates (name, status) VALUES ('Quantum Agent','hired')");
    await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, agentStatus) VALUES ('T-900', ?, 'Quantum Agent', 'active')", [cid]);
    const id = await ins("INSERT INTO payroll_records (agentCode, crdts, month, baseSalary, netPay, paymentStatus) VALUES ('T-900', NULL, '2026-10', 10000, 10000, 'pending')");
    const f = appRouter.createCaller(staff("finance"));
    await f.adjustments.add({ crdts: "T-900", month: "2026-10", type: "bonus", label: "Attendance bonus", amount: 1500 });
    const slip = await appRouter.createCaller(asAgent(cid, "T-900")).payrollV2.getMyRecordFromCookie({ month: "2026-10" });
    expect(slip?.adjustments.length).toBe(1);
    const page = await f.payrollV2.getStatusPage({ month: "2026-10" });
    expect(page[0]!.adjustments.length).toBe(1);
    expect(page[0]!.fullName).toBe("Quantum Agent"); // used to show with no name
    await f.payrollV2.setStatus({ id, status: "paid", idempotencyKey: key("pay") });
    const rec = await one<{ amountPaid: string; paymentStatus: string }>("SELECT amountPaid, paymentStatus FROM payroll_records WHERE id=?", [id]);
    expect(Number(rec!.amountPaid)).toBe(11500);
    expect(rec!.paymentStatus).toBe("paid");
    // A later bonus re-opens the row (owed went up) — and a legacy unowned adjustment under the staff code counts too.
    await raw.query("INSERT INTO payroll_adjustments (crdts, month, type, amount, label, createdAt) VALUES ('T-900','2026-10','bonus',200,'legacy unowned',?)", [Date.now()]);
    const { recomputePaymentStatusByCrdtsMonth } = await import("../db");
    await recomputePaymentStatusByCrdtsMonth("T-900", "2026-10");
    expect((await one<{ paymentStatus: string }>("SELECT paymentStatus FROM payroll_records WHERE id=?", [id]))!.paymentStatus).toBe("pending");
    // Another no-CRDTS agent's adjustments never leak onto this row.
    const id2 = await ins("INSERT INTO payroll_records (agentCode, crdts, month, baseSalary, netPay) VALUES ('T-901X', NULL, '2026-10', 5000, 5000)");
    const { getPayrollRecordWithAdjustments } = await import("../db");
    expect((await getPayrollRecordWithAdjustments(id2))!.adjustments.length).toBe(0);
  });

  it("A03: an agent record can't take a staff login's email, and the owner is never demoted by the agent check", async () => {
    const cid = await ins("INSERT INTO candidates (name, status) VALUES ('Some Agent','hired')");
    await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, agentStatus, employeeType) VALUES ('T-901', ?, 'Some Agent', 'active', 'agent')", [cid]);
    await raw.query("DELETE FROM users WHERE openId IN ('owner-open-id','hr-open-id')");
    await raw.query("INSERT INTO users (openId, name, email, role) VALUES ('owner-open-id','Owner','owner@tanis-eg.com','owner'), ('hr-open-id','HR','hr.person@tanis-eg.com','hr')");
    // Batch 49: a team lead no longer edits e-mail at all, so the rule is proven through HR, who can.
    await expect(appRouter.createCaller(staff("team_lead")).workforce.update({ traineeCode: "T-901", email: "agent.own@gmail.com" })).rejects.toThrow(/Ask HR to change: email/);
    const tl = appRouter.createCaller(staff("hr")).workforce;
    await expect(tl.update({ traineeCode: "T-901", email: "Owner@Tanis-EG.com" })).rejects.toThrow(/Hub staff login/);
    await expect(tl.update({ traineeCode: "T-901", email: "hr.person@tanis-eg.com" })).rejects.toThrow(/Hub staff login/);
    await tl.update({ traineeCode: "T-901", email: "agent.own@gmail.com" }); // an ordinary email still saves
    // Even if such a row already exists in the data, the owner keeps access.
    await raw.query("UPDATE workforce_agents SET email='owner@tanis-eg.com' WHERE traineeCode='T-901'");
    const { createContext } = await import("../_core/context");
    expect((await createContext({ req: { headers: {} }, res: {} } as never)).user?.role).toBe("owner");
    await raw.query("DELETE FROM users WHERE openId IN ('owner-open-id','hr-open-id')");
  });

  it("A01: commission upload is stored under the dialer number, is NOT copied to payroll, and shows as an alarm on the Payroll page", async () => {
    const cid = await ins("INSERT INTO candidates (name, status) VALUES ('Comm Agent','hired')");
    await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, crdts, agentStatus) VALUES ('T-902', ?, 'Comm Agent', '720001', 'active')", [cid]);
    const f = appRouter.createCaller(staff("finance"));
    await f.payrollV2.uploadPayrollV2({ month: "2026-12", columns: ["CRDTS", "Base Salary", "Working Hours", "Total Deductions", "NET PAY"],
      rows: [{ crdts: "720001", baseSalary: 9000, workingHours: 160, totalDeductions: 0, netPay: 9000 }, { crdts: "799999", baseSalary: 1000, workingHours: 10, totalDeductions: 0, netPay: 1000 }] });
    const up = await f.commission.upload({ paymentCycle: "2026-12", rows: [{ crdts: "720001", commissionEgp: 2400, performanceMonth: "2026-10" }] });
    expect(up.count).toBe(1);
    expect((await q<{ crdts: string }>("SELECT crdts FROM commissions WHERE paymentCycle='2026-12'")).map(r => r.crdts)).toEqual(["720001"]);
    const rec = await one<{ id: number; commissionEgp: string | null }>("SELECT id, commissionEgp FROM payroll_records WHERE crdts='720001' AND month='2026-12'");
    expect(rec!.commissionEgp == null || Number(rec!.commissionEgp) === 0).toBe(true); // nothing attached automatically
    let page = await f.payrollV2.getStatusPage({ month: "2026-12" });
    const mine = () => page.find(r => r.crdts === "720001")!;
    expect(mine().commissionOnFileEgp).toBe(2400); // the alarm
    expect(mine().unknownAgent).toBe(false);
    expect(page.find(r => r.crdts === "799999")!.unknownAgent).toBe(true); // unknown number: kept, flagged
    // An older record saved under the staff code still raises the alarm (before the data repair runs).
    await raw.query("UPDATE commissions SET crdts='T-902' WHERE crdts='720001'");
    page = await f.payrollV2.getStatusPage({ month: "2026-12" });
    expect(mine().commissionOnFileEgp).toBe(2400);
    // Typing it on the row is what puts it in the total.
    await f.payrollV2.updateRecord({ id: rec!.id, data: { commissionEgp: "2400" } });
    expect(Number((await one<{ commissionEgp: string }>("SELECT commissionEgp FROM payroll_records WHERE id=?", [rec!.id]))!.commissionEgp)).toBe(2400);
  });

  it("A05: a PAID payroll row can't be edited; a part-paid row can't be lowered below what was paid", async () => {
    const id = await ins("INSERT INTO payroll_records (crdts, month, baseSalary, netPay, commissionEgp, paymentStatus) VALUES ('730001','2026-10', 8000, 8000, 2000, 'pending')");
    const f = appRouter.createCaller(staff("finance")).payrollV2;
    await f.partialPay({ id, amountPaid: 9000, idempotencyKey: key("pp") });
    await expect(f.updateRecord({ id, data: { commissionEgp: "500" } })).rejects.toThrow(/already paid on this row/); // 8,500 < 9,000 paid
    await f.updateRecord({ id, data: { commissionEgp: "2500" } }); // raising is fine: owed 10,500, still pending
    expect((await one<{ paymentStatus: string }>("SELECT paymentStatus FROM payroll_records WHERE id=?", [id]))!.paymentStatus).toBe("pending");
    await f.payRemaining({ id, idempotencyKey: key("rem") });
    await expect(f.updateRecord({ id, data: { commissionEgp: "100" } })).rejects.toThrow(/already paid/);
    const rec = await one<{ amountPaid: string; commissionEgp: string }>("SELECT amountPaid, commissionEgp FROM payroll_records WHERE id=?", [id]);
    expect(Number(rec!.amountPaid)).toBe(10500);
    expect(Number(rec!.commissionEgp)).toBe(2500);
  });

  it("A06: approveResignation only accepts this agent's own open resignation request, and separations are audited", async () => {
    const a = await ins("INSERT INTO candidates (name, status) VALUES ('Agent A','hired')");
    const b = await ins("INSERT INTO candidates (name, status) VALUES ('Agent B','hired')");
    await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, agentStatus) VALUES ('T-A', ?, 'Agent A', 'active'), ('T-B', ?, 'Agent B', 'active')", [a, b]);
    const other = await ins("INSERT INTO agent_requests (candidateId, traineeCode, type, subject, message, status) VALUES (?, 'T-B', 'salary', 'Salary question', 'When is payday?', 'pending')", [b]);
    const leave = await ins("INSERT INTO agent_requests (candidateId, traineeCode, type, subject, message, status) VALUES (?, 'T-A', 'leave', 'Day off', 'x', 'pending')", [a]);
    const mine = await ins("INSERT INTO agent_requests (candidateId, traineeCode, type, subject, message, status) VALUES (?, 'T-A', 'resignation', 'Resignation', 'Leaving', 'pending')", [a]);
    const sep = appRouter.createCaller(staff("ops_manager")).separation;
    await expect(sep.approveResignation({ agentCode: "T-A", requestId: other, adminLastWorkingDay: "2020-01-01" })).rejects.toThrow(/different agent/);
    await expect(sep.approveResignation({ agentCode: "T-A", requestId: leave, adminLastWorkingDay: "2020-01-01" })).rejects.toThrow(/not a resignation/);
    expect((await one<{ agentStatus: string }>("SELECT agentStatus FROM workforce_agents WHERE traineeCode='T-A'"))!.agentStatus).toBe("active");
    expect((await one<{ status: string }>("SELECT status FROM agent_requests WHERE id=?", [other]))!.status).toBe("pending");
    await sep.approveResignation({ agentCode: "T-A", requestId: mine, adminLastWorkingDay: "2020-01-01" });
    expect((await one<{ agentStatus: string }>("SELECT agentStatus FROM workforce_agents WHERE traineeCode='T-A'"))!.agentStatus).toBe("resigned");
    await expect(sep.approveResignation({ agentCode: "T-A", requestId: mine })).rejects.toThrow(/already resolved/);
    // Batch 48: an exit needs a reason from the list and notes.
    await expect(sep.terminate({ agentCode: "T-B", reason: "No show" })).rejects.toThrow(/Choose a reason for the termination/);
    await sep.terminate({ agentCode: "T-B", reasonCode: "abandonment", reason: "No show for a week" });
    const actions = (await q<{ action: string }>("SELECT action FROM audit_log ORDER BY id")).map(r => r.action);
    expect(actions).toEqual(expect.arrayContaining(["approve_resignation", "terminate_agent"]));
  });

  it("A08: only HR / managers can blacklist a candidate, including through a stage change", async () => {
    const c = await ins("INSERT INTO candidates (name, status) VALUES ('Candidate','applied')");
    // Batch 47: a blacklisting needs a reason and notes; with both given, the role rule is what stops BD.
    const why = { reasonCode: "misconduct", detail: "Abusive to the recruiter" };
    await expect(appRouter.createCaller(staff("hr")).candidates.updateStatus({ id: c, status: "blacklisted" })).rejects.toThrow(/Choose a reason for the blacklisting/);
    await expect(appRouter.createCaller(staff("bd")).candidates.updateStatus({ id: c, status: "blacklisted", ...why })).rejects.toThrow(/Only HR and managers/);
    await appRouter.createCaller(staff("bd")).candidates.updateStatus({ id: c, status: "whatsapp_sent" });
    await appRouter.createCaller(staff("hr")).candidates.updateStatus({ id: c, status: "blacklisted", ...why });
    expect((await one<{ status: string }>("SELECT status FROM candidates WHERE id=?", [c]))!.status).toBe("blacklisted");
  });

  it("A09: a locked-out staff user (permissions = null) can't read pay or performance through the agent endpoints", async () => {
    const c = await ins("INSERT INTO candidates (name, status) VALUES ('X','hired')");
    await raw.query("INSERT INTO payroll_records (candidateId, agentCode, month, baseSalary, netPay) VALUES (?, 'T-X', '2026-10', 7000, 7000)", [c]);
    const locked = appRouter.createCaller(staff("finance", { permissions: null }));
    await expect(locked.agent.getPayroll({ candidateId: c })).rejects.toThrow();
    await expect(locked.agent.getPerformance({ candidateId: c })).rejects.toThrow();
    expect(((await appRouter.createCaller(staff("finance")).agent.getPayroll({ candidateId: c })) as unknown[]).length).toBe(1);
  });

  it("Frozen agents and logins older than 24 hours have no portal session; on-notice agents keep theirs", async () => {
    const jwt = (await import("jsonwebtoken")).default;
    const { ENV } = await import("../_core/env");
    const { resolveAgentSession, invalidateAgentSessionCache, AGENT_COOKIE } = await import("../_core/agentAuth");
    const { AGENT_SESSION_SECONDS, AGENT_SESSION_VERSION } = await import("../_core/agentSessionToken");
    const mk = async (code: string, status: string) => {
      const cid = await ins("INSERT INTO candidates (name, status) VALUES (?, 'hired')", [code]);
      await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, agentStatus) VALUES (?, ?, ?, ?)", [code, cid, code, status]);
      await raw.query("INSERT INTO agent_credentials (candidateId, traineeCode, passwordHash, mustChangePassword) VALUES (?, ?, 'x', 0)", [cid, code]);
      return cid;
    };
    const session = (cid: number, code: string, ageHours = 0, legacy = false) => {
      const iat = Math.floor(Date.now() / 1000) - ageHours * 3600;
      const token = jwt.sign({ candidateId: cid, traineeCode: code, type: "agent", iat,
        ...(!legacy ? { sessionVersion: AGENT_SESSION_VERSION, sessionDeadline: (iat + AGENT_SESSION_SECONDS) * 1000 } : {}),
      }, ENV.cookieSecret, { expiresIn: legacy ? "30d" : AGENT_SESSION_SECONDS });
      invalidateAgentSessionCache(code);
      return resolveAgentSession({ headers: { cookie: `${AGENT_COOKIE}=${token}` } } as never);
    };
    const active = await mk("T-ACT", "active");
    const frozen = await mk("T-FRZ", "frozen");
    expect((await session(active, "T-ACT"))?.traineeCode).toBe("T-ACT");
    expect(await session(active, "T-ACT", 23)).not.toBeNull();
    expect(await session(active, "T-ACT", 25)).toBeNull();   // expired versioned login
    expect(await session(active, "T-ACT", 0, true)).toBeNull(); // even newly issued legacy 30-day tokens are refused
    expect(await session(active, "T-ACT", 23, true)).toBeNull();
    expect(await session(active, "T-ACT", 25, true)).toBeNull();
    expect(await session(frozen, "T-FRZ")).toBeNull();
    // On notice = still active with a pending separation → keeps access.
    await raw.query("INSERT INTO agent_separations (agentCode, type, reason, effectiveAt, appliedAt) VALUES ('T-ACT','resignation_request','notice', ?, NULL)", [Date.now() + 7 * 86_400_000]);
    expect(await session(active, "T-ACT")).not.toBeNull();
  });

  it("Management salaries are visible to HR and the owner only", async () => {
    await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, employeeType, agentStatus) VALUES ('MGMT-9', 0, 'Ops Manager', 'ops_manager', 'active')");
    const cid = await ins("INSERT INTO candidates (name, status) VALUES ('Agent','hired')");
    await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, crdts, agentStatus) VALUES ('T-77', ?, 'Agent', '740001', 'active')", [cid]);
    const hr = appRouter.createCaller(staff("hr"));
    const created = await hr.auth.createManagementPayroll({ staffCode: "MGMT-9", month: "2026-10", baseSalary: 40000, bonuses: 0, deductions: 0 });
    await raw.query("INSERT INTO payroll_records (crdts, month, baseSalary, netPay) VALUES ('740001','2026-10', 9000, 9000)");
    for (const role of ["hr", "owner"]) {
      expect((await appRouter.createCaller(staff(role)).payrollV2.getStatusPage({ month: "2026-10" })).length).toBe(2);
    }
    for (const role of ["finance", "manager", "admin"]) {
      const c = appRouter.createCaller(staff(role)).payrollV2;
      const page = await c.getStatusPage({ month: "2026-10" });
      expect(page.map(r => r.crdts)).toEqual(["740001"]);
      expect((await c.statsForMonth({ month: "2026-10" }))!.headcount).toBe(1);
      await expect(c.setStatus({ id: created.id, status: "paid", idempotencyKey: key("m") })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(c.updateRecord({ id: created.id, data: { baseSalary: "1" } })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(c.paymentHistory({ id: created.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await hr.payrollV2.setStatus({ id: created.id, status: "paid", idempotencyKey: key("m") });
    expect((await one<{ paymentStatus: string }>("SELECT paymentStatus FROM payroll_records WHERE id=?", [created.id]))!.paymentStatus).toBe("paid");
  });
});
