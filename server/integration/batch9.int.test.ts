/**
 * Batch 9 — REAL database tests (see batch6.int.test.ts for how to prepare a *_it database).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";

const URL_ = process.env.TEST_DATABASE_URL;
const enabled = !!URL_ && /\/[A-Za-z0-9_]+_it(\?|$)/.test(URL_);
if (URL_ && !enabled) throw new Error("TEST_DATABASE_URL must point at a database whose name ends in _it");
if (enabled) process.env.DATABASE_URL = URL_;
vi.mock("../_core/portalLock", () => ({ getPortalLock: vi.fn(async () => ({ locked: false })), invalidatePortalLockCache: vi.fn() }));

let appRouter: typeof import("../routers")["appRouter"];
let raw: mysql.Connection;
const staff = (role: string) => ({ user: { id: 1, openId: `u-${role}`, role, name: role, email: `${role}@x.com` }, agent: null, req: { headers: {} }, res: { cookie: () => {}, clearCookie: () => {} } } as never);
const q = async <T = Record<string, unknown>>(sql: string, a: unknown[] = []) => (await raw.query(sql, a))[0] as T[];
const ins = async (sql: string, a: unknown[] = []) => ((await raw.query(sql, a)) as unknown as [{ insertId: number }])[0].insertId;

describe.skipIf(!enabled)("Batch 9 integration (real MySQL)", () => {
  beforeAll(async () => {
    raw = await mysql.createConnection({ uri: URL_! });
    for (const t of ["trainee_code_ledger", "workforce_agents", "candidates", "campaigns", "clients", "client_positions", "leave_balances",
      "agent_shifts", "agent_aux_logs", "leave_requests", "audit_log"]) await raw.query(`DELETE FROM \`${t}\``);
    ({ appRouter } = await import("../routers"));
  });
  afterAll(async () => { (await import("../db")).closeDbPool(); await raw?.end(); });

  it("adding an agent to a brand-new position-based client creates that client's campaign once, then places the agent", async () => {
    const canada = await ins("INSERT INTO clients (name, shortCode, positionBased) VALUES ('Canada Appointment Setting', 'CAN', 1)");
    await raw.query("INSERT INTO client_positions (clientId, name, createdAt) VALUES (?, 'Appointment Setter', ?)", [canada, Date.now()]);
    expect(await q("SELECT id FROM campaigns WHERE clientId=?", [canada])).toHaveLength(0);

    const hr = appRouter.createCaller(staff("hr"));
    // Two screens saving at the same moment must not create two campaigns.
    const [a, b] = await Promise.all([hr.clients.ensureCampaign({ clientId: canada }), hr.clients.ensureCampaign({ clientId: canada })]);
    expect(a.campaignId).toBe(b.campaignId);
    const camps = await q<{ id: number; name: string }>("SELECT id, name FROM campaigns WHERE clientId=?", [canada]);
    expect(camps).toEqual([{ id: a.campaignId, name: "Canada Appointment Setting" }]);
    expect(await q("SELECT id FROM audit_log WHERE action='create_default_campaign'")).toHaveLength(1);
    // Asking again returns the same campaign and writes nothing.
    expect(await hr.clients.ensureCampaign({ clientId: canada })).toEqual({ campaignId: a.campaignId, created: false });

    const cid = await ins("INSERT INTO candidates (name, status) VALUES ('Nour', 'hired')");
    await hr.workforce.create({ traineeCode: "T-900", candidateId: cid, fullName: "Nour", campaignId: a.campaignId, jobTitle: "appointment setter" } as never);
    const [wa] = await q<{ campaignId: number; jobTitle: string }>("SELECT campaignId, jobTitle FROM workforce_agents WHERE traineeCode='T-900'");
    expect(wa!.campaignId).toBe(a.campaignId);
    expect(wa!.jobTitle.toLowerCase()).toBe("appointment setter");
    // The position is still enforced for the new client.
    const cid2 = await ins("INSERT INTO candidates (name, status) VALUES ('Sara', 'hired')");
    await expect(hr.workforce.create({ traineeCode: "T-901", candidateId: cid2, fullName: "Sara", campaignId: a.campaignId } as never)).rejects.toThrow(/position/);
  });

  it("ensureCampaign refuses an unknown client and roles without staff access", async () => {
    await expect(appRouter.createCaller(staff("hr")).clients.ensureCampaign({ clientId: 999999 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(appRouter.createCaller(staff("viewer")).clients.ensureCampaign({ clientId: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("an existing client keeps using its own first campaign (no duplicate)", async () => {
    const apello = await ins("INSERT INTO clients (name, shortCode) VALUES ('Apello', 'APL')");
    const solar = await ins("INSERT INTO campaigns (name, clientId) VALUES ('Solar', ?)", [apello]);
    expect(await appRouter.createCaller(staff("manager")).clients.ensureCampaign({ clientId: apello })).toEqual({ campaignId: solar, created: false });
    expect(await q("SELECT id FROM campaigns WHERE clientId=?", [apello])).toHaveLength(1);
  });

  it("AUX day by day: one row per day with that day's shift, AUX, off day and leave", async () => {
    const { ttDayBounds } = await import("../_core/time");
    const cid = await ins("INSERT INTO candidates (name, status) VALUES ('Day Agent', 'hired')");
    // Off on Saturday (6) and Sunday (0); 9:00–17:00.
    await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, agentStatus, shiftHours, offDay1, offDay2) VALUES ('T-AUX', ?, 'Day Agent', 'active', '9:00 AM - 5:00 PM', 6, 0)", [cid]);
    const start = (d: string, h: number) => ttDayBounds(d).start + h * 3600000;
    const now = Date.now();
    // Mon 5 Oct 2026: 8h shift, 15m break, 60m lunch.
    await raw.query("INSERT INTO agent_shifts (traineeCode, clockIn, clockOut, date, durationMs, createdAt) VALUES ('T-AUX', ?, ?, '2026-10-05', ?, ?)", [start("2026-10-05", 9), start("2026-10-05", 17), 8 * 3600000, now]);
    await raw.query("INSERT INTO agent_aux_logs (traineeCode, auxType, startTime, endTime, durationMs, createdAt) VALUES ('T-AUX','break',?,?,?,?), ('T-AUX','lunch',?,?,?,?)",
      [start("2026-10-05", 11), start("2026-10-05", 11) + 900000, 900000, now, start("2026-10-05", 13), start("2026-10-05", 14), 3600000, now]);
    // Tue 6 Oct: approved annual leave.
    await raw.query("INSERT INTO leave_requests (traineeCode, leaveType, startDate, endDate, days, status, createdAt) VALUES ('T-AUX','annual','2026-10-06','2026-10-06',1,'approved',?)", [now]);

    const r = await appRouter.createCaller(staff("team_lead")).timeTracking.auxByDay({ traineeCode: "T-AUX", from: "2026-10-03", to: "2026-10-06" });
    expect(r.agent?.name).toBe("Day Agent");
    expect(r.days.map(d => d.date)).toEqual(["2026-10-03", "2026-10-04", "2026-10-05", "2026-10-06"]);
    const [sat, sun, mon, tue] = r.days;
    expect(sat).toMatchObject({ offDay: true, sessions: 0 });
    expect(sun).toMatchObject({ offDay: true, sessions: 0 });
    expect(mon).toMatchObject({ offDay: false, sessions: 1, shiftMinutes: 480, workedMinutes: 405, leaveType: null });
    expect(mon!.auxMinutes).toEqual({ break: 15, lunch: 60 });
    expect(tue).toMatchObject({ leaveType: "annual", sessions: 0 });
  });

  it("AUX day by day is limited to staff who can read time tracking, and to 62 days", async () => {
    await expect(appRouter.createCaller(staff("finance")).timeTracking.auxByDay({ traineeCode: "T-AUX", from: "2026-10-01", to: "2026-10-31" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(staff("hr")).timeTracking.auxByDay({ traineeCode: "T-AUX", from: "2026-01-01", to: "2026-06-30" })).rejects.toThrow(/62 days/);
    await expect(appRouter.createCaller(staff("hr")).timeTracking.auxByDay({ traineeCode: "T-NOPE", from: "2026-10-01", to: "2026-10-02" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
