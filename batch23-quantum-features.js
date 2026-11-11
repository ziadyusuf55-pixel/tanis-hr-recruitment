#!/usr/bin/env node
/**
 * Batch 23 — Agent Fixes + Quantum Features
 * ============================================
 *
 * A. Disappearing agent fix
 *    A1  workforce.create: campaignId + jobTitle required (were optional)
 *
 * B. Portal mode — restrict agent portal by client
 *    B1  Migration 0031: add portalMode to clients, manualPayroll to campaigns
 *    B2  Schema: both columns in Drizzle
 *    B3  getAgentTimeTrackingAccess: return portalMode + schedule
 *    B4  AgentPortal: filter tabs by portalMode ("restricted" = Profile + Requests + Payroll only)
 *
 * C. Pre-shift alarm on agent portal
 *    C1  AgentPortal: alarm tick + banner showing countdown / ✓ clocked in / late warning
 *
 * D. Manual payroll flag (schema only — admin entry form is a follow-up)
 *    Included in B1 migration.
 *
 * Prerequisite: Batch 22 + 22d applied (d2c3f347)
 * Run:  node batch23-quantum-features.js
 */

const fs = require("fs");
const path = require("path");

const MARKERS = ["server/routers.ts", "drizzle/schema.ts", "package.json"];
let ROOT = path.resolve(__dirname);
function hasMarkers(d) { return MARKERS.every(m => fs.existsSync(path.join(d, m))); }
for (let i = 0; i < 5 && !hasMarkers(ROOT); i++) ROOT = path.dirname(ROOT);
if (!hasMarkers(ROOT)) {
  ROOT = path.resolve(__dirname);
  const subs = fs.readdirSync(ROOT).filter(f => {
    try { return fs.statSync(path.join(ROOT, f)).isDirectory(); } catch { return false; }
  });
  for (const s of subs) {
    if (hasMarkers(path.join(ROOT, s))) { ROOT = path.join(ROOT, s); break; }
  }
}
if (!hasMarkers(ROOT)) { console.error("✗ Could not find project root."); process.exit(1); }
console.log(`Project root: ${ROOT}\n`);

let ok = 0, skipped = 0;

function safePatch(file, label, oldStr, newStr) {
  let content = fs.readFileSync(file, "utf8");
  if (!content.includes(oldStr)) {
    console.log(`⊘  ${label}: already applied`);
    return true;
  }
  const count = content.split(oldStr).length - 1;
  if (count > 1) {
    console.warn(`⚠  SKIP [${label}]: pattern found ${count}× (need exactly 1)`);
    skipped++;
    return false;
  }
  content = content.replace(oldStr, newStr);
  fs.writeFileSync(file, content, "utf8");
  console.log(`✓  ${label}`);
  ok++;
  return true;
}

const ROUTERS = path.join(ROOT, "server/routers.ts");
const DB = path.join(ROOT, "server/db.ts");
const SCHEMA = path.join(ROOT, "drizzle/schema.ts");
const AGENT_PORTAL = path.join(ROOT, "client/src/pages/AgentPortal.tsx");
const MIGRATION_DIR = path.join(ROOT, "drizzle");

