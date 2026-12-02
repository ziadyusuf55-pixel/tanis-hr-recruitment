/**
 * Batch 59 (owner request 3 Dec 2026) — insights over the weekly client feedback, so it can be tracked:
 * how each week went overall, how each agent's tone moved from week to week, and who needs attention.
 * Pure arithmetic over the saved notes; it never changes one.
 */
import { parseFeedback } from "./feedbackFormat";

export type Tone = "positive" | "neutral" | "needs_improvement";
export type InsightEntry = { workforceAgentId: number; weekOf: string; sentiment: Tone; feedback: string };
export type InsightPerson = {
  id: number; traineeCode: string; fullName: string | null;
  /** On the client's agent list today. */
  active: boolean;
  /** YYYY-MM-DD the person started (join date, else record created); a week before it is never "missing". */
  startKey: string | null;
};
const SCORE: Record<Tone, number> = { positive: 1, neutral: 0, needs_improvement: -1 };

/** The Monday `n` weeks before/after a Monday. */
export function shiftWeek(monday: string, weeks: number): string {
  const d = new Date(`${monday}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + weeks * 7);
  return d.toISOString().slice(0, 10);
}
/** `count` Mondays ending with `lastMonday`, oldest first. */
export const weekRange = (lastMonday: string, count: number) => Array.from({ length: count }, (_, i) => shiftWeek(lastMonday, i - (count - 1)));

/** One improvement point reduced to its wording, so "Rebuild outbound (35, 22)" and "Rebuild outbound (35, 22, 18)" match. */
export function pointKey(line: string): string {
  return line.toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
}
const pointsOf = (feedback: string) => parseFeedback(feedback).improvements.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^no areas? /i.test(l) && pointKey(l).length >= 8);

export function feedbackInsights(people: InsightPerson[], entries: InsightEntry[], weeks: string[]) {
  const inWindow = entries.filter(e => weeks.includes(e.weekOf));
  const lastWeek = weeks[weeks.length - 1]!;
  const sunday = (monday: string) => shiftWeek(monday, 1); // exclusive end of that week
  const startedBy = (p: InsightPerson, monday: string) => !p.startKey || p.startKey < sunday(monday);

  const perPerson = people.map(p => {
    const mine = inWindow.filter(e => e.workforceAgentId === p.id).sort((a, b) => a.weekOf.localeCompare(b.weekOf));
    const byWeek = new Map(mine.map(e => [e.weekOf, e]));
    const tones = weeks.map(w => byWeek.get(w)?.sentiment ?? null);
    const latest = mine[mine.length - 1] ?? null;
    const previous = mine[mine.length - 2] ?? null;
    const trend = latest && previous ? (SCORE[latest.sentiment] > SCORE[previous.sentiment] ? "up" : SCORE[latest.sentiment] < SCORE[previous.sentiment] ? "down" : "same") : null;
    const weeksSinceNote = latest ? weeks.length - 1 - weeks.indexOf(latest.weekOf) : null;
    const before = previous ? new Set(pointsOf(previous.feedback).map(pointKey)) : new Set<string>();
    const repeated = latest ? pointsOf(latest.feedback).filter(l => before.has(pointKey(l))) : [];
    const flags: string[] = [];
    if (latest?.sentiment === "needs_improvement" && previous?.sentiment === "needs_improvement") flags.push("Needs improvement two notes in a row");
    else if (trend === "down") flags.push(`Tone dropped since the week of ${previous!.weekOf}`);
    for (const line of repeated) flags.push(`Same point raised again: ${line}`);
    if (p.active) {
      // Weeks at the end of the window with no note — counting only weeks the person had already started.
      let quiet = 0;
      for (let i = weeks.length - 1; i >= 0 && tones[i] === null && startedBy(p, weeks[i]!); i--) quiet++;
      if (quiet >= 2) flags.push(`No note for the last ${quiet} weeks`);
    }
    return {
      id: p.id, traineeCode: p.traineeCode, fullName: p.fullName, active: p.active, tones, notes: mine.length,
      latest: latest ? { weekOf: latest.weekOf, sentiment: latest.sentiment, improvements: parseFeedback(latest.feedback).improvements } : null,
      trend, weeksSinceNote, flags,
    };
  }).filter(p => p.active || p.notes > 0);

  const perWeek = weeks.map(weekOf => {
    const rows = inWindow.filter(e => e.weekOf === weekOf);
    const noted = new Set(rows.map(r => r.workforceAgentId));
    return {
      weekOf,
      positive: rows.filter(r => r.sentiment === "positive").length,
      neutral: rows.filter(r => r.sentiment === "neutral").length,
      needsImprovement: rows.filter(r => r.sentiment === "needs_improvement").length,
      total: rows.length,
      /** Agents on the list today, already started that week, with no note. */
      missing: people.filter(p => p.active && startedBy(p, weekOf) && !noted.has(p.id)).length,
    };
  });

  const order = (p: (typeof perPerson)[number]) => (p.flags.length ? 0 : 1);
  perPerson.sort((a, b) => order(a) - order(b) || b.flags.length - a.flags.length || String(a.fullName ?? "").localeCompare(String(b.fullName ?? "")));
  return { weeks, lastWeek, perWeek, people: perPerson, attention: perPerson.filter(p => p.flags.length).length };
}
