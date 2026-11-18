import { describe, expect, it } from "vitest";
import { cropKeyPositionAt, planCrop } from "./crop-path";
import { CAMERA_STYLES, calmPath, cameraMotion, holdShortShots, holdUnconfirmedSpeakerChanges, smoothInShots, speakerCropNeedsHandoff, steadyShotStarts, sustainedSoloSpeakerWindows } from "./calm-camera";

const WIDTH = 1920;
const CROP = 607;
const FPS = 8;

const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

/**
 * A broadcast: shots of 1-9 seconds, each with its own place, a slow drift and the noise of a detector (the target
 * jumps a few percent of the picture from one sample to the next). `truth` is the target without the noise.
 */
function broadcast(duration: number, seed: number, noise: number) {
  const next = random(seed);
  const times = Array.from({ length: duration * FPS }, (_, index) => index / FPS);
  const cuts: Array<number | null> = times.map(() => null);
  const starts: number[] = [0];
  let at = 0;
  while (at < times.length) { at += Math.round((1 + next() * 8) * FPS); if (at < times.length) { cuts[at] = times[at]; starts.push(at); } }
  const base = starts.map(() => 0.3 + next() * 0.4);
  const truth = times.map((t, index) => {
    const shot = starts.filter((start) => start <= index).length - 1;
    return Math.min(0.95, Math.max(0.05, base[shot] + 0.05 * Math.sin(t / 1.3)));
  });
  const points = times.map((t, index) => ({ t, cx: Math.min(1, Math.max(0, truth[index] + (next() - 0.5) * 2 * noise)) }));
  return { points, cuts, truth, times, duration };
}

const classic = (scene: ReturnType<typeof broadcast>) => planCrop(scene.points, WIDTH, CROP, scene.duration, scene.cuts, { deadZoneFraction: 0.06, panSeconds: 0.42, responsive: true });
const calm = (scene: ReturnType<typeof broadcast>, style = CAMERA_STYLES.action) => planCrop(calmPath(scene.points, scene.cuts, style), WIDTH, CROP, scene.duration, scene.cuts, { deadZoneFraction: style.deadZone, panSeconds: style.panSeconds, responsive: "smooth" });
/** Mean distance between the centre of the crop and the real target, in source widths. */
const followError = (keys: Array<{ t: number; x: number }>, scene: ReturnType<typeof broadcast>) =>
  scene.times.reduce((sum, t, index) => sum + Math.abs((cropKeyPositionAt(keys, t) + CROP / 2) / WIDTH - scene.truth[index]), 0) / scene.times.length;

describe("holdUnconfirmedSpeakerChanges con red de seguridad de rostro", () => {
  const points = Array.from({ length: 20 }, (_, index) => ({ t: index * 0.5, cx: index < 4 ? 0.5 : 0.25 }));
  const noCuts = points.map(() => null);
  const cuts: Array<number | null> = points.map(() => null);
  cuts[4] = 2;

  it("sin la función, el ancla se mantiene como antes", () => {
    const held = holdUnconfirmedSpeakerChanges(points, cuts, [], 0.12);
    expect(held.slice(4).every((point) => point.cx === 0.5)).toBe(true);
  });

  it("suelta el ancla cuando el recorte sostenido no muestra ninguna cara", () => {
    const held = holdUnconfirmedSpeakerChanges(points, cuts, [], 0.12, (_, anchor) => Math.abs(anchor - 0.25) < 0.1);
    expect(held.slice(4).every((point) => point.cx === 0.25)).toBe(true);
    expect(held.slice(0, 4).every((point) => point.cx === 0.5)).toBe(true);
  });

  it("mantiene el ancla mientras el recorte sigue mostrando una cara", () => {
    const held = holdUnconfirmedSpeakerChanges(points, cuts, [], 0.12, () => true);
    expect(held.slice(4).every((point) => point.cx === 0.5)).toBe(true);
    expect(holdUnconfirmedSpeakerChanges(points, noCuts, [], 0.12, () => true)[10].cx).toBe(0.5);
  });
});

