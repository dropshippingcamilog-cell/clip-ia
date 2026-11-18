import { describe, expect, it } from "vitest";
import { initialRenderLayout, normalizeManualMotionLayout } from "@/lib/clips/render-layout";

describe("manual motion render layout", () => {
  it("restores motion mode when saved subject boxes exist on a legacy blur render", () => {
    expect(initialRenderLayout({ layout: "blur", motionFollowTargets: [{ cx: 0.4 }] })).toBe("motion");
  });

  it("restores motion mode for a legacy single target", () => {
    expect(initialRenderLayout({ layout: "crop", motionFollowTarget: { cx: 0.4 } })).toBe("motion");
  });

  it("keeps an intentional blur mode when there are no selected subjects", () => {
    expect(initialRenderLayout({ layout: "blur" })).toBe("blur");
    expect(normalizeManualMotionLayout({ layout: "blur", captions: true })).toEqual({ layout: "blur", captions: true });
  });

  it("restores the Kick streamer framing mode from a saved render", () => {
    expect(initialRenderLayout({ layout: "kick_streamer" })).toBe("kick_streamer");
  });

  it("restores Cámara exterior without aliasing it to speaker follow", () => {
    expect(initialRenderLayout({ layout: "exterior" })).toBe("exterior");
    expect(normalizeManualMotionLayout({ layout: "exterior" as const, captions: true })).toEqual({ layout: "exterior", captions: true });
  });

  it("normalizes a render request that includes selected subjects to motion mode", () => {
    expect(normalizeManualMotionLayout({ layout: "blur" as const, motionFollowTargets: [{ cx: 0.4 }], captions: true })).toEqual({
      layout: "motion",
      motionFollowTargets: [{ cx: 0.4 }],
      captions: true,
    });
  });
});
