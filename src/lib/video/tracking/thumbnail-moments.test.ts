import { describe, expect, it } from "vitest";
import { coverFactors, momentsFromScan } from "./thumbnail-moments";
import type { ClipScan, ScanFace } from "./clip-scan";

const neutral = { aspect: 0.75, heightShare: 0.2, eyesVersusClip: 1, lips: null, faces: 1, voice: null, nearHook: false };

describe("coverFactors", () => {
  it("is 1 for a clean portrait", () => {
    expect(coverFactors(neutral)).toBe(1);
  });

  it("penalises two people close together, faces filling the picture and closed eyes", () => {
    expect(coverFactors({ ...neutral, aspect: 1.2 })).toBeLessThan(0.5);
    expect(coverFactors({ ...neutral, heightShare: 0.7 })).toBeLessThan(0.7);
    expect(coverFactors({ ...neutral, eyesVersusClip: 0.6 })).toBeLessThan(0.7);
    expect(coverFactors({ ...neutral, faces: 2 })).toBeLessThan(1);
  });

  it("prefers expressive, loud moments and the ones next to the hook", () => {
    expect(coverFactors({ ...neutral, lips: 6 })).toBeGreaterThan(1);
    expect(coverFactors({ ...neutral, voice: 1 })).toBeGreaterThan(coverFactors({ ...neutral, voice: 0.1 }));
    expect(coverFactors({ ...neutral, nearHook: true })).toBeGreaterThan(1);
  });
});

function face(overrides: Partial<ScanFace> = {}): ScanFace {
  return { x1: 0.4, y1: 0.3, x2: 0.5, y2: 0.5, score: 1, appearance: [], lips: 0, sharp: 25, eyes: 1.5, ...overrides } as ScanFace;
}

function scanOf(faces: ScanFace[][], voice: number[] | null = null): ClipScan {
  const times = faces.map((_, index) => index * 0.5 + 1);
  return { sourceWidth: 1920, sourceHeight: 1080, duration: faces.length * 0.5 + 2, times, jumps: [], faces, motion: [], tiles: {} as ClipScan["tiles"], voice, wideShotFaces: false, withFaces: true, colors: {} as ClipScan["colors"] } as unknown as ClipScan;
}

describe("momentsFromScan", () => {
  it("does not pick the frame where two heads merge into one wide box", () => {
    // Sample 0 is the biggest and sharpest but its box is wider than tall (a kiss); sample 5 is a clean portrait.
    const merged = face({ x1: 0.3, x2: 0.6, y1: 0.3, y2: 0.55, sharp: 40 });
    const clean = face();
    const scan = scanOf([[merged], [clean], [clean], [clean], [clean], [clean]]);
    const best = momentsFromScan(scan, 100)![0];
    expect(best.t).not.toBeCloseTo(101, 0);
  });

  it("prefers the frame next to the hook when the faces are alike", () => {
    const same = face();
    const scan = scanOf(Array.from({ length: 12 }, () => [same]));
    const best = momentsFromScan(scan, 100, { hook: { start: 104.2, end: 105.5 } })![0];
    expect(best.t).toBeGreaterThan(102.5);
    expect(best.t).toBeLessThan(107);
  });

  it("reports how many people are in the frame", () => {
    const scan = scanOf([[face(), face({ x1: 0.6, x2: 0.7 })], [face(), face({ x1: 0.6, x2: 0.7 })]]);
    expect(momentsFromScan(scan, 0)![0].faces).toBe(2);
  });
});
