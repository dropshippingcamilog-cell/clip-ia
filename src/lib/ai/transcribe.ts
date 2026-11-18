import { ProviderError, transcribeDeepgramFile } from "@/lib/providers/deepgram";
import { transcribeWhisperFile } from "@/lib/ai/whisper";
import type { ProviderId } from "@/lib/ai/catalog";

/** Transcribes one audio file with the configured provider (Deepgram or Whisper on OpenAI/Groq). */
export function transcribeWith(ai: { provider: ProviderId; model: string; apiKey: string }, path: string, offsetSeconds: number) {
  if (ai.provider === "deepgram") return transcribeDeepgramFile(path, offsetSeconds, ai.apiKey, ai.model);
  if (ai.provider === "openai" || ai.provider === "groq") return transcribeWhisperFile(ai.provider, path, offsetSeconds, ai.apiKey, ai.model);
  throw new ProviderError("El proveedor elegido no admite transcripción.", "provider_unsupported", false);
}
