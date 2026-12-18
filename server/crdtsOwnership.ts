/**
 * Batch 73–74 (owner rule 16 Dec 2026): a dialer number (CRDTS) is reused by the client, but the PEOPLE are
 * independent. Nothing a previous holder earned or did may ever show as the next holder's — not salary, not
 * commission, not dialer figures, not quality or adherence records.
 *
 * The one rule: a record under number N for day/period P belongs to the ONE person who held N during P. A number is
 * held by one person at a time, so each person's time under it is an interval; a record that falls in exactly one
 * interval is that person's. A record that falls in none, or in two, belongs to NOBODY and is parked for a person to
 * look at — the Hub never guesses, and never falls back to "whoever holds the number today".
 *
 * Batch 74 (engineering audit 16 Dec 2026): intervals are built from when each person's time under the number ENDED,
 * never from who was hired first; an undated record on a reused number is parked, not given to the present holder;
 * the repair reads everything first, refuses on an incomplete read, and applies one number in one transaction.
 *
 * Batch 75 (re-audit of Batch 74): when the Hub recorded the day a number was given, THAT day starts the person's
 * time — for a new hire as well as for someone already employed, and for past holders too. The version a person
 * reviews is a hash of the exact plan (every row, where it goes, and what happens to it), and the repair applies
 * that same plan or nothing.
 *
 * Batch 76 (what the live check showed, 17 Dec 2026): (1) records sitting under a PAST holder's label are checked
 * too — an exit used to sweep everything under the number, including an earlier holder's leftovers, onto the leaver;
 * (2) for dialer / quality / commission records the DATE decides whose a record is, even when an old exit stamped it
 * with someone else; (3) a record that cannot move because its owner already has one for that day is a second copy —
 * it is SET ASIDE under a "copy" label no employee sees (owner decision 17 Dec), never left under the present holder.
 *
 * Batch 77 (audit of Batches 75–76, 18 Dec 2026): (1) a COMMISSION is never re-dated by its payment month and a
 * commission already tied to a person never changes owner — conflicts and unverified months are listed for Finance;
 * (2) one function, `earningMonthKey`, reads the earning month for the upload AND the repair, and understands the
 * labels the Commission page really stores ("March 2026"); (3) before the reviewed plan is executed, every row in
 * it and the number's hand-over history are re-read under lock and compared with what was reviewed; (4) a record
 * that clashes with its owner's is compared with it — an exact copy is set aside as a copy, one with DIFFERENT
 * figures is set aside under a "differs" label and listed for comparison.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, like, or } from "drizzle-orm";
import { isRealDay } from "@shared/realDay";
import {
  adherenceLog, agentPerformance, agentQualityFlags, agentSeparations, agentViolations, clientLogouts, coachingCases, coachingSessions,
  commissionLeaderboard, commissions, crdtsArchive, cycleDeductions, cycleOT, cycleStats, payrollAdjustments, payrollRecords, qualityLog, workforceAgents,
} from "../drizzle/schema";
import type { DbExec } from "./db";
import { isMissingTable } from "./defaultTeam";

const LEFT = ["resigned", "terminated", "blacklisted"];
/** Marks a hand-over row that no longer applies: the same person got the same number back with nobody in between. */
const RETURNED = "number returned";
/** Marks the row written when a number is GIVEN to someone — the day their time under it began. */
export const GIVEN = "number given";
const LABEL = /^(.+?) \((\d+)\)$/;
/** "114041 (2)" → "114041"; "114041" → "114041". */
export const bareNumber = (entry: string) => LABEL.exec(entry.trim())?.[1] ?? entry.trim();
const entriesOf = (field: string | null | undefined) => String(field ?? "").split(",").map(x => x.trim()).filter(Boolean);
/** The label for records under N that belong to nobody: in a gap between two holders, in a period two people share, or undated. */
export const unownedLabel = (num: string) => `${num} (0)`;

const CAIRO_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" });
export const cairoDayOf = (ms: number | null | undefined): string | null => (typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? CAIRO_DAY.format(new Date(ms)) : null);
/** A moment that is on `day` in Cairo in winter AND summer (noon UTC is 14:00 or 15:00 there). */
export const middayOf = (day: string): number => Date.parse(`${day}T12:00:00Z`);
const nextDay = (day: string): string => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

export type NumberHolder = {
  agentId: number; traineeCode: string; fullName: string | null;
  /** What their records are filed under: the bare number for the present holder, "N (k)" for a past one. */
  label: string;
  /** The day they joined (or their record was created). NOT the day they got the number — see `givenDay`. */
  startDay: string | null;
  /** The day the number was given to them, when the Hub recorded it. */
  givenDay?: string | null;
  /** Last day they held it; null for the present holder. */
  endDay: string | null;
  current: boolean;
};
export type Tenure = NumberHolder & { from: string | null; to: string | null };
export type Ownership = {
  /** What to file the record under. */
  crdts: string;
  workforceAgentId: number | null;
  why: "current" | "previous" | "awaiting-holder" | "nobody" | "two-people" | "no-period";
  holder?: NumberHolder; other?: NumberHolder;
};

/** [first day, last day] a record covers: "YYYY-MM-DD" = that REAL day, "YYYY-MM" = the 26th→25th pay cycle. */
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
/**
 * The month a commission was EARNED, as "YYYY-MM", or null when the text does not say one. The ONE reader for the
 * upload and the repair (Batch 77). Understands what the Commission page stores — "March 2026", "Mar 2026",
 * "Commission (March 2026 performance)" — as well as 2026-03, 2026/03 and 03/2026. Never guesses from a payment month.
 */
