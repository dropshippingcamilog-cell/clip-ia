// Test data and request helpers for the integration tests. The owner is signed in through LOCAL_MODE.
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { eq, sql } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { clips, mediaAssets, projects, user, videoJobs } from "@/lib/db/schema";
import { buildObjectKey, getLocalObjectPath } from "@/lib/storage";

export const APP_ORIGIN = "http://localhost:3100";

/** Empties every table the app writes, and the queue. */
export async function resetDatabase() {
  const db = getDatabase();
  await db.execute(sql`truncate table "user", "session", "account", "verification", projects, media_assets, video_jobs, transcripts,
    transcription_chunks, clips, ai_providers, system_settings, admin_audit_log restart identity cascade`);
  const queue = await db.execute<{ present: boolean }>(sql`select to_regclass('pgboss.job') is not null as present`);
  if (queue.rows[0]?.present) await db.execute(sql`delete from pgboss.job`);
}

export async function createOwner(email = "owner@example.test") {
  const [owner] = await getDatabase().insert(user).values({ id: randomUUID(), name: "Propietario", email, emailVerified: true, role: "owner" }).returning();
  return owner;
}

export async function createMember(email = "member@example.test") {
  const [member] = await getDatabase().insert(user).values({ id: randomUUID(), name: "Otra persona", email, emailVerified: true, role: "member" }).returning();
  return member;
}

export async function createProject(ownerId: string, name = "Proyecto de prueba") {
  const [project] = await getDatabase().insert(projects).values({ ownerId, name }).returning();
  return project;
}

/** A media asset; with `bytes` the file is also written where storage expects it. */
export async function createAsset(ownerId: string, projectId: string, options: { state?: string; bytes?: Buffer; mediaType?: string } = {}) {
  const id = randomUUID();
  const objectKey = buildObjectKey(ownerId, id);
  if (options.bytes) {
    const path = getLocalObjectPath(objectKey);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, options.bytes);
  }
  const [asset] = await getDatabase().insert(mediaAssets).values({
    id,
    projectId,
    ownerId,
    originalName: "entrevista.mp4",
    objectKey,
    mediaType: options.mediaType ?? "video/mp4",
    sizeBytes: options.bytes?.length ?? 1000,
    state: options.state ?? "uploaded",
  }).returning();
  return asset;
}

export async function createJob(input: { ownerId: string; projectId: string; assetId: string; kind: "transcribe" | "clips" | "import"; state?: string; options?: Record<string, unknown>; updatedAt?: Date; sourceJobId?: string }) {
  const [job] = await getDatabase().insert(videoJobs).values({
    projectId: input.projectId,
    assetId: input.assetId,
    ownerId: input.ownerId,
    kind: input.kind,
    state: input.state ?? "queued",
    options: input.options ?? null,
    sourceJobId: input.sourceJobId ?? null,
    idempotencyKey: randomUUID(),
    ...(input.updatedAt ? { updatedAt: input.updatedAt } : {}),
  }).returning();
  return job;
}

export async function createClip(input: { ownerId: string; projectId: string; assetId: string; jobId: string; renderState?: string; thumbnailState?: string; rank?: number; updatedAt?: Date }) {
  const [clip] = await getDatabase().insert(clips).values({
    projectId: input.projectId,
    assetId: input.assetId,
    ownerId: input.ownerId,
    generationJobId: input.jobId,
    transcriptJobId: input.jobId,
    rank: input.rank ?? 1,
    startSeconds: 10,
    endSeconds: 40,
    title: "Un momento",
    hook: "Gancho",
    reason: "Motivo",
    score: 90,
    hashtags: [],
    excerpt: "Texto",
    provider: "test",
    model: "test",
    renderState: input.renderState ?? "none",
    thumbnailState: input.thumbnailState ?? "none",
    ...(input.updatedAt ? { updatedAt: input.updatedAt } : {}),
  }).returning();
  return clip;
}

export async function jobState(id: string) {
  const [row] = await getDatabase().select().from(videoJobs).where(eq(videoJobs.id, id)).limit(1);
  return row;
}

export async function clipState(id: string) {
  const [row] = await getDatabase().select().from(clips).where(eq(clips.id, id)).limit(1);
  return row;
}

/** Queue entries for a key (job id, clip id or cover:<clip id>) by state. */
export async function queueEntries(singletonKey: string) {
  const result = await getDatabase().execute<{ name: string; state: string }>(sql`select name, state from pgboss.job where singleton_key = ${singletonKey} order by created_on`);
  return result.rows;
}

/** A request from the app's own page, as the browser sends it. */
export function appRequest(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; rawBody?: BodyInit } = {}) {
  const headers: Record<string, string> = { host: "localhost:3100", origin: APP_ORIGIN, ...init.headers };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return new Request(`${APP_ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.rawBody ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
    ...(init.rawBody ? { duplex: "half" } : {}),
  } as RequestInit);
}

export const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });

/** Smallest bytes that file-type recognises as an MP4 video, padded to `size`. */
export function fakeMp4(size = 64) {
  const header = Buffer.from("000000186674797069736f6d0000020069736f6d6d703431", "hex");
  return Buffer.concat([header, Buffer.alloc(Math.max(0, size - header.length), 7)]);
}
