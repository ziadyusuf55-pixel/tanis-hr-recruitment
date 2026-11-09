#!/usr/bin/env node
/**
 * Batch 22 — Live Operations
 * ===========================
 *
 * Customizable shift schedules per campaign + real-time monitoring dashboard.
 *
 * Schema:
 *   S1  Migration 0029 — add `schedule` JSON column to campaigns
 *   S2  Drizzle schema — add schedule column definition (programmatic)
 *
 * Server (routers.ts):
 *   S3  4 new endpoints in timeTrackingRouter:
 *       - campaignsWithSchedule (list eligible campaigns)
 *       - getCampaignSchedule (read one schedule)
 *       - updateCampaignSchedule (set/clear schedule)
 *       - liveOperations (real-time agent status vs schedule)
 *
 * Client (TimeTrackingAdmin.tsx):
 *   S4  State variables + queries + mutation for Live Ops
 *   S5  "Live Ops" tab trigger in tab list
 *   S6  Tab content: campaign selector + schedule editor + live grid
 *
 * Prerequisite: Batch 21a+b applied (f078f35)
 * Run:  node batch22-live-operations.js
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
    console.log(`⊘  ${label}: already applied (old pattern absent)`);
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
const SCHEMA = path.join(ROOT, "drizzle/schema.ts");
const TTA = path.join(ROOT, "client/src/pages/TimeTrackingAdmin.tsx");
const MIGRATION_DIR = path.join(ROOT, "drizzle");

/* ═══════════════════════════════════════════════════════════════════ *
 *  S1  Migration 0029 — add schedule column                         *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("── S1: Migration — add schedule column to campaigns ───────\n");

const migFile = path.join(MIGRATION_DIR, "0029_campaign_schedule.sql");
const migSql = `-- Batch 22: add schedule JSON column to campaigns for Live Operations.
-- Stores shift start/end times, break windows, and grace period per campaign.
ALTER TABLE campaigns ADD COLUMN schedule JSON NULL;
`;
if (fs.existsSync(migFile)) {
  console.log("⊘  S1: migration file already exists");
} else {
  fs.writeFileSync(migFile, migSql, "utf8");
  console.log("✓  S1: wrote drizzle/0029_campaign_schedule.sql");
  ok++;
}

/* ═══════════════════════════════════════════════════════════════════ *
 *  S2  Drizzle schema — add schedule column (programmatic)           *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── S2: Schema — add schedule column to campaigns ──────────\n");

{
  let schema = fs.readFileSync(SCHEMA, "utf8");

  // Ensure json is imported
  if (!schema.includes("json,") && !schema.includes("json }") && !schema.includes("json}")) {
    // Add json to the drizzle-orm/mysql-core import
    if (schema.includes("text,")) {
      schema = schema.replace("text,", "text, json,");
      console.log("   Added json to drizzle-orm/mysql-core import");
    } else if (schema.includes("text }")) {
      schema = schema.replace("text }", "text, json }");
      console.log("   Added json to drizzle-orm/mysql-core import");
    }
  }

  // Find campaigns table and add schedule column
  const campIdx = schema.indexOf('mysqlTable("campaigns"');
  if (campIdx === -1) {
    console.warn("⚠  SKIP [S2]: campaigns table not found in schema");
    skipped++;
  } else if (schema.substring(campIdx, campIdx + 500).includes("schedule")) {
    console.log("⊘  S2: schedule column already in campaigns schema");
  } else {
    // Find createdAt or updatedAt within the campaigns table definition
    const searchArea = schema.substring(campIdx, campIdx + 2000);
    let insertBefore = "createdAt";
    let insertIdx = schema.indexOf("createdAt", campIdx);
    if (insertIdx === -1 || insertIdx - campIdx > 2000) {
      insertBefore = "updatedAt";
      insertIdx = schema.indexOf("updatedAt", campIdx);
    }
    if (insertIdx === -1 || insertIdx - campIdx > 2000) {
      console.warn("⚠  SKIP [S2]: cannot find insertion point in campaigns table");
      skipped++;
    } else {
      const prevNL = schema.lastIndexOf("\n", insertIdx);
      const lineStart = prevNL + 1;
      const indent = schema.substring(lineStart, insertIdx).match(/^(\s*)/)[0];
      const newLine = `${indent}schedule: json("schedule"),\n`;
      schema = schema.substring(0, lineStart) + newLine + schema.substring(lineStart);
      fs.writeFileSync(SCHEMA, schema, "utf8");
      console.log(`✓  S2: added schedule column to campaigns schema`);
      ok++;
    }
  }
}

/* ═══════════════════════════════════════════════════════════════════ *
 *  S3  Server endpoints — backward-insert into timeTrackingRouter    *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── S3: Server endpoints ────────────────────────────────────\n");

{
  let content = fs.readFileSync(ROUTERS, "utf8");

  if (content.includes("liveOperations:")) {
    console.log("⊘  S3: liveOperations already exists — skipping");
  } else {
    // Find the timeTrackingRouter closing using backward search from mount point
    const routerDefIdx = content.indexOf("timeTrackingRouter = router({");
    if (routerDefIdx === -1) {
      console.warn("⚠  SKIP [S3]: cannot find timeTrackingRouter definition");
      skipped++;
    } else {
      const mountIdx = content.indexOf("timeTracking: timeTrackingRouter", routerDefIdx + 100);
      const searchBefore = mountIdx !== -1 ? mountIdx : content.length;
      const closeIdx = content.lastIndexOf("\n});", searchBefore);

      if (closeIdx === -1 || closeIdx < routerDefIdx) {
        console.warn("⚠  SKIP [S3]: cannot find closing });");
        skipped++;
      } else {
        const endpoints = `

  /* ══════════ LIVE OPERATIONS ══════════════════════════════════════ */

  /** List campaigns eligible for time tracking, with their schedule. */
  campaignsWithSchedule: opsReadProcedure
    .query(async () => {
      const { campaigns, clients } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return [];
      return db.select({
        id: campaigns.id, name: campaigns.name,
        clientName: clients.name, schedule: campaigns.schedule,
      }).from(campaigns)
        .leftJoin(clients, eq(clients.id, campaigns.clientId))
        .where(eq(clients.timeTrackingEnabled, true));
    }),

  /** Read one campaign's schedule. */
  getCampaignSchedule: opsReadProcedure
    .input(z.object({ campaignId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const { campaigns } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) return { schedule: null };
      const [row] = await db.select({ schedule: campaigns.schedule })
        .from(campaigns).where(eq(campaigns.id, input.campaignId));
      return { schedule: row?.schedule ?? null };
    }),

  /** Set or clear a campaign's schedule. */
  updateCampaignSchedule: opsWriteProcedure
    .input(z.object({
      campaignId: z.number().int().positive(),
      schedule: z.object({
        shiftStart: z.string().regex(/^\\d{2}:\\d{2}$/),
        shiftEnd: z.string().regex(/^\\d{2}:\\d{2}$/),
        gracePeriodMin: z.number().int().min(0).max(60).default(5),
        breaks: z.array(z.object({
          label: z.string().min(1).max(100),
          start: z.string().regex(/^\\d{2}:\\d{2}$/),
          end: z.string().regex(/^\\d{2}:\\d{2}$/),
          required: z.boolean().default(true),
        })).max(10),
      }).nullable(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { campaigns } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.update(campaigns).set({ schedule: input.schedule }).where(eq(campaigns.id, input.campaignId));
      await auditEntry(ctx.user, "update_campaign_schedule", "campaign", String(input.campaignId),
        JSON.stringify(input.schedule));
      return { ok: true };
    }),

  /** Live operations — real-time agent status vs schedule. */
  liveOperations: opsReadProcedure
    .input(z.object({ campaignId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const { agentShifts, agentAuxLogs, workforceAgents, campaigns, clients } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq, and, gte, lt, inArray, or, isNull, isNotNull } = await import("drizzle-orm");
      const { ttDayBounds, ttDateKey: ttDateKeyFn, TIME_TRACKING_TZ } = await import("./_core/time");
      const { shiftHoursPerDay } = await import("../shared/shiftHours");
      const db = await getDb();
      if (!db) return { agents: [], schedule: null, campaignName: "" };

      // Campaign + schedule
      const [camp] = await db.select({ name: campaigns.name, schedule: campaigns.schedule, clientName: clients.name })
        .from(campaigns).leftJoin(clients, eq(clients.id, campaigns.clientId))
        .where(eq(campaigns.id, input.campaignId));
      if (!camp) return { agents: [], schedule: null, campaignName: "" };

      const schedule = camp.schedule as {
        shiftStart: string; shiftEnd: string; gracePeriodMin: number;
        breaks: Array<{ label: string; start: string; end: string; required: boolean }>;
      } | null;

      // Agents
      const notDemo = or(isNull(workforceAgents.isDemo), eq(workforceAgents.isDemo, false));
      const agentRows = await db.select({
        traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName,
        jobTitle: workforceAgents.jobTitle, offDay1: workforceAgents.offDay1,
        offDay2: workforceAgents.offDay2,
      }).from(workforceAgents).where(and(eq(workforceAgents.campaignId, input.campaignId), notDemo));
      if (!agentRows.length) return { agents: [], schedule, campaignName: camp.name };
      const codes = agentRows.map(a => a.traineeCode);

      // Today's data
      const now = Date.now();
      const todayKey = ttDateKeyFn(now);
      const { start: dayStart, end: dayEnd } = ttDayBounds(todayKey);

      const todayShifts = await db.select().from(agentShifts).where(and(
        inArray(agentShifts.traineeCode, codes),
        gte(agentShifts.clockIn, dayStart), lt(agentShifts.clockIn, dayEnd)
      ));
      const allAux = await db.select().from(agentAuxLogs).where(and(
        inArray(agentAuxLogs.traineeCode, codes),
        gte(agentAuxLogs.startTime, dayStart), lt(agentAuxLogs.startTime, dayEnd)
      ));

      // Index by traineeCode
      const shiftMap = new Map<string, typeof todayShifts>();
      for (const s of todayShifts) { const a = shiftMap.get(s.traineeCode) ?? []; a.push(s); shiftMap.set(s.traineeCode, a); }
      const openAuxMap = new Map<string, (typeof allAux)[0]>();
      const closedAuxMap = new Map<string, typeof allAux>();
      for (const a of allAux) {
        if (!a.endTime) { openAuxMap.set(a.traineeCode, a); }
        else { const arr = closedAuxMap.get(a.traineeCode) ?? []; arr.push(a); closedAuxMap.set(a.traineeCode, arr); }
      }

      // Time helpers
      const toMin = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
      const etFmt = new Intl.DateTimeFormat("en-US", { timeZone: TIME_TRACKING_TZ, hour: "2-digit", minute: "2-digit", hour12: false });
      const nowET = etFmt.format(new Date(now)).replace(/^24:/, "00:");
      const nowMin = toMin(nowET);

      const dow = new Date(todayKey + "T12:00:00Z").getUTCDay();

      const result = agentRows.map(agent => {
        const shifts = shiftMap.get(agent.traineeCode) ?? [];
        const latest = shifts.length ? shifts[shifts.length - 1] : null;
        const curAux = openAuxMap.get(agent.traineeCode) ?? null;
        const doneAux = closedAuxMap.get(agent.traineeCode) ?? [];
        const isOffDay = dow === agent.offDay1 || dow === agent.offDay2;

        let status = "off_shift";
        const alerts: string[] = [];
        let clockIn: number | null = null;
        let clockOut: number | null = null;
        let breakType: string | null = null;
        let breakStart: number | null = null;
        let breakScheduled = false;

        if (isOffDay && !latest) {
          status = "day_off";
        } else if (latest) {
          clockIn = latest.clockIn;
          clockOut = latest.clockOut ?? null;
          if (latest.clockOut) {
            // Clocked out
            if (schedule && nowMin < toMin(schedule.shiftEnd)) {
              status = "early_departure";
              alerts.push("Clocked out before shift end");
            } else { status = "off_shift"; }
          } else if (curAux) {
            // On break
            status = "on_break";
            breakType = curAux.auxType.replace(/_/g, " ");
            breakStart = curAux.startTime;
            if (schedule) {
              const bStartET = etFmt.format(new Date(curAux.startTime)).replace(/^24:/, "00:");
              const bStartMin = toMin(bStartET);
              const inWindow = schedule.breaks.some(b => bStartMin >= toMin(b.start) && bStartMin < toMin(b.end));
              breakScheduled = inWindow;
              if (!inWindow) alerts.push("Break outside scheduled window");
              // Check extended break
              for (const b of schedule.breaks) {
                if (bStartMin >= toMin(b.start) && nowMin > toMin(b.end)) {
                  const durMin = Math.round((now - curAux.startTime) / 60000);
                  const windowMin = toMin(b.end) - toMin(b.start);
                  if (durMin > windowMin + 5) alerts.push("Extended " + b.label + " (" + durMin + " min vs " + windowMin + " min window)");
                }
              }
            }
          } else {
            status = "working";
            if (schedule && nowMin > toMin(schedule.shiftEnd)) status = "overtime";
            // Check late clock-in
            if (schedule) {
              const ciET = etFmt.format(new Date(latest.clockIn)).replace(/^24:/, "00:");
              const lateMin = toMin(ciET) - toMin(schedule.shiftStart);
              if (lateMin > (schedule.gracePeriodMin ?? 5)) alerts.push("Clocked in " + lateMin + " min late");
            }
          }
          // Check missed required breaks
          if (schedule && !latest.clockOut) {
            for (const b of schedule.breaks) {
              if (b.required && nowMin > toMin(b.end)) {
                const allAgentAux = [...doneAux, ...(curAux ? [curAux] : [])];
                const taken = allAgentAux.some(a => {
                  const st = etFmt.format(new Date(a.startTime)).replace(/^24:/, "00:");
                  return toMin(st) >= toMin(b.start) - 5 && toMin(st) < toMin(b.end) + 5;
                });
                if (!taken) alerts.push("Missed " + b.label + " (" + b.start + "\\u2013" + b.end + ")");
              }
            }
          }
        } else if (schedule) {
          // No shift today — should they be here?
          if (nowMin >= toMin(schedule.shiftStart) && nowMin <= toMin(schedule.shiftEnd)) {
            const lateMin = nowMin - toMin(schedule.shiftStart);
            if (lateMin <= (schedule.gracePeriodMin ?? 5)) {
              status = "late";
              alerts.push(lateMin + " min past shift start");
            } else {
              status = "absent";
              alerts.push("Not clocked in (" + lateMin + " min late)");
            }
          } else if (nowMin < toMin(schedule.shiftStart)) {
            status = "not_started";
          }
        } else {
          status = "no_schedule";
        }

        return {
          traineeCode: agent.traineeCode, fullName: agent.fullName,
          jobTitle: agent.jobTitle, status, clockIn, clockOut,
          breakType, breakStart, breakScheduled, alerts, isOffDay,
        };
      });

      // Sort: alerts first, then by status priority
      const prio: Record<string, number> = { absent: 0, late: 1, on_break: 2, early_departure: 3, overtime: 4, working: 5, not_started: 6, day_off: 7, off_shift: 8, no_schedule: 9 };
      result.sort((a, b) => {
        if (a.alerts.length && !b.alerts.length) return -1;
        if (!a.alerts.length && b.alerts.length) return 1;
        return (prio[a.status] ?? 99) - (prio[b.status] ?? 99);
      });

      return { agents: result, schedule, campaignName: camp.name, now, nowET };
    }),`;

        content = content.substring(0, closeIdx) + endpoints + content.substring(closeIdx);
        fs.writeFileSync(ROUTERS, content, "utf8");
        console.log("✓  S3: inserted 4 Live Operations endpoints");
        ok++;
      }
    }
  }
}

/* ═══════════════════════════════════════════════════════════════════ *
 *  S4  Client: state variables + queries + mutation                  *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── S4: Client state + queries ──────────────────────────────\n");

safePatch(TTA, "S4: add Live Ops state + queries",
  `  const [auxEditReason, setAuxEditReason] = useState("");`,
  [
    `  const [auxEditReason, setAuxEditReason] = useState("");`,
    ``,
    `  // ── Live Operations ──`,
    `  const [liveCampaignId, setLiveCampaignId] = useState<number | null>(null);`,
    `  const [showScheduleEditor, setShowScheduleEditor] = useState(false);`,
    `  type ScheduleBreak = { label: string; start: string; end: string; required: boolean };`,
    `  type ScheduleForm = { shiftStart: string; shiftEnd: string; gracePeriodMin: number; breaks: ScheduleBreak[] };`,
    `  const [scheduleForm, setScheduleForm] = useState<ScheduleForm>({ shiftStart: "09:00", shiftEnd: "17:00", gracePeriodMin: 5, breaks: [] });`,
    `  const { data: liveCampaigns = [] } = trpc.timeTracking.campaignsWithSchedule.useQuery(undefined, { enabled: tab === "live" });`,
    `  const { data: liveData } = trpc.timeTracking.liveOperations.useQuery({ campaignId: liveCampaignId! }, { refetchInterval: 30000, enabled: tab === "live" && liveCampaignId != null });`,
    `  const { data: campScheduleData } = trpc.timeTracking.getCampaignSchedule.useQuery({ campaignId: liveCampaignId! }, { enabled: tab === "live" && liveCampaignId != null });`,
    `  const updateSchedule = trpc.timeTracking.updateCampaignSchedule.useMutation({`,
    `    onSuccess: () => { toast.success("Schedule saved"); utils.timeTracking.invalidate(); setShowScheduleEditor(false); },`,
    `    onError: (e: { message: string }) => toast.error(e.message),`,
    `  });`,
    `  // Load campaign schedule into form when selected`,
    `  const loadedScheduleRef = React.useRef<number | null>(null);`,
    `  if (campScheduleData && liveCampaignId !== loadedScheduleRef.current) {`,
    `    loadedScheduleRef.current = liveCampaignId;`,
    `    const s = campScheduleData.schedule as ScheduleForm | null;`,
    `    if (s) setScheduleForm(s);`,
    `    else setScheduleForm({ shiftStart: "09:00", shiftEnd: "17:00", gracePeriodMin: 5, breaks: [] });`,
    `  }`,
  ].join("\n")
);

