import { describe, expect, it } from "vitest";
import { cropKeyPositionAt } from "@/lib/video/reframe";
import { fixedCropKeys, shotsBetweenCuts } from "./follow";

describe("recorte fijo por toma", () => {
  it("divide el clip en tomas y descarta cortes demasiado seguidos", () => {
    expect(shotsBetweenCuts([], 20)).toEqual([{ start: 0, end: 20 }]);
    expect(shotsBetweenCuts([12, 5, 5.4, 19.6], 20)).toEqual([{ start: 0, end: 5 }, { start: 5, end: 12 }, { start: 12, end: 20 }]);
  });

  it("queda quieta en cada toma y salta justo en el corte", () => {
    const keys = fixedCropKeys([{ start: 0, center: 0.3 }, { start: 8, center: 0.7 }], 1920, 608);
    expect(cropKeyPositionAt(keys, 7.9)).toBe(cropKeyPositionAt(keys, 0));
    expect(cropKeyPositionAt(keys, 8)).toBe(Math.round(0.7 * 1920 - 304));
    expect(cropKeyPositionAt(keys, 7.985)).toBeLessThan(cropKeyPositionAt(keys, 0) + 1);
  });

  it("no cambia de posición en un corte cuando la persona sigue casi en el mismo sitio", () => {
    expect(fixedCropKeys([{ start: 0, center: 0.5 }, { start: 6, center: 0.515 }], 1920, 608)).toHaveLength(1);
  });
});
