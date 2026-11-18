import { describe, expect, it } from "vitest";
import { buildVideoFilter, type TrackedCropFilter } from "./render";

const panel = (x: number, y: number, width = 480, height = 342) => ({ x, y, width, height });
const game = (x: number) => ({ x, y: 0, width: 1012, height: 1080 });
const shot = (start: number, end: number, cameraAt: [number, number], gameAt: number, gameX: string | null = null) => ({ start, end, camera: panel(...cameraAt), game: game(gameAt), gameX });
const tracking = (streamer: NonNullable<TrackedCropFilter["streamer"]>): TrackedCropFilter => ({ expression: "400", cropWidth: 608, height: 1080, streamer });
const graph = (streamer: NonNullable<TrackedCropFilter["streamer"]>, subtitles: string | null = null) => buildVideoFilter("kick_streamer", true, subtitles, tracking(streamer), 20, null, 30);

const base = { camera: panel(1400, 40), game: game(300) };

describe("streamer layout with the webcam in several places", () => {
  const shots = [shot(0, 8.5, [1400, 40], 300), shot(8.5, 20, [40, 700], 600, "600+10*t")];

  it("keeps the original graph when there are no shots", () => {
    const single = graph(base);
    expect(single).toContain("[0:v]split=2[camerasource][gamesource]");
    expect(single).not.toContain("camerasource0");
  });

  it("makes a stacked layer for each place and covers the first one only while the second lasts", () => {
    const filter = graph({ ...base, shots });
    expect(filter).toContain("[0:v]split=4[camerasource0][gamesource0][camerasource1][gamesource1]");
    expect(filter).toContain("crop=w=480:h=342:x=1400:y=40");
    expect(filter).toContain("crop=w=480:h=342:x=40:y=700");
    expect(filter).toContain("x='min(max(600+10*t,0),max(0,iw-ow))'");
    expect(filter).toContain("[stack0][stack1]overlay=0:0:eof_action=pass:repeatlast=0:enable='between(t,8.500,20.000)'");
    expect(filter.endsWith("[v]")).toBe(true);
    expect(filter).toContain("fps=30,format=yuv420p[v]");
  });

  it("puts the subtitles at the end", () => {
    expect(graph({ ...base, shots }, "captions.ass")).toContain("format=yuv420p,ass=captions.ass[v]");
  });

  it("with stretches of full-screen camera, the speaker shot is the base and each place shows only where it overlaps the stacked spans", () => {
    const filter = graph({ ...base, shots, stackSpans: [{ start: 0, end: 5 }, { start: 10, end: 20 }] });
    expect(filter).toContain("[0:v]split=5[fullsource][camerasource0][gamesource0][camerasource1][gamesource1]");
    expect(filter).toContain("[full][stack0]overlay=0:0:eof_action=pass:repeatlast=0:enable='between(t,0.000,5.000)'");
    expect(filter).toContain("[composed0][stack1]overlay=0:0:eof_action=pass:repeatlast=0:enable='between(t,10.000,20.000)'");
    expect(filter).toContain("select='between(t,0,5)+not(mod(n,30))'");
  });

  it("makes no layer for a place whose stretch is all full-screen camera", () => {
    const filter = graph({ ...base, shots, stackSpans: [{ start: 0, end: 5 }] });
    expect(filter).toContain("[0:v]split=3[fullsource][camerasource0][gamesource0]");
    expect(filter).not.toContain("camerasource1");
  });

  it("draws the seam of the stacked layout in every layer", () => {
    const filter = graph({ ...base, shots });
    expect(filter.match(/drawbox=x=0:y=765/g)).toHaveLength(2);
  });
});
