// Señales medibles de un clip candidato, para no depender solo de lo que la IA dice de sí misma. Todo sale de datos que
// ya existen cuando se buscan los momentos: lo más repetido de YouTube, los picos de volumen, el movimiento y el ritmo
// del habla. Cada señal va de 0 a 1 (null: no hay dato). 0,5 es lo normal: ni sube ni baja el puntaje.

import { replayStrength, type HeatSegment } from "./replay-heatmap";
import type { AudioEnergyCue, AudioEventCue, TimedSegment, TimedWord, VisualActionCue } from "./select";
import { openingStrengthAt } from "./opening-strength";

export type ClipSignals = {
  /** How much the audience replayed this part (YouTube). */
  replay: number | null;
  /** Relative audio energy inside the clip; this scan does not identify the sound source. */
  audio: number | null;
  /** Localized visual movement inside the clip, when the movement scan ran. */
  motion: number | null;
  /** Lively speech without long silences. */
  pace: number | null;
  /** Laughter, applause, cheering or gasps heard inside the clip (needs the audio classifier); only with `plus`. */
  reaction?: number | null;
  /** How strong the clip's first sentence is (a question, a figure, a clashing claim); only with `plus`. */
  opening?: number | null;
};

export type SignalInputs = {
  heatmap?: HeatSegment[];
  audioCues?: AudioEnergyCue[];
  visualActionCues?: VisualActionCue[];
  /** What the audio classifier heard around the loudest peaks (laughter, applause…). */
  audioEvents?: AudioEventCue[];
  /** Also measure the audience reaction and the opening sentence. Off by default so the older scores stay as they were. */
  plus?: boolean;
  segments: TimedSegment[];
  /** Precise word times (Deepgram); null with Whisper. */
  words?: TimedWord[] | null;
};

/** Sounds that show an audience (or the people in the video) reacting. */
const REACTION_LABELS = new Set(["laughter", "applause", "cheering or crowd", "shout or gasp"]);

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const overlap = (aStart: number, aEnd: number, bStart: number, bEnd: number) => Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/** Words per second inside the range and the share of it with nobody talking. */
export function speechPace(range: { start: number; end: number }, segments: TimedSegment[], words?: TimedWord[] | null) {
  const length = Math.max(1, range.end - range.start);
  if (words?.length) {
    const inside = words.filter((word) => word.start >= range.start - 0.05 && word.end <= range.end + 0.05);
    let silence = 0;
    let previousEnd = range.start;
    for (const word of inside) {
      if (word.start - previousEnd > 1) silence += word.start - previousEnd;
      previousEnd = Math.max(previousEnd, word.end);
    }
    if (range.end - previousEnd > 1) silence += range.end - previousEnd;
    return { wordsPerSecond: inside.length / length, silence: Math.min(1, silence / length) };
  }
  let count = 0;
  let covered = 0;
  for (const segment of segments) {
    const shared = overlap(segment.start, segment.end, range.start, range.end);
    if (shared <= 0) continue;
    const share = shared / Math.max(0.1, segment.end - segment.start);
    count += wordCount(segment.text) * Math.min(1, share);
    covered += shared;
  }
  return { wordsPerSecond: count / length, silence: clamp01(1 - covered / length) };
}

/** 0-1: lively speech scores high, slow or very silent speech low. */
export function paceScore(wordsPerSecond: number, silence: number) {
  // 0.6 words a second is almost nothing; 2.6 is a lively conversation; past 4.2 it gets hard to follow.
  const lively = wordsPerSecond <= 4.2 ? clamp01((wordsPerSecond - 0.6) / 2) : clamp01(1 - (wordsPerSecond - 4.2) / 2);
  return clamp01(lively * (1 - Math.min(0.6, silence * 1.2)));
}

