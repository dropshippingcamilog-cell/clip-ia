import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { groqReasoningOptions, withThinkingRoom, type ClipModelConfig } from "@/lib/ai/clips";
import { extractTextContent } from "@/lib/ai/json";
import { parseRetryAfter, ProviderError, providerDetail } from "@/lib/providers/deepgram";
import { requestSignal, throwIfCancelled } from "@/lib/cancellation";

// Short cover text for a clip's clickbait-style thumbnail, written by the AI chosen for clips. It is one small
// request per cover; if it fails, the cover still gets made with text taken from the clip's title.

export type CoverText = { text: string; highlight: string | null };
/** `style` picks the clickbait pattern (clips of one video rotate through them); `taken` are covers of sibling clips. */
export type CoverClip = { title: string; hook: string; excerpt: string; language: string | null; sportLabel?: string; style?: number; taken?: string[] };

// Kinds of clickbait cover, with real examples in the tone the user wants. Clips of the same video lean on different
// kinds so their covers do not look alike; the AI still picks whatever fits the clip best.
const COVER_STYLES = [
  "a direct, accurate statement about the viewer's real behavior or the speaker's experience",
  "a warning about an actual consequence explained in the clip",
  "a surprising fact or misconception from the clip's subject",
  "how the main event or result happened",
  "a bold but supportable conclusion from the clip",
  "a short complete question about the main idea",
  "the real stakes or consequence described in the clip",
  "a first-person surprise or turning point from the speaker",
];

const MAX_COVER_WORDS = 6;
const MAX_COVER_CHARS = 34;

const optionSchema = z.object({ text: z.string().trim().min(2).max(120), highlight: z.string().trim().max(40).nullish() });
// New replies bring several options and the best one; the older single-text reply is still accepted.
const coverReplySchema = z.union([
  z.object({ idea: z.string().nullish(), options: z.array(optionSchema).min(1).max(8), best: z.number().int().min(0).max(8).nullish() }),
  optionSchema,
]);

const SYSTEM = "You are a senior short-form thumbnail copywriter. Maximize the viewer's urge to open the clip with a specific curiosity gap, tension, emotion or surprising angle. Make the wording as dramatic and provocative as the real clip can support. Amplify the framing and emotion, never the facts: do not invent stakes, events, reactions, secrets, danger, controversy or outcomes. Write naturally in the clip's language.";

