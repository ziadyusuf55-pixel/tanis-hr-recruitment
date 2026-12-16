/**
 * Batch 73 (owner rule 16 Dec 2026): a dialer number (CRDTS) is reused by the client, but the PEOPLE are
 * independent. Nothing a previous holder earned or did may ever show as the next holder's — not salary, not
 * commission, not dialer figures, not quality or adherence records.
 *
 * Until now that depended on one step: when someone LEFT, their history was moved under a label ("114041 (1)").
 * It did not cover (a) a number taken off someone who stays employed, (b) a file uploaded AFTER the hand-over for
 * dates BEFORE it (a commission paid two months later is exactly that), (c) three tables that were never moved.
 *
 * The rule here is the only one: a record under number N for day/period P belongs to whoever held N during P.
 * It is applied when a file is uploaded (so the row is filed correctly from the start) and by `refileNumber`,
 * which re-checks every existing row of a number whenever the number changes hands.
 */
import { and, eq, isNotNull } from "drizzle-orm";
import {
  adherenceLog, agentPerformance, agentQualityFlags, agentSeparations, agentViolations, clientLogouts, coachingCases, coachingSessions,
  commissionLeaderboard, commissions, crdtsArchive, cycleDeductions, cycleOT, cycleStats, payrollAdjustments, payrollRecords, qualityLog, workforceAgents,
} from "../drizzle/schema";
import type { DbExec } from "./db";

const LEFT = ["resigned", "terminated", "blacklisted"];
/** Marks a hand-over row that no longer applies: the same person got the same number back with nobody in between. */
const RETURNED = "number returned";
const LABEL = /^(.+?) \((\d+)\)$/;
/** "114041 (2)" → "114041"; "114041" → "114041". */
export const bareNumber = (entry: string) => LABEL.exec(entry.trim())?.[1] ?? entry.trim();
const entriesOf = (field: string | null | undefined) => String(field ?? "").split(",").map(x => x.trim()).filter(Boolean);
/** The label for records under N that belong to nobody: dated after one holder's last day and before the next one's first. */
export const unownedLabel = (num: string) => `${num} (0)`;

const CAIRO_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" });
export const cairoDayOf = (ms: number | null | undefined): string | null => (typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? CAIRO_DAY.format(new Date(ms)) : null);

export type NumberHolder = {
  agentId: number; traineeCode: string; fullName: string | null;
  /** What their records are filed under: the bare number for the present holder, "N (k)" for a past one. */
  label: string;
  /** First day they held it (their join date), or null when the Hub does not know — treated as "always". */
  startDay: string | null;
  /** Last day they held it; null for the present holder. */
  endDay: string | null;
  current: boolean;
};
export type Ownership = {
  /** What to file the record under. */
  crdts: string;
  workforceAgentId: number | null;
  why: "current" | "previous" | "awaiting-holder" | "nobody" | "two-people" | "no-period";
  holder?: NumberHolder; other?: NumberHolder;
};

/** [first day, last day] a record covers: "YYYY-MM-DD" = that day, "YYYY-MM" = the 26th→25th pay cycle. */
export function periodDays(periodKey: string | null | undefined): { first: string; last: string } | null {
  const k = String(periodKey ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(k)) return Number.isFinite(Date.parse(`${k}T00:00:00Z`)) ? { first: k, last: k } : null;
  if (/^\d{4}-\d{2}$/.test(k)) {
    const [y, m] = k.split("-").map(Number) as [number, number];
    if (m < 1 || m > 12) return null;
    return { first: new Date(Date.UTC(y, m - 2, 26)).toISOString().slice(0, 10), last: new Date(Date.UTC(y, m - 1, 25)).toISOString().slice(0, 10) };
  }
  return null;
}

/**
 * Who a record under number `num` for `period` belongs to. Pure — the whole rule is here.
 * `holders` = everyone who ever held the number, in any order.
 */
