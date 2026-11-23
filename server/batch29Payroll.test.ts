import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { MySqlDialect, getTableConfig } from "drizzle-orm/mysql-core";
import { payrollAdjustments, payrollRecords, workforceAgents } from "../drizzle/schema";
import { getDb } from "./db";
import { writeAudit } from "./audit";
import {
  createManagementPayrollEntry, getPayrollMonthsByWorkforceCode, getPayrollRecordByWorkforceCode,
  type ManagementPayrollInput,
} from "./batch29Payroll";

vi.mock("./db", () => ({ getDb: vi.fn() }));
vi.mock("./audit", () => ({ writeAudit: vi.fn().mockResolvedValue(true) }));

const dialect = new MySqlDialect();
const agent = { id: 29, traineeCode: "MGMT-29" };
const actor = { id: 9, openId: "hr-9", name: "Payroll HR", email: "hr@example.test", role: "hr" };
const input: ManagementPayrollInput = {
  staffCode: agent.traineeCode, month: "2026-11", baseSalary: 10000.29,
  bonuses: 500.01, deductions: 250.1, netPay: 99999.99, notes: "Approved salary",
};
type Row = Record<string, unknown>;
const staff: Row = {
  ...agent, employeeType: "manager", candidateId: 0, fullName: "Stable Management Identity",
  alias: "Visible manager", crdts: null,
};

/** Small evaluator for ONLY the equality/null/and/or SQL emitted here; unexpected SQL fails tests.
 * Predicates are compiled by the real MySQL dialect, not replaced with permissive where mocks.
 */
function matches(condition: SQL, row: Row): boolean {
  const query = dialect.sqlToQuery(condition);
  const tokens = query.sql.match(/`[^`]+`\.`[^`]+`|\?|\(|\)|=|\b(?:and|or|is|null|BINARY)\b/gi) ?? [];
  let position = 0;
  let parameter = 0;
  function atom(): boolean {
    if (tokens[position] === "(") {
      position++;
      const result = disjunction();
      expect(tokens[position++]).toBe(")");
      return result;
    }
    if (tokens[position]?.toUpperCase() === "BINARY") position++;
    const column = tokens[position++].match(/\.`([^`]+)`$/)?.[1];
    if (!column) throw new Error(`Unsupported SQL predicate: ${query.sql}`);
    if (tokens[position]?.toLowerCase() === "is") {
      position++;
      expect(tokens[position++].toLowerCase()).toBe("null");
      return row[column] === null; // undefined is not a legitimate null-owned persisted row
    }
    expect(tokens[position++]).toBe("=");
    expect(tokens[position++]).toBe("?");
    return row[column] === query.params[parameter++];
  }
  function conjunction(): boolean {
    let result = atom();
    while (tokens[position]?.toLowerCase() === "and") {
      position++;
      const right = atom();
      result = result && right;
    }
    return result;
  }
  function disjunction(): boolean {
    let result = conjunction();
    while (tokens[position]?.toLowerCase() === "or") {
      position++;
      const right = conjunction();
      result = result || right;
    }
    return result;
  }
  const result = disjunction();
  expect(position).toBe(tokens.length);
  expect(parameter).toBe(query.params.length);
  return result;
}

function mockDatabase(options: {
  staff?: Row[];
  records?: Row[];
  adjustments?: Row[];
  insertError?: unknown;
  queryError?: Error;
} = {}) {
  const predicates: { table: unknown; condition: SQL }[] = [];
  const orders: SQL[] = [];
  const events: string[] = [];
  const stored = vi.fn((values: Row) => {
    events.push("insert");
    return { $returningId: vi.fn(async () => {
      if (options.insertError) throw options.insertError;
      return [{ id: 290 }];
    }) };
  });
  const select = vi.fn((projection?: Record<string, { name: string }>, distinct = false) => {
    let rows: Row[] = [];
    const chain = {
      from(table: unknown) {
        events.push(table === workforceAgents ? "staff-read" : table === payrollRecords ? "payroll-read" : "adjustments-read");
        rows = [...(table === workforceAgents ? options.staff ?? [staff]
          : table === payrollRecords ? options.records ?? [] : options.adjustments ?? [])];
        const where = (condition: SQL) => {
          predicates.push({ table, condition });
          rows = rows.filter(row => matches(condition, row));
          return chain;
        };
        chain.where = where;
        return chain;
      },
      where(_condition: SQL) { return chain; },
      for(lock: string) { events.push(`lock-${lock}`); return chain; },
      limit(count: number) { rows = rows.slice(0, count); return chain; },
      orderBy(condition: SQL) {
        orders.push(condition);
        const orderSql = dialect.sqlToQuery(condition).sql;
        const column = orderSql.match(/\.`([^`]+)` desc$/)?.[1];
        if (!column) throw new Error(`Unsupported ordering ${orderSql}`);
        rows.sort((a, b) => a[column]! < b[column]! ? 1 : a[column]! > b[column]! ? -1 : 0);
        return chain;
      },
      then(resolve: (value: Row[]) => unknown, reject?: (reason: unknown) => unknown) {
        if (options.queryError) return Promise.reject(options.queryError).then(resolve, reject);
        let result = projection ? rows.map(row => Object.fromEntries(
          Object.entries(projection).map(([key, column]) => [key, row[column.name]]),
        )) : rows;
        if (distinct) result = Array.from(new Map(result.map(row => [JSON.stringify(row), row])).values());
        return Promise.resolve(result).then(resolve, reject);
      },
    };
    return chain;
  });
  const db = {
    select: (projection?: Record<string, { name: string }>) => select(projection),
    selectDistinct: (projection: Record<string, { name: string }>) => select(projection, true),
    insert: vi.fn((table: unknown) => {
      expect(table).toBe(payrollRecords);
      return { values: stored };
    }),
    transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      events.push("transaction-start");
      const result = await callback(db);
      events.push("transaction-commit");
      return result;
    }),
  };
  vi.mocked(getDb).mockResolvedValue(db as never);
  return { db, stored, predicates, orders, events };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getDb).mockResolvedValue(null);
  vi.mocked(writeAudit).mockResolvedValue(true);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

