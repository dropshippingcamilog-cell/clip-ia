import { describe, expect, it } from "vitest";
import { analyseTrace } from "./round-trace";

const times = (count: number, from = 40) => Array.from({ length: count }, (_, index) => from + (index + 1) / 8);

describe("analyseTrace", () => {
  it("finds a frozen title card between two stretches of movement", () => {
    const diffs = [...Array(16).fill(20), ...Array(5).fill(0), ...Array(16).fill(18)];
    const trace = analyseTrace(times(diffs.length), diffs);
    expect(trace.breaks).toHaveLength(1);
    // The card starts after 16 moving frames (second 42.0) and lasts about 0.6 s.
    expect(trace.breaks[0].from).toBeCloseTo(42, 0);
    expect(trace.breaks[0].to - trace.breaks[0].from).toBeGreaterThan(0.4);
  });

  it("does not take a brief calm moment of play for a break", () => {
    const diffs = [...Array(10).fill(18), 0.5, 0.4, ...Array(10).fill(18)];
    expect(analyseTrace(times(diffs.length), diffs).breaks).toHaveLength(0);
  });

  it("puts the impact where the movement is strongest, ignoring camera-cut spikes", () => {
    const diffs = [...Array(20).fill(8), ...Array(10).fill(30), ...Array(20).fill(8)];
    diffs[5] = 60; // a cut: not movement
    const trace = analyseTrace(times(diffs.length), diffs);
    expect(trace.impact).toBeGreaterThan(40 + 22 / 8);
    expect(trace.impact).toBeLessThan(40 + 33 / 8);
  });

  it("says nothing when there is no picture to look at", () => {
    expect(analyseTrace([], [])).toEqual({ breaks: [], impact: null });
  });
});