export function ownerForPeriod(num: string, holders: NumberHolder[], period: { first: string; last: string } | null): Ownership {
  const ordered = [...holders].sort((a, b) => (a.startDay ?? "") < (b.startDay ?? "") ? -1 : (a.startDay ?? "") > (b.startDay ?? "") ? 1 : Number(a.current) - Number(b.current));
  const current = ordered.filter(h => h.current).pop();
  // A number only ONE person has ever held has no independence question: everything under it is theirs, whatever the
  // dates say (people often dial for a few days before the join date HR typed).
  if (ordered.length === 1 && ordered[0]!.current) return { crdts: ordered[0]!.label, workforceAgentId: ordered[0]!.agentId, why: "current", holder: ordered[0] };
  if (!period) {
    // No usable date on the record: the present holder if there is one, else the most recent past holder.
    const h = current ?? ordered[ordered.length - 1];
    return h ? { crdts: h.label, workforceAgentId: h.agentId, why: "no-period", holder: h } : { crdts: num, workforceAgentId: null, why: "no-period" };
  }
  // The latest holder who had already started by the end of the period.
  const started = ordered.filter(h => (h.startDay ?? "") <= period.last);
  // Before the first holder's recorded start there is nobody earlier it could belong to: it is the first holder's
  // (people often dial for a few days before the join date HR typed).
  const cand = started[started.length - 1] ?? ordered[0];
  if (!cand) return { crdts: num, workforceAgentId: null, why: "awaiting-holder" };
  const later = ordered[ordered.indexOf(cand) + 1];
  if (cand.endDay && cand.endDay < period.first) {
    // They had left before the period began. If someone holds the number LATER, this record is in the gap between
    // two people and is neither's; if nobody has been given the number yet, it waits under the bare number.
    return later ? { crdts: unownedLabel(num), workforceAgentId: null, why: "nobody", holder: cand, other: later } : { crdts: num, workforceAgentId: null, why: "awaiting-holder", holder: cand };
  }
  const earlier = ordered[ordered.indexOf(cand) - 1];
  if (cand.startDay && cand.startDay > period.first && cand.startDay <= period.last && earlier && (!earlier.endDay || earlier.endDay >= period.first)) {
    // The period covers the hand-over: two people worked under the number inside it. The Hub cannot split one
    // figure — it is filed where the number is now, owned by nobody, and said out loud by the caller.
    return { crdts: cand.label, workforceAgentId: null, why: "two-people", holder: cand, other: earlier };
  }
  return { crdts: cand.label, workforceAgentId: cand.agentId, why: cand.current ? "current" : "previous", holder: cand };
}

