/**
 * Batch 52 — owner reports and decisions of 28 Nov 2026:
 *   the Payroll page showed another person's alias and "Terminated" on rows with no CRDTS ·
 *   a CRDTS is for Apello agents only, and a reused number must not mix two people ·
 *   anything unusual is shown as a warning · Manual Entry lists everyone, entered or still waiting.
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { campaigns, clients, commissions, payrollRecords, workforceAgents } from "../drizzle/schema";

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


const apello = { id: 3, name: "CMPN-1", clientId: 1, clientName: "Apello" };
const quantum = { id: 4, name: "Quantum Ops", clientId: 2, clientName: "Quantum" };

describe("the Payroll page names the right person", () => {
  it("a row with no CRDTS shows its owner's alias and status — never the first person who also has none", async () => {
    tables.set(payrollRecords, [{ id: 1, crdts: null, alias: null, agentCode: "T-NANCY", workforceAgentId: 20, month: "2026-11", netPay: "12401.25", paymentStatus: "paid" }]);
    tables.set(workforceAgents, [
      { id: 10, traineeCode: "T-CH", fullName: "Someone Else", alias: "Charles", crdts: null, agentStatus: "terminated", employeeType: "agent" },
      { id: 20, traineeCode: "T-NANCY", fullName: "Nancy Awni", alias: null, crdts: null, agentStatus: "active", employeeType: "agent" },
    ]);
    const [row] = await appRouter.createCaller(staff("owner")).payrollV2.getStatusPage({ month: "2026-11" });
    expect(row).toMatchObject({ fullName: "Nancy Awni", traineeCode: "T-NANCY", agentStatus: "active", ownerAlias: null, ownerCrdts: null, staleCrdts: false });
    const page = read("../client/src/pages/Payroll.tsx");
    expect(page).not.toContain("x.crdts === r.crdts"); // the lookup that matched null to null
    expect(page).toContain('r.alias?.replace(/\\s*\\(\\d+\\)$/, "") || r.ownerAlias || "—"');
  });

  it("a row saved under a number its owner no longer holds is shown under the owner, with a warning", async () => {
    tables.set(payrollRecords, [{ id: 2, crdts: "114098", alias: null, agentCode: "T-KENZY", workforceAgentId: 30, month: "2026-11", netPay: "5065.75", paymentStatus: "pending" }]);
    tables.set(workforceAgents, [
      { id: 30, traineeCode: "T-KENZY", fullName: "Kenzy Hosny", alias: "Kenzy", crdts: null, agentStatus: "active", employeeType: "agent" },
      { id: 31, traineeCode: "T-NEW", fullName: "New Holder", alias: "Evan", crdts: "114098", agentStatus: "active", employeeType: "agent" },
    ]);
    tables.set(commissions, [{ id: 9, crdts: "114098", commissionEgp: "777" }]); // the NEW holder's commission
    const [row] = await appRouter.createCaller(staff("owner")).payrollV2.getStatusPage({ month: "2026-11" });
    expect(row).toMatchObject({ fullName: "Kenzy Hosny", ownerAlias: "Kenzy", ownerCrdts: null, staleCrdts: true });
    expect(row.commissionOnFileEgp).toBe(0); // not pulled from whoever holds 114098 now
    const page = read("../client/src/pages/Payroll.tsx");
    expect(page).toContain("Saved under old CRDTS {r.crdts}");
    expect(page).toContain('{r.staleCrdts ? (r.ownerCrdts ?? "—") : (r.crdts ?? "—")}');
    expect(page).toContain("Check before paying");
  });

  it("an Apello row under its owner's own number is unchanged", async () => {
    tables.set(payrollRecords, [{ id: 3, crdts: "114070", alias: "Sam (114070)", agentCode: null, workforceAgentId: 40, month: "2026-11", netPay: "9000", paymentStatus: "pending" }]);
    tables.set(workforceAgents, [{ id: 40, traineeCode: "T-40", fullName: "Sam Adel", alias: "Sam", crdts: "114063,114070", agentStatus: "active", employeeType: "agent" }]);
    const [row] = await appRouter.createCaller(staff("owner")).payrollV2.getStatusPage({ month: "2026-11" });
    expect(row).toMatchObject({ staleCrdts: false, ownerCrdts: "114063,114070", fullName: "Sam Adel" });
  });
});

describe("a CRDTS is for Apello agents only", () => {
  it("the rule: known Apello = yes, any other known client = no, a campaign with no client = not checked", async () => {
    const { crdtsAllowedForCampaign } = await import("./crdtsRules");
    const db = (await (await import("./db")).getDb())!;
    tables.set(campaigns, [{ clientName: "Apello" }]);
    expect(await crdtsAllowedForCampaign(db, 3)).toEqual({ allowed: "yes", clientName: "Apello" });
    tables.set(campaigns, [{ clientName: "Quantum" }]);
    expect(await crdtsAllowedForCampaign(db, 4)).toEqual({ allowed: "no", clientName: "Quantum" });
    tables.set(campaigns, [{ clientName: null }]);
    expect(await crdtsAllowedForCampaign(db, 5)).toEqual({ allowed: "unknown", clientName: null });
    expect(await crdtsAllowedForCampaign(db, null)).toEqual({ allowed: "unknown", clientName: null });
  });

  it("a number still held by someone employed is found; a leaver's is not", async () => {
    const { crdtsHolder } = await import("./crdtsRules");
    const db = (await (await import("./db")).getDb())!;
    tables.set(workforceAgents, [
      { id: 1, crdts: "114063, 114070", fullName: "Sam Adel", traineeCode: "T-1", agentStatus: "active" },
      { id: 2, crdts: "114098", fullName: "Left Long Ago", traineeCode: "T-2", agentStatus: "resigned" },
    ]);
    expect(await crdtsHolder(db, "114070", 99)).toEqual({ fullName: "Sam Adel", traineeCode: "T-1" });
    expect(await crdtsHolder(db, "114070", 1)).toBeNull();   // it is their own
    expect(await crdtsHolder(db, "114098", 99)).toBeNull();  // free: the holder has left
    expect(await crdtsHolder(db, "", 99)).toBeNull();
  });

  it("giving out a number that already has records under it produces a warning, not silence", async () => {
    const { crdtsHistoryWarning } = await import("./crdtsRules");
    const db = (await (await import("./db")).getDb())!;
    tables.set(payrollRecords, [{ id: 2, workforceAgentId: 30 }, { id: 3, workforceAgentId: 31 }]);
    tables.set(commissions, [{ id: 9 }]);
    const text = await crdtsHistoryWarning(db, "114098", 31, "New Holder");
    expect(text).toContain("CRDTS 114098 was used before");
    expect(text).toContain("1 salary row");
    expect(text).toContain("1 commission record");
    tables.set(payrollRecords, []); tables.set(commissions, []);
    expect(await crdtsHistoryWarning(db, "114098", 31, "New Holder")).toBeNull();
  });

  it("the edit and transfer handlers apply it, and tell the screen what they did", () => {
    const src = read("./routers.ts");
    expect(src).toContain("Only Apello agents have a CRDTS.");
    expect(src).toContain("if (holder) throw new TRPCError({ code: \"CONFLICT\"");
    expect(src).toContain("} else if (campaignChanged && allowed === \"no\" && oldCrdts && (r.crdts === undefined || typed === oldCrdts)) {");
    expect(src).toContain("return warnings.length ? { warnings } : result;");
    expect(src).toContain("return { ok: true, warnings: transferWarnings };");
    // A campaign with no client is never used to refuse or to remove a number.
    expect(src).not.toContain('allowed !== "yes"');
    for (const file of ["../client/src/pages/Operations.tsx", "../client/src/pages/AgentProfilePage.tsx"]) {
      expect(read(file)).toContain("toast.warning(w, { duration: Infinity, closeButton: true })");
    }
  });

  it("a transfer to another client releases the number and says so", async () => {
    tables.set(workforceAgents, someoneElse({ crdts: "114098", campaignId: 3 }));
    tables.set(campaigns, [quantum]);
    tables.set(clients, [{ id: 2, name: "Quantum", positionBased: false }]);
    const out = await appRouter.createCaller(staff("hr")).exit.transferCampaign({ traineeCode: "T-9", campaignId: 4 });
    expect(out.ok).toBe(true);
    // Batch 73: the release now also says that the person's own records under the number were set aside.
    expect(out.warnings).toHaveLength(2);
    expect(out.warnings[0]).toContain("CRDTS 114098 was removed");
    expect(out.warnings[1]).toMatch(/whoever is given 114098 next starts (clean|with nothing)/i);
    expect(writes.find(w => w.op === "update" && w.table === workforceAgents)!.values).toMatchObject({ crdts: null });
    void apello;
  });
});

describe("Manual Entry", () => {
  it("a hand-entered row of a non-Apello agent carries no dialer number", () => {
    const src = read("./routers.ts");
    expect(src).toContain("isFilePaidClient(_mpHit!.clientName) ? (_mpRow?.waCrdts ?? null) : null,");
  });

  it("the month list shows everyone it is for — entered and still waiting; leavers only when they have a row", async () => {
    tables.set(workforceAgents, [
      { id: 1, traineeCode: "Q-1", fullName: "Kenzy Hosny", employeeType: "agent", isDemo: false, campaignName: "Quantum Ops", clientName: "Quantum", manualPayroll: false, agentStatus: "active" },
      { id: 2, traineeCode: "Q-2", fullName: "Not Entered Yet", employeeType: "agent", isDemo: false, campaignName: "Quantum Ops", clientName: "Quantum", manualPayroll: false, agentStatus: "active" },
      { id: 3, traineeCode: "Q-3", fullName: "Left With Pay", employeeType: "agent", isDemo: false, campaignName: "Quantum Ops", clientName: "Quantum", manualPayroll: false, agentStatus: "terminated" },
      { id: 4, traineeCode: "Q-4", fullName: "Left No Pay", employeeType: "agent", isDemo: false, campaignName: "Quantum Ops", clientName: "Quantum", manualPayroll: false, agentStatus: "resigned" },
      { id: 5, traineeCode: "A-1", fullName: "Apello Agent", employeeType: "agent", isDemo: false, campaignName: "CMPN-1", clientName: "Apello", manualPayroll: false, agentStatus: "active" },
    ]);
    tables.set(payrollRecords, [
      { id: 71, workforceAgentId: 1, agentCode: "Q-1", netPay: "5065.75", commissionEgp: "1000", paymentStatus: "pending" },
      { id: 72, workforceAgentId: 3, agentCode: "Q-3", netPay: "7500", commissionEgp: "0", paymentStatus: "paid" },
    ]);
    const out = await appRouter.createCaller(staff("hr")).auth.manualPayrollMonth({ month: "2026-11" });
    expect(out.people.map(p => p.traineeCode)).toEqual(["Q-1", "Q-2", "Q-3"]); // no Apello, no leaver without a row
    expect(out).toMatchObject({ entered: 2, waiting: 1 });
    expect(out.people.find(p => p.traineeCode === "Q-2")).toMatchObject({ entry: null, hasLeft: false });
    expect(out.people.find(p => p.traineeCode === "Q-3")).toMatchObject({ hasLeft: true, entry: { id: 72, paymentStatus: "paid" } });
    for (const role of ["manager", "ops_manager", "team_lead", "it"]) {
      await expect(appRouter.createCaller(staff(role)).auth.manualPayrollMonth({ month: "2026-11" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("the screen lists them with the people still waiting first, and says how many are missing", () => {
    const form = read("../client/src/components/ManualPayrollEntry.tsx");
    expect(form).toContain("trpc.auth.manualPayrollMonth.useQuery({ month }");
    expect(form).toContain('useState<"waiting" | "entered" | "all">("waiting")');
    expect(form).toContain("no pay entered for {month} yet");
    expect(form).toContain("Enter pay");
  });
});
