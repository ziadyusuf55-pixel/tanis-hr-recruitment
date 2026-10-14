/**
 * Batch 8 — separate links: hub.tanis-eg.com = agents only, admin.tanis-eg.com = staff only.
 * The guard is mounted on a real Express server and hit over HTTP.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { portalKindForHost, normaliseHost, isAgentPath } from "../shared/portalHost";
import { createPortalHostGuard, requestHost, allowedOrigins, stripCookies } from "./_core/httpGuards";
import { signInPathFor } from "../client/src/lib/portalHost";

describe("portalKindForHost", () => {
  it("maps the two public links and leaves every other host unchanged", () => {
    expect(portalKindForHost("hub.tanis-eg.com")).toBe("agent");
    expect(portalKindForHost("HUB.Tanis-EG.com:443")).toBe("agent");
    expect(portalKindForHost("admin.tanis-eg.com")).toBe("admin");
    expect(portalKindForHost("admin.tanis-eg.com.")).toBe("admin");
    expect(portalKindForHost("tanis-hub.manus.space")).toBe("both"); // emergency way in
    expect(portalKindForHost("localhost:3000")).toBe("both");
    expect(portalKindForHost("")).toBe("both");
    expect(portalKindForHost("evil-hub.tanis-eg.com")).toBe("both");
    expect(normaliseHost("[::1]:3000")).toBe("[::1]");
  });
  it("recognises agent pages", () => {
    expect(isAgentPath("/agent")).toBe(true);
    expect(isAgentPath("/agent/tracker")).toBe(true);
    expect(isAgentPath("/agents")).toBe(false);
    expect(isAgentPath("/operations/agents/T-1")).toBe(false);
  });
});

describe("expired session redirect (client)", () => {
  it("never sends an agent to the staff login", () => {
    expect(signInPathFor("agent", "/payroll")).toBe("agent-login");
    expect(signInPathFor("agent", "/agent")).toBe("agent-login");
    expect(signInPathFor("both", "/agent/tracker")).toBe("agent-login");
    expect(signInPathFor("both", "/payroll")).toBe("staff-oauth");
    expect(signInPathFor("admin", "/payroll")).toBe("staff-oauth");
  });
});

describe("allowedOrigins", () => {
  it("always includes both portal links, plus anything configured", () => {
    expect(allowedOrigins(undefined)).toEqual(expect.arrayContaining(["https://hub.tanis-eg.com", "https://admin.tanis-eg.com"]));
    expect(allowedOrigins("https://x.manus.space/, https://hub.tanis-eg.com")).toEqual(
      expect.arrayContaining(["https://x.manus.space", "https://hub.tanis-eg.com", "https://admin.tanis-eg.com"]));
    expect(new Set(allowedOrigins("https://hub.tanis-eg.com")).size).toBe(allowedOrigins("https://hub.tanis-eg.com").length);
  });
});

describe("requestHost", () => {
  const req = (h: Record<string, string>) => ({ headers: h }) as never;
  it("uses X-Forwarded-Host only behind a trusted proxy", () => {
    expect(requestHost(req({ host: "localhost:3000", "x-forwarded-host": "admin.tanis-eg.com" }), true)).toBe("admin.tanis-eg.com");
    expect(requestHost(req({ host: "localhost:3000", "x-forwarded-host": "admin.tanis-eg.com" }), false)).toBe("localhost:3000");
    expect(requestHost(req({ host: "hub.tanis-eg.com" }), true)).toBe("hub.tanis-eg.com");
  });
});

describe("stripCookies", () => {
  it("removes only the named cookies", () => {
    const r = { headers: { cookie: "app_session_id=abc; tanis_agent_session=xyz; theme=dark" } };
    stripCookies(r, ["app_session_id"]);
    expect(r.headers.cookie).toContain("tanis_agent_session=xyz");
    expect(r.headers.cookie).toContain("theme=dark");
    expect(r.headers.cookie).not.toContain("app_session_id");
  });
});

// ─── Over HTTP ────────────────────────────────────────────────────────────────
let server: http.Server;
let base = "";
beforeAll(async () => {
  const app = express();
  app.use(createPortalHostGuard({
    trustProxy: true,
    staffCookies: ["app_session_id", "tanis_admin_session"],
    agentCookies: ["tanis_agent_session"],
  }));
  // Downstream echo: what cookies reached the handler, and which link it was.
  app.all("*", (req, res) => res.json({
    cookie: req.headers.cookie ?? "",
    kind: (req as { portalKind?: string }).portalKind,
  }));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => { server?.close(); });

const BOTH = "app_session_id=STAFF; tanis_agent_session=AGENT; theme=dark";
async function hit(host: string, p: string, method = "GET") {
  const res = await fetch(base + p, { method, headers: { "x-forwarded-host": host, cookie: BOTH } });
  const body = await res.json() as { cookie?: string; kind?: string; error?: string };
  return { status: res.status, body };
}

describe("agent link (hub.tanis-eg.com)", () => {
  it("drops the staff session before any handler sees it, keeps the agent session", async () => {
    const r = await hit("hub.tanis-eg.com", "/api/trpc/payroll.list");
    expect(r.status).toBe(200);
    expect(r.body.kind).toBe("agent");
    expect(r.body.cookie).not.toContain("app_session_id");
    expect(r.body.cookie).toContain("tanis_agent_session=AGENT");
  });
  it("refuses staff sign-in: OAuth callback and adminAuth.*, even inside a batch", async () => {
    expect((await hit("hub.tanis-eg.com", "/api/oauth/callback?code=x&state=y")).status).toBe(403);
    expect((await hit("hub.tanis-eg.com", "/api/oauth/google?origin=x")).status).toBe(403);
    expect((await hit("hub.tanis-eg.com", "/api/trpc/adminAuth.login", "POST")).status).toBe(403);
    expect((await hit("hub.tanis-eg.com", "/api/trpc/agent.me,adminAuth.acceptInvite", "POST")).status).toBe(403);
  });
  it("still lets agents sign in", async () => {
    const r = await hit("hub.tanis-eg.com", "/api/trpc/agent.login", "POST");
    expect(r.status).toBe(200);
  });
});

describe("staff link (admin.tanis-eg.com)", () => {
  it("drops the agent session, keeps the staff session", async () => {
    const r = await hit("admin.tanis-eg.com", "/api/trpc/payroll.list");
    expect(r.body.kind).toBe("admin");
    expect(r.body.cookie).toContain("app_session_id=STAFF");
    expect(r.body.cookie).not.toContain("tanis_agent_session");
  });
  it("refuses the agent sign-in but allows staff actions on agents (e.g. reset password)", async () => {
    expect((await hit("admin.tanis-eg.com", "/api/trpc/agent.login", "POST")).status).toBe(403);
    expect((await hit("admin.tanis-eg.com", "/api/trpc/ops.x,agent.login", "POST")).status).toBe(403);
    expect((await hit("admin.tanis-eg.com", "/api/trpc/agent.resetPassword", "POST")).status).toBe(200);
    expect((await hit("admin.tanis-eg.com", "/api/oauth/callback?code=x&state=y")).status).toBe(200);
  });
});

describe("any other host (Manus link, localhost)", () => {
  it("is unchanged — both sessions pass, nothing refused", async () => {
    const r = await hit("tanis-hub.manus.space", "/api/trpc/agent.login", "POST");
    expect(r.status).toBe(200);
    expect(r.body.kind).toBe("both");
    expect(r.body.cookie).toContain("app_session_id=STAFF");
    expect(r.body.cookie).toContain("tanis_agent_session=AGENT");
  });
  it("a spoofed X-Forwarded-Host is ignored when the proxy is not trusted", async () => {
    const app = express();
    app.use(createPortalHostGuard({ trustProxy: false, staffCookies: ["app_session_id"], agentCookies: ["tanis_agent_session"] }));
    app.all("*", (req, res) => res.json({ kind: (req as { portalKind?: string }).portalKind }));
    const s = http.createServer(app);
    await new Promise<void>(r => s.listen(0, "127.0.0.1", r));
    const res = await fetch(`http://127.0.0.1:${(s.address() as { port: number }).port}/x`, { headers: { "x-forwarded-host": "hub.tanis-eg.com" } });
    expect((await res.json() as { kind: string }).kind).toBe("both");
    s.close();
  });
});

describe("wiring (source checks)", () => {
  const read = (p: string) => fs.readFileSync(path.resolve(__dirname, "..", p), "utf8");
  it("the guard is mounted before any route in the real server", () => {
    const src = read("server/_core/index.ts");
    const guard = src.indexOf("createPortalHostGuard({");
    expect(guard).toBeGreaterThan(0);
    for (const later of ["registerOAuthRoutes(app)", 'app.post("/api/upload-doc"', 'app.use(\n    "/api/trpc"', "app.get([\"/healthz\""]) {
      const i = src.indexOf(later);
      if (i >= 0) expect(i).toBeGreaterThan(guard);
    }
  });
  it("the agent link's router has no staff page and no staff login", () => {
    const src = read("client/src/App.tsx");
    const start = src.indexOf("function AgentOnlyRouter");
    const block = src.slice(start, src.indexOf("function Router()"));
    expect(block).not.toContain("ProtectedRoute");
    expect(block).not.toContain("getLoginUrl");
    expect(block).not.toMatch(/admin|payroll|settings/i);
    expect(src).toMatch(/if \(portalKind === "agent"\) return <AgentOnlyRouter \/>/);
  });
  it("the sign-in page is locked to one mode on each link", () => {
    const src = read("client/src/pages/Login.tsx");
    expect(src).toContain('portalKind === "agent" ? "agent" : portalKind === "admin" ? "admin" : null');
    expect((src.match(/\{!forcedMode && <button/g) ?? []).length).toBe(2);
  });
});
