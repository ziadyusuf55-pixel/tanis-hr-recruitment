/**
 * Batch 50 (owner decision 27 Nov 2026) — "Open their hub": the OWNER opens any employee's portal to see exactly
 * what they see. View only: nothing can be changed, submitted or uploaded in that session.
 *
 * There is deliberately no master password. The owner is already signed in on the staff link; the two links never
 * share a login, so the hand-over is a one-time, 60-second link:
 *   1. staff link  — `agent.openAsOwner` (owner only) signs a hand-over token and returns the portal address,
 *   2. agent link  — `GET /api/agent/view?token=…` redeems it ONCE and starts a 30-minute view-only session.
 * Both steps are written to the audit log. The view session is marked inside its signed token (`viewBy`), and every
 * tRPC mutation and file upload refuses a session carrying that mark.
 */
import jwt from "jsonwebtoken";
import type { Express, Request, Response } from "express";
import { ENV } from "./env";
import { AGENT_COOKIE, NO_PORTAL_STATUSES, invalidateAgentSessionCache, viewerIsStillOwner } from "./agentAuth";
import { signAgentSessionToken } from "./agentSessionToken";
import { getSessionCookieOptions } from "./cookies";

export const VIEW_HANDOFF_SECONDS = 60;
export const VIEW_SESSION_MINUTES = 30;
/** The only mutations a view-only session may call: leaving it, or a real sign-in with a real password (which
 *  replaces the view session with an ordinary one). */
export const VIEW_ONLY_ALLOWED: ReadonlySet<string> = new Set(["agent.logout", "agent.login"]);
export const VIEW_ONLY_MESSAGE = "View only — you are looking at this employee's hub as the owner. Nothing can be changed from here.";

type Handoff = { type: "agent_view_handoff"; traineeCode: string; candidateId: number; by: string; byName: string; jti: string };

export function signViewHandoff(target: { traineeCode: string; candidateId: number }, owner: { openId: string; name?: string | null }): string {
  const payload: Handoff = {
    type: "agent_view_handoff", traineeCode: target.traineeCode, candidateId: target.candidateId,
    by: owner.openId, byName: owner.name ?? "Owner", jti: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  };
  return jwt.sign(payload, ENV.cookieSecret, { expiresIn: VIEW_HANDOFF_SECONDS });
}

/** Redeemed hand-over ids → when they expire. One use only (per running server). */
const used = new Map<string, number>();
function markUsed(jti: string): boolean {
  const now = Date.now();
  used.forEach((until, key) => { if (until < now) used.delete(key); });
  if (used.has(jti)) return false;
  used.set(jti, now + VIEW_HANDOFF_SECONDS * 1000 + 5000);
  return true;
}

/** Verify a hand-over token and consume it. Null when it is invalid, expired, the wrong kind, or already used. */
export function redeemViewHandoff(token: string): Handoff | null {
  let payload: Handoff & jwt.JwtPayload;
  try { payload = jwt.verify(token, ENV.cookieSecret) as typeof payload; } catch { return null; }
  if (payload.type !== "agent_view_handoff" || !payload.traineeCode || typeof payload.candidateId !== "number" || !payload.by || !payload.jti) return null;
  if (!markUsed(payload.jti)) return null;
  return payload;
}

/** The view-only session token: an ordinary agent session that carries who is viewing, and ends in 30 minutes. */
export function signViewSession(handoff: Pick<Handoff, "traineeCode" | "candidateId" | "by" | "byName">): { token: string; maxAgeMs: number } {
  const deadline = (Math.floor(Date.now() / 1000) + VIEW_SESSION_MINUTES * 60) * 1000;
  const token = signAgentSessionToken({ candidateId: handoff.candidateId, traineeCode: handoff.traineeCode }, deadline, { viewBy: handoff.by, viewByName: handoff.byName });
  return { token, maxAgeMs: deadline - Date.now() };
}

/** The agent-link landing: redeem the hand-over, start the view-only session, go to the portal. */
export function registerOwnerViewRoute(app: Express) {
  app.get("/api/agent/view", async (req: Request, res: Response) => {
    const kind = (req as { portalKind?: string }).portalKind ?? "both";
    const token = typeof req.query.token === "string" ? req.query.token : "";
    const handoff = kind === "admin" || !token ? null : redeemViewHandoff(token);
    if (!handoff) {
      res.status(403).type("text/plain").send("This view link is not valid any more. Open the employee's profile and press \"Open their hub\" again.");
      return;
    }
    // Batch 56 (re-audit R29-02): the link works only while the person who made it is still the owner.
    if (!(await viewerIsStillOwner(handoff.by))) {
      res.status(403).type("text/plain").send("This view link is not valid any more: only the owner can open an employee's hub.");
      return;
    }
    // The person must still be allowed in the portal at this moment.
    try {
      const { getWorkforceAgentByCode } = await import("../db");
      const person = await getWorkforceAgentByCode(handoff.traineeCode);
      if (person?.agentStatus && NO_PORTAL_STATUSES.includes(person.agentStatus)) {
        res.status(403).type("text/plain").send(`This employee is ${person.agentStatus} and has no portal to open.`);
        return;
      }
    } catch { /* the session check on the next request decides */ }
    const { token: session, maxAgeMs } = signViewSession(handoff);
    invalidateAgentSessionCache(handoff.traineeCode);
    res.cookie(AGENT_COOKIE, session, { ...getSessionCookieOptions(req), maxAge: maxAgeMs });
    try {
      const { writeAudit } = await import("../audit");
      await writeAudit({ openId: handoff.by, name: handoff.byName, role: "owner" }, "owner_view_hub_enter", "agent", handoff.traineeCode, JSON.stringify({ minutes: VIEW_SESSION_MINUTES }));
    } catch (e) { console.error("[ownerView] audit failed:", e); }
    res.setHeader("Cache-Control", "no-store");
    res.redirect(302, "/agent");
  });
}
