import "server-only";

// The viral edit as one step of a clip render: gathers what the director needs (spoken lines in clip time, the
// configured AI providers, how the creator's earlier templates did) and applies the edit to the rendered file.
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { clips, type ClipRenderOptions } from "@/lib/db/schema";
import { resolveAiChain } from "@/lib/ai/settings";
import { applyViralEdit, type ViralEditResult } from "./apply";
import { groupWords, linesFromAss } from "./lines";
import { VIRAL_TEMPLATES, type ViralEditOptions, type ViralTemplate } from "./plan";

export type ViralEditForClip = ViralEditResult & { options: ViralEditOptions };

export async function viralEditForClip(input: {
  clip: { id: string; ownerId: string; title: string; hook: string };
  options: ClipRenderOptions & { viralEdit: ViralEditOptions };
  workDirectory: string;
  inputPath: string;
  /** The burned captions (ASS), whose lines carry the times of the rendered clip. */
  subtitles: string | null;
  /** Spoken words in clip time, when there are no captions. */
  words: Array<{ start: number; end: number; text: string }>;
  language: string | null;
}): Promise<ViralEditForClip> {
  const db = getDatabase();
  const rows = await db.select({ template: sql<string | null>`${clips.renderOptions}->'viralEdit'->'plan'->>'template'`, rating: sql<string | null>`${clips.performance}->>'rating'` })
    .from(clips)
    .where(and(eq(clips.ownerId, input.clip.ownerId), isNotNull(clips.performance), sql`${clips.renderOptions}->'viralEdit'->'plan' is not null`))
    .limit(300)
    .catch(() => []);
  const results: Array<{ template: ViralTemplate; rating: string }> = [];
  for (const row of rows) {
    if (row.rating && VIRAL_TEMPLATES.includes(row.template as ViralTemplate)) results.push({ template: row.template as ViralTemplate, rating: row.rating });
  }
  const ai = await resolveAiChain("clips").catch(() => []);
  const fromCaptions = linesFromAss(input.subtitles);
  const lines = fromCaptions.length ? fromCaptions : groupWords(input.words);
  const options = input.options;
  const result = await applyViralEdit({
    workDirectory: input.workDirectory,
    inputPath: input.inputPath,
    options: options.viralEdit,
    clip: { title: input.clip.title, hook: input.clip.hook, language: input.language },
    lines,
    action: options.layout === "motion" || options.kickStreamerProfile === "gtavi" || options.contentMode === "king_league_italy" || options.contentMode === "movie_highlights",
    music: options.contentMode === "music",
    ai,
    results,
    cacheKey: input.clip.id,
    captionsAss: input.subtitles,
  });
  const tried = [...new Set([...(options.viralEdit.tried ?? []), result.plan.template])].slice(-VIRAL_TEMPLATES.length) as ViralTemplate[];
  return { ...result, options: { ...options.viralEdit, plan: result.plan, tried } };
}

