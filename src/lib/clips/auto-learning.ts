// What "Automático" learns from the owner, per channel: each time they change the framing it chose (another mode by
// hand, or «Probar otro encuadre»), "from>to" counts once. With a clear habit, later clips of that channel start with
// the framing the owner prefers (lib/video/tracking/auto-framing learnedChoice). Kept in system_settings, one row
// per channel, so nothing in the channel form can overwrite it.

import { eq, sql } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { projects, systemSettings } from "@/lib/db/schema";
import { learningKey, type AutoFramingLayout, type AutoLearning } from "@/lib/clips/auto-framing-choices";

const settingKey = (channelId: string | null) => `auto-layout.learning:${channelId ?? "none"}`;

/** The channel a project belongs to (null: no channel). */
export async function channelOfProject(projectId: string) {
  const [row] = await getDatabase().select({ channelId: projects.channelId }).from(projects).where(eq(projects.id, projectId)).limit(1);
  return row?.channelId ?? null;
}

export async function readAutoLearning(channelId: string | null): Promise<AutoLearning> {
  const [row] = await getDatabase().select({ value: systemSettings.value }).from(systemSettings).where(eq(systemSettings.key, settingKey(channelId))).limit(1);
  return (row?.value ?? {}) as AutoLearning;
}

/** Counts one change of "Automático"'s framing in this channel (atomic, safe with two clicks at once). */
export async function recordAutoCorrection(channelId: string | null, from: AutoFramingLayout, to: AutoFramingLayout) {
  if (from === to) return;
  const key = learningKey(from, to);
  await getDatabase().insert(systemSettings).values({ key: settingKey(channelId), value: { [key]: 1 } })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: {
        value: sql`jsonb_set(${systemSettings.value}, ARRAY[${key}]::text[], to_jsonb(coalesce((${systemSettings.value} ->> ${key})::int, 0) + 1))`,
        updatedAt: new Date(),
      },
    });
}
