import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { completeText } from "@/lib/ai/thumbnail-text";
import { grabJpegFrame, supportsImages } from "@/lib/ai/clip-visual-judge";
import { withThinkingRoom, type ClipModelConfig } from "@/lib/ai/clips";
import { extractTextContent } from "@/lib/ai/json";
import { parseRetryAfter, ProviderError } from "@/lib/providers/deepgram";
import { requestSignal, throwIfCancelled } from "@/lib/cancellation";
import { humorLevelGuidance, MEME_FORMATS, MEME_PUNCH_MAX_CHARS, MEME_SETUP_MAX_CHARS, normalizeMeme, type HumorLevel, type MemeOption } from "@/lib/clips/humor";

// Modo Humor: la IA mira unos fotogramas del clip (y lo que se dice, si algo se dice) y escribe el texto del meme en
// tres versiones. Si el modelo no ve imágenes se apoya solo en lo que se dice; sin nada de eso, no inventa un chiste.

export type MemeClipInfo = {
  language: string | null;
  seconds: number;
  level: HumorLevel;
  title?: string;
  hook?: string;
  excerpt?: string;
  sourceTitle?: string;
  /** Segundos (del clip) de cada fotograma enviado, en orden. */
  frameTimes?: number[];
  /** Textos de meme de otros clips del mismo video: no se repiten ni su estructura. */
  taken?: string[];
  /** Con qué estructura de meme empieza la primera opción (los clips de un video van rotando). */
  style?: number;
};

export type MemeResult = {
  /** Lo que ocurre en el clip, en una frase (sirve de título y de apoyo cuando el clip no tiene voz). */
  summary: string;
  title: string;
  options: MemeOption[];
  /** Índice de la opción que la IA recomienda. */
  best: number;
};

const SYSTEM = "You are a comedy writer for short-form meme videos. You write the on-screen caption that turns a video into a meme: a short, first-person, informal line that names an everyday situation millions of people live, so that the footage works as the reaction to it. The caption is NOT about the video: it is about the viewer's own life (family, school, work, money, food, phones, sleep, plans), and the footage only illustrates the same mood. You write like an ordinary person talking about a moment they have really lived, never like a joke machine. You never describe, narrate or label what the viewer can already see or hear in the video.";

const optionSchema = z.object({
  format: z.string().trim().max(40).optional(),
  setup: z.string(),
  punch: z.string().nullish(),
  punch_at_seconds: z.number().nullish(),
});
const replySchema = z.object({
  summary: z.string().trim().max(400).optional(),
  title: z.string().trim().max(120).optional(),
  options: z.array(optionSchema).min(1).max(8),
  best: z.number().int().min(0).max(7).nullish(),
});

/**
 * Worked examples of memes that land, one per structure. They show the *shape* (short setup, a punch that flips it, plain words);
 * the model must write about what its own video shows, never reuse these.
 */
export const MEME_EXAMPLES = [
  "when_me | yo cuando mi mamá dice que la comida ya casi está: | (sin punch)",
  "nobody_me | Nadie: | yo en el carro cuando suena la canción de mi infancia:",
  "pov | POV: llevas 40 minutos en la fila y el de adelante apenas va a decidir qué pedir | (sin punch)",
  "expectation_reality | mi plan de ahorrar este mes: | mi cuenta bancaria el día 20:",
  "what_they_say | Lo que dice mi tía: come lo que quieras | Lo que quiere decir: ya te serví por tercera vez",
  "my_face_when | mi cara cuando el mesero dice cinco minutos y ya van cincuenta | (sin punch)",
  "single_line | yo, pagando con tarjeta y fingiendo que sé cuánto me queda: | (sin punch)",
  "when_me | yo a las 2am diciendo que ya me duermo y llevo una hora viendo videos: | (sin punch)",
  "single_line | yo, leyendo el mensaje del jefe y respondiendo ok como si nada: | (sin punch)",
  "pov | POV: es lunes y tu cuerpo todavía cree que es domingo | (sin punch)",
  "when_me | yo cuando me dicen que somos pocos y llegan veinte primos: | (sin punch)",
] as const;

