// El adelanto («gancho»): 1,5 a 3 segundos de lo mejor del clip que se muestran antes de que empiece.
//
// Hasta ahora lo elegía la IA leyendo solo la transcripción y se pegaba tal cual. Aquí se elige y se corta mejor:
//   - Elección según el tipo de video: en una conversación, la frase con más fuerza (pregunta, cifra, palabra tajante,
//     sonido fuerte, lo más repetido de YouTube); en deportes y en streams, el pico real (el gol, el rugido del público, la
//     reacción) con un poco de lo que lo prepara; la propuesta de la IA entra como un candidato más, con ventaja.
//   - Corte limpio: empieza en una palabra y termina en una palabra (con un respiro), y dura entre 1,5 y 3,2 s.
//   - Varias opciones: las mejores se guardan para poder elegir «otra» en el editor.
// Todo son funciones puras (los tiempos son segundos absolutos del video); lo que las usa está en el análisis y el editor.

import type { HeatSegment } from "@/lib/clips/replay-heatmap";
import { replayStrength } from "@/lib/clips/replay-heatmap";
import { captionKeywords } from "@/lib/clips/caption-emphasis";
import { alignToIdea, cleanAdjustment, clauseWindows, startKindAt, START_NOTES, WEAK_PROPOSAL_NOTES } from "@/lib/clips/hook-clean";
import type { AudioEnergyCue, AudioEventCue, VisualActionCue } from "@/lib/clips/select";
import type { TimedSegment, TimedWord } from "@/lib/providers/deepgram";

export type HookSpan = { start: number; end: number };
export type HookMode = "talk" | "sport" | "stream";
export type HookKind = "frase" | "pico" | "gol" | "propuesta";
export type HookCandidate = HookSpan & { score: number; kind: HookKind; text: string; notes: string[] };

/** Duration limits of a clean hook (seconds). */
export const HOOK_MIN_SECONDS = 1.5;
export const HOOK_MAX_SECONDS = 3.2;
/** A hook never comes from the opening of the clip itself: it has to start at least this far in. */
export const HOOK_EARLIEST_SECONDS = 2;
/**
 * Weak automatic hooks are omitted. A valid AI proposal may be semantically strong even when its transcript looks
 * plain, so it gets a lower floor and stays selected unless another moment has corroborating audio and replay evidence.
 */
export const HOOK_MIN_SCORE = 0.5;
export const HOOK_MIN_SCORE_TALK = 0.62;
export const HOOK_PROPOSAL_MIN_SCORE = 0.12;
export const HOOK_REPLACE_MARGIN = 0.08;

export type HookSignals = {
  /** Words with precise times (only some providers give them); the cut is clean only with them. */
  words?: TimedWord[] | null;
  segments: TimedSegment[];
  audioCues?: AudioEnergyCue[];
  audioEvents?: AudioEventCue[];
  heatmap?: HeatSegment[];
  scoreChanges?: number[];
  actionCues?: VisualActionCue[];
  /** Clip title, hook and reason: a small relevance tie-breaker, never a clip-selection signal. */
  contextText?: string | null;
  /** What the AI proposed for this clip. */
  proposed?: HookSpan | null;
};

const round = (value: number) => Math.round(value * 1000) / 1000;
const overlaps = (a: HookSpan, b: HookSpan) => a.start < b.end && b.start < a.end;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

