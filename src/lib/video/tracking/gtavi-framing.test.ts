import { describe, expect, it } from "vitest";
import { toDetectorX, toDetectorY, type CutMarks } from "@/lib/video/reframe";
import type { ClipScan, ScanFace } from "./clip-scan";
import { applyGtaviCharacterAnchors, applyGtaviDialogueAnchors, applyGtaviVehicleAnchors, applyStreamerCharacterAnchors, compactGtaviCropPath, gtaviGameZoom, gtaviVisibleGameArea, hasGtaviDialogueContext, isolatedGtaviCuts, planGtaviCaptionY, planGtaviPlayerLock, type GtaviPersonSample } from "./gtavi-framing";

const width = 1920;
const height = 1080;
const fps = 8;
const dialogue = "Gana la carrera, pero el policía dice que no hay trato";

function face(cx: number, cy: number, size = 0.09): ScanFace {
  const faceWidth = size * (height / width) * 0.8;
  return {
    x1: toDetectorX(cx - faceWidth / 2, width, height),
    x2: toDetectorX(cx + faceWidth / 2, width, height),
    y1: toDetectorY(cy - size / 2, width, height),
    y2: toDetectorY(cy + size / 2, width, height),
    score: 0.92,
    activity: 0,
    appearance: [],
    lips: null,
  };
}

function scanWith(faceAt: (time: number) => ScanFace[] = () => []): ClipScan {
  const duration = 6;
  const times = Array.from({ length: duration * fps }, (_, index) => index / fps);
  return {
    sourceWidth: width,
    sourceHeight: height,
    duration,
    fps,
    times,
    sceneCuts: [],
    jumps: times.map(() => false),
    faces: times.map(faceAt),
    motion: times.map(() => ({ dx: 0, dy: 0, difference: 0, actions: [] })),
    tiles: { columns: 20, rows: 15, tile: 8, frames: 0, meanLuma: [], lumaStd: [], edges: [], change: [] },
    voice: null,
    wideShotFaces: true,
    withFaces: true,
    colors: { grass: 0, wood: 0, blueCourt: 0, samples: 0 },
  };
}

const noCuts = (scan: ClipScan): CutMarks => scan.times.map(() => null);
const base = { keys: [{ t: 0, x: 1000 }], expression: "1000" };