/** Everyone who ever held any of these numbers, by bare number. One roster read for the whole upload. */
export async function loadHolders(db: DbExec, numbers?: Iterable<string>): Promise<Map<string, NumberHolder[]>> {
  const want = numbers ? new Set(Array.from(numbers, n => bareNumber(String(n))).filter(Boolean)) : null;
  const out = new Map<string, NumberHolder[]>();
  const add = (num: string, h: NumberHolder) => { if (want && !want.has(num)) return; const list = out.get(num) ?? []; if (!list.some(x => x.agentId === h.agentId && x.label === h.label)) list.push(h); out.set(num, list); };
  const roster = await db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, crdts: workforceAgents.crdts, agentStatus: workforceAgents.agentStatus, joinDate: workforceAgents.joinDate, createdAt: workforceAgents.createdAt, updatedAt: workforceAgents.updatedAt })
    .from(workforceAgents);
  const ms = (d: unknown) => (d instanceof Date ? d.getTime() : typeof d === "number" ? d : null);
  /** The day someone started: their join date; if HR never filled it, the day their record was created. */
  const startOf = (a: { joinDate: number | null; createdAt: unknown }) => cairoDayOf(a.joinDate) ?? cairoDayOf(ms(a.createdAt));
  const byId = new Map(roster.map(a => [a.id, a]));
  // When a leaver's time under the number ended: their last working day, else when the exit took effect.
  const ends = new Map<string, string>();
  const leavers = roster.filter(a => a.crdts && LEFT.includes(String(a.agentStatus ?? "")));
  if (leavers.length) {
    const seps = await db.select({ agentCode: agentSeparations.agentCode, lastWorkingDay: agentSeparations.lastWorkingDay, effectiveAt: agentSeparations.effectiveAt, appliedAt: agentSeparations.appliedAt }).from(agentSeparations);
    for (const s of seps) {
      const day = (s.lastWorkingDay && /^\d{4}-\d{2}-\d{2}$/.test(s.lastWorkingDay) ? s.lastWorkingDay : null) ?? cairoDayOf(s.effectiveAt) ?? cairoDayOf(s.appliedAt);
      if (day && (!ends.has(s.agentCode) || ends.get(s.agentCode)! < day)) ends.set(s.agentCode, day);
    }
  }
  for (const a of roster) {
    if (!a.crdts) continue;
    const left = LEFT.includes(String(a.agentStatus ?? ""));
    for (const entry of entriesOf(a.crdts)) {
      const num = bareNumber(entry);
      const past = entry !== num || left;
      add(num, {
        agentId: a.id, traineeCode: a.traineeCode, fullName: a.fullName, label: entry, current: !past,
        startDay: startOf(a),
        endDay: past ? (ends.get(a.traineeCode) ?? cairoDayOf(ms(a.updatedAt))) : null,
      });
    }
  }
  // People who stayed employed but had the number taken off them: the hand-over row carries their label.
  let moved: Array<{ crdts: string; previousAgentId: number | null; archivedAt: number; previousStatus: string | null }> = [];
  try { moved = await db.select({ crdts: crdtsArchive.crdts, previousAgentId: crdtsArchive.previousAgentId, archivedAt: crdtsArchive.archivedAt, previousStatus: crdtsArchive.previousStatus }).from(crdtsArchive).where(isNotNull(crdtsArchive.previousAgentId)); } catch { moved = []; }
  for (const m of moved) {
    if (!LABEL.test(m.crdts) || m.previousAgentId == null || m.previousStatus === RETURNED) continue;
    const who = byId.get(m.previousAgentId);
    if (!who) continue;
    if (entriesOf(who.crdts).includes(m.crdts)) continue; // already counted from their own field
    add(bareNumber(m.crdts), { agentId: who.id, traineeCode: who.traineeCode, fullName: who.fullName, label: m.crdts, current: false, startDay: startOf(who), endDay: cairoDayOf(m.archivedAt) });
  }
  return out;
}

/**
 * For an upload: returns a function that files one row. The number in the file is always the bare one; a row that
 * already carries a label, or names its employee by staff code, is respected.
 */
export async function makeOwnerResolver(db: DbExec, numbers?: Iterable<string>): Promise<(crdts: string | null | undefined, periodKey: string | null | undefined) => Ownership> {
  const holders = await loadHolders(db, numbers);
  return (crdtsRaw, periodKey) => {
    const raw = String(crdtsRaw ?? "").trim();
    if (!raw) return { crdts: raw, workforceAgentId: null, why: "no-period" };
    const num = bareNumber(raw);
    const list = holders.get(num) ?? [];
    if (raw !== num) { // the file names a label outright
      const h = list.find(x => x.label === raw);
      return { crdts: raw, workforceAgentId: h?.agentId ?? null, why: "previous", holder: h };
    }
    if (raw.includes(",")) return { crdts: raw, workforceAgentId: null, why: "no-period" }; // several numbers in one cell: left as written
    if (list.length === 0) return { crdts: raw, workforceAgentId: null, why: "awaiting-holder" };
    return ownerForPeriod(num, list, periodDays(periodKey));
  };
}

