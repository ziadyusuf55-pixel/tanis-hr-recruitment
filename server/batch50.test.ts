/**
 * Batch 50 — owner decision and reports of 27 Nov 2026:
 *   "Open their hub": the owner opens any employee's portal, VIEW ONLY, through a one-time link (no master password) ·
 *   a campaign created in Operations belongs to its client and is handed to a team ·
 *   picking a team scopes the campaign cards and totals as well as the agent table.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentCredentials, campaigns, clients, teams, workforceAgents } from "../drizzle/schema";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
const audit = vi.hoisted(() => ({ writeAudit: vi.fn(async (..._a: unknown[]) => true) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => audit);

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
const writes: Array<{ op: string; table: unknown; values?: Row }> = [];
function chainFor(op: string, initialTable?: unknown) {
  let table = initialTable;
  let payload: Row | undefined;
  const chain: Record<string, unknown> = {};
  for (const m of ["where", "orderBy", "limit", "for", "innerJoin", "leftJoin", "groupBy"]) chain[m] = () => chain;
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.set = (v: Row) => { payload = v; return chain; };
  chain.values = (v: Row) => { payload = v; return chain; };
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    if (op === "select") return Promise.resolve(tables.get(table) ?? []).then(ok, bad);
    writes.push({ op, table, values: payload });
    return Promise.resolve([{ affectedRows: 1, insertId: 77 }]).then(ok, bad);
  };
  return chain;
}
const database = {
  select: () => chainFor("select"),
  insert: (t: unknown) => chainFor("insert", t), update: (t: unknown) => chainFor("update", t), delete: (t: unknown) => chainFor("delete", t),
  execute: async () => [[]],
  transaction: async (fn: (tx: unknown) => unknown) => fn(database),
};
const res = { cookie: () => {}, clearCookie: () => {} };
const staff = (role: string, openId = "writer") => ({ user: { id: 1, openId, role, name: `The ${role}`, email: `${role}@x.test`, permissions: ["*"] }, agent: null, req: { headers: {} }, res } as never);
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const logged = () => JSON.stringify(audit.writeAudit.mock.calls);
/** Two rows = "this login is linked to nobody in particular" for the fake, which ignores WHERE. */
const someoneElse = (over: Row = {}) => [
  { id: 9, traineeCode: "T-9", fullName: "Omar Said", agentStatus: "active", candidateId: 5, campaignId: 3, openId: "other-login", employeeType: "agent", ...over },
  { id: 10, traineeCode: "T-10", fullName: "Second Row", agentStatus: "active", candidateId: 6, campaignId: 3, openId: null, employeeType: "agent" },
];

let appRouter: typeof import("./routers")["appRouter"];
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  delete process.env.MODULE_PERMISSIONS_ENFORCEMENT;
  driver.database = database;
  tables.clear(); writes.length = 0; audit.writeAudit.mockClear();
  const db = await import("./db");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
});


const ownerCtx = (host = "admin.tanis-eg.com") => ({ user: { id: 1, openId: "owner-1", role: "owner", name: "Ziad", email: "o@x.test", permissions: ["*"] }, agent: null, req: { headers: { host } }, res } as never);
const viewing = (over: Record<string, unknown> = {}) => ({ user: null, agent: { traineeCode: "T-9", candidateId: 5, mustChangePassword: false, viewOnlyBy: "owner-1", viewOnlyByName: "Ziad", ...over }, req: { headers: {} }, res } as never);

