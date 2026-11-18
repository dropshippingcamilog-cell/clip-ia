// La reacción después del remate. Un clip que termina justo en la última palabra del chiste o de la revelación corta
// la risa, el aplauso o el grito que viene después, y es justo lo que hace que la gente lo vuelva a ver o lo comparta.
// Si el audio muestra esa reacción pegada al final, el clip se alarga hasta que termina (unos segundos como mucho).

import type { AudioEventCue } from "./select";

export type EnergyCue = { startSeconds: number; endSeconds: number; peakSeconds: number; excessDb: number };

/** Reactions worth keeping after the payoff. */
const REACTION_LABELS = new Set(["laughter", "applause", "cheering or crowd", "shout or gasp"]);
/** The reaction must start this close to the end of the clip. */
const MAX_GAP_SECONDS = 1.2;
/** And the clip grows at most this much for it. */
const MAX_EXTENSION_SECONDS = 3.5;
const TAIL_PAD_SECONDS = 0.3;
/** An energy peak alone (without a labelled event) must stand out this much to count as a reaction. */
const MIN_EXCESS_DB = 6;

/**
 * The new end of a clip that keeps the reaction after its payoff, or null when there is none to keep.
 * `limit`: the latest the clip may end (its maximum length, the next clip, the end of the media).
 */
export function reactionTail(range: { start: number; end: number }, evidence: { events?: AudioEventCue[]; cues?: EnergyCue[] }, limit: number): number | null {
  const after = (start: number) => start >= range.end - 0.5 && start <= range.end + MAX_GAP_SECONDS;
  const events = (evidence.events ?? []).filter((event) => REACTION_LABELS.has(event.label) && event.confidence >= 0.3 && after(event.startSeconds) && event.endSeconds > range.end);
  const cues = events.length ? [] : (evidence.cues ?? []).filter((cue) => cue.excessDb >= MIN_EXCESS_DB && after(cue.startSeconds) && cue.endSeconds > range.end);
  const reactionEnd = Math.max(...events.map((event) => event.endSeconds), ...cues.map((cue) => cue.endSeconds), -Infinity);
  if (!Number.isFinite(reactionEnd)) return null;
  const end = Math.min(reactionEnd + TAIL_PAD_SECONDS, range.end + MAX_EXTENSION_SECONDS, limit);
  return end > range.end + 0.25 ? Math.round(end * 100) / 100 : null;
}
