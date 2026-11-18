import { describe, expect, it } from "vitest";
import { audioCuesFromLevels, WINDOW_SECONDS } from "./audio-energy";

/** Two minutes of steady talk at -26 dB with small variation. */
const talk = () => Array.from({ length: 240 }, (_, index) => -26 + Math.sin(index) * 1.5);

describe("energía del audio", () => {
  it("encuentra una risa o un grito claramente más fuerte que la charla", () => {
    const levels = talk();
    for (let index = 100; index < 106; index += 1) levels[index] = -14;
    levels[103] = -11;
    const cues = audioCuesFromLevels(levels);
    expect(cues).toHaveLength(1);
    expect(cues[0].peakSeconds).toBe(103 * WINDOW_SECONDS);
    expect(cues[0].startSeconds).toBe(100 * WINDOW_SECONDS);
    expect(cues[0].excessDb).toBeGreaterThan(12);
  });

  it("no marca nada en una charla pareja ni en los silencios", () => {
    const levels = talk();
    for (let index = 50; index < 60; index += 1) levels[index] = -90;
    expect(audioCuesFromLevels(levels)).toEqual([]);
  });

  it("detecta un salto repentino aunque no supere el nivel habitual por mucho", () => {
    const levels = Array.from({ length: 240 }, () => -40);
    for (let index = 0; index < 120; index += 1) levels[index] = -24;
    for (let index = 200; index < 204; index += 1) levels[index] = -29;
    expect(audioCuesFromLevels(levels).some((cue) => cue.peakSeconds >= 100 && cue.peakSeconds < 102)).toBe(true);
  });

  it("reparte los picos: como mucho dos por minuto", () => {
    const levels = talk();
    for (const at of [20, 30, 40, 50, 60]) levels[at] = -10;
    expect(audioCuesFromLevels(levels).filter((cue) => cue.peakSeconds < 60)).toHaveLength(2);
  });
});
