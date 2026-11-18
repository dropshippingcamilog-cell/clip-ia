import { describe, expect, it } from "vitest";
import type { MotionAction } from "./object-tracking";
import { actionUncertaintySpans, planActionTargetPath, shouldSampleAdaptiveAction } from "./action-target";

const times = Array.from({ length: 12 }, (_, index) => index / 8);
const cuts: Array<number | null> = times.map(() => null);
const action = (cx: number, energy = 1000): MotionAction => ({ cx, cy: 0.5, energy });
const plan = (frames: MotionAction[][], shotCuts = cuts) => planActionTargetPath(frames, times, shotCuts, {
  groupRadius: 0.14, continuityRadius: 0.16, targetBlend: 0.88, minimumEnergy: 300, fps: 8,
});

describe("automatic action target stability", () => {
  it("ignores a one-sample, distant motion spike", () => {
    const frames = times.map((_, index) => [action(index === 5 ? 0.85 : 0.2, index === 5 ? 7000 : 1200)]);
    const result = plan(frames);
    expect(result.switches).toBe(0);
    expect(result.points[5].cx).toBeCloseTo(0.2, 3);
  });

  it("hands off after a strong alternative persists", () => {
    const frames = times.map((_, index) => [action(index >= 5 ? 0.8 : 0.2, index >= 5 ? 2500 : 1000)]);
    const result = plan(frames);
    expect(result.switches).toBe(1);
    expect(result.points[5].cx).toBeCloseTo(0.2, 3);
    expect(result.points[6].cx).toBeGreaterThan(result.points[5].cx);
  });

  it("waits longer for a general-action handoff while preserving the faster sports response", () => {
    const frames = times.map((_, index) => [action(index >= 5 ? 0.8 : 0.2, index >= 5 ? 2500 : 1000)]);
    const general = planActionTargetPath(frames, times, cuts, { groupRadius: 0.14, continuityRadius: 0.16, targetBlend: 0.88, minimumEnergy: 300, fps: 8, handoffSeconds: 0.4 });
    const sports = planActionTargetPath(frames, times, cuts, { groupRadius: 0.14, continuityRadius: 0.16, targetBlend: 0.88, minimumEnergy: 300, fps: 8, handoffSeconds: 0.25 });
    expect(general.points[7].cx).toBeCloseTo(0.2, 3);
    expect(general.points[8].cx).toBeGreaterThan(general.points[7].cx);
    expect(sports.points[6].cx).toBeGreaterThan(sports.points[5].cx);
  });

  it("resets the target at a camera cut and starts on the new shot's action", () => {
    const shotCuts = [...cuts];
    shotCuts[6] = 0.7;
    const frames = times.map((_, index) => [action(index < 6 ? 0.2 : 0.8)]);
    const result = plan(frames, shotCuts);
    expect(result.points[5].cx).toBeCloseTo(0.2, 3);
    expect(result.points[6].cx).toBeCloseTo(0.8, 3);
    expect(result.switches).toBe(0);
  });

  it("opens context only after sustained loss, not before the action or across a short gap", () => {
    const longTimes = Array.from({ length: 20 }, (_, index) => index / 8);
    const longCuts = longTimes.map(() => null);
    const uncertain = longTimes.map((_, index) => index >= 6);
    const spans = actionUncertaintySpans(uncertain, longTimes, longCuts, 2.5);
    expect(spans).toEqual([{ start: 0.4, end: 2.5 }]);
    const short = longTimes.map((_, index) => index === 6 || index === 7);
    expect(actionUncertaintySpans(short, longTimes, longCuts, 2.5)).toEqual([]);
  });

  it("adds detector samples only for bounded high-motion frames between regular samples", () => {
    expect(shouldSampleAdaptiveAction(5, true, 4, 0, 2)).toBe(true);
    expect(shouldSampleAdaptiveAction(5, false, 4, 0, 2)).toBe(false);
    expect(shouldSampleAdaptiveAction(5, true, 5, 0, 2)).toBe(false);
    expect(shouldSampleAdaptiveAction(5, true, 4, 2, 2)).toBe(false);
  });
});
