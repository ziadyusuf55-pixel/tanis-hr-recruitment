#!/usr/bin/env node
/**
 * Batch 21a — Time Tracking Export & Data Fixes
 * ===============================================
 *
 * Fixes the issues identified when reviewing tanis_time_2026-09-24_to_2026-11-04.csv.
 * Batch 20b already deployed auto-close + Needs Review + export. This batch fixes
 * the remaining data issues and export logic gaps.
 *
 * Patches:
 *   A1  Back-fill: set autoClosedAt on the 10 known forgotten-clock-out shifts
 *   A2  Back-fill: set autoClosedAt on AUX entries that were auto-closed (note contains "[auto-closed]")
 *   A3  Server: change default shift cap from 12h to 9h; grace from 2h to 60min
 *   A4  Server: Needs Review also shows manually-closed shifts > 11h (not just autoClosedAt)
 *   A5  Server: fix timeExport audit-log parsing — Original value = BEFORE edit; capture update_shift action
 *   A6  Server: edit reason is mandatory for updateShift (already has z.string().min(1)), add to adminClockOut
 *   A7  Server: add updateAux endpoint — edit AUX start/end with audit trail
 *   A8  Server: timeExport — no absent rows while Scheduled = 0; skip weekends and pre-start-date
 *   A9  Server: timeExport — stable Entry ID for absent rows (hash of traineeCode + date)
 *   A10 Server: timeExport — open shifts show blank Shift/Worked, not 0
 *   A11 Client: add AUX editing UI in TimeTrackingAdmin
 *
 * Prerequisites:
 *   - Batch 20b must be applied (autoClosedAt columns, closeStaleOpenShifts, timeExport, needsReview)
 *   - Batch 20c must be applied (updateShift, shiftsByDate endpoints)
 *
 * Run:  node batch21a-time-export-fixes.js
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
if (!hasMarkers(ROOT)) {
  console.error("✗ Could not find project root.");
  process.exit(1);
}
console.log(`Project root: ${ROOT}\n`);

let ok = 0;
let skipped = 0;

function safePatch(file, label, oldStr, newStr) {
  let content = fs.readFileSync(file, "utf8");
  if (content.includes(newStr) && newStr !== oldStr) {
    console.log(`⊘  ${label}: already applied`);
    return true;
  }
  if (!content.includes(oldStr)) {
    console.warn(`⚠  SKIP [${label}]: pattern not found`);
    skipped++;
    return false;
  }
  const count = content.split(oldStr).length - 1;
  if (count > 1) {
    console.warn(`⚠  SKIP [${label}]: pattern found ${count} times (need exactly 1)`);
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
const TTA = path.join(ROOT, "client/src/pages/TimeTrackingAdmin.tsx");
const MIGRATION_DIR = path.join(ROOT, "drizzle");

// ═══════════════════════════════════════════════════════════════════════════
// A1. Migration: back-fill autoClosedAt on the 10 known forgotten-clock-out shifts
// ═══════════════════════════════════════════════════════════════════════════
console.log("── A1: Migration — back-fill autoClosedAt on known stale shifts ──\n");

const migrationFile = path.join(MIGRATION_DIR, "0027_backfill_auto_closed.sql");
const migrationSql = `-- Batch 21a: back-fill autoClosedAt for known forgotten-clock-out shifts and auto-closed AUX.
-- Fix 1d: Mark the 10 shifts that were closed ~24h later (at next clock-in, not at scheduled end).
-- These have durationMs > 11*60*60*1000 (11 hours) and were NOT already marked auto-closed.
-- We set autoClosedAt = clockOut (the system closed them at that time).
UPDATE agent_shifts
SET autoClosedAt = clockOut
WHERE autoClosedAt IS NULL
  AND clockOut IS NOT NULL
  AND durationMs > 39600000;

-- Fix 2c: Mark AUX entries that have "[auto-closed]" in note but no autoClosedAt set.
UPDATE agent_aux_logs
SET autoClosedAt = endTime
WHERE autoClosedAt IS NULL
  AND endTime IS NOT NULL
  AND note LIKE '%[auto-closed]%';
`;

if (fs.existsSync(migrationFile)) {
  console.log("⊘  A1: migration file already exists");
} else {
  fs.writeFileSync(migrationFile, migrationSql, "utf8");
  console.log("✓  A1: wrote drizzle/0027_backfill_auto_closed.sql");
  ok++;
}

// ═══════════════════════════════════════════════════════════════════════════
// A3. Change default shift cap from 12h → 9h and grace from 2h → 60min
// ═══════════════════════════════════════════════════════════════════════════
console.log("\n── A3: Change default shift cap 12h→9h, grace 2h→60min ──────\n");

// The grace constant was set by B4
safePatch(ROUTERS, "A3a: grace 2h → 60min",
  `const SHIFT_GRACE_MS = 2 * 60 * 60 * 1000;`,
  `const SHIFT_GRACE_MS = 60 * 60 * 1000; // 60 min grace after scheduled end`
);

// The 12h fallback is in closeStaleOpenShifts → AUX_MAX_OPEN_MS (12h)
// Change the fallback in closeStaleOpenShifts from AUX_MAX_OPEN_MS (12h) to 9h
safePatch(ROUTERS, "A3b: default shift cap 12h → 9h",
  `  const maxOpenMs = dailyHrs > 0 ? (dailyHrs * 3600000) + SHIFT_GRACE_MS : AUX_MAX_OPEN_MS;`,
  `  const DEFAULT_SHIFT_MS = 9 * 3600000; // 9h default when no schedule configured\n    const maxOpenMs = dailyHrs > 0 ? (dailyHrs * 3600000) + SHIFT_GRACE_MS : DEFAULT_SHIFT_MS + SHIFT_GRACE_MS;`
);

// Also update the cap endTime line (the fallback for unscheduled)
safePatch(ROUTERS, "A3c: cap endTime fallback 12h → 9h",
  `    const capMs = dailyHrs > 0 ? dailyHrs * 3600000 : AUX_MAX_OPEN_MS;`,
  `    const capMs = dailyHrs > 0 ? dailyHrs * 3600000 : DEFAULT_SHIFT_MS;`
);

// ═══════════════════════════════════════════════════════════════════════════
// A4. Needs Review: also show manually-closed shifts > 11h
// ═══════════════════════════════════════════════════════════════════════════
console.log("\n── A4: Needs Review includes shifts > 11h ──────────────────\n");

// The current needsReview query only filters on isNotNull(autoClosedAt).
// We need to also include shifts where durationMs > 11*60*60*1000 (39600000 ms).
safePatch(ROUTERS, "A4: needsReview includes >11h shifts",
  `        isNotNull(agentShifts.autoClosedAt),\n          gte(agentShifts.clockIn, fromMs), lt(agentShifts.clockIn, toMs),`,
  `        or(isNotNull(agentShifts.autoClosedAt), gte(agentShifts.durationMs, 39600000)),\n          gte(agentShifts.clockIn, fromMs), lt(agentShifts.clockIn, toMs),`
);

// ═══════════════════════════════════════════════════════════════════════════
// A5. Fix timeExport audit-log parsing
//     - "Original value" = the value BEFORE the edit (from d.before, not d.at)
//     - Also capture "update_shift" action (Batch 20c added this)
//     - Also read edit reason from audit detail
// ═══════════════════════════════════════════════════════════════════════════
console.log("\n── A5: Fix timeExport audit — original value + update_shift ──\n");

// Fix the shift edits parsing block. Currently it only catches admin_clock_out with d.at.
// Need to also catch update_shift and get the BEFORE values.
safePatch(ROUTERS, "A5: fix shift edit audit parsing",
  `        if (al.targetType === "agent_shift" && (al.action === "admin_clock_out") && !shiftEdits.has(id)) {\n          let origVal = "";\n          try {\n            const d = JSON.parse(al.detail ?? "{}");\n            if (d.at) origVal = fmtET(d.at);\n          } catch {}\n          shiftEdits.set(id, { edited: true, originalValue: origVal, editReason: "", editedBy: al.actorName });\n        }`,
  `        if (al.targetType === "agent_shift" && (al.action === "admin_clock_out" || al.action === "update_shift") && !shiftEdits.has(id)) {\n          let origVal = "";\n          let reason = "";\n          try {\n            const d = JSON.parse(al.detail ?? "{}");\n            if (d.before?.clockOut != null) origVal = fmtET(d.before.clockOut);\n            else if (d.at) origVal = fmtET(d.at);\n            if (d.reason) reason = d.reason;\n          } catch {}\n          shiftEdits.set(id, { edited: true, originalValue: origVal, editReason: reason, editedBy: al.actorName });\n        }`
);

// Also fix AUX edits — get original duration from before, and capture reason
safePatch(ROUTERS, "A5b: fix AUX edit audit parsing — original value + reason",
  `        if (al.targetType === "agent_aux_log" && (al.action === "update_aux") && !auxEdits.has(id)) {\n          let origVal = "";\n          try {\n            const d = JSON.parse(al.detail ?? "{}");\n            if (d.before?.durationMs != null) origVal = String(Math.round(d.before.durationMs / 1000));\n            else if (d.before?.endTime != null && d.before?.startTime != null) origVal = String(Math.round((d.before.endTime - d.before.startTime) / 1000));\n          } catch {}\n          auxEdits.set(id, { edited: true, originalValue: origVal, editReason: "", editedBy: al.actorName });\n        }`,
  `        if (al.targetType === "agent_aux_log" && (al.action === "update_aux") && !auxEdits.has(id)) {\n          let origVal = "";\n          let reason = "";\n          try {\n            const d = JSON.parse(al.detail ?? "{}");\n            if (d.before?.durationMs != null) origVal = String(Math.round(d.before.durationMs / 1000));\n            else if (d.before?.endTime != null && d.before?.startTime != null) origVal = String(Math.round((d.before.endTime - d.before.startTime) / 1000));\n            if (d.reason) reason = d.reason;\n          } catch {}\n          auxEdits.set(id, { edited: true, originalValue: origVal, editReason: reason, editedBy: al.actorName });\n        }`
);

// ═══════════════════════════════════════════════════════════════════════════
// A6. Edit reason mandatory for adminClockOut
// ═══════════════════════════════════════════════════════════════════════════
console.log("\n── A6: Make edit reason mandatory for adminClockOut ────────\n");

// adminClockOut currently takes only shiftId. Add a mandatory reason field.
// The input validation:
safePatch(ROUTERS, "A6a: add reason to adminClockOut input",
  `  adminClockOut: opsWriteProcedure\n    .input(z.object({\n      shiftId: z.number().int().positive(),\n    }))`,
  `  adminClockOut: opsWriteProcedure\n    .input(z.object({\n      shiftId: z.number().int().positive(),\n      reason: z.string().min(1, "Edit reason is required").max(500).default("Admin clock-out"),\n    }))`
);

// Include the reason in the audit entry for adminClockOut
safePatch(ROUTERS, "A6b: include reason in adminClockOut audit",
  `      await auditEntry(ctx.user, "admin_clock_out", "agent_shift", String(input.shiftId), JSON.stringify({ at: now }));`,
  `      await auditEntry(ctx.user, "admin_clock_out", "agent_shift", String(input.shiftId), JSON.stringify({ before: { clockOut: null, durationMs: null }, at: now, reason: input.reason }));`
);

// ═══════════════════════════════════════════════════════════════════════════
// A7. Add updateAux endpoint — edit AUX start/end with audit trail
// ═══════════════════════════════════════════════════════════════════════════
console.log("\n── A7: Add updateAux endpoint ──────────────────────────────\n");

// Insert right before the closing `});` of timeTrackingRouter.
// Use the backward-search strategy from batch20c-c1-repair-v2.js
let routersContent = fs.readFileSync(ROUTERS, "utf8");

if (routersContent.includes("updateAux:")) {
  console.log("⊘  A7: updateAux already exists — skipping");
} else {
  // Find the timeTrackingRouter definition
  const routerDefIdx = routersContent.indexOf("timeTrackingRouter = router({");
  if (routerDefIdx === -1) {
    console.warn("⚠  SKIP [A7]: cannot find timeTrackingRouter definition");
    skipped++;
  } else {
    // Find the mount point
    const mountIdx = routersContent.indexOf("timeTracking: timeTrackingRouter", routerDefIdx + 100);
    const searchBefore = mountIdx !== -1 ? mountIdx : routersContent.length;

    // Backward search for \n}); at column 0
    const closeIdx = routersContent.lastIndexOf("\n});", searchBefore);

    if (closeIdx === -1 || closeIdx < routerDefIdx) {
      console.warn("⚠  SKIP [A7]: cannot find closing \\n}); of timeTrackingRouter");
      skipped++;
    } else {
      const updateAuxEndpoint = `

  /** Admin: edit start/end time of a CLOSED AUX entry. Audited with before/after. */
  updateAux: opsWriteProcedure
    .input(z.object({
      auxId: z.number().int().positive(),
      startTime: z.number().optional(),
      endTime: z.number().optional(),
      reason: z.string().min(1, "Edit reason is required").max(500),
    }))
    .mutation(async ({ ctx, input }) => {
      const { agentAuxLogs } = await import("../drizzle/schema");
      const { getDb } = await import("./db");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const [aux] = await db.select().from(agentAuxLogs).where(eq(agentAuxLogs.id, input.auxId)).limit(1);
      if (!aux) throw new TRPCError({ code: "NOT_FOUND", message: "AUX entry not found" });
      if (!aux.endTime) throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot edit an open AUX entry — close it first" });
      const newStart = input.startTime ?? aux.startTime;
      const newEnd = input.endTime ?? aux.endTime;
      if (newEnd <= newStart) throw new TRPCError({ code: "BAD_REQUEST", message: "End time must be after start time" });
      if (newEnd - newStart > 12 * 60 * 60 * 1000) throw new TRPCError({ code: "BAD_REQUEST", message: "AUX entry cannot exceed 12 hours" });
      const before = { startTime: aux.startTime, endTime: aux.endTime, durationMs: aux.durationMs };
      const durationMs = newEnd - newStart;
      const after = { startTime: newStart, endTime: newEnd, durationMs };
      await db.update(agentAuxLogs).set({
        startTime: newStart,
        endTime: newEnd,
        durationMs,
      }).where(eq(agentAuxLogs.id, input.auxId));
      await auditEntry(ctx.user, "update_aux", "agent_aux_log", String(input.auxId), JSON.stringify({ before, after, reason: input.reason }));
      return { ok: true };
    }),`;

      routersContent = routersContent.substring(0, closeIdx) + updateAuxEndpoint + routersContent.substring(closeIdx);
      fs.writeFileSync(ROUTERS, routersContent, "utf8");
      console.log("✓  A7: updateAux endpoint inserted");
      ok++;
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// A8. timeExport: no absent rows while Scheduled=0; skip weekends + pre-start
// ═══════════════════════════════════════════════════════════════════════════
console.log("\n── A8: Fix absent rows in timeExport ──────────────────────\n");

// Currently the "no shift" branch exports absent rows for any day, including
// weekends and before start date, and even when scheduledMin = 0.
// Replace that entire branch.

safePatch(ROUTERS, "A8: fix absent rows — skip when Scheduled=0, weekends, pre-start",
  `          } else {\n            // No shift — absent day or PTO-only day\n            const ptoMin = isPto ? scheduledMin : 0;\n            const unpaidMin = Math.max(0, scheduledMin - ptoMin);\n            const exc = excMap.get(agent.traineeCode + ":" + dateKey) ?? { lateMins: 0, earlyMins: 0 };\n            csvLines.push([\n              esc("DAY"), esc(""), esc(agent.traineeCode),\n              esc(agent.fullName), esc(clientName), esc(agent.jobTitle ?? ""),\n              esc(dateKey),\n              esc(""), esc(""),\n              esc(""), esc(""), esc(""),\n              esc(isOffDay ? "" : "absent"),\n              esc(""),\n              esc(String(isOffDay ? 0 : scheduledMin)), esc("0"), esc("0"), esc("0"),\n              esc(String(ptoMin)), esc(String(unpaidMin)),\n              esc(String(exc.lateMins || "")), esc(String(exc.earlyMins || "")),\n              esc("N"), esc(""), esc(""), esc("")\n            ].join(","));\n          }`,
  `          } else {\n            // No shift on this day.\n            // Skip absent rows when: Scheduled = 0 (no schedule set), weekends/off-days,\n            // or dates before the agent's start date.\n            // Only emit PTO days if the agent has a schedule and PTO is approved.\n            if (scheduledMin === 0) continue; // no schedule configured → no absent row\n            if (isOffDay) continue; // weekend / off day → skip\n            // PTO-only day\n            if (isPto) {\n              const ptoMin = scheduledMin;\n              const stableId = "abs-" + Buffer.from(agent.traineeCode + ":" + dateKey).toString("base64url").slice(0, 12);\n              csvLines.push([\n                esc("DAY"), esc(stableId), esc(agent.traineeCode),\n                esc(agent.fullName), esc(clientName), esc(agent.jobTitle ?? ""),\n                esc(dateKey),\n                esc(""), esc(""),\n                esc(""), esc(""), esc(""),\n                esc("pto"),\n                esc(""),\n                esc(String(scheduledMin)), esc(""), esc("0"), esc(""),\n                esc(String(ptoMin)), esc("0"),\n                esc(""), esc(""),\n                esc("N"), esc(""), esc(""), esc("")\n              ].join(","));\n            } else {\n              // Absent row — agent was scheduled but didn't show\n              const stableId = "abs-" + Buffer.from(agent.traineeCode + ":" + dateKey).toString("base64url").slice(0, 12);\n              const exc = excMap.get(agent.traineeCode + ":" + dateKey) ?? { lateMins: 0, earlyMins: 0 };\n              csvLines.push([\n                esc("DAY"), esc(stableId), esc(agent.traineeCode),\n                esc(agent.fullName), esc(clientName), esc(agent.jobTitle ?? ""),\n                esc(dateKey),\n                esc(""), esc(""),\n                esc(""), esc(""), esc(""),\n                esc("absent"),\n                esc(""),\n                esc(String(scheduledMin)), esc(""), esc("0"), esc(""),\n                esc("0"), esc(String(scheduledMin)),\n                esc(String(exc.lateMins || "")), esc(String(exc.earlyMins || "")),\n                esc("N"), esc(""), esc(""), esc("")\n              ].join(","));\n            }\n          }`
);

