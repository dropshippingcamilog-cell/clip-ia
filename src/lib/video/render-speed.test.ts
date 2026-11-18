import { describe, expect, it } from "vitest";
import { toDetectorX, toDetectorY } from "@/lib/video/reframe";
import type { ClipScan, ScanFace } from "@/lib/video/tracking/clip-scan";
import { momentsFromScan } from "@/lib/video/tracking/thumbnail-moments";
import { punchInZoomExpression } from "@/lib/video/zoom";
import { buildRenderArgs, buildVideoFilter, onlyDuring, PICTURE_CHECK_FILTER } from "./render";

const follow = { expression: "420", cropWidth: 606, height: 1080 };
const split = { shots: [{ start: 3, end: 6 }], windowWidth: 606, windowHeight: 1080, top: { x: "100", y: "0" }, bottom: { x: "900", y: "0" } };

describe("frames the output drops are dropped first", () => {
  it("lowers the frame rate right after reading the video, only when the source has more frames", () => {
    const sixty = buildVideoFilter("follow", true, null, follow, 20, null, 30, 60);
    expect(sixty.startsWith("[0:v]fps=30,crop=")).toBe(true);
    expect(buildVideoFilter("follow", true, null, follow, 20, null, 30, 30)).toBe(buildVideoFilter("follow", true, null, follow, 20, null, 30));
    expect(buildVideoFilter("follow", true, null, follow, 20, null, 30, 25)).toBe(buildVideoFilter("follow", true, null, follow, 20, null, 30));
    // 60 fps output from a 59.94 source: nothing to drop.
    expect(buildVideoFilter("motion", true, null, follow, 20, null, 60, 59.94)).toBe(buildVideoFilter("motion", true, null, follow, 20, null, 60));
  });

  it("does the same in the layered, split and streamer graphs", () => {
    const layered = buildVideoFilter("follow", true, null, { ...follow, split, wide: { expression: "400", cropWidth: 1060, shots: [{ start: 8, end: 14 }] } }, 20, null, 30, 60);
    expect(layered.startsWith("[0:v]fps=30,split=")).toBe(true);
    const splitOnly = buildVideoFilter("follow", true, null, { ...follow, split }, 20, null, 30, 60);
    expect(splitOnly.startsWith("[0:v]fps=30,split=")).toBe(true);
  });
});

describe("extra views are made only while they show", () => {
  it("keeps the frames of the spans plus one in thirty", () => {
    expect(onlyDuring([{ start: 8, end: 14 }, { start: 16.04, end: 18 }])).toBe("select='between(t,8,14)+between(t,16.04,18)+not(mod(n,30))'");
    expect(onlyDuring([{ start: 3, end: 6 }], false)).toBe("select='between(t,3,6)'");
  });

  it("limits the split, wide and whole-picture views of a talking clip", () => {
    const graph = buildVideoFilter("follow", true, null, { ...follow, split, wide: { expression: "400", cropWidth: 1060, shots: [{ start: 8, end: 14 }] }, fullShots: [{ start: 16, end: 18 }] }, 20);
    expect(graph).toContain("[splittopsrc]select='between(t,3,6)+not(mod(n,30))',crop=");
    expect(graph).toContain("[widebgsrc]select='between(t,8,14)+not(mod(n,30))',scale=");
    expect(graph).toContain("[fullfgsrc]select='between(t,16,18)+not(mod(n,30))',scale=");
    // The camera itself is always made, and each view is laid over it only in its spans.
    expect(graph).toContain("[camsrc]crop=");
    expect(graph).toContain("overlay=0:0:eof_action=pass:repeatlast=0:enable='between(t,8.000,14.000)'");
  });

  it("applies the planned automatic zoom smoothly to the camera view", () => {
    const span = { start: 2, end: 4 };
    const graph = buildVideoFilter("follow", true, null, { ...follow, punchIns: [span], zoomAnchorY: 0.4 }, 20);
    expect(graph).toContain(`zoompan=z='${punchInZoomExpression(span)}'`);
    expect(graph).toContain("y='ih*0.400-ih*0.400/zoom'");
  });

  it("limits the webcam and game panels when the streamer fills the screen in between", () => {
    const panels = { camera: { x: 1400, y: 0, width: 520, height: 292 }, game: { x: 300, y: 0, width: 600, height: 1080 } };
    const graph = buildVideoFilter("kick_streamer", true, null, { ...follow, streamer: { ...panels, gameX: null, stackSpans: [{ start: 0, end: 8 }] } }, 20);
    expect(graph).toContain("[camerasource]select='between(t,0,8)+not(mod(n,30))',crop=");
    expect(graph).toContain("[gamesource]select='between(t,0,8)+not(mod(n,30))',crop=");
    expect(graph).toContain("[fullsource]crop=");
  });
});

