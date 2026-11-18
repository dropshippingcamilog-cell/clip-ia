import { describe, expect, it } from "vitest";
import { cropKeyPositionAt, planCrop } from "./crop-path";
import { calmPath, cameraMotion, CAMERA_STYLES } from "./calm-camera";
import { dropGhostShots, EXCURSION_SECONDS, fastPanSpans, holdBriefFramings, holdExcursions, MIN_FRAMING_SECONDS, scenePath, SCENE_LAYOUT, SCENE_STYLE, shareShotPositions, steadyLayout } from "./busy-scene";
import { EXTERIOR_CAMERA_TRACKING, EXTERIOR_SPEAKER_POLICY } from "./exterior-camera";
import { planLayout, type LayoutSample } from "./layout-plan";

const FPS = 8;
const WIDTH = 1920;
const CROP = 607;

/** Points at 8 per second; `shots` = [seconds, position] one after the other, a cut at the start of each shot. */
function shotsOf(shots: Array<[number, number]>) {
  const points: Array<{ t: number; cx: number }> = [];
  const cuts: Array<number | null> = [];
  for (const [seconds, cx] of shots) {
    const count = Math.round(seconds * FPS);
    for (let index = 0; index < count; index += 1) {
      cuts.push(index === 0 && points.length ? points.length / FPS : null);
      points.push({ t: points.length / FPS, cx });
    }
  }
  return { points, cuts };
}

describe("tomas fantasma", () => {
  it("un tramo de menos de 0,6 s entre dos cortes conserva la posición de la toma anterior", () => {
    const { points, cuts } = shotsOf([[4, 0.3], [0.3, 0.84], [4, 0.32]]);
    const result = dropGhostShots(points, cuts);
    const ghost = result.filter((point, index) => index >= 32 && index < 34);
    expect(ghost.every((point) => point.cx === 0.3)).toBe(true);
    expect(result[34].cx).toBeCloseTo(0.32, 5);
    expect(result[0].cx).toBe(0.3);
  });

  it("varios tramos fantasma seguidos conservan todos la misma posición, y una toma de 1 s se queda como está", () => {
    const { points, cuts } = shotsOf([[3, 0.5], [0.25, 0.9], [0.25, 0.1], [1, 0.7], [3, 0.4]]);
    const result = dropGhostShots(points, cuts);
    expect(result.slice(24, 28).every((point) => point.cx === 0.5)).toBe(true);
    expect(result[28].cx).toBe(0.7);
  });

  it("la primera toma nunca es un fantasma", () => {
    const { points, cuts } = shotsOf([[0.3, 0.8], [4, 0.4]]);
    expect(dropGhostShots(points, cuts)[0].cx).toBe(0.8);
  });
});

describe("mismas tomas, mismo encuadre", () => {
  it("al volver a una toma ya vista (A B A B) el encuadre cae en la misma posición", () => {
    const { points, cuts } = shotsOf([[4, 0.3], [4, 0.62], [4, 0.34], [4, 0.58]]);
    const result = shareShotPositions(points, cuts);
    expect(result[4 * FPS * 2 + 4].cx).toBeCloseTo(0.3, 5);
    expect(result[4 * FPS * 3 + 4].cx).toBeCloseTo(0.62, 5);
  });

  it("una toma lejos de las anteriores no se mueve, y la posición se queda dentro de la imagen", () => {
    const { points, cuts } = shotsOf([[4, 0.3], [4, 0.7], [4, 0.98]]);
    const result = shareShotPositions(points, cuts);
    expect(result[4 * FPS * 2 + 4].cx).toBe(0.98);
    expect(result.every((point) => point.cx >= 0 && point.cx <= 1)).toBe(true);
  });

  it("una toma corta no sirve de referencia ni se mueve", () => {
    const { points, cuts } = shotsOf([[1, 0.3], [4, 0.33]]);
    const result = shareShotPositions(points, cuts);
    expect(result[2 * FPS].cx).toBeCloseTo(0.33, 5);
  });

  it("conserva el movimiento propio de la toma al moverla", () => {
    const first = shotsOf([[4, 0.3]]);
    const second = shotsOf([[4, 0.34]]);
    const points = [...first.points, ...second.points.map((point, index) => ({ t: 4 + index / FPS, cx: point.cx + (index % 8 < 4 ? 0 : 0.01) }))];
    const cuts = [...first.cuts, ...second.cuts.map((cut, index) => (index === 0 ? 4 : null))];
    const result = shareShotPositions(points, cuts);
    expect(result[4 * FPS + 4].cx - result[4 * FPS].cx).toBeCloseTo(0.01, 5);
  });
});