const payrollFixtures: Row[] = [
  { id: 1, workforceAgentId: 29, agentCode: "old-code", month: "2026-09", crdts: "unrelated" },
  { id: 2, workforceAgentId: null, agentCode: "MGMT-29", month: "2026-11", crdts: "" },
  { id: 3, workforceAgentId: 29, agentCode: "renamed-code", month: "2026-11", crdts: null },
  { id: 4, workforceAgentId: 800, agentCode: "MGMT-29", month: "2026-12", crdts: "" },
  { id: 5, workforceAgentId: null, agentCode: "MGMT-290", month: "2026-12", crdts: "" },
  { id: 6, workforceAgentId: null, agentCode: "", month: "2026-12", crdts: "" },
  { id: 7, workforceAgentId: null, agentCode: "mgmt-29", month: "2026-12", crdts: "" },
  { id: 8, workforceAgentId: null, agentCode: "MGMT-29 ", month: "2026-12", crdts: "" },
];

describe("Batch29 workforce-code fallback readers", () => {
  it("returns descending distinct months, excluding other owners and nonexact/blank legacy codes", async () => {
    const db = mockDatabase({ records: payrollFixtures });
    await expect(getPayrollMonthsByWorkforceCode(agent)).resolves.toEqual(["2026-11", "2026-09"]);
    const query = dialect.sqlToQuery(db.predicates[0].condition);
    expect(query).toMatchObject({
      sql: "(`payroll_records`.`workforceAgentId` = ? or (`payroll_records`.`workforceAgentId` is null and BINARY `payroll_records`.`agentCode` = ?))",
      params: [29, "MGMT-29"],
    });
    expect(dialect.sqlToQuery(db.orders[0]).sql).toBe("`payroll_records`.`month` desc");
  });

  it("chooses newest id with existing-style duplicate diagnostic and only same-month owned/exact-code adjustments", async () => {
    const adjustments = [
      { id: 11, workforceAgentId: 29, crdts: "", month: "2026-11" },
      { id: 12, workforceAgentId: 29, crdts: "renamed", month: "2026-11" },
      { id: 13, workforceAgentId: null, crdts: "MGMT-29", month: "2026-11" },
      { id: 14, workforceAgentId: 800, crdts: "MGMT-29", month: "2026-11" },
      { id: 15, workforceAgentId: null, crdts: "", month: "2026-11" },
      { id: 16, workforceAgentId: null, crdts: "MGMT-290", month: "2026-11" },
      { id: 17, workforceAgentId: 29, crdts: "MGMT-29", month: "2026-10" },
      { id: 18, workforceAgentId: null, crdts: "mgmt-29", month: "2026-11" },
      { id: 19, workforceAgentId: null, crdts: "MGMT-29 ", month: "2026-11" },
    ];
    const db = mockDatabase({ records: payrollFixtures, adjustments });
    const result = await getPayrollRecordByWorkforceCode(agent, "2026-11");
    expect(result?.id).toBe(3);
    expect(result?.adjustments.map(adjustment => adjustment.id)).toEqual([11, 12, 13]);
    expect(console.warn).toHaveBeenCalledWith("[payroll] 2 payroll rows for MGMT-29 in 2026-11: ids 3,2");
    expect(dialect.sqlToQuery(db.orders[0]).sql).toBe("`payroll_records`.`id` desc");
    expect(dialect.sqlToQuery(db.predicates[1].condition)).toMatchObject({
      sql: "(`payroll_adjustments`.`month` = ? and (`payroll_adjustments`.`workforceAgentId` = ? or (`payroll_adjustments`.`workforceAgentId` is null and BINARY `payroll_adjustments`.`crdts` = ?)))",
      params: ["2026-11", 29, "MGMT-29"],
    });
  });

  it.each(["", "   "])("blank code %j never enables legacy blank matches but own-id still works", async traineeCode => {
    const db = mockDatabase({ records: payrollFixtures, adjustments: [
      { id: 10, workforceAgentId: null, crdts: traineeCode, month: "2026-11" },
      { id: 11, workforceAgentId: 29, crdts: "", month: "2026-11" },
    ] });
    expect(await getPayrollMonthsByWorkforceCode({ ...agent, traineeCode })).toEqual(["2026-11", "2026-09"]);
    const record = await getPayrollRecordByWorkforceCode({ ...agent, traineeCode }, "2026-11");
    expect(record?.id).toBe(3);
    expect(record?.adjustments.map(row => row.id)).toEqual([11]);
    expect(dialect.sqlToQuery(db.predicates[0].condition).params).toEqual([29]);
  });

  it("returns null without adjustment lookup if no own record exists", async () => {
    const db = mockDatabase({ records: payrollFixtures.filter(row => row.workforceAgentId === 800) });
    expect(await getPayrollRecordByWorkforceCode(agent, "2026-12")).toBeNull();
    expect(db.predicates).toHaveLength(1);
  });

  it("fails closed when getDb returns null", async () => {
    expect(await getPayrollMonthsByWorkforceCode(agent)).toEqual([]);
    expect(await getPayrollRecordByWorkforceCode(agent, "2026-11")).toBeNull();
  });

  it("fails closed for connection/query failures", async () => {
    vi.mocked(getDb).mockRejectedValue(new Error("connection unavailable"));
    expect(await getPayrollMonthsByWorkforceCode(agent)).toEqual([]);
    expect(await getPayrollRecordByWorkforceCode(agent, "2026-11")).toBeNull();
    mockDatabase({ records: payrollFixtures, queryError: new Error("offline") });
    expect(await getPayrollMonthsByWorkforceCode(agent)).toEqual([]);
    expect(await getPayrollRecordByWorkforceCode(agent, "2026-11")).toBeNull();
  });

  it.each([0, -1, NaN, 1.5])("invalid immutable owner %s is never queried", async id => {
    expect(await getPayrollMonthsByWorkforceCode({ ...agent, id })).toEqual([]);
    expect(await getPayrollRecordByWorkforceCode({ ...agent, id }, "2026-11")).toBeNull();
    expect(getDb).not.toHaveBeenCalled();
  });
});