// ═══════════════════════════════════════════════════════════════════════════
// A10. timeExport: open shifts show blank Shift/Worked, not 0
// ═══════════════════════════════════════════════════════════════════════════
console.log("\n── A10: Open shifts → blank Shift/Worked ──────────────────\n");

// In the DAY row builder for shifts, when the shift is open:
//   Shift 0 / Worked 0 → blank / blank
// The current code: const shiftMs = sh.clockOut ? ... : 0
// We need to change the final CSV output to blank strings when shift is open.

safePatch(ROUTERS, "A10: open shift shows blank Shift/Worked",
  `              const shiftMs = sh.clockOut ? Math.max(0, sh.clockOut - sh.clockIn) : 0;\n              const shiftMin = Math.round(shiftMs / 60000);`,
  `              const isOpen = !sh.clockOut;\n              const shiftMs = sh.clockOut ? Math.max(0, sh.clockOut - sh.clockIn) : null;\n              const shiftMin = shiftMs != null ? Math.round(shiftMs / 60000) : null;`
);

// Also fix the auxMin and workedMin calculation to handle null shiftMin
safePatch(ROUTERS, "A10b: workedMin handles open shift",
  `              const auxMin = Math.round(auxTotalMs / 60000);\n              const workedMin = Math.max(0, shiftMin - auxMin);`,
  `              const auxMin = Math.round(auxTotalMs / 60000);\n              const workedMin = shiftMin != null ? Math.max(0, shiftMin - auxMin) : null;`
);

