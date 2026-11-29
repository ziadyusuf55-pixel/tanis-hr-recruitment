/**
 * Batch 52 (owner decision 28 Nov 2026) — who may hold a CRDTS (dialer number).
 *
 * ONLY agents of the file-paid client (Apello) have one. Everyone else is found by their staff code. A number that
 * stays on someone who moved to another client gets handed to the next agent while the old person's rows still
 * carry it — that is how two people got mixed up on the Payroll page.
 *
 * The rule is applied only when the campaign's client is KNOWN. A campaign with no client is left alone: nothing is
 * refused and nothing is removed on a guess.
 */
import { eq } from "drizzle-orm";
import { campaigns, clients, commissions, payrollRecords, workforceAgents } from "../drizzle/schema";
import { isFilePaidClient } from "./manualPayrollEligibility";

type Db = NonNullable<Awaited<ReturnType<typeof import("./db")["getDb"]>>>;
const LEFT = ["resigned", "terminated", "blacklisted"];
const ids = (crdts: string | null | undefined) => String(crdts ?? "").split(",").map(x => x.trim()).filter(Boolean);

/** "yes" / "no" when the campaign's client is known; "unknown" when the campaign has no client. */
export async function crdtsAllowedForCampaign(db: Db, campaignId: number | null | undefined): Promise<{ allowed: "yes" | "no" | "unknown"; clientName: string | null }> {
  if (!campaignId) return { allowed: "unknown", clientName: null };
  const [row] = await db.select({ clientName: clients.name }).from(campaigns).leftJoin(clients, eq(campaigns.clientId, clients.id)).where(eq(campaigns.id, campaignId)).limit(1);
  if (!row?.clientName) return { allowed: "unknown", clientName: null };
  return { allowed: isFilePaidClient(row.clientName) ? "yes" : "no", clientName: row.clientName };
}

/** Another person who is still employed and holds one of these numbers, or null. */
export async function crdtsHolder(db: Db, crdts: string, exceptAgentId: number): Promise<{ fullName: string | null; traineeCode: string } | null> {
  const wanted = new Set(ids(crdts));
  if (!wanted.size) return null;
  const roster = await db.select({ id: workforceAgents.id, crdts: workforceAgents.crdts, fullName: workforceAgents.fullName, traineeCode: workforceAgents.traineeCode, agentStatus: workforceAgents.agentStatus }).from(workforceAgents);
  const hit = roster.find(a => a.id !== exceptAgentId && !LEFT.includes(String(a.agentStatus ?? "")) && ids(a.crdts).some(x => wanted.has(x)));
  return hit ? { fullName: hit.fullName, traineeCode: hit.traineeCode } : null;
}

/** Records already filed under this number that belong to somebody else — a reused number carries them along. */
export async function crdtsHistoryWarning(db: Db, crdts: string, agentId: number, agentName: string | null): Promise<string | null> {
  const wanted = ids(crdts);
  if (!wanted.length) return null;
  let payroll = 0, commission = 0;
  for (const id of wanted) {
    const p = await db.select({ id: payrollRecords.id, workforceAgentId: payrollRecords.workforceAgentId }).from(payrollRecords).where(eq(payrollRecords.crdts, id));
    payroll += p.filter(r => r.workforceAgentId !== agentId).length;
    try { commission += (await db.select({ id: commissions.id }).from(commissions).where(eq(commissions.crdts, id))).length; } catch { /* table absent on this env */ }
  }
  if (!payroll && !commission) return null;
  const parts = [payroll && `${payroll} salary row${payroll === 1 ? "" : "s"}`, commission && `${commission} commission record${commission === 1 ? "" : "s"}`].filter(Boolean).join(" and ");
  return `CRDTS ${wanted.join(", ")} was used before: ${parts} already exist under it. Check they are not shown as ${agentName || "this agent"}'s — salary rows stay with their owner, but commission and dialer figures follow the number.`;
}

// ─── Batch 54 (owner report 29 Nov 2026) ─────────────────────────────────────────────────────────────────────
// A salary was filed under the wrong person: one agent's CRDTS box held a NAME instead of the number, the number
// was still on its previous holder, and the uploaded file (which said who it was for) was trusted by number alone.

/** A CRDTS is one or more dialer numbers, separated by commas. Returns what is wrong, or null. */
export function crdtsFormatProblem(crdts: string): string | null {
  const text = crdts.trim();
  if (!text) return null;
  if (/^\d{3,12}(\s*,\s*\d{3,12})*$/.test(text)) return null;
  return `"${text}" is not a CRDTS. A CRDTS is the dialer number — digits only (for two numbers: 114063, 114070).`;
}

/** The same alias, however it is written: "Evan (114098)", " evan ", "EVAN". */
export function sameAlias(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (v: string | null | undefined) => String(v ?? "").replace(/\s*\(\d+\)\s*$/, "").replace(/\s+/g, " ").trim().toLowerCase();
  const x = norm(a), y = norm(b);
  if (!x || !y) return true; // nothing to compare — not a mismatch
  return x === y || x.startsWith(y + " ") || y.startsWith(x + " ");
}

export type AliasMismatch = { crdts: string; fileAlias: string; hubAlias: string; hubName: string | null; traineeCode: string };

/** Rows of an uploaded file whose alias is NOT the alias of the person the Hub has on that number. */
export function aliasMismatches(
  rows: Array<{ crdts: string; alias?: string | null }>,
  roster: Array<{ crdts: string | null; alias: string | null; fullName: string | null; traineeCode: string; agentStatus?: string | null }>,
): AliasMismatch[] {
  const holder = new Map<string, typeof roster[number]>();
  // Someone still employed wins over a leaver who once had the number.
  const ordered = [...roster].sort((a, b) => Number(LEFT.includes(String(a.agentStatus ?? ""))) - Number(LEFT.includes(String(b.agentStatus ?? ""))));
  for (const a of ordered) for (const id of ids(a.crdts)) if (!holder.has(id)) holder.set(id, a);
  const out: AliasMismatch[] = [];
  for (const row of rows) {
    const who = ids(row.crdts).map(id => holder.get(id)).find(Boolean);
    if (!who || !row.alias || !who.alias) continue;
    if (!sameAlias(row.alias, who.alias)) out.push({ crdts: row.crdts, fileAlias: String(row.alias).trim(), hubAlias: who.alias.trim(), hubName: who.fullName, traineeCode: who.traineeCode });
  }
  return out;
}
