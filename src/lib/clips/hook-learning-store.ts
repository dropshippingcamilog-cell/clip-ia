import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { clips, projects } from "@/lib/db/schema";
import { hookEffect, type HookEffect } from "@/lib/clips/hook-learning";

/** The hook's effect on the ratings of one channel of the owner (null: projects without a channel). */
export async function readHookEffect(ownerId: string, channelId: string | null): Promise<HookEffect> {
  const rows = await getDatabase().select({ performance: clips.performance, renderOptions: clips.renderOptions })
    .from(clips).innerJoin(projects, eq(projects.id, clips.projectId))
    .where(and(eq(clips.ownerId, ownerId), isNotNull(clips.performance), channelId ? eq(projects.channelId, channelId) : isNull(projects.channelId)))
    .limit(400);
  return hookEffect(rows.flatMap((row) => row.performance && row.renderOptions
    ? [{ rating: row.performance.rating, withHook: row.renderOptions.coldOpen === true }]
    : []));
}
