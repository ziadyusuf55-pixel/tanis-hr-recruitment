/**
 * Batch 33 — audit of 23 Nov 2026: A02 (page permissions on the server), A04 (month delete vs payment),
 * A06 (changed bulk payment under a reused key), A12 (uploads by removed logins), A14 (query values in logs).
 * No database: the driver and ORM factory are replaced by an in-memory fake that returns canned rows per table.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import http from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { paymentEvents, payrollRecords, workforceAgents } from "../drizzle/schema";
import { ROLE_PATHS, canAccessPath } from "../client/src/lib/roleTabs";
import { PROCEDURE_PAGES, SHARED_PROCEDURES } from "../shared/procedurePages.generated";
import { buildProcedurePages, renderGeneratedFile } from "./tools/procedurePages";
import { MODULE_DENIED_MSG, moduleAccessAllowed, pagesForProcedure } from "./_core/modulePermissions";
import { installSafeConsole, safeErrorMessage, safeLogArg } from "./_core/safeError";
import { createDocUploadHandler } from "./_core/httpGuards";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => ({ writeAudit: vi.fn(async () => true) }));

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
const writes: Array<{ op: string; table: unknown; locked?: boolean }> = [];
const lockedReads: unknown[] = [];
let inTransaction = 0;

function chainFor(op: string, initialTable?: unknown) {
  let table = initialTable;
  let locked = false;
  const chain: Record<string, unknown> = {};
  for (const m of ["where", "orderBy", "limit", "innerJoin", "leftJoin", "groupBy", "set", "values", "onDuplicateKeyUpdate"]) chain[m] = () => chain;
  chain.for = () => { locked = true; return chain; };
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    if (op === "select") { if (locked) lockedReads.push(table); return Promise.resolve(tables.get(table) ?? []).then(ok, bad); }
    writes.push({ op, table, locked: inTransaction > 0 });
    return Promise.resolve([{ affectedRows: (tables.get(table) ?? []).length || 1, insertId: 1 }]).then(ok, bad);
  };
  return chain;
}
const database = {
  select: () => chainFor("select"),
  insert: (t: unknown) => chainFor("insert", t),
  update: (t: unknown) => chainFor("update", t),
  delete: (t: unknown) => chainFor("delete", t),
  transaction: async (fn: (tx: unknown) => unknown) => { inTransaction++; try { return await fn(database); } finally { inTransaction--; } },
};

const staff = (role: string, permissions: unknown = ["*"], agent: unknown = null) => ({
  user: { id: 1, openId: `u-${role}`, role, name: role, email: `${role}@x.test`, permissions },
  agent, req: { headers: {} }, res: { cookie: () => {}, clearCookie: () => {} },
} as never);

let appRouter: typeof import("./routers")["appRouter"];
beforeEach(async () => {
  process.env.DATABASE_URL = "mysql://fake:fake@127.0.0.1:3306/fake";
  delete process.env.MODULE_PERMISSIONS_ENFORCEMENT;
  driver.database = database;
  tables.clear(); writes.length = 0; lockedReads.length = 0;
  await (await import("./db")).closeDbPool();
  ({ appRouter } = await import("./routers"));
});
afterEach(() => { delete process.env.MODULE_PERMISSIONS_ENFORCEMENT; });

describe("A02 — page permissions are enforced by the server", () => {
  it("the committed page map matches the client source (run `pnpm gen:procedures` if this fails)", () => {
    const known = Object.keys((appRouter as unknown as { _def: { procedures: Record<string, unknown> } })._def.procedures);
    const fresh = renderGeneratedFile(buildProcedurePages(join(__dirname, ".."), known));
    expect(readFileSync(join(__dirname, "../shared/procedurePages.generated.ts"), "utf8")).toBe(fresh);
  });

  it("the map is not empty and knows the Payroll page", () => {
    expect(Object.keys(PROCEDURE_PAGES).length).toBeGreaterThan(200);
    expect(PROCEDURE_PAGES["payrollV2.getStatusPage"]).toContain("/payroll");
    expect(SHARED_PROCEDURES).toContain("auth.me");
  });

  it("decides on role AND pages: owner and ['*'] pass, an empty or non-matching list is refused", () => {
    const proc = "payrollV2.getStatusPage";
    expect(moduleAccessAllowed({ role: "owner", permissions: [] }, proc)).toBe(true);
    expect(moduleAccessAllowed({ role: "finance", permissions: ["*"] }, proc)).toBe(true);
    expect(moduleAccessAllowed({ role: "finance", permissions: ["/payroll"] }, proc)).toBe(true);
    expect(moduleAccessAllowed({ role: "finance", permissions: [] }, proc)).toBe(false);
    expect(moduleAccessAllowed({ role: "finance", permissions: ["/my-profile"] }, proc)).toBe(false);
    expect(moduleAccessAllowed({ role: "finance", permissions: ["/payroll-other"] }, proc)).toBe(false);
    // Legacy rows / tests that carry no permissions value keep the role check only.
    expect(moduleAccessAllowed({ role: "finance" }, proc)).toBe(true);
  });

  it("the signed-in shell is never page-restricted, even with an empty list", () => {
    // Batch 37: a CHANGE is never exempt just because the page frame imports it — the portal lock needs Settings.
    for (const p of SHARED_PROCEDURES) {
      // Batch 60: the employee search in the frame needs a page that already lists employees.
      expect(moduleAccessAllowed({ role: "team_lead", permissions: [] }, p)).toBe(p !== "documents.setPortalLock" && p !== "workforce.globalSearch");
    }
  });

  it("a procedure no page uses is judged by its router; a router no staff page touches is left to its role check", () => {
    // agent.getPayroll (staff salary read by candidate number) is used by no page → needs a page that uses the agent router.
    expect(PROCEDURE_PAGES["agent.getPayroll"]).toBeUndefined();
    const viaRouter = pagesForProcedure("agent.getPayroll");
    expect(viaRouter && viaRouter.length).toBeTruthy();
    expect(moduleAccessAllowed({ role: "finance", permissions: [] }, "agent.getPayroll")).toBe(false);
    expect(pagesForProcedure("presence.heartbeat")).toBeNull();
    expect(moduleAccessAllowed({ role: "finance", permissions: [] }, "presence.heartbeat")).toBe(true);
  });

  it("every role's standard pages still unlock everything those pages use", () => {
    for (const [role, paths] of Object.entries(ROLE_PATHS)) {
      for (const [procedure, pages] of Object.entries(PROCEDURE_PAGES)) {
        if (!pages.some(page => canAccessPath(role, page, paths))) continue;
        expect(moduleAccessAllowed({ role, permissions: paths }, procedure), `${role} → ${procedure}`).toBe(true);
      }
    }
  });

  it("the API refuses a finance login whose pages don't include Payroll — reads and writes", async () => {
    const limited = appRouter.createCaller(staff("finance", ["/my-profile"]));
    await expect(limited.payrollV2.getStatusPage({ month: "2026-11" } as never)).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining(MODULE_DENIED_MSG) });
    await expect(limited.adjustments.add({ crdts: "114007", month: "2026-11", type: "bonus", label: "x", amount: 1 })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining(MODULE_DENIED_MSG) });
    await expect(appRouter.createCaller(staff("finance", [])).payrollV2.getStatusPage({ month: "2026-11" } as never)).rejects.toMatchObject({ message: expect.stringContaining(MODULE_DENIED_MSG) });
    expect(writes).toHaveLength(0);
  });

  it("with the page granted, or full access, the same call is not refused by the page rule", async () => {
    for (const permissions of [["/payroll"], ["*"]]) {
      const outcome = await appRouter.createCaller(staff("finance", permissions)).adjustments.getForMonth({ month: "2026-11" }).then(() => "ok", (e: Error) => e.message);
      expect(String(outcome)).not.toContain(MODULE_DENIED_MSG) /* Batch 67: the refusal now also names the page */;
    }
  });

  it("the role check still applies on top: a page grant does not give a team lead the payroll API", async () => {
    await expect(appRouter.createCaller(staff("team_lead", ["/payroll"])).payrollV2.getStatusPage({ month: "2026-11" } as never))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("owner-only and admin-only procedures follow the same rule", async () => {
    await expect(appRouter.createCaller(staff("admin", ["/my-profile"])).payrollV2.deleteForMonth({ month: "2026-11" })).rejects.toMatchObject({ message: expect.stringContaining(MODULE_DENIED_MSG) });
  });

  it("the emergency switch restores menu-only behaviour", async () => {
    process.env.MODULE_PERMISSIONS_ENFORCEMENT = "off";
    const outcome = await appRouter.createCaller(staff("finance", ["/my-profile"])).adjustments.getForMonth({ month: "2026-11" }).then(() => "ok", (e: Error) => e.message);
    expect(String(outcome)).not.toContain(MODULE_DENIED_MSG) /* Batch 67: the refusal now also names the page */;
  });

  it("agent-or-staff procedures: a limited staff login alone is refused; with an agent session the call continues as the agent only", async () => {
    const proc = "campaigns.getOperationPlan";
    expect(moduleAccessAllowed({ role: "finance", permissions: ["/my-profile"] }, proc)).toBe(false);
    await expect(appRouter.createCaller(staff("finance", ["/my-profile"])).campaigns.getOperationPlan({ campaignId: 3 })).rejects.toMatchObject({ message: expect.stringContaining(MODULE_DENIED_MSG) });
    tables.set(workforceAgents, []);
    const asAgent = await appRouter.createCaller(staff("finance", ["/my-profile"], { traineeCode: "T-7", candidateId: 7, mustChangePassword: false }))
      .campaigns.getOperationPlan({ campaignId: 3 }).then(() => "ok", (e: Error) => e.message);
    expect(String(asAgent)).not.toContain(MODULE_DENIED_MSG) /* Batch 67: the refusal now also names the page */;
  });

  it("every staff guard calls the page rule", () => {
    const trpc = readFileSync(join(__dirname, "_core/trpc.ts"), "utf8");
    expect(trpc.match(/assertModuleAccess\(ctx\.user, path\)/g)!.length).toBeGreaterThanOrEqual(4);
  });
});