export function clipSignals(range: { start: number; end: number }, inputs: SignalInputs): ClipSignals {
  const length = Math.max(1, range.end - range.start);
  const heat = inputs.heatmap?.length ? replayStrength(inputs.heatmap, range.start, range.end) : null;
  const replay = heat ? clamp01(0.6 * heat.mean + 0.4 * heat.max) : null;

  let audio: number | null = null;
  if (inputs.audioCues?.length) {
    const inside = inputs.audioCues.filter((cue) => overlap(cue.startSeconds, cue.endSeconds, range.start, range.end) > 0);
    if (inside.length) {
      const strongest = inside.reduce((best, cue) => (cue.excessDb > best.excessDb ? cue : best));
      // A peak in the second part of the clip is the payoff or the reaction to it; one at the very start is not.
      const late = strongest.peakSeconds >= range.start + length * 0.4 ? 0.1 : 0;
      audio = clamp01(0.55 * Math.min(1, strongest.excessDb / 12) + 0.35 * Math.min(1, inside.length / 3) + late);
    }
  }

  let motion: number | null = null;
  if (inputs.visualActionCues?.length) {
    let weight = 0;
    let sum = 0;
    for (const cue of inputs.visualActionCues) {
      const shared = overlap(cue.startSeconds, cue.endSeconds, range.start, range.end);
      if (shared <= 0) continue;
      weight += shared;
      sum += Math.max(1, Math.min(100, cue.strength)) * shared;
    }
    motion = weight > 0 ? clamp01(sum / weight / 100 + 0.1) : null;
  }

  const { wordsPerSecond, silence } = speechPace(range, inputs.segments, inputs.words);
  const pace = inputs.segments.length || inputs.words?.length ? paceScore(wordsPerSecond, silence) : null;
  if (!inputs.plus) return { replay, audio, motion, pace };

  let reaction: number | null = null;
  const reactions = (inputs.audioEvents ?? []).filter((event) => REACTION_LABELS.has(event.label) && event.peakSeconds >= range.start && event.peakSeconds <= range.end);
  if (reactions.length) {
    const strongest = reactions.reduce((best, event) => (event.confidence > best.confidence ? event : best));
    // A reaction in the second part of the clip answers the payoff; one in the first seconds is only background.
    const late = strongest.peakSeconds >= range.start + length * 0.4 ? 0.15 : 0;
    reaction = clamp01(0.5 + 0.35 * strongest.confidence + 0.15 * Math.min(1, reactions.length / 2) + late - 0.15);
  }
  // 3 (a plain sentence) is normal = 0.5; a strong opening goes up to 1, a filler or a greeting down to 0.
  let opening: number | null = null;
  if (inputs.segments.length || inputs.words?.length) {
    const strength = openingStrengthAt(range.start, inputs.segments, inputs.words);
    opening = clamp01(strength >= 3 ? 0.5 + (strength - 3) / 14 : 0.5 - (3 - strength) / 6);
  }
  return { replay, audio, motion, pace, reaction, opening };
}

// Actual audience interest and audiovisual events matter more than speech speed when judging viral potential.
const WEIGHTS: Record<keyof ClipSignals, number> = { replay: 0.4, audio: 0.25, motion: 0.25, pace: 0.1, reaction: 0.2, opening: 0.15 };

/**
 * One 0-100 score from the signals that exist (50 = normal) and short notes (Spanish) for the best ones. Null when
 * there is no signal at all.
 */
export function signalScore(signals: ClipSignals): { score: number | null; notes: string[]; evidence: string[] } {
  let weight = 0;
  let sum = 0;
  for (const key of Object.keys(WEIGHTS) as Array<keyof ClipSignals>) {
    const value = signals[key];
    if (value === null || value === undefined) continue;
    weight += WEIGHTS[key];
    sum += WEIGHTS[key] * value;
  }
  const notes = [
    ...(signals.replay !== null && signals.replay >= 0.7 ? ["parte muy repetida en YouTube"] : []),
    ...(signals.audio !== null && signals.audio >= 0.65 ? ["pico de energía de audio"] : []),
    ...(signals.motion !== null && signals.motion >= 0.65 ? ["mucho movimiento"] : []),
    ...(signals.pace !== null && signals.pace >= 0.85 ? ["ritmo ágil"] : []),
    ...(signals.reaction != null && signals.reaction >= 0.7 ? ["reacción del público (risas, aplausos o gritos)"] : []),
    ...(signals.opening != null && signals.opening >= 0.75 ? ["abre con una frase fuerte"] : []),
  ];
  // The same findings, for the reviewer AI (it reads English); only what stands out, in either direction.
  const evidence = [
    ...(signals.replay !== null && signals.replay >= 0.7 ? ["the YouTube audience replayed this part far more than the rest of the video"] : []),
    ...(signals.replay !== null && signals.replay <= 0.3 ? ["the YouTube audience watched this part less than most of the video"] : []),
    ...(signals.audio !== null && signals.audio >= 0.65 ? ["a prominent audio-energy peak lands inside the clip; the scan does not identify its source"] : []),
    ...(signals.motion !== null && signals.motion >= 0.65 ? ["strong movement on screen"] : []),
    ...(signals.pace !== null && signals.pace >= 0.85 ? ["lively speech"] : []),
    ...(signals.pace !== null && signals.pace <= 0.3 ? ["slow speech or long silences"] : []),
    ...(signals.reaction != null && signals.reaction >= 0.7 ? ["the audio classifier heard laughter, applause, cheering or a gasp inside the clip; verify it against the words and frames"] : []),
    ...(signals.opening != null && signals.opening >= 0.75 ? ["the first sentence is a strong opener (a question, a figure or a clashing claim)"] : []),
    ...(signals.opening != null && signals.opening <= 0.2 ? ["the clip opens on a greeting, a filler or a sentence that leans on what came before"] : []),
  ];
  return { score: weight > 0 ? Math.round((sum / weight) * 100) : null, notes, evidence };
}
