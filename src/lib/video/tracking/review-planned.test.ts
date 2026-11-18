import { describe, expect, it } from "vitest";
import { toDetectorX, toDetectorY } from "@/lib/video/reframe";
import { ffmpegResourceArgs } from "@/lib/video/ffmpeg";
import type { ClipScan, ScanFace } from "./clip-scan";
import { correctFollowCropFromRenderedFaces, correctMotionCropFromRenderedAction, faceFramingQuality, plannedActionReview, plannedFaceReview, shouldKeepFramingCorrection } from "./review";
import type { MotionCrop } from "./motion";

const W = 1920;
const H = 1080;
const FPS = 8;
const CROP = 606;

const face = (cx: number, cy: number, height: number): ScanFace => {
  const width = height * (H / W) * 0.8;
  return { x1: toDetectorX(cx - width / 2, W, H), x2: toDetectorX(cx + width / 2, W, H), y1: toDetectorY(cy - height / 2, W, H), y2: toDetectorY(cy + height / 2, W, H), score: 0.9, activity: 0, appearance: [], lips: null };
};
const scanOf = (duration: number, faceAt: number | null, actionAt: number | null = null): ClipScan => {
  const times = Array.from({ length: duration * FPS }, (_, index) => index / FPS);
  return {
    sourceWidth: W, sourceHeight: H, duration, fps: FPS, times, sceneCuts: [], jumps: times.map(() => false),
    faces: times.map(() => (faceAt === null ? [] : [face(faceAt, 0.4, 0.3)])),
    motion: times.map(() => ({ dx: 0, dy: 0, difference: 0, actions: actionAt === null ? [] : [{ cx: actionAt, cy: 0.5, energy: 1200 }] })),
    tiles: { columns: 20, rows: 15, tile: 8, frames: 0, meanLuma: [], lumaStd: [], edges: [], change: [] }, voice: null, wideShotFaces: false, withFaces: true, colors: { grass: 0, wood: 0, blueCourt: 0, samples: 0 },
  };
};
const plan = (x: number) => ({ keys: [{ t: 0, x }], expression: String(x), sourceWidth: W, cropWidth: CROP, height: H, keyframes: 1, facesFound: 1, samples: 1, cuts: 0, split: null, faceEdgeRiskRatio: 0, manualTrackedTargets: 0, confidence: 1, faceY: 0.4 });

