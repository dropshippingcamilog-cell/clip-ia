// Provider metadata shared by the server and the admin UI. No secrets here.

export const PROVIDER_IDS = ["anthropic", "openai", "gemini", "groq", "openrouter", "deepgram"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
export type Capability = "clips" | "transcription";

export type ProviderInfo = {
  id: ProviderId;
  label: string;
  capabilities: Capability[];
  keyUrl: string;
  keyHint: string;
};

export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  anthropic: { id: "anthropic", label: "Claude (Anthropic)", capabilities: ["clips"], keyUrl: "https://console.anthropic.com/settings/keys", keyHint: "sk-ant-…" },
  openai: { id: "openai", label: "OpenAI", capabilities: ["clips", "transcription"], keyUrl: "https://platform.openai.com/api-keys", keyHint: "sk-…" },
  gemini: { id: "gemini", label: "Google Gemini", capabilities: ["clips"], keyUrl: "https://aistudio.google.com/apikey", keyHint: "AIza…" },
  groq: { id: "groq", label: "Groq", capabilities: ["clips", "transcription"], keyUrl: "https://console.groq.com/keys", keyHint: "gsk_…" },
  openrouter: { id: "openrouter", label: "OpenRouter", capabilities: ["clips"], keyUrl: "https://openrouter.ai/keys", keyHint: "sk-or-…" },
  deepgram: { id: "deepgram", label: "Deepgram", capabilities: ["transcription"], keyUrl: "https://console.deepgram.com/", keyHint: "Token de API" },
};

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === "string" && (PROVIDER_IDS as readonly string[]).includes(value);
}

/** `free` is set when the provider's catalog says the model costs nothing (OpenRouter publishes prices). */
export type ModelOption = { id: string; label: string; free?: boolean };
export type ProviderModels = { clips: ModelOption[]; transcription: ModelOption[] };

export type ModelCost = "free" | "paid" | "unknown";

/**
 * Whether using a model costs money. Groq's free plan covers every model (with rate limits); OpenRouter marks
 * each model's price; Claude, OpenAI and Deepgram bill per use. Gemini's free tier depends on the account, so
 * only a test with the user's own key can tell.
 */
export function modelCost(provider: ProviderId, option: Pick<ModelOption, "id" | "free">): ModelCost {
  switch (provider) {
    case "groq": return "free";
    // Lists saved before prices were stored only have the id; OpenRouter's free variants end in ":free".
    case "openrouter": return (option.free ?? option.id.endsWith(":free")) ? "free" : "paid";
    case "gemini": return "unknown";
    default: return "paid";
  }
}

export const PROVIDER_COST_NOTE: Record<ProviderId, string> = {
  groq: "Todos los modelos de Groq son gratis en su plan gratuito, con límites por minuto y por día.",
  openrouter: "Los marcados «Gratis» no cobran; tienen un tope de peticiones diarias. El resto cobra por uso.",
  gemini: "Google no indica en la lista cuáles son gratis: depende de tu cuenta. Pulsa «Probar modelo»; si responde 402, ese modelo requiere pago.",
  anthropic: "Claude cobra por uso.",
  openai: "OpenAI cobra por uso.",
  deepgram: "Deepgram cobra por uso (las cuentas nuevas reciben crédito de prueba).",
};

export type AiSelection = { provider: ProviderId; model: string };

