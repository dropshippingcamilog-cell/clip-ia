import { describe, expect, it } from "vitest";
import { parseFrameRate } from "./ffmpeg";
import { buildRenderArgs, buildVideoFilter, outputFrameRate } from "./render";

describe("fotogramas por segundo de salida", () => {
  it("lee la frecuencia que informa FFprobe", () => {
    expect(parseFrameRate("60000/1001")).toBeCloseTo(59.94);
    expect(parseFrameRate("30/1")).toBe(30);
    expect(parseFrameRate("0/0")).toBeNull();
    expect(parseFrameRate(undefined)).toBeNull();
  });

  it("mantiene 60 fps en acción y juegos grabados a 60, y 30 en el resto", () => {
    expect(outputFrameRate("motion", 59.94)).toBe(60);
    expect(outputFrameRate("kick_streamer", 60)).toBe(60);
    expect(outputFrameRate("motion", 30)).toBe(30);
    expect(outputFrameRate("follow", 60)).toBe(30);
    expect(outputFrameRate("motion", 60, true)).toBe(30);
    expect(outputFrameRate("kick_streamer", null)).toBe(30);
  });

  it("lleva esa frecuencia a todo el filtro de FFmpeg", () => {
    const graph = buildVideoFilter("motion", true, null, { expression: "300", cropWidth: 606, height: 1080 }, 10, null, 60);
    expect(graph).toContain("fps=60");
    expect(graph).not.toContain("fps=30");
    expect(buildRenderArgs({ input: "in", output: "out.mp4", start: 0, duration: 5, layout: "motion", hasVideo: true, subtitlesFile: null, fps: 60 }).join(" ")).toContain("fps=60");
  });
});
