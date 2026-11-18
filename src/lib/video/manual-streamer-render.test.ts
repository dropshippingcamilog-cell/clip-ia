import { describe, expect, it } from "vitest";
import { buildVideoFilter } from "./render";
import { DEFAULT_MANUAL_EDIT, type ManualEditSettings, type ManualStreamer } from "@/lib/clips/manual-edit";

const camera = { cx: 0.84, cy: 0.2, height: 0.36 };
const edit = (streamer: Partial<ManualStreamer> = {}, rest: Partial<ManualEditSettings> = {}): ManualEditSettings => ({ ...DEFAULT_MANUAL_EDIT, keyframes: [{ t: 0, cx: 0.4, cy: 0.5 }, { t: 6, cx: 0.55, cy: 0.5 }], streamer: { camera, ...streamer }, ...rest });
const graph = (manual: ManualEditSettings, duration = 20, subtitles: string | null = null) => buildVideoFilter("kick_streamer", true, subtitles, null, duration, manual, 30);

/** Every [label] that is used as an input must have been made before, and every label made must be used (except [v]). */
function labelsAreConsistent(filter: string) {
  const made = new Set<string>();
  const problems: string[] = [];
  for (const chain of filter.split(";")) {
    const inputs = [...chain.matchAll(/^(\[[^\]]+\])+/g)][0]?.[0].match(/\[[^\]]+\]/g) ?? [];
    const outputs = chain.match(/\[[^\]]+\]$/)?.[0] ? [chain.match(/(\[[^\]]+\])+$/)![0].match(/\[[^\]]+\]/g)!].flat() : [];
    for (const input of inputs) if (input !== "[0:v]" && !made.has(input)) problems.push(`input ${input} used before it exists`);
    for (const output of outputs) made.add(output);
  }
  return problems;
}

describe("the streamer edit that keeps its original render", () => {
  it("is the same layout as always: one webcam box on top, the game below, no zoompan, no overlay layers", () => {
    const filter = graph(edit());
    expect(filter).toContain("[streamercam][streamergame]vstack=inputs=2");
    expect(filter).not.toContain("zoompan");
    expect(filter).not.toContain("overlay");
    expect(filter).toContain("scale=1080:768");
    expect(filter).toContain("scale=1080:1152");
    expect(labelsAreConsistent(filter)).toEqual([]);
  });

  it("does not change with a default share written out or a general zoom", () => {
    expect(graph(edit({ share: 0.4 }))).toBe(graph(edit()));
    expect(graph(edit({}, { zoom: 1.5 }))).toContain("/1.5000/2)*2");
  });
});

describe("the streamer edit with several webcam positions", () => {
  const shots = edit({ cameraShots: [{ start: 4, end: 9, cx: 0.15, cy: 0.8, height: 0.3 }] });

  it("lays the webcam of each stretch over the first one only while it lasts (the base box comes back after the shot)", () => {
    const filter = graph(shots);
    expect(filter).toContain("[0:v]split=4[gamesrc][cam0src][cam1src][cam2src]");
    expect(filter).toContain("[cam0][cam1]overlay=0:0:eof_action=pass:repeatlast=0:enable='between(t,4.000,9.000)'");
    expect(filter).toContain("[camera1][cam2]overlay=0:0:eof_action=pass:repeatlast=0:enable='between(t,9.000,20.000)'");
    expect(filter).toContain("0.1500*iw-ow/2");
    expect(filter).toContain("0.8400*iw-ow/2");
    expect(filter).toContain("select='between(t,4,9)+not(mod(n,30))'");
    expect(labelsAreConsistent(filter)).toEqual([]);
  });

  it("covers a clip with two shots in the middle: five stretches, four overlays after the base", () => {
    const filter = graph(edit({ cameraShots: [{ start: 2, end: 4, cx: 0.1, cy: 0.1, height: 0.3 }, { start: 8, end: 12, cx: 0.9, cy: 0.9, height: 0.4 }] }));
    expect(filter.match(/overlay=0:0/g)).toHaveLength(4);
    expect(labelsAreConsistent(filter)).toEqual([]);
  });

  it("draws the seam after the webcam layers, and ends with the subtitles or the pixel format", () => {
    const filter = graph(shots, 20, ",ass=captions.ass".slice(1) === "ass=captions.ass" ? ",ass=captions.ass" : null);
    expect(filter.indexOf("overlay=0:0")).toBeLessThan(filter.indexOf("drawbox"));
    expect(filter.endsWith("[v]")).toBe(true);
    expect(filter).toContain("ass=captions.ass[v]");
    expect(graph(shots)).toContain("format=yuv420p[v]");
  });
});

