#!/usr/bin/env node
/**
 * Batch 22d v2 — Per-Agent Schedules (complete, replaces 22b/22c/22d-v1)
 * =======================================================================
 *
 * Targets Batch 22 (2c6f79cc) directly. All fixes from v1 failures included:
 *   - D4c: unique anchor (includes preceding doneAux line)
 *   - Early returns: both return { ..., schedule, ... } → remove schedule
 *   - Set spread: Array.from() instead of [...set] for TS target
 *   - LiveAgent IIFE type: hasSchedule added
 *   - D8: correct indentation (10-space prefix)
 *
 * Run:  node batch22d-v2-per-agent-schedule.js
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
const SCHEMA = path.join(ROOT, "drizzle/schema.ts");
const TTA = path.join(ROOT, "client/src/pages/TimeTrackingAdmin.tsx");
const MIGRATION_DIR = path.join(ROOT, "drizzle");

/* ═══════════════════════════════════════════════════════════════════ *
 *  D1  Migration                                                     *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("── D1: Migration ──────────────────────────────────────────\n");

const migFile = path.join(MIGRATION_DIR, "0030_agent_schedule.sql");
if (fs.existsSync(migFile)) {
  console.log("⊘  D1: migration file already exists");
} else {
  fs.writeFileSync(migFile, `-- Batch 22d: per-agent schedule.\nALTER TABLE workforce_agents ADD COLUMN schedule JSON NULL;\n`, "utf8");
  console.log("✓  D1: wrote 0030_agent_schedule.sql");
  ok++;
}

/* ═══════════════════════════════════════════════════════════════════ *
 *  D2  Schema — wider search for workforce_agents                    *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── D2: Schema ─────────────────────────────────────────────\n");

{
  let schema = fs.readFileSync(SCHEMA, "utf8");
  // Ensure json imported
  const importEnd = schema.indexOf("\n\n");
  const importBlock = schema.substring(0, importEnd > 0 ? importEnd : 500);
  if (!/\bjson[,\s}]/.test(importBlock)) {
    if (schema.includes("text,")) { schema = schema.replace("text,", "text, json,"); console.log("   Added json to import"); }
  }

  const waIdx = schema.indexOf('mysqlTable("workforce_agents"');
  if (waIdx === -1) { console.warn("⚠  SKIP [D2]: table not found"); skipped++; }
  else {
    const nextTable = schema.indexOf("mysqlTable(", waIdx + 30);
    const waSection = schema.substring(waIdx, nextTable !== -1 ? nextTable : waIdx + 20000);
    if (waSection.includes('schedule:')) {
      console.log("⊘  D2: already has schedule");
    } else {
      const uaRel = waSection.indexOf("updatedAt");
      if (uaRel !== -1) {
        const absIdx = waIdx + uaRel;
        const prevNL = schema.lastIndexOf("\n", absIdx);
        const indent = schema.substring(prevNL + 1, absIdx).match(/^(\s*)/)[0];
        schema = schema.substring(0, prevNL + 1) + indent + 'schedule: json("schedule"),\n' + schema.substring(prevNL + 1);
        fs.writeFileSync(SCHEMA, schema, "utf8");
        console.log("✓  D2: added schedule");
        ok++;
      } else {
        console.warn("⚠  SKIP [D2]: no updatedAt found");
        skipped++;
      }
    }
  }
}

/* ═══════════════════════════════════════════════════════════════════ *
 *  D3  Server: updateAgentSchedule endpoint                          *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── D3: updateAgentSchedule ─────────────────────────────────\n");

{
  let content = fs.readFileSync(ROUTERS, "utf8");
  if (content.includes("updateAgentSchedule:")) {
    console.log("⊘  D3: already exists");
  } else {
    const liveIdx = content.indexOf("  /** Live operations");
    if (liveIdx === -1) { console.warn("⚠  SKIP [D3]: anchor not found"); skipped++; }
    else {
      const ep = `  /** Set schedule for one or more agents. Pass null to clear. */
  updateAgentSchedule: opsWriteProcedure
    .input(z.object({
      traineeCodes: z.array(z.string().min(1)).min(1).max(200),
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
      const { workforceAgents } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { inArray } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.update(workforceAgents).set({ schedule: input.schedule })
        .where(inArray(workforceAgents.traineeCode, input.traineeCodes));
      await auditEntry(ctx.user, "update_agent_schedule", "workforce_agent",
        input.traineeCodes.length === 1 ? input.traineeCodes[0] : input.traineeCodes.length + " agents",
        JSON.stringify({ traineeCodes: input.traineeCodes, schedule: input.schedule }));
      return { ok: true, count: input.traineeCodes.length };
    }),

`;
      content = content.substring(0, liveIdx) + ep + content.substring(liveIdx);
      fs.writeFileSync(ROUTERS, content, "utf8");
      console.log("✓  D3: inserted");
      ok++;
    }
  }
}

/* ═══════════════════════════════════════════════════════════════════ *
 *  D4  Server: liveOperations → per-agent schedule (all fixes)       *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── D4: liveOperations ──────────────────────────────────────\n");

// D4a: Add schedule to agent query
safePatch(ROUTERS, "D4a: select agent schedule",
  `        offDay2: workforceAgents.offDay2,\n      }).from(workforceAgents).where(and(eq(workforceAgents.campaignId, input.campaignId), notDemo));`,
  `        offDay2: workforceAgents.offDay2,\n        schedule: workforceAgents.schedule,\n      }).from(workforceAgents).where(and(eq(workforceAgents.campaignId, input.campaignId), notDemo));`
);

// D4b: Remove campaign-level schedule cast
safePatch(ROUTERS, "D4b: remove campaign schedule",
  [
    `      const schedule = camp.schedule as {`,
    `        shiftStart: string; shiftEnd: string; gracePeriodMin: number;`,
    `        breaks: Array<{ label: string; start: string; end: string; required: boolean }>;`,
    `      } | null;`,
  ].join("\n"),
  `      // Per-agent schedule — read from each agent's record inside the map.`
);

