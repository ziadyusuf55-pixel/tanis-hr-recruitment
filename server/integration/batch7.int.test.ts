/**
 * Batch 7 — REAL database tests (see batch6.int.test.ts for how to prepare a *_it database).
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

async function candidate(name: string) {
  const [c] = await raw.query("INSERT INTO candidates (name, status) VALUES (?, 'hired')", [name]) as unknown as [{ insertId: number }];
  return c.insertId;
}

let campId = 0;
describe.skipIf(!enabled)("Batch 7 integration (real MySQL)", () => {
  beforeAll(async () => {
    raw = await mysql.createConnection({ uri: URL_! });
    for (const t of ["trainee_code_ledger", "workforce_agents", "candidates", "campaigns", "clients", "client_positions", "payroll_records", "audit_log"]) await raw.query(`DELETE FROM \`${t}\``);
    ({ appRouter } = await import("../routers"));
  });
  afterAll(async () => { (await import("../db")).closeDbPool(); await raw?.end(); });

  it("an ops manager can permanently delete an agent with no money history", async () => {
    const cid = await candidate("Dup Entry");
    await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, agentStatus) VALUES ('T-DEL1', ?, 'Dup Entry', 'active')", [cid]);
    await appRouter.createCaller(staff("ops_manager")).workforce.forceDelete({ traineeCode: "T-DEL1" });
    expect(await q("SELECT id FROM workforce_agents WHERE traineeCode='T-DEL1'")).toHaveLength(0);
    expect((await q<{ actorRole: string }>("SELECT actorRole FROM audit_log WHERE action='force_delete_agent'"))[0]!.actorRole).toBe("ops_manager");
  });

  it("…but never an agent with payroll history", async () => {
    const cid = await candidate("Real Agent");
    await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, crdts, agentStatus) VALUES ('T-DEL2', ?, 'Real Agent', '990001', 'active')", [cid]);
    await raw.query("INSERT INTO payroll_records (crdts, agentCode, month, baseSalary, netPay) VALUES ('990001','T-DEL2','2026-09',5000,5000)");
    await expect(appRouter.createCaller(staff("ops_manager")).workforce.forceDelete({ traineeCode: "T-DEL2" })).rejects.toThrow(/payroll/);
    expect(await q("SELECT id FROM workforce_agents WHERE traineeCode='T-DEL2'")).toHaveLength(1);
  });

  it("Generate ID previews without using codes up; saving claims it; a race gets the next number", async () => {
    await raw.query("INSERT INTO trainee_code_ledger (code, source, assignedAt) VALUES ('T-500', 'seed', ?)", [Date.now()]);
    const c = appRouter.createCaller(staff("hr")).workforce;
    const a = await c.generateUniqueId(), b = await c.generateUniqueId();
    expect(a.code).toBe("T-501");
    expect(b.code).toBe("T-501");                                   // clicking twice burns nothing
    expect(await q("SELECT code FROM trainee_code_ledger WHERE code='T-501'")).toHaveLength(0);
    const c1 = await candidate("First"), c2 = await candidate("Second");
    campId = ((await raw.query("INSERT INTO campaigns (name) VALUES ('Batch7 camp')")) as unknown as [{ insertId: number }])[0].insertId;
    await c.create({ traineeCode: "T-501", candidateId: c1, fullName: "First", campaignId: campId } as never);
    await c.create({ traineeCode: "T-501", candidateId: c2, fullName: "Second", campaignId: campId } as never);        // same preview, saved second
    const codes = (await q<{ traineeCode: string }>("SELECT traineeCode FROM workforce_agents WHERE candidateId IN (?, ?) ORDER BY id", [c1, c2])).map(r => r.traineeCode);
    expect(codes).toEqual(["T-501", "T-502"]);
    expect((await c.generateUniqueId()).code).toBe("T-503");
  });

  it("management codes are sequential (MGMT-1, MGMT-2) and ignore legacy timestamp codes", async () => {
    await raw.query("INSERT INTO trainee_code_ledger (code, source, assignedAt) VALUES ('MGMT-482913', 'legacy', ?)", [Date.now()]);
    const e = appRouter.createCaller(staff("owner")).employees;
    const r1 = await e.addManagement({ fullName: "Mona", employeeType: "manager" });
    const r2 = await e.addManagement({ fullName: "Omar", employeeType: "hr" });
    expect([r1.traineeCode, r2.traineeCode]).toEqual(["MGMT-1", "MGMT-2"]);
  });

  it("a client with active agents cannot be deleted; once empty it is, and its campaigns are kept unassigned", async () => {
    const [cl] = await raw.query("INSERT INTO clients (name, shortCode) VALUES ('Acme', 'ACM')") as unknown as [{ insertId: number }];
    const [cp] = await raw.query("INSERT INTO campaigns (name, clientId) VALUES ('Acme Outbound', ?)", [cl.insertId]).catch(async () => raw.query("INSERT INTO campaigns (name, clientId, createdAt) VALUES ('Acme Outbound', ?, ?)", [cl.insertId, Date.now()])) as unknown as [{ insertId: number }];
    await raw.query("INSERT INTO client_positions (clientId, name, createdAt) VALUES (?, 'Closer', ?)", [cl.insertId, Date.now()]);
    const cid = await candidate("Acme Agent");
    await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, agentStatus, campaignId) VALUES ('T-ACM', ?, 'Acme Agent', 'active', ?)", [cid, cp.insertId]);
    const m = appRouter.createCaller(staff("manager")).clients;
    await expect(m.delete({ id: cl.insertId })).rejects.toThrow(/active agent/);
    await expect(appRouter.createCaller(staff("ops_manager")).clients.delete({ id: cl.insertId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await raw.query("UPDATE workforce_agents SET agentStatus='resigned' WHERE traineeCode='T-ACM'");
    expect(await m.delete({ id: cl.insertId })).toMatchObject({ ok: true, campaignsUnassigned: 1 });
    expect(await q("SELECT id FROM clients WHERE id=?", [cl.insertId])).toHaveLength(0);
    expect(await q("SELECT id FROM client_positions WHERE clientId=?", [cl.insertId])).toHaveLength(0);
    expect((await q<{ clientId: number | null }>("SELECT clientId FROM campaigns WHERE id=?", [cp.insertId]))[0]!.clientId).toBeNull();
  });

  it("the per-user unread request badge counts real unread requests", async () => {
    await raw.query("DELETE FROM agent_requests");
    const cid = await candidate("Req Agent");
    await raw.query("INSERT INTO agent_requests (candidateId, traineeCode, type, subject, message, status, readByUsers) VALUES (?, 'T-R1', 'other', 's', 'm', 'pending', JSON_ARRAY()), (?, 'T-R1', 'other', 's2', 'm', 'pending', JSON_ARRAY('u-hr'))", [cid, cid]);
    const { countUnreadAgentRequests } = await import("../db");
    expect(await countUnreadAgentRequests("u-hr")).toBe(1);
    expect(await countUnreadAgentRequests("u-other")).toBe(2);
  });

  it("short series: old random 5-digit codes don't push the numbers up, and are skipped if ever reached", async () => {
    await raw.query("DELETE FROM trainee_code_ledger");
    await raw.query("INSERT INTO trainee_code_ledger (code, source, assignedAt) VALUES ('T-58231','legacy',?), ('T-91004','legacy',?)", [Date.now(), Date.now()]);
    const c = appRouter.createCaller(staff("hr")).workforce;
    expect((await c.generateUniqueId()).code).toBe("T-1");              // not T-91005
    const { allocateTraineeCode } = await import("../db");
    expect(await allocateTraineeCode(null, "test")).toBe("T-1");
    expect(await allocateTraineeCode(null, "test")).toBe("T-2");
    await raw.query("INSERT INTO trainee_code_ledger (code, source, assignedAt) VALUES ('T-9999','seed',?), ('T-10000','legacy',?)", [Date.now(), Date.now()]);
    expect(await allocateTraineeCode(null, "test")).toBe("T-10001");   // T-10000 belongs to a legacy agent → skipped
  });
});
