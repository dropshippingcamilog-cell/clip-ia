import { describe, expect, it } from "vitest";
import { withoutStaticFaces, type StaticFaceCandidate } from "./static-faces";

const SAMPLES = 80; // 10 s a 8 muestras por segundo
const times = Array.from({ length: SAMPLES }, (_, index) => index * 0.125);

const face = (cx: number, width: number, score: number, activity = 0, cy = 0.4): StaticFaceCandidate => ({
  x1: cx - width / 2, x2: cx + width / 2, y1: cy - width / 2, y2: cy + width / 2, score, activity,
});

describe("withoutStaticFaces", () => {
  it("ignora un muñeco inmóvil, pequeño y poco seguro, y conserva a la persona que habla", () => {
    const doll = face(0.618, 0.02, 0.7);
    const frames = times.map((_, index) => [face(0.3 + (index % 3) * 0.002, 0.04, 0.98, index % 2 ? 8 : 3), { ...doll }]);
    const result = withoutStaticFaces(frames, times);
    expect(result.ignored).toBe(SAMPLES);
    expect(result.frames.every((frame) => frame.length === 1 && frame[0].x1 < 0.4)).toBe(true);
  });

  it("conserva las mismas caras (misma identidad) cuando no hay nada que quitar", () => {
    const frames = times.map((_, index) => [face(0.3 + (index % 3) * 0.01, 0.04, 0.98, 5)]);
    const result = withoutStaticFaces(frames, times);
    expect(result.ignored).toBe(0);
    expect(result.frames).toBe(frames);
  });

  it("no quita a un oyente real: cara grande y segura aunque esté quieta", () => {
    const frames = times.map((_, index) => [face(0.3, 0.04, 0.98, index % 2 ? 8 : 3), face(0.7, 0.04, 0.96, 0)]);
    expect(withoutStaticFaces(frames, times).ignored).toBe(0);
  });

  it("no quita una cara pequeña que sí mueve la boca", () => {
    const small = (index: number) => face(0.618, 0.02, 0.7, index % 2 ? 6 : 0);
    const frames = times.map((_, index) => [face(0.3, 0.04, 0.98, 5), small(index)]);
    expect(withoutStaticFaces(frames, times).ignored).toBe(0);
  });

  it("no quita nada si el punto fijo aparece solo un instante", () => {
    const frames = times.map((_, index) => (index < 8 ? [face(0.3, 0.04, 0.98, 5), face(0.618, 0.02, 0.7)] : [face(0.3, 0.04, 0.98, 5)]));
    expect(withoutStaticFaces(frames, times).ignored).toBe(0);
  });

  it("nunca deja el clip sin ninguna cara: si solo existe el punto fijo, se queda", () => {
    const frames = times.map(() => [face(0.618, 0.02, 0.7)]);
    const result = withoutStaticFaces(frames, times);
    expect(result.ignored).toBe(0);
    expect(result.frames).toBe(frames);
  });

  it("no hace nada con clips demasiado cortos", () => {
    const short = times.slice(0, 5);
    const frames = short.map(() => [face(0.3, 0.04, 0.98, 5), face(0.618, 0.02, 0.7)]);
    expect(withoutStaticFaces(frames, short).ignored).toBe(0);
  });
});
