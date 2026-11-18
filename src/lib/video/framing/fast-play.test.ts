import { describe, expect, it } from "vitest";
import { planWideSpans } from "./fast-play";
import { cameraJitter, parsePictureProblems } from "./plan-check";

const points = (duration: number, cxAt: (t: number) => number) => Array.from({ length: duration * 8 }, (_, index) => ({ t: index / 8, cx: cxAt(index / 8) }));

describe("fast plays open the shot", () => {
  it("opens the shot while the action races across the picture, and only then", () => {
    // Calm until 10 s, a fast run to the other side between 10 and 13 s, calm again.
    const path = points(30, (t) => (t < 10 ? 0.3 : t < 12 ? 0.3 + (t - 10) * 0.27 : 0.84));
    const spans = planWideSpans(path, path.map(() => null), 30);
    expect(spans).toHaveLength(1);
    expect(spans[0].start).toBeGreaterThan(9);
    expect(spans[0].end).toBeLessThan(13.5);
  });

  it("does not pump for a short burst, and adds the moments the ball is lost", () => {
    const path = points(20, (t) => (t >= 5 && t < 5.4 ? 0.8 : 0.4));
    expect(planWideSpans(path, path.map(() => null), 20)).toEqual([]);
    expect(planWideSpans(path, path.map(() => null), 20, { extra: [{ start: 12, end: 14 }] })).toEqual([{ start: 12, end: 14 }]);
  });
});

describe("plan checks before rendering", () => {
  it("spots a camera that keeps going back and forth", () => {
    const keys = Array.from({ length: 40 }, (_, index) => ({ t: index * 0.75, x: index % 2 ? 300 : 200 }));
    expect(cameraJitter(keys, [], 600, 30).jittery).toBe(true);
  });

  it("accepts a calm camera and moves on cuts", () => {
    const keys = [{ t: 0, x: 100 }, { t: 4, x: 260 }, { t: 10, x: 260 }, { t: 10.01, x: 900 }, { t: 20, x: 900 }];
    expect(cameraJitter(keys, [10], 600, 30).jittery).toBe(false);
  });

  it("reads black and frozen spans from FFmpeg", () => {
    const log = [
      "[blackdetect @ 0x1] black_start:0 black_end:1.2 black_duration:1.2",
      "[freezedetect @ 0x2] lavfi.freezedetect.freeze_start: 5.5",
      "[freezedetect @ 0x2] lavfi.freezedetect.freeze_duration: 3",
      "[freezedetect @ 0x2] lavfi.freezedetect.freeze_end: 8.5",
    ].join("\n");
    expect(parsePictureProblems(log)).toEqual({ black: [{ start: 0, end: 1.2 }], frozen: [{ start: 5.5, end: 8.5 }], openFreezeStart: null });
  });
});
