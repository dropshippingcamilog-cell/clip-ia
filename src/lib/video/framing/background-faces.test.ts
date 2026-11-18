import { describe, expect, it } from "vitest";
import { unprovenBackgroundTracks, withoutBackgroundActivity, type BackgroundFace } from "./background-faces";

type Face = BackgroundFace & { name: string };
const TIMES = Array.from({ length: 80 }, (_, index) => index / 8);

/** A face of `height` (fraction of the picture) at `x`, with the mouth movement `activity(sampleIndex)`. */
const face = (name: string, x: number, height: number, activity: (index: number) => number, index: number): Face => ({
  name, activity: activity(index), score: 1, x1: x - height * 0.28, x2: x + height * 0.28, y1: 0.3, y2: 0.3 + height,
});

/**
 * The scene of the clip that failed: a man and a woman in the front (big faces whose mouth moves little: they are seen
 * from the side) and a woman far behind who covers her mouth with a hand now and then (huge "mouth" movements).
 */
function scene(backgroundActivity: (index: number) => number, speech: Array<{ start: number; end: number }> = []) {
  const trackOf = new Map<Face, number>();
  const frames = TIMES.map((_, index) => {
    const faces = [
      face("man", 0.39, 0.24, () => 0.5, index),
      face("woman", 0.66, 0.21, () => 0.3, index),
      face("background", 0.86, 0.1, backgroundActivity, index),
    ];
    faces.forEach((item, track) => trackOf.set(item, track));
    return faces;
  });
  return { frames, trackOf, speech };
}

describe("caras pequeñas del fondo", () => {
  it("una cara pequeña que solo mueve la boca de vez en cuando no cuenta como quien habla", () => {
    const { frames, trackOf, speech } = scene((index) => (index % 6 === 0 ? 20 : 0.5), [{ start: 0, end: 10 }]);
    expect([...unprovenBackgroundTracks(frames, trackOf, TIMES, speech)]).toEqual([2]);
  });

  it("la misma cara cuenta si mueve la boca durante una parte sostenida de lo que se habla", () => {
    const { frames, trackOf, speech } = scene((index) => (index % 2 === 0 ? 9 : 0.5), [{ start: 0, end: 10 }]);
    expect(unprovenBackgroundTracks(frames, trackOf, TIMES, speech).size).toBe(0);
  });

  it("solo cuenta el tiempo en que se habla: una cara que habla en su parte sigue valiendo", () => {
    // Speech only in the first two seconds, where the background face moves its mouth all the time.
    const { frames, trackOf, speech } = scene((index) => (index < 16 ? 9 : 0), [{ start: 0, end: 2 }]);
    expect(unprovenBackgroundTracks(frames, trackOf, TIMES, speech).size).toBe(0);
  });

  it("sin marcas de habla cuentan todas las muestras", () => {
    const { frames, trackOf } = scene((index) => (index % 6 === 0 ? 20 : 0.5));
    expect([...unprovenBackgroundTracks(frames, trackOf, TIMES)]).toEqual([2]);
  });

  it("una cara grande nunca se silencia, aunque casi no mueva la boca", () => {
    const { frames, trackOf, speech } = scene(() => 0, [{ start: 0, end: 10 }]);
    const unproven = unprovenBackgroundTracks(frames, trackOf, TIMES, speech);
    expect(unproven.has(0)).toBe(false);
    expect(unproven.has(1)).toBe(false);
  });

  it("una cara vista en muy pocas muestras no dice nada", () => {
    const { frames, trackOf, speech } = scene(() => 20, [{ start: 0, end: 10 }]);
    const brief = frames.map((frame, index) => (index < 4 ? frame : frame.filter((item) => item.name !== "background")));
    expect(unprovenBackgroundTracks(brief, trackOf, TIMES, speech).size).toBe(0);
  });

  it("devuelve las mismas observaciones con el movimiento de boca del fondo en cero, y las demás intactas", () => {
    const { frames, trackOf, speech } = scene((index) => (index % 6 === 0 ? 20 : 0.5), [{ start: 0, end: 10 }]);
    const result = withoutBackgroundActivity(frames, trackOf, TIMES, speech);
    expect(result.muted).toBe(1);
    expect(result.frames[0].find((item) => item.name === "background")!.activity).toBe(0);
    expect(result.frames[0].find((item) => item.name === "man")).toBe(frames[0].find((item) => item.name === "man"));
    expect(frames[0].find((item) => item.name === "background")!.activity).toBe(20);
    // The copies keep their track, so the next steps still link them with the same person.
    expect(trackOf.get(result.frames[0].find((item) => item.name === "background")!)).toBe(2);
  });

  it("sin nada que silenciar devuelve las mismas observaciones", () => {
    const { frames, trackOf, speech } = scene(() => 0.5, [{ start: 0, end: 10 }]);
    const front = frames.map((frame) => frame.filter((item) => item.name !== "background"));
    expect(withoutBackgroundActivity(front, trackOf, TIMES, speech).frames).toBe(front);
  });
});