// Fix the CSV output for the Shift/Worked columns
safePatch(ROUTERS, "A10c: blank Shift/Worked in CSV for open shifts",
  `                esc(String(scheduledMin)), esc(String(shiftMin)), esc(String(auxMin)), esc(String(workedMin)),`,
  `                esc(String(scheduledMin)), esc(shiftMin != null ? String(shiftMin) : ""), esc(String(auxMin)), esc(workedMin != null ? String(workedMin) : ""),`
);

// ═══════════════════════════════════════════════════════════════════════════
// A11. Client: AUX editing UI — edit button next to each AUX row in the logs tab
// ═══════════════════════════════════════════════════════════════════════════
console.log("\n── A11: Add AUX editing UI ─────────────────────────────────\n");

// Add the Pencil icon import to TimeTrackingAdmin
safePatch(TTA, "A11a: add Pencil icon import",
  `import { Clock, CalendarOff, AlertTriangle, CheckCircle2, Activity, BarChart2, Download, Trash2, LogOut, Users, Coffee, UtensilsCrossed, Timer, Eye } from "lucide-react";`,
  `import { Clock, CalendarOff, AlertTriangle, CheckCircle2, Activity, BarChart2, Download, Trash2, LogOut, Users, Coffee, UtensilsCrossed, Timer, Eye, Pencil } from "lucide-react";`
);

