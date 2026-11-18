import { describe, expect, it } from "vitest";
import { steadySparseShots } from "./sparse-shots";

const path = (values: number[]) => values.map((cx, index) => ({ t: index / 4, cx }));

describe("tomas con caras sueltas", () => {
  it("deja quieta la toma donde las caras aparecen y desaparecen", () => {
    // 12 muestras, cara solo en 3: la cámara corría a 0.1, a 0.8 y a 0.3.
    const centres = [null, null, 0.1, null, null, null, 0.8, null, null, 0.3, null, null];
    const { path: steady, sparse } = steadySparseShots(path([0.5, 0.5, 0.1, 0.1, 0.1, 0.1, 0.8, 0.8, 0.8, 0.3, 0.3, 0.3]), centres, []);
    expect(new Set(steady.map((sample) => sample.cx)).size).toBe(1);
    expect(steady[0].cx).toBeCloseTo(0.3);
    expect(sparse.every(Boolean)).toBe(true);
  });

  it("no toca las tomas donde la cara se ve casi siempre", () => {
    const centres = [0.4, 0.41, 0.42, null, 0.43, 0.44];
    const input = path([0.4, 0.41, 0.42, 0.42, 0.43, 0.44]);
    const { path: steady, sparse } = steadySparseShots(input, centres, []);
    expect(steady.map((sample) => sample.cx)).toEqual(input.map((sample) => sample.cx));
    expect(sparse.some(Boolean)).toBe(false);
  });

  it("decide toma por toma", () => {
    const centres = [0.4, 0.4, 0.4, 0.4, null, 0.9, null, null];
    const cuts = [null, null, null, null, 1, null, null, null];
    const { path: steady, sparse } = steadySparseShots(path([0.4, 0.4, 0.4, 0.4, 0.4, 0.9, 0.9, 0.9]), centres, cuts);
    expect(sparse).toEqual([false, false, false, false, true, true, true, true]);
    // Una sola cara suelta no basta para elegir sitio: se queda donde estaba al empezar la toma.
    expect(steady.slice(4).every((sample) => sample.cx === 0.4)).toBe(true);
  });
});
