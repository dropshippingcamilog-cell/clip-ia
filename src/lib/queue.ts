import "server-only";

import { PgBoss, type ConstructorOptions } from "pg-boss";

export const TRANSCRIPTION_QUEUE = "video.transcribe";
export const CLIPS_QUEUE = "video.clips";
export const RENDER_QUEUE = "video.render";
export const IMPORT_QUEUE = "video.import";
/** A very long video can take hours to download; the import has no size or duration limit, so it may run this long. */
const IMPORT_EXPIRE_SECONDS = 12 * 60 * 60;
export const THUMBNAIL_QUEUE = "video.thumbnail";
/** Social media posts: publishing at their time, following up while a network processes them, reading results. */
export const SOCIAL_QUEUE = "social.publish";
/** Attempts beyond the first; keep this in sync with the worker's task-level retry policy. */
export const QUEUE_RETRY_LIMIT = 5;

export type TranscriptionTask = { jobId: string; assetId: string; ownerId: string };
/** `fresh`: the user asked for another cover (next moment and colour); `avoid`: the previous text, not to repeat. */
export type ThumbnailTask = { clipId: string; ownerId: string; fresh?: boolean; avoid?: string | null; /** false: the cover is made without the red arrow. */ arrow?: boolean };
export type ClipsTask = { jobId: string; ownerId: string };
export type RenderTask = { clipId: string; ownerId: string };
export type ImportTask = { jobId: string; ownerId: string };
/** `kind`: "publish" (default) or "stats"; `checks`: how many times a post being processed was checked. */
export type SocialTask = { postId: string; ownerId: string; kind?: "publish" | "stats"; checks?: number };
let queuePromise: Promise<PgBoss> | undefined;

export async function getJobQueue() {
  if (!queuePromise) {
    queuePromise = (async () => {
      const connectionString = process.env.DATABASE_URL;
      if (!connectionString || connectionString.includes("CHANGE_ME")) throw new Error("DATABASE_URL no está configurada.");
      // Heavy analysis keeps the worker so busy that a new PostgreSQL login can take 15–40 s. Connections stay open
      // for 5 idle minutes so they are reused instead of logging in again, and a login gets a minute before failing.
      // idleTimeoutMillis is passed straight to pg's Pool, though pg-boss's types do not list it.
      const poolOptions: ConstructorOptions & { idleTimeoutMillis: number } = { connectionString, connectionTimeoutMillis: 60_000, idleTimeoutMillis: 5 * 60_000 };
      const boss = new PgBoss(poolOptions);
      boss.on("error", (error) => {
        // pg-boss reports some failures as plain objects that carry a message.
        const message = (error as { message?: unknown } | null)?.message;
        const detail = error instanceof Error
          ? { name: error.name, message: error.message.slice(0, 500), ...(typeof (error as Error & { code?: unknown }).code === "string" ? { code: (error as Error & { code: string }).code } : {}) }
          : { message: (typeof message === "string" ? message : String(error)).slice(0, 500) };
        console.error("pg-boss reported an error", detail);
      });
      await boss.start();
      for (const name of [TRANSCRIPTION_QUEUE, CLIPS_QUEUE, RENDER_QUEUE, IMPORT_QUEUE, THUMBNAIL_QUEUE, SOCIAL_QUEUE]) {
        // A crashed local worker must not leave an active render blocking the clip for the full
        // two-hour expiration window. Pg-boss refreshes this lease while the handler is alive and
        // reclaims it when the worker disappears, so the next worker can resume the idempotent task.
        const heartbeatSeconds = name === RENDER_QUEUE ? 15 * 60 : 10 * 60;
        await boss.createQueue(name, {
          expireInSeconds: name === IMPORT_QUEUE ? IMPORT_EXPIRE_SECONDS : 2 * 60 * 60,
          deleteAfterSeconds: 30 * 24 * 60 * 60,
          retryLimit: QUEUE_RETRY_LIMIT,
          retryDelay: 30,
          retryBackoff: true,
          retryDelayMax: 900,
          heartbeatSeconds,
        });
        // createQueue is insert-only for existing queues; update them too so local databases receive
        // the stronger retry policy without requiring a destructive queue rebuild or migration.
        await boss.updateQueue(name, { retryLimit: QUEUE_RETRY_LIMIT, retryDelay: 30, retryBackoff: true, retryDelayMax: 900, heartbeatSeconds, ...(name === IMPORT_QUEUE ? { expireInSeconds: IMPORT_EXPIRE_SECONDS } : {}) });
      }
      return boss;
    })().catch((error) => {
      queuePromise = undefined;
      throw error;
    });
  }
  return queuePromise;
}

/** Stops the queue client if this process started one (scripts and tests; the worker stops its own on exit). */
export async function stopJobQueue() {
  const pending = queuePromise;
  queuePromise = undefined;
  const boss = await pending?.catch(() => undefined);
  await boss?.stop({ graceful: false, timeout: 5_000 }).catch(() => undefined);
}
