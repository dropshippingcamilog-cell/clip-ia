import { describe, expect, it } from "vitest";
import { involvedFaces, type InvolvementFace } from "./involvement";
import { densestPeopleGroup, fitPlayersInCrop, type Player } from "./sports-play";
import { spansOutsideCrop } from "./scoreboard";

type Face = InvolvementFace & { name: string };

describe("quién aporta a la escena", () => {
  /** Frames with the speaker (track 1), a listener (track 2) and someone who only walks by (track 3, two samples). */
  const build = () => {
    const trackOf = new Map<Face, number>();
    const frames: Face[][] = Array.from({ length: 40 }, (_, index) => {
      const speaker: Face = { name: "speaker", activity: index % 4 === 0 ? 2 : 10 + (index % 5), score: 0.9 };
      const listener: Face = { name: "listener", activity: index % 7 === 0 ? 4 : 1, score: 0.9 };
      trackOf.set(speaker, 1);
      trackOf.set(listener, 2);
      const faces = [speaker, listener];
      if (index < 2) { const passer: Face = { name: "passer", activity: 12, score: 0.9 }; trackOf.set(passer, 3); faces.push(passer); }
      return faces;
    });
    return { frames, trackOf };
  };

  it("cuenta a quien habla y deja fuera a quien solo escucha o pasa", () => {
    const { frames, trackOf } = build();
    const involved = involvedFaces(frames, trackOf);
    expect(involved(frames[10][0])).toBe(true);
    expect(involved(frames[10][1])).toBe(false);
    expect(involved(frames[0][2])).toBe(false);
  });

  it("si los dos hablan, los dos cuentan", () => {
    const { frames, trackOf } = build();
    frames.forEach((frame, index) => { frame[1].activity = index % 2 === 0 ? 9 : 3; });
    expect(involvedFaces(frames, trackOf)(frames[10][1])).toBe(true);
  });

  it("si nadie mueve la boca, no deja a nadie fuera (como antes)", () => {
    const { frames, trackOf } = build();
    frames.forEach((frame) => frame.forEach((face) => { face.activity = 0; }));
    const involved = involvedFaces(frames, trackOf);
    expect(involved(frames[10][1])).toBe(true);
  });

  it("ignora caras con detección débil al medir", () => {
    const { frames, trackOf } = build();
    frames.forEach((frame) => { frame[1].score = 0.5; });
    // The listener is never measured: the track has no talk, so it does not count.
    expect(involvedFaces(frames, trackOf)(frames[10][1])).toBe(false);
  });
});

describe("fútbol: el balón, quien lo lleva y quienes celebran", () => {
  const player = (cx: number, cy: number, height: number, confidence = 0.8): Player => ({ cx, cy, width: height * 0.45, height, confidence });

  it("sin balón a la vista, el centro de la jugada es el grupo de jugadores (la celebración)", () => {
    const celebration = [player(0.4, 0.6, 0.16), player(0.44, 0.58, 0.17), player(0.47, 0.62, 0.15), player(0.9, 0.55, 0.12)];
    const group = densestPeopleGroup(celebration)!;
    expect(group.count).toBe(3);
    expect(group.cx).toBeGreaterThan(0.41);
    expect(group.cx).toBeLessThan(0.46);
  });

  it("un primer plano de un jugador también cuenta, y la gente de las gradas no", () => {
    expect(densestPeopleGroup([player(0.55, 0.5, 0.5)])).toMatchObject({ count: 1, tallest: 0.5 });
    const stands = [player(0.2, 0.08, 0.1), player(0.25, 0.1, 0.09), player(0.3, 0.09, 0.1), player(0.7, 0.6, 0.12)];
    expect(densestPeopleGroup(stands)).toMatchObject({ count: 1 });
    expect(densestPeopleGroup(stands)!.cx).toBeCloseTo(0.7, 5);
    expect(densestPeopleGroup([])).toBeNull();
    expect(densestPeopleGroup([player(0.5, 0.6, 0.02)])).toBeNull();
    expect(densestPeopleGroup([player(0.5, 0.6, 0.2, 0.2)])).toBeNull();
  });

  it("al encuadrar al balón y a quien lo lleva no cuenta a quien está en las gradas", () => {
    const carrier = player(0.5, 0.6, 0.14);
    const crowd = player(0.62, 0.12, 0.1);
    const alone = fitPlayersInCrop(0.5, [carrier], 0.55);
    const withCrowd = fitPlayersInCrop(0.5, [carrier, crowd], 0.55);
    expect(withCrowd.group).toBe(1);
    expect(withCrowd.cx).toBeCloseTo(alone.cx, 5);
  });
});

describe("el marcador de la transmisión en la vista ancha", () => {
  const crop = (x: number) => ({ keys: [{ t: 0, x }], cropWidth: 1064, sourceWidth: 1920 });
  const board = { x1: 0.03, y1: 0.03, x2: 0.2, y2: 0.1 };

  it("no se repite arriba mientras el recorte ya lo muestra", () => {
    expect(spansOutsideCrop([{ start: 0, end: 20 }], board, crop(0))).toEqual([]);
  });

  it("se muestra arriba solo en los momentos en que el recorte lo deja fuera", () => {
    const keys = [{ t: 0, x: 0 }, { t: 9.9, x: 0 }, { t: 10, x: 800 }, { t: 14.9, x: 800 }, { t: 15, x: 0 }, { t: 20, x: 0 }];
    const spans = spansOutsideCrop([{ start: 0, end: 20 }], board, { keys, cropWidth: 1064, sourceWidth: 1920 });
    expect(spans).toHaveLength(1);
    expect(spans[0].start).toBeGreaterThanOrEqual(9.5);
    expect(spans[0].start).toBeLessThanOrEqual(10.5);
    expect(spans[0].end).toBeGreaterThanOrEqual(14.5);
    expect(spans[0].end).toBeLessThanOrEqual(15.5);
  });
});