const END_OF_SENTENCE = /[.!?…]["»”')\]]*$/;
const STRONG_WORDS = /\b(nunca|jam[aá]s|siempre|nadie|todo|nada|secreto|verdad|mentira|miedo|odio|amor|dinero|millones?|muert[eo]|incre[ií]ble|loco|peor|mejor|error|culpa|never|always|nobody|everything|nothing|secret|truth|lie|fear|hate|love|money|million|dead|crazy|worst|best|mistake|fault)\b/i;
const FILLER_START = /^(o sea|bueno|eh+|mm+|pues|entonces|y|pero|es que|a ver|vale|bien|well|so|and|but|like|okay|ok|you know)\b/i;
const NEEDS_CONTEXT = /^(eso|esto|esa|ese|aquello|él|ella|ellos|lo|la|le|that|this|it|he|she|they|him|her)\b/i;
const GENERIC_START = /^(luego|despues|y entonces|pero entonces|asi que|the thing is|and then|so then|then|after that)\b/i;
const TRAILING_CONNECTOR = /\b(?:y|o|pero|porque|que|de|a|con|para|por|en|del|al|si|cuando|como|and|or|but|because|that|to|for|with|of|in|on|at|from|the|a|an|like)$/i;
const PERSONAL_REVELATION = /\b(?:me|mi|yo|i|my)\b.{0,48}\b(?:vida|life|cambio|change|same|igual|familia|family|dia|day)\b/i;
// Greetings and small talk are never a good hook, however much they look like a question.
const SMALL_TALK = /^[¿¡\s]*(hola|qu[eé] tal|c[oó]mo (est[aá]s|est[aá]n|te va)|buenas|bienvenid|gracias|todo bien|hello|hi\b|hey\b|welcome|thanks|thank you|how are you|what's up)/i;

type Sentence = HookSpan & { text: string; approximate: boolean };

/** Sentences of the clip with their times: from the words when they are precise, from the transcript lines otherwise. */
function sentencesOf(range: HookSpan, signals: HookSignals): Sentence[] {
  const words = (signals.words ?? []).filter((word) => word.end > range.start && word.start < range.end && word.text.trim());
  const sentences: Sentence[] = [];
  if (words.length >= 4) {
    let from = 0;
    for (let index = 0; index < words.length; index += 1) {
      const next = words[index + 1];
      const closes = END_OF_SENTENCE.test(words[index].text.trim()) || !next || next.start - words[index].end >= 1.2;
      if (!closes) continue;
      const slice = words.slice(from, index + 1);
      sentences.push({ start: slice[0].start, end: slice[slice.length - 1].end, text: slice.map((word) => word.text.trim()).join(" "), approximate: false });
      from = index + 1;
    }
    return sentences;
  }
  for (const segment of signals.segments) {
    if (segment.end <= range.start || segment.start >= range.end) continue;
    const parts = segment.text.match(/[^.!?…]+[.!?…]*/g)?.map((part) => part.trim()).filter(Boolean) ?? [];
    const total = parts.reduce((sum, part) => sum + part.length, 0) || 1;
    let cursor = segment.start;
    for (const part of parts) {
      const length = ((segment.end - segment.start) * part.length) / total;
      sentences.push({ start: cursor, end: cursor + length, text: part, approximate: parts.length > 1 });
      cursor += length;
    }
  }
  return sentences;
}

/** The part of a sentence (or of two) to show: long ones keep their end, where the payoff is; short ones are joined with the next. */
function windowOf(sentences: Sentence[], index: number, signals: HookSignals, limit = HOOK_MAX_SECONDS): (HookSpan & { text: string; approximate: boolean }) | null {
  let { start, end, text, approximate } = sentences[index];
  let next = index + 1;
  while (end - start < HOOK_MIN_SECONDS && sentences[next] && sentences[next].start - end < 0.6 && sentences[next].end - start <= HOOK_MAX_SECONDS) {
    end = sentences[next].end;
    text = `${text} ${sentences[next].text}`;
    approximate = approximate || sentences[next].approximate;
    next += 1;
  }
  if (end - start < HOOK_MIN_SECONDS) return null;
  if (end - start > limit) {
    const words = (signals.words ?? []).filter((word) => word.start >= start - 0.01 && word.end <= end + 0.01);
    if (words.length < 4) return null;
    const tail = words.filter((word) => end - word.start <= HOOK_MAX_SECONDS);
    if (!tail.length) return null;
    start = tail[0].start;
    text = tail.map((word) => word.text.trim()).join(" ");
  }
  return { start, end, text, approximate };
}

function textScore(text: string) {
  const notes: string[] = [];
  let score = 0.18;
  if (/\?\s*$|¿/.test(text)) { score += 0.2; notes.push("pregunta"); }
  if (/!\s*$|¡/.test(text)) { score += 0.12; notes.push("exclamación"); }
  if (/\d/.test(text)) { score += 0.14; notes.push("cifra"); }
  if (STRONG_WORDS.test(text)) { score += 0.14; notes.push("palabra tajante"); }
  if (FILLER_START.test(text.trim())) { score -= 0.15; notes.push("empieza con muletilla"); }
  if (NEEDS_CONTEXT.test(text.trim())) { score -= 0.1; notes.push("depende de lo anterior"); }
  if (SMALL_TALK.test(text.trim())) { score -= 0.4; notes.push("saludo o charla"); }
  // A line that stops in the middle (no full stop or question mark and only a few words) is not a hook.
  if (!END_OF_SENTENCE.test(text.trim()) && text.trim().split(/\s+/).length < 8) { score -= 0.2; notes.push("frase cortada"); }
  return { score, notes };
}

/** Add phrase completeness and content specificity, including normalized Spanish words, to the original text signals. */
function rankedTextScore(text: string) {
  const result = textScore(text);
  const trimmed = text.trim();
  const normalized = trimmed.toLocaleLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  const words = trimmed.match(/[\p{L}\p{N}]+(?:['-][\p{L}\p{N}]+)*/gu) ?? [];
  let score = result.score;

  if (words.length >= 5 && words.length <= 18) score += 0.08;
  else if (words.length < 4) score -= 0.16;
  else if (words.length > 22) score -= 0.08;
  if (captionKeywords(trimmed).size >= 3) score += 0.08;
  if (/[.!?]\s*$/.test(trimmed)) score += 0.08;
  if (PERSONAL_REVELATION.test(normalized)) score += 0.16;
  if (GENERIC_START.test(normalized)) score -= 0.1;
  if (TRAILING_CONNECTOR.test(normalized.split(/\s+/).at(-1) ?? "")) score -= 0.16;
  if (/^(?:eso|esto|esa|ese|aquello|el|ella|ellos|lo|la|le|that|this|it|he|she|they|him|her)\b/.test(normalized) && !result.notes.includes("depende de lo anterior")) {
    score -= 0.06;
    result.notes.push("depende de lo anterior");
  }
  if (/^(?:hola|que\s+tal|como\s+(?:estas|estan|te\s+va)|buenas|bienvenid|gracias|todo\s+bien|hello|hi\b|hey\b|welcome|thanks|thank\s+you|how\s+are\s+you|what\s+s\s+up)/.test(normalized) && !result.notes.includes("saludo o charla")) {
    score -= 0.4;
    result.notes.push("saludo o charla");
  }
  if (/\b(?:jamas|increible|muerto|muerta)\b/.test(normalized) && !result.notes.includes("palabra tajante")) {
    score += 0.14;
    result.notes.push("palabra tajante");
  }
  if (GENERIC_START.test(normalized)) result.notes.push("empieza con una transicion generica");
  if (TRAILING_CONNECTOR.test(normalized.split(/\s+/).at(-1) ?? "")) result.notes.push("termina una idea a medias");
  return { score, notes: result.notes };
}

function loudness(span: HookSpan, cues: AudioEnergyCue[] | undefined) {
  const hit = (cues ?? []).filter((cue) => cue.peakSeconds >= span.start - 0.2 && cue.peakSeconds <= span.end + 0.2);
  return hit.length ? clamp01(Math.max(...hit.map((cue) => cue.excessDb)) / 9) : 0;
}

function heat(span: HookSpan, heatmap: HeatSegment[] | undefined) {
  const strength = heatmap?.length ? replayStrength(heatmap, span.start, span.end) : null;
  return strength ? clamp01(strength.mean) : 0;
}

function topicRelevance(text: string, context: Set<string>) {
  if (!text.trim() || !context.size) return 0;
  const candidate = captionKeywords(text);
  if (!candidate.size) return 0;
  const overlap = [...candidate].filter((word) => context.has(word)).length;
  if (!overlap) return context.size >= 3 ? -0.06 : 0;
  return Math.min(0.12, overlap * 0.05);
}

/**
 * Every reasonable hook of a clip, best first. `range` is the clip in absolute seconds. The moment the AI proposed is one of
 * them with its own exact times (it may come from the very end of the clip, as before); the others are sentences and peaks.
 */
export function hookCandidates(range: HookSpan, mode: HookMode, signals: HookSignals): HookCandidate[] {
  const earliest = range.start + HOOK_EARLIEST_SECONDS;
  const found: HookCandidate[] = [];
  const contextKeywords = captionKeywords(signals.contextText);
  // Clean hooks of a conversation (lib/clips/hook-clean): they start where an idea starts, not at the very beginning of the
  // clip and not repeating it. Only with words of precise times; off with CLIPS_HOOK_CLEAN=false.
  const neighbourhood = mode === "talk" && process.env.CLIPS_HOOK_CLEAN !== "false"
    ? (signals.words ?? []).filter((word) => word.end > range.start - 4 && word.start < range.end + 4 && word.text.trim()).sort((a, b) => a.start - b.start)
    : [];
  const cleanOn = neighbourhood.filter((word) => word.end > range.start && word.start < range.end).length >= 4;
  const openingKeywords = cleanOn ? captionKeywords(neighbourhood.filter((word) => word.start >= range.start && word.start < range.start + 10).map((word) => word.text.trim()).join(" ")) : new Set<string>();
  const add = (candidate: HookCandidate, latest = range.end - 0.5) => {
    if (candidate.start < earliest - 1e-6 || candidate.end > latest + 1e-6 || candidate.end - candidate.start < 1.2) return;
    let adjusted = candidate;
    if (cleanOn && (candidate.kind === "frase" || candidate.kind === "propuesta")) {
      const index = neighbourhood.findIndex((word) => word.start >= candidate.start - 0.12);
      const clean = cleanAdjustment({
        kind: index < 0 ? "middle" : startKindAt(neighbourhood, index),
        text: candidate.text,
        offset: candidate.start - range.start,
        clipSeconds: range.end - range.start,
        opening: openingKeywords,
        keywords: captionKeywords(candidate.text),
      });
      // A phrase that starts in the middle of a sentence is no hook; a proposal like that stays, but with its flaw marked.
      if (!clean.eligible && candidate.kind === "frase") return;
      adjusted = { ...candidate, score: candidate.score + clean.delta, notes: [...candidate.notes, ...clean.notes] };
    }
    found.push({ ...adjusted, start: round(adjusted.start), end: round(adjusted.end), score: round(clamp01(adjusted.score)) });
  };
  const sentences = sentencesOf(range, signals);
  const preciseWords = (signals.words ?? []).filter((word) => word.end > range.start && word.start < range.end && word.text.trim());
  const textIn = (span: HookSpan) => {
    const spoken = preciseWords.filter((word) => word.end > span.start && word.start < span.end);
    if (spoken.length) return spoken.map((word) => word.text.trim()).join(" ");
    return sentences.filter((sentence) => overlaps(sentence, span)).map((sentence) => sentence.text).join(" ");
  };

  let proposed = signals.proposed && signals.proposed.end - signals.proposed.start >= 1.2 && signals.proposed.end - signals.proposed.start <= 4.5 ? signals.proposed : null;
  if (proposed && preciseWords.length >= 4) proposed = snapHookToWords(proposed, preciseWords);
  if (proposed && cleanOn) proposed = alignToIdea(proposed, neighbourhood);
  if (proposed) {
    const loud = loudness(proposed, signals.audioCues);
    const replay = heat(proposed, signals.heatmap);
    const proposalWords = preciseWords.filter((word) => word.end > proposed!.start && word.start < proposed!.end);
    const text = textIn(proposed);
    const quality = rankedTextScore(text);
    const relevance = topicRelevance(text, contextKeywords);
    const notes = ["propuesta de la IA", ...quality.notes];
    const matchedSentences = sentences.filter((sentence) => overlaps(sentence, proposed!));
    const matchedDuration = matchedSentences.reduce((sum, sentence) => sum + Math.max(0, Math.min(sentence.end, proposed!.end) - Math.max(sentence.start, proposed!.start)), 0);
    const sentenceDuration = matchedSentences.reduce((sum, sentence) => sum + sentence.end - sentence.start, 0);
    const sentenceCoverage = sentenceDuration ? matchedDuration / sentenceDuration : 0;
    const approximatePenalty = proposalWords.length >= 4 ? 0 : sentenceCoverage >= 0.75 ? 0.06 : 0.25;
    if (loud > 0) notes.push("sonido fuerte");
    if (replay > 0.4) notes.push("de lo más repetido");
    if (relevance > 0) notes.push("relacionado con el tema");
    else if (relevance < 0) notes.push("poco relacionado con el tema");
    if (proposalWords.length < 4) notes.push("tiempos de voz aproximados");
    if (approximatePenalty >= 0.25) notes.push("el corte no contiene una frase completa");
    const textWeight = mode === "sport" ? 0.6 : 1;
    const score = (quality.score + loud * 0.3 + replay * 0.25 + relevance - approximatePenalty) * textWeight + 0.12;
    add({ ...proposed, kind: "propuesta", text, notes, score }, range.end + 0.05);
  }

  const textWeight = mode === "sport" ? 0.6 : 1;
  const addWindow = (window: HookSpan & { text: string; approximate: boolean }) => {
    const { score: base, notes } = rankedTextScore(window.text);
    const loud = loudness(window, signals.audioCues);
    const replay = heat(window, signals.heatmap);
    const relevance = topicRelevance(window.text, contextKeywords);
    if (relevance > 0) notes.push("relacionado con el tema");
    else if (relevance < 0) notes.push("poco relacionado con el tema");
    if (loud > 0) notes.push("sonido fuerte");
    if (replay > 0.4) notes.push("de lo más repetido");
    if (window.approximate) notes.push("tiempos aproximados");
    add({ start: window.start, end: window.end, kind: "frase", text: window.text, notes, score: (base + loud * 0.3 + replay * 0.25 + relevance - (window.approximate ? 0.25 : 0)) * textWeight });
  };
  sentences.forEach((_, index) => {
    // A whole sentence a little over the usual length is still better than its last words (lib/clips/hook-clean).
    const window = windowOf(sentences, index, signals, cleanOn ? HOOK_MAX_SECONDS + 0.6 : HOOK_MAX_SECONDS);
    if (window) addWindow(window);
  });
  if (cleanOn) {
    // A long sentence has good parts in the middle too, not only its end: spans that start and end at a clause.
    let first = 0;
    for (let index = 0; index < neighbourhood.length; index += 1) {
      const next = neighbourhood[index + 1];
      const closes = /[.!?…]["»”')\]]*$/.test(neighbourhood[index].text.trim()) || !next || next.start - neighbourhood[index].end >= 1.2;
      if (!closes) continue;
      if (neighbourhood[index].end - neighbourhood[first].start > HOOK_MIN_SECONDS + 0.3) {
        for (const { from, to } of clauseWindows(neighbourhood, first, index, HOOK_MIN_SECONDS + 0.3, HOOK_MAX_SECONDS + 0.6)) {
          const slice = neighbourhood.slice(from, to + 1);
          addWindow({ start: slice[0].start, end: slice[slice.length - 1].end, text: slice.map((word) => word.text.trim()).join(" "), approximate: false });
        }
      }
      first = index + 1;
    }
  }

  if (mode !== "talk") {
    // The real peak: a little of what leads to it and what happens right after.
    const peaks: Array<{ at: number; loud: number; action: number }> = [
      ...(signals.audioCues ?? []).map((cue) => ({ at: cue.peakSeconds, loud: clamp01(cue.excessDb / 9), action: 0 })),
      ...(signals.actionCues ?? []).map((cue) => ({ at: cue.peakSeconds, loud: 0, action: clamp01(cue.strength) })),
    ];
    for (const peak of peaks) {
      const span = { start: peak.at - 1, end: peak.at + 1.7 };
      const goal = (signals.scoreChanges ?? []).some((time) => Math.abs(time - peak.at) <= 4);
      const notes = [peak.loud ? "sonido fuerte" : "mucho movimiento"];
      if (goal) notes.push("cambia el marcador");
      const replay = heat(span, signals.heatmap);
      const relevance = topicRelevance(textIn(span), contextKeywords);
      if (relevance > 0) notes.push("relacionado con el tema");
      if (replay > 0.4) notes.push("de lo más repetido");
      add({ ...span, kind: goal ? "gol" : "pico", text: textIn(span), notes, score: 0.4 + peak.loud * 0.35 + peak.action * 0.2 + (goal ? 0.25 : 0) + replay * 0.15 + relevance });
    }
  } else {
    // A non-sports clip can still have a visual payoff (a challenge, reveal, funny reaction or
    // physical demonstration). Reuse measured cues already collected for the clip; do not make
    // another model call or require dialogue for an event-led teaser.
    const eventLabels = new Set(["laughter", "applause", "cheering or crowd", "shout or gasp", "impact or burst"]);
    const peaks = [
      ...(signals.actionCues ?? []).map((cue) => ({ at: cue.peakSeconds, action: clamp01(cue.strength), event: 0, label: "acción visual" })),
      ...(signals.audioEvents ?? []).filter((event) => eventLabels.has(event.label) && event.confidence >= 0.58)
        .map((event) => ({ at: event.peakSeconds, action: 0, event: clamp01(event.confidence), label: event.label })),
    ];
    for (const peak of peaks) {
      const span = { start: peak.at - 0.75, end: peak.at + 1.5 };
      const replay = heat(span, signals.heatmap);
      const relevance = topicRelevance(textIn(span), contextKeywords);
      const notes = [peak.label];
      if (peak.action && peak.event) notes.push("acción y reacción corroboradas");
      if (replay > 0.4) notes.push("de lo más repetido");
      if (relevance > 0) notes.push("relacionado con el tema");
      add({ ...span, kind: "pico", text: textIn(span), notes,
        score: 0.34 + peak.action * 0.32 + peak.event * 0.32 + replay * 0.1 + relevance });
    }
  }
  return found.sort((a, b) => b.score - a.score || a.start - b.start);
}

/**
 * Up to `count` hooks that do not overlap, best first (for choosing another one in the editor). The proposed hook is
 * kept unless a different moment is backed by both a strong audio peak and replay evidence; every candidate must meet
 * its score floor.
 */
export function hookOptions(range: HookSpan, mode: HookMode, signals: HookSignals, count = 3): HookCandidate[] {
  const all = hookCandidates(range, mode, signals);
  const minimum = mode === "talk" ? HOOK_MIN_SCORE_TALK : HOOK_MIN_SCORE;
  const proposal = all.find((candidate) => candidate.kind === "propuesta");
  const corroboratedAlternative = proposal && all.find((candidate) => candidate !== proposal
    && candidate.score >= proposal.score + HOOK_REPLACE_MARGIN
    && candidate.notes.includes("sonido fuerte")
    && candidate.notes.includes("de lo más repetido"));
  // A proposal that starts mid-sentence, sits at the very start, repeats the opening or has nothing to do with the title
  // (lib/clips/hook-clean) loses its place in line and its low floor: it competes with the rest. Better none than a weak one.
  const weakProposal = proposal !== undefined && proposal.notes.some((note) => START_NOTES.includes(note)) && proposal.notes.some((note) => WEAK_PROPOSAL_NOTES.includes(note));
  const ordered = proposal && !corroboratedAlternative && !weakProposal
    ? [proposal, ...all.filter((candidate) => candidate !== proposal)]
    : all;
  const chosen: HookCandidate[] = [];
  for (const candidate of ordered) {
    const candidateMinimum = candidate.kind === "propuesta" && !(weakProposal && candidate === proposal)
      ? HOOK_PROPOSAL_MIN_SCORE * (mode === "sport" ? 0.9 : 1)
      // Spans judged by lib/clips/hook-clean start where an idea starts, so the stricter floor of a conversation (which made
      // up for fragments) is the same as for the other modes, as long as they have to do with the title of the clip.
      : candidate.notes.some((note) => START_NOTES.includes(note) && note !== "empieza a mitad de frase") && !candidate.notes.includes("poco relacionado con el tema") ? Math.min(minimum, HOOK_MIN_SCORE) : minimum;
    if (candidate.score < candidateMinimum) continue;
    if (chosen.some((other) => overlaps(other, candidate))) continue;
    chosen.push(candidate);
    if (chosen.length === count) break;
  }
  return chosen;
}

/** The best hook, or null when none is strong enough. */
export function chooseHook(range: HookSpan, mode: HookMode, signals: HookSignals): HookCandidate | null {
  return hookOptions(range, mode, signals, 1)[0] ?? null;
}

/**
 * Cuts a hook cleanly: it starts a moment before the first word and ends a moment after the last one (never into the next
 * word), lasts between 1.5 and 3.2 s, and a longer one loses its beginning, not its end. Without words with precise times
 * the span is returned as it is.
 */
export function snapHookToWords(span: HookSpan, words: TimedWord[] | null | undefined, limits = { min: HOOK_MIN_SECONDS, max: HOOK_MAX_SECONDS }): HookSpan {
  const list = (words ?? []).filter((word) => word.text.trim());
  if (list.length < 4) return span;
  const first = list.findIndex((word) => word.end > span.start + 0.03);
  if (first < 0) return span;
  let last = first;
  for (let index = first; index < list.length && list[index].start < span.end - 0.03; index += 1) last = index;
  // Too long: the beginning goes (the payoff is at the end), at a word.
  let from = first;
  while (from < last && list[last].end - list[from].start > limits.max) from += 1;
  return finish(list, from, last, limits);
}

function finish(list: TimedWord[], first: number, lastIn: number, limits: { min: number; max: number }): HookSpan {
  let last = lastIn;
  // Too short: it runs on over the next words.
  while (list[last].end - list[first].start < limits.min && last + 1 < list.length && list[last + 1].end - list[first].start <= limits.max) last += 1;
  const wordStart = list[first].start;
  const wordEnd = list[last].end;
  // A moment of breath before the first word and after the last, never more than half of the gap to the next word.
  const room = (gap: number, wanted: number) => (Number.isFinite(gap) ? Math.max(0, Math.min(wanted, gap / 2)) : wanted);
  const start = wordStart - room(first > 0 ? wordStart - list[first - 1].end : Infinity, 0.05);
  const end = wordEnd + room(last + 1 < list.length ? list[last + 1].start - wordEnd : Infinity, 0.1);
  return { start: round(Math.max(0, start)), end: round(end) };
}

/** The word shown on screen while the hook plays, in the language of the clip. */
export function hookLabel(language: string | null | undefined, spokenPhrase?: string | null) {
  const phrase = (spokenPhrase ?? "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().replace(/^[\s'\u0022\u201c\u201d\u2018\u2019]+|[\s'\u0022\u201c\u201d\u2018\u2019]+$/g, "");
  if (phrase) {
    const words = phrase.split(" ");
    let label = "";
    for (const word of words) {
      const next = label ? `${label} ${word}` : word;
      if (next.length > 42) break;
      label = next;
    }
    if (label.length >= 8) return label;
    if (phrase.length > 42) return `${[...phrase].slice(0, 39).join("").trimEnd()}…`;
    return phrase;
  }
  const code = (language ?? "").toLowerCase().slice(0, 2);
  return ({ es: "ADELANTO", en: "SNEAK PEEK", pt: "PRÉVIA", fr: "APERÇU", it: "ANTEPRIMA", de: "VORSCHAU" } as Record<string, string>)[code] ?? "ADELANTO";
}

export { manualHook } from "@/lib/clips/hook-manual";
