import { and, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips, mediaAssets, projects, videoJobs } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";
import { CLIPS_QUEUE, getJobQueue, IMPORT_QUEUE, RENDER_QUEUE, THUMBNAIL_QUEUE, TRANSCRIPTION_QUEUE } from "@/lib/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ action: z.enum(["pause", "resume", "cancel"]) }).strict();
const BUSY = ["queued", "running", "retrying"];

/** Removes the project's entries still waiting in the queue (including delayed retries) so they do not hold a turn. */
async function dropQueued(keys: string[]) {
  if (!keys.length) return;
  const db = getDatabase();
  const result = await db.execute<{ name: string; id: string }>(sql`select name, id from pgboss.job where state in ('created', 'retry') and singleton_key in (${sql.join(keys.map((key) => sql`${key}`), sql`, `)})`);
  if (!result.rows.length) return;
  const queue = await getJobQueue();
  const byQueue = new Map<string, string[]>();
  for (const row of result.rows) byQueue.set(row.name, [...(byQueue.get(row.name) ?? []), row.id]);
  for (const [name, ids] of byQueue) await queue.cancel(name, ids).catch(() => undefined);
}

/**
 * Pause, resume or cancel everything the project still has to do (imports, transcriptions, clip searches, renders,
 * covers). Work already running is stopped by the worker within seconds (it watches these states).
 */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ message: "Acción no válida." }, { status: 400 });
    const { projectId } = await params;
    const ownerId = session.user.id;
    const db = getDatabase();
    const [project] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId))).limit(1);
    if (!project) return NextResponse.json({ message: "No se encontró el proyecto." }, { status: 404 });

    const inProject = (table: typeof videoJobs | typeof clips) => and(eq(table.projectId, project.id), eq(table.ownerId, ownerId));
    const now = new Date();
    const action = parsed.data.action;

    if (action === "pause") {
      const jobs = await db.update(videoJobs).set({ state: "paused", updatedAt: now }).where(and(inProject(videoJobs), inArray(videoJobs.state, BUSY))).returning({ id: videoJobs.id });
      const renders = await db.update(clips).set({ renderState: "paused", updatedAt: now }).where(and(inProject(clips), inArray(clips.renderState, ["queued", "running"]))).returning({ id: clips.id });
      const covers = await db.update(clips).set({ thumbnailState: "paused", updatedAt: now }).where(and(inProject(clips), inArray(clips.thumbnailState, ["queued", "running"]))).returning({ id: clips.id });
      await dropQueued([...jobs.map((row) => row.id), ...renders.map((row) => row.id), ...covers.map((row) => `cover:${row.id}`)]);
      return NextResponse.json({ ok: true, paused: jobs.length + renders.length + covers.length }, { headers: noStore });
    }

    if (action === "cancel") {
      const jobs = await db.update(videoJobs).set({ state: "cancelled", errorCode: "cancelled", errorMessage: "Cancelado por ti.", updatedAt: now })
        .where(and(inProject(videoJobs), inArray(videoJobs.state, [...BUSY, "paused"]))).returning({ id: videoJobs.id, kind: videoJobs.kind, assetId: videoJobs.assetId });
      const importAssets = jobs.filter((job) => job.kind === "import").map((job) => job.assetId);
      if (importAssets.length) await db.update(mediaAssets).set({ state: "cancelled" }).where(and(inArray(mediaAssets.id, importAssets), eq(mediaAssets.state, "importing")));
      const renders = await db.update(clips).set({ renderState: "none", renderProgress: 0, updatedAt: now }).where(and(inProject(clips), inArray(clips.renderState, ["queued", "running", "paused"]))).returning({ id: clips.id });
      const covers = await db.update(clips).set({ thumbnailState: "none", updatedAt: now }).where(and(inProject(clips), inArray(clips.thumbnailState, ["queued", "running", "paused"]))).returning({ id: clips.id });
      await dropQueued([...jobs.map((row) => row.id), ...renders.map((row) => row.id), ...covers.map((row) => `cover:${row.id}`)]);
      return NextResponse.json({ ok: true, cancelled: jobs.length + renders.length + covers.length }, { headers: noStore });
    }

    // Resume: paused work goes back to the queue, and so does work waiting for a retry (a blocked import), right now.
    const jobs = await db.update(videoJobs).set({ state: "queued", errorCode: null, errorMessage: null, updatedAt: now })
      .where(and(inProject(videoJobs), inArray(videoJobs.state, ["paused", "retrying"]))).returning({ id: videoJobs.id, kind: videoJobs.kind, assetId: videoJobs.assetId, ownerId: videoJobs.ownerId });
    const renders = await db.update(clips).set({ renderState: "queued", updatedAt: now }).where(and(inProject(clips), eq(clips.renderState, "paused"))).returning({ id: clips.id, ownerId: clips.ownerId });
    const covers = await db.update(clips).set({ thumbnailState: "queued", updatedAt: now }).where(and(inProject(clips), eq(clips.thumbnailState, "paused"))).returning({ id: clips.id, ownerId: clips.ownerId });
    await dropQueued([...jobs.map((row) => row.id), ...renders.map((row) => row.id), ...covers.map((row) => `cover:${row.id}`)]);
    const queue = await getJobQueue();
    for (const job of jobs) {
      if (job.kind === "transcribe") await queue.send(TRANSCRIPTION_QUEUE, { jobId: job.id, assetId: job.assetId, ownerId: job.ownerId }, { singletonKey: job.id });
      else await queue.send(job.kind === "import" ? IMPORT_QUEUE : CLIPS_QUEUE, { jobId: job.id, ownerId: job.ownerId }, { singletonKey: job.id });
    }
    for (const clip of renders) await queue.send(RENDER_QUEUE, { clipId: clip.id, ownerId: clip.ownerId }, { singletonKey: clip.id });
    for (const clip of covers) await queue.send(THUMBNAIL_QUEUE, { clipId: clip.id, ownerId: clip.ownerId }, { singletonKey: `cover:${clip.id}` });
    return NextResponse.json({ ok: true, resumed: jobs.length + renders.length + covers.length }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No se pudo aplicar la acción. Revisa que Clip IA esté funcionando." }, { status: 503 });
  }
}
