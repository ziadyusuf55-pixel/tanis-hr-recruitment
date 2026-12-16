/**
 * Batch 74 — REAL database tests for the fixes to the engineering audit of 16 Dec 2026 (main c170e25):
 * S1 ownership by who held the number when (not who was hired first), S2 commission that cannot be given to one
 * person, S3 the reviewed, all-or-nothing repair, S4 management bank details, and the payment-method transaction.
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
let dbFns: typeof import("../db");
let raw: mysql.Connection;
const res = { cookie: () => {}, clearCookie: () => {} };
const staff = (role: string, openId = `u-${role}`) => ({ user: { id: 1, openId, role, name: `T ${role}`, email: `${role}@x.com` }, agent: null, req: { headers: {}, protocol: "https" }, res } as never);
const q = async <T = Record<string, unknown>>(sql: string, a: unknown[] = []) => (await raw.query(sql, a))[0] as T[];
const ins = async (sql: string, a: unknown[] = []) => ((await raw.query(sql, a)) as unknown as [{ insertId: number }])[0].insertId;
const HISTORY = ["commissions", "commission_leaderboard", "agent_performance", "cycle_stats", "cycle_deductions", "cycle_ot", "client_logouts", "adherence_log", "quality_log", "agent_quality_flags", "agent_violations", "coaching_sessions", "coaching_cases"];
const TABLES = [...HISTORY, "trainee_code_ledger", "batch_candidates", "payroll_records", "payroll_adjustments", "crdts_archive", "agent_separations", "exit_process", "agent_credentials", "workforce_agents", "candidates", "campaigns", "clients", "audit_log"];

const cairoDay = (offsetDays: number) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};
/** Noon Cairo of a day, as the Hub stores a join date. */
const noon = (day: string) => Date.parse(`${day}T10:00:00Z`);
/** A pay-cycle key ("YYYY-MM") that ended well before `day`. */
const monthBefore = (day: string, months: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - months); return d.toISOString().slice(0, 7); };
const cycleKey = (day: string) => { const d = new Date(`${day}T00:00:00Z`); if (d.getUTCDate() >= 26) d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); };
/** Everything the Hub holds under a label or number, per table. */
/** Batch 74: the repair applies only what was reviewed — look first, then send back the versions that were shown. */
const fixReviewed = async (role = "admin") => {
  const seen = await appRouter.createCaller(staff("hr")).crdtsArchive.independenceCheck();
  if (!seen.found.length) return { checked: 0, found: [] as typeof seen.found, skipped: [] as Array<{ number: string; why: string }> };
  return appRouter.createCaller(staff(role)).crdtsArchive.independenceFix({ reviewed: seen.found.map(f => ({ number: f.number, version: f.version })) });
};
const under = async (label: string) => {
  const out: Record<string, number> = {};
  for (const t of HISTORY) {
    const col = t === "coaching_cases" ? "agentCrdts" : "crdts";
    const n = (await q<{ n: number }>(`SELECT COUNT(*) AS n FROM \`${t}\` WHERE \`${col}\` = ?`, [label]))[0]!.n;
    if (n) out[t] = Number(n);
  }
  return out;
};


const asAgent = (candidateId: number, traineeCode: string) => ({ user: null, agent: { candidateId, traineeCode, issuedAt: Date.now(), mustChangePassword: false }, req: { headers: {}, protocol: "https" }, res } as never);

