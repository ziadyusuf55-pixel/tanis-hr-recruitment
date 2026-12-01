/**
 * Agent-portal session resolution — the ONE place agent JWTs are verified.
 *
 * Every request's tRPC context calls `resolveAgentSession(req)` once. It:
 *   1. reads the `tanis_agent_session` cookie,
 *   2. verifies the JWT signature and `type === "agent"`,
 *   3. enforces `workforce_agents.sessionRevokedAt` (terminate / resign / reset),
 *   4. blocks terminal statuses (resigned/terminated/blacklisted) AND frozen agents
 *      (owner decision 18 Nov 2026); inactive and on-notice agents keep portal access,
 *   5. blocks demo/test accounts (`isDemo`) from the live portal,
 *   6. honours the global portal lock.
 *
 * When any check fails the cookie is REMOVED from `req.headers.cookie`, so the
 * legacy inline `getAgentCookieFromReq(ctx.req)` + `jwt.verify` call sites in
 * routers.ts all see "no cookie" and return UNAUTHORIZED / null. New code should
 * use `ctx.agent` or `requireAgent(ctx)` instead of re-verifying.
 *
 * Revocation lookups are cached per traineeCode for 15s to avoid one DB round
 * trip per request.
 */
import type { Request } from "express";
import jwt from "jsonwebtoken";
import { parse as parseCookieHeader } from "cookie";
import { TRPCError } from "@trpc/server";
import { ENV } from "./env";
import { agentSessionRemainingMs, getAgentSessionDeadline } from "./agentSessionToken";

export const AGENT_COOKIE = "tanis_agent_session";
export { AGENT_SESSION_MS, AGENT_SESSION_SECONDS } from "./agentSessionToken";
/** Statuses with NO portal access: the three terminal ones, plus frozen (owner decision 18 Nov 2026). */
export const NO_PORTAL_STATUSES: readonly string[] = ["resigned", "terminated", "blacklisted", "frozen"];

export type AgentSession = {
  candidateId: number;
  traineeCode: string;
  /** JWT issued-at in epoch ms */
  issuedAt: number;
  /** Signed original sign-in deadline in epoch ms; optional only for older hand-built test contexts. */
  sessionDeadline?: number;
  /** Batch 6 item 8: true until the agent sets their own password — enforced in the tRPC middleware. */
  mustChangePassword?: boolean;
  /** Batch 50: the owner's openId when this is an "Open their hub" session. Such a session is VIEW ONLY: every
   *  mutation and upload refuses it (server/_core/trpc.ts, httpGuards.ts). Absent on a real agent login. */
  viewOnlyBy?: string;
  viewOnlyByName?: string;
};

type AgentRow = {
  sessionRevokedAt: number | null; agentStatus: string | null; isDemo: boolean | null;
  /** workforce_agents.candidateId — null when the trainee has no workforce row yet */
  workforceCandidateId: number | null;
  /** agent_credentials.candidateId — the identity the login token was signed for */
  credentialCandidateId: number;
  mustChangePassword: boolean;
};
/** F04: a lookup either finds the row, proves it is MISSING, or FAILS (DB down). Only "found" is authorised. */
type AgentLookup = { kind: "found"; row: AgentRow } | { kind: "missing" } | { kind: "error" };
const REVOCATION_TTL_MS = 15_000;
const _agentCache = new Map<string, { lookup: AgentLookup; at: number }>();

/** Drop the cached row for one agent (call after terminate/resign/reset). */
export function invalidateAgentSessionCache(traineeCode?: string) {
  if (traineeCode) _agentCache.delete(traineeCode);
  else _agentCache.clear();
}

async function loadAgentRow(traineeCode: string): Promise<AgentLookup> {
  const hit = _agentCache.get(traineeCode);
  const now = Date.now();
  if (hit && now - hit.at < REVOCATION_TTL_MS) return hit.lookup;
  let lookup: AgentLookup;
  try {
    const { getDb } = await import("../db");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) return { kind: "error" }; // never cache an outage
    const { workforceAgents, agentCredentials } = await import("../../drizzle/schema");
    // The credential is the identity every agent token is signed for: no credential → no session.
    const [cred] = await db.select({ candidateId: agentCredentials.candidateId, mustChangePassword: agentCredentials.mustChangePassword })
      .from(agentCredentials).where(eq(agentCredentials.traineeCode, traineeCode)).limit(1);
    if (!cred) {
      lookup = { kind: "missing" };
    } else {
      // Trainees get credentials (Academy, training) BEFORE HR creates their workforce row.
      const [r] = await db
        .select({
          sessionRevokedAt: workforceAgents.sessionRevokedAt,
          agentStatus: workforceAgents.agentStatus,
          isDemo: workforceAgents.isDemo,
          candidateId: workforceAgents.candidateId,
        })
        .from(workforceAgents)
        .where(eq(workforceAgents.traineeCode, traineeCode))
        .limit(1);
      lookup = {
        kind: "found",
        row: {
          sessionRevokedAt: r?.sessionRevokedAt ?? null,
          agentStatus: r?.agentStatus ?? null,
          isDemo: r?.isDemo ?? false,
          workforceCandidateId: r ? r.candidateId : null,
          credentialCandidateId: cred.candidateId,
          mustChangePassword: !!cred.mustChangePassword,
        },
      };
    }
  } catch {
    return { kind: "error" }; // F04: fail CLOSED on DB errors (not cached, so it retries next request)
  }
  _agentCache.set(traineeCode, { lookup, at: now });
  return lookup;
}

/** Read the raw agent cookie off a request (no verification). */
export function readAgentCookie(req: { headers: { cookie?: string } }): string | undefined {
  if (!req.headers.cookie) return undefined;
  return parseCookieHeader(req.headers.cookie)[AGENT_COOKIE];
}

