import { createReadStream } from "node:fs";
import { requestSignal, throwIfCancelled } from "@/lib/cancellation";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { z } from "zod";

const wordSchema = z.object({
  start: z.number().finite().nonnegative(),
  end: z.number().finite().positive(),
  word: z.string(),
  punctuated_word: z.string().optional(),
  speaker: z.number().int().nonnegative().optional(),
}).passthrough();

const utteranceSchema = z.object({
  start: z.number().finite().nonnegative(),
  end: z.number().finite().positive(),
  transcript: z.string(),
  speaker: z.number().int().nonnegative().optional(),
}).passthrough();

const deepgramResponseSchema = z.object({
  metadata: z.object({ request_id: z.string().optional(), duration: z.number().optional() }).passthrough(),
  results: z.object({
    channels: z.array(z.object({
      detected_language: z.string().optional(),
      alternatives: z.array(z.object({
        transcript: z.string(),
        words: z.array(wordSchema).default([]),
      }).passthrough()).default([]),
    }).passthrough()),
    utterances: z.array(utteranceSchema).optional(),
  }).passthrough(),
}).passthrough();

export type TimedSegment = { start: number; end: number; text: string; speaker?: string };
export type TimedWord = { start: number; end: number; text: string; speaker?: string };
export type DeepgramTranscript = { text: string; language: string | null; requestId: string | null; durationSeconds: number | null; timedSegments: TimedSegment[]; timedWords: TimedWord[] };

type ProviderErrorExtra = {
  /** Seconds the provider asked us to wait (rate limits). */
  retryAfterSeconds?: number;
  /** For "request too large": how many parts the input should be split into to fit. */
  suggestedParts?: number;
  /** Output tokens per minute the account allows (e.g. Groq free tier), so replies can be capped to fit. */
  outputTokenLimit?: number;
  /** What the provider itself said about a rejected request. Goes to the worker log only (never shown to the user). */
  detail?: string;
};

/** The provider's own words about a failure, cut to a size that fits one log line. */
export const providerDetail = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 600);

export class ProviderError extends Error {
  readonly retryAfterSeconds?: number;
  readonly suggestedParts?: number;
  readonly outputTokenLimit?: number;
  readonly detail?: string;
  constructor(message: string, readonly code: string, readonly retryable: boolean, extra: ProviderErrorExtra = {}) {
    super(message);
    this.name = "ProviderError";
    this.retryAfterSeconds = extra.retryAfterSeconds;
    this.suggestedParts = extra.suggestedParts;
    this.outputTokenLimit = extra.outputTokenLimit;
    this.detail = extra.detail;
  }
}

/** Reads how long to wait from a Retry-After header or from messages like "try again in 1m23.5s" / "retryDelay": "35s". */
export function parseRetryAfter(header: string | null | undefined, body = ""): number | undefined {
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  }
  const text = /try again in\s+(?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/i.exec(body);
  if (text && (text[1] || text[2] || text[3])) return Math.ceil(Number(text[1] ?? 0) * 3600 + Number(text[2] ?? 0) * 60 + Number(text[3] ?? 0));
  const delay = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(body);
  if (delay) return Math.ceil(Number(delay[1]));
  return undefined;
}

