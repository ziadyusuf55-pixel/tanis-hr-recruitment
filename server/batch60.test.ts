/**
 * Batch 60 (owner decision 3 Dec 2026) — "Admin (office support)" becomes a Hub login that opens My Profile only,
 * in Arabic; plus what the audit of that change found: the frame's employee search and three HR lists were
 * reachable by a login that may open My Profile only.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appraisals, leaveBalances, leaveRequests, users, workforceAgents } from "../drizzle/schema";
import { ASSIGNABLE_ROLES, EMPLOYEE_LIST_PAGES, ROLE_LABELS, ROLE_PATHS, ROLE_SUMMARY, canAccessPath, canSearchEmployees, firstAllowedPath, hasAnyAccess, isFullAccess } from "../client/src/lib/roleTabs";
import { EMPLOYEE_LIST_PAGES as SERVER_LIST_PAGES, SELF_SERVICE_PROCEDURES, moduleAccessAllowed } from "./_core/modulePermissions";
import { canSeeMoney, isStaff } from "./_core/trpc";
import { PROCEDURE_PAGES } from "../shared/procedurePages.generated";
import { AR, translate, translateServerMessage } from "../client/src/lib/i18n";

const driver = vi.hoisted(() => ({ database: undefined as unknown, end: vi.fn(async () => {}) }));
const audit = vi.hoisted(() => ({ writeAudit: vi.fn(async (..._a: unknown[]) => true) }));
vi.mock("mysql2/promise", () => ({ createPool: vi.fn(() => ({ end: driver.end })) }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: vi.fn(() => driver.database) }));
vi.mock("./audit", () => audit);

type Row = Record<string, unknown>;
const tables = new Map<unknown, Row[]>();
const writes: Array<{ op: string; table: unknown; values?: Row }> = [];

// ── a WHERE evaluator for the conditions the Hub actually builds ──────────────────────────────────────────────────
type Chunk = { queryChunks?: Chunk[]; value?: unknown; name?: string; table?: unknown; encoder?: unknown };
const isText = (c: Chunk) => Array.isArray(c?.value) && !c.queryChunks && c.encoder === undefined && c.name === undefined;
const textOf = (c: Chunk) => (c.value as string[]).join("");
const isColumn = (c: Chunk) => typeof c?.name === "string" && c.table !== undefined;
const isParam = (c: Chunk) => c !== null && typeof c === "object" && "encoder" in c;
/** true / false when the condition is understood for this row; null when it is not (then it does not filter). */
function matches(cond: Chunk | undefined, row: Row, table: unknown): boolean | null {
  if (!cond?.queryChunks) return null;
  const chunks = cond.queryChunks.filter(c => !(isText(c) && textOf(c) === ""));
  if (chunks.length === 1 && chunks[0]!.queryChunks) return matches(chunks[0], row, table);
  if (chunks.length === 3 && isText(chunks[0]!) && textOf(chunks[0]!) === "(" && isText(chunks[2]!) && textOf(chunks[2]!) === ")") return matches(chunks[1], row, table);
  const joiners = chunks.filter(c => isText(c)).map(c => textOf(c).trim().toLowerCase());
  if (joiners.length && joiners.every(j => j === "and" || j === "or") && chunks.some(c => c.queryChunks)) {
    const parts = chunks.filter(c => !isText(c)).map(c => matches(c, row, table));
    if (joiners[0] === "and") return parts.some(p => p === false) ? false : parts.every(p => p === true) ? true : null;
    return parts.some(p => p === true) ? true : parts.every(p => p === false) ? false : null;
  }
  if (chunks.length === 2 && isColumn(chunks[0]!) && isText(chunks[1]!) && chunks[0]!.table === table && chunks[0]!.name! in row) {
    const op = textOf(chunks[1]!).trim().toLowerCase();
    if (op === "is not null") return row[chunks[0]!.name!] != null;
    if (op === "is null") return row[chunks[0]!.name!] == null;
  }
  if (chunks.length === 3 && isColumn(chunks[0]!) && isText(chunks[1]!)) {
    const column = chunks[0]!;
    if (column.table !== table || !(column.name! in row)) return null; // a joined table's column: not ours to judge
    const op = textOf(chunks[1]!).trim().toLowerCase();
    const right = chunks[2]!;
    if (op === "=" && isParam(right)) return row[column.name!] === right.value;
    if (op === "in" && Array.isArray(right)) return (right as Chunk[]).some(p => row[column.name!] === (isParam(p) ? p.value : p));
  }
  return null;
}

