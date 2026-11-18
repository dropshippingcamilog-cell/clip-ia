// Señales medidas de momento viral, para la comparación por parejas (lib/clips/pairwise). No cambian la nota ni cuántos
// clips pasan: son pruebas que la IA tiene en cuenta al decidir cuál de dos finalistas funcionaría mejor.
//  - Discusión: varias personas que se quitan la palabra en poco tiempo (según los hablantes de la transcripción).
//  - Pausa antes del remate: un silencio claro en la parte final, seguido de la frase que resuelve.
//  - Encuadre vertical: si en el momento se ve una cara de buen tamaño (en los modos en que hace falta verla).

import type { TimedSegment, TimedWord } from "./select";
import type { FramingNeed } from "./mode-profiles";

type Range = { start: number; end: number };

/** Speaker changes per minute from which a stretch reads as a lively exchange or argument. */
const FAST_TURNS_PER_MINUTE = 8;
/** A silence at least this long in the last part of the clip, followed by speech, is a dramatic pause. */
const PAUSE_SECONDS = 0.8;

export function turnTakingEvidence(range: Range, segments: TimedSegment[]): string | null {
  const inside = segments.filter((segment) => segment.end > range.start && segment.start < range.end && segment.speaker).sort((a, b) => a.start - b.start);
  if (new Set(inside.map((segment) => segment.speaker)).size < 2) return null;
  let changes = 0;
  for (let index = 1; index < inside.length; index += 1) if (inside[index].speaker !== inside[index - 1].speaker) changes += 1;
  const minutes = Math.max(0.25, (range.end - range.start) / 60);
  return changes >= 3 && changes / minutes >= FAST_TURNS_PER_MINUTE ? "several people take the word quickly (a lively exchange or argument)" : null;
}

export function pauseBeforePayoffEvidence(range: Range, segments: TimedSegment[], words: TimedWord[] | null = null): string | null {
  const units = (words?.length ? words : segments).filter((unit) => unit.end > range.start && unit.start < range.end).sort((a, b) => a.start - b.start);
  const from = range.start + (range.end - range.start) * 0.55;
  for (let index = 1; index < units.length; index += 1) {
    const gap = units[index].start - units[index - 1].end;
    if (units[index - 1].end >= from && gap >= PAUSE_SECONDS && units[index].start < range.end - 0.5) return "a clear pause just before the closing line (a beat before the payoff)";
  }
  return null;
}

/** Framing needs that are about seeing a face in the vertical crop. */
const FACE_NEEDS = new Set<FramingNeed>(["speaker", "street", "webcam", "gesture", "singer"]);
/** A face at least this wide (share of the source width) reads well in a 9:16 crop of a 16:9 source. */
const MIN_FACE_WIDTH = 0.035;

/**
 * How the moment will look in vertical, from a short face scan of it: share of samples with a clear face of a usable
 * size. Null when the mode does not need a face or there are no samples.
 */
export function framabilityEvidence(need: FramingNeed, samples: Array<Array<{ x1: number; x2: number; score: number }>>): { share: number; evidence: string | null } | null {
  if (!FACE_NEEDS.has(need) || !samples.length) return null;
  const visible = samples.filter((faces) => faces.some((face) => face.score >= 0.6 && face.x2 - face.x1 >= MIN_FACE_WIDTH)).length;
  const share = visible / samples.length;
  const evidence = share >= 0.8
    ? "in vertical the person is clearly visible (a face of good size most of the time)"
    : share <= 0.35
      ? "in vertical it will look poor: a usable face is rarely visible in this moment"
      : null;
  return { share, evidence };
}
