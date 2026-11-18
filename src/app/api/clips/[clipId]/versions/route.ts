import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clipRenderVersions, clips } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";
import { buildClipRenderVersionKey, copyObject, removeObject } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
    const { clipId } = await params;
    const db = getDatabase();
    const [clip] = await db.select({ id: clips.id }).from(clips).where(and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id))).limit(1);
    if (!clip) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
    const versions = await db.select({ id: clipRenderVersions.id, version: clipRenderVersions.version, sizeBytes: clipRenderVersions.sizeBytes, createdAt: clipRenderVersions.createdAt })
      .from(clipRenderVersions).where(and(eq(clipRenderVersions.clipId, clipId), eq(clipRenderVersions.ownerId, session.user.id))).orderBy(desc(clipRenderVersions.version));
    return NextResponse.json({ versions }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No se pudo cargar el historial." }, { status: 503 });
  }
}

const restoreSchema = z.object({ versionId: z.string().uuid() }).strict();

/** Restores a prior render while preserving the current output as another recoverable version. */
export async function POST(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
    const parsed = restoreSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ message: "Versión no válida." }, { status: 400 });
    const { clipId } = await params;
    const db = getDatabase();
    const [clip] = await db.select().from(clips).where(and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id))).limit(1);
    if (!clip) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
    if (clip.renderState === "queued" || clip.renderState === "running") return NextResponse.json({ message: "Espera a que termine el render antes de restaurar." }, { status: 409 });
    const [version] = await db.select().from(clipRenderVersions).where(and(
      eq(clipRenderVersions.id, parsed.data.versionId),
      eq(clipRenderVersions.clipId, clipId),
      eq(clipRenderVersions.ownerId, session.user.id),
    )).limit(1);
    if (!version) return NextResponse.json({ message: "No se encontró esa versión." }, { status: 404 });

    if (clip.renderObjectKey && clip.renderState === "completed" && clip.renderObjectKey !== version.objectKey) {
      const [latest] = await db.select({ version: clipRenderVersions.version }).from(clipRenderVersions)
        .where(eq(clipRenderVersions.clipId, clipId)).orderBy(desc(clipRenderVersions.version)).limit(1);
      const nextVersion = (latest?.version ?? 0) + 1;
      const objectKey = buildClipRenderVersionKey(session.user.id, clip.assetId, clipId, nextVersion);
      await copyObject(clip.renderObjectKey, objectKey);
      try {
        await db.insert(clipRenderVersions).values({
          clipId,
          ownerId: session.user.id,
          version: nextVersion,
          objectKey,
          sizeBytes: clip.renderSizeBytes,
          renderOptions: clip.renderOptions,
        });
      } catch (error) {
        await removeObject(objectKey).catch(() => undefined);
        throw error;
      }
    }

    const [restored] = await db.update(clips).set({
      renderObjectKey: version.objectKey,
      renderSizeBytes: version.sizeBytes,
      renderOptions: version.renderOptions,
      renderState: "completed",
      renderProgress: 100,
      renderErrorCode: null,
      renderErrorMessage: null,
      updatedAt: new Date(),
    }).where(and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id), eq(clips.renderState, clip.renderState))).returning({ id: clips.id });
    if (!restored) return NextResponse.json({ message: "El clip cambió mientras se restauraba. Vuelve a intentarlo." }, { status: 409 });
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No se pudo restaurar la versión." }, { status: 503 });
  }
}