type Spec = { name: string; table: any; crdts: any; period: (row: Record<string, unknown>) => string | null; person: boolean; financial: boolean };
const day = (k: string) => (r: Record<string, unknown>) => (typeof r[k] === "string" ? (r[k] as string) : null);
/** Every table that stores a record under a dialer number, and which field says WHEN the record is for. */
export const NUMBER_TABLES: Spec[] = [
  { name: "Commission", table: commissions, crdts: commissions.crdts, period: r => (periodDays(r.performanceMonth as string) ? (r.performanceMonth as string) : (r.paymentCycle as string) ?? null), person: true, financial: false },
  { name: "Commission leaderboard", table: commissionLeaderboard, crdts: commissionLeaderboard.crdts, period: r => (periodDays(r.performanceMonth as string) ? (r.performanceMonth as string) : (r.cycleKey as string) ?? null), person: true, financial: false },
  { name: "Monthly performance", table: agentPerformance, crdts: agentPerformance.crdts, period: day("month"), person: true, financial: false },
  { name: "Daily dialer figures", table: cycleStats, crdts: cycleStats.crdts, period: day("date"), person: true, financial: false },
  { name: "Cycle deductions", table: cycleDeductions, crdts: cycleDeductions.crdts, period: day("date"), person: true, financial: false },
  { name: "Cycle overtime", table: cycleOT, crdts: cycleOT.crdts, period: day("date"), person: true, financial: false },
  { name: "Client logouts", table: clientLogouts, crdts: clientLogouts.crdts, period: day("date"), person: true, financial: false },
  { name: "Adherence log", table: adherenceLog, crdts: adherenceLog.crdts, period: day("date"), person: true, financial: false },
  { name: "Quality log", table: qualityLog, crdts: qualityLog.crdts, period: day("date"), person: true, financial: false },
  { name: "Quality flags", table: agentQualityFlags, crdts: agentQualityFlags.crdts, period: day("date"), person: true, financial: false },
  { name: "Violations", table: agentViolations, crdts: agentViolations.crdts, period: day("date"), person: true, financial: false },
  { name: "Coaching sessions", table: coachingSessions, crdts: coachingSessions.crdts, period: day("sessionDate"), person: true, financial: false },
  { name: "Coaching cases", table: coachingCases, crdts: coachingCases.agentCrdts, period: day("cycleKey"), person: false, financial: false },
  // Money is never moved to another label — it is tied to the person by id. Only a missing owner is filled in.
  { name: "Salary rows", table: payrollRecords, crdts: payrollRecords.crdts, period: day("month"), person: true, financial: true },
  { name: "Pay adjustments", table: payrollAdjustments, crdts: payrollAdjustments.crdts, period: day("month"), person: true, financial: true },
];

export type RefileReport = {
  number: string;
  /** Per table: records moved off the number to the person they belong to, records tied to their owner, records left because moving them would clash. */
  tables: Array<{ name: string; moved: number; tied: number; clashes: number; twoPeople: number }>;
  moved: number; tied: number; clashes: number; twoPeople: number;
  /** Records under this number that belong to nobody the Hub knows (dated between two holders, or before the first). */
  unowned: number;
  /** Who the moved records went to, for the message: "Yassmin Marwan (T-46820)" → count. */
  to: Record<string, number>;
};

/**
 * Re-check every record filed under the BARE number `num`: each one is filed under whoever held the number on its
 * own date. Called whenever the number changes hands, and by the owner's check. `dryRun` only counts.
 * Never deletes, never changes an amount, never moves a salary row or a pay adjustment to another label.
 */