describe("cámara de «Escena movida»", () => {
  const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  /** A show cut at about 30 times a minute, with ghost shots and a few places the speaker comes back to. */
  function fastCuts(seed: number) {
    const next = random(seed);
    const places = [0.3, 0.55, 0.7];
    const shots: Array<[number, number]> = [];
    let total = 0;
    while (total < 60) {
      const ghost = next() < 0.3;
      const seconds = ghost ? 0.25 : 1 + next() * 3;
      shots.push([seconds, ghost ? 0.05 + next() * 0.9 : places[Math.floor(next() * places.length)] + (next() - 0.5) * 0.04]);
      total += seconds;
    }
    const scene = shotsOf(shots);
    // The detector's noise: a few percent of the picture from one sample to the next.
    return { cuts: scene.cuts, points: scene.points.map((point) => ({ ...point, cx: Math.min(1, Math.max(0, point.cx + (next() - 0.5) * 0.06)) })) };
  }
  const keys = (points: Array<{ t: number; cx: number }>, cuts: Array<number | null>, style: { deadZone: number; panSeconds: number }) =>
    planCrop(points, WIDTH, CROP, points.length / FPS, cuts, { deadZoneFraction: style.deadZone, panSeconds: style.panSeconds, responsive: "smooth" });

  const bigJumps = (list: Array<{ t: number; x: number }>) => list.filter((key, index) => index > 0 && key.t - list[index - 1].t <= 0.06 && Math.abs(key.x - list[index - 1].x) / WIDTH > 0.02).length;

  it("se mueve menos que la cámara de grupos de «Seguir al hablante»", () => {
    for (const seed of [5, 13, 29, 47]) {
      const { points, cuts } = fastCuts(seed);
      const group = keys(calmPath(points, cuts, CAMERA_STYLES.group), cuts, CAMERA_STYLES.group);
      const scene = keys(scenePath(points, cuts), cuts, SCENE_STYLE);
      const duration = points.length / FPS;
      expect(cameraMotion(scene, WIDTH, duration).movesPerMinute).toBeLessThanOrEqual(cameraMotion(group, WIDTH, duration).movesPerMinute);
      // The jumps of the frame (all of them land on cuts of the video): far fewer, because ghost shots do not get one.
      expect(bigJumps(scene)).toBeLessThan(bigJumps(group) * 0.75);
    }
  });

  it("no salta a la orilla en las tomas fantasma", () => {
    const { points, cuts } = shotsOf([[5, 0.4], [0.25, 0.9], [5, 0.42]]);
    const scene = keys(scenePath(points, cuts), cuts, SCENE_STYLE);
    const at = (t: number) => (cropKeyPositionAt(scene, t) + CROP / 2) / WIDTH;
    for (const t of [5.05, 5.15, 5.25]) expect(Math.abs(at(t) - at(4.9))).toBeLessThan(0.02);
  });

  it("sigue un cambio de verdad (otro lugar durante varias tomas largas)", () => {
    const { points, cuts } = shotsOf([[20, 0.3], [20, 0.7]]);
    const scene = keys(scenePath(points, cuts), cuts, SCENE_STYLE);
    expect((cropKeyPositionAt(scene, 35) + CROP / 2) / WIDTH).toBeCloseTo(0.7, 1);
  });
});

