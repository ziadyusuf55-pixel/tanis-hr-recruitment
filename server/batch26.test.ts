/** Batch 26 approved corrections: role-default authority and empty-array preservation.
 * All database operations and audit writes are mocked; no real database is used.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { TrpcContext } from "./_core/context";
import type { HubRole } from "./_core/trpc";

const state = vi.hoisted(() => ({
  target: { role: "admin" as HubRole, email: "staff@example.com", permissions: ["/settings"] as string[] | null },
  defaults: ["*"] as string[],
  selectedTables: [] as string[],
  writes: [] as Array<{ table: string; values: Record<string, unknown> }>,
}));

vi.mock("./db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./db")>();
  const { getTableName } = await import("drizzle-orm");
  type Table = Parameters<typeof getTableName>[0];
  return {
    ...actual,
    getDb: vi.fn(async () => ({
      select: () => ({
        from: (table: Table) => {
          const name = getTableName(table);
          state.selectedTables.push(name);
          const rows = name === "users" ? [{ ...state.target }]
            : name === "role_permission_defaults" ? [{ permissions: state.defaults }]
            : [];
          return { where: () => ({ limit: async () => rows }) };
        },
      }),
      update: (table: Table) => ({
        set: (values: Record<string, unknown>) => ({
          where: async () => {
            const name = getTableName(table);
            state.writes.push({ table: name, values });
            if (name === "users") Object.assign(state.target, values);
          },
        }),
      }),
    })),
  };
});
vi.mock("./audit", () => ({ writeAudit: vi.fn().mockResolvedValue(true) }));

import { appRouter } from "./routers";
import { getDb } from "./db";

function staffCtx(role: HubRole, openId = `u-${role}`, permissions: string[] | null = ["/settings"]): TrpcContext {
  return {
    user: {
      id: 1, openId, name: `Test ${role}`, email: "staff@example.com", loginMethod: "manus",
      role, permissions, sessionsRevokedAt: null,
      createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    },
    agent: null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { cookie: vi.fn(), clearCookie: vi.fn() } as unknown as TrpcContext["res"],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.target = { role: "admin", email: "staff@example.com", permissions: ["/settings"] };
  state.defaults = ["*"];
  state.selectedTables = [];
  state.writes = [];
});

const userWrites = () => state.writes.filter(write => write.table === "users").map(write => write.values);

describe("Batch 26 — role assignments respect owner-controlled permissions", () => {
  it("a restricted admin assigning self admin cannot replace permissions with wildcard defaults", async () => {
    const caller = appRouter.createCaller(staffCtx("admin", "u-admin", ["/settings"]));
    await expect(caller.auth.setUserRole({ openId: "u-admin", role: "admin" })).resolves.toEqual({ ok: true });
    expect(userWrites()).toEqual([{ role: "admin" }]);
    expect(state.target.permissions).toEqual(["/settings"]);
    expect(state.selectedTables).not.toContain("role_permission_defaults");
  });

  it("admin-triggered staff assignments preserve the target's existing permissions", async () => {
    state.target.permissions = ["/performance"];
    await expect(appRouter.createCaller(staffCtx("admin")).auth.setUserRole({ openId: "other-user", role: "manager" })).resolves.toEqual({ ok: true });
    expect(userWrites()).toEqual([{ role: "manager" }]);
    expect(state.target.permissions).toEqual(["/performance"]);
    expect(state.selectedTables).not.toContain("role_permission_defaults");
  });

  it.each([
    { label: "explicit paths", permissions: ["/performance"] },
    { label: "an empty array", permissions: [] },
  ])("owner-triggered staff assignments apply defaults containing $label", async ({ permissions }) => {
    state.defaults = permissions;
    await expect(appRouter.createCaller(staffCtx("owner")).auth.setUserRole({ openId: "other-user", role: "manager" })).resolves.toEqual({ ok: true });
    expect(state.selectedTables).toContain("role_permission_defaults");
    expect(userWrites()).toEqual([{ role: "manager" }, { permissions }]);
    expect(state.target.permissions).toEqual(permissions);
  });

  it.each(["viewer", "user"] as const)("assigning %s clears permissions and retains the no-access lock for owner and admin callers", async (role) => {
    for (const actor of ["owner", "admin"] as const) {
      state.target = { role: "admin", email: "staff@example.com", permissions: ["*"] };
      state.selectedTables = [];
      state.writes = [];
      await expect(appRouter.createCaller(staffCtx(actor)).auth.setUserRole({ openId: "other-user", role })).resolves.toEqual({ ok: true });
      expect(userWrites()).toEqual([{ role }, { permissions: null }]);
      expect(state.target.permissions).toBeNull();
      expect(state.selectedTables).not.toContain("role_permission_defaults");
      if (role === "viewer") {
        expect(state.writes).toContainEqual({ table: "bd_users", values: { active: false } });
      }
      // Even stale wildcard permissions must not let either no-access role into staff APIs.
      const locked = appRouter.createCaller(staffCtx(role, "other-user", ["*"]));
      await expect(locked.auth.listAppUsers()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(locked.auth.setUserRole({ openId: "other-user", role: "admin" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("non-owners cannot update role defaults, even admins with wildcard permissions", async () => {
    for (const role of ["admin", "manager", "hr", "ops_manager", "team_lead", "finance", "bd", "viewer", "user"] as const) {
      await expect(appRouter.createCaller(staffCtx(role, `u-${role}`, ["*"])).auth.updateRoleDefault({ role: "admin", permissions: ["*"] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(getDb).not.toHaveBeenCalled();
    expect(state.writes).toEqual([]);
  });
});

describe("Batch 26 — role-default checkbox wiring", () => {
  it("saves the computed next array unchanged, including when the last module is unchecked", () => {
    // Narrow source check: mounting the full Settings page would pull in unrelated UI/query providers.
    const source = fs.readFileSync(path.join(__dirname, "../client/src/pages/Settings.tsx"), "utf8");
    const roleDefaultsPanel = source.split("Role Access Defaults</CardTitle>")[1]?.split("Full Access</button>")[0];
    expect(roleDefaultsPanel).toBeDefined();
    const checkbox = roleDefaultsPanel?.match(/onChange=\{\(e\) => \{([\s\S]*?)\}\} \/>/)?.[1];
    expect(checkbox).toBeDefined();
    expect(checkbox).toMatch(/next = perms\.filter\(/);
    // Batch 37: the same computed array is saved, now with the "also update existing people" choice beside it.
    expect(checkbox).toMatch(/updateRoleDefaultMutation\.mutate\(\{\s*role,\s*permissions:\s*next,\s*applyToExisting:\s*applyExisting\s*\}\)/);
    expect(checkbox).not.toMatch(/next\.length/);
    expect(checkbox).not.toMatch(/permissions:\s*\[\s*["']\*["']\s*\]/);
  });
});