/** Remove the agent cookie from the incoming Cookie header so downstream code can't see it. */
function stripAgentCookie(req: { headers: { cookie?: string } }) {
  if (!req.headers.cookie) return;
  const parsed = parseCookieHeader(req.headers.cookie);
  delete parsed[AGENT_COOKIE];
  req.headers.cookie = Object.entries(parsed)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("; ");
}

/**
 * Verify + authorise the agent session on this request.
 * Returns the session, or null (and strips the cookie) when it is invalid,
 * revoked, inactive, demo, or the portal is locked.
 */
export async function resolveAgentSession(req: Request): Promise<AgentSession | null> {
  const token = readAgentCookie(req);
  if (!token) return null;

  // DB-backed lock (same source the admin toggle writes and /api/portal-status
  // reads) — the env-only check here used to let open sessions keep mutating
  // after an admin locked the portal. The cookie is KEPT: a lock is temporary,
  // the session resumes when the portal unlocks.
  {
    const { getPortalLock } = await import("./portalLock");
    const { locked } = await getPortalLock();
    if (locked) return null;
  }

  let payload: jwt.JwtPayload & { candidateId?: number; traineeCode?: string; type?: string; viewBy?: string; viewByName?: string };
  try {
    payload = jwt.verify(token, ENV.cookieSecret) as typeof payload;
  } catch {
    stripAgentCookie(req);
    return null;
  }
  if (payload.type !== "agent" || !payload.traineeCode || typeof payload.candidateId !== "number") {
    stripAgentCookie(req);
    return null;
  }

  const sessionDeadline = getAgentSessionDeadline(payload);
  // Unversioned tokens are legacy, even if issued only moments ago. Never infer a new deadline.
  if (sessionDeadline === null) {
    stripAgentCookie(req);
    return null;
  }
  const issuedAt = payload.iat! * 1000;
  const lookup = await loadAgentRow(payload.traineeCode);
  // F04: fail closed. A deleted workforce row revokes the session for good (cookie stripped);
  // a DB outage denies this request but KEEPS the cookie so the agent resumes once the DB is back.
  if (lookup.kind === "missing") {
    stripAgentCookie(req);
    return null;
  }
  if (lookup.kind === "error") {
    stripAgentCookie(req); // downstream legacy readers must not see it this request
    return null;
  }
  const row = lookup.row;
  {
    // Batch 6 item 8: token, credential and workforce row must describe the SAME person.
    if (row.credentialCandidateId !== payload.candidateId ||
        (row.workforceCandidateId != null && row.workforceCandidateId !== payload.candidateId)) {
      console.warn(`[agentAuth] identity mismatch for ${payload.traineeCode}: token=${payload.candidateId} credential=${row.credentialCandidateId} workforce=${row.workforceCandidateId}`);
      stripAgentCookie(req);
      return null;
    }
    // iat has SECOND precision while sessionRevokedAt has ms precision — a token
    // issued in the same second as the revocation (changePassword re-issues one
    // immediately after revoking) must count as issued AFTER it.
    if (row.sessionRevokedAt && issuedAt + 999 < row.sessionRevokedAt) {
      stripAgentCookie(req);
      return null;
    }
    // Terminal statuses and FROZEN agents lose portal access (owner decision 18 Nov 2026).
    // On-notice and inactive agents keep their login until the last working day.
    if (row.agentStatus && NO_PORTAL_STATUSES.includes(row.agentStatus)) {
      stripAgentCookie(req);
      return null;
    }
    // Demo/test agents (isDemo) may log in — the owner uses them to test the portal — but they are excluded
    // from every report and headcount. Set BLOCK_DEMO_AGENT_LOGIN=true to refuse them entirely.
    if (row.isDemo && process.env.BLOCK_DEMO_AGENT_LOGIN === "true") {
      stripAgentCookie(req);
      return null;
    }
  }

  if (!agentSessionRemainingMs(sessionDeadline)) {
    stripAgentCookie(req);
    return null;
  }
  // Batch 50: an owner's view-only session. It never forces (or allows) a password change.
  if (typeof payload.viewBy === "string" && payload.viewBy) {
    // Batch 56 (re-audit R29-02): the person viewing must STILL be the owner on every request. A view session
    // used to keep working for its 30 minutes after the viewer's owner access was taken away.
    if (!(await viewerIsStillOwner(payload.viewBy))) {
      stripAgentCookie(req);
      return null;
    }
    return { candidateId: payload.candidateId, traineeCode: payload.traineeCode, issuedAt, sessionDeadline, mustChangePassword: false, viewOnlyBy: payload.viewBy, viewOnlyByName: payload.viewByName ?? "Owner" };
  }
  return { candidateId: payload.candidateId, traineeCode: payload.traineeCode, issuedAt, sessionDeadline, mustChangePassword: lookup.row.mustChangePassword };
}

/** True only when this login exists right now and its role is "owner". Any doubt (no record, lookup failed) is a no. */
export async function viewerIsStillOwner(openId: string | null | undefined): Promise<boolean> {
  if (!openId) return false;
  try {
    const { getUserByOpenId } = await import("../db");
    const viewer = await getUserByOpenId(openId);
    return viewer?.role === "owner";
  } catch {
    return false;
  }
}

/** Throw UNAUTHORIZED unless the request carries a valid, non-revoked agent session. */
export function requireAgent(ctx: { agent: AgentSession | null }): AgentSession {
  if (!ctx.agent) throw new TRPCError({ code: "UNAUTHORIZED", message: "Agent login required" });
  return ctx.agent;
}
