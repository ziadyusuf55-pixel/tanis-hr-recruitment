/**
 * Batch 75 — fixes for the re-audit of Batch 74 (e39fa63): R1 the recorded day a number was given, R2 the reviewed
 * plan is the applied plan, R3 commission with no earning month on a reused number, R4 portal commission by person,
 * R8 zip budget before buffering, R9 the truthful deletion message. Behaviour on real tables is in
 * server/integration/batch75.int.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ownerForPeriod, periodDays, planVersion, tenuresOf, type NumberHolder } from "./crdtsOwnership";
import { maskedPaymentMethod } from "./db";
import { readWithinBudget } from "../shared/zipStore";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const h = (agentId: number, name: string, label: string, startDay: string | null, endDay: string | null, givenDay?: string): NumberHolder =>
  ({ agentId, traineeCode: `T-${agentId}`, fullName: name, label, startDay, endDay, givenDay: givenDay ?? null, current: endDay === null });
const own = (holders: NumberHolder[], key: string) => ownerForPeriod("123", holders, periodDays(key));

describe("R1 — the recorded day a number was given starts the person's time, not their join date", () => {
  const A = h(1, "A", "123 (1)", "2026-01-05", "2026-06-30");
  it("the audit's case: A finished 30 June, B joined 2 July but got the number 15 July", () => {
    const B = h(2, "B", "123", "2026-07-02", null, "2026-07-15");
    expect(tenuresOf([B, A]).map(t => [t.fullName, t.from, t.to])).toEqual([["A", null, "2026-06-30"], ["B", "2026-07-15", null]]);
    expect(own([B, A], "2026-07-05")).toMatchObject({ crdts: "123 (0)", workforceAgentId: null, why: "nobody" });
    expect(own([B, A], "2026-07-14")).toMatchObject({ crdts: "123 (0)", workforceAgentId: null, why: "nobody" });
    expect(own([B, A], "2026-07-15")).toMatchObject({ crdts: "123", workforceAgentId: 2, why: "current" });
    expect(own([B, A], "2026-06-30")).toMatchObject({ crdts: "123 (1)", workforceAgentId: 1 });
  });
  it("…and it stays so after B gives the number to C: a PAST holder keeps their recorded day", () => {
    const B = h(2, "B", "123 (2)", "2026-07-02", "2026-08-31", "2026-07-15");
    const C = h(3, "C", "123", "2026-08-20", null, "2026-09-03");
    const all = [C, B, A];
    expect(own(all, "2026-07-05")).toMatchObject({ crdts: "123 (0)", workforceAgentId: null });
    expect(own(all, "2026-07-14")).toMatchObject({ crdts: "123 (0)", workforceAgentId: null });
    expect(own(all, "2026-07-15")).toMatchObject({ crdts: "123 (2)", workforceAgentId: 2 });
    expect(own(all, "2026-08-31")).toMatchObject({ crdts: "123 (2)", workforceAgentId: 2 });
    expect(own(all, "2026-09-01")).toMatchObject({ crdts: "123 (0)", workforceAgentId: null }); // C had joined, but did not have the number yet
    expect(own(all, "2026-09-03")).toMatchObject({ crdts: "123", workforceAgentId: 3 });
  });
  it("A → B → A, each giving recorded", () => {
    const A1 = h(1, "A", "123 (1)", "2026-01-05", "2026-06-30");
    const B = h(2, "B", "123 (2)", "2026-07-02", "2026-08-31", "2026-07-15");
    const A2 = h(1, "A", "123", "2026-01-05", null, "2026-09-10");
    const all = [A2, B, A1];
    expect(own(all, "2026-03-01")).toMatchObject({ crdts: "123 (1)", workforceAgentId: 1 });
    expect(own(all, "2026-07-05")).toMatchObject({ crdts: "123 (0)", workforceAgentId: null });
    expect(own(all, "2026-08-01")).toMatchObject({ crdts: "123 (2)", workforceAgentId: 2 });
    expect(own(all, "2026-09-05")).toMatchObject({ crdts: "123 (0)", workforceAgentId: null }); // A was employed all along, but did not hold it then
    expect(own(all, "2026-09-10")).toMatchObject({ crdts: "123", workforceAgentId: 1, why: "current" });
  });
  it("a number entered before the person's first day counts from their first day, not before", () => {
    const B = h(2, "B", "123", "2026-07-20", null, "2026-07-10"); // HR typed it in ahead of the start date
    expect(tenuresOf([B, A])[1]!.from).toBe("2026-07-20");
    expect(own([B, A], "2026-07-12")).toMatchObject({ crdts: "123 (0)", workforceAgentId: null });
  });
  it("dates that contradict each other (given while the previous holder still had it) are flagged, not guessed", () => {
    const B = h(2, "B", "123", "2026-03-01", null, "2026-06-20");
    expect(own([B, A], "2026-06-25")).toMatchObject({ crdts: "123 (0)", workforceAgentId: null, why: "two-people" });
    expect(own([B, A], "2026-06-19")).toMatchObject({ crdts: "123 (1)", workforceAgentId: 1 });
    expect(own([B, A], "2026-07-01")).toMatchObject({ crdts: "123", workforceAgentId: 2 });
  });
  it("when the day was never recorded (assigned before the Hub kept it), the join date is still used", () => {
    const B = h(2, "B", "123", "2026-07-02", null);
    expect(own([B, A], "2026-07-05")).toMatchObject({ crdts: "123", workforceAgentId: 2 });
    expect(own([B, A], "2026-07-01")).toMatchObject({ crdts: "123 (0)", workforceAgentId: null });
  });
  it("every giving is kept per person and the one that fits the time is used; saving a number tells HR when it was typed late", () => {
    const rule = read("./crdtsOwnership.ts");
    expect(rule).toMatch(/const given = new Map<string, string\[\]>\(\);/);
    expect(rule).toMatch(/const fit = endDay \? days\.filter\(d => d <= endDay\) : days;/);
    expect(rule.match(/givenDay: givenFor\(/g)).toHaveLength(2);
    expect(rule).toMatch(/The Hub counts \$\{name\}'s use of CRDTS \$\{num\} from the day it was entered here/);
    const routers = read("./routers.ts");
    expect(routers).toMatch(/setUsedSince: roleProcedure\("hr", "manager"\)/);
    expect(read("../client/src/components/ReusedNumbersCheck.tsx")).toMatch(/Set real first day/);
  });
});

describe("R2 — the version is the plan, not its counts", () => {
  const row = (over: Record<string, unknown> = {}) => ({ spec: { name: "Daily dialer figures" }, id: 10, from: "123", set: { crdts: "123 (1)", workforceAgentId: 1 } as Record<string, unknown>, period: "2026-05-10" as string | null, outcome: "done", ...over });
  const v = (rows: ReturnType<typeof row>[], ghosts: Array<{ agentId: number; label: string; endDay: string | null }> = [], unowned = 0) => planVersion("123", rows, ghosts, unowned);
  it("the audit's case — one record moved, recipient changed from A to B, same counts: a different version", () => {
    const toA = v([row()]);
    const toB = v([row({ set: { crdts: "123 (2)", workforceAgentId: 2 } })]);
    expect(toA).not.toBe(toB);
  });
  it("only the row id, only the date, only the label, only the person, only the outcome, only a hand-over row: each changes it", () => {
    const base = v([row()]);
    expect(v([row({ id: 11 })])).not.toBe(base);
    expect(v([row({ period: "2026-05-11" })])).not.toBe(base);
    expect(v([row({ set: { crdts: "123 (2)", workforceAgentId: 1 } })])).not.toBe(base);
    expect(v([row({ set: { crdts: "123 (1)", workforceAgentId: 9 } })])).not.toBe(base);
    expect(v([row({ outcome: "clash" })])).not.toBe(base);
    expect(v([row({ outcome: "gone" })])).not.toBe(base);
    expect(v([row({ from: "123 (0)" })])).not.toBe(base);
    expect(v([row({ spec: { name: "Commission" } })])).not.toBe(base);
    expect(v([row()], [{ agentId: 5, label: "123 (3)", endDay: "2026-04-25" }])).not.toBe(base);
    expect(v([row()], [], 1)).not.toBe(base);
    expect(planVersion("124", [row()], [], 0)).not.toBe(base);
  });
  it("the same plan gives the same version whatever order it was read in", () => {
    const a = row(), b = row({ id: 12, period: "2026-05-12" });
    expect(v([a, b])).toBe(v([b, a]));
    expect(v([a])).toMatch(/^[0-9a-f]{32}$/);
  });
  it("the repair executes the plan, compares, and writes its audit record inside one transaction; the preview runs the same statements and rolls back", () => {
    const rule = read("./crdtsOwnership.ts");
    const refile = rule.slice(rule.indexOf("export async function refileNumber"), rule.indexOf("function isDuplicate"));
    expect(refile).toMatch(/report\.version = await execute\(tx\);\n      if \(opts\.dryRun\) throw new RolledBack\("preview"\);\n      if \(opts\.expect !== undefined && report\.version !== opts\.expect\) throw new RolledBack\("changed"\);\n      plan\.forEach\(count\);\n      if \(opts\.record\) await opts\.record\(tx, report\);/);
    const routers = read("./routers.ts");
    const fix = routers.slice(routers.indexOf("independenceFix: adminProcedure"), routers.indexOf("setUsedSince: roleProcedure"));
    expect(fix).toMatch(/await tx\.insert\(auditLog\)\.values\(/);
    expect(fix).not.toMatch(/dryRun: true/); // no separate "check, then build another plan" step
  });
});

describe("R3 / R4 — commission", () => {
  const routers = read("./routers.ts");
  it("a reused number with no readable earning month is held per row; the payment month must be a real month", () => {
    expect(routers).toMatch(/if \(!earned && reused\(r\.crdts\)\) \{\n          noEarningMonth\.add\(r\);/);
    expect(routers).toMatch(/type: "earning_month_missing", message: `NOT SAVED — Finance must check: /);
    expect(routers).toMatch(/paymentCycle: z\.string\(\)\.regex\(\/\^\\d\{4\}-\(0\[1-9\]\|1\[0-2\]\)\$\//);
    expect(routers).toMatch(/const counted = saved\.length \+ repeats\.length \+ heldBack\.length \+ rejected\.length \+ ignored\.length === input\.rows\.length;/); // Batch 77: and checked against the ledger
    expect(read("../client/src/pages/CommissionAdmin.tsx")).toMatch(/HELD for Finance: \$\{s\.held\}/);
  });
  it("the portal reads commission by the person; an untied row on a reused number is shown to nobody", () => {
    const portal = routers.slice(routers.indexOf("getMyUpcomingCommission: agentProcedure"), routers.indexOf("getLeaderboardCycles:"));
    expect(portal).toMatch(/eq\(commissions\.workforceAgentId, agent\.id\)/);
    // Batch 77: the same question, asked for this person's numbers only (three narrow reads, not the whole roster).
    expect(portal).toMatch(/const single = \(label: string \| null \| undefined\) => singleCache\.get\(/);
    expect(portal).toMatch(/return false; \} \/\/ cannot tell: an untied row is not shown/);
    expect(portal).not.toMatch(/loadSnapshot/);
  });
});

describe("R8 — a document that does not fit is refused before it is held in memory", () => {
  const stream = (chunks: number[], onCancel: () => void, pulled: { n: number }) => new ReadableStream<Uint8Array>({
    pull(c) { const size = chunks[pulled.n++]; if (size === undefined) c.close(); else c.enqueue(new Uint8Array(size)); },
    cancel() { onCancel(); },
  });
  it("a declared size over the budget: nothing is read", async () => {
    let cancelled = false; const pulled = { n: 0 };
    const res = new Response(stream([1000, 1000], () => { cancelled = true; }, pulled), { headers: { "content-length": "5000" } });
    expect(await readWithinBudget(res, 3000)).toBeNull();
    expect(cancelled).toBe(true);
    expect(pulled.n).toBeLessThanOrEqual(1);
  });
  it("no declared size: reading stops the moment the budget is used up", async () => {
    let cancelled = false; const pulled = { n: 0 };
    const res = new Response(stream(Array(50).fill(1000), () => { cancelled = true; }, pulled));
    expect(await readWithinBudget(res, 2500)).toBeNull();
    expect(cancelled).toBe(true);
    expect(pulled.n).toBeLessThan(10); // 3 chunks were enough to know — not 50
  });
  it("a file that fits comes back whole, byte for byte", async () => {
    const res = new Response(new Uint8Array([1, 2, 3, 4, 5]));
    expect(Array.from((await readWithinBudget(res, 5))!)).toEqual([1, 2, 3, 4, 5]);
    expect(await readWithinBudget(new Response(new Uint8Array(6)), 5)).toBeNull();
    expect((await readWithinBudget(new Response(new Uint8Array(0)), 0))!.length).toBe(0);
  });
  it("the download uses it with what is left of the 250 MB", () => {
    expect(read("../client/src/components/EmployeeFileDownload.tsx")).toMatch(/await readWithinBudget\(res, ZIP_MAX_BYTES - bytes\)/);
  });
});

describe("R9 — deleting the preferred payment method says what the Hub did", () => {
  it("a method is named by its last four characters only", () => {
    expect(maskedPaymentMethod({ type: "bank", bankName: "CIB", bankAccountOrPhone: "1000 2000 3000 4000" })).toBe("CIB account ending 4000");
    expect(maskedPaymentMethod({ type: "wallet", walletProvider: "vodafone_cash", walletPhone: "01001234321" })).toBe("Vodafone Cash ending 4321");
    expect(maskedPaymentMethod({ type: "wallet", walletProvider: "orange_cash", walletPhone: "123" })).toBe("Orange Cash ending …");
    expect(maskedPaymentMethod({ type: "bank", bankAccountOrPhone: "1000200030004000" })).not.toMatch(/10002000/);
  });
  it("the employee is no longer told to 'choose another' while one has already been chosen for them", () => {
    const routers = read("./routers.ts");
    expect(routers).not.toMatch(/That was your preferred method\. Choose another one as preferred\./);
    expect(routers.match(/Your salary is now set to go to \$\{out\.nowPreferred\}/g)).toHaveLength(2);
    expect(routers).toMatch(/the employee did NOT choose it\. Confirm it with them before paying\./);
    expect(read("../client/src/pages/AgentPortal.tsx")).toMatch(/toast\.warning\(w, \{ duration: Infinity, closeButton: true \}\)/);
  });
});
