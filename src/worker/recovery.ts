import { unlink } from "node:fs/promises";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { runCancellable, WorkCancelledError } from "@/lib/cancellation";
import { getDatabase } from "@/lib/db";
import { clips, mediaAssets, videoJobs } from "@/lib/db/schema";
import { CLIPS_QUEUE, getJobQueue, IMPORT_QUEUE, RENDER_QUEUE, THUMBNAIL_QUEUE, TRANSCRIPTION_QUEUE } from "@/lib/queue";
import { getLocalObjectPath, getLocalUploadTempPath } from "@/lib/storage";
import { MAX_ORPHAN_RECOVERIES } from "./shared";

// How the single local worker gets back on its feet: stopping work the user paused, putting back work that a closed
// window or crash left half done, and re-sending queue messages that were lost. Every task step is idempotent.

/** Work untouched for this long while "queued" or "running" is considered lost and sent again. */
export const STALE_AFTER_MS = 2 * 60 * 1000;

/**
 * Runs a job so that pausing, cancelling or deleting it stops it within seconds: a timer checks the database and
 * fires the stop signal, which kills FFmpeg / yt-dlp, aborts AI requests and ends rate-limit waits (lib/cancellation).
 */
export async function stoppable(isStopped: () => Promise<boolean>, work: () => Promise<void>, checkEveryMs = 3_000) {
  const controller = new AbortController();
  const timer = setInterval(() => {
    void isStopped().then((stopped) => { if (stopped) controller.abort(); }).catch(() => undefined);
  }, checkEveryMs);
  try {
    await runCancellable(controller.signal, work);
  } catch (error) {
    if (controller.signal.aborted || error instanceof WorkCancelledError) {
      console.info("Work stopped by the user");
      return;
    }
    throw error;
  } finally {
    clearInterval(timer);
  }
}

/**
 * Queue entries still marked active when the worker starts belong to a worker that is gone (only one runs at a time).
 * Without this, the queue waits for their heartbeat to lapse (10–15 min) before handing them out again. Must run
 * before this worker starts taking jobs, or it would fail its own.
 */
export async function releaseOrphanedQueueJobs() {
  const result = await getDatabase().execute<{ name: string; id: string }>(sql`select name, id from pgboss.job where state = 'active'`);
  if (!result.rows.length) return 0;
  const queue = await getJobQueue();
  const byQueue = new Map<string, string[]>();
  for (const row of result.rows) byQueue.set(row.name, [...(byQueue.get(row.name) ?? []), row.id]);
  for (const [name, ids] of byQueue) await queue.fail(name, ids, { reason: "worker_restarted" });
  console.info("Released queue entries left by a previous worker", { count: result.rows.length });
  return result.rows.length;
}

/**
 * Work left "running" belongs to a worker that stopped mid-task (window closed, crash, restart). It is marked for
 * another try with an old timestamp so the recovery pass right after picks it up.
 */
export async function resumeInterruptedWork() {
  const db = getDatabase();
  const longAgo = new Date(0);
  const jobs = await db.update(videoJobs).set({ state: "retrying", updatedAt: longAgo }).where(eq(videoJobs.state, "running")).returning({ id: videoJobs.id });
  const renders = await db.update(clips).set({ renderState: "queued", updatedAt: longAgo }).where(eq(clips.renderState, "running")).returning({ id: clips.id });
  const covers = await db.update(clips).set({ thumbnailState: "queued", updatedAt: longAgo }).where(eq(clips.thumbnailState, "running")).returning({ id: clips.id });
  if (jobs.length || renders.length || covers.length) console.info("Resuming interrupted work", { jobs: jobs.length, renders: renders.length, covers: covers.length });
  return { jobs: jobs.length, renders: renders.length, covers: covers.length };
}

/**
 * Keys of the jobs already waiting or running in the queue. The queues use pg-boss's "standard" policy, where a
 * singletonKey does not stop duplicates, so recovery checks this before sending: otherwise work that just waits its
 * turn was sent again every minute and piled up as dozens of copies.
 */
export async function queuedKeys() {
  const result = await getDatabase().execute<{ key: string }>(sql`select distinct singleton_key as key from pgboss.job where state in ('created', 'retry', 'active') and singleton_key is not null`);
  return new Set(result.rows.map((row) => row.key));
}

type JobRow = { id: string; kind: string; assetId: string; ownerId: string; options: Record<string, unknown> | null };

async function sendJob(job: Pick<JobRow, "id" | "kind" | "assetId" | "ownerId">) {
  const queue = await getJobQueue();
  if (job.kind === "transcribe") await queue.send(TRANSCRIPTION_QUEUE, { jobId: job.id, assetId: job.assetId, ownerId: job.ownerId }, { singletonKey: job.id });
  else await queue.send(job.kind === "import" ? IMPORT_QUEUE : CLIPS_QUEUE, { jobId: job.id, ownerId: job.ownerId }, { singletonKey: job.id });
}

const recoveryAttempts = (options: JobRow["options"]) => {
  const record = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  return { record, count: Number(record.__workerRecoveryAttempts ?? 0) };
};

