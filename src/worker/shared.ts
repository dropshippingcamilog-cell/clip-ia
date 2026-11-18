import { and, eq, notInArray } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { clips, videoJobs, type ClipRenderOptions } from "@/lib/db/schema";
import { QUEUE_RETRY_LIMIT } from "@/lib/queue";
import { describeWait } from "@/lib/ai/rate-limit";
import { ProviderError } from "@/lib/providers/deepgram";
import { VideoProcessingError } from "@/lib/video/ffmpeg";

/** A queued job is allowed to update state only while it remains active. */
export const jobNotStopped = notInArray(videoJobs.state, ["paused", "cancelled"]);
export const maxRetries = QUEUE_RETRY_LIMIT;
export const MAX_ORPHAN_RECOVERIES = 3;
export const BLOCKED_IMPORT_RETRY_MINUTES = [15, 30, 60, 60, 120, 120];
export const DEFAULT_RENDER_OPTIONS: ClipRenderOptions = { layout: "follow", captions: true, captionStyle: "bold" };
export const WAITING_CODE = "waiting_rate_limit";

export function failure(error: unknown) {
  if (error instanceof VideoProcessingError) {
    return { code: error.code, message: error.message, retryable: error.retryable, detail: error.detail };
  }
  if (error instanceof ProviderError) {
    return { code: error.code, message: error.message, retryable: error.retryable, detail: error.detail };
  }
  return { code: "processing_unavailable", message: "El sistema tuvo un fallo temporal durante el procesamiento. Reintenta la tarea desde el proyecto.", retryable: true, detail: error instanceof Error ? error.message : String(error) };
}

/** Shown while a task waits for the provider's rate limit to refill. */
export function waitingNote(jobId: string, providerLabel: string) {
  return (seconds: number) => getDatabase().update(videoJobs).set({
    errorCode: WAITING_CODE,
    errorMessage: `${providerLabel} pidió esperar por el límite de uso; se continúa en ${describeWait(seconds)}.`,
    updatedAt: new Date(),
  }).where(and(eq(videoJobs.id, jobId), jobNotStopped)).then(() => undefined);
}

export async function jobStopped(jobId: string) {
  const [row] = await getDatabase().select({ state: videoJobs.state }).from(videoJobs).where(eq(videoJobs.id, jobId)).limit(1);
  return !row || row.state === "paused" || row.state === "cancelled";
}

export async function clipWorkStopped(clipId: string, part: "render" | "cover") {
  const [row] = await getDatabase().select({ render: clips.renderState, cover: clips.thumbnailState }).from(clips).where(eq(clips.id, clipId)).limit(1);
  const state = part === "render" ? row?.render : row?.cover;
  return !row || state === "paused" || state === "none";
}
