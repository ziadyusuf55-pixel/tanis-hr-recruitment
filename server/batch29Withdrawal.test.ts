/** Pending-only withdrawal contract. No live DB, router or best-effort audit writer. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { agentSeparations, auditLog, workforceAgents, type AgentSeparation } from "../drizzle/schema";
import { withRequestId } from "./_core/requestContext";

vi.mock("./db", () => ({ getDb: vi.fn() }));
vi.mock("./audit", () => ({ writeAudit: vi.fn() }));
import { getDb } from "./db";
import { writeAudit } from "./audit";
import { withdrawPendingResignation, type WithdrawalActor } from "./withdrawResignation";

const actor: WithdrawalActor = { name: "Withdrawal tester", openId: "batch29-hr", role: "hr" };
const input = { traineeCode: "T-B29", separationId: 29, reason: "Agent withdrew notice; retain current assignment." };
const dialect = new MySqlDialect();

function separation(patch: Partial<AgentSeparation> = {}): AgentSeparation {
  return {
    id: 29, agentCode: "T-B29", type: "resignation_request", reason: "Original resignation: personal reasons عربى",
    lastWorkingDay: "2026-12-31", requestedAt: 1_794_800_000_000, effectiveAt: 1_798_761_599_999,
    approvedBy: "Original HR approver", approvedAt: 1_794_800_001_000, appliedAt: null,
    createdAt: new Date("2026-11-17T10:11:12.000Z"), ...patch,
  };
}
function initialState() {
  return {
    separations: [
      separation(),
      separation({ id: 30, reason: "Another pending request; must not be removed" }),
      separation({ id: 31, type: "termination" }),
      separation({ id: 32, type: "on_spot", appliedAt: 123 }),
      separation({ id: 33, agentCode: "T-OTHER" }),
    ],
    workforce: [{
      id: 290, traineeCode: "T-B29", candidateId: 929, agentStatus: "active", isActive: true,
      teamId: 44, teamLeader: "Unchanged TL", campaignId: 55, crdts: "114063 (1)",
      dialerCredentials: "existing credentials", sessionRevokedAt: 321, salarySettled: false,
      rehireEligible: false, rehireNote: "Keep original safeguard", updatedAt: new Date(0),
    }],
    credentials: [{ traineeCode: "T-B29", passwordHash: "unchanged", candidateId: 929 }],
    candidates: [{ id: 929, status: "mock_passed", updatedAt: new Date(0) }],
    payroll: [{ id: 88, crdts: "114063 (1)", netPay: "500.00", paymentStatus: "paid" }],
    audits: [] as Array<Record<string, unknown>>,
  };
}
type State = ReturnType<typeof initialState>;
type HarnessOptions = {
  state?: State;
  deleteResult?: unknown;
  auditResult?: unknown;
  auditError?: Error;
  readError?: Error;
  deleteError?: Error;
  simulateClaimAfterRead?: boolean;
};

/** Compile the real Drizzle condition so the mock cannot hide a broad DELETE. */
function predicate(condition: SQL) {
  const query = dialect.sqlToQuery(condition);
  const matches = [...query.sql.matchAll(/`[^`]+`\.`([^`]+)`\s*(= \?|is null)/gi)];
  if (matches.length === 0 || /\bor\b/i.test(query.sql)) throw new Error(`Unexpected predicate: ${query.sql}`);
  return (row: Record<string, unknown>) => {
    let index = 0;
    const checks = matches.map(match => match[2].toLowerCase() === "is null"
      ? row[match[1]] === null
      : row[match[1]] === query.params[index++]);
    if (index !== query.params.length) throw new Error("Unparsed predicate parameters");
    return checks.every(Boolean);
  };
}

/** Only successful callback completion publishes staged changes, like a DB tx. */
function harness(options: HarnessOptions = {}) {
  let committed = structuredClone(options.state ?? initialState());
  const events: string[] = [];
  const reads: Array<{ table: unknown; condition: SQL; lock: string | undefined }> = [];
  const deleteWhere = vi.fn();
  const auditValues = vi.fn();
  const update = vi.fn(() => { throw new Error("Withdrawal must not update any table"); });
  const deleteTable = vi.fn();
  const insertTable = vi.fn();
  const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
    events.push("begin");
    const staged = structuredClone(committed);
    const tx = {
      select: vi.fn(() => {
        let table: unknown;
        let condition: SQL;
        let lock: string | undefined;
        const builder = {
          from(value: unknown) { table = value; return builder; },
          where(value: SQL) { condition = value; return builder; },
          for(value: string) { lock = value; return builder; },
          async limit(_limit: number) {
            reads.push({ table, condition, lock });
            if (lock !== "update") throw new Error("Current locking read required");
            if (options.readError) throw options.readError;
            const rows = table === agentSeparations ? staged.separations : table === workforceAgents ? staged.workforce : null;
            if (!rows) throw new Error("Unexpected selected table");
            events.push(table === agentSeparations ? "lock-separation" : "lock-workforce");
            const result = structuredClone(rows.filter(row => predicate(condition)(row)).slice(0, 1));
            // Defense-in-depth against a changed claim between the check/delete.
            if (table === agentSeparations && options.simulateClaimAfterRead) staged.separations[0].appliedAt = 999;
            return result;
          },
        };
        return builder;
      }),
      update,
      delete(table: unknown) {
        deleteTable(table);
        if (table !== agentSeparations) throw new Error("Withdrawal must not delete credentials or any other table");
        return { async where(condition: SQL) {
          deleteWhere(condition);
          events.push("delete-exact");
          if (options.deleteError) throw options.deleteError;
          const previous = staged.separations.length;
          staged.separations = staged.separations.filter(row => !predicate(condition)(row));
          return Object.hasOwn(options, "deleteResult") ? options.deleteResult : [{ affectedRows: previous - staged.separations.length }, []];
        } };
      },
      insert(table: unknown) {
        insertTable(table);
        if (table !== auditLog) throw new Error("Withdrawal must insert only its durable audit");
        return { async values(values: Record<string, unknown>) {
          auditValues(values);
          events.push("audit-insert");
          if (options.auditError) throw options.auditError;
          staged.audits.push(structuredClone(values));
          return Object.hasOwn(options, "auditResult") ? options.auditResult : [{ affectedRows: 1, insertId: 501 }, []];
        } };
      },
    };
    try {
      const result = await callback(tx);
      committed = staged;
      events.push("commit");
      return result;
    } catch (error) {
      events.push("rollback");
      throw error;
    }
  });
  // Root DB has no mutation methods: every write must use the callback's tx.
  vi.mocked(getDb).mockResolvedValue({ transaction } as unknown as NonNullable<Awaited<ReturnType<typeof getDb>>>);
  return { state: () => committed, events, reads, transaction, deleteWhere, auditValues, update, deleteTable, insertTable };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockResolvedValue(null);
});

