/**
 * Batch 46 — every team is its own unit, the default team included (owner report 25 Nov 2026):
 * picking Tanis showed EVERY agent in the Operation Plan, because "agents in no team" was never sent to the server.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { inPickedTeam } from "./routers";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("which agents belong to the picked team", () => {
  const inHtg = { teamId: 7 }, inMem = { teamId: 8 }, inTanis = { teamId: null }, legacy = {};
  it("a team id means that team only", () => {
    expect([inHtg, inMem, inTanis, legacy].filter(a => inPickedTeam(a, { teamId: 7 }))).toEqual([inHtg]);
  });
  it("the default team means agents in NO team — never the agents of HTG or MEM", () => {
    expect([inHtg, inMem, inTanis, legacy].filter(a => inPickedTeam(a, { noTeam: true }))).toEqual([inTanis, legacy]);
  });
  it("nothing picked means everyone", () => {
    expect([inHtg, inMem, inTanis].filter(a => inPickedTeam(a, {}))).toHaveLength(3);
  });
  it("a team id wins if both are sent", () => {
    expect(inPickedTeam(inTanis, { teamId: 7, noTeam: true })).toBe(false);
    expect(inPickedTeam(inHtg, { teamId: 7, noTeam: true })).toBe(true);
  });
  it("the three teams never share an agent", () => {
    const all = [inHtg, inMem, inTanis, { teamId: 7 }, { teamId: null }];
    const groups = [{ teamId: 7 }, { teamId: 8 }, { noTeam: true }].map(p => all.filter(a => inPickedTeam(a, p)));
    expect(groups.reduce((n, g) => n + g.length, 0)).toBe(all.length);
  });
});

describe("the server uses it for the plan (week and month) and the forecast", () => {
  const routers = read("./routers.ts");
  const db = read("./db.ts");
  it("all three calls accept the default-team flag", () => {
    expect(routers.match(/teamId: z\.number\(\)\.int\(\)\.positive\(\)\.optional\(\), noTeam: z\.boolean\(\)\.optional\(\) \}\)\)/g)).toHaveLength(3);
  });
  it("both plans filter with the shared rule", () => {
    expect(routers.match(/inPickedTeam\(a, input\)/g)).toHaveLength(2);
    expect(routers).not.toContain("input.teamId == null || a.teamId === input.teamId");
  });
  it("the forecast asks the database for agents with no team", () => {
    expect(routers).toContain('input.teamId ?? (input.noTeam ? "none" : null));');
    expect(db).toContain('teamId === "none" ? [isNull(workforceAgents.teamId)] : teamId != null ? [eq(workforceAgents.teamId, teamId)] : []');
  });
});

describe("the Operations page", () => {
  const page = read("../client/src/pages/Operations.tsx");
  it("sends the picked team — or the default team — to the plan and the forecast", () => {
    expect(page).toContain('const teamArg = selectedTeam ? { teamId: selectedTeam.id } : teamFilter === "none" ? { noTeam: true } : {};');
    expect(page).toContain("{ campaignId: effPlanCampaignId!, weekOffset: planWeekOffset, ...teamArg },");
    expect(page).toContain("{ campaignId: effForecastCampaignId!, ...teamArg },");
    expect(page).not.toContain("...(selectedTeam ? { teamId: selectedTeam.id } : {})");
  });
  it("the break schedule lists only the picked team's agents, the default team included", () => {
    expect(page).toContain('teamFilter === "none" ? (agents as WorkforceAgent[]).filter(a => a.teamId == null)');
  });
  it("a team's plan and forecast offer only that team's campaigns, and never keep another team's campaign", () => {
    expect(page.match(/teamCampaigns\.length \? visibleCampaigns\.filter\(c => teamCampaigns\.includes\(c\.id\)\)/g)).toHaveLength(2);
    expect(page).toContain("if (teamCampaigns.length > 1 && chosen != null && !teamCampaigns.includes(chosen)) return null;");
    expect(page).toContain("if (teamCampaigns.length === 1) return teamCampaigns[0]!;");
    expect(page).toContain("const effPlanCampaignId = campaignForTeam(planCampaignId);");
    expect(page).toContain("const effForecastCampaignId = campaignForTeam(forecastCampaignId);");
  });
  it("the plan and forecast say which team they show, Tanis included", () => {
    expect(page).toContain('const pickedTeamName = selectedTeam?.name ?? (teamFilter === "none" ? DEFAULT_TEAM_NAME : null);');
    expect(page.match(/\{pickedTeamName && <span className="text-sm font-medium">Team \{pickedTeamName\}/g)).toHaveLength(2);
  });
});
