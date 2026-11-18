import { describe, expect, it } from "vitest";
import { cornerSplitEvidence, splitSpeakerEvidence } from "@/lib/video/framing/wide-split-evidence";
import { planLayout, type LayoutSample } from "@/lib/video/framing/layout-plan";

const CROP = 0.3156; // a 9:16 shot over a 16:9 picture
const WIDE = 0.5521;
const face = (left: number, right: number, sustained: boolean) => ({ left, right, sustained });
// Two people in the corners of a wide shot (as measured in a real interview) and a silent one in the middle.
const leftMan = (sustained: boolean) => face(0.1, 0.15, sustained);
const rightMan = (sustained: boolean) => face(0.86, 0.91, sustained);
const middle = (sustained: boolean) => face(0.49, 0.53, sustained);

describe("splitSpeakerEvidence", () => {
  it("keeps the plain rule: two faces with sustained speech are enough", () => {
    expect(splitSpeakerEvidence([face(0.4, 0.45, true), face(0.5, 0.55, true)], CROP, WIDE, false)).toBe(true);
    expect(splitSpeakerEvidence([face(0.4, 0.45, true), face(0.5, 0.55, false)], CROP, WIDE, false)).toBe(false);
  });

  it("accepts one speaker when the two people are too far apart even for the wide shot", () => {
    expect(splitSpeakerEvidence([leftMan(true), rightMan(false)], CROP, WIDE)).toBe(true);
    expect(splitSpeakerEvidence([leftMan(false), rightMan(true)], CROP, WIDE)).toBe(true);
    expect(splitSpeakerEvidence([leftMan(true), rightMan(false), middle(false)], CROP, WIDE)).toBe(true);
  });

  it("does not when they fit the wide shot: the usual rule stays", () => {
    expect(splitSpeakerEvidence([face(0.3, 0.35, true), face(0.6, 0.65, false)], CROP, WIDE)).toBe(false);
  });

  it("needs somebody who talks, and that somebody at one end of the pair", () => {
    expect(splitSpeakerEvidence([leftMan(false), rightMan(false)], CROP, WIDE)).toBe(false);
    expect(splitSpeakerEvidence([leftMan(false), rightMan(false), middle(true)], CROP, WIDE)).toBe(false);
    expect(splitSpeakerEvidence([rightMan(true)], CROP, WIDE)).toBe(false);
    expect(splitSpeakerEvidence([], CROP, WIDE)).toBe(false);
  });

  it("can be turned off", () => {
    expect(splitSpeakerEvidence([leftMan(true), rightMan(false)], CROP, WIDE, false)).toBe(false);
  });
});

describe("the layout plan with that evidence", () => {
  const samples = (evidence: boolean): LayoutSample[] => Array.from({ length: 56 }, (_, index) => ({
    t: index / 8, faces: 2, span: { left: 0.1, right: 0.91 }, splitAvailable: true, splitSpeakerEvidence: evidence,
  }));
  const options = { cropFraction: CROP, wideFraction: WIDE, cuts: [], speech: [], duration: 7, requireSplitEvidence: true };

  it("shows the two corners in a split screen instead of the whole picture", () => {
    expect(planLayout(samples(false), options).map((segment) => segment.state)).toEqual(["full"]);
    expect(planLayout(samples(true), options).map((segment) => segment.state)).toEqual(["split"]);
  });
});

describe("cornerSplitEvidence (the exception to the strict rule for automatic splits)", () => {
  it("is the corners case alone: far apart, one who talks at an end", () => {
    expect(cornerSplitEvidence([leftMan(true), rightMan(false)], CROP, WIDE)).toBe(true);
    expect(cornerSplitEvidence([leftMan(false), rightMan(true), middle(false)], CROP, WIDE)).toBe(true);
  });

  it("never counts two people close together, whatever their speech (a split would only crop them tight)", () => {
    expect(cornerSplitEvidence([face(0.4, 0.46, true), face(0.54, 0.6, true)], CROP, WIDE)).toBe(false);
    expect(cornerSplitEvidence([face(0.3, 0.35, true), face(0.6, 0.65, false)], CROP, WIDE)).toBe(false);
  });

  it("does not count when nobody talks, when the talker is in the middle, or with one person", () => {
    expect(cornerSplitEvidence([leftMan(false), rightMan(false)], CROP, WIDE)).toBe(false);
    expect(cornerSplitEvidence([leftMan(false), rightMan(false), middle(true)], CROP, WIDE)).toBe(false);
    expect(cornerSplitEvidence([leftMan(true)], CROP, WIDE)).toBe(false);
  });

  it("agrees with splitSpeakerEvidence when two talkers are not needed", () => {
    for (const faces of [[leftMan(true), rightMan(false)], [leftMan(false), rightMan(true), middle(false)], [face(0.3, 0.35, true), face(0.6, 0.65, false)]]) {
      expect(splitSpeakerEvidence(faces, CROP, WIDE, true)).toBe(cornerSplitEvidence(faces, CROP, WIDE));
    }
  });
});
