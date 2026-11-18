import { describe, expect, it } from "vitest";
import { cropExpression, cropKeyPositionAt, fitCropCenterToFace, guardFaceEdgeMargin, guardKeysFaceMargin, planCrop } from "./crop-path";

describe("guardKeysFaceMargin", () => {
  const SOURCE = 1920;
  const CROP = 608;
  const face = (t: number, left: number, right: number) => ({ t, left, right });

  it("empuja la clave cuando la cara queda pegada al borde izquierdo", () => {
    // Recorte de 0,40 a 0,717; cara de 0,41 a 0,47 (margen ~3 % del recorte).
    const keys = [{ t: 1, x: Math.round(0.4 * SOURCE) }];
    const [guarded] = guardKeysFaceMargin(keys, [face(1, 0.41, 0.47)], SOURCE, CROP);
    const margin = (0.41 * SOURCE - guarded.x) / CROP;
    expect(margin).toBeGreaterThanOrEqual(0.079);
    expect(guarded.x).toBeLessThan(keys[0].x);
  });

  it("empuja la clave cuando la cara queda pegada al borde derecho", () => {
    const keys = [{ t: 1, x: Math.round(0.3 * SOURCE) }];
    const [guarded] = guardKeysFaceMargin(keys, [face(1, 0.5, 0.6)], SOURCE, CROP);
    const margin = (guarded.x + CROP - 0.6 * SOURCE) / CROP;
    expect(margin).toBeGreaterThanOrEqual(0.079);
  });

  it("no toca claves con margen suficiente, caras fuera del recorte, caras lejanas en el tiempo ni caras demasiado anchas", () => {
    const centred = [{ t: 1, x: 600 }];
    expect(guardKeysFaceMargin(centred, [face(1, 0.4, 0.45)], SOURCE, CROP)).toEqual(centred);
    expect(guardKeysFaceMargin(centred, [face(1, 0.9, 0.95)], SOURCE, CROP)).toEqual(centred);
    expect(guardKeysFaceMargin(centred, [face(5, 0.31, 0.36)], SOURCE, CROP)).toEqual(centred);
    expect(guardKeysFaceMargin(centred, [face(1, 0.3, 0.6)], SOURCE, CROP)).toEqual(centred);
  });

  it("mantiene la clave dentro de la imagen y conserva sus demás campos", () => {
    const keys = [{ t: 0, x: 0, linear: true }];
    const [guarded] = guardKeysFaceMargin(keys, [face(0, 0.0, 0.05)], SOURCE, CROP);
    expect(guarded.x).toBe(0);
    expect(guarded.linear).toBe(true);
    expect(guardKeysFaceMargin(keys, [], SOURCE, CROP)).toBe(keys);
  });
});
import { CAMERA_STYLES, calmPath } from "./calm-camera";

const WIDTH = 1920;
const CROP = 608;
const follow = (points: Array<{ t: number; cx: number }>, deadZoneFraction = 0.1) =>
  planCrop(points, WIDTH, CROP, points.at(-1)!.t, [], { deadZoneFraction, panSeconds: 0.58, responsive: "smooth" });
/** Camera speed in px/s, sampled at 60 fps between `from` and `to`. */
const speeds = (keys: ReturnType<typeof planCrop>, from: number, to: number) =>
  Array.from({ length: Math.round((to - from) * 60) }, (_, frame) => {
    const t = from + frame / 60;
    return (cropKeyPositionAt(keys, t + 1 / 60) - cropKeyPositionAt(keys, t)) * 60;
  });

