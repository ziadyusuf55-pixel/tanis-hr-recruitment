import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import jwt, { type JwtPayload } from "jsonwebtoken";
import bcrypt from "bcryptjs";
import type { TrpcContext } from "./_core/context";
import { agentCredentials, workforceAgents } from "../drizzle/schema";

const state = vi.hoisted(() => ({
  credential: { candidateId: 30, traineeCode: "T-30", passwordHash: "old-hash", mustChangePassword: false, firstLoginAt: null } as Record<string, unknown> | null,
  workforce: { candidateId: 30, agentStatus: "active", isDemo: false, sessionRevokedAt: null } as Record<string, unknown> | null,
  locked: false, dbAvailable: true, dbError: false,
}));
vi.mock("./_core/portalLock", () => ({
  getPortalLock: vi.fn(async () => ({ locked: state.locked, message: "Locked" })),
  invalidatePortalLockCache: vi.fn(),
}));
vi.mock("./_core/env", async original => ({
  ENV: { ...(await original<typeof import("./_core/env")>()).ENV, cookieSecret: "batch30-local-test-only-secret" },
}));
vi.mock("bcryptjs", () => ({ default: { compare: vi.fn(), hash: vi.fn() } }));
vi.mock("./db", async original => {
  const actual = await original<typeof import("./db")>();
  return {
    ...actual,
    getDb: vi.fn(), getAgentCredentialByTraineeCode: vi.fn(),
    isLockedOut: vi.fn(), clearLoginAttempts: vi.fn(),
    changeAgentPassword: vi.fn(), revokeAgentSessions: vi.fn(),
  };
});

import { ENV } from "./_core/env";
import { appRouter } from "./routers";
import {
  getDb, getAgentCredentialByTraineeCode, isLockedOut, clearLoginAttempts,
  changeAgentPassword, revokeAgentSessions,
} from "./db";
import { AGENT_COOKIE, invalidateAgentSessionCache, resolveAgentSession, type AgentSession } from "./_core/agentAuth";
import { AGENT_SESSION_MS, AGENT_SESSION_SECONDS, AGENT_SESSION_VERSION, signAgentSessionToken } from "./_core/agentSessionToken";

