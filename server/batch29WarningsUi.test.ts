import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALL_MODULE_PATHS,
  MODULE_GROUPS,
  ROLE_PATHS,
  canAccessPath,
  firstAllowedPath,
  hasAnyAccess,
  isFullAccess,
} from "../client/src/lib/roleTabs";

// Only pure frontend helpers and source are loaded; no router or database imports.
const source = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
const warnings = source("client/src/pages/WarningsAdmin.tsx");
// Batch 59: the issue form (date, type, Quantum violation, reason) moved into one shared component.
const issueForm = source("client/src/components/IssueWarningForm.tsx");
const operations = source("client/src/pages/Operations.tsx");
const roleTabs = source("client/src/lib/roleTabs.ts");

function between(text: string, start: string, end: string): string {
  const startIndex = text.indexOf(start);
  const endIndex = text.indexOf(end, startIndex + start.length);
  expect(startIndex, `missing source marker: ${start}`).toBeGreaterThanOrEqual(0);
  expect(endIndex, `missing source marker: ${end}`).toBeGreaterThan(startIndex);
  return text.slice(startIndex, endIndex);
}

const writerRoles = ["admin", "manager", "hr", "ops_manager", "team_lead"];
const otherRoles = ["finance", "bd", "user", "viewer", "unknown"];

describe("Batch 29 warnings module access", () => {
  it("registers warnings exactly once in HR and in the computed module path list", () => {
    expect(MODULE_GROUPS.filter(group => group.paths.some(path => path === "/warnings")).map(group => group.key)).toEqual(["hr"]);
    expect(ALL_MODULE_PATHS.filter(path => path === "/warnings")).toHaveLength(1);
    expect(ALL_MODULE_PATHS).toEqual(MODULE_GROUPS.flatMap(group => [...group.paths]));
    expect(roleTabs).toContain("ALL_MODULE_PATHS: string[] = MODULE_GROUPS.flatMap");
  });

  it("gives exactly one warnings default to each existing reader/writer role", () => {
    for (const role of writerRoles) {
      expect(ROLE_PATHS[role].filter(path => path === "/warnings"), role).toHaveLength(1);
      expect(canAccessPath(role, "/warnings"), role).toBe(true);
      expect(canAccessPath(role, "/warnings/123"), role).toBe(true);
    }
    // This uses exact keys: ops_manager must not be mistaken for manager.
    expect(ROLE_PATHS.manager.filter(path => path === "/warnings")).toHaveLength(1);
    expect(ROLE_PATHS.ops_manager.filter(path => path === "/warnings")).toHaveLength(1);
  });

  it("does not widen finance, BD, unassigned, removed, or unknown role defaults", () => {
    for (const role of otherRoles) {
      expect(ROLE_PATHS[role] ?? [], role).not.toContain("/warnings");
      expect(canAccessPath(role, "/warnings"), role).toBe(false);
    }
    expect(canAccessPath(null, "/warnings")).toBe(false);
    expect(canAccessPath(undefined, "/warnings")).toBe(false);
  });

  it("keeps team lead HR warnings access without granting money or settings defaults", () => {
    expect(ROLE_PATHS.team_lead).toContain("/warnings");
    for (const path of ["/payroll", "/commission", "/payment-preferences", "/advances", "/settings", "/all-documents", "/management-aux"]) {
      expect(canAccessPath("team_lead", path), path).toBe(false);
    }
  });

  it("explicit null permissions lock out every non-owner despite its role default", () => {
    for (const role of [...writerRoles, ...otherRoles]) {
      expect(canAccessPath(role, "/warnings", null), role).toBe(false);
      expect(hasAnyAccess(role, null), role).toBe(false);
      expect(isFullAccess(role, null), role).toBe(false);
    }
  });

  it("owner keeps the established bypass even for null and empty permissions", () => {
    for (const permissions of [null, [], undefined]) {
      expect(canAccessPath("owner", "/warnings", permissions)).toBe(true);
      expect(hasAnyAccess("owner", permissions)).toBe(true);
      expect(isFullAccess("owner", permissions)).toBe(true);
    }
  });

  it("explicit empty permissions do not fall back to role paths", () => {
    for (const role of writerRoles) {
      expect(canAccessPath(role, "/warnings", []), role).toBe(false);
      expect(hasAnyAccess(role, []), role).toBe(false);
      expect(isFullAccess(role, []), role).toBe(false);
    }
  });

  it("wildcards preserve existing helper access semantics without modifying defaults", () => {
    for (const role of [...writerRoles, ...otherRoles]) {
      expect(canAccessPath(role, "/warnings", ["*"]), role).toBe(true);
      expect(hasAnyAccess(role, ["*"]), role).toBe(true);
      expect(isFullAccess(role, ["*"]), role).toBe(true);
    }
    expect(ROLE_PATHS.finance).not.toContain("/warnings");
    expect(ROLE_PATHS.bd).not.toContain("/warnings");
  });

  it("explicit path membership overrides fallback and respects path boundaries", () => {
    expect(canAccessPath("hr", "/warnings", ["/requests"])).toBe(false);
    expect(canAccessPath("admin", "/warnings", ["/requests"])).toBe(false);
    expect(canAccessPath("finance", "/warnings", ["/warnings"])).toBe(true);
    expect(canAccessPath("finance", "/warnings/123", ["/warnings"])).toBe(true);
    expect(canAccessPath("finance", "/warnings-other", ["/warnings"])).toBe(false);
    expect(canAccessPath("hr", "/warnings", ["/"])).toBe(false);
    expect(canAccessPath("hr", "/", ["/"])).toBe(true);
  });

  it("only undefined permissions use existing fallback/full-access/landing behavior", () => {
    expect(isFullAccess("admin", undefined)).toBe(true);
    expect(isFullAccess("hr", undefined)).toBe(false);
    expect(hasAnyAccess("hr", undefined)).toBe(true);
    expect(hasAnyAccess("viewer", undefined)).toBe(false);
    expect(firstAllowedPath("hr", ["/warnings", "/requests"])).toBe("/warnings");
    expect(firstAllowedPath("admin", ["/requests"])).toBe("/requests");
    expect(firstAllowedPath("hr", undefined)).toBe(ROLE_PATHS.hr[0]);
    expect(firstAllowedPath("hr", null)).toBe("/");
  });
});

