import { describe, expect, it } from "vitest";
import { confirmedSingerTracks, musicVoiceIntervals } from "./music-follow";

describe("seguimiento del intérprete musical", () => {
  it("confirma al cantante por sincronía sostenida, aunque otra persona se mueva más", () => {
    const frames = Array.from({ length: 16 }, () => [
      { score: 0.94, activity: 4.4, lips: 5, voiceSync: 1.4 },
      { score: 0.96, activity: 9, lips: 10, voiceSync: 0.9 },
    ]);
    const tracks = frames.map(() => [10, 11]);
    const singers = confirmedSingerTracks(frames, tracks, frames.map(() => true), 8);

    expect(singers.has(10)).toBe(true);
    expect(singers.has(11)).toBe(false);
  });

  it("does not confirm a brief reaction as a singer", () => {
    const frames = Array.from({ length: 16 }, (_, index) => [
      { score: 0.94, activity: 5, lips: 5, voiceSync: index < 4 ? 1.4 : 1 },
    ]);
    const singers = confirmedSingerTracks(frames, frames.map(() => [3]), frames.map(() => true), 8);

    expect(singers.size).toBe(0);
  });

  it("merges short gaps in the voice signal and keeps separate vocal sections apart", () => {
    const times = Array.from({ length: 24 }, (_, index) => index / 8);
    const voiced = times.map((_, index) => (index <= 4 || index === 6 || index >= 15));
    const intervals = musicVoiceIntervals(times, voiced);

    expect(intervals).toHaveLength(2);
    expect(intervals[0].start).toBe(0);
    expect(intervals[0].end).toBeLessThan(1.1);
    expect(intervals[1].start).toBeGreaterThan(1.5);
  });

  it("returns no voice intervals when the scan has no voiced samples", () => {
    expect(musicVoiceIntervals([0, 0.125], [false, false])).toEqual([]);
  });
});
