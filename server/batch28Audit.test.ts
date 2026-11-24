/** Batch 28 authorization regressions. Real tRPC middleware/router, no real DB or audit writes.
 * Duplicate payroll and eligibility coverage stays in batch27ManualPayroll.test.ts.
 * Frontend wiring has narrow source pins; pure permission helpers execute normally.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { TrpcContext } from "./_core/context";
import { agentOrStaffProcedure, router, type HubRole } from "./_core/trpc";
import {
  canAccessPath, firstAllowedPath, hasAnyAccess, isFullAccess,
} from "../client/src/lib/roleTabs";

vi.mock("./db", async importOriginal => ({
  ...await importOriginal<typeof import("./db")>(),
  getDb: vi.fn().mockResolvedValue(null),
}));
vi.mock("./audit", () => ({ writeAudit: vi.fn().mockResolvedValue(undefined) }));

import { appRouter } from "./routers";
import { getDb } from "./db";
import { writeAudit } from "./audit";

function context(
  role: HubRole | null = null,
  permissions: string[] | null | undefined = undefined,
  agent: TrpcContext["agent"] = null,
): TrpcContext {
  return {
    user: role === null ? null : {
      id: 28, openId: `batch28-${role}`, name: "Batch 28 tester", email: "batch28@example.com",
      role, loginMethod: "manus", sessionsRevokedAt: null,
      // Truly omit the property for legacy sessions; explicit null must remain null.
      ...(permissions === undefined ? {} : { permissions }),
      createdAt: new Date(0), updatedAt: new Date(0), lastSignedIn: new Date(0),
    } as NonNullable<TrpcContext["user"]>,
    agent,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}

function agentSession(mustChangePassword = false): NonNullable<TrpcContext["agent"]> {
  // Context contract: non-null means already signature/status/revocation verified.
  return { candidateId: 28, traineeCode: "T-B28", issuedAt: 1, mustChangePassword };
}

const sharedRouter = router({
  shared: agentOrStaffProcedure.query(() => "shared-ok"),
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockResolvedValue(null);
});

describe("Batch 28 S06 — real agent-or-staff middleware", () => {
  it.each([
    { label: "assigned legacy HR session", ctx: context("hr") },
    { label: "assigned finance session", ctx: context("finance", ["/payroll"]) },
    { label: "owner with explicit null permissions", ctx: context("owner", null) },
    { label: "independent valid agent", ctx: context(null, undefined, agentSession()) },
    { label: "active mixed staff/agent session", ctx: context("finance", ["/payroll"], agentSession()) },
    { label: "active staff with forced-password agent (staff access remains independent)", ctx: context("finance", ["/payroll"], agentSession(true)) },
    { label: "revoked staff with an independent valid agent", ctx: context("finance", null, agentSession()) },
  ])("allows $label", async ({ ctx }) => {
    await expect(sharedRouter.createCaller(ctx).shared()).resolves.toBe("shared-ok");
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each([
    { label: "anonymous", ctx: context(), code: "UNAUTHORIZED" },
    { label: "unassigned user", ctx: context("user"), code: "UNAUTHORIZED" },
    { label: "viewer", ctx: context("viewer"), code: "UNAUTHORIZED" },
    { label: "revoked staff-only", ctx: context("finance", null), code: "FORBIDDEN", message: "Your access has been revoked. Contact the owner." },
    { label: "agent with forced password change", ctx: context(null, undefined, agentSession(true)), code: "FORBIDDEN", message: "You must change your password before using the portal." },
    { label: "revoked mixed staff/agent with forced password change", ctx: context("finance", null, agentSession(true)), code: "FORBIDDEN", message: "You must change your password before using the portal." },
  ])("denies $label", async ({ ctx, code, message }) => {
    await expect(sharedRouter.createCaller(ctx).shared()).rejects.toMatchObject({
      code, ...(message ? { message } : {}),
    });
    expect(getDb).not.toHaveBeenCalled();
  });
});

describe("Batch 28 S02/S03 — real owner-only auth procedures", () => {
  it("owner with null permissions reaches the mocked DB, not a role denial", async () => {
    const caller = appRouter.createCaller(context("owner", null));
    await expect(caller.auth.getRoleDefaults()).resolves.toEqual([]);
    await expect(caller.auth.updateUserPermissions({ openId: "target", permissions: null }))
      .rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    expect(getDb).toHaveBeenCalledTimes(2);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("active admin still hits both OWNER-only inline guards", async () => {
    const caller = appRouter.createCaller(context("admin", ["*"]));
    await expect(caller.auth.getRoleDefaults()).rejects.toMatchObject({
      code: "FORBIDDEN", message: "Only the owner can view role defaults",
    });
    await expect(caller.auth.updateUserPermissions({ openId: "target", permissions: ["/payroll"] }))
      .rejects.toMatchObject({ code: "FORBIDDEN", message: "Only the owner can manage permissions" });
    expect(getDb).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it.each(["manager", "hr", "finance", "user", "viewer"] as const)(
    "%s is denied by admin middleware before invalid mutation input is parsed",
    async role => {
      const caller = appRouter.createCaller(context(role, ["*"]));
      await expect(caller.auth.getRoleDefaults()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(caller.auth.updateUserPermissions({ openId: "", permissions: null }))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(getDb).not.toHaveBeenCalled();
      expect(writeAudit).not.toHaveBeenCalled();
    },
  );

  it("revoked admin is rejected by the middleware, not the owner-only resolver", async () => {
    const caller = appRouter.createCaller(context("admin", null));
    const error = { code: "FORBIDDEN", message: "Your access has been revoked. Contact the owner." };
    await expect(caller.auth.getRoleDefaults()).rejects.toMatchObject(error);
    await expect(caller.auth.updateUserPermissions({ openId: "target", permissions: null }))
      .rejects.toMatchObject(error);
    expect(getDb).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("anonymous caller is unauthorized before resolver or input validation", async () => {
    const caller = appRouter.createCaller(context());
    await expect(caller.auth.getRoleDefaults()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller.auth.updateUserPermissions({ openId: "", permissions: null }))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(getDb).not.toHaveBeenCalled();
  });

  it("admin passes the procedure guard but invalid input still fails BAD_REQUEST", async () => {
    await expect(appRouter.createCaller(context("admin", ["*"])).auth.updateUserPermissions({
      openId: "", permissions: null,
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(getDb).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

const invalidPayroll = { agentCode: "", month: "2026-13", baseSalary: "bad", netPay: "bad" };

describe("Batch 28 S01 — manual payroll role guard precedes input parsing", () => {
  it.each(["manager", "ops_manager", "team_lead", "bd", "user", "viewer"] as const)(
    "%s receives FORBIDDEN, not BAD_REQUEST, for deliberately invalid input",
    async role => {
      await expect(appRouter.createCaller(context(role, ["*"])).auth.createManualPayrollRecord(invalidPayroll))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(getDb).not.toHaveBeenCalled();
      expect(writeAudit).not.toHaveBeenCalled();
    },
  );

  it.each(["owner", "admin", "hr", "finance"] as const)(
    "%s reaches input validation and receives BAD_REQUEST",
    async role => {
      await expect(appRouter.createCaller(context(role, role === "owner" ? null : ["*"])).auth.createManualPayrollRecord(invalidPayroll))
        .rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(getDb).not.toHaveBeenCalled();
      expect(writeAudit).not.toHaveBeenCalled();
    },
  );

  it("revoked finance receives FORBIDDEN before invalid input", async () => {
    await expect(appRouter.createCaller(context("finance", null)).auth.createManualPayrollRecord(invalidPayroll))
      .rejects.toMatchObject({ code: "FORBIDDEN", message: "Your access has been revoked. Contact the owner." });
    expect(getDb).not.toHaveBeenCalled();
  });

  it("anonymous caller receives UNAUTHORIZED before invalid input", async () => {
    await expect(appRouter.createCaller(context()).auth.createManualPayrollRecord(invalidPayroll))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(getDb).not.toHaveBeenCalled();
  });
});

describe("Batch 28 C06/C09 — real frontend permission helpers", () => {
  it("explicit null locks out admin while absent legacy permissions retain admin defaults", () => {
    expect(hasAnyAccess("admin", null)).toBe(false);
    expect(isFullAccess("admin", null)).toBe(false);
    expect(canAccessPath("admin", "/settings", null)).toBe(false);
    expect(hasAnyAccess("admin", undefined)).toBe(true);
    expect(isFullAccess("admin", undefined)).toBe(true);
    expect(canAccessPath("admin", "/settings", undefined)).toBe(true);
  });

  it("scoped finance null is locked out; undefined uses only legacy role paths", () => {
    expect(hasAnyAccess("finance", null)).toBe(false);
    expect(canAccessPath("finance", "/payroll", null)).toBe(false);
    expect(hasAnyAccess("finance", undefined)).toBe(true);
    expect(canAccessPath("finance", "/payroll", undefined)).toBe(true);
    expect(canAccessPath("finance", "/settings", undefined)).toBe(false);
    expect(isFullAccess("finance", undefined)).toBe(false);
    expect(firstAllowedPath("bd", undefined)).toBe("/business-development");
    expect(firstAllowedPath("bd", null)).toBe("/");
  });

  it("owner always bypasses explicit null; an explicit empty array does not trigger legacy fallback", () => {
    expect(hasAnyAccess("owner", null)).toBe(true);
    expect(isFullAccess("owner", null)).toBe(true);
    expect(canAccessPath("owner", "/settings", null)).toBe(true);
    expect(hasAnyAccess("admin", [])).toBe(false);
    expect(isFullAccess("admin", [])).toBe(false);
    expect(canAccessPath("admin", "/settings", [])).toBe(false);
  });
});

const source = (relative: string) => fs.readFileSync(path.join(__dirname, "../client/src", relative), "utf8");

describe("Batch 28 frontend wiring — narrow source pins only", () => {
  it("BellBadge preserves nullable direct permissions and gates reminders with hasAnyAccess", () => {
    const bell = source("components/DashboardLayout.tsx").split("function BellBadge() {")[1]?.split("const list =")[0];
    expect(bell).toBeDefined();
    const declaration = bell?.match(/const\s+_bellPerms\s*=\s*([^;\n]*);/)?.[1];
    expect(declaration).toMatch(/permissions\?\s*:\s*string\[\]\s*\|\s*null/);
    expect(declaration).toMatch(/\?\.permissions\s*$/);
    expect(bell).toMatch(/enabled:\s*hasAnyAccess\(role,\s*_bellPerms\)/);
  });

  it("ProtectedRoute reads permissions directly, retaining explicit null and absent undefined", () => {
    const route = source("App.tsx").split("function ProtectedRoute(")[1];
    const declaration = route?.match(/const\s+permissions\s*=\s*([^;\n]*);/)?.[1];
    expect(declaration).toMatch(/permissions\?\s*:\s*string\[\]\s*\|\s*null/);
    expect(declaration).toMatch(/\?\.permissions\s*$/);
  });

  it("ticking pages can never lock someone out; removing access is its own confirmed action", () => {
    // Batch 42: per-page ticks replaced the group boxes. My Profile is always kept, so unticking the last page no
    // longer reaches a "no access" state by accident — only the Remove button (with its confirm) does that.
    const page = source("pages/Settings.tsx");
    const panel = page.split("Customise pages for this person")[1]?.split("Full Access</button>")[0];
    expect(panel).toBeDefined();
    expect(panel).toMatch(/<PagePicker permissions=\{u\.permissions \?\? \[\]\}[\s\S]*?updatePermsMutation\.mutate\(\{ openId: u\.openId, permissions: next \}\)/);
    expect(panel).not.toMatch(/permissions:\s*null/);
    expect(page).toMatch(/if \(confirm\(`Revoke access for \$\{u\.name \|\| u\.email\}\?`\)\) removeUserMutation\.mutate/);
  });

});
