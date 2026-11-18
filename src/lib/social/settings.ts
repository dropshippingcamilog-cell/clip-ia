import "server-only";

// The developer "apps" the owner creates on each network (free) so Clip IA can publish there: their IDs and secrets
// (encrypted like the AI keys) and the public https address some networks require to send the user back.

import { eq } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { systemSettings } from "@/lib/db/schema";
import { decryptSecret, encryptSecret, keyHint } from "@/lib/ai/crypto";
import type { SocialPlatform } from "./platforms";

const KEY = "social.apps";

type StoredApp = { clientId: string; secret: string };
type Stored = Partial<Record<SocialPlatform, StoredApp>> & { publicUrl?: string };

export type SocialApp = { clientId: string; clientSecret: string };

async function readStored(): Promise<Stored> {
  const [row] = await getDatabase().select({ value: systemSettings.value }).from(systemSettings).where(eq(systemSettings.key, KEY)).limit(1);
  return (row?.value as Stored | undefined) ?? {};
}

async function writeStored(value: Stored, actorId: string) {
  await getDatabase().insert(systemSettings).values({ key: KEY, value, updatedBy: actorId })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value, updatedBy: actorId, updatedAt: new Date() } });
}

/** The app of one network with its secret, or null when it is not configured. */
export async function getSocialApp(platform: SocialPlatform): Promise<SocialApp | null> {
  const app = (await readStored())[platform];
  if (!app?.clientId || !app.secret) return null;
  try { return { clientId: app.clientId, clientSecret: decryptSecret(app.secret) }; } catch { return null; }
}

/** What the admin panel shows: which networks are set up (never the secrets). */
export async function socialAppsStatus() {
  const stored = await readStored();
  const status = (platform: SocialPlatform) => {
    const app = stored[platform];
    return app?.clientId ? { configured: true, clientId: app.clientId, secretHint: (() => { try { return keyHint(decryptSecret(app.secret)); } catch { return "••••"; } })() } : { configured: false as const };
  };
  return { youtube: status("youtube"), instagram: status("instagram"), tiktok: status("tiktok"), publicUrl: stored.publicUrl ?? "" };
}

/** Saves a network's app. An empty secret keeps the stored one (the panel never shows it back). */
export async function saveSocialApp(platform: SocialPlatform, clientId: string, clientSecret: string | null, actorId: string) {
  const stored = await readStored();
  const previous = stored[platform];
  const secret = clientSecret ? encryptSecret(clientSecret) : previous?.secret;
  if (!secret) throw new Error("Falta el secreto de la app.");
  await writeStored({ ...stored, [platform]: { clientId, secret } }, actorId);
}

export async function removeSocialApp(platform: SocialPlatform, actorId: string) {
  const stored = await readStored();
  delete stored[platform];
  await writeStored(stored, actorId);
}

export async function savePublicUrl(publicUrl: string, actorId: string) {
  await writeStored({ ...(await readStored()), publicUrl: publicUrl.replace(/\/+$/, "") }, actorId);
}

/**
 * Address each network sends the user back to after they allow Clip IA. YouTube (Google) accepts this PC's local
 * address; Instagram and TikTok require https, so they use the public address (a free tunnel to this PC).
 */
export async function redirectUri(platform: SocialPlatform) {
  const local = (process.env.APP_URL ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3100").replace(/\/+$/, "");
  const publicUrl = (await readStored()).publicUrl;
  const base = platform === "youtube" ? local : publicUrl;
  return base ? `${base}/api/social/callback/${platform}` : null;
}

/** The local address of the app, where the user is sent after connecting an account. */
export function appUrl() {
  return (process.env.APP_URL ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3100").replace(/\/+$/, "");
}
