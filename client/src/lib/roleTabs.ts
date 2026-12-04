// Central tab-level permissions — the single source of truth for BOTH the sidebar
// (what's visible) and the router (what's reachable).  → client/src/lib/roleTabs.ts
//
// Batch 24: per-user permissions. Owner bypasses everything.
// Everyone else needs explicit permissions:
//   ["*"] = full access (role-based, backward compat)
//   ["/payroll", "/requests", ...] = only those paths
//   null = locked out
//   undefined / not passed = backward compat (uses ROLE_PATHS)

export type AppRole =
  | "owner" | "admin"
  | "manager"
  | "hr" | "ops_manager" | "team_lead" | "finance" | "bd" | "it" | "office_admin"
  | "user" | "viewer";

// ── Path groups ──────────────────────────────────────────────────
const OPERATIONS = ["/operations", "/former-agents", "/adherence", "/quality", "/coaching-admin", "/client-logouts", "/cycle-tracker", "/ot", "/performance", "/client-feedback"];
const MONEY      = ["/payroll", "/commission", "/payment-preferences", "/advances"];
const HR_NO_MONEY = ["/candidates", "/performance-reports", "/agent-profiles", "/leave-management", "/academy", "/contracts", "/former-agents", "/warnings"];
const HR_TABS    = [...HR_NO_MONEY, ...MONEY, "/all-documents", "/coaching-admin", "/management-profiles", "/appraisals"];
const EXTRAS     = ["/requests", "/training"];
const EVERYTHING_BUT_SETTINGS = [
  "/", ...OPERATIONS, ...HR_TABS, ...EXTRAS, "/business-development", "/clients", "/my-profile",
  "/time-tracking", "/management-aux",
];

// ── Role-based path mapping (backward compat + MODULE_GROUPS seed) ────
export const ROLE_PATHS: Record<string, string[]> = {
  admin: [...EVERYTHING_BUT_SETTINGS, "/settings"],
  manager: EVERYTHING_BUT_SETTINGS,
  hr: ["/", ...HR_TABS, "/requests", "/training", "/business-development", "/my-profile", "/time-tracking", "/management-aux"],
  ops_manager: ["/", ...OPERATIONS, "/performance-reports", "/clients", "/training", "/requests", "/business-development", "/my-profile", "/time-tracking", "/management-aux", "/leave-management", "/agent-profiles", "/warnings"],
  team_lead: ["/", ...OPERATIONS, ...HR_NO_MONEY, ...EXTRAS, "/business-development", "/my-profile", "/time-tracking"],
  finance: ["/", ...OPERATIONS, ...MONEY, "/coaching-admin", "/my-profile", "/time-tracking"],
  bd: ["/business-development", ...OPERATIONS, "/my-profile"],
  // Batch 38 (owner decision 23 Nov 2026): IT is a label for a person, not a set of responsibilities.
  it: ["/my-profile", "/management-aux"],
  // Batch 60 (owner decision 3 Dec 2026): office support staff ("Admin") sign in to see their own profile,
  // appraisals and leave — nothing else. The Hub opens in Arabic for them.
  office_admin: ["/my-profile"],
};

// ── Module groups for the Settings UI ────────────────────────────
export const MODULE_GROUPS = [
  { key: "dashboard",   label: "Dashboard",            paths: ["/"] },
  { key: "operations",  label: "Operations",           paths: [...OPERATIONS, "/management-aux"] },
  { key: "hr",          label: "HR & Recruitment",     paths: ["/candidates", "/performance-reports", "/agent-profiles", "/leave-management", "/academy", "/contracts", "/all-documents", "/warnings", "/management-profiles", "/appraisals"] },
  { key: "payroll",     label: "Payroll & Finance",    paths: MONEY },
  { key: "time",        label: "Time Tracking",        paths: ["/time-tracking"] },
  { key: "requests",    label: "Requests & Training",  paths: ["/requests", "/training"] },
  { key: "bd",          label: "Business Development", paths: ["/business-development"] },
  { key: "clients",     label: "Clients",              paths: ["/clients"] },
  { key: "settings",    label: "Settings",             paths: ["/settings"] },
  { key: "profile",     label: "My Profile",           paths: ["/my-profile"] },
] as const;

