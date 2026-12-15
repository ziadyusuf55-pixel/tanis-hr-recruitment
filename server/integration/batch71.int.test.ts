/**
 * Batch 71 — REAL database tests for what Batches 63–71 added and had only ever been tested against a fake:
 * overtime decisions under load, cancel-versus-approve, the leave/overtime warning, one preferred payment method,
 * the candidate import's client rule, the time export and the employee file.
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
const asAgent = (candidateId: number, traineeCode: string) => ({ user: null, agent: { candidateId, traineeCode, issuedAt: Date.now(), mustChangePassword: false }, req: { headers: {}, protocol: "https" }, res } as never);
const q = async <T = Record<string, unknown>>(sql: string, a: unknown[] = []) => (await raw.query(sql, a))[0] as T[];
const one = async <T = Record<string, unknown>>(sql: string, a: unknown[] = []) => (await q<T>(sql, a))[0];
const ins = async (sql: string, a: unknown[] = []) => ((await raw.query(sql, a)) as unknown as [{ insertId: number }])[0].insertId;
const TABLES = ["overtime_requests", "leave_requests", "leave_balances", "agent_payment_methods", "agent_documents", "agent_credentials", "workforce_agents", "candidates", "agent_shifts",
  "campaigns", "clients", "audit_log", "agent_requests", "agent_warnings", "appraisals", "agent_separations", "agent_comments", "schedule_overrides"];

const cairoDay = (offsetDays: number) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};
const dowOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

describe.skipIf(!enabled)("Batch 71 integration (real MySQL)", () => {
  beforeAll(async () => {
    raw = await mysql.createConnection({ uri: URL_! });
    ({ appRouter } = await import("../routers"));
  });
  beforeEach(async () => { for (const t of TABLES) await raw.query(`DELETE FROM \`${t}\``).catch(() => {}); });
  afterAll(async () => { (await import("../db")).closeDbPool(); await raw?.end(); });

  /** An active agent whose day off is `day`. */
  const seedAgent = async (code: string, day: string, extra: Record<string, unknown> = {}) => {
    const cid = await ins("INSERT INTO candidates (name, status) VALUES (?, 'hired')", [`P ${code}`]);
    const cols = ["traineeCode", "candidateId", "fullName", "agentStatus", "isActive", "offDay1", ...Object.keys(extra)];
    const id = await ins(`INSERT INTO workforce_agents (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, [code, cid, `P ${code}`, "active", true, dowOf(day), ...Object.values(extra)]);
    return { cid, id };
  };

  describe("overtime", () => {
    it("the employee asks for a day off; five people approving at once produce exactly one approval", async () => {
      const day = cairoDay(2);
      const { cid } = await seedAgent("T-OT1", day);
      await expect(appRouter.createCaller(asAgent(cid, "T-OT1")).overtimeRequests.request({ workDate: cairoDay(3), reason: "not my day off" })).rejects.toThrow(/working day for you/);
      await appRouter.createCaller(asAgent(cid, "T-OT1")).overtimeRequests.request({ workDate: day, reason: "cover the queue" });
      const row = (await one<{ id: number; status: string }>("SELECT id, status FROM overtime_requests WHERE traineeCode='T-OT1'"))!;
      expect(row.status).toBe("pending");
      const roles = ["hr", "manager", "ops_manager", "team_lead", "admin"];
      const results = await Promise.allSettled(roles.map(r => appRouter.createCaller(staff(r)).overtimeRequests.decide({ id: row.id, decision: "approved" })));
      expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
      for (const r of results.filter(r => r.status === "rejected")) expect(String((r as PromiseRejectedResult).reason?.message)).toMatch(/already approved|changed a moment ago/);
      expect((await one<{ status: string }>("SELECT status FROM overtime_requests WHERE id=?", [row.id]))!.status).toBe("approved");
      expect(await q("SELECT id FROM audit_log WHERE action='overtime_request_approved'")).toHaveLength(1);
      // the same day cannot be asked for twice
      await expect(appRouter.createCaller(asAgent(cid, "T-OT1")).overtimeRequests.request({ workDate: day, reason: "again" })).rejects.toThrow(/already approved/);
    });

    it("the employee cancelling while someone approves: one of the two wins, never both", async () => {
      const day = cairoDay(2);
      const { cid } = await seedAgent("T-OT2", day);
      for (let round = 0; round < 6; round++) {
        await raw.query("DELETE FROM overtime_requests");
        const id = await ins("INSERT INTO overtime_requests (traineeCode, workDate, reason, status, createdAt) VALUES ('T-OT2', ?, 'x', 'pending', ?)", [day, Date.now()]);
        const [cancel, approve] = await Promise.allSettled([
          appRouter.createCaller(asAgent(cid, "T-OT2")).overtimeRequests.cancelMine({ id }),
          appRouter.createCaller(staff("hr")).overtimeRequests.decide({ id, decision: "approved" }),
        ]);
        const status = (await one<{ status: string }>("SELECT status FROM overtime_requests WHERE id=?", [id]))!.status;
        expect([cancel.status, approve.status].filter(s => s === "fulfilled")).toHaveLength(1);
        expect(status).toBe(approve.status === "fulfilled" ? "approved" : "cancelled");
      }
    });

    it("nobody decides their own request, and a login without the Requests page decides nothing", async () => {
      const day = cairoDay(2);
      await seedAgent("T-OT3", day, { openId: "u-team_lead" });
      const id = await ins("INSERT INTO overtime_requests (traineeCode, workDate, reason, status, createdAt) VALUES ('T-OT3', ?, 'x', 'pending', ?)", [day, Date.now()]);
      await expect(appRouter.createCaller(staff("team_lead")).overtimeRequests.decide({ id, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(appRouter.createCaller(staff("finance")).overtimeRequests.decide({ id, decision: "approved" })).rejects.toThrow(/Requests page/);
      expect((await one<{ status: string }>("SELECT status FROM overtime_requests WHERE id=?", [id]))!.status).toBe("pending");
    });

    it("leave and overtime on the same day are both allowed, and whoever approves second is warned — both ways round", async () => {
      const day = cairoDay(2);
      const { cid, id: agentId } = await seedAgent("T-OT4", day);
      // overtime first, then leave
      const ot = await ins("INSERT INTO overtime_requests (traineeCode, workDate, reason, status, createdAt) VALUES ('T-OT4', ?, 'x', 'approved', ?)", [day, Date.now()]);
      const lv = await ins("INSERT INTO leave_requests (workforceAgentId, traineeCode, startDate, endDate, days, status, createdAt) VALUES (?, 'T-OT4', ?, ?, 1, 'pending', ?)", [agentId, day, day, Date.now()]);
      const out = await appRouter.createCaller(staff("hr")).leave.decide({ id: lv, status: "approved", leaveType: "unpaid" });
      expect(out.warnings).toEqual([expect.stringMatching(new RegExp(`P T-OT4 now has BOTH approved leave and approved overtime on ${day}`))]);
      expect((await one<{ status: string }>("SELECT status FROM leave_requests WHERE id=?", [lv]))!.status).toBe("approved");
      expect((await one<{ status: string }>("SELECT status FROM overtime_requests WHERE id=?", [ot]))!.status).toBe("approved");
      // leave first, then overtime — the employee may still ask, and is told
      await raw.query("DELETE FROM overtime_requests");
      const asked = await appRouter.createCaller(asAgent(cid, "T-OT4")).overtimeRequests.request({ workDate: day, reason: "can work after all" });
      expect(asked.warnings).toEqual([expect.stringMatching(/also have approved leave/)]);
      const pending = (await one<{ id: number }>("SELECT id FROM overtime_requests WHERE traineeCode='T-OT4'"))!.id;
      const decided = await appRouter.createCaller(staff("hr")).overtimeRequests.decide({ id: pending, decision: "approved" });
      expect(decided.warnings).toHaveLength(2);
      expect(decided.warnings[1]).toMatch(/BOTH approved leave and approved overtime/);
      // a leave on a different day warns about nothing
      const other = await ins("INSERT INTO leave_requests (workforceAgentId, traineeCode, startDate, endDate, days, status, createdAt) VALUES (?, 'T-OT4', ?, ?, 1, 'pending', ?)", [agentId, cairoDay(9), cairoDay(9), Date.now()]);
      expect((await appRouter.createCaller(staff("hr")).leave.decide({ id: other, status: "approved", leaveType: "unpaid" })).warnings).toEqual([]);
    });
  });

  describe("payment methods", () => {
    it("choosing a preferred method from two places at once always leaves exactly one preferred", async () => {
      await seedAgent("T-PAY", cairoDay(2));
      const a = await ins("INSERT INTO agent_payment_methods (traineeCode, type, walletProvider, walletPhone, isPreferred) VALUES ('T-PAY','wallet','vodafone_cash','01000000001',1)");
      const b = await ins("INSERT INTO agent_payment_methods (traineeCode, type, bankName, bankAccountOrPhone, isPreferred) VALUES ('T-PAY','bank','CIB','123',0)");
      const { setPaymentMethodPreferred } = await import("../db");
      for (let round = 0; round < 5; round++) {
        await Promise.allSettled([setPaymentMethodPreferred(a, "T-PAY"), setPaymentMethodPreferred(b, "T-PAY"), setPaymentMethodPreferred(a, "T-PAY"), setPaymentMethodPreferred(b, "T-PAY")]);
        expect(await q("SELECT id FROM agent_payment_methods WHERE traineeCode='T-PAY' AND isPreferred=1")).toHaveLength(1);
      }
    });
  });

  describe("candidate import", () => {
    it("a client column needs the assignment role and a real, active client; without it anyone imports", async () => {
      const live = await ins("INSERT INTO clients (name, shortCode, isActive) VALUES ('Quantum IT','QIT',1)");
      const off = await ins("INSERT INTO clients (name, shortCode, isActive) VALUES ('Old IT','OIT',0)");
      const row = (n: number, clientId?: number) => [{ name: `Imp ${n}`, phone: `0100000${1000 + n}`, ...(clientId ? { targetClientId: clientId } : {}) }];
      await expect(appRouter.createCaller(staff("team_lead")).candidates.bulkImport(row(1, live))).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(appRouter.createCaller(staff("hr")).candidates.bulkImport(row(2, off))).rejects.toThrow(/not an active client/);
      await expect(appRouter.createCaller(staff("hr")).candidates.bulkImport(row(3, 999999))).rejects.toThrow(/does not exist/);
      expect(await q("SELECT id FROM candidates")).toHaveLength(0);
      expect((await appRouter.createCaller(staff("hr")).candidates.bulkImport(row(4, live))).inserted).toBe(1);
      expect((await appRouter.createCaller(staff("team_lead")).candidates.bulkImport(row(5))).inserted).toBe(1);
      expect((await one<{ targetClientId: number }>("SELECT targetClientId FROM candidates WHERE name='Imp 4'"))!.targetClientId).toBe(live);
    });
  });

  describe("time export", () => {
    it("runs against the real tables, refuses impossible and over-long ranges, and never cuts a year short", async () => {
      const client = await ins("INSERT INTO clients (name, shortCode, isActive, timeTrackingEnabled) VALUES ('Tracked IT','TIT',1,1)");
      const camp = await ins("INSERT INTO campaigns (name, clientId) VALUES ('Tracked camp', ?)", [client]);
      await seedAgent("T-EXP", cairoDay(2), { campaignId: camp, joinDate: Date.UTC(2025, 0, 1) });
      // One worked shift on the first days and one on the last days of a 365-day range (16:00–20:00 UTC, mid-day US-Eastern).
      for (const d of ["2025-06-02", "2026-05-28"]) {
        const start = Date.parse(`${d}T16:00:00Z`);
        await raw.query("INSERT INTO agent_shifts (traineeCode, clockIn, clockOut, date, durationMs, createdAt) VALUES ('T-EXP', ?, ?, ?, ?, ?)", [start, start + 4 * 3600_000, d, 4 * 3600_000, start]);
      }
      const hr = appRouter.createCaller(staff("hr")).timeTracking;
      await expect(hr.timeExport({ from: "2026-02-30", to: "2026-03-01" })).rejects.toThrow(/does not exist/);
      await expect(hr.timeExport({ from: "2025-01-01", to: "2026-06-01" })).rejects.toThrow(/366 days or fewer/);
      const year = await hr.timeExport({ from: "2025-06-01", to: "2026-05-31" });
      expect(year.csv.length).toBeGreaterThan(0);
      expect(year.csv).toContain("2025-06-02");   // the start of the range is there …
      expect(year.csv).toContain("2026-05-28");   // … and so is the end, 360 days later (the old code stopped at day 400, silently)
    });
  });

  describe("employee file", () => {
    it("HR gets the ID, documents and every record of that one employee; a team lead's file leaves the private parts out and says so; each download is audited", async () => {
      const day = cairoDay(2);
      const { id: agentId } = await seedAgent("T-FILE", day, { nationalId: "29901010200575" });
      await seedAgent("T-OTHER", day, { nationalId: "11111111111111" });
      await raw.query("INSERT INTO agent_documents (traineeCode, docType, fileUrl, fileName) VALUES ('T-FILE','national_id','https://files.example/id.jpg','id.jpg'), ('T-OTHER','cv','https://files.example/cv.pdf','cv.pdf')");
      await raw.query("INSERT INTO leave_requests (workforceAgentId, traineeCode, startDate, endDate, days, status, createdAt) VALUES (?, 'T-FILE', ?, ?, 1, 'approved', ?), (NULL, 'T-OTHER', ?, ?, 1, 'approved', ?)", [agentId, day, day, Date.now(), day, day, Date.now()]);
      await raw.query("INSERT INTO overtime_requests (traineeCode, workDate, reason, status, createdAt) VALUES ('T-FILE', ?, 'x', 'approved', ?), ('T-OTHER', ?, 'y', 'pending', ?)", [day, Date.now(), day, Date.now()]);
      const ALL = ["profile", "documents", "leave", "warnings", "appraisals", "attendance", "overtime", "exit", "comments", "pay"] as const;

      const hr = await appRouter.createCaller(staff("hr")).employeeFile.download({ traineeCode: "T-FILE", sections: [...ALL] });
      expect(hr.employees).toHaveLength(1);
      expect(hr.employees[0]!.profile).toMatchObject({ traineeCode: "T-FILE", nationalId: "29901010200575" });
      expect(hr.employees[0]!.documents.map(d => d.docType)).toEqual(["national_id"]);
      expect(hr.leaveRequests.map(r => r.traineeCode)).toEqual(["T-FILE"]);
      expect(hr.overtime.map(r => r.traineeCode)).toEqual(["T-FILE"]);
      expect(JSON.stringify(hr)).not.toMatch(/T-OTHER|11111111111111|cv\.pdf/);

      const tl = await appRouter.createCaller(staff("team_lead")).employeeFile.download({ traineeCode: "T-FILE", sections: [...ALL] });
      expect(tl.employees[0]!.profile!.nationalId ?? null).toBeNull();
      expect(tl.employees[0]!.documents).toEqual([]);
      expect(JSON.stringify(tl)).not.toMatch(/29901010200575|id\.jpg/);
      expect(tl.leftOut.join("\n")).toMatch(/national ID/);

      const all = await appRouter.createCaller(staff("hr")).employeeFile.download({ sections: ["profile", "documents"] });
      expect(all.employees.map(e => e.traineeCode).sort()).toEqual(["T-FILE", "T-OTHER"]);
      await expect(appRouter.createCaller(staff("it")).employeeFile.download({ sections: ["profile"] })).rejects.toMatchObject({ code: "FORBIDDEN" });

      const audited = await q<{ action: string }>("SELECT action FROM audit_log WHERE action LIKE 'employee_file_download%' ORDER BY id");
      expect(audited.map(a => a.action)).toEqual(["employee_file_download", "employee_file_download", "employee_file_download_all"]);
    });
  });
});
