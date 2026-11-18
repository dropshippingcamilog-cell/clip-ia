import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { channels } from "@/lib/db/schema";
import { authorizeUrl, signState } from "@/lib/social/oauth";
import { SOCIAL_PLATFORMS, type SocialPlatform } from "@/lib/social/platforms";
import { appUrl, getSocialApp, redirectUri } from "@/lib/social/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sends the owner to the network's own page to allow Clip IA to publish on an account, for one channel. */
export async function GET(request: Request, { params }: { params: Promise<{ platform: string }> }) {
  const session = await getSession(request.headers).catch(() => null);
  if (!session) return NextResponse.redirect(new URL("/login", request.url), 303);
  const { platform } = await params;
  const channelId = new URL(request.url).searchParams.get("channelId");
  const back = (message: string) => NextResponse.redirect(`${appUrl()}${channelId ? `/channels/${channelId}/edit` : "/dashboard"}?social=${encodeURIComponent(message)}`, 303);
  if (!SOCIAL_PLATFORMS.includes(platform as SocialPlatform)) return back("Red no válida.");
  if (channelId) {
    const [channel] = await getDatabase().select({ id: channels.id }).from(channels).where(and(eq(channels.id, channelId), eq(channels.ownerId, session.user.id))).limit(1);
    if (!channel) return back("No se encontró el canal.");
  }
  const app = await getSocialApp(platform as SocialPlatform);
  if (!app) return back("Primero configura la app de esta red en Administración → Redes sociales.");
  const redirect = await redirectUri(platform as SocialPlatform);
  if (!redirect) return back("Esta red necesita la dirección pública (https) configurada en Administración → Redes sociales.");
  const state = signState({ ownerId: session.user.id, channelId, platform: platform as SocialPlatform });
  return NextResponse.redirect(authorizeUrl(platform as SocialPlatform, app, redirect, state), 303);
}
