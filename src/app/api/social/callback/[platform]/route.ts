import { NextResponse } from "next/server";
import { saveConnectedAccount } from "@/lib/social/accounts";
import { exchangeCode, verifyState } from "@/lib/social/oauth";
import { SOCIAL_PLATFORMS, PLATFORM_LABELS, type SocialPlatform } from "@/lib/social/platforms";
import { appUrl, getSocialApp, redirectUri } from "@/lib/social/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The network sends the owner back here after they allowed Clip IA. Instagram and TikTok arrive through the public
 * https address, where there is no local session: the signed state says who asked and for which channel.
 */
export async function GET(request: Request, { params }: { params: Promise<{ platform: string }> }) {
  const { platform } = await params;
  const url = new URL(request.url);
  const state = SOCIAL_PLATFORMS.includes(platform as SocialPlatform) ? verifyState(url.searchParams.get("state") ?? "", platform as SocialPlatform) : null;
  const back = (message: string, channelId?: string | null) => NextResponse.redirect(`${appUrl()}${channelId ? `/channels/${channelId}/edit` : "/dashboard"}?social=${encodeURIComponent(message)}`, 303);
  if (!state) return back("La conexión expiró o no es válida. Inténtalo de nuevo.");
  const denied = url.searchParams.get("error_description") ?? url.searchParams.get("error");
  const code = url.searchParams.get("code");
  if (denied || !code) return back(`No se conectó: ${denied ?? "la red no devolvió el permiso"}.`, state.channelId);
  try {
    const app = await getSocialApp(state.platform);
    const redirect = await redirectUri(state.platform);
    if (!app || !redirect) return back("Falta configurar la app de esta red en Administración.", state.channelId);
    const tokens = await exchangeCode(state.platform, app, code, redirect);
    const account = await saveConnectedAccount(state.ownerId, state.channelId, state.platform, tokens);
    return back(`${PLATFORM_LABELS[state.platform]} conectado: ${account.name}`, state.channelId);
  } catch (error) {
    console.error("Social account connection failed", { platform: state.platform, error: error instanceof Error ? error.message : String(error) });
    return back(`No se pudo conectar: ${error instanceof Error ? error.message : "error desconocido"}`, state.channelId);
  }
}
