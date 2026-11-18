import { describe, expect, it } from "vitest";
import { h264BitRate, h264ConversionArgs, needsH264Conversion } from "./convert";

describe("AV1 to H.264 conversion", () => {
  it("only converts AV1", () => {
    expect(needsH264Conversion("av1")).toBe(true);
    expect(needsH264Conversion("h264")).toBe(false);
    expect(needsH264Conversion(null)).toBe(false);
  });

  it("doubles the source bit rate within limits", () => {
    expect(h264BitRate(3_000_000)).toBe(6_000_000);
    expect(h264BitRate(500_000)).toBe(2_500_000);
    expect(h264BitRate(20_000_000)).toBe(8_000_000);
    expect(h264BitRate(null)).toBe(8_000_000);
  });

  it("keeps frame times and copies MP4-friendly audio", () => {
    const gpu = h264ConversionArgs({ input: "in.mp4", output: "out.mp4", gpu: true, bitRate: 6_000_000, audioCodec: "opus" });
    expect(gpu).toContain("h264_qsv");
    expect(gpu[gpu.indexOf("-fps_mode") + 1]).toBe("passthrough");
    expect(gpu[gpu.indexOf("-c:a") + 1]).toBe("copy");
    expect(gpu[gpu.indexOf("-b:v") + 1]).toBe("6000k");
    expect(gpu.at(-1)).toBe("out.mp4");
    const cpu = h264ConversionArgs({ input: "in.webm", output: "out.mp4", gpu: false, bitRate: 2_500_000, audioCodec: "vorbis" });
    expect(cpu).toContain("libx264");
    expect(cpu).not.toContain("-hwaccel");
    expect(cpu[cpu.indexOf("-c:a") + 1]).toBe("aac");
    expect(h264ConversionArgs({ input: "a", output: "b", gpu: false, bitRate: 2_500_000, audioCodec: null })).toContain("-an");
  });
});
