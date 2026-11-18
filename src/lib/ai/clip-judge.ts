// La llamada a la IA del segundo revisor de clips (ver lib/clips/judge). Una sola petición con todos los candidatos para
// que la escala sea la misma; si el proveedor dice que es demasiado grande, se parte en dos mitades.

import { completeText } from "@/lib/ai/thumbnail-text";
import { withProviderWaits } from "@/lib/ai/rate-limit";
import type { ClipModelConfig } from "@/lib/ai/clips";
import { buildJudgePrompt, JUDGE_SYSTEM, parseJudgeReply, type JudgeClipInput, type JudgeContext, type JudgeVerdict } from "@/lib/clips/judge";
import { buildPairwisePrompt, orderFromPairwise, PAIRWISE_SYSTEM, type Finalist } from "@/lib/clips/pairwise";
import type { ModeProfileRequest } from "@/lib/clips/mode-profiles";
import { ProviderError } from "@/lib/providers/deepgram";

/** Reviews the candidates; the verdicts come back keyed by the candidates' own numbers. Throws when no reply can be read. */
export async function judgeClips(config: ClipModelConfig, clips: JudgeClipInput[], context: JudgeContext = {}, hooks: { onWait?: (seconds: number) => void | Promise<void> } = {}): Promise<Map<number, JudgeVerdict>> {
  const verdicts = new Map<number, JudgeVerdict>();
  const pending: JudgeClipInput[][] = [clips];
  while (pending.length) {
    const batch = pending.shift()!;
    const prompt = buildJudgePrompt(batch, context);
    try {
      const text = await withProviderWaits(() => completeText(config, prompt, JUDGE_SYSTEM, 220 * batch.length + 400), { onWait: (seconds) => hooks.onWait?.(seconds) });
      const parsed = parseJudgeReply(text);
      if (!parsed) throw new ProviderError("La respuesta del revisor no tiene el formato esperado.", "llm_invalid_response", false);
      for (const verdict of parsed) if (batch.some((clip) => clip.number === verdict.number)) verdicts.set(verdict.number, verdict);
    } catch (error) {
      // Too big for this provider (small free limits): the same review in two halves.
      const tooLarge = error instanceof ProviderError && (error.code === "llm_request_too_large" || error.code === "llm_http_413");
      if (!tooLarge || batch.length < 2) throw error;
      const middle = Math.ceil(batch.length / 2);
      pending.unshift(batch.slice(0, middle), batch.slice(middle));
    }
  }
  if (!verdicts.size) throw new ProviderError("El revisor no devolvió calificaciones.", "llm_invalid_response", false);
  return verdicts;
}

/**
 * Head-to-head comparison of the finalists (lib/clips/pairwise): their numbers best first, or null when the reply
 * cannot be trusted (the caller then keeps the reviewer's order).
 */
export async function comparePairwise(config: ClipModelConfig, finalists: Finalist[], mode: ModeProfileRequest, context: { sourceTitle?: string; language?: string | null } = {}, hooks: { onWait?: (seconds: number) => void | Promise<void> } = {}): Promise<number[] | null> {
  if (finalists.length < 2) return null;
  const pairs = (finalists.length * (finalists.length - 1)) / 2;
  const text = await withProviderWaits(() => completeText(config, buildPairwisePrompt(finalists, mode, context), PAIRWISE_SYSTEM, 12 * pairs + 200), { onWait: (seconds) => hooks.onWait?.(seconds) });
  return orderFromPairwise(text, finalists);
}
