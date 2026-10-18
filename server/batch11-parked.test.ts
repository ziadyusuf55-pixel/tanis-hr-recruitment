/**
 * Batch 11 — Parked features tests (source-level checks).
 *
 * Features covered:
 *   1. Leave Policy             (LEAVE-POL)
 *   2. Quantum Scorecard KPIs   (SCORECARD)
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) => fs.readFileSync(path.resolve(__dirname, "..", p), "utf8");

// ─── 1. Leave Policy (LEAVE-POL) ──────────────────────────────────────────────

describe("leave policy schema (LEAVE-POL)", () => {
  it("schema has leavePolicies table", () => {
    const schema = read("drizzle/schema.ts");
    expect(schema).toContain('export const leavePolicies = mysqlTable("leave_policies"');
  });

  it("leavePolicies has annualDays, casualDays, probationMonths columns", () => {
    const schema = read("drizzle/schema.ts");
    expect(schema).toContain('annualDays: int("annualDays")');
    expect(schema).toContain('casualDays: int("casualDays")');
    expect(schema).toContain('probationMonths: int("probationMonths")');
  });

  it("leavePolicies has prorateEnabled and carryOverEnabled columns", () => {
    const schema = read("drizzle/schema.ts");
    expect(schema).toContain('prorateEnabled: boolean("prorateEnabled")');
    expect(schema).toContain('carryOverEnabled: boolean("carryOverEnabled")');
  });

  it("leavePolicies has unique index on clientId", () => {
    const schema = read("drizzle/schema.ts");
    expect(schema).toContain('uqClient: uniqueIndex("uq_leave_policy_client").on(t.clientId)');
  });
});

describe("leave policy server endpoints (LEAVE-POL)", () => {
  it("getPolicy endpoint exists on staffProcedure", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("getPolicy: staffProcedure");
  });

  it("getPolicy accepts optional clientId", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("clientId: z.number().int().positive().optional()");
  });

  it("getPolicy falls back to global policy when no client-specific one exists", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("isNull(leavePolicies.clientId)");
  });

  it("setPolicy endpoint exists on adminProcedure", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("setPolicy: adminProcedure");
  });

  it("setPolicy upserts (creates or updates) a leave policy", () => {
    const routers = read("server/routers.ts");
    // Check it does update when existing
    const setPolicySection = routers.slice(routers.indexOf("setPolicy: adminProcedure"));
    expect(setPolicySection).toContain("db.update(leavePolicies)");
    expect(setPolicySection).toContain("db.insert(leavePolicies)");
  });

  it("setPolicy audits the change", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain('"leave_policy_update"');
  });

  it("seedBalances endpoint exists on roleProcedure hr/manager", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("seedBalances: roleProcedure");
  });

  it("seedBalances supports proration based on agent join date", () => {
    const routers = read("server/routers.ts");
    const seedSection = routers.slice(routers.indexOf("seedBalances: roleProcedure"));
    expect(seedSection).toContain("proratedAnnual");
    expect(seedSection).toContain("proratedCasual");
    expect(seedSection).toContain("joinDate.getFullYear()");
  });

  it("seedBalances supports overwriteExisting flag", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("overwriteExisting: z.boolean()");
  });

  it("seedBalances audits the seeding action", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain('"leave_seed_balances"');
  });
});

describe("leave policy client UI (LEAVE-POL)", () => {
  it("LeaveManagement has Policy tab button", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain('setTab("policy")');
  });

  it("LeaveManagement renders LeavePolicySection component", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain("<LeavePolicySection />");
  });

  it("LeavePolicySection uses trpc.leave.getPolicy query", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain("trpc.leave.getPolicy.useQuery");
  });

  it("LeavePolicySection uses trpc.leave.setPolicy mutation", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain("trpc.leave.setPolicy.useMutation");
  });

  it("LeavePolicySection uses trpc.leave.seedBalances mutation", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain("trpc.leave.seedBalances.useMutation");
  });

  it("LeavePolicySection has client selector dropdown", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain("Global Default");
    expect(ui).toContain("setSelectedClient");
  });

  it("LeavePolicySection has proration and carry-over checkboxes", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain("Prorate for mid-year hires");
    expect(ui).toContain("Allow carry-over");
  });

  it("LeavePolicySection has seed year input and overwrite option", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain("Seed Year Balances");
    expect(ui).toContain("Overwrite existing balances");
  });

  it("tab state includes policy option", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain('"requests" | "balances" | "staff" | "policy"');
  });
});

// ─── 2. Quantum Scorecard KPIs (SCORECARD) ────────────────────────────────────

describe("scorecard entries schema (SCORECARD)", () => {
  it("schema has scorecardEntries table", () => {
    const schema = read("drizzle/schema.ts");
    expect(schema).toContain('export const scorecardEntries = mysqlTable("scorecard_entries"');
  });

  it("scorecardEntries has clientId, month, kpiKey, value columns", () => {
    const schema = read("drizzle/schema.ts");
    expect(schema).toContain('kpiKey: varchar("kpiKey"');
    expect(schema).toContain('value: varchar("value"');
  });

  it("scorecardEntries has unique index on clientId + month + kpiKey", () => {
    const schema = read("drizzle/schema.ts");
    expect(schema).toContain('uqEntry: uniqueIndex("uq_scorecard_entry").on(t.clientId, t.month, t.kpiKey)');
  });
});

describe("scorecard server endpoints (SCORECARD)", () => {
  it("getScorecardEntries endpoint exists on staffProcedure", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("getScorecardEntries: staffProcedure");
  });

  it("getScorecardEntries queries by clientId and month", () => {
    const routers = read("server/routers.ts");
    const section = routers.slice(routers.indexOf("getScorecardEntries: staffProcedure"));
    expect(section).toContain("eq(scorecardEntries.clientId, input.clientId)");
    expect(section).toContain("eq(scorecardEntries.month, input.month)");
  });

  it("saveScorecardEntry endpoint exists on roleProcedure", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("saveScorecardEntry: roleProcedure");
  });

  it("saveScorecardEntry upserts entries", () => {
    const routers = read("server/routers.ts");
    const section = routers.slice(routers.indexOf("saveScorecardEntry: roleProcedure"));
    expect(section).toContain("db.update(scorecardEntries)");
    expect(section).toContain("db.insert(scorecardEntries)");
  });
});

describe("scorecard client KPIs (SCORECARD)", () => {
  it("SCORECARD_KPIS includes cases_handled KPI", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain('"cases_handled"');
    expect(ui).toContain('"Cases Handled"');
  });

  it("cases_handled has target ≥40", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    // Check for target in the same object definition
    const casesLine = ui.split("\n").find(l => l.includes('"cases_handled"'));
    expect(casesLine).toContain('"≥40"');
  });

  it("SCORECARD_KPIS includes calls_made KPI", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain('"calls_made"');
    expect(ui).toContain('"Calls Made"');
  });

  it("calls_made has target 80-100", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    const callsLine = ui.split("\n").find(l => l.includes('"calls_made"'));
    expect(callsLine).toContain('"80-100"');
  });

  it("ClientDashboardPage loads scorecard entries via trpc query", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain("trpc.clients.getScorecardEntries.useQuery");
  });

  it("ClientDashboardPage has saveEntry mutation for scorecard", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain("trpc.clients.saveScorecardEntry.useMutation");
  });

  it("getComputedValue falls back to saved manual entries", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain('savedMap.get(key) ?? null');
  });

  it("KpiRow supports inline editing for manual entries", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain("editingKpi");
    expect(ui).toContain("setEditingKpi");
    expect(ui).toContain("Enter value");
  });

  it("evaluateStatus handles range targets like 80-100", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain("rangeMatch");
    expect(ui).toContain("/^(\\d+)-(\\d+)$/");
  });

  it("isAutoComputed identifies which KPIs are auto-computed", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain("isAutoComputed");
    expect(ui).toContain('"monthly_attrition"');
    expect(ui).toContain('"attendance_rate"');
  });
});

/* ───── Custom AUX Date Range ───── */
describe("Custom AUX date range", () => {
  const read = (p: string) => fs.readFileSync(path.resolve(__dirname, "..", p), "utf-8");

  it("has auxFrom / auxTo state variables for custom date range", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain("auxFrom");
    expect(ui).toContain("auxTo");
    expect(ui).toContain("setAuxFrom");
    expect(ui).toContain("setAuxTo");
  });

  it("uses a separate workedSummary query when custom range is active", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain("auxCustom");
    // Second workedSummary query using auxFrom/auxTo
    expect(ui).toContain("from: auxFrom, to: auxTo");
  });

  it("has date inputs on the AUX breakdown card", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain('type="date"');
    expect(ui).toContain("value={auxFrom}");
    expect(ui).toContain("value={auxTo}");
  });

  it("has a reset button when custom range is active", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain("Reset to month");
  });

  it("resets AUX range when month changes", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    // useEffect that syncs auxFrom/auxTo with monthFrom/monthTo
    expect(ui).toContain("setAuxFrom(monthFrom)");
    expect(ui).toContain("setAuxTo(monthTo)");
  });

  it("has per-agent AUX table as the primary view", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain("auxAgentRows");
    expect(ui).toContain("AUX by agent");
    expect(ui).toContain("Total (min)");
  });

  it("derives auxSourceRows from custom or month data", () => {
    const ui = read("client/src/pages/ClientDashboardPage.tsx");
    expect(ui).toContain("auxSourceRows");
    expect(ui).toContain("auxCustom ? auxHours : hours");
  });
});
