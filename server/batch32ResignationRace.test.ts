/**
 * Batch 32 Request Center/dedicated approval and agent-withdrawal race regressions.
 * No real database or driver is imported: the entire db module is replaced.
 * The fake models a shared request-row mutex, read-after-lock, staged writes,
 * commit visibility, and rollback rather than returning canned select results.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { agentRequests, agentSeparations, exitProcess } from "../drizzle/schema";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  scheduleResignation: vi.fn(),
  approveResignationRequest: vi.fn(),
  processDueSeparations: vi.fn(),
  createAgentNotification: vi.fn(),
  writeAudit: vi.fn(),
}));
vi.mock("./db", () => ({
  getDb: mocks.getDb,
  scheduleResignation: mocks.scheduleResignation,
  approveResignationRequest: mocks.approveResignationRequest,
  processDueSeparations: mocks.processDueSeparations,
  createAgentNotification: mocks.createAgentNotification,
}));
vi.mock("./audit", () => ({ writeAudit: mocks.writeAudit }));
// Preserve schema/SQL utilities, but make WHERE predicates executable in memory.
vi.mock("drizzle-orm", async importOriginal => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  return {
    ...actual,
    eq: (column: unknown, value: unknown) => ({ kind: "eq", column, value }),
    and: (...conditions: unknown[]) => ({ kind: "and", conditions }),
    inArray: (column: unknown, value: unknown[]) => ({ kind: "in", column, value }),
    isNull: (column: unknown) => ({ kind: "null", column }),
    desc: (column: unknown) => ({ column, descending: true }),
  };
});

import { applyResignationRequestDecision, approveResignationRequestSerialized } from "./resignationDecision";
import {
  agentWithdrawResignation,
  WITHDRAWN_BY_AGENT_REPLY,
  WITHDRAW_SUBJECT,
} from "./resignationWithdrawal";

type Row = Record<string, unknown>;
type Condition = {
  kind: "eq" | "and" | "in" | "null";
  column?: { name: string };
  value?: unknown;
  conditions?: Array<Condition | undefined>;
};
type Write = { op: "insert" | "update" | "delete"; table: unknown; values?: Row; condition?: Condition; txId: number };
type Deferred = { promise: Promise<void>; resolve: () => void };
const deferred = (): Deferred => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};
const copy = <T>(value: T): T => structuredClone(value);
const ME = { traineeCode: "T-7", candidateId: 7 };
const APPROVAL = {
  id: 40,
  status: "resolved" as const,
  adminReply: "Approved by HR.",
  decidedBy: "Hala HR",
  actor: { name: "Hala HR", openId: "hr-1" },
};
const DEDICATED_APPROVAL = {
  agentCode: "T-7",
  requestId: 40,
  decidedBy: "Hala HR",
  actor: { name: "Hala HR", openId: "hr-1" },
};
const resignation = (overrides: Row = {}): Row => ({
  id: 40,
  candidateId: 7,
  traineeCode: "T-7",
  type: "resignation",
  subject: "My resignation",
  message: "Please approve my last working day.",
  status: "pending",
  requestedDate: Date.UTC(2099, 11, 10),
  requestedDates: JSON.stringify(["2099-12-10"]),
  adminReply: null,
  resolvedBy: null,
  resolvedAt: null,
  ...overrides,
});

function matches(row: Row, condition?: Condition): boolean {
  if (!condition) return true;
  if (condition.kind === "and") return (condition.conditions ?? []).every(c => matches(row, c));
  const value = row[condition.column!.name];
  if (condition.kind === "eq") return value === condition.value;
  if (condition.kind === "in") return (condition.value as unknown[]).includes(value);
  return value == null;
}

/** Writes live only in their transaction until commit. Queued lockers read the
 * newly committed row, NOT a snapshot captured when their transaction began. */
class TransactionalDatabase {
  readonly committed = new Map<unknown, Row[]>();
  readonly writes: Write[] = [];
  readonly transactions: FakeTransaction[] = [];
  readonly events: Array<{ event: string; txId: number; rowId?: number }> = [];
  readonly waiterStarted = deferred();
  failFinalDecision = false;
  failSchedule = false;
  effectiveAt = Date.UTC(2099, 11, 10, 23);
  private nextId = 100;
  private locks = new Map<number, { owner: FakeTransaction; waiters: Array<{ tx: FakeTransaction; ready: Deferred }> }>();
  private gate?: { entered: Deferred; release: Deferred };

  constructor() {
    this.committed.set(agentRequests, [resignation()]);
    this.committed.set(agentSeparations, []);
    this.committed.set(exitProcess, []);
  }

  holdNextLockedRead() {
    const gate = { entered: deferred(), release: deferred() };
    this.gate = gate;
    return gate;
  }

  rows(table: unknown): Row[] { return copy(this.committed.get(table) ?? []); }
  request(): Row { return this.rows(agentRequests).find(row => row.id === 40)!; }

  async acquire(tx: FakeTransaction, rowId: number) {
    const lock = this.locks.get(rowId);
    if (lock?.owner === tx) return;
    if (lock) {
      const ready = deferred();
      lock.waiters.push({ tx, ready });
      this.events.push({ event: "lock_wait", txId: tx.id, rowId });
      this.waiterStarted.resolve();
      await ready.promise;
    } else {
      this.locks.set(rowId, { owner: tx, waiters: [] });
    }
    tx.lockedRows.add(rowId);
    this.events.push({ event: "lock_acquired", txId: tx.id, rowId });
    const gate = this.gate;
    this.gate = undefined;
    if (gate) {
      gate.entered.resolve();
      await gate.release.promise;
    }
  }

  private release(tx: FakeTransaction) {
    for (const rowId of tx.lockedRows) {
      const lock = this.locks.get(rowId)!;
      const next = lock.waiters.shift();
      if (next) {
        lock.owner = next.tx;
        next.ready.resolve();
      } else {
        this.locks.delete(rowId);
      }
    }
  }