describe("vistas de «Escena movida»", () => {
  const SAMPLES = 60 * FPS;
  /** Cut every 2 s; odd shots show two people too far apart for one shot (wide), even shots one person (camera). */
  const samples: LayoutSample[] = Array.from({ length: SAMPLES }, (_, index) => {
    const wide = Math.floor(index / (2 * FPS)) % 2 === 1;
    return { t: index / FPS, faces: wide ? 2 : 1, span: wide ? { left: 0.2, right: 0.6 } : null, splitAvailable: false };
  });
  const cuts = Array.from({ length: SAMPLES }, (_, index) => (index > 0 && index % (2 * FPS) === 0 ? index / FPS : null));
  const base = { cropFraction: CROP / WIDTH, wideFraction: (CROP * 1.75) / WIDTH, cuts, speech: [], duration: 60, mode: "never" as const };

  it("sin la opción, el plan es el de siempre (cambia en los cortes)", () => {
    const plan = planLayout(samples, base);
    expect(plan.length).toBeGreaterThan(6);
  });

  it("con la opción, cada vista dura al menos 6 s y hay como mucho 3 cambios por minuto", () => {
    const plan = planLayout(samples, { ...base, ...SCENE_LAYOUT });
    expect(plan.every((segment) => segment.end - segment.start >= 6 - 1e-6)).toBe(true);
    expect(plan.length - 1).toBeLessThanOrEqual(3);
  });

  it("un clip que cabe en una sola vista sigue en una sola vista", () => {
    const calm = samples.map((sample) => ({ ...sample, faces: 1, span: null }));
    expect(planLayout(calm, { ...base, ...SCENE_LAYOUT })).toEqual([{ state: "camera", start: 0, end: 60 }]);
  });

  it("Cámara exterior mantiene el plano contextual sin activar pantalla dividida", () => {
    const separatedPair = samples.map((sample) => ({ ...sample, faces: 2, span: { left: 0.08, right: 0.92 }, splitAvailable: true }));
    const exterior = planLayout(separatedPair, { ...base, ...SCENE_LAYOUT, mode: EXTERIOR_CAMERA_TRACKING.splitMode });
    expect(exterior.every((segment) => segment.state !== "split")).toBe(true);
    expect(exterior.every((segment) => segment.end - segment.start >= SCENE_LAYOUT.minSegmentSeconds - 1e-6)).toBe(true);
    expect(EXTERIOR_CAMERA_TRACKING).toMatchObject({ busyScene: true, smoothCamera: true, splitMode: "never", exteriorMode: true });
    expect(EXTERIOR_SPEAKER_POLICY.holdOcclusionSeconds).toBeGreaterThan(0.45);
  });
});

/** One shot (no cuts) at 8 samples per second: `parts` = [seconds, position] one after the other. */
function oneShot(parts: Array<[number, number]>) {
  const points: Array<{ t: number; cx: number }> = [];
  for (const [seconds, cx] of parts) for (let index = 0; index < Math.round(seconds * FPS); index += 1) points.push({ t: points.length / FPS, cx });
  return { points, cuts: points.map(() => null) };
}
const CROP_FRACTION = CROP / WIDTH;

