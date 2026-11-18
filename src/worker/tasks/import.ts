import "@/lib/network";
import { isCancelled } from "@/lib/cancellation";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { and, eq } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { mediaAssets, projects, videoJobs } from "@/lib/db/schema";
import { getJobQueue, IMPORT_QUEUE, type ImportTask } from "@/lib/queue";
import { getLocalObjectPath, getUploadLimit, uploadFileToObject } from "@/lib/storage";
import { gigabytes, missingDiskSpace } from "@/lib/disk-space";






import { downloadFromUrl } from "@/lib/video/ytdlp";
import { clipRequestSchema } from "@/lib/clips/select";
import { saveHeatmap } from "@/lib/clips/replay-heatmap";
import { saveCommentMoments } from "@/lib/clips/comment-moments-store";




import { enqueueTranscription, transcriptionConfigured } from "@/lib/clips/jobs";
import { IMPORT_PLACEHOLDER_NAME } from "@/lib/clips/select";
import { normalizeImportUrl } from "@/lib/imports";
import { getImportCookies } from "@/lib/import-settings";
import { inspectMedia, probeStreams, VideoProcessingError } from "@/lib/video/ffmpeg";
import { convertToH264, needsH264Conversion } from "@/lib/video/convert";





import { BLOCKED_IMPORT_RETRY_MINUTES, failure, jobNotStopped, maxRetries, WAITING_CODE } from "../shared";


