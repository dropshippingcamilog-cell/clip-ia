// Where the goal is in a football clip, so the camera can follow the ball until it is in the net and then the celebration.
// A goal is not seen directly (the ball is small and the net is not detected); it is read from two things that are:
// the clip says it is about a goal (title, hook and reason written by the AI from the transcript), and the crowd and
// commentary roar at that moment. Without both, the camera works as it always did.

/** Words that make a clip a goal clip: goals, equalisers, penalties, winners (English and Spanish). */
const GOAL_WORDS = /\b(?:goals?|scor(?:e|es|ed|ing|er)|equali[sz](?:e|es|ed|er|ers)|penalt(?:y|ies)|winner|winning (?:goal|kick|strike)|hat.?trick|net|gol(?:es)?|golazo|marc(?:a|ó|o|aron)|anot(?:a|ó|aron)|empat(?:a|ó|e|aron)|penal(?:es|ti)?|remont(?:a|ó|ada))\b/i;

/** The roar must stand this far over the usual level of the clip (dB) to count as the goal. */
export const GOAL_MIN_EXCESS_DB = 7;
/** Seconds that must remain after the goal moment (the ball in the net and the first reaction). */
const MIN_AFTER = 1.5;
const MIN_BEFORE = 2;

export function looksLikeGoalClip(text: string) {
  return GOAL_WORDS.test(text);
}

/**
 * The second of the clip (counted from its start) where the goal is scored: the strongest roar inside it, when the clip is
 * about a goal. Null when it is not, or when nothing in it is loud enough to be a goal.
 */
export function goalMoment(clip: { text: string; length: number; cues: Array<{ peakSeconds: number; excessDb: number }>; allowAudioOnly?: boolean }): number | null {
  if (!clip.allowAudioOnly && !looksLikeGoalClip(clip.text)) return null;
  const candidates = clip.cues
    .filter((cue) => cue.excessDb >= GOAL_MIN_EXCESS_DB && cue.peakSeconds >= MIN_BEFORE && cue.peakSeconds <= clip.length - MIN_AFTER)
    .sort((a, b) => b.excessDb - a.excessDb || a.peakSeconds - b.peakSeconds);
  return candidates[0] ? Math.round(candidates[0].peakSeconds * 1000) / 1000 : null;
}