describe("framing review before rendering", () => {
  it("sees where the face lands in the planned portrait", () => {
    // Face centred at 960 px; crop from 657 to 1263 px puts it in the middle.
    const review = plannedFaceReview(scanOf(10, 0.5), plan(657), 10);
    expect(review.samples).toBe(20);
    expect(review.observations[0].cx).toBeCloseTo(0.5, 2);
  });

  it("corrects a crop that leaves the face at the edge, before any render", () => {
    const scan = scanOf(10, 0.5);
    const off = plan(500);
    const correction = correctFollowCropFromRenderedFaces(off, plannedFaceReview(scan, off, 10));
    expect(correction.adjusted).toBe(true);
    const after = plannedFaceReview(scan, correction.tracking, 10);
    expect(Math.abs(after.observations[0].cx - 0.5)).toBeLessThan(Math.abs(plannedFaceReview(scan, off, 10).observations[0].cx - 0.5));
  });

  it("recovers a face that the planned crop leaves completely outside the portrait", () => {
    const scan = scanOf(10, 0.5);
    const off = plan(0);
    const before = plannedFaceReview(scan, off, 10);

    expect(before.observations[0].cx).toBeGreaterThan(1);
    const correction = correctFollowCropFromRenderedFaces(off, before);
    const after = plannedFaceReview(scan, correction.tracking, 10);

    expect(correction.adjusted).toBe(true);
    expect(Math.abs(after.observations[0].cx - 0.5)).toBeLessThan(0.03);
  });

  it("corrects a face missed after a cut without moving the neighbouring shots", () => {
    const scan = scanOf(10, null);
    scan.faces = scan.times.map((t) => [face(t < 0.125 || t >= 2.25 ? 0.2646 : 0.49, 0.4, 0.3)]);
    scan.jumps = scan.times.map((_, index) => index === 1 || index === 18);
    const x = Math.round(0.2646 * W - CROP / 2);
    const off = {
      ...plan(x),
      keys: [{ t: 0, x }, { t: 0.067, x }, { t: 0.077, x }, { t: 2.233, x }, { t: 2.243, x }],
      layout: [{ state: "camera" as const, start: 0, end: 10 }],
    };
    const before = correctFollowCropFromRenderedFaces(off, plannedFaceReview(scan, off, 10));
    const after = correctFollowCropFromRenderedFaces(before.tracking, plannedFaceReview(scan, before.tracking, 10));

    expect(before.adjusted).toBe(true);
    expect(before.tracking.keys[0].x).toBe(x);
    expect(before.tracking.keys[1].x).toBe(x);
    expect(before.tracking.keys[2].x).toBeGreaterThan(x + 100);
    expect(before.tracking.keys[3].x).toBeGreaterThan(x + 100);
    expect(before.tracking.keys[4].x).toBe(x);
    expect(shouldKeepFramingCorrection(faceFramingQuality(before), faceFramingQuality(after))).toBe(true);
  });

  it("revisa y recentra al hablante en el plano amplio sin mover el recorte vertical", () => {
    const wideCrop = 1060;
    const tracking = {
      ...plan(1329),
      layout: [{ state: "wide" as const, start: 0, end: 10 }],
      wide: { expression: "430", cropWidth: wideCrop, keys: [{ t: 0, x: 430 }], shots: [{ start: 0, end: 10 }] },
    };
    const before = plannedFaceReview(scanOf(10, 0.85), tracking, 10);
    const correction = correctFollowCropFromRenderedFaces(tracking, before);
    const after = plannedFaceReview(scanOf(10, 0.85), correction.tracking, 10);

    expect(before.observations[0].layout).toBe("wide");
    expect(before.observations[0].cx).toBeGreaterThan(1);
    expect(correction.adjusted).toBe(true);
    expect(correction.tracking.keys).toEqual(tracking.keys);
    expect(correction.tracking.wide?.keys[0].x).toBeGreaterThan(tracking.wide.keys[0].x);
    expect(Math.abs(after.observations[0].cx - 0.5)).toBeLessThan(Math.abs(before.observations[0].cx - 0.5));
  });

  it("asks for a clearer problem after the plan was already reviewed", () => {
    const scan = scanOf(10, 0.5);
    const slightlyOff = plan(600);
    const review = plannedFaceReview(scan, slightlyOff, 10);
    expect(correctFollowCropFromRenderedFaces(slightlyOff, review).adjusted).toBe(true);
    expect(correctFollowCropFromRenderedFaces(slightlyOff, review, true).adjusted).toBe(false);
  });

  it("sees where the action lands, and ignores action outside the crop", () => {
    expect(plannedActionReview(scanOf(10, null, 0.5), plan(657), 10).observations[0].cx).toBeCloseTo(0.5, 2);
    expect(plannedActionReview(scanOf(10, null, 0.05), plan(657), 10).observations).toHaveLength(0);
  });
});

describe("render threads", () => {
  it("gives the filter graphs several threads", () => {
    const args = ffmpegResourceArgs();
    expect(Number(args[args.indexOf("-filter_complex_threads") + 1])).toBeGreaterThan(1);
  });
});

