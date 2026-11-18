import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { currentSignal } from "@/lib/cancellation";
import { getDatabase } from "@/lib/db";
import { mediaAssets } from "@/lib/db/schema";
import { getJobQueue, RENDER_QUEUE, TRANSCRIPTION_QUEUE } from "@/lib/queue";
import { getLocalUploadTempPath } from "@/lib/storage";
import { clipState, createAsset, createClip, createJob, createOwner, createProject, jobState, queueEntries, resetDatabase } from "@/test/integration/fixtures";
import { cleanupAbandonedUploads, recoverStaleJobs, releaseOrphanedQueueJobs, resumeInterruptedWork, stoppable } from "./recovery";
import { MAX_ORPHAN_RECOVERIES } from "./shared";

const LONG_AGO = new Date(Date.now() - 10 * 60 * 1000);

async function setup() {
  const owner = await createOwner();
  const project = await createProject(owner.id);
  const asset = await createAsset(owner.id, project.id);
  return { owner, project, asset };
}

describe("recuperación del trabajador", () => {
  beforeEach(resetDatabase);

  it("retoma enseguida lo que quedó a medias al cerrarse la ventana", async () => {
    const { owner, project, asset } = await setup();
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "running" });
    const clip = await createClip({ ownerId: owner.id, projectId: project.id, assetId: asset.id, jobId: job.id, renderState: "running", thumbnailState: "running" });

    expect(await resumeInterruptedWork()).toEqual({ jobs: 1, renders: 1, covers: 1 });
    await recoverStaleJobs();

    expect((await jobState(job.id)).state).toBe("retrying");
    expect((await clipState(clip.id)).renderState).toBe("queued");
    expect(await queueEntries(job.id)).toEqual([{ name: TRANSCRIPTION_QUEUE, state: "created" }]);
    expect(await queueEntries(clip.id)).toEqual([{ name: RENDER_QUEUE, state: "created" }]);
    expect((await queueEntries(`cover:${clip.id}`)).length).toBe(1);
  });

  it("libera las tareas que la cola seguía viendo activas de un trabajador cerrado", async () => {
    const { owner, project, asset } = await setup();
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "running" });
    const queue = await getJobQueue();
    await queue.send(TRANSCRIPTION_QUEUE, { jobId: job.id, assetId: asset.id, ownerId: owner.id }, { singletonKey: job.id });
    // The previous worker took the job and then disappeared without finishing it.
    expect(await queue.fetch(TRANSCRIPTION_QUEUE)).toHaveLength(1);
    expect(await queueEntries(job.id)).toEqual([{ name: TRANSCRIPTION_QUEUE, state: "active" }]);

    expect(await releaseOrphanedQueueJobs()).toBe(1);
    // Back in line for another attempt now, instead of after the 10-minute heartbeat timeout.
    expect(await queueEntries(job.id)).toEqual([{ name: TRANSCRIPTION_QUEUE, state: "retry" }]);
    // Recovery sees it waiting and does not send a duplicate.
    await resumeInterruptedWork();
    await recoverStaleJobs();
    expect(await queueEntries(job.id)).toHaveLength(1);
  });

  it("no duplica lo que ya espera turno en la cola", async () => {
    const { owner, project, asset } = await setup();
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", updatedAt: LONG_AGO });
    await recoverStaleJobs();
    await recoverStaleJobs();
    expect(await queueEntries(job.id)).toHaveLength(1);
  });

  it("deja de reintentar tras varios rescates y lo marca como fallido", async () => {
    const { owner, project, asset } = await setup();
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", options: { __workerRecoveryAttempts: MAX_ORPHAN_RECOVERIES }, updatedAt: LONG_AGO });
    await recoverStaleJobs();
    const row = await jobState(job.id);
    expect(row.state).toBe("failed");
    expect(row.errorCode).toBe("processing_interrupted");
    expect(await queueEntries(job.id)).toHaveLength(0);
  });

  it("no toca trabajos pausados ni recientes", async () => {
    const { owner, project, asset } = await setup();
    const paused = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", state: "paused", updatedAt: LONG_AGO });
    const fresh = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips" });
    await recoverStaleJobs();
    expect(await queueEntries(paused.id)).toHaveLength(0);
    expect(await queueEntries(fresh.id)).toHaveLength(0);
    expect((await jobState(paused.id)).state).toBe("paused");
  });

  it("borra cargas abandonadas hace más de 14 días y conserva las recientes", async () => {
    const { owner, project } = await setup();
    const old = await createAsset(owner.id, project.id, { state: "pending_upload" });
    const recent = await createAsset(owner.id, project.id, { state: "pending_upload" });
    const partial = getLocalUploadTempPath(old.objectKey);
    await mkdir(dirname(partial), { recursive: true });
    await writeFile(partial, "partial bytes");
    await getDatabase().update(mediaAssets).set({ createdAt: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000) }).where(eq(mediaAssets.id, old.id));

    expect(await cleanupAbandonedUploads()).toBe(1);
    expect(existsSync(partial)).toBe(false);
    const remaining = await getDatabase().select({ id: mediaAssets.id }).from(mediaAssets);
    expect(remaining.map((row) => row.id)).toContain(recent.id);
    expect(remaining.map((row) => row.id)).not.toContain(old.id);
  });
});

describe("detener un trabajo en curso", () => {
  it("corta el trabajo poco después de que el usuario lo pausa", async () => {
    let stopped = false;
    let sawAbort = false;
    const started = Date.now();
    await stoppable(async () => stopped, async () => {
      const signal = currentSignal()!;
      setTimeout(() => { stopped = true; }, 20);
      await new Promise<void>((_, reject) => signal.addEventListener("abort", () => { sawAbort = true; reject(new Error("aborted fetch")); }));
    }, 10);
    expect(sawAbort).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("deja pasar los errores que no son una pausa", async () => {
    await expect(stoppable(async () => false, async () => { throw new Error("disco lleno"); }, 10)).rejects.toThrow("disco lleno");
  });
});