export function earningMonthKey(raw: string | null | undefined): string | null {
  let s = String(raw ?? "").trim();
  if (!s) return null;
  s = s.replace(/^commission\s*\(/i, "").replace(/\s*performance\s*\)$/i, "").trim();
  const key = (y: number, m: number) => (y >= 2000 && y <= 2100 && m >= 1 && m <= 12 ? `${y}-${String(m).padStart(2, "0")}` : null);
  let m = /^(\d{4})[-/.](\d{1,2})$/.exec(s);
  if (m) return key(Number(m[1]), Number(m[2]));
  m = /^(\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return key(Number(m[2]), Number(m[1]));
  m = /^([A-Za-z]{3,9})\.?,?[\s-]+(\d{4})$/.exec(s);
  if (m) {
    const name = m[1]!.toLowerCase();
    const at = MONTHS.findIndex(x => x === name || (name.length === 3 && x.startsWith(name)) || (name === "sept" && x === "september"));
    return at < 0 ? null : key(Number(m[2]), at + 1);
  }
  return null;
}

export function periodDays(periodKey: string | null | undefined): { first: string; last: string } | null {
  const k = String(periodKey ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(k)) return isRealDay(k) ? { first: k, last: k } : null; // 30 February is not a day
  if (/^\d{4}-\d{2}$/.test(k)) {
    const [y, m] = k.split("-").map(Number) as [number, number];
    if (m < 1 || m > 12) return null;
    return { first: new Date(Date.UTC(y, m - 2, 26)).toISOString().slice(0, 10), last: new Date(Date.UTC(y, m - 1, 25)).toISOString().slice(0, 10) };
  }
  return null;
}

/**
 * Each person's time under the number, in the order it was held. Pure.
 * Order = by when each person's time ENDED (the present holder last) — never by who was hired first: an employee of
 * five years can be given a number a newer colleague just gave up.
 * A person's time begins: for the first holder, from the beginning; for a later one, on the day the number was
 * given to them when the Hub recorded it (never before their join date). When it did not: on their join date if they
 * joined after the previous holder had gone, else the day after the previous holder's last.
 * When that day is the previous holder's own last day, the two share it: a record for that single day is nobody's.
 */
export function tenuresOf(holders: NumberHolder[]): Tenure[] {
  const k = (h: NumberHolder) => Number(LABEL.exec(h.label)?.[2] ?? 0);
  const ordered = [...holders].sort((a, b) => {
    if (a.current !== b.current) return a.current ? 1 : -1;
    const ae = a.endDay ?? "", be = b.endDay ?? "";
    return ae < be ? -1 : ae > be ? 1 : k(a) - k(b);
  });
  const out: Tenure[] = [];
  for (const h of ordered) {
    const prev = out[out.length - 1];
    let from: string | null = null;
    if (prev) {
      const after = prev.to ? nextDay(prev.to) : null;
      // Batch 75 (R1): the day the number was GIVEN, when the Hub recorded it, is the start — whatever the join
      // date says (they cannot have used it before they joined, so the later of the two). If that day falls inside
      // the previous holder's time the dates contradict each other: the two times overlap and those days are nobody's.
      if (h.givenDay) from = h.startDay && h.startDay > h.givenDay ? h.startDay : h.givenDay;
      else if (!after || !prev.to) from = h.startDay;
      // Not recorded (assigned before the Hub kept that day). Joined on or after the previous holder's last day:
      // from the join date — on the very same day BOTH may have dialled, so that one day is nobody's. Already
      // employed: from the day after the previous holder's last.
      else if (h.startDay && h.startDay >= prev.to) from = h.startDay;
      else from = after;
    }
    out.push({ ...h, from, to: h.current ? null : h.endDay });
  }
  return out;
}

/**
 * Who a record under number `num` for `period` belongs to. Pure — the whole rule is here.
 * `holders` = everyone who ever held the number, in any order. Exactly one overlapping holder owns the record;
 * anything else is nobody's.
 */
export function ownerForPeriod(num: string, holders: NumberHolder[], period: { first: string; last: string } | null): Ownership {
  const tenures = tenuresOf(holders);
  if (tenures.length === 0) return { crdts: num, workforceAgentId: null, why: "awaiting-holder" };
  const owned = (t: Tenure, why: Ownership["why"]): Ownership => ({ crdts: t.label, workforceAgentId: t.agentId, why, holder: t });
  if (!period) {
    // No usable date. A number one person ever held: theirs. A REUSED number: the Hub cannot know whose — parked.
    if (tenures.length === 1) return owned(tenures[0]!, "no-period");
    return { crdts: unownedLabel(num), workforceAgentId: null, why: "no-period", holder: tenures[tenures.length - 1] };
  }
  const during = tenures.filter(t => (t.from === null || t.from <= period.last) && (t.to === null || t.to >= period.first));
  if (during.length === 1) return owned(during[0]!, during[0]!.current ? "current" : "previous");
  if (during.length >= 2) {
    // The period covers a hand-over: two people worked under the number inside it. One figure cannot be split, so it
    // is nobody's until a person decides — it is never shown as the present holder's.
    return { crdts: unownedLabel(num), workforceAgentId: null, why: "two-people", holder: during[during.length - 1], other: during[during.length - 2] };
  }
  const last = tenures[tenures.length - 1]!;
  // After the last holder left and before anyone else was given the number: it waits under the bare number.
  if (!last.current && last.to !== null && last.to < period.first) return { crdts: num, workforceAgentId: null, why: "awaiting-holder", holder: last };
  // In a gap between two holders: neither's.
  const before = tenures.filter(t => t.to !== null && t.to < period.first).pop();
  const after = tenures.find(t => t.from !== null && t.from > period.last);
  return { crdts: unownedLabel(num), workforceAgentId: null, why: "nobody", holder: before, other: after };
}

/** One consistent picture of who held which number, read once and used for a whole upload / check / repair. */
export type OwnershipSnapshot = { holders: Map<string, NumberHolder[]>; untraced: Map<string, Array<{ agentId: number; lastMonth: string }>>; people: Map<number, { id: number; traineeCode: string; fullName: string | null; startDay: string | null }>; usedLabels: Map<string, Set<number>> };

/**
 * Everyone who ever held a number, by bare number — ONE roster read, one separations read, one hand-over read and
 * one salary read for everything (audit P1: this used to be repeated per number).
 * A read that fails is an error. Only "the table does not exist yet" is treated as empty.
 */
export async function loadSnapshot(db: DbExec): Promise<OwnershipSnapshot> {
  const holders = new Map<string, NumberHolder[]>();
  const usedLabels = new Map<string, Set<number>>();
  const use = (entry: string) => { const m = LABEL.exec(entry); if (m) usedLabels.set(m[1]!, (usedLabels.get(m[1]!) ?? new Set()).add(Number(m[2]))); };
  const add = (num: string, h: NumberHolder) => { const list = holders.get(num) ?? []; if (!list.some(x => x.agentId === h.agentId && x.label === h.label)) list.push(h); holders.set(num, list); };
  const roster = await db.select({ id: workforceAgents.id, traineeCode: workforceAgents.traineeCode, fullName: workforceAgents.fullName, crdts: workforceAgents.crdts, agentStatus: workforceAgents.agentStatus, joinDate: workforceAgents.joinDate, createdAt: workforceAgents.createdAt, updatedAt: workforceAgents.updatedAt })
    .from(workforceAgents);
  const ms = (d: unknown) => (d instanceof Date ? d.getTime() : typeof d === "number" ? d : null);
  /** The day someone started: their join date; if HR never filled it, the day their record was created. */
  const startOf = (a: { joinDate: number | null; createdAt: unknown }) => cairoDayOf(a.joinDate) ?? cairoDayOf(ms(a.createdAt));
  const byId = new Map(roster.map(a => [a.id, a]));
  const people = new Map(roster.map(a => [a.id, { id: a.id, traineeCode: a.traineeCode, fullName: a.fullName, startDay: startOf(a) }]));

  // Hand-over records: labels of people who kept working without the number, and the day a number was given.
  let archive: Array<{ crdts: string; previousAgentId: number | null; newAgentId: number | null; archivedAt: number; previousStatus: string | null }> = [];
  try { archive = await db.select({ crdts: crdtsArchive.crdts, previousAgentId: crdtsArchive.previousAgentId, newAgentId: crdtsArchive.newAgentId, archivedAt: crdtsArchive.archivedAt, previousStatus: crdtsArchive.previousStatus }).from(crdtsArchive); }
  catch (error) { if (!isMissingTable(error, "crdts_archive")) throw error; }
  const given = new Map<string, string[]>();    // `${num}|${agentId}` → every day the number was given to them (a person can get it more than once)
  const handedOver = new Map<string, string>(); // `${num}|${agentId}` → the day a hand-over away from them was recorded
  for (const r of archive) {
    use(r.crdts);
    const d = cairoDayOf(r.archivedAt);
    if (!d || LABEL.test(r.crdts)) continue;
    if (r.newAgentId != null && r.previousStatus === GIVEN) { const key = `${r.crdts}|${r.newAgentId}`; given.set(key, [...(given.get(key) ?? []), d].sort()); }
    if (r.previousAgentId != null && r.previousStatus !== GIVEN) { const key = `${r.crdts}|${r.previousAgentId}`; if (!handedOver.has(key) || handedOver.get(key)! < d) handedOver.set(key, d); }
  }

  /** The day THIS time under the number began: the latest recorded giving that is not after the time ended. */
  const givenFor = (num: string, agentId: number, endDay: string | null) => {
    const days = given.get(`${num}|${agentId}`) ?? [];
    const fit = endDay ? days.filter(d => d <= endDay) : days;
    return fit.length ? fit[fit.length - 1]! : null;
  };
  // When a leaver's time ended: their last working day, else when the exit took effect.
  const ends = new Map<string, string>();
  if (roster.some(a => a.crdts && LEFT.includes(String(a.agentStatus ?? "")))) {
    const seps = await db.select({ agentCode: agentSeparations.agentCode, lastWorkingDay: agentSeparations.lastWorkingDay, effectiveAt: agentSeparations.effectiveAt, appliedAt: agentSeparations.appliedAt }).from(agentSeparations);
    for (const s of seps) {
      const d = (isRealDay(s.lastWorkingDay) ? s.lastWorkingDay : null) ?? cairoDayOf(s.effectiveAt) ?? cairoDayOf(s.appliedAt);
      if (d && (!ends.has(s.agentCode) || ends.get(s.agentCode)! < d)) ends.set(s.agentCode, d);
    }
  }
  for (const a of roster) {
    if (!a.crdts) continue;
    const left = LEFT.includes(String(a.agentStatus ?? ""));
    for (const entry of entriesOf(a.crdts)) {
      use(entry);
      const num = bareNumber(entry);
      const past = entry !== num || left;
      const endDay = past ? (ends.get(a.traineeCode) ?? handedOver.get(`${num}|${a.id}`) ?? cairoDayOf(ms(a.updatedAt))) : null;
      add(num, { agentId: a.id, traineeCode: a.traineeCode, fullName: a.fullName, label: entry, current: !past, startDay: startOf(a), givenDay: givenFor(num, a.id, endDay), endDay });
    }
  }
  // People who stayed employed but had the number taken off them: the hand-over row carries their label.
  for (const m of archive) {
    if (!LABEL.test(m.crdts) || m.previousAgentId == null || m.previousStatus === RETURNED) continue;
    const who = byId.get(m.previousAgentId);
    if (!who || entriesOf(who.crdts).includes(m.crdts)) continue;
    const endDay = cairoDayOf(m.archivedAt);
    add(bareNumber(m.crdts), { agentId: who.id, traineeCode: who.traineeCode, fullName: who.fullName, label: m.crdts, current: false, startDay: startOf(who), givenDay: givenFor(bareNumber(m.crdts), who.id, endDay), endDay });
  }
  // Earlier holders with no trace at all (the number was simply cleared before Batch 73): their SALARY rows under the
  // number, tied to them by id, say who they were and until which pay cycle.
  const untraced = new Map<string, Array<{ agentId: number; lastMonth: string }>>();
  const paid = await db.select({ crdts: payrollRecords.crdts, workforceAgentId: payrollRecords.workforceAgentId, month: payrollRecords.month }).from(payrollRecords).where(isNotNull(payrollRecords.workforceAgentId));
  const last = new Map<string, string>();
  for (const r of paid) {
    const num = String(r.crdts ?? "").trim();
    if (!num || r.workforceAgentId == null || !r.month || LABEL.test(num) || num.includes(",")) continue;
    if ((holders.get(num) ?? []).some(h => h.agentId === r.workforceAgentId)) continue;
    const key = `${num}|${r.workforceAgentId}`;
    if (!last.has(key) || last.get(key)! < r.month) last.set(key, r.month);
  }
  for (const [key, lastMonth] of Array.from(last.entries())) {
    const [num, id] = key.split("|") as [string, string];
    if (!byId.has(Number(id)) || !periodDays(lastMonth)) continue;
    untraced.set(num, [...(untraced.get(num) ?? []), { agentId: Number(id), lastMonth }].sort((a, b) => (a.lastMonth < b.lastMonth ? -1 : 1)));
  }
  return { holders, untraced, people, usedLabels };
}

/** The holders of one number from a snapshot, with untraced earlier holders given provisional labels. */
export function holdersIn(snap: OwnershipSnapshot, num: string): { holders: NumberHolder[]; ghosts: NumberHolder[] } {
  const known = snap.holders.get(num) ?? [];
  const used = new Set(snap.usedLabels.get(num) ?? []);
  const ghosts: NumberHolder[] = [];
  for (const g of snap.untraced.get(num) ?? []) {
    const who = snap.people.get(g.agentId);
    const end = periodDays(g.lastMonth)?.last;
    if (!who || !end || known.some(h => h.agentId === g.agentId)) continue;
    let k = 1; while (used.has(k)) k++; used.add(k);
    ghosts.push({ agentId: who.id, traineeCode: who.traineeCode, fullName: who.fullName, label: `${num} (${k})`, current: false, startDay: who.startDay, endDay: end });
  }
  return { holders: known, ghosts };
}

/** Everyone who ever held any of these numbers, by bare number (recorded holders only). */
export async function loadHolders(db: DbExec, numbers?: Iterable<string>): Promise<Map<string, NumberHolder[]>> {
  const snap = await loadSnapshot(db);
  if (!numbers) return snap.holders;
  const want = new Set(Array.from(numbers, n => bareNumber(String(n))).filter(Boolean));
  return new Map(Array.from(snap.holders.entries()).filter(([n]) => want.has(n)));
}

/**
 * For an upload: returns a function that files one row. The number in the file is always the bare one; a row that
 * already carries a label is respected.
 */
export async function makeOwnerResolver(db: DbExec, _numbers?: Iterable<string>, snapshot?: OwnershipSnapshot): Promise<(crdts: string | null | undefined, periodKey: string | null | undefined) => Ownership> {
  const snap = snapshot ?? await loadSnapshot(db);
  return (crdtsRaw, periodKey) => {
    const raw = String(crdtsRaw ?? "").trim();
    if (!raw) return { crdts: raw, workforceAgentId: null, why: "no-period" };
    const num = bareNumber(raw);
    const list = snap.holders.get(num) ?? [];
    if (raw !== num) { // the file names a label outright
      const h = list.find(x => x.label === raw);
      return { crdts: raw, workforceAgentId: h?.agentId ?? null, why: "previous", holder: h };
    }
    if (raw.includes(",")) return { crdts: raw, workforceAgentId: null, why: "no-period" }; // several numbers in one cell: left as written
    if (list.length === 0) return { crdts: raw, workforceAgentId: null, why: "awaiting-holder" };
    return ownerForPeriod(num, list, periodDays(periodKey));
  };
}

type Spec = {
  name: string; table: any; crdts: any; period: (row: Record<string, unknown>) => string | null; person: boolean; financial: boolean;
  /** Dialer / quality / attendance records: a second copy of a day its owner already has is set aside. Commission is NOT — two commissions for one cycle may be two different amounts, so those are left and reported. */
  setAside?: boolean;
  /** Commission tables: the period is the EARNING month read by earningMonthKey — never the payment month. */
  earned?: boolean;
  /** Commission (money owed): a row tied to a person never changes owner in the repair; a disagreement is listed for Finance. */
  keepOwner?: boolean;
};
const day = (k: string) => (r: Record<string, unknown>) => (typeof r[k] === "string" ? (r[k] as string) : null);
/** Every table that stores a record under a dialer number, and which field says WHEN the record is for. */
export const NUMBER_TABLES: Spec[] = [
  // Batch 77: the earning month only. The payment cycle (and the leaderboard's cycleKey, which the page fills with the
  // PAY cycle) says when it was paid, not who earned it — on a reused number it would hand it to whoever holds it now.
  { name: "Commission", table: commissions, crdts: commissions.crdts, period: r => earningMonthKey(r.performanceMonth as string), person: true, financial: false, earned: true, keepOwner: true },
  { name: "Commission leaderboard", table: commissionLeaderboard, crdts: commissionLeaderboard.crdts, period: r => earningMonthKey(r.performanceMonth as string), person: true, financial: false, earned: true },
  { name: "Monthly performance", table: agentPerformance, crdts: agentPerformance.crdts, period: day("month"), person: true, financial: false, setAside: true },
  { name: "Daily dialer figures", table: cycleStats, crdts: cycleStats.crdts, period: day("date"), person: true, financial: false, setAside: true },
  { name: "Cycle deductions", table: cycleDeductions, crdts: cycleDeductions.crdts, period: day("date"), person: true, financial: false, setAside: true },
  { name: "Cycle overtime", table: cycleOT, crdts: cycleOT.crdts, period: day("date"), person: true, financial: false, setAside: true },
  { name: "Client logouts", table: clientLogouts, crdts: clientLogouts.crdts, period: day("date"), person: true, financial: false, setAside: true },
  { name: "Adherence log", table: adherenceLog, crdts: adherenceLog.crdts, period: day("date"), person: true, financial: false, setAside: true },
  { name: "Quality log", table: qualityLog, crdts: qualityLog.crdts, period: day("date"), person: true, financial: false, setAside: true },
  { name: "Quality flags", table: agentQualityFlags, crdts: agentQualityFlags.crdts, period: day("date"), person: true, financial: false, setAside: true },
  { name: "Violations", table: agentViolations, crdts: agentViolations.crdts, period: day("date"), person: true, financial: false, setAside: true },
  { name: "Coaching sessions", table: coachingSessions, crdts: coachingSessions.crdts, period: day("sessionDate"), person: true, financial: false, setAside: true },
  { name: "Coaching cases", table: coachingCases, crdts: coachingCases.agentCrdts, period: day("cycleKey"), person: false, financial: false, setAside: true },
  // Money is never moved to another label — it is tied to the person by id. Only a missing owner is filled in.
  { name: "Salary rows", table: payrollRecords, crdts: payrollRecords.crdts, period: day("month"), person: true, financial: true },
  { name: "Pay adjustments", table: payrollAdjustments, crdts: payrollAdjustments.crdts, period: day("month"), person: true, financial: true },
];

export type RefileLine = { name: string; moved: number; tied: number; clashes: number; twoPeople: number; aside: number; differs: number; review: number };
/** Where a second copy of a record its owner already has is parked: "114041 (1) copy", "… copy 2". No one holds such a number, so no screen of any employee shows it. */
export const copyLabel = (ownerLabel: string, n = 1) => `${ownerLabel} copy${n > 1 ? ` ${n}` : ""}`;
export const isCopyLabel = (label: string) => /\(\d+\) copy( \d+)?$|^\d+ copy( \d+)?$/.test(label.trim());
/** Batch 77: a clashing record whose FIGURES are not the same as its owner's is parked apart from the exact copies, to be compared. */
export const differsLabel = (ownerLabel: string, n = 1) => `${ownerLabel} differs${n > 1 ? ` ${n}` : ""}`;
export const isDiffersLabel = (label: string) => / differs( \d+)?$/.test(label.trim());
/** The label a set-aside record was parked from: "114041 (1) copy 2" → "114041 (1)". */
export const ownerOfSetAside = (label: string) => label.trim().replace(/ (copy|differs)( \d+)?$/, "");
const NOT_FIGURES = new Set(["id", "crdts", "agentCrdts", "workforceAgentId", "uploadedAt", "uploadedBy", "createdAt", "updatedAt", "__from"]);
const sameValue = (a: unknown, b: unknown) => {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  const x = a instanceof Date ? a.getTime() : a, y = b instanceof Date ? b.getTime() : b;
  if (x === y) return true;
  const sx = String(x).trim(), sy = String(y).trim();
  if (sx === sy) return true;
  return sx !== "" && sy !== "" && Number.isFinite(Number(sx)) && Number.isFinite(Number(sy)) && Number(sx) === Number(sy); // "1.00" is 1
};
/** Which business fields differ between two records (label, owner tie and upload stamps are not figures). Pure. */
export function differingFields(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  return Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).filter(k => !NOT_FIGURES.has(k) && !sameValue(a[k], b[k])).sort();
}
const COPY_TRIES = 6;
export type RefileReport = {
  number: string;
  /** Per table: records moved off the number to their owner, records tied to their owner by id, records left because moving would clash. */
  tables: RefileLine[];
  moved: number; tied: number; clashes: number; twoPeople: number;
  /** Second copies of a record the owner already has for that period: set aside under a "copy" label, shown to nobody. */
  aside: number;
  /** Clashing records whose figures are NOT the same as the owner's: set aside under a "differs" label, to be compared. */
  differs: number;
  /** Commissions the repair will not decide: no readable earning month on a reused number, or tied to one person while the earning month names another. Nothing is changed for them — Finance decides. */
  review: number;
  /** Records under this number that are nobody's: in a gap between two holders, in a period two people share, or undated. */
  unowned: number;
  /** Who the moved records went to, for the message: "Yassmin Marwan (T-46820)" → count. */
  to: Record<string, number>;
  /** Set when the number could not be read completely: NOTHING was changed for it, and its counts mean nothing. */
  failed?: string;
  /** Set (with `failed`) when the plan no longer matches the one that was reviewed. */
  changed?: boolean;
  /** A hash of the exact plan: every row, where it goes, who it is tied to, and what happens to it. */
  version?: string;
};
const emptyReport = (num: string): RefileReport => ({ number: num, tables: [], moved: 0, tied: 0, clashes: 0, twoPeople: 0, aside: 0, differs: 0, review: 0, unowned: 0, to: {} });
/** The fingerprint a person reviewed. "apply" refuses unless the plan it is about to execute has the same one. */
export const reportVersion = (r: RefileReport) => r.version ?? "";

