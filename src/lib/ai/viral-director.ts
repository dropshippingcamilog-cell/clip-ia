// The AI "director" of the viral edit: picks the template that fits the clip and writes the on-screen texts (hook,
// punchline, pop-up keywords, reaction) tied to what is said and measured in that clip. The effects themselves come
// from a fixed catalogue (lib/viral-edit/planner); the AI only chooses among them and writes the words.
import { z } from "zod";
import { completeText } from "@/lib/ai/thumbnail-text";
import type { ClipModelConfig } from "@/lib/ai/clips";
import { TEMPLATE_INFO, TONE_LABELS, VIRAL_TEMPLATES, type ViralIntensity, type ViralTemplate, type ViralTone } from "@/lib/viral-edit/plan";
import type { DirectorChoice } from "@/lib/viral-edit/planner";
import type { EditSignals } from "@/lib/viral-edit/signals-core";
import { cleanOverlayText } from "@/lib/viral-edit/ass";

export type DirectorInput = {
  title: string;
  hook: string;
  language: string | null;
  tone: ViralTone;
  intensity: ViralIntensity;
  /** A fixed template, or null to let the director choose. */
  template: ViralTemplate | null;
  /** Templates the user already tried on this clip (avoid them when choosing). */
  avoid: ViralTemplate[];
  /** Spoken lines with their times in the clip (seconds). */
  lines: Array<{ start: number; end: number; text: string }>;
  signals: EditSignals;
  /** How the creator's published clips did with each template. */
  results: Array<{ template: ViralTemplate; great: number; ok: number; poor: number }>;
};

const SYSTEM = "You are a senior short-form video editor who makes viral TikTok/Reels/Shorts edits in the style of popular CapCut templates. You choose an edit template from a fixed catalogue and write short on-screen texts. Answer with JSON only.";

const fmt = (seconds: number) => seconds.toFixed(1);

export function buildDirectorPrompt(input: DirectorInput) {
  const templates = (input.template ? [input.template] : VIRAL_TEMPLATES.filter((template) => !input.avoid.includes(template)))
    .map((template) => `- ${template}: ${TEMPLATE_INFO[template].description} Best for: ${TEMPLATE_INFO[template].bestFor}.`);
  const moments = input.signals.moments.slice(0, 20).map((moment) => `[${fmt(moment.t)}s] ${moment.kind} (strength ${moment.strength.toFixed(2)})`);
  const lines = input.lines.slice(0, 80).map((line) => `[${fmt(line.start)}-${fmt(line.end)}] ${line.text.replace(/[<>]/g, " ")}`);
  const results = input.results.filter((row) => row.great + row.ok + row.poor > 0).map((row) => `- ${row.template}: ${row.great} worked, ${row.ok} normal, ${row.poor} did not work`);
  return [
    `Clip length: ${fmt(input.signals.duration)} s. Title: "${input.title}". Hook idea: "${input.hook}".`,
    `Language for every text: ${input.language ?? "the language of the transcript"}. Tone: ${TONE_LABELS[input.tone]} (${input.tone}). Intensity chosen by the creator: ${input.intensity}.`,
    input.signals.musical ? `The clip has steady music${input.signals.drop !== null ? ` with a drop at ${fmt(input.signals.drop)} s` : ""}.` : "No steady music detected.",
    "",
    input.template ? `Template (fixed by the creator): ${input.template}` : "Choose ONE template:",
    ...templates,
    "",
    "<measured_moments>", ...(moments.length ? moments : ["(none)"]), "</measured_moments>",
    "<spoken_lines>", ...(lines.length ? lines : ["(no speech)"]), "</spoken_lines>",
    ...(results.length ? ["How this creator's published clips did with each template (prefer what works for them, but fit the clip first):", ...results] : []),
    "",
    "Write texts that are specific to THIS clip: name what is said or happens. A text that would fit any other video is wrong. No hashtags, no emoji, no quotes around texts. Do not invent facts the lines do not support. Keep the creator's language and slang.",
    "Fields:",
    "- template: the template id.",
    "- hook: on-screen hook for the first 2 seconds, max 45 characters, makes people stay (POV, question, bold claim or tease of the payoff).",
    "- key_at: seconds of the key moment (the reaction, play, reveal or punchline), taken from the measured moments or the lines.",
    "- punch_text: short punchline shown at the key moment, max 28 characters, or empty.",
    "- punch_at: seconds where the punchline lands (usually key_at), or null.",
    "- keywords: 0-5 pop-up words, each 1-2 words (max 16 characters) at the second they are spoken; the most important words only.",
    "- reaction: a big reaction word for the reaction/replay templates (max 14 characters, e.g. JAJAJA, NOOO, OTRA VEZ), or empty.",
    'JSON shape: {"template":string,"hook":string,"key_at":number,"punch_text":string,"punch_at":number|null,"keywords":[{"at":number,"text":string}],"reaction":string}',
  ].join("\n");
}

const replySchema = z.object({
  template: z.string(),
  hook: z.string().optional().default(""),
  key_at: z.number().nullable().optional(),
  punch_text: z.string().optional().default(""),
  punch_at: z.number().nullable().optional(),
  keywords: z.array(z.object({ at: z.number(), text: z.string() })).optional().default([]),
  reaction: z.string().optional().default(""),
});

const short = (text: string | undefined, max: number) => {
  const clean = cleanOverlayText(text ?? "").replace(/^["'«“]+|["'»”]+$/g, "");
  if (!clean) return null;
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max + 1).replace(/\s+\S*$/, "");
  return cut.length >= max * 0.5 && cut.length <= max ? cut : clean.slice(0, max);
};

export function parseDirectorReply(text: string, input: Pick<DirectorInput, "template" | "avoid"> & { duration: number }): DirectorChoice | null {
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  if (!json) return null;
  let parsed: z.infer<typeof replySchema>;
  try {
    parsed = replySchema.parse(JSON.parse(json));
  } catch {
    return null;
  }
  const inside = (value: number | null | undefined) => (typeof value === "number" && Number.isFinite(value) && value >= 0.2 && value <= input.duration - 0.3 ? Number(value.toFixed(2)) : null);
  const asked = VIRAL_TEMPLATES.find((template) => template === parsed.template) ?? null;
  const template = input.template ?? (asked && !input.avoid.includes(asked) ? asked : null);
  if (!template) return null;
  const punchText = short(parsed.punch_text, 28);
  const punchAt = inside(parsed.punch_at) ?? inside(parsed.key_at);
  return {
    template,
    hook: short(parsed.hook, 45),
    keyAt: inside(parsed.key_at),
    punch: punchText || punchAt !== null ? { text: punchText, at: punchAt } : null,
    keywords: parsed.keywords
      .map((keyword) => ({ at: inside(keyword.at), text: short(keyword.text, 16) }))
      .filter((keyword): keyword is { at: number; text: string } => keyword.at !== null && Boolean(keyword.text))
      .sort((a, b) => a.at - b.at)
      .filter((keyword, index, all) => index === 0 || keyword.at - all[index - 1].at >= 1.2)
      .slice(0, 5),
    reaction: short(parsed.reaction, 14),
  };
}

export async function directViralEdit(config: ClipModelConfig, input: DirectorInput): Promise<DirectorChoice | null> {
  const reply = await completeText(config, buildDirectorPrompt(input), SYSTEM, 900);
  return parseDirectorReply(reply, { template: input.template, avoid: input.avoid, duration: input.signals.duration });
}
