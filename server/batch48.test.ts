/**
 * Batch 48 — owner decision of 27 Nov 2026 and the agent-profile audit of the same day:
 *   terminating someone or recording a resignation needs a reason from a list AND notes ·
 *   changes to where someone is paid, deleted comments and deleted warnings are logged ·
 *   the profile offers only what the login can do, and no longer crashes or dead-ends.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentComments, agentPaymentMethods, agentSeparations, agentWarnings, assignmentHistory, campaigns, workforceAgents } from "../drizzle/schema";
import { RESIGN_REASONS, TERMINATE_REASONS, decisionProblem, decisionText } from "../shared/decisionReasons";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
const audit = vi.hoisted(() => ({ writeAudit: vi.fn(async (..._a: unknown[]) => true) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => audit);

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
const writes: Array<{ op: string; table: unknown; values?: Row }> = [];
function chainFor(op: string, initialTable?: unknown) {
  let table = initialTable;
  let payload: Row | undefined;
  const chain: Record<string, unknown> = {};
  for (const m of ["where", "orderBy", "limit", "for", "innerJoin", "leftJoin", "groupBy"]) chain[m] = () => chain;
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.set = (v: Row) => { payload = v; return chain; };
  chain.values = (v: Row) => { payload = v; return chain; };
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    if (op === "select") return Promise.resolve(tables.get(table) ?? []).then(ok, bad);
    writes.push({ op, table, values: payload });
    return Promise.resolve([{ affectedRows: 1, insertId: 77 }]).then(ok, bad);
  };
  return chain;
}
const database = {
  select: () => chainFor("select"),
  insert: (t: unknown) => chainFor("insert", t), update: (t: unknown) => chainFor("update", t), delete: (t: unknown) => chainFor("delete", t),
  execute: async () => [[]],
  transaction: async (fn: (tx: unknown) => unknown) => fn(database),
};
const res = { cookie: () => {}, clearCookie: () => {} };
const staff = (role: string, openId = "writer") => ({ user: { id: 1, openId, role, name: `The ${role}`, email: `${role}@x.test`, permissions: ["*"] }, agent: null, req: { headers: {} }, res } as never);
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const logged = () => JSON.stringify(audit.writeAudit.mock.calls);
/** Two rows = "this login is linked to nobody in particular" for the fake, which ignores WHERE. */
const someoneElse = (over: Row = {}) => [
  { id: 9, traineeCode: "T-9", fullName: "Omar Said", agentStatus: "active", candidateId: 5, campaignId: 3, openId: "other-login", employeeType: "agent", ...over },
  { id: 10, traineeCode: "T-10", fullName: "Second Row", agentStatus: "active", candidateId: 6, campaignId: 3, openId: null, employeeType: "agent" },
];

let appRouter: typeof import("./routers")["appRouter"];
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  delete process.env.MODULE_PERMISSIONS_ENFORCEMENT;
  driver.database = database;
  tables.clear(); writes.length = 0; audit.writeAudit.mockClear();
  const db = await import("./db");
  await db.closeDbPool();
  ({ appRouter } = await import("./routers"));
});

