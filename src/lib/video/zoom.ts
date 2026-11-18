// Automatic punch-ins keep conversation steady: one subtle push-in on a natural phrase break, then hold it.

export const PUNCH_IN_ZOOM = 1.08;
export const PUNCH_IN_TRANSITION_SECONDS = 0.35;
/** Short clips keep a single framing; longer clips get at most one automatic push-in. */
const MIN_CLIP = 18;
const MIN_WIDE_HOLD = 5;
const MIN_CLOSE_HOLD = 4;

type Word = { start: number; end: number; text: string };
export type ZoomSpan = { start: number; end: number };

/** One clip-relative push-in at most, selected from a sentence end or a clear pause. */
export function planPunchIns(words: Word[], duration: number): ZoomSpan[] {
  if (duration < MIN_CLIP || words.length < 4) return [];
  const sorted = [...words].sort((a, b) => a.start - b.start);
  const target = duration * 0.36;
  const earliest = Math.max(MIN_WIDE_HOLD, duration * 0.2);
  let best: { t: number; score: number } | null = null;

  for (let index = 1; index < sorted.length; index += 1) {
    const word = sorted[index];
    const previous = sorted[index - 1];
    const pause = Math.max(0, word.start - previous.end);
    const sentenceEnd = /[.!?]["')\]]*$/.test(previous.text.trim());
    const emphaticEnd = /[!?]["')\]]*$/.test(previous.text.trim());
    if ((!sentenceEnd && pause < 0.75) || word.start < earliest || duration - word.start < MIN_CLOSE_HOLD) continue;

    // Prefer emphatic punctuation and longer pauses, with a gentle preference for the first third of the clip.
    const score = Math.min(pause, 1.5) * 1.5 + (emphaticEnd ? 0.7 : sentenceEnd ? 0.35 : 0) - Math.abs(word.start - target) / duration;
    if (!best || score > best.score) best = { t: word.start, score };
  }

  return best ? [{ start: round(best.t), end: round(duration) }] : [];
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/** FFmpeg zoompan expression: ease into the closer framing, then hold it through the end of the clip. */
export function punchInZoomExpression(span: ZoomSpan) {
  const start = round(span.start);
  const progress = `min(1,max(0,(time-${start})/${PUNCH_IN_TRANSITION_SECONDS}))`;
  return `if(lt(time,${start}),1,1+${(PUNCH_IN_ZOOM - 1).toFixed(2)}*(${progress})*(${progress})*(3-2*(${progress})))`;
}
