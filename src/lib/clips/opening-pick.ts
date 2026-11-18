// Que el clip empiece en su mejor frase. La revisión de apertura que ya existía quita lo que estorba (un saludo, un silencio).
// Esta va un paso más: si el clip abre con una frase floja pero en sus primeros segundos hay una claramente más fuerte
// (una pregunta, una cifra, una afirmación que choca) y lo anterior era solo preámbulo, el clip empieza en esa frase.
// Es prudente a propósito: solo mueve el inicio hacia adelante, poco, y solo cuando la ganancia es clara; el resto del clip
// (y su final) queda igual. Se apaga con CLIPS_OPENING_PICK=false.

import type { TimedSegment, TimedWord } from "./select";
import { LEANS_ON_PAST, leadWords, openingStrength, type CutPointLike } from "./opening-strength";

/** How far into the clip the better opening can be. */
export const MAX_SHIFT_SECONDS = 10;
/** The skipped lead-in may not be more than this share of the clip. */
const MAX_SHIFT_SHARE = 0.3;
/** The current opening must be this weak (or weaker) before another one is looked for. */
const WEAK_BELOW = 4.5;
/** The new opening must be at least this strong, and this much better than the current one. */
const STRONG_FROM = 6.5;
const MIN_GAIN = 3;
/** Each second skipped costs a little: a close sentence beats a far one of the same strength. */
const SHIFT_COST_PER_SECOND = 0.12;

export type OpeningPick = { newStart: number; from: number; to: number };

export function pickOpening(
  range: { start: number; end: number },
  inputs: { segments: TimedSegment[]; words?: TimedWord[] | null; points: { starts: CutPointLike[] }; minSeconds: number },
): OpeningPick | null {
  const length = range.end - range.start;
  if (length <= 0) return null;
  const current = openingStrength(leadWords(range.start, inputs.segments, inputs.words).join(" "));
  if (current > WEAK_BELOW) return null;
  const latest = range.start + Math.min(MAX_SHIFT_SECONDS, length * MAX_SHIFT_SHARE);
  let best: { t: number; strength: number; net: number } | null = null;
  for (const point of inputs.points.starts) {
    // Only where a sentence starts, never in the middle of one, and leaving the clip long enough.
    if (point.strength < 1 || point.t < range.start + 0.8 || point.t > latest) continue;
    if (range.end - point.t < inputs.minSeconds - 0.01) continue;
    const words = leadWords(point.t, inputs.segments, inputs.words);
    if (words.length < 4 || LEANS_ON_PAST.test(words.join(" "))) continue;
    const strength = openingStrength(words.join(" "));
    const net = strength - (point.t - range.start) * SHIFT_COST_PER_SECOND;
    if (!best || net > best.net) best = { t: point.t, strength, net };
  }
  if (!best || best.strength < STRONG_FROM || best.strength - current < MIN_GAIN) return null;
  // Start on the detected word/sentence boundary. A 50 ms lead-in intersects the previous transcript segment,
  // making the reviewer read setup that the rendered clip no longer contains.
  return { newStart: Math.max(range.start, best.t), from: current, to: best.strength };
}