export const ALL_MODULE_PATHS: string[] = MODULE_GROUPS.flatMap(g => [...g.paths]);

// ── Access checks ────────────────────────────────────────────────

/** Owner always has full access. Others need ["*"] in their permissions. */
export function isFullAccess(role?: string | null, permissions?: string[] | null): boolean {
  if (role === "owner") return true;
  // Explicit permissions array with wildcard
  if (Array.isArray(permissions) && permissions.includes("*")) return true;
  // Backward compat: no permissions param and admin role
  if (permissions === undefined && role === "admin") return true;
  return false;
}

export function hasAnyAccess(role?: string | null, permissions?: string[] | null): boolean {
  if (role === "owner") return true;
  if (Array.isArray(permissions) && permissions.length > 0) return true;
  if (permissions === null) return false; // explicitly locked out
  // Backward compat: no permissions param → check ROLE_PATHS
  if (permissions === undefined && role) {
    return Array.isArray(ROLE_PATHS[role]) && ROLE_PATHS[role].length > 0;
  }
  return false;
}

/** Can this user open this path? */
export function canAccessPath(role: string | null | undefined, pathStr: string, permissions?: string[] | null): boolean {
  if (role === "owner") return true;

  // Explicit permissions array
  if (Array.isArray(permissions)) {
    if (permissions.includes("*")) return true;
    return permissions.some((p) =>
      p === "/" ? pathStr === "/" : pathStr === p || pathStr.startsWith(p + "/"),
    );
  }

  // Explicitly locked out
  if (permissions === null) return false;

  // Backward compat: permissions not passed → use ROLE_PATHS
  if (role === "admin") return true;
  const allowed = (role && ROLE_PATHS[role]) || [];
  return allowed.some((p) =>
    p === "/" ? pathStr === "/" : pathStr === p || pathStr.startsWith(p + "/"),
  );
}

/** Where to send someone who lands on a page they can't open. */
export function firstAllowedPath(role?: string | null, permissions?: string[] | null): string {
  if (isFullAccess(role, permissions)) return "/";
  if (Array.isArray(permissions) && permissions.length > 0) {
    if (permissions.includes("*")) return "/";
    return permissions[0] ?? "/";
  }
  if (permissions === undefined && role) {
    const allowed = ROLE_PATHS[role] || [];
    return allowed[0] ?? "/";
  }
  return "/";
}

/** Batch 60: pages that already list employees — the frame's search box is for people who can open one of them.
 *  Must match EMPLOYEE_LIST_PAGES in server/_core/modulePermissions.ts (a test compares the two). */
export const EMPLOYEE_LIST_PAGES: readonly string[] = ["/operations", "/agent-profiles", "/management-profiles", "/former-agents", "/payroll", "/leave-management", "/warnings", "/time-tracking"];
export function canSearchEmployees(role?: string | null, permissions?: string[] | null): boolean {
  return EMPLOYEE_LIST_PAGES.some(p => canAccessPath(role, p, permissions));
}

// ── Labels ───────────────────────────────────────────────────────

export const ROLE_LABELS: Record<string, string> = {
  owner: "Owner",
  admin: "System admin",
  manager: "Manager",
  hr: "HR",
  ops_manager: "Ops Manager",
  team_lead: "Team Lead",
  finance: "Finance",
  bd: "Business Dev",
  it: "IT",
  office_admin: "Admin (office support)",
  user: "Unassigned",
  viewer: "No access",
};

/** Roles an owner can assign from Settings. */
export const ASSIGNABLE_ROLES: AppRole[] = [
  "owner", "admin", "manager", "hr", "ops_manager", "team_lead", "finance", "bd", "it", "office_admin", "viewer",
];

