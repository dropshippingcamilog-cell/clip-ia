// Qué tan fuerte abre una frase. Los primeros segundos deciden si alguien se queda, y lo que más retiene al empezar es lo
// mismo en casi cualquier tema: una pregunta, una cifra, una afirmación que choca, hablarle directo a quien mira, una orden
// («mira», «olvida»). Lo que menos: un saludo, una muletilla o una frase que depende de lo anterior. Aquí se puntúa una
// frase de 0 a 10 (3 = una frase normal) con esas pistas, en español e inglés. No usa IA ni el video: solo el texto.

import type { TimedSegment, TimedWord } from "./select";

export type CutPointLike = { t: number; strength: 0 | 1 | 2 };

/** Phrases that open a question even when the transcript has no question mark. */
const QUESTION_STEM = /^(?:sab[ií]as|alguna vez|y si|what if|did you|do you|have you|are you|can you|would you|ever)\b/i;
/**
 * A question word at the start is only a weak hint: with no question mark "como", "que" or "when" are as often connectors
 * ("como te decía…"). Spanish ones count only when accented, the way they are written in a question.
 */
const WH_WORD = /^(?:qué|por qué|cómo|cuándo|cuál(?:es)?|quién(?:es)?|dónde|cuánt[oa]s?)(?![\p{L}])/iu;
const WH_WORD_EN = /^(?:what|why|how|when|which|who|where)\b/i;
const NUMBER = /\d|[%$€£]|\b(?:cien|mil|millones?|million|billion|thousand|hundred)\b/i;
const POWER_WORDS = /\b(?:nunca|jam[aá]s|siempre|secreto|error(?:es)?|mentira|verdad|nadie|peor|mejor|incre[ií]ble|loco|locura|cuidado|peligro|gratis|imposible|never|always|secret|mistakes?|lie|truth|nobody|worst|best|insane|crazy|warning|dangerous|impossible|shocking|biggest)\b/i;
const ADDRESS = /\b(?:t[uú]|tu|tus|te|ti|usted|ustedes|vos|you|your|you're|youre)(?![\p{L}])/iu;
const IMPERATIVE = /^(?:mira|mire|miren|escucha|escuchen|f[ií]jate|presta|para|olvida|deja de|no te|no lo|imagina|piensa|ojo|look|listen|watch|stop|forget|don't|dont|imagine|picture|think about|never)\b/i;
const CONTRAST = /\b(?:pero|sin embargo|aunque|en cambio|but|however|yet|except|although)\b/i;
/** A greeting or a filler said on its own is not a hook. */
const FILLER_START = /^(?:hola|holi|buenas(?: tardes| noches)?|buenos d[ií]as|bienvenid[oa]s?|qu[eé] tal|qu[eé] onda|hey|hello|hi|welcome|good (?:morning|evening)|ok|okay|bueno|pues|este|eh+|mm+|um+|uh+|a ver|o sea|so|well|like)(?![\p{L}])/iu;

/**
 * A start that leans on what was said before: a connector or a pronoun with nobody named yet. (The opening check's own list
 * also holds articles such as "la" and "los", which start many ordinary sentences; this one does not.)
 */
export const LEANS_ON_PAST = /^(?:y\s+|pero\s+)?(?:eso|esa|ese|aquello|[eé]l|ella|ellos|ellas|ah[ií]|all[ií]|por eso|por lo tanto|entonces|porque|aunque|sin embargo|as[ií] que|that|it|he|she|they|those|these|because|although|however|so|exactly|right)(?![\p{L}])/iu;

const LEAD_WORDS = 16;

/** The words spoken from `from` on, up to `seconds` later and at most `limit` of them. */
export function leadWords(from: number, segments: TimedSegment[], words: TimedWord[] | null | undefined, seconds = 7, limit = LEAD_WORDS) {
  if (words?.length) return words.filter((word) => word.start >= from - 0.05 && word.start < from + seconds).map((word) => word.text.trim()).filter(Boolean).slice(0, limit);
  return segments.filter((segment) => segment.start >= from - 0.2 && segment.start < from + seconds).flatMap((segment) => segment.text.trim().split(/\s+/)).filter(Boolean).slice(0, limit);
}

/** How strong a spoken opening is, 0-10. A plain statement is 3. */
export function openingStrength(text: string): number {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return 0;
  // Only the first sentence counts: what follows it is not the opening.
  const sentence = clean.match(/^[^.!?…]*[.!?…]?/)?.[0].trim() || clean;
  const wordCount = sentence.split(/\s+/).filter(Boolean).length;
  let score = 3;
  if (/[?¿]/.test(sentence) || QUESTION_STEM.test(sentence)) score += 3;
  else if (WH_WORD.test(sentence) || WH_WORD_EN.test(sentence)) score += 1;
  if (NUMBER.test(sentence)) score += 2;
  if (POWER_WORDS.test(sentence)) score += 2;
  if (ADDRESS.test(sentence)) score += 1;
  if (IMPERATIVE.test(sentence)) score += 1;
  if (CONTRAST.test(sentence)) score += 1;
  if (FILLER_START.test(sentence)) score -= 4;
  if (LEANS_ON_PAST.test(sentence)) score -= 3;
  if (wordCount < 4) score -= 2;
  return Math.max(0, Math.min(10, score));
}

/** Strength of the opening of a clip that starts at `start`. */
export function openingStrengthAt(start: number, segments: TimedSegment[], words?: TimedWord[] | null) {
  return openingStrength(leadWords(start, segments, words).join(" "));
}