/** What makes a caption feel lived instead of written: the model must pick a moment people really go through. */
export const HUMAN_VOICE_RULES = [
  "Never be literal: do not describe, narrate or name what happens in the video (its people, objects, place, action or the words said in it). The caption is a universal situation from ordinary life that gives the same feeling the footage shows; if someone read it without watching the video, it must still be a moment from their own day. Use the footage only to pick the feeling (tired, proud, embarrassed, fed up, excited, in denial) and then choose a different, everyday situation that produces that feeling.",
  "Make it human: the caption must be a small moment that ordinary people really live and recognise at once (family at the table, a long wait, work or school, money running out, sleep, texting, a plan that falls apart, being sick of something). The viewer should think «literal, me» before laughing.",
  "Write the way a friend would say it out loud or type in a chat: everyday words, a little self-deprecating, honest about the small embarrassing or tired truth. A believable detail (an hour, a person, a place) beats a general statement.",
  "Avoid what sounds written by a machine or a joke writer: grand statements, wordplay that needs explaining, generic lines that fit any video («cuando la vida te da limones»), dramatic or poetic wording, and stock phrases everybody has already seen a thousand times.",
].join("\n");

/** Pairs that show the difference between captioning the footage (wrong) and captioning a shared everyday moment (right). */
export const LITERAL_VS_RELATABLE = [
  "video: a dog jumps onto a couch | too literal: «un perro saltando al sillón» | relatable: «yo cuando por fin llega el viernes:»",
  "video: a man falls asleep sitting at a desk | too literal: «un hombre se duerme trabajando» | relatable: «yo en la reunión que pudo ser un correo:»",
  "video: a child refuses to eat his soup | too literal: «niño que no quiere comer sopa» | relatable: «yo cuando me dicen que toca ir al médico:»",
  "video: a woman looks shocked at her phone | too literal: «mujer sorprendida con su celular» | relatable: «yo viendo cuánto me quedó en la cuenta después de la quincena:»",
].join("\n");

/** Why a caption pays off over its footage (and one that does not): the caption and the visible mood must answer each other. */
export const FOOTAGE_PAYOFF = [
  "caption «mi mamá cuando dice que no está enojada:» + footage of someone smiling with clenched teeth = funny: the smile that hides the storm is exactly that mood",
  "caption «yo a los 5 minutos de empezar la dieta:» + footage of someone staring at food with total devotion = funny: huge intensity for a tiny everyday stake",
  "caption «yo explicando por qué llegué tarde:» + footage of someone gesticulating wildly = funny: the energy of defending yourself matches",
  "caption «yo, el domingo a las 11pm:» + footage of serious men lifting weights = NOT funny: nothing in the footage answers the caption, so the viewer feels no payoff",
].join("\n");

const normalizeWords = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase().replace(/[^a-z0-9ñ]+/g, " ").trim().split(" ").filter(Boolean);

const captionOf = (line: string) => line.split(" | ").slice(1).map((part) => part.trim()).filter((part) => part && !part.startsWith("("));

/** Every caption shown to the model as a model of style: if it comes back (even slightly reworded) it was copied, not written. */
export const COPY_REFERENCES: string[] = [
  ...MEME_EXAMPLES.flatMap((example) => captionOf(example)),
  ...[...LITERAL_VS_RELATABLE.matchAll(/«([^»]+)»\s*$/gm)].map((match) => match[1]),
  ...[...FOOTAGE_PAYOFF.matchAll(/caption «([^»]+)»/g)].map((match) => match[1]),
];

/** True when a caption line is the same as, or nearly the same as, one of the examples the model was shown. */
export function copiesAnExample(text: string | null | undefined): boolean {
  const words = normalizeWords(text ?? "");
  if (words.length < 3) return false;
  const own = new Set(words);
  const joined = ` ${words.join(" ")} `;
  return COPY_REFERENCES.some((reference) => {
    const refWords = normalizeWords(reference);
    if (refWords.length < 3) return false;
    if (refWords.length >= 4 && joined.includes(` ${refWords.join(" ")} `)) return true;
    const refSet = new Set(refWords);
    const shared = [...refSet].filter((word) => own.has(word)).length;
    return shared / (refSet.size + own.size - shared) >= 0.6;
  });
}