function buildPrompt(clip: CoverClip, avoid: string | null) {
  const collisionSport = /runit|run nation/i.test(clip.sportLabel ?? "");
  return [
    `Write the cover text for this clip in the clip's language${clip.language ? ` (${clip.language})` : ""}.`,
    "Step 1: in \"idea\", identify the clip's real topic, its most gripping supported detail, and the payoff the viewer will get. Use the title as a clue, but verify every implication against the hook and transcript excerpt.",
    "Step 2: in \"options\", write 6 sharply different cover lines that make someone feel they need to see the clip. Create an open loop: show the specific subject, tension or consequence, but withhold the answer or reveal when the clip supports that. A cover should add curiosity to the title, not merely repeat it. Each cover must:",
    "- be a clear, grammatical, standalone phrase, statement or complete question; the viewer should understand the subject or tension without being told the ending;",
    "- have perfect grammar, spelling and accents, as a native speaker writes them (\"NO TE ASOCIES CON TU FAMILIA\", never \"NO ASÓCIES CON TU FAMILIA\");",
    "- keep who does what exactly as in the clip (if the AI dressed the speaker, do not say the viewer dressed himself);",
    "- not drift to a side detail or another topic of the transcript;",
    "- be 3 to 6 words and no more than 34 characters, in capital letters, punchy, vivid and deliberately dramatic; use a strong verb, concrete subject or emotional stakes when supported;",
    "- never end in \"…\" or in an article, preposition or conjunction, never mix two ideas, never put a question in the middle of a sentence;",
    "- name things explicitly: \"LAS 5 PERSONAS\", not \"LAS CINCO\"; \"TU NEGOCIO\", not \"ESO\" (pronouns like ESTO are fine only in phrases such as \"NADIE TE CUENTA ESTO\");",
    "- use ¡…! or ¿…? as a whole only in Spanish; in English use standard punctuation without inverted opening marks;",
    "- make the strongest truthful promise the clip can deliver: heighten suspense or emotion, but never invent a secret, danger, scandal, crime, illness, reaction or result;",
    "- avoid generic bait like \"MIRA ESTO\", \"NO LO VAS A CREER\" or \"CAMBIÓ TODO\" unless the clip gives that exact phrase a specific, provable meaning;",
    "- no hashtags, emojis, quotation marks or names the viewer would not know.",
    collisionSport ? "For RUNIT / Run Nation, write about the matchup or the collision, not a repeated countdown, 'run it', 'rest' or 'one minute'. Use a short question or concrete collision angle that creates curiosity without claiming a winner, knockout or injury unless the clip explicitly supports it." : "",
    `Use different curiosity angles across the six options: ${COVER_STYLES.map((style, index) => `${index + 1}) ${style}`).join("; ")}.`,
    `If it fits this clip, make the first option of this kind: ${COVER_STYLES[(clip.style ?? 0) % COVER_STYLES.length]}. Do not copy the examples; adapt the idea to this clip.`,
    "Examples: title \"La respuesta de una niña cuando le piden perrear\" → \"¿QUÉ RESPONDIÓ LA NIÑA?\"; title \"El agradecimiento que emocionó a su mamá\" → \"¿QUÉ LE DIJO A SU MAMÁ?\"; title \"El Manchester descuenta: ¿estaba habilitado?\" → \"¿EL GOL ERA LEGAL?\". Build a curiosity gap from the real moment without inventing bigger stakes.",
    clip.taken?.length ? `Other clips of the same video already use these covers; do not repeat their words or structure: ${clip.taken.map((item) => `"${item}"`).join(", ")}.` : "",
    avoid ? `The previous cover of this clip was "${avoid}"; write different ones.` : "",
    "Step 3: in \"best\", give the index (0-5) of the option with the best mix of instant clarity, specific intrigue, emotional impact, and factual support. Prefer a line that makes the viewer ask what happens next over one that gives away the payoff. For every option, \"highlight\" is its single most powerful word, which will be shown in colour.",
    `Clip title: ${clip.title}`,
    `Clip hook: ${clip.hook}`,
    `What is said: ${clip.excerpt.slice(0, 900)}`,
    'Reply with JSON only: {"idea": "...", "options": [{"text": "...", "highlight": "..."}, …], "best": 0}',
  ].filter(Boolean).join("\n");
}

