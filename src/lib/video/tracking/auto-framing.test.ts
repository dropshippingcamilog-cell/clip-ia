import { describe, expect, it } from "vitest";
import { cropKeyPositionAt, toDetectorX, toDetectorY } from "@/lib/video/reframe";
import { linkFaceTracks, pearson, voiceRhythm } from "@/lib/video/framing/av-sync";
import { buildVideoFilter } from "@/lib/video/render";
import type { ClipScan, ScanFace, ScanMotion, TileStats } from "./clip-scan";
import { chooseAutoLayout, summarizeScan } from "./scan-decisions";
import { autoAlternatives, findTextFocus, learnedChoice, looksLikeSportFrames, mergeCropTimeline, planModeSpans, subtractSpans, voiceOnScreen, withSecondCamera } from "./auto-framing";

const W = 1920;
const H = 1080;
const FPS = 8;

const face = (cx: number, cy: number, height: number, lips: number | null = null): ScanFace => {
  const width = height * (H / W) * 0.8;
  return { x1: toDetectorX(cx - width / 2, W, H), x2: toDetectorX(cx + width / 2, W, H), y1: toDetectorY(cy - height / 2, W, H), y2: toDetectorY(cy + height / 2, W, H), score: 0.9, activity: 0, appearance: [], lips };
};
const emptyTiles: TileStats = { columns: 20, rows: 15, tile: 8, frames: 0, meanLuma: [], lumaStd: [], edges: [], change: [] };
const scanOf = (duration: number, facesAt: (t: number, index: number) => ScanFace[], motionAt: (t: number) => ScanMotion["actions"] = () => [], voice: number[] | null = null): ClipScan => {
  const times = Array.from({ length: duration * FPS }, (_, index) => index / FPS);
  return {
    sourceWidth: W, sourceHeight: H, duration, fps: FPS, times, sceneCuts: [], jumps: times.map(() => false),
    faces: times.map((t, index) => facesAt(t, index)), motion: times.map((t) => ({ dx: 0, dy: 0, difference: 0, actions: motionAt(t) })),
    tiles: emptyTiles, voice, wideShotFaces: false, withFaces: true, colors: { grass: 0, wood: 0, blueCourt: 0, samples: 0 },
  };
};
const noCuts = (scan: ClipScan) => scan.times.map(() => null);

/** Repeatable pseudo-random numbers in 0..1. */
const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

/** The previous whole-clip lip/voice comparison, kept here as a reference for the turn-taking regression case. */
function previousWholeClipAgreement(scan: ClipScan, cuts: Array<number | null>) {
  const rhythm = voiceRhythm(scan.voice ?? []).rhythm;
  const ids = linkFaceTracks(scan.faces, cuts);
  const tracks = new Map<number, Array<number | null>>();
  scan.faces.forEach((faces, frame) => faces.forEach((item, index) => {
    if (item.lips == null) return;
    const id = ids[frame][index];
    const values = tracks.get(id) ?? Array.from({ length: scan.faces.length }, () => null);
    values[frame] = item.lips;
    tracks.set(id, values);
  }));
  let best = -1;
  for (const values of tracks.values()) {
    if (values.filter((value) => value != null).length < scan.fps * 4) continue;
    for (const lag of [-1, 0, 1]) {
      const lips: number[] = [];
      const voice: number[] = [];
      values.forEach((value, index) => {
        const audio = index + lag;
        if (value == null || audio < 0 || audio >= rhythm.length) return;
        lips.push(value);
        voice.push(rhythm[audio]);
      });
      best = Math.max(best, pearson(lips, voice));
    }
  }
  return best;
}

