/**
 * Batch 76 — REAL database tests for what the live "Reused numbers check" showed on 17 Dec 2026: records swept onto a
 * leaver by an old exit, second copies of days under the present holder's number (set aside — owner decision), and
 * the one-read-per-table check.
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

describe.skipIf(!enabled)("Batch 76 integration (real MySQL) — what the live check showed on 17 Dec 2026", () => {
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


  /** A dialer day written straight into the table, as old code left it: under `label`, tied to `agentId` or nobody. */
  const day = (label: string, d: string, agentId: number | null = null, revenue = 1) => raw.query("INSERT INTO cycle_stats (crdts, date, cycleKey, loginHours, totalCalls, revenue, cost, profit, uploadedAt, workforceAgentId) VALUES (?, ?, 'x', '8', 10, ?, '1', '1', 1, ?)", [label, d, String(revenue), agentId]);
  const where = async () => (await q<{ crdts: string; date: string; workforceAgentId: number | null }>("SELECT crdts, date, workforceAgentId FROM cycle_stats ORDER BY date, crdts")).map(r => `${r.date} ${r.crdts} ${r.workforceAgentId ?? "-"}`);

  it("the live case (114041): an exit swept the FIRST holder's days onto the second leaver — they go back to the first; second copies under the present holder are set aside", async () => {
    const adam = await person("T-22", "Adam First", cairoDay(-250), { crdts: "114041" });
    await leftOn("T-22", cairoDay(-110));                         // → "114041 (1)"
    const yas = await person("T-46", "Yassmin Short", cairoDay(-65), { crdts: "114041" });
    // Old data, as found live. Adam's own days are under his label…
    await day("114041 (1)", cairoDay(-200), adam, 50);
    await day("114041 (1)", cairoDay(-150), adam, 60);
    // …a later bulk re-upload wrote them AGAIN under the bare number while Yassmin held it…
    await day("114041", cairoDay(-200), null, 50);
    await day("114041", cairoDay(-150), null, 61);
    await day("114041", cairoDay(-180), null, 70);                // …plus one day Adam's label never had
    await day("114041", cairoDay(-63), null, 5);                  // Yassmin's own day
    // …and when Yassmin left after five days, the exit of that time swept ALL of it onto her and tied it to her.
    await raw.query("UPDATE cycle_stats SET crdts='114041 (2)', workforceAgentId=? WHERE crdts='114041'", [yas]);
    await raw.query("UPDATE workforce_agents SET agentStatus='terminated', isActive=0, crdts='114041 (2)' WHERE id=?", [yas]);
    await raw.query("INSERT INTO agent_separations (agentCode, type, lastWorkingDay) VALUES ('T-46','termination',?)", [cairoDay(-60)]);
    const mia = await person("T-130", "Mariam Now", cairoDay(-4), { crdts: "114041" });
    await day("114041", cairoDay(-2), null, 9);                   // Mariam's own day
    await day("114041", cairoDay(-150), null, 61);                // and one more stray copy of Adam's day under her number

    const seen = (await check()).found.find(f => f.number === "114041")!;
    // Yassmin's label held 3 days that were Adam's: one moves to him, two are copies of days he already has.
    // Mariam's number holds one more copy of an Adam day. Yassmin's own day and Mariam's own day are only tied / left.
    // Batch 77: the copies are COMPARED with the record the owner keeps. The −200 day is identical (50 = 50): a copy.
    // The two −150 copies say 61 where Adam's record says 60: set aside too, but apart, as "differs".
    expect({ moved: seen.moved, aside: seen.aside, differs: seen.differs, clashes: seen.clashes }).toEqual({ moved: 1, aside: 1, differs: 2, clashes: 0 });
    expect(seen.to).toEqual({ "Adam First (T-22)": 1 });
    expect(seen.tables.find(x => x.name === "Daily dialer figures")).toMatchObject({ moved: 1, aside: 1, differs: 2, clashes: 0 });
    const before = await where();
    expect((await check()).found.find(f => f.number === "114041")!.version).toBe(seen.version); // looking twice changes nothing
    expect(await where()).toEqual(before);

    const done = await fixReviewed();
    expect(done.skipped).toEqual([]);
    expect(done.found[0]).toMatchObject({ number: "114041", moved: 1, aside: 1, differs: 2, clashes: 0 });
    expect(await where()).toEqual([
      `${cairoDay(-200)} 114041 (1) ${adam}`,
      `${cairoDay(-200)} 114041 (1) copy -`,
      `${cairoDay(-180)} 114041 (1) ${adam}`,          // the day only Yassmin's label had: back with Adam, tied to Adam
      `${cairoDay(-150)} 114041 (1) ${adam}`,
      `${cairoDay(-150)} 114041 (1) differs -`,
      `${cairoDay(-150)} 114041 (1) differs 2 -`,      // two clashing records for the same day: both kept, each under its own label
      `${cairoDay(-63)} 114041 (2) ${yas}`,
      `${cairoDay(-2)} 114041 ${mia}`,
    ].sort());
    // Nothing deleted, no figure changed.
    expect((await q<{ n: number; s: string }>("SELECT COUNT(*) AS n, SUM(revenue) AS s FROM cycle_stats"))[0]).toMatchObject({ n: 8 });
    expect(Number((await q<{ s: string }>("SELECT SUM(revenue) AS s FROM cycle_stats"))[0]!.s)).toBe(50 + 60 + 50 + 61 + 70 + 5 + 9 + 61);
    // Adam's kept record still has HIS figure, not the copy's.
    expect(Number((await q<{ revenue: string }>("SELECT revenue FROM cycle_stats WHERE crdts='114041 (1)' AND date=?", [cairoDay(-150)]))[0]!.revenue)).toBe(60);
    // The audit record says how many were set aside; a second look finds nothing left for this number.
    expect(JSON.parse((await q<{ detail: string }>("SELECT detail FROM audit_log WHERE action='crdts_independence_fix'"))[0]!.detail)).toMatchObject({ moved: 1, setAside: 1, setAsideDifferentFigures: 2 });
    expect((await check()).found).toEqual([]);
    // Yassmin's history is now only her own five days' worth; Mariam's number carries only Mariam's day.
    expect(await statDays("114041 (2)")).toEqual([cairoDay(-63)]);
    expect(await statDays("114041")).toEqual([cairoDay(-2)]);
  });

  it("a leaver's records dated after their recorded last day STAY with them — they are never put back on the number for the next person", async () => {
    const a = await person("T-A", "Aya Leaver", cairoDay(-200), { crdts: "114900" });
    await day("114900", cairoDay(-12), null);
    await day("114900", cairoDay(-9), null);   // she worked two more days than the last working day HR entered
    await leftOn("T-A", cairoDay(-10));
    expect(await statDays("114900 (1)")).toEqual([cairoDay(-12), cairoDay(-9)]);
    // nobody holds it now: one holder only, so the check does not even look at it
    expect((await check()).found).toEqual([]);
    // the client gives it to a new hire — her late day still stays hers
    const b = await person("T-B", "Bola Next", cairoDay(-3));
    await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-B", crdts: "114900" });
    const found = (await check()).found.find(f => f.number === "114900");
    // the day after her recorded last day is now in the gap before Bola: it is parked as nobody's, not given to Bola
    if (found) await fixReviewed();
    expect(await statDays("114900")).toEqual([]);
    expect((await q<{ workforceAgentId: number }>("SELECT workforceAgentId FROM cycle_stats WHERE workforceAgentId=?", [b]))).toEqual([]);
    expect(await statDays("114900 (1)")).toContain(cairoDay(-12));
    void a;
  });

  it("commission is never set aside as a 'copy': two commissions for one cycle may be two amounts — they are left and reported", async () => {
    await person("T-A", "Aya First", cairoDay(-300), { crdts: "123456" });
    await leftOn("T-A", cairoDay(-90));
    await person("T-C", "Cherine Third", cairoDay(-30), { crdts: "123456" });
    const pay = monthBefore(cairoDay(0), 1), earned = monthBefore(cairoDay(0), 6);
    await raw.query("INSERT INTO commissions (crdts, paymentCycle, performanceMonth, commissionEgp, uploadedAt) VALUES ('123456', ?, ?, '500', 1), ('123456 (1)', ?, ?, '111', 1)", [pay, earned, pay, earned]);
    const seen = (await check()).found[0]!;
    expect(seen).toMatchObject({ clashes: 1, aside: 0 });
    await fixReviewed();
    expect((await q<{ crdts: string }>("SELECT crdts FROM commissions ORDER BY id")).map(r => r.crdts)).toEqual(["123456", "123456 (1)"]);
  });

  it("the check reads each table once for all numbers and gives the same answer as checking a number alone; a table that cannot be read still marks numbers FAILED", async () => {
    for (const n of ["125001", "125002", "125003", "125004", "125005"]) {
      await person(`T-A${n}`, `Old ${n}`, cairoDay(-300), { crdts: n });
      await leftOn(`T-A${n}`, cairoDay(-90));
      await person(`T-B${n}`, `New ${n}`, cairoDay(-30), { crdts: n });
      await day(n, cairoDay(-100), null);
      await day(n, cairoDay(-5), null);
    }
    await person("T-SOLO", "Solo One", cairoDay(-300), { crdts: "125999" });
    await day("125999", cairoDay(-100), null);
    const all = (await check());
    expect(all.found.map(f => [f.number, f.moved, f.tied])).toEqual(["125001", "125002", "125003", "125004", "125005"].map(n => [n, 1, 1]));
    const { refileNumber } = await import("../crdtsOwnership");
    const db = (await dbFns.getDb())!;
    for (const f of all.found) expect((await refileNumber(db as never, f.number, { dryRun: true })).version).toBe(f.version);
    await raw.query("RENAME TABLE quality_log TO quality_log_hidden");
    try {
      const broken = await check();
      expect(broken.found).toHaveLength(5);
      expect(broken.found.every(f => /could not be read/.test(f.failed ?? ""))).toBe(true);
    } finally { await raw.query("RENAME TABLE quality_log_hidden TO quality_log"); }
    const done = await fixReviewed();
    expect(done.found).toHaveLength(5);
    expect(await statDays("125999")).toEqual([cairoDay(-100)]); // a number one person ever held is never touched
  });
});
