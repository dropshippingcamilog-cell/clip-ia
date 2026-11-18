import { describe, expect, it } from "vitest";
import { cropExpression } from "./crop-path";
import type { CropKey } from "./geometry";
import { smoothAbruptJumps, smoothPlanJumps } from "./jump-smoothing";
import { cameraJitter } from "./plan-check";

const CROP = 600;
const jump: CropKey[] = [{ t: 0, x: 0 }, { t: 2, x: 0 }, { t: 2.2, x: 400 }, { t: 5, x: 400 }];

describe("smoothAbruptJumps", () => {
  it("devuelve el mismo arreglo cuando no hay saltos bruscos", () => {
    const calm: CropKey[] = [{ t: 0, x: 0 }, { t: 3, x: 100 }, { t: 6, x: 100 }];
    expect(smoothAbruptJumps(calm, [], CROP)).toBe(calm);
    expect(smoothAbruptJumps([], [], CROP)).toEqual([]);
  });

  it("no toca un salto que coincide con un corte de escena", () => {
    expect(smoothAbruptJumps(jump, [2.2], CROP)).toBe(jump);
    expect(smoothAbruptJumps(jump, [2.25], CROP)).toBe(jump);
  });

  it("alarga un salto brusco a 0,7 s sin modificar el original", () => {
    const before = JSON.stringify(jump);
    const out = smoothAbruptJumps(jump, [], CROP);
    expect(JSON.stringify(jump)).toBe(before);
    expect(out[2].t).toBeCloseTo(2.7, 5);
    expect(out[2].x).toBe(400);
    expect(out[1]).toEqual(jump[1]);
  });

  it("no pasa de la mitad del camino hacia la siguiente tecla", () => {
    const tight: CropKey[] = [{ t: 0, x: 0 }, { t: 2, x: 0 }, { t: 2.2, x: 400 }, { t: 2.4, x: 400 }];
    const out = smoothAbruptJumps(tight, [], CROP);
    expect(out[2].t).toBeLessThanOrEqual(2.3 + 1e-9);
    expect(out[2].t).toBeLessThan(out[3].t);
  });

  it("fusiona pasos pequeños del mismo sentido y los reparte", () => {
    const steps: CropKey[] = [{ t: 0, x: 0 }, { t: 2, x: 0 }, { t: 2.1, x: 150 }, { t: 2.2, x: 400 }, { t: 5, x: 400 }];
    const out = smoothAbruptJumps(steps, [], CROP);
    expect(out[2].t).toBeCloseTo(2.35, 5);
    expect(out[3].t).toBeCloseTo(2.7, 5);
  });

  it("conserva la marca linear", () => {
    const linear: CropKey[] = [{ t: 0, x: 0 }, { t: 2, x: 0 }, { t: 2.2, x: 400, linear: true }, { t: 5, x: 400 }];
    expect(smoothAbruptJumps(linear, [], CROP)[2].linear).toBe(true);
  });

  it("no hace nada si no hay espacio al final del clip", () => {
    const end: CropKey[] = [{ t: 0, x: 0 }, { t: 9.8, x: 0 }, { t: 10, x: 400 }];
    expect(smoothAbruptJumps(end, [], CROP, { duration: 10 })).toBe(end);
  });

  it("baja los saltos por minuto que mide cameraJitter", () => {
    const before = cameraJitter(jump, [], CROP, 10);
    const after = cameraJitter(smoothAbruptJumps(jump, [], CROP), [], CROP, 10);
    expect(before.jumpsPerMinute).toBeGreaterThan(0);
    expect(after.jumpsPerMinute).toBe(0);
  });
});

describe("smoothPlanJumps", () => {
  const plan = { keys: jump, expression: cropExpression(jump), keyframes: jump.length, cropWidth: CROP, wide: { keys: jump, expression: cropExpression(jump) } };

  it("reconstruye keys, keyframes y expresión, también en el plan wide", () => {
    const out = smoothPlanJumps(plan, []);
    expect(out).not.toBe(plan);
    expect(out.keys[2].t).toBeCloseTo(2.7, 5);
    expect(out.keyframes).toBe(out.keys.length);
    expect(out.expression).toBe(cropExpression(out.keys));
    expect(out.wide?.keys[2].t).toBeCloseTo(2.7, 5);
    expect(out.wide?.expression).toBe(cropExpression(out.wide!.keys));
  });

  it("devuelve el mismo plan cuando nada cambia", () => {
    expect(smoothPlanJumps(plan, [2.2])).toBe(plan);
    const noWide = { ...plan, wide: null };
    expect(smoothPlanJumps(noWide, [2.2])).toBe(noWide);
  });
});
