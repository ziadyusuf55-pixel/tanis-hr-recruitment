/**
 * Batch 41 — teams belong to the CLIENT (owner decision 24 Nov 2026).
 * Tanis (default), HTG and MEM each cover the whole client; a team is given a list of the client's campaigns and may
 * hold agents from any of them. The old Teams list under the tab is gone; teams are managed from their boxes.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cleanCampaignIds, nextTeamId, teamFitsClient } from "./teamAssignments";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("the rule", () => {
  it("a team fits an agent when both are under the same client — the campaign does not matter", () => {
    expect(teamFitsClient({ clientId: 4 }, 4)).toBe(true);
    expect(teamFitsClient({ clientId: 4 }, 5)).toBe(false);
    expect(teamFitsClient({ clientId: 4 }, null)).toBe(false);
    expect(teamFitsClient({ clientId: null }, null)).toBe(false);
    expect(teamFitsClient(undefined, 4)).toBe(false);
  });
  it("changing campaign keeps the team; only an explicit choice changes it", () => {
    expect(nextTeamId({ campaignId: 10, teamId: 7 }, { campaignId: 11 })).toBe(7);
    expect(nextTeamId({ campaignId: 10, teamId: 7 }, { teamId: null })).toBeNull();
    expect(nextTeamId({ campaignId: 10, teamId: 7 }, { teamId: 8 })).toBe(8);
  });
  it("a campaign list is cleaned: positive whole numbers, no repeats, order kept", () => {
    expect(cleanCampaignIds([3, "4", 3, 0, -1, 2.5, null, "x", 9])).toEqual([3, 4, 9]);
    expect(cleanCampaignIds(null)).toEqual([]);
    expect(cleanCampaignIds("3")).toEqual([]);
  });
});

describe("the server", () => {
  const routers = read("./routers.ts");
  const db = read("./db.ts");
  const teamsRouter = routers.slice(routers.indexOf("const teamsRouter = router({"), routers.indexOf("export const appRouter = router({"));
  it("every campaign given to a team must belong to the team's client", () => {
    const owner = routers.slice(routers.indexOf("async function teamOwner("), routers.indexOf("const teamsRouter = router({"));
    expect(owner).toContain('"A team needs a client"');
    expect(owner).toContain("found.filter(c => c.clientId === clientId)");
    expect(owner).toContain('"Every campaign given to a team must belong to the team\'s client"');
  });
  it("create and update no longer require a single campaign", () => {
    expect(teamsRouter).not.toContain("Campaign is required for a team");
    expect(teamsRouter).toContain("campaignId: z.number().int().positive().optional(), campaignIds: z.array(z.number().int().positive()).max(100).optional()");
  });
  it("agents block moving a team to another client or deactivating it — not changing its campaigns", () => {
    expect(teamsRouter).toContain("if (linked && (clientId !== team.clientId || input.isActive === false)) {");
    expect(teamsRouter).not.toContain("campaignId !== team.campaignId ||");
  });
  it("an agent moved to another client's campaign leaves a team they did not explicitly keep", () => {
    expect(db).toContain("async function workforceTeamFitsCampaign(");
    expect(db).toContain("return teamFitsClient(team, campaign?.clientId ?? null);");
  });
  it("the team list still loads before the new column exists", () => {
    expect(teamsRouter).toContain("teamLeader|offDay1|offDay2|campaignIds|Unknown column");
    expect(teamsRouter).toContain("campaignIds: null as number[] | null");
  });
  it("the migration adds one optional column and is safe to run twice", () => {
    const sql = read("../drizzle/0040_team_campaigns.sql");
    expect(sql).toContain("COLUMN_NAME = 'campaignIds') = 0");
    expect(sql).toContain("ADD COLUMN `campaignIds` JSON NULL");
    expect(sql).not.toMatch(/DROP|DELETE FROM|UPDATE |NOT NULL/i);
    expect(read("../drizzle/schema.ts")).toContain('campaignIds: json("campaignIds").$type<number[]>(),');
  });
});

describe("the screen", () => {
  const page = read("../client/src/pages/Operations.tsx");
  const boxes = read("../client/src/components/TeamsOverview.tsx");
  it("the default team is Tanis and is always the first box", async () => {
    const mod = await import("../client/src/components/TeamsOverview");
    expect(mod.DEFAULT_TEAM_NAME).toBe("Tanis");
    expect(boxes.indexOf('key: "none", filter: "none", name: DEFAULT_TEAM_NAME')).toBeLessThan(boxes.indexOf("...active.map(team => {"));
  });
  it("a team's campaigns are its list, or its single campaign if it was saved before", async () => {
    const { teamCampaignIds } = await import("../client/src/components/TeamsOverview");
    expect(teamCampaignIds({ campaignId: 10, campaignIds: [11, 12] })).toEqual([11, 12]);
    expect(teamCampaignIds({ campaignId: 10, campaignIds: null })).toEqual([10]);
    expect(teamCampaignIds({ campaignId: 10, campaignIds: [] })).toEqual([10]);
    expect(teamCampaignIds({ campaignId: null, campaignIds: null })).toEqual([]);
  });
  it("each box shows campaigns, and has Edit; there is an Add team box", () => {
    expect(boxes).toContain("Campaigns: {box.campaigns}");
    expect(boxes).toContain("if (box.team) onEditTeam(box.team); else onEditDefault?.();"); // Batch 47: Tanis has Edit too
    expect(boxes).toContain("onClick={onAddTeam}");
    expect(boxes).toContain("aria-pressed={picked}");
  });
  it("the boxes count every active agent of the client, whatever campaign is picked", () => {
    expect(page).toContain("(campaigns as Campaign[]).some(c => c.id === a.campaignId && c.clientId === clientFilter)");
    expect(page).toContain("onAddTeam={openNewTeam}");
    expect(page).toContain("onEditTeam={openEditTeam}");
  });
  it("the old Teams list, the chip row and the per-campaign cards are gone; the tab is called Campaigns", () => {
    expect(page).not.toContain("{/* ── Teams Section ── */}");
    expect(page).not.toContain("Batch 32: teams under the selected client");
    expect(page).not.toContain("Batch 39: every campaign of the client side by side");
    expect(page).toContain('{ id: "campaigns", label: "Campaigns", icon: Settings },');
    expect(page.match(/<Dialog open=\{teamDialog && canWriteTeams\}/g)).toHaveLength(1);
  });
  it("a client-level team still lets you pick which campaign's forecast and plan to view", () => {
    // Batch 46: the picker is hidden only when the team has exactly one campaign.
    expect(page.match(/\{teamHasOneCampaign \? null : \(/g)).toHaveLength(2);
    expect(page).toContain("Select a campaign to view this team's operation plan");
  });
  it("picking a campaign no longer clears the picked team", () => {
    expect(page).toContain('useEffect(() => { setTeamFilter("all"); }, [clientFilter]);');
  });
});