describe("tiempo mínimo por encuadre (Escena movida estable)", () => {
  it("un vistazo de 2 s a otra persona dentro de la toma no mueve la cámara", () => {
    const { points, cuts } = oneShot([[5, 0.3], [2, 0.7], [5, 0.3]]);
    const result = holdBriefFramings(points, cuts, CROP_FRACTION);
    expect(result.every((point) => point.cx === 0.3)).toBe(true);
  });

  it("un turno largo de otra persona sí cambia el encuadre", () => {
    const { points, cuts } = oneShot([[5, 0.3], [5, 0.7], [5, 0.3]]);
    const result = holdBriefFramings(points, cuts, CROP_FRACTION);
    expect(result[60].cx).toBe(0.7);
    expect(result[110].cx).toBe(0.3);
  });

  it("un turno breve de alguien que habla claramente más que los demás sí se muestra", () => {
    const { points, cuts } = oneShot([[5, 0.3], [2, 0.7], [5, 0.3]]);
    const talk = points.map((_, index) => (index >= 40 && index < 56 ? 6 : 1));
    const result = holdBriefFramings(points, cuts, CROP_FRACTION, undefined, talk);
    expect(result[48].cx).toBe(0.7);
    // The same glance with the person around it talking just as much stays held.
    const held = holdBriefFramings(points, cuts, CROP_FRACTION, undefined, points.map(() => 6));
    expect(held[48].cx).toBe(0.3);
  });

  it("al empezar la toma, un encuadre breve toma el siguiente en vez de saltar", () => {
    const { points, cuts } = oneShot([[1, 0.8], [6, 0.35]]);
    const result = holdBriefFramings(points, cuts, CROP_FRACTION);
    expect(result[0].cx).toBe(0.35);
  });

  it("seguir a alguien que camina despacio no cuenta como cambio de encuadre", () => {
    const points = Array.from({ length: 80 }, (_, index) => ({ t: index / FPS, cx: 0.2 + index * 0.005 }));
    const result = holdBriefFramings(points, points.map(() => null), CROP_FRACTION);
    expect(result).toEqual(points);
  });

  it("una toma más corta que el mínimo se queda con un solo encuadre: el de quien habla", () => {
    const { points, cuts } = shotsOf([[5, 0.5], [2.5, 0.25], [5, 0.5]]);
    // Inside the short shot the target shows 0.25 for 1 s, then 0.75 for 1.5 s; the person at 0.25 is the one talking.
    for (let index = 48; index < 60; index += 1) points[index].cx = 0.75;
    const talk = points.map((_, index) => (index >= 40 && index < 48 ? 8 : 0));
    const result = holdBriefFramings(points, cuts, CROP_FRACTION, MIN_FRAMING_SECONDS, talk);
    expect(result.slice(40, 60).every((point) => point.cx === 0.25)).toBe(true);
    // Without speech it keeps the framing it shows longest.
    const quiet = holdBriefFramings(points, cuts, CROP_FRACTION);
    expect(quiet.slice(40, 60).every((point) => point.cx === 0.75)).toBe(true);
  });

  it("nunca mezcla dos tomas: los cortes se respetan", () => {
    const { points, cuts } = shotsOf([[5, 0.2], [5, 0.8]]);
    expect(holdBriefFramings(points, cuts, CROP_FRACTION)).toEqual(points);
  });
});

describe("«Escena movida»: los cambios de vista van con los cortes del video", () => {
  it("un cambio cerca de un corte se mueve al corte, y una vista de un segundo desaparece", () => {
    const plan = [
      { state: "camera" as const, start: 0, end: 46.04 },
      { state: "wide" as const, start: 46.04, end: 47.31 },
      { state: "camera" as const, start: 47.31, end: 52.94 },
      { state: "wide" as const, start: 52.94, end: 63.7 },
    ];
    // 46.04 moves onto the cut at 45.5; the wide view left (1.8 s) joins the vertical; 52.94 has no cut within 1.5 s.
    expect(steadyLayout(plan, [19.9, 45.5, 55, 56.6])).toEqual([
      { state: "camera", start: 0, end: 52.94 },
      { state: "wide", start: 52.94, end: 63.7 },
    ]);
  });

  it("sin cortes cerca, los cambios se quedan donde estaban", () => {
    const plan = [{ state: "camera" as const, start: 0, end: 10 }, { state: "full" as const, start: 10, end: 20 }];
    expect(steadyLayout(plan, [3, 16])).toEqual(plan);
  });
});

