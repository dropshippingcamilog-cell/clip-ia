// Sending a rendered clip to each network with its official API (all free):
//   YouTube   resumable upload; a scheduled post is uploaded at once as private with a publish date, and YouTube
//             publishes it at that time even with this PC off.
//   Instagram a Reels container, the video bytes uploaded to it, a wait while Instagram processes it, then publish.
//   TikTok    the video uploaded in chunks, as a draft in the TikTok inbox or as a direct post (private until TikTok
//             approves the app).

import { readFile } from "node:fs/promises";
import { GRAPH_VERSION, readJson, SocialApiError } from "./oauth";
import type { PostMode } from "./platforms";

export type PublishInput = { token: string; accountExternalId: string; filePath: string; title?: string; text: string; tags: string[]; mode: PostMode; publishAt?: Date | null };
/** Where the post stands after a step: done, sent as a draft, or still being processed by the network (check again). */
export type PublishStep = { state: "published" | "processing" | "draft_sent"; externalId: string; url?: string | null; note?: string };
export type PostStats = { views?: number; likes?: number; comments?: number };

const json = (token: string, body: unknown) => ({ method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });

// ---- YouTube ----

/** YouTube's upload settings for a post: a future date makes it private until YouTube publishes it then. */
export function youtubeStatus(mode: PostMode, publishAt: Date | null | undefined, now = Date.now()) {
  if (mode === "public" && publishAt && publishAt.getTime() > now + 2 * 60 * 1000) return { privacyStatus: "private", publishAt: publishAt.toISOString(), selfDeclaredMadeForKids: false };
  return { privacyStatus: mode === "public" ? "public" : "private", selfDeclaredMadeForKids: false };
}

export async function publishYouTube(input: PublishInput): Promise<PublishStep> {
  const bytes = await readFile(input.filePath);
  const tags: string[] = [];
  let tagChars = 0;
  for (const tag of input.tags) { if (tagChars + tag.length + 1 > 450) break; tags.push(tag); tagChars += tag.length + 1; }
  const start = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: { Authorization: `Bearer ${input.token}`, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Length": String(bytes.length), "X-Upload-Content-Type": "video/mp4" },
    body: JSON.stringify({ snippet: { title: (input.title ?? "Clip").slice(0, 100), description: input.text.slice(0, 5000), tags, categoryId: "22" }, status: youtubeStatus(input.mode, input.publishAt) }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!start.ok) await readJson(start, "YouTube");
  const location = start.headers.get("location");
  if (!location) throw new SocialApiError("YouTube no dio la dirección para subir el video.", start.status, true);
  const upload = await fetch(location, { method: "PUT", headers: { "Content-Type": "video/mp4", "Content-Length": String(bytes.length) }, body: bytes, signal: AbortSignal.timeout(30 * 60_000) });
  const video = await readJson(upload, "YouTube");
  const id = String(video.id ?? "");
  if (!id) throw new SocialApiError("YouTube no devolvió el video subido.", upload.status, true);
  const status = youtubeStatus(input.mode, input.publishAt);
  return { state: "published", externalId: id, url: `https://youtube.com/shorts/${id}`, ...("publishAt" in status ? { note: "Programado en YouTube" } : {}) };
}

// ---- Instagram ----

const graph = (path: string) => `https://graph.instagram.com/${GRAPH_VERSION}/${path}`;

export async function startInstagram(input: PublishInput): Promise<PublishStep> {
  const bytes = await readFile(input.filePath);
  const container = await readJson(await fetch(graph(`${input.accountExternalId}/media`), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ media_type: "REELS", upload_type: "resumable", caption: input.text.slice(0, 2200), share_to_feed: "true", access_token: input.token }).toString(),
    signal: AbortSignal.timeout(60_000),
  }), "Instagram");
  const id = String(container.id ?? "");
  const uri = String(container.uri ?? `https://rupload.facebook.com/ig-api-upload/${GRAPH_VERSION}/${id}`);
  if (!id) throw new SocialApiError("Instagram no creó la publicación.");
  await readJson(await fetch(uri, { method: "POST", headers: { Authorization: `OAuth ${input.token}`, offset: "0", file_size: String(bytes.length) }, body: bytes, signal: AbortSignal.timeout(30 * 60_000) }), "Instagram");
  return { state: "processing", externalId: id };
}