describe("cámara suave (opcional) que sigue a una persona", () => {
  it("gives the automatically followed face a little more room from the frame edge", () => {
    const standard = fitCropCenterToFace(0.85, 0.7, 0.78, 0.32, 0.2);
    const safer = fitCropCenterToFace(0.85, 0.7, 0.78, 0.32, 0.24);

    expect(safer).toBeLessThan(standard);
    expect(0.7).toBeGreaterThanOrEqual(safer - 0.32 / 2 + 0.32 * 0.24 - 1e-9);
    expect(0.78).toBeLessThanOrEqual(safer + 0.32 / 2 - 0.32 * 0.24 + 1e-9);
  });

  it("acompaña a alguien que camina a velocidad pareja, sin tirones", () => {
    // From 30 % to 70 % of the frame in 3 s, sampled 8 times per second like the tracker.
    const keys = follow(Array.from({ length: 41 }, (_, i) => ({ t: i / 8, cx: 0.3 + Math.min(1, i / 24) * 0.4 })));
    const walking = speeds(keys, 1, 2.5);
    expect(Math.min(...walking)).toBeGreaterThan(Math.max(...walking) * 0.9);
  });

  it("se queda quieta con los gestos normales de la cabeza", () => {
    const keys = follow(Array.from({ length: 40 }, (_, i) => ({ t: i / 8, cx: 0.5 + Math.sin(i) * 0.025 })));
    expect(keys).toHaveLength(1);
  });

  it("confirma rápido solo los cambios de plano lejanos", () => {
    const points = Array.from({ length: 40 }, (_, index) => ({ t: index / 8, cx: index < 8 ? 0.35 : 0.65 }));
    const regular = planCrop(points, WIDTH, CROP, points.at(-1)!.t, [], { panSeconds: 1.2, responsive: true });
    const fast = planCrop(points, WIDTH, CROP, points.at(-1)!.t, [], {
      panSeconds: 1.2,
      fastPanSeconds: 0.18,
      fastTransitions: [{ start: 1, end: 1.35 }],
      responsive: true,
    });
    const unchanged = planCrop(points, WIDTH, CROP, points.at(-1)!.t, [], { panSeconds: 1.2, responsive: true });

    expect(cropKeyPositionAt(fast, 1.25)).toBeGreaterThan(cropKeyPositionAt(regular, 1.25) + 250);
    expect(unchanged).toEqual(regular);
  });

  it("deja completar el cambio de hablante a través de la cámara tranquila de entrevistas", () => {
    const points = Array.from({ length: 64 }, (_, index) => ({ t: index / 8, cx: index < 16 ? 0.8 : 0.2 }));
    const calm = calmPath(points, [], CAMERA_STYLES.group);
    const regular = planCrop(calm, WIDTH, CROP, points.at(-1)!.t, [], {
      deadZoneFraction: CAMERA_STYLES.group.deadZone,
      panSeconds: CAMERA_STYLES.group.panSeconds,
      responsive: "smooth",
    });
    const corrected = planCrop(calm, WIDTH, CROP, points.at(-1)!.t, [], {
      deadZoneFraction: CAMERA_STYLES.group.deadZone,
      panSeconds: CAMERA_STYLES.group.panSeconds,
      fastPanSeconds: 0.18,
      fastTransitions: [{ start: 2, end: 3 }],
      responsive: "smooth",
    });

    expect(cropKeyPositionAt(corrected, 2.25)).toBeLessThan(cropKeyPositionAt(regular, 2.25) - 300);
    expect(corrected.at(-1)?.x).toBeLessThanOrEqual(500);
  });

  it("arranca desde quieta cuando la persona se mueve, sin deslizarse durante la espera", () => {
    const points = Array.from({ length: 40 }, (_, i) => ({ t: i / 8, cx: i < 16 ? 0.4 : 0.6 }));
    const keys = follow(points);
    // Still until the sample before the move at 2 s.
    expect(cropKeyPositionAt(keys, 1.8)).toBe(keys[0].x);
    expect(cropKeyPositionAt(keys, 4.9)).toBeGreaterThan(keys[0].x + 300);
    // A spring does not overshoot the subject.
    const settled = WIDTH * 0.6 - CROP / 2;
    expect(Math.max(...keys.map((key) => key.x))).toBeLessThanOrEqual(Math.round(settled) + 1);
  });

  it("acelera solo el desplazamiento dentro de una transición de hablante confirmada", () => {
    const points = Array.from({ length: 40 }, (_, index) => ({ t: index / 8, cx: index < 8 ? 0.35 : 0.65 }));
    const regular = planCrop(points, WIDTH, CROP, points.at(-1)!.t, [], { deadZoneFraction: 0.1, panSeconds: 1.2, responsive: "smooth" });
    const fast = planCrop(points, WIDTH, CROP, points.at(-1)!.t, [], {
      deadZoneFraction: 0.1, panSeconds: 1.2, fastPanSeconds: 0.72,
      fastTransitions: [{ start: 1, end: 2.5 }], responsive: "smooth",
    });
    const unchanged = planCrop(points, WIDTH, CROP, points.at(-1)!.t, [], {
      deadZoneFraction: 0.1, panSeconds: 1.2, responsive: "smooth",
    });

    expect(cropKeyPositionAt(fast, 1.5)).toBeGreaterThan(cropKeyPositionAt(regular, 1.5));
    expect(unchanged).toEqual(regular);
  });

  it("escribe los movimientos continuos a velocidad constante en la expresión de FFmpeg", () => {
    const expression = cropExpression([{ t: 0, x: 100 }, { t: 0.125, x: 130, linear: true }, { t: 2, x: 400 }]);
    // The linear segment uses the plain progress; the last, deliberate pan keeps its ease in and out.
    expect(expression).toContain("(30)*min(max((t-0)/0.125,0),1)");
    expect(expression).toContain("*(3-2*(");
  });
});

