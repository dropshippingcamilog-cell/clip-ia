import { describe, expect, it } from "vitest";
import { chooseSpeakerPath, chooseStaticCropCenter, cropExpression, decodeFaces, DETECT_HEIGHT, DETECT_WIDTH, estimateFaceTrackConfidence, faceAppearanceSimilarity, fillGaps, fitCropCenterToFace, medianSmooth, mouthActivity, planCrop, planSpeakerSplitScreen, planSplitScreen, toSourceX, verticalCropWidth, type FaceObservation } from "@/lib/video/reframe";
import { buildVideoFilter } from "@/lib/video/render";
import { actionFramingQuality, combineManualTargetCenters, correctFixedCropFromRenderedFaces, correctFollowCropFromRenderedFaces, faceFramingQuality, fillMissingManualTrack, motionAnalysisFps, parseSceneCuts, planManualSubjectSplit, shouldKeepFramingCorrection, streamerVisualScanWindows, trackManualMotionObject, type MotionCrop } from "@/lib/video/faces";

describe("face detection output", () => {
  it("keeps confident faces and removes overlapping duplicates", () => {
    const scores = new Float32Array([0.9, 0.1, 0.05, 0.95, 0.1, 0.9, 0.2, 0.8]);
    const boxes = new Float32Array([0, 0, 0.1, 0.1, 0.1, 0.1, 0.3, 0.4, 0.11, 0.11, 0.31, 0.41, 0.6, 0.2, 0.8, 0.5]);
    const faces = decodeFaces(scores, boxes);
    expect(faces).toHaveLength(2);
    expect(faces[0].x1).toBeCloseTo(0.1);
    expect(faces[1].x1).toBeCloseTo(0.6);
  });

  it("maps letterboxed detector positions back to the source", () => {
    // 1920x1080 scaled into 320x240 fills the width, so x is unchanged.
    expect(toSourceX(0.25, 1920, 1080)).toBeCloseTo(0.25);
    // A 4:3 source fills the whole frame too; a square source is padded left and right.
    expect(toSourceX(0.5, 1000, 1000)).toBeCloseTo(0.5);
    expect(toSourceX(12.5 / 320 + 40 / 320, 1000, 1000)).toBeCloseTo(12.5 / 240);
  });

});

