// Los primeros 3 segundos de un clip deciden si alguien se queda. Esta revisión mira cómo empieza (con su transcripción,
// sin abrir el video): un saludo o una muletilla suelta, aire muerto antes de la primera palabra, o una frase que
// depende de lo anterior («eso…», «porque…»). Lo que se puede arreglar (recortar el saludo o el silencio) se arregla;
// lo demás baja un poco el puntaje.

import { OPENING_REFERENCE, type TimedSegment, type TimedWord } from "./select";

export type OpeningProblem = "greeting" | "dead_air" | "long_greeting" | "reference";
export type OpeningCheck = {
  problem: OpeningProblem | null;
  /** Where the clip should start instead (seconds), when the problem can be cut away. */
  newStart: number | null;
  /** Points to take off the score when the opening stays weak. */
  penalty: number;
};

/** A greeting or a filler said on its own: not a hook. */
const GREETING = /^(?:hola|holi|buenas(?: tardes| noches)?|buenos d[ií]as|bienvenid[oa]s?|qu[eé] tal|qu[eé] onda|hey|hello|hi|welcome|good (?:morning|evening)|ok|okay|bueno|pues|este|eh+|mm+|um+|uh+|a ver|o sea)(?![\p{L}])/iu;
/** Greetings that, opening a long sentence, still make a weak start (a filler like "bueno" can start a real hook). */
const STRICT_GREETING = /^(?:hola|holi|buenas(?: tardes| noches)?|buenos d[ií]as|bienvenid[oa]s?|hey|hello|hi|welcome|good (?:morning|evening))(?![\p{L}])/iu;

type Points = { starts: Array<{ t: number; strength: 0 | 1 | 2 }> };

/** The words spoken in [from, to): precise ones when there are word times, otherwise those of the segments that start there. */
function wordsBetween(from: number, to: number, segments: TimedSegment[], words?: TimedWord[] | null) {
  if (words?.length) return words.filter((word) => word.start >= from - 0.05 && word.start < to).map((word) => word.text.trim()).filter(Boolean);
  return segments.filter((segment) => segment.start >= from - 0.2 && segment.start < to).flatMap((segment) => segment.text.trim().split(/\s+/)).filter(Boolean);
}

export function openingCheck(range: { start: number; end: number }, inputs: { segments: TimedSegment[]; words?: TimedWord[] | null; points: Points; minSeconds: number }): OpeningCheck {
  const none: OpeningCheck = { problem: null, newStart: null, penalty: 0 };
  const { segments, words, points } = inputs;
  const firstSegment = segments.find((segment) => segment.end > range.start + 0.2 && segment.text.trim());
  if (!firstSegment) return none;
  const firstSpoken = words?.length ? words.find((word) => word.start >= range.start - 0.05)?.start : Math.max(range.start, firstSegment.start);
  if (firstSpoken === undefined) return none;
  const lead = wordsBetween(range.start, range.start + 12, segments, words).slice(0, 12);
  const opening = lead.join(" ");
  // Where the second sentence begins: the first point after the start where the speaker finished a sentence or paused.
  const next = points.starts.find((point) => point.t >= range.start + 0.6 && point.strength >= 1);
  const firstSentence = next ? wordsBetween(range.start, next.t, segments, words) : [];
  if (GREETING.test(opening) && next && firstSentence.length >= 1 && firstSentence.length <= 6 && next.t - range.start <= 5 && range.end - next.t >= inputs.minSeconds) {
    return { problem: "greeting", newStart: next.t, penalty: 0 };
  }
  if (firstSpoken - range.start >= 1.2) {
    return { problem: "dead_air", newStart: Math.max(range.start, firstSpoken - 0.3), penalty: 0 };
  }
  if (STRICT_GREETING.test(opening)) return { problem: "long_greeting", newStart: null, penalty: 3 };
  if (OPENING_REFERENCE.test(opening)) return { problem: "reference", newStart: null, penalty: 2 };
  return none;
}

export const OPENING_NOTES: Record<OpeningProblem, string> = {
  greeting: "se quitó un saludo del inicio",
  dead_air: "se quitó un silencio del inicio",
  long_greeting: "empieza con un saludo",
  reference: "empieza con una referencia a algo anterior",
};