/** Publishes the Reel once Instagram finished processing it; null while it is still processing. */
export async function finishInstagram(token: string, igUserId: string, containerId: string): Promise<PublishStep | null> {
  const status = await readJson(await fetch(`${graph(containerId)}?${new URLSearchParams({ fields: "status_code,status", access_token: token })}`, { signal: AbortSignal.timeout(30_000) }), "Instagram");
  const code = String(status.status_code ?? "");
  if (code === "ERROR" || code === "EXPIRED") throw new SocialApiError(`Instagram no pudo procesar el video (${String(status.status ?? code)}).`);
  if (code !== "FINISHED") return null;
  const published = await readJson(await fetch(graph(`${igUserId}/media_publish`), {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ creation_id: containerId, access_token: token }).toString(), signal: AbortSignal.timeout(60_000),
  }), "Instagram");
  const mediaId = String(published.id ?? "");
  const media = await readJson(await fetch(`${graph(mediaId)}?${new URLSearchParams({ fields: "permalink", access_token: token })}`, { signal: AbortSignal.timeout(30_000) }), "Instagram").catch(() => ({} as Record<string, unknown>));
  return { state: "published", externalId: mediaId, url: (media.permalink as string | undefined) ?? null };
}

// ---- TikTok ----

const TIKTOK = "https://open.tiktokapis.com/v2";

function tiktokData(body: Record<string, unknown>, label = "TikTok") {
  const error = body.error as { code?: string; message?: string } | undefined;
  if (error && error.code && error.code !== "ok") throw new SocialApiError(`${label}: ${error.message || error.code}`, 0, error.code === "rate_limit_exceeded");
  return (body.data ?? {}) as Record<string, unknown>;
}

/** TikTok's chunk rules: one piece up to 64 MB; bigger files in 32 MB pieces, the last one taking the rest. */
export function tiktokChunks(size: number) {
  const max = 64 * 1024 * 1024;
  if (size <= max) return { chunkSize: size, count: 1 };
  const chunkSize = 32 * 1024 * 1024;
  return { chunkSize, count: Math.floor(size / chunkSize) };
}

export async function startTikTok(input: PublishInput): Promise<PublishStep> {
  const bytes = await readFile(input.filePath);
  const { chunkSize, count } = tiktokChunks(bytes.length);
  const sourceInfo = { source: "FILE_UPLOAD", video_size: bytes.length, chunk_size: chunkSize, total_chunk_count: count };
  let note: string | undefined;
  let init: Record<string, unknown>;
  if (input.mode === "draft") {
    init = tiktokData(await readJson(await fetch(`${TIKTOK}/post/publish/inbox/video/init/`, json(input.token, { source_info: sourceInfo })), "TikTok"));
  } else {
    // The privacy options this account allows: until TikTok approves the app, only "only me".
    const creator = tiktokData(await readJson(await fetch(`${TIKTOK}/post/publish/creator_info/query/`, json(input.token, {})), "TikTok"));
    const options = (creator.privacy_level_options as string[] | undefined) ?? ["SELF_ONLY"];
    const wanted = input.mode === "public" ? "PUBLIC_TO_EVERYONE" : "SELF_ONLY";
    const privacy = options.includes(wanted) ? wanted : "SELF_ONLY";
    if (wanted !== privacy) note = "Subido como privado: TikTok aún no aprueba la app para publicar en público.";
    init = tiktokData(await readJson(await fetch(`${TIKTOK}/post/publish/video/init/`, json(input.token, {
      post_info: { title: input.text.slice(0, 2200), privacy_level: privacy, disable_duet: false, disable_comment: false, disable_stitch: false, video_cover_timestamp_ms: 1000 },
      source_info: sourceInfo,
    })), "TikTok"));
  }
  const publishId = String(init.publish_id ?? "");
  const uploadUrl = String(init.upload_url ?? "");
  if (!publishId || !uploadUrl) throw new SocialApiError("TikTok no dio la dirección para subir el video.");
  for (let index = 0; index < count; index += 1) {
    const from = index * chunkSize;
    const to = index === count - 1 ? bytes.length : from + chunkSize;
    const piece = bytes.subarray(from, to);
    const response = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": "video/mp4", "Content-Length": String(piece.length), "Content-Range": `bytes ${from}-${to - 1}/${bytes.length}` }, body: piece, signal: AbortSignal.timeout(30 * 60_000) });
    if (!response.ok && response.status !== 206) throw new SocialApiError(`TikTok rechazó una parte del video (${response.status}).`, response.status, response.status >= 500);
  }
  return { state: "processing", externalId: publishId, ...(note ? { note } : {}) };
}

