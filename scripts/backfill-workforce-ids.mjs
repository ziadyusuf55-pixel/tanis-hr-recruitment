#!/usr/bin/env node
/**
 * Batch 6 item 13 — attribute existing history rows to their immutable owner (workforce_agents.id).
 *
 * SAFE BY DESIGN
 *   - Only fills `workforceAgentId` where it is NULL; never changes CRDTS or any other column.
 *   - Resumable: re-running skips rows already attributed; stop it at any time.
 *   - Batched (default 500 rows) so no long locks.
 *   - Conservative: a row is attributed only when exactly ONE owner is possible. Ambiguous rows stay NULL
 *     and are counted in the report (they keep the legacy CRDTS-based behaviour).
 *
 * RULES
 *   trainee-code tables: the agent with that code — unless the row predates that agent's record
 *     (the code may have been freed and reassigned), then ambiguous.
 *   CRDTS tables:
 *     - archived label "114070 (2)": the one agent whose crdts field holds that exact label;
 *     - bare id(s): if no crdts_archive entry exists for the id, the one agent holding it (two or
 *       more holders → ambiguous); if the id was reused (archive entry), decided by the PERIOD the
 *       row covers (its date / month / cycleKey — not when it was inserted): entirely before the
 *       hand-over → previous holder; entirely after → current holder; straddling → ambiguous.
 *
 * USAGE
 *   node scripts/backfill-workforce-ids.mjs --dry-run          report only (no writes)
 *   node scripts/backfill-workforce-ids.mjs                    attribute
 *   node scripts/backfill-workforce-ids.mjs --table payroll_records --batch 200
 * Needs DATABASE_URL.
 */
import mysql from "mysql2/promise";
import * as dotenv from "dotenv";
dotenv.config();

const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const argVal = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const ONLY = argVal("--table");
const BATCH = Math.max(1, Math.min(5000, Number(argVal("--batch") ?? 500)));
const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is not set"); process.exit(1); }

const CODE_TABLES = {
  leave_requests: "createdAt", agent_shifts: "clockIn", agent_aux_logs: "startTime",
  agent_advances: "createdAt", attendance_exceptions: "createdAt",
};
const CRDTS_TABLES = [
  "payroll_records", "payroll_adjustments", "commissions", "commission_leaderboard", "trainer_salaries",
  "cycle_stats", "cycle_deductions", "cycle_ot", "agent_violations", "quality_log", "adherence_log",
  "coaching_sessions", "client_logouts", "agent_performance", "agent_quality_flags",
];