export function groupWords(words: Array<z.infer<typeof wordSchema>>, offsetSeconds = 0): TimedSegment[] {
  const segments: TimedSegment[] = [];
  let group: z.infer<typeof wordSchema>[] = [];
  function flush() {
    if (!group.length) return;
    const first = group[0];
    const last = group[group.length - 1];
    const text = group.map((word) => word.punctuated_word ?? word.word).join(" ").trim();
    const segment: TimedSegment = {
      start: first.start + offsetSeconds,
      end: last.end + offsetSeconds,
      text,
      ...(first.speaker !== undefined ? { speaker: `speaker_${first.speaker}` } : {}),
    };
    segments.push(segment);
    group = [];
  }

  for (const word of words) {
    if (group.length && group[0].speaker !== word.speaker) flush();
    group.push(word);
    const visibleWord = word.punctuated_word ?? word.word;
    if (/[.!?][”’"')\]]*$/.test(visibleWord) || group.length >= 15) flush();
  }
  flush();
  return segments;
}

export function toTimedWords(words: Array<z.infer<typeof wordSchema>>, offsetSeconds = 0): TimedWord[] {
  return words.map((word) => ({
    start: word.start + offsetSeconds,
    end: word.end + offsetSeconds,
    text: word.punctuated_word ?? word.word,
    ...(word.speaker !== undefined ? { speaker: `speaker_${word.speaker}` } : {}),
  }));
}

export async function transcribeDeepgramFile(path: string, offsetSeconds: number, apiKey: string, model = process.env.TRANSCRIPTION_MODEL ?? "nova-3"): Promise<DeepgramTranscript> {
  if (!apiKey) throw new ProviderError("Falta la clave de Deepgram en el trabajador.", "provider_not_configured", false);
  if (!/^[a-z0-9-]{2,64}$/i.test(model)) throw new ProviderError("El modelo de transcripción configurado no es válido.", "provider_configuration_invalid", false);
  const region = process.env.DEEPGRAM_REGION === "eu" ? "https://api.eu.deepgram.com" : "https://api.deepgram.com";
  const query = new URLSearchParams({ model, smart_format: "true", punctuate: "true", filler_words: "true", detect_language: "true", diarize_model: "latest", utterances: "true" });
  const fileSize = (await stat(path)).size;
  if (!fileSize) throw new ProviderError("El segmento de audio está vacío.", "empty_audio", false);
  const body = Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>;
  const requestOptions: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { Authorization: `Token ${apiKey}`, "Content-Type": /\.ogg$/i.test(path) ? "audio/ogg" : "audio/wav", "Content-Length": String(fileSize) },
    body,
    duplex: "half",
    signal: requestSignal(9 * 60 * 1000),
  };
  let response: Response;
  try {
    response = await fetch(`${region}/v1/listen?${query.toString()}`, requestOptions);
  } catch {
    // A request aborted because the user paused or cancelled is not a provider failure.
    throwIfCancelled();
    throw new ProviderError("No fue posible completar la solicitud a Deepgram por un error de red o tiempo de espera.", "provider_network_error", true);
  }
  if (!response.ok) {
    const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    const body = await response.text().catch(() => "");
    throw new ProviderError(
      response.status === 429 ? "Deepgram limitó las solicitudes; se esperará y se continuará." : retryable ? "Deepgram no está disponible temporalmente; la tarea se reintentará." : "Deepgram rechazó el audio o la configuración de transcripción.",
      response.status === 429 ? "provider_rate_limited" : `deepgram_http_${response.status}`,
      retryable,
      { retryAfterSeconds: response.status === 429 ? parseRetryAfter(response.headers.get("retry-after"), body) ?? 30 : undefined },
    );
  }

  let raw: unknown;
  try { raw = await response.json(); }
  catch { throw new ProviderError("Deepgram devolvió una respuesta no válida.", "provider_invalid_response", true); }
  const parsed = deepgramResponseSchema.safeParse(raw);
  if (!parsed.success) throw new ProviderError("La respuesta de Deepgram no coincide con el formato esperado.", "provider_invalid_response", true);

  const firstChannel = parsed.data.results.channels[0];
  const firstAlternative = firstChannel?.alternatives[0];
  if (!firstAlternative) throw new ProviderError("Deepgram no devolvió un canal de transcripción.", "provider_empty_response", true);
  const providerUtterances = parsed.data.results.utterances ?? [];
  const usableUtterances = providerUtterances.filter((item) => item.transcript.trim());
  const timedSegments = usableUtterances.length
    ? usableUtterances.map((item) => ({ start: item.start + offsetSeconds, end: item.end + offsetSeconds, text: item.transcript, ...(item.speaker !== undefined ? { speaker: `speaker_${item.speaker}` } : {}) }))
    : groupWords(firstAlternative.words, offsetSeconds);

  return {
    text: firstAlternative.transcript,
    language: firstChannel.detected_language ?? null,
    requestId: parsed.data.metadata.request_id ?? null,
    durationSeconds: parsed.data.metadata.duration ?? null,
    timedSegments,
    timedWords: toTimedWords(firstAlternative.words, offsetSeconds),
  };
}
