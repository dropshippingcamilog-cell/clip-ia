// Connecting an account: each network's sign-in page ("allow Clip IA to publish"), the code it sends back exchanged
// for access tokens, refreshing those tokens, and the account's name and picture. Official endpoints only.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { SocialPlatform } from "./platforms";

export type TokenSet = { accessToken: string; refreshToken?: string | null; expiresIn?: number | null; scopes?: string | null; userId?: string | null };
export type Profile = { externalId: string; name: string; avatarUrl: string | null };
type App = { clientId: string; clientSecret: string };

export const SCOPES: Record<SocialPlatform, string[]> = {
  youtube: ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"],
  instagram: ["instagram_business_basic", "instagram_business_content_publish"],
  tiktok: ["user.info.basic", "video.upload", "video.publish", "video.list"],
};

export const GRAPH_VERSION = "v21.0";

// ---- State: who started the connection and for which channel, signed so nobody can forge it. ----

function stateKey() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("BETTER_AUTH_SECRET es necesario para conectar redes sociales.");
  return secret;
}

export type OAuthState = { ownerId: string; channelId: string | null; platform: SocialPlatform; exp: number; nonce: string };

export function signState(state: Omit<OAuthState, "exp" | "nonce">, ttlSeconds = 15 * 60, secret = stateKey()) {
  const payload = Buffer.from(JSON.stringify({ ...state, exp: Math.floor(Date.now() / 1000) + ttlSeconds, nonce: randomBytes(8).toString("hex") })).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export function verifyState(value: string, platform: SocialPlatform, secret = stateKey()): OAuthState | null {
  const [payload, signature] = value.split(".");
  if (!payload || !signature) return null;
  const expected = createHmac("sha256", secret).update(payload).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const state = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as OAuthState;
    if (state.platform !== platform || state.exp < Date.now() / 1000) return null;
    return state;
  } catch {
    return null;
  }
}

// ---- Sign-in page ----

export function authorizeUrl(platform: SocialPlatform, app: App, redirectUri: string, state: string) {
  if (platform === "youtube") {
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUri, response_type: "code", scope: SCOPES.youtube.join(" "), access_type: "offline", prompt: "consent", include_granted_scopes: "true", state }).toString();
    return url.toString();
  }
  if (platform === "instagram") {
    const url = new URL("https://www.instagram.com/oauth/authorize");
    url.search = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUri, response_type: "code", scope: SCOPES.instagram.join(","), state }).toString();
    return url.toString();
  }
  const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
  url.search = new URLSearchParams({ client_key: app.clientId, redirect_uri: redirectUri, response_type: "code", scope: SCOPES.tiktok.join(","), state }).toString();
  return url.toString();
}

// ---- Requests ----

export class SocialApiError extends Error {
  constructor(message: string, readonly status = 0, readonly retryable = false) { super(message); }
}

async function readJson(response: Response, label: string) {
  const text = await response.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 300) }; }
  if (!response.ok) {
    const detail = (body as { error?: { message?: string } | string; error_description?: string; message?: string } | null);
    const message = typeof detail?.error === "object" ? detail.error?.message : detail?.error_description ?? (typeof detail?.error === "string" ? detail.error : detail?.message);
    throw new SocialApiError(`${label}: ${message ?? `error ${response.status}`}`.slice(0, 400), response.status, response.status === 429 || response.status >= 500);
  }
  return body as Record<string, unknown>;
}

const form = (values: Record<string, string>) => ({ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(values).toString(), signal: AbortSignal.timeout(30_000) });

