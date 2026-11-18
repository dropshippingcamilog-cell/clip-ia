import { describe, expect, it } from "vitest";
import { cutsFromProbabilities } from "./shot-cuts";

describe("cutsFromProbabilities", () => {
  it("places one cut after each run above the threshold", () => {
    const probabilities = [0, 0.1, 0.9, 0.7, 0.2, 0, 0, 0.6, 0, 0];
    expect(cutsFromProbabilities(probabilities, 25)).toEqual([4 / 25, 8 / 25]);
  });

  it("ignores a run that reaches the last frame and anything at the threshold", () => {
    expect(cutsFromProbabilities([0, 0.5, 0, 0.9, 0.9], 25)).toEqual([]);
  });
});
