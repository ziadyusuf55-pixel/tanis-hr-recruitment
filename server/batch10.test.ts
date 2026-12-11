/**
 * Batch 10 — audit quick wins (unit / source checks; real-database tests are in integration/batch10.int.test.ts).
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAccessPath } from "../client/src/lib/roleTabs";
import { payrollWorkingMonth } from "../client/src/lib/cycle";

const read = (p: string) => fs.readFileSync(path.resolve(__dirname, "..", p), "utf8");

describe("payroll opens on the month being paid (FIN-22)", () => {
  // Cairo is UTC+2/+3; noon UTC is the same calendar day in Cairo.
  const at = (d: string) => new Date(`${d}T12:00:00Z`);
  it("from the 26th to the 5th it opens on the cycle that just closed", () => {
    expect(payrollWorkingMonth(at("2026-10-27"))).toBe("2026-10"); // current cycle is 2026-11
    expect(payrollWorkingMonth(at("2026-11-03"))).toBe("2026-10");
    expect(payrollWorkingMonth(at("2027-01-02"))).toBe("2026-12");
  });
  it("the rest of the month it opens on the current cycle", () => {
    expect(payrollWorkingMonth(at("2026-10-14"))).toBe("2026-10");
    expect(payrollWorkingMonth(at("2026-10-06"))).toBe("2026-10");
  });
  it("every Payroll tab uses it", () => {
    const src = read("client/src/pages/Payroll.tsx");
    expect((src.match(/payrollWorkingMonth\(\)/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});

describe("page access (OPS-14 / HR-13)", () => {
  it("HR and the operations manager can open Time Tracking; ops manager also Leave and Agent Profiles", () => {
    expect(canAccessPath("hr", "/time-tracking")).toBe(true);
    for (const p of ["/time-tracking", "/leave-management", "/agent-profiles"]) expect(canAccessPath("ops_manager", p)).toBe(true);
  });
});

describe("UI-only fixes", () => {
  it("reversing a payment asks for a reason (FIN-01)", () => {
    const src = read("client/src/pages/Payroll.tsx");
    expect(src).toContain("reverseReason");
    expect(src).not.toMatch(/>\s*Unmark\s*</);
  });
  it("team leads see schedule-change requests but can't decide them; the week is shown (OPS-12)", () => {
    const src = read("client/src/pages/Requests.tsx");
    // Batch 67 (owner decision 11 Dec 2026): team leads now decide swaps too; the button follows the server's rule.
    expect(src).toContain('const canDecide = canDo("scheduleChange.managerApprove");');
    expect(src).toContain("{canDecide && ");
    expect(src).toContain("Week of ");
  });
  it("the client dashboard no longer shows a made-up 0 for Payroll/HR issues (OPS-16)", () => {
    expect(read("client/src/pages/ClientDashboardPage.tsx")).toMatch(/case "payroll_hr_issues": return null;/);
  });
  it("the sheet push updates existing violations, OT and coaching rows (OPS-05)", () => {
    const src = read("server/_core/index.ts");
    for (const t of ["agentViolations", "cycleOT", "coachingSessions"]) expect(src).toMatch(new RegExp(`db\\.update\\(${t}\\)[^\\n]*updated\\+\\+`));
  });
  it("agents can no longer write payroll (FIN-13)", () => {
    expect(read("server/_core/policy.ts")).not.toContain("agent.uploadPayroll");
  });
});