  apply(rows: Row[], write: Write): Row[] {
    if (write.op === "insert") return [...rows, copy(write.values!)];
    if (write.op === "delete") return rows.filter(row => !matches(row, write.condition));
    return rows.map(row => matches(row, write.condition) ? { ...row, ...copy(write.values!) } : row);
  }

  allocateId() { return this.nextId++; }

  async transaction<T>(fn: (tx: FakeTransaction) => Promise<T>): Promise<T> {
    const tx = new FakeTransaction(this, this.transactions.length + 1);
    this.transactions.push(tx);
    this.events.push({ event: "begin", txId: tx.id });
    try {
      const result = await fn(tx);
      for (const write of tx.staged) {
        this.committed.set(write.table, this.apply(this.rows(write.table), write));
      }
      tx.finished = "committed";
      this.events.push({ event: "commit", txId: tx.id });
      return result;
    } catch (error) {
      tx.finished = "rolled_back";
      this.events.push({ event: "rollback", txId: tx.id });
      throw error;
    } finally {
      this.release(tx);
    }
  }

  // Deliberately reject non-transactional access: a regression cannot silently
  // pass by writing through the outer pool or reading the request before locking.
  select(): never { throw new Error("Request reads must use the locked transaction"); }
  update(): never { throw new Error("Decision writes must use the locked transaction"); }
  insert(): never { throw new Error("Withdrawal inserts must use the locked transaction"); }
  delete(): never { throw new Error("Separation writes must use the approval transaction"); }
}

class FakeTransaction {
  readonly staged: Write[] = [];
  readonly lockedRows = new Set<number>();
  finished?: "committed" | "rolled_back";
  constructor(readonly db: TransactionalDatabase, readonly id: number) {}

  private rows(table: unknown) {
    return this.staged.filter(w => w.table === table).reduce((rows, write) => this.db.apply(rows, write), this.db.rows(table));
  }

  private query(op: "select" | Write["op"], initialTable?: unknown) {
    let table = initialTable;
    let condition: Condition | undefined;
    let values: Row | undefined;
    let limit: number | undefined;
    let lockMode: string | undefined;
    let order: { column: { name: string }; descending: boolean } | undefined;
    let execution: Promise<unknown> | undefined;
    const execute = async () => {
      if (this.finished) throw new Error("Query used a finished transaction");
      if (op === "select") {
        if (lockMode) {
          if (lockMode !== "update" || table !== agentRequests || condition?.kind !== "eq" || condition.column !== agentRequests.id) {
            throw new Error("Expected SELECT request by id FOR UPDATE");
          }
          await this.db.acquire(this, Number(condition.value));
        }
        if (table === agentRequests && condition?.kind === "eq" && condition.column === agentRequests.id && !this.lockedRows.has(Number(condition.value))) {
          throw new Error("Request read without its shared row lock");
        }
        this.db.events.push({ event: "read", txId: this.id });
        let rows = this.rows(table).filter(row => matches(row, condition));
        if (order) rows.sort((a, b) => Number(b[order!.column.name]) - Number(a[order!.column.name]));
        if (limit != null) rows = rows.slice(0, limit);
        return rows;
      }
      if (!this.lockedRows.has(40)) throw new Error("Write before acquiring the request lock");
      const write: Write = { op, table, condition, values: values ? copy(values) : undefined, txId: this.id };
      this.db.writes.push(write);
      if (op === "update" && table === agentRequests && values?.status === "resolved" && this.db.failFinalDecision) {
        throw new Error("final decision failed");
      }
      const affectedRows = op === "insert" ? 1 : this.rows(table).filter(row => matches(row, condition)).length;
      if (op === "insert") write.values = { id: this.db.allocateId(), status: "pending", ...write.values };
      this.staged.push(write);
      return [{ affectedRows, insertId: write.values?.id }];
    };
    const chain = {
      from: (value: unknown) => { table = value; return chain; },
      where: (value: Condition) => { condition = value; return chain; },
      set: (value: Row) => { values = value; return chain; },
      values: (value: Row) => { values = value; return chain; },
      limit: (value: number) => { limit = value; return chain; },
      for: (value: string) => { lockMode = value; return chain; },
      orderBy: (value: typeof order) => { order = value; return chain; },
      then: (ok: (value: unknown) => unknown, bad?: (error: unknown) => unknown) => {
        execution ??= execute();
        return execution.then(ok, bad);
      },
    };
    return chain;
  }

  select(_projection?: unknown) { return this.query("select"); }
  update(table: unknown) { return this.query("update", table); }
  insert(table: unknown) { return this.query("insert", table); }
  delete(table: unknown) { return this.query("delete", table); }
}

let database: TransactionalDatabase;
let postCommitObservations: Array<{ kind: string; status: unknown; separations: number; approvalCommitted: boolean }>;

