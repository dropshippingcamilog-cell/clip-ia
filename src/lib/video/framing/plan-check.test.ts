import { describe, expect, it } from "vitest";
import { parsePictureMetadata, parsePictureProblems } from "./plan-check";

describe("picture check printed by the render", () => {
  it("reads black and frozen spans like the separate review did", () => {
    const printed = [
      "frame:0    pts:0       pts_time:0", "lavfi.black_start=0",
      "frame:20   pts:20      pts_time:2", "lavfi.black_end=2",
      "frame:75   pts:75      pts_time:7.5", "lavfi.freezedetect.freeze_start=5",
      "frame:90   pts:90      pts_time:9", "lavfi.freezedetect.freeze_duration=4", "lavfi.freezedetect.freeze_end=9",
    ].join("\n");
    const log = "black_start:0 black_end:2 black_duration:2\nlavfi.freezedetect.freeze_start: 5\nlavfi.freezedetect.freeze_duration: 4\nlavfi.freezedetect.freeze_end: 9";
    const fromFile = parsePictureMetadata(printed, 11);
    const fromLog = parsePictureProblems(log);
    expect(fromFile.black).toEqual(fromLog.black);
    expect(fromFile.frozen).toEqual(fromLog.frozen);
  });

  it("closes a span that is still open at the end of the clip", () => {
    const result = parsePictureMetadata("frame:300 pts:300 pts_time:30\nlavfi.freezedetect.freeze_start=30\nframe:0 pts:0 pts_time:0\nlavfi.black_start=58.5", 60);
    expect(result.frozen).toEqual([{ start: 30, end: 60 }]);
    expect(result.black).toEqual([{ start: 58.5, end: 60 }]);
  });

  it("finds nothing in an empty file", () => {
    expect(parsePictureMetadata("", 60)).toEqual({ black: [], frozen: [] });
  });
});
