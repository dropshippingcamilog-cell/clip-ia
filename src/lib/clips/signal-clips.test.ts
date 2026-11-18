import { describe, expect, it } from "vitest";
import { clipsFromSignals, rangeAroundPeak, rankedPeaks, trimToRound } from "./signal-clips";
import type { ClipContext, ClipRequest } from "./select";

const request = { maxClips: 3, layout: "motion", duration: "auto", contentMode: "general", motionTarget: "auto" } as ClipRequest;
const cue = (peak: number, strength: number) => ({ startSeconds: peak - 4, endSeconds: peak + 4, peakSeconds: peak, strength });
const base: ClipContext = { sourceTitle: "The Most Brutal Collisions From USA RUNIT", transcriptLanguage: "English", visualActionCues: [cue(44, 100), cue(12, 90), cue(84, 80), cue(46, 99), cue(120, 60), cue(200, 50)] };

describe("rankedPeaks", () => {
  it("strengthens a movement peak that has a loud moment or a replayed stretch with it", () => {
    const ranked = rankedPeaks({ visualActionCues: [cue(10, 50), cue(60, 50)], audioCues: [{ startSeconds: 58, endSeconds: 61, peakSeconds: 59, excessDb: 9 }], replayCues: [] });
    expect(ranked[0].t).toBe(60);
    expect(ranked[0].backed).toEqual(["sonido"]);
    expect(ranked[0].strength).toBeGreaterThan(ranked[1].strength);
  });
});

describe("rangeAroundPeak", () => {
  it("gives run-up and aftermath, and stays inside the video", () => {
    expect(rangeAroundPeak(30, 13, 200)).toEqual({ start: 24.54, end: 37.54 });
    expect(rangeAroundPeak(2, 13, 200)).toEqual({ start: 0, end: 13 });
    expect(rangeAroundPeak(198, 13, 200)).toEqual({ start: 187, end: 200 });
  });
});

describe("trimToRound", () => {
  const bounds = { from: 35, to: 54 };
  it("ends the clip where a frozen card begins and takes the time from the run-up", () => {
    const trimmed = trimToRound({ start: 39.3, end: 52.3 }, 44.8, [{ from: 47, to: 47.6 }], bounds);
    expect(trimmed.end).toBe(47);
    expect(trimmed.start).toBeCloseTo(35, 0);
  });

  it("keeps the impact and its aftermath: a card right after the peak is left alone", () => {
    const trimmed = trimToRound({ start: 39.3, end: 52.3 }, 46.5, [{ from: 47, to: 47.6 }], bounds);
    expect(trimmed.end).toBe(52.3);
  });

  it("starts the clip where an earlier card ends", () => {
    const trimmed = trimToRound({ start: 39, end: 52 }, 46, [{ from: 38, to: 40.5 }], bounds);
    expect(trimmed.start).toBeGreaterThanOrEqual(40.5);
    expect(trimmed.end).toBeLessThanOrEqual(54);
  });
});

describe("clipsFromSignals", () => {
  it("makes one short round per well-spaced peak, strongest first, with distinct titles", async () => {
    const clips = await clipsFromSignals({ context: base, request, segments: [], mediaDuration: 240, collision: true });
    expect(clips).toHaveLength(3);
    // The peak at 46 is 2 s from the one at 44: one round, not two.
    expect(clips.map((clip) => Math.round((clip.startSeconds + clip.endSeconds) / 2))).not.toContain(46);
    for (const clip of clips) expect(clip.endSeconds - clip.startSeconds).toBeLessThanOrEqual(13.01);
    expect(new Set(clips.map((clip) => clip.title)).size).toBe(3);
    expect(clips.every((clip) => clip.score >= 70 && clip.score <= 88)).toBe(true);
    expect(clips.map((clip) => clip.rank)).toEqual([1, 2, 3]);
  });

  it("does not repeat clips the video already has", async () => {
    const clips = await clipsFromSignals({ context: base, request, segments: [], mediaDuration: 240, collision: true, existing: [{ start: 38, end: 51 }] });
    expect(clips.every((clip) => clip.startSeconds > 51 || clip.endSeconds < 38)).toBe(true);
  });

  it("uses the motion trace to end before a title card", async () => {
    const clips = await clipsFromSignals({
      context: { ...base, visualActionCues: [cue(44.3, 100)] }, request, segments: [], mediaDuration: 240, collision: true,
      traceBetween: async () => ({ breaks: [{ from: 47, to: 47.6 }], impact: 44.8 }),
    });
    expect(clips[0].endSeconds).toBe(47);
  });

  it("does not treat normal camera cuts as round boundaries or shorten an ordinary action clip", async () => {
    const traceBetween = async () => ({ breaks: [{ from: 47, to: 47.6 }], impact: 44.8 });
    const [clip] = await clipsFromSignals({
      context: { ...base, sourceTitle: "Football highlights", visualActionCues: [cue(44.3, 100)] },
      request: { ...request, maxClips: 1 }, segments: [], mediaDuration: 240, collision: false, traceBetween,
    });
    expect(clip.endSeconds - clip.startSeconds).toBeCloseTo(30, 3);
  });

  it("falls back to the plain window when the trace is unavailable", async () => {
    const clips = await clipsFromSignals({ context: { ...base, visualActionCues: [cue(44.3, 100)] }, request, segments: [], mediaDuration: 240, collision: true, traceBetween: async () => { throw new Error("no video"); } });
    expect(clips).toHaveLength(1);
  });

  it("writes neutral copy in the video's language for other action", async () => {
    const [clip] = await clipsFromSignals({ context: { ...base, transcriptLanguage: "es", sourceTitle: "Mejores jugadas" }, request: { ...request, maxClips: 1 }, segments: [], mediaDuration: 400, collision: false });
    expect(clip.title).toBe("La jugada más intensa");
    expect(clip.reason).toContain("movimiento");
    expect(clip.endSeconds - clip.startSeconds).toBeGreaterThanOrEqual(15);
  });
});
