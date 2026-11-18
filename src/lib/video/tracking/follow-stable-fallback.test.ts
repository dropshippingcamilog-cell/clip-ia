import { describe, expect, it } from "vitest";
import type { FaceObservation } from "@/lib/video/reframe";
import { stableFallbackKeys } from "./follow";

const WIDTH = 1920;
const HEIGHT = 1080;
const CROP = 608;

// With a 16:9 source the detector frame maps 1:1 horizontally, so detector x equals the source fraction.
const face = (x1: number, x2: number, y2 = 0.5): FaceObservation => ({ x1, x2, y1: 0.2, y2, score: 0.9, activity: 1 });

describe("encuadre fijo de respaldo cuando casi no hay rostros", () => {
  it("devuelve una sola clave centrada en la mediana del rostro más grande", () => {
    const observations = [[face(0.2, 0.3)], [face(0.21, 0.31)], [face(0.19, 0.29)], [face(0.2, 0.3), face(0.7, 0.72, 0.3)]];
    const keys = stableFallbackKeys(observations, WIDTH, HEIGHT, CROP);

    expect(keys).toHaveLength(1);
    expect(keys[0].t).toBe(0);
    expect(keys[0].x).toBe(Math.round(0.25 * WIDTH - CROP / 2));
  });

  it("usa el centro del fotograma con menos de 3 muestras con rostro", () => {
    const keys = stableFallbackKeys([[face(0.1, 0.2)], [], [face(0.12, 0.22)]], WIDTH, HEIGHT, CROP);

    expect(keys).toEqual([{ t: 0, x: Math.round(0.5 * WIDTH - CROP / 2) }]);
  });

  it("no se sale del fotograma cuando el rostro está en un extremo", () => {
    const left = stableFallbackKeys([[face(0, 0.02)], [face(0, 0.02)], [face(0, 0.02)]], WIDTH, HEIGHT, CROP);
    const right = stableFallbackKeys([[face(0.98, 1)], [face(0.98, 1)], [face(0.98, 1)]], WIDTH, HEIGHT, CROP);

    expect(left[0].x).toBe(0);
    expect(right[0].x).toBe(WIDTH - CROP);
  });
});