describe("cámara tranquila", () => {
  it("se mueve mucho menos que la clásica con el mismo objetivo con ruido", () => {
    for (const seed of [3, 11, 29, 71]) {
      const scene = broadcast(60, seed, 0.05);
      const before = cameraMotion(classic(scene), WIDTH, 60);
      const after = cameraMotion(calm(scene), WIDTH, 60);
      expect(after.movesPerMinute).toBeLessThan(before.movesPerMinute * 0.5);
      expect(after.reversalsPerMinute).toBeLessThan(before.reversalsPerMinute * 0.5);
      expect(after.travelPerMinute).toBeLessThan(before.travelPerMinute * 0.6);
    }
  });

  it("sigue el objetivo igual de bien: a lo sumo 6 puntos del ancho más lejos, y siempre dentro de 14", () => {
    for (const seed of [3, 11, 29, 71]) {
      const scene = broadcast(60, seed, 0.05);
      const before = followError(classic(scene), scene);
      const after = followError(calm(scene), scene);
      expect(after).toBeLessThan(before + 0.06);
      expect(after).toBeLessThan(0.14);
    }
  });

  it("sigue un cambio de verdad (el objetivo se va a otro lado) en menos de dos segundos y medio", () => {
    const times = Array.from({ length: 40 * FPS }, (_, index) => index / FPS);
    const points = times.map((t) => ({ t, cx: t < 20 ? 0.35 : 0.65 }));
    const keys = planCrop(calmPath(points, times.map(() => null), CAMERA_STYLES.action), WIDTH, CROP, 40, times.map(() => null), { deadZoneFraction: CAMERA_STYLES.action.deadZone, panSeconds: CAMERA_STYLES.action.panSeconds, responsive: "smooth" });
    const centre = (t: number) => (cropKeyPositionAt(keys, t) + CROP / 2) / WIDTH;
    expect(centre(19)).toBeCloseTo(0.35, 1);
    expect(Math.abs(centre(22.5) - 0.65)).toBeLessThan(0.06);
    expect(centre(30)).toBeCloseTo(0.65, 1);
  });

  it("mantiene el encuadre del hablante ante un relevo lejano no confirmado", () => {
    const points = Array.from({ length: 24 }, (_, index) => {
      const t = index / 4;
      return { t, cx: t < 1 ? 0.8 : t < 2.5 ? 0.8 - ((t - 1) / 1.5) * 0.6 : 0.2 };
    });
    const held = holdUnconfirmedSpeakerChanges(points, Array.from({ length: points.length }, () => null), [], 0.12);

    expect(held.slice(5).every((point) => Math.abs(point.cx - 0.8) <= 0.12)).toBe(true);
    expect(held.at(-1)?.cx).toBe(0.8);
  });

  it("un corte por s� solo no permite seguir a otra persona", () => {
    const points = Array.from({ length: 24 }, (_, index) => {
      const t = index / 4;
      const cx = t < 1 ? 0.8 : t < 2 ? 0.8 - ((t - 1) / 1) * 0.6 : t < 3 ? 0.2 : 0.8;
      return { t, cx };
    });
    const cuts: Array<number | null> = Array.from({ length: points.length }, () => null);
    cuts[12] = 3;
    const held = holdUnconfirmedSpeakerChanges(points, cuts, [{ start: 1, end: 2 }], 0.12);

    expect(held[6].cx).toBeCloseTo(0.5, 1);
    expect(held.slice(9, 12).every((point) => point.cx === 0.2)).toBe(true);
    expect(held[12].cx).toBe(0.2);
  });

  it("permite cambiar en el corte cuando el relevo est� confirmado", () => {
    const points = Array.from({ length: 24 }, (_, index) => {
      const t = index / 4;
      return { t, cx: t < 1 ? 0.8 : t < 3 ? 0.2 : 0.8 };
    });
    const cuts: Array<number | null> = Array.from({ length: points.length }, () => null);
    cuts[12] = 3;
    const held = holdUnconfirmedSpeakerChanges(points, cuts, [{ start: 1, end: 3.2 }], 0.12);

    expect(held[12].cx).toBe(0.8);
  });

  it("confirma un hablante solo cuando aparece estable y activo por tiempo suficiente", () => {
    const samples = Array.from({ length: 20 }, (_, index) => ({ t: index / 8, track: 4, active: index % 2 === 0 }));
    const windows = sustainedSoloSpeakerWindows(samples, Array.from({ length: samples.length }, () => null), 1.2, 6);

    expect(windows).toEqual([{ startIndex: 0, endIndex: 19, start: 0, end: 2.375, track: 4 }]);
    expect(sustainedSoloSpeakerWindows(samples.slice(0, 8), Array.from({ length: 8 }, () => null), 1.2, 6)).toEqual([]);
    expect(sustainedSoloSpeakerWindows(samples, samples.map((_, index) => index === 10 ? 1.25 : null), 1.2, 6)).toEqual([]);
  });

  it("libera la cámara si el crop retenido deja fuera la cara del siguiente hablante", () => {
    expect(speakerCropNeedsHandoff(0.37, 0.25, 0.2, 0.3, CROP / WIDTH)).toBe(true);
    expect(speakerCropNeedsHandoff(0.25, 0.26, 0.2, 0.3, CROP / WIDTH)).toBe(false);
  });

  it("no cambia al hablante tras un corte si el nuevo encuadre barre entre dos personas", () => {
    const points = Array.from({ length: 24 }, (_, index) => {
      const t = index / 4;
      return { t, cx: t < 1 ? 0.8 : t < 2.5 ? 0.8 - ((t - 1) / 1.5) * 0.6 : 0.2 };
    });
    const cuts: Array<number | null> = Array.from({ length: points.length }, () => null);
    cuts[4] = 1;
    const held = holdUnconfirmedSpeakerChanges(points, cuts, [], 0.12);

    expect(held.slice(4).every((point) => Math.abs(point.cx - 0.8) <= 0.12)).toBe(true);
    expect(held[4].cx).toBe(0.8);
  });

  it("una toma corta se queda quieta y una larga se promedia sin mezclarse con la anterior", () => {
    const cuts: Array<number | null> = Array.from({ length: 24 }, () => null);
    cuts[8] = 1; // shot 2 starts at sample 8
    cuts[12] = 1.5; // shot 3 (4 samples = 0.5 s) starts at 12
    cuts[14] = 1.75; // shot 4 (the rest)
    const points = Array.from({ length: 24 }, (_, index) => ({ t: index / FPS, cx: index < 8 ? 0.2 : index < 12 ? 0.5 + (index % 2) * 0.1 : index < 14 ? 0.8 : 0.4 }));
    const held = holdShortShots(points, cuts, 1.2);
    expect(held.slice(0, 8).every((point) => point.cx === held[0].cx)).toBe(true); // 1 s < 1.2 s
    expect(held[9].cx).toBe(held[10].cx);
    const smoothed = smoothInShots(points, cuts, 2);
    expect(smoothed[7].cx).toBeCloseTo(0.2, 5);
    expect(smoothed[8].cx).not.toBeCloseTo(0.2, 1);
  });

  it("tras un corte la primera posición es la del primer instante, no la de una muestra suelta", () => {
    const cuts: Array<number | null> = Array.from({ length: 40 }, () => null);
    cuts[20] = 2.5;
    const points = Array.from({ length: 40 }, (_, index) => ({ t: index / FPS, cx: index === 20 ? 0.9 : index < 20 ? 0.3 : 0.5 }));
    const steady = steadyShotStarts(points, cuts);
    expect(steady[20].cx).toBe(0.5);
    expect(steady[19].cx).toBe(0.3);
  });

  it("mide el movimiento sin contar los saltos de los cortes", () => {
    const keys = [{ t: 0, x: 100 }, { t: 5, x: 100 }, { t: 5.01, x: 100 }, { t: 5.02, x: 900 }, { t: 6, x: 940 }, { t: 7, x: 900 }];
    const motion = cameraMotion(keys, WIDTH, 60);
    expect(motion.movesPerMinute).toBe(2);
    expect(motion.reversalsPerMinute).toBe(1);
    expect(motion.travelPerMinute).toBeCloseTo((80 / WIDTH), 3);
  });
});
