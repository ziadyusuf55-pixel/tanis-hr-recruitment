/**
 * Batch 74 — fixes for the engineering audit of 16 Dec 2026 (main c170e25, Batch 73).
 * The ownership rule is pure and is tested here with fixed dates; what it does to real tables, the reviewed repair,
 * the commission upload and the management bank-details rule are tested against a real database in
 * server/integration/batch74.int.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cairoDayOf, middayOf, ownerForPeriod, periodDays, reportVersion, tenuresOf, type NumberHolder, type RefileReport } from "./crdtsOwnership";
import { csvCell, documentCsvRows, toCsv, type DocGroup } from "../client/src/lib/paymentCsv";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const h = (agentId: number, name: string, label: string, startDay: string | null, endDay: string | null, givenDay?: string): NumberHolder =>
  ({ agentId, traineeCode: `T-${agentId}`, fullName: name, label, startDay, endDay, givenDay: givenDay ?? null, current: endDay === null });
const own = (holders: NumberHolder[], key: string | null) => ownerForPeriod("114700", holders, periodDays(key));

describe("S1 — the order is who held the number when, never who was hired first", () => {
  // A five-year employee is given the number a colleague hired this year has just given up.
  const JUNIOR = h(2, "Junior", "114700 (1)", "2026-06-01", "2026-12-05");
  const SENIOR = h(1, "Senior", "114700", "2021-03-01", null, "2026-12-10");
  it("the junior's days stay the junior's although the present holder was hired years earlier", () => {
    expect(tenuresOf([SENIOR, JUNIOR]).map(t => [t.fullName, t.from, t.to])).toEqual([["Junior", null, "2026-12-05"], ["Senior", "2026-12-10", null]]);
    expect(own([SENIOR, JUNIOR], "2026-11-01")).toMatchObject({ crdts: "114700 (1)", workforceAgentId: 2, why: "previous" });
    expect(own([SENIOR, JUNIOR], "2026-12-05")).toMatchObject({ crdts: "114700 (1)", workforceAgentId: 2 });
    expect(own([SENIOR, JUNIOR], "2026-12-10")).toMatchObject({ crdts: "114700", workforceAgentId: 1, why: "current" });
    expect(own([SENIOR, JUNIOR], "2026-12-07")).toMatchObject({ crdts: "114700 (0)", workforceAgentId: null, why: "nobody" });
    // a day in 2022: the senior was employed, but did not hold this number — it is not theirs
    expect(own([SENIOR, JUNIOR], "2022-05-01")).toMatchObject({ crdts: "114700 (1)", workforceAgentId: 2 });
    // the junior's commission month, uploaded after the hand-over
    expect(own([SENIOR, JUNIOR], "2026-10")).toMatchObject({ crdts: "114700 (1)", workforceAgentId: 2 });
  });
  it("when the Hub never recorded the day it was given, the senior's time starts the day after the junior's last", () => {
    const senior = { ...SENIOR, givenDay: null };
    expect(own([senior, JUNIOR], "2026-12-05")).toMatchObject({ workforceAgentId: 2 });
    expect(own([senior, JUNIOR], "2026-12-06")).toMatchObject({ crdts: "114700", workforceAgentId: 1 });
  });
  it("two PAST holders, the later one hired years before the earlier one: each keeps their own time", () => {
    const NEWER = h(7, "Newer", "114700 (1)", "2025-09-01", "2026-05-20");                 // hired 2025, held it first
    const VETERAN = h(8, "Veteran", "114700 (2)", "2020-02-01", "2026-09-30", "2026-06-01"); // hired 2020, held it second
    const NOW = h(9, "Now", "114700", "2026-10-10", null);
    const all = [NOW, VETERAN, NEWER];
    expect(tenuresOf(all).map(t => t.fullName)).toEqual(["Newer", "Veteran", "Now"]);
    expect(own(all, "2026-03-15")).toMatchObject({ crdts: "114700 (1)", workforceAgentId: 7 });
    expect(own(all, "2026-07-15")).toMatchObject({ crdts: "114700 (2)", workforceAgentId: 8 });
    expect(own(all, "2021-01-01")).toMatchObject({ crdts: "114700 (1)", workforceAgentId: 7 }); // the veteran was employed then, without this number
    expect(own(all, "2026-05-25")).toMatchObject({ crdts: "114700 (0)", workforceAgentId: null, why: "nobody" });
    expect(own(all, "2026-10-12")).toMatchObject({ crdts: "114700", workforceAgentId: 9 });
  });
  it("A → B → A: the first person's two times are separate, and B's stays B's", () => {
    const A1 = h(1, "A", "114700 (1)", "2025-01-10", "2026-05-31");
    const B = h(2, "B", "114700 (2)", "2026-06-10", "2026-09-30");
    const A2 = h(1, "A", "114700", "2025-01-10", null, "2026-10-05");
    const all = [A2, B, A1];
    expect(own(all, "2026-03-03")).toMatchObject({ crdts: "114700 (1)", workforceAgentId: 1 });
    expect(own(all, "2026-07-07")).toMatchObject({ crdts: "114700 (2)", workforceAgentId: 2 });
    expect(own(all, "2026-06-05")).toMatchObject({ crdts: "114700 (0)", workforceAgentId: null, why: "nobody" });
    expect(own(all, "2026-10-02")).toMatchObject({ crdts: "114700 (0)", workforceAgentId: null, why: "nobody" });
    expect(own(all, "2026-10-05")).toMatchObject({ crdts: "114700", workforceAgentId: 1, why: "current" });
  });
  it("the hand-over day itself, when both were there: nobody's — and only that one day", () => {
    const OLD = h(2, "Old", "114700 (1)", "2026-01-01", "2026-12-10");
    const NEW = h(3, "New", "114700", "2026-12-10", null);
    expect(own([NEW, OLD], "2026-12-09")).toMatchObject({ workforceAgentId: 2 });
    expect(own([NEW, OLD], "2026-12-10")).toMatchObject({ crdts: "114700 (0)", workforceAgentId: null, why: "two-people" });
    expect(own([NEW, OLD], "2026-12-11")).toMatchObject({ crdts: "114700", workforceAgentId: 3 });
    const GIVEN = h(4, "Given", "114700", "2020-01-01", null, "2026-12-10");
    expect(own([GIVEN, OLD], "2026-12-10")).toMatchObject({ crdts: "114700 (0)", why: "two-people" });
  });
  it("a 26th→25th pay cycle that covers a hand-over is nobody's; the cycles on either side have one owner", () => {
    const OLD = h(2, "Old", "114700 (1)", "2026-01-01", "2026-12-05");
    const NEW = h(3, "New", "114700", "2026-12-13", null);
    expect(own([NEW, OLD], "2026-12")).toMatchObject({ crdts: "114700 (0)", workforceAgentId: null, why: "two-people" }); // 26 Nov → 25 Dec
    expect(own([NEW, OLD], "2026-11")).toMatchObject({ crdts: "114700 (1)", workforceAgentId: 2 });                        // 26 Oct → 25 Nov
    expect(own([NEW, OLD], "2027-01")).toMatchObject({ crdts: "114700", workforceAgentId: 3 });                            // 26 Dec → 25 Jan
    // the boundary days of a cycle
    expect(periodDays("2026-12")).toEqual({ first: "2026-11-26", last: "2026-12-25" });
    expect(periodDays("2026-01")).toEqual({ first: "2025-12-26", last: "2026-01-25" });
  });
});

describe("S10 — dates", () => {
  it("a day that does not exist is not a day; a month 13 is not a month", () => {
    expect(periodDays("2026-02-30")).toBeNull();
    expect(periodDays("2026-04-31")).toBeNull();
    expect(periodDays("2026-13")).toBeNull();
    expect(periodDays("2026-00")).toBeNull();
    expect(periodDays("2028-02-29")).toEqual({ first: "2028-02-29", last: "2028-02-29" }); // a real leap day
    expect(periodDays("2026-02-29")).toBeNull();
  });
  it("an undated record on a reused number is nobody's, not the present holder's", () => {
    const OLD = h(2, "Old", "114700 (1)", "2026-01-01", "2026-12-05");
    const NEW = h(3, "New", "114700", "2026-12-13", null);
    expect(own([NEW, OLD], "2026-02-30")).toMatchObject({ crdts: "114700 (0)", workforceAgentId: null, why: "no-period" });
    expect(own([NEW, OLD], null)).toMatchObject({ crdts: "114700 (0)", workforceAgentId: null });
  });
  it("a stored last day stays that day in Cairo in summer — the old 21:59:59Z stamp fell on the NEXT day", () => {
    for (const day of ["2026-07-25", "2026-01-25", "2026-04-24", "2026-10-29", "2026-10-30"]) expect(cairoDayOf(middayOf(day))).toBe(day);
    expect(cairoDayOf(Date.parse("2026-07-25T21:59:59Z"))).toBe("2026-07-26"); // what Batch 73 wrote in summer time
    expect(read("./crdtsOwnership.ts")).not.toMatch(/T21:59:59/);
    expect(read("./db.ts")).not.toMatch(/T21:59:59/);
  });
});

describe("S3 — the repair applies what was reviewed", () => {
  const report = (over: Partial<RefileReport>): RefileReport => ({ number: "114700", moved: 2, tied: 1, clashes: 0, twoPeople: 0, unowned: 0, to: {}, tables: [], ...over } as RefileReport);
  it("the version changes when anything the person saw changes", () => {
    const seen = reportVersion(report({}));
    expect(reportVersion(report({}))).toBe(seen);
    for (const change of [{ moved: 3 }, { tied: 0 }, { unowned: 1 }, { twoPeople: 1 }, { number: "114701" }]) expect(reportVersion(report(change))).not.toBe(seen);
  });
  it("the endpoint takes the reviewed versions, re-checks each, and works in one transaction per number", () => {
    const routers = read("./routers.ts");
    const fix = routers.slice(routers.indexOf("independenceFix: adminProcedure"), routers.indexOf("checkReuse: staffProcedure"));
    expect(fix).toMatch(/reviewed: z\.array\(z\.object\(\{ number: z\.string\(\)\.regex\(\/\^\\d\{3,12\}\$\/\), version: z\.string\(\)\.max\(80\) \}\)\)\.min\(1\)/);
    expect(fix).toMatch(/if \(reportVersion\(now\) !== item\.version\) \{ skipped\.push/);
    expect(fix).toMatch(/if \(now\.failed\) \{ skipped\.push/);
    const rule = read("./crdtsOwnership.ts");
    const refile = rule.slice(rule.indexOf("export async function refileNumber"), rule.indexOf("export async function nextLabel"));
    expect(refile).toMatch(/\.transaction\(async \(tx\) => \{/);
    expect(refile).not.toMatch(/catch \{\s*\}/); // no failure is swallowed as "nothing found"
    // the screen sends exactly what it showed and keeps a skipped number on screen
    const ui = read("../client/src/components/ReusedNumbersCheck.tsx");
    expect(ui).toMatch(/reviewed: /);
    expect(ui).toMatch(/duration: Infinity/);
  });
});

describe("S2 / S8 — commission", () => {
  const routers = read("./routers.ts");
  it("a figure the Hub cannot give to one person is not saved, and says so without contradicting itself", () => {
    expect(routers).toMatch(/type: "number_changed_hands", message: `NOT SAVED: /);
    expect(routers).toMatch(/type: "nobody_held_number", message: `NOT SAVED: /);
    expect(routers).toMatch(/type: "owner_conflict", message: `NOT SAVED: /);
    expect(routers).not.toMatch(/was saved for nobody/);
  });
  it("the database's own error text never reaches the screen", () => {
    const upload = routers.slice(routers.indexOf("const candidateRows = input.rows.filter(r => r.crdts && r.commissionEgp > 0);"), routers.indexOf("updateCommission: roleProcedure"));
    expect(upload).not.toMatch(/String\(err\)/);
    expect(upload).toMatch(/reference \$\{ref\}/);
  });
  it("the portal never shows a commission tied to another person, whatever number it sits under", () => {
    const portal = routers.slice(routers.indexOf("getMyUpcomingCommission: agentProcedure"), routers.indexOf("getLeaderboardCycles:"));
    expect(portal).toMatch(/r\.workforceAgentId == null \|\| \(agent\?\.id != null && r\.workforceAgentId === agent\.id\)/);
    expect(portal.match(/\.filter\(mine\)/g)).toHaveLength(2);
  });
});

describe("S7 — CSV cells", () => {
  it("text that Excel would run is written as text; real numbers stay numbers", () => {
    expect(csvCell("=HYPERLINK(\"http://x\",\"pay\")")).toBe(`"'=HYPERLINK(""http://x"",""pay"")"`);
    expect(csvCell("@SUM(A1)")).toBe(`"'@SUM(A1)"`);
    expect(csvCell("+201001234567")).toBe(`"'+201001234567"`);
    expect(csvCell("-cmd|' /C calc'!A0")).toBe(`"'-cmd|' /C calc'!A0"`);
    expect(csvCell("\t=1+1")).toBe(`"'\t=1+1"`);
    expect(csvCell(-1250.5)).toBe(`"-1250.5"`);
    expect(csvCell("-1250.5")).toBe(`"-1250.5"`);
    expect(csvCell(0)).toBe(`"0"`);
    expect(csvCell(null)).toBe(`""`);
    expect(csvCell("Mia \"M\" Newhire")).toBe(`"Mia ""M"" Newhire"`);
    expect(toCsv([["a", 1], ["=b", -2]])).toBe(`"a","1"\n"'=b","-2"`);
  });
  it("every CSV the staff site writes goes through that one function", () => {
    for (const page of ["Operations.tsx", "PerformanceReports.tsx", "AllDocuments.tsx", "PaymentPreferences.tsx"]) {
      const src = read(`../client/src/pages/${page}`);
      expect(src, page).toMatch(/toCsv\(/);
      expect(src, page).not.toMatch(/replace\(\/"\/g, '""'\)/);
    }
  });
});

describe("S6 — the Documents export is what is on screen", () => {
  const label = (t: string) => t.toUpperCase();
  const doc = (docType: string, status: string) => ({ docType, fileName: `${docType}.pdf`, status, uploadedAt: Date.UTC(2026, 11, 1), adminComment: "note" });
  const NONE: DocGroup = { traineeCode: "T-1", fullName: "No Docs", alias: "Nod", docs: [] };
  const SOME: DocGroup = { traineeCode: "T-2", fullName: "Has Docs", alias: null, docs: [doc("id", "approved"), doc("contract", "pending")] };
  it("'Not submitted' exports only the people with nothing — no document, file name or note of anyone else", () => {
    const rows = documentCsvRows([NONE, SOME], "not_submitted", label);
    expect(rows).toEqual([["Agent Code", "Full Name", "Alias", "Status"], ["T-1", "No Docs", "Nod", "No documents submitted"]]);
    expect(JSON.stringify(rows)).not.toMatch(/T-2|\.pdf|note/);
  });
  it("'Pending' exports only pending documents; 'All' exports everything shown, including people with none", () => {
    expect(documentCsvRows([NONE, SOME], "pending", label).slice(1)).toEqual([["T-2", "Has Docs", "", "CONTRACT", "contract.pdf", "pending", "2026-12-01", "note"]]);
    expect(documentCsvRows([NONE, SOME], "all", label).slice(1).map(r => [r[0], r[3]])).toEqual([["T-1", ""], ["T-2", "ID"], ["T-2", "CONTRACT"]]);
    expect(documentCsvRows([], "all", label)).toHaveLength(1);
  });
  it("the page builds the file from the filtered list and says how much is in it", () => {
    const page = read("../client/src/pages/AllDocuments.tsx");
    expect(page).toContain("documentCsvRows(filteredGroups as DocGroup[], statusFilter, docTypeLabel)");
    const fn = page.slice(page.indexOf("function exportCSV()"), page.indexOf("return (\n    <DashboardLayout>"));
    expect(fn).not.toMatch(/allDocs/);
    expect(page).toMatch(/Export CSV \(\{exportPeople\}/);
  });
});

describe("S4 / M1 / M2 / P3 — the remaining findings are in the code", () => {
  it("management bank and wallet details follow the pay rule on the profile, the lists and every edit", () => {
    const routers = read("./routers.ts");
    const pm = routers.slice(routers.indexOf("const paymentMethodsRouter = router({"), routers.indexOf("const paymentMethodsRouter = router({") + 9000);
    expect(pm.match(/assertManagementPayAllowed\(ctx\.user\.role, \{ agentCode/g)!.length).toBeGreaterThanOrEqual(4);
    expect(pm).toMatch(/listAll: roleProcedure\("hr", "finance", "manager"\)\.query\(async \(\{ ctx \}\) => \{[\s\S]{0,200}hideManagementPayRows/);
    expect(routers).toMatch(/paymentMethods: \[\] as typeof paymentMethods, comments, candidate: candidate \?\? null, payroll: \(\[\] as typeof payroll\), adjustments: \[\] as typeof adjustments, payIncomplete: false, payWithheld: "management" as const/);
  });
  it("salary rows are tied to a person by the same rule as every other record", () => {
    const db = read("./db.ts");
    const fn = db.slice(db.indexOf("export async function resolveWorkforceAgentIdForWrite"), db.indexOf("export async function resolveWorkforceAgentIdForWrite") + 2600);
    expect(fn).toMatch(/ownerForPeriod\(/);
    expect(fn).toMatch(/holdersIn\(/);
  });
  it("the profile says when payroll could not be loaded instead of 'No payroll records yet'", () => {
    const page = read("../client/src/pages/AgentProfilePage.tsx");
    expect(page).toMatch(/profile\?\.payIncomplete \? null : \(/);
    expect(page).toMatch(/The payroll history could not be loaded completely\. What is shown here is NOT the full record/);
  });
  it("the employee-file zip is capped and can be stopped", () => {
    const zip = read("../client/src/components/EmployeeFileDownload.tsx");
    expect(zip).toMatch(/export const ZIP_MAX_FILES = 80;/);
    expect(zip).toMatch(/export const ZIP_MAX_BYTES = 250 \* 1024 \* 1024;/);
    expect(zip).toMatch(/fetch\(String\(doc\.fileUrl \?\? ""\), \{ signal: stop\.current\.signal \}\)/);
    expect(zip).toMatch(/left out of the zip because together they are too large/);
  });
});
