import "server-only";

// What the publish panel needs about one clip: its channel (tone, fixed hashtags), the accounts that channel has
// connected, the networks set up in Administración, and the posts made of this clip.

import { and, desc, eq } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { channels, clips, projects, socialPosts } from "@/lib/db/schema";
import { listAccounts } from "./accounts";
import { SOCIAL_PLATFORMS } from "./platforms";
import { getSocialApp } from "./settings";

export async function loadClipForSocial(ownerId: string, clipId: string) {
  const db = getDatabase();
  const [row] = await db.select({ clip: clips, channelId: projects.channelId }).from(clips).innerJoin(projects, eq(projects.id, clips.projectId))
    .where(and(eq(clips.id, clipId), eq(clips.ownerId, ownerId))).limit(1);
  if (!row) return null;
  const [channel] = row.channelId ? await db.select({ id: channels.id, name: channels.name, defaults: channels.defaults }).from(channels).where(eq(channels.id, row.channelId)).limit(1) : [];
  return { clip: row.clip, channel: channel ? { id: channel.id, name: channel.name, tone: channel.defaults?.tone ?? null, hashtags: channel.defaults?.hashtags ?? [] } : null };
}

export async function socialPanelData(ownerId: string, clipId: string) {
  const loaded = await loadClipForSocial(ownerId, clipId);
  if (!loaded) return null;
  const db = getDatabase();
  const [accounts, posts, apps] = await Promise.all([
    listAccounts(ownerId, loaded.channel?.id ?? null),
    db.select({ id: socialPosts.id, platform: socialPosts.platform, mode: socialPosts.mode, state: socialPosts.state, scheduledAt: socialPosts.scheduledAt, url: socialPosts.url, errorMessage: socialPosts.errorMessage, stats: socialPosts.stats, accountId: socialPosts.accountId })
      .from(socialPosts).where(and(eq(socialPosts.clipId, clipId), eq(socialPosts.ownerId, ownerId))).orderBy(desc(socialPosts.scheduledAt)),
    Promise.all(SOCIAL_PLATFORMS.map(async (platform) => [platform, Boolean(await getSocialApp(platform))] as const)),
  ]);
  return {
    copy: loaded.clip.socialCopy ?? null,
    channel: loaded.channel,
    accounts: accounts.map(({ id, platform, name, avatarUrl }) => ({ id, platform, name, avatarUrl })),
    posts,
    apps: Object.fromEntries(apps) as Record<(typeof SOCIAL_PLATFORMS)[number], boolean>,
    renderReady: loaded.clip.renderState === "completed" && Boolean(loaded.clip.renderObjectKey),
    clip: { id: loaded.clip.id, title: loaded.clip.title, hook: loaded.clip.hook, hashtags: loaded.clip.hashtags },
  };
}