/** Where a TikTok upload stands; null while TikTok is still processing it. */
export async function checkTikTok(token: string, publishId: string): Promise<PublishStep | null> {
  const data = tiktokData(await readJson(await fetch(`${TIKTOK}/post/publish/status/fetch/`, json(token, { publish_id: publishId })), "TikTok"));
  const status = String(data.status ?? "");
  if (status === "FAILED") throw new SocialApiError(`TikTok no pudo publicar el video (${String(data.fail_reason ?? "sin motivo")}).`);
  if (status === "SEND_TO_USER_INBOX") return { state: "draft_sent", externalId: publishId };
  if (status === "PUBLISH_COMPLETE") {
    const postId = (data.publicaly_available_post_id as Array<string | number> | undefined)?.[0];
    return { state: "published", externalId: postId != null ? String(postId) : publishId };
  }
  return null;
}

// ---- Results ----

export async function fetchStats(platform: "youtube" | "instagram" | "tiktok", token: string, externalId: string): Promise<PostStats> {
  const number = (value: unknown) => (value == null || Number.isNaN(Number(value)) ? undefined : Number(value));
  if (platform === "youtube") {
    const body = await readJson(await fetch(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${encodeURIComponent(externalId)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) }), "YouTube");
    const stats = (body.items as Array<{ statistics?: Record<string, string> }> | undefined)?.[0]?.statistics ?? {};
    return { views: number(stats.viewCount), likes: number(stats.likeCount), comments: number(stats.commentCount) };
  }
  if (platform === "instagram") {
    const media = await readJson(await fetch(`${graph(externalId)}?${new URLSearchParams({ fields: "like_count,comments_count", access_token: token })}`, { signal: AbortSignal.timeout(30_000) }), "Instagram");
    const insights = await readJson(await fetch(`${graph(`${externalId}/insights`)}?${new URLSearchParams({ metric: "views", access_token: token })}`, { signal: AbortSignal.timeout(30_000) }), "Instagram").catch(() => null);
    const metric = (insights?.data as Array<{ values?: Array<{ value?: number }>; total_value?: { value?: number } }> | undefined)?.[0];
    return { views: number(metric?.total_value?.value ?? metric?.values?.[0]?.value), likes: number(media.like_count), comments: number(media.comments_count) };
  }
  const body = await readJson(await fetch(`${TIKTOK}/video/query/?fields=id,view_count,like_count,comment_count`, json(token, { filters: { video_ids: [externalId] } })), "TikTok");
  const video = (tiktokData(body).videos as Array<Record<string, unknown>> | undefined)?.[0] ?? {};
  return { views: number(video.view_count), likes: number(video.like_count), comments: number(video.comment_count) };
}
