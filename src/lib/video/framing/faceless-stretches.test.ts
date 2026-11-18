import { describe, expect, it } from "vitest";
import { facelessStretches } from "./faceless-stretches";

const RATE = 4;
const times = (seconds: number) => Array.from({ length: seconds * RATE }, (_, index) => index / RATE);
const frames = (seconds: number, hasFace: (t: number) => boolean) => times(seconds).map((t) => (hasFace(t) ? [{ score: 0.9 }] : []));

describe("tramos sin cara", () => {
  it("encuentra el tramo largo sin personas entre dos tramos con cara", () => {
    const spans = facelessStretches(frames(30, (t) => t < 4 || t >= 24), times(30));
    expect(spans).toHaveLength(1);
    expect(spans[0].start).toBeCloseTo(4);
    expect(spans[0].end).toBeCloseTo(24);
  });

  it("ignora tramos más cortos que el mínimo", () => {
    expect(facelessStretches(frames(20, (t) => t < 8 || t >= 10), times(20))).toEqual([]);
  });

  it("una detección suelta dentro del gráfico no parte el tramo", () => {
    const spans = facelessStretches(frames(30, (t) => t < 4 || t >= 24 || (t >= 12 && t < 12.25)), times(30));
    expect(spans).toHaveLength(1);
    expect(spans[0].end - spans[0].start).toBeCloseTo(20);
  });

  it("una cara que dura más que una detección suelta sí parte el tramo", () => {
    const spans = facelessStretches(frames(30, (t) => t < 2 || (t >= 12 && t < 14) || t >= 28), times(30));
    expect(spans).toHaveLength(2);
  });

  it("tramo que llega al final del clip", () => {
    const spans = facelessStretches(frames(20, (t) => t < 5), times(20));
    expect(spans).toHaveLength(1);
    expect(spans[0].end).toBeGreaterThanOrEqual(19.75);
  });

  it("caras de baja confianza cuentan como ausencia", () => {
    const low = times(20).map(() => [{ score: 0.3 }]);
    expect(facelessStretches(low, times(20))).toHaveLength(1);
  });
});