export async function refileNumber(db: DbExec, numRaw: string, opts: { dryRun?: boolean; evenIfOneHolder?: boolean } = {}): Promise<RefileReport> {
  const num = bareNumber(numRaw);
  const report: RefileReport = { number: num, tables: [], moved: 0, tied: 0, clashes: 0, twoPeople: 0, unowned: 0, to: {} };
  if (!num) return report;
  let holders = (await loadHolders(db, [num])).get(num) ?? [];
  // People who held the number before this release existed left no trace on it (it was simply cleared). Their salary
  // rows still say who they were: those people are holders too, and get a label of their own.
  const ghosts = await untracedHolders(db, num, holders);
  if (ghosts.length) {
    if (!opts.dryRun) {
      for (const g of ghosts) {
        await db.insert(crdtsArchive).values({ crdts: g.label, previousAgentId: g.agentId, previousAgentCode: g.traineeCode, previousAgentName: g.fullName, previousStatus: "found from salary records", archivedBy: "Hub", archivedAt: g.endDay ? Date.parse(`${g.endDay}T21:59:59Z`) : Date.now() });
      }
    }
    holders = holders.concat(ghosts);
  }
  // Only a number that more than one person has held can have one person's records under another: a number with a
  // single holder is left completely alone.
  if (holders.length < 2 && !(opts.evenIfOneHolder && holders.length === 1)) return report;
  const nobody = unownedLabel(num);
  for (const spec of NUMBER_TABLES) {
    const line = { name: spec.name, moved: 0, tied: 0, clashes: 0, twoPeople: 0 };
    let rows: Array<Record<string, unknown>> = [];
    try {
      rows = await db.select().from(spec.table).where(eq(spec.crdts, num)) as Array<Record<string, unknown>>;
      // Records parked as "nobody's" are looked at again every time: once a join date or an exit date is corrected,
      // they go to the person they belong to.
      if (!spec.financial) rows = rows.concat((await db.select().from(spec.table).where(eq(spec.crdts, nobody)) as Array<Record<string, unknown>>).map(r => ({ ...r, __parked: true })));
    }
    catch (error) { console.error("[refileNumber] cannot read", spec.name, error); report.tables.push(line); continue; }
    for (const row of rows) {
      if (typeof row.id !== "number") continue;
      const parked = row.__parked === true;
      const from = parked ? nobody : num;
      const own = ownerForPeriod(num, holders, periodDays(spec.period(row)));
      if (parked) {
        if (own.crdts === nobody || own.workforceAgentId == null) { report.unowned++; continue; } // still nobody's
        if (!opts.dryRun) {
          try { await db.update(spec.table).set({ [spec.crdts.name]: own.crdts, ...(spec.person ? { workforceAgentId: own.workforceAgentId } : {}) }).where(and(eq(spec.table.id, row.id), eq(spec.crdts, from))); }
          catch (error) { if (!isDuplicate(error)) throw error; line.clashes++; continue; }
        }
        line.moved++; const who = own.holder ? `${own.holder.fullName ?? own.holder.traineeCode} (${own.holder.traineeCode})` : "nobody the Hub knows"; report.to[who] = (report.to[who] ?? 0) + 1;
        continue;
      }
      if (own.why === "two-people") line.twoPeople++;
      const stamped = spec.person ? (row.workforceAgentId as number | null | undefined) ?? null : null;
      // A record already tied to a person is that person's, whatever the dates say — it is filed under THEIR label.
      const ownerId = stamped ?? own.workforceAgentId;
      const ownerHolder = stamped != null ? holders.find(h => h.agentId === stamped) : own.holder;
      const label = spec.financial ? num : (stamped != null ? (ownerHolder?.label ?? unownedLabel(num)) : own.crdts);
      const set: Record<string, unknown> = {};
      if (label !== num) set[spec.crdts.name] = label;
      if (spec.person && stamped == null && ownerId != null && own.why !== "two-people") set.workforceAgentId = ownerId;
      if (Object.keys(set).length === 0) continue;
      const movedOff = label !== num;
      if (!opts.dryRun) {
        try { await db.update(spec.table).set(set).where(and(eq(spec.table.id, row.id), eq(spec.crdts, num))); }
        catch (error) {
          // The owner already has a record for that same period under their label: nothing is overwritten.
          if (!isDuplicate(error)) throw error;
          line.clashes++; continue;
        }
      }
      if (movedOff) { line.moved++; if (label === nobody) report.unowned++; const who = ownerHolder && label !== nobody ? `${ownerHolder.fullName ?? ownerHolder.traineeCode} (${ownerHolder.traineeCode})` : "nobody the Hub knows (dated between two holders)"; report.to[who] = (report.to[who] ?? 0) + 1; }
      else line.tied++;
    }
    report.tables.push(line);
    report.moved += line.moved; report.tied += line.tied; report.clashes += line.clashes; report.twoPeople += line.twoPeople;
  }
  return report;
}

