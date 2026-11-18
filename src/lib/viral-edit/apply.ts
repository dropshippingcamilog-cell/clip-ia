import "server-only";

// Applies the viral edit to a rendered clip: measure the clip, let the director choose the template and write the
// texts (rules when no AI answers), plan the effects and render them with FFmpeg into a new file.
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { availableParallelism } from "node:os";
import { directViralEdit } from "@/lib/ai/viral-director";
import type { ClipModelConfig } from "@/lib/ai/clips";
import { ffmpegBinary, probeStreams, run } from "@/lib/video/ffmpeg";
import { withoutRepeatedKeywords } from "./lines";
import { clampPlan, type SfxKind, type ViralEditOptions, type ViralPlan, type ViralTemplate } from "./plan";
import { keyMoment, pickTemplate, planEdit, templateScores, type DirectorChoice } from "./planner";
import { buildEffectsArgs } from "./render-args";
import { soundEffectFiles } from "./sfx";
import { facesAt, measureEditSignals } from "./signals";

export type ViralEditContext = {
  workDirectory: string;
  inputPath: string;
  options: ViralEditOptions;
  clip: { title: string; hook: string; language: string | null };
  /** Spoken lines in clip time (seconds of the rendered clip). */
  lines: Array<{ start: number; end: number; text: string }>;
  action: boolean;
  music: boolean;
  /** The configured AI providers, primary first; empty = rules only. */
  ai: ClipModelConfig[];
  /** The creator's published clips made with a template, and how they did. */
  results: Array<{ template: string; rating: string }>;
  cacheKey: string;
  /** The clip's captions (ASS) to burn after the effects, when the render left them out. */
  captionsAss?: string | null;
};

export type ViralEditResult = { outputPath: string; plan: ViralPlan; duration: number; directedBy: "ai" | "rules" | "user"; timings: Record<string, number> };

function fallbackChoice(template: ViralTemplate, context: ViralEditContext): DirectorChoice {
  const hook = context.clip.hook.trim() || context.clip.title.trim();
  return { template, hook: hook ? hook.slice(0, 45).replace(/\s+\S*$/, hook.length > 45 ? "…" : "") || hook.slice(0, 45) : null, punch: null, keywords: [], reaction: null, keyAt: null };
}