// Ensure React is imported (needed for useRef)
{
  let ttaContent = fs.readFileSync(TTA, "utf8");
  if (!ttaContent.includes("import React")) {
    // JSX transform is used, so React isn't imported by default. Add it.
    const firstImport = ttaContent.indexOf("import ");
    if (firstImport !== -1) {
      ttaContent = ttaContent.substring(0, firstImport) + 'import React from "react";\n' + ttaContent.substring(firstImport);
      fs.writeFileSync(TTA, ttaContent, "utf8");
      console.log("✓  S4b: added React import for useRef");
      ok++;
    }
  } else {
    console.log("⊘  S4b: React already imported");
  }
}

/* ═══════════════════════════════════════════════════════════════════ *
 *  S5  Client: Live Ops tab trigger                                  *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── S5: Live Ops tab trigger ─────────────────────────────────\n");

// Insert after the Needs Review tab trigger (before </TabsList>)
safePatch(TTA, "S5: add Live Ops tab trigger",
  [
    `            {(reviewAux.length + reviewShifts.length > 0) && <Badge variant="destructive" className="ml-1 text-[10px] px-1.5 py-0">{reviewAux.length + reviewShifts.length}</Badge>}`,
    `          </TabsTrigger>`,
    `        </TabsList>`,
  ].join("\n"),
  [
    `            {(reviewAux.length + reviewShifts.length > 0) && <Badge variant="destructive" className="ml-1 text-[10px] px-1.5 py-0">{reviewAux.length + reviewShifts.length}</Badge>}`,
    `          </TabsTrigger>`,
    `          <TabsTrigger value="live" className="gap-1.5">`,
    `            <Activity className="w-3.5 h-3.5" /> Live Ops`,
    `            {liveData?.agents?.some((a: { alerts: string[] }) => a.alerts.length > 0) && <span className="ml-1 w-2 h-2 rounded-full bg-red-500 animate-pulse" />}`,
    `          </TabsTrigger>`,
    `        </TabsList>`,
  ].join("\n")
);

/* ═══════════════════════════════════════════════════════════════════ *
 *  S6  Client: Live Operations tab content                           *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── S6: Live Ops tab content ────────────────────────────────\n");

// Insert before <TabsContent value="hours">
// After B9d, the review tab content ends just before hours.
const LIVE_TAB_CONTENT = `        {/* ── LIVE OPERATIONS ─────────────────────────────────────────── */}
        <TabsContent value="live" className="mt-4">
          {/* Campaign selector */}
          <div className="flex items-center gap-3 mb-4 flex-wrap">
            <select
              value={liveCampaignId ?? ""}
              onChange={e => { setLiveCampaignId(Number(e.target.value) || null); setShowScheduleEditor(false); loadedScheduleRef.current = null; }}
              className="border rounded-md px-3 py-1.5 text-sm bg-background"
            >
              <option value="">Select campaign…</option>
              {(liveCampaigns as Array<{ id: number; name: string; clientName: string | null; schedule: unknown }>).map(c => (
                <option key={c.id} value={c.id}>{c.clientName ? c.clientName + " — " : ""}{c.name}{c.schedule ? " ✓" : ""}</option>
              ))}
            </select>
            {liveCampaignId != null && (
              <Button variant="outline" size="sm" onClick={() => setShowScheduleEditor(!showScheduleEditor)}>
                {showScheduleEditor ? "Cancel" : (campScheduleData?.schedule ? "Edit Schedule" : "Configure Schedule")}
              </Button>
            )}
            {liveData && <span className="text-xs text-muted-foreground ml-auto">Last updated: {new Date(liveData.now as number).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", second: "2-digit" })} ET</span>}
          </div>

          {/* Schedule editor */}
          {showScheduleEditor && liveCampaignId != null && (
            <Card className="mb-4">
              <CardContent className="pt-4 space-y-3">
                <h3 className="text-sm font-semibold">Campaign Schedule (times in US Eastern)</h3>
                <div className="grid grid-cols-3 gap-3">
                  <label className="text-xs">
                    Shift Start
                    <input type="time" value={scheduleForm.shiftStart} onChange={e => setScheduleForm(p => ({ ...p, shiftStart: e.target.value }))} className="block w-full border rounded px-2 py-1 mt-0.5 text-sm" />
                  </label>
                  <label className="text-xs">
                    Shift End
                    <input type="time" value={scheduleForm.shiftEnd} onChange={e => setScheduleForm(p => ({ ...p, shiftEnd: e.target.value }))} className="block w-full border rounded px-2 py-1 mt-0.5 text-sm" />
                  </label>
                  <label className="text-xs">
                    Grace (min)
                    <input type="number" min={0} max={60} value={scheduleForm.gracePeriodMin} onChange={e => setScheduleForm(p => ({ ...p, gracePeriodMin: Number(e.target.value) }))} className="block w-full border rounded px-2 py-1 mt-0.5 text-sm" />
                  </label>
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-medium">Break Windows</span>
                    <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={() => setScheduleForm(p => ({ ...p, breaks: [...p.breaks, { label: "Break", start: "12:00", end: "12:30", required: true }] }))}>+ Add Break</Button>
                  </div>
                  {scheduleForm.breaks.map((b, i) => (
                    <div key={i} className="grid grid-cols-[1fr_auto_auto_auto_auto] gap-2 items-end mb-1">
                      <input placeholder="Label" value={b.label} onChange={e => { const br = [...scheduleForm.breaks]; br[i] = { ...br[i], label: e.target.value }; setScheduleForm(p => ({ ...p, breaks: br })); }} className="border rounded px-2 py-1 text-sm" />
                      <input type="time" value={b.start} onChange={e => { const br = [...scheduleForm.breaks]; br[i] = { ...br[i], start: e.target.value }; setScheduleForm(p => ({ ...p, breaks: br })); }} className="border rounded px-2 py-1 text-sm" />
                      <input type="time" value={b.end} onChange={e => { const br = [...scheduleForm.breaks]; br[i] = { ...br[i], end: e.target.value }; setScheduleForm(p => ({ ...p, breaks: br })); }} className="border rounded px-2 py-1 text-sm" />
                      <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={b.required} onChange={e => { const br = [...scheduleForm.breaks]; br[i] = { ...br[i], required: e.target.checked }; setScheduleForm(p => ({ ...p, breaks: br })); }} /> Req</label>
                      <Button variant="ghost" size="sm" className="h-7 w-7 p-0 text-red-500" onClick={() => setScheduleForm(p => ({ ...p, breaks: p.breaks.filter((_, j) => j !== i) }))}>✕</Button>
                    </div>
                  ))}
                </div>
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => updateSchedule.mutate({ campaignId: liveCampaignId, schedule: scheduleForm })} disabled={updateSchedule.isPending}>
                    {updateSchedule.isPending ? "Saving…" : "Save Schedule"}
                  </Button>
                  {campScheduleData?.schedule && (
                    <Button variant="destructive" size="sm" onClick={() => { if (confirm("Remove this campaign's schedule?")) updateSchedule.mutate({ campaignId: liveCampaignId, schedule: null }); }}>
                      Remove Schedule
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Schedule summary bar */}
          {campScheduleData?.schedule && !showScheduleEditor && liveCampaignId != null && (() => {
            const s = campScheduleData.schedule as ScheduleForm;
            return (
              <div className="text-xs text-muted-foreground mb-3 bg-muted/50 rounded px-3 py-1.5">
                <strong>Schedule:</strong> {s.shiftStart} – {s.shiftEnd} ET
                {s.breaks.length > 0 && <> · Breaks: {s.breaks.map(b => b.label + " " + b.start + "–" + b.end).join(", ")}</>}
                {" "}· Grace: {s.gracePeriodMin} min
              </div>
            );
          })()}

          {/* Live operations grid */}
          {liveData && liveData.agents && (liveData.agents as Array<{ traineeCode: string; fullName: string; jobTitle: string | null; status: string; clockIn: number | null; clockOut: number | null; breakType: string | null; breakStart: number | null; breakScheduled: boolean; alerts: string[]; isOffDay: boolean }>).length > 0 ? (() => {
            type LiveAgent = { traineeCode: string; fullName: string; jobTitle: string | null; status: string; clockIn: number | null; clockOut: number | null; breakType: string | null; breakStart: number | null; breakScheduled: boolean; alerts: string[]; isOffDay: boolean };
            const agents = liveData.agents as LiveAgent[];
            const statusStyles: Record<string, string> = {
              working: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400",
              on_break: "bg-blue-50 text-blue-700 dark:bg-blue-950/30 dark:text-blue-400",
              late: "bg-amber-50 text-amber-700 dark:bg-amber-950/30 dark:text-amber-400",
              absent: "bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-400",
              day_off: "bg-slate-50 text-slate-500 dark:bg-slate-800/30 dark:text-slate-500",
              off_shift: "bg-slate-50 text-slate-500 dark:bg-slate-800/30 dark:text-slate-500",
              not_started: "bg-slate-50 text-slate-600 dark:bg-slate-800/30 dark:text-slate-400",
              overtime: "bg-purple-50 text-purple-700 dark:bg-purple-950/30 dark:text-purple-400",
              early_departure: "bg-amber-50 text-amber-700 dark:bg-amber-950/30 dark:text-amber-400",
              no_schedule: "bg-slate-50 text-slate-400 dark:bg-slate-800/30 dark:text-slate-500",
            };
            const statusLabels: Record<string, string> = {
              working: "Working", on_break: "On Break", late: "Late", absent: "Absent",
              day_off: "Day Off", off_shift: "Off Shift", not_started: "Not Started",
              overtime: "Overtime", early_departure: "Left Early", no_schedule: "No Schedule",
            };
            const statusDots: Record<string, string> = {
              working: "bg-emerald-500", on_break: "bg-blue-500", late: "bg-amber-500",
              absent: "bg-red-500", day_off: "bg-slate-300", off_shift: "bg-slate-300",
              not_started: "bg-slate-400", overtime: "bg-purple-500", early_departure: "bg-amber-500",
              no_schedule: "bg-slate-300",
            };
            // Summary counts
            const counts: Record<string, number> = {};
            for (const a of agents) counts[a.status] = (counts[a.status] ?? 0) + 1;
            const alertCount = agents.filter(a => a.alerts.length > 0).length;
            return (
              <>
                <div className="flex gap-3 mb-3 flex-wrap text-xs">
                  {Object.entries(counts).map(([s, n]) => (
                    <span key={s} className={"inline-flex items-center gap-1 px-2 py-0.5 rounded-full " + (statusStyles[s] ?? "")}><span className={"w-1.5 h-1.5 rounded-full " + (statusDots[s] ?? "")} />{statusLabels[s] ?? s}: {n}</span>
                  ))}
                  {alertCount > 0 && <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-400">⚠ {alertCount} alert{alertCount > 1 ? "s" : ""}</span>}
                </div>
                <Card>
                  <CardContent className="pt-4">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-8"></TableHead>
                          <TableHead>Agent</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Clock In</TableHead>
                          <TableHead>Activity</TableHead>
                          <TableHead>Alerts</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {agents.map(a => (
                          <TableRow key={a.traineeCode} className={a.alerts.length > 0 ? "bg-red-50/40 dark:bg-red-950/10" : ""}>
                            <TableCell><span className={"inline-block w-2.5 h-2.5 rounded-full " + (statusDots[a.status] ?? "bg-slate-300") + (a.status === "working" ? " animate-pulse" : "")} /></TableCell>
                            <TableCell>
                              <div className="font-medium text-sm">{a.fullName}</div>
                              <div className="text-[11px] text-muted-foreground font-mono">{a.traineeCode}{a.jobTitle ? " · " + a.jobTitle : ""}</div>
                            </TableCell>
                            <TableCell><span className={"text-xs font-medium px-2 py-0.5 rounded-full " + (statusStyles[a.status] ?? "")}>{statusLabels[a.status] ?? a.status}</span></TableCell>
                            <TableCell className="text-sm font-mono">{a.clockIn ? fmtEtDateTime(a.clockIn) : "—"}</TableCell>
                            <TableCell className="text-sm">
                              {a.breakType ? (<><span className="font-medium">{a.breakType}</span>{a.breakStart ? <span className="text-muted-foreground text-xs ml-1">since {fmtEtDateTime(a.breakStart)}</span> : null}{a.breakScheduled ? <span className="text-xs text-emerald-600 ml-1">✓ scheduled</span> : a.status === "on_break" ? <span className="text-xs text-amber-600 ml-1">⚠ unscheduled</span> : null}</>) : a.status === "working" ? "On shift" : "—"}
                            </TableCell>
                            <TableCell>{a.alerts.length > 0 ? a.alerts.map((al, i) => <div key={i} className="text-xs text-red-600 dark:text-red-400">{al}</div>) : <span className="text-xs text-emerald-600">✓</span>}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
              </>
            );
          })() : liveCampaignId != null && !campScheduleData?.schedule ? (
            <Card>
              <CardContent className="pt-8 pb-8 text-center text-muted-foreground">
                No schedule configured for this campaign. Click <strong>Configure Schedule</strong> to set shift times and break windows.
              </CardContent>
            </Card>
          ) : liveCampaignId == null ? (
            <Card>
              <CardContent className="pt-8 pb-8 text-center text-muted-foreground">
                Select a campaign to view live operations.
              </CardContent>
            </Card>
          ) : null}
        </TabsContent>

`;

safePatch(TTA, "S6: add Live Ops tab content",
  `        <TabsContent value="hours" className="mt-4">`,
  LIVE_TAB_CONTENT + `        <TabsContent value="hours" className="mt-4">`
);

/* ═══════════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(60)}`);
console.log(`  Batch 22:  ${ok} applied,  ${skipped} skipped`);
console.log(`${"═".repeat(60)}`);

if (skipped > 0) {
  console.log("\n⚠  Some patches were skipped. Review the warnings above.");
  process.exit(1);
}
