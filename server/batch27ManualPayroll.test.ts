import { beforeEach, describe, expect, it, vi } from "vitest";
import { appRouter } from "./routers";
import { getDb } from "./db";
import type { TrpcContext } from "./_core/context";

vi.mock("./db", async importOriginal => ({
  ...await importOriginal<typeof import("./db")>(),
  getDb: vi.fn(),
}));
vi.mock("./audit", () => ({ writeAudit: vi.fn().mockResolvedValue(undefined) }));

type Role = NonNullable<TrpcContext["user"]>["role"];
function caller(role: Role = "finance", permissions: string[] | null = ["*"]) {
  return appRouter.createCaller({
    user: {
      id: 1, openId: `test-${role}`, name: "Payroll tester", email: "test@example.com",
      role, permissions, loginMethod: "manus", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as NonNullable<TrpcContext["user"]>,
    agent: null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  });
}
const entry = {
  agentCode: "T-TEST", month: "2026-11", baseSalary: "10000.00", coachingBonus: "500.00",
  commissionEgp: "1200.00", totalDeductions: "250.00", netPay: "99999.00",
};
const stored = vi.fn().mockResolvedValue([{ insertId: 1 }]);
const limit = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  stored.mockResolvedValue([{ insertId: 1 }]);
  // Batch 38: eligibility is "an agent who is not paid from the Apello file" (no campaign switch needed).
  limit.mockResolvedValue([]).mockResolvedValueOnce([{ id: 5, traineeCode: "T-TEST", fullName: "Test", candidateId: 7, crdts: "114000", employeeType: "agent", isDemo: false, campaignName: "Quantum Sales", clientName: "Quantum", manualPayroll: false }]);
  const chain = { from: vi.fn().mockReturnThis(), innerJoin: vi.fn().mockReturnThis(), leftJoin: vi.fn().mockReturnThis(), orderBy: vi.fn().mockReturnThis(), where: vi.fn().mockReturnThis(), limit,
    // Batch 63: the unowned-row check awaits a query with no limit — it finds nothing here.
    then: (ok: (rows: unknown[]) => unknown) => Promise.resolve([]).then(ok) };
  vi.mocked(getDb).mockResolvedValue({ select: vi.fn(() => chain), insert: vi.fn(() => ({ values: stored })) } as never);
});

describe("Batch 27 manual payroll server safeguards", () => {
  for (const role of ["owner", "admin", "hr", "finance"] as Role[]) {
    it(`${role} can save an eligible agent and server ignores arbitrary submitted net`, async () => {
      await expect(caller(role).auth.createManualPayrollRecord(entry)).resolves.toEqual({ ok: true });
      expect(stored).toHaveBeenCalledWith(expect.objectContaining({
        // Batch 52: a hand-entered row of a non-Apello agent carries NO dialer number (it went stale on reassignment).
        agentCode: "T-TEST", candidateId: 7, crdts: null, netPay: "10250.00", commissionEgp: "1200.00",
      }));
    });
  }
  for (const role of ["manager", "ops_manager", "team_lead", "bd", "user", "viewer"] as Role[]) {
    it(`${role} cannot submit or read the manual payroll picker`, async () => {
      await expect(caller(role).auth.createManualPayrollRecord(entry)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(caller(role).auth.listManualPayrollAgents()).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(getDb).not.toHaveBeenCalled();
      expect(stored).not.toHaveBeenCalled();
    });
  }
  it("rejects unknown agents", async () => {
    limit.mockReset().mockResolvedValue([]);
    await expect(caller().auth.createManualPayrollRecord(entry)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(stored).not.toHaveBeenCalled();
  });
  it("rejects an Apello agent, and anyone who is not an agent", async () => {
    const row = { id: 5, traineeCode: "T-TEST", candidateId: 7, crdts: "114000", employeeType: "agent", isDemo: false, clientName: "Apello", manualPayroll: false };
    limit.mockReset().mockResolvedValue([]).mockResolvedValueOnce([row]);
    await expect(caller().auth.createManualPayrollRecord(entry)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    limit.mockReset().mockResolvedValue([]).mockResolvedValueOnce([{ ...row, clientName: "Quantum", employeeType: "team_lead" }]);
    await expect(caller().auth.createManualPayrollRecord(entry)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(stored).not.toHaveBeenCalled();
  });
  it("rejects a duplicate agent/month with CONFLICT before insert", async () => {
    limit.mockResolvedValueOnce([{ id: 42 }]);
    await expect(caller().auth.createManualPayrollRecord(entry)).rejects.toMatchObject({
      code: "CONFLICT", message: "Payroll record already exists for T-TEST in 2026-11. Edit the existing record instead.",
    });
    expect(limit).toHaveBeenCalledTimes(2);
    expect(stored).not.toHaveBeenCalled();
  });
  it("checks duplicates after eligibility and stores an eligible new entry", async () => {
    await expect(caller().auth.createManualPayrollRecord(entry)).resolves.toEqual({ ok: true });
    expect(limit).toHaveBeenCalledTimes(2);
    expect(stored).toHaveBeenCalledTimes(1);
  });
  it("rejects negative recomputed net instead of clamping or trusting supplied net", async () => {
    await expect(caller().auth.createManualPayrollRecord({ ...entry, totalDeductions: "20000.00" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(stored).not.toHaveBeenCalled();
  });
  it("rejects an invalid calendar month", async () => {
    await expect(caller().auth.createManualPayrollRecord({ ...entry, month: "2026-13" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(getDb).not.toHaveBeenCalled();
  });
  it("rejects amounts beyond DECIMAL(10,2) before insert", async () => {
    await expect(caller().auth.createManualPayrollRecord({ ...entry, commissionEgp: "100000000.00" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(stored).not.toHaveBeenCalled();
  });
  it("rejects revoked finance access", async () => {
    await expect(caller("finance", null).auth.createManualPayrollRecord(entry)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getDb).not.toHaveBeenCalled();
  });
  it("fails closed if the database is unavailable", async () => {
    vi.mocked(getDb).mockResolvedValue(null);
    await expect(caller().auth.createManualPayrollRecord(entry)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(stored).not.toHaveBeenCalled();
  });
});