const examplesBlock = () => [
  "Examples of the level of wit and brevity to aim for (setup | punch). They are only style references for other videos: never copy their words (the program throws away any caption that is too close to one of these examples); write a different everyday situation that gives the same feeling as THIS clip.",
  ...MEME_EXAMPLES.map((example) => `  ${example}`),
  "Captions that describe the footage are wrong; captions that put the viewer in a shared everyday situation are right. Never write the «too literal» versions; always write the «relatable» kind:",
  ...LITERAL_VS_RELATABLE.split("\n").map((pair) => `  ${pair}`),
  "What makes them work: the caption is a few words of first-person voice about a small, specific, everyday situation (a number, an object, a relative, a friend) that millions of people live and that the footage then answers with its mood; it never describes the video; lowercase and colloquial is fine; a closing colon hands the punchline to the footage; and there are no filler words. The text is drawn as plain white lettering over the video, like a friend's caption on TikTok, so it must read in one glance: a single short sentence, not a paragraph.",
].join("\n");

export function buildMemePrompt(info: MemeClipInfo): string {
  const language = info.language ? ` (${info.language})` : " (Spanish unless the video clearly uses another language)";
  const start = (info.style ?? 0) % MEME_FORMATS.length;
  const frames = info.frameTimes?.length
    ? `The attached images are frames of the clip taken at these seconds: ${info.frameTimes.map((time) => time.toFixed(1)).join(", ")}. Look at them to understand what happens.`
    : "No images are attached: rely on the transcript and the clip notes.";
  return [
    `Write the meme caption for this ${Math.round(info.seconds)}-second clip, in the clip's language${language}. Use the everyday, informal voice of that language's social networks.`,
    frames,
    "Step 1: in \"summary\", state in one sentence what happens in the clip (visible action, reaction, what is said) and name the dominant visible emotion or body language (smug, exhausted, panicking, in denial, proud, fed up, overexcited) and how intense it is. Only what is really there.",
    "Step 2: in \"options\", write 3 different captions. Each one has a setup (shown from the first second) and, optionally, a punch (a second line shown on top of the setup).",
    "Choose each situation BECAUSE of that emotion: pick an everyday situation that produces exactly that feeling at that intensity, so the viewer reads the footage as the person's reaction to the caption. A calm clip needs a calm, dry situation; a frantic clip needs a stressful one. Payoff self-test before answering: picture the caption on screen above this exact footage; if the footage does not visibly answer the caption (no matching mood, energy or reaction), the viewer feels nothing: change the situation. Also give each caption ONE concrete, slightly exaggerated or unexpected detail (a number, a time, an object, a relative) instead of a generic template: «yo cuando me dicen que somos pocos» is a template, «yo cuando mi tía dice que llevará solo un postre y llega con tres» is a joke.",
    `Footage payoff examples:\n${FOOTAGE_PAYOFF.split("\n").map((line) => `  ${line}`).join("\n")}`,
    "The footage is the punchline: the caption sets up a small, everyday situation that many people live and the viewer reads the video as their reaction to it, so the FEELING of the footage must match the caption, not its content. Never describe what is visible or said. Self-test before answering: if the caption mentions the people, objects, place, actions or words that appear in the clip, it is too literal; rewrite it as a different everyday situation (family, school, work, money, food, phones, sleep, plans) that produces the same feeling. Most captions should be a setup alone (punch null), in the first person («yo cuando…», "
      + "«mi mamá cuando…», «yo, después de…»), about 3 to 12 words, often ending with a colon so the video completes it. Use a specific, believable detail (a number, an object, a relative, a friend, money, food, a plan that goes wrong) instead of a vague one.",
    `Meme structures to choose from (rotate; the first option should use the one numbered ${start + 1}): ${MEME_FORMATS.map((format, index) => `${index + 1}) ${format}`).join("; ")}.`,
    `- the humor comes from the gap between the caption and what the viewer sees; the caption must match the mood and intensity of the video (not its content), and its situation must be an everyday one that does not name what is literally on screen;`,
    `- setup: at most ${MEME_SETUP_MAX_CHARS} characters, ideally 3 to 12 words; punch: at most ${MEME_PUNCH_MAX_CHARS} characters, better under 28, or null (the usual choice, and at least one of the three captions must be a setup alone);`,
    "- \"punch_at_seconds\": only if there is a punch; the viewer should read the whole caption before the payoff of the video, so use about 1.2 seconds, and later only when the video has a clear late turn (use the frame times); at least 1.2 seconds from the start and 1.2 from the end;",
    "- plain words, perfect spelling and accents, no hashtags, no emojis, no quotation marks, no names of real people;",
    `- ${humorLevelGuidance(info.level)}`,
    "- if the video shows nothing that supports a joke, write a mild, honest relatable caption instead of forcing a double meaning.",
    HUMAN_VOICE_RULES,
    examplesBlock(),
    "Step 3: in \"title\", a plain title of at most 70 characters for the clip, and in \"best\" the index (0-2) of the strongest caption.",
    info.taken?.length ? `Other clips of the same video already use these captions; do not repeat their words or structure: ${info.taken.map((item) => `"${item}"`).join(", ")}.` : "",
    info.sourceTitle ? `Video title: ${info.sourceTitle}` : "",
    info.title ? `Clip title: ${info.title}` : "",
    info.hook ? `Clip hook: ${info.hook}` : "",
    info.excerpt ? `What is said: ${info.excerpt.slice(0, 900)}` : "",
    'Reply with JSON only: {"summary":"...","title":"...","options":[{"format":"when_me","setup":"...","punch":"...","punch_at_seconds":3.5}],"best":0}',
  ].filter(Boolean).join("\n");
}