/**
 * Earlier holders the Hub has no label for: people (other than the known holders) who have SALARY rows under this
 * number. A salary row is tied to its person by id, so it is reliable evidence. Their time under the number is taken
 * to end with the last pay cycle they were paid under it. Read-only — the caller decides whether to record them.
 */
export async function untracedHolders(db: DbExec, num: string, known: NumberHolder[]): Promise<NumberHolder[]> {
  let paid: Array<{ workforceAgentId: number | null; month: string | null }> = [];
  try { paid = await db.select({ workforceAgentId: payrollRecords.workforceAgentId, month: payrollRecords.month }).from(payrollRecords).where(and(eq(payrollRecords.crdts, num), isNotNull(payrollRecords.workforceAgentId))); }
  catch { return []; }
  const lastMonth = new Map<number, string>();
  for (const r of paid) {
    if (r.workforceAgentId == null || !r.month || known.some(h => h.agentId === r.workforceAgentId)) continue;
    if (!lastMonth.has(r.workforceAgentId) || lastMonth.get(r.workforceAgentId)! < r.month) lastMonth.set(r.workforceAgentId, r.month);
  }
  if (!lastMonth.size) return [];
  const used = new Set<number>();
  for (const h of known) { const m = LABEL.exec(h.label); if (m) used.add(Number(m[2])); }
  try { for (const r of await db.select({ crdts: crdtsArchive.crdts }).from(crdtsArchive)) { const m = LABEL.exec(r.crdts); if (m && m[1] === num) used.add(Number(m[2])); } } catch { /* table absent */ }
  const out: NumberHolder[] = [];
  for (const [agentId, month] of Array.from(lastMonth.entries()).sort((a, b) => (a[1] < b[1] ? -1 : 1))) {
    const [who] = await db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, joinDate: workforceAgents.joinDate, createdAt: workforceAgents.createdAt }).from(workforceAgents).where(eq(workforceAgents.id, agentId)).limit(1);
    if (!who || who.id !== agentId) continue;
    let k = 1; while (used.has(k)) k++; used.add(k);
    const created = who.createdAt instanceof Date ? who.createdAt.getTime() : null;
    out.push({ agentId, traineeCode: who.traineeCode, fullName: who.fullName, label: `${num} (${k})`, current: false, startDay: cairoDayOf(who.joinDate) ?? cairoDayOf(created), endDay: periodDays(month)?.last ?? null });
  }
  return out.filter(h => h.endDay);
}

function isDuplicate(error: unknown): boolean {
  const e = error as { message?: string; code?: string; cause?: { message?: string; code?: string } };
  return /Duplicate entry|ER_DUP_ENTRY/i.test(`${e?.message ?? ""} ${e?.code ?? ""} ${e?.cause?.message ?? ""} ${e?.cause?.code ?? ""}`);
}

/** The next free "N (k)" label for a number (k ≥ 1), looking at the roster and the hand-over records. */
export async function nextLabel(db: DbExec, num: string): Promise<string> {
  const used = new Set<number>();
  const roster = await db.select({ crdts: workforceAgents.crdts }).from(workforceAgents).where(isNotNull(workforceAgents.crdts));
  for (const a of roster) for (const e of entriesOf(a.crdts)) { const m = LABEL.exec(e); if (m && m[1] === num) used.add(Number(m[2])); }
  try { for (const r of await db.select({ crdts: crdtsArchive.crdts }).from(crdtsArchive)) { const m = LABEL.exec(r.crdts); if (m && m[1] === num) used.add(Number(m[2])); } } catch { /* table absent */ }
  let k = 1; while (used.has(k)) k++;
  return `${num} (${k})`;
}

