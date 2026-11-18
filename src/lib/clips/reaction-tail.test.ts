import { describe, expect, it } from "vitest";
import { reactionTail } from "./reaction-tail";

const event = (startSeconds: number, endSeconds: number, label = "laughter", confidence = 0.8) => ({ startSeconds, endSeconds, peakSeconds: (startSeconds + endSeconds) / 2, label, confidence });
const cue = (startSeconds: number, endSeconds: number, excessDb = 9) => ({ startSeconds, endSeconds, peakSeconds: (startSeconds + endSeconds) / 2, excessDb });

describe("reacción después del remate", () => {
  it("alarga el clip para no cortar la risa que sigue al remate", () => {
    expect(reactionTail({ start: 10, end: 40 }, { events: [event(40.3, 42.5)] }, 100)).toBeCloseTo(42.8);
  });

  it("no alarga más de lo permitido ni pasa el límite", () => {
    expect(reactionTail({ start: 10, end: 40 }, { events: [event(40.2, 50)] }, 100)).toBeCloseTo(43.5);
    expect(reactionTail({ start: 10, end: 40 }, { events: [event(40.2, 42)] }, 41)).toBeCloseTo(41);
  });

  it("ignora reacciones lejanas, ruidos que no son reacción y picos débiles", () => {
    expect(reactionTail({ start: 10, end: 40 }, { events: [event(43, 45)] }, 100)).toBeNull();
    expect(reactionTail({ start: 10, end: 40 }, { events: [event(40.2, 42, "music")] }, 100)).toBeNull();
    expect(reactionTail({ start: 10, end: 40 }, { cues: [cue(40.2, 42, 3)] }, 100)).toBeNull();
  });

  it("sin clasificador, usa un pico de energía claro", () => {
    expect(reactionTail({ start: 10, end: 40 }, { cues: [cue(40.5, 41.8)] }, 100)).toBeCloseTo(42.1);
  });
});
