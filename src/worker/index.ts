import "@/lib/network";
import { keepWorkerLog } from "./log-file";
import type { Job } from "pg-boss";
import { constants, setPriority } from "node:os";
import { closeDatabase } from "@/lib/db";
import { CLIPS_QUEUE, getJobQueue, IMPORT_QUEUE, RENDER_QUEUE, SOCIAL_QUEUE, THUMBNAIL_QUEUE, TRANSCRIPTION_QUEUE, type ClipsTask, type ImportTask, type RenderTask, type SocialTask, type ThumbnailTask, type TranscriptionTask } from "@/lib/queue";
import { refreshStaleProviderModels } from "@/lib/ai/settings";
import { acquireSingleWorkerLock, HEARTBEAT_INTERVAL_MS, otherLiveWorker, recordWorkerHeartbeat, releaseSingleWorkerLock, WORKER_BUSY_EXIT_CODE } from "@/lib/worker-status";
import { cleanupAbandonedUploads, recoverStaleJobs, releaseOrphanedQueueJobs, resumeInterruptedWork, stoppable } from "./recovery";
import { clipWorkStopped, jobStopped } from "./shared";
import { processClipDetection, processTranscription } from "./tasks/analysis";
import { processImport } from "./tasks/import";
import { processRender, processThumbnail } from "./tasks/render";
import { processSocial } from "./tasks/social";

// Entry point of the video worker. Work the user paused or cancelled is never written back to "running", "failed"…
// by a step that was finishing (see jobNotStopped in ./shared); recovery after a crash lives in ./recovery.

keepWorkerLog();

/**
 * The worker (and every FFmpeg and model it starts, which inherit it on Windows) runs at "below normal" priority:
 * Windows gives the processor to whatever the owner is doing first, and clips use what is left. Off with
 * CLIPS_WORKER_PRIORITY=normal.
 */
function lowerPriority() {
  if (process.env.CLIPS_WORKER_PRIORITY === "normal") return;
  try {
    setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
  } catch (error) {
    console.warn("Could not lower the worker priority", { error: error instanceof Error ? error.message : String(error) });
  }
}
lowerPriority();

function concurrency() {
  const parsed = Number(process.env.WORKER_CONCURRENCY ?? 1);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 4) throw new Error("WORKER_CONCURRENCY debe ser un entero entre 1 y 4.");
  return parsed;
}

async function main() {
  const workerCount = concurrency();
  // Only one worker runs at a time; a second one (e.g. "npm run dev" while Iniciar already started one) steps aside.
  // The database lock is exclusive even when two workers start in the same instant.
  if (!await acquireSingleWorkerLock()) {
    const other = await otherLiveWorker().catch(() => null);
    console.info("Another video worker is already running; this one will wait", { pid: other });
    await closeDatabase().catch(() => undefined);
    process.exit(WORKER_BUSY_EXIT_CODE);
  }
  const boss = await getJobQueue();
  // Before taking any job: whatever the queue still shows as active was left by a worker that is gone.
  await releaseOrphanedQueueJobs().catch((error: unknown) => console.warn("Could not release queue entries of a previous worker", { error: error instanceof Error ? error.message : String(error) }));
  const options = { batchSize: 1, localConcurrency: workerCount, pollingIntervalSeconds: 2 };
  await boss.work<TranscriptionTask>(TRANSCRIPTION_QUEUE, options, async (jobs: Job<TranscriptionTask>[]) => {
    if (jobs[0]) await stoppable(() => jobStopped(jobs[0].data.jobId), () => processTranscription(jobs[0].data, jobs[0].retryCount));
  });
  await boss.work<ClipsTask>(CLIPS_QUEUE, options, async (jobs: Job<ClipsTask>[]) => {
    if (jobs[0]) await stoppable(() => jobStopped(jobs[0].data.jobId), () => processClipDetection(jobs[0].data, jobs[0].retryCount));
  });
  await boss.work<RenderTask>(RENDER_QUEUE, options, async (jobs: Job<RenderTask>[]) => {
    if (jobs[0]) await stoppable(() => clipWorkStopped(jobs[0].data.clipId, "render"), () => processRender(jobs[0].data, jobs[0].retryCount));
  });
  await boss.work<ImportTask>(IMPORT_QUEUE, options, async (jobs: Job<ImportTask>[]) => {
    if (jobs[0]) await stoppable(() => jobStopped(jobs[0].data.jobId), () => processImport(jobs[0].data, jobs[0].retryCount));
  });
  await boss.work<ThumbnailTask>(THUMBNAIL_QUEUE, options, async (jobs: Job<ThumbnailTask>[]) => {
    if (jobs[0]) await stoppable(() => clipWorkStopped(jobs[0].data.clipId, "cover"), () => processThumbnail(jobs[0].data, jobs[0].retryCount));
  });
  // Social posts run in their own queue: an upload never waits behind a long render, nor the other way round.
  await boss.work<SocialTask>(SOCIAL_QUEUE, options, async (jobs: Job<SocialTask>[]) => {
    if (jobs[0]) await processSocial(jobs[0].data, jobs[0].retryCount);
  });
  await resumeInterruptedWork();
  await recoverStaleJobs();
  await cleanupAbandonedUploads().catch((error: unknown) => console.warn("Incomplete-upload cleanup skipped", { error: error instanceof Error ? error.message : String(error) }));
  const recoveryTimer = setInterval(() => { void recoverStaleJobs().catch((error: unknown) => console.error("Stale job recovery failed", { error: error instanceof Error ? error.message : String(error) })); }, 60_000);
  recoveryTimer.unref();
  const uploadCleanupTimer = setInterval(() => { void cleanupAbandonedUploads().catch((error: unknown) => console.warn("Incomplete-upload cleanup skipped", { error: error instanceof Error ? error.message : String(error) })); }, 6 * 60 * 60 * 1000);
  uploadCleanupTimer.unref();
  // Provider model lists are refreshed in the background so new models appear without visiting the admin panel.
  const refreshModels = () => { void refreshStaleProviderModels().then((count) => { if (count) console.info("AI model lists refreshed", { providers: count }); }).catch(() => undefined); };
  refreshModels();
  const modelsTimer = setInterval(refreshModels, 60 * 60 * 1000);
  modelsTimer.unref();
  // Heartbeat so the web can warn when nobody is processing the queue.
  const beat = () => { void recordWorkerHeartbeat().catch(() => undefined); };
  beat();
  const heartbeatTimer = setInterval(beat, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();
  console.info("Video worker is ready", { concurrency: workerCount });
  const shutdown = async () => {
    clearInterval(recoveryTimer);
    clearInterval(uploadCleanupTimer);
    clearInterval(modelsTimer);
    clearInterval(heartbeatTimer);
    await boss.stop({ graceful: true, timeout: 30_000 }).catch(() => undefined);
    await releaseSingleWorkerLock();
    process.exit(0);
  };
  process.once("SIGINT", () => { void shutdown(); });
  process.once("SIGTERM", () => { void shutdown(); });
}

main().catch(() => {
  console.error("Video worker could not start. Check PostgreSQL, migrations and required environment variables.");
  process.exitCode = 1;
});
