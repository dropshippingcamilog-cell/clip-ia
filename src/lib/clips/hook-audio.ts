// Corte limpio del adelanto con el propio audio. Las palabras con tiempos precisos solo las dan algunos proveedores de
// transcripción; con los demás (por ejemplo Whisper) los tiempos se desvían una fracción de segundo y el adelanto puede
// empezar o terminar a media palabra. El audio no depende de eso: entre palabra y palabra hay pausas, y el corte se
// mueve a la más cercana: empieza donde arranca la voz tras una pausa y termina donde la voz se apaga.

import type { HookSpan } from "@/lib/clips/hook";

/** Loudness (dB) of consecutive steps of the audio; `levels[0]` is the step that starts at `origin` seconds. */
export type Envelope = { origin: number; step: number; levels: number[] };

/** How far a cut may move to reach a pause (seconds). */
export const SNAP_RADIUS_SECONDS = 0.4;
/** The pause has to be at least this much quieter than the speech around it (dB). */
const MINIMUM_CONTRAST_DB = 10;
/** A moment counts as part of the pause while it is within this of the quietest one (dB). */
const PAUSE_BAND_DB = 5;
/** A breath of sound kept before the first word and after the last (seconds). */
const BREATH_BEFORE = 0.06;
const BREATH_AFTER = 0.1;

const round = (value: number) => Math.round(value * 1000) / 1000;

/** Loudness of mono samples (-1..1 as 16-bit integers) in steps of `step` seconds, lightly smoothed. */
export function envelopeFromSamples(samples: Int16Array, sampleRate: number, origin: number, step = 0.01): Envelope {
  const size = Math.max(1, Math.round(sampleRate * step));
  const raw: number[] = [];
  for (let from = 0; from + size <= samples.length; from += size) {
    let sum = 0;
    for (let index = from; index < from + size; index += 1) { const value = samples[index] / 32768; sum += value * value; }
    raw.push(10 * Math.log10(sum / size + 1e-10));
  }
  const levels = raw.map((_, index) => {
    const window = raw.slice(Math.max(0, index - 1), index + 2);
    return window.reduce((total, value) => total + value, 0) / window.length;
  });
  return { origin, step, levels };
}

type Pause = { from: number; to: number };

/** The pauses inside a stretch of the envelope: runs of steps near its quietest level, when that is well below the speech. */
function pausesAround(envelope: Envelope, at: number, radius: number): Pause[] {
  const first = Math.max(0, Math.floor((at - radius - envelope.origin) / envelope.step));
  const last = Math.min(envelope.levels.length - 1, Math.ceil((at + radius - envelope.origin) / envelope.step));
  if (last - first < 10) return [];
  const window = envelope.levels.slice(first, last + 1);
  const floor = Math.min(...window);
  const median = [...window].sort((a, b) => a - b)[Math.floor(window.length / 2)];
  if (median - floor < MINIMUM_CONTRAST_DB) return [];
  const pauses: Pause[] = [];
  let from = -1;
  for (let index = 0; index <= window.length; index += 1) {
    const quiet = index < window.length && window[index] <= floor + PAUSE_BAND_DB;
    if (quiet && from < 0) from = index;
    if (!quiet && from >= 0) { pauses.push({ from: first + from, to: first + index - 1 }); from = -1; }
  }
  // A "pause" of a couple of steps is a stop consonant, not a pause between words.
  return pauses.filter((pause) => (pause.to - pause.from + 1) * envelope.step >= 0.04);
}

const timeOf = (envelope: Envelope, index: number) => envelope.origin + index * envelope.step;

/** Where the hook should start: the voice coming in after the pause closest to `at`. Without a pause nearby, `at`. */
export function snapStartToSpeech(envelope: Envelope, at: number, radius = SNAP_RADIUS_SECONDS): number {
  const pauses = pausesAround(envelope, at, radius);
  if (!pauses.length) return at;
  const onset = (pause: Pause) => timeOf(envelope, pause.to + 1);
  const best = pauses.reduce((nearest, pause) => (Math.abs(onset(pause) - at) < Math.abs(onset(nearest) - at) ? pause : nearest));
  if (Math.abs(onset(best) - at) > radius) return at;
  return round(Math.max(timeOf(envelope, best.from), onset(best) - BREATH_BEFORE));
}

/** Where the hook should end: the voice going out before the pause closest to `at`. Without a pause nearby, `at`. */
export function snapEndToSpeech(envelope: Envelope, at: number, radius = SNAP_RADIUS_SECONDS): number {
  const pauses = pausesAround(envelope, at, radius);
  if (!pauses.length) return at;
  const offset = (pause: Pause) => timeOf(envelope, pause.from);
  const best = pauses.reduce((nearest, pause) => (Math.abs(offset(pause) - at) < Math.abs(offset(nearest) - at) ? pause : nearest));
  if (Math.abs(offset(best) - at) > radius) return at;
  return round(Math.min(offset(best) + BREATH_AFTER, timeOf(envelope, best.to + 1)));
}

/**
 * The hook cut at pauses: a long one first loses its beginning (the payoff is at the end), then each end moves to the
 * nearest pause. If the result would be shorter than `min`, the span is returned as it was.
 */
export function cleanHookByAudio(span: HookSpan, start: Envelope | null, end: Envelope | null, limits = { min: 1.5, max: 3.2 }): HookSpan {
  let from = span.start;
  if (span.end - from > limits.max + 0.1) from = span.end - limits.max;
  const snappedStart = start ? snapStartToSpeech(start, from) : from;
  const snappedEnd = end ? snapEndToSpeech(end, span.end) : span.end;
  const length = snappedEnd - snappedStart;
  if (length < limits.min - 0.05 || length > limits.max + 0.35) return span.end - span.start <= limits.max + 0.1 ? span : { start: round(from), end: span.end };
  return { start: round(snappedStart), end: round(snappedEnd) };
}
