import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { mediaAssets } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";
import { getLocalObjectPath } from "@/lib/storage";
import { probeStreams } from "@/lib/video/ffmpeg";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const requestSchema = z.object({
  videoAssetId: z.uuid(),
  startSeconds: z.number().finite().nonnegative().max(86_400),
}).strict();

/** Activates a fully uploaded video as Hook's private lower panel source. */
export async function POST(request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para guardar el video inferior." }, { status: 401 });
    const parsed = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ message: "Selecciona un video y un momento de inicio válidos." }, { status: 400 });
    const { assetId: parentId } = await params;
    const db = getDatabase();
    const [parent] = await db.select().from(mediaAssets).where(and(eq(mediaAssets.id, parentId), eq(mediaAssets.ownerId, session.user.id))).limit(1);
    if (!parent || !(parent.state === "uploaded" || parent.state === "importing") || parent.hookVideoParentAssetId) {
      return NextResponse.json({ message: "El video principal no está disponible para el modo Hook." }, { status: 409 });
    }
    const [panel] = await db.select().from(mediaAssets).where(and(
      eq(mediaAssets.id, parsed.data.videoAssetId),
      eq(mediaAssets.ownerId, session.user.id),
      eq(mediaAssets.projectId, parent.projectId),
      eq(mediaAssets.hookVideoParentAssetId, parent.id),
      eq(mediaAssets.state, "uploaded"),
    )).limit(1);
    if (!panel || !panel.mediaType.startsWith("video/")) return NextResponse.json({ message: "El archivo inferior no es un video completo y válido." }, { status: 409 });

    const streams = await probeStreams(getLocalObjectPath(panel.objectKey));
    if (!streams.hasVideo || !streams.width || !streams.height) return NextResponse.json({ message: "El archivo inferior no contiene una pista de video utilizable." }, { status: 415 });
    if (parsed.data.startSeconds >= streams.durationSeconds) return NextResponse.json({ message: "El inicio elegido queda fuera de la duración del video inferior." }, { status: 400 });

    await db.update(mediaAssets).set({ hasVideo: true, durationSeconds: streams.durationSeconds }).where(eq(mediaAssets.id, panel.id));
    await db.update(mediaAssets).set({
      hasVideo: true,
      durationSeconds: streams.durationSeconds,
      hookVideoAssetId: panel.id,
      hookVideoStartSeconds: Math.round(parsed.data.startSeconds * 1000) / 1000,
      hookPanelKind: "video",
    }).where(and(eq(mediaAssets.id, parent.id), eq(mediaAssets.ownerId, session.user.id)));
    return NextResponse.json({ ok: true, durationSeconds: streams.durationSeconds, width: streams.width, height: streams.height }, { headers: noStore });
  } catch (error) {
    return NextResponse.json({ message: error instanceof Error ? error.message : "No se pudo asociar el video al panel Hook." }, { status: 400 });
  }
}