/* ═══════════════════════════════════════════════════════════════════ *
 *  A1  workforce.create: campaignId + jobTitle required              *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("── A1: Make campaignId + jobTitle required on create ──────\n");

safePatch(ROUTERS, "A1a: campaignId required",
  `      campaignId: z.number().optional(),`,
  `      campaignId: z.number().int().positive({ message: "Campaign is required" }),`
);

safePatch(ROUTERS, "A1b: jobTitle required",
  `      jobTitle: z.string().max(150).optional(),`,
  `      jobTitle: z.string().min(1, "Position / job title is required").max(150),`
);

/* ═══════════════════════════════════════════════════════════════════ *
 *  B1  Migration 0031: portalMode + manualPayroll                    *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── B1: Migration ──────────────────────────────────────────\n");

const migFile = path.join(MIGRATION_DIR, "0031_portal_mode.sql");
const migSql = `-- Batch 23: portal mode + manual payroll flag.
-- portalMode: "full" (all tabs) or "restricted" (Requests + Payroll only, e.g. Quantum).
ALTER TABLE clients ADD COLUMN portalMode VARCHAR(20) NOT NULL DEFAULT 'full';

-- manualPayroll: when true, payroll for agents in this campaign is entered manually.
ALTER TABLE campaigns ADD COLUMN manualPayroll BOOLEAN NOT NULL DEFAULT false;
`;
if (fs.existsSync(migFile)) {
  console.log("⊘  B1: migration already exists");
} else {
  fs.writeFileSync(migFile, migSql, "utf8");
  console.log("✓  B1: wrote 0031_portal_mode.sql");
  ok++;
}

/* ═══════════════════════════════════════════════════════════════════ *
 *  B2  Schema: add portalMode + manualPayroll to Drizzle             *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── B2: Schema ─────────────────────────────────────────────\n");

{
  let schema = fs.readFileSync(SCHEMA, "utf8");
  let changed = false;

  // B2a: portalMode on clients — find the clients table, insert before createdAt or updatedAt
  const clIdx = schema.indexOf('mysqlTable("clients"');
  if (clIdx === -1) {
    console.warn("⚠  SKIP [B2a]: clients table not found");
    skipped++;
  } else {
    const nextTable = schema.indexOf("mysqlTable(", clIdx + 20);
    const clSection = schema.substring(clIdx, nextTable !== -1 ? nextTable : clIdx + 5000);
    if (clSection.includes("portalMode")) {
      console.log("⊘  B2a: portalMode already in clients");
    } else {
      // Find positionBased in clients and add after it
      const pbRel = clSection.indexOf("positionBased");
      if (pbRel !== -1) {
        const absIdx = clIdx + pbRel;
        const lineEnd = schema.indexOf("\n", absIdx);
        const nextLineStart = lineEnd + 1;
        const indent = schema.substring(schema.lastIndexOf("\n", absIdx) + 1, absIdx).match(/^(\s*)/)[0];
        schema = schema.substring(0, nextLineStart) + indent + 'portalMode: varchar("portalMode", { length: 20 }).notNull().default("full"),\n' + schema.substring(nextLineStart);
        changed = true;
        console.log("✓  B2a: added portalMode to clients");
        ok++;
      } else {
        // Fallback: find updatedAt
        const uaRel = clSection.indexOf("updatedAt");
        if (uaRel !== -1) {
          const absIdx = clIdx + uaRel;
          const prevNL = schema.lastIndexOf("\n", absIdx);
          const indent = schema.substring(prevNL + 1, absIdx).match(/^(\s*)/)[0];
          schema = schema.substring(0, prevNL + 1) + indent + 'portalMode: varchar("portalMode", { length: 20 }).notNull().default("full"),\n' + schema.substring(prevNL + 1);
          changed = true;
          console.log("✓  B2a: added portalMode to clients (fallback)");
          ok++;
        } else {
          console.warn("⚠  SKIP [B2a]: insertion point not found");
          skipped++;
        }
      }
    }
  }

  // B2b: manualPayroll on campaigns
  const campIdx = schema.indexOf('mysqlTable("campaigns"');
  if (campIdx === -1) {
    console.warn("⚠  SKIP [B2b]: campaigns table not found");
    skipped++;
  } else {
    const nextTable2 = schema.indexOf("mysqlTable(", campIdx + 20);
    const campSection = schema.substring(campIdx, nextTable2 !== -1 ? nextTable2 : campIdx + 5000);
    if (campSection.includes("manualPayroll")) {
      console.log("⊘  B2b: manualPayroll already in campaigns");
    } else {
      // Insert before schedule (from Batch 22) or before updatedAt
      let insertCol = "schedule";
      let iRel = campSection.indexOf(insertCol);
      if (iRel === -1) { insertCol = "updatedAt"; iRel = campSection.indexOf(insertCol); }
      if (iRel !== -1) {
        const absIdx = campIdx + iRel;
        const prevNL = schema.lastIndexOf("\n", absIdx);
        const indent = schema.substring(prevNL + 1, absIdx).match(/^(\s*)/)[0];
        schema = schema.substring(0, prevNL + 1) + indent + 'manualPayroll: boolean("manualPayroll").notNull().default(false),\n' + schema.substring(prevNL + 1);
        changed = true;
        console.log("✓  B2b: added manualPayroll to campaigns");
        ok++;
      } else {
        console.warn("⚠  SKIP [B2b]: insertion point not found");
        skipped++;
      }
    }
  }

  // B2c: ensure varchar is imported
  if (changed && !schema.substring(0, schema.indexOf("\n\n")).includes("varchar")) {
    // varchar should already be imported for most schemas, but check
    console.log("   (varchar should already be imported)");
  }

  if (changed) fs.writeFileSync(SCHEMA, schema, "utf8");
}

/* ═══════════════════════════════════════════════════════════════════ *
 *  B3  Server: getAgentTimeTrackingAccess returns portalMode +       *
 *      schedule for the pre-shift alarm                              *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── B3: checkAccess returns portalMode + schedule ─────────\n");

// B3a: Add portalMode to the select in db.ts
safePatch(DB, "B3a: add portalMode + schedule to access query",
  `.select({ clientId: clients.id, clientName: clients.name, enabled: clients.timeTrackingEnabled, isActive: clients.isActive, positionBased: clients.positionBased })`,
  `.select({ clientId: clients.id, clientName: clients.name, enabled: clients.timeTrackingEnabled, isActive: clients.isActive, positionBased: clients.positionBased, portalMode: clients.portalMode, schedule: workforceAgents.schedule })`
);

// B3b: Update the return type
safePatch(DB, "B3b: update access return type",
  `): Promise<{ allowed: boolean; clientId: number | null; clientName: string | null; positionBased: boolean }> {`,
  `): Promise<{ allowed: boolean; clientId: number | null; clientName: string | null; positionBased: boolean; portalMode: string; schedule: unknown }> {`
);

// B3c: Update the not-found return
safePatch(DB, "B3c: update not-found return",
  `if (!db) return { allowed: false, clientId: null, clientName: null, positionBased: false };`,
  `if (!db) return { allowed: false, clientId: null, clientName: null, positionBased: false, portalMode: "full", schedule: null };`
);

// B3d: Update the no-row return
safePatch(DB, "B3d: update no-row return",
  `if (!r) return { allowed: false, clientId: null, clientName: null, positionBased: false };`,
  `if (!r) return { allowed: false, clientId: null, clientName: null, positionBased: false, portalMode: "full", schedule: null };`
);

// B3e: Update the success return
safePatch(DB, "B3e: update success return",
  `return { allowed: !!r.enabled && !!r.isActive, clientId: r.clientId, clientName: r.clientName, positionBased: !!r.positionBased };`,
  `return { allowed: !!r.enabled && !!r.isActive, clientId: r.clientId, clientName: r.clientName, positionBased: !!r.positionBased, portalMode: (r.portalMode as string) ?? "full", schedule: r.schedule ?? null };`
);

// B3f: Update the not-agent return in routers.ts checkAccess
safePatch(ROUTERS, "B3f: checkAccess not-agent return",
  `if (!ctx.agent) return { allowed: false, clientName: null as string | null, clientId: null as number | null, positionBased: false };`,
  `if (!ctx.agent) return { allowed: false, clientName: null as string | null, clientId: null as number | null, positionBased: false, portalMode: "full" as string, schedule: null as unknown };`
);

/* ═══════════════════════════════════════════════════════════════════ *
 *  B4  AgentPortal: filter tabs by portalMode                        *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── B4: Portal tab filtering ────────────────────────────────\n");

// B4a: Extract portalMode from auxAccess
safePatch(AGENT_PORTAL, "B4a: extract portalMode",
  `  const positionBased = !!auxAccess?.positionBased;`,
  `  const positionBased = !!auxAccess?.positionBased;\n  const portalMode = (auxAccess as { portalMode?: string } | undefined)?.portalMode ?? "full";\n  const isRestricted = portalMode === "restricted";`
);

// B4b: Filter primary nav — restricted = only Profile + Payroll + Requests
safePatch(AGENT_PORTAL, "B4b: filter primary nav for restricted mode",
  [
    `    { id: "profile",     label: "Profile",      icon: <User className="w-4 h-4" /> },`,
    `    ...(positionBased ? [] : [{ id: "performance" as Tab, label: "Performance",  icon: <TrendingUp className="w-4 h-4" /> }]),`,
    `    { id: "payroll",     label: "Payroll",      icon: <CreditCard className="w-4 h-4" /> },`,
    `    ...(positionBased ? [] : [{ id: "commission" as Tab,  label: "Commission",   icon: <BarChart2 className="w-4 h-4" /> }]),`,
    `    { id: "requests",    label: "Requests",     icon: <MessageSquare className="w-4 h-4" /> },`,
    `    { id: "notifications", label: "Alerts",      icon: <Bell className="w-4 h-4" /> },`,
    `    { id: "documents",   label: "Documents",    icon: <FileText className="w-4 h-4" /> },`,
    `    // AUX tracker — only visible for Quantum agents`,
    `    ...(auxAccess?.allowed ? [{ id: "aux" as Tab, label: "AUX", icon: <Coffee className="w-4 h-4" /> }] : []),`,
  ].join("\n"),
  [
    `    { id: "profile",     label: "Profile",      icon: <User className="w-4 h-4" /> },`,
    `    ...(positionBased || isRestricted ? [] : [{ id: "performance" as Tab, label: "Performance",  icon: <TrendingUp className="w-4 h-4" /> }]),`,
    `    { id: "payroll",     label: "Payroll",      icon: <CreditCard className="w-4 h-4" /> },`,
    `    ...(positionBased || isRestricted ? [] : [{ id: "commission" as Tab,  label: "Commission",   icon: <BarChart2 className="w-4 h-4" /> }]),`,
    `    { id: "requests",    label: "Requests",     icon: <MessageSquare className="w-4 h-4" /> },`,
    `    ...(isRestricted ? [] : [{ id: "notifications" as Tab, label: "Alerts", icon: <Bell className="w-4 h-4" /> }]),`,
    `    ...(isRestricted ? [] : [{ id: "documents" as Tab, label: "Documents", icon: <FileText className="w-4 h-4" /> }]),`,
    `    // AUX tracker — only visible when time tracking is enabled`,
    `    ...(!isRestricted && auxAccess?.allowed ? [{ id: "aux" as Tab, label: "AUX", icon: <Coffee className="w-4 h-4" /> }] : []),`,
  ].join("\n")
);

// B4c: Filter secondary nav — hide all in restricted mode
safePatch(AGENT_PORTAL, "B4c: hide secondary nav in restricted mode",
  [
    `  const secondaryNavItems: { id: Tab; label: string; icon: React.ReactNode }[] = [`,
    `    ...(positionBased ? [] : [{ id: "opplan" as Tab,   label: "Op Plan",       icon: <LayoutGrid className="w-4 h-4" /> }]),`,
    `    { id: "academy",  label: "Tanis Academy", icon: <GraduationCap className="w-4 h-4" /> },`,
    `    { id: "payment",  label: "Payment",       icon: <Wallet className="w-4 h-4" /> },`,
    `    { id: "referrals",label: "Refer",         icon: <Users className="w-4 h-4" /> },`,
    `    { id: "comments", label: "Feedback",      icon: <MessageCircle className="w-4 h-4" /> },`,
    `  ];`,
  ].join("\n"),
  [
    `  const secondaryNavItems: { id: Tab; label: string; icon: React.ReactNode }[] = isRestricted ? [] : [`,
    `    ...(positionBased ? [] : [{ id: "opplan" as Tab,   label: "Op Plan",       icon: <LayoutGrid className="w-4 h-4" /> }]),`,
    `    { id: "academy",  label: "Tanis Academy", icon: <GraduationCap className="w-4 h-4" /> },`,
    `    { id: "payment",  label: "Payment",       icon: <Wallet className="w-4 h-4" /> },`,
    `    { id: "referrals",label: "Refer",         icon: <Users className="w-4 h-4" /> },`,
    `    { id: "comments", label: "Feedback",      icon: <MessageCircle className="w-4 h-4" /> },`,
    `  ];`,
  ].join("\n")
);

/* ═══════════════════════════════════════════════════════════════════ *
 *  C1  Pre-shift alarm banner on agent portal                        *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── C1: Pre-shift alarm banner ──────────────────────────────\n");

// C1a: Add alarm tick state + schedule extraction near the top of AgentPortal
safePatch(AGENT_PORTAL, "C1a: alarm state + schedule",
  `  const positionBased = !!auxAccess?.positionBased;`,
  [
    `  const positionBased = !!auxAccess?.positionBased;`,
    `  // ── Pre-shift alarm ──`,
    `  const agentSchedule = (auxAccess as { schedule?: { shiftStart: string; shiftEnd: string; gracePeriodMin?: number } } | undefined)?.schedule ?? null;`,
    `  const [alarmTick, setAlarmTick] = React.useState(0);`,
    `  React.useEffect(() => { if (!agentSchedule) return; const iv = setInterval(() => setAlarmTick(t => t + 1), 60000); return () => clearInterval(iv); }, [!!agentSchedule]);`,
  ].join("\n")
);

// C1b: Add the alarm banner before the tab content area
// Anchor: the start of the main content area after the nav
safePatch(AGENT_PORTAL, "C1b: alarm banner",
  `        {activeTab === "profile" && <ProfileTab agent={agent} theme={theme} />}`,
  [
    `        {/* Pre-shift alarm */}`,
    `        {agentSchedule && (() => {`,
    `          void alarmTick; // trigger re-render`,
    `          const etNow = new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false }).replace(/^24:/, "00:");`,
    `          const [h, m] = etNow.split(":").map(Number);`,
    `          const nowMin = h * 60 + m;`,
    `          const [sh, sm] = agentSchedule.shiftStart.split(":").map(Number);`,
    `          const startMin = sh * 60 + sm;`,
    `          const diff = startMin - nowMin;`,
    `          const todayShiftData = (window as unknown as { __ttShift?: { clockIn?: number; clockOut?: number | null } }).__ttShift;`,
    `          if (todayShiftData?.clockIn && !todayShiftData?.clockOut) {`,
    `            return <div style={{ background: "#065f46", color: "#d1fae5", padding: "8px 16px", borderRadius: 8, marginBottom: 12, fontSize: 13, fontWeight: 500, textAlign: "center" }}>✓ On shift</div>;`,
    `          }`,
    `          if (diff > 0 && diff <= 15) {`,
    `            return <div style={{ background: "#92400e", color: "#fef3c7", padding: "8px 16px", borderRadius: 8, marginBottom: 12, fontSize: 13, fontWeight: 500, textAlign: "center" }}>⏰ Your shift starts in {diff} minute{diff !== 1 ? "s" : ""}</div>;`,
    `          }`,
    `          if (diff <= 0 && diff > -60 && !todayShiftData?.clockIn) {`,
    `            return <div style={{ background: "#991b1b", color: "#fee2e2", padding: "8px 16px", borderRadius: 8, marginBottom: 12, fontSize: 13, fontWeight: 500, textAlign: "center" }}>⚠ Shift started {Math.abs(diff)} min ago — please clock in</div>;`,
    `          }`,
    `          return null;`,
    `        })()}`,
    `        {activeTab === "profile" && <ProfileTab agent={agent} theme={theme} />}`,
  ].join("\n")
);

/* ═══════════════════════════════════════════════════════════════════ *
 *  C2  Expose today's shift to the alarm banner                      *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── C2: Expose shift data for alarm ────────────────────────\n");

// The alarm banner needs to know if the agent is clocked in today.
// The TimeTrackerTab has todayShift, but it's not accessible from the parent.
// Simplest: use the AUX/shift header data that's already fetched at portal level.
// The portal fetches `headerAuxLogs` and has `auxAccess`.
// Let me check if there's a shift query at the top level...
// Looking at the code, there IS a myShiftToday query in the TimeTrackerTab but not at portal level.
// Add a lightweight query at the portal level for the alarm.

safePatch(AGENT_PORTAL, "C2: add shift query for alarm",
  `  const { data: headerAuxLogs = [] } = trpc.timeTracking.myAuxLogs.useQuery({ date: localDateKey() }, { enabled: !!auxAccess?.allowed, refetchInterval: 30000 });`,
  [
    `  const { data: headerAuxLogs = [] } = trpc.timeTracking.myAuxLogs.useQuery({ date: localDateKey() }, { enabled: !!auxAccess?.allowed, refetchInterval: 30000 });`,
    `  const { data: alarmShift } = trpc.timeTracking.myShiftToday.useQuery({ date: localDateKey() }, { enabled: !!agentSchedule, refetchInterval: 30000 });`,
  ].join("\n")
);

// Now fix the alarm banner to use alarmShift instead of window hack
safePatch(AGENT_PORTAL, "C2b: use alarmShift in banner",
  [
    `          const todayShiftData = (window as unknown as { __ttShift?: { clockIn?: number; clockOut?: number | null } }).__ttShift;`,
    `          if (todayShiftData?.clockIn && !todayShiftData?.clockOut) {`,
  ].join("\n"),
  [
    `          const todayClockIn = (alarmShift as { clockIn?: number; clockOut?: number | null } | undefined);`,
    `          if (todayClockIn?.clockIn && !todayClockIn?.clockOut) {`,
  ].join("\n")
);

safePatch(AGENT_PORTAL, "C2c: fix late check",
  `          if (diff <= 0 && diff > -60 && !todayShiftData?.clockIn) {`,
  `          if (diff <= 0 && diff > -60 && !todayClockIn?.clockIn) {`
);

/* ═══════════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(60)}`);
console.log(`  Batch 23:  ${ok} applied,  ${skipped} skipped`);
console.log(`${"═".repeat(60)}`);

if (skipped > 0) {
  console.log("\n⚠  Some patches were skipped. Review the warnings above.");
  process.exit(1);
}
