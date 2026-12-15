/**
 * Batch 72 — REAL database tests for the CTO review of 15 Dec 2026: one preferred payment method under simultaneous
 * first additions, edits and deletes; and the employee file's audit reference, management bank details and codes.
 * Prepare a *_it database as described in batch6.int.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";

const URL_ = process.env.TEST_DATABASE_URL;
const enabled = !!URL_ && /\/[A-Za-z0-9_]+_it(\?|$)/.test(URL_);
if (URL_ && !enabled) throw new Error("TEST_DATABASE_URL must point at a database whose name ends in _it");
if (enabled) process.env.DATABASE_URL = URL_;
vi.mock("../_core/portalLock", () => ({ getPortalLock: vi.fn(async () => ({ locked: false })), invalidatePortalLockCache: vi.fn(), isPortalLocked: vi.fn(async () => ({ locked: false })) }));

let appRouter: typeof import("../routers")["appRouter"];
let raw: mysql.Connection;
const res = { cookie: () => {}, clearCookie: () => {} };
const staff = (role: string, openId = `u-${role}`) => ({ user: { id: 1, openId, role, name: `T ${role}`, email: `${role}@x.com` }, agent: null, req: { headers: {}, protocol: "https" }, res } as never);
const q = async <T = Record<string, unknown>>(sql: string, a: unknown[] = []) => (await raw.query(sql, a))[0] as T[];
const ins = async (sql: string, a: unknown[] = []) => ((await raw.query(sql, a)) as unknown as [{ insertId: number }])[0].insertId;
const TABLES = ["payroll_records", "agent_payment_methods", "agent_documents", "appraisals", "workforce_agents", "candidates", "audit_log"];
const preferred = () => q<{ id: number }>("SELECT id FROM agent_payment_methods WHERE traineeCode='T-PM' AND isPreferred=1");
const all = () => q<{ id: number }>("SELECT id FROM agent_payment_methods WHERE traineeCode='T-PM'");

describe.skipIf(!enabled)("Batch 72 integration (real MySQL)", () => {
  beforeAll(async () => {
    raw = await mysql.createConnection({ uri: URL_! });
    ({ appRouter } = await import("../routers"));
  });
  beforeEach(async () => { for (const t of TABLES) await raw.query(`DELETE FROM \`${t}\``).catch(() => {}); });
  afterAll(async () => { (await import("../db")).closeDbPool(); await raw?.end(); });

  const seedAgent = async (code: string, extra: Record<string, unknown> = {}) => {
    const cid = await ins("INSERT INTO candidates (name, status) VALUES (?, 'hired')", [`P ${code}`]);
    const cols = ["traineeCode", "candidateId", "fullName", "agentStatus", "isActive", ...Object.keys(extra)];
    return ins(`INSERT INTO workforce_agents (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, [code, cid, `P ${code}`, "active", true, ...Object.values(extra)]);
  };

  describe("payment methods: exactly one preferred", () => {
    it("six first methods added at the same moment, each arriving as 'preferred': six rows, ONE preferred", async () => {
      await seedAgent("T-PM");
      const { upsertPaymentMethod } = await import("../db");
      for (let round = 0; round < 12; round++) {
        await raw.query("DELETE FROM agent_payment_methods");
        const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) =>
          upsertPaymentMethod({ traineeCode: "T-PM", type: "wallet", walletProvider: "vodafone_cash", walletPhone: `0100000000${i}`, isPreferred: true })));
        // every save succeeds — a deadlock between them is retried, never handed to the person as an error
        expect(results.map(r => r.status)).toEqual(Array(6).fill("fulfilled"));
        expect(await all()).toHaveLength(6);
        expect(await preferred()).toHaveLength(1);
      }
    });

    it("edits that carry their own preferred flag, running alongside 'make preferred': always one", async () => {
      await seedAgent("T-PM");
      const a = await ins("INSERT INTO agent_payment_methods (traineeCode, type, walletProvider, walletPhone, isPreferred) VALUES ('T-PM','wallet','vodafone_cash','01000000001',1)");
      const b = await ins("INSERT INTO agent_payment_methods (traineeCode, type, bankName, bankAccountOrPhone, isPreferred) VALUES ('T-PM','bank','CIB','123',0)");
      const { upsertPaymentMethod, setPaymentMethodPreferred } = await import("../db");
      for (let round = 0; round < 5; round++) {
        const results = await Promise.allSettled([
          upsertPaymentMethod({ id: a, traineeCode: "T-PM", type: "wallet", walletProvider: "orange_cash", walletPhone: "01200000001", isPreferred: false }),
          upsertPaymentMethod({ id: b, traineeCode: "T-PM", type: "bank", bankName: "NBE", bankAccountOrPhone: "456", isPreferred: round % 2 === 0 }),
          setPaymentMethodPreferred(a, "T-PM"),
          upsertPaymentMethod({ traineeCode: "T-PM", type: "wallet", walletProvider: "vodafone_cash", walletPhone: `0101111111${round}`, isPreferred: true }),
        ]);
        expect(results.map(r => r.status)).toEqual(Array(4).fill("fulfilled"));
        expect(await preferred()).toHaveLength(1);
      }
      // an edit that switches the only preferred method off does not leave the person with none
      await raw.query("DELETE FROM agent_payment_methods WHERE id NOT IN (?, ?)", [a, b]);
      await setPaymentMethodPreferred(a, "T-PM");
      await upsertPaymentMethod({ id: a, traineeCode: "T-PM", type: "wallet", walletProvider: "orange_cash", walletPhone: "01200000001", isPreferred: false });
      expect(await preferred()).toHaveLength(1);
    });

    it("deleting the preferred method hands 'preferred' to another; deleting the last leaves none; other people are never touched", async () => {
      await seedAgent("T-PM"); await seedAgent("T-ELSE");
      const a = await ins("INSERT INTO agent_payment_methods (traineeCode, type, walletProvider, walletPhone, isPreferred) VALUES ('T-PM','wallet','vodafone_cash','01000000001',1)");
      const b = await ins("INSERT INTO agent_payment_methods (traineeCode, type, bankName, bankAccountOrPhone, isPreferred) VALUES ('T-PM','bank','CIB','123',0)");
      const other = await ins("INSERT INTO agent_payment_methods (traineeCode, type, walletProvider, walletPhone, isPreferred) VALUES ('T-ELSE','wallet','vodafone_cash','01000000009',1)");
      const { deletePaymentMethod } = await import("../db");
      await deletePaymentMethod(a);
      expect((await preferred()).map(r => r.id)).toEqual([b]);
      await deletePaymentMethod(b);
      expect(await all()).toHaveLength(0);
      expect(await q("SELECT id FROM agent_payment_methods WHERE id=? AND isPreferred=1", [other])).toHaveLength(1);
    });
  });

  describe("employee file", () => {
    it("a manager's file leaves a management employee's bank and wallet out with their pay; HR's has them; each release has its own reference in the log", async () => {
      await seedAgent("T-AG"); await seedAgent("MGMT-1", { employeeType: "manager" });
      await raw.query("INSERT INTO agent_payment_methods (traineeCode, type, walletProvider, walletPhone, isPreferred) VALUES ('T-AG','wallet','vodafone_cash','01000000001',1), ('MGMT-1','wallet','vodafone_cash','01000000002',1)");
      await raw.query("INSERT INTO agent_payment_methods (traineeCode, type, bankName, bankAccountOrPhone, bankFullName, isPreferred) VALUES ('MGMT-1','bank','CIB','1000200030004000','P MGMT-1',0)");
      const mgr = await appRouter.createCaller(staff("manager")).employeeFile.download({ sections: ["pay"] });
      const by = Object.fromEntries(mgr.employees.map(e => [e.traineeCode, e]));
      expect(by["T-AG"]!.paymentMethods).toHaveLength(1);
      expect(by["MGMT-1"]!.paymentMethods).toEqual([]);
      expect(JSON.stringify(mgr)).not.toMatch(/1000200030004000|01000000002/);
      expect(mgr.sheetStatus).toMatchObject({ paymentMethods: "partial" });
      const hr = await appRouter.createCaller(staff("hr")).employeeFile.download({ traineeCode: "MGMT-1", sections: ["pay"] });
      expect(hr.employees[0]!.paymentMethods).toHaveLength(2);
      const logged = await q<{ action: string; detail: string }>("SELECT action, detail FROM audit_log WHERE action LIKE 'employee_file_download%' ORDER BY id");
      expect(logged.map(l => l.action)).toEqual(["employee_file_download_all", "employee_file_download"]);
      expect(logged.map(l => JSON.parse(l.detail).reference)).toEqual([mgr.reference, hr.reference]);
      expect(mgr.reference).not.toBe(hr.reference);
    });

    it("the profile screen's own rule (Batch 31) now works on a real database: a management employee's payslips reach HR and the owner, not managers or finance", async () => {
      const mgmt = await seedAgent("MGMT-2", { employeeType: "manager", crdts: "900002" });
      const agent = await seedAgent("T-AG2", { crdts: "114002" });
      await raw.query("INSERT INTO payroll_records (month, crdts, workforceAgentId, netPay) VALUES ('2026-11', '900002', ?, '25000'), ('2026-11', '114002', ?, '9000')", [mgmt, agent]);
      for (const role of ["manager", "finance"]) {
        const seen = await appRouter.createCaller(staff(role)).workforce.getAgentFullProfile({ traineeCode: "MGMT-2" });
        expect(seen!.payroll).toEqual([]);
        expect((await appRouter.createCaller(staff(role)).workforce.getAgentFullProfile({ traineeCode: "T-AG2" }))!.payroll).toHaveLength(1);
        const file = await appRouter.createCaller(staff(role)).employeeFile.download({ traineeCode: "MGMT-2", sections: ["pay"] });
        expect(JSON.stringify(file)).not.toMatch(/25000/);
      }
      for (const role of ["hr", "owner"]) {
        expect((await appRouter.createCaller(staff(role)).workforce.getAgentFullProfile({ traineeCode: "MGMT-2" }))!.payroll).toHaveLength(1);
      }
    });

    it("appraisals only, several people: every row has the employee's code, and no private profile field leaves", async () => {
      const a = await seedAgent("T-A1", { nationalId: "29901010200575" }); const b = await seedAgent("T-A2", { nationalId: "29901010200576" });
      await raw.query("INSERT INTO appraisals (workforceAgentId, title, body, writtenByOpenId, writtenByName, createdAt) VALUES (?, 'Q4', 'Solid', 'hr', 'HR', ?), (?, 'Q4', 'Needs work', 'hr', 'HR', ?)", [a, Date.now(), b, Date.now()]);
      const out = await appRouter.createCaller(staff("hr")).employeeFile.download({ sections: ["appraisals"] });
      const { employeeFileSheets } = await import("@shared/employeeFile");
      const sheet = employeeFileSheets(out as never).find(s => s.name === "Appraisals")!;
      expect(sheet.rows.slice(1).map(r => r[0]).sort()).toEqual(["T-A1", "T-A2"]);
      expect(JSON.stringify(out)).not.toMatch(/2990101020057/);
    });
  });
});