/**
 * A number is taken off someone who STAYS employed (moved to a client with no dialer, or given a different number).
 * Their records under it are set aside under a label recorded on the hand-over list, so the next holder starts clean.
 */
export async function releaseNumberFromEmployee(db: DbExec, who: { id: number; traineeCode: string; fullName: string | null; alias?: string | null; agentStatus?: string | null }, num: string, by: string | null): Promise<RefileReport> {
  const label = await nextLabel(db, num);
  await db.insert(crdtsArchive).values({
    crdts: label, previousAgentId: who.id, previousAgentCode: who.traineeCode, previousAgentName: who.fullName, previousAgentAlias: who.alias ?? null,
    previousStatus: "number removed", archivedBy: by, archivedAt: Date.now(),
  });
  // Even when they were the only person who ever held it: it is being freed, so their records must leave it now.
  return refileNumber(db, num, { evenIfOneHolder: true });
}


export type NumberChanges = { released: RefileReport[]; assigned: RefileReport[]; messages: string[] };

/** Before a number is given to someone: a leaver who still holds it bare has their history set aside first. */
export async function setAsideLeaversHolding(db: DbExec, newField: string | null | undefined, exceptAgentId: number | null): Promise<void> {
  const wanted = entriesOf(newField).filter(e => bareNumber(e) === e);
  if (!wanted.length) return;
  const roster = await db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, crdts: workforceAgents.crdts, agentStatus: workforceAgents.agentStatus }).from(workforceAgents).where(isNotNull(workforceAgents.crdts));
  const { archiveAgentCrdts } = await import("./db");
  for (const a of roster) {
    if (a.id === exceptAgentId || !LEFT.includes(String(a.agentStatus ?? ""))) continue;
    if (entriesOf(a.crdts).some(e => wanted.includes(e))) await archiveAgentCrdts(a.traineeCode);
  }
}

/**
 * The same person is given a number they held before, and NOBODY else held it since: their set-aside records are
 * theirs and go back under the number, so their history is one piece again. Returns how many records came back.
 */
export async function returnNumberToSamePerson(db: DbExec, agentId: number, num: string): Promise<number> {
  const holders = (await loadHolders(db, [num])).get(num) ?? [];
  if (holders.some(h => h.agentId !== agentId)) return 0; // someone else is part of this number's story: keep the tenures apart
  let rows: Array<{ id: number; crdts: string; previousAgentId: number | null; previousStatus: string | null }> = [];
  try { rows = await db.select({ id: crdtsArchive.id, crdts: crdtsArchive.crdts, previousAgentId: crdtsArchive.previousAgentId, previousStatus: crdtsArchive.previousStatus }).from(crdtsArchive).where(eq(crdtsArchive.previousAgentId, agentId)); } catch { return 0; }
  const mine = rows.filter(r => r.previousAgentId === agentId && r.previousStatus !== RETURNED && LABEL.test(r.crdts) && bareNumber(r.crdts) === num);
  let back = 0;
  for (const row of mine) {
    for (const spec of NUMBER_TABLES) {
      if (spec.financial) continue;
      const theirs = await db.select().from(spec.table).where(eq(spec.crdts, row.crdts)) as Array<Record<string, unknown>>;
      for (const r of theirs) {
        if (typeof r.id !== "number") continue;
        try { await db.update(spec.table).set({ [spec.crdts.name]: num }).where(and(eq(spec.table.id, r.id), eq(spec.crdts, row.crdts))); back++; }
        catch (error) { if (!isDuplicate(error)) throw error; }
      }
    }
    await db.update(crdtsArchive).set({ previousStatus: RETURNED }).where(eq(crdtsArchive.id, row.id));
  }
  return back;
}

