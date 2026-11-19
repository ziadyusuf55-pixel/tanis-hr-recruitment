import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import type { User } from "../../drizzle/schema";
import { sdk } from "./sdk";
import { resolveAgentSession, type AgentSession } from "./agentAuth";

export type TrpcContext = {
  req: CreateExpressContextOptions["req"];
  res: CreateExpressContextOptions["res"];
  /** Hub (Google/OAuth) staff login, or null. */
  user: User | null;
  /** Agent-portal session — already checked for signature, revocation, status and demo flag. */
  agent: AgentSession | null;
};

export async function createContext(
  opts: CreateExpressContextOptions
): Promise<TrpcContext> {
  let user: User | null = null;

  try {
    user = await sdk.authenticateRequest(opts.req);
  } catch (error) {
    // Authentication is optional for public procedures.
    user = null;
  }

  // A BD teammate is identified by a bd_users link, not only by users.role. If their Hub role is still
  // the unassigned default, treat them as role "bd" for this request so the staff gate lets them in.
  // F01: "viewer" is the REVOKED state (removeUser / explicit demotion) and is never promoted.
  if (user && user.role === "user") {
    try {
      const { getDb } = await import("../db");
      const db = await getDb();
      if (db) {
        const { bdUsers } = await import("../../drizzle/schema");
        const { eq, and } = await import("drizzle-orm");
        const [link] = await db.select({ id: bdUsers.id }).from(bdUsers)
          .where(and(eq(bdUsers.openId, user.openId), eq(bdUsers.active, true))).limit(1);
        if (link) user = { ...user, role: "bd" };
      }
    } catch { /* leave role as-is */ }
  }

  // Ordinary workforce agents must never gain Hub staff access through a
  // stale/manual OAuth role assignment. A promoted agent is deliberately
  // changed to a management employeeType and gets promotedAt, so legitimate
  // managers continue to work while agent-only accounts remain portal-only.
  // Audit 18 Nov 2026 (A03): the owner is never demoted by this safety net — an agent record carrying the
  // owner's email (a typo, or a deliberate edit by anyone who can edit agents) used to lock the owner out.
  if (user && user.role !== "user" && user.role !== "viewer" && user.role !== "owner" && user.email) {
    try {
      const { getDb } = await import("../db");
      const db = await getDb();
      if (db) {
        const { workforceAgents } = await import("../../drizzle/schema");
        const { and, eq, isNull, or } = await import("drizzle-orm");
        const [ordinaryAgent] = await db.select({ traineeCode: workforceAgents.traineeCode })
          .from(workforceAgents)
          .where(and(
            eq(workforceAgents.employeeType, "agent"),
            isNull(workforceAgents.promotedAt),
            or(
              eq(workforceAgents.email, user.email),
              eq(workforceAgents.openId, user.openId),
            ),
          ))
          .limit(1);
        if (ordinaryAgent) {
          user = { ...user, role: "user" };
        }
      }
    } catch { /* procedure guards remain authoritative if the check is unavailable */ }
  }

  // Resolve (and, if revoked/inactive, strip) the agent cookie exactly once per request.
  let agent: AgentSession | null = null;
  try {
    agent = await resolveAgentSession(opts.req);
  } catch {
    agent = null;
  }

  return {
    req: opts.req,
    res: opts.res,
    user,
    agent,
  };
}
