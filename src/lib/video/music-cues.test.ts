import { describe, expect, it } from "vitest";
import { musicCuesFromFeatures, musicCuesFromLevels } from "./music-cues";

describe("music energy cues", () => {
  it("finds sustained rises while ignoring individual beat spikes", () => {
    const levels = Array.from({ length: 360 }, (_, index) => -25 + Math.sin(index * 0.07) * 0.4);
    for (let index = 170; index < 225; index += 1) levels[index] += 4;
    levels[80] = -8;

    const cues = musicCuesFromLevels(levels);
    expect(cues.length).toBeGreaterThan(0);
    const transient = cues.find((cue) => cue.peakSeconds >= 38 && cue.peakSeconds <= 42);
    const sustainedRise = cues.find((cue) => cue.peakSeconds >= 85 && cue.peakSeconds <= 120);
    expect(sustainedRise).toBeDefined();
    expect(sustainedRise!.energy).toBeGreaterThan(transient?.energy ?? 0);
  });

  it("spreads cues across a steady instrumental track", () => {
    const cues = musicCuesFromLevels(Array.from({ length: 480 }, (_, index) => -24 + Math.sin(index * 0.09) * 0.15), 10);

    expect(cues.length).toBeGreaterThan(1);
    expect(cues.length).toBeLessThanOrEqual(10);
    expect(cues.every((cue, index) => index === 0 || cue.peakSeconds - cues[index - 1].peakSeconds >= 18)).toBe(true);
  });

  it("returns nothing for silence or a scan too short for a musical section", () => {
    expect(musicCuesFromLevels(Array.from({ length: 160 }, () => -90))).toEqual([]);
    expect(musicCuesFromLevels(Array.from({ length: 20 }, () => -25))).toEqual([]);
  });

  it("estimates a steady beat and links repeated spectral sections", () => {
    const frameCount = 1_200;
    const stepSeconds = 0.1;
    const rmsDb = new Float32Array(frameCount);
    const onset = new Float32Array(frameCount);
    const bands = new Float32Array(frameCount * 6);
    for (let frame = 0; frame < frameCount; frame += 1) {
      const phase = frame % 450;
      rmsDb[frame] = -24 + Math.sin((phase / 450) * Math.PI * 2) * 3;
      onset[frame] = phase % 5 === 0 ? 1 : 0;
      for (let band = 0; band < 6; band += 1) bands[frame * 6 + band] = -32 + Math.sin(phase * 0.035 + band * 0.9) * (3 + band);
    }

    const cues = musicCuesFromFeatures({ stepSeconds, rmsDb, onset, bands, levels: [] }, 24);
    expect(cues.some((cue) => cue.tempoBpm !== undefined && cue.tempoBpm !== null && cue.tempoBpm >= 110 && cue.tempoBpm <= 130)).toBe(true);
    expect(cues.some((cue) => cue.repetitionGroup !== undefined)).toBe(true);
  });
});