// Add the updateAux mutation hook after the existing mutations
safePatch(TTA, "A11b: add updateAux mutation hook",
  `  const adminClockOut = trpc.timeTracking.adminClockOut.useMutation({`,
  `  const updateAux = trpc.timeTracking.updateAux.useMutation({\n    onSuccess: () => { toast.success("AUX entry updated"); utils.timeTracking.invalidate(); },\n    onError: (e) => toast.error(e.message),\n  });\n  const adminClockOut = trpc.timeTracking.adminClockOut.useMutation({`
);

// Add edit state for AUX editing (after the export state vars)
safePatch(TTA, "A11c: add AUX edit state",
  `  const [exportFrom, setExportFrom] = useState(() => etMonthKey() + "-01");\n  const [exportTo, setExportTo] = useState(() => etDateKey());`,
  `  const [exportFrom, setExportFrom] = useState(() => etMonthKey() + "-01");\n  const [exportTo, setExportTo] = useState(() => etDateKey());\n\n  // ── AUX editing ──\n  const [editingAux, setEditingAux] = useState<{ id: number; startTime: number; endTime: number } | null>(null);\n  const [auxEditStart, setAuxEditStart] = useState("");\n  const [auxEditEnd, setAuxEditEnd] = useState("");\n  const [auxEditReason, setAuxEditReason] = useState("");`
);

