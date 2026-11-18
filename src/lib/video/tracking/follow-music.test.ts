import { describe, expect, it } from "vitest";
import type { ClipScan, ScanFace } from "./clip-scan";
import { planFollowCrop } from "./follow";
import { voiceRhythm } from "@/lib/video/framing/av-sync";

function musicScan(): ClipScan {
  const fps = 8;
  const times = Array.from({ length: 96 }, (_, index) => index / fps);
  const voice = times.map((_, index) => index % 8 < 4 ? 0.12 : 0.04);
  const rhythm = voiceRhythm(voice).rhythm;
  const face = (singer: boolean): ScanFace => ({
    x1: singer ? 0.18 : 0.58,
    y1: 0.32,
    x2: singer ? 0.33 : 0.78,
    y2: 0.66,
    score: 0.95,
    activity: singer ? 5.5 : 8,
    appearance: singer ? [1, 0, 0, 0, 0, 0] : [0, 1, 0, 0, 0, 0],
    lips: 0,
  });
  const faces = times.map((_, index) => [
    { ...face(true), lips: rhythm[index] * 10 + 0.5 },
    { ...face(false), lips: Math.abs(Math.cos(index * 0.9)) * 5 },
  ]);
  return {
    sourceWidth: 1920,
    sourceHeight: 1080,
    duration: 12,
    fps,
    times,
    sceneCuts: [],
    jumps: times.map(() => false),
    faces,
    motion: times.map(() => ({ dx: 0, dy: 0, difference: 0, actions: [] })),
    tiles: { columns: 20, rows: 15, tile: 8, frames: times.length, meanLuma: [], lumaStd: [], edges: [], change: [] },
    voice,
    wideShotFaces: false,
    withFaces: true,
    colors: {} as ClipScan["colors"],
  };
}

describe("encuadre de Música", () => {
  it("sigue al rostro sincronizado con la voz sin abrir el plano para las personas cercanas", async () => {
    const scan = musicScan();
    const result = await planFollowCrop("unused.mp4", 0, scan.duration, {
      musicMode: true,
      smoothCamera: true,
      splitMode: "never",
      scan,
    });

    expect(result).not.toBeNull();
    expect(result?.layout).toBeNull();
    expect(result?.split).toBeNull();
    const centers = result!.keys.map((key) => (key.x + result!.cropWidth / 2) / result!.sourceWidth);
    expect(centers.every((center) => center > 0.16 && center < 0.42)).toBe(true);
  });
});