// D4c: Add per-agent schedule inside map — FIXED: unique anchor includes doneAux line
safePatch(ROUTERS, "D4c: per-agent schedule in map",
  `        const doneAux = closedAuxMap.get(agent.traineeCode) ?? [];\n        const isOffDay = dow === agent.offDay1 || dow === agent.offDay2;`,
  `        const doneAux = closedAuxMap.get(agent.traineeCode) ?? [];\n        const schedule = agent.schedule as { shiftStart: string; shiftEnd: string; gracePeriodMin: number; breaks: Array<{ label: string; start: string; end: string; required: boolean }> } | null;\n        const isOffDay = dow === agent.offDay1 || dow === agent.offDay2;`
);

// D4d: Add hasSchedule to agent result — FIXED: correct indentation
safePatch(ROUTERS, "D4d: hasSchedule in result",
  `        breakType, breakStart, breakScheduled, alerts, isOffDay,\n      };`,
  `        breakType, breakStart, breakScheduled, alerts, isOffDay,\n        hasSchedule: schedule != null,\n      };`
);

// D4e: Fix EARLY return — no agents → remove schedule
safePatch(ROUTERS, "D4e: fix early return (no agents)",
  `if (!agentRows.length) return { agents: [], schedule, campaignName: camp.name };`,
  `if (!agentRows.length) return { agents: [], campaignName: camp.name, now: Date.now(), nowET: "" };`
);

// D4f: Fix EARLY return — no camp → remove schedule
safePatch(ROUTERS, "D4f: fix early return (no camp)",
  `return { agents: [], schedule: null, campaignName: "" };`,
  `return { agents: [], campaignName: "", now: Date.now(), nowET: "" };`
);

// D4g: Remove schedule from FINAL return
safePatch(ROUTERS, "D4g: remove schedule from final return",
  `return { agents: result, schedule, campaignName: camp.name, now, nowET };`,
  `return { agents: result, campaignName: camp.name, now, nowET };`
);

