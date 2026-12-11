/**
 * Batch 11 — Expansion feature tests (source-level checks).
 *
 * Features covered:
 *   1. Assignment history         (ASSIGN-01)
 *   2. Team lead → Time Tracking  (TL-SCOPE)
 *   3. Finance → read-only        (FIN-RO)
 *   4. Leave Management filtering (LEAVE-01)
 *   5. Management AUX             (AUX-01)
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) => fs.readFileSync(path.resolve(__dirname, "..", p), "utf8");

// ─── 1. Assignment history (ASSIGN-01) ─────────────────────────────────────────

describe("assignment history (ASSIGN-01)", () => {
  it("schema has assignmentHistory table", () => {
    const schema = read("drizzle/schema.ts");
    expect(schema).toContain('export const assignmentHistory = mysqlTable("assignment_history"');
  });

  it("assignmentHistory table has changeType and changedBy columns", () => {
    const schema = read("drizzle/schema.ts");
    expect(schema).toContain('changeType: mysqlEnum("changeType"');
    expect(schema).toContain('changedBy: varchar("changedBy"');
  });

  it("updateAgent logs campaign changes to assignment_history", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain('changeType: "campaign"');
    expect(routers).toContain("previousValue: prevCampaign");
  });

  it("updateAgent logs team_leader changes to assignment_history", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain('changeType: "team_leader"');
  });

  it("assignmentHistory query endpoint exists on staffProcedure", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("assignmentHistory: staffProcedure");
  });

  it("assignmentHistory query orders by changedAt descending", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("desc(assignmentHistory.changedAt)");
  });
});

// ─── 2. Team lead → Time Tracking scoping (TL-SCOPE) ───────────────────────────

describe("team lead time tracking scoping (TL-SCOPE)", () => {
  it("resolveTeamLeadFilter helper function exists", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("async function resolveTeamLeadFilter(ctx");
  });

  it("resolveTeamLeadFilter returns null for non-team_lead roles", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain('if (ctx.user?.role !== "team_lead") return null');
  });

  it("resolveTeamLeadFilter returns __NO_MATCH__ when team lead has no openId", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain('return "__NO_MATCH__"');
  });

  it("workedSummary endpoint applies team lead filter", () => {
    const routers = read("server/routers.ts");
    // The workedSummary endpoint should call resolveTeamLeadFilter and filter agents
    expect(routers).toContain("workedSummary: opsReadProcedure");
    // Must filter agents by tlFilter
    const workedSummarySection = routers.slice(routers.indexOf("workedSummary: opsReadProcedure"));
    expect(workedSummarySection).toContain('a.teamLeader === tlFilter');
  });

  it("auxLogs endpoint applies team lead filter", () => {
    const routers = read("server/routers.ts");
    // The auxLogs endpoint should apply tlFilter via SQL condition
    const auxLogsSection = routers.slice(routers.indexOf("auxLogs: opsReadProcedure"));
    expect(auxLogsSection).toContain("eq(workforceAgents.teamLeader, tlFilter)");
  });

  it("auxByDay endpoint checks team lead ownership of agent", () => {
    const routers = read("server/routers.ts");
    // The auxByDay endpoint should verify TL can only view their own agents
    expect(routers).toContain("You can only view agents on your team.");
  });

  it("team_lead has /time-tracking in ROLE_PATHS", () => {
    const roleTabs = read("client/src/lib/roleTabs.ts");
    const tlLine = roleTabs.split("\n").find(l => l.includes("team_lead:"));
    expect(tlLine).toBeTruthy();
    expect(tlLine).toContain("/time-tracking");
  });
});

// ─── 3. Finance read-only (FIN-RO) ─────────────────────────────────────────────

describe("finance read-only access (FIN-RO)", () => {
  it("opsReadProcedure includes finance role", () => {
    const routers = read("server/routers.ts");
    const match = routers.match(/const opsReadProcedure = roleProcedure\([^)]+\)/);
    expect(match).toBeTruthy();
    expect(match![0]).toContain('"finance"');
  });

  it("opsWriteProcedure does NOT include finance role", () => {
    const routers = read("server/routers.ts");
    const match = routers.match(/const opsWriteProcedure = roleProcedure\([^)]+\)/);
    expect(match).toBeTruthy();
    expect(match![0]).not.toContain('"finance"');
  });

  it("finance ROLE_PATHS includes operations pages", () => {
    const roleTabs = read("client/src/lib/roleTabs.ts");
    const finLine = roleTabs.split("\n").find(l => l.trimStart().startsWith("finance:"));
    expect(finLine).toBeTruthy();
    expect(finLine).toContain("...OPERATIONS");
  });

  it("finance ROLE_PATHS includes money pages", () => {
    const roleTabs = read("client/src/lib/roleTabs.ts");
    const finLine = roleTabs.split("\n").find(l => l.trimStart().startsWith("finance:"));
    expect(finLine).toBeTruthy();
    expect(finLine).toContain("...MONEY");
  });

  it("finance ROLE_PATHS includes time-tracking", () => {
    const roleTabs = read("client/src/lib/roleTabs.ts");
    const finLine = roleTabs.split("\n").find(l => l.trimStart().startsWith("finance:"));
    expect(finLine).toBeTruthy();
    expect(finLine).toContain("/time-tracking");
  });

  it("finance ROLE_PATHS does NOT include management-aux", () => {
    const roleTabs = read("client/src/lib/roleTabs.ts");
    const finLine = roleTabs.split("\n").find(l => l.trimStart().startsWith("finance:"));
    expect(finLine).toBeTruthy();
    expect(finLine).not.toContain("/management-aux");
  });
});

// ─── 4. Leave Management filtering (LEAVE-01) ──────────────────────────────────

describe("leave management former-agent filtering (LEAVE-01)", () => {
  it("LeaveManagement defines FORMER_STATUSES set", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain('new Set(["resigned", "terminated", "blacklisted"])');
  });

  it("LeaveManagement has showFormer toggle state", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain("const [showFormer, setShowFormer] = useState(false)");
  });

  it("LeaveManagement filters requests by former status", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain("visibleReqs = showFormer ? reqs : reqs.filter");
  });

  it("LeaveManagement filters balances by former status", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain("visibleBals = showFormer ? bals : bals.filter");
  });

  it("LeaveManagement renders checkbox toggle for former agents", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain("checked={showFormer}");
    expect(ui).toContain("onChange={e => setShowFormer(e.target.checked)}");
  });

  it("LeaveManagement uses visibleBals for rendering balance table", () => {
    const ui = read("client/src/pages/LeaveManagement.tsx");
    expect(ui).toContain("visibleBals.map");
  });
});

// ─── 5. Management AUX (AUX-01) ────────────────────────────────────────────────

describe("management AUX system (AUX-01)", () => {
  // --- Schema ---
  it("workforceAgents schema has mustLogAux column", () => {
    const schema = read("drizzle/schema.ts");
    expect(schema).toContain('mustLogAux: boolean("mustLogAux")');
  });

  // --- Server: assertTimeTrackingAccess blocks mustLogAux agents ---
  it("assertTimeTrackingAccess blocks mustLogAux agents", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("Your attendance is managed by your supervisor. Please check in with them.");
  });

  // --- Server: setMustLogAux endpoint ---
  it("setMustLogAux endpoint exists on adminProcedure", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("setMustLogAux: adminProcedure");
  });

  it("setMustLogAux prevents flagging owner/admin accounts", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("Cannot set mustLogAux on owner/admin accounts.");
  });

  // --- Server: Management AUX endpoints ---
  it("mgmtAuxClockIn endpoint exists on opsWriteProcedure", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("mgmtAuxClockIn: opsWriteProcedure");
  });

  it("mgmtAuxClockOut endpoint exists on opsWriteProcedure", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("mgmtAuxClockOut: opsWriteProcedure");
  });

  it("mgmtAuxStartBreak endpoint exists on opsWriteProcedure", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("mgmtAuxStartBreak: opsWriteProcedure");
  });

  it("mgmtAuxEndBreak endpoint exists on opsWriteProcedure", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("mgmtAuxEndBreak: opsWriteProcedure");
  });

  it("mgmtAuxAgents listing endpoint exists on opsReadProcedure", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("mgmtAuxAgents: opsReadProcedure");
  });

  it("mgmtAux endpoints verify agent has mustLogAux flag", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("Agent is not flagged for management AUX.");
  });

  it("mgmtAuxClockIn prevents double clock-in", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("Agent already has an open shift.");
  });

  it("mgmtAuxStartBreak prevents double break", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("Agent already has an open break.");
  });

  // --- Client: ManagementAux page ---
  it("ManagementAux page exists and imports trpc", () => {
    const ui = read("client/src/pages/ManagementAux.tsx");
    expect(ui).toContain('import { trpc } from "@/lib/trpc"');
    expect(ui).toContain("trpc.timeTracking.mgmtAuxAgents.useQuery()");
  });

  it("ManagementAux page has clock in/out mutations", () => {
    const ui = read("client/src/pages/ManagementAux.tsx");
    expect(ui).toContain("trpc.timeTracking.mgmtAuxClockIn.useMutation");
    expect(ui).toContain("trpc.timeTracking.mgmtAuxClockOut.useMutation");
  });

  it("ManagementAux page has break start/end mutations", () => {
    const ui = read("client/src/pages/ManagementAux.tsx");
    expect(ui).toContain("trpc.timeTracking.mgmtAuxStartBreak.useMutation");
    expect(ui).toContain("trpc.timeTracking.mgmtAuxEndBreak.useMutation");
  });

  it("ManagementAux page supports break type selection", () => {
    const ui = read("client/src/pages/ManagementAux.tsx");
    expect(ui).toContain('"break"');
    expect(ui).toContain('"meeting"');
    expect(ui).toContain('"coaching"');
    expect(ui).toContain('"prayer"');
    expect(ui).toContain('"other"');
  });

  // --- Client: Route & sidebar ---
  it("App.tsx has ManagementAux route", () => {
    const app = read("client/src/App.tsx");
    expect(app).toContain('path="/management-aux"');
    expect(app).toContain("ManagementAux");
  });

  it("DashboardLayout has Management AUX sidebar entry", () => {
    const dash = read("client/src/components/DashboardLayout.tsx");
    expect(dash).toContain('"Management AUX"');
    expect(dash).toContain('"/management-aux"');
  });

  it("ROLE_PATHS grants management-aux to manager, hr, ops_manager but not finance/team_lead", () => {
    const roleTabs = read("client/src/lib/roleTabs.ts");
    // manager gets it via EVERYTHING_BUT_SETTINGS which contains /management-aux
    expect(roleTabs).toContain('"/management-aux"');
    // hr and ops_manager explicitly have it
    const hrLine = roleTabs.split("\n").find(l => l.trimStart().startsWith("hr:"));
    expect(hrLine).toContain("/management-aux");
    // ops_manager entry may span multiple lines — extract from "ops_manager:" to the next role line
    const opsStart = roleTabs.indexOf("ops_manager:");
    const opsBlock = roleTabs.slice(opsStart, roleTabs.indexOf("],", opsStart) + 2);
    expect(opsBlock).toContain("/management-aux");
    // finance and team_lead do NOT have it
    const finLine = roleTabs.split("\n").find(l => l.trimStart().startsWith("finance:"));
    expect(finLine).not.toContain("/management-aux");
    const tlLine = roleTabs.split("\n").find(l => l.trimStart().startsWith("team_lead:"));
    expect(tlLine).not.toContain("/management-aux");
  });

  // --- Client: Operations.tsx mustLogAux toggle ---
  it("Operations.tsx has setMustLogAux mutation hook", () => {
    const ops = read("client/src/pages/Operations.tsx");
    expect(ops).toContain("trpc.timeTracking.setMustLogAux.useMutation");
  });

  it("Operations.tsx mustLogAux checkbox uses the mutation hook (not inline trpc cast)", () => {
    const ops = read("client/src/pages/Operations.tsx");
    // Should use the hook, not an inline cast
    expect(ops).toContain("setMustLogAux.mutate({");
    // Should NOT have the old inline cast pattern
    expect(ops).not.toContain("(trpc as Record<string,unknown>");
  });

  it("mustLogAux checkbox is disabled while mutation is pending", () => {
    const ops = read("client/src/pages/Operations.tsx");
    expect(ops).toContain('disabled={!canDo("timeTracking.setMustLogAux") || setMustLogAux.isPending}'); // Batch 67: also off for a role that may not use it
  });
});
