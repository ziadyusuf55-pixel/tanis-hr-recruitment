/**
 * Batch 51 — owner request of 27 Nov 2026: one salary upload covers every team; the Payroll page tells them apart.
 * Team chips, a per-team totals table, a team label on each row and in the export. Screen-only: no pay figure,
 * payment or upload rule changes.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROCEDURE_PAGES } from "../shared/procedurePages.generated";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const page = read("../client/src/pages/Payroll.tsx");

describe("the Payroll page tells the teams apart", () => {
  it("a row's team is the employee's team today; no team or a switched-off team is Tanis; no employee is shown apart", () => {
    expect(page).toContain('const PAYROLL_DEFAULT_TEAM = "Tanis";');
    expect(page).toContain('if (!r.traineeCode || !tcToTeamId.has(r.traineeCode)) return "unmatched";');
    expect(page).toContain('return id != null && teamNameById.has(id) ? id : "none";');
    expect(page).toContain("const activeTeams = (teamsList as PayTeam[]).filter(t => t.isActive);");
  });

  it("leavers keep their team — the lookup includes people who have left", () => {
    expect(page).toContain("trpc.workforce.list.useQuery({ includeFormer: true })");
    expect(page).toContain("const tcToTeamId = new Map((everyone as Array<");
  });

  it("picking a team filters the rows, and every total on the page follows the same rows", () => {
    expect(page).toContain('const records = shownTeam === "all" ? clientRecords : clientRecords.filter(r => teamKeyOf(r) === shownTeam);');
    // The team filter sits on top of the client filter, and a stale pick falls back to all teams.
    expect(page).toContain("for (const r of clientRecords) {");
    expect(page).toContain('teamBreakdown.some(t => t.key === payrollTeamFilter) ? payrollTeamFilter : "all";');
    expect(page).toContain("}, [records]);");
  });

  it("the per-team table uses the shared final-pay formula — it never invents a second calculation", () => {
    const block = page.slice(page.indexOf("const teamBreakdown = (() => {"), page.indexOf("const hasTeams ="));
    expect(block).toContain("const total = finalPay(r, r.adjustments ?? []);");
    expect(block).toContain('row.paid += paidAmount > 0 ? paidAmount : r.paymentStatus === "paid" ? total : 0;');
  });

  it("nothing changes when no team exists, and each row and the export name the team", () => {
    expect(page).toContain("{hasTeams && (");
    expect(page).toContain("{teamLabel(teamKeyOf(r))}</span>}");
    expect(page).toContain("Team: sanitizeCell(teamLabel(teamKeyOf(r))),");
    expect(page).toContain("const rows = records.map(r => ({");
  });

  it("the page is allowed to read the team list", () => {
    expect((PROCEDURE_PAGES as Record<string, readonly string[]>)["teams.list"]).toContain("/payroll");
  });
});