describe("camera path", () => {
  it("corrects fixed framing from output evidence without turning it into a moving camera", () => {
    const plan = {
      expression: "500", sourceWidth: 1920, cropWidth: 608, height: 1080,
      keys: [{ t: 0, x: 500 }], keyframes: 1, facesFound: 8, samples: 8, cuts: 0,
      split: null, faceEdgeRiskRatio: 0, manualTrackedTargets: 0, confidence: 0, faceY: null,
    };
    const review = {
      samples: 8,
      observations: Array.from({ length: 6 }, (_, index) => ({ t: index * 0.5, cx: 0.68, left: 0.62, right: 0.74, score: 0.9 })),
    };

    const corrected = correctFixedCropFromRenderedFaces(plan, review);

    expect(corrected.adjusted).toBe(true);
    expect(corrected.tracking.keys).toHaveLength(1);
    expect(corrected.tracking.keys[0].x).toBeGreaterThan(plan.keys[0].x);
    expect(faceFramingQuality(corrected)).toBeLessThan(faceFramingQuality({ ...corrected, medianCenterOffset: 0.02 }));
  });

  it("does not move a fixed crop when rendered face evidence is sparse", () => {
    const plan = {
      expression: "500", sourceWidth: 1920, cropWidth: 608, height: 1080,
      keys: [{ t: 0, x: 500 }], keyframes: 1, facesFound: 8, samples: 8, cuts: 0,
      split: null, faceEdgeRiskRatio: 0, manualTrackedTargets: 0, confidence: 0, faceY: null,
    };
    const review = {
      samples: 8,
      observations: [
        { t: 1, cx: 0.7, left: 0.64, right: 0.76, score: 0.9 },
        { t: 2, cx: 0.7, left: 0.64, right: 0.76, score: 0.9 },
      ],
    };

    const corrected = correctFixedCropFromRenderedFaces(plan, review);

    expect(corrected.adjusted).toBe(false);
    expect(corrected.tracking).toBe(plan);
  });

  it("corrects a follow crop when the rendered face is consistently off centre", () => {
    const plan = {
      expression: "500", sourceWidth: 1920, cropWidth: 606, height: 1080,
      keys: [{ t: 0, x: 500 }], keyframes: 1, facesFound: 8, samples: 8, cuts: 0,
      split: null, faceEdgeRiskRatio: 0, manualTrackedTargets: 0, confidence: 0, faceY: null,
    };
    const review = {
      samples: 8,
      observations: Array.from({ length: 6 }, (_, index) => ({ t: index * 0.5, cx: 0.61, left: 0.56, right: 0.66, score: 0.9 })),
    };

    const corrected = correctFollowCropFromRenderedFaces(plan, review);

    expect(corrected.adjusted).toBe(true);
    expect(corrected.tracking.keys[0].x).toBeGreaterThan(plan.keys[0].x);
  });

  it("keeps a framing correction only when the measured output quality improves enough", () => {
    expect(shouldKeepFramingCorrection(0.5, 0.52)).toBe(true);
    expect(shouldKeepFramingCorrection(0.5, 0.51)).toBe(false);
    expect(shouldKeepFramingCorrection(Number.NaN, 0.9)).toBe(false);
  });

  it("scores action framing by visible action coverage and its distance from centre", () => {
    const review = { samples: 10, observations: [] };
    const wellFramed = actionFramingQuality(review, { samplesWithAction: 8, medianCenterOffset: 0.08 });
    const poorlyFramed = actionFramingQuality(review, { samplesWithAction: 4, medianCenterOffset: 0.3 });

    expect(wellFramed).toBeGreaterThan(poorlyFramed);
  });

  it("prefers a steady action crop when output coverage and centering are equal", () => {
    const review = { samples: 10, observations: [] };
    const planFor = (xs: number[]) => ({ sourceWidth: 1920, keys: xs.map((x, index) => ({ t: index * 0.2, x })) }) as MotionCrop;
    const metrics = { samplesWithAction: 8, medianCenterOffset: 0.08 };

    expect(actionFramingQuality(review, { ...metrics, tracking: planFor([650]) })).toBeGreaterThan(
      actionFramingQuality(review, { ...metrics, tracking: planFor([600, 700, 600, 700, 600]) }),
    );
  });

  it("scores identity appearance and penalizes camera paths with long detection gaps", () => {
    const red = Array.from({ length: 24 }, (_, index) => index % 8 === 2 ? 1 : 0);
    const blue = Array.from({ length: 24 }, (_, index) => index % 8 === 6 ? 1 : 0);
    expect(faceAppearanceSimilarity(red, red)).toBe(1);
    expect(faceAppearanceSimilarity(red, blue)).toBe(0);
    expect(estimateFaceTrackConfidence([{ t: 0, cx: 0.5, confidence: 0.9 }, { t: 1, cx: null, confidence: null }])).toBe(48);
  });

  it("reacquires the same marked person after occlusion even when the people cross positions", () => {
    const appearance = (bin: number) => Array.from({ length: 24 }, (_, index) => index % 8 === bin ? 1 : 0);
    const face = (cx: number, activity: number, bin: number): FaceObservation => ({
      x1: cx - 0.045, y1: 0.3, x2: cx + 0.045, y2: 0.5,
      score: 0.9, activity, appearance: appearance(bin),
    });
    const times = Array.from({ length: 20 }, (_, index) => index * 0.2);
    const frames = times.map((_, index) => {
      if (index < 6) return [face(0.22, 9, 2), face(0.78, 0.2, 6)];
      if (index < 14) return [];
      return [face(0.78, 9, 2), face(0.22, 0.2, 6)];
    });
    const path = chooseSpeakerPath(frames, times, [], { manualTarget: { t: 0.4, cx: 0.22, cy: 0.4 }, speechIntervals: [{ start: 0, end: 4 }] });

    expect(path[17].cx).toBeCloseTo(0.78);
    expect(path[17].confidence).toBeCloseTo(0.9);
  });

  it("keeps the full detected face box inside the crop when the speaker is near an edge", () => {
    const crop = 0.316;
    const left = 0.35;
    const right = 0.46;
    const center = fitCropCenterToFace(0.7, left, right, crop);
    const cropLeft = center - crop / 2;
    const cropRight = center + crop / 2;
    const margin = crop * 0.2;

    expect(cropLeft).toBeLessThanOrEqual(left - margin + 1e-9);
    expect(cropRight).toBeGreaterThanOrEqual(right + margin - 1e-9);
  });

  it("chooses a stable crop around the persistent prominent face", () => {
    const faces = [
      ...Array.from({ length: 6 }, () => ({ left: 0.12, right: 0.22, weight: 1 })),
      { left: 0.76, right: 0.82, weight: 0.12 },
    ];
    const center = chooseStaticCropCenter(faces, 0.32);
    expect(center).toBeLessThan(0.3);
    expect(center - 0.16).toBeLessThanOrEqual(0.12);
    expect(center + 0.16).toBeGreaterThanOrEqual(0.22);
  });

  it("recovers to a visible active speaker when the chosen speaker leaves the frame", () => {
    const face = (cx: number, activity: number): FaceObservation => ({
      x1: cx - 0.04,
      y1: 0.35,
      x2: cx + 0.04,
      y2: 0.45,
      score: 0.9,
      activity,
    });
    const times = Array.from({ length: 12 }, (_, index) => index * 0.2);
    const frames = times.map((_, index) => index < 8
      ? [face(0.3, 10)]
      : [face(0.7, 10)]);
    const path = chooseSpeakerPath(frames, times);

    expect(path.slice(9).every((sample) => sample.cx === 0.7)).toBe(true);
  });

  it("follows the second manually selected face when its quieter reply is still sustained", () => {
    const face = (cx: number, activity: number): FaceObservation => ({
      x1: cx - 0.04,
      y1: 0.35,
      x2: cx + 0.04,
      y2: 0.45,
      score: 0.63,
      activity,
    });
    const times = Array.from({ length: 25 }, (_, index) => index * 0.2);
    const frames = times.map((_, index) => [
      face(0.3, 0),
      face(0.7, index >= 8 && index <= 15 ? 2.2 : 0),
    ]);
    const turns: Array<{ start: number; end: number }> = [];
    const path = chooseSpeakerPath(frames, times, [], {
      manualTargets: [{ t: 0.4, cx: 0.3, cy: 0.4 }, { t: 0.4, cx: 0.7, cy: 0.4 }],
      visualOtherTurns: turns,
      activeSpeakerFollows: true,
    });

    expect(path.slice(9, 15).every((sample) => sample.cx === 0.7)).toBe(true);
    expect(turns).toHaveLength(1);
    expect(turns[0].start).toBeLessThanOrEqual(1.8);
    expect(turns[0].end).toBeGreaterThanOrEqual(2.8);
  });

  it("centres the camera between two marked subjects and uses either subject when one is temporarily missing", () => {
    expect(combineManualTargetCenters([[0.2, null, 0.3], [0.6, 0.8, null]])).toEqual([0.4, 0.8, 0.3]);
  });

  it("adds a split view only when two marked subjects are too far apart for one portrait crop", () => {
    const times = Array.from({ length: 11 }, (_, index) => index * 0.2);
    const targets = [
      { t: 0, cx: 0.2, cy: 0.5, width: 0.1, height: 0.4 },
      { t: 0, cx: 0.8, cy: 0.5, width: 0.1, height: 0.4 },
    ];
    const separated = planManualSubjectSplit(targets, [times.map(() => 0.2), times.map(() => 0.8)], times, times.map(() => null), 1920, 1080, 606, 2);
    expect(separated?.shots).toEqual([{ start: 0, end: 2 }]);
    expect(separated!.windowWidth / separated!.windowHeight).toBeCloseTo(9 / 8, 1);
    expect(separated!.windowWidth % 2).toBe(0);
    expect(separated!.windowHeight % 2).toBe(0);

    const close = planManualSubjectSplit(targets, [times.map(() => 0.45), times.map(() => 0.55)], times, times.map(() => null), 1920, 1080, 606, 2);
    expect(close).toBeNull();
  });

  it("fills gaps and drops one-frame outliers", () => {
    expect(fillGaps([{ t: 0, cx: null }, { t: 0.5, cx: 0.3 }, { t: 1, cx: null }])).toEqual([{ t: 0, cx: 0.3 }, { t: 0.5, cx: 0.3 }, { t: 1, cx: 0.3 }]);
    expect(fillGaps([{ t: 0, cx: null }])).toBeNull();
    expect(medianSmooth([{ t: 0, cx: 0.3 }, { t: 0.5, cx: 0.9 }, { t: 1, cx: 0.3 }])[1].cx).toBe(0.3);
  });

  it("holds still for small movements, pans for moves and cuts for shot changes", () => {
    const width = 1920;
    const crop = 606;
    const steady = planCrop([0, 0.5, 1, 1.5].map((t) => ({ t, cx: 0.5 + (t % 1 ? 0.02 : -0.02) })), width, crop, 2);
    expect(steady).toHaveLength(1);
    const pan = planCrop([{ t: 0, cx: 0.4 }, { t: 0.5, cx: 0.4 }, { t: 1, cx: 0.55 }, { t: 1.5, cx: 0.55 }], width, crop, 2);
    expect(pan.length).toBe(3);
    expect(pan.at(-1)!.t - pan.at(-2)!.t).toBeCloseTo(0.9);
    const cut = planCrop([{ t: 0, cx: 0.2 }, { t: 0.5, cx: 0.2 }, { t: 1, cx: 0.8 }, { t: 1.5, cx: 0.8 }], width, crop, 2, [null, null, 0.99, null]);
    expect(cut.at(-1)!.t - cut.at(-2)!.t).toBeLessThan(0.05);
    for (const key of [...pan, ...cut]) expect(key.x).toBeGreaterThanOrEqual(0);
    for (const key of [...pan, ...cut]) expect(key.x).toBeLessThanOrEqual(width - crop);
  });

  it("jumps exactly on a camera cut instead of panning after it", () => {
    const points = [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => ({ t, cx: t < 0.5 ? 0.4 : 0.55 }));
    const cuts = [null, null, null, 0.47, null, null];
    const keys = planCrop(points, 1920, 606, 1.2, cuts);
    expect(keys.at(-1)!.t).toBeCloseTo(0.47);
    expect(keys.at(-1)!.t - keys.at(-2)!.t).toBeLessThan(0.02);
    // Without the cut mark, the same move is a smooth pan.
    const pan = planCrop(points, 1920, 606, 1.2);
    expect(pan.at(-1)!.t - pan.at(-2)!.t).toBeCloseTo(0.9);
    // Smoothing never mixes the two shots.
    expect(medianSmooth([{ t: 0, cx: 0.2 }, { t: 0.2, cx: 0.2 }, { t: 0.4, cx: 0.8 }, { t: 0.6, cx: 0.8 }], [null, null, 0.39, null])[2].cx).toBe(0.8);
  });

  it("retargets an in-progress action pan when play reverses direction", () => {
    const points = [
      { t: 0, cx: 0.2 },
      { t: 0.25, cx: 0.8 },
      { t: 0.5, cx: 0.8 },
      { t: 0.75, cx: 0.8 },
      { t: 1, cx: 0.2 },
      { t: 1.25, cx: 0.2 },
      { t: 1.5, cx: 0.2 },
    ];
    const keys = planCrop(points, 1920, 606, 1.5, [], { deadZoneFraction: 0.04, panSeconds: 0.5, responsive: true });
    const beforeReversal = keys.find((key) => key.t === 0.75)!;
    const afterReversal = keys.find((key) => key.t === 1)!;
    expect(afterReversal.x).toBeLessThan(beforeReversal.x);
    expect(keys.at(-1)!.x).toBeLessThan(afterReversal.x);
    expect(keys.every((key) => key.x >= 0 && key.x <= 1314)).toBe(true);
  });

  it("recentres the speaker when they drift slightly away from the middle", () => {
    const points = Array.from({ length: 12 }, (_, index) => ({ t: index / 8, cx: index < 2 ? 0.5 : 0.58 }));
    const keys = planCrop(points, 1920, 606, 1.4, [], { deadZoneFraction: 0.05, panSeconds: 0.58, responsive: true });

    expect(keys.at(-1)!.x).toBeGreaterThan(keys[0].x + 100);
    expect(keys.at(-1)!.x).toBeLessThanOrEqual(1920 - 606);
  });

  it("splits wide shots of two people, and only those", () => {
    // 1920x1080 source: in the 320x240 detector frame the picture spans y 0.125–0.875.
    const face = (cx: number, width = 0.05): FaceObservation => ({ x1: cx - width / 2, y1: 0.35, x2: cx + width / 2, y2: 0.45, score: 0.9, activity: 0 });
    const times = Array.from({ length: 50 }, (_, i) => i / 5);
    const twoApart = times.map(() => [face(0.2), face(0.8), face(0.5, 0.02)]);
    const plan = planSplitScreen(twoApart, times, [], 1920, 1080, 606, 10);
    expect(plan?.shots).toEqual([{ start: 0, end: 10 }]);
    expect(plan!.windowWidth / plan!.windowHeight).toBeCloseTo(9 / 8, 1);
    // One person, or two close enough to share a vertical frame: no split.
    expect(planSplitScreen(times.map(() => [face(0.5)]), times, [], 1920, 1080, 606, 10)).toBeNull();
    expect(planSplitScreen(times.map(() => [face(0.45), face(0.55)]), times, [], 1920, 1080, 606, 10)).toBeNull();
    // A wide shot after a cut to a close-up: only the wide shot is split, from the clip start to the cut.
    const mixed = times.map((t) => (t < 5 ? [face(0.2), face(0.8)] : [face(0.5, 0.15)]));
    const cuts = times.map((t) => (Math.abs(t - 5) < 0.01 ? 4.97 : null));
    expect(planSplitScreen(mixed, times, cuts, 1920, 1080, 606, 10)?.shots).toEqual([{ start: 0, end: 4.97 }]);
  });

  it("limits automatic split-window overlap to 30% while keeping both distinct faces in their own panel", () => {
    const face = (cx: number): FaceObservation => ({ x1: cx - 0.02, y1: 0.25, x2: cx + 0.02, y2: 0.45, score: 0.9, activity: 0 });
    const times = Array.from({ length: 50 }, (_, index) => index / 5);
    const rules = { maxOverlapFraction: 0.3, keepFaceOutOfOtherPanel: true };
    const plan = planSplitScreen(times.map(() => [face(0.36), face(0.64)]), times, [], 1920, 1080, 606, 10, 5, [], rules);

    expect(plan?.shots).toEqual([{ start: 0, end: 10 }]);
    expect(plan!.windowWidth).toBeLessThanOrEqual((0.28 * 1920) / 0.7);
    for (const top of plan!.top.centers!) {
      const bottom = plan!.bottom.centers!.find((sample) => sample.t === top.t)!;
      const overlap = Math.max(0, plan!.windowWidth - Math.abs(top.cx - bottom.cx) * 1920) / plan!.windowWidth;
      expect(overlap).toBeLessThanOrEqual(0.3 + 1e-4);
    }
  });

  it("does not split if the two panel crops cannot keep each detected face out of the other panel", () => {
    const face = (cx: number): FaceObservation => ({ x1: cx - 0.15, y1: 0.25, x2: cx + 0.15, y2: 0.45, score: 0.9, activity: 0 });
    const times = Array.from({ length: 50 }, (_, index) => index / 5);
    const rules = { maxOverlapFraction: 0.3, keepFaceOutOfOtherPanel: true };

    expect(planSplitScreen(times.map(() => [face(0.36), face(0.64)]), times, [], 1920, 1080, 606, 10, 5, [], rules)).toBeNull();
  });

  it("keeps auto split faces from filling the panel or touching its edge", () => {
    const times = Array.from({ length: 50 }, (_, index) => index / 5);
    const rules = {
      maxOverlapFraction: 0.3,
      keepFaceOutOfOtherPanel: true,
      faceMarginFraction: 0.06,
      maxFaceHeightFraction: 0.45,
      headroomMultiplier: 4.4,
    };
    const closeFace = (cx: number): FaceObservation => ({ x1: cx - 0.025, y1: 0.2, x2: cx + 0.025, y2: 0.55, score: 0.95, activity: 8 });
    const atTopEdge = (cx: number): FaceObservation => ({ x1: cx - 0.025, y1: 0.13, x2: cx + 0.025, y2: 0.24, score: 0.95, activity: 8 });

    expect(planSplitScreen(times.map(() => [closeFace(0.2), closeFace(0.8)]), times, [], 1920, 1080, 606, 10)).not.toBeNull();
    expect(planSplitScreen(times.map(() => [closeFace(0.2), closeFace(0.8)]), times, [], 1920, 1080, 606, 10, 5, [], rules)).toBeNull();
    expect(planSplitScreen(times.map(() => [atTopEdge(0.2), atTopEdge(0.8)]), times, [], 1920, 1080, 606, 10, 5, [], rules)).toBeNull();
  });

  it("ignores a brief separation and exits split only after people stay together", () => {
    const face = (cx: number): FaceObservation => ({ x1: cx - 0.025, y1: 0.35, x2: cx + 0.025, y2: 0.45, score: 0.9, activity: 0 });
    const times = Array.from({ length: 40 }, (_, index) => index / 5);
    const briefSeparation = times.map((_, index) => index >= 10 && index <= 13
      ? [face(0.2), face(0.8)]
      : [face(0.45), face(0.55)]);
    const sustainedThenTogether = times.map((_, index) => index >= 10 && index <= 18
      ? [face(0.2), face(0.8)]
      : [face(0.45), face(0.55)]);

    expect(planSplitScreen(briefSeparation, times, [], 1920, 1080, 606, 8)).toBeNull();
    expect(planSplitScreen(sustainedThenTogether, times, [], 1920, 1080, 606, 8)?.shots).toEqual([{ start: 1.9, end: 3.7 }]);
  });

  it("debounces short speaker turns and merges quick gaps before opening split-screen", () => {
    const plan = {
      shots: [{ start: 0, end: 5 }],
      windowWidth: 540,
      windowHeight: 480,
      top: { x: "0", y: "0" },
      bottom: { x: "1000", y: "0" },
    };

    expect(planSpeakerSplitScreen(plan, [], null, [{ start: 0.5, end: 1.2 }])).toBeNull();
    expect(planSpeakerSplitScreen(plan, [], null, [{ start: 0.5, end: 1.2 }, { start: 1.4, end: 2.4 }])?.shots).toEqual([{ start: 0.5, end: 2.4 }]);
  });

  it("requires a substantial reply before showing split-screen, even when two faces were marked", () => {
    const plan = {
      shots: [{ start: 0, end: 5 }],
      windowWidth: 540,
      windowHeight: 480,
      top: { x: "0", y: "0" },
      bottom: { x: "1000", y: "0" },
    };
    const briefReply = [{ start: 0.5, end: 1.4 }];
    const substantialReply = [{ start: 0.5, end: 2.1 }];

    expect(planSpeakerSplitScreen(plan, [], null, briefReply, 0.8, 1.1)).toBeNull();
    expect(planSpeakerSplitScreen(plan, [], null, substantialReply, 0.8, 1.1)?.shots).toEqual(substantialReply);
  });

  it("reads the camera cuts printed by FFmpeg's scene detection", () => {
    const printed = "frame:0 pts:384 pts_time:0.025\nlavfi.scene_score=0.000000\nframe:1 pts:896 pts_time:15.025\nlavfi.scene_score=0.612000\nframe:2 pts:900 pts_time:15.058\nlavfi.scene_score=0.010000\n";
    expect(parseSceneCuts(printed)).toEqual([15.025]);
  });

  it("builds a smoothly eased crop expression for FFmpeg", () => {
    expect(cropExpression([{ t: 0, x: 100 }])).toBe("100");
    const expression = cropExpression([{ t: 0, x: 100 }, { t: 1, x: 100 }, { t: 1.6, x: 400 }]);
    expect(expression).toContain("100");
    expect(expression).toContain("(t-1)/0.6");
    expect(expression).toContain("min(max(");
    expect(expression).not.toContain("if(lt(");
  });

  it("keeps long camera paths within FFmpeg's expression nesting limit", () => {
    const expression = cropExpression(Array.from({ length: 140 }, (_, index) => ({ t: index * 0.4, x: 400 + Math.round(Math.sin(index / 5) * 220) })));
    let depth = 0;
    let maxDepth = 0;
    for (const character of expression) {
      if (character === "(") { depth += 1; maxDepth = Math.max(maxDepth, depth); }
      else if (character === ")") depth -= 1;
    }
    expect(depth).toBe(0);
    expect(maxDepth).toBeLessThan(20);
    expect(expression).not.toContain("if(lt(");
  });

  it("uses the moving crop only when tracking is available", () => {
    expect(verticalCropWidth(1920, 1080)).toBe(606);
    expect(verticalCropWidth(1080, 1920)).toBeNull();
    expect(buildVideoFilter("follow", true, null, { expression: "if(lt(t,1),0,10)", cropWidth: 606, height: 1080 })).toBe("[0:v]crop=w=606:h=1080:x='min(max(if(lt(t,1),0,10),0),max(0,iw-ow))':y=0,scale=1080:1920,setsar=1,fps=30,format=yuv420p[v]");
    expect(buildVideoFilter("follow", true, null, null)).toContain("force_original_aspect_ratio=increase,crop=1080:1920");
  });

  it("renders Kick streamer framing as a tracked vertical crop without a blurred background", () => {
    const graph = buildVideoFilter("kick_streamer", true, null, { expression: "300", cropWidth: 606, height: 1080, split: null });
    expect(graph).toContain("crop=w=606:h=1080");
    expect(graph).not.toContain("boxblur");
  });

  it("renders manual two-subject split shots in motion mode", () => {
    const graph = buildVideoFilter("motion", true, null, {
      expression: "300",
      cropWidth: 606,
      height: 1080,
      split: { shots: [{ start: 1, end: 2 }], windowWidth: 510, windowHeight: 454, top: { x: "200", y: "313" }, bottom: { x: "1200", y: "313" } },
    });
    expect(graph).toContain("vstack=inputs=2");
    expect(graph).toContain("enable='between(t,1.000,2.000)'");
    expect(graph).toContain("overlay=0:0");
  });

  it("renders user-directed crops in the chosen aspect ratio with eased camera keyframes", () => {
    const manualEdit = {
      format: "square" as const,
      zoom: 1.4,
      keyframes: [{ t: 0, cx: 0.25, cy: 0.4 }, { t: 3, cx: 0.72, cy: 0.55 }],
      splitShots: [],
    };
    const graph = buildVideoFilter("blur", true, null, null, 3, manualEdit);
    expect(graph).toContain("crop=w='trunc(min(iw,ih*1.000000)/1.4000/2)*2'");
    expect(graph).toContain("scale=1080:1080");
    expect(graph).toContain("0.25");
    expect(graph).toContain("0.47");
    expect(graph).not.toContain("boxblur");
  });

  it("applies a manually timed split in a landscape output", () => {
    const graph = buildVideoFilter("follow", true, null, null, 6, {
      format: "landscape",
      zoom: 1,
      keyframes: [{ t: 0, cx: 0.5, cy: 0.5 }],
      splitShots: [{ start: 2, end: 4, top: { cx: 0.3, cy: 0.4 }, bottom: { cx: 0.7, cy: 0.5 } }],
    });
    expect(graph).toContain("scale=1920:1080");
    expect(graph).toContain("vstack=inputs=2");
    expect(graph).toContain("enable='between(t,2.000,4.000)'");
    expect(graph).toContain("fade=t=in");
    expect(graph).not.toContain("force_original_aspect_ratio=increase");
  });

  it("uses the selected source interval inside both manual split panels", () => {
    const graph = buildVideoFilter("follow", true, null, null, 6, {
      format: "portrait",
      zoom: 1,
      keyframes: [{ t: 0, cx: 0.5, cy: 0.5 }],
      splitShots: [{ start: 2, end: 4, top: { cx: 0.3, cy: 0.5 }, bottom: { cx: 0.7, cy: 0.5 } }],
    });

    expect(graph).toContain("[manualsrc1]trim=start=2.000:end=4.000,setpts=PTS-STARTPTS[manualsplitinputtop0]");
    expect(graph).toContain("[manualsrc2]trim=start=2.000:end=4.000,setpts=PTS-STARTPTS[manualsplitinputbottom0]");
    expect(graph).toContain("enable='between(t,2.000,4.000)'");
    expect(graph).toContain("eof_action=pass:shortest=0:repeatlast=0");
    expect(graph).not.toContain("shortest=1");
  });
});