type Outcome = "done" | "clash" | "gone" | "aside" | "differs";
/** Rows read once for a whole check: table name → label → rows. */
export type PreloadedRows = Map<string, Map<string, Array<Record<string, unknown>>>>;
/** Every label a number's records can sit under: the bare number, nobody's, and each holder's. */
export function labelsOf(snap: OwnershipSnapshot, num: string): string[] {
  const { holders, ghosts } = holdersIn(snap, num);
  return Array.from(new Set([num, unownedLabel(num), ...holders.concat(ghosts).map(h => h.label)]));
}
/** One read per table for many numbers (the live check took over a minute reading number by number). Throws on any failed read. */
export async function preloadRows(db: DbExec, snap: OwnershipSnapshot, numbers: string[]): Promise<PreloadedRows> {
  const labels = Array.from(new Set(numbers.flatMap(n => labelsOf(snap, n))));
  const out: PreloadedRows = new Map();
  for (const spec of NUMBER_TABLES) {
    const by = new Map<string, Array<Record<string, unknown>>>();
    for (let i = 0; i < labels.length; i += 200) {
      const part = labels.slice(i, i + 200);
      const rows = await db.select().from(spec.table).where(inArray(spec.crdts, part)) as Array<Record<string, unknown>>;
      for (const r of rows) { const k = String(r[spec.crdts.name] ?? ""); by.set(k, [...(by.get(k) ?? []), r]); }
    }
    out.set(spec.name, by);
  }
  return out;
}
type Change = { spec: Spec; id: number; from: string; set: Record<string, unknown>; line: RefileLine; movedTo: string | null; tie: boolean; period: string | null; outcome?: Outcome; stamped: number | null; row: Record<string, unknown> };
/** Who held a number and when, as text: if this differs between review and apply, the plan is stale. */
const holdersKey = (holders: NumberHolder[]) => JSON.stringify(holders.map(h => [h.agentId, h.label, h.startDay, h.endDay, h.givenDay ?? null, h.current]).sort());
/**
 * Batch 75 (R2): the version is a hash of the plan itself — number, every row's table and id, the label it leaves
 * and the label / person it gets, the date that decided it, what happened to it (moved, clash, already gone), and
 * the hand-over rows that would be written. Two plans with the same COUNTS but a different row, owner or date do
 * not share a version. Pure.
 */
