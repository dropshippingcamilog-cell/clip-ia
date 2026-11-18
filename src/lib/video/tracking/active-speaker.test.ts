import { describe, expect, it } from "vitest";
import { activityFromScore, cropMouth, planFaceSegments } from "./active-speaker";

// Detector boxes of a 320x240 letterbox around a 16:9 source: x is the source fraction, y = 0.125 + 0.75 * fraction.
const box = (cx: number, cy: number, w = 0.08) => ({ x1: cx - w / 2, x2: cx + w / 2, y1: 0.125 + 0.75 * (cy - 0.07), y2: 0.125 + 0.75 * (cy + 0.07) });

describe("planFaceSegments", () => {
  const fps = 8;
  const times = Array.from({ length: 40 }, (_, index) => index / fps);

  it("follows one face on every 25 fps frame, in decoded pixels", () => {
    const faces = times.map(() => [box(0.5, 0.4)]);
    const ids = times.map(() => [0]);
    const [segment, ...rest] = planFaceSegments(faces, times, ids, times.map(() => null), 1920, 1080, 960, 540, 125);
    expect(rest).toHaveLength(0);
    expect(segment.first).toBe(0);
    expect(segment.cx).toHaveLength(Math.floor((39 / fps) * 25) + 1);
    expect(segment.cx[30]).toBeCloseTo(480, 0);
    expect(segment.cy[30]).toBeCloseTo(0.4 * 540, 0);
    expect(segment.members).toHaveLength(40);
  });

  it("splits at a camera cut and at a long gap, and drops what is too short to score", () => {
    const faces = times.map((_, index) => (index >= 12 && index < 20 ? [] : index === 39 ? [box(0.3, 0.4)] : [box(0.5, 0.4)]));
    const ids = faces.map((list, index) => list.map(() => (index === 39 ? 1 : 0)));
    const cuts = times.map((t, index) => (index === 28 ? t : null));
    const segments = planFaceSegments(faces, times, ids, cuts, 1920, 1080, 1920, 1080, 125);
    // 0–11 (gap of 1 s), 20–27 (cut), 28–38; the lone face at 39 is too short.
    expect(segments.map((segment) => [segment.members[0].sample, segment.members.at(-1)!.sample])).toEqual([[0, 11], [20, 27], [28, 38]]);
  });
});

describe("cropMouth", () => {
  it("keeps the centre of the face crop, padded with grey outside the picture", () => {
    const width = 200;
    const height = 200;
    // Left half dark, right half bright.
    const gray = Uint8Array.from({ length: width * height }, (_, index) => (index % width < 100 ? 20 : 220));
    const out = new Uint8Array(112 * 112);
    cropMouth(gray, width, height, 40, 100, 100, out, 0);
    expect(out[56 * 112 + 10]).toBe(20);
    expect(out[56 * 112 + 100]).toBe(220);
    // A face at the top-left corner: the crop reaches outside, which reads as 110.
    cropMouth(gray, width, height, 60, 0, 0, out, 0);
    expect(out[0]).toBe(110);
  });
});

describe("activityFromScore", () => {
  it("maps the model's talking score onto the mouth activity scale (4.2 is talking)", () => {
    expect(activityFromScore(-2)).toBe(0);
    expect(activityFromScore(0.55)).toBeCloseTo(4.2, 5);
    expect(activityFromScore(2)).toBe(10);
  });
});
