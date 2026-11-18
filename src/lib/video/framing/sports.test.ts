import { describe, expect, it } from "vitest";
import { decodeSportsDetections, suppressOverlaps } from "@/lib/video/tracking/sports-detector";
import { fitPlayersInCrop, measureSceneColors, venueFromColors } from "./sports-play";
import { createScoreboardTiles, findScoreboard, replaySpans, scoreboardPresence, scoreboardSignature, scoreChanges, typicalSignature } from "./scoreboard";
import { celebrationEnd } from "@/lib/clips/celebration";
import { withScreenLabels } from "@/lib/clips/screen-labels";
import { buildVideoFilter } from "@/lib/video/render";

describe("sports detector output", () => {
  it("reads balls, people and game vehicles from the YOLOX grid and drops duplicates", () => {
    const rows = 8400;
    const columns = 85;
    const values = new Float32Array(rows * columns);
    const put = (row: number, box: [number, number, number, number], objectness: number, cls: number, score: number) => {
      values.set(box, row * columns);
      values[row * columns + 4] = objectness;
      values[row * columns + 5 + cls] = score;
    };
    // Stride 8 grid cell (10, 20): a ball at (84, 164) px; a person on the stride 32 grid; a duplicate person.
    put(20 * 80 + 10, [0.5, 0.5, Math.log(1.5), Math.log(1.5)], 0.9, 32, 0.6);
    const person = 6400 + 1600 + 4 * 20 + 6;
    put(person, [0.5, 0.5, Math.log(2), Math.log(4)], 0.95, 0, 0.9);
    put(person + 1, [-0.45, 0.5, Math.log(2), Math.log(4)], 0.9, 0, 0.85);
    const airplane = 20 * 80 + 20;
    put(airplane, [0.5, 0.5, Math.log(16), Math.log(12)], 0.9, 4, 0.8);
    const found = decodeSportsDetections(values, rows, columns, { width: 640, height: 360 });
    expect(found.balls).toHaveLength(1);
    expect(found.balls[0].cx).toBeCloseTo(84 / 640, 3);
    expect(found.balls[0].cy).toBeCloseTo(164 / 360, 3);
    expect(found.people).toHaveLength(1);
    expect(found.people[0].cx).toBeCloseTo((6.5 * 32) / 640, 3);
    expect(found.vehicles).toHaveLength(1);
    expect(found.vehicles![0].cx).toBeCloseTo((20.5 * 8) / 640, 3);
  });

  it("keeps the strongest of two overlapping boxes", () => {
    const boxes = [{ cx: 0.5, cy: 0.5, width: 0.1, height: 0.2, confidence: 0.6 }, { cx: 0.51, cy: 0.5, width: 0.1, height: 0.2, confidence: 0.9 }, { cx: 0.8, cy: 0.5, width: 0.1, height: 0.2, confidence: 0.5 }];
    expect(suppressOverlaps(boxes).map((box) => box.confidence)).toEqual([0.9, 0.5]);
  });
});

describe("players of the play stay whole", () => {
  const crop = 0.316;
  it("shifts the shot so a player at the edge is not cut", () => {
    const fit = fitPlayersInCrop(0.5, [{ cx: 0.62, cy: 0.5, width: 0.06, height: 0.3, confidence: 0.9 }], crop);
    // The shot moves right until the player (0.59-0.65) fits with a margin.
    expect(fit.cx + crop / 2).toBeGreaterThanOrEqual(0.65);
    expect(fit.fits).toBe(true);
  });

  it("says when the players of the play cannot all fit", () => {
    const players = [0.3, 0.5, 0.7].map((cx) => ({ cx, cy: 0.5, width: 0.06, height: 0.3, confidence: 0.9 }));
    const fit = fitPlayersInCrop(0.5, players, crop);
    expect(fit.fits).toBe(false);
  });

  it("ignores the crowd and far players", () => {
    const fit = fitPlayersInCrop(0.4, [{ cx: 0.45, cy: 0.1, width: 0.01, height: 0.02, confidence: 0.6 }], crop);
    expect(fit.cx).toBeCloseTo(0.4, 5);
  });
});

describe("sport from the picture", () => {
  const frame = (r: number, g: number, b: number) => Uint8Array.from({ length: 300 * 3 }, (_, index) => [r, g, b][index % 3]);
  it("tells a grass field and an indoor court", () => {
    expect(venueFromColors(measureSceneColors([frame(40, 140, 50), frame(45, 150, 60)]))).toBe("field");
    expect(venueFromColors(measureSceneColors([frame(190, 130, 70), frame(200, 140, 80)]))).toBe("court");
    expect(venueFromColors(measureSceneColors([frame(120, 120, 120), frame(90, 90, 95)]))).toBeNull();
  });
});

