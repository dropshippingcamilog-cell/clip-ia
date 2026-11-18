import { describe, expect, it } from "vitest";
import { spansFromProbabilities } from "./voice-activity";

describe("spansFromProbabilities", () => {
  const chunk = 512 / 16000;

  it("joins speech chunks across short gaps and drops blips", () => {
    const probabilities = [
      ...Array(10).fill(0.9), ...Array(4).fill(0.1), ...Array(10).fill(0.9), // 0.128 s gap: one stretch
      ...Array(20).fill(0), 0.9, 0.9, ...Array(20).fill(0), // a 64 ms blip
    ];
    const spans = spansFromProbabilities(probabilities);
    expect(spans).toHaveLength(1);
    expect(spans[0].start).toBe(0);
    expect(spans[0].end).toBeCloseTo(24 * chunk, 3);
  });
});