/* ═══════════════════════════════════════════════════════════════════ *
 *  D5  Client: state + queries + mutation                            *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── D5: Client state + queries ──────────────────────────────\n");

safePatch(TTA, "D5a: add selectedAgents state",
  `  const [scheduleForm, setScheduleForm] = useState<ScheduleForm>({ shiftStart: "09:00", shiftEnd: "17:00", gracePeriodMin: 5, breaks: [] });`,
  `  const [scheduleForm, setScheduleForm] = useState<ScheduleForm>({ shiftStart: "09:00", shiftEnd: "17:00", gracePeriodMin: 5, breaks: [] });\n  const [selectedAgents, setSelectedAgents] = useState<Set<string>>(new Set());`
);

safePatch(TTA, "D5b: remove campScheduleData query",
  `  const { data: campScheduleData } = trpc.timeTracking.getCampaignSchedule.useQuery({ campaignId: liveCampaignId! }, { enabled: tab === "live" && liveCampaignId != null });`,
  `  // Per-agent schedules — returned in liveData, no separate query needed.`
);

safePatch(TTA, "D5c: mutation → updateAgentSchedule",
  [
    `  const updateSchedule = trpc.timeTracking.updateCampaignSchedule.useMutation({`,
    `    onSuccess: () => { toast.success("Schedule saved"); utils.timeTracking.invalidate(); setShowScheduleEditor(false); },`,
    `    onError: (e: { message: string }) => toast.error(e.message),`,
    `  });`,
  ].join("\n"),
  [
    `  const updateAgentSched = trpc.timeTracking.updateAgentSchedule.useMutation({`,
    `    onSuccess: (d) => { toast.success(d.count + " agent(s) updated"); utils.timeTracking.invalidate(); setSelectedAgents(new Set()); },`,
    `    onError: (e: { message: string }) => toast.error(e.message),`,
    `  });`,
  ].join("\n")
);

safePatch(TTA, "D5d: remove schedule load logic",
  [
    `  // Load campaign schedule into form when selected`,
    `  const loadedScheduleRef = React.useRef<number | null>(null);`,
    `  if (campScheduleData && liveCampaignId !== loadedScheduleRef.current) {`,
    `    loadedScheduleRef.current = liveCampaignId;`,
    `    const s = campScheduleData.schedule as ScheduleForm | null;`,
    `    if (s) setScheduleForm(s);`,
    `    else setScheduleForm({ shiftStart: "09:00", shiftEnd: "17:00", gracePeriodMin: 5, breaks: [] });`,
    `  }`,
  ].join("\n"),
  `  // Per-agent schedules — template applied manually to selected agents.`
);

safePatch(TTA, "D5e: fix onChange (remove loadedScheduleRef)",
  `setLiveCampaignId(Number(e.target.value) || null); setShowScheduleEditor(false); loadedScheduleRef.current = null;`,
  `setLiveCampaignId(Number(e.target.value) || null); setShowScheduleEditor(false); setSelectedAgents(new Set());`
);

/* ═══════════════════════════════════════════════════════════════════ *
 *  D6  Client: schedule editor — agent selector + fix buttons        *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── D6: Schedule editor ─────────────────────────────────────\n");

safePatch(TTA, "D6a: button text",
  `{showScheduleEditor ? "Cancel" : (campScheduleData?.schedule ? "Edit Schedule" : "Configure Schedule")}`,
  `{showScheduleEditor ? "Cancel" : "Set Schedules"}`
);

// D6b: Replace save/remove with agent selector + apply — FIXED: Array.from() not spread
safePatch(TTA, "D6b: save → agent selector + apply",
  [
    `                <div className="flex gap-2">`,
    `                  <Button size="sm" onClick={() => updateSchedule.mutate({ campaignId: liveCampaignId, schedule: scheduleForm })} disabled={updateSchedule.isPending}>`,
    `                    {updateSchedule.isPending ? "Saving…" : "Save Schedule"}`,
    `                  </Button>`,
    `                  {campScheduleData?.schedule && (`,
    `                    <Button variant="destructive" size="sm" onClick={() => { if (confirm("Remove this campaign's schedule?")) updateSchedule.mutate({ campaignId: liveCampaignId, schedule: null }); }}>`,
    `                      Remove Schedule`,
    `                    </Button>`,
    `                  )}`,
    `                </div>`,
  ].join("\n"),
  [
    `                <hr className="my-2" />`,
    `                <div>`,
    `                  <div className="flex items-center justify-between mb-2">`,
    `                    <span className="text-xs font-medium">Apply to agents</span>`,
    `                    <label className="flex items-center gap-1.5 text-xs cursor-pointer">`,
    `                      <input type="checkbox" checked={liveData?.agents ? selectedAgents.size === (liveData.agents as Array<{traineeCode: string}>).length : false} onChange={e => { if (liveData?.agents) { if (e.target.checked) setSelectedAgents(new Set((liveData.agents as Array<{traineeCode: string}>).map(a => a.traineeCode))); else setSelectedAgents(new Set()); } }} />`,
    `                      Select all`,
    `                    </label>`,
    `                  </div>`,
    `                  <div className="max-h-48 overflow-y-auto border rounded p-2 space-y-1">`,
    `                    {(liveData?.agents as Array<{ traineeCode: string; fullName: string; jobTitle: string | null; hasSchedule: boolean }> ?? []).map(a => (`,
    `                      <label key={a.traineeCode} className="flex items-center gap-2 text-xs cursor-pointer hover:bg-muted/50 rounded px-1 py-0.5">`,
    `                        <input type="checkbox" checked={selectedAgents.has(a.traineeCode)} onChange={e => { const s = new Set(selectedAgents); if (e.target.checked) s.add(a.traineeCode); else s.delete(a.traineeCode); setSelectedAgents(s); }} />`,
    `                        <span className="font-medium">{a.fullName}</span>`,
    `                        <span className="text-muted-foreground">{a.traineeCode}{a.jobTitle ? " · " + a.jobTitle : ""}</span>`,
    `                        {a.hasSchedule && <span className="text-emerald-600 ml-auto">✓</span>}`,
    `                      </label>`,
    `                    ))}`,
    `                  </div>`,
    `                </div>`,
    `                <div className="flex gap-2 mt-2">`,
    `                  <Button size="sm" onClick={() => { if (selectedAgents.size === 0) { toast.error("Select at least one agent"); return; } updateAgentSched.mutate({ traineeCodes: Array.from(selectedAgents), schedule: scheduleForm }); }} disabled={updateAgentSched.isPending || selectedAgents.size === 0}>`,
    `                    {updateAgentSched.isPending ? "Applying…" : "Apply to " + selectedAgents.size + " Agent" + (selectedAgents.size !== 1 ? "s" : "")}`,
    `                  </Button>`,
    `                  <Button variant="outline" size="sm" onClick={() => { if (selectedAgents.size === 0) { toast.error("Select at least one agent"); return; } if (confirm("Clear schedule for " + selectedAgents.size + " agent(s)?")) updateAgentSched.mutate({ traineeCodes: Array.from(selectedAgents), schedule: null }); }}>`,
    `                    Clear Selected`,
    `                  </Button>`,
    `                </div>`,
  ].join("\n")
);

/* ═══════════════════════════════════════════════════════════════════ *
 *  D7  Client: schedule summary — FIXED: target Batch 22 code        *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── D7: Schedule summary ────────────────────────────────────\n");

safePatch(TTA, "D7: summary → agent count",
  [
    `          {campScheduleData?.schedule && !showScheduleEditor && liveCampaignId != null && (() => {`,
    `            const s = campScheduleData.schedule as ScheduleForm;`,
    `            return (`,
    `              <div className="text-xs text-muted-foreground mb-3 bg-muted/50 rounded px-3 py-1.5">`,
    `                <strong>Schedule:</strong> {s.shiftStart} – {s.shiftEnd} ET`,
    `                {s.breaks.length > 0 && <> · Breaks: {s.breaks.map(b => b.label + " " + b.start + "–" + b.end).join(", ")}</>}`,
    `                {" "}· Grace: {s.gracePeriodMin} min`,
    `              </div>`,
    `            );`,
    `          })()}`,
  ].join("\n"),
  [
    `          {liveData?.agents && !showScheduleEditor && liveCampaignId != null && (() => {`,
    `            const ag = liveData.agents as Array<{ hasSchedule: boolean }>;`,
    `            const ct = ag.filter(a => a.hasSchedule).length;`,
    `            if (ct === 0) return null;`,
    `            return (`,
    `              <div className="text-xs text-muted-foreground mb-3 bg-muted/50 rounded px-3 py-1.5">`,
    `                <strong>{ct}</strong> of {ag.length} agents have a schedule. Click <strong>Set Schedules</strong> to configure.`,
    `              </div>`,
    `            );`,
    `          })()}`,
  ].join("\n")
);

/* ═══════════════════════════════════════════════════════════════════ *
 *  D8  Client: no-schedule placeholder — FIXED: correct indentation  *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── D8: No-schedule placeholder ────────────────────────────\n");

// Note: 10-space indent before }) from Batch 22's template
safePatch(TTA, "D8: fix no-schedule condition",
  `          }) : liveCampaignId != null && !campScheduleData?.schedule ? (`,
  `          }) : liveCampaignId != null && !(liveData?.agents as Array<{ hasSchedule: boolean }> ?? []).some(a => a.hasSchedule) ? (`
);

safePatch(TTA, "D8b: no-schedule message",
  `                No schedule configured for this campaign. Click <strong>Configure Schedule</strong> to set shift times and break windows.`,
  `                No agent schedules set. Click <strong>Set Schedules</strong> to configure shift times and break windows.`
);

/* ═══════════════════════════════════════════════════════════════════ *
 *  D9  Client: live grid — hasSchedule + click handler               *
 * ═══════════════════════════════════════════════════════════════════ */