describe("manual motion target", () => {
  it("uses denser subject samples for short clips and caps analysis rate on long clips", () => {
    expect(motionAnalysisFps(15)).toBe(8);
    expect(motionAnalysisFps(60)).toBe(6);
    expect(motionAnalysisFps(120)).toBe(4);
    expect(motionAnalysisFps(240)).toBe(2);
    expect(motionAnalysisFps(600)).toBe(1);
  });

  it("interpolates short tracking gaps but never interpolates across a camera cut", () => {
    const interpolated = fillMissingManualTrack([0.2, null, 0.4, null, 0.8], [null, null, null, 1.5, null], 0.5, 2);
    expect(interpolated[0]).toBe(0.2);
    expect(interpolated[1]).toBeCloseTo(0.3);
    expect(interpolated.slice(2)).toEqual([0.4, 0.8, 0.8]);
    expect(fillMissingManualTrack([0.2, null, null, null, 0.8], Array.from({ length: 5 }, () => null), 0.5, 2))
      .toEqual([0.2, 0.2, 0.2, 0.2, 0.8]);
  });

  it("tracks a marked textured object forward and backward", () => {
    const frames = Array.from({ length: 5 }, (_, frameIndex) => {
      const frame = new Uint8Array(160 * 120).fill(24);
      const left = 45 + frameIndex * 5;
      const top = 45;
      for (let y = 0; y < 12; y += 1) {
        for (let x = 0; x < 12; x += 1) frame[(top + y) * 160 + left + x] = 90 + ((x * 13 + y * 7) % 150);
      }
      return frame;
    });
    const target = { t: 2, cx: 61 / 160, cy: 36 / 90, width: 12 / 160, height: 12 / 90 };
    const tracked = trackManualMotionObject(frames, target, 1, 16, 9, Array.from({ length: 5 }, () => null));

    expect(tracked.samples).toBe(5);
    expect(tracked.points[0]).toBeCloseTo(51 / 160, 1);
    expect(tracked.points[4]).toBeCloseTo(71 / 160, 1);
  });

  it("does not continue a marked object through a camera cut", () => {
    const frames = Array.from({ length: 5 }, (_, frameIndex) => {
      const frame = new Uint8Array(160 * 120).fill(24);
      const left = 45 + frameIndex * 5;
      for (let y = 45; y < 57; y += 1) for (let x = 0; x < 12; x += 1) frame[y * 160 + left + x] = 90 + ((x * 13 + y * 7) % 150);
      return frame;
    });
    const target = { t: 2, cx: 61 / 160, cy: 36 / 90, width: 12 / 160, height: 12 / 90 };
    const cuts = Array.from({ length: 5 }, () => null as number | null);
    cuts[3] = 1.5;
    const tracked = trackManualMotionObject(frames, target, 1, 16, 9, cuts);

    expect(tracked.points[3]).toBeNull();
    expect(tracked.points[4]).toBeNull();
  });
});

