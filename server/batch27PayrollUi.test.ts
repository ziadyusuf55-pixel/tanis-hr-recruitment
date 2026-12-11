import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { calcNet, finalPay } from "../shared/pay";

const payroll = fs.readFileSync("client/src/pages/Payroll.tsx", "utf8");
const form = fs.readFileSync("client/src/components/ManualPayrollEntry.tsx", "utf8");

describe("Batch 27 manual payroll arithmetic", () => {
  it("stores net without commission and adds commission only once to final pay", () => {
    const parts = { baseSalary: "10000", coachingBonus: "500", commissionEgp: "1200", totalDeductions: "250" };
    const netPay = calcNet(parts);
    expect(netPay).toBe(10250);
    expect(finalPay({ ...parts, netPay })).toBe(11450);
  });
  it("supports zero commission without changing net", () => {
    const parts = { baseSalary: "100", coachingBonus: "0", commissionEgp: "0", totalDeductions: "10" };
    expect(finalPay({ ...parts, netPay: calcNet(parts) })).toBe(90);
  });
  it("rounds cents consistently with existing payroll totals", () => {
    const parts = { baseSalary: "100.10", coachingBonus: "2.20", totalDeductions: "1.01", commissionEgp: "0.03" };
    expect(calcNet(parts)).toBe(101.29);
    expect(finalPay({ ...parts, netPay: calcNet(parts) })).toBe(101.32);
  });
});

describe("Batch 27 manual payroll form wiring", () => {
  it("keeps the form module-level instead of declaring a component during parent render", () => {
    expect(form).toContain("export function ManualPayrollEntry()");
    expect(payroll).toContain("<ManualPayrollEntry />");
    expect(payroll).not.toContain("const ManualEntryTab =");
  });
  it("uses an eligible-agent query and picker instead of free text", () => {
    expect(form).toContain("trpc.auth.listManualPayrollAgents.useQuery()");
    expect(form).toContain('id="manual-payroll-agent"');
    expect(form).toContain("agents.some(agent => agent.traineeCode === agentCode)");
    expect(form).toContain("eligible && validMoney && validMonth");
  });
  it("uses shared net arithmetic without clamping or adding commission into net", () => {
    expect(form).toContain("calcNet({ baseSalary, coachingBonus, totalDeductions })");
    expect(form).toContain("finalPay({ netPay, commissionEgp })");
    expect(form).toContain("netPay: netPay.toFixed(2)");
    expect(form).not.toContain("Math.max(0");
  });
  it("restricts the tab to the existing manual-payroll roles", () => {
    expect(payroll).toContain('["owner", "admin", "hr", "finance"].includes(user?.role ?? "")');
    expect(payroll).toContain('tab !== "manual_entry" || canManageManualPayroll');
  });
  it("blocks invalid or in-flight submissions and preserves drafts on failure", () => {
    expect(form).toContain("if (!valid || busy) return");
    expect(form).toContain('disabled={!canDo("auth.createManualPayrollRecord") || !valid || busy}'); // Batch 67
    const onError = form.slice(form.indexOf("onError:"), form.indexOf("const busy"));
    expect(onError).not.toContain('setBaseSalary');
    expect(form).toContain("Number.isFinite(Number(value))");
    expect(form).toContain("netPay >= 0");
  });
});
