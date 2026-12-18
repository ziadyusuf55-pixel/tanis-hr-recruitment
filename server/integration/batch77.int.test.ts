/**
 * Batch 77 — REAL database tests for the fixes to the audit of Batches 75–76 (c1f2a91): a commission is never taken
 * from the person it is tied to or re-dated by its payment month; the upload reads "March 2026"; duplicate rows and
 * the ledger read-back; the durable exception record; a stale plan refused at write time; set-aside records compared.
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

describe.skipIf(!enabled)("Batch 77 integration (real MySQL) — audit of Batches 75–76", () => {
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



  const NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  /** "2026-05" → "May 2026": how the Commission page writes a performance month. */
  const asLabel = (key: string) => `${NAMES[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
  const comm = (label: string, agentId: number | null, pay: string, month: string | null, egp: number, status = "pending") =>
    ins("INSERT INTO commissions (crdts, workforceAgentId, paymentCycle, performanceMonth, commissionEgp, paymentStatus, uploadedAt) VALUES (?, ?, ?, ?, ?, ?, 1)", [label, agentId, pay, month, String(egp), status]);
  const commissionsNow = async () => (await q<{ id: number; crdts: string; workforceAgentId: number | null; commissionEgp: string }>("SELECT id, crdts, workforceAgentId, commissionEgp FROM commissions ORDER BY id")).map(r => `${r.id}:${r.crdts}:${r.workforceAgentId ?? "-"}:${Number(r.commissionEgp)}`);
  const day = (label: string, d: string, agentId: number | null = null, revenue = 1) => raw.query("INSERT INTO cycle_stats (crdts, date, cycleKey, loginHours, totalCalls, revenue, cost, profit, uploadedAt, workforceAgentId) VALUES (?, ?, 'x', '8', 10, ?, '1', '1', 1, ?)", [label, d, String(revenue), agentId]);
  // A past cycle, as in the Batch 75 tests: A's months are before it, B's after.
  const A_MONTH = cycleBefore(4), B_MONTH = monthBefore(cairoDay(0), 0), PAID_IN = monthBefore(cairoDay(0), -1);
  const twoHolders = async () => {
    const a = await person("T-A", "Aya First", addDays(cycleFirst, -300), { crdts: "123456" });
    await leftOn("T-A", addDays(cycleFirst, -40));
    const b = await person("T-B", "Bassem Second", addDays(cycleFirst, -30), { crdts: "123456" });
    return { a, b };
  };

  it("finding 1 — a payout already assigned to the previous holder stays hers whatever its month looks like: key, label or blank; paid or not", async () => {
    const { a, b } = await twoHolders();
    // Three payouts tied to Aya under her label, earned in her time, paid after Bassem got the number.
    await comm("123456 (1)", a, monthBefore(cairoDay(0), -1), A_MONTH, 500, "paid");           // 2026-05 style
    await comm("123456 (1)", a, monthBefore(cairoDay(0), -2), asLabel(A_MONTH), 600);          // "May 2026" style — what the page stores
    await comm("123456 (1)", a, monthBefore(cairoDay(0), -3), null, 700, "paid");              // no month at all
    // The same three shapes, tied to Aya but still under the bare number.
    await comm("123456", a, monthBefore(cairoDay(0), -4), asLabel(A_MONTH), 800);
    await comm("123456", a, monthBefore(cairoDay(0), -5), null, 900);
    await comm("123456", a, monthBefore(cairoDay(0), -6), "sometime in spring", 950, "paid");
    const before = await commissionsNow();
    const seen = (await check()).found.find(f => f.number === "123456");
    // Batch 76 planned: "123456 (1)" rows with a label or blank month → Bassem, label 123456.
    expect(seen?.to ?? {}).toEqual({ "Aya First (T-A)": 3 });                                   // only: file her bare-number rows under HER label
    await fixReviewed();
    const after = await commissionsNow();
    expect(after.slice(0, 3)).toEqual(before.slice(0, 3));                                      // not touched at all
    expect(after.slice(3)).toEqual(before.slice(3).map(x => x.replace(":123456:", ":123456 (1):")));
    expect(after.every(x => x.includes(`:${a}:`))).toBe(true);                                  // every one still Aya's
    expect(await q("SELECT id FROM commissions WHERE workforceAgentId=?", [b])).toEqual([]);
    // Bassem's portal shows none of it.
    const cid = (await q<{ candidateId: number }>("SELECT candidateId FROM workforce_agents WHERE id=?", [b]))[0]!.candidateId;
    expect(await appRouter.createCaller(asAgent(cid, "T-B")).commission.getMyUpcomingCommission()).toEqual([]);
    expect((await check()).found).toEqual([]);
  });

  it("finding 1 — untied commissions: a readable earning month decides; an unreadable one changes nothing and is counted for Finance; a disagreement is not settled by the repair", async () => {
    const { a, b } = await twoHolders();
    const earnedByAya = await comm("123456", null, monthBefore(cairoDay(0), -1), asLabel(A_MONTH), 500);   // "May 2026": Aya's
    const noMonth = await comm("123456", null, monthBefore(cairoDay(0), -2), null, 600);                    // paid now, earned when?
    const junk = await comm("123456", null, monthBefore(cairoDay(0), -3), "Q2", 650);
    const earnedByBassem = await comm("123456", null, monthBefore(cairoDay(0), -4), B_MONTH, 700);          // Bassem's own
    const disputed = await comm("123456 (1)", a, monthBefore(cairoDay(0), -5), B_MONTH, 800);               // tied to Aya, month says Bassem
    const seen = (await check()).found.find(f => f.number === "123456")!;
    expect(seen.review).toBe(3);                                                                            // noMonth, junk, disputed
    expect(seen.tables.find(x => x.name === "Commission")).toMatchObject({ moved: 1, tied: 1, review: 3 });
    const done = await fixReviewed();
    expect(done.found[0]).toMatchObject({ moved: 1, tied: 1, review: 3 });
    const now = Object.fromEntries((await q<{ id: number; crdts: string; workforceAgentId: number | null }>("SELECT id, crdts, workforceAgentId FROM commissions")).map(r => [r.id, `${r.crdts}|${r.workforceAgentId ?? "-"}`]));
    expect(now[earnedByAya]).toBe(`123456 (1)|${a}`);
    expect(now[earnedByBassem]).toBe(`123456|${b}`);
    expect(now[noMonth]).toBe("123456|-");            // nothing inferred from the payment month
    expect(now[junk]).toBe("123456|-");
    expect(now[disputed]).toBe(`123456 (1)|${a}`);    // the existing owner is preserved
    // The untied, undated ones are shown to nobody; Bassem sees only his own.
    const cid = (await q<{ candidateId: number }>("SELECT candidateId FROM workforce_agents WHERE id=?", [b]))[0]!.candidateId;
    expect((await appRouter.createCaller(asAgent(cid, "T-B")).commission.getMyUpcomingCommission()).map(r => Number(r.commissionEgp))).toEqual([700]);
    // They stay listed for Finance on every later check, with nothing to apply.
    const again = (await check()).found.find(f => f.number === "123456")!;
    expect(again).toMatchObject({ moved: 0, tied: 0, review: 3 });
  });

  it("findings 1 / 5 — the upload reads the month the page really sends ('March 2026'): Batch 75 held every such row on a reused number", async () => {
    const { a, b } = await twoHolders();
    const fin = appRouter.createCaller(staff("finance")).commission;
    const up = await fin.upload({ paymentCycle: PAID_IN, rows: [
      { crdts: "123456", commissionEgp: 400, performanceMonth: asLabel(A_MONTH), row: 2 },
    ] });
    expect(up.summary).toMatchObject({ saved: 1, held: 0, balanced: true });
    expect(await q("SELECT crdts, workforceAgentId FROM commissions")).toEqual([{ crdts: "123456 (1)", workforceAgentId: a }]);
    const mine = await fin.upload({ paymentCycle: monthBefore(cairoDay(0), -2), rows: [{ crdts: "123456", commissionEgp: 300, performanceMonth: `Commission (${asLabel(B_MONTH)} performance)`, row: 2 }] });
    expect(mine.summary).toMatchObject({ saved: 1, held: 0 });
    expect((await q<{ workforceAgentId: number }>("SELECT workforceAgentId FROM commissions WHERE commissionEgp LIKE '300%'"))[0]!.workforceAgentId).toBe(b);
    // Still held: a month the Hub cannot read, on a reused number.
    const held = await fin.upload({ paymentCycle: monthBefore(cairoDay(0), -3), rows: [{ crdts: "123456", commissionEgp: 50, performanceMonth: "spring", row: 2 }] });
    expect(held.summary).toMatchObject({ saved: 0, held: 1 });
  });

  it("finding 2 — two rows for one commission: 500 and 700 are NOT reported as 1,200 saved; the same row twice is saved once; saved is what the ledger holds", async () => {
    await person("T-S", "Salma Single", cairoDay(-300), { crdts: "777001" });
    await person("T-R", "Rami Single", cairoDay(-300), { crdts: "777002" });
    await person("T-Q", "Qamar Single", cairoDay(-300), { crdts: "777003" });
    const fin = appRouter.createCaller(staff("finance")).commission;
    const up = await fin.upload({ paymentCycle: PAID_IN, leftOutByPage: { rows: 2, egp: 0 }, rows: [
      { crdts: "777001", commissionEgp: 500, row: 2 },
      { crdts: "777001", commissionEgp: 700, row: 3 },   // the same commission, a different amount
      { crdts: "777002", commissionEgp: 250, row: 4 },
      { crdts: "777002", commissionEgp: 250, row: 5 },   // the same row twice
      { crdts: "777003", commissionEgp: 90, row: 6 },
    ] });
    expect(up.summary).toMatchObject({
      rows: 7, fileEgp: 1790, saved: 2, savedEgp: 340, savedNew: 2, savedReplaced: 0, savedUnchanged: 0,
      repeated: 1, repeatedEgp: 250, held: 2, heldEgp: 1200, rejected: 0, ignored: 2, ledgerRows: 2, ledgerEgp: 340, balanced: true,
    });
    expect(up.count).toBe(2);
    expect(up.warnings.find(w => w.type === "duplicate_rows")!.message).toMatch(/^NOT SAVED — Finance must check: 2 rows of this file are for the same commission \(CRDTS 777001, .*rows 2, 3 with different amounts or months: EGP 500, 700\..*none of them was saved/);
    expect(up.warnings.find(w => w.type === "repeated_row")!.message).toMatch(/^Row 5: CRDTS 777002 appears more than once.*saved ONCE/);
    expect((await q<{ crdts: string; commissionEgp: string }>("SELECT crdts, commissionEgp FROM commissions ORDER BY crdts")).map(r => [r.crdts, Number(r.commissionEgp)])).toEqual([["777002", 250], ["777003", 90]]);
    // The rows not saved are in the response AND in the audit log, with their workbook rows and amounts.
    expect(up.exceptions).toEqual([
      { row: 2, crdts: "777001", alias: null, egp: 500, month: null, status: "held", reason: "duplicate_rows" },
      { row: 3, crdts: "777001", alias: null, egp: 700, month: null, status: "held", reason: "duplicate_rows" },
    ]);
    expect(up.exceptionsRecorded).toBe(true);
    const log = await q<{ detail: string }>("SELECT detail FROM audit_log WHERE action='commission_upload_exceptions'");
    expect(log).toHaveLength(1);
    expect(JSON.parse(log[0]!.detail)).toMatchObject({ paymentCycle: PAID_IN, held: 2, heldEgp: 1200, rows: [{ row: 2, crdts: "777001", egp: 500 }, { row: 3, crdts: "777001", egp: 700 }] });

    // The identical file again: nothing new, nothing doubled.
    const retry = await fin.upload({ paymentCycle: PAID_IN, rows: [{ crdts: "777002", commissionEgp: 250, row: 2 }, { crdts: "777003", commissionEgp: 90, row: 3 }] });
    expect(retry.summary).toMatchObject({ saved: 2, savedNew: 0, savedReplaced: 0, savedUnchanged: 2, ledgerRows: 2, ledgerEgp: 340, balanced: true });
    expect(await q("SELECT id FROM commissions")).toHaveLength(2);
    // A corrected amount: reported as a replacement, with what it was.
    const fix = await fin.upload({ paymentCycle: PAID_IN, rows: [{ crdts: "777003", commissionEgp: 120, row: 2 }] });
    expect(fix.summary).toMatchObject({ saved: 1, savedReplaced: 1, savedReplacedEgp: 120, replacedWasEgp: 90, ledgerEgp: 120, balanced: true });
    // A clean upload records no exception entry.
    expect(await q("SELECT id FROM audit_log WHERE action='commission_upload_exceptions'")).toHaveLength(1);
    expect(fix.exceptions).toEqual([]);
  });

  it("finding 4 — a plan made from rows that have since changed owner or date is refused at the moment of writing; nothing is written", async () => {
    const { a, b } = await twoHolders();
    await day("123456", addDays(cycleFirst, -100), null, 5);     // Aya's day under the bare number
    await day("123456", addDays(cycleFirst, -101), null, 6);
    const { refileNumber, loadSnapshot, preloadRows } = await import("../crdtsOwnership");
    const db = (await dbFns.getDb())!;
    const where = async () => JSON.stringify(await q("SELECT id, crdts, workforceAgentId, date FROM cycle_stats ORDER BY id"));
    const start = await where();

    // (a) Someone else ties one of the rows to Bassem AFTER the plan's rows were read — the label does not change.
    let snapshot = await loadSnapshot(db as never);
    let rows = await preloadRows(db as never, snapshot, ["123456"]);
    let reviewed = await refileNumber(db as never, "123456", { dryRun: true, snapshot, rows });
    expect(reviewed.moved).toBe(2);
    await raw.query("UPDATE cycle_stats SET workforceAgentId=? WHERE date=?", [b, addDays(cycleFirst, -100)]);
    let out = await refileNumber(db as never, "123456", { snapshot, rows, expect: reviewed.version });
    expect(out).toMatchObject({ changed: true, failed: "its records changed since you looked — check again", moved: 0 });
    expect(await q("SELECT id FROM cycle_stats WHERE crdts <> '123456'")).toEqual([]);
    await raw.query("UPDATE cycle_stats SET workforceAgentId=NULL");
    expect(await where()).toBe(start);

    // (b) Only a row's date changes after the rows were read.
    rows = await preloadRows(db as never, snapshot, ["123456"]);
    reviewed = await refileNumber(db as never, "123456", { dryRun: true, snapshot, rows });
    await raw.query("UPDATE cycle_stats SET date=? WHERE date=?", [addDays(cycleFirst, -102), addDays(cycleFirst, -101)]);
    out = await refileNumber(db as never, "123456", { snapshot, rows, expect: reviewed.version });
    expect(out.changed).toBe(true);
    expect(await q("SELECT id FROM cycle_stats WHERE crdts <> '123456'")).toEqual([]);

    // (c) The rows are as reviewed, but HR corrects Aya's last working day after the hand-over history was read.
    snapshot = await loadSnapshot(db as never);
    rows = await preloadRows(db as never, snapshot, ["123456"]);
    reviewed = await refileNumber(db as never, "123456", { dryRun: true, snapshot, rows });
    await raw.query("UPDATE agent_separations SET lastWorkingDay=? WHERE agentCode='T-A'", [addDays(cycleFirst, -150)]);
    out = await refileNumber(db as never, "123456", { snapshot, rows, expect: reviewed.version });
    expect(out.changed).toBe(true);
    expect(await q("SELECT id FROM cycle_stats WHERE crdts <> '123456'")).toEqual([]);
    expect(await q("SELECT id FROM audit_log WHERE action='crdts_independence_fix'")).toEqual([]);

    // A fresh look, applied at once, goes through.
    const done = await fixReviewed();
    expect(done.skipped).toEqual([]);
    void a;
  });

  it("finding 6 — what is already set aside is compared with what its owner keeps: identical, different (with the fields), or alone", async () => {
    const { a } = await twoHolders();
    const d1 = addDays(cycleFirst, -100), d2 = addDays(cycleFirst, -101), d3 = addDays(cycleFirst, -102);
    await day("123456 (1)", d1, a, 50);
    await day("123456 (1)", d2, a, 60);
    // As Batch 76 left them on the live site: everything that clashed was labelled "copy", compared or not.
    await day("123456 (1) copy", d1, null, 50);     // a true copy
    await day("123456 (1) copy", d2, null, 61);     // NOT the same figure
    await day("123456 (1) copy", d3, null, 70);     // its owner has no record for that day any more
    const hr = appRouter.createCaller(staff("hr")).crdtsArchive;
    const review = await hr.setAsideReview();
    expect(review).toMatchObject({ identical: 1, different: 1, alone: 1, truncated: false });
    expect(review.tables).toEqual([{ name: "Daily dialer figures", identical: 1, different: 1, alone: 1 }]);
    expect(review.differences).toEqual([{ table: "Daily dialer figures", label: "123456 (1) copy", owner: "123456 (1)", period: d2, fields: [{ field: "revenue", kept: "60.00", setAside: "61.00" }] }]);
    await expect(appRouter.createCaller(staff("team_lead")).crdtsArchive.setAsideReview()).rejects.toMatchObject({ code: "FORBIDDEN" });
    // It changed nothing.
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM cycle_stats"))[0]!.n).toBe(5);
    // And a NEW clash with different figures is no longer called a copy.
    await day("123456", d2, null, 62);
    const seen = (await check()).found.find(f => f.number === "123456")!;
    expect(seen).toMatchObject({ aside: 0, differs: 1 });
    await fixReviewed();
    expect((await q<{ crdts: string }>("SELECT crdts FROM cycle_stats WHERE revenue LIKE '62%'"))[0]!.crdts).toBe("123456 (1) differs");
    expect((await hr.setAsideReview()).different).toBe(2);
  });
});
