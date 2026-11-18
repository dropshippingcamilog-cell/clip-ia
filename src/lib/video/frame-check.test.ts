import { afterEach, describe, expect, it } from "vitest";
import { classifyFrame, frameKinds, framePenalty } from "./frame-check";
import { frameTimes } from "@/lib/ai/clip-visual-judge";

const filled = (value: number) => new Uint8Array(32 * 18).fill(value);
const noisy = () => Uint8Array.from({ length: 32 * 18 }, (_, index) => (index % 2 ? 40 : 200));

describe("classifyFrame", () => {
  it("tells a black frame, a flat frame and a normal picture apart", () => {
    expect(classifyFrame(filled(2))).toBe("black");
    expect(classifyFrame(filled(250))).toBe("blank");
    expect(classifyFrame(filled(120))).toBe("blank");
    expect(classifyFrame(noisy())).toBe("ok");
  });

  it("a dark picture with detail is not black", () => {
    const dark = Uint8Array.from({ length: 32 * 18 }, (_, index) => (index % 2 ? 5 : 60));
    expect(classifyFrame(dark)).toBe("ok");
  });

  it("an empty frame is left alone", () => {
    expect(classifyFrame(new Uint8Array())).toBe("ok");
  });
});

describe("framePenalty", () => {
  it("costs points only when the opening is black or blank and the middle has a picture", () => {
    expect(framePenalty({ opening: "black", middle: "ok" })).toEqual({ penalty: 5, note: "el primer cuadro está en negro" });
    expect(framePenalty({ opening: "blank", middle: "ok" }).penalty).toBe(5);
  });

  it("does nothing when the whole clip is like that, the opening is fine or nothing could be read", () => {
    expect(framePenalty({ opening: "black", middle: "black" }).penalty).toBe(0);
    expect(framePenalty({ opening: "ok", middle: "black" }).penalty).toBe(0);
    expect(framePenalty({ opening: "ok", middle: "ok" }).penalty).toBe(0);
    expect(framePenalty(null)).toEqual({ penalty: 0, note: null });
  });
});

describe("frameKinds", () => {
  it("is null for a file that cannot be read, so a clip never pays for it", async () => {
    expect(await frameKinds("C:/no/existe/video.mp4", { start: 10, end: 40 }).catch(() => null)).toBeNull();
  });
});

describe("frames sent to the visual reviewer", () => {
  const clip = { number: 1, title: "t", hook: "h", reason: "r", score: 80, seconds: 30, excerpt: "x", signals: [], startSeconds: 100, endSeconds: 130 };
  afterEach(() => { delete process.env.CLIPS_VISUAL_OPENING; });

  it("starts with the opening frame, then the frames around the strongest cue", () => {
    const times = frameTimes(clip, { audio: [{ startSeconds: 118, endSeconds: 121, peakSeconds: 120, excessDb: 10 }] });
    expect(times).toHaveLength(3);
    expect(times[0]).toBeCloseTo(100.4, 5);
    expect(times[1]).toBeCloseTo(119.2, 5);
    expect(times[2]).toBeCloseTo(120.8, 5);
  });

  it("drops a cue frame that would repeat the opening picture", () => {
    const times = frameTimes(clip, { audio: [{ startSeconds: 100, endSeconds: 102, peakSeconds: 101, excessDb: 10 }] });
    expect(times[0]).toBeCloseTo(100.4, 5);
    expect(times.slice(1).every((time) => time - times[0] >= 1)).toBe(true);
  });

  it("keeps the two frames of before with CLIPS_VISUAL_OPENING=false", () => {
    process.env.CLIPS_VISUAL_OPENING = "false";
    const times = frameTimes(clip, { audio: [{ startSeconds: 118, endSeconds: 121, peakSeconds: 120, excessDb: 10 }] });
    expect(times).toHaveLength(2);
    expect(times[0]).toBeCloseTo(119.2, 5);
  });
});

describe("frameKinds with a real video", () => {
  it("sees a black start followed by a picture", async () => {
    const { spawnSync } = await import("node:child_process");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { ffmpegBinary } = await import("@/lib/video/ffmpeg");
    const dir = mkdtempSync(join(tmpdir(), "frame-check-"));
    const file = join(dir, "clip.mp4");
    try {
      // Two seconds of black, then six of a test picture.
      const made = spawnSync(ffmpegBinary(), ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=320x180:d=2:r=10", "-f", "lavfi", "-i", "testsrc2=s=320x180:d=6:r=10", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-pix_fmt", "yuv420p", file], { windowsHide: true });
      if (made.status !== 0) throw new Error(`ffmpeg: ${made.stderr?.toString()} ${made.error}`);
      expect(await frameKinds(file, { start: 0, end: 8 })).toEqual({ opening: "black", middle: "ok" });
      expect(await frameKinds(file, { start: 3, end: 8 })).toEqual({ opening: "ok", middle: "ok" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