describe("Batch 29 existing WarningsAdmin action visibility and states", () => {
  it("uses useAuth role and path access rather than treating wildcard as a mutation role", () => {
    expect(warnings).toContain('import { useAuth } from "@/_core/hooks/useAuth"');
    expect(warnings).toContain('const role = user?.role ?? ""');
    expect(warnings).toContain('canAccessPath(role, "/warnings", permissions)');
    expect(warnings).toContain('value.every(path => typeof path === "string")');
    expect(warnings).toContain("rawPermissions === undefined || rawPermissions === null || isPathPermissions(rawPermissions)");
    expect(warnings).toContain("? rawPermissions : null");
    const policy = between(warnings, "const canIssueWarnings =", "const utils =");
    expect(policy).toContain('["owner", "admin", "hr", "manager", "ops_manager", "team_lead"].includes(role)');
    expect(policy).toContain('canDeleteWarnings = canIssueWarnings && ["owner", "admin"].includes(role)');
    expect(policy).not.toMatch(/finance|"bd"|isFullAccess|permissions\.includes/);
  });

  it("gates both the issue launcher and the existing form", () => {
    expect(warnings).toMatch(/\{canIssueWarnings && \(\s*<Button className="gap-1.5" onClick/);
    expect(warnings).toContain("{canIssueWarnings && showForm && (");
    expect(warnings).toContain("onClick={() => setShowForm(!showForm)}");
  });

  it("only renders delete for owner/admin and prevents duplicate deletes", () => {
    const action = between(warnings, "{canDeleteWarnings && (", "<Trash2");
    expect(action).toContain('disabled={!canDo("warnings.delete") || deleteMut.isPending}'); // Batch 67
    expect(action).toContain("if (!canDeleteWarnings || deleteMut.isPending) return;");
    expect(action).toContain('if (confirm("Delete this warning?")) deleteMut.mutate({ id: w.id })');
    expect(action).toContain("aria-label=");
  });

  it("freezes the form and its submission while an issue is pending", () => {
    expect(issueForm).toContain("<fieldset disabled={issue.isPending}");
    expect(issueForm).toContain('disabled={!canDo("warnings.issue") || !ready || issue.isPending}'); // Batch 67
    expect(issueForm).toContain("const ready = !!traineeCode && dateOk && reason.trim().length >= 10");
    expect(issueForm).toContain('{issue.isPending ? "Issuing…" : "Issue Warning"}');
    expect(warnings).toContain("{form.traineeCode && (");
  });

  it("infers form/type contracts, preserves nullable query inference, and avoids casts", () => {
    expect(warnings).toContain('inferRouterInputs<AppRouter>["warnings"]["issue"]');
    expect(warnings).toContain('type WarningType = WarningIssueInput["warningType"]');
    expect(warnings).toContain("useState<WarningForm>(EMPTY_FORM)");
    expect(warnings).toContain("const filtered = warnings.filter");
    expect(warnings).toContain("agents.filter(a => a.isActive)");
    expect(issueForm).toContain("(Object.keys(WARNING_KIND_LABEL) as WarningKind[]).map");
    expect(warnings).not.toMatch(/\bas\s+(?:any|unknown|string|WarningRow|Array|"verbal")\b/);
    expect(warnings).not.toContain("type WarningRow");
    expect(warnings).toContain('(w.agentName ?? "").toLowerCase()');
    expect(warnings).toContain('(w.agentAlias ?? "").toLowerCase()');
    expect(warnings).toContain('w.issuedBy ?? "—"');
  });

  it("keeps the draft on failure and closes the form only after successful issuance", () => {
    const mutation = between(issueForm, "const issue = trpc.warnings.issue.useMutation", "const kpiNumber");
    expect(mutation).toContain("utils.warnings.invalidate();");
    expect(mutation.indexOf("onDone();")).toBeLessThan(mutation.indexOf("onError:"));
    expect(mutation.slice(mutation.indexOf("onError:"))).not.toContain("onDone");
    expect(mutation.slice(mutation.indexOf("onError:"))).not.toContain("setReason");
    expect(warnings).toContain("onDone={() => { setShowForm(false); setForm(EMPTY_FORM); }}");
    expect(issueForm).toContain("note: note.trim() || undefined");
  });

  it("does not query warning data for unauthorized roles or agent choices for a closed form", () => {
    expect(warnings).toContain("trpc.warnings.listAll.useQuery(undefined, { enabled: canIssueWarnings })");
    expect(warnings).toContain("trpc.workforce.list.useQuery({}, { enabled: canIssueWarnings && showForm })");
    expect(warnings).toContain("disabled={agentsLoading || !!agentsError}");
    expect(warnings).toContain("Unable to load agents: {agentsError.message}");
  });

  it("renders access/query errors before empty warnings and offers a pending-safe retry", () => {
    const list = between(warnings, "{/* Warning List */}", "{filtered.map");
    expect(list.indexOf("!canIssueWarnings ?")).toBeLessThan(list.indexOf("filtered.length === 0 ?"));
    expect(list.indexOf("warningsError ?")).toBeLessThan(list.indexOf("filtered.length === 0 ?"));
    expect(list).toContain("You do not have access to warnings.");
    expect(list).toContain("Unable to load warnings: {warningsError.message}");
    expect(list).toContain('disabled={warningsFetching} onClick={() => refetchWarnings()}>Retry');
    expect(list).toContain('search ? "No warnings match your search." : "No warnings have been issued yet."');
  });

  it("preserves the existing five warning types and agent/type/reason search", () => {
    for (const type of ["verbal", "written", "final", "investigation", "deduction"]) {
      expect(between(issueForm, "export const WARNING_KIND_LABEL", "};")).toContain(`${type}:`);
    }
    const search = between(warnings, "const filtered =", "\n  return (");
    for (const field of ["agentName", "agentAlias", "traineeCode", "reason", "warningType"]) {
      expect(search).toContain(`w.${field}`);
    }
  });
});

describe("Batch 29 Operations team filtering", () => {
  it("uses a typed nullable team ID instead of a Record cast", () => {
    const agentType = between(operations, "type WorkforceAgent =", "type ForecastDay =");
    expect(agentType).toContain("teamId?: number | null;");
    // Batch 32: "none" selects agents with no team.
    // Batch 50: one shared test — the table, the campaign cards and the totals all follow the picked team.
    expect(operations).toContain("const matchesTeam = inShownTeam(a);");
    expect(operations).toContain(': String(a.teamId ?? "") === teamFilter;');
    expect(operations).not.toContain('String((a as Record<string, unknown>).teamId');
  });

  it("places a controlled All Teams/actual-ID picker by the existing TL picker in the agents tab", () => {
    const controls = between(operations, "{/* Agents Tab */}", "{loadingAgents ?");
    expect(controls).toContain("value={tlFilter}");
    const picker = between(controls, 'aria-label="Filter by team"', "</select>");
    expect(picker).toContain("value={teamFilter}");
    expect(picker).toContain("onChange={e => setTeamFilter(e.target.value)}");
    expect(picker).toContain('<option value="all">All Teams</option>');
    expect(picker).toContain("<option key={team.id} value={String(team.id)}>{team.name}</option>");
    expect(picker).not.toContain("teamLeader");
  });

  it("reuses the client-scoped teams query and offers every active team of the client", () => {
    expect(operations).toContain('typeof clientFilter === "number" ? { clientId: clientFilter } : undefined');
    expect(operations.match(/trpc\.teams\.list\.useQuery/g)).toHaveLength(2); // Batch 50: + the New Campaign dialog's team picker
    // Batch 32: inactive teams are no longer offered.
    // Batch 41: a team belongs to the client and covers all its campaigns, so the campaign filter no longer hides it.
    expect(operations).toContain('teamsList.filter(team => team.isActive).map(team => (');
  });

  it("resets team selection when the client changes (a team spans the client's campaigns — Batch 41)", () => {
    expect(operations).toContain('useEffect(() => { setTeamFilter("all"); }, [clientFilter]);');
    expect(operations).toContain('const [teamFilter, setTeamFilter] = useState<string>("all")');
  });

  it("only clears a vanished team after a successful non-fetching teams query", () => {
    const reset = between(operations, "// The query's default empty array", "const { data: teamRoster");
    expect(reset).toContain('if (!teamsLoaded || teamsFetching || teamsError || teamFilter === "all" || teamFilter === "none") return;'); // Batch 32: "none" is not a team id
    expect(reset).toContain('if (!teamsList.some(team => String(team.id) === teamFilter)) setTeamFilter("all");');
    expect(reset).toContain("[teamsList, teamsLoaded, teamsFetching, teamsError, teamFilter]");
    expect(operations).toContain("isSuccess: teamsLoaded, isFetching: teamsFetching");
    expect(operations).toContain("disabled={!teamsLoaded || teamsFetching || !!teamsError}");
  });

  it("keeps team matching conjunctive with every existing agent filter", () => {
    const filter = between(operations, "const filteredAgents =", "// Former agents");
    expect(filter).toContain("return matchesSearch && matchesTL && matchesTeam && matchesStatus && matchesClient && matchesPosition;");
    expect(filter).toContain('if (status === "resigned" || status === "terminated" || status === "blacklisted") return false;');
    expect(filter).toContain('const matchesStatus = agentStatusFilter === "all" || status === agentStatusFilter;');
    expect(filter).toContain('const matchesClient = clientFilter === "all" || selectedCampaignId !== "all"');
    expect(filter).toContain("visibleCampaignIds.has(a.campaignId)");
    expect(filter).toContain('const matchesPosition = !positionMode || selectedPosition === "all"');
  });

  it("preserves highlight storage and row highlighting without using teams as TLs", () => {
    expect(operations).toContain('const urlHighlight = new URLSearchParams(searchStr).get("highlight")');
    expect(operations).toContain('sessionStorage.getItem("ops_highlight")');
    expect(operations).toContain("isHighlightMode && highlightCodes.has(agent.traineeCode)");
    expect(operations).toContain('const matchesTL = tlFilter === "all" || a.teamLeader === tlFilter;');
    expect(operations).toContain("value={tlFilter}");
    expect(operations).toContain("value={teamFilter}");
  });
});
