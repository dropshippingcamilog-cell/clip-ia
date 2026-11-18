import { describe, expect, it } from "vitest";
import { cleanHookByAudio, envelopeFromSamples, snapEndToSpeech, snapStartToSpeech, type Envelope } from "./hook-audio";

const STEP = 0.01;
/** Speech (-20 dB) and pauses (-60 dB): `blocks` are [seconds, speaking] one after the other, from `origin`. */
function envelope(blocks: Array<[number, boolean]>, origin = 10): Envelope {
  const levels: number[] = [];
  for (const [seconds, speaking] of blocks) for (let index = 0; index < Math.round(seconds / STEP); index += 1) levels.push(speaking ? -20 : -60);
  return { origin, step: STEP, levels };
}

// 10.0–11.0 speech, 11.0–11.3 pause, 11.3–12.4 speech, 12.4–12.7 pause, 12.7–14.0 speech
const TALK = envelope([[1, true], [0.3, false], [1.1, true], [0.3, false], [1.3, true]]);

describe("empezar donde arranca la voz", () => {
  it("un inicio a media palabra se mueve al arranque de la voz tras la pausa más cercana, con un respiro", () => {
    expect(snapStartToSpeech(TALK, 11.5)).toBeCloseTo(11.24, 2);
    expect(snapStartToSpeech(TALK, 12.55)).toBeCloseTo(12.64, 2);
  });

  it("un inicio dentro de la pausa se mueve al final de la pausa", () => {
    expect(snapStartToSpeech(TALK, 11.1)).toBeCloseTo(11.24, 2);
  });

  it("sin una pausa a menos de 0,4 s no se mueve", () => {
    expect(snapStartToSpeech(TALK, 13.5)).toBe(13.5);
  });

  it("si el audio es una voz continua o ruido sin contraste, no se mueve", () => {
    const flat = envelope([[4, true]]);
    expect(snapStartToSpeech(flat, 12)).toBe(12);
  });
});

describe("terminar donde la voz se apaga", () => {
  it("un final a media palabra se mueve a donde la voz se apaga antes de la pausa, con un respiro", () => {
    expect(snapEndToSpeech(TALK, 12.2)).toBeCloseTo(12.5, 2);
    expect(snapEndToSpeech(TALK, 11.05)).toBeCloseTo(11.1, 2);
  });

  it("nunca entra en la voz que sigue después de la pausa", () => {
    const short = envelope([[1, true], [0.06, false], [1, true]]);
    expect(snapEndToSpeech(short, 11.02)).toBeLessThanOrEqual(11.07);
  });
});

describe("adelanto cortado con el audio", () => {
  it("mueve el principio y el final a las pausas cuando hay una a menos de 0,4 s", () => {
    const span = cleanHookByAudio({ start: 11.1, end: 13.55 }, TALK, TALK);
    expect(span.start).toBeCloseTo(11.24, 2);
    expect(span.end).toBe(13.55);
    const both = cleanHookByAudio({ start: 10.5, end: 12.55 }, TALK, TALK);
    expect(both.end).toBeCloseTo(12.5, 2);
    expect(both.end - both.start).toBeGreaterThanOrEqual(1.5);
  });

  it("si con el corte limpio quedaría demasiado corto, se deja como estaba", () => {
    expect(cleanHookByAudio({ start: 11.1, end: 12.55 }, TALK, TALK)).toEqual({ start: 11.1, end: 12.55 });
  });

  it("uno demasiado largo pierde el principio, no el final", () => {
    const span = cleanHookByAudio({ start: 10.1, end: 14.0 }, TALK, TALK);
    expect(span.end - span.start).toBeLessThanOrEqual(3.2 + 0.4);
    expect(span.end).toBeGreaterThan(13.5);
  });

  it("sin audio medido devuelve el tramo como estaba (o recortado por el principio si era largo)", () => {
    expect(cleanHookByAudio({ start: 5, end: 8 }, null, null)).toEqual({ start: 5, end: 8 });
    expect(cleanHookByAudio({ start: 5, end: 9 }, null, null).end).toBe(9);
  });
});

describe("nivel del audio", () => {
  it("mide la sonoridad por pasos de 10 ms: el silencio queda muy por debajo de la voz", () => {
    const rate = 8000;
    const samples = new Int16Array(rate);
    for (let index = 0; index < rate / 2; index += 1) samples[index] = Math.round(Math.sin(index / 3) * 12000);
    const result = envelopeFromSamples(samples, rate, 5);
    expect(result.origin).toBe(5);
    expect(result.levels.length).toBeGreaterThanOrEqual(99);
    expect(result.levels[10]).toBeGreaterThan(result.levels[80] + 30);
  });
});