function tidy(raw: string) {
  return raw.replace(/[#"“”«»]/g, "").replace(/\p{Extended_Pictographic}/gu, "").replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim();
}

// Words a Spanish or English sentence cannot end with: a cover ending in one of them is cut off.
const DANGLING = new Set(["de", "del", "la", "el", "los", "las", "un", "una", "unos", "unas", "y", "o", "u", "e", "que", "a", "al", "en", "por", "para", "con", "sin", "su", "sus", "tu", "tus", "mi", "mis", "se", "lo", "le", "les", "es", "ni", "pero", "como", "cuando", "the", "a", "an", "of", "to", "and", "or", "in", "for", "with", "your", "my"]);

/** A cover the viewer understands on its own, with its marks fixed (¡…! ¿…?), or null when it is cut off or muddled. */
export function cleanCover(raw: string, language?: string | null): string | null {
  let text = tidy(raw);
  const english = /english|^en(?:\b|-)/i.test(language ?? "");
  if (english) text = text.replace(/^[¿¡]/, "");
  if (!text || /(\.\.\.|…)$/.test(text)) return null;
  // A question or exclamation must be the whole cover, not a piece glued to another idea ("50 AÑOS ¿QUÉ SECRETO?").
  if (/[¿?]/.test(text) && !/^¿[^¿?]+\?$/.test(text) && !/^[^¿]+\?$/.test(text)) return null;
  if (/[¡!]/.test(text) && !/^¡[^¡!]+!$/.test(text) && !/^[^¡]+!$/.test(text)) return null;
  if (!english && /\?$/.test(text) && !text.startsWith("¿")) text = `¿${text}`;
  if (!english && /!$/.test(text) && !text.startsWith("¡")) text = `¡${text}`;
  const words = text.split(" ").filter(Boolean);
  const last = words[words.length - 1]?.toLocaleLowerCase("es").replace(/[^\p{L}\p{N}]/gu, "") ?? "";
  if (words.length < 2 || words.length > MAX_COVER_WORDS || text.length > MAX_COVER_CHARS || DANGLING.has(last)) return null;
  return text;
}

function withHighlight(text: string, highlight: string | null | undefined): CoverText {
  const wanted = highlight ? tidy(highlight).replace(/[¡!¿?]/g, "") : "";
  const words = text.split(" ");
  const fallback = words.reduce((a, b) => (b.replace(/\P{L}/gu, "").length > a.replace(/\P{L}/gu, "").length ? b : a));
  return { text, highlight: wanted && text.toLocaleLowerCase().includes(wanted.toLocaleLowerCase()) ? wanted : fallback.replace(/[¡!¿?,]/g, "") };
}

/** RUNIT cover lines use verified transcript cues so a text-only model cannot invent a result or reaction. */
function runitCoverText(clip: CoverClip): CoverText {
  const english = /english|^en(?:\b|-)/i.test(clip.language ?? "");
  const excerpt = clip.excerpt.toLocaleLowerCase();
  const calls = (excerpt.match(/\brun\s+it\b/g) ?? []).length;
  const hasYes = /\byes\b/.test(excerpt);
  if (english) {
    if (hasYes) return withHighlight("WHAT FOLLOWS THE COLLISION?", "COLLISION");
    if (calls > 1) return withHighlight("WHY DID THEY CALL IT TWICE?", "TWICE");
    return withHighlight("WHO MEETS THE RUNNER?", "RUNNER");
  }
  if (hasYes) return withHighlight("\u00bfQU\u00c9 PASA TRAS EL CHOQUE?", "CHOQUE");
  if (calls > 1) return withHighlight("\u00bfPOR QU\u00c9 LO REPITEN?", "REPITEN");
  return withHighlight("\u00bfQUI\u00c9N SE ENFRENTA AL CORREDOR?", "CORREDOR");
}

/** Picks the model's best option that reads as a clear, complete cover; the next valid ones if it does not. */
export function parseCoverText(reply: string, language?: string | null): CoverText | null {
  const match = reply.replace(/<think>[\s\S]*?<\/think>/gi, "").match(/\{[\s\S]*\}/);
  if (!match) return null;
  let data: unknown;
  try { data = JSON.parse(match[0]); } catch { return null; }
  const parsed = coverReplySchema.safeParse(data);
  if (!parsed.success) return null;
  const options = "options" in parsed.data ? parsed.data.options : [parsed.data];
  const best = "options" in parsed.data ? parsed.data.best ?? 0 : 0;
  const ordered = [options[best], ...options.filter((_, index) => index !== best)].filter(Boolean);
  for (const option of ordered) {
    const text = cleanCover(option.text, language);
    if (text) return withHighlight(text, option.highlight);
  }
  return null;
}

/** Cover text from the clip title when the AI is not available: the words that fit, never ending on "de", "en"… */
export function fallbackCoverText(title: string, options: { sportLabel?: string; language?: string | null } = {}): CoverText {
  if (/runit|run nation/i.test(options.sportLabel ?? "")) {
    const english = /english|^en(?:\b|-)/i.test(options.language ?? "");
    const text = english ? "WHO DOMINATED THE COLLISION?" : "¿QUIÉN DOMINÓ EL CHOQUE?";
    return withHighlight(text, english ? "COLLISION" : "CHOQUE");
  }
  const cleanTitle = tidy(title).replace(/[“”]/g, "").replace(/…|\.\.\./g, " ").replace(/\s+/g, " ").trim();
  const fallbackRules: Array<{ pattern: RegExp; make: (match: RegExpMatchArray) => string }> = [
    { pattern: /^la respuesta de (.+?)(?:\s+(?:cuando|al|ante|a)\b.*)?$/i, make: (match: RegExpMatchArray) => `¿QUÉ RESPONDIÓ ${match[1].toLocaleUpperCase("es")}?` },
    { pattern: /^(?:una|la) oración de agradecimiento(?:\b.*)?$/i, make: () => "¿QUÉ DIJO EN SU ORACIÓN?" },
    { pattern: /^el agradecimiento que emocionó a (.+)$/i, make: (match: RegExpMatchArray) => `¿QUÉ LE DIJO A ${match[1].toLocaleUpperCase("es")}?` },
    { pattern: /^la voz de .+ consiguió sacarle una risa$/i, make: () => "¿QUÉ VOZ LA HIZO REÍR?" },
    { pattern: /^(.+?)\s+hasta que (?:contó|dijo|reveló) esto$/i, make: () => "¿QUÉ CONTÓ DESPUÉS?" },
    { pattern: /^(.+?) no quería que .+ se fuera(?: a cantar)?$/i, make: () => "¿NO QUERÍA QUE PAPÁ SE FUERA?" },
    { pattern: /^el malentendido que terminó en (.+)$/i, make: (match: RegExpMatchArray) => `¿CÓMO TERMINÓ EN ${match[1].toLocaleUpperCase("es")}?` },
  ];
  const fallbackQuestion = fallbackRules.map(({ pattern, make }) => {
    const match = cleanTitle.match(pattern);
    return match ? cleanCover(make(match)) : null;
  }).find((text): text is string => Boolean(text));
  if (fallbackQuestion) return withHighlight(fallbackQuestion, null);

  const words = cleanTitle.split(" ").filter(Boolean);
  const kept: string[] = [];
  // A title is already a complete idea: keep it whole when it fits, even a word longer than an AI cover.
  for (const word of words) {
    if (kept.length >= MAX_COVER_WORDS + 1 || [...kept, word].join(" ").length > MAX_COVER_CHARS + 4) break;
    kept.push(word);
  }
  while (kept.length > 2 && DANGLING.has(kept[kept.length - 1].toLocaleLowerCase("es").replace(/[^\p{L}\p{N}]/gu, ""))) kept.pop();
  const text = kept.join(" ") || "MIRA ESTO";
  const longest = kept.reduce((a, b) => (b.replace(/\P{L}/gu, "").length > a.replace(/\P{L}/gu, "").length ? b : a), kept[0] ?? "");
  return { text, highlight: longest || null };
}

async function post(url: string, headers: Record<string, string>, body: unknown, label: string) {
  let response: Response;
  try {
    response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: requestSignal(90_000) });
  } catch (error) {
    // A request aborted because the user paused or cancelled is not a provider failure.
    throwIfCancelled();
    const cause = (error as { cause?: { code?: string } })?.cause?.code ?? (error instanceof Error ? error.name : "");
    throw new ProviderError(`No se pudo conectar con ${label}${cause ? ` (${cause})` : ""}.`, "llm_network_error", true, { retryAfterSeconds: 10 });
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    if (response.status === 429) throw new ProviderError(`${label} limitó las solicitudes.`, "llm_rate_limited", true, { retryAfterSeconds: parseRetryAfter(response.headers.get("retry-after"), text) ?? 30 });
    let detail = text.slice(0, 300);
    try {
      const parsed = JSON.parse(text) as { error?: { message?: unknown } };
      if (typeof parsed.error?.message === "string") detail = parsed.error.message.slice(0, 300);
    } catch { /* retain the bounded provider text */ }
    throw new ProviderError(`${label} rechazó la solicitud (${response.status})${detail ? `: ${detail}` : "."}`, `llm_http_${response.status}`, response.status >= 500);
  }
  return response.json().catch(() => null) as Promise<unknown>;
}

