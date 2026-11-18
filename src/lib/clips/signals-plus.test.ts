import { describe, expect, it } from "vitest";
import { clipSignals, signalScore } from "./signals";
import type { AudioEventCue, TimedSegment } from "./select";

const segments: TimedSegment[] = [
  { start: 100, end: 104, text: "¿Sabías que el 90% de la gente comete este error?" },
  { start: 104, end: 130, text: "Te lo explico con calma paso a paso para que no te pase a ti." },
];
const plainSegments: TimedSegment[] = [
  { start: 100, end: 104, text: "La empresa abrió una nueva oficina en la ciudad." },
  { start: 104, end: 130, text: "Tiene dos pisos y una terraza para los empleados." },
];
const event = (label: string, peakSeconds: number, confidence = 0.8): AudioEventCue => ({ startSeconds: peakSeconds - 1, endSeconds: peakSeconds + 1, peakSeconds, label, confidence });
const range = { start: 100, end: 130 };

describe("signals plus", () => {
  it("without plus the signals are the four of always", () => {
    const signals = clipSignals(range, { segments, audioEvents: [event("laughter", 120)] });
    expect(Object.keys(signals).sort()).toEqual(["audio", "motion", "pace", "replay"]);
  });

  it("with plus it also reads the audience reaction inside the clip", () => {
    const signals = clipSignals(range, { segments, plus: true, audioEvents: [event("laughter", 120)] });
    expect(signals.reaction).toBeGreaterThan(0.7);
    expect(clipSignals(range, { segments, plus: true, audioEvents: [event("laughter", 200)] }).reaction).toBeNull();
    expect(clipSignals(range, { segments, plus: true, audioEvents: [event("music", 120)] }).reaction).toBeNull();
    expect(clipSignals(range, { segments, plus: true }).reaction).toBeNull();
  });

  it("a reaction late in the clip counts more than one in its first seconds", () => {
    const late = clipSignals(range, { segments, plus: true, audioEvents: [event("applause", 125)] }).reaction!;
    const early = clipSignals(range, { segments, plus: true, audioEvents: [event("applause", 102)] }).reaction!;
    expect(late).toBeGreaterThan(early);
  });

  it("with plus a strong opening scores high and a plain one is normal", () => {
    expect(clipSignals(range, { segments, plus: true }).opening!).toBeGreaterThanOrEqual(0.8);
    expect(clipSignals(range, { segments: plainSegments, plus: true }).opening).toBeCloseTo(0.5, 5);
    expect(clipSignals(range, { segments: [], plus: true }).opening).toBeNull();
  });

  it("a clip with a strong opening and a reaction is scored above one without", () => {
    const strong = signalScore(clipSignals(range, { segments, plus: true, audioEvents: [event("laughter", 120)] }));
    const plain = signalScore(clipSignals(range, { segments: plainSegments, plus: true }));
    expect(strong.score!).toBeGreaterThan(plain.score!);
    expect(strong.notes).toContain("abre con una frase fuerte");
    expect(strong.notes).toContain("reacción del público (risas, aplausos o gritos)");
    expect(strong.evidence.join(" ")).toContain("strong opener");
  });

  it("the scores of the four older signals do not change when the new ones are absent", () => {
    const old = signalScore({ replay: 0.8, audio: 0.7, motion: null, pace: 0.9 });
    const same = signalScore({ replay: 0.8, audio: 0.7, motion: null, pace: 0.9, reaction: null, opening: undefined });
    expect(same).toEqual(old);
  });

  it("a weak opening is flagged for the reviewer", () => {
    const signals = clipSignals(range, { segments: [{ start: 100, end: 110, text: "Hola a todos, bienvenidos de nuevo." }, { start: 110, end: 130, text: "Hoy vamos a ver cosas." }], plus: true });
    expect(signals.opening!).toBeLessThanOrEqual(0.2);
    expect(signalScore(signals).evidence.join(" ")).toContain("greeting");
  });
});
