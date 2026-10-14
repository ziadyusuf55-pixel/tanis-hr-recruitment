/**
 * Batch 8 — separate links for agents and staff.
 *
 *   hub.tanis-eg.com   → AGENT portal only (no staff/admin login, staff session ignored)
 *   admin.tanis-eg.com → STAFF only (no agent login, agent session ignored)
 *   any other host     → "both" (the Manus *.manus.space link, localhost, previews) — unchanged
 *                         behaviour, kept on purpose as the emergency way in for the owner.
 *
 * One list, used by the browser (routing) AND the server (enforcement), so they can't disagree.
 */
export const AGENT_PORTAL_HOSTS = ["hub.tanis-eg.com"] as const;
export const ADMIN_PORTAL_HOSTS = ["admin.tanis-eg.com"] as const;
export const AGENT_PORTAL_ORIGIN = "https://hub.tanis-eg.com";
export const ADMIN_PORTAL_ORIGIN = "https://admin.tanis-eg.com";
/** Origins that are always ours (CORS / CSRF / OAuth state checks). */
export const PORTAL_ORIGINS = [AGENT_PORTAL_ORIGIN, ADMIN_PORTAL_ORIGIN] as const;

export type PortalKind = "agent" | "admin" | "both";

/** Normalise "Admin.Tanis-EG.com:443" → "admin.tanis-eg.com". */
export function normaliseHost(host: string | null | undefined): string {
  if (!host) return "";
  const h = host.split(",")[0]!.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1); // IPv6 literal
  return h.replace(/:\d+$/, "").replace(/\.$/, "");
}

export function portalKindForHost(host: string | null | undefined): PortalKind {
  const h = normaliseHost(host);
  if ((AGENT_PORTAL_HOSTS as readonly string[]).includes(h)) return "agent";
  if ((ADMIN_PORTAL_HOSTS as readonly string[]).includes(h)) return "admin";
  return "both";
}

/** Agent-portal pages (the SPA routes an agent uses). */
export function isAgentPath(path: string): boolean {
  return path === "/agent" || path.startsWith("/agent/");
}
