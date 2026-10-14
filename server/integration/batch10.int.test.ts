/**
 * Batch 10 (audit quick wins) — REAL database tests (see batch6.int.test.ts for how to prepare a *_it database).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { ttDateKey } from "../_core/time";

const URL_ = process.env.TEST_DATABASE_URL;
const enabled = !!URL_ && /\/[A-Za-z0-9_]+_it(\?|$)/.test(URL_);
if (URL_ && !enabled) throw new Error("TEST_DATABASE_URL must point at a database whose name ends in _it");
if (enabled) process.env.DATABASE_URL = URL_;
vi.mock("../_core/portalLock", () => ({ getPortalLock: vi.fn(async () => ({ locked: false })), invalidatePortalLockCache: vi.fn(), isPortalLocked: vi.fn(async () => ({ locked: false })) }));

let appRouter: typeof import("../routers")["appRouter"];
let raw: mysql.Connection;
const staff = (role: string) => ({ user: { id: 1, openId: `u-${role}`, role, name: `T ${role}`, email: `${role}@x.com` }, agent: null, req: { headers: {}, protocol: "https" }, res: { cookie: () => {}, clearCookie: () => {} } } as never);
const asAgent = (candidateId: number, traineeCode: string) => ({ user: null, agent: { candidateId, traineeCode, issuedAt: Date.now(), mustChangePassword: false }, req: { headers: {}, protocol: "https" }, res: { cookie: () => {}, clearCookie: () => {} } } as never);
const q = async <T = Record<string, unknown>>(sql: string, a: unknown[] = []) => (await raw.query(sql, a))[0] as T[];
const one = async <T = Record<string, unknown>>(sql: string, a: unknown[] = []) => (await q<T>(sql, a))[0];
const ins = async (sql: string, a: unknown[] = []) => ((await raw.query(sql, a)) as unknown as [{ insertId: number }])[0].insertId;
const key = (p: string) => `${p}-${Math.random().toString(36).slice(2, 12)}`;
const TABLES = ["payment_events", "payroll_adjustments", "payroll_records", "commissions", "commission_leaderboard", "agent_advances",
  "trainee_code_ledger", "agent_credentials", "workforce_agents", "candidates", "campaigns", "clients", "client_positions", "leave_balances", "leave_requests",
  "agent_requests", "agent_separations", "exit_process", "agent_violations", "audit_log", "batch_candidates", "training_batches", "agent_contracts", "schedule_change_requests"];

describe.skipIf(!enabled)("Batch 10 integration (real MySQL)", () => {
  beforeAll(async () => {
    raw = await mysql.createConnection({ uri: URL_! });
    ({ appRouter } = await import("../routers"));
  });
  beforeEach(async () => { for (const t of TABLES) await raw.query(`DELETE FROM \`${t}\``).catch(() => {}); });
  afterAll(async () => { (await import("../db")).closeDbPool(); await raw?.end(); });

  // ─── Money ────────────────────────────────────────────────────────────────
  describe("payments", () => {
    const row = (crdts: string, month: string, net: number, extra = "") =>
      ins(`INSERT INTO payroll_records (crdts, agentCode, month, baseSalary, netPay${extra ? ", " + extra.split("=")[0] : ""}) VALUES (?, NULL, ?, ?, ?${extra ? ", ?" : ""})`,
        extra ? [crdts, month, net, net, extra.split("=")[1]] : [crdts, month, net, net]);

    it("FIN-01: reversing a payment needs a reason; with one it is ledgered and audited as a reversal", async () => {
      const id = await row("700001", "2026-09", 5000);
      const f = appRouter.createCaller(staff("finance")).payrollV2;
      await f.setStatus({ id, status: "paid", idempotencyKey: key("pay") });
      await expect(f.setStatus({ id, status: "pending", idempotencyKey: key("rev") })).rejects.toThrow(/reason/);
      await expect(f.setStatus({ id, status: "pending", reason: "oops", idempotencyKey: key("rev") })).rejects.toThrow(/reason/);
      expect((await one<{ paymentStatus: string }>("SELECT paymentStatus FROM payroll_records WHERE id=?", [id]))!.paymentStatus).toBe("paid");
      await f.setStatus({ id, status: "pending", reason: "transfer bounced", idempotencyKey: key("rev") });
      const a = await one<{ detail: string }>("SELECT detail FROM audit_log WHERE action='reverse_payment'");
      expect(JSON.parse(a!.detail).reason).toBe("transfer bounced");
    });

    it("FIN-03: Mark paid never lowers what was paid — overpaid rows are refused (single) and skipped (bulk)", async () => {
      const id = await row("700002", "2026-09", 5000);
      const f = appRouter.createCaller(staff("finance")).payrollV2;
      await f.setStatus({ id, status: "paid", idempotencyKey: key("p") });
      // A deduction after payday: now owed 4,500 but 5,000 already paid.
      await raw.query("INSERT INTO payroll_adjustments (crdts, month, type, amount, label, createdAt) VALUES ('700002','2026-09','deduction',500,'late fine',?)", [Date.now()]);
      const { recomputePaymentStatus } = await import("../db");
      await recomputePaymentStatus(id);
      await expect(f.setStatus({ id, status: "paid", idempotencyKey: key("p2") })).rejects.toThrow(/Overpaid by EGP 500/);
      const bulk = await f.bulkMarkPaid({ ids: [id], month: "2026-09", idempotencyKey: key("b") });
      expect(bulk.count).toBe(0);
      expect(bulk.skipped).toEqual([expect.objectContaining({ id, reason: "overpaid" })]);
      expect(Number((await one<{ amountPaid: string }>("SELECT amountPaid FROM payroll_records WHERE id=?", [id]))!.amountPaid)).toBe(5000);
      expect(await q("SELECT id FROM payment_events WHERE amount < 0")).toHaveLength(0);
    });

    it("FIN-10: nothing is paid when the amount owed is zero or negative", async () => {
      const id = await row("700003", "2026-09", -200);
      const f = appRouter.createCaller(staff("finance")).payrollV2;
      await expect(f.setStatus({ id, status: "paid", idempotencyKey: key("p") })).rejects.toThrow(/Nothing to pay/);
      expect((await f.bulkMarkPaid({ ids: [id], month: "2026-09", idempotencyKey: key("b") })).skipped[0]!.reason).toBe("nothing_owed");
      expect(await q("SELECT id FROM payment_events")).toHaveLength(0);
    });

    it("a legacy row marked paid with no recorded amount is never paid again", async () => {
      const id = await row("700004", "2026-08", 4000, "paymentStatus=paid");
      const f = appRouter.createCaller(staff("finance")).payrollV2;
      expect((await f.bulkMarkPaid({ ids: [id], month: "2026-08", idempotencyKey: key("b") })).skipped[0]!.reason).toBe("legacy_paid");
      expect(await q("SELECT id FROM payment_events")).toHaveLength(0);
    });

    it("FIN-12: a month with payments can't be deleted; an unpaid bad import can, and the count is real", async () => {
      const paidId = await row("700005", "2026-07", 3000);
      await row("700006", "2026-07", 3000);
      await appRouter.createCaller(staff("finance")).payrollV2.setStatus({ id: paidId, status: "paid", idempotencyKey: key("p") });
      const admin = appRouter.createCaller(staff("admin")).payrollV2;
      await expect(admin.deleteForMonth({ month: "2026-07" })).rejects.toThrow(/payments recorded/);
      expect(await q("SELECT id FROM payroll_records WHERE month='2026-07'")).toHaveLength(2);
      await row("700007", "2026-06", 3000); await row("700008", "2026-06", 3000);
      expect(await admin.deleteForMonth({ month: "2026-06" })).toEqual({ deleted: 2 });
      expect(JSON.parse((await one<{ detail: string }>("SELECT detail FROM audit_log WHERE action='delete_payroll_month'"))!.detail).deleted).toBe(2);
    });

    it("FIN-13: the old payroll write endpoints are gone", async () => {
      const procs = Object.keys((appRouter as unknown as { _def: { procedures: Record<string, unknown> } })._def.procedures);
      for (const k of ["upsertPayroll", "deletePayroll", "uploadPayroll", "deletePayrollForMonth"]) expect(procs).not.toContain(`agent.${k}`);
      expect(procs).toContain("payrollV2.uploadPayrollV2");
    });

    it("FIN-15: Stats 'paid' = money that actually left (partials included)", async () => {
      const a = await row("700009", "2026-05", 4000), b = await row("700010", "2026-05", 6000);
      const f = appRouter.createCaller(staff("finance")).payrollV2;
      await f.setStatus({ id: a, status: "paid", idempotencyKey: key("p") });
      await f.partialPay({ id: b, amountPaid: 1000, idempotencyKey: key("pp") });
      const s = await f.statsForMonth({ month: "2026-05" }) as { totalPaidAmount: number; totalOutstanding: number };
      expect(s.totalPaidAmount).toBe(5000);
      expect(s.totalOutstanding).toBe(5000);
    });
  });

  describe("commission → payroll", () => {
    const setup = async (paid: boolean) => {
      const pid = await ins("INSERT INTO payroll_records (crdts, month, baseSalary, netPay) VALUES ('710001','2026-09',5000,5000)");
      const cid = await ins("INSERT INTO commissions (crdts, commissionEgp, paymentCycle, paymentStatus, uploadedAt) VALUES ('710001', 800, '2026-09', 'pending', ?)", [Date.now()]);
      await raw.query("UPDATE payroll_records SET commissionEgp=800 WHERE id=?", [pid]);
      if (paid) await appRouter.createCaller(staff("finance")).payrollV2.setStatus({ id: pid, status: "paid", idempotencyKey: key("p") });
      return { pid, cid };
    };

    it("FIN-04: editing commission on a PAID month is refused and changes nothing", async () => {
      const { pid, cid } = await setup(true);
      const c = appRouter.createCaller(staff("finance")).commission;
      await expect(c.updateCommission({ id: cid, commissionEgp: 1200 })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(c.deleteCommissionRecord({ id: cid })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(c.changeCycle({ id: cid, newPaymentCycle: "2026-10" })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(c.reassignCycle({ fromCycle: "2026-09", toCycle: "2026-10" })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(c.clearCommissionCycle({ cycleKey: "2026-09" })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(Number((await one<{ commissionEgp: string }>("SELECT commissionEgp FROM payroll_records WHERE id=?", [pid]))!.commissionEgp)).toBe(800);
      expect(Number((await one<{ commissionEgp: string }>("SELECT commissionEgp FROM commissions WHERE id=?", [cid]))!.commissionEgp)).toBe(800);
    });

    it("FIN-04 (review): a PART-paid month can gain commission but never lose it (no hidden overpayment)", async () => {
      const { pid, cid } = await setup(false);
      const fin = appRouter.createCaller(staff("finance"));
      await fin.payrollV2.partialPay({ id: pid, amountPaid: 5500, idempotencyKey: key("pp") }); // owed 5,800
      const c = fin.commission;
      await expect(c.deleteCommissionRecord({ id: cid })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(c.updateCommission({ id: cid, commissionEgp: 100 })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(c.changeCycle({ id: cid, newPaymentCycle: "2026-10" })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(c.clearCommissionCycle({ cycleKey: "2026-09" })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await one("SELECT paymentStatus, commissionEgp FROM payroll_records WHERE id=?", [pid])).toMatchObject({ paymentStatus: "pending" });
      expect(Number((await one<{ commissionEgp: string }>("SELECT commissionEgp FROM payroll_records WHERE id=?", [pid]))!.commissionEgp)).toBe(800);
      await c.updateCommission({ id: cid, commissionEgp: 900 }); // going up is fine
      expect(Number((await one<{ commissionEgp: string }>("SELECT commissionEgp FROM payroll_records WHERE id=?", [pid]))!.commissionEgp)).toBe(900);
    });

    it("…on an unpaid month it syncs, keeps status right and is audited with before/after", async () => {
      const { pid, cid } = await setup(false);
      await appRouter.createCaller(staff("finance")).payrollV2.partialPay({ id: pid, amountPaid: 5800, idempotencyKey: key("pp") }); // fully paid at 5,800…
      // …then it's PAID, so re-open with a fresh unpaid scenario: lower commission on a pending row
      const pid2 = await ins("INSERT INTO payroll_records (crdts, month, baseSalary, netPay, commissionEgp) VALUES ('710002','2026-09',5000,5000,300)");
      const cid2 = await ins("INSERT INTO commissions (crdts, commissionEgp, paymentCycle, paymentStatus, uploadedAt) VALUES ('710002', 300, '2026-09', 'pending', ?)", [Date.now()]);
      const r = await appRouter.createCaller(staff("finance")).commission.updateCommission({ id: cid2, commissionEgp: 450 });
      expect(r.payrollSynced).toBe(true);
      expect(Number((await one<{ commissionEgp: string }>("SELECT commissionEgp FROM payroll_records WHERE id=?", [pid2]))!.commissionEgp)).toBe(450);
      const a = await one<{ beforeJson: string; afterJson: string }>("SELECT beforeJson, afterJson FROM audit_log WHERE action='commission_update'");
      expect(JSON.parse(a!.beforeJson).commissionEgp).toMatch(/^300/);
      expect(JSON.parse(a!.afterJson).commissionEgp).toBe("450");
      expect(cid).toBeGreaterThan(0);
    });

    it("upload never rewrites a paid month and says so; a month without payroll is reported", async () => {
      await setup(true);
      const res = await appRouter.createCaller(staff("finance")).commission.upload({ paymentCycle: "2026-09", rows: [{ crdts: "710001", commissionEgp: 999 }, { crdts: "710099", commissionEgp: 100 }] } as never);
      expect(res.warnings.map((w: { type: string }) => w.type)).toEqual(expect.arrayContaining(["payroll_already_paid", "no_payroll_row"]));
      expect(Number((await one<{ commissionEgp: string }>("SELECT commissionEgp FROM payroll_records WHERE crdts='710001'"))!.commissionEgp)).toBe(800);
    });

    it("FIN-07: the portal's upcoming commission drops once that month's payroll is paid", async () => {
      const cand = await ins("INSERT INTO candidates (name, status) VALUES ('Comm Agent','hired')");
      await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, crdts, agentStatus) VALUES ('T-CM1', ?, 'Comm Agent', '710001', 'active')", [cand]);
      await setup(true);
      await raw.query("INSERT INTO commissions (crdts, commissionEgp, paymentCycle, paymentStatus, uploadedAt) VALUES ('710001', 500, '2026-10', 'pending', ?)", [Date.now()]);
      const up = await appRouter.createCaller(asAgent(cand, "T-CM1")).commission.getMyUpcomingCommission();
      expect(up.map(u => u.paymentCycle)).toEqual(["2026-10"]);
    });
  });

  // ─── HR / identity ────────────────────────────────────────────────────────
  describe("HR and identity", () => {
    const seed = async (code: string, status = "active", extra: Record<string, unknown> = {}) => {
      const cid = await ins("INSERT INTO candidates (name, status) VALUES (?, ?)", [`P ${code}`, ["resigned", "terminated", "blacklisted"].includes(status) ? status : "hired"]);
      const cols = ["traineeCode", "candidateId", "fullName", "agentStatus", "isActive", ...Object.keys(extra)];
      await raw.query(`INSERT INTO workforce_agents (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, [code, cid, `P ${code}`, status, status === "active", ...Object.values(extra)]);
      await raw.query("INSERT INTO agent_credentials (candidateId, traineeCode, passwordHash, mustChangePassword) VALUES (?,?,?,0)", [cid, code, "x"]).catch(() => {});
      return cid;
    };

    it("HR-02: the agent list carries contract, probation and rehire fields", async () => {
      await seed("T-HR2", "active", { contractSigned: 1, contractEndDate: "2026-12-31", isOnProbation: 1, probationEndDate: "2026-11-01" });
      const list = await appRouter.createCaller(staff("hr")).workforce.list({}) as Array<Record<string, unknown>>;
      expect(list.find(a => a.traineeCode === "T-HR2")).toMatchObject({ contractSigned: true, contractEndDate: "2026-12-31", isOnProbation: true, probationEndDate: "2026-11-01", rehireEligible: true });
    });

    it("HR-03 / DATA-07: blacklisting a former agent blocks rehire and hiring; the flag is saved", async () => {
      const cid = await seed("T-BL", "resigned");
      const hr = appRouter.createCaller(staff("hr"));
      await hr.candidates.blacklist({ id: cid, reason: "theft" });
      expect(await one("SELECT agentStatus, rehireEligible, rehireNote FROM workforce_agents WHERE traineeCode='T-BL'")).toMatchObject({ agentStatus: "blacklisted", rehireEligible: 0, rehireNote: "theft" });
      await expect(hr.workforce.rehire({ traineeCode: "T-BL" })).rejects.toThrow(/[Bb]lacklisted/);
      await expect(hr.workforce.create({ traineeCode: "T-BL2", candidateId: cid, fullName: "again" } as never)).rejects.toThrow(/blacklisted/);
      // The edit form's rehire flag now saves.
      await seed("T-RF", "active");
      await hr.workforce.update({ traineeCode: "T-RF", rehireEligible: false, rehireNote: "no-show", isOnProbation: true, probationEndDate: "2026-12-01" } as never);
      expect(await one("SELECT rehireEligible, rehireNote, isOnProbation, probationEndDate FROM workforce_agents WHERE traineeCode='T-RF'")).toMatchObject({ rehireEligible: 0, rehireNote: "no-show", isOnProbation: 1, probationEndDate: "2026-12-01" });
    });

    it("DATA-07 / DATA-08: one person, one record; an ID can't be moved to someone else", async () => {
      const cid = await seed("T-ONE", "active");
      const hr = appRouter.createCaller(staff("hr"));
      await expect(hr.workforce.create({ traineeCode: "T-TWO", candidateId: cid, fullName: "dup" } as never)).rejects.toThrow(/already has an agent record \(T-ONE/);
      await seed("MGMT-77", "inactive");
      const other = await ins("INSERT INTO candidates (name, status) VALUES ('Someone Else','accepted')");
      await expect(hr.workforce.create({ traineeCode: "MGMT-77", candidateId: other, fullName: "Someone Else" } as never)).rejects.toThrow(/can't be moved to a different person/);
      expect((await one<{ fullName: string }>("SELECT fullName FROM workforce_agents WHERE traineeCode='MGMT-77'"))!.fullName).toBe("P MGMT-77");
    });

    it("HR-06: rehire starts a fresh exit checklist; only leavers can be archived", async () => {
      await seed("T-RH", "resigned");
      await raw.query("INSERT INTO exit_process (traineeCode, exitType, exitInterview, clearance, assetsReturned, lastWorkingDay, settlementDone, completedAt, updatedAt) VALUES ('T-RH','resignation',1,1,1,'2026-01-31',1,?,?)", [Date.now(), Date.now()]);
      const hr = appRouter.createCaller(staff("hr"));
      await hr.workforce.rehire({ traineeCode: "T-RH" });
      expect(await one("SELECT exitInterview, clearance, assetsReturned, settlementDone, completedAt FROM exit_process WHERE traineeCode='T-RH'")).toMatchObject({ exitInterview: 0, clearance: 0, assetsReturned: 0, settlementDone: 0, completedAt: null });
      // Now active again — a completed checklist must not let anyone archive them.
      await raw.query("UPDATE exit_process SET exitType='resignation', exitInterview=1, clearance=1, assetsReturned=1, lastWorkingDay='2026-12-01', settlementDone=1 WHERE traineeCode='T-RH'");
      await expect(hr.hr.archiveAgent({ traineeCode: "T-RH", status: "resigned" })).rejects.toThrow(/still active/);
      await expect(hr.exit.archive({ traineeCode: "T-RH" })).rejects.toThrow(/Only someone who has left/);
      expect((await one<{ agentStatus: string }>("SELECT agentStatus FROM workforce_agents WHERE traineeCode='T-RH'"))!.agentStatus).toBe("active");
    });

    it("HR-06 (review): archiving a blacklisted leaver keeps them blacklisted", async () => {
      await seed("T-ABL", "blacklisted");
      await raw.query("INSERT INTO exit_process (traineeCode, exitType, exitInterview, clearance, assetsReturned, lastWorkingDay, settlementDone, updatedAt) VALUES ('T-ABL','termination',1,1,1,'2026-01-31',1,?)", [Date.now()]);
      await appRouter.createCaller(staff("hr")).hr.archiveAgent({ traineeCode: "T-ABL", status: "resigned" });
      expect((await one<{ agentStatus: string }>("SELECT agentStatus FROM workforce_agents WHERE traineeCode='T-ABL'"))!.agentStatus).toBe("blacklisted");
    });

    it("the blacklist reason (rehire note) is only shown to HR / money roles", async () => {
      await seed("T-NOTE", "active", { rehireNote: "theft (earlier stint)" });
      const find = async (role: string) => ((await appRouter.createCaller(staff(role)).workforce.list({})) as Array<Record<string, unknown>>).find(a => a.traineeCode === "T-NOTE")!;
      expect((await find("hr")).rehireNote).toBe("theft (earlier stint)");
      expect((await find("team_lead")).rehireNote).toBeNull();
      // An ops manager saving the edit form (which sends the hidden note back as "") doesn't wipe it.
      await appRouter.createCaller(staff("ops_manager")).workforce.update({ traineeCode: "T-NOTE", rehireNote: "", alias: "Nono" } as never);
      expect(await one("SELECT rehireNote, alias FROM workforce_agents WHERE traineeCode='T-NOTE'")).toMatchObject({ rehireNote: "theft (earlier stint)", alias: "Nono" });
    });

    it("HR-11: a rejected trainee loses the portal login; a live agent never does", async () => {
      const trainee = await ins("INSERT INTO candidates (name, status) VALUES ('Trainee','whatsapp_group_added')");
      await raw.query("INSERT INTO agent_credentials (candidateId, traineeCode, passwordHash, mustChangePassword) VALUES (?, 'T-TR1', 'x', 0)", [trainee]);
      await appRouter.createCaller(staff("hr")).candidates.updateStatus({ id: trainee, status: "rejected" } as never);
      expect(await q("SELECT id FROM agent_credentials WHERE candidateId=?", [trainee])).toHaveLength(0);
      const { revokeTraineePortalAccess } = await import("../db");
      const live = await seed("T-LIVE", "active");
      expect(await revokeTraineePortalAccess(live)).toBeNull();
      expect(await q("SELECT id FROM agent_credentials WHERE candidateId=?", [live])).toHaveLength(1);
    });

    it("HR-17 / DATA-03: approving a notice keeps the agent's access and doesn't re-activate a frozen agent", async () => {
      await seed("T-FRZ", "frozen");
      const { approveResignationRequest } = await import("../db");
      await approveResignationRequest("T-FRZ", "2099-01-31", "moving", "HR", Date.now());
      expect(await one("SELECT agentStatus, sessionRevokedAt FROM workforce_agents WHERE traineeCode='T-FRZ'")).toMatchObject({ agentStatus: "frozen", sessionRevokedAt: null });
      expect(await q("SELECT id FROM agent_credentials WHERE traineeCode='T-FRZ'")).toHaveLength(1);
    });

    it("HR-19: changing the last working day on the checklist moves the scheduled exit (Cairo end of day)", async () => {
      await seed("T-LWD", "active");
      const hr = appRouter.createCaller(staff("hr"));
      await hr.separation.scheduleResignation({ agentCode: "T-LWD", effectiveDate: "2099-03-01", reason: "x" });
      await hr.exit.upsert({ traineeCode: "T-LWD", lastWorkingDay: "2099-03-15" });
      const { businessDayEndMs } = await import("../_core/time");
      expect(await one("SELECT lastWorkingDay, effectiveAt FROM agent_separations WHERE agentCode='T-LWD' AND appliedAt IS NULL")).toMatchObject({ lastWorkingDay: "2099-03-15", effectiveAt: businessDayEndMs("2099-03-15") });
    });

    it("DATA-02: terminating someone on notice cancels the scheduled resignation; the hourly job never flips them back", async () => {
      await seed("T-TRM", "active");
      const hr = appRouter.createCaller(staff("hr"));
      await hr.separation.scheduleResignation({ agentCode: "T-TRM", effectiveDate: "2099-01-01", reason: "x" });
      await raw.query("UPDATE agent_separations SET effectiveAt=? WHERE agentCode='T-TRM' AND appliedAt IS NULL", [Date.now() - 1000]);
      // A second, stale pending row the old code could leave behind (e.g. from another path):
      await hr.separation.terminate({ agentCode: "T-TRM", reason: "misconduct" });
      expect(await q("SELECT id FROM agent_separations WHERE agentCode='T-TRM' AND appliedAt IS NULL")).toHaveLength(0);
      // Even if a pending row slips in, the job skips leavers.
      await raw.query("INSERT INTO agent_separations (agentCode, type, reason, effectiveAt, approvedBy, approvedAt) VALUES ('T-TRM','resignation_request','stale',?, 'x', ?)", [Date.now() - 1000, Date.now()]);
      await raw.query("UPDATE workforce_agents SET salarySettled=1 WHERE traineeCode='T-TRM'");
      const { processDueSeparations } = await import("../db");
      await processDueSeparations();
      expect(await one("SELECT agentStatus, salarySettled FROM workforce_agents WHERE traineeCode='T-TRM'")).toMatchObject({ agentStatus: "terminated", salarySettled: 1 });
    });

    it("DATA-04: an agent with pay history under their old number can't be force-deleted", async () => {
      await seed("T-DLX", "resigned", { crdts: "720001 (1)" });
      const wid = (await one<{ id: number }>("SELECT id FROM workforce_agents WHERE traineeCode='T-DLX'"))!.id;
      await raw.query("INSERT INTO payroll_records (crdts, month, baseSalary, netPay, workforceAgentId) VALUES ('720001','2026-08',5000,5000,?)", [wid]);
      await expect(appRouter.createCaller(staff("hr")).workforce.forceDelete({ traineeCode: "T-DLX" })).rejects.toThrow(/payroll/);
      expect(await q("SELECT id FROM workforce_agents WHERE traineeCode='T-DLX'")).toHaveLength(1);
    });

    it("DATA-06: a campaign with a frozen agent or an unsettled leaver can't be deleted", async () => {
      const camp = await ins("INSERT INTO campaigns (name) VALUES ('Old camp')");
      await seed("T-FZC", "frozen", { campaignId: camp });
      await expect(appRouter.createCaller(staff("admin")).campaigns.delete({ id: camp })).rejects.toThrow(/frozen, inactive, or a leaver/);
      await raw.query("UPDATE workforce_agents SET agentStatus='resigned', salarySettled=1 WHERE traineeCode='T-FZC'");
      await appRouter.createCaller(staff("admin")).campaigns.delete({ id: camp });
      expect(await q("SELECT id FROM campaigns WHERE id=?", [camp])).toHaveLength(0);
    });
  });

  // ─── Operations ───────────────────────────────────────────────────────────
  describe("operations", () => {
    const seedOps = async (code: string, opts: { status?: string; campaignId?: number | null } = {}) => {
      const cid = await ins("INSERT INTO candidates (name, status) VALUES (?, 'hired')", [`O ${code}`]);
      await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, agentStatus, isActive, campaignId, offDay1, offDay2, shiftHours) VALUES (?,?,?,?,?,?,5,6,'9:00 AM - 5:00 PM')",
        [code, cid, `O ${code}`, opts.status ?? "active", (opts.status ?? "active") === "active", opts.campaignId ?? null]);
    };
    const keyOf = (offset: number) => { const d = new Date(`${ttDateKey()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };

    it("OPS-02: days that haven't happened yet are not scheduled (or counted as unplanned)", async () => {
      await seedOps("T-FUT");
      const r = await appRouter.createCaller(staff("hr")).timeTracking.workedSummary({ traineeCode: "T-FUT", from: keyOf(1), to: keyOf(20) }) as Array<{ scheduledHrs: number; unplannedHrs: number }>;
      expect(r[0]).toMatchObject({ scheduledHrs: 0, unplannedHrs: 0 });
      const past = await appRouter.createCaller(staff("hr")).timeTracking.workedSummary({ traineeCode: "T-FUT", from: "2025-11-02", to: "2025-11-08" }) as Array<{ scheduledHrs: number }>;
      expect(past[0]!.scheduledHrs).toBe(40); // Sun–Thu × 8h
    });

    it("OPS-18: weekdays-only campaigns skip Sat/Sun; frozen agents aren't scheduled", async () => {
      const wk = await ins("INSERT INTO campaigns (name, workDays) VALUES ('Weekdays', 'weekdays')");
      await seedOps("T-WKD", { campaignId: wk });
      await seedOps("T-FZN", { status: "frozen" });
      const tt = appRouter.createCaller(staff("hr")).timeTracking;
      const a = await tt.workedSummary({ traineeCode: "T-WKD", from: "2025-11-02", to: "2025-11-08" }) as Array<{ scheduledHrs: number }>;
      expect(a[0]!.scheduledHrs).toBe(32); // Mon–Thu (Sun is a campaign day off, Fri/Sat personal)
      // A frozen agent isn't scheduled in a range that reaches today…
      const b = await tt.workedSummary({ traineeCode: "T-FZN", from: keyOf(-7), to: keyOf(0) }) as Array<{ scheduledHrs: number }>;
      expect(b[0]!.scheduledHrs).toBe(0);
      // …but a past month keeps its real schedule (they may have been active then).
      const past = await tt.workedSummary({ traineeCode: "T-FZN", from: "2025-11-02", to: "2025-11-08" }) as Array<{ scheduledHrs: number }>;
      expect(past[0]!.scheduledHrs).toBe(40);
    });

    it("OPS-08: the forecast counts only approved leave, and not on the agent's day off", async () => {
      const camp = await ins("INSERT INTO campaigns (name) VALUES ('Forecast')");
      await seedOps("T-FC1", { campaignId: camp });
      await seedOps("T-FC2", { campaignId: camp });
      const { businessDateKey } = await import("../_core/time");
      // Find the next Monday (a working day for both) and the next Friday (their day off).
      const next = (dow: number) => { const d = new Date(`${businessDateKey()}T00:00:00Z`); do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() !== dow); return d.toISOString().slice(0, 10); };
      const mon = next(1), fri = next(5);
      await raw.query("INSERT INTO leave_requests (traineeCode, startDate, endDate, days, status, leaveType, leaveDates, createdAt) VALUES ('T-FC1',?,?,1,'approved','annual',?,?), ('T-FC2',?,?,1,'cancelled','annual',?,?), ('T-FC2',?,?,1,'approved','casual',?,?)",
        [mon, mon, JSON.stringify([mon]), Date.now(), mon, mon, JSON.stringify([mon]), Date.now(), fri, fri, JSON.stringify([fri]), Date.now()]);
      const f = await appRouter.createCaller(staff("ops_manager")).campaigns.headcountForecast({ campaignId: camp, days: 14 });
      expect(f.find(d => d.date === mon)).toMatchObject({ scheduled: 2, approvedLeaves: 1, projected: 1 });
      expect(f.find(d => d.date === fri)).toMatchObject({ scheduled: 0, approvedLeaves: 0 });
    });
  });
});