describe("A04 — deleting a payroll month cannot overtake a payment", () => {
  const row = (id: number, over: Row = {}) => ({ id, paymentStatus: "pending", amountPaid: "0.00", workforceAgentId: null, agentCode: null, crdts: `1140${id}`, ...over });

  it("checks and deletes inside one transaction, on locked rows, by id", async () => {
    tables.set(payrollRecords, [row(1), row(2)]);
    tables.set(paymentEvents, [{ c: 0 }]);
    const out = await appRouter.createCaller(staff("owner")).payrollV2.deleteForMonth({ month: "2026-11" });
    expect(out.deleted).toBe(2);
    expect(lockedReads).toContain(payrollRecords);
    const del = writes.filter(w => w.op === "delete" && w.table === payrollRecords);
    expect(del).toHaveLength(1);
    expect(del[0]!.locked).toBe(true);
  });

  it("a payment that landed first blocks the delete", async () => {
    tables.set(payrollRecords, [row(1), row(2, { amountPaid: "500.00" })]);
    tables.set(paymentEvents, [{ c: 0 }]);
    await expect(appRouter.createCaller(staff("owner")).payrollV2.deleteForMonth({ month: "2026-11" })).rejects.toMatchObject({ code: "CONFLICT" });
    tables.set(payrollRecords, [row(1)]);
    tables.set(paymentEvents, [{ c: 1 }]);
    await expect(appRouter.createCaller(staff("owner")).payrollV2.deleteForMonth({ month: "2026-11" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes.filter(w => w.op === "delete")).toHaveLength(0);
  });

  it("never deletes 'the whole month' — only the rows it verified", () => {
    const routers = readFileSync(join(__dirname, "routers.ts"), "utf8");
    const body = routers.slice(routers.indexOf("deleteForMonth: adminProcedure"), routers.indexOf("// ─── Orientation Router"));
    expect(body).toContain(".for(\"update\")");
    expect(body).toContain("tx.delete(payrollRecords).where(inArr(payrollRecords.id, ids))");
    expect(body).not.toContain("delete(payrollRecords).where(eqOp(payrollRecords.month");
  });
});

describe("A06 — a reused bulk-payment key with a changed amount is refused", () => {
  const event = { id: 9, payrollRecordId: 5, eventType: "bulk_partial", amount: "100.00", totalPaidAfter: "100.00", owedAtEvent: "1000.00", idempotencyKey: "key-12345678" };
  const run = async (amount: number, ev: Row = event) => {
    tables.set(payrollRecords, [{ id: 5, amountPaid: "100.00", paymentStatus: "pending", crdts: "114005", month: "2026-11", workforceAgentId: null }]);
    tables.set(paymentEvents, [ev]);
    const { applyPayment } = await import("./payments");
    return applyPayment(database as never, 5, { kind: "bulk_partial", amount }, "key-12345678", { name: "t" });
  };

  it("the same instruction is a harmless replay", async () => {
    const out = await run(100);
    expect(out).toMatchObject({ replayed: true, applied: 100 });
    expect(writes).toHaveLength(0);
  });

  it("a different amount is a conflict, not a silent replay of the old amount", async () => {
    await expect(run(500)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toHaveLength(0);
  });

  it("two requests that were both capped at the amount owed are the same payment", async () => {
    const capped = { ...event, amount: "1000.00", totalPaidAfter: "1000.00", owedAtEvent: "1000.00" };
    expect(await run(1500, capped)).toMatchObject({ replayed: true });
    expect(await run(2000, capped)).toMatchObject({ replayed: true });
    await expect(run(400, capped)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("A12 — uploads need an assigned, not-revoked login", () => {
  const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(100)]);
  const boundary = "----b33boundary";
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`), PNG, Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const upload = async (identity: { openId?: string; role?: string | null; permissions?: unknown } | null) => {
    const stored: string[] = [];
    const app = express();
    app.post("/api/upload-doc", createDocUploadHandler({
      resolveAgent: async () => null,
      authenticateStaff: async () => identity,
      storagePut: async (key) => { stored.push(key); return { url: `https://files/${key}` }; },
    }));
    const server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    try {
      const port = (server.address() as { port: number }).port;
      const status = await new Promise<number>((resolve, reject) => {
        const r = http.request({ host: "127.0.0.1", port, path: "/api/upload-doc", method: "POST", headers: { "content-type": `multipart/form-data; boundary=${boundary}`, "content-length": String(body.length) } },
          res => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); });
        r.on("error", reject); r.end(body);
      });
      return { status, stored: stored.length };
    } finally { server.close(); }
  };

  it("removed, unassigned and revoked logins are refused and nothing is stored", async () => {
    expect(await upload({ openId: "v", role: "viewer", permissions: null })).toEqual({ status: 403, stored: 0 });
    expect(await upload({ openId: "u", role: "user", permissions: ["*"] })).toEqual({ status: 403, stored: 0 });
    expect(await upload({ openId: "h", role: "hr", permissions: null })).toEqual({ status: 403, stored: 0 });
    expect(await upload({ openId: "x" })).toEqual({ status: 403, stored: 0 });
    expect(await upload(null)).toEqual({ status: 401, stored: 0 });
  });

  it("assigned staff and the owner can still upload", async () => {
    expect(await upload({ openId: "h", role: "hr", permissions: ["*"] })).toEqual({ status: 200, stored: 1 });
    expect(await upload({ openId: "t", role: "team_lead", permissions: ["/operations"] })).toEqual({ status: 200, stored: 1 });
    expect(await upload({ openId: "o", role: "owner", permissions: null })).toEqual({ status: 200, stored: 1 });
  });
});

