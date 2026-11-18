import { describe, expect, it } from "vitest";
import type { CutMarks, FaceBox } from "../framing/geometry";
import type { ClipScan, ScanFace } from "./clip-scan";
import { planFollowCrop } from "./follow";
import { inferSpeakerFollowCutMarks } from "./speaker-cut-detection";

const face = (center: number, height: number): FaceBox => ({
  x1: center - height * 0.25,
  y1: 0.3,
  x2: center + height * 0.25,
  y2: 0.3 + height,
  score: 0.95,
});

const wideView = () => [face(0.16, 0.13), face(0.84, 0.13)];

function marksFor(frames: FaceBox[][], cuts: CutMarks = []) {
  const times = frames.map((_, index) => index / 8);
  return inferSpeakerFollowCutMarks(frames, times, cuts, 8);
}

describe("cortes de cámara en Seguir al hablante", () => {
  it("detecta el corte de un plano con dos participantes a un primer plano estable", () => {
    const frames = [...Array.from({ length: 8 }, wideView), ...Array.from({ length: 8 }, () => [face(0.416, 0.22)])];
    const result = marksFor(frames);

    expect(result[8]).toBe(1);
    expect(result.filter((cut) => cut != null)).toHaveLength(1);
  });

  it("ignora un primer plano que aparece solo durante una muestra", () => {
    const frames = [
      ...Array.from({ length: 8 }, wideView),
      [face(0.416, 0.22)],
      ...Array.from({ length: 7 }, wideView),
    ];

    expect(marksFor(frames).every((cut) => cut == null)).toBe(true);
  });

  it("ignora una pérdida de una persona cuando la cara restante no aumenta de tamaño", () => {
    const frames = [
      ...Array.from({ length: 8 }, wideView),
      ...Array.from({ length: 8 }, () => [face(0.16, 0.13)]),
    ];

    expect(marksFor(frames).every((cut) => cut == null)).toBe(true);
  });

  it("conserva el corte que ya detectó el escaneo compartido", () => {
    const frames = [...Array.from({ length: 8 }, wideView), ...Array.from({ length: 8 }, () => [face(0.416, 0.22)])];
    const cuts = frames.map((_, index) => index === 8 ? 0.98 : null);

    expect(marksFor(frames, cuts)[8]).toBe(0.98);
    expect(marksFor(frames, cuts).filter((cut) => cut != null)).toHaveLength(1);
  });
});

function syntheticScan(): ClipScan {
  const fps = 8;
  const times = Array.from({ length: 32 }, (_, index) => index / fps);
  const scanFace = (center: number, height: number): ScanFace => ({
    ...face(center, height),
    activity: 0.5,
    appearance: Array(6).fill(0.2),
    lips: null,
  });
  const faces = times.map((_, index) => index < 12
    ? [scanFace(0.16, 0.13), scanFace(0.84, 0.13)]
    : [scanFace(0.416, 0.22)]);
  return {
    sourceWidth: 1920,
    sourceHeight: 1080,
    duration: 4,
    fps,
    times,
    sceneCuts: [],
    jumps: times.map(() => false),
    faces,
    motion: times.map(() => ({ dx: 0, dy: 0, difference: 0, actions: [] })),
    tiles: { columns: 20, rows: 15, tile: 8, frames: times.length, meanLuma: [], lumaStd: [], edges: [], change: [] },
    voice: null,
    wideShotFaces: false,
    withFaces: true,
    colors: {} as ClipScan["colors"],
  };
}

describe("aislamiento del detector de cortes", () => {
  it("solo añade el corte inferido al seguimiento normal del hablante", async () => {
    const scan = syntheticScan();
    const speechIntervals = [{ start: 0, end: scan.duration }];
    const normal = await planFollowCrop("unused.mp4", 0, scan.duration, { adaptiveSpeakerTurns: true, speechIntervals, scan });
    const scene = await planFollowCrop("unused.mp4", 0, scan.duration, { adaptiveSpeakerTurns: true, busyScene: true, speechIntervals, scan });
    const streamer = await planFollowCrop("unused.mp4", 0, scan.duration, { adaptiveSpeakerTurns: true, streamerMode: true, speechIntervals, scan });

    expect(normal?.cuts).toBe(1);
    const cutKey = normal?.keys.find((key) => Math.abs(key.t - 1.5) < 0.001);
    expect(cutKey).toBeDefined();
    expect((cutKey!.x + normal!.cropWidth / 2) / normal!.sourceWidth).toBeCloseTo(0.416, 1);
    expect(scene?.cuts).toBe(0);
    expect(streamer?.cuts).toBe(0);
  });
});
