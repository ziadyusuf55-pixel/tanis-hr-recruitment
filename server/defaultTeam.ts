/**
 * Batch 47 (owner decision 25 Nov 2026) — the default team of a client ("Tanis": every agent not put in another
 * team) has its own settings, like HTG and MEM: minimum headcount, team lead and weekly off days.
 * They are DEFAULTS, exactly as for a named team: an agent receives them on joining (hired with no team, or moved
 * back out of another team), and "apply" gives them to everyone already there.
 */
import { eq } from "drizzle-orm";
import { campaigns, defaultTeamSettings } from "../drizzle/schema";

export type DefaultTeam = { clientId: number; minHeadcount: number | null; teamLeader: string | null; offDay1: number | null; offDay2: number | null };

/** True when the failure is only "the Batch 47 table has not been created yet" — the feature then reads as unset. */
export function isMissingTable(error: unknown, table: string): boolean {
  const text = String((error as { cause?: { message?: string } })?.cause?.message ?? "") + " " + String((error as Error)?.message ?? "");
  return text.includes(table) && /doesn't exist|does not exist|no such table|Unknown table/i.test(text);
}

type Reader = { select: (...args: any[]) => any };

/** The saved settings of a client's default team, or null when nothing is saved. */
export async function defaultTeamFor(db: Reader, clientId: number | null | undefined): Promise<DefaultTeam | null> {
  if (!clientId) return null;
  try {
    const [row] = await db.select().from(defaultTeamSettings).where(eq(defaultTeamSettings.clientId, clientId)).limit(1);
    if (!row) return null;
    return { clientId: row.clientId, minHeadcount: row.minHeadcount ?? null, teamLeader: row.teamLeader ?? null, offDay1: row.offDay1 ?? null, offDay2: row.offDay2 ?? null };
  } catch (error) {
    if (isMissingTable(error, "default_team_settings")) return null;
    throw error;
  }
}

/** The same, starting from a campaign (an agent's client is their campaign's client). */
export async function defaultTeamForCampaign(db: Reader, campaignId: number | null | undefined): Promise<DefaultTeam | null> {
  if (!campaignId) return null;
  const [campaign] = await db.select({ clientId: campaigns.clientId }).from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
  return defaultTeamFor(db, campaign?.clientId ?? null);
}
