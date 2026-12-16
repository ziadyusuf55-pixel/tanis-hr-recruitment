/**
 * Batch 73 — REAL database tests for the owner's rule of 16 Dec 2026: the client reuses dialer numbers, but the
 * people are independent. Nothing a previous holder earned or did may show as the next holder's — whether they left,
 * stayed and lost the number, or a file about them arrives after the hand-over.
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

describe.skipIf(!enabled)("Batch 73 integration (real MySQL) — a reused dialer number never carries a person's records", () => {
  let apello: number;
  beforeAll(async () => {
    raw = await mysql.createConnection({ uri: URL_! });
    ({ appRouter } = await import("../routers"));
    dbFns = await import("../db");
  });
  beforeEach(async () => {
    for (const t of TABLES) await raw.query(`DELETE FROM \`${t}\``).catch(() => {});
    const client = await ins("INSERT INTO clients (name, shortCode, isActive) VALUES ('Apello','APL',1)");
    apello = await ins("INSERT INTO campaigns (name, clientId) VALUES ('Apello 100', ?)", [client]);
  });
  afterAll(async () => { (await import("../db")).closeDbPool(); await raw?.end(); });

  const person = async (code: string, name: string, joinDay: string, extra: Record<string, unknown> = {}) => {
    const cid = await ins("INSERT INTO candidates (name, status) VALUES (?, 'hired')", [name]);
    const cols = ["traineeCode", "candidateId", "fullName", "alias", "agentStatus", "isActive", "campaignId", "joinDate", ...Object.keys(extra)];
    return ins(`INSERT INTO workforce_agents (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, [code, cid, name, name.split(" ")[0], "active", true, apello, noon(joinDay), ...Object.values(extra)]);
  };
  /** One record in every history table, for `day`, as the Hub's own upload code writes them. */
  const uploadEverything = async (num: string, day: string, agentId?: number) => {
    const cycle = cycleKey(day);
    await dbFns.upsertCycleStats([{ crdts: num, date: day, cycleKey: cycle, loginHours: 8, totalCalls: 100, revenue: 50, cost: 20, profit: 30 }]);
    await dbFns.upsertCycleDeductions([{ crdts: num, date: day, cycleKey: cycle, violationType: "late", hours: 1, deductionAmount: 50, status: "approved" }]);
    await dbFns.upsertCycleOT([{ crdts: num, date: day, cycleKey: cycle, otType: "extra", hours: 1, egpAmount: 60 }]);
    await dbFns.bulkUpsertClientLogouts([{ crdts: num, date: day, cycleKey: cycle }]);
    await dbFns.bulkInsertAdherence([{ crdts: num, date: day, month: day.slice(0, 7), type: "late" }]);
    await dbFns.bulkInsertQuality([{ crdts: num, date: day, month: day.slice(0, 7), type: "qa", score: 90 }]);
    await dbFns.bulkUpsertAgentQualityFlags([{ crdts: num, date: day, violation: "script", cycleKey: cycle } as never]);
    await dbFns.bulkInsertViolations([{ agentCode: "", crdts: num, date: day, type: `late-${day}`, category: "attendance", month: day.slice(0, 7) }]);
    if (agentId) await raw.query("INSERT INTO coaching_cases (agentId, agentCrdts, assignedBy, cycleKey, coachingReason) VALUES (?, ?, 'TL', ?, 'calls')", [agentId, num, cycle]).catch(async () => {
      await raw.query("INSERT INTO coaching_cases (agentId, agentCrdts, assignedBy, cycleKey, coachingReason, createdAt, updatedAt) VALUES (?, ?, 'TL', ?, 'calls', ?, ?)", [agentId, num, cycle, Date.now(), Date.now()]);
    });
  };
  const DAILY = ["cycle_stats", "cycle_deductions", "cycle_ot", "client_logouts", "adherence_log", "quality_log", "agent_quality_flags", "agent_violations"];
  const all = (tables: string[]) => Object.fromEntries(tables.map(t => [t, 1]));

  it("someone leaves and the client gives their number to a new hire: every record stays with the leaver, the new hire starts with nothing", async () => {
    const emma = await person("T-EM", "Emma Leaver", cairoDay(-120), { crdts: "114041" });
    await uploadEverything("114041", cairoDay(-10), emma);
    await appRouter.createCaller(staff("finance")).commission.upload({ paymentCycle: monthBefore(cairoDay(0), 2), rows: [{ crdts: "114041", commissionEgp: 900, performanceMonth: monthBefore(cairoDay(0), 4) }] });
    expect(await under("114041")).toEqual({ ...all(DAILY), commissions: 1, coaching_cases: 1 });

    await appRouter.createCaller(staff("hr")).separation.terminate({ agentCode: "T-EM", reasonCode: "misconduct", reason: "Repeated no-shows" });
    // Nothing of hers is left under the bare number — including the three tables that used to be missed.
    expect(await under("114041")).toEqual({});
    expect(await under("114041 (1)")).toEqual({ ...all(DAILY), commissions: 1, coaching_cases: 1 });

    const mia = await person("T-MI", "Mia Newhire", cairoDay(2));
    const saved = await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-MI", crdts: "114041" });
    const said = (saved as { warnings?: string[] }).warnings ?? [];
    expect(said.join("\n")).toMatch(/CRDTS 114041 was used before by Emma Leaver \(T-EM\)\. Their salary, commission and dialer records stay theirs — nothing is carried over to Mia Newhire\./);
    expect(said.join("\n")).not.toMatch(/follow the number/);
    expect(await under("114041")).toEqual({});

    // Mia's own profile and commission list show nothing of Emma's.
    const profile = await appRouter.createCaller(staff("hr")).workforce.getAgentFullProfile({ traineeCode: "T-MI" });
    expect(profile!.payroll).toEqual([]);
    expect(await q("SELECT id FROM commissions WHERE workforceAgentId = ?", [mia])).toEqual([]);
    expect((await q<{ workforceAgentId: number }>("SELECT workforceAgentId FROM commissions WHERE crdts = '114041 (1)'"))[0]!.workforceAgentId).toBe(emma);
  });

  it("files that arrive AFTER the hand-over about the time BEFORE it go to the person who held the number then", async () => {
    const emma = await person("T-EM", "Emma Leaver", cairoDay(-120), { crdts: "114041" });
    await appRouter.createCaller(staff("hr")).separation.terminate({ agentCode: "T-EM", reasonCode: "misconduct", reason: "Repeated no-shows" });
    const mia = await person("T-MI", "Mia Newhire", cairoDay(2));
    await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-MI", crdts: "114041" });

    // Commission earned four months ago, paid now, in a file that only knows the number.
    const earned = monthBefore(cairoDay(0), 4);
    const up = await appRouter.createCaller(staff("finance")).commission.upload({ paymentCycle: cycleKey(cairoDay(3)), rows: [{ crdts: "114041", commissionEgp: 1500, performanceMonth: earned }] });
    expect(up.count).toBe(1);
    expect(up.warnings.map(w => w.type)).toContain("previous_holder");
    expect(up.warnings.find(w => w.type === "previous_holder")!.message).toMatch(/earned by Emma Leaver \(T-EM\).*not under the person who holds 114041 today/);
    const commission = await q<{ crdts: string; workforceAgentId: number | null; commissionEgp: string }>("SELECT crdts, workforceAgentId, commissionEgp FROM commissions");
    expect(commission).toEqual([{ crdts: "114041 (1)", workforceAgentId: emma, commissionEgp: expect.stringMatching(/^1500/) }]);

    // Dialer and quality files: a day Emma worked, a day between the two, a day Mia worked.
    await uploadEverything("114041", cairoDay(-10));
    await uploadEverything("114041", cairoDay(1));
    await uploadEverything("114041", cairoDay(3));
    expect(await under("114041 (1)")).toEqual({ ...all(DAILY), commissions: 1 });   // Emma's day
    expect(await under("114041 (0)")).toEqual(all(DAILY));                          // nobody's day — neither person gets it
    expect(await under("114041")).toEqual(all(DAILY));                              // Mia's day
    expect((await q<{ date: string }>("SELECT date FROM cycle_stats WHERE crdts = '114041'")).map(r => r.date)).toEqual([cairoDay(3)]);
    expect((await q<{ workforceAgentId: number }>("SELECT workforceAgentId FROM client_logouts WHERE crdts = '114041'"))[0]!.workforceAgentId).toBe(mia);
    expect((await q<{ workforceAgentId: number }>("SELECT workforceAgentId FROM client_logouts WHERE crdts = '114041 (1)'"))[0]!.workforceAgentId).toBe(emma);

    // A salary file for an old month, uploaded late: the row is Emma's, never Mia's.
    expect(await dbFns.resolveWorkforceAgentIdForWrite("114041", null, undefined, earned)).toBe(emma);
    expect(await dbFns.resolveWorkforceAgentIdForWrite("114041", null, undefined, cairoDay(3))).toBe(mia);
    expect(await dbFns.resolveWorkforceAgentIdForWrite("114041", null, undefined, cairoDay(1))).toBeNull();

    // The "nobody's" day is shown by the check — and if Mia really started that day, correcting her join date and
    // pressing the fix gives it to her. Nothing was lost by parking it.
    const check = await appRouter.createCaller(staff("hr")).crdtsArchive.independenceCheck();
    expect(check.found.map(r => [r.number, r.unowned, r.moved])).toEqual([["114041", DAILY.length, 0]]);
    await raw.query("UPDATE workforce_agents SET joinDate=? WHERE traineeCode='T-MI'", [noon(cairoDay(1))]);
    const fixed = await fixReviewed();
    expect(fixed.found[0]).toMatchObject({ number: "114041", moved: DAILY.length, unowned: 0 });
    expect(await under("114041 (0)")).toEqual({});
    expect((await q<{ date: string; workforceAgentId: number }>("SELECT date, workforceAgentId FROM client_logouts WHERE crdts = '114041' ORDER BY date")).map(r => [r.date, r.workforceAgentId])).toEqual([[cairoDay(1), mia], [cairoDay(3), mia]]);
    expect(await under("114041 (1)")).toEqual({ ...all(DAILY), commissions: 1 }); // Emma's are untouched
  });

  it("a number taken off someone who STAYS employed is set aside too — the next holder inherits nothing, and late files still reach the first person", async () => {
    const omar = await person("T-OM", "Omar Stays", cairoDay(-90), { crdts: "114500" });
    await uploadEverything("114500", cairoDay(-20), omar);
    await appRouter.createCaller(staff("finance")).commission.upload({ paymentCycle: monthBefore(cairoDay(0), 1), rows: [{ crdts: "114500", commissionEgp: 700, performanceMonth: monthBefore(cairoDay(0), 3) }] });

    // HR gives Omar a different number (the client swapped it). He is still employed.
    const saved = await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-OM", crdts: "114777" });
    expect(((saved as { warnings?: string[] }).warnings ?? []).join("\n")).toMatch(/Omar Stays's own records under CRDTS 114500 \(\d+ records?\) were set aside and stay theirs\. Whoever is given 114500 next starts with nothing from Omar Stays\./);
    expect(await under("114500")).toEqual({});
    expect(await under("114500 (1)")).toEqual({ ...all(DAILY), commissions: 1, coaching_cases: 1 });
    expect(await q("SELECT crdts, previousAgentId, previousStatus FROM crdts_archive WHERE previousStatus <> 'number given'")).toEqual([{ crdts: "114500 (1)", previousAgentId: omar, previousStatus: "number removed" }]);
    // Batch 74: the day a number is GIVEN is recorded too, so the rule never has to guess it from the hiring date.
    expect(await q("SELECT crdts, newAgentId, previousStatus FROM crdts_archive WHERE previousStatus = 'number given'")).toEqual([{ crdts: "114777", newAgentId: omar, previousStatus: "number given" }]);

    const nour = await person("T-NO", "Nour Next", cairoDay(0));
    const given = await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-NO", crdts: "114500" });
    expect(((given as { warnings?: string[] }).warnings ?? []).join("\n")).toMatch(/CRDTS 114500 was used before by Omar Stays \(T-OM\).*nothing is carried over to Nour Next/);
    expect(await under("114500")).toEqual({});

    // A late dialer file for a day Omar worked under 114500, and one for Nour's first day.
    await dbFns.upsertCycleStats([{ crdts: "114500", date: cairoDay(-5), cycleKey: cycleKey(cairoDay(-5)), loginHours: 8, totalCalls: 80, revenue: 40, cost: 10, profit: 30 }]);
    await dbFns.upsertCycleStats([{ crdts: "114500", date: cairoDay(0), cycleKey: cycleKey(cairoDay(0)), loginHours: 8, totalCalls: 90, revenue: 40, cost: 10, profit: 30 }]);
    expect((await q<{ date: string }>("SELECT date FROM cycle_stats WHERE crdts = '114500 (1)' ORDER BY date")).map(r => r.date)).toEqual([cairoDay(-20), cairoDay(-5)]);
    // Batch 74: the hand-over DAY itself — Omar gave the number up and Nour received it on the same day, so either
    // may have dialled. It is nobody's and flagged; from the next day on the number is Nour's alone.
    expect(await under("114500")).toEqual({});
    expect((await q<{ date: string }>("SELECT date FROM cycle_stats WHERE crdts = '114500 (0)'")).map(r => r.date)).toEqual([cairoDay(0)]);
    await dbFns.upsertCycleStats([{ crdts: "114500", date: cairoDay(1), cycleKey: cycleKey(cairoDay(1)), loginHours: 8, totalCalls: 95, revenue: 40, cost: 10, profit: 30 }]);
    expect((await q<{ date: string }>("SELECT date FROM cycle_stats WHERE crdts = '114500'")).map(r => r.date)).toEqual([cairoDay(1)]);
    void nour;
  });

  it("a move to a client with no dialer releases the number the same way (the transfer route)", async () => {
    const quantum = await ins("INSERT INTO clients (name, shortCode, isActive) VALUES ('Quantum','QTM',1)");
    const qCamp = await ins("INSERT INTO campaigns (name, clientId) VALUES ('Quantum servicing', ?)", [quantum]);
    await person("T-MV", "Mona Moves", cairoDay(-60), { crdts: "114600" });
    await dbFns.upsertCycleStats([{ crdts: "114600", date: cairoDay(-7), cycleKey: cycleKey(cairoDay(-7)), loginHours: 8, totalCalls: 80, revenue: 40, cost: 10, profit: 30 }]);
    const saved = await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-MV", campaignId: qCamp });
    const said = ((saved as { warnings?: string[] }).warnings ?? []).join("\n");
    expect(said).toMatch(/CRDTS 114600 was removed from Mona Moves/);
    expect(said).toMatch(/Mona Moves's own records under CRDTS 114600 \(1 record\) were set aside and stay theirs/);
    expect((await q<{ crdts: string | null }>("SELECT crdts FROM workforce_agents WHERE traineeCode='T-MV'"))[0]!.crdts).toBeNull();
    expect(await under("114600")).toEqual({});
    expect(await under("114600 (1)")).toEqual({ cycle_stats: 1 });
  });

  it("an old leaver whose number was never set aside: giving it to someone new sets it aside first", async () => {
    const old = await person("T-OL", "Old Leaver", cairoDay(-300), { crdts: "114700" });
    await raw.query("UPDATE workforce_agents SET agentStatus='resigned', isActive=0 WHERE id=?", [old]);
    await raw.query("INSERT INTO agent_separations (agentCode, type, lastWorkingDay) VALUES ('T-OL','resignation_request',?)", [cairoDay(-200)]);
    await raw.query("INSERT INTO cycle_stats (crdts, date, cycleKey, loginHours, totalCalls, revenue, cost, profit, uploadedAt) VALUES ('114700', ?, ?, '8', 10, '1', '1', '1', ?)", [cairoDay(-250), cycleKey(cairoDay(-250)), Date.now()]);
    await person("T-NW", "New Person", cairoDay(0));
    await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-NW", crdts: "114700" });
    expect((await q<{ crdts: string }>("SELECT crdts FROM workforce_agents WHERE traineeCode='T-OL'"))[0]!.crdts).toBe("114700 (1)");
    expect(await under("114700")).toEqual({});
    expect(await under("114700 (1)")).toEqual({ cycle_stats: 1 });
  });

  it("the owner's check finds records left under a number from before this release, and the fix moves them — nothing is lost, clashes are reported not overwritten", async () => {
    const emma = await person("T-EM", "Emma Leaver", cairoDay(-120), { crdts: "114041 (1)" });
    await raw.query("UPDATE workforce_agents SET agentStatus='terminated', isActive=0 WHERE id=?", [emma]);
    await raw.query("INSERT INTO agent_separations (agentCode, type, lastWorkingDay) VALUES ('T-EM','termination',?)", [cairoDay(-8)]);
    const mia = await person("T-MI", "Mia Newhire", cairoDay(-3), { crdts: "114041" });
    const earned = monthBefore(cairoDay(0), 4);
    const pay = (n: number) => monthBefore(cairoDay(0), n);
    // What the old code left behind: Emma's late files filed under the bare number.
    await raw.query("INSERT INTO cycle_stats (crdts, date, cycleKey, loginHours, totalCalls, revenue, cost, profit, uploadedAt) VALUES ('114041', ?, 'x', '8', 10, '1', '1', '1', 1), ('114041', ?, 'x', '8', 10, '1', '1', '1', 1)", [cairoDay(-30), cairoDay(-1)]);
    await raw.query("INSERT INTO commissions (crdts, paymentCycle, performanceMonth, commissionEgp, uploadedAt) VALUES ('114041', ?, ?, '500', 1), ('114041', ?, ?, '800', 1), ('114041 (1)', ?, ?, '111', 1)", [pay(1), earned, pay(2), earned, pay(2), earned]);
    await raw.query("INSERT INTO payroll_records (month, crdts, netPay) VALUES (?, '114041', '9000')", [earned]);

    await expect(appRouter.createCaller(staff("team_lead")).crdtsArchive.independenceCheck()).rejects.toMatchObject({ code: "FORBIDDEN" });
    const before = await appRouter.createCaller(staff("hr")).crdtsArchive.independenceCheck();
    expect(before.found).toHaveLength(1);
    // Batch 75: the preview runs the very same statements and rolls them back, so it shows the clash too.
    expect(before.found[0]).toMatchObject({ number: "114041", moved: 2, clashes: 1 });
    expect(before.found[0]!.to).toEqual({ "Emma Leaver (T-EM)": 2 });
    expect(await under("114041")).toEqual({ cycle_stats: 2, commissions: 2 }); // the check changed nothing

    await expect(fixReviewed("hr")).rejects.toMatchObject({ code: "FORBIDDEN" });
    const fixed = await fixReviewed();
    expect(fixed.found[0]).toMatchObject({ number: "114041", moved: 2, clashes: 1 });
    // Emma's old dialer day and one commission moved to her; Mia keeps only her own day.
    expect((await q<{ date: string }>("SELECT date FROM cycle_stats WHERE crdts='114041'")).map(r => r.date)).toEqual([cairoDay(-1)]);
    expect((await q<{ date: string }>("SELECT date FROM cycle_stats WHERE crdts='114041 (1)'")).map(r => r.date)).toEqual([cairoDay(-30)]);
    // The commission that would have collided with one Emma already has is left where it was — not overwritten, not deleted.
    expect((await q<{ crdts: string; commissionEgp: string }>("SELECT crdts, commissionEgp FROM commissions ORDER BY id")).map(r => [r.crdts, Number(r.commissionEgp)])).toEqual([["114041 (1)", 500], ["114041", 800], ["114041 (1)", 111]]);
    // The salary row is never moved to another label; it is tied to its owner by id.
    expect(await q("SELECT crdts, workforceAgentId, netPay FROM payroll_records")).toEqual([{ crdts: "114041", workforceAgentId: emma, netPay: expect.stringMatching(/^9000/) }]);
    expect((await appRouter.createCaller(staff("hr")).workforce.getAgentFullProfile({ traineeCode: "T-MI" }))!.payroll).toEqual([]);
    expect(await q("SELECT action FROM audit_log WHERE action='crdts_independence_fix'")).toHaveLength(1);
    // Running it again moves nothing more.
    expect((await fixReviewed()).found.reduce((n, r) => n + r.moved, 0)).toBe(0);
    void mia;
  });

  it("someone whose number was simply cleared before this release (moved client, no trace kept): their salary rows identify them, and their records leave the present holder", async () => {
    // Kenzy's situation: she was on the dialer client, was moved, her number box was emptied — nothing recorded.
    const quantum = await ins("INSERT INTO clients (name, shortCode, isActive) VALUES ('Quantum','QTM',1)");
    const qCamp = await ins("INSERT INTO campaigns (name, clientId) VALUES ('Quantum servicing', ?)", [quantum]);
    const kenzy = await person("T-KZ", "Kenzy Moved", cairoDay(-200));
    await raw.query("UPDATE workforce_agents SET campaignId=?, crdts=NULL WHERE id=?", [qCamp, kenzy]);
    const lastPaid = monthBefore(cairoDay(0), 3);
    await raw.query("INSERT INTO payroll_records (month, crdts, workforceAgentId, netPay) VALUES (?, '114321', ?, '8000'), (?, '114321', ?, '8100')", [monthBefore(cairoDay(0), 4), kenzy, lastPaid, kenzy]);
    const holder = await person("T-NH", "New Holder", cairoDay(-10), { crdts: "114321" });
    // Kenzy's old dialer day and commission are still under the bare number; so is the new holder's own day.
    await raw.query("INSERT INTO cycle_stats (crdts, date, cycleKey, loginHours, totalCalls, revenue, cost, profit, uploadedAt) VALUES ('114321', ?, 'x', '8', 10, '1', '1', '1', 1), ('114321', ?, 'x', '8', 10, '1', '1', '1', 1)", [cairoDay(-150), cairoDay(-2)]);
    await raw.query("INSERT INTO commissions (crdts, paymentCycle, performanceMonth, commissionEgp, uploadedAt) VALUES ('114321', ?, ?, '650', 1)", [monthBefore(cairoDay(0), 2), monthBefore(cairoDay(0), 4)]);

    const check = await appRouter.createCaller(staff("hr")).crdtsArchive.independenceCheck();
    expect(check.found).toHaveLength(1);
    expect(check.found[0]).toMatchObject({ number: "114321", moved: 2 });
    expect(check.found[0]!.to).toEqual({ "Kenzy Moved (T-KZ)": 2 });
    expect(await q("SELECT id FROM crdts_archive")).toEqual([]); // looking changed nothing

    await fixReviewed();
    expect(await q("SELECT crdts, previousAgentId, previousStatus FROM crdts_archive")).toEqual([{ crdts: "114321 (1)", previousAgentId: kenzy, previousStatus: "found from salary records" }]);
    expect((await q<{ date: string }>("SELECT date FROM cycle_stats WHERE crdts='114321'")).map(r => r.date)).toEqual([cairoDay(-2)]);
    expect((await q<{ date: string }>("SELECT date FROM cycle_stats WHERE crdts='114321 (1)'")).map(r => r.date)).toEqual([cairoDay(-150)]);
    expect(await q("SELECT crdts, workforceAgentId FROM commissions")).toEqual([{ crdts: "114321 (1)", workforceAgentId: kenzy }]);
    expect(await q("SELECT DISTINCT crdts, workforceAgentId FROM payroll_records")).toEqual([{ crdts: "114321", workforceAgentId: kenzy }]); // salary rows are not moved
    // From now on a late file about her time goes to her without anyone pressing anything.
    await dbFns.upsertCycleStats([{ crdts: "114321", date: cairoDay(-140), cycleKey: "x", loginHours: 8, totalCalls: 1, revenue: 1, cost: 1, profit: 1 }]);
    expect(await q("SELECT COUNT(*) AS n FROM cycle_stats WHERE crdts='114321 (1)'")).toEqual([{ n: 2 }]);
    void holder;
  });

  it("Kenzy's question: typing a CRDTS for someone on a client with no dialer is refused; back on Apello it is accepted — and their own old number joins their history again", async () => {
    const quantum = await ins("INSERT INTO clients (name, shortCode, isActive) VALUES ('Quantum','QTM',1)");
    const qCamp = await ins("INSERT INTO campaigns (name, clientId) VALUES ('Quantum servicing', ?)", [quantum]);
    await person("T-KZ", "Kenzy Moved", cairoDay(-200), { crdts: "114055" });
    await dbFns.upsertCycleStats([{ crdts: "114055", date: cairoDay(-30), cycleKey: "x", loginHours: 8, totalCalls: 1, revenue: 1, cost: 1, profit: 1 }]);
    const hr = appRouter.createCaller(staff("hr")).workforce;
    await hr.update({ traineeCode: "T-KZ", campaignId: qCamp });                        // moved to Quantum: number removed, records set aside
    expect(await under("114055 (1)")).toEqual({ cycle_stats: 1 });
    await expect(hr.update({ traineeCode: "T-KZ", crdts: "114055" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/Only Apello agents have a CRDTS\. Kenzy Moved is on Quantum — leave CRDTS empty\./) });
    expect((await q<{ crdts: string | null }>("SELECT crdts FROM workforce_agents WHERE traineeCode='T-KZ'"))[0]!.crdts).toBeNull();
    // Back on Apello, the client gives her the same number again and nobody had it in between.
    await hr.update({ traineeCode: "T-KZ", campaignId: apello });
    const back = await hr.update({ traineeCode: "T-KZ", crdts: "114055" });
    expect(((back as { warnings?: string[] } | undefined)?.warnings ?? []).join("\n")).toMatch(/Kenzy Moved held CRDTS 114055 before and nobody had it in between, so 1 record of theirs under it is joined back to the number\./);
    expect(await under("114055")).toEqual({ cycle_stats: 1 });
    expect(await under("114055 (1)")).toEqual({});
    expect(await q("SELECT previousStatus FROM crdts_archive WHERE previousStatus <> 'number given'")).toEqual([{ previousStatus: "number returned" }]);
  });

  it("…but if someone else held the number in between, the two stretches stay apart", async () => {
    await person("T-A", "First Person", cairoDay(-200), { crdts: "114066" });
    await dbFns.upsertCycleStats([{ crdts: "114066", date: cairoDay(-100), cycleKey: "x", loginHours: 8, totalCalls: 1, revenue: 1, cost: 1, profit: 1 }]);
    const hr = appRouter.createCaller(staff("hr")).workforce;
    await hr.update({ traineeCode: "T-A", crdts: "114067" });                            // first person loses 114066
    await raw.query("UPDATE crdts_archive SET archivedAt=?", [noon(cairoDay(-60))]);      // …which happened 60 days ago
    await person("T-B", "Second Person", cairoDay(-50));
    await hr.update({ traineeCode: "T-B", crdts: "114066" });
    await raw.query("UPDATE crdts_archive SET archivedAt=? WHERE crdts='114066' AND previousStatus='number given'", [noon(cairoDay(-50))]);
    await dbFns.upsertCycleStats([{ crdts: "114066", date: cairoDay(-20), cycleKey: "x", loginHours: 8, totalCalls: 1, revenue: 1, cost: 1, profit: 1 }]);
    await hr.update({ traineeCode: "T-B", crdts: "114068" });                            // second person loses it too
    await hr.update({ traineeCode: "T-A", crdts: "114066" });                            // …and the first gets it back
    expect((await q<{ crdts: string; date: string }>("SELECT crdts, date FROM cycle_stats WHERE crdts LIKE '114066%' ORDER BY date")).map(r => [r.crdts, r.date]))
      .toEqual([["114066 (1)", cairoDay(-100)], ["114066 (2)", cairoDay(-20)]]);
    expect(await under("114066")).toEqual({});
  });

  describe("staff codes (T-…) are never reused", () => {
    const candidate = (name: string) => ins("INSERT INTO candidates (name, status) VALUES (?, 'hired')", [name]);

    it("a code belongs to one person for ever: not another person, not nobody-in-particular, not a look-alike", async () => {
      const a = await candidate("Person A"), b = await candidate("Person B");
      await dbFns.reserveTraineeCode("T-900", a, "operations");
      await dbFns.reserveTraineeCode("T-900", a, "operations");                         // the same person again is fine
      await expect(dbFns.reserveTraineeCode("T-900", b, "operations")).rejects.toThrow(/already belongs to another person/);
      await expect(dbFns.reserveTraineeCode("T-900", null, "operations")).rejects.toThrow(/already belongs to another person/);
      for (const lookAlike of ["t-900", " T-900", "T-900 ", "T- 900"]) await expect(dbFns.reserveTraineeCode(lookAlike, b, "operations")).rejects.toThrow(/not written the way agent IDs are|already issued|another person/);
      expect(await q("SELECT code, candidateId FROM trainee_code_ledger")).toEqual([{ code: "T-900", candidateId: a }]);
    });

    it("deleting a person retires their code: nobody can be given it again, and the series never goes back to it", async () => {
      const a = await candidate("Person A"), b = await candidate("Person B");
      await dbFns.reserveTraineeCode("T-41", a, "operations");
      await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, agentStatus, isActive) VALUES ('T-41', ?, 'Person A', 'active', 1)", [a]);
      await dbFns.deleteCandidate(a);
      expect(await q("SELECT id FROM workforce_agents WHERE traineeCode='T-41'")).toEqual([]);
      expect((await q<{ releasedAt: number | null }>("SELECT releasedAt FROM trainee_code_ledger WHERE code='T-41'"))[0]!.releasedAt).toBeGreaterThan(0);
      await expect(dbFns.reserveTraineeCode("T-41", b, "operations")).rejects.toThrow(/retired and can never be reused/);
      await expect(dbFns.reserveTraineeCode("T-41", a, "operations")).rejects.toThrow(/retired and can never be reused/);
      const next = await dbFns.allocateTraineeCode(b, "operations");
      expect(next).toBe("T-42");
      for (let i = 0; i < 5; i++) expect(await dbFns.allocateTraineeCode(null, "operations")).not.toBe("T-41");
    });

    it("a code from before the ledger existed that someone still carries cannot be typed for a new person", async () => {
      const old = await candidate("Old Person"), fresh = await candidate("Fresh Person");
      await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, agentStatus, isActive) VALUES ('T-13593', ?, 'Old Person', 'resigned', 0)", [old]);
      await expect(dbFns.reserveTraineeCode("T-13593", fresh, "operations")).rejects.toThrow(/already belongs to another person/);
      await raw.query("INSERT INTO batch_candidates (batchId, candidateId, traineeCode) VALUES (1, ?, 'T-777')", [old]).catch(() => {});
      if ((await q("SELECT id FROM batch_candidates WHERE traineeCode='T-777'")).length) await expect(dbFns.reserveTraineeCode("T-777", fresh, "training")).rejects.toThrow(/already belongs to another person/);
      expect(await q("SELECT code FROM trainee_code_ledger")).toEqual([]);
    });

    it("the owner's check lists a code held by two people, and one person entered twice", async () => {
      const a = await candidate("Kenzy Hosny"), b = await candidate("Kenzy Hosny");
      await raw.query("INSERT INTO workforce_agents (traineeCode, candidateId, fullName, agentStatus, isActive, nationalId) VALUES ('T-35', ?, 'KENZY HOSNY', 'terminated', 0, '29901010200575'), ('T-68', ?, 'Kenzy Hosny', 'active', 1, '29901010200575')", [a, b]);
      await raw.query("INSERT INTO agent_credentials (candidateId, traineeCode, passwordHash) VALUES (?, 'T-68', 'x'), (?, 'T-35', 'x'), (?, 'T-35', 'x')", [b, a, b]).catch(async () => {
        await raw.query("INSERT INTO agent_credentials (candidateId, traineeCode, passwordHash) VALUES (?, 'T-35', 'x')", [b]).catch(() => {});
      });
      const out = await appRouter.createCaller(staff("hr")).crdtsArchive.independenceCheck();
      expect(out.twice).toEqual([{ why: "same national ID", name: "KENZY HOSNY", records: [{ code: "T-35", status: "terminated" }, { code: "T-68", status: "active" }] }]);
      if ((await q("SELECT id FROM agent_credentials WHERE traineeCode='T-35' AND candidateId=?", [b])).length) expect(out.sharedCodes).toEqual([{ code: "T-35", people: 2 }]);
      else expect(out.sharedCodes).toEqual([]);
    });
  });

  it("a number nobody used before, and a person with no number, cause no message and no change", async () => {
    await person("T-FR", "Fresh Person", cairoDay(0));
    const saved = await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-FR", crdts: "114999" });
    expect((saved as { warnings?: string[] } | undefined)?.warnings ?? []).toEqual([]);
    await dbFns.upsertCycleStats([{ crdts: "114999", date: cairoDay(0), cycleKey: cycleKey(cairoDay(0)), loginHours: 8, totalCalls: 80, revenue: 40, cost: 10, profit: 30 }]);
    expect(await under("114999")).toEqual({ cycle_stats: 1 });
    expect(await q("SELECT id FROM crdts_archive WHERE previousStatus <> 'number given'")).toEqual([]);
  });
});