/** Plain-English summary for Settings. */
export const ROLE_SUMMARY: Record<string, string> = {
  owner: "Everything — cannot be restricted",
  admin: "Full technical access — passes every permission check. Give it rarely.",
  manager: "The pages ticked for them below",
  hr: "The pages ticked for them below",
  ops_manager: "The pages ticked for them below",
  team_lead: "The pages ticked for them below",
  finance: "The pages ticked for them below",
  bd: "The pages ticked for them below",
  it: "My Profile and Management AUX only, unless you tick more below",
  office_admin: "My Profile only (their own details, appraisals, leave and payslip), in Arabic — unless you tick more below",
  viewer: "Locked out",
  user: "Locked out — waiting for access",
};

/** Batch 38: names for the POSITION on an employee record (not the Hub role). "Admin" here is office support
 *  staff (Batch 60: a Hub login that opens My Profile only); the powerful Hub role is shown as "System admin". */
export const EMPLOYEE_TYPE_LABELS: Record<string, string> = {
  agent: "Agent",
  team_lead: "Team Lead",
  manager: "Manager",
  hr: "HR",
  ops_manager: "Ops Manager",
  finance: "Finance",
  it: "IT",
  office_admin: "Admin (office support)",
  admin: "System admin",
};

// ── Batch 42 (Settings audit S09): page-by-page access ────────────────────────
/** The name each page has in the menu. */
export const PAGE_LABELS: Record<string, string> = {
  "/": "Dashboard",
  "/operations": "Agents", "/former-agents": "Former Agents", "/adherence": "Adherence Log", "/quality": "Quality Log",
  "/coaching-admin": "Coaching", "/client-logouts": "Client Logouts", "/cycle-tracker": "Cycle Tracker", "/ot": "Overtime",
  "/performance": "Performance", "/management-aux": "Management AUX",
  "/candidates": "Recruitment", "/performance-reports": "Performance Reports", "/agent-profiles": "Agent Profiles",
  "/leave-management": "Leave Management", "/academy": "Tanis Academy", "/contracts": "Contracts",
  "/all-documents": "Documents", "/warnings": "Warnings", "/management-profiles": "Management Profiles", "/appraisals": "Appraisals",
  "/client-feedback": "Client Feedback",
  "/payroll": "Salary (Payroll)", "/commission": "Commission", "/payment-preferences": "Payment Preferences", "/advances": "Salary Advances",
  "/time-tracking": "Time Tracking", "/requests": "Requests", "/training": "Training",
  "/business-development": "Business Development", "/clients": "Clients", "/settings": "Settings", "/my-profile": "My Profile",
};

/** Everyone keeps My Profile: it is their landing page and where their own payslip is. */
export const ALWAYS_ON_PAGE = "/my-profile";

function expand(perms: readonly string[]): string[] {
  return perms.includes("*") ? [...ALL_MODULE_PATHS] : perms.filter(p => p !== "*");
}
function finish(list: string[]): string[] {
  const out = Array.from(new Set(list));
  if (!out.includes(ALWAYS_ON_PAGE)) out.push(ALWAYS_ON_PAGE);
  return out;
}
/** Tick or untick ONE page. Unticking from full access turns it into "every page except this one". */
export function togglePage(perms: readonly string[], path: string, on: boolean): string[] {
  const cur = expand(perms);
  return finish(on ? [...cur, path] : cur.filter(p => p !== path));
}
/** Tick or untick every page of a group. */
export function toggleGroup(perms: readonly string[], paths: readonly string[], on: boolean): string[] {
  const cur = expand(perms);
  return finish(on ? [...cur, ...paths] : cur.filter(p => !paths.includes(p)));
}
/** How much of a group someone holds — "some" is shown as a half tick, never as unticked. */
export function groupState(perms: readonly string[], paths: readonly string[]): "all" | "some" | "none" {
  if (perms.includes("*")) return "all";
  const held = paths.filter(p => perms.includes(p)).length;
  return held === 0 ? "none" : held === paths.length ? "all" : "some";
}
