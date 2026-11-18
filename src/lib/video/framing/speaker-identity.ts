/** A face candidate expressed in source-frame horizontal coordinates. */
export type SpeakerIdentityCandidate<T> = { value: T; center: number; confidence: number };

/**
 * Reacquire an established speaker conservatively after a cut. Coarse colour histograms can match
 * another participant's clothes or background, so position continuity is the primary check.
 */
export function selectContinuousSpeakerCandidate<T>(
  candidates: SpeakerIdentityCandidate<T>[],
  establishedCenter: number | null,
  maxDrift = 0.23,
  minimumConfidence = 0.65,
): SpeakerIdentityCandidate<T> | null {
  if (establishedCenter === null || !Number.isFinite(establishedCenter) || maxDrift < 0 || minimumConfidence < 0) return null;
  return candidates
    .filter((candidate) => Number.isFinite(candidate.center) && Number.isFinite(candidate.confidence)
      && candidate.confidence >= minimumConfidence && Math.abs(candidate.center - establishedCenter) <= maxDrift)
    .sort((first, second) => Math.abs(first.center - establishedCenter) - Math.abs(second.center - establishedCenter)
      || second.confidence - first.confidence)[0] ?? null;
}
