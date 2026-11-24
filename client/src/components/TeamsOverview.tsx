/**
 * Batch 39 (owner decision 23 Nov 2026) — campaigns side by side, each showing its teams and the weekly plan.
 *
 * One card per campaign. Inside it, one row per team plus a "Tanis (default)" row for agents who are in the campaign
 * but in no team. Each row shows the team lead, the team's off days, how many agents it has against its minimum, and
 * how many are planned to work on each weekday. The weekday numbers come from weekly off days only — approved leave
 * and one-week swaps are in the full Operation Plan below, which opens when a row is tapped.
 */
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export const DEFAULT_TEAM_NAME = "Tanis (default)";

type OverviewAgent = { campaignId?: number | null; teamId?: number | null; offDay1?: number | null; offDay2?: number | null; teamLeader?: string | null };
type OverviewTeam = { id: number; name: string; campaignId: number | null; minHeadcount: number; isActive: boolean; teamLeader?: string | null; offDay1?: number | null; offDay2?: number | null };
type OverviewCampaign = { id: number; name: string; minHeadcount: number; workDays?: "all" | "weekdays" };

export function plannedPerWeekday(agents: ReadonlyArray<OverviewAgent>): number[] {
  return DAYS.map((_, day) => agents.filter(a => a.offDay1 !== day && a.offDay2 !== day).length);
}

function offDaysLabel(d1?: number | null, d2?: number | null): string {
  const days = [d1, d2].filter((d): d is number => d != null && d >= 0 && d <= 6).map(d => DAYS[d]);
  return days.length ? days.join(" + ") : "not set";
}

/** The most common team lead among a group of agents — used for the default row, which has no team record. */
function commonLead(agents: ReadonlyArray<OverviewAgent>): string | null {
  const counts = new Map<string, number>();
  for (const a of agents) if (a.teamLeader) counts.set(a.teamLeader, (counts.get(a.teamLeader) ?? 0) + 1);
  if (counts.size === 0) return null;
  const sorted = Array.from(counts.entries()).sort((x, y) => y[1] - x[1]);
  return sorted.length === 1 ? sorted[0]![0] : `${sorted[0]![0]} +${sorted.length - 1}`;
}

export function TeamsOverview({ campaigns, teams, agents, teamFilter, onPickTeam }: {
  campaigns: ReadonlyArray<OverviewCampaign>;
  teams: ReadonlyArray<OverviewTeam>;
  /** Active, non-demo agents only. */
  agents: ReadonlyArray<OverviewAgent>;
  teamFilter: string;
  onPickTeam: (filter: string) => void;
}) {
  if (campaigns.length === 0) return null;
  return (
    <div className="mb-4">
      <div className="flex items-baseline justify-between gap-2 mb-2">
        <span className="text-xs font-semibold text-muted-foreground">Campaigns, teams and weekly plan</span>
        <span className="text-[11px] text-muted-foreground">Numbers per day = agents planned to work, from weekly off days. Tap a team for its full plan.</span>
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {campaigns.map(campaign => {
          const inCampaign = agents.filter(a => a.campaignId === campaign.id);
          const campaignTeams = teams.filter(t => t.isActive && t.campaignId === campaign.id);
          const noTeam = inCampaign.filter(a => a.teamId == null || !campaignTeams.some(t => t.id === a.teamId));
          const weekend = (day: number) => campaign.workDays === "weekdays" && (day === 5 || day === 6);
          const rows: Array<{ key: string; name: string; lead: string | null; off: string; count: number; min: number | null; planned: number[]; filter: string }> = [
            ...campaignTeams.map(team => {
              const members = inCampaign.filter(a => a.teamId === team.id);
              return {
                key: String(team.id), name: team.name, lead: team.teamLeader?.trim() || commonLead(members),
                off: offDaysLabel(team.offDay1, team.offDay2), count: members.length, min: team.minHeadcount,
                planned: plannedPerWeekday(members), filter: String(team.id),
              };
            }),
          ];
          if (noTeam.length > 0 || campaignTeams.length === 0) {
            rows.push({
              key: "none", name: DEFAULT_TEAM_NAME, lead: commonLead(noTeam), off: "per agent",
              count: noTeam.length, min: campaignTeams.length === 0 ? campaign.minHeadcount : null,
              planned: plannedPerWeekday(noTeam), filter: "none",
            });
          }
          const total = plannedPerWeekday(inCampaign);
          return (
            <div key={campaign.id} className="rounded-xl border bg-card p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold truncate">{campaign.name}</p>
                <span className={`text-xs font-medium ${inCampaign.length >= campaign.minHeadcount ? "text-muted-foreground" : "text-amber-600"}`}>
                  {inCampaign.length} agents · min {campaign.minHeadcount}/day
                </span>
              </div>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[10px] text-muted-foreground">
                      <th className="text-left font-medium py-1 pr-2">Team</th>
                      {DAYS.map((d, i) => <th key={d} className={`font-medium px-1 text-center ${weekend(i) ? "opacity-40" : ""}`}>{d}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(row => {
                      const active = teamFilter === row.filter;
                      return (
                        <tr key={row.key} className={`border-t cursor-pointer hover:bg-muted/50 ${active ? "bg-primary/10" : ""}`}
                          onClick={() => onPickTeam(active ? "all" : row.filter)} title="Show this team's agents, forecast, operation plan and break schedule">
                          <td className="py-1.5 pr-2 align-top">
                            <p className="font-medium whitespace-nowrap">
                              {row.name}{" "}
                              <span className={row.min != null && row.count < row.min ? "text-amber-600" : "text-muted-foreground"}>
                                · {row.count}{row.min != null ? `/${row.min}` : ""}
                              </span>
                            </p>
                            <p className="text-[10px] text-muted-foreground whitespace-nowrap">TL: {row.lead ?? "not set"} · Off: {row.off}</p>
                          </td>
                          {row.planned.map((n, i) => (
                            <td key={i} className={`px-1 text-center tabular-nums align-top pt-1.5 ${weekend(i) ? "opacity-40" : row.min != null && n < row.min ? "text-red-600 font-semibold" : ""}`}>{weekend(i) ? "–" : n}</td>
                          ))}
                        </tr>
                      );
                    })}
                    {rows.length > 1 && (
                      <tr className="border-t font-medium">
                        <td className="py-1.5 pr-2">All teams</td>
                        {total.map((n, i) => (
                          <td key={i} className={`px-1 text-center tabular-nums ${weekend(i) ? "opacity-40" : n < campaign.minHeadcount ? "text-red-600" : ""}`}>{weekend(i) ? "–" : n}</td>
                        ))}
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