export async function processImport(task: ImportTask, attempt: number) {
  const db = getDatabase();
  const [job] = await db.select().from(videoJobs).where(and(eq(videoJobs.id, task.jobId), eq(videoJobs.ownerId, task.ownerId), eq(videoJobs.kind, "import"))).limit(1);
  if (!job || job.state === "completed" || job.state === "cancelled" || job.state === "paused") return;
  const failJob = (code: string, message: string) => Promise.all([
    db.update(videoJobs).set({ state: "failed", errorCode: code, errorMessage: message, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped)),
    db.update(mediaAssets).set({ state: "failed" }).where(eq(mediaAssets.id, job.assetId)),
  ]);
  const target = normalizeImportUrl(typeof job.options?.url === "string" ? job.options.url : "");
  const [asset] = await db.select().from(mediaAssets).where(and(eq(mediaAssets.id, job.assetId), eq(mediaAssets.ownerId, job.ownerId))).limit(1);
  if (!target || !asset) {
    await failJob("invalid_import", "El enlace no es de una plataforma admitida.");
    return;
  }

  const workDirectory = await mkdtemp(join(tmpdir(), `clipia-import-${job.id}-`));
  let lastSaved = 0;
  try {
    await db.update(videoJobs).set({ state: "running", progress: 2, errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    const maxBytes = getUploadLimit();
    // Without a size limit the disk is the limit: stop before a long download when there is hardly any room left.
    const lackBeforeDownload = await missingDiskSpace([{ path: workDirectory, bytes: 0 }]);
    if (lackBeforeDownload > 0) throw new VideoProcessingError(`No hay espacio en el disco para importar: libera al menos ${gigabytes(lackBeforeDownload)} GB y vuelve a intentarlo.`, "disk_full");
    // Saved browser cookies (Administración) go to a private temp file that is deleted with the work directory.
    const cookies = await getImportCookies();
    const cookiesPath = cookies ? join(workDirectory, "cookies.txt") : null;
    if (cookies && cookiesPath) await writeFile(cookiesPath, cookies, { encoding: "utf8", mode: 0o600 });
    const download = await downloadFromUrl({
      url: target.url,
      workDirectory,
      maxBytes,
      cookiesPath,
      ffmpegPath: process.env.FFMPEG_PATH || "ffmpeg",
      onProgress: (percent) => {
        const progress = 2 + Math.floor(percent * 0.83);
        if (progress - lastSaved < 3) return;
        lastSaved = progress;
        void db.update(videoJobs).set({ progress, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped)).catch(() => undefined);
      },
    });
    const downloadedBytes = (await stat(download.path)).size;
    if (downloadedBytes > maxBytes) throw new VideoProcessingError("El video importado supera el tamaño máximo permitido.", "import_too_large");
    let mediaPath = download.path;
    let streams = await probeStreams(mediaPath);
    // What is still to be written: the converted copy (AV1 only) and the copy kept in the media folder.
    const lackForCopies = await missingDiskSpace([
      { path: dirname(getLocalObjectPath(asset.objectKey)), bytes: Math.ceil(downloadedBytes * 1.05) },
      ...(needsH264Conversion(streams.videoCodec) ? [{ path: workDirectory, bytes: Math.ceil(downloadedBytes * 1.2) }] : []),
    ]);
    if (lackForCopies > 0) throw new VideoProcessingError(`El video pesa ${gigabytes(downloadedBytes)} GB y no cabe en el disco: libera al menos ${gigabytes(lackForCopies)} GB y vuelve a importarlo.`, "disk_full");
    // AV1 (YouTube's default when it has no H.264) decodes about 3.5× slower in every later analysis and render:
    // convert it once here. Progress 86–89 means "converting" in the project page.
    if (needsH264Conversion(streams.videoCodec)) {
      mediaPath = join(workDirectory, "converted.mp4");
      let lastConverted = 85;
      streams = await convertToH264(download.path, mediaPath, {
        onProgress: (fraction) => {
          const progress = 86 + Math.min(3, Math.floor(fraction * 4));
          if (progress === lastConverted) return;
          lastConverted = progress;
          void db.update(videoJobs).set({ progress, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped)).catch(() => undefined);
        },
      });
      await rm(download.path, { force: true });
      console.info("Imported AV1 video converted to H.264", { jobId: job.id, seconds: Math.round(streams.durationSeconds) });
    }
    const inspected = await inspectMedia(mediaPath);
    const { size } = await stat(mediaPath);
    await db.update(videoJobs).set({ progress: 90, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    await uploadFileToObject(asset.objectKey, mediaPath);

    const extension = mediaPath.split(".").pop() ?? "mp4";
    const title = download.title ?? `Video de ${target.platform}`;
    // What the audience replayed the most (YouTube, when the video has enough views): kept for the clip search.
    // The moments viewers cite in the YouTube comments ("3:45 jajaja"), also for the clip search.
    if (download.comments.length) {
      await saveCommentMoments(asset.id, download.comments).then(() => console.info("Comment moments saved", { jobId: job.id, moments: download.comments.length }), (error: unknown) => console.warn("Could not save the comment moments", { jobId: job.id, error: error instanceof Error ? error.message : String(error) }));
    }
    if (download.heatmap.length) {
      await saveHeatmap(asset.id, download.heatmap).then(() => console.info("Most-replayed graph saved", { jobId: job.id, segments: download.heatmap.length }), (error: unknown) => console.warn("Could not save the most-replayed graph", { jobId: job.id, error: error instanceof Error ? error.message : String(error) }));
    }
    await db.update(mediaAssets).set({
      state: "uploaded",
      originalName: `${title.replace(/[\/:*?"<>|\r\n]+/g, " ").trim().slice(0, 180)}.${extension}`,
      mediaType: inspected.mime,
      sizeBytes: size,
      sha256: inspected.sha256,
      durationSeconds: streams.durationSeconds,
      hasVideo: streams.hasVideo,
    }).where(eq(mediaAssets.id, asset.id));
    // Projects created from the dashboard link box get the video title as their name.
    await db.update(projects).set({ name: title.slice(0, 100), updatedAt: new Date() }).where(and(eq(projects.id, job.projectId), eq(projects.name, IMPORT_PLACEHOLDER_NAME)));
    await db.update(videoJobs).set({ state: "completed", progress: 100, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    console.info("Video import completed", { jobId: job.id, platform: target.platform, bytes: size });

    if (await transcriptionConfigured()) {
      const clipRequest = clipRequestSchema.parse(job.options?.clipRequest ?? {});
      await enqueueTranscription({ ownerId: job.ownerId, projectId: job.projectId, assetId: asset.id, idempotencyKey: job.options?.autoRecommend === true ? `auto-analyze:${asset.id}` : `auto-transcribe:${asset.id}`, clipRequest, autoRecommend: job.options?.autoRecommend === true })
        .catch(() => console.error("Automatic transcription could not be queued", { assetId: asset.id }));
    }
  } catch (error) {
    // Paused, cancelled or deleted by the user while running: their action already set the state.
    if (isCancelled()) return;
    const problem = failure(error);
    // A platform that blocks the network (bot check, HTTP 429) usually lets it through again after a while: wait and
    // try again later on a growing schedule instead of failing, so the user does not have to import the link again.
    const blocked = problem.code === "import_bot_check" || /HTTP Error 429|Too Many Requests/i.test(problem.detail ?? "");
    const blockedTries = Number(job.options?.blockedTries ?? 0);
    if (blocked && blockedTries < BLOCKED_IMPORT_RETRY_MINUTES.length) {
      const minutes = BLOCKED_IMPORT_RETRY_MINUTES[blockedTries];
      const at = new Date(Date.now() + minutes * 60_000).toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit" });
      const suggestCookies = target.platform === "YouTube" && !(await getImportCookies().catch(() => null));
      const message = `${target.platform} está bloqueando las descargas desde tu red. Se reintenta solo a las ${at} (intento ${blockedTries + 2} de ${BLOCKED_IMPORT_RETRY_MINUTES.length + 1}).${suggestCookies ? " Cargar cookies de YouTube en Administración ayuda a evitar el bloqueo." : ""}`;
      await db.update(videoJobs).set({ state: "retrying", progress: 0, errorCode: WAITING_CODE, errorMessage: message, options: { ...job.options, blockedTries: blockedTries + 1 }, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      // A delayed copy of the job; recovery leaves it alone because its key is already in the queue.
      await (await getJobQueue()).send(IMPORT_QUEUE, { jobId: job.id, ownerId: job.ownerId }, { singletonKey: job.id, startAfter: minutes * 60 });
      console.info("Import blocked by the platform; retrying later", { jobId: job.id, inMinutes: minutes, try: blockedTries + 1 });
      return;
    }
    const canRetry = problem.retryable && !blocked && attempt < maxRetries;
    if (canRetry) {
      // The reason of every failed try is kept in the log, not only that of the last one.
      console.warn("Video import attempt failed; it will be retried", { jobId: job.id, attempt, code: problem.code, detail: problem.detail?.slice(-500) });
      await db.update(videoJobs).set({ state: "retrying", errorCode: problem.code, errorMessage: problem.message, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      throw new Error(problem.code);
    }
    await failJob(problem.code, problem.message);
    console.error("Video import failed", { jobId: job.id, code: problem.code, detail: problem.detail });
  } finally {
    await rm(workDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}
