import { describe, expect, it } from "vitest";
import { continuityReviewWarnings } from "./continuity-review";

describe("mode-specific continuity review", () => {
  it("warns about residual speaker jitter, weak action handoffs and an inconsistent streamer panel", () => {
    expect(continuityReviewWarnings({ layout: "follow", duration: 30, cameraJitter: { reversalsPerMinute: 9, jumpsPerMinute: 0, jittery: true } })).toHaveLength(1);
    expect(continuityReviewWarnings({ layout: "motion", duration: 30, actionTargetSwitches: 5, actionConfidence: 0.4 })).toHaveLength(1);
    expect(continuityReviewWarnings({ layout: "kick_streamer", duration: 30, streamerCameraFaceShare: 0.2 })).toHaveLength(1);
  });

  it("keeps warnings off stable or unrelated framing modes", () => {
    expect(continuityReviewWarnings({ layout: "follow", duration: 30, cameraJitter: { reversalsPerMinute: 1, jumpsPerMinute: 0, jittery: false } })).toEqual([]);
    expect(continuityReviewWarnings({ layout: "motion", duration: 30, actionTargetSwitches: 5, actionConfidence: 0.8 })).toEqual([]);
    expect(continuityReviewWarnings({ layout: "blur", duration: 30, cameraJitter: { reversalsPerMinute: 99, jumpsPerMinute: 9, jittery: true } })).toEqual([]);
  });

  it("reports remaining movement using the exterior-specific warning", () => {
    expect(continuityReviewWarnings({ layout: "exterior", duration: 30, cameraJitter: { reversalsPerMinute: 9, jumpsPerMinute: 1, jittery: true } }))
      .toEqual(["La cámara exterior aún cambia bruscamente fuera de cortes; se recomienda revisar la continuidad en Editar."]);
  });
});