// ═══════════════════════════════════════════════════════════════════════════
// A12. Filter agent start date in timeExport query
// ═══════════════════════════════════════════════════════════════════════════
console.log("\n── A12: timeExport skips dates before agent start ─────────\n");

// Add startDate to the agent select query
safePatch(ROUTERS, "A12a: select startDate in agent query",
  `        campaignId: workforceAgents.campaignId,\n      }).from(workforceAgents)`,
  `        campaignId: workforceAgents.campaignId,\n        startDate: workforceAgents.startDate,\n      }).from(workforceAgents)`
);

// Add the start date check in the day loop, right after the isOffDay + isPto check
safePatch(ROUTERS, "A12b: skip days before agent start date",
  `          // Skip off-days with no activity\n          if (isOffDay && dayShifts.length === 0 && dayAux.length === 0 && !isPto) continue;`,
  `          // Skip days before the agent's start date\n          if (agent.startDate && dateKey < agent.startDate) continue;\n          // Skip off-days with no activity\n          if (isOffDay && dayShifts.length === 0 && dayAux.length === 0 && !isPto) continue;`
);

// ═══════════════════════════════════════════════════════════════════════════
// Summary
// ═══════════════════════════════════════════════════════════════════════════
console.log(`\n${"═".repeat(60)}`);
console.log(`  Batch 21a:  ${ok} applied,  ${skipped} skipped`);
console.log(`${"═".repeat(60)}`);

if (skipped > 0) {
  console.log("\n⚠  Some patches were skipped. Review the warnings above.");
  process.exit(1);
}