const list = (parts: string[]) => (parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Called after a person's CRDTS field was saved. Numbers that left them are set aside under a label; numbers that
 * arrived are re-checked so nothing from before their first day stays under the bare number. Returns what was done,
 * in words, for the screen (owner rule: anything unusual is said, and stays on screen).
 */
export async function numberChanged(db: DbExec, who: { id: number; traineeCode: string; fullName: string | null; alias?: string | null; agentStatus?: string | null }, oldField: string | null | undefined, newField: string | null | undefined, by: string | null): Promise<NumberChanges> {
  const out: NumberChanges = { released: [], assigned: [], messages: [] };
  const before = entriesOf(oldField), after = entriesOf(newField);
  const name = who.fullName ?? who.traineeCode;
  const stillEmployed = !LEFT.includes(String(who.agentStatus ?? ""));
  for (const num of before.filter(e => bareNumber(e) === e && !after.includes(e))) {
    if (!stillEmployed) continue; // a leaver's numbers are set aside by the exit itself
    const report = await releaseNumberFromEmployee(db, who, num, by);
    out.released.push(report);
    out.messages.push(report.moved + report.tied > 0
      ? `${name}'s own records under CRDTS ${num} (${plural(report.moved, "record")}) were set aside and stay theirs. Whoever is given ${num} next starts with nothing from ${name}.`
      : `CRDTS ${num} was taken off ${name}. They had no records under it; whoever is given ${num} next starts clean.`);
    if (report.clashes) out.messages.push(`${plural(report.clashes, "record")} under CRDTS ${num} could not be set aside because ${name} already has a record for the same period. They are still under ${num} — tell the owner before giving the number to someone else.`);
  }
  for (const num of after.filter(e => bareNumber(e) === e && !before.includes(e))) {
    const back = await returnNumberToSamePerson(db, who.id, num);
    if (back > 0) out.messages.push(`${name} held CRDTS ${num} before and nobody had it in between, so ${plural(back, "record")} of theirs under it ${back === 1 ? "is" : "are"} joined back to the number.`);
    const report = await refileNumber(db, num);
    out.assigned.push(report);
    const holders = (await loadHolders(db, [num])).get(num) ?? [];
    const me = holders.find(h => h.agentId === who.id && h.current);
    const past = holders.filter(h => !h.current && h.agentId !== who.id);
    if (!past.length && !report.moved && !report.twoPeople && !report.clashes) continue; // a number nobody used before: nothing to say
    const since = me?.startDay ? ` Records count for ${name} from ${me.startDay} (their first day).` : "";
    out.messages.push(`CRDTS ${num} was used before${past.length ? ` by ${list(past.map(h => `${h.fullName ?? h.traineeCode} (${h.traineeCode})`))}` : ""}. Their salary, commission and dialer records stay theirs — nothing is carried over to ${name}.${since}`);
    if (report.moved) out.messages.push(`${plural(report.moved, "older record")} still filed under ${num} ${report.moved === 1 ? "was" : "were"} moved to ${list(Object.entries(report.to).map(([w, n]) => `${w}: ${n}`))}.`);
    if (report.unowned) out.messages.push(`${plural(report.unowned, "record")} under ${num} ${report.unowned === 1 ? "is" : "are"} dated when nobody held the number (after the previous holder's last day and before ${name}'s first). ${report.unowned === 1 ? "It counts" : "They count"} for nobody. If ${name} really started earlier, correct their join date and press "Reused numbers check" on the Agents page.`);
    if (report.twoPeople) out.messages.push(`${plural(report.twoPeople, "record")} under ${num} cover${report.twoPeople === 1 ? "s" : ""} a period in which the number changed hands (${list(report.tables.filter(t => t.twoPeople).map(t => t.name))}). The client reports one figure per number, so the Hub cannot split it — check ${report.twoPeople === 1 ? "it" : "them"} by hand before anyone is paid from ${report.twoPeople === 1 ? "it" : "them"}.`);
    if (report.clashes) out.messages.push(`${plural(report.clashes, "older record")} under ${num} could not be moved because the previous holder already has a record for the same period. Tell the owner — until it is sorted, ${report.clashes === 1 ? "it shows" : "they show"} under ${name}.`);
  }
  return out;
}
