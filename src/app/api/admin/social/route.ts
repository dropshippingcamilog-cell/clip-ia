import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwner } from "@/lib/admin";
import { noStore } from "@/lib/http";
import { SOCIAL_PLATFORMS } from "@/lib/social/platforms";
import { redirectUri, removeSocialApp, saveSocialApp, savePublicUrl, socialAppsStatus } from "@/lib/social/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Which networks are set up, and the exact return addresses to register in each network's developer console. */
export async function GET(request: Request) {
  const auth = await requireOwner(request, { mutation: false });
  if (auth.error) return auth.error;
  const status = await socialAppsStatus();
  const redirects = Object.fromEntries(await Promise.all(SOCIAL_PLATFORMS.map(async (platform) => [platform, await redirectUri(platform)])));
  return NextResponse.json({ ...status, redirects }, { headers: noStore });
}

const saveSchema = z.union([
  z.object({ platform: z.enum(SOCIAL_PLATFORMS), clientId: z.string().trim().min(3).max(200), clientSecret: z.string().trim().max(300).optional() }).strict(),
  z.object({ platform: z.enum(SOCIAL_PLATFORMS), remove: z.literal(true) }).strict(),
  z.object({ publicUrl: z.union([z.literal(""), z.string().trim().url().max(200).refine((value) => value.startsWith("https://"), "https")]) }).strict(),
]);

export async function PUT(request: Request) {
  const auth = await requireOwner(request);
  if (auth.error) return auth.error;
  const parsed = saveSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: "Datos no válidos. La dirección pública debe empezar por https://." }, { status: 400 });
  try {
    const data = parsed.data;
    if ("publicUrl" in data) await savePublicUrl(data.publicUrl, auth.session.user.id);
    else if ("remove" in data) await removeSocialApp(data.platform, auth.session.user.id);
    else await saveSocialApp(data.platform, data.clientId, data.clientSecret || null, auth.session.user.id);
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch (error) {
    return NextResponse.json({ message: error instanceof Error ? error.message : "No se pudo guardar." }, { status: 400 });
  }
}