describe("margen mínimo de la cabeza respecto al borde del recorte", () => {
  const cropFraction = 0.4;
  const margin = cropFraction * 0.08;

  it("no toca la posición cuando la cara ya queda dentro con margen", () => {
    expect(guardFaceEdgeMargin(0.5, 0.45, 0.55, cropFraction)).toBe(0.5);
  });

  it("empuja la cámara cuando la cara queda pegada al borde derecho", () => {
    // Crop spans 0.3..0.7; the face reaches 0.69, inside the margin band.
    const cx = guardFaceEdgeMargin(0.5, 0.6, 0.69, cropFraction);
    expect(cx).toBeGreaterThan(0.5);
    expect(0.69).toBeLessThanOrEqual(cx + cropFraction / 2 - margin + 1e-9);
  });

  it("empuja la cámara cuando la cara queda pegada al borde izquierdo", () => {
    const cx = guardFaceEdgeMargin(0.5, 0.31, 0.4, cropFraction);
    expect(cx).toBeLessThan(0.5);
    expect(0.31).toBeGreaterThanOrEqual(cx - cropFraction / 2 + margin - 1e-9);
  });

  it("nunca saca el recorte del fotograma", () => {
    const cx = guardFaceEdgeMargin(0.25, 0.01, 0.1, cropFraction);
    expect(cx).toBeGreaterThanOrEqual(cropFraction / 2);
    expect(cx).toBeLessThanOrEqual(1 - cropFraction / 2);
  });

  it("deja el camino como está si la cara es más ancha que el recorte, está fuera o los datos no son válidos", () => {
    expect(guardFaceEdgeMargin(0.5, 0.2, 0.8, cropFraction)).toBe(0.5);
    expect(guardFaceEdgeMargin(0.5, 0.05, 0.1, cropFraction)).toBe(0.5);
    expect(guardFaceEdgeMargin(Number.NaN, 0.4, 0.5, cropFraction)).toBeNaN();
    expect(guardFaceEdgeMargin(0.5, 0.5, 0.4, cropFraction)).toBe(0.5);
  });
});

describe("cámara de muelle sin rebote", () => {
  const WIDTH = 1920;
  const CROP = 608;
  const FPS = 8;
  // The subject sweeps across the frame in 1 s (a whip pan of the source camera), then stays put.
  const points = Array.from({ length: 6 * FPS }, (_, index) => {
    const t = index / FPS;
    return { t, cx: t < 1 ? 0.3 : t < 2 ? 0.3 + 0.4 * (t - 1) : 0.7 };
  });

  it("stops where the subject stops instead of flying past and swinging back", () => {
    const keys = planCrop(points, WIDTH, CROP, 6, [], { deadZoneFraction: 0.25, panSeconds: 1.2, responsive: "smooth" });
    const target = Math.round(0.7 * WIDTH - CROP / 2);
    const xs = keys.map((key) => key.x);
    expect(Math.max(...xs)).toBeLessThanOrEqual(target + 1);
    // Never moves back once it has moved forward.
    for (let index = 1; index < xs.length; index += 1) expect(xs[index]).toBeGreaterThanOrEqual(xs[index - 1] - 1);
    expect(xs.at(-1)).toBeGreaterThan(target - 20);
  });

  it("keeps an ordinary move from rest as it was", () => {
    const step = Array.from({ length: 5 * FPS }, (_, index) => ({ t: index / FPS, cx: index < FPS ? 0.3 : 0.7 }));
    const keys = planCrop(step, WIDTH, CROP, 5, [], { deadZoneFraction: 0.25, panSeconds: 1.2, responsive: "smooth" });
    const target = Math.round(0.7 * WIDTH - CROP / 2);
    const atHalfPan = keys.find((key) => key.t >= 1.6)!.x;
    expect(atHalfPan).toBeGreaterThan(Math.round(0.3 * WIDTH - CROP / 2) + (target - Math.round(0.3 * WIDTH - CROP / 2)) * 0.5);
    expect(keys.at(-1)!.x).toBeGreaterThan(target - 5);
  });
});
