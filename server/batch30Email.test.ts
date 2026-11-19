import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { batchCandidates, candidates, users, workforceAgents } from "../drizzle/schema";
import { closeDbPool, createWorkforceAgent, getDb, updateWorkforceAgent } from "./db";
import {
  assertWorkforceEmailNotStaffLogin, isWorkforceStaffLoginRole, workforceEmailToCheck,
} from "./workforceEmail";

// Exercise the real db helpers, but replace BOTH driver and ORM creation. No
// database connection can be made, even during the synthetic-URL initialization.
const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));

const dialect = new MySqlDialect();
type Row = Record<string, unknown>;
const ordinary = { employeeType: "agent", promotedAt: null };
const createInput = { traineeCode: "T-30", candidateId: 30, fullName: "Test employee" };
const rawAgent = { ...ordinary, ...createInput, email: null, campaignId: 7, teamId: 9 };
const staffEmail = "Staff@Example.test";

async function mockDatabase(options: {
  candidateEmail?: string | null;
  candidateMissing?: boolean;
  current?: Row | null;
  logins?: Row[];
  failTable?: unknown;
} = {}) {
  await closeDbPool();
  const events: string[] = [];
  const reads: { table: unknown; projection?: Record<string, { name: string }>; sql?: string; params?: unknown[]; locked: boolean; transactional: boolean }[] = [];
  const writes: { table: unknown; values: Row; transactional: boolean }[] = [];
  const insert = vi.fn();
  const update = vi.fn();
  let transactional = false;
  const label = (table: unknown) => table === candidates ? "candidate" : table === users ? "users" : "workforce";
  const database = {
    select(projection?: Record<string, { name: string }>) {
      let table: unknown;
      let rows: Row[] = [];
      let read: typeof reads[number];
      const chain = {
        from(source: unknown) {
          table = source;
          read = { table, projection, locked: false, transactional };
          reads.push(read);
          events.push(`${label(table)}-read`);
          if (table === candidates) rows = options.candidateMissing ? [] : [{ id: 30, email: options.candidateEmail ?? null, phone: "+201000000030", status: "accepted" }];
          else if (table === workforceAgents) rows = options.current === null ? [] : [options.current ?? rawAgent];
          else if (table === users) rows = options.logins ?? [];
          else throw new Error("Unexpected table in focused email test");
          return chain;
        },
        where(condition: SQL) {
          const query = dialect.sqlToQuery(condition);
          read.sql = query.sql;
          read.params = query.params;
          if (table === users) {
            // Check the REAL emitted SQL, not a permissive mocked where().
            expect(query.sql).toBe("LOWER(TRIM(`users`.`email`)) = ?");
            rows = rows.filter(row => typeof row.email === "string" && row.email.trim().toLowerCase() === query.params[0]);
          } else {
            const column = query.sql.match(/\.`([^`]+)` = \?$/)?.[1];
            if (!column) throw new Error(`Unexpected predicate: ${query.sql}`);
            rows = rows.filter(row => row[column] === query.params[0]);
          }
          return chain;
        },
        for(lock: string) {
          expect(lock).toBe("update");
          read.locked = true;
          events.push(`${label(table)}-lock`);
          return chain;
        },
        limit(count: number) { rows = rows.slice(0, count); return chain; },
        then(resolve: (value: Row[]) => unknown, reject?: (reason: unknown) => unknown) {
          if (table === options.failTable) return Promise.reject(new Error("lookup offline")).then(resolve, reject);
          const result = projection ? rows.map(row => Object.fromEntries(
            Object.entries(projection).map(([key, column]) => [key, row[column.name]]),
          )) : rows;
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return chain;
    },
    insert(table: unknown) {
      return { values: async (values: Row) => {
        expect(table).toBe(workforceAgents);
        insert(values);
        writes.push({ table, values, transactional });
        events.push("insert");
      } };
    },
    update(table: unknown) {
      return { set: (values: Row) => ({ where: async (_condition: SQL) => {
        expect([workforceAgents, candidates]).toContain(table);
        update(table, values);
        writes.push({ table, values, transactional });
        events.push(`${label(table)}-update`);
      } }) };
    },
    delete(table: unknown) {
      expect(table).toBe(batchCandidates);
      return { where: async (_condition: SQL) => { events.push("training-delete"); } };
    },
    transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      events.push("transaction-start");
      transactional = true;
      try {
        const result = await callback(database);
        events.push("transaction-commit");
        return result;
      } catch (error) {
        events.push("transaction-rollback");
        throw error;
      } finally { transactional = false; }
    }),
  };
  driver.database = database;
  // Only to initialize getDb's cache with the mocked pool; never real credentials.
  vi.stubEnv("DATABASE_URL", "mysql://mock-only.invalid/email-test");
  try { expect(await getDb()).toBe(database); }
  finally { vi.unstubAllEnvs(); }
  return { database, events, reads, writes, insert, update };
}

beforeEach(async () => {
  vi.unstubAllEnvs();
  await closeDbPool();
  expect(process.env.DATABASE_URL).toBeUndefined();
});

describe("Batch30 effective workforce email policy", () => {
  it("normalizes comparison only and leaves the valid input value unchanged", () => {
    const email = "  Agent@Example.test  ";
    expect(workforceEmailToCheck(ordinary, email)).toBe("agent@example.test");
    expect(email).toBe("  Agent@Example.test  ");
  });

  it.each([undefined, null, "", "   "])("does not look up an absent/blank email %j", async email => {
    expect(workforceEmailToCheck(ordinary, email)).toBeNull();
    await expect(assertWorkforceEmailNotStaffLogin({ select: vi.fn() } as never, ordinary, email)).resolves.toBeUndefined();
  });

  it.each(["team_lead", "manager", "hr", "ops_manager", "finance", "admin"])("exempts management employeeType %s", employeeType => {
    expect(workforceEmailToCheck({ employeeType, promotedAt: null }, staffEmail)).toBeNull();
  });

  it.each([0, 1730000000000])("exempts promoted agent timestamp %s, including zero", promotedAt => {
    expect(workforceEmailToCheck({ ...ordinary, promotedAt }, staffEmail)).toBeNull();
  });

  it.each(["user", "viewer", "", null, undefined])("does not classify nonstaff/unassigned role %j as staff", role => {
    expect(isWorkforceStaffLoginRole(role)).toBe(false);
  });

  it.each(["owner", "admin", "manager", "hr", "ops_manager", "team_lead", "finance", "bd", "future_staff_role"])("refuses staff role %s without changing permissions", role => {
    expect(isWorkforceStaffLoginRole(role)).toBe(true);
  });
});

describe("Batch30 actual createWorkforceAgent email guard (mocked driver)", () => {
  it("rejects omitted-input email inherited from the candidate before inserting or relabeling", async () => {
    const db = await mockDatabase({ candidateEmail: staffEmail, logins: [{ email: " staff@example.TEST ", role: "hr" }] });
    await expect(createWorkforceAgent(createInput)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.events).toEqual(["transaction-start", "candidate-read", "candidate-lock", "users-read", "users-lock", "transaction-rollback"]);
    expect(db.reads.every(read => read.transactional)).toBe(true);
  });

  it("rejects an explicit colliding email case-insensitively, including stored whitespace", async () => {
    const db = await mockDatabase({ candidateEmail: "safe@example.test", logins: [{ email: "  STAFF@EXAMPLE.TEST  ", role: "owner" }] });
    await expect(createWorkforceAgent({ ...createInput, email: " staff@example.test " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.reads.find(read => read.table === users)?.params).toEqual(["staff@example.test"]);
  });

  it("persists safe inherited email/phone unchanged and then applies the existing hiring labels", async () => {
    const email = "  Agent@Example.test  ";
    const db = await mockDatabase({ candidateEmail: email, logins: [{ email: staffEmail, role: "hr" }] });
    await expect(createWorkforceAgent(createInput)).resolves.toBeUndefined();
    expect(db.insert).toHaveBeenCalledWith({ ...createInput, email, phone: "+201000000030" });
    expect(db.writes[0].transactional).toBe(true);
    expect(db.events.indexOf("users-read")).toBeLessThan(db.events.indexOf("insert"));
    expect(db.events.slice(-3)).toEqual(["transaction-commit", "candidate-update", "training-delete"]);
  });

  it("uses explicit safe email rather than a colliding candidate fallback", async () => {
    const db = await mockDatabase({ candidateEmail: staffEmail, logins: [{ email: staffEmail, role: "admin" }] });
    await createWorkforceAgent({ ...createInput, email: "Safe@Example.test" });
    expect(db.insert).toHaveBeenCalledWith(expect.objectContaining({ email: "Safe@Example.test" }));
  });

  it("allows creation with no email anywhere and performs no staff lookup", async () => {
    const db = await mockDatabase({ candidateMissing: true });
    await createWorkforceAgent(createInput);
    expect(db.insert).toHaveBeenCalledWith(expect.objectContaining({ email: undefined }));
    expect(db.reads.some(read => read.table === users)).toBe(false);
  });

  it.each(["user", "viewer", null, undefined])("allows matching nonstaff/unassigned login %j without changing that login", async role => {
    const db = await mockDatabase({ candidateEmail: staffEmail, logins: [{ email: staffEmail, role }] });
    await createWorkforceAgent(createInput);
    expect(db.insert).toHaveBeenCalled();
    expect(db.writes.some(write => write.table === users)).toBe(false);
  });

  it("checks all matches rather than allowing a nonstaff first hit to hide a staff collision", async () => {
    const db = await mockDatabase({ candidateEmail: staffEmail, logins: [
      { email: staffEmail, role: "user" }, { email: staffEmail, role: "finance" },
    ] });
    await expect(createWorkforceAgent(createInput)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.insert).not.toHaveBeenCalled();
  });

  it.each([
    { employeeType: "manager", promotedAt: null },
    { employeeType: "agent", promotedAt: 0 },
  ])("permits legitimate management/promoted email supplied by a direct typed-extra-field caller %#", async identity => {
    const db = await mockDatabase({ candidateEmail: staffEmail, logins: [{ email: staffEmail, role: "manager" }] });
    // Structural extra fields are already persisted by the existing helper's spread.
    const directInput = { ...createInput, ...identity };
    await createWorkforceAgent(directInput);
    expect(db.insert).toHaveBeenCalledWith(expect.objectContaining({ ...identity, email: staffEmail }));
    expect(db.reads.some(read => read.table === users)).toBe(false);
  });

  it.each([candidates, users])("fails closed for candidate/staff lookup errors %#", async failTable => {
    const db = await mockDatabase({ candidateEmail: staffEmail, failTable });
    await expect(createWorkforceAgent(createInput)).rejects.toThrow("lookup offline");
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.events.at(-1)).toBe("transaction-rollback");
  });
});

describe("Batch30 actual updateWorkforceAgent email guard (mocked driver)", () => {
  it("rejects apparently unchanged candidate fallback copied onto a null workforce email", async () => {
    const db = await mockDatabase({ candidateEmail: staffEmail, current: rawAgent, logins: [{ email: staffEmail, role: "hr" }] });
    // getWorkforceAgentByCode displays this candidate fallback, but the raw row
    // still has email=null; submitting that display value is an actual email write.
    await expect(updateWorkforceAgent("T-30", { email: staffEmail })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.update).not.toHaveBeenCalled();
    expect(db.reads[0]).toMatchObject({ table: workforceAgents, locked: true, transactional: true });
    expect(Object.keys(db.reads[0].projection!)).toEqual(["campaignId", "teamId", "employeeType", "promotedAt"]);
    expect(db.reads.some(read => read.table === candidates)).toBe(false);
  });

  it("checks explicitly resubmitted legacy email even if equal to the stored workforce value", async () => {
    const db = await mockDatabase({ current: { ...rawAgent, email: staffEmail }, logins: [{ email: staffEmail, role: "admin" }] });
    await expect(updateWorkforceAgent("T-30", { email: staffEmail })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.update).not.toHaveBeenCalled();
  });

  it("rejects a case-only collision through the team-change transaction too", async () => {
    const db = await mockDatabase({ logins: [{ email: " STAFF@EXAMPLE.TEST ", role: "bd" }] });
    await expect(updateWorkforceAgent("T-30", { email: "staff@example.test", teamId: null })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.update).not.toHaveBeenCalled();
  });

  it.each([
    { employeeType: "manager", promotedAt: null },
    { employeeType: "hr", promotedAt: null },
    { employeeType: "agent", promotedAt: 0 },
    { employeeType: "agent", promotedAt: 1730000000000 },
  ])("allows management/promoted actual current-row email %#", async identity => {
    const db = await mockDatabase({ current: { ...rawAgent, ...identity }, logins: [{ email: staffEmail, role: "manager" }] });
    await updateWorkforceAgent("T-30", { email: staffEmail });
    expect(db.update).toHaveBeenCalledWith(workforceAgents, { email: staffEmail });
    expect(db.reads.some(read => read.table === users)).toBe(false);
    expect(db.writes[0].transactional).toBe(true);
  });

  it.each([{ fullName: "Unrelated edit" }, { avatarUrl: "https://example.test/avatar.png", email: undefined }])("does not block unrelated legacy-collision edit or rewrite email %#", async patch => {
    const db = await mockDatabase({ current: { ...rawAgent, email: staffEmail }, logins: [{ email: staffEmail, role: "owner" }], failTable: users });
    await updateWorkforceAgent("T-30", patch);
    expect(db.update).toHaveBeenCalledWith(workforceAgents, patch);
    expect(db.database.transaction).not.toHaveBeenCalled();
    expect(db.reads).toHaveLength(0);
    expect(db.writes[0].values.email).toBeUndefined();
  });

  it("does not block an unrelated team change due to a legacy email collision", async () => {
    const db = await mockDatabase({ current: { ...rawAgent, email: staffEmail }, logins: [{ email: staffEmail, role: "hr" }], failTable: users });
    await updateWorkforceAgent("T-30", { teamId: null });
    expect(db.update).toHaveBeenCalledWith(workforceAgents, { teamId: null });
    expect(db.writes[0].values).not.toHaveProperty("email");
    expect(db.reads.some(read => read.table === users)).toBe(false);
  });

  it("persists a safe email exactly without silently modifying unrelated fields", async () => {
    const db = await mockDatabase({ logins: [{ email: staffEmail, role: "owner" }] });
    const patch = { email: "  Safe@Example.test  ", alias: "Safe agent" };
    await updateWorkforceAgent("T-30", patch);
    expect(db.update).toHaveBeenCalledWith(workforceAgents, patch);
    expect(db.writes[0].values).not.toHaveProperty("teamId");
    expect(db.events).toEqual(["transaction-start", "workforce-read", "workforce-lock", "users-read", "users-lock", "workforce-update", "transaction-commit"]);
  });

  it("checks a safe email while preserving existing explicit team-unassignment behavior", async () => {
    const db = await mockDatabase();
    await updateWorkforceAgent("T-30", { email: "agent@example.test", teamId: null });
    expect(db.update).toHaveBeenCalledWith(workforceAgents, { email: "agent@example.test", teamId: null });
  });

  it("rejects email writes to a missing current row without a staff lookup", async () => {
    const db = await mockDatabase({ current: null });
    await expect(updateWorkforceAgent("T-30", { email: "safe@example.test" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.update).not.toHaveBeenCalled();
    expect(db.reads).toHaveLength(1);
  });

  it.each([workforceAgents, users])("fails closed on raw-row or staff lookup errors %#", async failTable => {
    const db = await mockDatabase({ failTable });
    await expect(updateWorkforceAgent("T-30", { email: "safe@example.test" })).rejects.toThrow("lookup offline");
    expect(db.update).not.toHaveBeenCalled();
    expect(db.events.at(-1)).toBe("transaction-rollback");
  });

  it("create and update fail closed when no database is available", async () => {
    expect(await getDb()).toBeNull();
    await expect(createWorkforceAgent(createInput)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    await expect(updateWorkforceAgent("T-30", { email: "safe@example.test" })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});
