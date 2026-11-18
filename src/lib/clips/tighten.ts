// Tighter clips: long pauses are shortened and pure filler sounds ("eh", "em", "mmm", "uh", "um") are cut, like
// a short-form editor would. Only precise word timings are used; times are clip-relative seconds.

type Word = { start: number; end: number; text: string };
export type KeepSpan = { start: number; end: number };
export type TightCut = { keep: KeepSpan[]; outputDuration: number; removedSeconds: number; pauses: number; fillers: number };

/** Sounds with no meaning of their own. Words like "este" or "o sea" can carry meaning and are kept. */
const FILLER = /^(e+h+|e+m+|m{2,}|h?m{2,}|u+h+|u+m+|a+h+|hmm+|ehm+|erm+)[.,!?…]*$/i;
/** A pause longer than this is shortened… */
const LONG_PAUSE = 0.8;
/** …keeping this much after the last word and before the next, so speech never sounds clipped. */
const KEEP_AFTER = 0.2;
const KEEP_BEFORE = 0.15;
/** Below this much in total, cutting is not worth a visible jump. */
const MIN_SAVING = 0.5;

export const isFiller = (text: string) => FILLER.test(text.trim());

/** Room left around speech the transcript missed (a quiet word, a mumble) when a pause is cut around it. */
const VOICED_MARGIN = 0.15;

/** `span` without the parts within VOICED_MARGIN of `voiced`. */
function withoutVoiced(span: KeepSpan, voiced: KeepSpan[]): KeepSpan[] {
  let parts = [span];
  for (const voice of voiced) {
    const from = voice.start - VOICED_MARGIN;
    const to = voice.end + VOICED_MARGIN;
    parts = parts.flatMap((part) => to <= part.start || from >= part.end ? [part] : [{ start: part.start, end: from }, { start: to, end: part.end }].filter((piece) => piece.end - piece.start >= 0.3));
  }
  return parts;
}

/**
 * What to keep of a clip of `duration` seconds, or null when there is nothing worth cutting. `voiced` (clip-relative,
 * from the voice activity model) is speech the transcript may have missed: pauses are never cut through it.
 */
export function planTightCut(words: Word[], duration: number, voiced: KeepSpan[] = []): TightCut | null {
  const sorted = [...words].filter((word) => word.end > word.start).sort((a, b) => a.start - b.start);
  if (sorted.length < 3 || duration <= 0) return null;
  const removed: KeepSpan[] = [];
  let fillers = 0;
  let pauses = 0;
  const spoken = sorted.filter((word) => {
    if (!isFiller(word.text)) return true;
    removed.push({ start: word.start, end: word.end });
    fillers += 1;
    return false;
  });
  if (!spoken.length) return null;
  // Dead air before the first word.
  if (spoken[0].start > KEEP_BEFORE + 0.25) removed.push(...withoutVoiced({ start: 0, end: spoken[0].start - KEEP_BEFORE }, voiced));
  for (let index = 1; index < spoken.length; index += 1) {
    const gapStart = spoken[index - 1].end;
    const gapEnd = spoken[index].start;
    if (gapEnd - gapStart > LONG_PAUSE) {
      const silent = withoutVoiced({ start: gapStart + KEEP_AFTER, end: gapEnd - KEEP_BEFORE }, voiced);
      removed.push(...silent);
      if (silent.length) pauses += 1;
    }
  }
  // The end is left alone: the reaction after the payoff belongs to the clip.
  const merged = removed
    .map((span) => ({ start: Math.max(0, span.start), end: Math.min(duration, span.end) }))
    .filter((span) => span.end > span.start)
    .sort((a, b) => a.start - b.start)
    .reduce<KeepSpan[]>((all, span) => {
      const last = all[all.length - 1];
      if (last && span.start <= last.end + 0.05) last.end = Math.max(last.end, span.end);
      else all.push({ ...span });
      return all;
    }, []);
  const keep: KeepSpan[] = [];
  let cursor = 0;
  for (const span of merged) {
    if (span.start - cursor >= 0.08) keep.push({ start: cursor, end: span.start });
    cursor = span.end;
  }
  if (duration - cursor >= 0.08) keep.push({ start: cursor, end: duration });
  const outputDuration = keep.reduce((total, span) => total + span.end - span.start, 0);
  const removedSeconds = duration - outputDuration;
  if (removedSeconds < MIN_SAVING || !keep.length) return null;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return { keep: keep.map((span) => ({ start: round(span.start), end: round(span.end) })), outputDuration: round(outputDuration), removedSeconds: round(removedSeconds), pauses, fillers };
}

/** FFmpeg select/aselect expression keeping only the spans (clip-relative seconds). */
export function keepExpression(keep: KeepSpan[]) {
  return keep.map((span) => `between(t,${span.start},${span.end})`).join("+");
}

/** Time in the original clip for a time in the tightened output. */
export function sourceTimeFor(outputTime: number, keep: KeepSpan[]) {
  let elapsed = 0;
  for (const span of keep) {
    const length = span.end - span.start;
    if (outputTime <= elapsed + length) return span.start + (outputTime - elapsed);
    elapsed += length;
  }
  return keep.length ? keep[keep.length - 1].end : outputTime;
}