describe("Kick VOD visual scan budget", () => {
  it("covers a short stream with one bounded window", () => {
    expect(streamerVisualScanWindows(0, 120)).toEqual([{ start: 0, end: 120 }]);
  });

  it("spreads no more than twenty minutes of sampling across a long VOD", () => {
    const windows = streamerVisualScanWindows(0, 7200);
    expect(windows).toHaveLength(8);
    expect(windows[0].start).toBe(0);
    expect(windows.at(-1)?.end).toBe(7200);
    expect(windows.reduce((sum, window) => sum + window.end - window.start, 0)).toBe(1200);
    expect(windows.every((window) => window.end - window.start === 150)).toBe(true);
  });
});

describe("active speaker", () => {
  const face = { x1: 0.25, y1: 0.25, x2: 0.5, y2: 0.75, score: 0.9 };
  const blank = () => new Uint8Array(DETECT_WIDTH * DETECT_HEIGHT).fill(100);
  const paint = (frame: Uint8Array, y0: number, y1: number, value: number) => {
    for (let y = Math.floor(y0 * DETECT_HEIGHT); y < y1 * DETECT_HEIGHT; y += 1) for (let x = Math.floor(0.3 * DETECT_WIDTH); x < 0.45 * DETECT_WIDTH; x += 1) frame[y * DETECT_WIDTH + x] = value;
    return frame;
  };

  it("scores lip movement but not whole-head movement", () => {
    const talking = mouthActivity(blank(), paint(blank(), 0.6, 0.72, 160), face);
    const nodding = mouthActivity(blank(), paint(paint(blank(), 0.6, 0.72, 160), 0.3, 0.45, 160), face);
    expect(talking).toBeGreaterThan(10);
    expect(nodding).toBeLessThan(talking / 2);
  });

  it("aligns the previous face before comparing mouth motion when the head moves", () => {
    const previousFace = { ...face };
    const currentFace = { ...face, x1: face.x1 + 0.1, x2: face.x2 + 0.1 };
    const drawMouth = (frame: Uint8Array, target: typeof face) => {
      const left = Math.floor(target.x1 * DETECT_WIDTH + (target.x2 - target.x1) * DETECT_WIDTH * 0.2);
      const right = Math.ceil(target.x1 * DETECT_WIDTH + (target.x2 - target.x1) * DETECT_WIDTH * 0.8);
      const top = Math.floor(target.y1 * DETECT_HEIGHT + (target.y2 - target.y1) * DETECT_HEIGHT * 0.68);
      const bottom = Math.ceil(target.y1 * DETECT_HEIGHT + (target.y2 - target.y1) * DETECT_HEIGHT * 0.94);
      for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) frame[y * DETECT_WIDTH + x] = 160;
      return frame;
    };
    const previous = drawMouth(blank(), previousFace);
    const current = drawMouth(blank(), currentFace);

    expect(mouthActivity(previous, current, currentFace, previousFace)).toBeLessThan(1);
  });

  it("holds the dominant speaker as the base and marks the other speaker's turns", () => {
    const big = (activity: number): FaceObservation => ({ x1: 0.6, y1: 0.2, x2: 0.9, y2: 0.7, score: 0.9, activity });
    const small = (activity: number): FaceObservation => ({ x1: 0.15, y1: 0.3, x2: 0.3, y2: 0.55, score: 0.9, activity });
    const frames: FaceObservation[][] = [];
    for (let index = 0; index < 20; index += 1) frames.push([big(0.3), small(6)]);
    for (let index = 0; index < 20; index += 1) frames.push([big(7), small(0.2)]);
    const visualOtherTurns: Array<{ start: number; end: number }> = [];
    const path = chooseSpeakerPath(frames, frames.map((_, index) => index / 5), [], { visualOtherTurns });
    expect(path[5].cx).toBeCloseTo(0.75);
    expect(path[19].cx).toBeCloseTo(0.75);
    expect(path[30].cx).toBeCloseTo(0.75);
    expect(visualOtherTurns).toHaveLength(1);
    expect(visualOtherTurns[0].start).toBe(0);
    expect(visualOtherTurns[0].end).toBeGreaterThanOrEqual(3.5);
    expect(visualOtherTurns[0].end).toBeLessThan(5);
  });

  it("uses transcript speech timing to avoid promoting a reacting listener", () => {
    const listener = (activity: number): FaceObservation => ({ x1: 0.6, y1: 0.2, x2: 0.9, y2: 0.7, score: 0.9, activity });
    const speaker = (activity: number): FaceObservation => ({ x1: 0.15, y1: 0.3, x2: 0.3, y2: 0.55, score: 0.9, activity });
    const frames: FaceObservation[][] = [];
    for (let index = 0; index < 20; index += 1) frames.push([listener(0.2), speaker(8)]);
    for (let index = 0; index < 30; index += 1) frames.push([listener(10), speaker(0.2)]);
    const speechIntervals = [{ start: 0, end: 4 }];

    const path = chooseSpeakerPath(frames, frames.map((_, index) => index / 5), [], { speechIntervals });

    expect(path[5].cx).toBeCloseTo(0.225);
    expect(path[30].cx).toBeCloseTo(0.225);
  });

  it("does not let a face clipped at the frame edge outweigh a clearly framed speaker", () => {
    const speaker = (activity: number): FaceObservation => ({ x1: 0.28, y1: 0.25, x2: 0.44, y2: 0.65, score: 0.95, activity });
    const edgeBystander = (activity: number): FaceObservation => ({ x1: 0.01, y1: 0.28, x2: 0.1, y2: 0.48, score: 0.95, activity });
    const frames = Array.from({ length: 32 }, () => [speaker(8), edgeBystander(30)]);
    const path = chooseSpeakerPath(frames, frames.map((_, index) => index / 8), [], { speechIntervals: [{ start: 0, end: 4 }] });

    expect(path.slice(5, 28).every((sample) => sample.cx === 0.36)).toBe(true);
  });

  it("ignores a brief secondary mouth movement without changing the primary crop", () => {
    const primary = (activity: number): FaceObservation => ({ x1: 0.6, y1: 0.2, x2: 0.9, y2: 0.7, score: 0.9, activity });
    const secondary = (activity: number): FaceObservation => ({ x1: 0.15, y1: 0.3, x2: 0.3, y2: 0.55, score: 0.9, activity });
    const times = Array.from({ length: 21 }, (_, index) => index / 5);
    const frames = times.map((_, index) => index >= 6 && index <= 9
      ? [primary(0.2), secondary(8)]
      : [primary(7), secondary(0.2)]);
    const visualOtherTurns: Array<{ start: number; end: number }> = [];

    const path = chooseSpeakerPath(frames, times, [], { speechIntervals: [{ start: 0, end: 4 }], visualOtherTurns });

    expect(path[10].cx).toBeCloseTo(0.75);
    expect(visualOtherTurns).toHaveLength(0);
  });

  it("keeps the established lead through a brief secondary reply in follow mode", () => {
    const primary = (activity: number): FaceObservation => ({ x1: 0.6, y1: 0.2, x2: 0.9, y2: 0.7, score: 0.9, activity });
    const secondary = (activity: number): FaceObservation => ({ x1: 0.15, y1: 0.3, x2: 0.3, y2: 0.55, score: 0.9, activity });
    const times = Array.from({ length: 32 }, (_, index) => index / 8);
    const frames = times.map((_, index) => index >= 12 && index <= 16
      ? [primary(0.2), secondary(8)]
      : [primary(8), secondary(0.2)]);

    const path = chooseSpeakerPath(frames, times, [], {
      speechIntervals: [{ start: 0, end: 4 }],
      activeSpeakerFollows: true,
    });

    for (const sample of path.slice(13, 16)) expect(sample.cx).toBeCloseTo(0.75);
    expect(path[20].cx).toBeCloseTo(0.75);
  });

  it("hands the lead to a sustained, dominant secondary speaker and back on the next sustained turn", () => {
    const primary = (activity: number): FaceObservation => ({ x1: 0.6, y1: 0.2, x2: 0.9, y2: 0.7, score: 0.9, activity });
    const secondary = (activity: number): FaceObservation => ({ x1: 0.15, y1: 0.3, x2: 0.3, y2: 0.55, score: 0.9, activity });
    const times = Array.from({ length: 96 }, (_, index) => index / 8);
    const frames = times.map((_, index) => times[index] >= 2 && times[index] < 6.75
      ? [primary(0.2), secondary(8)]
      : [primary(8), secondary(0.2)]);
    const path = chooseSpeakerPath(frames, times, [], {
      speechIntervals: [{ start: 0, end: 12 }],
      activeSpeakerFollows: true,
      minimumActiveTurn: 1.0,
      minimumLeadTurn: 1.8,
      leadWindowSeconds: 8,
      minimumLeadShare: 0.55,
    });

    expect(path[16].cx).toBeCloseTo(0.75);
    expect(path[30].cx).toBeCloseTo(0.225);
    expect(path[56].cx).toBeCloseTo(0.225);
    expect(path[88].cx).toBeCloseTo(0.75);
  });

  it("keeps the lead through a brief three-frame reply at the denser speaker sampling rate", () => {
    const primary = (activity: number): FaceObservation => ({ x1: 0.6, y1: 0.2, x2: 0.9, y2: 0.7, score: 0.9, activity });
    const secondary = (activity: number): FaceObservation => ({ x1: 0.15, y1: 0.3, x2: 0.3, y2: 0.55, score: 0.9, activity });
    const times = Array.from({ length: 40 }, (_, index) => index / 8);
    const frames = times.map((_, index) => index >= 24 && index <= 26
      ? [primary(0.2), secondary(8)]
      : [primary(7), secondary(0.2)]);
    const visualOtherTurns: Array<{ start: number; end: number }> = [];

    const path = chooseSpeakerPath(frames, times, [], { speechIntervals: [{ start: 0, end: 4.9 }], visualOtherTurns });

    expect(path[25].cx).toBeCloseTo(0.75);
    expect(visualOtherTurns).toHaveLength(0);
  });

  it("holds the current speaker through an occlusion before accepting a sustained reply", () => {
    const primary = (activity: number): FaceObservation => ({ x1: 0.58, y1: 0.2, x2: 0.88, y2: 0.7, score: 0.9, activity });
    const secondary = (activity: number): FaceObservation => ({ x1: 0.12, y1: 0.3, x2: 0.3, y2: 0.58, score: 0.9, activity });
    const times = Array.from({ length: 48 }, (_, index) => index / 8);
    const frames = times.map((_, index) => {
      if (index < 16) return [primary(8), secondary(0.2)];
      if (index < 28) return [secondary(8)];
      return [primary(8), secondary(0.2)];
    });
    const path = chooseSpeakerPath(frames, times, [], { speechIntervals: [{ start: 0, end: 6 }], activeSpeakerFollows: true });

    expect(path[21].cx).toBeCloseTo(0.73);
    expect(path[23].cx).toBeCloseTo(0.73);
    expect(path[24].cx).toBeCloseTo(0.21);
  });

  it("does not let a short listener burst override a larger established speaker", () => {
    const primary = (activity: number): FaceObservation => ({ x1: 0.58, y1: 0.2, x2: 0.88, y2: 0.7, score: 0.9, activity });
    const listener = (activity: number): FaceObservation => ({ x1: 0.12, y1: 0.3, x2: 0.3, y2: 0.58, score: 0.9, activity });
    const times = Array.from({ length: 56 }, (_, index) => index / 8);
    const frames = times.map((_, index) => {
      const burst = index >= 18 && index <= 21;
      return [primary(7), listener(burst ? 14 : 0.2)];
    });
    const turns: Array<{ start: number; end: number }> = [];
    const path = chooseSpeakerPath(frames, times, [], { speechIntervals: [{ start: 0, end: 6.5 }], visualOtherTurns: turns });

    expect(path.every((sample) => sample.cx === 0.73)).toBe(true);
    expect(turns).toHaveLength(0);
  });

  it("falls back to the most prominent face when nobody visibly talks", () => {
    const frames: FaceObservation[][] = Array.from({ length: 10 }, () => [
      { x1: 0.6, y1: 0.2, x2: 0.9, y2: 0.7, score: 0.9, activity: 0.1 },
      { x1: 0.15, y1: 0.3, x2: 0.3, y2: 0.55, score: 0.9, activity: 0.2 },
    ]);
    expect(chooseSpeakerPath(frames, frames.map((_, index) => index / 5))[5].cx).toBeCloseTo(0.75);
  });
});