export function planVersion(num: string, changes: Array<{ spec: { name: string }; id: number; from: string; set: Record<string, unknown>; period: string | null; outcome?: string; stamped?: number | null }>, ghosts: Array<{ agentId: number; label: string; endDay: string | null }>, unowned: number, review = 0, holders = ""): string {
  const rows = changes.map(c => [c.spec.name, c.id, c.from, c.stamped ?? "", Object.keys(c.set).sort().map(k => `${k}=${String(c.set[k])}`).join("&"), c.period ?? "", c.outcome ?? "done"].join("|")).sort();
  const extra = ghosts.map(g => [g.agentId, g.label, g.endDay ?? ""].join("|")).sort();
  return createHash("sha256").update(JSON.stringify([num, rows, extra, unowned, review, holders])).digest("hex").slice(0, 32);
}
class RolledBack extends Error { constructor(readonly why: "preview" | "changed") { super(why); } }

/**
 * Re-check every record filed under the BARE number `num` (and those parked as nobody's): each is filed under
 * whoever held the number on its own date.
 *
 * Batch 74 (engineering audit S3): it first READS every table and builds the full plan. If any read fails, the
 * number is reported as failed and NOTHING is written. Otherwise the whole plan for the number is applied in ONE
 * transaction — it lands completely or not at all — and only rows that actually changed are counted.
 * Never deletes, never changes an amount, never moves a salary row or a pay adjustment to another label.
 */
