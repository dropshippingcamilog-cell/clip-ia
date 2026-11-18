import { and, eq } from "drizzle-orm";
import { isCancelled, throwIfCancelled } from "@/lib/cancellation";
import { getDatabase } from "@/lib/db";
import { channels, clips, projects, videoJobs, type ClipRenderOptions } from "@/lib/db/schema";
import { getJobQueue, RENDER_QUEUE } from "@/lib/queue";
import { grabMemeFrames, writeMemeText, type MemeResult } from "@/lib/ai/meme-text";
import type { ClipModelConfig } from "@/lib/ai/clips";
import { DEFAULT_HUMOR_LEVEL, type HumorLevel } from "@/lib/clips/humor";
import { defaultImprovements } from "@/lib/clips/render-defaults";
import { DEFAULT_RENDER_OPTIONS } from "../shared";

// Modo Humor en el worker de búsqueda: un video corto de meme se usa completo (no tiene sentido buscarle "momentos"), y a
// cada clip se le pide a la IA el texto del meme. El resto del camino (cola de render, canales) es el de los demás modos.

/** Un video de hasta este largo es un meme entero: el clip es el video completo. */
export const HUMOR_WHOLE_VIDEO_MAX_SECONDS = 75;

export function humorWholeVideo(durationSeconds: number | null | undefined): boolean {
  return typeof durationSeconds === "number" && Number.isFinite(durationSeconds) && durationSeconds >= 1 && durationSeconds <= HUMOR_WHOLE_VIDEO_MAX_SECONDS;
}

/**
 * How a Humor clip starts out: the follow camera held calm, and none of the extras made for people who speak (zoom on every
 * sentence, flash-forward, cut pauses, highlighted words, colour and noise changes). Each can still be turned on in Editar.
 */
export function humorDefaults(): Partial<ClipRenderOptions> {
  return {
    contentMode: "humor",
    smoothCamera: true,
    autoZoom: false,
    tightenPauses: false,
    coldOpen: false,
    plainHook: false,
    captionKeywords: false,
    softColorCorrection: false,
    audioNoiseReduction: false,
  };
}

/** The meme text a clip starts with (the AI's pick) and the other proposals to choose from in the editor. */
export function humorRenderOptions(meme: MemeResult | null | undefined): Partial<ClipRenderOptions> {
  if (!meme?.options.length) return {};
  const pick = meme.options[meme.best] ?? meme.options[0];
  return { memeText: { setup: pick.setup, punch: pick.punch, punchAt: pick.punchAt }, memeOptions: meme.options };
}

export type HumorDraft = { startSeconds: number; endSeconds: number; title: string; hook: string; excerpt: string };

/**
 * Asks the AI for the meme text of each clip, looking at frames of the clip. A clip whose text could not be written is null
 * (the creator writes it in Editar); a stop requested by the user is never swallowed.
 */
export async function memesForClips(input: {
  sourcePath: string | null;
  drafts: HumorDraft[];
  language: string | null;
  level: HumorLevel;
  sourceTitle?: string;
  ask: <T>(operation: (config: ClipModelConfig) => Promise<T>) => Promise<T>;
}): Promise<Array<MemeResult | null>> {
  const results: Array<MemeResult | null> = [];
  const taken: string[] = [];
  for (const [index, draft] of input.drafts.entries()) {
    throwIfCancelled();
    try {
      const seen = input.sourcePath ? await grabMemeFrames(input.sourcePath, draft.startSeconds, draft.endSeconds) : { times: [], frames: [] };
      const meme = await input.ask((config) => writeMemeText(config, {
        language: input.language,
        seconds: draft.endSeconds - draft.startSeconds,
        level: input.level,
        title: draft.title,
        hook: draft.hook,
        excerpt: draft.excerpt,
        sourceTitle: input.sourceTitle,
        frameTimes: seen.times,
        taken,
        style: index,
      }, seen.frames));
      if (meme) taken.push(meme.options[meme.best].setup);
      results.push(meme);
    } catch (error) {
      if (isCancelled()) throw error;
      console.warn("Meme text could not be written for a Humor clip", { error: error instanceof Error ? error.message : String(error) });
      results.push(null);
    }
  }
  return results;
}

/** Whether a clip of this exact range already exists for the video (a second search on a short meme would repeat it). */
export async function wholeVideoClipExists(assetId: string, ownerId: string, durationSeconds: number): Promise<boolean> {
  const rows = await getDatabase().select({ startSeconds: clips.startSeconds, endSeconds: clips.endSeconds }).from(clips).where(and(eq(clips.assetId, assetId), eq(clips.ownerId, ownerId)));
  return rows.some((row) => Math.abs(row.startSeconds) < 1 && Math.abs(row.endSeconds - durationSeconds) < 1);
}

/** Saves the Humor clips of a search and queues their render, exactly as the other modes do. Returns how many were saved. */
export async function insertHumorClips(input: {
  job: typeof videoJobs.$inferSelect;
  transcriptJobId: string;
  provider: string;
  model: string;
  drafts: Array<HumorDraft & { reason: string; hashtags: string[] }>;
  memes: Array<MemeResult | null>;
}): Promise<number> {
  const { job } = input;
  const db = getDatabase();
  // The caption style the project's channel starts with (Canales), if it set one.
  const [channelRow] = await db.select({ defaults: channels.defaults }).from(projects).innerJoin(channels, eq(channels.id, projects.channelId)).where(eq(projects.id, job.projectId)).limit(1);
  const channelCaptions = channelRow?.defaults?.captionStyle;
  const inserted = await db.insert(clips).values(input.drafts.map((draft, index) => ({
    rank: index + 1,
    startSeconds: draft.startSeconds,
    endSeconds: draft.endSeconds,
    title: draft.title,
    hook: draft.hook,
    reason: draft.reason,
    score: 80,
    hashtags: draft.hashtags,
    excerpt: draft.excerpt,
    projectId: job.projectId,
    assetId: job.assetId,
    ownerId: job.ownerId,
    generationJobId: job.id,
    transcriptJobId: input.transcriptJobId,
    provider: input.provider,
    model: input.model,
    renderOptions: {
      ...DEFAULT_RENDER_OPTIONS,
      ...(channelCaptions ? { captionStyle: channelCaptions } : {}),
      ...(channelRow?.defaults?.captionCustomization ? { captionCustomization: channelRow.defaults.captionCustomization } : {}),
      ...(channelRow?.defaults?.renderPreset ? { renderPreset: channelRow.defaults.renderPreset } : {}),
      layout: "follow" as const,
      ...defaultImprovements("follow"),
      ...humorDefaults(),
      ...humorRenderOptions(input.memes[index]),
    },
    ...(process.env.CLIPS_AUTO_RENDER !== "false" ? { renderState: "queued" } : {}),
  }))).onConflictDoNothing().returning({ id: clips.id });
  if (process.env.CLIPS_AUTO_RENDER !== "false") {
    const queue = await getJobQueue();
    for (const clip of inserted) await queue.send(RENDER_QUEUE, { clipId: clip.id, ownerId: job.ownerId }, { singletonKey: clip.id });
  }
  return inserted.length;
}

export const humorLevelOf = (level: HumorLevel | undefined): HumorLevel => level ?? DEFAULT_HUMOR_LEVEL;
