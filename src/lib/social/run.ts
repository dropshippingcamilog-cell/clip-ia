// Runs posts (in the worker): publishes at the scheduled time, follows a post the network is still processing,
// and reads the results back, which also teach the clip search what works on each channel.

import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { clips, socialPosts, type ClipPerformance } from "@/lib/db/schema";
import { getLocalObjectPath } from "@/lib/storage";
import { accessTokenFor } from "./accounts";
import { SocialApiError } from "./oauth";
import { checkTikTok, fetchStats, finishInstagram, publishYouTube, startInstagram, startTikTok, type PublishStep } from "./publishers";
import { getSocialApp } from "./settings";
import type { PostMode, SocialPlatform } from "./platforms";

export type RunResult = { again: boolean };

/** Publishes a scheduled post, or checks on one the network is processing. `again`: check it again in a while. */
export async function runPost(postId: string): Promise<RunResult> {
  const db = getDatabase();
  const [post] = await db.select().from(socialPosts).where(eq(socialPosts.id, postId)).limit(1);
  if (!post || !["scheduled", "publishing", "processing"].includes(post.state)) return { again: false };
  if (!post.accountId) {
    await db.update(socialPosts).set({ state: "failed", errorMessage: "La cuenta de la red social se desconectó.", updatedAt: new Date() }).where(eq(socialPosts.id, post.id));
    return { again: false };
  }
  const platform = post.platform as SocialPlatform;
  const { token, account } = await accessTokenFor(post.accountId, await getSocialApp(platform));
  let step: PublishStep | null;
  if (post.state === "processing" && post.externalId) {
    step = platform === "instagram" ? await finishInstagram(token, account.externalId, post.externalId) : platform === "tiktok" ? await checkTikTok(token, post.externalId) : null;
    if (!step) return { again: true };
  } else {
    const [clip] = await db.select({ key: clips.renderObjectKey, state: clips.renderState }).from(clips).where(eq(clips.id, post.clipId)).limit(1);
    if (!clip?.key || clip.state !== "completed") throw new SocialApiError("El clip no está renderizado; renderízalo antes de publicar.");
    await db.update(socialPosts).set({ state: "publishing", errorMessage: null, updatedAt: new Date() }).where(eq(socialPosts.id, post.id));
    const tags = [...(post.caption.match(/#[\p{L}\p{N}_]+/gu) ?? [])].map((tag) => tag.slice(1));
    const input = { token, accountExternalId: account.externalId, filePath: getLocalObjectPath(clip.key), title: post.title ?? undefined, text: post.caption, tags, mode: post.mode as PostMode, publishAt: post.scheduledAt };
    step = platform === "youtube" ? await publishYouTube(input) : platform === "instagram" ? await startInstagram(input) : await startTikTok(input);
  }
  await db.update(socialPosts).set({
    state: step.state,
    externalId: step.externalId,
    url: step.url ?? post.url,
    errorMessage: step.note ?? null,
    ...(step.state === "published" || step.state === "draft_sent" ? { publishedAt: new Date() } : {}),
    updatedAt: new Date(),
  }).where(eq(socialPosts.id, post.id));
  return { again: step.state === "processing" };
}

/** Marks a post as failed with a message the creator can act on. */
export async function failPost(postId: string, message: string) {
  await getDatabase().update(socialPosts).set({ state: "failed", errorMessage: message.slice(0, 400), updatedAt: new Date() }).where(eq(socialPosts.id, postId));
}

/** Reads views, likes and comments of published posts, then updates what the clip search learns from. */
export async function refreshStats(ownerId: string, postIds?: string[]) {
  const db = getDatabase();
  const conditions = [eq(socialPosts.ownerId, ownerId), eq(socialPosts.state, "published"), isNotNull(socialPosts.externalId), isNotNull(socialPosts.accountId)];
  if (postIds?.length) conditions.push(inArray(socialPosts.id, postIds));
  const posts = await db.select().from(socialPosts).where(and(...conditions));
  let updated = 0;
  const failures: string[] = [];
  for (const post of posts) {
    try {
      const platform = post.platform as SocialPlatform;
      const { token } = await accessTokenFor(post.accountId!, await getSocialApp(platform));
      const stats = await fetchStats(platform, token, post.externalId!);
      await db.update(socialPosts).set({ stats: { ...stats, checkedAt: new Date().toISOString() }, updatedAt: new Date() }).where(eq(socialPosts.id, post.id));
      updated += 1;
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  const channels = [...new Set(posts.map((post) => post.channelId))];
  for (const channelId of channels) await learnFromResults(ownerId, channelId);
  return { updated, failures };
}

/**
 * Rates the channel's published clips by their views against the channel's usual (median) views: twice as many is
 * "great", half or less is "poor". Ratings the creator set by hand are kept. Needs at least four clips with views.
 */
export function rateByViews(viewsByClip: Map<string, number>) {
  const values = [...viewsByClip.values()].filter((value) => value > 0).sort((a, b) => a - b);
  const ratings = new Map<string, ClipPerformance["rating"]>();
  if (values.length < 4) return ratings;
  const median = values[Math.floor(values.length / 2)];
  for (const [clipId, views] of viewsByClip) ratings.set(clipId, views >= median * 2 ? "great" : views <= median * 0.5 ? "poor" : "ok");
  return ratings;
}

async function learnFromResults(ownerId: string, channelId: string | null) {
  const db = getDatabase();
  const posts = await db.select({ clipId: socialPosts.clipId, stats: socialPosts.stats })
    .from(socialPosts).where(and(eq(socialPosts.ownerId, ownerId), eq(socialPosts.state, "published"), channelId ? eq(socialPosts.channelId, channelId) : isNotNull(socialPosts.id)));
  const viewsByClip = new Map<string, number>();
  for (const post of posts) if (post.stats?.views != null) viewsByClip.set(post.clipId, (viewsByClip.get(post.clipId) ?? 0) + post.stats.views);
  const ratings = rateByViews(viewsByClip);
  if (!ratings.size) return;
  const rows = await db.select({ id: clips.id, performance: clips.performance }).from(clips).where(and(eq(clips.ownerId, ownerId), inArray(clips.id, [...ratings.keys()])));
  for (const row of rows) {
    if (row.performance && !row.performance.auto) continue;
    await db.update(clips).set({ performance: { rating: ratings.get(row.id)!, views: viewsByClip.get(row.id), notedAt: new Date().toISOString(), auto: true } }).where(eq(clips.id, row.id));
  }
}
