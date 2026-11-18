import "server-only";

import { and, asc, count, eq, gt, inArray, isNull, type SQL } from "drizzle-orm";
import { cookies } from "next/headers";
import { getDatabase } from "@/lib/db";
import { channels, clips, projects, videoJobs } from "@/lib/db/schema";
import { CHANNEL_COOKIE, NO_CHANNEL, type ChannelDefaults } from "@/lib/channels";

export type ChannelSummary = {
  id: string;
  name: string;
  color: string;
  /** Logo address with a version, so a new logo shows at once; null when the channel has no logo. */
  logoUrl: string | null;
  sourceUrl: string | null;
  defaults: ChannelDefaults;
  projects: number;
  /** Clips rendered in the last 24 hours (the number on the circle). */
  readyClips: number;
  /** Something of this channel is being analysed or rendered right now. */
  working: boolean;
};

export type UnassignedSummary = { projects: number; readyClips: number; working: boolean };

/** null = no channel chosen yet; "none" = the projects without a channel. */
export type ActiveChannel = { kind: "channel"; channel: ChannelSummary } | { kind: "none" } | null;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isChannelId = (value: string) => UUID.test(value);

/** The channels of this owner, oldest first, with what the circles show; plus the projects without a channel. */
export async function listChannels(ownerId: string): Promise<{ channels: ChannelSummary[]; unassigned: UnassignedSummary }> {
  const db = getDatabase();
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [rows, projectCounts, readyCounts, renders, jobs] = await Promise.all([
    db.select().from(channels).where(eq(channels.ownerId, ownerId)).orderBy(asc(channels.createdAt)),
    db.select({ channelId: projects.channelId, value: count() }).from(projects).where(eq(projects.ownerId, ownerId)).groupBy(projects.channelId),
    db.select({ channelId: projects.channelId, value: count() }).from(clips).innerJoin(projects, eq(projects.id, clips.projectId))
      .where(and(eq(clips.ownerId, ownerId), eq(clips.renderState, "completed"), gt(clips.updatedAt, dayAgo))).groupBy(projects.channelId),
    db.selectDistinct({ channelId: projects.channelId }).from(clips).innerJoin(projects, eq(projects.id, clips.projectId))
      .where(and(eq(clips.ownerId, ownerId), inArray(clips.renderState, ["queued", "running"]))),
    db.selectDistinct({ channelId: projects.channelId }).from(videoJobs).innerJoin(projects, eq(projects.id, videoJobs.projectId))
      .where(and(eq(videoJobs.ownerId, ownerId), inArray(videoJobs.state, ["queued", "running", "retrying"]))),
  ]);
  const key = (id: string | null) => id ?? NO_CHANNEL;
  const projectsBy = new Map(projectCounts.map((row) => [key(row.channelId), row.value]));
  const readyBy = new Map(readyCounts.map((row) => [key(row.channelId), row.value]));
  const busy = new Set([...renders, ...jobs].map((row) => key(row.channelId)));
  return {
    channels: rows.map((row) => ({
      id: row.id,
      name: row.name,
      color: row.color,
      logoUrl: row.logoObjectKey ? `/api/channels/${row.id}/logo?v=${row.updatedAt.getTime()}` : null,
      sourceUrl: row.sourceUrl,
      defaults: row.defaults ?? {},
      projects: projectsBy.get(row.id) ?? 0,
      readyClips: readyBy.get(row.id) ?? 0,
      working: busy.has(row.id),
    })),
    unassigned: { projects: projectsBy.get(NO_CHANNEL) ?? 0, readyClips: readyBy.get(NO_CHANNEL) ?? 0, working: busy.has(NO_CHANNEL) },
  };
}

/** The channel chosen in this browser, if it still exists and belongs to this owner. */
export async function readActiveChannel(ownerId: string, list?: ChannelSummary[]): Promise<ActiveChannel> {
  const value = (await cookies()).get(CHANNEL_COOKIE)?.value ?? "";
  if (value === NO_CHANNEL) return { kind: "none" };
  if (!isChannelId(value)) return null;
  const all = list ?? (await listChannels(ownerId)).channels;
  const channel = all.find((item) => item.id === value);
  return channel ? { kind: "channel", channel } : null;
}

/** Condition on projects for the chosen channel; no condition when none is chosen. */
export function projectsOfChannel(active: ActiveChannel): SQL | undefined {
  if (!active) return undefined;
  return active.kind === "channel" ? eq(projects.channelId, active.channel.id) : isNull(projects.channelId);
}

/** Channel a project created now belongs to: the one chosen in this browser, checked against the owner. */
export async function channelForNewProject(ownerId: string): Promise<string | null> {
  const value = (await cookies()).get(CHANNEL_COOKIE)?.value ?? "";
  if (!isChannelId(value)) return null;
  const [row] = await getDatabase().select({ id: channels.id }).from(channels).where(and(eq(channels.id, value), eq(channels.ownerId, ownerId))).limit(1);
  return row?.id ?? null;
}