/**
 * Re-sends work whose queue message was lost (the web wrote the row but the send failed) or whose worker died outside
 * the task's own error handling. Each job is recovered at most MAX_ORPHAN_RECOVERIES times, then marked failed, so a
 * persistent problem cannot loop forever.
 */
export async function recoverStaleJobs(now = Date.now()) {
  const db = getDatabase();
  const cutoff = new Date(now - STALE_AFTER_MS);
  const waiting = await queuedKeys();
  const kinds = ["transcribe", "clips", "import"];

  const pending = await db.select({ id: videoJobs.id, kind: videoJobs.kind, assetId: videoJobs.assetId, ownerId: videoJobs.ownerId, options: videoJobs.options })
    .from(videoJobs)
    .where(and(inArray(videoJobs.state, ["queued", "retrying"]), inArray(videoJobs.kind, kinds), lt(videoJobs.updatedAt, cutoff)));
  for (const job of pending) {
    if (waiting.has(job.id)) continue;
    const { record, count } = recoveryAttempts(job.options);
    const stillPending = and(eq(videoJobs.id, job.id), inArray(videoJobs.state, ["queued", "retrying"]), lt(videoJobs.updatedAt, cutoff));
    if (count >= MAX_ORPHAN_RECOVERIES) {
      await db.update(videoJobs).set({ state: "failed", errorCode: "processing_interrupted", errorMessage: "El procesador no pudo recuperar esta tarea. Vuelve a intentar el análisis; se conservarán los segmentos que ya terminaron.", updatedAt: new Date() }).where(stillPending);
      continue;
    }
    const [recovered] = await db.update(videoJobs).set({ options: { ...record, __workerRecoveryAttempts: count + 1 }, updatedAt: new Date() }).where(stillPending).returning({ id: videoJobs.id });
    if (recovered) await sendJob(job);
  }

  const interrupted = await db.select({ id: videoJobs.id, kind: videoJobs.kind, assetId: videoJobs.assetId, ownerId: videoJobs.ownerId, options: videoJobs.options })
    .from(videoJobs)
    .where(and(eq(videoJobs.state, "running"), inArray(videoJobs.kind, kinds), lt(videoJobs.updatedAt, cutoff)));
  for (const job of interrupted) {
    if (waiting.has(job.id)) continue;
    const { record, count } = recoveryAttempts(job.options);
    const stillRunning = and(eq(videoJobs.id, job.id), eq(videoJobs.state, "running"), lt(videoJobs.updatedAt, cutoff));
    if (count >= MAX_ORPHAN_RECOVERIES) {
      await db.update(videoJobs).set({ state: "failed", errorCode: "processing_interrupted", errorMessage: "El procesador se interrumpió varias veces. Vuelve a intentar el análisis; se conservarán los segmentos que ya terminaron.", updatedAt: new Date() }).where(stillRunning);
      continue;
    }
    const [recovered] = await db.update(videoJobs).set({ state: "retrying", options: { ...record, __workerRecoveryAttempts: count + 1 }, updatedAt: new Date() }).where(stillRunning).returning({ id: videoJobs.id });
    if (!recovered) continue;
    await sendJob(job);
    console.warn("Recovered an interrupted video job", { jobId: job.id, kind: job.kind, attempt: count + 1 });
  }

  const queue = await getJobQueue();
  const renders = await db.select({ id: clips.id, ownerId: clips.ownerId }).from(clips).where(and(eq(clips.renderState, "queued"), lt(clips.updatedAt, cutoff)));
  for (const clip of renders) if (!waiting.has(clip.id)) await queue.send(RENDER_QUEUE, { clipId: clip.id, ownerId: clip.ownerId }, { singletonKey: clip.id });
  const covers = await db.select({ id: clips.id, ownerId: clips.ownerId }).from(clips).where(and(eq(clips.thumbnailState, "queued"), lt(clips.updatedAt, cutoff)));
  for (const clip of covers) if (!waiting.has(`cover:${clip.id}`)) await queue.send(THUMBNAIL_QUEUE, { clipId: clip.id, ownerId: clip.ownerId }, { singletonKey: `cover:${clip.id}` });
}

/** Removes local upload reservations and partial bytes abandoned for more than 14 days. */
export async function cleanupAbandonedUploads(now = Date.now()) {
  const db = getDatabase();
  const cutoff = new Date(now - 14 * 24 * 60 * 60 * 1000);
  const stale = await db.select({ id: mediaAssets.id, objectKey: mediaAssets.objectKey }).from(mediaAssets)
    .where(and(eq(mediaAssets.state, "pending_upload"), lt(mediaAssets.createdAt, cutoff))).limit(50);
  let removed = 0;
  for (const asset of stale) {
    await unlink(getLocalUploadTempPath(asset.objectKey)).catch(() => undefined);
    await unlink(getLocalObjectPath(asset.objectKey)).catch(() => undefined);
    const deleted = await db.delete(mediaAssets).where(and(eq(mediaAssets.id, asset.id), eq(mediaAssets.state, "pending_upload"), lt(mediaAssets.createdAt, cutoff))).returning({ id: mediaAssets.id });
    removed += deleted.length;
  }
  if (removed) console.info("Expired incomplete local uploads removed", { count: removed });
  return removed;
}