describe("Batch 29 — pending-only resignation withdrawal", () => {
  it("locks the exact row, deletes only it, and commits a full before-image/actor/reason audit", async () => {
    const original = initialState();
    const h = harness({ state: original });
    const result = await withRequestId("batch29-withdrawal-request", () => withdrawPendingResignation(input, actor));
    expect(result).toEqual({ success: true, traineeCode: input.traineeCode, separationId: input.separationId });
    expect(h.transaction).toHaveBeenCalledTimes(1);
    expect(h.events).toEqual(["begin", "lock-separation", "lock-workforce", "delete-exact", "audit-insert", "commit"]);
    expect(h.reads).toHaveLength(2);
    expect(h.reads.every(read => read.lock === "update")).toBe(true);
    expect(dialect.sqlToQuery(h.reads[0].condition).params).toEqual([29]);
    expect(dialect.sqlToQuery(h.reads[1].condition).params).toEqual(["T-B29"]);
    const deletion = dialect.sqlToQuery(h.deleteWhere.mock.calls[0][0]);
    expect(deletion.params).toEqual([29, "T-B29", "resignation_request"]);
    expect(deletion.sql).toContain("`agent_separations`.`appliedAt` is null");
    expect(h.state().separations).toEqual(original.separations.filter(row => row.id !== 29));
    expect(h.state().audits).toHaveLength(1);
    const audit = h.state().audits[0];
    expect(audit).toMatchObject({
      actorName: actor.name, actorOpenId: actor.openId, actorRole: actor.role,
      action: "withdraw_resignation", targetType: "agent", targetId: "T-B29", requestId: "batch29-withdrawal-request",
    });
    expect(JSON.parse(audit.beforeJson as string)).toEqual(JSON.parse(JSON.stringify(original.separations[0])));
    expect(Object.keys(JSON.parse(audit.beforeJson as string))).toEqual(Object.keys(original.separations[0]));
    expect(JSON.parse(audit.detail as string)).toEqual({ separationId: 29, reason: input.reason });
    expect(JSON.parse(audit.afterJson as string)).toEqual({ separationId: 29, agentCode: "T-B29", withdrawn: true, reason: input.reason });
    expect(audit.createdAt).toEqual(expect.any(Number));
    for (const key of ["workforce", "credentials", "candidates", "payroll"] as const) expect(h.state()[key]).toEqual(original[key]);
    expect(h.update).not.toHaveBeenCalled();
    expect(h.deleteTable.mock.calls).toEqual([[agentSeparations]]);
    expect(h.insertTable.mock.calls).toEqual([[auditLog]]);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("preserves nullable original fields and records an omitted withdrawal reason as null", async () => {
    const state = initialState();
    state.separations[0] = separation({ reason: null, approvedBy: null, approvedAt: null, effectiveAt: null, lastWorkingDay: null, requestedAt: null });
    const h = harness({ state });
    await withdrawPendingResignation({ traineeCode: "T-B29", separationId: 29 }, { ...actor, name: null });
    expect(JSON.parse(h.state().audits[0].beforeJson as string)).toEqual(JSON.parse(JSON.stringify(state.separations[0])));
    expect(JSON.parse(h.state().audits[0].detail as string).reason).toBeNull();
    expect(h.state().audits[0]).toMatchObject({ actorName: "system", requestId: null });
  });

  it.each(["active", "inactive", "frozen"])("withdraws without reactivation for nonterminal status %s", async status => {
    const state = initialState();
    state.workforce[0].agentStatus = status;
    state.workforce[0].isActive = false;
    const h = harness({ state });
    await withdrawPendingResignation(input, actor);
    expect(h.state().workforce).toEqual(state.workforce);
    expect(h.update).not.toHaveBeenCalled();
  });

  it.each([
    { label: "missing ID", id: 900, code: "NOT_FOUND" },
    { label: "another agent's ID", id: 33, code: "NOT_FOUND" },
    { label: "termination type", id: 31, code: "BAD_REQUEST" },
    { label: "on-spot type", id: 32, code: "BAD_REQUEST" },
  ])("denies $label without deleting or auditing", async ({ id, code }) => {
    const h = harness();
    const before = structuredClone(h.state());
    await expect(withdrawPendingResignation({ ...input, separationId: id }, actor)).rejects.toMatchObject({ code });
    expect(h.state()).toEqual(before);
    expect(h.events.at(-1)).toBe("rollback");
    expect(h.deleteWhere).not.toHaveBeenCalled();
    expect(h.auditValues).not.toHaveBeenCalled();
  });

  it.each([0, 123_456])("denies appliedAt=%s and points to existing rehire safeguards", async appliedAt => {
    const state = initialState();
    state.separations[0].appliedAt = appliedAt;
    const h = harness({ state });
    await expect(withdrawPendingResignation(input, actor)).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("existing rehire safeguards") });
    expect(h.state()).toEqual(state);
    expect(h.deleteWhere).not.toHaveBeenCalled();
  });

  it.each(["resigned", "terminated", "blacklisted", "unexpected-status"])("denies terminal/unknown workforce status %s with rehire guidance", async status => {
    const state = initialState();
    state.workforce[0].agentStatus = status;
    const h = harness({ state });
    await expect(withdrawPendingResignation(input, actor)).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("existing rehire safeguards") });
    expect(h.state()).toEqual(state);
    expect(h.deleteWhere).not.toHaveBeenCalled();
    expect(h.auditValues).not.toHaveBeenCalled();
  });

  it("denies a missing workforce row", async () => {
    const state = initialState();
    state.workforce = [];
    const h = harness({ state });
    await expect(withdrawPendingResignation(input, actor)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.state()).toEqual(state);
    expect(h.deleteWhere).not.toHaveBeenCalled();
  });

  it.each([
    { label: "zero affected rows", result: [{ affectedRows: 0 }] },
    { label: "multiple affected rows", result: [{ affectedRows: 2 }] },
    { label: "missing count", result: [{}] },
    { label: "undefined result", result: undefined },
    { label: "string count", result: [{ affectedRows: "1" }] },
  ])("fails closed for delete $label and rolls back", async ({ result }) => {
    const h = harness({ deleteResult: result });
    const before = structuredClone(h.state());
    await expect(withdrawPendingResignation(input, actor)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.state()).toEqual(before);
    expect(h.events.at(-1)).toBe("rollback");
    expect(h.auditValues).not.toHaveBeenCalled();
  });

  it("conditional deletion loses an appliedAt claim race without auditing", async () => {
    const h = harness({ simulateClaimAfterRead: true });
    const before = structuredClone(h.state());
    await expect(withdrawPendingResignation(input, actor)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.state()).toEqual(before);
    expect(h.auditValues).not.toHaveBeenCalled();
  });

  it("a repeated withdrawal fails without removing another pending request", async () => {
    const h = harness();
    await withdrawPendingResignation(input, actor);
    const afterFirst = structuredClone(h.state());
    await expect(withdrawPendingResignation(input, actor)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.state()).toEqual(afterFirst);
    expect(h.state().separations.some(row => row.id === 30)).toBe(true);
    expect(h.auditValues).toHaveBeenCalledTimes(1);
  });

  it("propagates an audit insert failure and rolls back the already-staged deletion", async () => {
    const auditError = new Error("Durable audit storage unavailable");
    const h = harness({ auditError });
    const before = structuredClone(h.state());
    await expect(withdrawPendingResignation(input, actor)).rejects.toBe(auditError);
    expect(h.events).toEqual(["begin", "lock-separation", "lock-workforce", "delete-exact", "audit-insert", "rollback"]);
    expect(h.state()).toEqual(before);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it.each([
    { label: "zero", result: [{ affectedRows: 0 }] },
    { label: "multiple", result: [{ affectedRows: 2 }] },
    { label: "unrecognized", result: {} },
  ])("rolls back deletion when durable audit affected count is $label", async ({ result }) => {
    const h = harness({ auditResult: result });
    const before = structuredClone(h.state());
    await expect(withdrawPendingResignation(input, actor)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(h.state()).toEqual(before);
    expect(h.events.at(-1)).toBe("rollback");
  });

  it("accepts explicit one-row rowsAffected result shapes without assuming unknown counts", async () => {
    const h = harness({ deleteResult: { rowsAffected: 1 }, auditResult: { rowsAffected: 1 } });
    await expect(withdrawPendingResignation(input, actor)).resolves.toMatchObject({ success: true });
    expect(h.events.at(-1)).toBe("commit");
  });

  it.each(["readError", "deleteError"] as const)("propagates %s and publishes no partial changes", async key => {
    const error = new Error(`${key}: database failure`);
    const h = harness({ [key]: error });
    const before = structuredClone(h.state());
    await expect(withdrawPendingResignation(input, actor)).rejects.toBe(error);
    expect(h.state()).toEqual(before);
    expect(h.auditValues).not.toHaveBeenCalled();
  });

  it("refuses oversized full before-images rather than truncating history", async () => {
    const state = initialState();
    state.separations[0].reason = "界".repeat(22_000);
    const h = harness({ state });
    await expect(withdrawPendingResignation(input, actor)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(h.state()).toEqual(state);
    expect(h.deleteWhere).not.toHaveBeenCalled();
    expect(h.auditValues).not.toHaveBeenCalled();
  });

  it("preserves a long complete before-image that exceeds best-effort audit's truncation threshold", async () => {
    const state = initialState();
    state.separations[0].reason = "x".repeat(61_000);
    const h = harness({ state });
    await withdrawPendingResignation(input, actor);
    expect(JSON.parse(h.state().audits[0].beforeJson as string).reason).toBe(state.separations[0].reason);
    expect(h.state().audits[0].beforeJson).not.toContain("[truncated]");
  });

  it("refuses oversized cancellation reasons without deleting", async () => {
    const h = harness();
    const before = structuredClone(h.state());
    await expect(withdrawPendingResignation({ ...input, reason: "界".repeat(22_000) }, actor)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(h.state()).toEqual(before);
    expect(h.deleteWhere).not.toHaveBeenCalled();
  });

  it.each([
    { ...input, traineeCode: "" }, { ...input, traineeCode: " " }, { ...input, traineeCode: "x".repeat(101) },
    { ...input, separationId: 0 }, { ...input, separationId: -1 }, { ...input, separationId: 1.5 }, { ...input, separationId: NaN },
  ])("rejects invalid identity input before opening a transaction ($traineeCode, $separationId)", async invalid => {
    const h = harness();
    await expect(withdrawPendingResignation(invalid, actor)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.transaction).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });

  it("rejects a missing auditable actor identity", async () => {
    const h = harness();
    await expect(withdrawPendingResignation(input, { ...actor, openId: "" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it("fails explicitly when the database is unavailable", async () => {
    await expect(withdrawPendingResignation(input, actor)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    expect(writeAudit).not.toHaveBeenCalled();
  });
});
