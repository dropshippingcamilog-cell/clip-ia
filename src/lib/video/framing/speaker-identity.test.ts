import { describe, expect, it } from "vitest";
import { selectContinuousSpeakerCandidate } from "./speaker-identity";

describe("identidad visual continua del hablante", () => {
  it("prefiere la cara cercana al hablante establecido y descarta un parecido lejano", () => {
    const woman = { name: "mujer" };
    const man = { name: "hombre" };

    expect(selectContinuousSpeakerCandidate([
      { value: man, center: 0.846, confidence: 1 },
      { value: woman, center: 0.169, confidence: 0.67 },
    ], 0.364)?.value).toBe(woman);
  });

  it("rechaza una cara transitoria que desplaza demasiado el ancla", () => {
    expect(selectContinuousSpeakerCandidate([
      { value: "cara del plano de transición", center: 0.624, confidence: 1 },
    ], 0.364)).toBeNull();
  });

  it("espera a que la detección de continuidad supere el umbral de confianza", () => {
    expect(selectContinuousSpeakerCandidate([
      { value: "detección débil", center: 0.145, confidence: 0.61 },
    ], 0.364)).toBeNull();
  });
});
