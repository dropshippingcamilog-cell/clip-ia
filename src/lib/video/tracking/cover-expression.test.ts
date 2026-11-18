import { afterEach, describe, expect, it } from "vitest";
import { expressionAt, medianOf, type ExpressionSeries } from "./cover-expression";
import { momentsFromScan } from "./thumbnail-moments";
import type { ClipScan, ScanFace } from "./clip-scan";

const SAMPLES = 20;
const calm = (): ExpressionSeries => ({
  eyes: Array(SAMPLES).fill(1),
  lips: Array(SAMPLES).fill(0),
  voice: Array(SAMPLES).fill(0.1),
  faces: Array(SAMPLES).fill({ x: 160, y: 100, height: 60 }),
  change: Array(SAMPLES).fill(2),
  jumps: Array(SAMPLES).fill(false),
  usualEyes: 1,
  usualChange: 2,
});

describe("expressionAt", () => {
  it("is 1 for an ordinary calm frame", () => {
    expect(expressionAt(10, calm())).toBe(1);
  });

  it("likes wide-open eyes (surprise)", () => {
    const series = calm();
    series.eyes[10] = 1.2;
    const wide = expressionAt(10, series);
    series.eyes[10] = 1.4;
    expect(wide).toBeGreaterThan(1);
    expect(expressionAt(10, series)).toBeGreaterThan(wide);
  });

  it("likes a reaction under way: the mouth moving and a strong voice around the frame", () => {
    const series = calm();
    for (let index = 6; index <= 14; index += 1) { series.lips[index] = 6; series.voice[index] = 0.9; }
    expect(expressionAt(10, series)).toBeGreaterThan(1);
    // A single loud blip is not a reaction.
    const blip = calm();
    blip.lips[10] = 6;
    blip.voice[10] = 1;
    expect(expressionAt(10, blip)).toBe(1);
  });

  it("avoids frames next to a cut", () => {
    const series = calm();
    series.jumps[10] = true;
    expect(expressionAt(10, series)).toBeLessThan(0.6);
    expect(expressionAt(9, series)).toBeLessThan(0.6);
    expect(expressionAt(15, series)).toBe(1);
  });

  it("avoids a frame the picture changes a lot on, and one where the face is moving fast", () => {
    const changing = calm();
    changing.change[10] = 20;
    expect(expressionAt(10, changing)).toBeLessThan(1);
    const moving = calm();
    moving.faces[9] = { x: 100, y: 100, height: 60 };
    moving.faces[11] = { x: 160, y: 100, height: 60 };
    expect(expressionAt(10, moving)).toBeLessThan(1);
    // A small drift is normal talking.
    const talking = calm();
    talking.faces[9] = { x: 155, y: 100, height: 60 };
    talking.faces[11] = { x: 165, y: 100, height: 60 };
    expect(expressionAt(10, talking)).toBe(1);
  });

  it("stays inside a sensible range", () => {
    const series = calm();
    series.jumps[10] = true;
    series.change[10] = 50;
    series.faces[9] = { x: 0, y: 0, height: 10 };
    series.faces[11] = { x: 300, y: 200, height: 10 };
    expect(expressionAt(10, series)).toBeGreaterThanOrEqual(0.3);
  });
});

describe("medianOf", () => {
  it("takes the middle value and ignores what is missing", () => {
    expect(medianOf([3, null, 1, 2, undefined], 0)).toBe(2);
    expect(medianOf([], 7)).toBe(7);
  });
});

function face(overrides: Partial<ScanFace> = {}): ScanFace {
  return { x1: 0.4, y1: 0.3, x2: 0.5, y2: 0.5, score: 1, appearance: [], lips: 0, sharp: 25, eyes: 1.5, ...overrides } as ScanFace;
}
function scanOf(faces: ScanFace[][], extra: Partial<ClipScan> = {}): ClipScan {
  const times = faces.map((_, index) => index * 0.5 + 1);
  return { sourceWidth: 1920, sourceHeight: 1080, duration: faces.length * 0.5 + 2, times, jumps: [], faces, motion: [], tiles: {} as ClipScan["tiles"], voice: null, wideShotFaces: false, withFaces: true, colors: {} as ClipScan["colors"], ...extra } as unknown as ClipScan;
}

describe("momentsFromScan with expression", () => {
  afterEach(() => { delete process.env.COVER_EXPRESSION; });

  it("does not pick the frame right after a cut when the faces are alike", () => {
    const same = face();
    const faces = Array.from({ length: 14 }, () => [same]);
    const jumps = faces.map((_, index) => index === 6);
    // The frame at index 6 would win (it is the sharpest), but it follows a cut.
    faces[6] = [face({ sharp: 40 })];
    const best = momentsFromScan(scanOf(faces, { jumps }), 100)![0];
    expect(best.t).not.toBeCloseTo(100 + 1 + 6 * 0.5, 1);
  });

  it("prefers the surprised moment among otherwise equal frames", () => {
    const faces = Array.from({ length: 14 }, (_, index) => [face({ eyes: index === 9 ? 2.2 : 1.5 })]);
    const best = momentsFromScan(scanOf(faces), 100)![0];
    expect(best.t).toBeCloseTo(100 + 1 + 9 * 0.5, 1);
  });

  it("with COVER_EXPRESSION=false the choice is the one of before", () => {
    process.env.COVER_EXPRESSION = "false";
    const faces = Array.from({ length: 14 }, (_, index) => [face({ eyes: index === 9 ? 2.2 : 1.5 })]);
    const jumps = faces.map((_, index) => index === 9);
    const withCut = momentsFromScan(scanOf(faces, { jumps }), 100)!;
    expect(withCut[0].t).toBeCloseTo(100 + 1 + 9 * 0.5, 1);
  });

  it("works with older scans that carry no motion or cut data", () => {
    const faces = Array.from({ length: 6 }, () => [face()]);
    const scan = scanOf(faces);
    delete (scan as Partial<ClipScan>).motion;
    delete (scan as Partial<ClipScan>).jumps;
    expect(momentsFromScan(scan, 0)).not.toBeNull();
  });
});
