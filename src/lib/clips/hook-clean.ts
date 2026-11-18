// Adelantos limpios en una conversación. Medido en los videos reales: 8 de 11 adelantos empezaban a mitad de una frase
// («vive en arriendo desde hace 10 años», «lastimado, ¿qué hubiera sido lo mejor…»), 4 caían en los primeros 12 s y
// repetían lo que acababa de decirse, y los clips con frases largas sin pausa se quedaban sin adelanto porque solo se
// probaba el final de cada frase. Aquí está lo que decide si un tramo sirve como adelanto:
//   - empieza donde empieza una idea (una frase, o una cláusula que se entiende sola), no en medio de una;
//   - no está pegado al principio del clip y no repite sus primeras palabras: un adelanto promete algo que viene después;
//   - las frases largas se parten en cláusulas para poder usar un tramo del medio.
// Solo se usa en conversaciones y con palabras de tiempos precisos; sin ellas, o en deportes y streams, todo sigue igual.

import type { TimedWord } from "@/lib/providers/deepgram";

export type StartKind = "sentence" | "clause" | "middle";

const SENTENCE_END = /[.!?…]["»”')\]]*$/;
const CLAUSE_END = /[,;:]["»”')\]]*$/;
/**
 * Words with which a clause in the middle of a sentence can start and still be understood alone: someone («yo», «nosotros»),
 * a thing with its article («el alquiler…», «mi tío…»), «todo», «nadie», «nunca», a «no», a figure, a question, or a name
 * (a capital letter). A clause that starts with «que», «y», «para», «a un…» or with a verb without its subject («es más
 * caro…», «están pagando…») leans on what came before and is no hook.
 */
const CLAUSE_STARTER = /^(yo|tu|vos|el|ella|nosotros|nosotras|ustedes|vosotros|vosotras|ellos|ellas|uno|una|un|la|las|los|mi|mis|tus|su|sus|nuestro|nuestra|nuestros|nuestras|este|esta|estos|estas|ese|esa|esos|esas|aquel|aquella|todo|toda|todos|todas|nadie|nada|nunca|jamas|siempre|cada|no|i|you|we|they|he|she|the|my|your|our|their|nobody|nothing|never|always|everyone|everything)$/;
const QUESTION_STARTER = /^(qué|cómo|cuánto|cuánta|cuántos|cuántas|cuándo|dónde|quién|quiénes|cuál|cuáles|por qué|what|how|why|who|when|where)$/i;

/** Nearer than this to the start of the clip, a hook is too close to it (seconds). */
export const EARLY_SECONDS = 8;
export const SENTENCE_GAP_SECONDS = 0.9;
export const CLAUSE_GAP_SECONDS = 0.35;

const plain = (text: string) => text.toLocaleLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]/gu, "");

