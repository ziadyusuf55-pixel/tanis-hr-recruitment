/**
 * Batch 76 — what the live "Reused numbers check" showed on 17 Dec 2026: an unreadable 75-second window, 1,129
 * records it could not move (second copies of days their owner already has), and records an old exit had swept onto
 * the wrong leaver. Behaviour on real tables is in server/integration/batch76.int.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bareNumber, copyLabel, isCopyLabel, NUMBER_TABLES } from "./crdtsOwnership";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("second copies are set aside under a label nobody holds", () => {
  it("the copy label is not a number, not a holder's label, and never looks like one", () => {
    expect(copyLabel("114041 (1)")).toBe("114041 (1) copy");
    expect(copyLabel("114041 (1)", 2)).toBe("114041 (1) copy 2");
    expect(copyLabel("114041")).toBe("114041 copy");
    for (const l of ["114041 (1) copy", "114041 (1) copy 3", "114041 copy"]) {
      expect(isCopyLabel(l)).toBe(true);
      expect(bareNumber(l)).toBe(l);              // it is not read as "number 114041, holder k"
      expect(/^\d{3,12}$/.test(l)).toBe(false);   // …and is not a number the check or an upload would pick up
    }
    for (const l of ["114041", "114041 (1)", "114041 (0)"]) expect(isCopyLabel(l)).toBe(false);
  });
  it("only dialer, quality and attendance records are set aside — never commission, salary or adjustments", () => {
    const by = Object.fromEntries(NUMBER_TABLES.map(s => [s.name, !!s.setAside]));
    expect(by).toMatchObject({ "Daily dialer figures": true, "Client logouts": true, "Quality log": true, "Adherence log": true, "Violations": true, "Cycle deductions": true, "Cycle overtime": true });
    expect(by).toMatchObject({ "Commission": false, "Commission leaderboard": false, "Salary rows": false, "Pay adjustments": false });
  });
  it("a set-aside copy is tied to nobody, nothing is deleted, and a tie-only change is never set aside", () => {
    const rule = read("./crdtsOwnership.ts");
    expect(rule).toMatch(/if \(typeof target !== "string" \|\| !c\.spec\.setAside\) continue;/);
    expect(rule).toMatch(/if \(c\.spec\.person\) aside\.workforceAgentId = null;/);
    expect(rule).not.toMatch(/\.delete\(/);
  });
});

describe("whose a record is", () => {
  const rule = read("./crdtsOwnership.ts");
  it("records under each holder's own label are read too; money rows only under the bare number", () => {
    expect(rule).toMatch(/const places = spec\.financial \? \[num\] : \[num, nobody, \.\.\.labelled\];/);
  });
  it("for non-money records the date decides even against an old stamp; a leaver's late records stay with the leaver", () => {
    expect(rule).toMatch(/if \(spec\.person && stamped !== own\.workforceAgentId\) set\.workforceAgentId = own\.workforceAgentId;/);
    expect(rule).toMatch(/\} else if \(own\.why === "awaiting-holder"\) \{[\s\S]{0,420}label = underLabel \? from : own\.crdts;/);
  });
});

describe("the check is fast and the window is readable", () => {
  it("one read per table for every reused number; previews run four at a time; single-holder numbers are skipped", () => {
    const routers = read("./routers.ts");
    const check = routers.slice(routers.indexOf("independenceCheck: roleProcedure"), routers.indexOf("independenceFix: adminProcedure"));
    expect(check).toMatch(/rows = await preloadRows\(db, snapshot, reusedNumbers\);/);
    expect(check).toMatch(/Array\.from\(\{ length: Math\.min\(4, reusedNumbers\.length\) \}/);
    expect(check).toMatch(/return h\.holders\.length \+ h\.ghosts\.length > 1;/);
    expect(read("./crdtsOwnership.ts")).toMatch(/where\(inArray\(spec\.crdts, part\)\)/);
  });
  it("the window is wide, scrolls as a whole, shows totals first, one line per number, and can be downloaded", () => {
    const ui = read("../client/src/components/ReusedNumbersCheck.tsx");
    expect(ui).toMatch(/max-h-\[90vh\] w-\[96vw\] max-w-5xl/);
    expect(ui).not.toMatch(/max-h-80/);
    expect(ui).toMatch(/second copies to set aside/);
    expect(ui).toMatch(/aria-expanded=\{isOpen\}/);
    expect(ui).toMatch(/Download this list/);
    expect(ui).toMatch(/this can take up to a minute\. Nothing is being changed\./);
    expect(ui).toMatch(/Apply exactly what is listed \(\{toApply\} record\(s\) in \{ready\.length\} number\(s\)\)/);
  });
});