describe("GTAVI contextual framing", () => {
  it("only recognizes explicit character-interaction context", () => {
    expect(hasGtaviDialogueContext(dialogue)).toBe(true);
    expect(hasGtaviDialogueContext("Carrera callejera y persecución a máxima velocidad")).toBe(false);
  });

  it("centres a stable pair of in-game characters during dialogue", () => {
    const scan = scanWith((time) => time >= 1.5 && time <= 4.5 ? [face(0.38, 0.56), face(0.57, 0.54)] : []);
    const framed = applyGtaviDialogueAnchors({
      scan,
      cuts: noCuts(scan),
      base,
      cropWidth: 608,
      contextText: dialogue,
      minimumPeople: 2,
    });

    expect(framed.changed).toBe(true);
    expect(framed.spans).toHaveLength(1);
    expect(framed.faceSamples).toBeGreaterThan(10);
    expect(framed.path.expression).not.toBe(base.expression);
    expect(framed.path.keys.find((key) => key.t >= 2.5)?.x).toBeLessThan(1000);
  });

  it("leaves the current camera exactly intact for races and other non-dialogue actions", () => {
    const scan = scanWith((time) => time >= 1 && time <= 5 ? [face(0.2, 0.4), face(0.42, 0.42)] : []);
    const framed = applyGtaviDialogueAnchors({
      scan,
      cuts: noCuts(scan),
      base,
      cropWidth: 608,
      contextText: "Carrera, persecución y salto del puente",
      minimumPeople: 2,
    });

    expect(framed.changed).toBe(false);
    expect(framed.path).toBe(base);
    expect(framed.spans).toEqual([]);
  });

  it("anchors the lower game viewport on a detected vehicle instead of unrelated scene motion", () => {
    const scan = scanWith();
    const gameWidth = 1292;
    const visibleWidth = 906;
    const basePath = { keys: [{ t: 0, x: 600 }, { t: scan.duration, x: 600 }], expression: "600" };
    const vehicles = Array.from({ length: scan.duration }, (_, t) => ({
      t,
      people: [],
      vehicles: [{ cx: 0.5, cy: 0.62, width: 0.2, height: 0.18, confidence: 0.92 }],
    }));
    const framed = applyGtaviVehicleAnchors({
      scan,
      cuts: noCuts(scan),
      base: basePath,
      cropWidth: gameWidth,
      visibleCropWidth: visibleWidth,
      overlay: { x1: 0, y1: 0, x2: 0.27, y2: 0.3 },
      samples: vehicles,
    });
    const visibleOffset = Math.floor((gameWidth - visibleWidth) / 4) * 2;
    const mid = framed.path.keys.reduce((nearest, key) => Math.abs(key.t - 3) < Math.abs(nearest.t - 3) ? key : nearest);

    expect(framed.changed).toBe(true);
    expect(framed.spans).toHaveLength(1);
    expect(Math.abs(mid.x + visibleOffset + visibleWidth / 2 - width / 2)).toBeLessThan(width * 0.03);
  });

  it("does not treat the streamer webcam as a GTA character when a separated panel is unavailable", () => {
    const scan = scanWith((time) => time >= 1 && time <= 5 ? [face(0.88, 0.18)] : []);
    const framed = applyGtaviDialogueAnchors({
      scan,
      cuts: noCuts(scan),
      base,
      cropWidth: 608,
      contextText: dialogue,
      minimumPeople: 2,
    });

    expect(framed.changed).toBe(false);
    expect(framed.path).toBe(base);
  });

  it("ignores faces that are inside the detected webcam panel", () => {
    const scan = scanWith((time) => time >= 1 && time <= 5 ? [face(0.86, 0.18), face(0.9, 0.22)] : []);
    const framed = applyGtaviDialogueAnchors({
      scan,
      cuts: noCuts(scan),
      base,
      cropWidth: 1012,
      overlay: { x1: 0.78, y1: 0.04, x2: 0.99, y2: 0.34 },
      contextText: dialogue,
      minimumPeople: 1,
    });

    expect(framed.changed).toBe(false);
    expect(framed.path).toBe(base);
  });

  it("holds the gameplay action when the tracked player is briefly replaced by a background character", () => {
    const scan = scanWith();
    const player = { cx: 0.4, cy: 0.56, width: 0.07, height: 0.15, confidence: 0.72 };
    const background = { cx: 0.82, cy: 0.52, width: 0.15, height: 0.3, confidence: 0.98 };
    const framed = applyGtaviCharacterAnchors({
      scan,
      cuts: noCuts(scan),
      base: { keys: [{ t: 0, x: 1000 }, { t: 6, x: 1000 }], expression: "1000" },
      cropWidth: 608,
      visibleCropWidth: 450,
      samples: [
        { t: 1, people: [player] },
        { t: 2, people: [background] },
        { t: 3, people: [player] },
        { t: 4, people: [{ ...player, cx: 0.42 }] },
      ],
    });

    expect(framed.changed).toBe(true);
    expect(framed.spans).toHaveLength(1);
    expect(framed.path.keys.find((key) => key.t >= 3)?.x).toBeLessThan(850);
  });

  it("limits fast GTAVI camera pans while allowing a real scene cut to reset the camera", () => {
    const path = {
      keys: [{ t: 0, x: 100 }, { t: 1, x: 900 }, { t: 2, x: 900 }],
      expression: "100",
    };
    const limited = compactGtaviCropPath(path, 2, [null, null, null], 1, 100);
    const cut = compactGtaviCropPath(path, 2, [null, 1, null], 1, 100);

    expect(limited.keys.map((key) => key.x)).toEqual([100, 200, 300]);
    expect(cut.keys.find((key) => key.t === 1)?.x).toBe(900);
  });

  it("places GTAVI captions inside the lower game panel away from detected action and faces", () => {
    const scan = scanWith((time) => time >= 0.5 && time <= 5.5 ? [face(0.5, 0.5, 0.12)] : []);
    scan.motion = scan.motion.map((motion, index) => index % 4 === 0
      ? { ...motion, actions: [{ cx: 0.5, cy: 0.15, energy: 1800 }] }
      : motion);
    const y = planGtaviCaptionY(scan, {
      cameraShare: 0.33,
      game: { x: 0, y: 0, width: 1920, height: 1080 },
      gameKeys: [{ t: 0, x: 0 }],
    }, [{ start: 0, end: 6 }]);

    expect(y).toBeGreaterThan(634);
    expect(y).toBeLessThan(1920);
    expect(y).toBeGreaterThan(634 + 0.28 * 1286);
  });
});