describe("scoreboard", () => {
  const W = 160;
  const H = 90;
  const rect = { x: 8, y: 6, w: 48, h: 10 };
  // A moving game with a fixed scoreboard box; `score` changes two of its digits, `clock` changes every frame.
  const makeFrame = (index: number, score: number, showBoard = true) => {
    const gray = new Uint8Array(W * H);
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) gray[y * W + x] = (x * 7 + y * 3 + index * 37) % 255;
    if (showBoard) {
      for (let y = rect.y; y < rect.y + rect.h; y += 1) for (let x = rect.x; x < rect.x + rect.w; x += 1) {
        const inScore = x >= rect.x + 10 && x < rect.x + 20;
        const inClock = x >= rect.x + 34 && x < rect.x + 44;
        const pattern = ((x + y) % 2) * 200 + 20;
        gray[y * W + x] = inScore ? (score % 2 ? 230 : 30) + ((x + y) % 2) * 10 : inClock ? ((x + index) % 3) * 90 : pattern;
      }
    }
    return gray;
  };

  it("finds the box, knows when it shows, and catches the goal but not the clock", () => {
    const tiles = createScoreboardTiles(W, H, 4);
    const frames = Array.from({ length: 40 }, (_, index) => makeFrame(index, index < 20 ? 0 : 1, !(index >= 26 && index < 32)));
    frames.forEach((frame) => tiles.add(frame));
    const found = findScoreboard(tiles);
    expect(found).not.toBeNull();
    expect(found!.x1).toBeLessThanOrEqual(rect.x / W + 0.03);
    const signatures = frames.map((frame) => scoreboardSignature(frame, W, H, found!));
    const present = scoreboardPresence(signatures, typicalSignature(signatures)!);
    const times = frames.map((_, index) => index * 2);
    expect(present.slice(26, 32).every((value) => !value)).toBe(true);
    expect(replaySpans(present, times)).toEqual([{ start: 52, end: 64 }]);
    expect(scoreChanges(signatures, present, times)).toEqual([40]);
  });
});

describe("celebration and replay label", () => {
  it("runs a goal clip on through the celebration, but not into the replay", () => {
    const clip = { startSeconds: 100, endSeconds: 130 };
    expect(celebrationEnd(clip, { scoreChanges: [128], peaks: [{ startSeconds: 126, endSeconds: 134, peakSeconds: 129 }], replays: [] }, { maxDuration: 60, videoEnd: 1000 })).toBe(135.5);
    expect(celebrationEnd(clip, { scoreChanges: [128], peaks: [], replays: [{ start: 132, end: 140 }] }, { maxDuration: 60, videoEnd: 1000 })).toBe(132);
    expect(celebrationEnd(clip, { scoreChanges: [50], peaks: [], replays: [] }, { maxDuration: 60, videoEnd: 1000 })).toBe(130);
  });

  it("adds a REPETICIÓN label to the captions or makes a file with only the label", () => {
    const captions = "[Script Info]\n\n[V4+ Styles]\nFormat: Name\nStyle: Default,Arial\n\n[Events]\nFormat: Layer\nDialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,HOLA\n";
    const labelled = withScreenLabels(captions, [{ start: 12, end: 18.5, text: "REPETICIÓN" }], 1080, 1920)!;
    expect(labelled).toContain("Style: Default,Arial\nStyle: Label,");
    expect(labelled).toContain("Dialogue: 2,0:00:12.00,0:00:18.50,Label,,0,0,0,,REPETICIÓN");
    expect(withScreenLabels(null, [{ start: 1, end: 4, text: "REPETICIÓN" }], 1080, 1920)).toContain("[Events]");
    expect(withScreenLabels(captions, [], 1080, 1920)).toBe(captions);
  });

  it("lays the scoreboard over the clip only while it shows", () => {
    const graph = buildVideoFilter("motion", true, "captions.ass", { expression: "500", cropWidth: 608, height: 1080, scoreboard: { x: 40, y: 30, width: 300, height: 60, spans: [{ start: 0, end: 12 }] } });
    expect(graph).toContain("[0:v]crop=w=300:h=60:x=40:y=30");
    expect(graph).toContain("overlay=(W-w)/2:70:enable='between(t,0.000,12.000)'");
    expect(graph.endsWith(",ass=captions.ass[v]")).toBe(true);
    expect(graph.match(/ass=captions\.ass/g)).toHaveLength(1);
  });
});
