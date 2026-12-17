/**
 * Batch 73 — owner rule of 16 Dec 2026: the client reuses dialer numbers; the people are independent.
 * The rule itself (who a record under a number belongs to, by date) is pure and is tested here with fixed dates.
 * What it does to real tables is tested against a real database in server/integration/batch73.int.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bareNumber, ownerForPeriod, periodDays, unownedLabel, type NumberHolder } from "./crdtsOwnership";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const holder = (agentId: number, name: string, label: string, startDay: string | null, endDay: string | null): NumberHolder =>
  ({ agentId, traineeCode: `T-${agentId}`, fullName: name, label, startDay, endDay, current: endDay === null });
// The live case that raised this: 114041 was Adam's, then Yassmin's, and is now Mariam's.
const ADAM = holder(22, "Adam", "114041 (1)", "2026-03-01", "2026-07-15");
const YASSMIN = holder(46820, "Yassmin", "114041 (2)", "2026-08-01", "2026-12-05");
const MARIAM = holder(130, "Mariam", "114041", "2026-12-13", null);
const ALL = [MARIAM, ADAM, YASSMIN]; // deliberately out of order
const day = (d: string) => ownerForPeriod("114041", ALL, periodDays(d));

describe("who a record under a reused number belongs to", () => {
  it("a day belongs to whoever held the number that day — never to 'whoever holds it now'", () => {
    expect(day("2026-05-10")).toMatchObject({ crdts: "114041 (1)", workforceAgentId: 22, why: "previous" });
    expect(day("2026-11-30")).toMatchObject({ crdts: "114041 (2)", workforceAgentId: 46820, why: "previous" });
    expect(day("2026-12-05")).toMatchObject({ crdts: "114041 (2)", workforceAgentId: 46820 }); // her last day is hers
    expect(day("2026-12-13")).toMatchObject({ crdts: "114041", workforceAgentId: 130, why: "current" }); // the new hire's first day is theirs
    expect(day("2026-12-20")).toMatchObject({ crdts: "114041", workforceAgentId: 130, why: "current" });
  });

  it("a day between two holders belongs to NOBODY — it is not handed to the next person", () => {
    expect(day("2026-12-09")).toMatchObject({ crdts: "114041 (0)", workforceAgentId: null, why: "nobody" });
    expect(day("2026-07-20")).toMatchObject({ crdts: "114041 (0)", workforceAgentId: null, why: "nobody" });
    expect(unownedLabel("114041")).toBe("114041 (0)");
  });

  it("before the first holder's recorded start there is nobody earlier: it is the first holder's, never the present one's", () => {
    expect(day("2025-01-01")).toMatchObject({ crdts: "114041 (1)", workforceAgentId: 22, why: "previous" });
    expect(day("2026-02-27")).toMatchObject({ crdts: "114041 (1)", workforceAgentId: 22 });
    // a number freed from the only person who ever held it: their records are theirs, before and during
    const moved = holder(5, "Omar", "114500 (1)", "2026-09-01", "2026-12-16");
    expect(ownerForPeriod("114500", [moved], periodDays("2026-08-20"))).toMatchObject({ crdts: "114500 (1)", workforceAgentId: 5 });
    expect(ownerForPeriod("114500", [moved], periodDays("2026-12-16"))).toMatchObject({ crdts: "114500 (1)", workforceAgentId: 5 });
    expect(ownerForPeriod("114500", [moved], periodDays("2026-12-17"))).toMatchObject({ crdts: "114500", workforceAgentId: null, why: "awaiting-holder" });
  });

  it("commission is paid months after it was earned: the month it was EARNED decides whose it is", () => {
    // Pay cycle 2026-11 = 26 Oct → 25 Nov: Yassmin held the number for all of it.
    expect(ownerForPeriod("114041", ALL, periodDays("2026-11"))).toMatchObject({ crdts: "114041 (2)", workforceAgentId: 46820, why: "previous" });
    expect(ownerForPeriod("114041", ALL, periodDays("2026-05"))).toMatchObject({ crdts: "114041 (1)", workforceAgentId: 22 });
    // 2027-01 = 26 Dec → 25 Jan: all Mariam's.
    expect(ownerForPeriod("114041", ALL, periodDays("2027-01"))).toMatchObject({ crdts: "114041", workforceAgentId: 130, why: "current" });
  });

  it("a period in which the number changed hands is owned by nobody and flagged — one figure cannot be split", () => {
    // 2026-12 = 26 Nov → 25 Dec: Yassmin until 5 Dec, Mariam from 13 Dec.
    const own = ownerForPeriod("114041", ALL, periodDays("2026-12"));
    // Batch 74: it is filed for NOBODY — never under the present holder's number, where their screens would show it.
    expect(own).toMatchObject({ crdts: "114041 (0)", workforceAgentId: null, why: "two-people" });
    expect([own.holder?.fullName, own.other?.fullName]).toEqual(["Mariam", "Yassmin"]);
    // 2026-08 = 26 Jul → 25 Aug: Adam had left on 15 Jul, so it is all Yassmin's even though she started on 1 Aug.
    expect(ownerForPeriod("114041", ALL, periodDays("2026-08"))).toMatchObject({ crdts: "114041 (2)", workforceAgentId: 46820, why: "previous" });
  });

  it("the number has been freed but not yet given to anyone: new records wait under the bare number, owned by nobody", () => {
    const freed = [ADAM, YASSMIN];
    expect(ownerForPeriod("114041", freed, periodDays("2026-12-10"))).toMatchObject({ crdts: "114041", workforceAgentId: null, why: "awaiting-holder" });
    expect(ownerForPeriod("114041", freed, periodDays("2026-12-01"))).toMatchObject({ crdts: "114041 (2)", workforceAgentId: 46820 });
    // …and once the new hire is entered with their first day, that day's record is theirs and the gap stays nobody's.
    expect(day("2026-12-13").workforceAgentId).toBe(130);
    expect(day("2026-12-10").why).toBe("nobody");
  });

  it("a record with no usable date on a REUSED number is nobody's — it is not given to the present holder (Batch 74)", () => {
    expect(ownerForPeriod("114041", ALL, periodDays(null))).toMatchObject({ crdts: "114041 (0)", workforceAgentId: null, why: "no-period" });
    expect(ownerForPeriod("114041", [ADAM, YASSMIN], periodDays("October"))).toMatchObject({ crdts: "114041 (0)", workforceAgentId: null, why: "no-period" });
    expect(ownerForPeriod("114041", [], periodDays(null))).toMatchObject({ crdts: "114041", workforceAgentId: null });
    // a number one person ever held: an undated record is still theirs
    expect(ownerForPeriod("114041", [MARIAM], periodDays(null))).toMatchObject({ crdts: "114041", workforceAgentId: 130 });
  });

  it("someone with no join date on file is treated as having held the number from the start", () => {
    const noStart = holder(7, "NoDate", "114500", null, null);
    expect(ownerForPeriod("114500", [noStart], periodDays("2020-01-01"))).toMatchObject({ crdts: "114500", workforceAgentId: 7, why: "current" });
  });

  it("a number only one person has ever held is left alone: everything under it is theirs, even from before their join date", () => {
    const only = holder(9, "Only", "114900", "2026-12-13", null);
    for (const d of ["2026-12-01", "2026-12-13", "2027-01-05"]) expect(ownerForPeriod("114900", [only], periodDays(d))).toMatchObject({ crdts: "114900", workforceAgentId: 9, why: "current" });
    expect(ownerForPeriod("114900", [only], periodDays("2026-11"))).toMatchObject({ crdts: "114900", workforceAgentId: 9 });
    expect(read("./crdtsOwnership.ts")).toMatch(/if \(holders\.length < 2 && !\(opts\.evenIfOneHolder && holders\.length === 1\)\) return report;/);
  });

  it("periods and labels are read exactly", () => {
    expect(periodDays("2026-12-13")).toEqual({ first: "2026-12-13", last: "2026-12-13" });
    expect(periodDays("2026-12")).toEqual({ first: "2026-11-26", last: "2026-12-25" });
    expect(periodDays("2026-01")).toEqual({ first: "2025-12-26", last: "2026-01-25" });
    for (const bad of ["", null, undefined, "2026-13", "2026-00", "Dec 2026", "2026-02-31x"]) expect(periodDays(bad as never)).toBeNull();
    expect(bareNumber("114041 (2)")).toBe("114041");
    expect(bareNumber(" 114041 ")).toBe("114041");
    expect(bareNumber("114041 (0)")).toBe("114041");
  });
});

describe("the rule is applied everywhere a number is written", () => {
  const db = read("./db.ts");
  const routers = read("./routers.ts");

  it("every upload writer files its rows by owner before writing", () => {
    for (const fn of ["bulkInsertViolations", "bulkUpsertPerformance", "bulkInsertAdherence", "bulkInsertQuality", "upsertCycleStats", "upsertCycleDeductions", "upsertCycleOT", "bulkUpsertClientLogouts", "bulkUpsertAgentQualityFlags", "upsertCommissionLeaderboard"]) {
      const at = db.indexOf(`export async function ${fn}(`);
      expect(at, fn).toBeGreaterThan(0);
      const body = db.slice(at, at + 1600);
      expect(body, fn).toMatch(/rows = await fileRowsByOwner\(rows, r => /);
      const filed = body.indexOf("rows = await fileRowsByOwner(");
      const firstWrite = Math.min(...["db.insert(", "db.update(", "db.delete(", "db.select("].map(w => { const i = body.indexOf(w); return i < 0 ? Infinity : i; }));
      expect(filed, `${fn}: filed before the first query`).toBeLessThan(firstWrite);
    }
    expect(routers).toMatch(/const period = earned \?\? input\.paymentCycle;/); // Batch 75: and a reused number with no earning month is held
    expect(routers).toMatch(/fileRowsByOwner\(\[\{ crdts: sIn\.crdts \}\], \(\) => sIn\.sessionDate\)/);
  });

  it("every save of a person's number goes through one place, which cannot be skipped", () => {
    expect(db).toMatch(/if \(data\.crdts === undefined\) return saveWorkforceAgent\(traineeCode, data\);/);
    expect(db).toMatch(/await ownership\.setAsideLeaversHolding\(db0, data\.crdts, who\.id\);\n  await saveWorkforceAgent\(traineeCode, data\);/);
    expect(db).toMatch(/const changes = await ownership\.numberChanged\(db0, who, who\.crdts, data\.crdts, numbers\?\.by \?\? null\);/);
    // no route writes the field around it
    expect(routers).not.toMatch(/update\(workforceAgents\)\.set\(\{[^}]*\bcrdts:/);
    expect(db.match(/update\(workforceAgents\)\.set\(\{ crdts: /g)).toHaveLength(1); // the exit's own set-aside
  });

  it("the three tables that were never set aside when someone left are now in the list", () => {
    const list = db.slice(db.indexOf("const CRDTS_DATA_TABLES = ["), db.indexOf("const crdtsColumnOf"));
    for (const t of ["agentQualityFlags", "coachingCases", "academyAssignments", "commissions", "commissionLeaderboard", "cycleStats", "clientLogouts"]) expect(list).toContain(`"${t}"`);
    expect(db).toMatch(/const crdtsColumnOf = \(tbl: any\) => tbl\?\.crdts \?\? tbl\?\.agentCrdts;/);
  });

  it("the alarming, wrong sentence is gone and the screens say what was actually done", () => {
    expect(routers).not.toMatch(/crdtsHistoryWarning\(/);
    expect(routers).not.toMatch(/The number is free to give to another agent/);
    const own = read("./crdtsOwnership.ts");
    expect(own).toMatch(/Their salary, commission and dialer records stay theirs — nothing is carried over to/);
    expect(own).toMatch(/Whoever is given \$\{num\} next starts with nothing from/);
    expect(read("./routers.ts")).toMatch(/the Hub cannot split it, so nothing was saved and no employee sees it/);
    expect(own).not.toMatch(/follow the number/);
    const ui = read("../client/src/components/ReusedNumbersCheck.tsx");
    expect(ui).toMatch(/Opening this changes nothing/);
    expect(ui).toMatch(/This is not the same as "nothing found"/);
    expect(read("../client/src/pages/Operations.tsx")).toMatch(/<ReusedNumbersCheck \/>/);
  });

  it("money is never moved to another label by the re-check — it is tied to its owner by id only", () => {
    const own = read("./crdtsOwnership.ts");
    expect(own).toMatch(/name: "Salary rows", table: payrollRecords,[^\n]*financial: true/);
    expect(own).toMatch(/name: "Pay adjustments", table: payrollAdjustments,[^\n]*financial: true/);
    expect(own).toMatch(/if \(spec\.financial\) \{\n[^\n]*\n        label = num;/); // Batch 76: same rule, written out
    expect(own).not.toMatch(/\.delete\(/);
  });
});

describe("staff codes (T-…) are never reused — the rules, pinned", () => {
  const db = read("./db.ts");
  const reserve = db.slice(db.indexOf("export async function reserveTraineeCode"), db.indexOf("/** Retire a code forever"));

  it("a code is refused when it is a look-alike, when anyone else carries it anywhere, when it was retired, or when it belongs to a person and the request names nobody", () => {
    expect(reserve).toMatch(/if \(code !== code\.trim\(\) \|\| code !== code\.toUpperCase\(\) \|\| \/\\s\/\.test\(code\)\)/);
    expect(reserve).toMatch(/WHERE UPPER\(TRIM\(code\)\) = \$\{code\} AND code <> \$\{code\}/);
    for (const table of ["workforceAgents", "agentCredentials", "batchCandidates"]) expect(reserve).toContain(`.from(${table}).where(eq(${table}.traineeCode, code))`);
    expect(reserve).toMatch(/if \(row\.releasedAt\) throw/);
    expect(reserve).toMatch(/if \(row\.candidateId != null && row\.candidateId !== candidateId\) \{/);
    expect(reserve).not.toMatch(/row\.candidateId != null && candidateId != null && row\.candidateId !== candidateId/); // the old rule let a request with no person through
  });

  it("every delete of a person retires their code in the ledger", () => {
    const del = db.slice(db.indexOf("export async function deleteCandidate"), db.indexOf("/** True when a workforce agent has money history"));
    expect(del).toMatch(/retired\.push\(code\);/);
    expect(del).toMatch(/for \(const code of Array\.from\(new Set\(retired\)\)\) \{\s+try \{ await releaseTraineeCode\(code\); \}/);
    const hard = db.slice(db.indexOf("export async function adminDeleteAgent"), db.indexOf("export async function getPendingDeletionAgents"));
    expect(hard).toMatch(/await releaseTraineeCode\(agentCode\);/);
    expect(db).toMatch(/Never deletes the ledger row/);
    expect(db).not.toMatch(/delete\(traineeCodeLedger\)/);
  });

  it("the series only ever goes up, and skips anything in use", () => {
    const next = db.slice(db.indexOf("async function nextTraineeCode"), db.indexOf("/** Codes present in ANY table"));
    expect(next).toMatch(/SELECT MAX\(CAST\(SUBSTRING\(code, 3\) AS UNSIGNED\)\) AS maxNum/);
    expect(next).toMatch(/if \(!\(await traineeCodeInUse\(code\)\)\) return code;/);
  });

  it("the owner's check shows codes shared by two people and one person entered twice", () => {
    const routers = read("./routers.ts");
    expect(routers).toMatch(/return \{ checked: numbers\.length, found, sharedCodes, twice \};/);
    const ui = read("../client/src/components/ReusedNumbersCheck.tsx");
    expect(ui).toMatch(/No staff code is used by more than one person/);
    expect(ui).toMatch(/use <b>Rehire<\/b> on Former Agents instead of adding them again/);
  });
});
