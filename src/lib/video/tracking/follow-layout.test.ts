import { describe, expect, it } from "vitest";
import type { ClipScan, ScanFace } from "./clip-scan";
import { planFollowCrop } from "./follow";

function conversationScan(): ClipScan {
  const fps = 8;
  const times = Array.from({ length: 96 }, (_, index) => index / fps);
  const face = (side: "left" | "right", active: boolean): ScanFace => ({
    x1: side === "left" ? 0.1 : 0.82,
    y1: 0.23,
    x2: side === "left" ? 0.18 : 0.9,
    y2: 0.58,
    score: 0.98,
    activity: active ? 7 : 0,
    appearance: side === "left" ? [1, 0, 0, 0] : [0, 1, 0, 0],
    lips: active ? 7 : 0,
  });

  return {
    sourceWidth: 1920,
    sourceHeight: 1080,
    duration: 12,
    fps,
    times,
    sceneCuts: [],
    jumps: times.map(() => false),
    faces: times.map(() => [face("left", true), face("right", true)]),
    motion: times.map(() => ({ dx: 0, dy: 0, difference: 0, actions: [] })),
    tiles: { columns: 20, rows: 15, tile: 8, frames: times.length, meanLuma: [], lumaStd: [], edges: [], change: [] },
    voice: null,
    wideShotFaces: false,
    withFaces: true,
    colors: {} as ClipScan["colors"],
  };
}

describe("encuadre automático de Seguir al hablante", () => {
  it("does not force group layout when diarized speaker sync is ambiguous", async () => {
    const scan = conversationScan();
    const result = await planFollowCrop("unused.mp4", 0, scan.duration, {
      adaptiveSpeakerTurns: true,
      speakers: [
        { start: 0, end: 5.5, speaker: "speaker_1" },
        { start: 5.5, end: 12, speaker: "speaker_2" },
      ],
      speechIntervals: [{ start: 0, end: 12 }],
      scan,
    });
    expect(result?.layout).toBeNull();
  });

  it("never creates an automatic split when Follow is set to never", async () => {
    const scan = conversationScan();
    const result = await planFollowCrop("unused.mp4", 0, scan.duration, {
      splitMode: "never",
      adaptiveSpeakerTurns: true,
      speakers: [
        { start: 0, end: 5.5, speaker: "speaker_1" },
        { start: 5.5, end: 12, speaker: "speaker_2" },
      ],
      speechIntervals: [{ start: 0, end: 12 }],
      scan,
    });

    expect(result?.layout).toBeNull();
    expect(result?.split).toBeNull();
  });
});
