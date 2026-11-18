import { describe, expect, it } from "vitest";
import { avcPicInitQp, parseHexDump } from "@/lib/video/append-cover";

// Extradata of a clip rendered by the app (libx264 veryfast, 1080x1920 at 60 fps), as ffprobe -show_data prints it.
const RENDERED_CLIP_DUMP = "\n00000000: 0164 002a ffe1 001e 6764 002a acd9 4044  .d.*....gd.*..@D\n00000010: 03c7 97c0 5a81 0100 a000 0003 0020 0000  ....Z........ ..\n00000020: 0f01 e306 32c0 0100 0568 ef82 bcb0 fdf8  ....2....h......\n00000030: f800                                     ..\n";

describe("cover headers", () => {
  it("reads the bytes of an ffprobe hex dump, ignoring the text column", () => {
    const bytes = parseHexDump(RENDERED_CLIP_DUMP);
    expect(bytes?.length).toBe(50);
    expect(bytes?.subarray(0, 4).toString("hex")).toBe("0164002a");
  });

  it("reads the initial QP the clip's encoder wrote in its PPS", () => {
    // ffmpeg's trace_headers shows pic_init_qp_minus26 = -10 for this clip.
    expect(avcPicInitQp(parseHexDump(RENDERED_CLIP_DUMP)!)).toBe(16);
  });

  it("gives up on data that is not an avcC record", () => {
    expect(avcPicInitQp(Buffer.from("00", "hex"))).toBeNull();
    expect(avcPicInitQp(Buffer.from("0164002affe1", "hex"))).toBeNull();
    expect(parseHexDump("not a dump")?.length ?? 0).toBe(0);
  });
});