console.log("\n── D9: Live grid ──────────────────────────────────────────\n");

// D9a: LiveAgent type in the outer cast (the Array<{ ... }> type)
safePatch(TTA, "D9a: outer LiveAgent type",
  `breakScheduled: boolean; alerts: string[]; isOffDay: boolean }>`,
  `breakScheduled: boolean; alerts: string[]; isOffDay: boolean; hasSchedule: boolean }>`
);

// D9b: LiveAgent type INSIDE the IIFE
safePatch(TTA, "D9b: IIFE LiveAgent type",
  `type LiveAgent = { traineeCode: string; fullName: string; jobTitle: string | null; status: string; clockIn: number | null; clockOut: number | null; breakType: string | null; breakStart: number | null; breakScheduled: boolean; alerts: string[]; isOffDay: boolean };`,
  `type LiveAgent = { traineeCode: string; fullName: string; jobTitle: string | null; status: string; clockIn: number | null; clockOut: number | null; breakType: string | null; breakStart: number | null; breakScheduled: boolean; alerts: string[]; isOffDay: boolean; hasSchedule: boolean };`
);

// D9c: no-schedule hint in agent row
safePatch(TTA, "D9c: no-schedule hint",
  `                            <div className="text-[11px] text-muted-foreground font-mono">{a.traineeCode}{a.jobTitle ? " · " + a.jobTitle : ""}</div>`,
  `                            <div className="text-[11px] text-muted-foreground font-mono">{a.traineeCode}{a.jobTitle ? " · " + a.jobTitle : ""}{!a.hasSchedule ? " · no schedule" : ""}</div>`
);

// D9d: click agent row to select
safePatch(TTA, "D9d: click row to select",
  `                          <TableRow key={a.traineeCode} className={a.alerts.length > 0 ? "bg-red-50/40 dark:bg-red-950/10" : ""}>`,
  `                          <TableRow key={a.traineeCode} className={(a.alerts.length > 0 ? "bg-red-50/40 dark:bg-red-950/10 " : "") + "cursor-pointer hover:bg-muted/30"} onClick={() => { setShowScheduleEditor(true); setSelectedAgents(new Set([a.traineeCode])); }}>`
);

/* ═══════════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(60)}`);
console.log(`  Batch 22d v2:  ${ok} applied,  ${skipped} skipped`);
console.log(`${"═".repeat(60)}`);

if (skipped > 0) {
  console.log("\n⚠  Some patches were skipped. Review the warnings above.");
  process.exit(1);
}