describe("Batch29 management payroll creation", () => {
  it("locks stable staff in a transaction and writes canonical decimal fields with computed net", async () => {
    const db = mockDatabase();
    vi.mocked(writeAudit).mockImplementation(async () => {
      expect(db.events.at(-1)).toBe("transaction-commit");
      return true;
    });
    await expect(createManagementPayrollEntry(input, actor)).resolves.toEqual({ ok: true, id: 290 });
    expect(db.db.transaction).toHaveBeenCalledTimes(1);
    expect(db.events).toEqual(["transaction-start", "staff-read", "lock-update", "payroll-read", "insert", "transaction-commit"]);
    const values = db.stored.mock.calls[0][0];
    expect(values).toMatchObject({
      agentCode: "MGMT-29", workforceAgentId: 29, candidateId: null, alias: "Visible manager", crdts: null,
      month: "2026-11", baseSalary: "10000.29", coachingBonus: "500.01", totalDeductions: "250.10",
      deductions: "250.10", commission: "0.00", commissionEgp: "0.00", netPay: "10250.20",
      notes: "Approved salary", uploadedBy: "Payroll HR", paymentStatus: "pending", status: "pending",
    });
    expect(values.uploadedAt).toEqual(expect.any(Number));
    expect(values.recordUpdatedAt).toBe(values.uploadedAt);
    expect(values).not.toHaveProperty("bonuses");
    expect(values).not.toHaveProperty("createdBy");
    expect(writeAudit).toHaveBeenCalledWith(actor, "create_management_payroll", "payroll", "290",
      JSON.stringify({ staffCode: "MGMT-29", month: "2026-11" }), { after: { id: 290, ...values } });
    expect(JSON.stringify(vi.mocked(writeAudit).mock.calls)).not.toContain("99999.99");
    expect(dialect.sqlToQuery(db.predicates[0].condition)).toMatchObject({
      sql: "BINARY `workforce_agents`.`traineeCode` = ?", params: ["MGMT-29"],
    });
  });

  it.each(["team_lead", "manager", "hr", "ops_manager", "finance", "admin"])("accepts actual schema management employeeType %s", async employeeType => {
    mockDatabase({ staff: [{ ...staff, employeeType }] });
    await expect(createManagementPayrollEntry(input, actor)).resolves.toMatchObject({ ok: true });
  });

  // Batch 38 (owner decision): management = anyone who is not an agent, so only "agent" (or no type) is refused.
  it.each(["agent", ""])("does not treat employeeType '%s' as valid management", async employeeType => {
    const db = mockDatabase({ staff: [{ ...staff, employeeType }] });
    await expect(createManagementPayrollEntry(input, actor)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.stored).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("does not fabricate nonexistent staff or match a name/email instead", async () => {
    const db = mockDatabase({ staff: [] });
    await expect(createManagementPayrollEntry(input, actor)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.stored).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it.each(["", "   ", "M".repeat(101)])("rejects empty/oversized stable code %j before DB access", async staffCode => {
    await expect(createManagementPayrollEntry({ ...input, staffCode }, actor)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each(["2026-00", "2026-13", "2026-1", "26-11", "0000-11", "2026-11-01", " 2026-11"])("rejects invalid calendar month %s", async month => {
    await expect(createManagementPayrollEntry({ ...input, month }, actor)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each(["baseSalary", "bonuses", "deductions", "netPay"] as const)("rejects invalid/nonfinite/negative/oversized/more-than-two-decimal %s", async field => {
    for (const value of [NaN, Infinity, -Infinity, -1, 1.001, 0.001, 100000000, "1.00"] as const) {
      await expect(createManagementPayrollEntry({ ...input, [field]: value } as ManagementPayrollInput, actor))
        .rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each([
    { baseSalary: 100, bonuses: 0, deductions: 100.01 },
    { baseSalary: 99999999.99, bonuses: 0.01, deductions: 0 },
  ])("rejects negative or overflowing computed net %#", async amounts => {
    await expect(createManagementPayrollEntry({ ...input, ...amounts }, actor)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(getDb).not.toHaveBeenCalled();
  });

  it("accepts maximum amount/zero net and optional netPay/notes", async () => {
    const db = mockDatabase();
    await createManagementPayrollEntry({ staffCode: input.staffCode, month: "2026-12",
      baseSalary: 99999999.99, bonuses: 0, deductions: 99999999.99 }, actor);
    expect(db.stored).toHaveBeenCalledWith(expect.objectContaining({
      baseSalary: "99999999.99", coachingBonus: "0.00", netPay: "0.00", notes: null,
    }));
  });

  it("preserves full 100-character code independent of long/colliding visible names", async () => {
    const code = "MGMT-" + "X".repeat(95);
    const db = mockDatabase({ staff: [{ ...staff, traineeCode: code, alias: null, fullName: "Same visible prefix ".repeat(12), candidateId: 44, crdts: "114001" }] });
    await createManagementPayrollEntry({ ...input, staffCode: code }, actor);
    expect(db.stored).toHaveBeenCalledWith(expect.objectContaining({ agentCode: code,
      workforceAgentId: 29, candidateId: 44, crdts: "114001", alias: ("Same visible prefix ".repeat(12)).slice(0, 100) }));
    expect(String(db.stored.mock.calls[0][0].agentCode)).toHaveLength(100);
  });

  it("does not silently truncate CRDTS identity when payroll column is narrower", async () => {
    const db = mockDatabase({ staff: [{ ...staff, crdts: "1".repeat(101) }] });
    await expect(createManagementPayrollEntry(input, actor)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.stored).not.toHaveBeenCalled();
  });

  it.each([null, "", "   "])("stores blank CRDTS %j as null, never an empty identity", async crdts => {
    const db = mockDatabase({ staff: [{ ...staff, crdts }] });
    await createManagementPayrollEntry(input, actor);
    expect(db.stored.mock.calls[0][0].crdts).toBeNull();
  });

  it.each([
    { id: 80, workforceAgentId: 29, agentCode: "older-code", month: "2026-11" },
    { id: 81, workforceAgentId: null, agentCode: "MGMT-29", month: "2026-11" },
    { id: 82, workforceAgentId: 800, agentCode: "MGMT-29", month: "2026-11" },
  ])("rejects immutable-owner or unique staff/month duplicate %# after locking staff", async record => {
    const db = mockDatabase({ records: [record] });
    await expect(createManagementPayrollEntry(input, actor)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.events).toEqual(["transaction-start", "staff-read", "lock-update", "payroll-read"]);
    expect(db.stored).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("allows the same staff in a different month and retains the existing unique index", async () => {
    mockDatabase({ records: [{ id: 80, workforceAgentId: 29, agentCode: "MGMT-29", month: "2026-10" }] });
    await expect(createManagementPayrollEntry(input, actor)).resolves.toMatchObject({ ok: true });
    const index = getTableConfig(payrollRecords).indexes.find(item => item.config.name === "uq_payroll_agentcode_month");
    expect(index?.config.unique).toBe(true);
    expect(index?.config.columns.map(column => "name" in column ? column.name : null)).toEqual(["agentCode", "month"]);
  });

  it.each([
    { code: "ER_DUP_ENTRY", errno: 1062 },
    { cause: { code: "ER_DUP_ENTRY", errno: 1062 } },
    { cause: { cause: { errno: 1062 } } },
  ])("converts actual mysql2/Drizzle duplicate-key race %# to CONFLICT", async insertError => {
    mockDatabase({ insertError });
    await expect(createManagementPayrollEntry(input, actor)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("does not relabel unrelated write failures containing duplicate text", async () => {
    const insertError = new Error("duplicate connection failure");
    mockDatabase({ insertError });
    await expect(createManagementPayrollEntry(input, actor)).rejects.toBe(insertError);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it.each(["manager", "finance", "admin", "agent"])("preserves HR/owner-only writer policy for %s", async role => {
    await expect(createManagementPayrollEntry(input, { ...actor, role })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getDb).not.toHaveBeenCalled();
  });

  it("owner may write and audit failure does not undo the committed business action", async () => {
    const db = mockDatabase();
    vi.mocked(writeAudit).mockResolvedValue(false);
    await expect(createManagementPayrollEntry(input, { ...actor, role: "owner", name: null })).resolves.toEqual({ ok: true, id: 290 });
    expect(db.stored.mock.calls[0][0].uploadedBy).toBe(actor.email);
  });

  it("fails closed if DB is unavailable", async () => {
    await expect(createManagementPayrollEntry(input, actor)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(writeAudit).not.toHaveBeenCalled();
  });
});