function chainFor(op: string, initialTable?: unknown) {
  let table = initialTable;
  let payload: Row | undefined;
  let where: Chunk | undefined;
  let max = Infinity;
  const chain: Record<string, unknown> = {};
  for (const m of ["orderBy", "for", "innerJoin", "leftJoin", "groupBy", "$returningId"]) chain[m] = () => chain;
  chain.where = (w: Chunk) => { where = w; return chain; };
  chain.limit = (n: number) => { max = n; return chain; };
  chain.from = (t: unknown) => { table = t; return chain; };
  chain.set = (v: Row) => { payload = v; return chain; };
  chain.values = (v: Row) => { payload = v; return chain; };
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
    if (op === "select") return Promise.resolve((tables.get(table) ?? []).filter(r => matches(where, r, table) !== false).slice(0, max)).then(ok, bad);
    writes.push({ op, table, values: payload });
    return Promise.resolve([{ affectedRows: 1, insertId: 77, id: 77 }]).then(ok, bad);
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
const staff = (role: string, openId = "self") => ({ user: { id: 1, openId, role, name: `The ${role}`, email: `${role}@x.test`, permissions: ["*"] }, agent: null, req: { headers: {} }, res } as never);
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const written = (table: unknown, op?: string) => writes.filter(w => w.table === table && (!op || w.op === op));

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
/** An office-support login exactly as Settings creates it: the role, and the one page it opens. */
const office = { user: { id: 9, openId: "office-1", role: "office_admin", name: "Am Sayed", email: "sayed@x.test", permissions: ["/my-profile"] }, agent: null, req: { headers: {} }, res } as never;
const itLogin = { user: { id: 8, openId: "it-1", role: "it", name: "IT", email: "it@x.test", permissions: ["/my-profile", "/management-aux"] }, agent: null, req: { headers: {} }, res } as never;

describe("the Admin (office support) role", () => {
  it("opens My Profile and nothing else", () => {
    expect(ROLE_PATHS.office_admin).toEqual(["/my-profile"]);
    expect(firstAllowedPath("office_admin")).toBe("/my-profile");
    expect(hasAnyAccess("office_admin")).toBe(true);
    expect(isFullAccess("office_admin")).toBe(false);
    for (const page of ["/", "/operations", "/payroll", "/appraisals", "/agent-profiles", "/leave-management", "/settings", "/warnings", "/client-feedback", "/management-aux"]) {
      expect(canAccessPath("office_admin", page), page).toBe(false);
      expect(canAccessPath("office_admin", page, ["/my-profile"]), page).toBe(false);
    }
    expect(canAccessPath("office_admin", "/my-profile", ["/my-profile"])).toBe(true);
  });

  it("is a staff login with no money rights, and is not the powerful System admin", () => {
    expect(isStaff("office_admin")).toBe(true);
    expect(canSeeMoney("office_admin")).toBe(false);
    expect(ROLE_LABELS.office_admin).toBe("Admin (office support)");
    expect(ROLE_LABELS.admin).toBe("System admin");
    expect(ASSIGNABLE_ROLES).toContain("office_admin");
    expect(ROLE_SUMMARY.office_admin).toMatch(/My Profile only/);
  });

  it("can be assigned in Settings, and the database list accepts it", () => {
    const sql = read("../drizzle/0047_office_admin_role.sql");
    expect(sql).toContain("'viewer','it','office_admin') NOT NULL DEFAULT 'user'");
    // every role that existed before is still in the list — the statement only adds one
    for (const role of ["user", "admin", "owner", "manager", "hr", "ops_manager", "team_lead", "finance", "bd", "viewer", "it"]) expect(sql).toContain(`'${role}'`);
    const settings = read("../client/src/pages/Settings.tsx");
    expect(settings).toContain('"finance", "bd", "it", "office_admin"] as const).map((role)');
    expect(settings).toContain('it: "it", office_admin: "office_admin" }');
  });

  it("the owner gives the role and the person gets the My Profile page", async () => {
    tables.set(users, [{ openId: "office-1", role: "user", email: "sayed@x.test", permissions: null }]);
    await appRouter.createCaller(staff("owner")).auth.setUserRole({ openId: "office-1", role: "office_admin" });
    const sets = written(users, "update").map(w => w.values);
    expect(sets).toContainEqual({ role: "office_admin" });
    expect(sets).toContainEqual({ permissions: ["/my-profile"] });
  });

  it("signing in never hands out the role by itself — the owner assigns it (unchanged from Batch 38)", () => {
    expect(read("./db.ts")).toContain('if (role === "office_admin") return;');
  });
});

describe("what that login can and cannot do on the server", () => {
  beforeEach(() => {
    tables.set(workforceAgents, [
      { id: 50, traineeCode: "MGMT-50", fullName: "Am Sayed", openId: "office-1", employeeType: "office_admin", agentStatus: "active", isDemo: false },
      { id: 51, traineeCode: "T-51", fullName: "Someone Else", openId: null, employeeType: "agent", agentStatus: "active", isDemo: false, crdts: "114001" },
    ]);
    tables.set(appraisals, [
      { id: 1, workforceAgentId: 50, title: "Mine, released", body: "good", releasedAt: 5, createdAt: 1 },
      { id: 2, workforceAgentId: 50, title: "Mine, held", body: "HELD_DRAFT", releasedAt: null, createdAt: 2 },
      { id: 3, workforceAgentId: 51, title: "Not mine", body: "OTHER_PERSON", releasedAt: 5, createdAt: 3 },
    ]);
    tables.set(leaveBalances, [{ id: 1, traineeCode: "MGMT-50", year: new Date().getFullYear(), casualTotal: 6, casualUsed: 1, annualTotal: 21, annualUsed: 0 }, { id: 2, traineeCode: "T-51", year: new Date().getFullYear(), casualTotal: 6, casualUsed: 0, annualTotal: 99, annualUsed: 0 }]);
    tables.set(leaveRequests, [{ id: 1, traineeCode: "MGMT-50" }, { id: 2, traineeCode: "T-51" }]);
  });

  it("their own appraisals (released only), leave and leave request — on their own record", async () => {
    const me = appRouter.createCaller(office);
    const mine = await me.appraisals.mine();
    expect(mine.map(a => a.title)).toEqual(["Mine, released"]);
    expect(JSON.stringify(mine)).not.toMatch(/HELD_DRAFT|OTHER_PERSON/);
    const leave = await me.hr.getMyLeaves();
    expect(leave.balance).toMatchObject({ traineeCode: "MGMT-50", annualTotal: 21 });
    expect(leave.requests.map(r => r.id)).toEqual([1]);
    await me.hr.requestMyLeave({ startDate: "2026-12-20", endDate: "2026-12-21" });
    expect(written(leaveRequests, "insert")[0]!.values).toMatchObject({ traineeCode: "MGMT-50", workforceAgentId: 50, status: "pending" });
  });

  it.each([
    ["everyone's leave balances", (c: ReturnType<typeof appRouter.createCaller>) => c.hr.listBalances()],
    ["everyone's leave requests", (c: ReturnType<typeof appRouter.createCaller>) => c.hr.listLeaveRequests()],
    ["an exit record", (c: ReturnType<typeof appRouter.createCaller>) => c.hr.getExit({ agentCode: "T-51" } as never)],
    ["the employee search", (c: ReturnType<typeof appRouter.createCaller>) => c.workforce.globalSearch({ q: "Some" })],
    ["all appraisals", (c: ReturnType<typeof appRouter.createCaller>) => c.appraisals.listAll()],
    ["the employee list", (c: ReturnType<typeof appRouter.createCaller>) => c.workforce.list({})],
    ["the headcount", (c: ReturnType<typeof appRouter.createCaller>) => c.dashboard.headcount()],
    ["payroll", (c: ReturnType<typeof appRouter.createCaller>) => c.payrollV2.getStatusPage({ month: "2026-12" })],
    ["issuing a warning", (c: ReturnType<typeof appRouter.createCaller>) => c.warnings.issue({ traineeCode: "T-51", warningType: "verbal", reason: "should not be possible" })],
    ["deciding leave", (c: ReturnType<typeof appRouter.createCaller>) => c.leave.decide({ id: 2, status: "approved", leaveType: "unpaid" })],
  ])("refused: %s — for the office login AND for the IT login", async (_label, call) => {
    await expect(call(appRouter.createCaller(office))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(call(appRouter.createCaller(itLogin))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes).toHaveLength(0);
  });

  it("the audit fix: My Profile no longer unlocks other calls of the same group", () => {
    for (const p of ["employees.myProfile", "employees.updateMyProfile", "hr.getMyLeaves", "hr.requestMyLeave", "appraisals.mine", "employees.myHistory", "payrollV2.getMyStaffMonths", "payrollV2.getMyStaffRecord"]) {
      expect(SELF_SERVICE_PROCEDURES.has(p), p).toBe(true);
      expect(PROCEDURE_PAGES[p]).toEqual(["/my-profile"]);
      expect(moduleAccessAllowed({ role: "office_admin", permissions: ["/my-profile"] }, p), p).toBe(true);
    }
    for (const p of ["hr.listBalances", "hr.listLeaveRequests", "hr.getExit", "hr.setBalance", "workforce.globalSearch", "employees.list"]) {
      expect(moduleAccessAllowed({ role: "office_admin", permissions: ["/my-profile"] }, p), p).toBe(false);
    }
    // people who really work with those lists keep them
    expect(moduleAccessAllowed({ role: "hr", permissions: ["/leave-management"] }, "hr.listBalances")).toBe(true);
    expect(moduleAccessAllowed({ role: "team_lead", permissions: ["/operations"] }, "workforce.globalSearch")).toBe(true);
    expect(moduleAccessAllowed({ role: "finance", permissions: ["/payroll"] }, "workforce.globalSearch")).toBe(true);
  });

  it("the search box is shown only to people who can open a page that lists employees — same list on both sides", () => {
    expect([...EMPLOYEE_LIST_PAGES]).toEqual([...SERVER_LIST_PAGES]);
    expect(canSearchEmployees("office_admin", ["/my-profile"])).toBe(false);
    expect(canSearchEmployees("it", ["/my-profile", "/management-aux"])).toBe(false);
    expect(canSearchEmployees("hr", ["/leave-management"])).toBe(true);
    expect(canSearchEmployees("owner", null)).toBe(true);
    expect(read("../client/src/components/DashboardLayout.tsx")).toContain("{canSearchEmployees(userRole, userPerms) ? <GlobalSearch /> : <span />}");
  });
});

describe("My Profile in Arabic", () => {
  const page = read("../client/src/pages/MyProfile.tsx");
  const asked = Array.from(page.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)+)"/g), m => m[1]!.replace(/\\"/g, '"'));

  it("every label on the page has an Arabic version", () => {
    expect(asked.length).toBeGreaterThan(55);
    expect(Array.from(new Set(asked)).filter(k => !AR[k])).toEqual([]);
    for (const k of asked) expect(AR[k], k).toMatch(/[؀-ۿ]/);
    // the pairs chosen with a condition, and the values that come from the data
    for (const k of ["Paid", "Part paid", "Not paid yet", "Deduction", "Bonus", "pending", "approved", "rejected", "cancelled", "Verbal warning", "Written warning", "Final warning", "Investigation", "Warning",
      "Everything recorded on your employee record since you joined. Read-only.", "Everything recorded on your employee record since you joined, including your time as an agent. Read-only.",
      "Admin (office support)", "Manager", "Team Lead", "Finance", "IT"]) expect(AR[k], k).toMatch(/[؀-ۿ]/);
  });

  it("no English sentence is left written straight into the page", () => {
    const withoutComments = page.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const bare = Array.from(withoutComments.matchAll(/>\s*([A-Z][A-Za-z ,.'’—-]{3,})\s*</g), m => m[1]!.trim());
    expect(bare).toEqual([]);
    expect(withoutComments).not.toMatch(/placeholder="[A-Za-z]/);
    expect(withoutComments).not.toMatch(/toast\.(success|error)\("[A-Za-z]/);
  });

  it("reads right to left, with numbers, dates and email kept left to right", () => {
    expect(page).toContain('<div dir={dir} lang={lang} className="p-4 sm:p-6 space-y-4 max-w-3xl" data-testid="my-profile">');
    expect(page).toContain('<p className="text-xs text-muted-foreground" dir="ltr">{displayEmail}</p>');
    expect(page).toContain("toLocaleDateString(locale,");
    expect(page).not.toMatch(/\bml-auto\b|\bmr-1\.5\b/); // side-specific spacing would be on the wrong side in Arabic
  });

  it("translation helpers", () => {
    expect(translate("ar", "My Appraisals")).toBe("تقييماتي");
    expect(translate("en", "My Appraisals")).toBe("My Appraisals");
    expect(translateServerMessage("en", "End date is before start date")).toBe("End date is before start date");
    expect(translateServerMessage("ar", "End date is before start date")).toBe("تاريخ النهاية قبل تاريخ البداية.");
    expect(translateServerMessage("ar", "A pending or approved leave request already covers one of those dates for this agent")).toMatch(/طلب إجازة/);
    expect(translateServerMessage("ar", "Your login is linked to 2 employee records (T-7, T-8), so the Hub cannot tell which leave balance is yours.")).toMatch(/2 .*\(T-7, T-8\)/);
    // an unknown message is never hidden: it is shown after an Arabic lead-in
    expect(translateServerMessage("ar", "Something new")).toBe("تعذّر تنفيذ الطلب: Something new");
    expect(translateServerMessage("ar", "")).toBe("");
  });

  it("the messages the server really sends to this page are the ones translated", () => {
    const db = read("./db.ts");
    for (const m of ["Leave requests are capped at 60 days", "Invalid leave dates", "End date is before start date", "A pending or approved leave request already covers one of those dates"]) {
      expect(db).toContain(m);
      expect(translateServerMessage("ar", m)).not.toContain(m);
    }
  });

  it("the Hub opens in Arabic for office support staff, without forcing anyone who chose a language", () => {
    const lib = read("../client/src/lib/i18n.ts");
    expect(lib).toContain('if (role === "office_admin" && !hasChoice() && current !== "ar") {');
    const layout = read("../client/src/components/DashboardLayout.tsx");
    expect(layout).toContain("useEffect(() => { applyDefaultLanguage(userRole); }, [userRole]);");
    expect(layout).toContain('data-testid="language-switch"');
  });
});

describe("found while reading My Profile, and fixed", () => {
  const page = read("../client/src/pages/MyProfile.tsx");
  it("the emergency-contact boxes appear once, not twice", () => {
    for (const k of ["emergencyContactName", "emergencyContactPhone", "emergencyContactRelation"]) expect(page.split(`k: "${k}"`).length - 1, k).toBe(1);
  });
  it("typing in a box keeps the cursor in it (the box is no longer rebuilt on every keystroke)", () => {
    expect(page).not.toMatch(/<F label=/);
    expect(page).toContain('{F({ label: t("Phone"), k: "phone" })}');
  });
  it("an end date before the start date is said on the screen and cannot be sent", () => {
    expect(page).toContain("const datesBackwards = !!form.startDate && !!form.endDate && form.endDate < form.startDate;");
    expect(page).toContain("disabled={!form.startDate || !form.endDate || datesBackwards || submitMutation.isPending}");
  });
});
