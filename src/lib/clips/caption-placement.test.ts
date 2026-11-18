import { describe, expect, it } from "vitest";
import { planCaptionPlacement } from "./caption-placement";

const makeScan = (faceAt: (index: number) => boolean, actionAt: (index: number) => boolean = () => false) => ({
  sourceWidth: 1920,
  sourceHeight: 1080,
  duration: 4,
  fps: 2,
  times: Array.from({ length: 8 }, (_, index) => index / 2),
  faces: Array.from({ length: 8 }, (_, index) => faceAt(index) ? [{ x1: 0.3, y1: 0.7, x2: 0.7, y2: 0.9, score: 0.95 }] : []),
  motion: Array.from({ length: 8 }, (_, index) => ({ actions: actionAt(index) ? [{ cx: 0.5, cy: 0.82, energy: 1400 }] : [] })),
});
const camera = { keys: [{ t: 0, x: 0 }], cropWidth: 1920 };

describe("mode-aware caption placement", () => {
  it("moves follow captions above a face that occupies the normal lower caption lane", () => {
    const result = planCaptionPlacement(makeScan(() => true), camera, { layout: "follow", duration: 4 });
    expect(result.topSpans).toEqual([{ start: 0, end: 4, position: "top" }]);
  });

  it("avoids the action lane in motion mode and reports when both lanes are crowded", () => {
    const scan = makeScan(() => false, () => true);
    expect(planCaptionPlacement(scan, camera, { layout: "motion", duration: 4 }).topSpans).toHaveLength(1);
    const tracking = { ...camera, scoreboardArea: { rect: { x1: 0.1, y1: 0.08, x2: 0.9, y2: 0.3 }, spans: [{ start: 0, end: 4 }] } };
    const crowded = planCaptionPlacement(scan, tracking, { layout: "motion", duration: 4 });
    expect(crowded.crowdedSamples).toBeGreaterThan(0);
  });

  it("does not move captions for one-frame glitches or over the established split-screen seam", () => {
    const glitch = planCaptionPlacement(makeScan((index) => index === 3), camera, { layout: "follow", duration: 4 });
    const split = planCaptionPlacement(makeScan(() => true), camera, { layout: "follow", duration: 4, splitSpans: [{ start: 0, end: 4 }] });
    expect(glitch.topSpans).toEqual([]);
    expect(split.topSpans).toEqual([]);
  });
});

describe("opt-in caption collision avoidance", () => {
  // Face in the lower lane + scoreboard in the usual top lane: both usual lanes are covered, the very top is free.
  const covered = (spans = [{ start: 0, end: 4 }], y1 = 0.14) => ({ ...camera, scoreboardArea: { rect: { x1: 0.1, y1, x2: 0.9, y2: 0.32 }, spans } });
  const faceScan = makeScan(() => true);

  it("leaves the default result untouched when the flag is absent or false", () => {
    const base = planCaptionPlacement(faceScan, covered(), { layout: "follow", duration: 4 });
    expect(planCaptionPlacement(faceScan, covered(), { layout: "follow", duration: 4, avoidCollisions: false })).toEqual(base);
    expect(base.topSpans.every((span) => span.yShare === undefined)).toBe(true);
  });

  it("uses the free lane at the very top when both usual lanes are crowded", () => {
    const result = planCaptionPlacement(faceScan, covered(), { layout: "follow", duration: 4, avoidCollisions: true });
    expect(result.topSpans).toEqual([{ start: 0, end: 4, position: "top", yShare: 0.045 }]);
    expect(result.crowdedSamples).toBeGreaterThan(0);
  });

  it("returns to the normal lane once the crowding ends", () => {
    const result = planCaptionPlacement(faceScan, covered([{ start: 0, end: 2 }]), { layout: "follow", duration: 4, avoidCollisions: true });
    expect(result.topSpans).toHaveLength(2);
    expect(result.topSpans[0]).toMatchObject({ start: 0, yShare: 0.045 });
    expect(result.topSpans[1]).toEqual({ start: result.topSpans[0].end, end: 4, position: "top" });
  });

  it("does not use the high lane when it is covered as well", () => {
    const result = planCaptionPlacement(faceScan, covered(undefined, 0.04), { layout: "follow", duration: 4, avoidCollisions: true });
    expect(result.topSpans.every((span) => span.yShare === undefined)).toBe(true);
  });
});
