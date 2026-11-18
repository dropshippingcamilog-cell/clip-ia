/** Hook-only camera stabilization. The lower image panel stays fixed; these settings apply to the upper video panel. */
export type HookStability = "standard" | "strong";

export type HookCameraProfile = {
  deadZoneFraction: number;
  panSeconds: number;
  medianRadius: number;
  holdOcclusionSeconds: number;
};

const PROFILES: Record<HookStability, HookCameraProfile> = {
  standard: { deadZoneFraction: 0.14, panSeconds: 0.82, medianRadius: 3, holdOcclusionSeconds: 1.2 },
  strong: { deadZoneFraction: 0.19, panSeconds: 1.05, medianRadius: 4, holdOcclusionSeconds: 1.45 },
};

export function hookCameraProfile(stability: HookStability): HookCameraProfile {
  return PROFILES[stability];
}

/** Crop width that fits the actual Hook upper panel, while preserving the platform's 70 % automatic limit. */
export function hookCameraCropWidth(sourceWidth: number, sourceHeight: number, panelWidth: number, panelHeight: number) {
  if (![sourceWidth, sourceHeight, panelWidth, panelHeight].every(Number.isFinite)
    || sourceWidth <= 0 || sourceHeight <= 0 || panelWidth <= 0 || panelHeight <= 0
    || sourceWidth <= sourceHeight) return null;
  const evenFloor = (value: number) => Math.max(2, Math.floor(value / 2) * 2);
  const evenRound = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  const source = evenFloor(sourceWidth);
  const maximum = evenFloor(sourceWidth * 0.7);
  const forPanel = evenRound(sourceHeight * panelWidth / panelHeight);
  const cropWidth = Math.min(source, maximum, forPanel);
  return cropWidth < source ? cropWidth : null;
}

export type HookContinuityScore = {
  reversalsPerMinute: number;
  jumpsPerMinute: number;
  confidence: number;
  faceEdgeRiskRatio: number;
};

export function shouldRetryHookStabilization(score: Pick<HookContinuityScore, "reversalsPerMinute" | "jumpsPerMinute" | "faceEdgeRiskRatio">) {
  return score.reversalsPerMinute > 8 || score.jumpsPerMinute > 3 || score.faceEdgeRiskRatio > 0.05;
}

/** Keep a calmer trajectory only when it reduces camera movement without losing speaker confidence or face margin. */
export function hookStabilizationImproves(before: HookContinuityScore, after: HookContinuityScore) {
  const keepsSpeaker = after.confidence >= before.confidence - 0.03;
  const keepsFaceInFrame = after.faceEdgeRiskRatio <= before.faceEdgeRiskRatio + 0.02;
  const movementImproves = after.reversalsPerMinute + after.jumpsPerMinute
    < before.reversalsPerMinute + before.jumpsPerMinute;
  const marginImproves = before.faceEdgeRiskRatio - after.faceEdgeRiskRatio >= 0.015;
  return keepsSpeaker && keepsFaceInFrame && (movementImproves || marginImproves);
}