/** The second look: an editor reads the first draft, throws out the weak captions, tightens the good ones and picks the best. */
export function buildMemeEditorPrompt(info: MemeClipInfo, draft: MemeResult): string {
  const language = info.language ? ` (${info.language})` : "";
  const seeing = Boolean(info.frameTimes?.length);
  const draftJson = JSON.stringify({
    summary: draft.summary,
    title: draft.title,
    options: draft.options.map((option) => ({ format: option.format, setup: option.setup, punch: option.punch, punch_at_seconds: option.punchAt })),
    best: draft.best,
  });
  return [
    `You are the sharp-eyed editor of a meme channel. A writer drafted these captions for a ${Math.round(info.seconds)}-second clip, in the clip's language${language}.`,
    seeing ? `The attached images are frames of the clip at seconds ${info.frameTimes!.map((time) => time.toFixed(1)).join(", ")}: check every caption against what is really shown.` : "No images are attached: judge against the summary and what is said.",
    `Draft: ${draftJson}`,
    "Judge each caption on: (1) framing, does it set up a specific, relatable situation that the footage answers, or does it merely describe what is visible; (2) brevity, ideally 3 to 12 words, can any word go; (3) fit, does the visible reaction or emotion really match the caption; (4) natural voice, first person, informal, would a person really say it; (5) specificity, a concrete detail beats a vague one; (6) human, is it a small moment that ordinary people really live and recognise at once, or does it sound written by a machine or a joke writer (generic, poetic, grand, stock phrases); rewrite any that sound like the second; (7) literal, does it name or describe the people, objects, place, actions or words of the clip, or the transcript; if so, reject it and rewrite it as an everyday situation many people live that gives the same feeling (see the examples below); (8) payoff, does the visible footage answer the caption (the same emotion or body language the summary describes, ideally in contrast or exaggeration), so that caption plus footage is funny; if the caption would read just as well over any other video, rewrite it; (9) copy, does it resemble any worked example or any caption shown below (same words or same structure with a few words changed); if so, replace it with a fresh situation with its own concrete, slightly exaggerated or unexpected detail.",
    `Examples of too literal versus relatable:\n${LITERAL_VS_RELATABLE}`,
    `Footage payoff examples:\n${FOOTAGE_PAYOFF.split("\n").map((line) => `  ${line}`).join("\n")}`,
    HUMAN_VOICE_RULES,
    "Then return the final captions: rewrite or replace the weak ones with something sharper, shorten the long ones, keep the strong ones almost as they are. A setup alone (punch null) is usually best; keep a punch only when it adds a real second beat. Always return exactly 3 different captions, and put in \"best\" the index (0-2) of the funniest one.",
    `- setup: at most ${MEME_SETUP_MAX_CHARS} characters, ideally 3 to 12 words; punch: at most ${MEME_PUNCH_MAX_CHARS} characters, better under 28, or null;`,
    "- \"punch_at_seconds\": only if there is a punch; about 1.2 seconds unless the video has a clear late turn; at least 1.2 seconds from the start and 1.2 from the end;",
    "- plain words, perfect spelling and accents, no hashtags, no emojis, no quotation marks, no names of real people;",
    `- ${humorLevelGuidance(info.level)}`,
    info.taken?.length ? `Other clips of the same video already use these captions; do not repeat their words or structure: ${info.taken.map((item) => `"${item}"`).join(", ")}.` : "",
    info.excerpt ? `What is said: ${info.excerpt.slice(0, 900)}` : "",
    'Reply with JSON only, same shape as the draft: {"summary":"...","title":"...","options":[{"format":"when_me","setup":"...","punch":"...","punch_at_seconds":3.5}],"best":0}',
  ].filter(Boolean).join("\n");
}