/** Parses an explicit provider:model fallback list without interpreting model IDs after their first colon. */
export function parseAiFallbackSelections(capability: Capability, value: string | undefined): AiSelection[] {
  if (!value?.trim()) return [];
  const selections: AiSelection[] = [];
  const seen = new Set<string>();
  for (const entry of value.split(",")) {
    const separator = entry.indexOf(":");
    if (separator < 1) continue;
    const provider = entry.slice(0, separator).trim();
    const model = entry.slice(separator + 1).trim();
    if (!isProviderId(provider) || !PROVIDERS[provider].capabilities.includes(capability) || !/^[\w.:/@+-]{1,200}$/.test(model)) continue;
    const key = `${provider}:${model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    selections.push({ provider, model });
  }
  return selections;
}

/** Used when nothing has been chosen yet in the admin panel. */
export const DEFAULT_MODELS: Partial<Record<ProviderId, Partial<Record<Capability, string>>>> = {
  anthropic: { clips: "claude-opus-5-5" },
  openai: { clips: "gpt-4o", transcription: "whisper-1" },
  gemini: { clips: "gemini-2.5-pro" },
  groq: { clips: "llama-3.3-70b-versatile", transcription: "whisper-large-v3-turbo" },
  openrouter: { clips: "anthropic/claude-opus-4.1" },
  deepgram: { transcription: "nova-3" },
};

// --- Model list filters. Provider /models endpoints return everything (embeddings, images, audio, coding agents,
// old snapshots…); these keep only the models that suit each job.
//
// Choosing clips means reading a long timestamped transcript and answering with JSON. Models need to generate text
// and have enough context for a useful transcript slice; long inputs are split adaptively. Specialized models (code,
// safety, image, audio, search, live voice) are left out, but model size alone does not hide usable options.

/** Smallest useful prompt window; larger transcripts are split adaptively when the provider requests it. */
export const MIN_CLIPS_CONTEXT_TOKENS = 4_096;

const NOT_FOR_CLIPS = /(embed|rerank|moderation|safety|guard|tts|audio|speech|realtime|live|image|dall-e|sora|lyria|banana|ocr|transcribe|whisper|search|deep-research|computer-use|robotics|customtools|code|coder|codex|compound|poolside)/i;

/** Largest "<n>b" size written in a model id ("gemma-4-26b-a4b" → 26), or null when the id does not say. */
export function parameterBillions(id: string) {
  const sizes = [...id.toLowerCase().matchAll(/(?:^|[-_/:.])a?(\d+(?:\.\d+)?)b(?=$|[-_/:.])/g)].map((match) => Number(match[1]));
  return sizes.length ? Math.max(...sizes) : null;
}

function suitsClips(id: string, contextTokens?: number | null) {
  if (NOT_FOR_CLIPS.test(id)) return false;
  if (typeof contextTokens === "number" && contextTokens > 0 && contextTokens < MIN_CLIPS_CONTEXT_TOKENS) return false;
  return true;
}

// OpenAI: dated snapshots repeat their alias; "pro" models only work through another API; "chat-latest" mirrors
// ChatGPT and changes without notice; GPT-3.5, GPT-4 and GPT-4 Turbo are too small or superseded; o1 is superseded by o3.
const OPENAI_NOT_IDEAL = /(-\d{4}-\d{2}-\d{2}$|-\d{4}$|-pro($|-)|chat-latest|instruct|^gpt-3\.5|^gpt-4($|-0|-turbo)|^o1($|-))/i;

export function filterOpenAiModels(ids: string[]): ProviderModels {
  const clips = ids.filter((id) => /^(gpt-|o\d)/i.test(id) && !OPENAI_NOT_IDEAL.test(id) && suitsClips(id));
  // Whisper returns word and segment timestamps. The diarization model returns timed segments (not words), which
  // are still enough for clip boundaries and captions. Plain gpt-transcribe responses have no timestamps.
  const transcription = ids.filter((id) => (/whisper/i.test(id) || /^gpt-4o-transcribe-diarize$/i.test(id)) && !/realtime/i.test(id));
  return { clips: sortIds(clips), transcription: sortIds(transcription) };
}

export function filterGroqModels(models: Array<string | { id: string; context_window?: number }>): ProviderModels {
  const list = models.map((model) => typeof model === "string" ? { id: model } : model);
  const transcription = list.filter((model) => /whisper/i.test(model.id) && !/distil/i.test(model.id)).map((model) => model.id);
  const clips = list.filter((model) => !/(orpheus|playai|allam)/i.test(model.id) && suitsClips(model.id, model.context_window)).map((model) => model.id);
  return { clips: sortIds(clips), transcription: sortIds(transcription) };
}

export function filterGeminiModels(models: Array<{ name: string; displayName?: string; supportedGenerationMethods?: string[]; inputTokenLimit?: number }>): ProviderModels {
  const clips = models
    .filter((model) => model.supportedGenerationMethods?.includes("generateContent") && /^(models\/)?gemini/i.test(model.name) && !/(aqa|vision|learnlm)/i.test(model.name) && suitsClips(model.name, model.inputTokenLimit))
    .map((model) => ({ id: model.name.replace(/^models\//, ""), label: model.displayName ? `${model.displayName} (${model.name.replace(/^models\//, "")})` : model.name.replace(/^models\//, "") }));
  return { clips: clips.sort((a, b) => b.id.localeCompare(a.id)), transcription: [] };
}

type OpenRouterModel = { id: string; name?: string; context_length?: number; architecture?: { output_modalities?: string[] }; pricing?: { prompt?: string; completion?: string } };

export function filterOpenRouterModels(models: OpenRouterModel[]): ProviderModels {
  const isZero = (price: string | undefined) => price !== undefined && price.trim() !== "" && Number(price) === 0;
  const clips = models
    // Text only: models that also draw images or speak are made for that. "openrouter/…" ids are routers that
    // pick a different model on each call, which makes results unpredictable.
    .filter((model) => (!model.architecture?.output_modalities || model.architecture.output_modalities.join() === "text") && !model.id.startsWith("openrouter/") && suitsClips(model.id, model.context_length))
    .map((model) => ({ id: model.id, label: model.name ? `${model.name} (${model.id})` : model.id, free: isZero(model.pricing?.prompt) && isZero(model.pricing?.completion) }));
  return { clips: clips.sort((a, b) => a.id.localeCompare(b.id)), transcription: [] };
}

export function filterDeepgramModels(models: Array<{ canonical_name?: string; name?: string; architecture?: string }>): ProviderModels {
  const names = new Set<string>();
  for (const model of models) {
    const name = model.canonical_name ?? model.name;
    // Nova is Deepgram's current family with precise word timings; keep its base versions (nova-3, nova-2),
    // not every language/domain variant nor the older "enhanced"/"base" ones.
    if (name && /^nova/i.test(name)) names.add(name.split("-").slice(0, 2).join("-"));
  }
  return { clips: [], transcription: sortIds([...names]) };
}

function sortIds(ids: string[]): ModelOption[] {
  return [...new Set(ids)].sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map((id) => ({ id, label: id }));
}
