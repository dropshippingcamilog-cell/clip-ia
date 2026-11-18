import { describe, expect, it } from "vitest";
import { linkFaceTracks, lipMotion, speakingSync, voiceRhythm } from "./av-sync";

const FPS = 8;
// A voice that rises and falls like syllables, with the given talking pattern (true = someone speaks).
const voice = (frames: number, talking: (index: number) => boolean) =>
  Array.from({ length: frames }, (_, index) => (talking(index) ? 0.05 + 0.04 * Math.abs(Math.sin(index * 1.7)) : 0.002));

describe("who talks, from voice and lips", () => {
  it("measures lip movement but not a whole-head move", () => {
    const width = 100;
    const height = 100;
    const previous = new Uint8Array(width * height).fill(100);
    const mouthOpen = Uint8Array.from(previous);
    for (let y = 72; y < 92; y += 1) for (let x = 35; x < 65; x += 1) mouthOpen[y * width + x] = 30;
    const face = { x1: 0.2, y1: 0.1, x2: 0.8, y2: 0.95 };
    expect(lipMotion(previous, mouthOpen, width, height, face)).toBeGreaterThan(20);
    // Everything changed (a head turn, a flash): the upper face moved as much as the mouth.
    const allChanged = new Uint8Array(width * height).fill(40);
    expect(lipMotion(previous, allChanged, width, height, face)).toBeLessThan(15);
  });

  it("keeps the same person on the same track and starts new tracks after a cut", () => {
    const left = { x1: 0.1, y1: 0.2, x2: 0.2, y2: 0.4 };
    const right = { x1: 0.7, y1: 0.2, x2: 0.8, y2: 0.4 };
    const ids = linkFaceTracks([[left, right], [right, left], [left]], [null, null, 2]);
    expect(ids[1]).toEqual([ids[0][1], ids[0][0]]);
    expect(ids[2][0]).not.toBe(ids[0][0]);
  });

  it("uses scene-mode camera motion to keep a face linked through a fast pan", () => {
    const frames = Array.from({ length: 6 }, (_, index) => {
      const cx = 0.2 + index * 0.14;
      return [{ x1: cx - 0.05, y1: 0.2, x2: cx + 0.05, y2: 0.4 }];
    });
    const motion = frames.map((_, index) => index ? { dx: 0.14, dy: 0 } : null);
    const baseline = linkFaceTracks(frames);
    const compensated = linkFaceTracks(frames, [], motion);

    expect(new Set(baseline.flat()).size).toBeGreaterThan(1);
    expect(new Set(compensated.flat()).size).toBe(1);
  });

  it("keeps speaker identity through one missed face detection", () => {
    const face = (cx: number) => ({ x1: cx - 0.05, y1: 0.2, x2: cx + 0.05, y2: 0.4 });
    const first = face(0.3);
    const second = face(0.75);
    const ids = linkFaceTracks([[first, second], [face(0.73)], [face(0.38), face(0.71)]]);
    expect(ids[2][0]).toBe(ids[0][0]);
    expect(ids[2][1]).toBe(ids[0][1]);
  });

  it("uses recent movement to keep identities when two people cross", () => {
    const face = (cx: number) => ({ x1: cx - 0.06, y1: 0.2, x2: cx + 0.06, y2: 0.4 });
    const ids = linkFaceTracks([
      [face(0.35), face(0.65)],
      [face(0.45), face(0.55)],
      [face(0.55), face(0.45)],
    ]);
    expect(ids[2]).toEqual(ids[0]);
  });

  it("uses appearance as a secondary cue when two faces overlap during a crossing", () => {
    const face = (cx: number, appearance: number[]) => ({ x1: cx - 0.06, y1: 0.2, x2: cx + 0.06, y2: 0.4, appearance });
    const red = [3, 0, 0, 0, 0, 0];
    const blue = [0, 0, 0, 3, 0, 0];
    const ids = linkFaceTracks([
      [face(0.42, red), face(0.58, blue)],
      // Equal boxes make location ambiguous; reverse detector ordering to exercise appearance matching.
      [face(0.5, blue), face(0.5, red)],
      [face(0.58, red), face(0.42, blue)],
    ]);
    expect(ids[1]).toEqual([ids[0][1], ids[0][0]]);
    expect(ids[2]).toEqual(ids[0]);
  });

  it("reacquires a face after several missed samples only when its appearance agrees", () => {
    const face = (cx: number, appearance: number[]) => ({ x1: cx - 0.05, y1: 0.2, x2: cx + 0.05, y2: 0.4, appearance });
    const red = [3, 0, 0, 0, 0, 0];
    const blue = [0, 0, 0, 3, 0, 0];
    const reacquired = linkFaceTracks([[face(0.3, red)], [], [], [], [face(0.36, red)]]);
    const conflicting = linkFaceTracks([[face(0.3, red)], [], [], [], [face(0.36, blue)]]);
    expect(reacquired[4][0]).toBe(reacquired[0][0]);
    expect(conflicting[4][0]).not.toBe(conflicting[0][0]);
  });

  it("keeps the speaking face matched to the voice across a missed sample", () => {
    const frames = 80;
    const envelope = voice(frames, () => true);
    const { rhythm } = voiceRhythm(envelope);
    const face = (cx: number) => ({ x1: cx - 0.05, y1: 0.2, x2: cx + 0.05, y2: 0.4 });
    const boxes = Array.from({ length: frames }, (_, index) => index === 32
      ? [face(0.72)]
      : [face(0.3), face(0.72)]);
    const lips = Array.from({ length: frames }, (_, index) => index === 32
      ? [Math.abs(Math.cos(index * 0.9)) * 5]
      : [rhythm[index] * 10 + 0.5, Math.abs(Math.cos(index * 0.9)) * 5]);
    const sync = speakingSync(lips, linkFaceTracks(boxes), envelope, FPS);

    expect(sync.confident).toBe(true);
    expect(sync.factors[40][0]).toBeGreaterThan(1.2);
    expect(sync.factors[40][1]).toBeLessThan(1);
  });

  it("finds the voiced parts above the background noise", () => {
    const { voiced } = voiceRhythm(voice(80, (index) => index >= 40));
    expect(voiced.slice(0, 40).some(Boolean)).toBe(false);
    expect(voiced.slice(45).filter(Boolean).length).toBeGreaterThan(30);
  });

  it("weighs up the face whose lips follow the voice and down the one that does not", () => {
    const frames = 120;
    const envelope = voice(frames, () => true);
    const { rhythm } = voiceRhythm(envelope);
    // Face 0 moves its lips with the voice; face 1 (a listener) moves its mouth at other moments.
    const lips = Array.from({ length: frames }, (_, index) => [rhythm[index] * 10 + 0.5, Math.abs(Math.cos(index * 0.9)) * 5]);
    const tracks = Array.from({ length: frames }, () => [0, 1]);
    const sync = speakingSync(lips, tracks, envelope, FPS);
    const middle = sync.factors[60];
    expect(middle[0]).toBeGreaterThan(1.2);
    expect(middle[1]).toBeLessThan(1);
    expect(sync.confident).toBe(true);
  });

  it("keeps ordinary single-face tracking unchanged and can verify a solo singer when requested", () => {
    const frames = 60;
    const envelope = voice(frames, () => true);
    const { rhythm } = voiceRhythm(envelope);
    const lips = rhythm.map((value) => [value * 10 + 0.5]);
    const tracks = lips.map(() => [0]);
    const single = speakingSync(lips, tracks, envelope, FPS);
    const music = speakingSync(lips, tracks, envelope, FPS, { allowSingleFace: true });
    expect(single.factors.every((row) => row[0] === 1)).toBe(true);
    expect(music.factors.slice(16, 44).some((row) => row[0] > 1.2)).toBe(true);
  });

  it("changes nothing without audio", () => {
    const silent = speakingSync([[1, 2]], [[0, 1]], null, FPS);
    expect(silent.factors).toEqual([[1, 1]]);
    expect(silent.confident).toBe(false);
  });
});
