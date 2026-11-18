import { describe, expect, it } from "vitest";
import { actionFollowThroughEnd, actionSetupStart } from "./action-follow-through";

const clip = { startSeconds: 20, endSeconds: 50 };
const cue = { startSeconds: 46, endSeconds: 54.5, peakSeconds: 49, strength: 88 };

describe("post-selection action follow-through", () => {
  it("keeps a little setup when the selected action peak begins at the clip's first beat", () => {
    expect(actionSetupStart({ startSeconds: 50, endSeconds: 75 }, [{ ...cue, startSeconds: 47.4, endSeconds: 52, peakSeconds: 50.4 }], { maxDuration: 90 })).toBe(47.8);
  });

  it("does not add setup when the peak is already inside the selected clip", () => {
    expect(actionSetupStart(clip, [cue], { maxDuration: 90 })).toBe(20);
  });

  it("keeps setup within duration, prior-clip and replay boundaries", () => {
    const action = { ...cue, startSeconds: 47, endSeconds: 52, peakSeconds: 50.2 };
    expect(actionSetupStart({ startSeconds: 50, endSeconds: 80 }, [action], { maxDuration: 31 })).toBe(49);
    expect(actionSetupStart({ startSeconds: 50, endSeconds: 75 }, [action], { maxDuration: 90, previousClipEnds: [48] })).toBe(48.15);
    expect(actionSetupStart({ startSeconds: 50, endSeconds: 75 }, [action], { maxDuration: 90, replays: [{ start: 47.5, end: 49 }] })).toBe(49);
  });

  it("keeps a little visual aftermath when a selected action peak is cut near the end", () => {
    expect(actionFollowThroughEnd(clip, [cue], { videoEnd: 100, maxDuration: 90 })).toBe(52.8);
  });

  it("does not change the endpoint when no visual peak is connected to it", () => {
    expect(actionFollowThroughEnd(clip, [{ ...cue, peakSeconds: 42 }], { videoEnd: 100, maxDuration: 90 })).toBe(50);
  });

  it("stops before the next selected clip or a replay", () => {
    expect(actionFollowThroughEnd(clip, [cue], { videoEnd: 100, maxDuration: 90, nextClipStarts: [52.5] })).toBe(52.35);
    expect(actionFollowThroughEnd(clip, [cue], { videoEnd: 100, maxDuration: 90, replays: [{ start: 52, end: 58 }] })).toBe(52);
  });

  it("respects source and duration limits and leaves short moments unchanged", () => {
    expect(actionFollowThroughEnd(clip, [cue], { videoEnd: 51.5, maxDuration: 90 })).toBe(51.5);
    expect(actionFollowThroughEnd(clip, [cue], { videoEnd: 100, maxDuration: 31 })).toBe(51);
    expect(actionFollowThroughEnd(clip, [cue], { videoEnd: 100, maxDuration: 90, maxExtra: 0.05 })).toBe(50);
  });
});