const ids = (v) => String(v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const TERMINAL = new Set(["resigned", "terminated", "blacklisted"]);

const conn = await mysql.createConnection({ uri: url });
const db = (await conn.query("SELECT DATABASE() AS d"))[0][0].d;

async function columns(table) {
  const [rows] = await conn.query("SELECT COLUMN_NAME c, DATA_TYPE t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?", [db, table]);
  return new Map(rows.map((r) => [r.c, String(r.t).toLowerCase()]));
}
function msExpr(col, type) {
  if (!type) return "NULL";
  return ["timestamp", "datetime", "date"].includes(type) ? `UNIX_TIMESTAMP(\`${col}\`) * 1000` : `\`${col}\``;
}

// ── Roster + reuse timeline ──────────────────────────────────────────────────
const waCols = await columns("workforce_agents");
const [roster] = await conn.query(`SELECT id, traineeCode, crdts, agentStatus, ${msExpr("createdAt", waCols.get("createdAt"))} AS createdMs FROM workforce_agents`);
const byCode = new Map();
for (const a of roster) { if (!byCode.has(a.traineeCode)) byCode.set(a.traineeCode, []); byCode.get(a.traineeCode).push(a); }
const byLabel = new Map();   // exact crdts entry → agents
for (const a of roster) for (const e of ids(a.crdts)) { if (!byLabel.has(e)) byLabel.set(e, []); byLabel.get(e).push(a); }
let archive = [];
try { [archive] = await conn.query("SELECT crdts, previousAgentId, newAgentId, archivedAt FROM crdts_archive ORDER BY archivedAt"); } catch { archive = []; }
const archiveById = new Map();
for (const r of archive) for (const e of ids(r.crdts)) { const k = e.replace(/\s*\(\d+\)\s*$/, ""); if (!archiveById.has(k)) archiveById.set(k, []); archiveById.get(k).push(r); }

function ownerForCode(code, whenMs) {
  const list = byCode.get(code) ?? [];
  if (list.length !== 1) return null;
  const a = list[0];
  if (whenMs != null && a.createdMs != null && Number(whenMs) < Number(a.createdMs) - 86_400_000) return null; // predates holder
  return a.id;
}
/** [start,end) of the period a row covers: YYYY-MM-DD = that day; YYYY-MM = the 26th→25th pay cycle. */
function periodSpan(key, createdMs) {
  const k = String(key ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(k)) { const s = Date.parse(`${k}T00:00:00Z`); return { start: s, end: s + 86_400_000 }; }
  if (/^\d{4}-\d{2}$/.test(k)) { const [y, m] = k.split("-").map(Number); return { start: Date.UTC(y, m - 2, 26), end: Date.UTC(y, m - 1, 26) }; }
  if (createdMs != null && Number.isFinite(Number(createdMs))) return { start: Number(createdMs), end: Number(createdMs) + 1 };
  return null;
}
function ownerForCrdts(value, period) {
  const entries = ids(value);
  if (!entries.length) return null;
  const owners = new Set();
  for (const e of entries) {
    if (/\(\d+\)\s*$/.test(e)) {                       // archived label: exact holder only
      const h = byLabel.get(e) ?? [];
      if (h.length !== 1) return null;
      owners.add(h[0].id);
      continue;
    }
    const holders = byLabel.get(e) ?? [];
    const reuse = archiveById.get(e) ?? [];
    if (!reuse.length) {
      if (holders.length !== 1) return null;   // several holders and no timeline → never guess
      owners.add(holders[0].id);
      continue;
    }
    if (!period) return null;
    const sorted = reuse.slice().sort((x, y) => Number(x.archivedAt) - Number(y.archivedAt));
    const before = sorted.find((r) => period.end <= Number(r.archivedAt));
    if (before) { if (before.previousAgentId == null) return null; owners.add(before.previousAgentId); continue; }
    if (period.start >= Number(sorted[sorted.length - 1].archivedAt) && holders.length === 1) { owners.add(holders[0].id); continue; }
    return null; // straddles a hand-over
  }
  return owners.size === 1 ? [...owners][0] : null;
}

// ── Per-table pass ───────────────────────────────────────────────────────────
const report = [];
const tables = [...Object.keys(CODE_TABLES), ...CRDTS_TABLES].filter((t) => !ONLY || t === ONLY);
for (const table of tables) {
  const cols = await columns(table);
  if (!cols.size) { report.push({ table, note: "table missing" }); continue; }
  if (!cols.has("workforceAgentId")) { report.push({ table, note: "run migration 0030 first" }); continue; }
  const isCode = table in CODE_TABLES;
  const keyCol = isCode ? "traineeCode" : "crdts";
  if (!cols.has(keyCol)) { report.push({ table, note: `no ${keyCol} column` }); continue; }
  const timeCol = isCode ? CODE_TABLES[table] : (cols.has("createdAt") ? "createdAt" : null);
  const when = timeCol ? msExpr(timeCol, cols.get(timeCol)) : "NULL";
  // The period a CRDTS row covers: its own date / month / cycle, falling back to insert time.
  const periodCol = ["date", "month", "cycleKey", "performanceMonth", "paymentCycle"].find((c) => cols.has(c));
  const periodSel = periodCol ? `\`${periodCol}\`` : "NULL";
  let lastId = 0, matched = 0, ambiguous = 0, scanned = 0;
  for (;;) {
    const [rows] = await conn.query(
      `SELECT id, \`${keyCol}\` AS k, ${when} AS w, ${periodSel} AS p FROM \`${table}\` WHERE workforceAgentId IS NULL AND id > ? ORDER BY id LIMIT ${BATCH}`, [lastId]);
    if (!rows.length) break;
    for (const r of rows) {
      lastId = r.id; scanned++;
      const owner = isCode ? ownerForCode(r.k, r.w) : ownerForCrdts(r.k, periodSpan(r.p instanceof Date ? r.p.toISOString().slice(0, 10) : r.p, r.w));
      if (owner == null) { ambiguous++; continue; }
      matched++;
      if (!DRY) await conn.query(`UPDATE \`${table}\` SET workforceAgentId = ? WHERE id = ? AND workforceAgentId IS NULL`, [owner, r.id]);
    }
  }
  report.push({ table, scanned, attributed: matched, leftNull: ambiguous });
}
console.table(report);
console.log(DRY ? "Dry run — nothing was written." : "Done. Re-run any time; attributed rows are skipped.");
await conn.end();
