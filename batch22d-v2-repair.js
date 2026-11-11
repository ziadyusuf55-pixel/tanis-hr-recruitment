#!/usr/bin/env node
/**
 * Batch 22d v2 — Repair (v2)
 * ============================
 * Run AFTER batch22d-v2-per-agent-schedule.js.
 * Fixes 3 remaining issues:
 *   - D4d: hasSchedule in return (correct 10/8-space indentation)
 *   - D4f: two early returns with schedule: null
 *   - D8:  campScheduleData reference (IIFE `})()` pattern)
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

let ok = 0;
const ROUTERS = path.join(ROOT, "server/routers.ts");
const TTA = path.join(ROOT, "client/src/pages/TimeTrackingAdmin.tsx");

/* ── D4d: Add hasSchedule to agent return — correct indentation ── */
console.log("── D4d: hasSchedule in agent return ──────────────────────\n");
{
  let content = fs.readFileSync(ROUTERS, "utf8");
  // Inside .map() the return is indented 10 spaces for properties, 8 for };
  const oldRet = `          breakType, breakStart, breakScheduled, alerts, isOffDay,\n        };`;
  const newRet = `          breakType, breakStart, breakScheduled, alerts, isOffDay,\n          hasSchedule: schedule != null,\n        };`;

  if (content.includes(newRet)) {
    console.log("⊘  D4d: already applied");
  } else if (!content.includes(oldRet)) {
    // Fallback: programmatic — find the return block in liveOperations
    console.log("   D4d: exact pattern not found, trying programmatic...");
    const liveIdx = content.indexOf("liveOperations:");
    if (liveIdx !== -1) {
      // Find "breakType, breakStart, breakScheduled, alerts, isOffDay," after liveIdx
      const bpIdx = content.indexOf("breakType, breakStart, breakScheduled, alerts, isOffDay,", liveIdx);
      if (bpIdx !== -1 && bpIdx - liveIdx < 8000) {
        const lineEnd = content.indexOf("\n", bpIdx);
        const nextLine = content.indexOf("\n", lineEnd + 1);
        const closingLine = content.substring(lineEnd + 1, nextLine);
        // Get indentation of the breakType line
        const bpLineStart = content.lastIndexOf("\n", bpIdx) + 1;
        const indent = content.substring(bpLineStart, bpIdx).match(/^(\s*)/)[0];
        // Insert hasSchedule before the closing };
        content = content.substring(0, lineEnd) + "\n" + indent + "hasSchedule: schedule != null," + content.substring(lineEnd);
        fs.writeFileSync(ROUTERS, content, "utf8");
        console.log("✓  D4d: added hasSchedule (programmatic, indent: " + indent.length + ")");
        ok++;
      } else {
        console.warn("⚠  D4d: breakType line not found in liveOperations");
      }
    }
  } else {
    content = content.replace(oldRet, newRet);
    fs.writeFileSync(ROUTERS, content, "utf8");
    console.log("✓  D4d: added hasSchedule (exact match)");
    ok++;
  }
}

/* ── D4f: Fix both early returns in liveOperations ──────────────── */
console.log("\n── D4f: Fix early returns ─────────────────────────────────\n");
{
  let content = fs.readFileSync(ROUTERS, "utf8");
  const liveIdx = content.indexOf("liveOperations:");
  if (liveIdx === -1) {
    console.warn("⚠  liveOperations not found");
  } else {
    const afterLive = content.indexOf("\n  /*", liveIdx + 100);
    const routerClose = content.indexOf("\n});", liveIdx);
    const liveEnd = afterLive !== -1 && afterLive < routerClose ? afterLive : routerClose;

    let block = content.substring(liveIdx, liveEnd);
    const oldReturn = 'return { agents: [], schedule: null, campaignName: "" };';
    const newReturn = 'return { agents: [], campaignName: "", now: Date.now(), nowET: "" };';
    const count = block.split(oldReturn).length - 1;

    if (count === 0) {
      console.log("⊘  D4f: early returns already fixed");
    } else {
      block = block.split(oldReturn).join(newReturn);
      content = content.substring(0, liveIdx) + block + content.substring(liveEnd);
      fs.writeFileSync(ROUTERS, content, "utf8");
      console.log(`✓  D4f: fixed ${count} early return(s)`);
      ok++;
    }
  }
}

/* ── D8: Fix campScheduleData reference ─────────────────────────── */
console.log("\n── D8: Fix campScheduleData ────────────────────────────────\n");
{
  let content = fs.readFileSync(TTA, "utf8");
  const oldPat = `})() : liveCampaignId != null && !campScheduleData?.schedule ? (`;
  const newPat = `})() : liveCampaignId != null && !(liveData?.agents as Array<{ hasSchedule: boolean }> ?? []).some(a => a.hasSchedule) ? (`;

  if (content.includes(oldPat)) {
    content = content.replace(oldPat, newPat);
    fs.writeFileSync(TTA, content, "utf8");
    console.log("✓  D8: fixed (exact match)");
    ok++;
  } else if (content.includes("campScheduleData")) {
    // Fallback: replace all remaining campScheduleData?.schedule references
    content = content.replace(
      /!campScheduleData\?\.schedule/g,
      `!(liveData?.agents as Array<{ hasSchedule: boolean }> ?? []).some(a => a.hasSchedule)`
    );
    fs.writeFileSync(TTA, content, "utf8");
    console.log("✓  D8: fixed (regex fallback)");
    ok++;
  } else {
    console.log("⊘  D8: campScheduleData already removed");
  }
}

/* ═══════════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(60)}`);
console.log(`  Repair:  ${ok} applied`);
console.log(`${"═".repeat(60)}`);