beforeEach(() => {
  vi.clearAllMocks();
  database = new TransactionalDatabase();
  postCommitObservations = [];
  mocks.getDb.mockResolvedValue(database);
  const observeCommitted = (kind: string) => {
    postCommitObservations.push({
      kind,
      status: database.request().status,
      separations: database.rows(agentSeparations).length,
      approvalCommitted: database.transactions[0]?.finished === "committed",
    });
  };
  mocks.scheduleResignation.mockImplementation(async (agentCode: string, effectiveDate: string, reason: string, adminName: string, tx: FakeTransaction) => {
    expect(tx).toBeInstanceOf(FakeTransaction);
    expect(tx.finished).toBeUndefined();
    expect(tx.lockedRows.has(40)).toBe(true);
    expect(database.request().status).not.toBe("resolved");
    await tx.delete(agentSeparations).where({ kind: "and", conditions: [
      { kind: "eq", column: agentSeparations.agentCode, value: agentCode },
      { kind: "null", column: agentSeparations.appliedAt },
    ] });
    await tx.insert(agentSeparations).values({
      agentCode, type: "resignation_request", lastWorkingDay: effectiveDate,
      reason, approvedBy: adminName, appliedAt: null, effectiveAt: database.effectiveAt,
    });
    // Throw AFTER a staged separation write to exercise real rollback semantics.
    if (database.failSchedule) throw new Error("scheduling failed");
    return { effectiveAt: database.effectiveAt };
  });
  mocks.approveResignationRequest.mockImplementation(async (
    agentCode: string, lastWorkingDay: string, reason: string,
    adminName: string, requestedAt: number, tx: FakeTransaction,
  ) => {
    expect(tx).toBeInstanceOf(FakeTransaction);
    expect(tx.finished).toBeUndefined();
    expect(tx.lockedRows.has(40)).toBe(true);
    expect(database.request().status).not.toBe("resolved");
    // Model the legacy helper's executor branch: pending schedule and checklist
    // share the decision transaction, including when the separation is due.
    await tx.delete(agentSeparations).where({ kind: "and", conditions: [
      { kind: "eq", column: agentSeparations.agentCode, value: agentCode },
      { kind: "null", column: agentSeparations.appliedAt },
    ] });
    await tx.insert(agentSeparations).values({
      agentCode, type: "resignation_request", lastWorkingDay, reason,
      approvedBy: adminName, requestedAt, appliedAt: null, effectiveAt: database.effectiveAt,
    });
    const condition: Condition = { kind: "eq", column: exitProcess.traineeCode, value: agentCode };
    const [existing] = await tx.select().from(exitProcess).where(condition).limit(1) as Row[];
    if (existing) {
      await tx.update(exitProcess).set({
        lastWorkingDay, updatedAt: Date.now(),
        ...(existing.completedAt ? {
          exitType: "resignation", exitInterview: false, clearance: false,
          assetsReturned: false, settlementDone: false, completedAt: null,
        } : {}),
      }).where(condition);
    } else {
      await tx.insert(exitProcess).values({
        traineeCode: agentCode, exitType: "resignation", lastWorkingDay,
        settlementDone: false, updatedAt: Date.now(),
      });
    }
    if (database.failSchedule) throw new Error("scheduling failed");
    return { alreadyDue: database.effectiveAt <= Date.now() };
  });
  mocks.processDueSeparations.mockImplementation(async () => { observeCommitted("process_due"); return 1; });
  mocks.createAgentNotification.mockImplementation(async () => { observeCommitted("notification"); });
  mocks.writeAudit.mockImplementation(async () => { observeCommitted("audit"); return true; });
});

const observeOutcome = <T>(promise: Promise<T>) => promise.then(
  value => ({ value, error: undefined }),
  error => ({ value: undefined, error }),
);

function expectNoApprovalSideEffects() {
  expect(mocks.scheduleResignation).not.toHaveBeenCalled();
  expect(mocks.approveResignationRequest).not.toHaveBeenCalled();
  expect(mocks.processDueSeparations).not.toHaveBeenCalled();
  expect(mocks.createAgentNotification).not.toHaveBeenCalled();
  expect(mocks.writeAudit).not.toHaveBeenCalled();
  expect(database.rows(agentSeparations)).toEqual([]);
  expect(database.rows(exitProcess)).toEqual([]);
}

function expectCommittedApproval(txId = 1) {
  expect(database.request()).toMatchObject({ status: "resolved", adminReply: "Approved by HR.", resolvedBy: "Hala HR" });
  expect(database.request().resolvedAt).toEqual(expect.any(Number));
  expect(database.rows(agentSeparations)).toEqual([expect.objectContaining({
    agentCode: "T-7", type: "resignation_request", lastWorkingDay: "2099-12-10", approvedBy: "Hala HR", appliedAt: null,
  })]);
  expect(mocks.scheduleResignation).toHaveBeenCalledTimes(1);
  expect(mocks.scheduleResignation.mock.calls[0][4]).toBe(database.transactions[txId - 1]);
  const approvalWrites = database.writes.filter(w => w.txId === txId);
  expect(approvalWrites.filter(w => w.table === agentSeparations).map(w => w.op)).toEqual(["delete", "insert"]);
  expect(approvalWrites.filter(w => w.table === agentRequests)).toEqual([expect.objectContaining({ op: "update", values: expect.objectContaining({ status: "resolved" }) })]);
}

