/**
 * Batch 6 — REAL database integration tests (MySQL 8 / TiDB-compatible). No mocks of the data layer.
 *
 * Runs only when TEST_DATABASE_URL is set, and refuses any database whose name does not end in "_it"
 * so it can never touch production. Prepare the database with:
 *     node scripts/it-setup.mjs        (builds the schema, applies migrations)
 * then:
 *     TEST_DATABASE_URL=mysql://user:pass@127.0.0.1:3306/tanis_it pnpm vitest run server/integration
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import fs from "node:fs";
import path from "node:path";

const URL_ = process.env.TEST_DATABASE_URL;
const enabled = !!URL_ && /\/[A-Za-z0-9_]+_it(\?|$)/.test(URL_);
if (URL_ && !enabled) throw new Error("TEST_DATABASE_URL must point at a database whose name ends in _it");
if (enabled) process.env.DATABASE_URL = URL_;

vi.mock("../_core/portalLock", () => ({ getPortalLock: vi.fn(async () => ({ locked: false })), invalidatePortalLockCache: vi.fn() }));

type Router = typeof import("../routers")["appRouter"];
let appRouter: Router;
let raw: mysql.Connection;
let withRequestId: typeof import("../_core/requestContext")["withRequestId"];

const staff = (role: string, openId = `u-${role}`) => ({
  user: { id: 1, openId, role, name: `Test ${role}`, email: `${role}@example.com` },
  agent: null, req: { headers: {}, protocol: "https" }, res: { cookie: () => {}, clearCookie: () => {} },
} as never);
const agent = (candidateId: number, traineeCode: string) => ({
  user: null, agent: { candidateId, traineeCode, issuedAt: Date.now(), mustChangePassword: false },
  req: { headers: {}, protocol: "https" }, res: { cookie: () => {}, clearCookie: () => {} },
} as never);
const q = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await raw.query(sql, args))[0] as T[];
const one = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await q<T>(sql, args))[0];
const num = (v: unknown) => Number(v ?? 0);
const key = (p: string) => `${p}-${Math.random().toString(36).slice(2, 12)}`;
const COLS = ["CRDTS", "Agent Code", "Alias", "Base Salary (EGP)", "Working Hours", "Coaching Bonus (EGP)", "Total Deductions (EGP)", "NET PAY (EGP)"];
const MONTH = "2026-10";

const TABLES = ["payment_events", "payroll_adjustments", "payroll_records", "leave_requests", "leave_balances", "agent_requests",
  "schedule_overrides", "schedule_change_requests", "integrations_tokens", "audit_log", "bd_users", "users", "crdts_archive",
  "agent_credentials", "workforce_agents", "candidates", "campaigns", "clients", "agent_shifts", "agent_aux_logs"];

async function seedAgent(code: string, crdts: string | null, opts: { status?: string; campaignId?: number; off1?: number; off2?: number; shift?: string } = {}) {
  const [c] = await raw.query("INSERT INTO candidates (name, status) VALUES (?, 'hired')", [`Agent ${code}`]) as unknown as [{ insertId: number }];
  const cid = c.insertId;
  await raw.query(
    "INSERT INTO workforce_agents (traineeCode, candidateId, fullName, crdts, agentStatus, isActive, campaignId, offDay1, offDay2, shiftHours) VALUES (?,?,?,?,?,?,?,?,?,?)",
    [code, cid, `Agent ${code}`, crdts, opts.status ?? "active", (opts.status ?? "active") === "active", opts.campaignId ?? null, opts.off1 ?? 5, opts.off2 ?? 6, opts.shift ?? "9:00 AM - 5:00 PM"]);
  await raw.query("INSERT INTO agent_credentials (candidateId, traineeCode, passwordHash, mustChangePassword) VALUES (?,?,?,0)", [cid, code, "x"]);
  const wa = await one<{ id: number }>("SELECT id FROM workforce_agents WHERE traineeCode = ?", [code]);
  return { candidateId: cid, workforceId: wa!.id };
}

describe.skipIf(!enabled)("Batch 6 integration (real MySQL)", () => {
  beforeAll(async () => {
    raw = await mysql.createConnection({ uri: URL_!, multipleStatements: false });
    await raw.query("SET FOREIGN_KEY_CHECKS = 0");
    for (const t of TABLES) await raw.query(`DELETE FROM \`${t}\``);
    await raw.query("SET FOREIGN_KEY_CHECKS = 1");
    ({ appRouter } = await import("../routers"));
    ({ withRequestId } = await import("../_core/requestContext"));
  });
  afterAll(async () => {
    const { closeDbPool } = await import("../db");
    await closeDbPool();
    await raw?.end();
  });

  // ── Payroll: upload → adjustment → partial → full, with idempotency and concurrency ─────────────
  describe("payroll end to end", () => {
    let A: { candidateId: number; workforceId: number };
    let recId = 0;
    beforeAll(async () => {
      A = await seedAgent("T-PAY1", "114063,114070");
      await seedAgent("T-PAY2", "200001");
    });

    it("strict upload rejects duplicates and writes nothing", async () => {
      const c = appRouter.createCaller(staff("finance")).payrollV2;
      await expect(c.uploadPayrollV2({ month: MONTH, columns: COLS, rows: [
        { crdts: "114070", agentCode: "T-PAY1", baseSalary: 10000, workingHours: 160, totalDeductions: 0, netPay: 10000 },
        { crdts: "114063", agentCode: "T-PAY1", baseSalary: 10000, workingHours: 160, totalDeductions: 0, netPay: 10000 },
      ] })).rejects.toThrow(/duplicate/);
      expect((await one<{ n: number }>("SELECT COUNT(*) n FROM payroll_records"))!.n).toBe(0);
    });

    it("upload stores rows with the immutable owner id", async () => {
      await withRequestId("req-upload-0001", () => appRouter.createCaller(staff("finance")).payrollV2.uploadPayrollV2({ month: MONTH, columns: COLS, rows: [
        { crdts: "114070", agentCode: "T-PAY1", alias: "A", baseSalary: 10000, workingHours: 160, totalDeductions: 500, netPay: 9500 },
        { crdts: "200001", agentCode: "T-PAY2", alias: "B", baseSalary: 8000, workingHours: 160, totalDeductions: 0, netPay: 8000 },
      ] }));
      const r = await one<{ id: number; workforceAgentId: number; netPay: string }>("SELECT id, workforceAgentId, netPay FROM payroll_records WHERE crdts = '114070'");
      expect(r!.workforceAgentId).toBe(A.workforceId);
      recId = r!.id;
      const audit = await one<{ requestId: string }>("SELECT requestId FROM audit_log WHERE action = 'upload_payroll_v2'");
      expect(audit!.requestId).toBe("req-upload-0001");
    });

    it("a bonus stored under the sibling dialer id counts toward what is owed", async () => {
      await appRouter.createCaller(staff("finance")).adjustments.add({ crdts: "114063", month: MONTH, type: "bonus", label: "Target", amount: 500 });
      const adj = await one<{ workforceAgentId: number }>("SELECT workforceAgentId FROM payroll_adjustments");
      expect(adj!.workforceAgentId).toBe(A.workforceId);
      const page = await appRouter.createCaller(staff("finance")).payrollV2.getStatusPage({ month: MONTH }) as Array<{ id: number; adjustments: unknown[]; traineeCode: string | null }>;
      const mine = page.find(p => p.id === recId)!;
      expect(mine.traineeCode).toBe("T-PAY1");
      expect(mine.adjustments).toHaveLength(1);
    });

    it("partial payment is recorded once even when the same request is retried", async () => {
      const c = appRouter.createCaller(staff("finance")).payrollV2;
      const k = key("pp");
      const first = await c.partialPay({ id: recId, amountPaid: 1000, idempotencyKey: k });
      const retry = await c.partialPay({ id: recId, amountPaid: 1000, idempotencyKey: k });
      expect(first.replayed).toBe(false);
      expect(retry.replayed).toBe(true);
      expect(num((await one("SELECT amountPaid FROM payroll_records WHERE id = ?", [recId]))!.amountPaid)).toBe(1000);
      expect((await q("SELECT * FROM payment_events WHERE payrollRecordId = ?", [recId]))).toHaveLength(1);
    });

    it("the same key sent 5 times IN PARALLEL pays once", async () => {
      const c = appRouter.createCaller(staff("finance")).payrollV2;
      const k = key("par");
      const res = await Promise.allSettled(Array.from({ length: 5 }, () => c.partialPay({ id: recId, amountPaid: 250, idempotencyKey: k })));
      expect(res.every(r => r.status === "fulfilled")).toBe(true);
      expect(num((await one("SELECT amountPaid FROM payroll_records WHERE id = ?", [recId]))!.amountPaid)).toBe(1250);
      expect((await q("SELECT * FROM payment_events WHERE idempotencyKey = ?", [k]))).toHaveLength(1);
    });

    it("5 DIFFERENT parallel payments all land (no lost update)", async () => {
      const c = appRouter.createCaller(staff("finance")).payrollV2;
      await Promise.all(Array.from({ length: 5 }, () => c.partialPay({ id: recId, amountPaid: 100, idempotencyKey: key("lost") })));
      expect(num((await one("SELECT amountPaid FROM payroll_records WHERE id = ?", [recId]))!.amountPaid)).toBe(1750);
    });

    it("overpaying is refused and leaves no event", async () => {
      const before = (await q("SELECT id FROM payment_events")).length;
      await expect(appRouter.createCaller(staff("finance")).payrollV2.partialPay({ id: recId, amountPaid: 999999, idempotencyKey: key("over") })).rejects.toThrow(/remaining balance/);
      expect((await q("SELECT id FROM payment_events")).length).toBe(before);
    });

    it("pay remaining settles exactly the amount owed (net + bonus) and flips to paid", async () => {
      await appRouter.createCaller(staff("finance")).payrollV2.payRemaining({ id: recId, idempotencyKey: key("rem") });
      const r = await one<{ amountPaid: string; paymentStatus: string }>("SELECT amountPaid, paymentStatus FROM payroll_records WHERE id = ?", [recId]);
      expect(num(r!.amountPaid)).toBe(10000); // 9500 net + 500 bonus
      expect(r!.paymentStatus).toBe("paid");
      const events = await q<{ eventType: string; amount: string }>("SELECT eventType, amount FROM payment_events WHERE payrollRecordId = ? ORDER BY id", [recId]);
      expect(events.map(e => e.eventType)).toEqual(["partial", "partial", "partial", "partial", "partial", "partial", "partial", "pay_remaining"]);
      expect(events.reduce((s, e) => s + num(e.amount), 0)).toBe(10000);
    });

    it("bulk partial pay with one key is idempotent and parallel-safe", async () => {
      const b = await one<{ id: number }>("SELECT id FROM payroll_records WHERE crdts = '200001'");
      const c = appRouter.createCaller(staff("finance")).payrollV2;
      const k = key("bulk");
      await Promise.all(Array.from({ length: 4 }, () => c.bulkPartialPay({ ids: [b!.id], amountEach: 3000, month: MONTH, idempotencyKey: k })));
      expect(num((await one("SELECT amountPaid FROM payroll_records WHERE id = ?", [b!.id]))!.amountPaid)).toBe(3000);
    });

    it("unauthorised roles cannot pay", async () => {
      await expect(appRouter.createCaller(staff("team_lead")).payrollV2.partialPay({ id: recId, amountPaid: 1, idempotencyKey: key("tl") })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  });

  // ── Leave: exact dates, approval/cancellation, year split, unpaid ≠ PTO, concurrency ──────────────
  describe("leave", () => {
    let L: { candidateId: number; workforceId: number };
    const future = (days: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
    beforeAll(async () => { L = await seedAgent("T-LV1", "300001", { off1: 5, off2: 6 }); });

    it("submit creates request + leave atomically and the leave carries the owner id", async () => {
      const d1 = future(30), d2 = future(34);
      await appRouter.createCaller(agent(L.candidateId, "T-LV1")).requests.submit({ type: "paid_leave", subject: "Trip", message: "x", requestedDates: [d1, d2] });
      const lr = await one<{ id: number; days: number; leaveDates: string; workforceAgentId: number; agentRequestId: number }>("SELECT * FROM leave_requests WHERE traineeCode = 'T-LV1'");
      expect(lr!.days).toBe(2);
      expect(JSON.parse(lr!.leaveDates)).toEqual([d1, d2]);
      expect(lr!.workforceAgentId).toBe(L.workforceId);
      expect(lr!.agentRequestId).toBeTruthy();
    });

    it("an overlapping submit rolls back BOTH rows (no ghost request)", async () => {
      const before = (await q("SELECT id FROM agent_requests")).length;
      await expect(appRouter.createCaller(agent(L.candidateId, "T-LV1")).requests.submit({ type: "paid_leave", subject: "Dup", message: "x", requestedDates: [future(30)] })).rejects.toThrow(/already covers/);
      expect((await q("SELECT id FROM agent_requests")).length).toBe(before);
    });

    it("approve debits the balance; cancel re-credits it", async () => {
      const lr = await one<{ id: number }>("SELECT id FROM leave_requests WHERE traineeCode = 'T-LV1'");
      await appRouter.createCaller(staff("hr")).leave.decide({ id: lr!.id, status: "approved", leaveType: "casual" });
      const year = Number(future(30).slice(0, 4));
      expect(num((await one("SELECT casualUsed FROM leave_balances WHERE traineeCode = 'T-LV1' AND year = ?", [year]))!.casualUsed)).toBe(2);
      await appRouter.createCaller(staff("hr")).leave.cancel({ id: lr!.id });
      expect(num((await one("SELECT casualUsed FROM leave_balances WHERE traineeCode = 'T-LV1' AND year = ?", [year]))!.casualUsed)).toBe(0);
    });

    it("concurrent approvals of the same request: exactly one wins, balance debited once", async () => {
      const [r] = await raw.query("INSERT INTO leave_requests (traineeCode, startDate, endDate, days, status, createdAt, leaveDates) VALUES ('T-LV1', ?, ?, 1, 'pending', ?, ?)", [future(60), future(60), Date.now(), JSON.stringify([future(60)])]) as unknown as [{ insertId: number }];
      const res = await Promise.allSettled(Array.from({ length: 4 }, () => appRouter.createCaller(staff("hr")).leave.decide({ id: r.insertId, status: "approved", leaveType: "casual" })));
      expect(res.filter(x => x.status === "fulfilled")).toHaveLength(1);
      const year = Number(future(60).slice(0, 4));
      expect(num((await one("SELECT casualUsed FROM leave_balances WHERE traineeCode = 'T-LV1' AND year = ?", [year]))!.casualUsed)).toBe(1);
    });

    it("Dec 31 + Jan 1 is debited one day to each year and re-credited the same way", async () => {
      const [r] = await raw.query("INSERT INTO leave_requests (traineeCode, startDate, endDate, days, status, createdAt, leaveDates) VALUES ('T-LV1', '2027-12-31', '2028-01-01', 2, 'pending', ?, ?)", [Date.now(), JSON.stringify(["2027-12-31", "2028-01-01"])]) as unknown as [{ insertId: number }];
      await appRouter.createCaller(staff("hr")).leave.decide({ id: r.insertId, status: "approved", leaveType: "annual" });
      expect(num((await one("SELECT annualUsed FROM leave_balances WHERE traineeCode='T-LV1' AND year=2027"))!.annualUsed)).toBe(1);
      expect(num((await one("SELECT annualUsed FROM leave_balances WHERE traineeCode='T-LV1' AND year=2028"))!.annualUsed)).toBe(1);
      await appRouter.createCaller(staff("hr")).leave.cancel({ id: r.insertId });
      expect(num((await one("SELECT annualUsed FROM leave_balances WHERE traineeCode='T-LV1' AND year=2027"))!.annualUsed)).toBe(0);
      expect(num((await one("SELECT annualUsed FROM leave_balances WHERE traineeCode='T-LV1' AND year=2028"))!.annualUsed)).toBe(0);
    });

    it("approved UNPAID leave is not PTO in the attendance report (item 2)", async () => {
      // Two approved leaves in a PAST week (Batch 10: future days are no longer scheduled) for a Sun–Thu worker
      // (off Fri/Sat): Mon 3 Nov 2025 casual, Tue 4 Nov 2025 unpaid.
      await raw.query("INSERT INTO leave_requests (traineeCode, startDate, endDate, days, status, leaveType, createdAt, leaveDates) VALUES ('T-LV1','2025-11-03','2025-11-03',1,'approved','casual',?,?), ('T-LV1','2025-11-04','2025-11-04',1,'approved','unpaid',?,?)",
        [Date.now(), '["2025-11-03"]', Date.now(), '["2025-11-04"]']);
      const rows = await appRouter.createCaller(staff("hr")).timeTracking.workedSummary({ traineeCode: "T-LV1", from: "2025-11-02", to: "2025-11-08" }) as Array<{ ptoHrs: number; unpaidLeaveHrs: number; unplannedHrs: number; scheduledHrs: number }>;
      expect(rows[0]!.ptoHrs).toBe(8);
      expect(rows[0]!.unpaidLeaveHrs).toBe(8);
      expect(rows[0]!.unplannedHrs).toBe(rows[0]!.scheduledHrs - 8); // unpaid stays inside unplanned
    });
  });

  // ── Item 1: no reactivation; item 3: contract signing ──────────────────────────────────────────
  describe("status and contracts", () => {
    it("a resigned agent cannot be reactivated by a profile edit", async () => {
      await seedAgent("T-LEFT", "400001", { status: "resigned" });
      await expect(appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-LEFT", agentStatus: "active" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect((await one<{ agentStatus: string }>("SELECT agentStatus FROM workforce_agents WHERE traineeCode='T-LEFT'"))!.agentStatus).toBe("resigned");
    });
    it("contract signing validates dates and writes probation fields, with before/after audit", async () => {
      await seedAgent("T-CON", null);
      await appRouter.createCaller(staff("hr")).documents.markContractSigned({ traineeCodes: ["T-CON"], contractStartDate: "2026-01-01", contractEndDate: "2027-01-01", probationEndDate: "2026-04-01", isOnProbation: true });
      const w = await one<{ contractSigned: number; probationEndDate: string; isOnProbation: number }>("SELECT contractSigned, probationEndDate, isOnProbation FROM workforce_agents WHERE traineeCode='T-CON'");
      expect(w).toMatchObject({ contractSigned: 1, probationEndDate: "2026-04-01", isOnProbation: 1 });
      const a = await one<{ beforeJson: string; afterJson: string; actorRole: string }>("SELECT beforeJson, afterJson, actorRole FROM audit_log WHERE action='mark_contract_signed' ORDER BY id DESC");
      expect(JSON.parse(a!.beforeJson)[0].contractSigned).toBeFalsy();
      expect(JSON.parse(a!.afterJson).contractSigned).toBe(true);
      expect(a!.actorRole).toBe("hr");
    });
  });

  // ── Item 12: swaps are dated overrides; approval is transactional ──────────────────────────────
  describe("schedule swaps", () => {
    it("a future-week swap creates overrides and never touches permanent off days", async () => {
      await seedAgent("T-SW1", "500001", { off1: 5, off2: 6 });
      await seedAgent("T-SW2", "500002", { off1: 0, off2: 1 });
      const [r] = await raw.query("INSERT INTO schedule_change_requests (requesterCode, targetCode, requesterNewOff1, requesterNewOff2, targetNewOff1, targetNewOff2, swapWeekOf, status) VALUES ('T-SW1','T-SW2',0,1,5,6,'2027-03-01','pending_manager')") as unknown as [{ insertId: number }];
      const res = await Promise.allSettled(Array.from({ length: 3 }, () => appRouter.createCaller(staff("hr")).scheduleChange.managerApprove({ id: r.insertId, approve: true })));
      expect(res.filter(x => x.status === "fulfilled")).toHaveLength(1);     // transactional: one approval
      const ov = await q<{ traineeCode: string; weekOf: string; offDay1: number }>("SELECT traineeCode, weekOf, offDay1 FROM schedule_overrides ORDER BY traineeCode");
      expect(ov).toEqual([{ traineeCode: "T-SW1", weekOf: "2027-03-01", offDay1: 0 }, { traineeCode: "T-SW2", weekOf: "2027-03-01", offDay1: 5 }]);
      const perm = await q<{ offDay1: number; offDay2: number }>("SELECT offDay1, offDay2 FROM workforce_agents WHERE traineeCode IN ('T-SW1','T-SW2') ORDER BY traineeCode");
      expect(perm).toEqual([{ offDay1: 5, offDay2: 6 }, { offDay1: 0, offDay2: 1 }]); // unchanged
    });
    it("finance, BD and IT cannot approve (team leads can since Batch 67, owner decision 11 Dec 2026)", async () => {
      for (const role of ["finance", "bd", "it"]) {
        await expect(appRouter.createCaller(staff(role)).scheduleChange.managerApprove({ id: 1, approve: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
    });
  });

  // ── Item 11: calendar tokens are per user ──────────────────────────────────────────────────────
  describe("calendar tokens", () => {
    it("status, disconnect and legacy claim only ever touch the caller's token", async () => {
      const now = Date.now();
      await raw.query("INSERT INTO integrations_tokens (provider, userId, access_token, created_at, updated_at) VALUES ('google','u-alice','A',?,?), ('google','u-bob','B',?,?), ('google',NULL,'LEGACY',?,?)", [now, now, now, now, now, now]);
      expect((await appRouter.createCaller(staff("hr", "u-carol")).integrations.getStatus()).google).toBe(false); // no fallback to anyone else's
      expect((await appRouter.createCaller(staff("hr", "u-alice")).integrations.getStatus()).google).toBe(true);
      await appRouter.createCaller(staff("hr", "u-alice")).integrations.disconnectGoogle();
      expect((await q("SELECT userId FROM integrations_tokens WHERE provider='google' ORDER BY id")).map(r => r.userId)).toEqual(["u-bob", null]);
      await expect(appRouter.createCaller(staff("hr", "u-carol")).integrations.claimLegacyToken({ provider: "google" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect((await appRouter.createCaller(staff("admin", "u-dave")).integrations.claimLegacyToken({ provider: "google" })).claimed).toBe(true);
      expect((await one("SELECT userId FROM integrations_tokens WHERE access_token='LEGACY'"))!.userId).toBe("u-dave");
      expect((await appRouter.createCaller(staff("owner", "u-erin")).integrations.claimLegacyToken({ provider: "google" })).claimed).toBe(false); // already claimed
    });
  });

  // ── Item 8: agent identity on the real tables ──────────────────────────────────────────────────
  describe("agent sessions", () => {
    it("a token whose candidateId does not match the credential is refused", async () => {
      const jwt = (await import("jsonwebtoken")).default;
      const { ENV } = await import("../_core/env");
      const { resolveAgentSession, invalidateAgentSessionCache } = await import("../_core/agentAuth");
      const S = await seedAgent("T-SES", null);
      invalidateAgentSessionCache();
      // Tokens are issued the way the login issues them: an old-style token with no deadline is refused outright.
      const { signAgentSessionToken } = await import("../_core/agentSessionToken");
      const deadline = (Math.floor(Date.now() / 1000) + 3600) * 1000;
      const good = signAgentSessionToken({ candidateId: S.candidateId, traineeCode: "T-SES" }, deadline);
      const bad = signAgentSessionToken({ candidateId: S.candidateId + 999, traineeCode: "T-SES" }, deadline);
      const legacy = jwt.sign({ type: "agent", candidateId: S.candidateId, traineeCode: "T-SES" }, ENV.cookieSecret);
      expect(await resolveAgentSession({ headers: { cookie: `tanis_agent_session=${legacy}` } } as never)).toBeNull();
      expect(await resolveAgentSession({ headers: { cookie: `tanis_agent_session=${good}` } } as never)).toMatchObject({ traineeCode: "T-SES", mustChangePassword: false });
      expect(await resolveAgentSession({ headers: { cookie: `tanis_agent_session=${bad}` } } as never)).toBeNull();
      await raw.query("UPDATE agent_credentials SET mustChangePassword = 1 WHERE traineeCode='T-SES'");
      invalidateAgentSessionCache();
      expect(await resolveAgentSession({ headers: { cookie: `tanis_agent_session=${good}` } } as never)).toMatchObject({ mustChangePassword: true });
    });
  });

  // ── Item 13: CRDTS reuse without rewriting financial history ───────────────────────────────────
  describe("CRDTS reuse", () => {
    it("leaver's payroll keeps its CRDTS, gains the owner id, and is invisible to the next holder", async () => {
      const old = await seedAgent("T-OLD", "600001");
      await raw.query("INSERT INTO payroll_records (crdts, agentCode, month, baseSalary, netPay, paymentStatus) VALUES ('600001','T-OLD','2026-09',5000,5000,'paid')");
      const { archiveAgentCrdts, getMyPayrollRecordByCrdts, getMyPayrollMonthsByCrdts } = await import("../db");
      await raw.query("UPDATE workforce_agents SET agentStatus='resigned' WHERE traineeCode='T-OLD'");
      await archiveAgentCrdts("T-OLD");
      const pr = await one<{ crdts: string; workforceAgentId: number }>("SELECT crdts, workforceAgentId FROM payroll_records WHERE agentCode='T-OLD'");
      expect(pr).toEqual({ crdts: "600001", workforceAgentId: old.workforceId }); // NOT rewritten to "600001 (1)"
      const neu = await seedAgent("T-NEW", "600001");                               // number reused
      expect(await getMyPayrollRecordByCrdts("600001", "2026-09", neu.workforceId)).toBeNull();
      expect(await getMyPayrollMonthsByCrdts("600001", neu.workforceId)).toEqual([]);
      const leaver = await one<{ crdts: string }>("SELECT crdts FROM workforce_agents WHERE traineeCode='T-OLD'");
      expect((await getMyPayrollRecordByCrdts(leaver!.crdts, "2026-09", old.workforceId))?.agentCode).toBe("T-OLD");
    });
  });

  // ── Item 7: forward fix 0026 on real rows ──────────────────────────────────────────────────────
  describe("migration 0026", () => {
    it("demotes only users whose latest role event is a removal, and is re-runnable", async () => {
      const now = Date.now();
      await raw.query("INSERT INTO users (openId, role) VALUES ('removed1','bd'), ('regranted1','bd'), ('never1','bd')");
      await raw.query("INSERT INTO bd_users (name, openId, active, createdAt) VALUES ('R','removed1',1,?), ('G','regranted1',1,?)", [now, now]);
      await raw.query(`INSERT INTO audit_log (actorName, action, targetType, targetId, detail, createdAt) VALUES
        ('o','remove_user','user','removed1','{}',?),
        ('o','remove_user','user','regranted1','{}',?), ('o','set_user_role','user','regranted1','{"from":"viewer","to":"bd"}',?)`, [now, now, now + 1]);
      const { splitStatements } = await import("../../scripts/sqlSplit.mjs" as string) as { splitStatements: (s: string) => string[] };
      const sql = fs.readFileSync(path.join(__dirname, "../../drizzle/0026_undo_viewer_bd_promotion.sql"), "utf8");
      for (let i = 0; i < 2; i++) for (const s of splitStatements(sql)) await raw.query(s);
      const roles = Object.fromEntries((await q<{ openId: string; role: string }>("SELECT openId, role FROM users WHERE openId IN ('removed1','regranted1','never1')")).map(r => [r.openId, r.role]));
      expect(roles).toEqual({ removed1: "viewer", regranted1: "bd", never1: "bd" });
      expect(num((await one("SELECT active FROM bd_users WHERE openId='removed1'"))!.active)).toBe(0);
      expect(num((await one("SELECT active FROM bd_users WHERE openId='regranted1'"))!.active)).toBe(1);
    });
  });

  // ── Item 13: backfill script (resumable, conservative) ─────────────────────────────────────────
  describe("backfill-workforce-ids", () => {
    it("attributes unambiguous rows, uses the archive timeline for reused ids, leaves ambiguous rows NULL, and is re-runnable", async () => {
      const { execFileSync } = await import("node:child_process");
      const solo = await seedAgent("T-BF1", "700001");
      const prev = await seedAgent("T-BF-OLD", "700002 (1)", { status: "resigned" });
      const cur = await seedAgent("T-BF-NEW", "700002");
      await seedAgent("T-BF-X", "700003"); await seedAgent("T-BF-Y", "700003"); // two live holders → ambiguous
      const t0 = Date.UTC(2026, 0, 1), archivedAt = Date.UTC(2026, 5, 1), t1 = Date.UTC(2026, 8, 1);
      await raw.query("INSERT INTO crdts_archive (crdts, previousAgentId, newAgentId, archivedAt) VALUES ('700002', ?, ?, ?)", [prev.workforceId, cur.workforceId, archivedAt]);
      await raw.query(`INSERT INTO payroll_adjustments (crdts, month, type, label, amount, createdAt) VALUES
        ('700001','2026-01','bonus','solo',1,?), ('700002','2026-01','bonus','old holder',1,?), ('700002','2026-09','bonus','new holder',1,?),
        ('700003','2026-09','bonus','ambiguous',1,?)`, [t0, t0, t1, t1]);
      const run = (extra: string[] = []) => execFileSync("node", ["scripts/backfill-workforce-ids.mjs", "--table", "payroll_adjustments", ...extra], { env: { ...process.env, DATABASE_URL: URL_ }, cwd: path.join(__dirname, "../..") }).toString();
      run(["--dry-run"]);
      expect((await one<{ n: number }>("SELECT COUNT(*) n FROM payroll_adjustments WHERE label IN ('solo','old holder','new holder') AND workforceAgentId IS NOT NULL"))!.n).toBe(0); // dry run wrote nothing
      run();
      const owner = async (label: string) => (await one<{ w: number | null }>("SELECT workforceAgentId w FROM payroll_adjustments WHERE label = ?", [label]))!.w;
      expect(await owner("solo")).toBe(solo.workforceId);
      expect(await owner("old holder")).toBe(prev.workforceId);
      expect(await owner("new holder")).toBe(cur.workforceId);
      expect(await owner("ambiguous")).toBeNull();
      const crdtsAfter = await q<{ crdts: string }>("SELECT crdts FROM payroll_adjustments WHERE label IN ('solo','old holder','new holder','ambiguous') ORDER BY id");
      expect(crdtsAfter.map(r => r.crdts)).toEqual(["700001", "700002", "700002", "700003"]); // identifiers never rewritten
      run(); // re-run: nothing changes, no error
      expect(await owner("old holder")).toBe(prev.workforceId);
    });
  });

  // ── Review fixes, proven on the real database ──────────────────────────────────────────────────
  describe("review fixes", () => {
    it("a reused CRDTS uploaded in the leaver's month creates a NEW row and never touches the leaver's", async () => {
      const oldA = await seedAgent("T-RU-OLD", "800001");
      await raw.query("INSERT INTO payroll_records (crdts, agentCode, month, baseSalary, netPay, paymentStatus, amountPaid, workforceAgentId) VALUES ('800001','T-RU-OLD','2026-10',4000,4000,'paid',4000,?)", [oldA.workforceId]);
      await raw.query("UPDATE workforce_agents SET agentStatus='resigned', crdts='800001 (1)' WHERE traineeCode='T-RU-OLD'");
      const neu = await seedAgent("T-RU-NEW", "800001");
      await appRouter.createCaller(staff("finance")).payrollV2.uploadPayrollV2({ month: "2026-10", columns: COLS, rows: [
        { crdts: "800001", agentCode: "T-RU-NEW", baseSalary: 2000, workingHours: 80, totalDeductions: 0, netPay: 2000 },
      ] });
      const rows = await q<{ agentCode: string; netPay: string; workforceAgentId: number; paymentStatus: string }>("SELECT agentCode, netPay, workforceAgentId, paymentStatus FROM payroll_records WHERE crdts = '800001' AND month = '2026-10' ORDER BY id");
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ agentCode: "T-RU-OLD", workforceAgentId: oldA.workforceId, paymentStatus: "paid" });
      expect(num(rows[0]!.netPay)).toBe(4000);
      expect(rows[1]).toMatchObject({ agentCode: "T-RU-NEW", workforceAgentId: neu.workforceId });
    });

    it("re-using a payment key for a DIFFERENT amount is a conflict, never a silent replay", async () => {
      await seedAgent("T-KEY", "810001");
      await appRouter.createCaller(staff("finance")).payrollV2.uploadPayrollV2({ month: "2026-10", columns: COLS, rows: [{ crdts: "810001", agentCode: "T-KEY", baseSalary: 5000, workingHours: 160, totalDeductions: 0, netPay: 5000 }] });
      const r = await one<{ id: number }>("SELECT id FROM payroll_records WHERE crdts='810001'");
      const c = appRouter.createCaller(staff("finance")).payrollV2;
      const k = key("reuse");
      await c.partialPay({ id: r!.id, amountPaid: 500, idempotencyKey: k });
      await expect(c.partialPay({ id: r!.id, amountPaid: 700, idempotencyKey: k })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(c.payRemaining({ id: r!.id, idempotencyKey: k })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(num((await one("SELECT amountPaid FROM payroll_records WHERE id=?", [r!.id]))!.amountPaid)).toBe(500);
    });

    it("re-marking an already-paid record writes no ledger row", async () => {
      const r = await one<{ id: number }>("SELECT id FROM payroll_records WHERE crdts='810001'");
      const c = appRouter.createCaller(staff("finance")).payrollV2;
      await c.setStatus({ id: r!.id, status: "paid", idempotencyKey: key("mp1") });
      const n1 = (await q("SELECT id FROM payment_events WHERE payrollRecordId=?", [r!.id])).length;
      await c.setStatus({ id: r!.id, status: "paid", idempotencyKey: key("mp2") });
      expect((await q("SELECT id FROM payment_events WHERE payrollRecordId=?", [r!.id])).length).toBe(n1);
    });

    it("an HR password reset repairs a mismatched credential so the agent can log in again", async () => {
      const m = await seedAgent("T-MIS", null);
      await raw.query("UPDATE agent_credentials SET candidateId = ? WHERE traineeCode='T-MIS'", [m.candidateId + 5000]);
      await appRouter.createCaller(staff("hr")).agent.resetPassword({ traineeCode: "T-MIS" });
      const cred = await q<{ candidateId: number }>("SELECT candidateId FROM agent_credentials WHERE traineeCode='T-MIS'");
      expect(cred).toEqual([{ candidateId: m.candidateId }]); // one row, realigned
    });

    it("agent.me tells the portal to send a forced-change agent to the change-password screen", async () => {
      const f = await seedAgent("T-FCP", null);
      const me = await appRouter.createCaller({ ...(agent(f.candidateId, "T-FCP") as object), agent: { candidateId: f.candidateId, traineeCode: "T-FCP", issuedAt: Date.now(), mustChangePassword: true } } as never).agent.me();
      expect(me).toMatchObject({ mustChangePassword: true });
    });
  });
});
