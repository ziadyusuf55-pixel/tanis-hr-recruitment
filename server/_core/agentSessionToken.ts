import jwt, { type JwtPayload } from "jsonwebtoken";
import { ENV } from "./env";

/** One login lasts 24 hours; password changes must retain its original deadline. */
export const AGENT_SESSION_MS = 24 * 60 * 60 * 1000;
export const AGENT_SESSION_SECONDS = AGENT_SESSION_MS / 1000;
export const AGENT_SESSION_VERSION = 1;

/** Missing deadlines (including old hand-built contexts) never start a new login. */
export function agentSessionRemainingMs(sessionDeadline?: number): number {
  if (!Number.isSafeInteger(sessionDeadline) || sessionDeadline! % 1000 !== 0) return 0;
  const remaining = sessionDeadline! - Date.now();
  return remaining > 0 && remaining <= AGENT_SESSION_MS ? remaining : 0;
}

/** Called only after signature verification. ALL unversioned legacy tokens are refused. */
export function getAgentSessionDeadline(payload: JwtPayload): number | null {
  const { iat, exp, sessionVersion, sessionDeadline } = payload;
  if (sessionVersion !== AGENT_SESSION_VERSION ||
      !Number.isSafeInteger(iat) || iat! <= 0 || iat! > Math.floor(Date.now() / 1000) ||
      typeof sessionDeadline !== "number" || !agentSessionRemainingMs(sessionDeadline) ||
      exp !== sessionDeadline / 1000 ||
      sessionDeadline <= iat! * 1000 || sessionDeadline > iat! * 1000 + AGENT_SESSION_MS) {
    return null;
  }
  return sessionDeadline;
}

/** Fresh iat is for revocation; exp and the signed deadline remain the original login's. */
export function signAgentSessionToken(
  identity: { candidateId: number; traineeCode: string },
  sessionDeadline: number,
  /** Batch 50: set ONLY by the owner's "Open their hub" — marks the session view-only (server/_core/ownerView.ts). */
  view?: { viewBy: string; viewByName?: string },
): string {
  const payload = {
    candidateId: identity.candidateId, traineeCode: identity.traineeCode,
    ...(view ? { viewBy: view.viewBy, viewByName: view.viewByName ?? "Owner" } : {}),
    type: "agent", sessionVersion: AGENT_SESSION_VERSION, sessionDeadline,
    iat: Math.floor(Date.now() / 1000), exp: sessionDeadline / 1000,
  };
  if (!getAgentSessionDeadline(payload)) throw new Error("Agent session has expired or has an invalid deadline");
  return jwt.sign(payload, ENV.cookieSecret);
}
