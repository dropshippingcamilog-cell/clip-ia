import { describe, expect, it } from "vitest";
import { toDetectorX, toDetectorY } from "@/lib/video/reframe";
import type { ClipScan, ScanFace, ScanMotion, TileStats } from "./clip-scan";
import { chooseAutoLayout, findChatRegion, mergeScenePaths, planGamePath, planGtaviSceneTimeline, planStreamerTimeline, statesToSpans, summarizeScan, talksAboutChat } from "./scan-decisions";

const W = 1920;
const H = 1080;
const FPS = 8;

/** A face at source fractions (cx, cy) with a height share of the picture. */
const face = (cx: number, cy: number, height: number): ScanFace => {
  const width = height * (H / W) * 0.8;
  return { x1: toDetectorX(cx - width / 2, W, H), x2: toDetectorX(cx + width / 2, W, H), y1: toDetectorY(cy - height / 2, W, H), y2: toDetectorY(cy + height / 2, W, H), score: 0.9, activity: 0, appearance: [], lips: null };
};
const emptyTiles: TileStats = { columns: 20, rows: 15, tile: 8, frames: 0, meanLuma: [], lumaStd: [], edges: [], change: [] };
const scanOf = (duration: number, facesAt: (t: number) => ScanFace[], motionAt: (t: number) => ScanMotion["actions"] = () => []): ClipScan => {
  const times = Array.from({ length: duration * FPS }, (_, index) => index / FPS);
  return {
    sourceWidth: W, sourceHeight: H, duration, fps: FPS, times, sceneCuts: [], jumps: times.map(() => false),
    faces: times.map(facesAt), motion: times.map((t) => ({ dx: 0, dy: 0, difference: 0, actions: motionAt(t) })),
    tiles: emptyTiles, voice: null, wideShotFaces: false, withFaces: true, colors: { grass: 0, wood: 0, blueCourt: 0, samples: 0 },
  };
};
const noCuts = (scan: ClipScan) => scan.times.map(() => null);

describe("Automático picks the mode from the picture", () => {
  it("follows the speaker in an interview", () => {
    const scan = scanOf(30, () => [face(0.35, 0.4, 0.3), face(0.7, 0.4, 0.28)]);
    const choice = chooseAutoLayout(summarizeScan(scan, noCuts(scan)), { overlay: false, sport: false });
    expect(choice.layout).toBe("follow");
  });

  it("uses the streamer layout for gameplay with a webcam overlay", () => {
    const scan = scanOf(30, () => [face(0.88, 0.15, 0.1)], () => [{ cx: 0.5, cy: 0.5, energy: 1500 }]);
    expect(chooseAutoLayout(summarizeScan(scan, noCuts(scan)), { overlay: true, sport: false })).toMatchObject({ layout: "kick_streamer", streamerLayout: true });
  });

  it("follows the action in a sport without faces", () => {
    const scan = scanOf(30, () => [], () => [{ cx: 0.4, cy: 0.6, energy: 1200 }]);
    expect(chooseAutoLayout(summarizeScan(scan, noCuts(scan)), { overlay: false, sport: true }).layout).toBe("motion");
  });

  it("shows the whole picture when there is nobody and nothing moving", () => {
    const scan = scanOf(30, () => []);
    expect(chooseAutoLayout(summarizeScan(scan, noCuts(scan)), { overlay: false, sport: false }).layout).toBe("blur");
  });
});

