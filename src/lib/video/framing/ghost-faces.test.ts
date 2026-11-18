import { describe, expect, it } from "vitest";
import { withoutGhostFaces } from "@/lib/video/framing/ghost-faces";
import fixture from "./ghost-faces.fixture.json";

const SAMPLES = 80; // 10 s at 8 per second
const times = Array.from({ length: SAMPLES }, (_, index) => index / 8);
const box = (cx: number, size: number, score: number, cy = 0.4) => ({ x1: cx - size / 2, x2: cx + size / 2, y1: cy - size / 2, y2: cy + size / 2, score });
const main = () => box(0.55, 0.12, 1);
/** A hand taken for a face: small, unsure, in the same place, in short bursts. */
const hand = () => box(0.7, 0.07, 0.65, 0.5);
const inBursts = (index: number) => [10, 11, 12, 30, 31, 32, 33, 55, 56].includes(index);

describe("withoutGhostFaces", () => {
  it("drops a small unsure face that comes and goes next to the real one", () => {
    const frames = times.map((_, index) => (inBursts(index) ? [main(), hand()] : [main()]));
    const result = withoutGhostFaces(frames, times);
    expect(result.ignored).toBe(9);
    expect(result.frames.every((frame) => frame.length === 1)).toBe(true);
  });

  it("keeps a second person who stays in the picture", () => {
    const frames = times.map(() => [main(), hand()]);
    const result = withoutGhostFaces(frames, times);
    expect(result.ignored).toBe(0);
    expect(result.frames).toBe(frames);
  });

  it("keeps a person who is there most of the time even if the detector misses them now and then", () => {
    const frames = times.map((_, index) => (index % 5 === 2 ? [main()] : [main(), hand()]));
    expect(withoutGhostFaces(frames, times).ignored).toBe(0);
  });

  it("leaves alone faces that are not clearly smaller and less sure than the main one", () => {
    const burst = (second: ReturnType<typeof hand>) => times.map((_, index) => (inBursts(index) ? [main(), second] : [main()]));
    expect(withoutGhostFaces(burst(box(0.7, 0.1, 0.65, 0.5)), times).ignored).toBe(0); // almost as big
    expect(withoutGhostFaces(burst(box(0.7, 0.07, 0.86, 0.5)), times).ignored).toBe(0); // sure of itself
    const unsureMain = times.map((_, index) => (inBursts(index) ? [box(0.55, 0.12, 0.8), hand()] : [box(0.55, 0.12, 0.8)]));
    expect(withoutGhostFaces(unsureMain, times).ignored).toBe(0); // no clear main face
  });

  it("does not take the faces of the shot before a cut as proof that a burst after it stays", () => {
    const cuts = times.map((_, index) => (index === 40 ? 5 : null));
    // Something small at the same place for 1.5 s before the cut and a brief burst of it just after.
    const frames = times.map((_, index) => (index >= 28 && index <= 44 ? [main(), hand()] : [main()]));
    expect(withoutGhostFaces(frames, times, []).frames[41]).toHaveLength(2);
    expect(withoutGhostFaces(frames, times, cuts).frames[41]).toHaveLength(1);
  });

  it("keeps the other faces as the very same objects and returns the input when nothing was dropped", () => {
    const real = main();
    const frames = [[real, hand()], ...times.slice(1).map(() => [main()])];
    const result = withoutGhostFaces(frames, times);
    expect(result.ignored).toBe(1);
    expect(result.frames[0][0]).toBe(real);
    const clean = times.map(() => [main()]);
    expect(withoutGhostFaces(clean, times).frames).toBe(clean);
  });

  it("works with empty frames and a single sample", () => {
    expect(withoutGhostFaces([], []).ignored).toBe(0);
    expect(withoutGhostFaces([[main(), hand()]], [0]).ignored).toBe(0); // alone, it is all there is to judge by
    expect(withoutGhostFaces([[], [main()]], [0, 0.125]).ignored).toBe(0);
  });
});

describe("withoutGhostFaces on a real clip", () => {
  // The first 30 s of a one-person interview (faces as x1, y1, x2, y2, score): the speaker waves a hand next to his face
  // and the detector takes the hand for a second, smaller face 17 times.
  const real = fixture as { times: number[]; faces: number[][][] };
  const frames = real.faces.map((faces) => faces.map(([x1, y1, x2, y2, score]) => ({ x1, y1, x2, y2, score })));

  it("drops the hand and never the speaker", () => {
    const result = withoutGhostFaces(frames, real.times);
    expect(result.ignored).toBe(17);
    // One more face, sure of itself and nearly as big, stays: it is not clearly a ghost.
    expect(result.frames.filter((frame) => frame.length > 1)).toHaveLength(1);
    expect(result.frames.every((frame, index) => frames[index].length === 0 || frame.some((face) => face.score >= 0.99))).toBe(true);
  });
});