describe("Open their hub — owner only, no password", () => {
  beforeEach(() => {
    tables.set(workforceAgents, someoneElse());
    tables.set(agentCredentials, [{ candidateId: 5, traineeCode: "T-9", passwordHash: "x", mustChangePassword: false }]);
  });

  it("the owner gets a one-time link to the agent portal, and it is logged", async () => {
    const out = await appRouter.createCaller(ownerCtx()).agent.openAsOwner({ traineeCode: "T-9" });
    expect(out.url.startsWith("https://hub.tanis-eg.com/api/agent/view?token=")).toBe(true);
    expect(out.minutes).toBe(30);
    expect(logged()).toContain("owner_view_hub_start");
    // Outside the live staff link (preview / local) the portal is the same site.
    const local = await appRouter.createCaller(ownerCtx("localhost:3000")).agent.openAsOwner({ traineeCode: "T-9" });
    expect(local.url.startsWith("/api/agent/view?token=")).toBe(true);
  });

  it("nobody else can: not a system admin, HR, a manager, or an agent", async () => {
    for (const role of ["admin", "hr", "manager", "ops_manager", "team_lead", "finance", "it"]) {
      await expect(appRouter.createCaller(staff(role)).agent.openAsOwner({ traineeCode: "T-9" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(appRouter.createCaller({ user: null, agent: { traineeCode: "T-9", candidateId: 5 }, req: { headers: {} }, res } as never).agent.openAsOwner({ traineeCode: "T-9" })).rejects.toBeTruthy();
    expect(logged()).not.toContain("owner_view_hub_start");
  });

  it("refused for a leaver, a frozen employee, an unknown code, or someone with no portal login", async () => {
    for (const agentStatus of ["resigned", "terminated", "blacklisted", "frozen"]) {
      tables.set(workforceAgents, someoneElse({ agentStatus }));
      await expect(appRouter.createCaller(ownerCtx()).agent.openAsOwner({ traineeCode: "T-9" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    tables.set(workforceAgents, []);
    await expect(appRouter.createCaller(ownerCtx()).agent.openAsOwner({ traineeCode: "T-404" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    tables.set(workforceAgents, someoneElse());
    tables.set(agentCredentials, []);
    await expect(appRouter.createCaller(ownerCtx()).agent.openAsOwner({ traineeCode: "T-9" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("the hand-over link", () => {
  it("works once, names the owner, and expires in a minute", async () => {
    const { signViewHandoff, redeemViewHandoff, VIEW_HANDOFF_SECONDS } = await import("./_core/ownerView");
    const token = signViewHandoff({ traineeCode: "T-9", candidateId: 5 }, { openId: "owner-1", name: "Ziad" });
    const claims = jwt.decode(token) as { exp: number; iat: number; type: string };
    expect(claims.exp - claims.iat).toBe(VIEW_HANDOFF_SECONDS);
    expect(VIEW_HANDOFF_SECONDS).toBe(60);
    expect(redeemViewHandoff(token)).toMatchObject({ traineeCode: "T-9", candidateId: 5, by: "owner-1", byName: "Ziad" });
    expect(redeemViewHandoff(token)).toBeNull(); // second use
  });

  it("nothing else can be redeemed: a normal agent session, a forged or expired token", async () => {
    const { redeemViewHandoff } = await import("./_core/ownerView");
    const { signAgentSessionToken } = await import("./_core/agentSessionToken");
    const { ENV } = await import("./_core/env");
    const deadline = (Math.floor(Date.now() / 1000) + 3600) * 1000;
    expect(redeemViewHandoff(signAgentSessionToken({ candidateId: 5, traineeCode: "T-9" }, deadline))).toBeNull();
    expect(redeemViewHandoff(jwt.sign({ type: "agent_view_handoff", traineeCode: "T-9", candidateId: 5, by: "x", byName: "x", jti: "a" }, "some-other-secret"))).toBeNull();
    expect(redeemViewHandoff(jwt.sign({ type: "agent_view_handoff", traineeCode: "T-9", candidateId: 5, by: "x", byName: "x", jti: "b" }, ENV.cookieSecret, { expiresIn: -5 }))).toBeNull();
    expect(redeemViewHandoff("not-a-token")).toBeNull();
  });

  it("the view session is a 30-minute agent session that carries who is viewing", async () => {
    const { signViewSession } = await import("./_core/ownerView");
    const { getAgentSessionDeadline } = await import("./_core/agentSessionToken");
    const { token, maxAgeMs } = signViewSession({ traineeCode: "T-9", candidateId: 5, by: "owner-1", byName: "Ziad" });
    const claims = jwt.decode(token) as jwt.JwtPayload;
    expect(claims).toMatchObject({ type: "agent", traineeCode: "T-9", candidateId: 5, viewBy: "owner-1", viewByName: "Ziad" });
    expect(getAgentSessionDeadline(claims)).not.toBeNull(); // accepted by the ordinary session check
    expect(maxAgeMs).toBeLessThanOrEqual(30 * 60 * 1000);
    expect(maxAgeMs).toBeGreaterThan(29 * 60 * 1000);
    // An ordinary login never carries the mark.
    const { signAgentSessionToken } = await import("./_core/agentSessionToken");
    expect(jwt.decode(signAgentSessionToken({ candidateId: 5, traineeCode: "T-9" }, (Math.floor(Date.now() / 1000) + 3600) * 1000))).not.toHaveProperty("viewBy");
  });
});

describe("a view-only session changes nothing", () => {
  it("every kind of mutation is refused — agent, shared, public and staff", async () => {
    tables.set(workforceAgents, someoneElse());
    const me = appRouter.createCaller(viewing());
    await expect(me.warnings.acknowledgeMine({ id: 1 })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("View only") });
    await expect(me.agent.changePassword({ newPassword: "a-new-password-1" })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("View only") });
    await expect(me.adminAuth.login({ username: "x", password: "y" } as never)).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("View only") });
    // Even with a staff login in the same browser, nothing is written while the view session is there.
    const both = appRouter.createCaller({ ...(viewing() as object), user: { id: 1, openId: "owner-1", role: "owner", name: "Ziad", permissions: ["*"] } } as never);
    await expect(both.agentComments.add({ traineeCode: "T-9", content: "note" })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("View only") });
    expect(writes).toHaveLength(0);
  });

  it("reading works, and leaving the view is allowed", async () => {
    const me = appRouter.createCaller(viewing());
    await expect(me.warnings.mine()).resolves.toEqual([]);
    await expect(me.agent.logout()).resolves.toEqual({ success: true });
    // A real sign-in (real password) is allowed through the guard — it replaces the view session.
    const { VIEW_ONLY_ALLOWED } = await import("./_core/ownerView");
    expect(Array.from(VIEW_ONLY_ALLOWED).sort()).toEqual(["agent.login", "agent.logout"]);
  });

  it("a real agent session is not affected", async () => {
    tables.set(workforceAgents, someoneElse());
    const real = appRouter.createCaller(viewing({ viewOnlyBy: undefined, viewOnlyByName: undefined }));
    await expect(real.warnings.acknowledgeMine({ id: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" }); // reached the handler
  });

  it("the guard sits under every procedure type, uploads are refused too, and the portal shows the banner", () => {
    const trpc = read("./_core/trpc.ts");
    expect(trpc.match(/t\.procedure/g)).toHaveLength(1); // only `base` is built on the raw procedure
    for (const name of ["publicProcedure = base", "protectedProcedure = base.use", "staffProcedure = base.use", "adminProcedure = base.use", "agentProcedure = base.use", "agentOrStaffProcedure = base.use"]) expect(trpc).toContain(name);
    expect(trpc).toContain("=> base.use(requireRole(...roles))");
    expect(read("./_core/httpGuards.ts")).toContain("if (agent?.viewOnlyBy)");
    expect(read("./_core/index.ts")).toContain("registerOwnerViewRoute(app);");
    const portal = read("../client/src/pages/AgentPortal.tsx");
    expect(portal).toContain("Owner view");
    expect(portal).toContain("Exit view");
    const profile = read("../client/src/pages/AgentProfilePage.tsx");
    expect(profile).toContain('{myRole === "owner" && !hasLeft && (');
    expect(profile).toContain("trpc.agent.openAsOwner.useMutation");
  });

  it("the session resolver marks the session from the signed token only, and never forces a password change", () => {
    const auth = read("./_core/agentAuth.ts");
    expect(auth).toContain('if (typeof payload.viewBy === "string" && payload.viewBy) {');
    expect(auth).toContain("mustChangePassword: false, viewOnlyBy: payload.viewBy");
  });
});

describe("a new campaign belongs to its client and is handed to a team", () => {
  const input = { name: "CMPN-200", clientId: 1, minHeadcount: 10, workDays: "all" as const };
  beforeEach(() => { tables.set(clients, [{ id: 1, name: "Apello" }]); });

  it("it is saved under the client — it used to be saved under nobody and vanish from the page", async () => {
    const out = await appRouter.createCaller(staff("ops_manager")).campaigns.create(input);
    expect(out).toEqual({ id: 77, teamName: null });
    expect(writes.find(w => w.table === campaigns)!.values).toMatchObject({ name: "CMPN-200", clientId: 1 });
    expect(logged()).toContain("create_campaign");
    const ops = read("../client/src/pages/Operations.tsx");
    expect(ops).toContain("clientId: Number(campaignForm.clientId), teamId: campaignForm.teamId ? Number(campaignForm.teamId) : null");
    expect(ops).toContain('toast.error("Choose the client this campaign belongs to")');
    expect(ops).toContain("Team that gets it");
  });

  it("a team with its own campaign list gets the new campaign added; a team that covers all campaigns is left alone", async () => {
    tables.set(teams, [{ id: 4, name: "HTG", clientId: 1, isActive: true, campaignIds: [11, 12] }]);
    const out = await appRouter.createCaller(staff("ops_manager")).campaigns.create({ ...input, teamId: 4 });
    expect(out).toEqual({ id: 77, teamName: "HTG" });
    expect(writes.find(w => w.table === teams)!.values).toEqual({ campaignIds: [11, 12, 77] });
    writes.length = 0;
    tables.set(teams, [{ id: 4, name: "HTG", clientId: 1, isActive: true, campaignIds: null }]);
    await appRouter.createCaller(staff("ops_manager")).campaigns.create({ ...input, name: "CMPN-201", teamId: 4 });
    expect(writes.some(w => w.table === teams)).toBe(false);
  });

  it("refused: another client's team, a switched-off team, an unknown client, a team without a client, a team lead choosing the team", async () => {
    const ops = appRouter.createCaller(staff("ops_manager"));
    tables.set(teams, [{ id: 4, name: "HTG", clientId: 2, isActive: true, campaignIds: null }]);
    await expect(ops.campaigns.create({ ...input, teamId: 4 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(teams, [{ id: 4, name: "HTG", clientId: 1, isActive: false, campaignIds: null }]);
    await expect(ops.campaigns.create({ ...input, teamId: 4 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(ops.campaigns.create({ ...input, clientId: null, teamId: 4 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(teams, [{ id: 4, name: "HTG", clientId: 1, isActive: true, campaignIds: null }]);
    await expect(appRouter.createCaller(staff("team_lead")).campaigns.create({ ...input, teamId: 4 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    tables.set(clients, []);
    await expect(ops.campaigns.create(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(writes).toHaveLength(0);
  });

  it("a client cannot have two campaigns with the same name", async () => {
    tables.set(campaigns, [{ id: 11, name: "cmpn-200", clientId: 1 }]);
    await expect(appRouter.createCaller(staff("ops_manager")).campaigns.create(input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toHaveLength(0);
  });
});

describe("picking a team scopes everything under it", () => {
  it("the agent table, the campaign cards and the total use one test", () => {
    const ops = read("../client/src/pages/Operations.tsx");
    expect(ops).toContain("const inShownTeam = (a: { teamId?: number | null }) => teamFilter === \"all\" ? true");
    expect(ops).toContain(': teamFilter === "none" ? (a.teamId == null || !activeTeamIds.has(a.teamId))');
    expect(ops).toContain("const matchesTeam = inShownTeam(a);");
    expect(ops).toContain("{cardCampaigns.map(c => {");
    expect(ops).toContain("a.campaignId === c.id && a.isActive && inShownTeam(a)).length;");
    expect(ops).toContain("a.isActive && inShownTeam(a) && (clientFilter === \"all\"");
    expect(ops).toContain("const cardCampaigns = shownTeamCampaignIds.length ? visibleCampaigns.filter(c => shownTeamCampaignIds.includes(c.id)) : visibleCampaigns;");
  });
});