describe("caras demasiado lejos para medir la boca", () => {
  /** A near speaker whose mouth barely reads and a far face of `farHeight` that «moves its mouth» all the time. */
  function farScene(farHeight: number, nearHeight = 0.3) {
    const trackOf = new Map<Face, number>();
    const frames = TIMES.map((_, index) => {
      const faces = [face("near", 0.4, nearHeight, () => 0, index), face("far", 0.08, farHeight, () => 9, index)];
      faces.forEach((item, track) => trackOf.set(item, track));
      return faces;
    });
    return { frames, trackOf };
  }
  const speech = [{ start: 0, end: 10 }];
  const farOf = (frames: Face[][]) => frames[3].find((item) => item.name === "far")!;

  it("su movimiento de boca se ignora aunque parezca sostenido (el clip «negocio propio»: 40 px en un video de 1920)", () => {
    const { frames, trackOf } = farScene(0.04);
    // On its own the track would pass the old rule: it moves the mouth in all the speech.
    expect(unprovenBackgroundTracks(frames, trackOf, TIMES, speech).size).toBe(0);
    const result = withoutBackgroundActivity(frames, trackOf, TIMES, speech);
    expect(farOf(result.frames).activity).toBe(0);
    expect(farOf(frames).activity).toBe(9);
    expect(result.frames[3].find((item) => item.name === "near")).toBe(frames[3].find((item) => item.name === "near"));
  });

  it("también cuando la cara se ve en pocas muestras, que es lo normal con un seguimiento que se corta", () => {
    const { frames, trackOf } = farScene(0.04);
    const brief = frames.map((frame, index) => (index < 3 ? frame : frame.filter((item) => item.name !== "far")));
    const result = withoutBackgroundActivity(brief, trackOf, TIMES, speech);
    expect(result.frames[1].find((item) => item.name === "far")!.activity).toBe(0);
    expect(result.frames[5].some((item) => item.name === "far")).toBe(false);
  });

  it("una cara pequeña pero medible (más ancha que el límite) sigue valiendo si demuestra que habla", () => {
    const { frames, trackOf } = farScene(0.07);
    expect(farOf(withoutBackgroundActivity(frames, trackOf, TIMES, speech).frames).activity).toBe(9);
  });

  it("en un plano donde todos están lejos nadie se silencia: no hay cara grande con la que comparar", () => {
    const { frames, trackOf } = farScene(0.04, 0.045);
    const result = withoutBackgroundActivity(frames, trackOf, TIMES, speech);
    expect(farOf(result.frames).activity).toBe(9);
    expect(result.frames).toBe(frames);
  });

  it("las copias conservan el seguimiento de la cara original", () => {
    const { frames, trackOf } = farScene(0.04);
    const result = withoutBackgroundActivity(frames, trackOf, TIMES, speech);
    expect(trackOf.get(farOf(result.frames))).toBe(1);
  });
});