/**
 * Runs the editor over a draft. Any failure (error, prose instead of JSON, nothing usable) keeps the draft: the second pass can
 * only improve a meme, never lose one. Cancellation is not swallowed.
 */
export async function editMemeDraft(info: MemeClipInfo, draft: MemeResult, ask: (prompt: string) => Promise<string | null>): Promise<MemeResult> {
  throwIfCancelled();
  try {
    const edited = parseMemeReply((await ask(buildMemeEditorPrompt(info, draft))) ?? "", info.seconds);
    if (!edited) return draft;
    return { ...edited, summary: edited.summary || draft.summary, title: edited.title || draft.title };
  } catch (error) {
    throwIfCancelled();
    console.warn("[meme] the editor pass failed; keeping the first draft:", error instanceof Error ? error.message : error);
    return draft;
  }
}

/** Reads the model's reply; options that cannot be drawn are dropped. Null when nothing usable is left. */
export function parseMemeReply(text: string, clipSeconds: number): MemeResult | null {
  const open = text.indexOf("{");
  const close = text.lastIndexOf("}");
  if (open < 0 || close <= open) return null;
  let data: unknown;
  try { data = JSON.parse(text.slice(open, close + 1)); } catch { return null; }
  const parsed = replySchema.safeParse(data);
  if (!parsed.success) return null;
  const options: MemeOption[] = [];
  const indexes: number[] = [];
  parsed.data.options.forEach((option, index) => {
    const meme = normalizeMeme({ setup: option.setup, punch: option.punch, punchAt: option.punch_at_seconds }, clipSeconds);
    if (!meme || options.some((other) => other.setup.toLocaleLowerCase() === meme.setup.toLocaleLowerCase())) return;
    // A caption that is a worked example with a few words changed is not a joke about this clip.
    if (copiesAnExample(meme.setup) || copiesAnExample(meme.punch)) return;
    options.push({ ...meme, format: option.format?.replace(/[^\w-]/g, "").slice(0, 40) || "meme" });
    indexes.push(index);
  });
  if (!options.length) return null;
  const chosen = parsed.data.best == null ? -1 : indexes.indexOf(parsed.data.best);
  return { summary: parsed.data.summary ?? "", title: (parsed.data.title ?? "").replace(/[#"]/g, "").trim(), options: options.slice(0, 3), best: Math.min(Math.max(chosen, 0), Math.min(options.length, 3) - 1) };
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, label: string) {
  let response: Response;
  try {
    response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: requestSignal(120_000) });
  } catch {
    throwIfCancelled();
    throw new ProviderError(`No se pudo conectar con ${label}.`, "llm_network_error", true, { retryAfterSeconds: 10 });
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    if (response.status === 429) throw new ProviderError(`${label} limitó las solicitudes.`, "llm_rate_limited", true, { retryAfterSeconds: parseRetryAfter(response.headers.get("retry-after"), detail) ?? 30 });
    throw new ProviderError(`${label} rechazó la solicitud (${response.status}).`, `llm_http_${response.status}`, response.status >= 500);
  }
  return await response.json().catch(() => null) as Record<string, unknown> | null;
}

/** One request with the frames attached; null when this provider cannot take images. */
async function completeWithFrames(config: ClipModelConfig, prompt: string, frames: Buffer[]): Promise<string | null> {
  const maxTokens = 900;
  if (config.provider === "anthropic") {
    const client = new Anthropic({ apiKey: config.apiKey, maxRetries: 1, timeout: 120_000 });
    const response = await client.messages.create({
      model: config.model,
      max_tokens: withThinkingRoom(config.model, maxTokens),
      system: SYSTEM,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }, ...frames.map((frame) => ({ type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: frame.toString("base64") } }))] }],
    });
    return response.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("");
  }
  if (config.provider === "gemini") {
    const model = config.model.replace(/^models\//, "");
    const body = await postJson(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { "x-goog-api-key": config.apiKey }, {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: prompt }, ...frames.map((frame) => ({ inlineData: { mimeType: "image/jpeg", data: frame.toString("base64") } }))] }],
      generationConfig: { responseMimeType: "application/json", maxOutputTokens: maxTokens + 1500 },
    }, "Gemini");
    const candidates = body?.candidates as Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }> | undefined;
    return (candidates?.[0]?.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? "").join("");
  }
  const urls: Record<string, string> = {
    openai: "https://api.openai.com/v1/chat/completions",
    groq: "https://api.groq.com/openai/v1/chat/completions",
    openrouter: "https://openrouter.ai/api/v1/chat/completions",
  };
  const url = urls[config.provider];
  if (!url) return null;
  const headers: Record<string, string> = { Authorization: `Bearer ${config.apiKey}` };
  if (config.provider === "openrouter") headers["X-Title"] = "Clip IA";
  const tokenLimit = /^(gpt-5|o[3-9])/i.test(config.model) ? { max_completion_tokens: maxTokens + 1500 } : { max_tokens: maxTokens };
  const body = await postJson(url, headers, {
    model: config.model,
    messages: [{ role: "system", content: SYSTEM }, { role: "user", content: [{ type: "text", text: prompt }, ...frames.map((frame) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${frame.toString("base64")}`, detail: "low" } }))] }],
    ...tokenLimit,
  }, config.provider);
  const choices = body?.choices as Array<{ message?: { content?: unknown } }> | undefined;
  return extractTextContent(choices?.[0]?.message?.content);
}

/** Frames spread over the clip (clip-relative seconds with their pictures); a frame that cannot be read is skipped. */
export async function grabMemeFrames(sourcePath: string, start: number, end: number): Promise<{ times: number[]; frames: Buffer[] }> {
  const length = Math.max(0, end - start);
  const times: number[] = [];
  const frames: Buffer[] = [];
  for (const share of [0.08, 0.35, 0.62, 0.9]) {
    throwIfCancelled();
    const time = Math.round(length * share * 10) / 10;
    const frame = await grabJpegFrame(sourcePath, start + time).catch(() => null);
    if (frame) { times.push(time); frames.push(frame); }
  }
  return { times, frames };
}

/**
 * The meme text options for one clip. With frames and a model that sees images it looks at the clip; otherwise it works from
 * what is said. Null when there is nothing to base a joke on or the reply was unusable (the creator can write the text).
 */
export async function writeMemeText(config: ClipModelConfig, info: MemeClipInfo, frames: Buffer[] = []): Promise<MemeResult | null> {
  const seeing = frames.length > 0 && supportsImages(config);
  const hasWords = Boolean(info.excerpt?.trim());
  if (!seeing && !hasWords) return null;
  const prompt = buildMemePrompt({ ...info, frameTimes: seeing ? info.frameTimes : undefined });
  const ask = async (text = prompt) => seeing ? await completeWithFrames(config, text, frames) : await completeText(config, text, SYSTEM, 900);
  // Free models sometimes answer with prose instead of the JSON; one more try usually fixes it.
  const draft = parseMemeReply((await ask()) ?? "", info.seconds) ?? parseMemeReply((await ask()) ?? "", info.seconds);
  if (!draft) return null;
  return await editMemeDraft({ ...info, frameTimes: seeing ? info.frameTimes : undefined }, draft, (editorPrompt) => ask(editorPrompt));
}
