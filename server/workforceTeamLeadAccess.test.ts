import { beforeEach, describe, expect, it, vi } from "vitest";
import { appRouter } from "./routers";
import {
  allocateTraineeCode,
  createAgentNotification,
  createWorkforceAgent,
  getCampaignById,
  getDb,
  getWorkforceAgentByCode,
  reserveTraineeCode,
  updateWorkforceAgent,
} from "./db";
import { writeAudit } from "./audit";
import type { TrpcContext } from "./_core/context";
import type { HubRole } from "./_core/trpc";

// Exercise the real appRouter, input schemas and authorization middleware.
// Mock every persistence boundary these paths can reach, including dynamic
// imports. getDb stays null: no connection, broad Drizzle chain, assignment-
// history insert or live notification/audit write can occur in these tests.
vi.mock("./db", async importOriginal => {
  const actual = await importOriginal<typeof import("./db")>();
  return {
    ...actual,
    getDb: vi.fn().mockResolvedValue(null),
    getWorkforceAgentByCode: vi.fn().mockResolvedValue(null),
    updateWorkforceAgent: vi.fn().mockResolvedValue(undefined),
    createWorkforceAgent: vi.fn().mockResolvedValue(undefined),
    reserveTraineeCode: vi.fn().mockResolvedValue(undefined),
    allocateTraineeCode: vi.fn().mockResolvedValue("T-TEST-ALLOCATED"),
    getCampaignById: vi.fn().mockResolvedValue(null),
    createAgentNotification: vi.fn().mockResolvedValue(undefined),
  };
});
vi.mock("./audit", () => ({ writeAudit: vi.fn().mockResolvedValue(true) }));

const roles: HubRole[] = ["owner", "admin", "manager", "hr", "finance", "ops_manager", "team_lead", "bd", "user", "viewer"];
const workforceWriters: HubRole[] = ["team_lead", "hr", "manager", "ops_manager", "admin", "owner"];
const existingOpsWriters: HubRole[] = ["hr", "manager", "ops_manager", "admin", "owner"];
const deniedWorkforceRoles: HubRole[] = ["finance", "bd", "user", "viewer"];
const traineeCode = "T-TEST-ACTIVE";
const createInput = { traineeCode, candidateId: 27, fullName: "New agent" };
const updateInput = { traineeCode, fullName: "Renamed agent" };

type AgentSnapshot = NonNullable<Awaited<ReturnType<typeof getWorkforceAgentByCode>>>;
const activeAgent: AgentSnapshot = {
  id: 27, traineeCode, candidateId: 27, campaignId: 10,
  campaignName: "Original campaign", campaignMinHeadcount: 1, campaignWorkDays: 5,
  fullName: "Original agent", alias: null, email: null, phone: null,
  shiftHours: null, teamLeader: null, offDay1: null, offDay2: null,
  joinDate: null, isActive: true, dialerCredentials: null, crdts: null,
  agentStatus: "active", nestingStatus: "active", workLocation: "office",
  avatarUrl: null, nationalId: null, nationalIdExpiry: null, dateOfBirth: null,
  gender: null, nationality: null, maritalStatus: null, militaryStatus: null,
  jobTitle: null, city: null, profileLocked: false,
};

function context(role: HubRole | null, permissions: unknown = ["*"]): TrpcContext {
  return {
    user: role === null ? null : {
      id: 1, openId: `workforce-access-${role}`, name: `Test ${role}`,
      email: `${role}@example.invalid`, loginMethod: "manus", role,
      sessionsRevokedAt: null, permissions,
      createdAt: new Date(0), updatedAt: new Date(0), lastSignedIn: new Date(0),
    },
    agent: null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: vi.fn(), cookie: vi.fn() } as unknown as TrpcContext["res"],
  };
}
const caller = (role: HubRole) => appRouter.createCaller(context(role));