/** Whether the word at `index` opens a sentence, a clause that stands alone, or comes in the middle of one. */
export function startKindAt(words: TimedWord[], index: number): StartKind {
  const word = words[index];
  const previous = words[index - 1];
  if (!word) return "middle";
  if (!previous) return "sentence";
  if (SENTENCE_END.test(previous.text.trim()) || word.start - previous.end >= SENTENCE_GAP_SECONDS) return "sentence";
  const breaks = CLAUSE_END.test(previous.text.trim()) || word.start - previous.end >= CLAUSE_GAP_SECONDS;
  if (!breaks) return "middle";
  const text = word.text.trim();
  const standsAlone = CLAUSE_STARTER.test(plain(text)) || QUESTION_STARTER.test(text.replace(/[¿¡]/g, "")) || /^[\p{Lu}\d]/u.test(text.replace(/^[¿¡"«“(]+/, ""));
  return standsAlone ? "clause" : "middle";
}

/** Whether the word at `index` closes a clause (or a sentence): a good place to stop. */
export function endsClause(words: TimedWord[], index: number): boolean {
  const word = words[index];
  const next = words[index + 1];
  if (!word) return false;
  if (!next) return true;
  return SENTENCE_END.test(word.text.trim()) || CLAUSE_END.test(word.text.trim()) || next.start - word.end >= CLAUSE_GAP_SECONDS;
}

export const HOOK_CLEAN_NOTES = {
  complete: "idea completa",
  clause: "empieza en una cláusula",
  middle: "empieza a mitad de frase",
  early: "muy cerca del inicio",
  repeats: "repite lo que se dijo al empezar",
  stutter: "tartamudeo",
  contrast: "cifra con contraste",
  appeal: "pide suscripción o seguir",
  filler: "empieza con muletillas repetidas",
} as const;

/** A proposal with any of these loses its place in line: it competes with the rest like any other moment. */
export const WEAK_PROPOSAL_NOTES: string[] = [HOOK_CLEAN_NOTES.middle, HOOK_CLEAN_NOTES.early, HOOK_CLEAN_NOTES.repeats, "poco relacionado con el tema"];
/** Every span judged by these rules carries one of these notes. */
export const START_NOTES: string[] = [HOOK_CLEAN_NOTES.complete, HOOK_CLEAN_NOTES.clause, HOOK_CLEAN_NOTES.middle];

const CONTRAST_NUMBER = /\d[\d.,]*\s*(?:por\s*100|por\s*ciento|%|veces|a[ñn]os|millones|mil\b)/i;
const STUTTER = /(?<![\p{L}])(\p{L}{2,})\s+\1(?![\p{L}])/iu;
/** Asking to subscribe, like or follow is the creator talking to the channel, never the idea of the clip. */
const APPEAL = /(?<![\p{L}])(?:suscr[ií]b\p{L}*|suscripci[oó]n|campanita|likes?|comparte|compartan|s[ií]guenos|subscribe|follow us)(?![\p{L}])/iu;
const FILLER_REPEAT = /^[¿¡\s]*(s[ií]|no|vale|ok|bueno|claro|ya|aj[aá])[,.\s]+\1(?![\p{L}])/iu;

export type CleanInput = {
  kind: StartKind;
  text: string;
  /** Seconds from the start of the clip to the start of the span. */
  offset: number;
  clipSeconds: number;
  /** Keywords of the first seconds of the clip, and of this span. */
  opening: Set<string>;
  keywords: Set<string>;
};

/** Points and notes for one span. `eligible` is false for a span that starts in the middle of a sentence. */
export function cleanAdjustment(input: CleanInput): { delta: number; notes: string[]; eligible: boolean } {
  let delta = 0;
  const notes: string[] = [];
  let eligible = true;
  // Starting where an idea starts is the condition, not a bonus (the scores saturate and would stop telling hooks apart).
  if (input.kind === "sentence") notes.push(HOOK_CLEAN_NOTES.complete);
  else if (input.kind === "clause") notes.push(HOOK_CLEAN_NOTES.clause);
  else { delta -= 0.3; notes.push(HOOK_CLEAN_NOTES.middle); eligible = false; }
  // A hook that comes right after the start is heard twice within seconds: it has to be something new, further in.
  if (input.offset < EARLY_SECONDS) { delta -= 0.35; notes.push(HOOK_CLEAN_NOTES.early); }
  if (input.keywords.size >= 3) {
    const shared = [...input.keywords].filter((word) => input.opening.has(word)).length;
    if (shared / input.keywords.size >= 0.5) { delta -= 0.3; notes.push(HOOK_CLEAN_NOTES.repeats); }
  }
  if (APPEAL.test(input.text)) { delta -= 0.5; notes.push(HOOK_CLEAN_NOTES.appeal); }
  if (FILLER_REPEAT.test(input.text.trim())) { delta -= 0.3; notes.push(HOOK_CLEAN_NOTES.filler); }
  if (STUTTER.test(input.text)) { delta -= 0.1; notes.push(HOOK_CLEAN_NOTES.stutter); }
  if (CONTRAST_NUMBER.test(input.text) && (input.text.match(/\d[\d.,]*/g)?.length ?? 0) >= 2) { delta += 0.08; notes.push(HOOK_CLEAN_NOTES.contrast); }
  return { delta, notes, eligible };
}

/** Spans of 1,8 to 3,2 s that start at a clause and end at one, inside the words of one sentence (indexes into `words`). */
export function clauseWindows(words: TimedWord[], first: number, last: number, minSeconds = 1.8, maxSeconds = 3.2): Array<{ from: number; to: number }> {
  const found: Array<{ from: number; to: number }> = [];
  for (let from = first; from <= last; from += 1) {
    const kind = startKindAt(words, from);
    if (kind === "middle") continue;
    let best = -1;
    for (let to = from; to <= last && words[to].end - words[from].start <= maxSeconds; to += 1) {
      if (words[to].end - words[from].start >= minSeconds && endsClause(words, to)) best = to;
    }
    if (best >= 0) found.push({ from, to: best });
  }
  return found;
}

/**
 * A span that starts in the middle of a sentence (the AI gives times by eye, and the first word of the sentence is often just
 * outside) is moved back to the start of the idea when that is close (up to `maxBack` seconds) and the whole still fits.
 */
export function alignToIdea(span: { start: number; end: number }, words: TimedWord[], maxBack = 1.6, maxSeconds = 3.8): { start: number; end: number } {
  const first = words.findIndex((word) => word.start >= span.start - 0.12);
  if (first <= 0 || startKindAt(words, first) !== "middle") return span;
  for (let back = 1; back <= 6 && first - back >= 0; back += 1) {
    const index = first - back;
    if (words[first].start - words[index].start > maxBack) break;
    if (startKindAt(words, index) === "middle") continue;
    const gap = index > 0 ? words[index].start - words[index - 1].end : 0.1;
    const start = words[index].start - Math.max(0, Math.min(0.05, gap / 2));
    return span.end - start <= maxSeconds ? { start: Math.round(start * 1000) / 1000, end: span.end } : span;
  }
  return span;
}
