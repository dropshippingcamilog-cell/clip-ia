/** Detection safeguards shared by the Normal and Escena movida speaker-follow variants. */
export type SpeakerFollowVariant = "normal" | "scene" | "exterior";

export const SHARED_SPEAKER_FOLLOW_POLICY = {
  splitScreen: {
    maxOverlapFraction: 0.3,
    keepFaceOutOfOtherPanel: true,
    faceMarginFraction: 0.06,
    maxFaceHeightFraction: 0.45,
    headroomMultiplier: 4.4,
  },
  holdOcclusionSeconds: 0.9,
  faceMarginFraction: 0.24,
} as const;

/** Keep Normal follow layout changes stable, including when they line up with camera cuts. */
export const FOLLOW_LAYOUT_STABILITY = { minSegmentSeconds: 3, maxChangesPerMinute: 4, strictMinimum: true } as const;

/**
 * Seguir hablante simple: layouts last at least 6 s, at most 3 changes a minute (same as «Escena movida»), so the
 * picture does not jump between shots every few seconds. Opt out with CLIPS_FOLLOW_LONG_SEGMENTS=false.
 */
export const FOLLOW_LONG_LAYOUT_STABILITY = { minSegmentSeconds: 6, maxChangesPerMinute: 3, strictMinimum: true } as const;

/** Only use automatic group composition for diarized conversations when voice/face sync is reliable. */
export function shouldEnableAutomaticSpeakerLayout(options: {
  musicMode: boolean;
  streamerMode: boolean;
  hasExplicitPair: boolean;
  manualTargets: number;
  hasDiarizedConversation: boolean;
  speakingSyncConfident: boolean;
}) {
  return !options.musicMode && !options.streamerMode && !options.hasExplicitPair && options.manualTargets === 0
    && (!options.hasDiarizedConversation || options.speakingSyncConfident);
}

/** Keep automatic split candidates to tracked, confirmed talkers from their current camera shot. */
export function facesOnConfirmedSpeakerTracks<T>(frames: T[][], trackOf: Map<T, number>, tracksBySample: Set<number>[]) {
  return frames.map((faces, index) => faces.filter((face) => {
    const track = trackOf.get(face);
    return track !== undefined && tracksBySample[index]?.has(track) === true;
  }));
}

/**
 * Both speaker-follow variants use the same identity and framing safeguards. Scene mode changes
 * camera/layout response, not who qualifies as the speaker. Exterior and manually marked tracking
 * keep their own rules.
 */
export function usesSharedSpeakerFollowPolicy(variant: SpeakerFollowVariant, adaptiveSpeakerTurns: boolean, hasManualTargets: boolean) {
  return adaptiveSpeakerTurns && variant !== "exterior" && !hasManualTargets;
}

/** A single-speaker camera shot needs a sustained turn; brief replies stay in the safe shared layout. */
export function isSustainedCameraSpeakerTurn(turn: { start: number; end: number }, minimumSeconds = 2.8) {
  return Number.isFinite(turn.start) && Number.isFinite(turn.end) && Number.isFinite(minimumSeconds)
    && minimumSeconds > 0 && turn.end - turn.start >= minimumSeconds;
}