describe.skipIf(!enabled)("Batch 74 integration (real MySQL) — engineering audit of 16 Dec 2026", () => {
  let apello: number;
  beforeAll(async () => {
    raw = await mysql.createConnection({ uri: URL_! });
    ({ appRouter } = await import("../routers"));
    dbFns = await import("../db");
  });
  beforeEach(async () => {
    for (const t of [...TABLES, "agent_payment_methods"]) await raw.query(`DELETE FROM \`${t}\``).catch(() => {});
    const client = await ins("INSERT INTO clients (name, shortCode, isActive) VALUES ('Apello','APL',1)");
    apello = await ins("INSERT INTO campaigns (name, clientId) VALUES ('Apello 100', ?)", [client]);
  });
  afterAll(async () => { (await import("../db")).closeDbPool(); await raw?.end(); });

  const person = async (code: string, name: string, joinDay: string, extra: Record<string, unknown> = {}) => {
    const cid = await ins("INSERT INTO candidates (name, status) VALUES (?, 'hired')", [name]);
    const cols = ["traineeCode", "candidateId", "fullName", "alias", "agentStatus", "isActive", "campaignId", "joinDate", ...Object.keys(extra)];
    return ins(`INSERT INTO workforce_agents (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, [code, cid, name, name.split(" ")[0], "active", true, apello, noon(joinDay), ...Object.values(extra)]);
  };
  const stat = (num: string, day: string) => dbFns.upsertCycleStats([{ crdts: num, date: day, cycleKey: cycleKey(day), loginHours: 8, totalCalls: 10, revenue: 1, cost: 1, profit: 1 }]);
  const statDays = async (label: string) => (await q<{ date: string }>("SELECT date FROM cycle_stats WHERE crdts = ? ORDER BY date", [label])).map(r => r.date);
  /** Someone left `daysAgo` days ago and their number was set aside, as the exit does. */
  const leftOn = async (code: string, day: string) => {
    await raw.query("UPDATE workforce_agents SET agentStatus='terminated', isActive=0 WHERE traineeCode=?", [code]);
    await raw.query("INSERT INTO agent_separations (agentCode, type, lastWorkingDay) VALUES (?,'termination',?)", [code, day]);
    await dbFns.archiveAgentCrdts(code);
  };

  it("S1 — a long-serving employee is given the number a newer colleague gave up: the newer colleague's records stay theirs", async () => {
    const senior = await person("T-SR", "Sara Senior", cairoDay(-1500));
    const junior = await person("T-JR", "Jana Junior", cairoDay(-150), { crdts: "114700" });
    await stat("114700", cairoDay(-40));
    await raw.query("INSERT INTO payroll_records (month, crdts, workforceAgentId, netPay) VALUES (?, '114700', ?, '9000')", [monthBefore(cairoDay(0), 2), junior]);
    await leftOn("T-JR", cairoDay(-8));
    expect(await statDays("114700 (1)")).toEqual([cairoDay(-40)]);

    const given = await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-SR", crdts: "114700" });
    expect(((given as { warnings?: string[] }).warnings ?? []).join("\n")).toMatch(/CRDTS 114700 was used before by Jana Junior \(T-JR\)/);
    // Files that arrive late, about the time before the hand-over. Batch 73 put ALL of these under the senior,
    // because she was hired first.
    await stat("114700", cairoDay(-30));   // the junior's day
    await stat("114700", cairoDay(-400));  // long before the junior — the senior was employed, but had no number
    await stat("114700", cairoDay(-3));    // after the junior left, before the senior was given it
    await stat("114700", cairoDay(1));     // the senior's own day
    expect(await statDays("114700 (1)")).toEqual([cairoDay(-400), cairoDay(-40), cairoDay(-30)]);
    expect(await statDays("114700 (0)")).toEqual([cairoDay(-3)]);
    expect(await statDays("114700")).toEqual([cairoDay(1)]);
    // commission earned by the junior, uploaded after the hand-over
    const up = await appRouter.createCaller(staff("finance")).commission.upload({ paymentCycle: monthBefore(cairoDay(0), 0), rows: [{ crdts: "114700", commissionEgp: 1200, performanceMonth: monthBefore(cairoDay(0), 3) }] });
    expect(up.count).toBe(1);
    expect(await q("SELECT crdts, workforceAgentId FROM commissions")).toEqual([{ crdts: "114700 (1)", workforceAgentId: junior }]);
    // a salary file for an old month belongs to the junior; one for a coming month to the senior
    expect(await dbFns.resolveWorkforceAgentIdForWrite("114700", null, undefined, monthBefore(cairoDay(0), 3))).toBe(junior);
    expect(await dbFns.resolveWorkforceAgentIdForWrite("114700", null, undefined, cairoDay(1))).toBe(senior);
    // the senior's profile and portal show nothing of the junior's
    const profile = await appRouter.createCaller(staff("hr")).workforce.getAgentFullProfile({ traineeCode: "T-SR" });
    expect(profile!.payroll).toEqual([]);
    const cid = (await q<{ candidateId: number }>("SELECT candidateId FROM workforce_agents WHERE id=?", [senior]))[0]!.candidateId;
    expect(await appRouter.createCaller(asAgent(cid, "T-SR")).commission.getMyUpcomingCommission()).toEqual([]);
    // and the check has nothing to move
    const check = await appRouter.createCaller(staff("hr")).crdtsArchive.independenceCheck();
    expect(check.found.map(f => [f.number, f.moved, f.unowned])).toEqual([["114700", 0, 1]]);
  });

  it("S1 — records the old rule had already put under the long-serving holder are found and moved back by the reviewed repair", async () => {
    await person("T-SR", "Sara Senior", cairoDay(-1500));
    const junior = await person("T-JR", "Jana Junior", cairoDay(-150), { crdts: "114700" });
    await leftOn("T-JR", cairoDay(-8));
    await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-SR", crdts: "114700" });
    // what Batch 73 would have left: the junior's day under the bare number
    await raw.query("INSERT INTO cycle_stats (crdts, date, cycleKey, loginHours, totalCalls, revenue, cost, profit, uploadedAt) VALUES ('114700', ?, 'x', '8', 10, '1', '1', '1', 1)", [cairoDay(-30)]);
    const seen = await appRouter.createCaller(staff("hr")).crdtsArchive.independenceCheck();
    expect(seen.found).toHaveLength(1);
    expect(seen.found[0]).toMatchObject({ number: "114700", moved: 1 });
    expect(seen.found[0]!.to).toEqual({ "Jana Junior (T-JR)": 1 });
    const done = await fixReviewed();
    expect(done.skipped).toEqual([]);
    expect(await statDays("114700 (1)")).toEqual([cairoDay(-30)]);
    expect(await statDays("114700")).toEqual([]);
    void junior;
  });

  // A pay cycle that is wholly in the past whatever day the tests run: the one containing "45 days ago".
  const addDays = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const CYCLE = cycleKey(cairoDay(-45));
  const cycleFirst = (() => { const [y, m] = CYCLE.split("-").map(Number) as [number, number]; return new Date(Date.UTC(y, m - 2, 26)).toISOString().slice(0, 10); })();
  const cycleBefore = (n: number) => { const d = new Date(`${CYCLE}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - n); return d.toISOString().slice(0, 7); };

  it("S2 — a commission for a period the number changed hands in is NOT saved, and no portal shows it", async () => {
    const old = await person("T-OL", "Olga Old", addDays(cycleFirst, -200), { crdts: "114800" });
    await leftOn("T-OL", addDays(cycleFirst, 3));                                   // she worked the first days of the cycle
    const next = await person("T-NX", "Nora Next", addDays(cycleFirst, 8), { crdts: "114800" }); // …and the newcomer the rest
    const pay = monthBefore(cairoDay(0), -1);
    const up = await appRouter.createCaller(staff("finance")).commission.upload({ paymentCycle: pay, rows: [{ crdts: "114800", commissionEgp: 2500, performanceMonth: CYCLE }] });
    expect(up.count).toBe(0);
    expect(up.skipped).toBe(1);
    expect(up.warnings.map(w => w.type)).toEqual(["number_changed_hands"]);
    expect(up.warnings[0]!.message).toMatch(/^NOT SAVED: CRDTS 114800 changed hands during .*Olga Old and Nora Next both worked under it\..*EGP 2500.*nothing was saved and no employee sees it/);
    expect(await q("SELECT id FROM commissions")).toEqual([]);
    // The cycle before is hers alone; she gets it, the newcomer does not.
    const before = await appRouter.createCaller(staff("finance")).commission.upload({ paymentCycle: pay, rows: [{ crdts: "114800", commissionEgp: 700, performanceMonth: cycleBefore(1) }] });
    expect(before.count).toBe(1);
    expect(await q("SELECT crdts, workforceAgentId FROM commissions")).toEqual([{ crdts: "114800 (1)", workforceAgentId: old }]);
    const cid = (await q<{ candidateId: number }>("SELECT candidateId FROM workforce_agents WHERE id=?", [next]))[0]!.candidateId;
    const portal = () => appRouter.createCaller(asAgent(cid, "T-NX")).commission.getMyUpcomingCommission();
    expect(await portal()).toEqual([]);
    // Old data: a row tied to ANOTHER person that still sits under the bare number is not shown to the present holder.
    await raw.query("INSERT INTO commissions (crdts, workforceAgentId, paymentCycle, performanceMonth, commissionEgp, uploadedAt) VALUES ('114800', ?, ?, ?, '999', 1)", [old, monthBefore(cairoDay(0), -2), cycleBefore(2)]);
    expect(await portal()).toEqual([]);
    // Her own is shown.
    await raw.query("INSERT INTO commissions (crdts, workforceAgentId, paymentCycle, performanceMonth, commissionEgp, uploadedAt) VALUES ('114800', ?, ?, ?, '400', 1)", [next, monthBefore(cairoDay(0), -3), monthBefore(cairoDay(0), 0)]);
    expect((await portal()).map(r => Number(r.commissionEgp))).toEqual([400]);
  });

  it("S2 — an upload never rewrites a commission that is already on file for a different person", async () => {
    const old = await person("T-OL", "Olga Old", addDays(cycleFirst, -200), { crdts: "114800" });
    await leftOn("T-OL", addDays(cycleFirst, -10));
    const next = await person("T-NX", "Nora Next", addDays(cycleFirst, -5), { crdts: "114800" }); // the whole of CYCLE is hers
    const pay = monthBefore(cairoDay(0), -1);
    // old data: a row for this payment cycle under the bare number, tied to the previous holder
    await raw.query("INSERT INTO commissions (crdts, workforceAgentId, paymentCycle, performanceMonth, commissionEgp, uploadedAt) VALUES ('114800', ?, ?, ?, '1500', 1)", [old, pay, cycleBefore(3)]);
    const up = await appRouter.createCaller(staff("finance")).commission.upload({ paymentCycle: pay, rows: [{ crdts: "114800", commissionEgp: 300, performanceMonth: CYCLE }] });
    expect(up.count).toBe(0);
    expect(up.skipped).toBe(1);
    expect(up.warnings.map(w => w.type)).toEqual(["owner_conflict"]);
    expect(up.warnings[0]!.message).toMatch(/^NOT SAVED: a commission for CRDTS 114800 .* is already on file for a different person\. EGP 300 was not saved and the existing record was not changed/);
    // the previous holder's row is exactly as it was — not re-pointed, not re-priced
    const rows = await q<{ crdts: string; workforceAgentId: number; commissionEgp: string; performanceMonth: string }>("SELECT crdts, workforceAgentId, commissionEgp, performanceMonth FROM commissions");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ crdts: "114800", workforceAgentId: old, performanceMonth: cycleBefore(3) });
    expect(Number(rows[0]!.commissionEgp)).toBe(1500);
    void next;
  });

  it("S3 — the repair applies only what was reviewed: if the records changed since, that number is skipped and nothing moves", async () => {
    await person("T-OL", "Olga Old", cairoDay(-200), { crdts: "114900" });
    await leftOn("T-OL", cairoDay(-20));
    await person("T-NX", "Nora Next", cairoDay(-10), { crdts: "114900" });
    await raw.query("INSERT INTO cycle_stats (crdts, date, cycleKey, loginHours, totalCalls, revenue, cost, profit, uploadedAt) VALUES ('114900', ?, 'x', '8', 10, '1', '1', '1', 1)", [cairoDay(-40)]);
    const seen = await appRouter.createCaller(staff("hr")).crdtsArchive.independenceCheck();
    expect(seen.found[0]).toMatchObject({ number: "114900", moved: 1 });
    // …someone uploads another file before the owner presses the button
    await raw.query("INSERT INTO cycle_stats (crdts, date, cycleKey, loginHours, totalCalls, revenue, cost, profit, uploadedAt) VALUES ('114900', ?, 'x', '8', 10, '1', '1', '1', 1)", [cairoDay(-41)]);
    const out = await appRouter.createCaller(staff("admin")).crdtsArchive.independenceFix({ reviewed: seen.found.map(f => ({ number: f.number, version: f.version })) });
    expect(out.found).toEqual([]);
    expect(out.skipped).toEqual([{ number: "114900", why: "its records changed since you looked — check again" }]);
    expect(await statDays("114900")).toEqual([cairoDay(-41), cairoDay(-40)]);
    expect(await q("SELECT id FROM audit_log WHERE action='crdts_independence_fix'")).toEqual([]);
    // looking again and applying that works, and is logged per number
    const done = await fixReviewed();
    expect(done.found[0]).toMatchObject({ number: "114900", moved: 2 });
    expect(await statDays("114900 (1)")).toEqual([cairoDay(-41), cairoDay(-40)]);
    expect(await q("SELECT id FROM audit_log WHERE action='crdts_independence_fix'")).toHaveLength(1);
    // a version that was never shown, a number that is not a number: refused
    await expect(appRouter.createCaller(staff("admin")).crdtsArchive.independenceFix({ reviewed: [] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(appRouter.createCaller(staff("admin")).crdtsArchive.independenceFix({ reviewed: [{ number: "x' OR 1=1", version: "1" }] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("S3 — a table that cannot be read makes the number FAILED, not clean; the repair moves nothing for it — not even from the tables it could read", async () => {
    await person("T-OL", "Olga Old", cairoDay(-200), { crdts: "114900" });
    await leftOn("T-OL", cairoDay(-20));
    await person("T-NX", "Nora Next", cairoDay(-10), { crdts: "114900" });
    await raw.query("INSERT INTO cycle_stats (crdts, date, cycleKey, loginHours, totalCalls, revenue, cost, profit, uploadedAt) VALUES ('114900', ?, 'x', '8', 10, '1', '1', '1', 1)", [cairoDay(-40)]);
    const seen = await appRouter.createCaller(staff("hr")).crdtsArchive.independenceCheck();
    const { refileNumber } = await import("../crdtsOwnership");
    const db = (await dbFns.getDb())!;
    await raw.query("RENAME TABLE quality_log TO quality_log_hidden");
    try {
      const dry = await refileNumber(db as never, "114900", { dryRun: true });
      expect(dry.failed).toMatch(/could not be read/);
      expect(dry.moved).toBe(0);
      const real = await refileNumber(db as never, "114900");
      expect(real.failed).toMatch(/could not be read/);
      const out = await appRouter.createCaller(staff("admin")).crdtsArchive.independenceFix({ reviewed: seen.found.map(f => ({ number: f.number, version: f.version })) });
      expect(out.found).toEqual([]);
      expect(out.skipped).toHaveLength(1);
      expect(out.skipped[0]!.why).toMatch(/could not be read/);
      expect(out.skipped[0]!.why).not.toMatch(/quality_log_hidden|ER_|select/i);
      expect(await statDays("114900")).toEqual([cairoDay(-40)]); // the readable table was NOT half-repaired
      expect(await q("SELECT id FROM audit_log WHERE action='crdts_independence_fix'")).toEqual([]);
    } finally {
      await raw.query("RENAME TABLE quality_log_hidden TO quality_log");
    }
    expect((await fixReviewed()).found[0]).toMatchObject({ number: "114900", moved: 1 });
  });

  it("S3 — what the check shows is exactly what the repair does, ties included", async () => {
    const old = await person("T-OL", "Olga Old", cairoDay(-200), { crdts: "114900" });
    await leftOn("T-OL", cairoDay(-20));
    const next = await person("T-NX", "Nora Next", cairoDay(-10), { crdts: "114900" });
    await raw.query("INSERT INTO cycle_stats (crdts, date, cycleKey, loginHours, totalCalls, revenue, cost, profit, uploadedAt) VALUES ('114900', ?, 'x', '8', 10, '1', '1', '1', 1), ('114900', ?, 'x', '8', 10, '1', '1', '1', 1)", [cairoDay(-40), cairoDay(-2)]);
    await raw.query("INSERT INTO client_logouts (crdts, date, cycleKey) VALUES ('114900', ?, 'x'), ('114900', ?, 'x')", [cairoDay(-40), cairoDay(-2)]).catch(async () => {
      await raw.query("INSERT INTO client_logouts (crdts, date, cycleKey, uploadedAt) VALUES ('114900', ?, 'x', 1), ('114900', ?, 'x', 1)", [cairoDay(-40), cairoDay(-2)]);
    });
    const seen = (await appRouter.createCaller(staff("hr")).crdtsArchive.independenceCheck()).found[0]!;
    const done = (await fixReviewed()).found[0]!;
    expect({ moved: done.moved, tied: done.tied, clashes: done.clashes, unowned: done.unowned, to: done.to }).toEqual({ moved: seen.moved, tied: seen.tied, clashes: seen.clashes, unowned: seen.unowned, to: seen.to });
    expect(done.tables.map(t => [t.name, t.moved, t.tied])).toEqual(seen.tables.map(t => [t.name, t.moved, t.tied]));
    expect(await q("SELECT crdts, workforceAgentId FROM client_logouts ORDER BY date")).toEqual([{ crdts: "114900 (1)", workforceAgentId: old }, { crdts: "114900", workforceAgentId: next }]);
    // a second look finds nothing left to do
    expect((await appRouter.createCaller(staff("hr")).crdtsArchive.independenceCheck()).found).toEqual([]);
  });

  it("S4 — a management employee's bank and wallet details reach HR and the owner only: profile, lists and every edit", async () => {
    await person("MG-1", "Mona Manager", cairoDay(-300), { employeeType: "manager" });
    await person("T-AG", "Adel Agent", cairoDay(-300));
    await raw.query("INSERT INTO agent_payment_methods (traineeCode, type, bankName, bankAccountOrPhone, bankFullName, isPreferred) VALUES ('MG-1','bank','CIB','1000200030004000','Mona Manager',1), ('T-AG','bank','NBE','5000600070008000','Adel Agent',1)");
    const mgmtId = (await q<{ id: number }>("SELECT id FROM agent_payment_methods WHERE traineeCode='MG-1'"))[0]!.id;
    for (const role of ["manager", "finance"]) {
      const api = appRouter.createCaller(staff(role));
      const profile = await api.workforce.getAgentFullProfile({ traineeCode: "MG-1" });
      expect(profile!.paymentMethods, role).toEqual([]);
      expect((profile as { payWithheld?: string }).payWithheld).toBe("management");
      expect(JSON.stringify(profile)).not.toMatch(/1000200030004000/);
      expect((await api.workforce.getAgentFullProfile({ traineeCode: "T-AG" }))!.paymentMethods).toHaveLength(1);
      expect(JSON.stringify(await api.paymentMethods.listAll())).not.toMatch(/1000200030004000|MG-1/);
      expect(JSON.stringify(await api.paymentMethods.listAll())).toMatch(/5000600070008000/);
      expect(JSON.stringify(await api.paymentMethods.listGrouped())).not.toMatch(/1000200030004000/);
      await expect(api.paymentMethods.adminUpsert({ traineeCode: "MG-1", type: "wallet", walletProvider: "vodafone_cash", walletPhone: "01000000009" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(api.paymentMethods.adminUpsert({ id: mgmtId, traineeCode: "MG-1", type: "bank", bankName: "X", bankAccountOrPhone: "1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(api.paymentMethods.addComment({ id: mgmtId, comment: "seen" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(api.paymentMethods.adminDelete({ id: mgmtId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await q("SELECT bankName, bankAccountOrPhone FROM agent_payment_methods WHERE traineeCode='MG-1'")).toEqual([{ bankName: "CIB", bankAccountOrPhone: "1000200030004000" }]);
    for (const role of ["hr", "owner"]) {
      const api = appRouter.createCaller(staff(role));
      expect((await api.workforce.getAgentFullProfile({ traineeCode: "MG-1" }))!.paymentMethods, role).toHaveLength(1);
    }
    expect(JSON.stringify(await appRouter.createCaller(staff("hr")).paymentMethods.listAll())).toMatch(/1000200030004000/);
    await appRouter.createCaller(staff("hr")).paymentMethods.addComment({ id: mgmtId, comment: "checked" });
    // a team leader's profile view never had them, and still does not
    expect(JSON.stringify(await appRouter.createCaller(staff("team_lead")).workforce.getAgentFullProfile({ traineeCode: "T-AG" }))).not.toMatch(/5000600070008000/);
  });

  it("payment methods — a delete and saves at the same moment still end with exactly one preferred, and nothing half-written", async () => {
    await person("T-PM", "Pay Person", cairoDay(-30));
    const { upsertPaymentMethod, deletePaymentMethod } = dbFns;
    for (let round = 0; round < 4; round++) {
      await raw.query("DELETE FROM agent_payment_methods");
      const a = await ins("INSERT INTO agent_payment_methods (traineeCode, type, walletProvider, walletPhone, isPreferred) VALUES ('T-PM','wallet','vodafone_cash','01000000001',1)");
      const b = await ins("INSERT INTO agent_payment_methods (traineeCode, type, bankName, bankAccountOrPhone, isPreferred) VALUES ('T-PM','bank','CIB','123',0)");
      const results = await Promise.allSettled([
        deletePaymentMethod(a),
        upsertPaymentMethod({ id: b, traineeCode: "T-PM", type: "bank", bankName: "NBE", bankAccountOrPhone: "456", isPreferred: false }),
        upsertPaymentMethod({ traineeCode: "T-PM", type: "wallet", walletProvider: "orange_cash", walletPhone: `0120000000${round}`, isPreferred: round % 2 === 0 }),
      ]);
      expect(results.map(r => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
      expect(await q("SELECT id FROM agent_payment_methods WHERE traineeCode='T-PM' AND isPreferred=1")).toHaveLength(1);
      expect(await q("SELECT id FROM agent_payment_methods WHERE traineeCode='T-PM'")).toHaveLength(2);
    }
  });
});
