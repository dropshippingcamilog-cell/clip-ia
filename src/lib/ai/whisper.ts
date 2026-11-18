import { openAsBlob } from "node:fs";
import { requestSignal, throwIfCancelled } from "@/lib/cancellation";
import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { z } from "zod";
import { groupWords, parseRetryAfter, ProviderError, type DeepgramTranscript } from "@/lib/providers/deepgram";

const ENDPOINTS = {
  openai: { label: "OpenAI", url: "https://api.openai.com/v1/audio/transcriptions" },
  groq: { label: "Groq", url: "https://api.groq.com/openai/v1/audio/transcriptions" },
} as const;
export type WhisperProvider = keyof typeof ENDPOINTS;

// Both providers cap uploads at 25 MB; the worker's compressed mono chunks stay far below that.
const MAX_BYTES = 25 * 1024 * 1024;

const verboseSchema = z.object({
  language: z.string().optional(),
  duration: z.number().optional(),
  text: z.string().default(""),
  segments: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() }).passthrough()).default([]),
  words: z.array(z.object({ word: z.string(), start: z.number(), end: z.number() }).passthrough()).default([]),
}).passthrough();

const diarizedSchema = z.object({
  duration: z.number().optional(),
  text: z.string().default(""),
  segments: z.array(z.object({ start: z.number(), end: z.number(), text: z.string(), speaker: z.string().nullish() }).passthrough()).default([]),
}).passthrough();

/** Maps a verbose_json reply to the transcript shape used everywhere else, shifting times by the chunk offset. */
export function mapWhisperResponse(raw: unknown, offsetSeconds: number): DeepgramTranscript {
  const parsed = verboseSchema.safeParse(raw);
  if (!parsed.success) throw new ProviderError("La respuesta de transcripción no tiene el formato esperado.", "provider_invalid_response", true);
  const data = parsed.data;
  const timedWords = data.words.filter((word) => word.word.trim()).map((word) => ({ start: word.start + offsetSeconds, end: word.end + offsetSeconds, text: word.word.trim() }));
  const timedSegments = data.segments
    .filter((segment) => segment.text.trim())
    .map((segment) => ({ start: segment.start + offsetSeconds, end: segment.end + offsetSeconds, text: segment.text.trim() }));
  return {
    text: data.text.trim(),
    language: data.language ?? null,
    requestId: null,
    durationSeconds: data.duration ?? null,
    // Some verbose replies contain word timestamps but omit segment boundaries. Rebuild bounded segments
    // from those words so clip selection and captions keep their timestamps without another provider call.
    timedSegments: timedSegments.length ? timedSegments : groupWords(data.words.filter((word) => word.word.trim()), offsetSeconds),
    timedWords,
  };
}

/** Maps OpenAI's diarized_json timed segments. This model does not return word-level timestamps. */
export function mapDiarizedResponse(raw: unknown, offsetSeconds: number): DeepgramTranscript {
  const parsed = diarizedSchema.safeParse(raw);
  if (!parsed.success) throw new ProviderError("La respuesta de transcripción con hablantes no tiene el formato esperado.", "provider_invalid_response", true);
  const data = parsed.data;
  const timedSegments = data.segments
    .filter((segment) => segment.text.trim())
    .map((segment) => ({ start: segment.start + offsetSeconds, end: segment.end + offsetSeconds, text: segment.text.trim(), ...(segment.speaker ? { speaker: segment.speaker } : {}) }));
  return { text: data.text.trim(), language: null, requestId: null, durationSeconds: data.duration ?? null, timedSegments, timedWords: [] };
}

export function audioMime(path: string) {
  if (/\.ogg$/i.test(path)) return "audio/ogg";
  if (/\.flac$/i.test(path)) return "audio/flac";
  if (/\.mp3$/i.test(path)) return "audio/mpeg";
  return "audio/wav";
}

export async function transcribeWhisperFile(provider: WhisperProvider, path: string, offsetSeconds: number, apiKey: string, model: string): Promise<DeepgramTranscript> {
  const target = ENDPOINTS[provider];
  const { size } = await stat(path);
  if (!size) throw new ProviderError("El segmento de audio está vacío.", "empty_audio", false);
  if (size > MAX_BYTES) throw new ProviderError(`${target.label} admite audios de hasta 25 MB por solicitud; reduce TRANSCRIPTION_CHUNK_SECONDS.`, "audio_chunk_too_large", false);
  const form = new FormData();
  form.append("file", await openAsBlob(path, { type: audioMime(path) }), basename(path));
  form.append("model", model);
  const diarized = provider === "openai" && /^gpt-4o-transcribe-diarize$/i.test(model);
  form.append("response_format", diarized ? "diarized_json" : "verbose_json");
  if (diarized) {
    // The API requires server-side VAD when diarizing files longer than 30 seconds.
    form.append("chunking_strategy", "auto");
  } else {
    form.append("timestamp_granularities[]", "word");
    form.append("timestamp_granularities[]", "segment");
  }
  let response: Response;
  try {
    response = await fetch(target.url, { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal: requestSignal(9 * 60 * 1000) });
  } catch {
    // A request aborted because the user paused or cancelled is not a provider failure.
    throwIfCancelled();
    throw new ProviderError(`No fue posible completar la solicitud a ${target.label} por un error de red o tiempo de espera.`, "provider_network_error", true);
  }
  if (response.status === 429) {
    const body = await response.text().catch(() => "");
    throw new ProviderError(`${target.label} limitó las solicitudes de transcripción; se esperará y se continuará.`, "provider_rate_limited", true, { retryAfterSeconds: parseRetryAfter(response.headers.get("retry-after"), body) ?? 30 });
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    let detail = body.slice(0, 240);
    try {
      const parsed = JSON.parse(body) as { error?: { message?: unknown } };
      if (typeof parsed.error?.message === "string") detail = parsed.error.message.slice(0, 240);
    } catch { /* retain bounded response text */ }
    const retryable = response.status === 408 || response.status >= 500;
    const message = response.status === 401 || response.status === 403
      ? `${target.label} rechazó la clave de API.`
      : response.status === 402 ? `${target.label} requiere saldo o un plan habilitado para usar este modelo.`
      : response.status === 404 ? `${target.label} no encontró el modelo de transcripción seleccionado.`
      : response.status === 413 ? `${target.label} rechazó el tamaño del audio; reduce TRANSCRIPTION_CHUNK_SECONDS.`
      : retryable ? `${target.label} no está disponible temporalmente; la tarea se reintentará.`
      : `${target.label} rechazó el audio o el modelo (${response.status})${detail ? `: ${detail}` : "."}`;
    throw new ProviderError(message, `${provider}_http_${response.status}`, retryable);
  }
  const body = await response.json().catch(() => null);
  return diarized ? mapDiarizedResponse(body, offsetSeconds) : mapWhisperResponse(body, offsetSeconds);
}