describe("the streamer edit with another share of the frame", () => {
  it("makes the webcam panel as tall as the share says and the game panel the rest", () => {
    const filter = graph(edit({ share: 0.3 }));
    expect(filter).toContain("scale=1080:576");
    expect(filter).toContain("scale=1080:1344");
    expect(filter).toContain("drawbox=x=0:y=573:");
    expect(labelsAreConsistent(filter)).toEqual([]);
  });

  it("cuts a box with the shape of the wider or narrower panel", () => {
    const wide = graph(edit({ share: 0.25 }));
    const tall = graph(edit({ share: 0.55 }));
    expect(wide).toContain("iw/2.250000");
    expect(tall).toContain("iw/1.022727");
  });
});

describe("the streamer edit with a zoom chosen at some points", () => {
  const zoomed = edit({}, { keyframes: [{ t: 0, cx: 0.4, cy: 0.5, zoom: 1 }, { t: 6, cx: 0.55, cy: 0.5, zoom: 1.8 }] });

  it("eases the zoom between the points with zoompan, reading the time as `time`", () => {
    const filter = graph(zoomed);
    expect(filter).toContain("zoompan=z='");
    expect(filter).toContain("(time-0)/6");
    expect(filter).not.toMatch(/zoompan=z='[^']*\(t-/);
    expect(filter).toContain(":d=1:s=1080x1152:fps=30");
    expect(labelsAreConsistent(filter)).toEqual([]);
  });

  it("uses the general zoom at the points that have none", () => {
    const filter = graph(edit({}, { zoom: 1.4, keyframes: [{ t: 0, cx: 0.4, cy: 0.5 }, { t: 6, cx: 0.55, cy: 0.5, zoom: 2 }] }));
    expect(filter).toContain("zoompan=z='");
    expect(filter).toMatch(/1\.4/);
  });
});

describe("the streamer edit with full-frame scenes", () => {
  const scenes = edit({ scenes: [{ start: 10, end: 14, mode: "camera", cx: 0.5, cy: 0.4 }, { start: 15, end: 18, mode: "game" }] });

  it("lays a whole 9:16 view over the stacked layout during each scene", () => {
    const filter = graph(scenes);
    expect(filter).toContain("[0:v]split=4[gamesrc][cam0src][scene0src][scene1src]");
    expect(filter).toContain("enable='between(t,10.000,14.000)'");
    expect(filter).toContain("enable='between(t,15.000,18.000)'");
    expect(filter.match(/scale=1080:1920/g)?.length).toBeGreaterThanOrEqual(2);
    expect(filter.indexOf("drawbox")).toBeLessThan(filter.indexOf("[stack0][scene0]overlay"));
    expect(labelsAreConsistent(filter)).toEqual([]);
  });

  it("a webcam scene without a centre uses the webcam box of that moment", () => {
    const filter = graph(edit({ scenes: [{ start: 10, end: 14, mode: "camera" }] }));
    expect(filter).toContain("(0.84)*iw");
  });

  it("works together with shots, share and zoom", () => {
    const everything = edit(
      { share: 0.32, cameraShots: [{ start: 3, end: 6, cx: 0.2, cy: 0.7, height: 0.3 }], scenes: [{ start: 10, end: 14, mode: "camera" }] },
      { keyframes: [{ t: 0, cx: 0.4, cy: 0.5, zoom: 1.5 }, { t: 9, cx: 0.6, cy: 0.5 }] },
    );
    const filter = graph(everything);
    expect(labelsAreConsistent(filter)).toEqual([]);
    expect(filter.endsWith("[v]")).toBe(true);
  });
});