describe("narrator off screen", () => {
  const duration = 30;
  const next = random(7);
  // Speech: syllables of varying loudness, a short silence every sixth sample.
  const envelope = Array.from({ length: duration * FPS }, (_, index) => (index % 6 === 5 ? 0.001 : 0.04 + next() * 0.06));
  const { rhythm } = voiceRhythm(envelope);

  it("keeps the face when its lips follow the voice", () => {
    const scan = scanOf(duration, (_, index) => [face(0.5, 0.4, 0.35, rhythm[index])], undefined, envelope);
    const result = voiceOnScreen(scan, noCuts(scan));
    expect(result.samples).toBeGreaterThan(100);
    expect(result.agreement).toBeGreaterThan(0.5);
    expect(result.offScreen).toBe(false);
  });

  it("notices a voice that no face on screen is speaking", () => {
    const lips = random(99);
    const scan = scanOf(duration, () => [face(0.5, 0.4, 0.35, lips() * 2)], undefined, envelope);
    expect(voiceOnScreen(scan, noCuts(scan)).offScreen).toBe(true);
  });

  it("then does not follow the faces", () => {
    const scan = scanOf(30, () => [face(0.5, 0.4, 0.3)]);
    expect(chooseAutoLayout(summarizeScan(scan, noCuts(scan)), { overlay: false, sport: false, narrator: true }).layout).toBe("blur");
    expect(chooseAutoLayout(summarizeScan(scan, noCuts(scan)), { overlay: false, sport: true, narrator: true }).layout).toBe("motion");
  });

  it("recognizes the active voice when five visible participants take turns", () => {
    const duration = 60;
    const next = random(712);
    const envelope = Array.from({ length: duration * FPS }, (_, index) => (index % 6 === 5 ? 0.001 : 0.04 + random(77 + index)() * 0.06));
    const rhythm = voiceRhythm(envelope).rhythm;
    const scan = scanOf(duration, (_, index) => {
      const active = Math.floor((index / FPS) / 3) % 5;
      return Array.from({ length: 5 }, (_, participant) => face(0.1 + participant * 0.2, 0.4, 0.28,
        participant === active ? rhythm[index] : next() * 2));
    }, undefined, envelope);
    const previousAgreement = previousWholeClipAgreement(scan, noCuts(scan));
    const improved = voiceOnScreen(scan, noCuts(scan));

    expect(improved.agreement).toBeGreaterThan(previousAgreement + 0.2);
    expect(improved.offScreen).toBe(false);
    expect(improved.samples).toBeGreaterThan(100);
  });
});

describe("still screen with text", () => {
  // 20x15 tiles of 8 px; a 16:9 source fills rows 2..12 of the 160x120 picture.
  const tilesWith = (isText: (column: number, row: number) => boolean, change = 0.5): TileStats => {
    const count = 20 * 15;
    const edges: number[] = [];
    for (let tile = 0; tile < count; tile += 1) edges.push(isText(tile % 20, Math.floor(tile / 20)) ? 22 : 1.5);
    return { columns: 20, rows: 15, tile: 8, frames: 40, meanLuma: Array(count).fill(120), lumaStd: Array(count).fill(2), edges, change: Array(count).fill(change) };
  };

  it("finds the text block in the middle of the screen", () => {
    const focus = findTextFocus(tilesWith((column, row) => column >= 6 && column <= 13 && row >= 4 && row <= 10), W, H);
    expect(focus).not.toBeNull();
    expect(focus!.x1).toBeGreaterThan(0.25);
    expect(focus!.x2).toBeLessThan(0.75);
  });

  it("ignores text that already fills the width, and moving pictures", () => {
    expect(findTextFocus(tilesWith((_, row) => row >= 4 && row <= 10), W, H)).toBeNull();
    expect(findTextFocus(tilesWith((column, row) => column >= 6 && column <= 13 && row >= 4 && row <= 10, 9), W, H)).toBeNull();
  });

  it("shows only that area in the whole-picture framing", () => {
    const graph = buildVideoFilter("blur", true, null, { expression: "0", cropWidth: 0, height: 0, focus: { x1: 0.3, y1: 0.2, x2: 0.7, y2: 0.8 } });
    expect(graph.startsWith("[0:v]crop=w='trunc(iw*0.4000/2)*2'")).toBe(true);
  });

  it("explains the choice", () => {
    const scan = scanOf(30, () => []);
    expect(chooseAutoLayout(summarizeScan(scan, noCuts(scan)), { overlay: false, sport: false, text: true }).reason).toContain("texto");
  });
});

