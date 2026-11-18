// «Se entiende solo». Un clip bueno dentro del video largo puede no entenderse fuera de él: abre con «como te decía…», «eso
// que mencionamos», o con un «él»/«ella» de quien aún no se ha hablado. Esta revisión mira cómo abre (con su transcripción,
// sin abrir el video). Si depende de lo anterior, intenta empezar una o dos frases antes, donde se presenta de qué o de quién
// se habla, siempre que el clip no se pase de su duración máxima. Si no se puede arreglar, baja un poco el puntaje.
// Lo que ya revisaba la apertura (una referencia al empezar) sigue igual: aquí solo se añade el arreglo y las frases que
// miran atrás. Se apaga con CLIPS_STANDALONE_CHECK=false.

import { OPENING_REFERENCE, type TimedSegment, type TimedWord } from "./select";
import { LEANS_ON_PAST, leadWords, type CutPointLike } from "./opening-strength";

export type StandaloneProblem = "looks_back" | "unintroduced";
export type StandaloneCheck = {
  problem: StandaloneProblem | null;
  /** Where the clip should start instead (seconds), when an earlier sentence introduces the subject. */
  newStart: number | null;
  /** Points to take off the score when it cannot be fixed. */
  penalty: number;
};

/** Phrases that point back to something said before the clip (Spanish and English). */
const LOOKS_BACK = /\b(?:como (?:te |les |ya )?(?:dije|dec[ií]a|coment[eé]|mencion[eé]|mencionamos|dijimos|vimos|explic[ao]|hablamos)|lo que (?:te |les )?(?:dije|dec[ií]a|coment[eé]|mencion[eé]|hablamos|vimos)|(?:el|la) (?:otro|otra) (?:d[ií]a|vez)|(?:lo|la|el|los|las) (?:de )?(?:antes|anterior(?:es)?)|ya (?:te )?(?:lo )?(?:dije|expliqu[eé]|cont[eé])|volviendo (?:a|con)|regresando (?:a|con)|como (?:dec[ií]amos|ve[ií]amos)|as (?:i|we) (?:said|mentioned|discussed|talked about|saw|explained)|like (?:i|we) (?:said|mentioned|talked about)|(?:what|the (?:thing|one)) (?:i|we) (?:said|mentioned|talked about|discussed)|going back to|back to (?:what|the)|remember (?:when|what|that)|as (?:you|we) (?:saw|know|just)|earlier (?:i|we)|that (?:thing|one) (?:i|we)|the (?:previous|last) (?:one|point|question))(?![\p{L}])/iu;
/** A subject that stands alone at the start, with nothing before it to say who it is. */
const BARE_SUBJECT = /^(?:y\s+)?(?:pero\s+)?(?:[eé]l|ella|ellos|ellas|eso|esa|ese|aquello|por eso|he|she|they|him|her|them|it|that|those|ese tipo|esa chica|that guy|this guy|that girl|these guys|those guys)(?![\p{L}])/iu;

const LOOKBACK_SECONDS = 14;
const MAX_STEPS = 3;
/** The first sentence or two, where a back-reference matters. */
const OPENING_SECONDS = 6;

const openingText = (from: number, segments: TimedSegment[], words?: TimedWord[] | null) => leadWords(from, segments, words, OPENING_SECONDS, 22).join(" ");
const dependent = (text: string) => LOOKS_BACK.test(text) || BARE_SUBJECT.test(text);
const greeting = /^(?:hola|holi|buenas|buenos d[ií]as|bienvenid|hey|hello|hi\b|welcome|ok\b|okay|bueno\b|pues\b|este\b|eh+\b|mm+\b|um+\b|uh+\b|a ver\b|o sea\b)/i;

export function standaloneCheck(
  range: { start: number; end: number },
  inputs: { segments: TimedSegment[]; words?: TimedWord[] | null; points: { starts: CutPointLike[] }; maxSeconds: number },
): StandaloneCheck {
  const none: StandaloneCheck = { problem: null, newStart: null, penalty: 0 };
  const opening = openingText(range.start, inputs.segments, inputs.words);
  if (!opening) return none;
  const looksBack = LOOKS_BACK.test(opening);
  const bare = BARE_SUBJECT.test(opening);
  if (!looksBack && !bare) return none;
  const problem: StandaloneProblem = looksBack ? "looks_back" : "unintroduced";
  // A start that leans on the past: try the sentence before, then the one before that.
  const earlier = inputs.points.starts
    .filter((point) => point.strength >= 1 && point.t < range.start - 0.5 && point.t >= range.start - LOOKBACK_SECONDS && point.t >= 0)
    .sort((a, b) => b.t - a.t)
    .slice(0, MAX_STEPS * 4);
  for (const point of earlier) {
    if (range.end - point.t > inputs.maxSeconds + 0.5) continue;
    // Only that sentence: the ones after it are the clip's own opening, which is what looks back.
    const sentenceEnd = inputs.points.starts.find((other) => other.t > point.t + 0.5 && other.strength >= 1)?.t ?? point.t + OPENING_SECONDS;
    const text = leadWords(point.t, inputs.segments, inputs.words, Math.min(OPENING_SECONDS, sentenceEnd - point.t), 22).join(" ");
    // The new start must itself stand on its own: not a greeting, not another look back.
    if (!text || greeting.test(text) || dependent(text) || LEANS_ON_PAST.test(text)) continue;
    if (text.split(/\s+/).length < 4) continue;
    return { problem, newStart: Math.max(0, point.t - 0.05), penalty: 0 };
  }
  // A plain reference word at the start is already penalised by the opening check; only what it does not catch costs points here.
  return { problem, newStart: null, penalty: looksBack ? 3 : OPENING_REFERENCE.test(opening) ? 0 : 2 };
}

export const STANDALONE_NOTES: Record<StandaloneProblem, string> = {
  looks_back: "menciona algo dicho antes del clip",
  unintroduced: "habla de alguien sin presentarlo",
};
