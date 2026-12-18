/**
 * Batch 77 — fixes for the audit of Batches 75–76 (c1f2a91, 18 Dec 2026): a commission is never re-dated by its
 * payment month or taken from the person it is tied to; one reader of the earning month for upload and repair;
 * duplicate rows and a ledger read-back in the reconciliation; a durable list of rows not saved; the reviewed plan
 * re-verified under lock; clashing records compared before they are set aside.
 * Behaviour on real tables is in server/integration/batch77.int.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { differingFields, differsLabel, earningMonthKey, isCopyLabel, isDiffersLabel, NUMBER_TABLES, ownerOfSetAside, bareNumber, planVersion } from "./crdtsOwnership";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("finding 1 / 5 — one reader of the earning month", () => {
  it("reads what the Commission page really stores, and the usual ways of writing a month", () => {
    for (const [text, key] of [
      ["2026-05", "2026-05"], ["2026-5", "2026-05"], ["2026/05", "2026-05"], ["05/2026", "2026-05"], ["5-2026", "2026-05"],
      ["May 2026", "2026-05"], ["may 2026", "2026-05"], ["MAY 2026", "2026-05"], ["March 2026", "2026-03"], ["Mar 2026", "2026-03"],
      ["Sept 2026", "2026-09"], ["Sep. 2026", "2026-09"], ["December, 2026", "2026-12"], ["  June 2026 ", "2026-06"],
      ["Commission (March 2026 performance)", "2026-03"], ["commission (Mar 2026 performance)", "2026-03"],
    ] as const) expect(earningMonthKey(text), text).toBe(key);
  });
  it("says nothing when the text does not say a month — it never guesses", () => {
    for (const text of ["", "   ", null, undefined, "May", "2026", "2026-13", "2026-00", "13/2026", "Mayy 2026", "Q2 2026", "last month", "2026-05-10", "May 26", "1999-05", "Ma 2026"])
      expect(earningMonthKey(text as string), String(text)).toBeNull();
  });
  it("the upload and the repair both use it, and neither falls back to the payment month for a commission", () => {
    const rule = read("./crdtsOwnership.ts");
    expect(rule).toMatch(/name: "Commission", table: commissions,[^\n]*period: r => earningMonthKey\(r\.performanceMonth as string\),[^\n]*earned: true, keepOwner: true/);
    expect(rule).toMatch(/name: "Commission leaderboard",[^\n]*period: r => earningMonthKey\(r\.performanceMonth as string\),[^\n]*earned: true \}/);
    expect(rule).not.toMatch(/r\.paymentCycle/);
    expect(rule).not.toMatch(/r\.cycleKey as string\) \?\? null\), person: true, financial: false \},\n  \{ name: "Monthly/); // the leaderboard's pay-cycle key is not its period
    const routers = read("./routers.ts");
    expect(routers).toMatch(/const earned = ownership\.earningMonthKey\(r\.performanceMonth\);/);
    const by = Object.fromEntries(NUMBER_TABLES.map(s => [s.name, [!!s.earned, !!s.keepOwner]]));
    expect(by["Commission"]).toEqual([true, true]);
    expect(by["Commission leaderboard"]).toEqual([true, false]);
    expect(by["Daily dialer figures"]).toEqual([false, false]);
  });
  it("a commission tied to a person keeps that person; an unverified one is not touched and is counted for Finance", () => {
    const rule = read("./crdtsOwnership.ts");
    expect(rule).toMatch(/\} else if \(spec\.earned && \(period == null \|\| \(spec\.keepOwner && stamped != null\)\)\) \{/);
    expect(rule).toMatch(/label = stampedHolder \? stampedHolder\.label : from; toWhom = stampedHolder;/);
    expect(rule).toMatch(/if \(disagree \|\| undated\) \{ line\.review\+\+; report\.review\+\+; \}/);
  });
});

describe("finding 4 — the plan is the reviewed plan when it is executed", () => {
  const row = (over: Record<string, unknown> = {}) => ({ spec: { name: "Commission" }, id: 10, from: "123", set: { crdts: "123 (1)" } as Record<string, unknown>, period: "2026-05" as string | null, outcome: "done", stamped: 1 as number | null, ...over });
  it("the version also covers who each row is tied to, what is left for Finance, and who held the number when", () => {
    const base = planVersion("123", [row()], [], 0, 0, "H1");
    expect(planVersion("123", [row()], [], 0, 0, "H1")).toBe(base);
    expect(planVersion("123", [row({ stamped: 2 })], [], 0, 0, "H1")).not.toBe(base);
    expect(planVersion("123", [row({ stamped: null })], [], 0, 0, "H1")).not.toBe(base);
    expect(planVersion("123", [row()], [], 0, 1, "H1")).not.toBe(base);
    expect(planVersion("123", [row()], [], 0, 0, "H2")).not.toBe(base); // a last working day or a hand-over day changed
  });
  it("before a reviewed repair writes anything, its rows are re-read FOR UPDATE and the hand-over history is re-read", () => {
    const rule = read("./crdtsOwnership.ts");
    const fn = rule.slice(rule.indexOf("const stillAsReviewed = async"), rule.indexOf("const execute = async"));
    expect(fn).toMatch(/\.for\("update"\)/);
    expect(fn).toMatch(/if \(!r \|\| String\(r\[spec\.crdts\.name\] \?\? ""\) !== c\.from\) return false;/);
    expect(fn).toMatch(/!== c\.stamped\) return false;/);
    expect(fn).toMatch(/if \(spec\.period\(r\) !== c\.period\) return false;/);
    expect(fn).toMatch(/holdersKey\(fresh\.holders\.concat\(fresh\.ghosts\)\) === heldBy/);
    expect(rule).toMatch(/if \(!opts\.dryRun && opts\.expect !== undefined && !\(await stillAsReviewed\(tx\)\)\) throw new RolledBack\("changed"\);\n      if \(!opts\.dryRun\) for \(const g of ghosts\)/);
  });
});

describe("finding 6 — a clashing record is compared before it is set aside", () => {
  it("only figures count: the label, the tie and the upload stamps do not", () => {
    const a = { id: 1, crdts: "114041 (1)", workforceAgentId: 7, uploadedAt: 1, date: "2026-05-01", loginHours: "8.00", revenue: "60", totalCalls: 10 };
    expect(differingFields(a, { ...a, id: 2, crdts: "114041", workforceAgentId: null, uploadedAt: 99 })).toEqual([]);
    expect(differingFields(a, { ...a, loginHours: "8" })).toEqual([]);          // 8.00 is 8
    expect(differingFields(a, { ...a, loginHours: 8 })).toEqual([]);
    expect(differingFields(a, { ...a, revenue: "61" })).toEqual(["revenue"]);
    expect(differingFields(a, { ...a, revenue: null })).toEqual(["revenue"]);
    expect(differingFields(a, { ...a, revenue: "61", totalCalls: 11 })).toEqual(["revenue", "totalCalls"]);
    expect(differingFields({ note: "" }, { note: null })).toEqual(["note"]);     // empty text is not "no value"
    expect(differingFields({ note: null }, {})).toEqual([]);
  });
  it("a record with different figures gets its own label, which nobody holds and which is not a 'copy'", () => {
    expect(differsLabel("114041 (1)")).toBe("114041 (1) differs");
    expect(differsLabel("114041 (1)", 2)).toBe("114041 (1) differs 2");
    for (const l of ["114041 (1) differs", "114041 (1) differs 4"]) {
      expect(isDiffersLabel(l)).toBe(true);
      expect(isCopyLabel(l)).toBe(false);
      expect(bareNumber(l)).toBe(l);
      expect(ownerOfSetAside(l)).toBe("114041 (1)");
    }
    expect(ownerOfSetAside("114041 (2) copy 3")).toBe("114041 (2)");
    expect(isDiffersLabel("114041 (1)")).toBe(false);
  });
  it("the window says everything a run did, shows differing figures and commission for Finance, and can compare what is set aside", () => {
    const ui = read("../client/src/components/ReusedNumbersCheck.tsx");
    expect(ui).not.toMatch(/"Nothing needed moving\."/);
    expect(ui).toMatch(/tied to their owner \(not moved\)/);
    expect(ui).toMatch(/set aside with DIFFERENT figures/);
    expect(ui).toMatch(/commission record\(s\) need Finance and are NOT changed by applying/);
    expect(ui).toMatch(/trpc\.crdtsArchive\.setAsideReview\.useQuery\(undefined, \{ enabled: open && compare/);
    expect(ui).toMatch(/Download the differences/);
  });
});

describe("findings 2 / 3 / 5 — the commission upload", () => {
  const routers = read("./routers.ts");
  const page = read("../client/src/pages/CommissionAdmin.tsx");
  it("two rows of one file for the same commission are never both counted as saved", () => {
    expect(routers).toMatch(/type: "duplicate_rows", message: `NOT SAVED — Finance must check: /);
    expect(routers).toMatch(/type: "repeated_row"/);
    expect(routers).toMatch(/heldBack\.push\(\.\.\.disagreeing\);/);
  });
  it("'balanced' means counted AND found in the ledger afterwards", () => {
    expect(routers).toMatch(/const inLedger = ledgerEgp != null && ledgerRows === saved\.length && Math\.abs\(ledgerEgp - egp\(saved\)\) < 0\.005;/);
    expect(routers).toMatch(/balanced: counted && inLedger,/);
  });
  it("rows not saved are written to the audit log, and the page will not let the list be closed away", () => {
    expect(routers).toMatch(/writeAudit\(ctx\.user, "commission_upload_exceptions", "commission", input\.paymentCycle/);
    expect(page).toMatch(/disabled=\{!exceptionsKept\}/);
    expect(page).toMatch(/Download the \{uploadExceptions\.length\} row/);
    expect(page).not.toMatch(/Upload succeeded with/);
    expect(page).toMatch(/NOTHING was saved from this file\./);
  });
  it("the picked month is applied when sending, not frozen in at parse time; blank month cells are announced; left-out rows are counted", () => {
    expect(page.match(/\|\| performanceMonth \|\| undefined,/g) ?? []).toHaveLength(1); // only the leaderboard SEND step
    expect(page).toMatch(/performanceMonth: cleanStr\(getCol\(r, "Performance Month", "PerformanceMonth"\)\) \|\| undefined,/);
    expect(page).toMatch(/no Performance Month in the file and will be saved as earned in/);
    expect(page).toMatch(/leftOutByPage: leftOut,/);
    expect(page).toMatch(/row: i \+ 2, \/\/ row 1 is the header/);
  });
});

describe("performance — the portal's commission card", () => {
  it("no longer reads the whole roster, separations, hand-overs and salary history on every request", () => {
    const routers = read("./routers.ts");
    const portal = routers.slice(routers.indexOf("getMyUpcomingCommission: agentProcedure"), routers.indexOf("getLeaderboardCycles:"));
    expect(portal).not.toMatch(/loadSnapshot|holdersIn/);
    expect(portal).toMatch(/if \(r\.workforceAgentId == null && n && !singleCache\.has\(n\)\) singleCache\.set\(n, await onlyMine\(n\)\);/);
  });
});