const START = Date.parse("2026-11-19T16:00:00Z");
const identity = { candidateId: 30, traineeCode: "T-30" };
const request = (token: string) => ({ protocol: "https", headers: { cookie: `other=kept; ${AGENT_COOKIE}=${token}` } }) as TrpcContext["req"];
const decoded = (token: string) => jwt.verify(token, ENV.cookieSecret) as JwtPayload;
const newToken = () => signAgentSessionToken(identity, START + AGENT_SESSION_MS);
function context(agent: AgentSession | null = null): TrpcContext {
  return {
    user: null, agent, req: { protocol: "https", headers: {}, ip: "127.0.0.1" } as TrpcContext["req"],
    res: { cookie: vi.fn(), clearCookie: vi.fn() } as unknown as TrpcContext["res"],
  };
}
function lastCookie(ctx: TrpcContext) {
  const calls = vi.mocked(ctx.res.cookie).mock.calls;
  const [name, token, options] = calls[calls.length - 1];
  expect(name).toBe(AGENT_COOKIE);
  return { token: token as string, options, payload: decoded(token as string) };
}
async function session(token = newToken()) {
  const agent = await resolveAgentSession(request(token));
  expect(agent).not.toBeNull();
  return agent!;
}
async function change(agent: AgentSession) {
  const ctx = context(agent);
  await appRouter.createCaller(ctx).agent.changePassword({ currentPassword: "old-password", newPassword: "new-password" });
  return { ctx, ...lastCookie(ctx) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  vi.clearAllMocks();
  invalidateAgentSessionCache();
  state.credential = { ...identity, passwordHash: "old-hash", mustChangePassword: false, firstLoginAt: null };
  state.workforce = { candidateId: 30, agentStatus: "active", isDemo: false, sessionRevokedAt: null };
  state.locked = false; state.dbAvailable = true; state.dbError = false;
  vi.stubEnv("BLOCK_DEMO_AGENT_LOGIN", "false");
  vi.mocked(bcrypt.compare).mockImplementation(async () => true);
  vi.mocked(bcrypt.hash).mockImplementation(async () => "new-hash");
  vi.mocked(getAgentCredentialByTraineeCode).mockImplementation(async () => state.credential as never);
  vi.mocked(isLockedOut).mockResolvedValue({ locked: false, remainingMs: 0 });
  vi.mocked(clearLoginAttempts).mockResolvedValue(undefined);
  vi.mocked(changeAgentPassword).mockImplementation(async () => { state.credential!.mustChangePassword = false; });
  vi.mocked(revokeAgentSessions).mockImplementation(async () => {
    state.workforce!.sessionRevokedAt = Date.now();
    invalidateAgentSessionCache();
  });
  vi.mocked(getDb).mockImplementation(async () => {
    if (!state.dbAvailable) return null;
    if (state.dbError) throw new Error("mock DB outage");
    return {
      select(projection?: Record<string, { name: string }>) {
        let row: Record<string, unknown> | null = null;
        const chain = {
          from(table: unknown) {
            row = table === agentCredentials ? state.credential : table === workforceAgents ? state.workforce : null;
            return chain;
          },
          where() { return chain; }, limit() { return chain; },
          then(resolve: (value: unknown[]) => unknown) {
            return Promise.resolve(row ? [projection ? Object.fromEntries(
              Object.entries(projection).map(([key, column]) => [key, row![column.name]]),
            ) : row] : []).then(resolve);
          },
        };
        return chain;
      },
      update() { return { set() { return { where: async () => undefined }; } }; },
    } as never;
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); invalidateAgentSessionCache(); });

describe("Batch30 absolute agent sessions", () => {
  it("normal new login issues the version marker, signed deadline, and matching 24-hour exp", async () => {
    const ctx = context();
    expect(await appRouter.createCaller(ctx).agent.login({ traineeCode: "T-30", password: "old-password" })).toMatchObject({ success: true });
    const cookie = lastCookie(ctx);
    expect(cookie.payload).toMatchObject({ ...identity, type: "agent", sessionVersion: AGENT_SESSION_VERSION,
      sessionDeadline: START + AGENT_SESSION_MS, iat: START / 1000, exp: START / 1000 + AGENT_SESSION_SECONDS });
    expect(cookie.options).toMatchObject({ maxAge: AGENT_SESSION_MS, httpOnly: true, secure: true, path: "/" });
    expect(await resolveAgentSession(request(cookie.token))).toMatchObject({ issuedAt: START, sessionDeadline: START + AGENT_SESSION_MS });
  });

  it("password change retains the original deadline and expires exactly at it", async () => {
    const original = await session();
    vi.setSystemTime(START + 20 * 3600_000);
    const changed = await change(original);
    expect(changed.payload.exp).toBe((START + AGENT_SESSION_MS) / 1000);
    expect(changed.payload.sessionDeadline).toBe(original.sessionDeadline);
    expect(changed.options?.maxAge).toBe(4 * 3600_000);
    expect(changed.payload.iat).toBe(Date.now() / 1000);
    expect(await resolveAgentSession(request(changed.token))).not.toBeNull();
    vi.setSystemTime(START + AGENT_SESSION_MS);
    const req = request(changed.token);
    expect(await resolveAgentSession(req)).toBeNull();
    expect(req.headers.cookie).toBe("other=kept");
  });

  it("multiple password changes never move exp or the original sign-in deadline", async () => {
    let agent = await session();
    for (const hours of [6, 12, 23]) {
      vi.setSystemTime(START + hours * 3600_000);
      const changed = await change(agent);
      expect(changed.payload.exp).toBe((START + AGENT_SESSION_MS) / 1000);
      expect(changed.payload.sessionDeadline).toBe(START + AGENT_SESSION_MS);
      expect(changed.options?.maxAge).toBe((24 - hours) * 3600_000);
      agent = await session(changed.token);
    }
  });

  it("a short remaining cookie gets only the exact remaining milliseconds", async () => {
    const agent = await session();
    vi.setSystemTime(START + AGENT_SESSION_MS - 1250);
    const changed = await change(agent);
    expect(changed.options?.maxAge).toBe(1250);
    expect(changed.payload.exp).toBe((START + AGENT_SESSION_MS) / 1000);
  });

  it("fresh iat passes revocation despite the old deadline; the original token is revoked", async () => {
    const token = newToken();
    const original = await session(token);
    vi.setSystemTime(START + 8 * 3600_000 + 700);
    const changed = await change(original);
    expect(changed.payload.iat! * 1000).toBe(START + 8 * 3600_000);
    expect(changed.payload.sessionDeadline).toBe(original.sessionDeadline);
    expect(await resolveAgentSession(request(token))).toBeNull();
    expect(await resolveAgentSession(request(changed.token))).toMatchObject({ issuedAt: START + 8 * 3600_000, sessionDeadline: original.sessionDeadline });
  });

  it.each(["compare", "hash", "write", "revoke"])("expiry during %s fails/logout without issuing a replacement", async phase => {
    const agent = await session();
    const expire = () => vi.setSystemTime(START + AGENT_SESSION_MS);
    if (phase === "compare") vi.mocked(bcrypt.compare).mockImplementationOnce(async () => { expire(); return true; });
    if (phase === "hash") vi.mocked(bcrypt.hash).mockImplementationOnce(async () => { expire(); return "new-hash"; });
    if (phase === "write") vi.mocked(changeAgentPassword).mockImplementationOnce(async () => { expire(); });
    if (phase === "revoke") vi.mocked(revokeAgentSessions).mockImplementationOnce(async () => { expire(); });
    const ctx = context(agent);
    await expect(appRouter.createCaller(ctx).agent.changePassword({ currentPassword: "old-password", newPassword: "new-password" }))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(ctx.res.clearCookie).toHaveBeenCalledWith(AGENT_COOKIE, { path: "/" });
    expect(ctx.res.cookie).not.toHaveBeenCalled();
    if (phase === "compare" || phase === "hash") expect(changeAgentPassword).not.toHaveBeenCalled();
  });

  it("older hand-built contexts may omit the deadline but cannot extend a production session", async () => {
    const ctx = context({ ...identity, issuedAt: START });
    await expect(appRouter.createCaller(ctx).agent.changePassword({ currentPassword: "old-password", newPassword: "new-password" }))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(ctx.res.clearCookie).toHaveBeenCalled();
    expect(changeAgentPassword).not.toHaveBeenCalled();
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });

  it.each([0, 23, 25])("rejects every legacy 30-day token, including age %s hours", async age => {
    const token = jwt.sign({ ...identity, type: "agent", iat: START / 1000 - age * 3600 }, ENV.cookieSecret, { expiresIn: "30d" });
    const req = request(token);
    expect(await resolveAgentSession(req)).toBeNull();
    expect(req.headers.cookie).toBe("other=kept");
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each([
    { sessionVersion: undefined }, { sessionVersion: 0 }, { sessionVersion: 2 }, { sessionVersion: "1" },
    { sessionDeadline: undefined }, { sessionDeadline: "1763654400000" }, { sessionDeadline: null },
    { sessionDeadline: START + AGENT_SESSION_MS + 1 },
    { sessionDeadline: START + AGENT_SESSION_MS + 1000, exp: (START + AGENT_SESSION_MS) / 1000 + 1 },
    { sessionDeadline: START - 1000 }, { exp: START / 1000 + 3600 }, { exp: undefined },
    { iat: START / 1000 + 1 }, { iat: START / 1000 - 1 }, { iat: "bad" },
  ])("rejects invalid session version/timing claims %j", async overrides => {
    // Sign raw JSON to exercise malformed claims that jsonwebtoken's signing API itself rejects.
    const token = jwt.sign(JSON.stringify({ ...identity, type: "agent", sessionVersion: AGENT_SESSION_VERSION,
      iat: START / 1000, exp: (START + AGENT_SESSION_MS) / 1000, sessionDeadline: START + AGENT_SESSION_MS,
      ...overrides }), ENV.cookieSecret);
    const req = request(token);
    expect(await resolveAgentSession(req)).toBeNull();
    expect(req.headers.cookie).toBe("other=kept");
  });

  it("forced password change retains its current-password exemption and unlocks the refreshed session", async () => {
    state.credential!.mustChangePassword = true;
    const agent = await session();
    const ctx = context(agent);
    await expect(appRouter.createCaller(ctx).agent.myRecords()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await appRouter.createCaller(ctx).agent.changePassword({ newPassword: "new-password" });
    expect(bcrypt.compare).not.toHaveBeenCalled();
    expect(await resolveAgentSession(request(lastCookie(ctx).token))).toMatchObject({ mustChangePassword: false });
  });

  it.each(["inactive", "active", "on_notice"])("preserves access for nonterminal status %s", async status => {
    state.workforce!.agentStatus = status;
    expect(await resolveAgentSession(request(newToken()))).not.toBeNull();
  });
  it.each(["resigned", "terminated", "blacklisted", "frozen"])("still denies status %s", async status => {
    state.workforce!.agentStatus = status;
    expect(await resolveAgentSession(request(newToken()))).toBeNull();
  });
  it("preserves portal-lock behavior without stripping a temporarily locked cookie", async () => {
    state.locked = true;
    const req = request(newToken());
    expect(await resolveAgentSession(req)).toBeNull();
    expect(req.headers.cookie).toContain(AGENT_COOKIE);
  });
  it.each(["unavailable", "error"])("preserves fail-closed DB %s behavior and request cookie stripping", async mode => {
    state.dbAvailable = mode !== "unavailable"; state.dbError = mode === "error";
    const req = request(newToken());
    expect(await resolveAgentSession(req)).toBeNull();
    expect(req.headers.cookie).toBe("other=kept");
  });
  it.each(["credential", "workforce"])("still rejects %s identity mismatches", async source => {
    (source === "credential" ? state.credential! : state.workforce!).candidateId = 99;
    expect(await resolveAgentSession(request(newToken()))).toBeNull();
  });
  it("preserves the configurable demo identity guard", async () => {
    state.workforce!.isDemo = true;
    expect(await resolveAgentSession(request(newToken()))).not.toBeNull();
    vi.stubEnv("BLOCK_DEMO_AGENT_LOGIN", "true");
    expect(await resolveAgentSession(request(newToken()))).toBeNull();
  });
});
