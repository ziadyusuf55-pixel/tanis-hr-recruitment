/**
 * Batch 7 regression tests (mocked DB): who may delete agents and clients.
 * Real-database behaviour is in server/integration/batch7.int.test.ts.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("./_core/portalLock", () => ({ getPortalLock: vi.fn(async () => ({ locked: false })), invalidatePortalLockCache: vi.fn() }));
vi.mock("./db", async (original) => {
  const actual = await original<typeof import("./db")>();
  const chain = () => {
    const c: Record<string, unknown> = {};
    for (const k of ["from", "where", "orderBy", "limit", "set", "for"]) c[k] = () => c;
    c.then = (resolve: (v: unknown) => unknown) => Promise.resolve([]).then(resolve);
    return c;
  };
  const db = { select: chain, update: chain, delete: chain, insert: () => ({ values: async () => [{}] }), transaction: async (fn: (t: unknown) => unknown) => fn(db) };
  return { ...actual, getDb: vi.fn(async () => db), getNextAvailableTraineeCode: vi.fn(async () => "T-101") };
});

import { appRouter } from "./routers";

const staff = (role: string) => ({
  user: { id: 1, openId: `u-${role}`, role, name: role, email: `${role}@x.com` },
  agent: null, req: { headers: {} }, res: { cookie: vi.fn(), clearCookie: vi.fn() },
} as never);

describe("Batch 7 — permanent agent delete", () => {
  for (const role of ["ops_manager", "hr", "manager", "owner", "admin"]) {
    it(`${role} is allowed past the role gate`, async () => {
      // The mocked DB has no such agent, so an allowed role gets NOT_FOUND (not FORBIDDEN).
      await expect(appRouter.createCaller(staff(role)).workforce.forceDelete({ traineeCode: "T-NOPE" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  }
  for (const role of ["team_lead", "finance", "bd"]) {
    it(`${role} is refused`, async () => {
      await expect(appRouter.createCaller(staff(role)).workforce.forceDelete({ traineeCode: "T-1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  }
});

describe("Batch 7 — client delete", () => {
  it("manager passes the role gate", async () => {
    await expect(appRouter.createCaller(staff("manager")).clients.delete({ id: 999 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  for (const role of ["ops_manager", "hr", "team_lead", "finance", "bd"]) {
    it(`${role} is refused`, async () => {
      await expect(appRouter.createCaller(staff(role)).clients.delete({ id: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  }
});

describe("Batch 7 — Generate ID only previews", () => {
  it("returns the next sequential code without allocating it", async () => {
    expect(await appRouter.createCaller(staff("hr")).workforce.generateUniqueId()).toEqual({ code: "T-101" });
  });
});
