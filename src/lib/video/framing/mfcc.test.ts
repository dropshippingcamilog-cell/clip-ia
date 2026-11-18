import { describe, expect, it } from "vitest";
import { mfcc } from "./mfcc";

describe("mfcc", () => {
  it("matches the reference implementation the active speaker model was trained with", () => {
    const samples = Int16Array.from({ length: 2000 }, (_, i) => Math.round(3000 * Math.sin((2 * Math.PI * 440 * i) / 16000) + 1000 * Math.sin((2 * Math.PI * 1234 * i) / 16000) + (((i * 7919) % 201) - 100) * 5));
    const { values, frames } = mfcc(samples);
    expect(frames).toBe(11);
    // Rows 0 and 7 from python_speech_features.mfcc(samples, 16000, numcep=13, winlen=0.025, winstep=0.010).
    const expected = [
      [0, [18.3802, -6.4822, 2.3235, -21.2427, -11.8541, -17.8447, -8.2385, -53.0623, -25.5344, 43.4607, 13.4392, 47.8529, -12.5811]],
      [7, [18.384, -2.8549, 10.1291, -24.775, -17.35, -13.5872, 10.8146, -57.549, -26.8934, 43.8313, 11.0216, 50.5717, -11.0487]],
    ] as const;
    for (const [row, coefficients] of expected) {
      coefficients.forEach((value, k) => expect(values[row * 13 + k]).toBeCloseTo(value, 2));
    }
  });
});
