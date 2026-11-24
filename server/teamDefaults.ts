/**
 * Batch 39 (owner decision 23 Nov 2026) — a team has its own team lead and weekly off days.
 * They are the team's DEFAULTS: an agent receives them when they join the team, and "apply to the team" gives them
 * to everyone already in it. An agent can still be given different off days afterwards (a swap, a special case).
 */
import { TRPCError } from "@trpc/server";

export type TeamDefaults = { teamLeader?: string | null; offDay1?: number | null; offDay2?: number | null };

const isDay = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 6;

/** Refuses impossible off days. A second off day needs a first, and they must differ. */
export function assertTeamOffDays(offDay1: number | null | undefined, offDay2: number | null | undefined): void {
  if (offDay1 != null && !isDay(offDay1)) throw new TRPCError({ code: "BAD_REQUEST", message: "Off day must be a day of the week." });
  if (offDay2 != null && !isDay(offDay2)) throw new TRPCError({ code: "BAD_REQUEST", message: "Second off day must be a day of the week." });
  if (offDay2 != null && offDay1 == null) throw new TRPCError({ code: "BAD_REQUEST", message: "Set the first off day before the second." });
  if (offDay1 != null && offDay1 === offDay2) throw new TRPCError({ code: "BAD_REQUEST", message: "The two off days must be different." });
}

/** What to write on an agent so they follow their team. Empty when the team sets nothing — the agent keeps theirs. */
export function agentChangesFromTeam(team: TeamDefaults): { teamLeader?: string; offDay1?: number; offDay2?: number | null } {
  const out: { teamLeader?: string; offDay1?: number; offDay2?: number | null } = {};
  const lead = team.teamLeader?.trim();
  if (lead) out.teamLeader = lead;
  if (isDay(team.offDay1)) {
    out.offDay1 = team.offDay1;
    out.offDay2 = isDay(team.offDay2) ? team.offDay2 : null; // a one-off-day team clears a leftover second day
  }
  return out;
}

/** Agents planned to work on each weekday (Sun..Sat) from weekly off days alone — leave and swaps are not counted. */
export function plannedPerWeekday(agents: ReadonlyArray<{ offDay1?: number | null; offDay2?: number | null }>): number[] {
  return [0, 1, 2, 3, 4, 5, 6].map(day => agents.filter(a => a.offDay1 !== day && a.offDay2 !== day).length);
}