export async function refileNumber(db: DbExec, numRaw: string, opts: {
  dryRun?: boolean; evenIfOneHolder?: boolean; snapshot?: OwnershipSnapshot;
  /** The version the person reviewed. The plan is executed only if it is exactly that one; otherwise nothing is. */
  expect?: string;
  /** Runs INSIDE the transaction after the plan is applied (the audit record): if it throws, nothing is committed. */
  record?: (tx: DbExec, report: RefileReport) => Promise<void>;
  /** Rows already read for this number's labels (preloadRows); when absent they are read here. */
  rows?: PreloadedRows;
} = {}): Promise<RefileReport> {
  const num = bareNumber(numRaw);
  const report = emptyReport(num);
  if (!num) return report;
  let snap: OwnershipSnapshot;
  try { snap = opts.snapshot ?? await loadSnapshot(db); }
  catch (error) { console.error("[refileNumber] cannot read who held", num, error); return { ...report, failed: "the list of who held this number could not be read" }; }
  const { holders: known, ghosts } = holdersIn(snap, num);
  const holders = known.concat(ghosts);
  // Only a number that more than one person has held can have one person's records under another: a number with a
  // single holder is left completely alone.
  if (holders.length < 2 && !(opts.evenIfOneHolder && holders.length === 1)) return report;
  const nobody = unownedLabel(num);
  const nameOf = (h: NumberHolder | undefined) => (h ? `${h.fullName ?? h.traineeCode} (${h.traineeCode})` : "nobody");

  // ── 1. Read everything and plan. No writes yet.
  const plan: Change[] = [];
  const labelled = holders.filter(h => h.label !== num).map(h => h.label);
  for (const spec of NUMBER_TABLES) {
    const line: RefileLine = { name: spec.name, moved: 0, tied: 0, clashes: 0, twoPeople: 0, aside: 0, differs: 0, review: 0 };
    report.tables.push(line);
    // Money rows are never moved to another label, so only the bare number is read for them. Everything else is
    // read under the bare number, under nobody's label AND under each holder's own label (Batch 76).
    const places = spec.financial ? [num] : [num, nobody, ...labelled];
    let rows: Array<Record<string, unknown>> = [];
    try {
      for (const place of places) {
        const found = opts.rows ? (opts.rows.get(spec.name)?.get(place) ?? []) : await db.select().from(spec.table).where(eq(spec.crdts, place)) as Array<Record<string, unknown>>;
        rows = rows.concat(found.map(r => ({ ...r, __from: place })));
      }
    } catch (error) {
      console.error("[refileNumber] cannot read", spec.name, "for", num, error);
      return { ...emptyReport(num), failed: `"${spec.name}" could not be read` };
    }
    for (const row of rows) {
      if (typeof row.id !== "number") continue;
      const from = row.__from as string;
      const underLabel = from !== num && from !== nobody;
      const period = spec.period(row);
      const own = ownerForPeriod(num, holders, periodDays(period));
      const stamped = spec.person ? ((row.workforceAgentId as number | null | undefined) ?? null) : null;
      const stampedHolder = stamped != null ? holders.find(h => h.agentId === stamped) : undefined;
      const set: Record<string, unknown> = {};
      let label: string, toWhom: NumberHolder | undefined;
      if (spec.financial) {
        // A salary row or pay adjustment tied to a person is that person's, whatever the dates say; it never moves.
        label = num;
        if (stamped == null && own.workforceAgentId != null) set.workforceAgentId = own.workforceAgentId;
      } else if (spec.earned && (period == null || (spec.keepOwner && stamped != null))) {
        // Batch 77 — commission. (a) Tied to a person: that person keeps it; it is only filed under their own label.
        // If a readable earning month names someone else, that is a disagreement for Finance, not something the
        // repair settles. (b) No readable earning month: nothing is inferred from the payment month — it stays
        // exactly where it is (a leaderboard entry already tied to a holder is still filed under that holder).
        label = stampedHolder ? stampedHolder.label : from; toWhom = stampedHolder;
        const disagree = period != null && stamped != null && own.workforceAgentId != null && own.workforceAgentId !== stamped;
        const undated = period == null && stamped == null && holders.length > 1 && !underLabel;
        if (disagree || undated) { line.review++; report.review++; }
      } else if (own.workforceAgentId != null) {
        // The date names exactly one holder: the record is theirs — even if an old exit stamped it with the leaver
        // (exits used to sweep an earlier holder's leftovers onto whoever was leaving).
        label = own.crdts; toWhom = own.holder;
        if (spec.person && stamped !== own.workforceAgentId) set.workforceAgentId = own.workforceAgentId;
      } else if (own.why === "two-people" || own.why === "no-period") {
        // Two people share the period, or the record has no usable date: a tie to one of them decides; a record
        // already under someone's label stays there; otherwise it is nobody's.
        if (stamped == null && own.why === "two-people" && !underLabel) line.twoPeople++;
        label = stampedHolder ? stampedHolder.label : underLabel ? from : own.crdts; toWhom = stampedHolder;
      } else if (own.why === "awaiting-holder") {
        // Dated after the last holder left, with nobody holding the number since. Under the bare number it waits
        // there as before. Under someone's label it STAYS with them: moving it onto the bare number would hand it
        // to whoever is given the number next (a last working day entered a day early must not do that).
        label = underLabel ? from : own.crdts;
      } else {
        // Dated in a gap between two holders: nobody's — not the person an old exit stamped it with, and not the
        // label it was swept under.
        label = own.crdts;
        if (spec.person && stamped != null) set.workforceAgentId = null;
      }
      if (label !== from) set[spec.crdts.name] = label;
      if (label === nobody) report.unowned++;
      if (Object.keys(set).length === 0) continue;
      const to = label !== from ? (label === nobody ? "nobody (dated when the number was between two people, or in a period two people share)" : label === num && !toWhom ? "the number itself (dated after the last holder left — it waits for the next one)" : nameOf(toWhom)) : null;
      plan.push({ spec, id: row.id, from, set, line, movedTo: to, tie: label === from, period, stamped, row });
    }
  }
  const count = (c: Change) => {
    if (c.outcome === "clash") { c.line.clashes++; report.clashes++; return; }
    if (c.outcome === "aside") { c.line.aside++; report.aside++; return; }
    if (c.outcome === "differs") { c.line.differs++; report.differs++; return; }
    if (c.outcome === "gone") return; // someone changed it in the meantime: not counted
    if (c.tie) { c.line.tied++; report.tied++; } else { c.line.moved++; report.moved++; report.to[c.movedTo!] = (report.to[c.movedTo!] ?? 0) + 1; }
  };
  const heldBy = holdersKey(holders);
  if (plan.length === 0 && (ghosts.length === 0 || opts.dryRun)) {
    report.version = planVersion(num, plan, ghosts, report.unowned, report.review, heldBy);
    if (!opts.dryRun && opts.expect !== undefined && report.version !== opts.expect) return { ...emptyReport(num), failed: "its records changed since you looked — check again", changed: true };
    return report;
  }

  // ── 2. Execute the whole plan for this number in ONE transaction.
  // A PREVIEW executes the very same statements and then rolls back, so what it shows — including a record that
  // cannot move because its owner already has that period — is exactly what applying does (Batch 75, R2).
  const ownersRows = new Map<string, Array<Record<string, unknown>>>();
  /**
   * Batch 77 (finding 4): the plan was made from rows and a hand-over history read BEFORE this transaction. Before
   * anything is written for a reviewed repair, every row in the plan is read again under lock and must still have
   * the label, the tie and the date it was planned with; and who-held-the-number-when is read again and must be
   * what was reviewed. Any difference — an owner, a date, a last working day — stops the number: nothing is written.
   */
  const stillAsReviewed = async (tx: DbExec): Promise<boolean> => {
    const bySpec = new Map<Spec, Change[]>();
    for (const c of plan) bySpec.set(c.spec, [...(bySpec.get(c.spec) ?? []), c]);
    for (const [spec, changes] of Array.from(bySpec)) {
      const now = new Map<number, Record<string, unknown>>();
      for (let i = 0; i < changes.length; i += 300) {
        const ids = changes.slice(i, i + 300).map(c => c.id);
        for (const r of await (tx.select().from(spec.table).where(inArray(spec.table.id, ids)) as unknown as { for: (m: string) => Promise<Array<Record<string, unknown>>> }).for("update")) now.set(r.id as number, r);
      }
      for (const c of changes) {
        const r = now.get(c.id);
        if (!r || String(r[spec.crdts.name] ?? "") !== c.from) return false;
        if (spec.person && ((r.workforceAgentId as number | null | undefined) ?? null) !== c.stamped) return false;
        if (spec.period(r) !== c.period) return false;
      }
    }
    const fresh = holdersIn(await loadSnapshot(tx), num);
    return holdersKey(fresh.holders.concat(fresh.ghosts)) === heldBy;
  };
  const execute = async (tx: DbExec) => {
    for (const c of plan) {
      try {
        const res = await tx.update(c.spec.table).set(c.set).where(and(eq(c.spec.table.id, c.id), eq(c.spec.crdts, c.from)));
        const affected = (res as unknown as [{ affectedRows?: number }])[0]?.affectedRows;
        c.outcome = affected === 0 ? "gone" : "done";
      } catch (error) {
        // The owner already has a record for that same period under their label: nothing is overwritten.
        if (!isDuplicate(error)) throw error;
        c.outcome = "clash";
        // Batch 76 (owner decision 17 Dec 2026): this row is a SECOND COPY of a record its owner already has. It is
        // set aside under a "copy" label, tied to nobody, so the person holding the number today stops showing it.
        // Nothing is deleted and no figure is changed. A tie-only change (the label stays) is never set aside.
        const target = c.set[c.spec.crdts.name];
        if (typeof target !== "string" || !c.spec.setAside) continue;
        // Batch 77 (finding 6): is it really a copy? It is compared, field by field, with the owner's record(s) for
        // the same period. Identical → "copy". Different figures → "differs": equally hidden from every employee,
        // but kept apart and listed, because the hidden one may be the corrected total.
        const key = `${c.spec.name}|${target}`;
        if (!ownersRows.has(key)) ownersRows.set(key, await tx.select().from(c.spec.table).where(eq(c.spec.crdts, target)) as Array<Record<string, unknown>>);
        const twins = ownersRows.get(key)!.filter(r => r.id !== c.id && c.spec.period(r) === c.period);
        const exact = twins.some(r => differingFields(r, c.row).length === 0);
        for (let n = 1; n <= COPY_TRIES; n++) {
          try {
            const aside: Record<string, unknown> = { [c.spec.crdts.name]: exact ? copyLabel(target, n) : differsLabel(target, n) };
            if (c.spec.person) aside.workforceAgentId = null;
            const res = await tx.update(c.spec.table).set(aside).where(and(eq(c.spec.table.id, c.id), eq(c.spec.crdts, c.from)));
            c.outcome = (res as unknown as [{ affectedRows?: number }])[0]?.affectedRows === 0 ? "gone" : exact ? "aside" : "differs";
            break;
          } catch (again) { if (!isDuplicate(again)) throw again; }
        }
      }
    }
    return planVersion(num, plan, ghosts, report.unowned, report.review, heldBy);
  };
  const transaction = <T>(fn: (tx: DbExec) => Promise<T>) => (db as unknown as { transaction: (f: (tx: DbExec) => Promise<T>) => Promise<T> }).transaction(fn);
  try {
    await transaction(async (tx) => {
      if (!opts.dryRun && opts.expect !== undefined && !(await stillAsReviewed(tx))) throw new RolledBack("changed");
      if (!opts.dryRun) for (const g of ghosts) {
        await tx.insert(crdtsArchive).values({ crdts: g.label, previousAgentId: g.agentId, previousAgentCode: g.traineeCode, previousAgentName: g.fullName, previousStatus: "found from salary records", archivedBy: "Hub", archivedAt: g.endDay ? middayOf(g.endDay) : Date.now() });
      }
      report.version = await execute(tx);
      if (opts.dryRun) throw new RolledBack("preview");
      if (opts.expect !== undefined && report.version !== opts.expect) throw new RolledBack("changed");
      plan.forEach(count);
      if (opts.record) await opts.record(tx, report);
    });
  } catch (error) {
    if (error instanceof RolledBack && error.why === "preview") { plan.forEach(count); return report; }
    if (error instanceof RolledBack) return { ...emptyReport(num), failed: "its records changed since you looked — check again", changed: true };
    console.error("[refileNumber] nothing was changed for", num, error);
    return { ...emptyReport(num), failed: opts.dryRun ? "the check could not be completed" : "the changes could not be saved, so none of them were" };
  }
  return report;
}