describe("A14 — a failed query's values never reach the logs", () => {
  const SECRET_ID = "29801011234567";
  const SECRET_IBAN = "EG380019000500000000263180002";
  const driverError = Object.assign(new Error(`Duplicate entry '${SECRET_ID}' for key 'workforce_agents.nationalId'`), { code: "ER_DUP_ENTRY", errno: 1062, sqlState: "23000", sqlMessage: `Duplicate entry '${SECRET_ID}'`, sql: `insert … '${SECRET_ID}'` });
  const queryError = Object.assign(new Error(`Failed query: insert into workforce_agents (nationalId, iban) values (?, ?)\nparams: ${SECRET_ID},${SECRET_IBAN}`), { name: "DrizzleQueryError", query: "insert …", params: [SECRET_ID, SECRET_IBAN], cause: driverError });

  it("a query error is reduced to its database error code", () => {
    const msg = safeErrorMessage(queryError);
    expect(msg).toBe("Database error ER_DUP_ENTRY (1062)");
    expect(safeErrorMessage(driverError)).toBe("Database error ER_DUP_ENTRY (1062)");
    expect(safeErrorMessage(new Error("wrapped", { cause: queryError }))).not.toContain(SECRET_ID);
  });

  it("ordinary errors keep a short first line", () => {
    expect(safeErrorMessage(new Error("Campaign not found\nat somewhere"))).toBe("Campaign not found");
    expect(safeErrorMessage("plain text")).toBe("plain text");
    expect(safeErrorMessage(undefined)).toBe("Unknown error");
  });

  it("console.error and console.warn are scrubbed for Error objects, error-like objects and raw strings", () => {
    const lines: string[] = [];
    const fake = { error: (...a: unknown[]) => { lines.push(a.map(String).join(" ")); }, warn: (...a: unknown[]) => { lines.push(a.map(String).join(" ")); } };
    installSafeConsole(fake as never);
    fake.error("[jobs] failed:", queryError);
    fake.warn("retry", driverError, { note: "kept" });
    fake.error(String(queryError.message));
    fake.error("normal message", 42);
    const all = lines.join("\n");
    expect(all).not.toContain(SECRET_ID);
    expect(all).not.toContain(SECRET_IBAN);
    expect(all).toContain("Database error ER_DUP_ENTRY (1062)");
    expect(all).toContain("normal message 42");
    expect(String(safeLogArg({ note: "kept" }))).toBe("[object Object]");
  });

  it("the API error hook and the audit writer use the safe message", () => {
    const index = readFileSync(join(__dirname, "_core/index.ts"), "utf8");
    expect(index).toContain("safeErrorMessage(error.cause ?? error)");
    expect(index).toContain("installSafeConsole();");
    expect(index).not.toContain("${error.message}`);");
    expect(readFileSync(join(__dirname, "audit.ts"), "utf8")).toContain("health.lastError = safeErrorMessage(err)");
  });
});