describe("one clip with people and action", () => {
  const scan = scanOf(30, (t) => (t < 12 || t >= 22 ? [face(0.5, 0.4, 0.3)] : []), (t) => (t >= 12 && t < 22 ? [{ cx: 0.3, cy: 0.6, energy: 1500 }] : []));

  it("finds the talking parts and the action part", () => {
    const parts = planModeSpans(scan, noCuts(scan));
    expect(parts?.map((part) => part.state)).toEqual(["people", "action", "people"]);
    expect(parts![1].start).toBeCloseTo(12, 0);
    expect(parts![1].end).toBeCloseTo(22, 0);
  });

  it("keeps one framing when the clip is all talking", () => {
    const talking = scanOf(30, () => [face(0.5, 0.4, 0.3)], () => [{ cx: 0.5, cy: 0.5, energy: 1200 }]);
    expect(planModeSpans(talking, noCuts(talking))).toBeNull();
  });

  it("switches camera at the edges of the action part", () => {
    const base = [{ t: 0, x: 600 }, { t: 30, x: 600 }];
    const overlay = [{ t: 0, x: 100 }, { t: 30, x: 1200 }];
    const keys = mergeCropTimeline(base, overlay, [{ start: 12, end: 22 }], 30);
    expect(cropKeyPositionAt(keys, 6)).toBe(600);
    expect(cropKeyPositionAt(keys, 17)).toBeGreaterThan(400);
    expect(cropKeyPositionAt(keys, 17)).not.toBe(600);
    expect(cropKeyPositionAt(keys, 26)).toBe(600);
    keys.slice(1).forEach((key, index) => expect(key.t).toBeGreaterThan(keys[index].t));
  });

  it("keeps the split screen and the whole picture out of the other parts", () => {
    const tracking = { keys: [{ t: 0, x: 600 }], expression: "600", keyframes: 1, cropWidth: 606, height: 1080, split: null, wide: null, fullShots: [{ start: 10, end: 16 }] };
    const merged = withSecondCamera(tracking, { keys: [{ t: 0, x: 100 }], cropWidth: 606, height: 1080 }, [{ start: 12, end: 22 }], 30);
    expect(merged?.fullShots).toEqual([{ start: 10, end: 12 }]);
    expect(withSecondCamera(tracking, { keys: [{ t: 0, x: 100 }], cropWidth: 500, height: 1080 }, [{ start: 12, end: 22 }], 30)).toBeNull();
    expect(subtractSpans([{ start: 0, end: 30 }], [{ start: 0.2, end: 29.8 }])).toEqual([]);
  });
});

describe("other framings and what the owner prefers", () => {
  const summary = { faceShare: 0.6, bigFaceShare: 0.3, typicalFaces: 1, motionShare: 0.3, cutsPerMinute: 2, portrait: false };

  it("ranks the alternatives without the chosen one", () => {
    const alternatives = autoAlternatives(summary, { overlay: false, sport: false }, "follow");
    expect(alternatives.map((item) => item.layout)).toEqual(["motion", "blur"]);
  });

  it("switches only after a clear habit", () => {
    const choice = { layout: "follow" as const, reason: "x" };
    const alternatives = autoAlternatives(summary, { overlay: false, sport: false }, "follow");
    expect(learnedChoice(choice, alternatives, { "follow>motion": 1 })).toBeNull();
    expect(learnedChoice(choice, alternatives, { "follow>motion": 3, "motion>follow": 2 })).toBeNull();
    expect(learnedChoice(choice, alternatives, { "follow>motion": 3 })?.layout).toBe("motion");
  });
});

describe("sport from a few detector frames", () => {
  const player = (cx: number) => ({ cx, cy: 0.6, width: 0.03, height: 0.12, confidence: 0.7 });
  const field = { people: [0.1, 0.3, 0.5, 0.7, 0.9].map(player), balls: [] as Array<ReturnType<typeof player>> };

  it("needs players in most frames and a ball once", () => {
    expect(looksLikeSportFrames([field, field, { ...field, balls: [{ ...player(0.5), height: 0.02, confidence: 0.5 }] }, field])).toBe(true);
    expect(looksLikeSportFrames([field, field, field, field])).toBe(false);
    expect(looksLikeSportFrames([{ people: [player(0.5)], balls: [] }, field, { people: [], balls: [] }, { people: [], balls: [] }])).toBe(false);
  });
});

describe("encuadre automático de cuadro completo", () => {
  it("limita a 70 % el fallback de encuadre automático y no cambia el render sin esa opción", () => {
    const base = { expression: "0", cropWidth: 0, height: 0 };
    const automaticBlur = buildVideoFilter("blur", true, null, { ...base, autoFullFrameCoverage: 0.9 });
    const explicitBlur = buildVideoFilter("blur", true, null, base);

    expect(automaticBlur).toContain("crop=w='trunc(iw*0.700/2)*2':h=ih");
    expect(explicitBlur).not.toContain("trunc(iw*0.700/2)*2");
  });

  it("aplica el mismo límite al primer plano y al fondo de apoyo del modo Seguir", () => {
    const base = { expression: "0", cropWidth: 606, height: 1080, fullShots: [{ start: 2, end: 5 }] };
    const automatic = buildVideoFilter("follow", true, null, { ...base, autoFullFrameCoverage: 0.7 }, 8);
    const existing = buildVideoFilter("follow", true, null, base, 8);

    expect(automatic).toContain("[fullbgsrc]select=");
    expect(automatic).toContain("[fullfgsrc]select=");
    expect(automatic.match(/trunc\(iw\*0\.700\/2\)\*2/g)).toHaveLength(2);
    expect(existing).not.toContain("trunc(iw*0.700/2)*2");
  });
});