function isDuplicate(error: unknown): boolean {
  const e = error as { message?: string; code?: string; cause?: { message?: string; code?: string } };
  return /Duplicate entry|ER_DUP_ENTRY/i.test(`${e?.message ?? ""} ${e?.code ?? ""} ${e?.cause?.message ?? ""} ${e?.cause?.code ?? ""}`);
}

/** The next free "N (k)" label for a number (k ≥ 1), looking at the roster and the hand-over records. */
export async function nextLabel(db: DbExec, num: string): Promise<string> {
  const used = (await loadSnapshot(db)).usedLabels.get(num) ?? new Set<number>();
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
  const { holders, ghosts } = holdersIn(await loadSnapshot(db), num);
  if (holders.concat(ghosts).some(h => h.agentId !== agentId)) return 0; // someone else is part of this number's story: keep the stretches apart
  const rows = (await db.select({ id: crdtsArchive.id, crdts: crdtsArchive.crdts, previousAgentId: crdtsArchive.previousAgentId, previousStatus: crdtsArchive.previousStatus }).from(crdtsArchive).where(eq(crdtsArchive.previousAgentId, agentId)))
    .filter(r => r.previousAgentId === agentId && r.previousStatus !== RETURNED && LABEL.test(r.crdts) && bareNumber(r.crdts) === num);
  let back = 0;
  for (const row of rows) {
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
 * arrived are recorded with the day they were given and re-checked, so nothing from before stays under the bare
 * number. Returns what was done, in words, for the screen (owner rule: anything unusual is said, and stays on screen).
 */
export async function numberChanged(db: DbExec, who: { id: number; traineeCode: string; fullName: string | null; alias?: string | null; agentStatus?: string | null }, oldField: string | null | undefined, newField: string | null | undefined, by: string | null): Promise<NumberChanges> {
  const out: NumberChanges = { released: [], assigned: [], messages: [] };
  const before = entriesOf(oldField), after = entriesOf(newField);
  const name = who.fullName ?? who.traineeCode;
  const stillEmployed = !LEFT.includes(String(who.agentStatus ?? ""));
  const failedNote = (r: RefileReport, num: string) => `The records under CRDTS ${num} could NOT be checked (${r.failed}). Nothing was moved. Open "Reused numbers check" on the Agents page and try again before anyone is paid from this number.`;
  for (const num of before.filter(e => bareNumber(e) === e && !after.includes(e))) {
    if (!stillEmployed) continue; // a leaver's numbers are set aside by the exit itself
    const report = await releaseNumberFromEmployee(db, who, num, by);
    out.released.push(report);
    if (report.failed) { out.messages.push(failedNote(report, num)); continue; }
    out.messages.push(report.moved + report.tied > 0
      ? `${name}'s own records under CRDTS ${num} (${plural(report.moved, "record")}) were set aside and stay theirs. Whoever is given ${num} next starts with nothing from ${name}.`
      : `CRDTS ${num} was taken off ${name}. They had no records under it; whoever is given ${num} next starts clean.`);
    if (report.clashes) out.messages.push(`${plural(report.clashes, "record")} under CRDTS ${num} could not be set aside because ${name} already has a record for the same period. They are still under ${num} — tell the owner before giving the number to someone else.`);
  }
  for (const num of after.filter(e => bareNumber(e) === e && !before.includes(e))) {
    const back = await returnNumberToSamePerson(db, who.id, num);
    if (back > 0) out.messages.push(`${name} held CRDTS ${num} before and nobody had it in between, so ${plural(back, "record")} of theirs under it ${back === 1 ? "is" : "are"} joined back to the number.`);
    // The day the number was given: for someone already employed, this — not their hiring date — starts their time under it.
    await db.insert(crdtsArchive).values({ crdts: num, newAgentId: who.id, newAgentCode: who.traineeCode, newAgentName: who.fullName, previousStatus: GIVEN, archivedBy: by, archivedAt: Date.now() });
    const report = await refileNumber(db, num);
    out.assigned.push(report);
    if (report.failed) { out.messages.push(failedNote(report, num)); continue; }
    const tenures = tenuresOf(holdersIn(await loadSnapshot(db), num).holders);
    const me = tenures.find(h => h.agentId === who.id && h.current);
    const past = tenures.filter(h => !h.current && h.agentId !== who.id);
    if (!past.length && !report.moved && !report.twoPeople && !report.clashes && !report.aside) continue; // a number nobody used before: nothing to say
    const since = me?.from ? ` Records count for ${name} from ${me.from}.` : "";
    // Batch 75 (R1): the Hub knows the day the number was typed in, not the day the client issued it.
    const typedLate = !!me?.from && !!me.givenDay && me.from === me.givenDay && !!me.startDay && me.startDay < me.givenDay && past.length > 0;
    out.messages.push(`CRDTS ${num} was used before${past.length ? ` by ${list(past.map(h => `${h.fullName ?? h.traineeCode} (${h.traineeCode})`))}` : ""}. Their salary, commission and dialer records stay theirs — nothing is carried over to ${name}.${since}`);
    if (typedLate) out.messages.push(`The Hub counts ${name}'s use of CRDTS ${num} from the day it was entered here (${me!.from}), not from their join date (${me!.startDay}). If ${name} was already dialling on ${num} before ${me!.from}, open "Reused numbers check" on the Agents page and set the real first day — until then, records dated before ${me!.from} count for nobody.`);
    if (report.moved) out.messages.push(`${plural(report.moved, "older record")} still filed under ${num} ${report.moved === 1 ? "was" : "were"} moved to ${list(Object.entries(report.to).map(([w, n]) => `${w}: ${n}`))}.`);
    if (report.unowned) out.messages.push(`${plural(report.unowned, "record")} under ${num} ${report.unowned === 1 ? "belongs" : "belong"} to nobody: dated when the number was between two people, or covering a period two people share. ${report.unowned === 1 ? "It counts" : "They count"} for nobody and ${report.unowned === 1 ? "is" : "are"} shown to no employee. If ${name} really used the number earlier, set the real first day in "Reused numbers check" on the Agents page.`);
    if (report.aside) out.messages.push(`${plural(report.aside, "older record")} under ${num} ${report.aside === 1 ? "was a second copy" : "were second copies"} of ${report.aside === 1 ? "a record" : "records"} an earlier holder already has. ${report.aside === 1 ? "It was" : "They were"} set aside — nothing was deleted, and no employee sees ${report.aside === 1 ? "it" : "them"}.`);
    if (report.clashes) out.messages.push(`${plural(report.clashes, "older record")} under ${num} could not be moved because the previous holder already has a record for the same period. Tell the owner — until it is sorted, ${report.clashes === 1 ? "it shows" : "they show"} under ${name}.`);
  }
  return out;
}

/**
 * Batch 77 (finding 6): the records already set aside — are they really copies? Every record under a "copy" or
 * "differs" label is compared with its owner's record(s) for the same period. Read-only.
 */
export type SetAsideReview = {
  identical: number; different: number; alone: number;
  tables: Array<{ name: string; identical: number; different: number; alone: number }>;
  /** Up to `limit` records whose figures are not the same as the owner's kept record, with the fields that differ. */
  differences: Array<{ table: string; label: string; owner: string; period: string | null; fields: Array<{ field: string; kept: string; setAside: string }> }>;
  truncated: boolean;
};
export async function reviewSetAside(db: DbExec, limit = 500): Promise<SetAsideReview> {
  const out: SetAsideReview = { identical: 0, different: 0, alone: 0, tables: [], differences: [], truncated: false };
  const text = (v: unknown) => (v == null ? "" : v instanceof Date ? v.toISOString() : String(v));
  for (const spec of NUMBER_TABLES) {
    if (!spec.setAside) continue;
    const parked = (await db.select().from(spec.table).where(or(like(spec.crdts, "% copy%"), like(spec.crdts, "% differs%"))) as Array<Record<string, unknown>>)
      .filter(r => { const l = String(r[spec.crdts.name] ?? ""); return isCopyLabel(l) || isDiffersLabel(l); });
    const line = { name: spec.name, identical: 0, different: 0, alone: 0 };
    const owners = Array.from(new Set(parked.map(r => ownerOfSetAside(String(r[spec.crdts.name])))));
    const kept = new Map<string, Array<Record<string, unknown>>>();
    for (let i = 0; i < owners.length; i += 200) {
      for (const r of await db.select().from(spec.table).where(inArray(spec.crdts, owners.slice(i, i + 200))) as Array<Record<string, unknown>>) {
        const k = String(r[spec.crdts.name]); kept.set(k, [...(kept.get(k) ?? []), r]);
      }
    }
    for (const r of parked) {
      const label = String(r[spec.crdts.name]), owner = ownerOfSetAside(label), period = spec.period(r);
      const twins = (kept.get(owner) ?? []).filter(k => spec.period(k) === period);
      if (twins.length === 0) { line.alone++; continue; } // the owner has no record for that period any more
      const closest = twins.map(k => ({ k, d: differingFields(k, r) })).sort((a, b) => a.d.length - b.d.length)[0]!;
      if (closest.d.length === 0) { line.identical++; continue; }
      line.different++;
      if (out.differences.length < limit) out.differences.push({ table: spec.name, label, owner, period, fields: closest.d.map(f => ({ field: f, kept: text(closest.k[f]), setAside: text(r[f]) })) });
      else out.truncated = true;
    }
    out.identical += line.identical; out.different += line.different; out.alone += line.alone;
    if (line.identical || line.different || line.alone) out.tables.push(line);
  }
  return out;
}