describe("holdExcursions (rebote al mover la cámara)", () => {
  const FPS_X = 8;
  const crop = 0.32;
  // At 0.84 for 2 s, slides to 0.46 over 1.5 s (the face dragged by a camera pan), comes back over 1.5 s, stays.
  const slide = (t: number) => (t < 2 ? 0.84 : t < 3.5 ? 0.84 - 0.38 * ((t - 2) / 1.5) : t < 5 ? 0.46 + 0.38 * ((t - 3.5) / 1.5) : 0.84);
  const points = Array.from({ length: 8 * FPS_X }, (_, index) => ({ t: index / FPS_X, cx: slide(index / FPS_X) }));
  const none = points.map(() => null);

  it("holds the camera where it was instead of chasing the slide and swinging back", () => {
    const held = holdExcursions(points, none, crop, EXCURSION_SECONDS, points.map(() => 0));
    expect(Math.min(...held.map((point) => point.cx))).toBeGreaterThan(0.8);
  });

  it("keeps the move when the person framed out there clearly talks", () => {
    const talk = points.map((point) => (point.t > 2.5 && point.t < 4.5 ? 4 : 0));
    const kept = holdExcursions(points, none, crop, EXCURSION_SECONDS, talk);
    expect(Math.min(...kept.map((point) => point.cx))).toBeLessThan(0.5);
  });

  it("does not hold across a cut or a move that does not come back", () => {
    const away = points.map((point) => ({ ...point, cx: point.t < 2 ? 0.84 : 0.4 }));
    expect(holdExcursions(away, none, crop)).toEqual(away);
    const cut = none.map((_, index) => (index === 28 ? 3.5 : null));
    expect(holdExcursions(points, cut, crop, EXCURSION_SECONDS, points.map(() => 0))).toEqual(points);
  });
});

describe("fastPanSpans (giro rápido de la cámara original)", () => {
  const times = Array.from({ length: 40 }, (_, index) => index / 8);
  it("finds the fast pans, a little early and late, and skips cuts and slow drift", () => {
    const motion = times.map((t) => ({ dx: t >= 2 && t < 2.75 ? -6 : t >= 4 && t < 4.5 ? 1 : 0 }));
    expect(fastPanSpans(motion, times, times.map(() => null))).toEqual([{ start: 1.75, end: 3.125 }]);
    expect(fastPanSpans(motion, times, times.map((_, index) => (index >= 16 && index < 22 ? 2 : null)))).toEqual([]);
  });
});

describe("cámara durante un giro rápido de la cámara original", () => {
  const FPS_P = 8;
  // The face slides 0.18 of the width in 0.75 s (the source camera pans), then stays.
  const points = Array.from({ length: 6 * FPS_P }, (_, index) => {
    const t = index / FPS_P;
    return { t, cx: t < 2 ? 0.79 : t < 2.75 ? 0.79 - 0.18 * ((t - 2) / 0.75) : 0.61 };
  });
  const lagAt = (keys: Array<{ t: number; x: number }>, t: number) => Math.abs(cropKeyPositionAt(keys, t) - (0.61 * WIDTH - CROP / 2));

  it("moves with the face at once instead of trailing behind", () => {
    const style = SCENE_STYLE;
    const plain = planCrop(points, WIDTH, CROP, 6, [], { deadZoneFraction: style.deadZone, panSeconds: style.panSeconds, responsive: "smooth" });
    const withPan = planCrop(points, WIDTH, CROP, 6, [], { deadZoneFraction: style.deadZone, panSeconds: style.panSeconds, responsive: "smooth", fastPanSeconds: style.fastPanSeconds,
      fastTransitions: [{ start: 1.75, end: 3.25, seconds: 0.3, deadZone: CROP * 0.08 }] });
    // Half a second after the pan ends the crop is (almost) there; the plain camera is still far behind.
    expect(lagAt(withPan, 3.25)).toBeLessThan(lagAt(plain, 3.25) / 2);
    expect(lagAt(withPan, 3.25)).toBeLessThan(CROP * 0.08);
  });
});
