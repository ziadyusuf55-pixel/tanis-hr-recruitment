import { portalKindForHost, AGENT_PORTAL_ORIGIN, isAgentPath, type PortalKind } from "@shared/portalHost";

/** Which link the browser is on: "agent" (hub.tanis-eg.com), "admin" (admin.tanis-eg.com) or "both". */
export const portalKind: PortalKind =
  typeof window === "undefined" ? "both" : portalKindForHost(window.location.hostname);

/** Where an expired / missing session should go on this link. */
export function signInPathFor(kind: PortalKind, path: string): "agent-login" | "staff-oauth" {
  if (kind === "agent") return "agent-login";
  if (kind === "admin") return "staff-oauth";
  return isAgentPath(path) ? "agent-login" : "staff-oauth";
}

export { AGENT_PORTAL_ORIGIN, isAgentPath };
