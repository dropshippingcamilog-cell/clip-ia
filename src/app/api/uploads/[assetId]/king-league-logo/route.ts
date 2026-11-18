import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { storeKingLeagueLogo } from "@/lib/king-league-logo";
import { hasSameOrigin, noStore } from "@/lib/http";
import { mediaAssets } from "@/lib/db/schema";
import { removeObject } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para guardar el logo de campaña." }, { status: 401 });
    const { assetId } = await params;
    const [asset] = await getDatabase().select({ id: mediaAssets.id, ownerId: mediaAssets.ownerId, mediaType: mediaAssets.mediaType, hasVideo: mediaAssets.hasVideo, state: mediaAssets.state, imageKey: mediaAssets.kingLeagueLogoObjectKey })
      .from(mediaAssets).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.ownerId, session.user.id))).limit(1);
    if (!asset) return NextResponse.json({ message: "No se encontró el video." }, { status: 404 });
    if (!asset.mediaType.startsWith("video/") && asset.hasVideo !== true) return NextResponse.json({ message: "King League Italy necesita un video." }, { status: 415 });
    if (asset.state !== "pending_upload" && asset.state !== "uploaded") return NextResponse.json({ message: "El video debe terminar de importarse antes de guardar el logo." }, { status: 409 });

    const file = (await request.formData()).get("image");
    if (!(file instanceof File)) return NextResponse.json({ message: "Adjunta un logo PNG o WebP." }, { status: 400 });
    const stored = await storeKingLeagueLogo(asset.ownerId, asset.id, file);
    const [updated] = await getDatabase().update(mediaAssets)
      .set({ kingLeagueLogoObjectKey: stored.key, kingLeagueLogoAspectRatio: stored.aspectRatio })
      .where(and(eq(mediaAssets.id, asset.id), eq(mediaAssets.ownerId, session.user.id))).returning({ id: mediaAssets.id });
    if (!updated) {
      await removeObject(stored.key).catch(() => undefined);
      return NextResponse.json({ message: "No se pudo asociar el logo al video." }, { status: 409 });
    }
    if (asset.imageKey && asset.imageKey !== stored.key) await removeObject(asset.imageKey).catch(() => undefined);
    return NextResponse.json({ ok: true, width: stored.width, height: stored.height }, { headers: noStore });
  } catch (error) {
    return NextResponse.json({ message: error instanceof Error ? error.message : "No se pudo guardar el logo." }, { status: 400 });
  }
}
