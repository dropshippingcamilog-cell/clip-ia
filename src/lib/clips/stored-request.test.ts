import { describe, expect, it } from "vitest";
import { clipRequestSchema, storedClipRequest } from "./select";

describe("storedClipRequest", () => {
  it("ignores the worker's own notes so an interrupted search still runs", () => {
    const options = { layout: "follow", duration: "auto", maxClips: 8, contentMode: "kick_streamer", motionTarget: "auto", __workerRecoveryAttempts: 1 };
    expect(clipRequestSchema.safeParse(options).success).toBe(false);
    expect(clipRequestSchema.safeParse(storedClipRequest(options)).success).toBe(true);
  });

  it("prefers a nested clip request and still rejects unknown user options", () => {
    expect(storedClipRequest({ clipRequest: { maxClips: 3 }, autoRecommend: true, __workerRecoveryAttempts: 2 })).toEqual({ maxClips: 3 });
    expect(storedClipRequest(null)).toEqual({});
    expect(clipRequestSchema.safeParse(storedClipRequest({ maxClips: 3, color: "red" })).success).toBe(false);
  });
});
