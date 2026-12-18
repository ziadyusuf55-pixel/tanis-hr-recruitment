/**
 * Batch 75 — REAL database tests for the fixes to the re-audit of Batch 74 (e39fa63): R1 the recorded day a number
 * was given, R2 the reviewed plan is the applied plan (same counts, different row / date / recipient; no audit
 * record, no change), R3 commission without an earning month, R4 portal commission by person, R9 deletion message.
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

describe.skipIf(!enabled)("Batch 75 integration (real MySQL) — re-audit of Batch 74", () => {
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

  const addDays = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const CYCLE = cycleKey(cairoDay(-45));
  const cycleFirst = (() => { const [y, m] = CYCLE.split("-").map(Number) as [number, number]; return new Date(Date.UTC(y, m - 2, 26)).toISOString().slice(0, 10); })();
  const cycleBefore = (n: number) => { const d = new Date(`${CYCLE}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - n); return d.toISOString().slice(0, 7); };
  const check = () => appRouter.createCaller(staff("hr")).crdtsArchive.independenceCheck();
  const rawStat = (num: string, day: string) => raw.query("INSERT INTO cycle_stats (crdts, date, cycleKey, loginHours, totalCalls, revenue, cost, profit, uploadedAt) VALUES (?, ?, 'x', '8', 10, '1', '1', '1', 1)", [num, day]);
  const candidateOf = async (agentId: number) => (await q<{ candidateId: number }>("SELECT candidateId FROM workforce_agents WHERE id=?", [agentId]))[0]!.candidateId;

  it("R1 — a number typed into the Hub days after the person joined: the days before it are nobody's until the real first day is set", async () => {
    await person("T-A", "Aya First", cairoDay(-300), { crdts: "123456" });
    await leftOn("T-A", cairoDay(-40));
    const b = await person("T-B", "Bassem Second", cairoDay(-30));
    const saved = await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-B", crdts: "123456" });
    const said = ((saved as { warnings?: string[] }).warnings ?? []).join("\n");
    expect(said).toMatch(new RegExp(`The Hub counts Bassem Second's use of CRDTS 123456 from the day it was entered here \\(${cairoDay(0)}\\), not from their join date \\(${cairoDay(-30)}\\)`));
    expect(said).toMatch(/set the real first day/);
    // Dialer days: Aya's, the gap before Bassem joined, after he joined but before the number was entered, and today.
    for (const d of [-50, -35, -20, -10, 0]) await stat("123456", cairoDay(d));
    expect(await statDays("123456 (1)")).toEqual([cairoDay(-50)]);
    expect(await statDays("123456 (0)")).toEqual([cairoDay(-35), cairoDay(-20), cairoDay(-10)]); // Batch 74 gave −20 and −10 to Bassem
    expect(await statDays("123456")).toEqual([cairoDay(0)]);

    // The check shows the dates it is using, and says the start is the day the number was entered.
    const seen = (await check()).found.find(f => f.number === "123456")!;
    expect(seen.unowned).toBe(3);
    expect(seen.times.map(t => [t.traineeCode, t.from, t.to, t.givenRecorded])).toEqual([["T-A", null, cairoDay(-40), false], ["T-B", cairoDay(0), null, true]]);

    // Who may correct it, and what is refused.
    const hr = appRouter.createCaller(staff("hr")).crdtsArchive;
    await expect(appRouter.createCaller(staff("team_lead")).crdtsArchive.setUsedSince({ traineeCode: "T-B", number: "123456", day: cairoDay(-15) })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(hr.setUsedSince({ traineeCode: "T-B", number: "123456", day: cairoDay(-31) })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/joined on/) });
    await expect(hr.setUsedSince({ traineeCode: "T-B", number: "123456", day: cairoDay(2) })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/future/) });
    await expect(hr.setUsedSince({ traineeCode: "T-B", number: "123456", day: "2026-02-30" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(hr.setUsedSince({ traineeCode: "T-A", number: "123456", day: cairoDay(-45) })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/does not hold CRDTS 123456 today/) });
    expect(await statDays("123456 (0)")).toHaveLength(3);

    // HR knows he was dialling from 15 days ago. Setting it moves nothing by itself…
    const out = await hr.setUsedSince({ traineeCode: "T-B", number: "123456", day: cairoDay(-15) });
    expect(out).toMatchObject({ before: cairoDay(0), after: cairoDay(-15) });
    expect(await statDays("123456 (0)")).toHaveLength(3);
    expect(await q("SELECT action FROM audit_log WHERE action='crdts_used_since'")).toHaveLength(1);
    // …the check now proposes exactly one move, to him, and applying the reviewed plan does it.
    const again = (await check()).found.find(f => f.number === "123456")!;
    expect(again).toMatchObject({ moved: 1, unowned: 2 });
    expect(again.to).toEqual({ "Bassem Second (T-B)": 1 });
    expect((await fixReviewed()).skipped).toEqual([]);
    expect(await statDays("123456")).toEqual([cairoDay(-10), cairoDay(0)]);
    expect(await statDays("123456 (0)")).toEqual([cairoDay(-35), cairoDay(-20)]); // before the first day he used it: still nobody's
    expect(await q("SELECT workforceAgentId FROM cycle_stats WHERE crdts='123456' AND workforceAgentId IS NOT NULL AND workforceAgentId <> ?", [b])).toEqual([]);
    // One "given" row per assignment — corrected in place, not duplicated.
    expect(await q("SELECT id FROM crdts_archive WHERE crdts='123456' AND previousStatus='number given'")).toHaveLength(1);
  });

  it("R1 — B then gives the number to C: B's recorded first day still decides B's records, and C's decides C's", async () => {
    await person("T-A", "Aya First", cairoDay(-300), { crdts: "123456" });
    await leftOn("T-A", cairoDay(-90));
    await person("T-B", "Bassem Second", cairoDay(-85));
    const hr = appRouter.createCaller(staff("hr"));
    await hr.workforce.update({ traineeCode: "T-B", crdts: "123456" });
    await raw.query("UPDATE crdts_archive SET archivedAt=? WHERE crdts='123456' AND previousStatus='number given'", [noon(cairoDay(-70))]); // he got it 70 days ago
    await hr.workforce.update({ traineeCode: "T-B", crdts: "123999" });                                                                      // …and gave it up
    await raw.query("UPDATE crdts_archive SET archivedAt=? WHERE crdts='123456 (2)'", [noon(cairoDay(-40))]);                                // 40 days ago
    await person("T-C", "Cherine Third", cairoDay(-38));
    await hr.workforce.update({ traineeCode: "T-C", crdts: "123456" });
    await raw.query("UPDATE crdts_archive SET archivedAt=? WHERE crdts='123456' AND newAgentCode='T-C' AND previousStatus='number given'", [noon(cairoDay(-20))]);
    for (const d of [-100, -80, -71, -70, -50, -39, -30, -20, -5]) await stat("123456", cairoDay(d));
    expect(await statDays("123456 (1)")).toEqual([cairoDay(-100)]);
    expect(await statDays("123456 (2)")).toEqual([cairoDay(-70), cairoDay(-50)]);                 // from the day he was given it, not the day he joined
    expect(await statDays("123456 (0)")).toEqual([cairoDay(-80), cairoDay(-71), cairoDay(-39), cairoDay(-30)]);
    expect(await statDays("123456")).toEqual([cairoDay(-20), cairoDay(-5)]);
  });

  it("R2 — same counts, different row / date / recipient: the reviewed version no longer matches and NOTHING is applied", async () => {
    await person("T-A", "Aya First", cairoDay(-300), { crdts: "123456" });
    await leftOn("T-A", cairoDay(-90));
    await person("T-B", "Bassem Second", cairoDay(-85), { crdts: "123456" });
    await leftOn("T-B", cairoDay(-40));
    await person("T-C", "Cherine Third", cairoDay(-30), { crdts: "123456" });
    await rawStat("123456", cairoDay(-100)); // Aya's, still under the bare number
    await rawStat("123456", cairoDay(-5));   // Cherine's own
    const seen = (await check()).found[0]!;
    expect(seen).toMatchObject({ moved: 1 });
    expect(seen.to).toEqual({ "Aya First (T-A)": 1 });
    const apply = (version: string) => appRouter.createCaller(staff("admin")).crdtsArchive.independenceFix({ reviewed: [{ number: "123456", version }] });
    const stale = { found: [], skipped: [{ number: "123456", why: "its records changed since you looked — check again" }] };

    // (a) the recipient changes from Aya to Bassem — still exactly one record to move
    await raw.query("UPDATE cycle_stats SET date=? WHERE date=?", [cairoDay(-60), cairoDay(-100)]);
    const toB = (await check()).found[0]!;
    expect([toB.moved, toB.tied, toB.unowned, toB.twoPeople]).toEqual([seen.moved, seen.tied, seen.unowned, seen.twoPeople]); // Batch 74's version was these counts
    expect(toB.to).toEqual({ "Bassem Second (T-B)": 1 });
    expect(toB.version).not.toBe(seen.version);
    expect(await apply(seen.version)).toMatchObject(stale);
    expect(await statDays("123456")).toEqual([cairoDay(-60), cairoDay(-5)]);
    // (b) only the date changes, same recipient
    await raw.query("UPDATE cycle_stats SET date=? WHERE date=?", [cairoDay(-61), cairoDay(-60)]);
    expect(await apply(toB.version)).toMatchObject(stale);
    // (c) only the row changes: the same figures re-uploaded as a new row
    const sameDate = (await check()).found[0]!;
    await raw.query("DELETE FROM cycle_stats WHERE date=?", [cairoDay(-61)]);
    await rawStat("123456", cairoDay(-61));
    expect(await apply(sameDate.version)).toMatchObject(stale);
    expect(await statDays("123456")).toEqual([cairoDay(-61), cairoDay(-5)]);
    expect(await q("SELECT id FROM audit_log WHERE action='crdts_independence_fix'")).toEqual([]);
    expect(await q("SELECT id FROM crdts_archive WHERE previousStatus='found from salary records'")).toEqual([]);

    // Reviewing what is there now and applying THAT works, and the audit record carries the version applied.
    const now = (await check()).found[0]!;
    const done = await apply(now.version);
    expect(done.skipped).toEqual([]);
    expect(done.found[0]).toMatchObject({ number: "123456", moved: 1, version: now.version });
    expect(await statDays("123456 (2)")).toEqual([cairoDay(-61)]);
    const log = await q<{ detail: string }>("SELECT detail FROM audit_log WHERE action='crdts_independence_fix'");
    expect(log).toHaveLength(1);
    expect(JSON.parse(log[0]!.detail)).toMatchObject({ version: now.version, moved: 1 });
  });

  it("R2 — no audit record, no change: if the record of the repair cannot be written, every move of that number is rolled back", async () => {
    await person("T-A", "Aya First", cairoDay(-300), { crdts: "123456" });
    await leftOn("T-A", cairoDay(-90));
    await person("T-C", "Cherine Third", cairoDay(-30), { crdts: "123456" });
    await rawStat("123456", cairoDay(-100));
    await rawStat("123456", cairoDay(-101));
    await raw.query("INSERT INTO client_logouts (crdts, date, cycleKey) VALUES ('123456', ?, 'x')", [cairoDay(-100)]).catch(() => raw.query("INSERT INTO client_logouts (crdts, date, cycleKey, uploadedAt) VALUES ('123456', ?, 'x', 1)", [cairoDay(-100)]));
    const seen = (await check()).found[0]!;
    expect(seen.moved).toBe(3);
    await raw.query("RENAME TABLE audit_log TO audit_log_hidden");
    let out;
    try { out = await appRouter.createCaller(staff("admin")).crdtsArchive.independenceFix({ reviewed: [{ number: "123456", version: seen.version }] }); }
    finally { await raw.query("RENAME TABLE audit_log_hidden TO audit_log"); }
    expect(out.found).toEqual([]);
    expect(out.skipped).toEqual([{ number: "123456", why: "the changes could not be saved, so none of them were" }]);
    expect(await statDays("123456")).toEqual([cairoDay(-101), cairoDay(-100)]); // not one of the three moved
    expect(await under("123456 (1)")).toEqual({});
    // with the log back, the SAME reviewed version still applies — nothing had changed
    expect((await appRouter.createCaller(staff("admin")).crdtsArchive.independenceFix({ reviewed: [{ number: "123456", version: seen.version }] })).found[0]).toMatchObject({ moved: 3 });
    expect(await under("123456 (1)")).toEqual({ cycle_stats: 2, client_logouts: 1 });
  });

  it("R2 — the preview changes nothing, however often it runs, and its counts are the repair's counts (a clash included)", async () => {
    await person("T-A", "Aya First", cairoDay(-300), { crdts: "123456" });
    await leftOn("T-A", cairoDay(-90));
    await person("T-C", "Cherine Third", cairoDay(-30), { crdts: "123456" });
    const pay = monthBefore(cairoDay(0), 1), earned = monthBefore(cairoDay(0), 6);
    await raw.query("INSERT INTO commissions (crdts, paymentCycle, performanceMonth, commissionEgp, uploadedAt) VALUES ('123456', ?, ?, '500', 1), ('123456 (1)', ?, ?, '111', 1)", [pay, earned, pay, earned]); // would collide
    await rawStat("123456", cairoDay(-100));
    const snapshot = async () => JSON.stringify([await q("SELECT id, crdts, workforceAgentId FROM commissions ORDER BY id"), await q("SELECT id, crdts, workforceAgentId FROM cycle_stats ORDER BY id"), await q("SELECT id FROM crdts_archive ORDER BY id")]);
    const before = await snapshot();
    const one = (await check()).found[0]!, two = (await check()).found[0]!;
    expect(await snapshot()).toBe(before);
    expect(one.version).toBe(two.version);
    expect(one).toMatchObject({ moved: 1, clashes: 1 });
    const done = (await fixReviewed()).found[0]!;
    expect([done.moved, done.tied, done.clashes, done.unowned]).toEqual([one.moved, one.tied, one.clashes, one.unowned]);
    expect((await q<{ crdts: string }>("SELECT crdts FROM commissions ORDER BY id")).map(r => r.crdts)).toEqual(["123456", "123456 (1)"]); // the clash was left, not overwritten
  });

  it("R3 — a mixed file: rows with no (or an unreadable) earning month on a REUSED number are held; the file reconciles row by row", async () => {
    const aya = await person("T-A", "Aya First", addDays(cycleFirst, -300), { crdts: "123456" });
    await leftOn("T-A", addDays(cycleFirst, -40));
    const b = await person("T-B", "Bassem Second", addDays(cycleFirst, -30), { crdts: "123456" });
    const solo = await person("T-S", "Salma Single", addDays(cycleFirst, -300), { crdts: "777001" }); // never reused
    const pay = monthBefore(cairoDay(0), -1);
    const fin = appRouter.createCaller(staff("finance")).commission;
    const up = await fin.upload({ paymentCycle: pay, rows: [
      { crdts: "123456", commissionEgp: 1200 },                                   // no earning month: paid now, earned when? → held
      { crdts: "123456", commissionEgp: 300, performanceMonth: "May" },           // unreadable → held
      { crdts: "123456", commissionEgp: 250, performanceMonth: "2026-13" },       // not a month → held
      { crdts: "777001", commissionEgp: 900 },                                    // one holder ever: the payment month is enough
      { crdts: "123456", commissionEgp: 400, performanceMonth: cycleBefore(4) },  // dated: Aya earned it
      { crdts: "123456", commissionEgp: 0, performanceMonth: CYCLE },             // nothing to save
      { crdts: "555000", commissionEgp: 70, performanceMonth: CYCLE },            // nobody's number
    ] });
    expect(up.warnings.filter(w => w.type === "earning_month_missing").map(w => w.message)).toEqual([
      expect.stringMatching(/^NOT SAVED — Finance must check: the row for CRDTS 123456 has no earning month, and 123456 has been held by more than one person\. The payment month cannot say who earned EGP 1200\./),
      expect.stringMatching(/an earning month the Hub cannot read \("May"\).*EGP 300/),
      expect.stringMatching(/cannot read \("2026-13"\).*EGP 250/),
    ]);
    expect(up.summary).toMatchObject({ rows: 7, fileEgp: 3120, saved: 2, savedEgp: 1300, held: 3, heldEgp: 1750, rejected: 1, rejectedEgp: 70, ignored: 1, balanced: true });
    expect(up.count).toBe(2);
    expect((await q<{ crdts: string; workforceAgentId: number; commissionEgp: string }>("SELECT crdts, workforceAgentId, commissionEgp FROM commissions ORDER BY commissionEgp")).map(r => [r.crdts, r.workforceAgentId, Number(r.commissionEgp)]))
      .toEqual([["123456 (1)", aya, 400], ["777001", solo, 900]]);
    // The held money is in neither person's portal.
    expect(await appRouter.createCaller(asAgent(await candidateOf(b), "T-B")).commission.getMyUpcomingCommission()).toEqual([]);
    // A payment month that is not a month is refused outright.
    for (const bad of ["2026-13", "2026-00", "2026-1"]) await expect(fin.upload({ paymentCycle: bad, rows: [{ crdts: "777001", commissionEgp: 5 }] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // The audit's case, with the month given: earned before the hand-over, paid after it → the earlier holder, not today's.
    const late = await fin.upload({ paymentCycle: monthBefore(cairoDay(0), -2), rows: [{ crdts: "123456", commissionEgp: 610, performanceMonth: cycleBefore(5) }] });
    expect(late.summary).toMatchObject({ saved: 1, held: 0, balanced: true });
    expect((await q<{ workforceAgentId: number }>("SELECT workforceAgentId FROM commissions WHERE commissionEgp LIKE '610%'"))[0]!.workforceAgentId).toBe(aya);
  });

  it("R4 — the portal reads commission by the person: old untied rows on a reused number reach nobody; your own follow you when your number changes", async () => {
    const aya = await person("T-A", "Aya First", cairoDay(-300), { crdts: "123456" });
    await leftOn("T-A", cairoDay(-90));
    const b = await person("T-B", "Bassem Second", cairoDay(-80), { crdts: "123456" });
    const solo = await person("T-S", "Salma Single", cairoDay(-300), { crdts: "777001" });
    const portal = async (id: number, code: string) => (await appRouter.createCaller(asAgent(await candidateOf(id), code)).commission.getMyUpcomingCommission()).map(r => Number(r.commissionEgp)).sort((x, y) => x - y);
    const m = (n: number) => monthBefore(cairoDay(0), n);
    // An old commission with no person attached, under the reused bare number: whose is it? Not shown to anyone.
    await raw.query("INSERT INTO commissions (crdts, paymentCycle, performanceMonth, commissionEgp, uploadedAt) VALUES ('123456', ?, ?, '800', 1)", [m(-3), m(6)]);
    expect(await portal(b, "T-B")).toEqual([]);
    // The same kind of old row on a number only one person ever held is still theirs.
    await raw.query("INSERT INTO commissions (crdts, paymentCycle, performanceMonth, commissionEgp, uploadedAt) VALUES ('777001', ?, ?, '650', 1)", [m(-1), m(2)]);
    expect(await portal(solo, "T-S")).toEqual([650]);
    // Bassem's own, tied to him.
    await raw.query("INSERT INTO commissions (crdts, workforceAgentId, paymentCycle, performanceMonth, commissionEgp, uploadedAt) VALUES ('123456', ?, ?, ?, '420', 1), ('123456', ?, ?, ?, '430', 1)", [b, m(-1), m(1), b, m(-2), m(0)]);
    expect(await portal(b, "T-B")).toEqual([420, 430]);
    // Someone ELSE's paid salary row for the same month and number does not hide his commission…
    await raw.query("INSERT INTO payroll_records (month, crdts, workforceAgentId, netPay, paymentStatus) VALUES (?, '123456', ?, '9000', 'paid')", [m(-1), aya]);
    expect(await portal(b, "T-B")).toEqual([420, 430]);
    // …his own does.
    await raw.query("INSERT INTO payroll_records (month, crdts, workforceAgentId, netPay, paymentStatus) VALUES (?, '123456', ?, '9100', 'paid')", [m(-1), b]);
    expect(await portal(b, "T-B")).toEqual([430]);
    // His number changes: the commission tied to him is set aside under his label and is STILL his in the portal.
    await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-B", crdts: "123777" });
    expect((await q<{ crdts: string }>("SELECT crdts FROM commissions WHERE workforceAgentId=? ORDER BY commissionEgp", [b])).map(r => r.crdts)).toEqual(["123456 (2)", "123456 (2)"]);
    expect(await portal(b, "T-B")).toEqual([430]);
    // The repair ties the old untied row to the person the dates give it to; nobody else sees it before or after.
    expect(await portal(solo, "T-S")).toEqual([650]);
  });

  it("R9 — deleting the preferred method with two others left: the screen names the one the Hub made preferred, for the employee and for staff", async () => {
    const p = await person("T-PM", "Pay Person", cairoDay(-30));
    const seed = async () => {
      await raw.query("DELETE FROM agent_payment_methods");
      const a = await ins("INSERT INTO agent_payment_methods (traineeCode, type, walletProvider, walletPhone, isPreferred) VALUES ('T-PM','wallet','vodafone_cash','01000004321',0)");
      const pref = await ins("INSERT INTO agent_payment_methods (traineeCode, type, bankName, bankAccountOrPhone, isPreferred) VALUES ('T-PM','bank','CIB','1000200030004000',1)");
      const c = await ins("INSERT INTO agent_payment_methods (traineeCode, type, bankName, bankAccountOrPhone, isPreferred) VALUES ('T-PM','bank','NBE','5000600070008888',0)");
      return { a, pref, c };
    };
    let ids = await seed();
    const mine = appRouter.createCaller(asAgent(await candidateOf(p), "T-PM")).paymentMethods;
    const out = await mine.delete({ id: ids.pref }) as { warnings: string[] };
    expect(out.warnings).toEqual([expect.stringMatching(/^That was your preferred method\. Your salary is now set to go to Vodafone Cash ending 4321 — the Hub picked it because it is the one you have left that was added first\. Check that it is right, or choose another one as preferred\.$/)]);
    expect(out.warnings.join()).not.toMatch(/01000004321|1000200030004000|5000600070008888/);
    expect(await q("SELECT id FROM agent_payment_methods WHERE traineeCode='T-PM' AND isPreferred=1")).toEqual([{ id: ids.a }]); // what the screen said is what the database has
    // deleting one that was not preferred says nothing
    expect((await mine.delete({ id: ids.c }) as { warnings: string[] }).warnings).toEqual([]);
    // the last one
    expect((await mine.delete({ id: ids.a }) as { warnings: string[] }).warnings).toEqual(["You now have no payment method on record. Add one so your salary can be paid."]);
    // staff deleting it for someone
    ids = await seed();
    const staffOut = await appRouter.createCaller(staff("finance")).paymentMethods.adminDelete({ id: ids.pref }) as { warnings: string[] };
    expect(staffOut.warnings).toEqual([expect.stringMatching(/^That was T-PM's preferred method\. The Hub has made Vodafone Cash ending 4321 their preferred one because it is what is left — the employee did NOT choose it\. Confirm it with them before paying\.$/)]);
    const logged = await q<{ detail: string }>("SELECT detail FROM audit_log WHERE action='payment_method_delete'");
    expect(JSON.parse(logged[0]!.detail)).toEqual({ wasPreferred: true, left: 2, switchedPreferred: true });
  });
});