const CHAT_URLS: Record<string, { label: string; url: string }> = {
  openai: { label: "OpenAI", url: "https://api.openai.com/v1/chat/completions" },
  groq: { label: "Groq", url: "https://api.groq.com/openai/v1/chat/completions" },
  openrouter: { label: "OpenRouter", url: "https://openrouter.ai/api/v1/chat/completions" },
};

/** One JSON-oriented request to the configured text AI (any provider). `system` and `maxTokens` default to covers. */
export async function completeText(config: ClipModelConfig, prompt: string, system = SYSTEM, maxTokens = 700): Promise<string> {
  if (config.provider === "anthropic") {
    const client = new Anthropic({ apiKey: config.apiKey, maxRetries: 1, timeout: 90_000 });
    try {
      // The Claude 5 models think first and the thinking counts in max_tokens: the answer needs room beyond its own size.
      const response = await client.messages.create({ model: config.model, max_tokens: withThinkingRoom(config.model, maxTokens), system, messages: [{ role: "user", content: prompt }] });
      const text = response.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
      if (!text && response.stop_reason === "max_tokens") throw new ProviderError("La respuesta del modelo se cortó antes de terminar.", "llm_truncated", false);
      return text;
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (error instanceof Anthropic.RateLimitError) throw new ProviderError("Anthropic limitó las solicitudes.", "llm_rate_limited", true, { retryAfterSeconds: parseRetryAfter(error.headers?.get("retry-after")) ?? 30 });
      throw new ProviderError("Anthropic no pudo escribir el texto de la miniatura.", "llm_cover_failed", false, { detail: error instanceof Error ? providerDetail(error.message) : undefined });
    }
  }
  if (config.provider === "gemini") {
    const model = config.model.replace(/^models\//, "");
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    let useJsonMode = true;
    let body: { error?: { message?: string }; candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }> } | null;
    while (true) {
      try {
        body = await post(endpoint, { "x-goog-api-key": config.apiKey }, {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: useJsonMode ? { responseMimeType: "application/json" } : {},
        }, "Gemini") as typeof body;
        break;
      } catch (error) {
        if (useJsonMode && error instanceof ProviderError && error.code === "llm_http_400" && /(?:response.?mime.?type|application\/json|json output).{0,100}(?:unsupported|not supported|invalid)|(?:unsupported|not supported|invalid).{0,100}(?:response.?mime.?type|application\/json|json output)/i.test(error.message)) {
          useJsonMode = false;
          continue;
        }
        throw error;
      }
    }
    return (body?.candidates?.[0]?.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? "").join("");
  }
  const target = CHAT_URLS[config.provider];
  if (!target) throw new ProviderError("Este proveedor no escribe textos.", "llm_unsupported_provider", false);
  const headers: Record<string, string> = { Authorization: `Bearer ${config.apiKey}` };
  if (config.provider === "openrouter") headers["X-Title"] = "Clip IA";
  const reasoning = config.provider === "groq" ? groqReasoningOptions(config.model) : {};
  const messages = [{ role: "system", content: system }, { role: "user", content: prompt }];
  // JSON mode when the model accepts it; a plain request otherwise.
  for (const format of [{ type: "json_object" }, null]) {
    let useReasoning = true;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const body = await post(target.url, headers, { model: config.model, messages, ...(format ? { response_format: format } : {}), ...(useReasoning ? reasoning : {}) }, target.label) as { error?: { message?: unknown }; choices?: Array<{ message?: { content?: unknown } }> } | null;
        if (body?.error) throw new ProviderError(`${target.label} rechazó la solicitud: ${String(body.error.message ?? "respuesta de error")}`, "llm_http_502", true);
        return extractTextContent(body?.choices?.[0]?.message?.content);
      } catch (error) {
        if (useReasoning && error instanceof ProviderError && error.code === "llm_http_400" && /(?:unsupported|not supported|unrecognized|unknown|invalid).{0,100}reasoning_effort|reasoning_effort.{0,100}(?:unsupported|not supported|unrecognized|unknown|invalid)/i.test(error.message)) {
          useReasoning = false;
          continue;
        }
        if (format && error instanceof ProviderError && error.code === "llm_http_400") break;
        throw error;
      }
    }
  }
  return "";
}

/** Asks the clips AI for a cover text; `avoid` is the previous text when the user wants a different cover. */
export async function writeCoverText(config: ClipModelConfig, clip: CoverClip, avoid: string | null = null): Promise<CoverText | null> {
  if (/runit|run nation/i.test(clip.sportLabel ?? "")) return runitCoverText(clip);
  const prompt = buildPrompt(clip, avoid);
  // Free models sometimes answer with prose instead of the JSON; one more try usually fixes it.
  return parseCoverText(await completeText(config, prompt), clip.language) ?? parseCoverText(await completeText(config, prompt), clip.language);
}
