// Connected social accounts: saved with encrypted tokens, listed per channel, and handed to the publisher with a
// token that is still valid (refreshed shortly before it expires).

import { and, asc, eq, isNull, type SQL } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { socialAccounts } from "@/lib/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/ai/crypto";
import { fetchProfile, refreshTokens, SocialApiError, type TokenSet } from "./oauth";
import type { SocialPlatform } from "./platforms";

export type AccountSummary = { id: string; platform: SocialPlatform; name: string; avatarUrl: string | null; channelId: string | null; expiresAt: Date | null };

const expiryFrom = (tokens: TokenSet) => (tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null);

/** Saves (or updates) the account the owner just connected, for one channel. */
export async function saveConnectedAccount(ownerId: string, channelId: string | null, platform: SocialPlatform, tokens: TokenSet) {
  const profile = await fetchProfile(platform, tokens);
  const values = {
    ownerId, channelId, platform, externalId: profile.externalId, name: profile.name, avatarUrl: profile.avatarUrl,
    accessToken: encryptSecret(tokens.accessToken),
    refreshToken: tokens.refreshToken ? encryptSecret(tokens.refreshToken) : null,
    expiresAt: expiryFrom(tokens), scopes: tokens.scopes ?? null, updatedAt: new Date(),
  };
  const [row] = await getDatabase().insert(socialAccounts).values(values)
    .onConflictDoUpdate({ target: [socialAccounts.ownerId, socialAccounts.platform, socialAccounts.externalId], set: values })
    .returning({ id: socialAccounts.id });
  return { id: row.id, ...profile };
}

export async function listAccounts(ownerId: string, channelId?: string | null): Promise<AccountSummary[]> {
  const conditions: SQL[] = [eq(socialAccounts.ownerId, ownerId)];
  if (channelId !== undefined) conditions.push(channelId === null ? isNull(socialAccounts.channelId) : eq(socialAccounts.channelId, channelId));
  const rows = await getDatabase().select({ id: socialAccounts.id, platform: socialAccounts.platform, name: socialAccounts.name, avatarUrl: socialAccounts.avatarUrl, channelId: socialAccounts.channelId, expiresAt: socialAccounts.expiresAt })
    .from(socialAccounts).where(and(...conditions)).orderBy(asc(socialAccounts.platform), asc(socialAccounts.createdAt));
  return rows.map((row) => ({ ...row, platform: row.platform as SocialPlatform }));
}

export async function removeAccount(ownerId: string, accountId: string) {
  const [row] = await getDatabase().delete(socialAccounts).where(and(eq(socialAccounts.id, accountId), eq(socialAccounts.ownerId, ownerId))).returning({ id: socialAccounts.id });
  return Boolean(row);
}

/** How long before expiry a token is refreshed: Instagram's 60-day token a week before, the others 5 minutes before. */
export function needsRefresh(platform: SocialPlatform, expiresAt: Date | null, now = Date.now()) {
  if (!expiresAt) return false;
  const margin = platform === "instagram" ? 7 * 24 * 3600 * 1000 : 5 * 60 * 1000;
  return expiresAt.getTime() - now <= margin;
}

/** A valid access token for the account (refreshed and saved when it is about to expire). */
export async function accessTokenFor(accountId: string, app: { clientId: string; clientSecret: string } | null) {
  const db = getDatabase();
  const [account] = await db.select().from(socialAccounts).where(eq(socialAccounts.id, accountId)).limit(1);
  if (!account) throw new SocialApiError("La cuenta de la red social ya no está conectada.");
  const platform = account.platform as SocialPlatform;
  const current = { accessToken: decryptSecret(account.accessToken), refreshToken: account.refreshToken ? decryptSecret(account.refreshToken) : null };
  if (!needsRefresh(platform, account.expiresAt)) return { token: current.accessToken, account };
  if (!app) throw new SocialApiError("Falta configurar la app de la red en Administración.");
  const fresh = await refreshTokens(platform, app, current);
  await db.update(socialAccounts).set({
    accessToken: encryptSecret(fresh.accessToken),
    refreshToken: fresh.refreshToken ? encryptSecret(fresh.refreshToken) : account.refreshToken,
    expiresAt: expiryFrom(fresh), updatedAt: new Date(),
  }).where(eq(socialAccounts.id, account.id));
  return { token: fresh.accessToken, account };
}
