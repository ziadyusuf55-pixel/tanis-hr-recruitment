import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import type { HubRole } from "./_core/trpc";

vi.mock("./db", async importOriginal => ({
  ...await importOriginal<typeof import("./db")>(),
  getDb: vi.fn().mockResolvedValue(null),
  getWorkforceAgentByCode: vi.fn(),
  getMyPayrollMonthsByCrdts: vi.fn(),
  getMyPayrollRecordByCrdts: vi.fn(),
}));
vi.mock("./batch29Payroll", () => ({
  createManagementPayrollEntry: vi.fn(),
  getPayrollMonthsByWorkforceCode: vi.fn(),
  getPayrollRecordByWorkforceCode: vi.fn(),
}));
vi.mock("./withdrawResignation", () => ({ withdrawPendingResignation: vi.fn() }));
vi.mock("./audit", () => ({ writeAudit: vi.fn().mockResolvedValue(true) }));

import { appRouter } from "./routers";
import { getDb, getWorkforceAgentByCode, getMyPayrollMonthsByCrdts, getMyPayrollRecordByCrdts } from "./db";
import { createManagementPayrollEntry, getPayrollMonthsByWorkforceCode, getPayrollRecordByWorkforceCode } from "./batch29Payroll";
import { withdrawPendingResignation } from "./withdrawResignation";

function context(role: HubRole | null, permissions: string[] | null = ["*"]): TrpcContext {
  return {
    user: role === null ? null : {
      id: 1, openId: `batch29-${role}`, name: "Batch 29 tester", email: "test@example.invalid",
      role, permissions, loginMethod: "manus", sessionsRevokedAt: null,
      createdAt: new Date(0), updatedAt: new Date(0), lastSignedIn: new Date(0),
    },
    agent: null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}
const caller = (role: HubRole, permissions: string[] | null = ["*"]) => appRouter.createCaller(context(role, permissions));
const management = { staffCode: "MGMT-29", month: "2026-11", baseSalary: 10000, bonuses: 500, deductions: 250, netPay: 99999 };
const withdrawal = { traineeCode: "Q-29", separationId: 29, reason: "Agent withdrew pending notice" };

function agentCaller() {
  const ctx = context(null);
  ctx.agent = { candidateId: 29, traineeCode: "Q-29", issuedAt: Date.now() };
  return appRouter.createCaller(ctx);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getDb).mockResolvedValue(null);
  vi.mocked(createManagementPayrollEntry).mockResolvedValue({ ok: true } as never);
  vi.mocked(withdrawPendingResignation).mockResolvedValue({ success: true, traineeCode: withdrawal.traineeCode, separationId: withdrawal.separationId });
  vi.mocked(getPayrollMonthsByWorkforceCode).mockResolvedValue(["2026-11"]);
  vi.mocked(getPayrollRecordByWorkforceCode).mockResolvedValue({ id: 29, adjustments: [] } as never);
  vi.mocked(getMyPayrollMonthsByCrdts).mockResolvedValue(["2026-10"]);
  vi.mocked(getMyPayrollRecordByCrdts).mockResolvedValue({ id: 30, adjustments: [] } as never);
});

function setAgent(crdts: string | null) {
  // Only the fields consumed by these route branches; persistence tests cover full rows.
  const row = { id: 29, traineeCode: "Q-29", candidateId: 29, crdts };
  vi.mocked(getWorkforceAgentByCode).mockResolvedValue(row as never);
  return row;
}

