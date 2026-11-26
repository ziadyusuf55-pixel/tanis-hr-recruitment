/**
 * Batch 41 (owner decision 24 Nov 2026) — the teams of a client, side by side.
 *
 * A team belongs to the CLIENT (Tanis, HTG, MEM under Apello) and can be given several of the client's campaigns.
 * One box per team. Tapping a box makes the whole page — Agents, Headcount Forecast, Operation Plan and Break
 * Schedule — show that team only; tapping it again shows everyone.
 *
 * "Tanis" is the default team: every agent of the client who has not been put in another team. It needs no setup.
 *
 * The weekday numbers are agents planned to work from weekly off days alone; approved leave and one-week swaps are
 * in the full Operation Plan.
 */
import { Pencil, Plus } from "lucide-react";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export const DEFAULT_TEAM_NAME = "Tanis";

type OverviewAgent = { campaignId?: number | null; teamId?: number | null; offDay1?: number | null; offDay2?: number | null; teamLeader?: string | null };
export type OverviewTeam = {
  id: number; name: string; clientId?: number | null; campaignId?: number | null; campaignIds?: number[] | null;
  minHeadcount: number; isActive: boolean; teamLeader?: string | null; offDay1?: number | null; offDay2?: number | null;
};
type OverviewCampaign = { id: number; name: string };

export function plannedPerWeekday(agents: ReadonlyArray<OverviewAgent>): number[] {
  return DAYS.map((_, day) => agents.filter(a => a.offDay1 !== day && a.offDay2 !== day).length);
}

/** The campaigns a team works on: its list, or the single campaign of a team saved before Batch 41. */
export function teamCampaignIds(team: Pick<OverviewTeam, "campaignId" | "campaignIds">): number[] {
  if (Array.isArray(team.campaignIds) && team.campaignIds.length) return team.campaignIds;
  return team.campaignId ? [team.campaignId] : [];
}

function offDaysLabel(d1?: number | null, d2?: number | null): string {
  const days = [d1, d2].filter((d): d is number => d != null && d >= 0 && d <= 6).map(d => DAYS[d]);
  return days.length ? days.join(" + ") : "not set";
}

/** The most common team lead among a group of agents — for the default team, which has no record of its own. */
function commonLead(agents: ReadonlyArray<OverviewAgent>): string | null {
  const counts = new Map<string, number>();
  for (const a of agents) if (a.teamLeader) counts.set(a.teamLeader, (counts.get(a.teamLeader) ?? 0) + 1);
  if (counts.size === 0) return null;
  const sorted = Array.from(counts.entries()).sort((x, y) => y[1] - x[1]);
  return sorted.length === 1 ? sorted[0]![0] : `${sorted[0]![0]} +${sorted.length - 1}`;
}

export function TeamsOverview({ campaigns, teams, agents, teamFilter, onPickTeam, canWrite, onAddTeam, onEditTeam, defaultTeam, onEditDefault }: {
  /** Batch 47: the default team's own settings (minimum headcount, team lead, off days), when saved. */
  defaultTeam?: { minHeadcount: number | null; teamLeader: string | null; offDay1: number | null; offDay2: number | null } | null;
  onEditDefault?: () => void;
  /** The client's campaigns. */
  campaigns: ReadonlyArray<OverviewCampaign>;
  teams: ReadonlyArray<OverviewTeam>;
  /** The client's active, non-demo agents. */
  agents: ReadonlyArray<OverviewAgent>;
  teamFilter: string;
  onPickTeam: (filter: string) => void;
  canWrite: boolean;
  onAddTeam: () => void;
  onEditTeam: (team: OverviewTeam) => void;
}) {
  const active = teams.filter(t => t.isActive);
  const inNoTeam = agents.filter(a => a.teamId == null || !active.some(t => t.id === a.teamId));
  const campaignName = (id: number) => campaigns.find(c => c.id === id)?.name ?? null;
  const boxes: Array<{ key: string; filter: string; name: string; lead: string | null; off: string; campaigns: string; count: number; min: number | null; planned: number[]; team: OverviewTeam | null }> = [
    {
      key: "none", filter: "none", name: DEFAULT_TEAM_NAME, lead: defaultTeam?.teamLeader?.trim() || commonLead(inNoTeam),
      off: defaultTeam?.offDay1 != null ? offDaysLabel(defaultTeam.offDay1, defaultTeam.offDay2) : "per agent",
      campaigns: "All campaigns", count: inNoTeam.length, min: defaultTeam?.minHeadcount ?? null, planned: plannedPerWeekday(inNoTeam), team: null,
    },
    ...active.map(team => {
      const members = agents.filter(a => a.teamId === team.id);
      const names = teamCampaignIds(team).map(campaignName).filter((n): n is string => !!n);
      return {
        key: String(team.id), filter: String(team.id), name: team.name,
        lead: team.teamLeader?.trim() || commonLead(members), off: offDaysLabel(team.offDay1, team.offDay2),
        campaigns: names.length ? names.join(", ") : "No campaigns yet", count: members.length, min: team.minHeadcount,
        planned: plannedPerWeekday(members), team,
      };
    }),
  ];
  return (
    <div className="mb-4">
      <div className="flex items-baseline justify-between gap-2 mb-2">
        <span className="text-xs font-semibold text-muted-foreground">Teams</span>
        <span className="text-[11px] text-muted-foreground">Tap a team to see only its agents, forecast, operation plan and break schedule. Tap again for everyone.</span>
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {boxes.map(box => {
          const picked = teamFilter === box.filter;
          return (
            <div key={box.key} role="button" tabIndex={0}
              onClick={() => onPickTeam(picked ? "all" : box.filter)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPickTeam(picked ? "all" : box.filter); } }}
              className={`rounded-xl border p-3 cursor-pointer transition-colors ${picked ? "border-primary bg-primary/10" : "bg-card hover:bg-muted/50"}`}
              aria-pressed={picked}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold truncate">{box.name}</p>
                  <p className={`text-xs ${box.min != null && box.count < box.min ? "text-amber-600" : "text-muted-foreground"}`}>
                    {box.count} {box.count === 1 ? "agent" : "agents"}{box.min != null ? ` · min ${box.min}/day` : ""}
                  </p>
                </div>
                {canWrite && (box.team || onEditDefault) && (
                  <button type="button" aria-label={`Edit team ${box.name}`} className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-background"
                    onClick={(e) => { e.stopPropagation(); if (box.team) onEditTeam(box.team); else onEditDefault?.(); }}>
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground mt-1.5">TL: {box.lead ?? "not set"} · Off: {box.off}</p>
              <p className="text-[11px] text-muted-foreground truncate" title={box.campaigns}>Campaigns: {box.campaigns}</p>
              <div className="mt-2 grid grid-cols-7 gap-1 text-center">
                {box.planned.map((n, i) => (
                  <div key={i} className="rounded bg-muted/60 py-1">
                    <p className="text-[9px] text-muted-foreground leading-none">{DAYS[i]}</p>
                    <p className={`text-xs tabular-nums font-medium leading-tight mt-0.5 ${box.min != null && n < box.min ? "text-red-600" : ""}`}>{n}</p>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
        {canWrite && (
          <button type="button" onClick={onAddTeam}
            className="rounded-xl border border-dashed border-primary/50 text-primary hover:bg-primary/5 p-3 min-h-[120px] inline-flex flex-col items-center justify-center gap-1 text-sm font-medium">
            <Plus className="h-4 w-4" /> Add team
            <span className="text-[11px] font-normal text-muted-foreground">e.g. HTG, MEM</span>
          </button>
        )}
      </div>
    </div>
  );
}