describe("resignation approval and agent withdrawal share the same request-row lock", () => {
  it.each(["pending", "in_progress"])("withdrawal owns the lock first (%s): approval conflicts without scheduling", async status => {
    database.committed.set(agentRequests, [resignation({ status })]);
    const gate = database.holdNextLockedRead();
    const withdrawal = observeOutcome(agentWithdrawResignation(ME, 40));
    await gate.entered.promise;
    const approval = observeOutcome(applyResignationRequestDecision(APPROVAL));
    await database.waiterStarted.promise;
    expect(database.events).toContainEqual({ event: "lock_wait", txId: 2, rowId: 40 });
    expect(database.request().status).toBe(status);
    expect(database.writes).toEqual([]);
    expect(mocks.scheduleResignation).not.toHaveBeenCalled();
    gate.release.resolve();

    expect((await withdrawal).value).toMatchObject({ outcome: "withdrawn" });
    expect((await approval).error).toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/agent withdrew.*before approval.*No separation was scheduled/i),
    });
    expect(database.request()).toMatchObject({ status: "rejected", adminReply: WITHDRAWN_BY_AGENT_REPLY, resolvedBy: "Agent" });
    expect(database.transactions.map(tx => tx.finished)).toEqual(["committed", "rolled_back"]);
    expect(database.writes).toEqual([expect.objectContaining({ txId: 1, op: "update", table: agentRequests })]);
    expectNoApprovalSideEffects();
  });

  it.each(["pending", "in_progress"])("approval owns the lock first (%s): waiting agent requests HR withdrawal, never directly cancels", async status => {
    database.committed.set(agentRequests, [resignation({ status })]);
    const gate = database.holdNextLockedRead();
    const approval = observeOutcome(applyResignationRequestDecision(APPROVAL));
    await gate.entered.promise;
    const withdrawal = observeOutcome(agentWithdrawResignation(ME, 40));
    await database.waiterStarted.promise;
    expect(database.events).toContainEqual({ event: "lock_wait", txId: 2, rowId: 40 });
    expect(database.request().status).toBe(status);
    expect(database.writes).toEqual([]);
    gate.release.resolve();

    expect((await approval).error).toBeUndefined();
    expect((await withdrawal).value).toMatchObject({ outcome: "requested" });
    expectCommittedApproval();
    expect(database.transactions.map(tx => tx.finished)).toEqual(["committed", "committed"]);
    const agentWrites = database.writes.filter(w => w.txId === 2);
    expect(agentWrites).toEqual([expect.objectContaining({
      op: "insert", table: agentRequests, values: expect.objectContaining({ type: "other", subject: WITHDRAW_SUBJECT, traineeCode: "T-7", candidateId: 7 }),
    })]);
    expect(agentWrites.some(w => w.table === agentSeparations)).toBe(false);
    expect(mocks.processDueSeparations).not.toHaveBeenCalled();
    expect(mocks.createAgentNotification).toHaveBeenCalledTimes(1);
    expect(mocks.writeAudit).toHaveBeenCalledTimes(1);
    expect(postCommitObservations).toEqual(expect.arrayContaining([
      { kind: "notification", status: "resolved", separations: 1, approvalCommitted: true },
      { kind: "audit", status: "resolved", separations: 1, approvalCommitted: true },
    ]));

    expect(await agentWithdrawResignation(ME, 40)).toMatchObject({ outcome: "already_requested" });
    expect(database.writes.filter(w => w.txId === 3)).toEqual([]);
    expect(database.rows(agentRequests).filter(row => row.subject === WITHDRAW_SUBJECT)).toHaveLength(1);
    expect(database.rows(agentSeparations)).toHaveLength(1);
    expect(database.request().status).toBe("resolved");
  });
});