describe("Kick gameplay character framing", () => {
  it("gently follows a persistent game character while retaining the existing action path", () => {
    const scan = scanWith();
    const character = { cx: 0.35, cy: 0.55, width: 0.08, height: 0.18, confidence: 0.82 };
    const framed = applyStreamerCharacterAnchors({
      scan,
      cuts: noCuts(scan),
      base: { keys: [{ t: 0, x: 600 }, { t: 6, x: 600 }], expression: "600" },
      cropWidth: 608,
      samples: [1, 2, 3, 4].map((t) => ({ t, people: [character] })),
      overlay: { x1: 0.78, y1: 0.04, x2: 0.99, y2: 0.34 },
    });

    expect(framed.changed).toBe(true);
    expect(framed.spans).toHaveLength(1);
    expect(framed.path.keys.find((key) => key.t >= 2)?.x).toBeLessThan(600);
    expect(framed.path.keys.every((key) => key.x >= 0 && key.x <= 1312)).toBe(true);
  });

  it("does not mistake the webcam for a game character", () => {
    const scan = scanWith();
    const webcam = { cx: 0.88, cy: 0.18, width: 0.08, height: 0.18, confidence: 0.95 };
    const basePath = { keys: [{ t: 0, x: 600 }, { t: 6, x: 600 }], expression: "600" };
    const framed = applyStreamerCharacterAnchors({
      scan,
      cuts: noCuts(scan),
      base: basePath,
      cropWidth: 608,
      samples: [1, 2, 3, 4].map((t) => ({ t, people: [webcam] })),
      overlay: { x1: 0.78, y1: 0.04, x2: 0.99, y2: 0.34 },
    });

    expect(framed.changed).toBe(false);
    expect(framed.path).toBe(basePath);
  });
});

describe("GTAVI real cuts", () => {
  const times = Array.from({ length: 40 }, (_, index) => index * 0.5);
  it("drops the dense cut marks of fast gameplay and keeps a lone real cut", () => {
    const cuts: CutMarks = times.map(() => null);
    // Racing: three marks within two seconds. Later a loading screen: one mark on its own.
    cuts[4] = 2; cuts[6] = 3; cuts[7] = 3.5; cuts[30] = 15;
    const kept = isolatedGtaviCuts(cuts, times);
    expect(kept[4]).toBeNull();
    expect(kept[6]).toBeNull();
    expect(kept[7]).toBeNull();
    expect(kept[30]).toBe(15);
  });
});

describe("GTAVI third-person player lock", () => {
  const car = (cx: number, confidence = 0.8) => ({ cx, cy: 0.66, width: 0.14, height: 0.12, confidence });
  const samples = (count: number, cx: (index: number) => number | null): GtaviPersonSample[] => Array.from({ length: count }, (_, index) => {
    const x = cx(index);
    return { t: index, people: [], vehicles: x === null ? [] : [car(x)] };
  });
  const base = { scan: { sourceWidth: width, duration: 20 }, cropWidth: 1344, visibleCropWidth: 906, overlay: { x1: 0, y1: 0, x2: 0.2, y2: 0.35 } };

  it("holds the game crop on a car that stays at the centre", () => {
    const lock = planGtaviPlayerLock({ ...base, samples: samples(20, (index) => 0.5 + (index % 3 - 1) * 0.01) });
    expect(lock).not.toBeNull();
    expect(lock!.path.keys.every((key) => key.x === lock!.path.keys[0].x)).toBe(true);
    // The visible 906 px view is centred on the car.
    const offset = Math.floor((1344 - 906) / 4) * 2;
    expect(lock!.path.keys[0].x + offset + 906 / 2).toBeCloseTo(0.5 * width, -1);
    expect(lock!.cy).toBeCloseTo(0.66, 2);
  });

  it("keeps the action camera when the player is not reliably seen or moves around", () => {
    expect(planGtaviPlayerLock({ ...base, samples: samples(20, (index) => index % 2 ? 0.5 : null) })).toBeNull();
    expect(planGtaviPlayerLock({ ...base, samples: samples(20, (index) => 0.4 + (index % 4) * 0.06) })).toBeNull();
  });

  it("accepts a looser third-person shot for «Juego más firme»", () => {
    const wobbly = samples(20, (index) => 0.5 + (index % 3 - 1) * 0.07);
    expect(planGtaviPlayerLock({ ...base, samples: wobbly })).toBeNull();
    expect(planGtaviPlayerLock({ ...base, samples: wobbly, loose: true })).not.toBeNull();
  });

  it("never locks on a car hidden under the webcam overlay", () => {
    const underWebcam = samples(20, () => 0.15);
    expect(planGtaviPlayerLock({ ...base, samples: underWebcam })).toBeNull();
  });
});

describe("GTAVI visible game area", () => {
  it("matches the plain fitted crop without zoom and narrows around the same centre with it", () => {
    const game = { width: 1920, height: 1080 };
    const plain = gtaviVisibleGameArea(game, 1286);
    expect(plain).toEqual({ x: 506, y: 0, width: 906, height: 1080 });
    const zoomed = gtaviVisibleGameArea(game, 1286, gtaviGameZoom(0.65));
    expect(zoomed.width).toBeLessThan(plain.width);
    expect(zoomed.x + zoomed.width / 2).toBeCloseTo(plain.x + plain.width / 2, -1);
    expect(zoomed.y).toBeGreaterThan(0);
    expect(zoomed.y + zoomed.height).toBeLessThanOrEqual(1080);
  });
});
