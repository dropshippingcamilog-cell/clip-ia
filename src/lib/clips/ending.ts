// Un clip debe terminar donde se cierra la idea. Esta revisión mira cómo termina (con su transcripción, sin abrir el
// video): una frase que se corta a la mitad («…lo que es» / «sin formarte…»), o que la siguiente línea continúa
// («porque…», «pero…»). Si hay un cierre cerca, el final se mueve hasta allí (adelante hasta 12 s, o atrás hasta 8 s);
// si no lo hay, el clip baja un poco el puntaje. Funciona con la puntuación y las pausas de la transcripción.

import type { TimedSegment, TimedWord } from "./select";

export type EndingProblem = "open";
export type EndingCheck = {
  problem: EndingProblem | null;
  /** Where the clip should end instead (seconds), when a close was found. */
  newEnd: number | null;
  /** Points to take off the score when the ending stays open. */
  penalty: number;
};

/** How far a close is looked for after the proposed end, and before it. */
export const ENDING_LOOK_AHEAD_SECONDS = 12;
export const ENDING_LOOK_BACK_SECONDS = 8;
/** Points taken off a clip that ends open and cannot be closed. */
export const ENDING_PENALTY = 3;

const TERMINAL = /[.!?…]["»”’')\]]*$/;
const SOFT_STOP = /[,:;—–-]["»”’')\]]*$/;
/** A word that cannot end a thought: the sentence goes on after it. */
const DANGLING = new Set(("de del la el los las un una unos unas que y e o u a al en con por para sin sobre como pero porque si se me te lo le mi tu su es era fue son muy más ni cuando donde aunque " +
  "the a an of to and but or in on at with for that which is are was because if when where as my your his her their").split(" "));
/** A word that begins a clause leaning on the one before. */
const CONTINUER = new Set("y e o u pero porque entonces sino aunque que pues así como cuando donde mientras ni and but because so which then while although".split(" "));

type Flat = { text: string; start: number; end: number };
type Grade = "closed" | "soft" | "open";

const norm = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");

/** Every word with its time: the precise ones when there are word times, otherwise spread across their segment. */
function flatten(segments: TimedSegment[], words: TimedWord[] | null | undefined): Flat[] {
  if (words?.length) return words.filter((word) => word.text.trim()).map((word) => ({ text: word.text.trim(), start: word.start, end: word.end }));
  return segments.flatMap((segment) => {
    const parts = segment.text.trim().split(/\s+/).filter(Boolean);
    const span = Math.max(0.01, segment.end - segment.start);
    return parts.map((text, index) => ({ text, start: segment.start + (span * index) / parts.length, end: segment.start + (span * (index + 1)) / parts.length }));
  });
}

/** Whether the thought is finished after word `index`. */
function grade(flat: Flat[], index: number, lowercaseMeansOpen: boolean, precise = false): Grade {
  const word = flat[index];
  const next = flat[index + 1];
  const pause = next ? next.start - word.end : Number.POSITIVE_INFINITY;
  if (TERMINAL.test(word.text)) return "closed";
  if (pause >= 1.2) return "closed";
  const last = norm(word.text);
  const first = next ? norm(next.text) : "";
  if (SOFT_STOP.test(word.text) || DANGLING.has(last) || CONTINUER.has(first)) return "open";
  if (lowercaseMeansOpen && next && /^\p{Ll}/u.test(next.text) && pause < 0.7) return "open";
  // Precise word times: speech that runs straight on into the next word was cut in the middle of the sentence.
  if (precise && next && pause < 0.3) return "open";
  return "soft";
}

export function endingCheck(range: { start: number; end: number }, inputs: { segments: TimedSegment[]; words?: TimedWord[] | null; minSeconds: number; maxSeconds: number; mediaDuration?: number | null }): EndingCheck {
  const none: EndingCheck = { problem: null, newEnd: null, penalty: 0 };
  const flat = flatten(inputs.segments, inputs.words);
  if (flat.length < 4) return none;
  const punctuated = inputs.words?.length
    ? flat.filter((word) => TERMINAL.test(word.text)).length / flat.length > 0.03
    : inputs.segments.filter((segment) => TERMINAL.test(segment.text.trim())).length / Math.max(1, inputs.segments.length) >= 0.6;
  let at = -1;
  for (let index = 0; index < flat.length; index += 1) if (flat[index].start >= range.start - 0.05 && flat[index].end <= range.end + 0.1) at = index;
  if (at < 0 || flat[at].start < range.start) return none;
  const precise = Boolean(inputs.words?.length);
  // Line-based transcript: an end inside a line that goes on for more than half a second cuts that line in two.
  const insideLine = !precise && inputs.segments.some((segment) => segment.start < range.end - 0.2 && segment.end > range.end + 0.6 && segment.start >= range.start - 0.05);
  const here = grade(flat, at, punctuated, precise);
  if (here === "closed" || (here === "soft" && !insideLine)) return none;
  // Where the transcript carries no punctuation at all (a stretch Whisper left bare) a close cannot be told: leave the clip as it is.
  const nearby = flat.filter((word) => word.end >= range.end - 15 && word.start <= range.end + 15);
  if (!nearby.some((word) => TERMINAL.test(word.text)) && !nearby.some((word, index) => index + 1 < nearby.length && nearby[index + 1].start - word.end >= 1.2)) return none;

  const limit = Math.min(range.start + inputs.maxSeconds, inputs.mediaDuration ?? Number.POSITIVE_INFINITY);
  const closeAt = (index: number) => {
    const next = flat[index + 1];
    // A short tail keeps the last word's reaction without swallowing the next thought.
    const tail = Math.max(0, Math.min(0.4, next ? next.start - flat[index].end - 0.03 : 0.4, limit - flat[index].end));
    return Math.round((flat[index].end + tail) * 1000) / 1000;
  };
  // Forward: the first place the thought is closed, if it fits.
  for (let index = at + 1; index < flat.length && flat[index].end <= Math.min(range.end + ENDING_LOOK_AHEAD_SECONDS, limit); index += 1) {
    if (grade(flat, index, punctuated, precise) === "closed") return { problem: "open", newEnd: closeAt(index), penalty: 0 };
  }
  // Backward: the last place before it where a thought was closed, if the clip stays long enough.
  for (let index = at - 1; index >= 0 && flat[index].end >= range.end - ENDING_LOOK_BACK_SECONDS; index -= 1) {
    if (flat[index].end - range.start < inputs.minSeconds * 0.9) break;
    if (grade(flat, index, punctuated, precise) === "closed") return { problem: "open", newEnd: closeAt(index), penalty: 0 };
  }
  return { problem: "open", newEnd: null, penalty: ENDING_PENALTY };
}

export const ENDING_NOTES: Record<EndingProblem, string> = {
  open: "termina sin cerrar la idea",
};