function expectNoWrites() {
  expect(createWorkforceAgent).not.toHaveBeenCalled();
  expect(updateWorkforceAgent).not.toHaveBeenCalled();
  expect(reserveTraineeCode).not.toHaveBeenCalled();
  expect(allocateTraineeCode).not.toHaveBeenCalled();
  expect(createAgentNotification).not.toHaveBeenCalled();
  expect(writeAudit).not.toHaveBeenCalled();
}
function expectNoHandlerAccess() {
  expect(getWorkforceAgentByCode).not.toHaveBeenCalled();
  expect(getCampaignById).not.toHaveBeenCalled();
  expect(getDb).not.toHaveBeenCalled();
  expectNoWrites();
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getDb).mockResolvedValue(null);
  // Resolve only the explicitly known code; foreign/unknown codes have no row.
  // This tests the handler's missing-record guard, not an invented team scope.
  vi.mocked(getWorkforceAgentByCode).mockImplementation(async code =>
    code === traineeCode ? { ...activeAgent } : null);
  vi.mocked(updateWorkforceAgent).mockResolvedValue(undefined);
  vi.mocked(createWorkforceAgent).mockResolvedValue(undefined);
  vi.mocked(reserveTraineeCode).mockResolvedValue(undefined);
  vi.mocked(allocateTraineeCode).mockResolvedValue("T-TEST-ALLOCATED");
  vi.mocked(getCampaignById).mockResolvedValue(null);
  vi.mocked(createAgentNotification).mockResolvedValue(undefined);
  vi.mocked(writeAudit).mockResolvedValue(true);
});

const workforceOperations = {
  create: (c: ReturnType<typeof caller>) => c.workforce.create(createInput),
  update: (c: ReturnType<typeof caller>) => c.workforce.update(updateInput),
};

describe("workforce create/update — team-lead access and existing writers", () => {
  it.each(workforceWriters)("%s reaches the create campaign-required guard, not FORBIDDEN", async role => {
    await expect(caller(role).workforce.create(createInput)).rejects.toMatchObject({
      code: "BAD_REQUEST", message: "Campaign is required when adding an agent",
    });
    expectNoHandlerAccess();
  });

  it.each(workforceWriters)("%s reaches the active-agent lookup and can update the name", async role => {
    await expect(caller(role).workforce.update(updateInput)).resolves.toBeUndefined();
    expect(getWorkforceAgentByCode).toHaveBeenCalledTimes(1);
    expect(getWorkforceAgentByCode).toHaveBeenCalledWith(traineeCode);
    expect(updateWorkforceAgent).toHaveBeenCalledTimes(1);
    expect(updateWorkforceAgent).toHaveBeenCalledWith(traineeCode, { fullName: "Renamed agent" });
    expect(writeAudit).toHaveBeenCalledTimes(1);
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ role }), "update_agent_profile", "agent", traineeCode, undefined,
      { before: { fullName: "Original agent" }, after: { fullName: "Renamed agent" } },
    );
    expect(getCampaignById).not.toHaveBeenCalled();
    expect(createAgentNotification).not.toHaveBeenCalled();
    expect(createWorkforceAgent).not.toHaveBeenCalled();
    // The post-update assignment-history branch sees null and does not write.
    expect(getDb).toHaveBeenCalled();
  });

  it("team_lead can change campaign with mocked notification and audit boundaries", async () => {
    await expect(caller("team_lead").workforce.update({ traineeCode, campaignId: 11 })).resolves.toBeUndefined();
    expect(getWorkforceAgentByCode).toHaveBeenCalledTimes(2);
    expect(getWorkforceAgentByCode).toHaveBeenNthCalledWith(1, traineeCode);
    expect(getWorkforceAgentByCode).toHaveBeenNthCalledWith(2, traineeCode);
    expect(getCampaignById).toHaveBeenCalledWith(11);
    expect(updateWorkforceAgent).toHaveBeenCalledTimes(1);
    expect(updateWorkforceAgent).toHaveBeenCalledWith(traineeCode, { campaignId: 11 });
    expect(createAgentNotification).toHaveBeenCalledTimes(1);
    expect(createAgentNotification).toHaveBeenCalledWith(expect.objectContaining({
      candidateId: activeAgent.candidateId, type: "campaign_assigned", relatedId: 11,
    }));
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ role: "team_lead" }), "update_agent_profile", "agent", traineeCode, undefined,
      { before: { campaignId: 10 }, after: { campaignId: 11 } },
    );
    expect(getDb).toHaveBeenCalled();
    expect(createWorkforceAgent).not.toHaveBeenCalled();
    expect(reserveTraineeCode).not.toHaveBeenCalled();
    expect(allocateTraineeCode).not.toHaveBeenCalled();
  });

  it.each(["T-TEST-FOREIGN", "T-TEST-UNKNOWN"])("team_lead cannot update an unresolved agent %s", async code => {
    await expect(caller("team_lead").workforce.update({
      traineeCode: code, fullName: "Must not write", campaignId: 11,
    })).rejects.toMatchObject({ code: "NOT_FOUND", message: "Agent not found" });
    expect(getWorkforceAgentByCode).toHaveBeenCalledTimes(1);
    expect(getWorkforceAgentByCode).toHaveBeenCalledWith(code);
    expect(getCampaignById).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
    expectNoWrites();
  });
});