/** The code the network sent back, exchanged for tokens (Instagram: then for a 60-day token). */
export async function exchangeCode(platform: SocialPlatform, app: App, code: string, redirectUri: string): Promise<TokenSet> {
  if (platform === "youtube") {
    const body = await readJson(await fetch("https://oauth2.googleapis.com/token", form({ code, client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" })), "Google");
    return { accessToken: String(body.access_token), refreshToken: (body.refresh_token as string | undefined) ?? null, expiresIn: Number(body.expires_in) || 3600, scopes: (body.scope as string | undefined) ?? null };
  }
  if (platform === "instagram") {
    // Instagram adds "#_" to the code in the address bar.
    const raw = await readJson(await fetch("https://api.instagram.com/oauth/access_token", form({ client_id: app.clientId, client_secret: app.clientSecret, grant_type: "authorization_code", redirect_uri: redirectUri, code: code.replace(/#_$/, "") })), "Instagram");
    const short = (Array.isArray(raw.data) ? raw.data[0] : raw) as { access_token?: string; user_id?: string | number; permissions?: string | string[] };
    if (!short?.access_token) throw new SocialApiError("Instagram no devolvió un token.");
    const long = await readJson(await fetch(`https://graph.instagram.com/access_token?${new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: app.clientSecret, access_token: short.access_token })}`, { signal: AbortSignal.timeout(30_000) }), "Instagram");
    return { accessToken: String(long.access_token), expiresIn: Number(long.expires_in) || 60 * 24 * 3600, userId: short.user_id != null ? String(short.user_id) : null, scopes: Array.isArray(short.permissions) ? short.permissions.join(",") : short.permissions ?? null };
  }
  const body = await readJson(await fetch("https://open.tiktokapis.com/v2/oauth/token/", form({ client_key: app.clientId, client_secret: app.clientSecret, code, grant_type: "authorization_code", redirect_uri: redirectUri })), "TikTok");
  if (!body.access_token) throw new SocialApiError(`TikTok: ${String(body.error_description ?? body.error ?? "no devolvió un token")}`);
  return { accessToken: String(body.access_token), refreshToken: (body.refresh_token as string | undefined) ?? null, expiresIn: Number(body.expires_in) || 86400, scopes: (body.scope as string | undefined) ?? null, userId: (body.open_id as string | undefined) ?? null };
}

/** New tokens before the old ones expire. Instagram refreshes its 60-day token itself (no separate refresh token). */
export async function refreshTokens(platform: SocialPlatform, app: App, tokens: { accessToken: string; refreshToken?: string | null }): Promise<TokenSet> {
  if (platform === "youtube") {
    if (!tokens.refreshToken) throw new SocialApiError("La cuenta de YouTube debe conectarse de nuevo.");
    const body = await readJson(await fetch("https://oauth2.googleapis.com/token", form({ client_id: app.clientId, client_secret: app.clientSecret, refresh_token: tokens.refreshToken, grant_type: "refresh_token" })), "Google");
    return { accessToken: String(body.access_token), refreshToken: tokens.refreshToken, expiresIn: Number(body.expires_in) || 3600 };
  }
  if (platform === "instagram") {
    const body = await readJson(await fetch(`https://graph.instagram.com/refresh_access_token?${new URLSearchParams({ grant_type: "ig_refresh_token", access_token: tokens.accessToken })}`, { signal: AbortSignal.timeout(30_000) }), "Instagram");
    return { accessToken: String(body.access_token), expiresIn: Number(body.expires_in) || 60 * 24 * 3600 };
  }
  if (!tokens.refreshToken) throw new SocialApiError("La cuenta de TikTok debe conectarse de nuevo.");
  const body = await readJson(await fetch("https://open.tiktokapis.com/v2/oauth/token/", form({ client_key: app.clientId, client_secret: app.clientSecret, refresh_token: tokens.refreshToken, grant_type: "refresh_token" })), "TikTok");
  if (!body.access_token) throw new SocialApiError("La cuenta de TikTok debe conectarse de nuevo.");
  return { accessToken: String(body.access_token), refreshToken: (body.refresh_token as string | undefined) ?? tokens.refreshToken, expiresIn: Number(body.expires_in) || 86400 };
}

/** The account's id, name and picture on the network. */
export async function fetchProfile(platform: SocialPlatform, tokens: TokenSet): Promise<Profile> {
  if (platform === "youtube") {
    const body = await readJson(await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: { Authorization: `Bearer ${tokens.accessToken}` }, signal: AbortSignal.timeout(30_000) }), "YouTube");
    const channel = (body.items as Array<{ id: string; snippet?: { title?: string; thumbnails?: { default?: { url?: string } } } }> | undefined)?.[0];
    if (!channel) throw new SocialApiError("Esa cuenta de Google no tiene un canal de YouTube.");
    return { externalId: channel.id, name: channel.snippet?.title ?? "YouTube", avatarUrl: channel.snippet?.thumbnails?.default?.url ?? null };
  }
  if (platform === "instagram") {
    const body = await readJson(await fetch(`https://graph.instagram.com/${GRAPH_VERSION}/me?${new URLSearchParams({ fields: "user_id,username,profile_picture_url", access_token: tokens.accessToken })}`, { signal: AbortSignal.timeout(30_000) }), "Instagram");
    return { externalId: String(body.user_id ?? tokens.userId ?? body.id), name: `@${String(body.username ?? "instagram")}`, avatarUrl: (body.profile_picture_url as string | undefined) ?? null };
  }
  const body = await readJson(await fetch("https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url", { headers: { Authorization: `Bearer ${tokens.accessToken}` }, signal: AbortSignal.timeout(30_000) }), "TikTok");
  const user = (body.data as { user?: { open_id?: string; display_name?: string; avatar_url?: string } } | undefined)?.user;
  return { externalId: user?.open_id ?? tokens.userId ?? "tiktok", name: user?.display_name ?? "TikTok", avatarUrl: user?.avatar_url ?? null };
}

export { readJson };
