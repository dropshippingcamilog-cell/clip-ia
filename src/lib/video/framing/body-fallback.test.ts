import { describe, expect, it } from "vitest";
import { bodyFallbackPath, type BodyFallbackSample, type BodyMotionSample } from "./body-fallback";

const STEP = 0.5;
const times = (count: number) => Array.from({ length: count }, (_, index) => index * STEP);
const noCuts = (count: number) => Array.from({ length: count }, () => null);
const motionAt = (cx: number | null, energy = 400): BodyMotionSample => ({ actions: cx === null ? [] : [{ cx, energy }] });

function scene(faces: Array<number | null>, motion: BodyMotionSample[]) {
  const samples: BodyFallbackSample[] = times(faces.length).map((t, index) => ({ t, cx: faces[index] }));
  return { samples, motion, cuts: noCuts(faces.length) };
}

describe("bodyFallbackPath", () => {
  it("no toca nada cuando todas las muestras tienen rostro", () => {
    const { samples, motion, cuts } = scene(Array(10).fill(0.4), Array(10).fill(motionAt(0.7)));
    const result = bodyFallbackPath(samples, motion, cuts);
    expect(result.filled).toBe(0);
    expect(result.samples).toEqual(samples);
  });

  it("rellena un tramo sin rostro con la posición del movimiento más fuerte", () => {
    const faces = [0.5, 0.5, ...Array(10).fill(null), 0.3, 0.3];
    const { samples, motion, cuts } = scene(faces, faces.map((face) => motionAt(face === null ? 0.22 : null)));
    const result = bodyFallbackPath(samples, motion, cuts);
    expect(result.filled).toBe(10);
    expect(result.samples.slice(2, 12).every((sample) => sample.cx === 0.22)).toBe(true);
    expect(result.samples[0].cx).toBe(0.5);
    expect(result.samples[12].cx).toBe(0.3);
  });

  it("deja los huecos cortos para el mantenimiento del último encuadre", () => {
    const faces = [0.5, null, null, 0.5, 0.5];
    const { samples, motion, cuts } = scene(faces, Array(5).fill(motionAt(0.2)));
    expect(bodyFallbackPath(samples, motion, cuts).filled).toBe(0);
  });

  it("no inventa nada si casi no hay movimiento en el tramo", () => {
    const faces = [0.5, ...Array(8).fill(null), 0.5];
    const motion = faces.map((_, index) => motionAt(index === 4 ? 0.2 : null));
    const { samples, cuts } = scene(faces, motion);
    expect(bodyFallbackPath(samples, motion, cuts).filled).toBe(0);
  });

  it("ignora un movimiento aislado y sigue al que se mantiene (mediana)", () => {
    const faces = [0.5, ...Array(8).fill(null), 0.5];
    const motion = faces.map((face, index) => (face !== null ? motionAt(null) : motionAt(index === 4 ? 0.9 : 0.25)));
    const { samples, cuts } = scene(faces, motion);
    const result = bodyFallbackPath(samples, motion, cuts);
    expect(result.samples.slice(1, 9).every((sample) => sample.cx === 0.25)).toBe(true);
  });

  it("evalúa cada toma por separado: un corte divide el tramo sin rostro", () => {
    const faces = Array(8).fill(null);
    const motion = faces.map(() => motionAt(0.3));
    const samples: BodyFallbackSample[] = times(8).map((t) => ({ t, cx: null }));
    const cuts: Array<number | null> = noCuts(8);
    cuts[4] = 2;
    // Cada toma dura 2 s (4 muestras): justo en el mínimo, ambas se rellenan.
    expect(bodyFallbackPath(samples, motion, cuts).filled).toBe(8);
    // Con un mínimo mayor que la toma, ninguna se rellena.
    expect(bodyFallbackPath(samples, motion, cuts, { minGapSeconds: 3 }).filled).toBe(0);
  });

  it("ignora posiciones fuera de rango y no modifica la entrada", () => {
    const faces = [0.5, ...Array(6).fill(null), 0.5];
    const motion = faces.map(() => ({ actions: [{ cx: Number.NaN, energy: 900 }, { cx: 1.4, energy: 800 }] }));
    const { samples, cuts } = scene(faces, motion);
    const snapshot = JSON.stringify(samples);
    expect(bodyFallbackPath(samples, motion, cuts).filled).toBe(0);
    expect(JSON.stringify(samples)).toBe(snapshot);
  });
});