describe("streamer layout over time", () => {
  const overlay = { x1: 0.78, y1: 0.02, x2: 0.98, y2: 0.3 };

  it("switches to the full camera while the streamer fills the screen, and back", () => {
    const scan = scanOf(30, (t) => (t >= 10 && t < 20 ? [face(0.5, 0.4, 0.45)] : [face(0.88, 0.15, 0.1)]));
    const timeline = planStreamerTimeline(scan, noCuts(scan), overlay);
    expect(timeline.map((span) => span.state)).toEqual(["stack", "cam", "stack"]);
    expect(timeline[1].start).toBeCloseTo(10, 0);
    expect(timeline[1].end).toBeCloseTo(20, 0);
  });

  it("ignores a moment too short to change the layout", () => {
    const scan = scanOf(30, (t) => (t >= 10 && t < 11.5 ? [face(0.5, 0.4, 0.45)] : []));
    expect(planStreamerTimeline(scan, noCuts(scan), overlay).map((span) => span.state)).toEqual(["stack"]);
  });

  it("merges short spans into their neighbours", () => {
    const states = ["a", "a", "b", "a", "a"] as const;
    expect(statesToSpans([...states], [0, 1, 2, 3, 4], [null, null, null, null, null], 5, 3)).toEqual([{ state: "a", start: 0, end: 5 }]);
  });

  it("moves the game panel towards the action, away from the webcam", () => {
    const panels = { camera: { x: 1500, y: 20, width: 380, height: 300 }, game: { x: 454, y: 0, width: 1012, height: 1080 } };
    // The action is in the left part of the game for the whole clip; webcam movement must not attract the panel.
    const scan = scanOf(20, () => [], () => [{ cx: 0.2, cy: 0.6, energy: 2000 }, { cx: 0.88, cy: 0.15, energy: 5000 }]);
    const path = planGamePath(scan, noCuts(scan), panels, overlay, null);
    const last = path.keys[path.keys.length - 1].x;
    expect(last).toBeLessThan(454);
    expect(last + 1012).toBeLessThanOrEqual(overlay.x1 * W + 1);
  });

  it("holds the safest central gameplay crop when no clear action is present", () => {
    const panels = { camera: { x: 1500, y: 20, width: 380, height: 300 }, game: { x: 454, y: 0, width: 1012, height: 1080 } };
    const scan = scanOf(12, () => []);
    const path = planGamePath(scan, noCuts(scan), panels, overlay, null);

    expect(path.keys.every((key) => key.x === 454)).toBe(true);
  });

  it("centres the visible GTAVI viewport while keeping the separate webcam overlay outside it", () => {
    const game = { x: 628, y: 0, width: 1292, height: 1080 };
    const visibleWidth = 906;
    const overlay = { x1: 0, y1: 0, x2: 0.27, y2: 0.3 };
    const scan = scanOf(12, () => []);
    const path = planGamePath(scan, noCuts(scan), { camera: { x: 0, y: 0, width: 600, height: 360 }, game }, overlay, null, false, visibleWidth);
    const visibleOffset = Math.floor((game.width - visibleWidth) / 4) * 2;

    expect(path.keys.every((key) => Math.abs(key.x + visibleOffset + visibleWidth / 2 - W / 2) <= 20)).toBe(true);
    expect(path.keys.every((key) => key.x + visibleOffset >= overlay.x2 * W - 2)).toBe(true);
  });

  it("maps letterboxed motion coordinates before excluding the webcam", () => {
    const panels = { camera: { x: 1500, y: 20, width: 380, height: 300 }, game: { x: 454, y: 0, width: 1012, height: 1080 } };
    const scan = scanOf(10, () => [], () => [{ cx: 0.9, cy: 0, energy: 12_000 }]);
    const topRightOverlay = { x1: 0.78, y1: 0.15, x2: 0.98, y2: 0.25 };
    const path = planGamePath(scan, noCuts(scan), panels, topRightOverlay, null);

    expect(path.keys.every((key) => key.x === 454)).toBe(true);
  });

  it("returns calmly to the central game composition after a brief action", () => {
    const panels = { camera: { x: 1500, y: 20, width: 380, height: 300 }, game: { x: 454, y: 0, width: 1012, height: 1080 } };
    const scan = scanOf(12, () => [], (t) => t < 2 ? [{ cx: 0.2, cy: 0.6, energy: 2200 }] : []);
    const path = planGamePath(scan, noCuts(scan), panels, overlay, null);
    const at = (time: number) => path.keys.reduce((nearest, key) => Math.abs(key.t - time) < Math.abs(nearest.t - time) ? key : nearest).x;

    expect(at(1)).toBeLessThan(454);
    expect(at(11)).toBeGreaterThan(at(1));
    expect(Math.abs(at(11) - 454)).toBeLessThan(30);
  });

  it("holds over the chat when the clip is about the chat", () => {
    const panels = { camera: { x: 20, y: 20, width: 380, height: 300 }, game: { x: 454, y: 0, width: 1012, height: 1080 } };
    const chat = { x1: 0.8, y1: 0.1, x2: 1, y2: 0.95 };
    const scan = scanOf(10, () => []);
    const path = planGamePath(scan, noCuts(scan), panels, { x1: 0.01, y1: 0.02, x2: 0.21, y2: 0.3 }, chat, true);
    expect(path.keys).toEqual([{ t: 0, x: W - 1012 }]);
    expect(talksAboutChat("el chat dice que sí, gracias por la donación")).toBe(true);
    expect(talksAboutChat("vamos a jugar otra partida")).toBe(false);
  });
});