describe("black and frozen picture are looked for in the render", () => {
  const base = { input: "in", output: "out.mp4", start: 10, duration: 40, layout: "crop" as const, hasVideo: true, hasAudio: true, subtitlesFile: null };

  it("adds a small copy of the finished picture as a second output", () => {
    const args = buildRenderArgs({ ...base, pictureFile: "picture.txt" });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).toContain(`[vcheckmain];[vcheckmain]split=2[v][vpicture];[vpicture]${PICTURE_CHECK_FILTER},metadata=mode=print:file=picture.txt[vchecked]`);
    expect(args.slice(-5)).toEqual(["-map", "[vchecked]", "-f", "null", "-"]);
    expect(args.indexOf("out.mp4")).toBeLessThan(args.indexOf("[vchecked]"));
  });

  it("works with the flash-forward hook, whose audio is part of the same graph", () => {
    const args = buildRenderArgs({ ...base, pictureFile: "picture.txt", teaser: { start: 25, end: 28 } });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).toContain("concat=n=2:v=1:a=0[vcheckmain];[vcheckmain]split=2[v][vpicture]");
    expect(graph).toContain("[vchecked];[0:a:0]asplit=2");
    expect(graph.match(/\[v\]/g)).toHaveLength(1);
  });

  it("changes nothing when no picture file is asked for, or there is no video", () => {
    expect(buildRenderArgs(base)).not.toContain("[vchecked]");
    expect(buildRenderArgs({ ...base, hasVideo: false, pictureFile: "picture.txt" })).not.toContain("[vchecked]");
  });
});

describe("user render-quality presets", () => {
  const base = { input: "in", output: "out.mp4", start: 0, duration: 5, layout: "follow" as const, hasVideo: true, subtitlesFile: null };
  const crf = (preset?: number) => {
    const args = buildRenderArgs({ ...base, crf: preset });
    return args[args.indexOf("-crf") + 1];
  };

  it("keeps the compatible default, and changes only the requested CRF", () => {
    expect(crf()).toBe("18");
    expect(crf(20)).toBe("20");
    expect(crf(16)).toBe("16");
  });

  it("clamps invalid stored values to the supported safe range", () => {
    expect(crf(1)).toBe("14");
    expect(crf(90)).toBe("28");
    expect(crf(Number.NaN)).toBe("18");
  });
});

describe("covers from the saved scan", () => {
  const W = 1920;
  const H = 1080;
  const FPS = 8;
  const face = (cx: number, cy: number, height: number, sharp: number, eyes = 1): ScanFace => {
    const width = height * (H / W) * 0.8;
    return { x1: toDetectorX(cx - width / 2, W, H), x2: toDetectorX(cx + width / 2, W, H), y1: toDetectorY(cy - height / 2, W, H), y2: toDetectorY(cy + height / 2, W, H), score: 0.9, activity: 0, appearance: [], lips: null, sharp, eyes };
  };
  const scanOf = (duration: number, facesAt: (t: number) => ScanFace[]): ClipScan => {
    const times = Array.from({ length: duration * FPS }, (_, index) => index / FPS);
    return {
      sourceWidth: W, sourceHeight: H, duration, fps: FPS, times, sceneCuts: [], jumps: times.map(() => false),
      faces: times.map(facesAt), motion: times.map(() => ({ dx: 0, dy: 0, difference: 0, actions: [] })),
      tiles: { columns: 20, rows: 15, tile: 8, frames: 0, meanLuma: [], lumaStd: [], edges: [], change: [] }, voice: null, wideShotFaces: false, withFaces: true, colors: { grass: 0, wood: 0, blueCourt: 0, samples: 0 },
    };
  };

  it("picks the sharp moments with open eyes, in the middle of the clip and apart from each other", () => {
    // Sharp, open-eyed face at 20 s and at 40 s; blurry face elsewhere; one very sharp frame in the first second.
    const scan = scanOf(60, (t) => [face(0.5, 0.4, 0.3, t === 20 || t === 40 ? 30 : t === 0.5 ? 60 : 8, t === 20 || t === 40 ? 1.4 : 1)]);
    const moments = momentsFromScan(scan, 100)!;
    expect(moments.length).toBeGreaterThanOrEqual(2);
    expect(moments.slice(0, 2).map((moment) => moment.t).sort()).toEqual([120, 140]);
    expect(moments.some((moment) => moment.t === 100.5)).toBe(false);
    moments.forEach((moment, index) => moments.slice(index + 1).forEach((other) => expect(Math.abs(moment.t - other.t)).toBeGreaterThanOrEqual(3)));
    expect(moments[0].face?.cx).toBeCloseTo(0.5, 2);
    expect(moments[0].face?.height).toBeCloseTo(0.3, 2);
  });

  it("prefers a face inside the picture to one cut by the edge", () => {
    const scan = scanOf(30, (t) => [face(t < 15 ? 0.97 : 0.5, 0.4, 0.3, 30)]);
    const moments = momentsFromScan(scan, 0)!;
    expect(moments[0].t).toBeGreaterThanOrEqual(15);
  });

  it("gives up (so the covers look for moments as before) when the scan has no face measures", () => {
    const old = scanOf(30, () => [{ ...face(0.5, 0.4, 0.3, 30), sharp: undefined, eyes: undefined }]);
    expect(momentsFromScan(old, 0)).toBeNull();
    expect(momentsFromScan(scanOf(30, () => []), 0)).toBeNull();
  });
});
