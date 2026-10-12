/**
 * Calendar integration tokens — ALWAYS scoped to one Hub user (Batch 6 item 11).
 *
 * Every read, refresh, debug, update and disconnect goes through these helpers and filters by
 * (provider, userId = caller's openId). There is no "first token" or shared-token fallback.
 *
 * LEGACY MIGRATION (documented exception): tokens stored before per-user binding have userId NULL.
 * They are never used for anyone's calls. An owner/admin may run `integrations.claimLegacyToken`
 * once to take ownership of the legacy token for a provider (only if they have no token of their
 * own for it). Everyone else reconnects their own account.
 */
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "./db";
import { integrationsTokens } from "../drizzle/schema";

export type Provider = "google" | "microsoft";
type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type TokenRow = typeof integrationsTokens.$inferSelect;

function requireUser(openId: string | null | undefined): string {
  if (!openId) throw Object.assign(new Error("Login required"), { code: "UNAUTHORIZED" });
  return openId;
}

const own = (provider: Provider, openId: string) =>
  and(eq(integrationsTokens.provider, provider), eq(integrationsTokens.userId, openId));

export async function getOwnToken(db: Db, provider: Provider, openId: string | null | undefined): Promise<TokenRow | null> {
  const uid = requireUser(openId);
  const [row] = await db.select().from(integrationsTokens).where(own(provider, uid)).limit(1);
  return row ?? null;
}

export async function hasOwnToken(db: Db, provider: Provider, openId: string | null | undefined): Promise<boolean> {
  return !!(await getOwnToken(db, provider, openId));
}

/** Store a refreshed access token on the caller's OWN row (by id AND owner — never by provider alone). */
export async function saveRefreshedToken(db: Db, provider: Provider, openId: string | null | undefined, rowId: number, accessToken: string, expiresInSec?: number) {
  const uid = requireUser(openId);
  await db.update(integrationsTokens)
    .set({ accessToken, expiresAt: Date.now() + (expiresInSec ?? 3600) * 1000, updatedAt: Date.now() } as never)
    .where(and(eq(integrationsTokens.id, rowId), own(provider, uid)));
}

/** Disconnect = delete the caller's OWN token only. */
export async function deleteOwnToken(db: Db, provider: Provider, openId: string | null | undefined): Promise<void> {
  const uid = requireUser(openId);
  await db.delete(integrationsTokens).where(own(provider, uid));
}

/**
 * Documented legacy migration: an owner/admin takes ownership of the pre-per-user token (userId NULL)
 * for a provider. Refused when they already have their own token. Returns whether a row was claimed.
 */
export async function claimLegacyToken(db: Db, provider: Provider, openId: string | null | undefined): Promise<boolean> {
  const uid = requireUser(openId);
  return db.transaction(async (tx) => {
    const [mine] = await tx.select({ id: integrationsTokens.id }).from(integrationsTokens).where(own(provider, uid)).limit(1);
    if (mine) return false;
    const [legacy] = await tx.select({ id: integrationsTokens.id }).from(integrationsTokens)
      .where(and(eq(integrationsTokens.provider, provider), isNull(integrationsTokens.userId))).for("update").limit(1);
    if (!legacy) return false;
    await tx.update(integrationsTokens).set({ userId: uid, updatedAt: Date.now() } as never).where(eq(integrationsTokens.id, legacy.id));
    return true;
  });
}