describe("la cámara tranquila no se corrige por cada desvío pequeño", () => {
  it("una cara a un 12 % del centro corrige la cámara clásica, pero no la tranquila", () => {
    const scan = scanOf(10, 0.5);
    // Crop that leaves the face 12 % of the crop width off the centre.
    const x = Math.round(0.5 * W - CROP / 2 - 0.12 * CROP);
    const classicPlan = plan(x);
    const calmPlan = { ...plan(x), calmCamera: true };
    expect(correctFollowCropFromRenderedFaces(classicPlan, plannedFaceReview(scan, classicPlan, 10)).adjusted).toBe(true);
    expect(correctFollowCropFromRenderedFaces(calmPlan, plannedFaceReview(scan, calmPlan, 10)).adjusted).toBe(false);
  });

  it("pero una cara pegada al borde se corrige igual", () => {
    const scan = scanOf(10, 0.5);
    const edge = { ...plan(Math.round(0.5 * W - CROP / 2 - 0.4 * CROP)), calmCamera: true };
    expect(correctFollowCropFromRenderedFaces(edge, plannedFaceReview(scan, edge, 10)).adjusted).toBe(true);
  });

  it("corrige una cara casi fuera del cuadro aunque la mediana del clip sea buena", () => {
    const tracking = { ...plan(657), calmCamera: true, keys: [{ t: 0, x: 657 }, { t: 4, x: 657 }, { t: 5.5, x: 657 }] };
    const observations = Array.from({ length: 20 }, (_, index) => ({
      t: index * 0.5,
      cx: index >= 8 && index <= 10 ? 1.12 : 0.5,
      left: index >= 8 && index <= 10 ? 0.93 : 0.2,
      right: index >= 8 && index <= 10 ? 1.3 : 0.8,
      score: 0.99,
    }));
    const correction = correctFollowCropFromRenderedFaces(tracking, { samples: 20, observations, planned: true });

    expect(correction.faceEdgeRisk).toBeLessThan(0.2);
    expect(correction.medianCenterOffset).toBe(0);
    expect(correction.adjusted).toBe(true);
    expect(correction.tracking.keys[1].x).toBeGreaterThan(tracking.keys[1].x);
  });
});

describe("«Rostro seguro» (edgeSafety)", () => {
  // 10 % of the frames with the face just touching the left edge; the median stays centred.
  const nearEdge = () => ({
    samples: 20,
    observations: Array.from({ length: 20 }, (_, index) => ({
      t: index * 0.5,
      cx: index < 2 ? 0.2 : 0.5,
      left: index < 2 ? 0.01 : 0.3,
      right: index < 2 ? 0.4 : 0.7,
      score: 0.99,
    })),
    planned: true,
  });
  const tracking = { ...plan(657), calmCamera: true, keys: [{ t: 0, x: 657 }, { t: 0.5, x: 657 }, { t: 5, x: 657 }] };

  it("sin la opción, el comportamiento es el de siempre", () => {
    const before = correctFollowCropFromRenderedFaces(tracking, nearEdge());
    expect(before.adjusted).toBe(false);
    expect(correctFollowCropFromRenderedFaces(tracking, nearEdge(), false, false)).toEqual(before);
  });

  it("con la opción, corrige antes una cara que roza el borde", () => {
    const correction = correctFollowCropFromRenderedFaces(tracking, nearEdge(), false, true);
    expect(correction.faceEdgeRisk).toBeCloseTo(0.1, 2);
    expect(correction.adjusted).toBe(true);
  });

  it("corrige un borde sostenido en una toma breve sin mover las tomas vecinas", () => {
    const crop = {
      ...plan(657),
      calmCamera: true,
      keys: [0, 19, 19.5, 20, 20.5, 21, 39].map((t) => ({ t, x: 657 })),
    };
    const observations = Array.from({ length: 80 }, (_, index) => {
      const t = index * 0.5;
      const atEdge = t === 20 || t === 20.5;
      return {
        t,
        cx: atEdge ? 0.2 : 0.5,
        left: atEdge ? 0.01 : 0.3,
        right: atEdge ? 0.4 : 0.7,
        score: 0.99,
      };
    });
    const correction = correctFollowCropFromRenderedFaces(crop, { samples: 80, observations, planned: true }, false, true);

    expect(correction.faceEdgeRisk).toBeCloseTo(0.025, 3);
    expect(correction.adjusted).toBe(true);
    expect(correction.tracking.keys[1].x).toBe(657);
    expect(correction.tracking.keys[2].x).toBeLessThan(657);
    expect(correction.tracking.keys[3].x).toBeLessThan(657);
    expect(correction.tracking.keys[4].x).toBeLessThan(657);
    expect(correction.tracking.keys[5].x).toBe(657);
  });
});

describe("action framing review", () => {
  it("reviews a calm action camera without re-aiming from momentary peaks", () => {
    const tracking = { ...plan(500), calmCamera: true, objective: "Acci\u00f3n principal" } as unknown as MotionCrop;
    const review = { samples: 12, observations: [0.9, 0.91, 0.89].map((cx, index) => ({ t: index + 1, cx, energy: 1200 })) };
    const result = correctMotionCropFromRenderedAction(tracking, review);

    expect(result.samplesWithAction).toBe(3);
    expect(result.adjusted).toBe(false);
    expect(result.tracking).toBe(tracking);
  });
});
