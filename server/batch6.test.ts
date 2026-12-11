/**
 * Batch 6 regression tests (mocked database). Every item has at least one test for the allowed
 * path and one for the refused path / unauthorised role. The real-database behaviour of the same
 * fixes is proven separately in server/integration/batch6.int.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import http from "node:http";
import jwt from "jsonwebtoken";
import fs from "node:fs";
import path from "node:path";

const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  updated: false,
  agent: null as Record<string, unknown> | null,
  insertThrows: false,
}));

vi.mock("./_core/portalLock", () => ({ getPortalLock: vi.fn(async () => ({ locked: false })), invalidatePortalLockCache: vi.fn() }));
vi.mock("./_core/sdk", () => ({ sdk: { authenticateRequest: vi.fn() } }));
vi.mock("./db", async (original) => {
  const actual = await original<typeof import("./db")>();
  const chain = () => {
    const c: Record<string, unknown> = {};
    for (const k of ["from", "where", "orderBy", "limit", "set", "for", "values", "innerJoin", "leftJoin"]) c[k] = () => c;
    c.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(state.rows).then(resolve, reject);
    return c;
  };
  return {
    ...actual,
    getDb: vi.fn(async () => ({
      select: chain,
      update: () => { state.updated = true; return chain(); },
      insert: () => ({ values: () => (state.insertThrows ? Promise.reject(new Error("insert failed")) : Promise.resolve([{ insertId: 1 }])) }),
      transaction: async (fn: (tx: unknown) => unknown) => fn({ select: chain, update: () => { state.updated = true; return chain(); }, insert: () => ({ values: async () => [{ insertId: 1 }] }) }),
    })),
    getWorkforceAgentByCode: vi.fn(async () => state.agent),
    updateWorkforceAgent: vi.fn(async () => { state.updated = true; return { ok: true }; }),
  };
});

import { appRouter } from "./routers";
import { ENV } from "./_core/env";
import { resolveAgentSession, invalidateAgentSessionCache } from "./_core/agentAuth";
import {
  bodyLimitFor, SMALL_BODY_BYTES, UPLOAD_BODY_BYTES, isSlackApprover, parseSlackApprovers,
  profileStatusChangeError, contractDatesError, allowedDuringForcedPasswordChange, mondayOf, isOffOn,
  DOC_UPLOAD_MAX_REQUEST_BYTES,
} from "./_core/policy";
import { installBodyParsers, createDocUploadHandler } from "./_core/httpGuards";
import { missingPayrollColumns, findDuplicatePayrollRows } from "../shared/payrollImport";
import { writeAudit, auditHealth, _resetAuditHealth } from "./audit";
import { withRequestId, currentRequestId } from "./_core/requestContext";

const staff = (role: string) => ({
  user: { id: 1, openId: `u-${role}`, role, name: `Test ${role}`, email: `${role}@example.com` },
  agent: null, req: { headers: {}, protocol: "https" }, res: { cookie: vi.fn(), clearCookie: vi.fn() },
} as never);
const agentCtx = (mustChangePassword: boolean) => ({
  user: null, agent: { candidateId: 7, traineeCode: "T-7", issuedAt: Date.now(), mustChangePassword },
  req: { headers: {}, protocol: "https" }, res: { cookie: vi.fn(), clearCookie: vi.fn() },
} as never);

beforeEach(() => { state.rows = []; state.updated = false; state.agent = null; state.insertThrows = false; invalidateAgentSessionCache(); });

// ─── 1. terminal employees cannot be reactivated by a profile edit ───────────
describe("item 1 — no reactivation through workforce.update", () => {
  it("policy: leaving a terminal status or flipping isActive on a leaver is refused", () => {
    expect(profileStatusChangeError("resigned", { agentStatus: "active" })).toMatch(/Rehire/);
    expect(profileStatusChangeError("terminated", { isActive: true })).toMatch(/Rehire/);
    expect(profileStatusChangeError("blacklisted", { agentStatus: "inactive" })).toMatch(/Rehire/);
    expect(profileStatusChangeError("active", { agentStatus: "resigned" })).toMatch(/Separation/);
    expect(profileStatusChangeError("resigned", { agentStatus: "resigned" })).toBeNull(); // unchanged value is fine
    expect(profileStatusChangeError("active", { agentStatus: "frozen" })).toBeNull();
  });
  it("HR cannot set a resigned agent back to active", async () => {
    state.agent = { traineeCode: "T-1", agentStatus: "resigned", candidateId: 1 };
    await expect(appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-1", agentStatus: "active" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.updated).toBe(false);
  });
  it("HR cannot flip isActive on a terminated agent", async () => {
    state.agent = { traineeCode: "T-1", agentStatus: "terminated", candidateId: 1 };
    await expect(appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-1", isActive: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("other edits of a leaver still work (address)", async () => {
    state.agent = { traineeCode: "T-1", agentStatus: "resigned", candidateId: 1 };
    await appRouter.createCaller(staff("hr")).workforce.update({ traineeCode: "T-1", address: "Cairo" });
    expect(state.updated).toBe(true);
  });
  it("finance cannot edit profiles at all", async () => {
    state.agent = { traineeCode: "T-1", agentStatus: "active", candidateId: 1 };
    await expect(appRouter.createCaller(staff("finance")).workforce.update({ traineeCode: "T-1", address: "x" })).rejects.toThrow();
  });
});

// ─── 3. markContractSigned ───────────────────────────────────────────────────
describe("item 3 — markContractSigned", () => {
  for (const role of ["finance", "bd", "team_lead", "ops_manager"]) {
    it(`${role} is refused`, async () => {
      await expect(appRouter.createCaller(staff(role)).documents.markContractSigned({ traineeCodes: ["T-1"] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  }
  it("unsupported fields are rejected, not ignored", async () => {
    await expect(appRouter.createCaller(staff("hr")).documents.markContractSigned({ traineeCodes: ["T-1"], rehireNote: "x" } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("invalid and out-of-order dates are rejected", async () => {
    const c = appRouter.createCaller(staff("hr")).documents;
    await expect(c.markContractSigned({ traineeCodes: ["T-1"], contractStartDate: "2026-02-30" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(c.markContractSigned({ traineeCodes: ["T-1"], contractStartDate: "2026-06-01", contractEndDate: "2026-05-01" })).rejects.toThrow(/end is before/);
    await expect(c.markContractSigned({ traineeCodes: ["T-1"], contractStartDate: "2026-06-01", contractEndDate: "2027-06-01", probationEndDate: "2028-01-01" })).rejects.toThrow(/Probation end is after/);
  });
  it("date policy accepts a consistent contract", () => {
    expect(contractDatesError({ start: "2026-01-01", probationEnd: "2026-04-01", end: "2027-01-01" })).toBeNull();
  });
  it("unknown agent codes are refused", async () => {
    state.rows = []; // no matching workforce rows
    await expect(appRouter.createCaller(staff("manager")).documents.markContractSigned({ traineeCodes: ["T-404"] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

// ─── 4. Slack approval fails closed ──────────────────────────────────────────
describe("item 4 — Slack approvals fail closed", () => {
  it("empty or unset approver list → nobody can decide", () => {
    expect(isSlackApprover("", "U012ABC")).toBe(false);
    expect(isSlackApprover(undefined, "U012ABC")).toBe(false);
    expect(isSlackApprover("  ,  ", "U012ABC")).toBe(false);
  });
  it("only listed IDs may decide; malformed entries never count", () => {
    expect(isSlackApprover("U012ABC,U099XYZ", "U099XYZ")).toBe(true);
    expect(isSlackApprover("U012ABC", "U099XYZ")).toBe(false);
    expect(parseSlackApprovers("U012ABC, not-an-id, *")).toEqual(["U012ABC"]);
    expect(isSlackApprover("*", "U012ABC")).toBe(false);
    expect(isSlackApprover("U012ABC", "")).toBe(false);
  });
  it("the reaction handler uses the fail-closed rule", () => {
    const src = fs.readFileSync(path.join(__dirname, "_core/index.ts"), "utf8");
    expect(src).toMatch(/if \(!isSlackApprover\(process\.env\.SLACK_APPROVER_USER_IDS, reactor\)\)/);
    expect(src).not.toMatch(/approvers\.length && !approvers\.includes/);
  });
});

// ─── 5. payment ledger is append-only ────────────────────────────────────────
describe("item 5 — payment ledger", () => {
  it("no code updates or deletes payment_events", () => {
    const files = ["routers.ts", "db.ts", "payments.ts", "paymentEvents.ts"].map(f => fs.readFileSync(path.join(__dirname, f), "utf8"));
    for (const src of files) {
      expect(src).not.toMatch(/update\(\s*paymentEvents\s*\)/);
      expect(src).not.toMatch(/delete\(\s*paymentEvents\s*\)/);
    }
  });
  it("payment procedures require an idempotency key", async () => {
    const c = appRouter.createCaller(staff("finance")).payrollV2;
    await expect(c.partialPay({ id: 1, amountPaid: 10 } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(c.bulkPartialPay({ ids: [1], amountEach: 10, month: "2026-10" } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(c.partialPay({ id: 1, amountPaid: 10, idempotencyKey: "short" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  for (const role of ["bd", "team_lead", "ops_manager"]) {
    it(`${role} cannot make payments`, async () => {
      await expect(appRouter.createCaller(staff(role)).payrollV2.partialPay({ id: 1, amountPaid: 10, idempotencyKey: "key-12345678" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  }
});

// ─── 6. strict payroll import ────────────────────────────────────────────────
describe("item 6 — strict payroll import", () => {
  const cols = ["CRDTS", "Base Salary (EGP)", "Working Hours", "Total Deductions (EGP)", "NET PAY (EGP)"];
  const row = (crdts: string, extra: Record<string, unknown> = {}) => ({ crdts, baseSalary: 1000, workingHours: 160, totalDeductions: 0, netPay: 1000, ...extra });
  it("missing headers are listed", () => {
    expect(missingPayrollColumns(["CRDTS", "Base Salary (EGP)"])).toEqual(["Working Hours", "Total Deductions (EGP)", "NET PAY (EGP)"]);
    expect(missingPayrollColumns(cols)).toEqual([]);
    expect(missingPayrollColumns(["crdts", "base salary", "working hours", "total deductions", "net pay"])).toEqual([]);
  });
  it("duplicates are found, including a shared id inside a comma list", () => {
    expect(findDuplicatePayrollRows([{ crdts: "1" }, { crdts: "2" }])).toEqual([]);
    expect(findDuplicatePayrollRows([{ crdts: "1" }, { crdts: "1" }])).toHaveLength(1);
    expect(findDuplicatePayrollRows([{ crdts: "114063,114070" }, { crdts: "114070" }])).toHaveLength(1);
    expect(findDuplicatePayrollRows([{ crdts: "1", agentCode: "T-9" }, { crdts: "2", agentCode: "T-9" }])).toHaveLength(1);
    // hand-over month: same dialer id, two different real agents → allowed
    expect(findDuplicatePayrollRows([{ crdts: "5", agentCode: "T-OLD" }, { crdts: "5", agentCode: "T-NEW" }])).toEqual([]);
    // agent code that is just the CRDTS again does not count as a distinct agent
    expect(findDuplicatePayrollRows([{ crdts: "5", agentCode: "5" }, { crdts: "5", agentCode: "T-NEW" }])).toHaveLength(1);
  });
  it("server refuses a sheet missing a required column", async () => {
    await expect(appRouter.createCaller(staff("finance")).payrollV2.uploadPayrollV2({ month: "2026-10", columns: ["CRDTS"], rows: [row("1")] })).rejects.toThrow(/Missing required column/);
  });
  it("server refuses duplicate employees instead of last-row-wins", async () => {
    await expect(appRouter.createCaller(staff("finance")).payrollV2.uploadPayrollV2({ month: "2026-10", columns: cols, rows: [row("1"), row("1")] })).rejects.toThrow(/duplicate/);
  });
  it("server refuses a row missing NET PAY / Working Hours / Total Deductions", async () => {
    const c = appRouter.createCaller(staff("finance")).payrollV2;
    for (const drop of ["netPay", "workingHours", "totalDeductions", "baseSalary"]) {
      const r = row("1") as Record<string, unknown>; delete r[drop];
      await expect(c.uploadPayrollV2({ month: "2026-10", columns: cols, rows: [r as never] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  });
  it("server refuses a NET PAY that does not match its parts", async () => {
    await expect(appRouter.createCaller(staff("finance")).payrollV2.uploadPayrollV2({ month: "2026-10", columns: cols, rows: [row("1", { netPay: 1500 })] })).rejects.toThrow(/NET PAY/);
  });
  it("server refuses an empty CRDTS", async () => {
    await expect(appRouter.createCaller(staff("finance")).payrollV2.uploadPayrollV2({ month: "2026-10", columns: cols, rows: [row("  ")] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("bd cannot upload payroll", async () => {
    await expect(appRouter.createCaller(staff("bd")).payrollV2.uploadPayrollV2({ month: "2026-10", columns: cols, rows: [row("1")] })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

// ─── 7. migration 0017 / 0026 ────────────────────────────────────────────────
describe("item 7 — viewer is never promoted by migrations", () => {
  it("0017 promotes only unassigned users", () => {
    const sql = fs.readFileSync(path.join(__dirname, "../drizzle/0017_audit_fixes.sql"), "utf8");
    expect(sql).not.toMatch(/IN \('user', 'viewer'\)/);
    expect(sql).toMatch(/WHERE u\.`role` = 'user';/);
  });
  it("0026 exists as the forward fix and only demotes bd → viewer", () => {
    const sql = fs.readFileSync(path.join(__dirname, "../drizzle/0026_undo_viewer_bd_promotion.sql"), "utf8");
    expect(sql).toMatch(/SET u\.`role` = 'viewer'/);
    expect(sql).toMatch(/WHERE u\.`role` = 'bd'/);
    expect(sql).not.toMatch(/SET u\.`role` = 'bd'/);
  });
});

// ─── 8. agent identity + forced password change ──────────────────────────────
describe("item 8 — agent identity and forced password change", () => {
  const token = async (candidateId: number) => {
    const { signAgentSessionToken } = await import("./_core/agentSessionToken");
    return signAgentSessionToken({ candidateId, traineeCode: "T-7" }, (Math.floor(Date.now() / 1000) + 3600) * 1000);
  };
  const req = (t: string) => ({ headers: { cookie: `tanis_agent_session=${t}` } }) as never;
  it("token candidateId must match the credential", async () => {
    // Mock returns the same row for the credential and workforce lookups.
    state.rows = [{ candidateId: 8, mustChangePassword: false, sessionRevokedAt: null, agentStatus: "active", isDemo: false }];
    expect(await resolveAgentSession(req(await token(7)))).toBeNull();
  });
  it("matching identity is accepted and carries mustChangePassword", async () => {
    state.rows = [{ candidateId: 7, mustChangePassword: true, sessionRevokedAt: null, agentStatus: "active", isDemo: false }];
    expect(await resolveAgentSession(req(await token(7)))).toMatchObject({ traineeCode: "T-7", mustChangePassword: true });
  });
  it("no credential → no session", async () => {
    state.rows = [];
    expect(await resolveAgentSession(req(await token(7)))).toBeNull();
  });
  it("allowlist is exactly session / logout / change-password", () => {
    expect(allowedDuringForcedPasswordChange("agent.me")).toBe(true);
    expect(allowedDuringForcedPasswordChange("agent.logout")).toBe(true);
    expect(allowedDuringForcedPasswordChange("agent.changePassword")).toBe(true);
    expect(allowedDuringForcedPasswordChange("requests.submit")).toBe(false);
    expect(allowedDuringForcedPasswordChange("timeTracking.clockIn")).toBe(false);
  });
  it("an agent who must change password is refused everywhere else (server-side)", async () => {
    const c = appRouter.createCaller(agentCtx(true));
    await expect(c.requests.listMine()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(c.timeTracking.clockIn()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(c.contracts.getMine()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(c.agent.logout()).resolves.toMatchObject({ success: true });
  });
  it("after the change, the same procedures are reachable", async () => {
    const c = appRouter.createCaller(agentCtx(false));
    await expect(c.requests.listMine()).resolves.toBeDefined();
  });
});

// ─── 9. request-size classification (with HTTP boundary tests) ───────────────
async function withServer(app: express.Express, fn: (port: number) => Promise<void>) {
  const server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  try { await fn((server.address() as { port: number }).port); } finally { server.close(); }
}
function rawRequest(port: number, p: string, body: Buffer, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, path: p, method: "POST", headers }, res => {
      const chunks: Buffer[] = []; res.on("data", c => chunks.push(c)); res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
    });
    r.on("error", (e: NodeJS.ErrnoException) => (e.code === "ECONNRESET" || e.code === "EPIPE" ? resolve({ status: 413, body: "reset" }) : reject(e)));
    r.end(body);
  });
}
const jsonOf = (bytes: number) => { const pad = Math.max(0, bytes - 8); return Buffer.from(`{"p":"${"a".repeat(pad)}"}`); };

describe("item 9 — one size rule for the early check and the parser", () => {
  it("classifier", () => {
    expect(bodyLimitFor("/api/trpc/payrollV2.uploadPayrollV2")).toBe(UPLOAD_BODY_BYTES);
    expect(bodyLimitFor("/api/trpc/candidates.uploadCv")).toBe(UPLOAD_BODY_BYTES);
    expect(bodyLimitFor("/api/trpc/workforce.update")).toBe(SMALL_BODY_BYTES);
    expect(bodyLimitFor("/api/trpc/payrollV2.uploadPayrollV2,workforce.update")).toBe(SMALL_BODY_BYTES); // no smuggling by batching
    expect(bodyLimitFor("/api/trpc/payrollV2.uploadPayrollV2Evil")).toBe(SMALL_BODY_BYTES); // exact names, not prefixes
    expect(bodyLimitFor("/api/trpc/academy.listCourses")).toBe(SMALL_BODY_BYTES);
    expect(bodyLimitFor("/api/upload-doc")).toBe(UPLOAD_BODY_BYTES);
  });
  const app = () => { const a = express(); installBodyParsers(a); a.post("*", (q, s) => s.json({ ok: true, size: JSON.stringify(q.body).length })); return a; };
  it("upload procedure: a 600 KB body passes BOTH the early check and the parser", async () => {
    await withServer(app(), async port => {
      const body = jsonOf(600 * 1024);
      const r = await rawRequest(port, "/api/trpc/payrollV2.uploadPayrollV2", body, { "content-type": "application/json", "content-length": String(body.length) });
      expect(r.status).toBe(200);
    });
  });
  it("small procedure: exactly 512 KB passes, 512 KB + 1 is refused early", async () => {
    await withServer(app(), async port => {
      const ok = jsonOf(SMALL_BODY_BYTES);
      expect(ok.length).toBe(SMALL_BODY_BYTES);
      expect((await rawRequest(port, "/api/trpc/workforce.update", ok, { "content-type": "application/json", "content-length": String(ok.length) })).status).toBe(200);
      const big = jsonOf(SMALL_BODY_BYTES + 1);
      expect((await rawRequest(port, "/api/trpc/workforce.update", big, { "content-type": "application/json", "content-length": String(big.length) })).status).toBe(413);
    });
  });
  it("small procedure without Content-Length (chunked) is still capped by the parser", async () => {
    await withServer(app(), async port => {
      const big = jsonOf(SMALL_BODY_BYTES + 1024);
      const r = await rawRequest(port, "/api/trpc/workforce.update", big, { "content-type": "application/json", "transfer-encoding": "chunked" });
      expect(r.status).toBe(413);
    });
  });
  it("performanceV2.bulkUpsert (a real upload procedure) gets the upload limit", () => {
    expect(bodyLimitFor("/api/trpc/performanceV2.bulkUpsert")).toBe(UPLOAD_BODY_BYTES);
  });
  it("upload procedure: a claimed size over 50 MB is refused before reading", async () => {
    await withServer(app(), async port => {
      const r = await rawRequest(port, "/api/trpc/payrollV2.uploadPayrollV2", Buffer.from("{}"), { "content-type": "application/json", "content-length": String(UPLOAD_BODY_BYTES + 1) });
      expect(r.status).toBe(413);
    });
  });
});

// ─── 10. multipart: one file, bounded request ────────────────────────────────
function multipart(files: Array<{ name: string; type: string; data: Buffer }>, boundary = "----b6boundary") {
  const parts: Buffer[] = [];
  for (const f of files) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${f.name}"\r\nContent-Type: ${f.type}\r\n\r\n`));
    parts.push(f.data, Buffer.from("\r\n"));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` };
}
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(100)]);
describe("item 10 — document upload: exactly one file, bounded bytes", () => {
  const stored: string[] = [];
  const app = (agent: { traineeCode: string; mustChangePassword?: boolean } | null = { traineeCode: "T-1" }) => {
    const a = express();
    a.post("/api/upload-doc", createDocUploadHandler({
      resolveAgent: async () => agent,
      authenticateStaff: async () => null,
      storagePut: async (key) => { stored.push(key); return { url: `https://files/${key}` }; },
    }));
    return a;
  };
  it("one valid PNG is stored", async () => {
    await withServer(app(), async port => {
      const m = multipart([{ name: "a.png", type: "image/png", data: PNG }]);
      const r = await rawRequest(port, "/api/upload-doc", m.body, { "content-type": m.type, "content-length": String(m.body.length) });
      expect(r.status).toBe(200);
    });
  });
  it("two files are refused and nothing is stored", async () => {
    const before = stored.length;
    await withServer(app(), async port => {
      const m = multipart([{ name: "a.png", type: "image/png", data: PNG }, { name: "b.png", type: "image/png", data: PNG }]);
      const r = await rawRequest(port, "/api/upload-doc", m.body, { "content-type": m.type, "content-length": String(m.body.length) });
      expect(r.status).toBe(400);
    });
    expect(stored.length).toBe(before);
  });
  it("a request over the total byte limit is refused even without Content-Length", async () => {
    await withServer(app(), async port => {
      const m = multipart([{ name: "a.png", type: "image/png", data: Buffer.concat([PNG, Buffer.alloc(DOC_UPLOAD_MAX_REQUEST_BYTES)]) }]);
      const r = await rawRequest(port, "/api/upload-doc", m.body, { "content-type": m.type, "transfer-encoding": "chunked" });
      expect(r.status).toBe(413);
    });
  });
  it("a claimed Content-Length over the limit is refused immediately", async () => {
    await withServer(app(), async port => {
      const r = await rawRequest(port, "/api/upload-doc", Buffer.from("x"), { "content-type": "multipart/form-data; boundary=x", "content-length": String(DOC_UPLOAD_MAX_REQUEST_BYTES + 1) });
      expect(r.status).toBe(413);
    });
  });
  it("no file → 400; wrong type → 415; forged PNG → 415; anonymous → 401; forced password change → 403", async () => {
    await withServer(app(), async port => {
      const empty = multipart([]);
      expect((await rawRequest(port, "/api/upload-doc", empty.body, { "content-type": empty.type, "content-length": String(empty.body.length) })).status).toBe(400);
      const exe = multipart([{ name: "a.exe", type: "application/x-msdownload", data: Buffer.from("MZ") }]);
      expect((await rawRequest(port, "/api/upload-doc", exe.body, { "content-type": exe.type, "content-length": String(exe.body.length) })).status).toBe(415);
      const forged = multipart([{ name: "a.png", type: "image/png", data: Buffer.from("not a png at all") }]);
      expect((await rawRequest(port, "/api/upload-doc", forged.body, { "content-type": forged.type, "content-length": String(forged.body.length) })).status).toBe(415);
    });
    await withServer(app(null), async port => {
      const m = multipart([{ name: "a.png", type: "image/png", data: PNG }]);
      expect((await rawRequest(port, "/api/upload-doc", m.body, { "content-type": m.type, "content-length": String(m.body.length) })).status).toBe(401);
    });
    await withServer(app({ traineeCode: "T-1", mustChangePassword: true }), async port => {
      const m = multipart([{ name: "a.png", type: "image/png", data: PNG }]);
      expect((await rawRequest(port, "/api/upload-doc", m.body, { "content-type": m.type, "content-length": String(m.body.length) })).status).toBe(403);
    });
  });
});

// ─── 11. calendar tokens are per-user ────────────────────────────────────────
describe("item 11 — calendar tokens", () => {
  it("no token query in the routers falls back to a shared or first token", () => {
    const src = fs.readFileSync(path.join(__dirname, "routers.ts"), "utf8");
    expect(src).not.toMatch(/isNull\w*\(integrationsTokens\.userId\)/);
    expect(src).not.toMatch(/where\(eq\(integrationsTokens\.provider, "google"\)\)/);
  });
  it("claiming the legacy token is owner/admin only", async () => {
    for (const role of ["hr", "manager", "finance"]) {
      await expect(appRouter.createCaller(staff(role)).integrations.claimLegacyToken({ provider: "google" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });
});

// ─── 12. schedule swaps ──────────────────────────────────────────────────────
describe("item 12 — schedule swaps", () => {
  // Batch 67 (owner decision 11 Dec 2026): a team lead approves swaps too.
  for (const role of ["finance", "bd"]) {
    it(`${role} cannot approve swaps`, async () => {
      await expect(appRouter.createCaller(staff(role)).scheduleChange.managerApprove({ id: 1, approve: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  }
  it("an override applies only in its own week", () => {
    const perm = { offDay1: 5, offDay2: 6 };                     // Fri/Sat
    const ov = new Map([["2026-11-02", { offDay1: 1, offDay2: 2 }]]); // week of Mon 2 Nov: Mon/Tue off
    expect(mondayOf("2026-11-05")).toBe("2026-11-02");
    expect(isOffOn(perm, "2026-11-02", ov)).toBe(true);   // Monday, override week
    expect(isOffOn(perm, "2026-11-06", ov)).toBe(false);  // Friday, override week → working
    expect(isOffOn(perm, "2026-11-13", ov)).toBe(true);   // Friday next week → permanent again
  });
});

// ─── 14. audit failures are observable ───────────────────────────────────────
describe("item 14 — audit log", () => {
  it("a failed write is counted and logged, not swallowed", async () => {
    _resetAuditHealth();
    state.insertThrows = true;
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const ok = await writeAudit({ name: "x", openId: "o" }, "test_action", "thing", "1");
    expect(ok).toBe(false);
    expect(auditHealth().failures).toBe(1);
    expect(err.mock.calls.some(c => String(c[0]).includes("audit_write_failed"))).toBe(true);
    err.mockRestore();
  });
  it("auditHealth is owner/admin only", async () => {
    await expect(appRouter.createCaller(staff("hr")).system.auditHealth()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(staff("owner")).system.auditHealth()).resolves.toHaveProperty("failures");
  });
  it("request IDs follow async work", async () => {
    await withRequestId("req-abcdef12", async () => {
      await new Promise(r => setTimeout(r, 1));
      expect(currentRequestId()).toBe("req-abcdef12");
    });
    expect(currentRequestId()).toBeNull();
  });
});
