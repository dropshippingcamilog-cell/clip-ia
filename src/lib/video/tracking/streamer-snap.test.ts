import { describe, expect, it } from "vitest";
import { cutTimesOf, intersectSpans, snapStreamerChanges } from "./streamer-shots";

const segment = (start: number, end: number, changeBetween?: { from: number; to: number }) => ({ start, end, ...(changeBetween ? { changeBetween } : {}) });

describe("snapStreamerChanges", () => {
  it("moves a change to the cut inside the window nearest to its middle", () => {
    const placed = snapStreamerChanges([segment(0, 10), segment(10, 20, { from: 7, to: 13 })], [2, 8.4, 11.5, 16]);
    // The window is 7–13 s, its middle 10 s: the cuts at 8.4 and 11.5 are inside, and 11.5 is the nearer one.
    expect([placed[0].end, placed[1].start]).toEqual([11.5, 11.5]);
  });

  it("keeps the middle of the window when no cut falls inside it", () => {
    const placed = snapStreamerChanges([segment(0, 10), segment(10, 20, { from: 7, to: 13 })], [2, 16]);
    expect([placed[0].end, placed[1].start]).toEqual([10, 10]);
  });

  it("always leaves the stretches contiguous, and does not change the first start or the last end", () => {
    const placed = snapStreamerChanges([segment(0, 6), segment(6, 12, { from: 4, to: 8 }), segment(12, 20, { from: 10, to: 14 })], [5, 13]);
    expect(placed[0].start).toBe(0);
    expect(placed[2].end).toBe(20);
    expect(placed[0].end).toBe(placed[1].start);
    expect(placed[1].end).toBe(placed[2].start);
    expect(placed[0].end).toBe(5);
    expect(placed[1].end).toBe(13);
  });

  it("does not modify the stretches it was given", () => {
    const original = [segment(0, 10), segment(10, 20, { from: 7, to: 13 })];
    snapStreamerChanges(original, [8]);
    expect(original[0].end).toBe(10);
  });
});

describe("cutTimesOf", () => {
  it("takes the seconds of the samples marked as a cut", () => {
    expect(cutTimesOf([0, 0.5, 1, 1.5], [null, 3, undefined, 0])).toEqual([0.5, 1.5]);
  });
});

describe("intersectSpans", () => {
  it("keeps the part of each span inside the window, and drops slivers", () => {
    expect(intersectSpans([{ start: 0, end: 5 }, { start: 8, end: 12 }, { start: 20, end: 25 }], { start: 3, end: 10 })).toEqual([{ start: 3, end: 5 }, { start: 8, end: 10 }]);
    expect(intersectSpans([{ start: 0, end: 3.02 }], { start: 3, end: 10 })).toEqual([]);
  });
});
