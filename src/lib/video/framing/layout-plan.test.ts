import { describe, expect, it } from "vitest";
import { clipSplitLayoutToAvailableSpans, foldBriefSplitSegments, planLayout, type LayoutSample } from "./layout-plan";
import { FOLLOW_LAYOUT_STABILITY } from "./speaker-follow-policy";

const RATE = 8;
const base = { cropFraction: 0.32, wideFraction: 0.55, speech: [], minSegmentSeconds: 3, maxChangesPerMinute: 4 };
// Two people whose faces span `width` of the picture at each moment.
const samplesFor = (duration: number, widthAt: (t: number) => number | null, splitAvailable = true): LayoutSample[] =>
  Array.from({ length: Math.round(duration * RATE) }, (_, index) => {
    const t = index / RATE;
    const width = widthAt(t);
    return { t, faces: width === null ? 1 : 2, span: width === null ? null : { left: 0.5 - width / 2, right: 0.5 + width / 2 }, splitAvailable };
  });
const noCuts = (samples: LayoutSample[]) => samples.map(() => null);

describe("layout plan", () => {
  it("keeps two people who fit together in one shot, without splitting", () => {
    const samples = samplesFor(30, () => 0.2);
    expect(planLayout(samples, { ...base, cuts: noCuts(samples), duration: 30 })).toEqual([{ state: "camera", start: 0, end: 30 }]);
  });

  it("splits only while they are too far apart, and comes back once", () => {
    const samples = samplesFor(30, (t) => (t < 15 ? 0.7 : 0.2));
    const plan = planLayout(samples, { ...base, cuts: noCuts(samples), duration: 30 });
    expect(plan.map((segment) => segment.state)).toEqual(["split", "camera"]);
    expect(plan[0].end).toBeGreaterThan(13);
    expect(plan[0].end).toBeLessThan(17);
  });

  it("keeps auto framing in a single or wide shot when only one visible person has speaking evidence", () => {
    const samples = samplesFor(20, () => 0.8).map((sample) => ({ ...sample, splitSpeakerEvidence: false }));
    const plan = planLayout(samples, { ...base, cuts: noCuts(samples), duration: 20, requireSplitEvidence: true });

    expect(plan.some((segment) => segment.state === "split")).toBe(false);
  });

  it("allows auto split when both visible people have sustained speaking evidence", () => {
    const samples = samplesFor(20, () => 0.8).map((sample) => ({ ...sample, splitSpeakerEvidence: true }));
    const plan = planLayout(samples, { ...base, cuts: noCuts(samples), duration: 20, requireSplitEvidence: true });

    expect(plan.map((segment) => segment.state)).toEqual(["split"]);
  });

  it("preserves an explicit always-split choice even when auto evidence is required", () => {
    const samples = samplesFor(20, () => 0.8).map((sample) => ({ ...sample, splitSpeakerEvidence: false }));
    const plan = planLayout(samples, { ...base, cuts: noCuts(samples), duration: 20, mode: "always", requireSplitEvidence: true });

    expect(plan.map((segment) => segment.state)).toEqual(["split"]);
  });

  it("does not flicker when they keep moving closer and apart", () => {
    // Every 1.5 s they cross the limit: a naive rule would change layout 40 times in a minute.
    const samples = samplesFor(60, (t) => (Math.floor(t / 1.5) % 2 ? 0.62 : 0.24));
    const plan = planLayout(samples, { ...base, cuts: noCuts(samples), duration: 60 });
    expect(plan.length - 1).toBeLessThanOrEqual(4);
    expect(plan.every((segment) => segment.end - segment.start >= 3 || segment.end === 60)).toBe(true);
  });

  it("limits rapid layout changes that line up with camera cuts in speaker follow", () => {
    const samples = samplesFor(60, (t) => (Math.floor(t / 1.5) % 2 ? 0.62 : 0.24));
    const cuts = samples.map((sample) => (sample.t > 0 && Math.abs(sample.t / 1.5 - Math.round(sample.t / 1.5)) < 1e-6 ? sample.t : null));
    const plan = planLayout(samples, { ...base, ...FOLLOW_LAYOUT_STABILITY, cuts, duration: 60 });

    expect(plan.length - 1).toBeLessThanOrEqual(FOLLOW_LAYOUT_STABILITY.maxChangesPerMinute);
    expect(plan.every((segment) => segment.end - segment.start >= FOLLOW_LAYOUT_STABILITY.minSegmentSeconds)).toBe(true);
  });

  it("folds a brief split shot into the tracked camera view", () => {
    expect(foldBriefSplitSegments([
      { state: "camera", start: 0, end: 2 },
      { state: "split", start: 2, end: 2.8 },
      { state: "camera", start: 2.8, end: 6 },
    ])).toEqual([{ state: "camera", start: 0, end: 6 }]);
  });

  it("does not extend a split layout past the verified two-face geometry", () => {
    expect(clipSplitLayoutToAvailableSpans([
      { state: "split", start: 0, end: 2.75 },
      { state: "camera", start: 2.75, end: 8 },
    ], [{ start: 1.5, end: 2.75 }])).toEqual([
      { state: "camera", start: 0, end: 1.5 },
      { state: "split", start: 1.5, end: 2.75 },
      { state: "camera", start: 2.75, end: 8 },
    ]);
  });

  it("uses the wide shot when they are just a little too far apart", () => {
    const samples = samplesFor(20, () => 0.42);
    expect(planLayout(samples, { ...base, cuts: noCuts(samples), duration: 20 }).map((segment) => segment.state)).toEqual(["wide"]);
  });

  it("never splits when the owner turned it off", () => {
    const samples = samplesFor(20, () => 0.8);
    const plan = planLayout(samples, { ...base, cuts: noCuts(samples), duration: 20, mode: "never" });
    expect(plan.some((segment) => segment.state === "split")).toBe(false);
  });

  it("keeps one speaker in a portrait crop instead of showing the whole pair when split is off", () => {
    const samples = samplesFor(20, () => 0.8);
    const plan = planLayout(samples, { ...base, cuts: noCuts(samples), duration: 20, mode: "never", avoidWide: true });
    expect(plan).toEqual([{ state: "camera", start: 0, end: 20 }]);
  });

  describe("primer plano extremo (cara más ancha que el recorte vertical)", () => {
    const oneFace = (duration: number, faceWidth: number | undefined): LayoutSample[] =>
      Array.from({ length: Math.round(duration * RATE) }, (_, index) => ({ t: index / RATE, faces: 1, span: null, splitAvailable: false, ...(faceWidth === undefined ? {} : { faceWidth }) }));

    it("usa el plano ancho cuando la cara no cabe en el recorte pero la cabeza sí cabe en el plano ancho", () => {
      const samples = oneFace(20, 0.36);
      const plan = planLayout(samples, { ...base, cuts: noCuts(samples), duration: 20, avoidWide: true });
      expect(plan).toEqual([{ state: "wide", start: 0, end: 20 }]);
    });

    it("sigue en cámara con una cara normal, desconocida o que ni el plano ancho podría contener", () => {
      for (const width of [0.15, undefined, 0.45, 0.54]) {
        const samples = oneFace(20, width);
        expect(planLayout(samples, { ...base, cuts: noCuts(samples), duration: 20, avoidWide: true })).toEqual([{ state: "camera", start: 0, end: 20 }]);
      }
    });

    it("no cambia nada sin avoidWide", () => {
      const samples = oneFace(20, 0.36);
      expect(planLayout(samples, { ...base, cuts: noCuts(samples), duration: 20 })).toEqual([{ state: "camera", start: 0, end: 20 }]);
    });
  });

  it("splits whenever it can when the owner asked for always", () => {
    const samples = samplesFor(20, () => 0.2);
    expect(planLayout(samples, { ...base, cuts: noCuts(samples), duration: 20, mode: "always" }).map((segment) => segment.state)).toEqual(["split"]);
  });

  it("shows the whole picture in a shot without faces, changing on the camera cuts", () => {
    const samples = samplesFor(30, () => 0.2).map((sample) => (sample.t >= 10 && sample.t < 20 ? { ...sample, faces: 0, span: null } : sample));
    const cuts = samples.map((sample) => (sample.t === 10 ? 10 : sample.t === 20 ? 20 : null));
    expect(planLayout(samples, { ...base, cuts, duration: 30 })).toEqual([
      { state: "camera", start: 0, end: 10 },
      { state: "full", start: 10, end: 20 },
      { state: "camera", start: 20, end: 30 },
    ]);
  });

  it("ignores a face lost for a moment", () => {
    const samples = samplesFor(20, (t) => (t > 8 && t < 8.6 ? null : 0.7));
    expect(planLayout(samples, { ...base, cuts: noCuts(samples), duration: 20 }).map((segment) => segment.state)).toEqual(["split"]);
  });

  it("does not split for a distant face that only crosses the shot briefly", () => {
    const samples = samplesFor(30, (t) => (t >= 14 && t < 14.5 ? 0.8 : null));
    expect(planLayout(samples, { ...base, cuts: noCuts(samples), duration: 30 })).toEqual([{ state: "camera", start: 0, end: 30 }]);
  });

  it("moves a change into the nearest pause between words", () => {
    const samples = samplesFor(30, (t) => (t < 15 ? 0.7 : 0.2));
    const speech = [{ start: 0, end: 14.2 }, { start: 14.6, end: 30 }];
    const plan = planLayout(samples, { ...base, cuts: noCuts(samples), duration: 30, speech });
    expect(plan[0].end).toBeCloseTo(14.4, 1);
  });

  it("Escena movida sin hablante claro: abre el plano solo con un grupo de tres o más", () => {
    // 0–15 s: four people across 0.7 of the picture; 15–30 s: two people, just as far apart.
    const samples = samplesFor(30, () => 0.7, false).map((sample) => ({ ...sample, faces: sample.t < 15 ? 4 : 2 }));
    const plan = planLayout(samples, { ...base, cuts: noCuts(samples), duration: 30, groupViewsOnly: true });
    expect(plan[0].state).not.toBe("camera");
    expect(plan[0].end).toBeGreaterThan(13);
    expect(plan.at(-1)).toMatchObject({ state: "camera", end: 30 });
    // Without the rule the two people would get the whole picture as well.
    const open = planLayout(samples, { ...base, cuts: noCuts(samples), duration: 30 });
    expect(open.every((segment) => segment.state !== "camera")).toBe(true);
  });
});

describe("faceless cutaways", () => {
  // Two people close together, with `blank` seconds in between without a face (a cutaway between two camera cuts).
  const withCutaway = (blank: number) => {
    const samples: LayoutSample[] = Array.from({ length: 30 * RATE }, (_, index) => {
      const t = index / RATE;
      const empty = t >= 10 && t < 10 + blank;
      return empty ? { t, faces: 0, span: null, splitAvailable: false } : { t, faces: 1, span: null, splitAvailable: false };
    });
    const cuts = samples.map((sample) => (Math.abs(sample.t - 10) < 1e-6 || Math.abs(sample.t - (10 + blank)) < 1e-6 ? sample.t : null));
    return planLayout(samples, { ...base, cuts, duration: 30 });
  };

  it("a cutaway of a second or two does not flash the whole picture", () => {
    expect(withCutaway(1.5).map((segment) => segment.state)).toEqual(["camera"]);
  });

  it("a longer cutaway still shows the whole picture", () => {
    expect(withCutaway(6).map((segment) => segment.state)).toEqual(["camera", "full", "camera"]);
  });
});