describe("Batch 29 corrected namespaces and management guard", () => {
  it("registers management under auth and withdrawal under separation, not the generated wrong routers", () => {
    const procedures = Object.keys(appRouter._def.procedures);
    expect(procedures).toContain("auth.createManagementPayroll");
    expect(procedures).toContain("separation.withdrawResignation");
    expect(procedures).not.toContain("dashboard.createManagementPayroll");
    expect(procedures).not.toContain("workforce.withdrawResignation");
  });
  it.each(["hr", "owner"] as const)("%s can call management payroll using stable staffCode", async role => {
    await expect(caller(role).auth.createManagementPayroll(management)).resolves.toMatchObject({ ok: true });
    expect(createManagementPayrollEntry).toHaveBeenCalledWith(management, expect.objectContaining({ role }));
  });
  it.each(["admin", "manager", "ops_manager", "team_lead", "finance", "bd", "user", "viewer"] as const)("%s cannot create management payroll", async role => {
    await expect(caller(role).auth.createManagementPayroll(management)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(createManagementPayrollEntry).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });
  it("revoked HR cannot reach management payroll", async () => {
    await expect(caller("hr", null).auth.createManagementPayroll(management)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(createManagementPayrollEntry).not.toHaveBeenCalled();
  });
  it("rejects missing stable staffCode and invalid months before persistence", async () => {
    await expect(caller("hr").auth.createManagementPayroll({ ...management, staffCode: " " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller("hr").auth.createManagementPayroll({ ...management, month: "2026-13" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(createManagementPayrollEntry).not.toHaveBeenCalled();
  });
});

describe("Batch 29 pending withdrawal role boundary", () => {
  it.each(["hr", "manager", "ops_manager", "owner", "admin"] as const)("%s forwards only the identified pending withdrawal", async role => {
    await expect(caller(role).separation.withdrawResignation(withdrawal)).resolves.toMatchObject({ success: true });
    expect(withdrawPendingResignation).toHaveBeenCalledWith(withdrawal, expect.objectContaining({ role }));
  });
  it.each(["team_lead", "finance", "bd", "user", "viewer"] as const)("%s cannot withdraw resignation", async role => {
    await expect(caller(role).separation.withdrawResignation(withdrawal)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(withdrawPendingResignation).not.toHaveBeenCalled();
  });
  it("revoked manager is blocked", async () => {
    await expect(caller("manager", null).separation.withdrawResignation(withdrawal)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(withdrawPendingResignation).not.toHaveBeenCalled();
  });
  it("requires an exact positive separation ID", async () => {
    await expect(caller("hr").separation.withdrawResignation({ ...withdrawal, separationId: 0 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(withdrawPendingResignation).not.toHaveBeenCalled();
  });
});

describe("Batch 29 warnings list uses existing warning-read roles", () => {
  it.each(["hr", "manager", "ops_manager", "team_lead", "owner", "admin"] as const)("%s can list warnings", async role => {
    await expect(caller(role).warnings.listAll()).resolves.toEqual([]);
    expect(getDb).toHaveBeenCalledTimes(1);
  });
  it.each(["finance", "bd", "user", "viewer"] as const)("%s cannot read every agent's warnings", async role => {
    await expect(caller(role).warnings.listAll()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getDb).not.toHaveBeenCalled();
  });
  it("revoked HR cannot read warnings", async () => {
    await expect(caller("hr", null).warnings.listAll()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getDb).not.toHaveBeenCalled();
  });
  it.each(["investigation", "deduction"] as const)("accepts the new %s warning type before the DB-unavailable guard", async warningType => {
    await expect(caller("hr").warnings.issue({ traineeCode: "Q-29", warningType, reason: "A sufficiently detailed test reason" })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(getDb).toHaveBeenCalled();
  });
});

describe("Batch 29 cookie payroll fallback without weakening existing CRDTS identity", () => {
  it.each([null, "", "   "])("uses ownership-safe code fallback for blank CRDTS %s", async crdts => {
    const agent = setAgent(crdts);
    await expect(agentCaller().payrollV2.getMyMonthsFromCookie()).resolves.toEqual(["2026-11"]);
    await expect(agentCaller().payrollV2.getMyRecordFromCookie({ month: "2026-11" })).resolves.toMatchObject({ id: 29, adjustments: [] });
    expect(getPayrollMonthsByWorkforceCode).toHaveBeenCalledWith(agent);
    expect(getPayrollRecordByWorkforceCode).toHaveBeenCalledWith(agent, "2026-11");
    expect(getMyPayrollMonthsByCrdts).not.toHaveBeenCalled();
    expect(getMyPayrollRecordByCrdts).not.toHaveBeenCalled();
  });
  it.each(["114000", "114000,114001"])("preserves the original CRDTS path and immutable owner argument for %s", async crdts => {
    setAgent(crdts);
    await expect(agentCaller().payrollV2.getMyMonthsFromCookie()).resolves.toEqual(["2026-10"]);
    await expect(agentCaller().payrollV2.getMyRecordFromCookie({ month: "2026-10" })).resolves.toMatchObject({ id: 30 });
    expect(getMyPayrollMonthsByCrdts).toHaveBeenCalledWith(crdts, 29);
    expect(getMyPayrollRecordByCrdts).toHaveBeenCalledWith(crdts, "2026-10", 29);
    expect(getPayrollMonthsByWorkforceCode).not.toHaveBeenCalled();
    expect(getPayrollRecordByWorkforceCode).not.toHaveBeenCalled();
  });
  it("does not query any payroll for a missing workforce row", async () => {
    vi.mocked(getWorkforceAgentByCode).mockResolvedValue(null);
    await expect(agentCaller().payrollV2.getMyMonthsFromCookie()).resolves.toEqual([]);
    await expect(agentCaller().payrollV2.getMyRecordFromCookie({ month: "2026-11" })).resolves.toBeNull();
    expect(getPayrollMonthsByWorkforceCode).not.toHaveBeenCalled();
    expect(getPayrollRecordByWorkforceCode).not.toHaveBeenCalled();
    expect(getMyPayrollMonthsByCrdts).not.toHaveBeenCalled();
    expect(getMyPayrollRecordByCrdts).not.toHaveBeenCalled();
  });
  it("staff-only callers cannot access agent-cookie payroll endpoints", async () => {
    await expect(caller("owner").payrollV2.getMyMonthsFromCookie()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller("owner").payrollV2.getMyRecordFromCookie({ month: "2026-11" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(getWorkforceAgentByCode).not.toHaveBeenCalled();
  });
});