describe("a working employee does not leave without a reason AND notes", () => {
  it("the rule covers termination and resignation, each with its own list", () => {
    expect(decisionProblem("terminated", undefined, "Three no-shows in May")).toBe("Choose a reason for the termination.");
    expect(decisionProblem("terminated", "attendance", " ")).toMatch(/notes explaining the termination/);
    expect(decisionProblem("terminated", "better_offer", "Three no-shows in May")).toMatch(/reason/); // a resignation reason
    expect(decisionProblem("terminated", "attendance", "Three no-shows in May")).toBeNull();
    expect(decisionProblem("resigned", "attendance", "Moving to Cairo")).toBe("Choose a reason for the resignation.");
    expect(decisionProblem("resigned", "relocation", "Moving to Cairo")).toBeNull();
    expect(decisionText("terminated", "attendance", " Three no-shows in May ")).toBe("Attendance / lateness — Three no-shows in May");
    expect(decisionText("resigned", "no_reason", "Left without notice")).toBe("Did not give a reason — Left without notice");
    for (const list of [TERMINATE_REASONS, RESIGN_REASONS]) expect(list.some(r => r.code === "other")).toBe(true);
    // The Batch 47 lists are untouched.
    expect(decisionProblem("rejected", "no_show", "Did not show up twice")).toBeNull();
    expect(decisionProblem("blacklisted", "fraud", "Faked the ID photo")).toBeNull();
  });

  it("the server refuses each exit without them — nothing is written", async () => {
    tables.set(workforceAgents, someoneElse());
    const hr = appRouter.createCaller(staff("hr"));
    await expect(hr.separation.terminate({ agentCode: "T-9", reason: "Three no-shows in May" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(hr.separation.terminate({ agentCode: "T-9", reason: "x", reasonCode: "attendance" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(hr.separation.terminate({ agentCode: "T-9", reason: "Three no-shows in May", reasonCode: "better_offer" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(hr.separation.resignOnSpot({ agentCode: "T-9", reason: "Moving to Cairo" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(hr.separation.scheduleResignation({ agentCode: "T-9", effectiveDate: "2026-12-31", reason: "Moving to Cairo" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toHaveLength(0);
    expect(audit.writeAudit).not.toHaveBeenCalled();
  });

  it("with both, the exit is saved with '<Reason> — <notes>' and logged", async () => {
    tables.set(workforceAgents, someoneElse());
    const out = await appRouter.createCaller(staff("hr")).separation.terminate({ agentCode: "T-9", reason: " Three no-shows in May ", reasonCode: "attendance" });
    expect(out).toEqual({ success: true });
    expect(writes.find(w => w.op === "insert" && w.table === agentSeparations)!.values).toMatchObject({ agentCode: "T-9", type: "termination", reason: "Attendance / lateness — Three no-shows in May" });
    expect(writes.find(w => w.op === "update" && w.table === workforceAgents)!.values).toMatchObject({ agentStatus: "terminated", isActive: false });
    expect(logged()).toContain("terminate_agent");
    expect(logged()).toContain("attendance");
  });

  it("nobody ends their own employment with these buttons", async () => {
    // One row = the fake's "the record linked to this login".
    tables.set(workforceAgents, [{ id: 9, traineeCode: "T-9", fullName: "The Manager", agentStatus: "active", candidateId: 0, openId: "writer", employeeType: "manager" }]);
    const me = appRouter.createCaller(staff("manager"));
    await expect(me.separation.terminate({ agentCode: "T-9", reason: "Three no-shows in May", reasonCode: "attendance" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(me.separation.resignOnSpot({ agentCode: "T-9", reason: "Moving to Cairo", reasonCode: "relocation" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toHaveLength(0);
  });

  it("team leads, finance, IT and recruiters still cannot separate anyone", async () => {
    tables.set(workforceAgents, someoneElse());
    for (const role of ["team_lead", "finance", "it", "recruiter"]) {
      await expect(appRouter.createCaller(staff(role)).separation.terminate({ agentCode: "T-9", reason: "Three no-shows in May", reasonCode: "attendance" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(writes).toHaveLength(0);
  });

  it("both screens ask for the reason and the notes, and no longer claim a resignation blacklists", () => {
    const profile = read("../client/src/pages/AgentProfilePage.tsx");
    expect(profile).toContain('<DecisionReasonSelect kind={separationDialog === "terminate" ? "terminated" : "resigned"}');
    expect(profile.match(/reasonCode: separationCode/g)).toHaveLength(3);
    const ops = read("../client/src/pages/Operations.tsx");
    expect(ops).toContain('<DecisionReasonSelect kind="resigned" id="ops-resign-reason"');
    expect(ops).toContain('<DecisionReasonSelect kind="terminated" id="ops-terminate-reason"');
    expect(ops.match(/reasonCode: separationCode/g)).toHaveLength(2);
    expect(ops).not.toContain("candidate blacklisted");
    expect(ops).not.toContain("blacklist their candidate profile");
  });
});

describe("where someone is paid never changes without a trace", () => {
  const method = { id: 4, traineeCode: "T-9", type: "wallet", walletProvider: "vodafone_cash", walletPhone: "01000000001", isPreferred: true };

  it("adding and editing a payment method is logged, with what it was before", async () => {
    tables.set(workforceAgents, someoneElse());
    tables.set(agentPaymentMethods, [method]);
    const hr = appRouter.createCaller(staff("hr"));
    await hr.paymentMethods.adminUpsert({ traineeCode: "T-9", type: "bank", bankName: "CIB", bankAccountOrPhone: "100200300" });
    expect(logged()).toContain("payment_method_add");
    await hr.paymentMethods.adminUpsert({ id: 4, traineeCode: "T-9", type: "wallet", walletProvider: "orange_cash", walletPhone: "01200000002" });
    const call = audit.writeAudit.mock.calls.find(c => JSON.stringify(c).includes("payment_method_update"))!;
    expect(JSON.stringify(call)).toContain("01000000001"); // the old number
    expect(JSON.stringify(call)).toContain("01200000002"); // the new one
  });

  it("deleting is logged with the whole record; an unknown id is refused", async () => {
    tables.set(agentPaymentMethods, [method]);
    await appRouter.createCaller(staff("finance")).paymentMethods.adminDelete({ id: 4 });
    expect(writes).toEqual([expect.objectContaining({ op: "delete", table: agentPaymentMethods })]);
    expect(logged()).toContain("payment_method_delete");
    expect(logged()).toContain("01000000001");
    tables.set(agentPaymentMethods, []);
    await expect(appRouter.createCaller(staff("finance")).paymentMethods.adminDelete({ id: 99 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("'preferred' can only be set on that person's own method", async () => {
    tables.set(agentPaymentMethods, [method]);
    await expect(appRouter.createCaller(staff("hr")).paymentMethods.adminSetPreferred({ id: 4, traineeCode: "T-77" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(writes).toHaveLength(0); // the old code cleared T-77's preferred method here and set none
    await appRouter.createCaller(staff("hr")).paymentMethods.adminSetPreferred({ id: 4, traineeCode: "T-9" });
    expect(logged()).toContain("payment_method_set_preferred");
  });

  it("a payment method cannot be added for someone who does not exist; team leads cannot touch them", async () => {
    tables.set(workforceAgents, []);
    await expect(appRouter.createCaller(staff("hr")).paymentMethods.adminUpsert({ traineeCode: "T-404", type: "bank", bankName: "CIB" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    tables.set(workforceAgents, someoneElse());
    for (const role of ["team_lead", "ops_manager", "it"]) {
      await expect(appRouter.createCaller(staff(role)).paymentMethods.adminUpsert({ traineeCode: "T-9", type: "bank", bankName: "CIB" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(writes).toHaveLength(0);
  });

  it("the broken delete guard is gone", () => {
    expect(read("./routers.ts")).not.toContain("eq(payrollRecords.crdts, pm.traineeCode)");
  });
});

describe("comments and warnings leave a trace when removed", () => {
  it("adding and deleting a comment is logged, the deleted text included", async () => {
    tables.set(agentComments, [{ id: 3, traineeCode: "T-9", tag: "warning", content: "Late three times this week", adminName: "The hr" }]);
    const hr = appRouter.createCaller(staff("hr"));
    await hr.agentComments.add({ traineeCode: "T-9", content: "Spoke to him about lateness", tag: "note" });
    expect(logged()).toContain("agent_comment_add");
    await hr.agentComments.delete({ id: 3 });
    expect(logged()).toContain("agent_comment_delete");
    expect(logged()).toContain("Late three times this week");
    tables.set(agentComments, []);
    await expect(hr.agentComments.delete({ id: 3 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a deleted warning keeps its text in the log; only the owner or system admin deletes", async () => {
    tables.set(agentWarnings, [{ id: 8, traineeCode: "T-9", warningType: "final", reason: "Repeated no-shows after two written warnings" }]);
    await appRouter.createCaller(staff("owner")).warnings.delete({ id: 8 });
    expect(logged()).toContain("warning_deleted");
    expect(logged()).toContain("Repeated no-shows after two written warnings");
    await expect(appRouter.createCaller(staff("hr")).warnings.delete({ id: 8 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    tables.set(agentWarnings, []);
    await expect(appRouter.createCaller(staff("owner")).warnings.delete({ id: 8 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a warning is for a real employee, and never for yourself", async () => {
    const input = { traineeCode: "T-9", warningType: "verbal" as const, reason: "Late three times this week" };
    tables.set(workforceAgents, []);
    await expect(appRouter.createCaller(staff("hr")).warnings.issue(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    tables.set(workforceAgents, [{ id: 9, traineeCode: "T-9", fullName: "The TL", agentStatus: "active", openId: "writer" }]);
    await expect(appRouter.createCaller(staff("team_lead")).warnings.issue(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toHaveLength(0);
    tables.set(workforceAgents, someoneElse());
    expect(await appRouter.createCaller(staff("team_lead")).warnings.issue(input)).toEqual({ ok: true, warnings: [] });
  });
});

describe("promotion and transfer", () => {
  it("someone who has left is neither promoted nor transferred", async () => {
    tables.set(workforceAgents, someoneElse({ agentStatus: "resigned" }));
    tables.set(campaigns, [{ id: 4, name: "Quantum", clientId: 2 }]);
    await expect(appRouter.createCaller(staff("owner")).workforce.promoteToHub({ traineeCode: "T-9", hubRole: "team_lead" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(appRouter.createCaller(staff("hr")).exit.transferCampaign({ traineeCode: "T-9", campaignId: 4 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    tables.set(workforceAgents, []);
    await expect(appRouter.createCaller(staff("owner")).workforce.promoteToHub({ traineeCode: "T-404", hubRole: "team_lead" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(appRouter.createCaller(staff("hr")).exit.transferCampaign({ traineeCode: "T-404", campaignId: 4 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(writes).toHaveLength(0);
  });

  it("a promotion is logged", async () => {
    tables.set(workforceAgents, someoneElse());
    await appRouter.createCaller(staff("owner")).workforce.promoteToHub({ traineeCode: "T-9", hubRole: "team_lead" });
    expect(logged()).toContain("promote_to_hub");
    await expect(appRouter.createCaller(staff("hr")).workforce.promoteToHub({ traineeCode: "T-9", hubRole: "team_lead" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("the transfer code records the move in the assignment history", () => {
    const src = read("./routers.ts");
    const transfer = src.slice(src.indexOf("  transferCampaign: roleProcedure(\"hr\")"), src.indexOf("const sessionRouter = router({"));
    expect(transfer).toContain("insert(assignmentHistory)");
    expect(transfer).toContain('changeType: "campaign"');
    expect(assignmentHistory).toBeDefined();
  });
});

describe("the profile page", () => {
  const page = read("../client/src/pages/AgentProfilePage.tsx");

  it("shows every warning type instead of crashing on investigations and deductions", () => {
    expect(page).toContain('investigation: { label: "Investigation"');
    expect(page).toContain('deduction: { label: "Deduction"');
    expect(page).toContain("const typeOf = (t: string) => TYPE_CONFIG[t] ??");
    expect(page).not.toContain("TYPE_CONFIG[w.warningType]");
  });

  it("offers only what the login can do", () => {
    expect(page).toContain('const canPromote = ["owner", "admin"].includes(myRole);');
    expect(page).toContain('const canTransfer = ["owner", "admin", "hr"].includes(myRole);');
    expect(page).toContain("{canPromote && <DropdownMenuItem");
    expect(page).toContain("{canTransfer && <DropdownMenuItem");
    expect(page).toContain("{canResetPassword && !hasLeft && <Button");
    expect(page).toContain("canDelete={canDeleteWarning}");
  });

  it("treats a leaver as a leaver, and names blacklisted and frozen", () => {
    expect(page).toContain('const hasLeft = ["resigned", "terminated", "blacklisted"].includes(agent.agentStatus ?? "");');
    expect(page).not.toContain('agent.agentStatus === "active" || agent.isActive');
    expect(page).toContain(">Blacklisted</Badge>");
    expect(page).toContain(">Frozen</Badge>");
  });

  it("asks before the one-click actions that cannot be taken back", () => {
    expect(page).toContain("Reset the portal password of");
    expect(page).toContain("Delete this payment method?");
    expect(page).toContain("Delete this comment?");
    expect(page).toContain("Cancel the scheduled separation of");
  });

  it("has no dead upload link, a real error state, the emergency contact, and tabs that scroll", () => {
    expect(page).not.toContain("/documents?agent=");
    expect(page).toContain('navigate("/all-documents")');
    expect(page).toContain("This profile could not be loaded");
    expect(page).toContain('["Emergency Phone"');
    expect(page).toContain('className="flex gap-1 border-b overflow-x-auto"');
    expect(page).toContain('criminal_record: "Criminal Record"');
  });

  it("'No TL assigned' and an emptied shift really clear the value", () => {
    expect(page).toContain("teamLeader: agentIsPositionBased ? undefined : editForm.teamLeader,");
    expect(page).toContain("shiftHours: editForm.shiftHours.trim(),");
    const src = read("./routers.ts");
    expect(src).toContain('"emergencyContactRelation", "shiftHours"] as const;');
    expect(src).toContain('if (typeof rest.shiftHours === "string" && rest.shiftHours.trim() !== "") {');
  });

  it("the profile lookup never treats a typed % as a wildcard", () => {
    const src = read("./routers.ts");
    expect(src).not.toContain("like(workforceAgents.traineeCode, lookup)");
  });
});