export async function applyViralEdit(input: ViralEditContext): Promise<ViralEditResult> {
  // FFmpeg runs inside the work directory (for the text file), so the clip path must not be relative.
  const context = { ...input, inputPath: resolve(input.inputPath) };
  const timings: Record<string, number> = {};
  let mark = Date.now();
  const lap = (name: string) => { timings[name] = (Date.now() - mark) / 1000; mark = Date.now(); };
  const media = await probeStreams(context.inputPath);
  const duration = media.durationSeconds;
  const width = media.width ?? 1080;
  const height = media.height ?? 1920;
  const fps = Math.round(media.frameRate ?? 30) || 30;
  let plan: ViralPlan;
  let directedBy: ViralEditResult["directedBy"];
  let faces: Array<{ t: number; cx: number; cy: number }> = [];

  if (context.options.custom && context.options.plan) {
    plan = clampPlan(context.options.plan, duration);
    directedBy = "user";
  } else {
    const signals = await measureEditSignals(context.inputPath, duration, context.cacheKey);
    lap("signals");
    const fixed = context.options.template === "auto" ? null : context.options.template;
    const avoid = (context.options.tried ?? []).filter((template) => template !== fixed);
    const tone = context.options.tone ?? "funny";
    const scores = templateScores(context.results);
    const resultsByTemplate = Object.keys(scores).map((template) => {
      const rows = context.results.filter((row) => row.template === template);
      return { template: template as ViralTemplate, great: rows.filter((row) => row.rating === "great").length, ok: rows.filter((row) => row.rating === "ok").length, poor: rows.filter((row) => row.rating === "poor").length };
    });
    let choice: DirectorChoice | null = null;
    for (const config of context.ai) {
      choice = await directViralEdit(config, { title: context.clip.title, hook: context.clip.hook, language: context.clip.language, tone, intensity: context.options.intensity, template: fixed, avoid, lines: context.lines, signals, results: resultsByTemplate })
        .catch((error: unknown) => {
          console.warn("Viral edit director unavailable; trying the next provider or the rules", { error: error instanceof Error ? error.message : String(error) });
          return null;
        });
      if (choice) break;
    }
    lap("director");
    directedBy = choice ? "ai" : "rules";
    if (!choice) {
      const wordsPerSecond = context.lines.reduce((sum, line) => sum + line.text.split(/\s+/).filter(Boolean).length, 0) / Math.max(1, duration);
      const picked = fixed ?? pickTemplate(signals, { wordsPerSecond, action: context.action, music: context.music }, Object.fromEntries(Object.entries(scores).map(([key, value]) => [key, avoid.includes(key as ViralTemplate) ? -10 : value])));
      choice = fallbackChoice(picked, context);
    }
    // Where the face is at the moments the zooms will land on.
    const focus = [choice.keyAt, choice.punch?.at ?? null, signals.drop, keyMoment(signals)].filter((value): value is number => typeof value === "number");
    signals.faces = await facesAt(context.inputPath, [...new Set(focus.map((value) => Number(value.toFixed(1))))]).catch(() => []);
    faces = signals.faces;
    lap("faces");
    choice = { ...choice, keywords: withoutRepeatedKeywords(choice.keywords, context.lines) };
    plan = planEdit({ template: choice.template, intensity: context.options.intensity, tone, signals, choice });
  }

  // Where the head usually is, so the texts stay off the face (a few samples when the plan came from the user).
  if (!faces.length) faces = await facesAt(context.inputPath, [duration * 0.2, duration * 0.5, duration * 0.8].map((value) => Number(value.toFixed(1)))).catch(() => []);
  const headY = faces.length ? [...faces.map((face) => face.cy)].sort((a, b) => a - b)[Math.floor(faces.length / 2)] : null;
  const sfxFiles = await soundEffectFiles();
  const outputPath = join(context.workDirectory, "viral-edit.mp4");
  const built = buildEffectsArgs({
    plan,
    duration,
    width,
    height,
    fps,
    hasAudio: media.hasAudio,
    input: context.inputPath,
    output: outputPath,
    sfxFiles,
    assName: "viral-edit.ass",
    captionsAss: context.captionsAss ?? null,
    captionsAssName: "viral-captions.ass",
    headY,
    threads: Math.min(4, availableParallelism()),
  });
  if (built.ass) await writeFile(join(context.workDirectory, "viral-edit.ass"), built.ass, "utf8");
  if (built.captions) await writeFile(join(context.workDirectory, "viral-captions.ass"), built.captions, "utf8");
  await run(ffmpegBinary(), built.args, { cwd: context.workDirectory, timeoutMs: 60 * 60 * 1000 });
  lap("render");
  return { outputPath, plan, duration: built.timeline.duration, directedBy, timings };
}

/** The captions alone over a rendered clip (when the viral edit failed after the render left the captions to it). */
export async function burnCaptionsOnly(workDirectory: string, inputPath: string, captionsAss: string): Promise<string> {
  const input = resolve(inputPath);
  const media = await probeStreams(input);
  const outputPath = join(workDirectory, "captions-only.mp4");
  const built = buildEffectsArgs({
    plan: { template: "hook_punch", vivid: false, loop: false, effects: [] },
    duration: media.durationSeconds,
    width: media.width ?? 1080,
    height: media.height ?? 1920,
    fps: Math.round(media.frameRate ?? 30) || 30,
    hasAudio: media.hasAudio,
    input,
    output: outputPath,
    sfxFiles: {} as Record<SfxKind, string>,
    assName: "unused.ass",
    captionsAss,
    captionsAssName: "viral-captions.ass",
    threads: Math.min(4, availableParallelism()),
  });
  if (built.captions) await writeFile(join(workDirectory, "viral-captions.ass"), built.captions, "utf8");
  await run(ffmpegBinary(), built.args, { cwd: workDirectory, timeoutMs: 60 * 60 * 1000 });
  return outputPath;
}