describe("resignation approval transaction and narrow guards", () => {
  it.each(["schedule", "final decision"])("rolls back staged separation changes when %s fails, allowing a clean retry", async failure => {
    const originalRequest = database.request();
    const originalSeparation = { id: 9, agentCode: "T-7", type: "resignation_request", lastWorkingDay: "2099-12-01", appliedAt: null };
    database.committed.set(agentSeparations, [originalSeparation]);
    database.failSchedule = failure === "schedule";
    database.failFinalDecision = failure === "final decision";
    await expect(applyResignationRequestDecision(APPROVAL)).rejects.toThrow(failure === "schedule" ? "scheduling failed" : "final decision failed");
    expect(database.transactions[0].finished).toBe("rolled_back");
    expect(database.transactions[0].staged.some(w => w.op === "insert" && w.table === agentSeparations)).toBe(true);
    expect(database.request()).toEqual(originalRequest);
    expect(database.rows(agentSeparations)).toEqual([originalSeparation]);
    expect(mocks.processDueSeparations).not.toHaveBeenCalled();
    expect(mocks.writeAudit).not.toHaveBeenCalled();
    expect(mocks.createAgentNotification).not.toHaveBeenCalled();
    expect(postCommitObservations).toEqual([]);

    database.failSchedule = false;
    database.failFinalDecision = false;
    mocks.scheduleResignation.mockClear();
    await applyResignationRequestDecision(APPROVAL);
    expectCommittedApproval(2);
    expect(database.transactions.map(tx => tx.finished)).toEqual(["rolled_back", "committed"]);
  });

  it("runs already-due separation processing only after request and schedule commit", async () => {
    database.effectiveAt = Date.now() - 1;
    await applyResignationRequestDecision(APPROVAL);
    expectCommittedApproval();
    expect(mocks.processDueSeparations).toHaveBeenCalledTimes(1);
    expect(postCommitObservations.find(o => o.kind === "process_due")).toEqual({
      kind: "process_due", status: "resolved", separations: 1, approvalCommitted: true,
    });
  });

  it("repeating the same approval edits the reply but never schedules, audits, processes, or notifies twice", async () => {
    await applyResignationRequestDecision(APPROVAL);
    const separation = database.rows(agentSeparations);
    const auditCount = mocks.writeAudit.mock.calls.length;
    await applyResignationRequestDecision({ ...APPROVAL, adminReply: "Updated HR reply." });
    expect(database.request()).toMatchObject({ status: "resolved", adminReply: "Updated HR reply." });
    expect(database.rows(agentSeparations)).toEqual(separation);
    expect(mocks.scheduleResignation).toHaveBeenCalledTimes(1);
    expect(mocks.writeAudit).toHaveBeenCalledTimes(auditCount);
    expect(mocks.createAgentNotification).toHaveBeenCalledTimes(1);
    expect(mocks.processDueSeparations).not.toHaveBeenCalled();
    expect(database.writes.filter(w => w.txId === 2 && w.table === agentSeparations)).toEqual([]);
  });

  it.each(["pending", "in_progress", "rejected"] as const)("refuses to change an approved resignation to %s without touching its separation", async status => {
    await applyResignationRequestDecision(APPROVAL);
    const committedRequest = database.request();
    const separation = database.rows(agentSeparations);
    await expect(applyResignationRequestDecision({ ...APPROVAL, status })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(database.request()).toEqual(committedRequest);
    expect(database.rows(agentSeparations)).toEqual(separation);
    expect(database.writes.filter(w => w.txId === 2)).toEqual([]);
    expect(mocks.scheduleResignation).toHaveBeenCalledTimes(1);
    expect(mocks.createAgentNotification).toHaveBeenCalledTimes(1);
  });

  it("rejecting an undecided resignation records only the decision, not a separation", async () => {
    await applyResignationRequestDecision({ ...APPROVAL, status: "rejected" });
    expect(database.request()).toMatchObject({ status: "rejected", resolvedBy: "Hala HR" });
    expect(database.rows(agentSeparations)).toEqual([]);
    expect(mocks.scheduleResignation).not.toHaveBeenCalled();
    expect(mocks.processDueSeparations).not.toHaveBeenCalled();
    expect(database.writes).toEqual([expect.objectContaining({ table: agentRequests, op: "update" })]);
    expect(mocks.createAgentNotification).toHaveBeenCalledTimes(1);
  });

  it.each(["leave", "salary", "other"])("the resignation-only helper rejects %s requests without any writes or side effects", async type => {
    database.committed.set(agentRequests, [resignation({ type })]);
    const original = database.request();
    await expect(applyResignationRequestDecision(APPROVAL)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(database.request()).toEqual(original);
    expect(database.writes).toEqual([]);
    expectNoApprovalSideEffects();
  });

  it("missing requests are NOT_FOUND for both decisions and agent withdrawal", async () => {
    database.committed.set(agentRequests, []);
    await expect(applyResignationRequestDecision(APPROVAL)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(agentWithdrawResignation(ME, 40)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(database.writes).toEqual([]);
    expectNoApprovalSideEffects();
  });

  it("agent ownership is checked on the locked row, before any request or separation change", async () => {
    database.committed.set(agentRequests, [resignation({ traineeCode: "T-8" })]);
    await expect(agentWithdrawResignation(ME, 40)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(database.events).toContainEqual({ event: "lock_acquired", txId: 1, rowId: 40 });
    expect(database.transactions[0].finished).toBe("rolled_back");
    expect(database.request()).toMatchObject({ status: "pending", traineeCode: "T-8" });
    expect(database.writes).toEqual([]);
    expectNoApprovalSideEffects();
  });

  it("agent cannot directly withdraw a non-resignation or a closed request", async () => {
    database.committed.set(agentRequests, [resignation({ type: "leave" })]);
    await expect(agentWithdrawResignation(ME, 40)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    database.committed.set(agentRequests, [resignation({ status: "rejected" })]);
    await expect(agentWithdrawResignation(ME, 40)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(database.writes).toEqual([]);
    expectNoApprovalSideEffects();
  });
});

function expectDedicatedCommittedApproval(txId = 1, lastWorkingDay = "2099-12-10", adminReply = "Your resignation has been approved.") {
  expect(database.request()).toMatchObject({ status: "resolved", adminReply });
  expect(database.rows(agentSeparations)).toEqual([expect.objectContaining({
    agentCode: "T-7", type: "resignation_request", lastWorkingDay,
    approvedBy: "Hala HR", appliedAt: null,
  })]);
  expect(database.rows(exitProcess)).toEqual([expect.objectContaining({
    traineeCode: "T-7", exitType: "resignation", lastWorkingDay,
  })]);
  expect(mocks.approveResignationRequest).toHaveBeenCalledTimes(1);
  expect(mocks.approveResignationRequest.mock.calls[0][5]).toBe(database.transactions[txId - 1]);
  expect(mocks.scheduleResignation).not.toHaveBeenCalled();
  expect(mocks.createAgentNotification).not.toHaveBeenCalled();
  const writes = database.writes.filter(w => w.txId === txId);
  expect(writes.filter(w => w.table === agentSeparations).map(w => w.op)).toEqual(["delete", "insert"]);
  expect(writes.some(w => w.table === exitProcess)).toBe(true);
  expect(writes.filter(w => w.table === agentRequests && w.values?.status === "resolved")).toHaveLength(1);
  for (const write of writes.filter(w => w.table === agentRequests)) {
    // The dedicated endpoint historically never stamped these fields.
    expect(write.values).not.toHaveProperty("resolvedBy");
    expect(write.values).not.toHaveProperty("resolvedAt");
  }
  expect(mocks.writeAudit).toHaveBeenCalledTimes(1);
  expect(mocks.writeAudit).toHaveBeenCalledWith(
    DEDICATED_APPROVAL.actor, "approve_resignation", "agent", "T-7",
    JSON.stringify({ requestId: 40, lastWorkingDay }),
  );
}

describe("dedicated separation approval shares the agent withdrawal lock", () => {
  it.each(["pending", "in_progress"])("withdrawal-first (%s): dedicated approval rereads the withdrawal and cannot schedule from an open snapshot", async status => {
    database.committed.set(agentRequests, [resignation({ status })]);
    const beforeWithdrawal = database.request();
    const gate = database.holdNextLockedRead();
    const withdrawal = observeOutcome(agentWithdrawResignation(ME, 40));
    await gate.entered.promise;
    const approval = observeOutcome(approveResignationRequestSerialized(DEDICATED_APPROVAL));
    await database.waiterStarted.promise;
    expect(database.events).toContainEqual({ event: "lock_wait", txId: 2, rowId: 40 });
    expect(database.request()).toEqual(beforeWithdrawal);
    expect(database.writes).toEqual([]);
    expect(mocks.approveResignationRequest).not.toHaveBeenCalled();
    gate.release.resolve();

    expect((await withdrawal).value).toMatchObject({ outcome: "withdrawn" });
    expect((await approval).error).toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/agent withdrew.*before approval.*No separation was scheduled/i),
    });
    expect(database.request()).toMatchObject({ status: "rejected", adminReply: WITHDRAWN_BY_AGENT_REPLY, resolvedBy: "Agent" });
    expect(database.transactions.map(tx => tx.finished)).toEqual(["committed", "rolled_back"]);
    expect(database.events.filter(e => e.event === "read").map(e => e.txId)).toEqual([1, 2]);
    expect(database.writes).toEqual([expect.objectContaining({ txId: 1, op: "update", table: agentRequests })]);
    expectNoApprovalSideEffects();
  });

  it.each(["pending", "in_progress"])("dedicatedapproval-first (%s): agent queues HR withdrawal without cancelling committed separation or checklist", async status => {
    database.committed.set(agentRequests, [resignation({ status })]);
    const gate = database.holdNextLockedRead();
    const approval = observeOutcome(approveResignationRequestSerialized(DEDICATED_APPROVAL));
    await gate.entered.promise;
    const withdrawal = observeOutcome(agentWithdrawResignation(ME, 40));
    await database.waiterStarted.promise;
    expect(database.events).toContainEqual({ event: "lock_wait", txId: 2, rowId: 40 });
    expect(database.request().status).toBe(status);
    expect(database.writes).toEqual([]);
    gate.release.resolve();

    expect((await approval).error).toBeUndefined();
    expect((await withdrawal).value).toMatchObject({ outcome: "requested" });
    expectDedicatedCommittedApproval();
    expect(database.request()).toMatchObject({ resolvedBy: null, resolvedAt: null });
    expect(database.transactions.map(tx => tx.finished)).toEqual(["committed", "committed"]);
    expect(database.writes.filter(w => w.txId === 2)).toEqual([expect.objectContaining({
      op: "insert", table: agentRequests,
      values: expect.objectContaining({ type: "other", subject: WITHDRAW_SUBJECT, traineeCode: "T-7", candidateId: 7 }),
    })]);
    expect(mocks.processDueSeparations).not.toHaveBeenCalled();
    expect(postCommitObservations).toEqual([
      { kind: "audit", status: "resolved", separations: 1, approvalCommitted: true },
    ]);
    const separation = database.rows(agentSeparations);
    const checklist = database.rows(exitProcess);
    expect(await agentWithdrawResignation(ME, 40)).toMatchObject({ outcome: "already_requested" });
    expect(database.writes.filter(w => w.txId === 3)).toEqual([]);
    expect(database.rows(agentRequests).filter(r => r.subject === WITHDRAW_SUBJECT)).toHaveLength(1);
    expect(database.rows(agentSeparations)).toEqual(separation);
    expect(database.rows(exitProcess)).toEqual(checklist);
  });

  it("uses business fields committed by the previous lock owner, not a snapshot from transaction start", async () => {
    const gate = database.holdNextLockedRead();
    const writer = database.transaction(async tx => {
      await tx.select().from(agentRequests).where({ kind: "eq", column: agentRequests.id, value: 40 }).for("update").limit(1);
      await tx.update(agentRequests).set({
        requestedDate: Date.UTC(2099, 10, 23), requestedDates: '["2099-01-01"]', message: "Latest locked reason",
      }).where({ kind: "eq", column: agentRequests.id, value: 40 });
    });
    await gate.entered.promise;
    const approval = observeOutcome(approveResignationRequestSerialized(DEDICATED_APPROVAL));
    await database.waiterStarted.promise;
    expect(mocks.approveResignationRequest).not.toHaveBeenCalled();
    expect(database.request().message).not.toBe("Latest locked reason");
    gate.release.resolve();
    await writer;
    expect((await approval).error).toBeUndefined();
    expectDedicatedCommittedApproval(2, "2099-11-23");
    expect(mocks.approveResignationRequest).toHaveBeenCalledWith(
      "T-7", "2099-11-23", "Latest locked reason", "Hala HR", Date.UTC(2099, 10, 23), database.transactions[1],
    );
  });
});

describe("dedicated approval keeps scheduling, checklist, admin date and final status atomic", () => {
  it.each(["schedule", "final decision"])("rolls everything back after %s fails, with no postcommit work and a clean retry", async failure => {
    const originalRequest = resignation({ adminLastWorkingDay: "2099-12-01", resolvedBy: "Existing value", resolvedAt: 123 });
    const originalSeparation = { id: 9, agentCode: "T-7", type: "resignation_request", lastWorkingDay: "2099-12-01", appliedAt: null };
    const originalChecklist = { id: 12, traineeCode: "T-7", exitType: "resignation", lastWorkingDay: "2099-12-01", settlementDone: true, completedAt: 55 };
    database.committed.set(agentRequests, [originalRequest]);
    database.committed.set(agentSeparations, [originalSeparation]);
    database.committed.set(exitProcess, [originalChecklist]);
    database.effectiveAt = Date.now() - 1;
    database.failSchedule = failure === "schedule";
    database.failFinalDecision = failure === "final decision";
    const opts = { ...DEDICATED_APPROVAL, adminLastWorkingDay: "2099-12-15", adminReply: "Custom approval" };
    await expect(approveResignationRequestSerialized(opts)).rejects.toThrow(failure === "schedule" ? "scheduling failed" : "final decision failed");
    expect(database.transactions[0].finished).toBe("rolled_back");
    expect(database.transactions[0].staged.some(w => w.table === agentSeparations && w.op === "insert")).toBe(true);
    expect(database.transactions[0].staged.some(w => w.table === exitProcess)).toBe(true);
    expect(database.request()).toEqual(originalRequest);
    expect(database.rows(agentSeparations)).toEqual([originalSeparation]);
    expect(database.rows(exitProcess)).toEqual([originalChecklist]);
    expect(mocks.processDueSeparations).not.toHaveBeenCalled();
    expect(mocks.writeAudit).not.toHaveBeenCalled();
    expect(mocks.createAgentNotification).not.toHaveBeenCalled();
    expect(postCommitObservations).toEqual([]);

    database.failSchedule = false;
    database.failFinalDecision = false;
    mocks.approveResignationRequest.mockClear();
    await approveResignationRequestSerialized(opts);
    expectDedicatedCommittedApproval(2, "2099-12-15", "Custom approval");
    expect(database.request()).toMatchObject({ adminLastWorkingDay: "2099-12-15", resolvedBy: "Existing value", resolvedAt: 123 });
    expect(database.rows(exitProcess)[0]).toMatchObject({ completedAt: null, settlementDone: false });
    expect(database.transactions.map(tx => tx.finished)).toEqual(["rolled_back", "committed"]);
    expect(mocks.processDueSeparations).toHaveBeenCalledTimes(1);
  });

  it("due processing sees resolved status, the chosen admin date, pending schedule and checklist only after commit", async () => {
    database.effectiveAt = Date.now() - 1;
    mocks.processDueSeparations.mockImplementationOnce(async () => {
      expect(database.transactions[0].finished).toBe("committed");
      expect(database.request()).toMatchObject({ status: "resolved", adminLastWorkingDay: "2099-12-15" });
      expect(database.rows(agentSeparations)[0]).toMatchObject({ appliedAt: null, lastWorkingDay: "2099-12-15" });
      expect(database.rows(exitProcess)[0]).toMatchObject({ lastWorkingDay: "2099-12-15" });
      return 1;
    });
    await approveResignationRequestSerialized({ ...DEDICATED_APPROVAL, adminLastWorkingDay: "2099-12-15" });
    expectDedicatedCommittedApproval(1, "2099-12-15");
    expect(mocks.processDueSeparations).toHaveBeenCalledTimes(1);
  });

  it("future scheduling returns without running the due cascade or introducing a notification", async () => {
    await approveResignationRequestSerialized(DEDICATED_APPROVAL);
    expectDedicatedCommittedApproval();
    expect(database.request()).toMatchObject({ resolvedBy: null, resolvedAt: null });
    expect(mocks.processDueSeparations).not.toHaveBeenCalled();
    expect(postCommitObservations).toEqual([
      { kind: "audit", status: "resolved", separations: 1, approvalCommitted: true },
    ]);
  });

  it("a duplicate dedicated approval conflicts, preserving request, schedule, checklist and one audit", async () => {
    await approveResignationRequestSerialized(DEDICATED_APPROVAL);
    const original = database.request();
    const separation = database.rows(agentSeparations);
    const checklist = database.rows(exitProcess);
    await expect(approveResignationRequestSerialized({ ...DEDICATED_APPROVAL, adminReply: "Should not replace reply" }))
      .rejects.toMatchObject({ code: "CONFLICT", message: "This request was already resolved." });
    expect(database.request()).toEqual(original);
    expect(database.rows(agentSeparations)).toEqual(separation);
    expect(database.rows(exitProcess)).toEqual(checklist);
    expect(database.transactions[1].finished).toBe("rolled_back");
    expect(database.writes.filter(w => w.txId === 2)).toEqual([]);
    expect(mocks.approveResignationRequest).toHaveBeenCalledTimes(1);
    expect(mocks.writeAudit).toHaveBeenCalledTimes(1);
    expect(mocks.processDueSeparations).not.toHaveBeenCalled();
    expect(mocks.createAgentNotification).not.toHaveBeenCalled();
  });
});

describe("dedicated approval preserves its existing business fields and locked-row guards", () => {
  it("adminLastWorkingDay takes priority over both requested fields and is saved inside the decision transaction", async () => {
    database.committed.set(agentRequests, [resignation({ requestedDates: '["2099-09-01"]', resolvedBy: "Prior actor", resolvedAt: 123 })]);
    await approveResignationRequestSerialized({ ...DEDICATED_APPROVAL, adminLastWorkingDay: "2099-12-15", adminReply: "Custom approval" });
    expectDedicatedCommittedApproval(1, "2099-12-15", "Custom approval");
    expect(database.request()).toMatchObject({ adminLastWorkingDay: "2099-12-15", resolvedBy: "Prior actor", resolvedAt: 123 });
    expect(mocks.approveResignationRequest).toHaveBeenCalledWith(
      "T-7", "2099-12-15", "Please approve my last working day.", "Hala HR", Date.UTC(2099, 11, 10), database.transactions[0],
    );
    expect(database.writes.filter(w => w.table === agentRequests).every(w => w.txId === 1)).toBe(true);
  });

  it.each(['["2099-01-01","2099-02-02"]', "invalid json"])("falls back to requestedDate, never requestedDates (%s) or a previously saved admin date", async requestedDates => {
    database.committed.set(agentRequests, [resignation({ requestedDates, adminLastWorkingDay: "2099-12-01" })]);
    await approveResignationRequestSerialized(DEDICATED_APPROVAL);
    expectDedicatedCommittedApproval();
    expect(database.request().adminLastWorkingDay).toBe("2099-12-01");
    expect(mocks.approveResignationRequest.mock.calls[0][4]).toBe(Date.UTC(2099, 11, 10));
    expect(database.writes.filter(w => w.table === agentRequests).every(w => !Object.hasOwn(w.values ?? {}, "adminLastWorkingDay"))).toBe(true);
  });

  it.each([null, 0])("today is the date fallback for requestedDate=%s while requestedAt uses nullish semantics", async requestedDate => {
    database.committed.set(agentRequests, [resignation({ requestedDate, requestedDates: '["2099-12-30"]', message: null })]);
    const before = Date.now();
    await approveResignationRequestSerialized(DEDICATED_APPROVAL);
    const after = Date.now();
    const args = mocks.approveResignationRequest.mock.calls[0];
    expect([new Date(before).toISOString().slice(0, 10), new Date(after).toISOString().slice(0, 10)]).toContain(args[1]);
    expect(args[2]).toBe("Resignation request approved");
    if (requestedDate === 0) expect(args[4]).toBe(0);
    else {
      expect(args[4]).toBeGreaterThanOrEqual(before);
      expect(args[4]).toBeLessThanOrEqual(after);
    }
    expect(database.request().adminReply).toBe("Your resignation has been approved.");
    expect(mocks.createAgentNotification).not.toHaveBeenCalled();
  });

  it("preserves deliberately empty reason and admin reply instead of replacing them with defaults", async () => {
    database.committed.set(agentRequests, [resignation({ message: "" })]);
    await approveResignationRequestSerialized({ ...DEDICATED_APPROVAL, adminReply: "" });
    expectDedicatedCommittedApproval(1, "2099-12-10", "");
    expect(mocks.approveResignationRequest.mock.calls[0][2]).toBe("");
  });

  it.each([
    { label: "another agent", overrides: { traineeCode: "T-8" }, code: "BAD_REQUEST", message: "This request belongs to a different agent." },
    { label: "non-resignation", overrides: { type: "leave" }, code: "BAD_REQUEST", message: "This is not a resignation request." },
    { label: "resolved", overrides: { status: "resolved" }, code: "CONFLICT", message: "This request was already resolved." },
    { label: "rejected", overrides: { status: "rejected", adminReply: "Rejected by HR" }, code: "CONFLICT", message: "This request was already rejected." },
  ])("checks $label on the locked row before any scheduling, admin-date update or audit", async ({ overrides, code, message }) => {
    database.committed.set(agentRequests, [resignation(overrides)]);
    const original = database.request();
    await expect(approveResignationRequestSerialized({ ...DEDICATED_APPROVAL, adminLastWorkingDay: "2099-12-15" }))
      .rejects.toMatchObject({ code, message });
    expect(database.events).toContainEqual({ event: "lock_acquired", txId: 1, rowId: 40 });
    expect(database.transactions[0].finished).toBe("rolled_back");
    expect(database.request()).toEqual(original);
    expect(database.writes).toEqual([]);
    expectNoApprovalSideEffects();
  });

  it.each(["rejected", "resolved"])("a closed agent-withdrawal marker (%s) gets the clear no-separation conflict", async status => {
    database.committed.set(agentRequests, [resignation({ status, adminReply: WITHDRAWN_BY_AGENT_REPLY })]);
    await expect(approveResignationRequestSerialized(DEDICATED_APPROVAL)).rejects.toMatchObject({
      code: "CONFLICT", message: expect.stringMatching(/agent withdrew.*before approval.*No separation was scheduled/i),
    });
    expect(database.writes).toEqual([]);
    expectNoApprovalSideEffects();
  });

  it("a marker on an open request alone is not treated as a withdrawal", async () => {
    database.committed.set(agentRequests, [resignation({ adminReply: WITHDRAWN_BY_AGENT_REPLY })]);
    await approveResignationRequestSerialized(DEDICATED_APPROVAL);
    expectDedicatedCommittedApproval();
  });

  it("missing dedicated requests are NOT_FOUND with no side effects", async () => {
    database.committed.set(agentRequests, []);
    await expect(approveResignationRequestSerialized(DEDICATED_APPROVAL)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(database.events).toContainEqual({ event: "lock_acquired", txId: 1, rowId: 40 });
    expect(database.writes).toEqual([]);
    expectNoApprovalSideEffects();
  });

  it("unavailable database errors without opening a transaction or scheduling", async () => {
    mocks.getDb.mockResolvedValueOnce(null);
    await expect(approveResignationRequestSerialized(DEDICATED_APPROVAL)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(database.transactions).toEqual([]);
    expectNoApprovalSideEffects();
  });
});

describe("dedicated endpoint and legacy scheduler transaction wiring", () => {
  it("keeps the hr/manager/ops_manager gate and delegates the dedicated endpoint rather than retaining unlocked read/write logic", () => {
    const source = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
    const start = source.indexOf("approveResignation: roleProcedure(");
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf("getByAgent: staffProcedure", start);
    expect(end).toBeGreaterThan(start);
    const endpoint = source.slice(start, end);
    expect(endpoint).toContain('roleProcedure("hr", "manager", "ops_manager", "team_lead")'); // Batch 67: owner decision 11 Dec 2026
    expect(endpoint).toMatch(/await\s+approveResignationRequestSerialized\s*\(/);
    expect(endpoint).toMatch(/decidedBy\s*:\s*adminName/);
    expect(endpoint).toMatch(/actor\s*:\s*ctx\.user/);
    expect(endpoint).not.toMatch(/await\s+(?:getAgentRequestById|updateAgentRequestStatus|approveResignationRequest)\s*\(/);
    expect(endpoint).not.toMatch(/\.update\s*\(/);
    expect(endpoint).not.toMatch(/createAgentNotification\s*\(/);
  });

  it("the legacy scheduler accepts the executor for all its writes, stages due rows and defers their cascade", () => {
    // Contract checks are scoped to this one helper, not whole-file snapshots;
    // runtime tests above assert that its executor is the lock-owning transaction.
    const source = readFileSync(new URL("./db.ts", import.meta.url), "utf8");
    const start = source.indexOf("export async function approveResignationRequest(");
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf("export async function ", start + 1);
    expect(end).toBeGreaterThan(start);
    const scheduler = source.slice(start, end);
    expect(scheduler).toMatch(/exec\?\s*:\s*DbExec/);
    expect(scheduler).toMatch(/const\s+db\s*=\s*exec\s*\?\?\s*await\s+getDb\s*\(/);
    expect(scheduler).toMatch(/appliedAt\s*:\s*alreadyDue\s*&&\s*!exec\s*\?\s*now\s*:\s*null/);
    expect(scheduler).toMatch(/if\s*\(\s*alreadyDue\s*&&\s*!exec\s*\)/);
    expect(scheduler).toMatch(/if\s*\(\s*exec\s*\)\s*return\s*\{\s*alreadyDue\s*\}/);
    expect(scheduler).not.toMatch(/await\s+processDueSeparations\s*\(/);
  });
});
