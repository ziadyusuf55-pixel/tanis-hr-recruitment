#!/usr/bin/env node
/**
 * Batch 23 — Repair v4
 * Run AFTER batch23-quantum-features.js.
 * Fixes:
 *   A1a: campaignId guard — keep schema optional (callers pass number|undefined),
 *        add runtime throw inside the handler instead. No TS errors in callers.
 *   C:   move agentSchedule before alarm query.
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
  for (const s of subs) { if (hasMarkers(path.join(ROOT, s))) { ROOT = path.join(ROOT, s); break; } }
}
if (!hasMarkers(ROOT)) { console.error("✗ Could not find project root."); process.exit(1); }
console.log(`Project root: ${ROOT}\n`);

let ok = 0;

const ROUTERS = path.join(ROOT, "server/routers.ts");
const AGENT_PORTAL = path.join(ROOT, "client/src/pages/AgentPortal.tsx");

/* ── A1a: runtime campaignId guard in workforce.create handler ──── */
console.log("── A1a: campaignId runtime guard ──────────────────────────\n");
{
  let content = fs.readFileSync(ROUTERS, "utf8");

  // Find the create handler by its unique comment
  const guardComment = "// ── Trainee Code Reuse Guard";
  const guardIdx = content.indexOf(guardComment);

  if (guardIdx === -1) {
    console.warn("⚠  A1a: could not find Trainee Code Reuse Guard");
  } else if (content.includes("Campaign is required when adding an agent")) {
    console.log("⊘  A1a: already applied");
  } else {
    // Insert the campaignId check just before the trainee code guard
    const insertion = `      // ── Campaign Required Guard ──────────────────────────────────────────\n      if (!input.campaignId) throw new TRPCError({ code: "BAD_REQUEST", message: "Campaign is required when adding an agent" });\n\n      `;
    content = content.substring(0, guardIdx) + insertion + content.substring(guardIdx);
    fs.writeFileSync(ROUTERS, content, "utf8");
    console.log("✓  A1a: added runtime campaignId guard in create handler");
    ok++;
  }
}

/* ── C: move agentSchedule before alarm query ─────────────────── */
console.log("\n── C: Fix agentSchedule declaration order ────────────────\n");
{
  let content = fs.readFileSync(AGENT_PORTAL, "utf8");
  const schedDecl = `  const agentSchedule = (auxAccess as { schedule?: { shiftStart: string; shiftEnd: string; gracePeriodMin?: number } } | undefined)?.schedule ?? null;`;

  if (content.includes(schedDecl)) {
    content = content.replace(schedDecl + "\n", "");
    const alarmLine = `  const { data: alarmShift }`;
    const alarmIdx = content.indexOf(alarmLine);
    if (alarmIdx !== -1) {
      content = content.substring(0, alarmIdx) + schedDecl + "\n" + content.substring(alarmIdx);
      fs.writeFileSync(AGENT_PORTAL, content, "utf8");
      console.log("✓  C: moved agentSchedule before alarm query");
      ok++;
    } else {
      const headerLine = `  const { data: headerAuxLogs`;
      const headerIdx = content.indexOf(headerLine);
      if (headerIdx !== -1) {
        const lineEnd = content.indexOf("\n", headerIdx);
        content = content.substring(0, lineEnd + 1) + schedDecl + "\n" + content.substring(lineEnd + 1);
        fs.writeFileSync(AGENT_PORTAL, content, "utf8");
        console.log("✓  C: moved agentSchedule (fallback)");
        ok++;
      }
    }
  } else {
    console.log("⊘  C: already fixed");
  }
}

/* ═══════════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(60)}`);
console.log(`  Repair v4:  ${ok} applied`);
console.log(`${"═".repeat(60)}`);
