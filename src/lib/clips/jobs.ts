import "server-only";

import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { videoJobs } from "@/lib/db/schema";
import { CLIPS_QUEUE, getJobQueue, IMPORT_QUEUE, TRANSCRIPTION_QUEUE } from "@/lib/queue";
import { isConfigured } from "@/lib/ai/settings";
import type { ClipRequest } from "@/lib/clips/select";

export const clipDetectionConfigured = () => isConfigured("clips");
export const transcriptionConfigured = () => isConfigured("transcription");

type JobKind = "transcribe" | "clips" | "import";
const queueFor: Record<JobKind, string> = { transcribe: TRANSCRIPTION_QUEUE, clips: CLIPS_QUEUE, import: IMPORT_QUEUE };

/** Creates (or reuses, by idempotency key) a job row and puts it on its queue. A queue failure marks the job failed. */
async function enqueueJob(input: { kind: JobKind; ownerId: string; projectId: string; assetId: string; idempotencyKey: string; sourceJobId?: string; options?: Record<string, unknown> }) {
  const db = getDatabase();
  const find = () => db.select().from(videoJobs).where(and(eq(videoJobs.ownerId, input.ownerId), eq(videoJobs.idempotencyKey, input.idempotencyKey))).limit(1);
  const [existing] = await find();
  if (existing) return { job: existing, created: false };

  let [job] = await db.insert(videoJobs).values({
    id: randomUUID(),
    ownerId: input.ownerId,
    projectId: input.projectId,
    assetId: input.assetId,
    sourceJobId: input.sourceJobId ?? null,
    kind: input.kind,
    state: "queued",
    progress: 0,
    options: input.options ?? null,
    idempotencyKey: input.idempotencyKey,
  }).onConflictDoNothing().returning();
  if (!job) {
    const [reused] = await find();
    if (!reused) throw new Error("JOB_CONFLICT");
    return { job: reused, created: false };
  }
  try {
    const queue = await getJobQueue();
    const payload = input.kind === "transcribe" ? { jobId: job.id, assetId: input.assetId, ownerId: input.ownerId } : { jobId: job.id, ownerId: input.ownerId };
    const queueId = await queue.send(queueFor[input.kind], payload, { singletonKey: job.id });
    if (!queueId) throw new Error("QUEUE_SEND_REJECTED");
  } catch {
    [job] = await db.update(videoJobs).set({ state: "failed", errorCode: "queue_unavailable", errorMessage: "La cola de procesamiento no está disponible. Vuelve a intentarlo.", updatedAt: new Date() }).where(eq(videoJobs.id, job.id)).returning();
  }
  return { job, created: true };
}

export function enqueueClipDetection(input: { ownerId: string; projectId: string; assetId: string; transcriptJobId: string; request: ClipRequest; idempotencyKey: string; autoRecommend?: boolean }) {
  const options = input.autoRecommend ? { clipRequest: input.request, autoRecommend: true } : input.request;
  return enqueueJob({ kind: "clips", ownerId: input.ownerId, projectId: input.projectId, assetId: input.assetId, sourceJobId: input.transcriptJobId, options, idempotencyKey: input.idempotencyKey });
}

export function enqueueTranscription(input: { ownerId: string; projectId: string; assetId: string; idempotencyKey: string; clipRequest?: ClipRequest; autoRecommend?: boolean }) {
  return (async () => {
    const db = getDatabase();
    const [sameRequest] = await db.select().from(videoJobs).where(and(eq(videoJobs.ownerId, input.ownerId), eq(videoJobs.idempotencyKey, input.idempotencyKey))).limit(1);
    if (sameRequest) return { job: sameRequest, created: false };

    const [active] = await db.select().from(videoJobs)
      .where(and(eq(videoJobs.ownerId, input.ownerId), eq(videoJobs.assetId, input.assetId), eq(videoJobs.kind, "transcribe"), inArray(videoJobs.state, ["queued", "running", "retrying"])))
      .orderBy(desc(videoJobs.updatedAt)).limit(1);
    if (active) {
      if (input.autoRecommend) {
        const updatedOptions = { ...(active.options ?? {}), clipRequest: input.clipRequest, autoRecommend: true };
        const [updated] = await db.update(videoJobs).set({ options: updatedOptions, updatedAt: new Date() })
          .where(and(eq(videoJobs.id, active.id), inArray(videoJobs.state, ["queued", "running", "retrying"]))).returning();
        return { job: updated ?? active, created: false };
      }
      return { job: active, created: false };
    }

    // Reuse a failed transcription so its successfully saved audio chunks remain valid checkpoints.
    const [failed] = await db.select().from(videoJobs)
      .where(and(eq(videoJobs.ownerId, input.ownerId), eq(videoJobs.assetId, input.assetId), eq(videoJobs.kind, "transcribe"), eq(videoJobs.state, "failed")))
      .orderBy(desc(videoJobs.updatedAt)).limit(1);
    if (failed) {
      const [job] = await db.update(videoJobs).set({
        state: "queued",
        errorCode: null,
        errorMessage: null,
        options: input.autoRecommend ? { clipRequest: input.clipRequest, autoRecommend: true } : input.clipRequest ?? null,
        updatedAt: new Date(),
      }).where(and(eq(videoJobs.id, failed.id), eq(videoJobs.state, "failed"))).returning();
      if (job) {
        try {
          const queue = await getJobQueue();
          const queueId = await queue.send(TRANSCRIPTION_QUEUE, { jobId: job.id, assetId: input.assetId, ownerId: input.ownerId }, { singletonKey: job.id });
          if (!queueId) throw new Error("QUEUE_SEND_REJECTED");
          return { job, created: true };
        } catch {
          const [unavailable] = await db.update(videoJobs).set({ state: "failed", errorCode: "queue_unavailable", errorMessage: "La cola de procesamiento no está disponible. Vuelve a intentarlo; se conservarán los segmentos ya completados.", updatedAt: new Date() }).where(eq(videoJobs.id, job.id)).returning();
          return { job: unavailable ?? job, created: true };
        }
      }
      const [alreadyRequeued] = await db.select().from(videoJobs)
        .where(and(eq(videoJobs.ownerId, input.ownerId), eq(videoJobs.assetId, input.assetId), eq(videoJobs.kind, "transcribe"), inArray(videoJobs.state, ["queued", "running", "retrying"])))
        .orderBy(desc(videoJobs.updatedAt)).limit(1);
      if (alreadyRequeued) return { job: alreadyRequeued, created: false };
    }

    return enqueueJob({ kind: "transcribe", ownerId: input.ownerId, projectId: input.projectId, assetId: input.assetId, idempotencyKey: input.idempotencyKey, options: input.autoRecommend ? { clipRequest: input.clipRequest, autoRecommend: true } : input.clipRequest });
  })();
}

export function enqueueImport(input: { ownerId: string; projectId: string; assetId: string; url: string; clipRequest: ClipRequest; idempotencyKey: string; autoRecommend?: boolean }) {
  return enqueueJob({ kind: "import", ownerId: input.ownerId, projectId: input.projectId, assetId: input.assetId, options: { url: input.url, clipRequest: input.clipRequest, ...(input.autoRecommend ? { autoRecommend: true } : {}) }, idempotencyKey: input.idempotencyKey });
}
