import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { channels, clipRenderVersions, clips, mediaAssets, projects } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";
import { removeObject, thumbnailKeyFor } from "@/lib/storage";
import { projectTagsSchema } from "@/lib/clips/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Deletes a project with everything in it: rows go through the database cascades (files, jobs, transcripts, clips)
 * and the stored originals and rendered clips are removed from storage afterwards.
 */
export async function DELETE(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para eliminar proyectos." }, { status: 401 });
    const { projectId } = await params;
    const db = getDatabase();
    const owned = and(eq(projects.id, projectId), eq(projects.ownerId, session.user.id));
    const [project] = await db.select({ id: projects.id }).from(projects).where(owned).limit(1);
    if (!project) return NextResponse.json({ message: "No se encontró el proyecto." }, { status: 404 });

    // Collect storage keys before the rows disappear.
    const sources = await db.select({ key: mediaAssets.objectKey, hookImage: mediaAssets.hookImageObjectKey, kingLeagueLogo: mediaAssets.kingLeagueLogoObjectKey }).from(mediaAssets).where(eq(mediaAssets.projectId, project.id));
    const clipFiles = await db.select({ id: clips.id, render: clips.renderObjectKey, cover: clips.thumbnailObjectKey }).from(clips).where(eq(clips.projectId, project.id));
    const history = clipFiles.length
      ? await db.select({ key: clipRenderVersions.objectKey }).from(clipRenderVersions).where(inArray(clipRenderVersions.clipId, clipFiles.map((clip) => clip.id)))
      : [];
    const renders = clipFiles.flatMap((row) => [{ key: row.render }, { key: row.cover }]);
    await db.delete(projects).where(owned);

    // Thumbnails and clips go first, so each asset folder is empty when its source video goes and can be removed too.
    const firstPass = [...sources.map((row) => thumbnailKeyFor(row.key)), ...sources.map((row) => row.hookImage), ...sources.map((row) => row.kingLeagueLogo), ...renders.map((row) => row.key), ...history.map((row) => row.key)].filter((key): key is string => Boolean(key));
    const keys = [...firstPass, ...sources.map((row) => row.key)];
    // A file that cannot be removed (already gone, or briefly locked) must not undo the deletion the user asked for.
    const results = [
      ...await Promise.allSettled(firstPass.map((key) => removeObject(key))),
      ...await Promise.allSettled(sources.map((row) => removeObject(row.key))),
    ];
    const leftover = results.filter((result) => result.status === "rejected").length;
    if (leftover) console.error("Project deleted but some stored files could not be removed", { projectId: project.id, leftover });
    return NextResponse.json({ ok: true, removedFiles: keys.length - leftover }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No fue posible eliminar el proyecto." }, { status: 503 });
  }
}

const projectPatchSchema = z.object({ channelId: z.string().uuid().nullable().optional(), tags: projectTagsSchema.optional() }).strict()
  .refine((value) => value.channelId !== undefined || value.tags !== undefined);

/** Moves a project to another channel profile (or to "Sin canal" with null). */
export async function PATCH(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para mover proyectos." }, { status: 401 });
    const parsed = projectPatchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ message: "Canal no válido." }, { status: 400 });
    const { projectId } = await params;
    const db = getDatabase();
    const ownerId = session.user.id;
    if (parsed.data.channelId) {
      const [channel] = await db.select({ id: channels.id }).from(channels).where(and(eq(channels.id, parsed.data.channelId), eq(channels.ownerId, ownerId))).limit(1);
      if (!channel) return NextResponse.json({ message: "No se encontró el canal." }, { status: 404 });
    }
    const [project] = await db.update(projects).set({
      ...(parsed.data.channelId !== undefined ? { channelId: parsed.data.channelId } : {}),
      ...(parsed.data.tags !== undefined ? { tags: parsed.data.tags } : {}),
      updatedAt: new Date(),
    }).where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId))).returning({ id: projects.id });
    if (!project) return NextResponse.json({ message: "No se encontró el proyecto." }, { status: 404 });
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No fue posible mover el proyecto." }, { status: 503 });
  }
}