describe("workforce create/update — unauthorized callers remain blocked", () => {
  for (const operation of ["create", "update"] as const) {
    it.each(deniedWorkforceRoles)(`%s remains FORBIDDEN for workforce.${operation}`, async role => {
      await expect(workforceOperations[operation](caller(role))).rejects.toMatchObject({ code: "FORBIDDEN" });
      expectNoHandlerAccess();
    });
    it(`team_lead with null permissions is FORBIDDEN for workforce.${operation}`, async () => {
      await expect(workforceOperations[operation](appRouter.createCaller(context("team_lead", null))))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
      expectNoHandlerAccess();
    });
    it(`anonymous is UNAUTHORIZED for workforce.${operation}`, async () => {
      await expect(workforceOperations[operation](appRouter.createCaller(context(null))))
        .rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expectNoHandlerAccess();
    });
    it(`agent-only session is UNAUTHORIZED for workforce.${operation}`, async () => {
      const ctx = context(null);
      ctx.agent = { candidateId: 27, traineeCode, issuedAt: Date.now() };
      await expect(workforceOperations[operation](appRouter.createCaller(ctx)))
        .rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expectNoHandlerAccess();
    });
  }
});

// These routers share opsWriteProcedure. Granting workforce writes must NOT
// broaden that common policy: team leads still cannot create teams/edit AUX.
const sharedOpsWrites = {
  "teams.create": (c: ReturnType<typeof caller>) => c.teams.create({ name: "Test team", campaignId: 10 }),
  "timeTracking.deleteAux": (c: ReturnType<typeof caller>) => c.timeTracking.deleteAux({ id: 27 }),
};

describe("shared teams/timeTracking write policies remain unchanged", () => {
  for (const [operation, invoke] of Object.entries(sharedOpsWrites)) {
    it.each(roles)(`%s retains existing authorization for ${operation}`, async role => {
      const result = invoke(caller(role));
      if (existingOpsWriters.includes(role)) {
        // This exact error is thrown by the handler after the role/input guards.
        await expect(result).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
        expect(getDb).toHaveBeenCalled();
        expectNoWrites();
      } else {
        await expect(result).rejects.toMatchObject({ code: "FORBIDDEN" });
        expectNoHandlerAccess();
      }
    });
  }

  const otherSharedWrites = {
    "teams.update": (c: ReturnType<typeof caller>) => c.teams.update({ id: 27, name: "Must not write" }),
    "teams.assignAgent": (c: ReturnType<typeof caller>) => c.teams.assignAgent({ traineeCode, teamId: 27 }),
    "timeTracking.updateAux": (c: ReturnType<typeof caller>) => c.timeTracking.updateAux({ id: 27, note: "Must not write" }),
    "timeTracking.deleteShift": (c: ReturnType<typeof caller>) => c.timeTracking.deleteShift({ id: 27 }),
    "timeTracking.adminClockOut": (c: ReturnType<typeof caller>) => c.timeTracking.adminClockOut({ shiftId: 27 }),
  };
  for (const [operation, invoke] of Object.entries(otherSharedWrites)) {
    it(`team_lead remains FORBIDDEN for ${operation}`, async () => {
      await expect(invoke(caller("team_lead"))).rejects.toMatchObject({ code: "FORBIDDEN" });
      expectNoHandlerAccess();
    });
  }
});
