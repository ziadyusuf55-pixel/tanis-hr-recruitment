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
  | "hr" | "ops_manager" | "team_lead" | "finance" | "bd"
  | "user" | "viewer";

// ── Path groups ──────────────────────────────────────────────────
const OPERATIONS = ["/operations", "/former-agents", "/adherence", "/quality", "/coaching-admin", "/client-logouts", "/cycle-tracker", "/ot", "/performance"];
const MONEY      = ["/payroll", "/commission", "/payment-preferences", "/advances"];
const HR_NO_MONEY = ["/candidates", "/performance-reports", "/agent-profiles", "/leave-management", "/academy", "/contracts", "/former-agents", "/warnings"];
const HR_TABS    = [...HR_NO_MONEY, ...MONEY, "/all-documents", "/coaching-admin"];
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
};

// ── Module groups for the Settings UI ────────────────────────────
export const MODULE_GROUPS = [
  { key: "dashboard",   label: "Dashboard",            paths: ["/"] },
  { key: "operations",  label: "Operations",           paths: [...OPERATIONS, "/management-aux"] },
  { key: "hr",          label: "HR & Recruitment",     paths: ["/candidates", "/performance-reports", "/agent-profiles", "/leave-management", "/academy", "/contracts", "/all-documents", "/warnings"] },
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

// ── Labels ───────────────────────────────────────────────────────

export const ROLE_LABELS: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  manager: "Manager",
  hr: "HR",
  ops_manager: "Ops Manager",
  team_lead: "Team Lead",
  finance: "Finance",
  bd: "Business Dev",
  user: "Unassigned",
  viewer: "No access",
};

/** Roles an owner can assign from Settings. */
export const ASSIGNABLE_ROLES: AppRole[] = [
  "owner", "admin", "manager", "hr", "ops_manager", "team_lead", "finance", "bd", "viewer",
];

/** Plain-English summary for Settings. */
export const ROLE_SUMMARY: Record<string, string> = {
  owner: "Everything — cannot be restricted",
  admin: "Determined by module permissions below",
  manager: "Determined by module permissions below",
  hr: "Determined by module permissions below",
  ops_manager: "Determined by module permissions below",
  team_lead: "Determined by module permissions below",
  finance: "Determined by module permissions below",
  bd: "Determined by module permissions below",
  viewer: "Locked out",
  user: "Locked out — waiting for access",
};