describe("chat overlay", () => {
  it("finds a text box at the right edge and nothing in a plain game", () => {
    const columns = 20;
    const rows = 15;
    const tiles: TileStats = { columns, rows, tile: 8, frames: 100, meanLuma: [], lumaStd: [], edges: [], change: [] };
    for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) {
      const chat = column >= 17;
      tiles.meanLuma.push(chat ? 30 : 110);
      tiles.lumaStd.push(chat ? 2 : 25);
      tiles.edges.push(chat ? 40 : 15);
      tiles.change.push(chat ? 4 : 12);
    }
    const found = findChatRegion(tiles, W, H);
    expect(found?.x1).toBeGreaterThan(0.8);
    const plain: TileStats = { ...tiles, lumaStd: tiles.lumaStd.map(() => 25), edges: tiles.edges.map(() => 15) };
    expect(findChatRegion(plain, W, H)).toBeNull();
  });
});

describe("escenas del streamer de GTA VI", () => {
  const overlay = { x1: 0, y1: 0, x2: 0.27, y2: 0.32 };
  const cam = face(0.15, 0.19, 0.14);

  it("separa cámara en la esquina, cámara completa y juego sin cámara", () => {
    // 0-10 s webcam + juego, 10-20 s cámara a pantalla completa, 20-30 s solo juego, 30-40 s webcam + juego otra vez.
    const scan = scanOf(40, (t) => (t < 10 || t >= 30 ? [cam] : t < 20 ? [face(0.55, 0.5, 0.5)] : []));
    const spans = planGtaviSceneTimeline(scan, noCuts(scan), overlay)!;
    expect(spans.map((span) => span.state)).toEqual(["stack", "cam", "game", "stack"]);
    expect(spans[2].start).toBeGreaterThan(18);
    expect(spans[2].end).toBeLessThan(32);
  });

  it("no convierte el clip en solo juego si la cámara casi no aparece", () => {
    const scan = scanOf(40, (t) => (t < 3 ? [cam] : []));
    expect(planGtaviSceneTimeline(scan, noCuts(scan), overlay)).toBeNull();
  });

  it("no toma por cámara una cara poco segura dentro del recuadro", () => {
    const weak = { ...face(0.15, 0.19, 0.14), score: 0.6 };
    const scan = scanOf(30, (t) => (t < 10 ? [cam] : [weak]));
    expect(planGtaviSceneTimeline(scan, noCuts(scan), overlay)!.map((span) => span.state)).toEqual(["stack", "game"]);
  });

  it("une el recorte de cara y el de acción en los tramos de solo juego", () => {
    const keys = mergeScenePaths([{ t: 0, x: 600, linear: true }, { t: 30, x: 600, linear: true }], [{ t: 0, x: 100, linear: true }, { t: 30, x: 100, linear: true }], [{ start: 10, end: 20 }], 30);
    const at = (t: number) => keys.filter((key) => key.t <= t).pop()!.x;
    expect(at(5)).toBe(600);
    expect(at(15)).toBe(100);
    expect(at(25)).toBe(600);
  });
});
