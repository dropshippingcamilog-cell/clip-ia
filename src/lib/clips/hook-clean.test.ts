import { afterEach, describe, expect, it } from "vitest";
import { alignToIdea, cleanAdjustment, clauseWindows, startKindAt } from "./hook-clean";
import { hookCandidates, hookOptions, type HookSignals } from "./hook";
import { captionKeywords } from "@/lib/clips/caption-emphasis";
import type { TimedSegment, TimedWord } from "@/lib/providers/deepgram";

/** Words of 0.3 s every 0.4 s, one sentence after another with a long pause between them. */
function speech(sentences: Array<{ at: number; text: string }>): { words: TimedWord[]; segments: TimedSegment[] } {
  const words: TimedWord[] = [];
  const segments: TimedSegment[] = [];
  for (const sentence of sentences) {
    const list = sentence.text.split(" ");
    list.forEach((text, index) => words.push({ start: sentence.at + index * 0.4, end: sentence.at + index * 0.4 + 0.3, text }));
    segments.push({ start: sentence.at, end: sentence.at + list.length * 0.4, text: sentence.text });
  }
  return { words, segments };
}

const wordsOf = (text: string, at = 0): TimedWord[] => speech([{ at, text }]).words;

describe("startKindAt", () => {
  const words = [...wordsOf("Primera frase corta. Segunda frase, que sigue, y luego termina bien", 0)];
  const index = (text: string) => words.findIndex((word) => word.text === text);

  it("knows the start of a sentence (after a full stop, a long pause or at the very start)", () => {
    expect(startKindAt(words, 0)).toBe("sentence");
    expect(startKindAt(words, index("Segunda"))).toBe("sentence");
    const paused = [...wordsOf("uno dos tres", 0), ...wordsOf("cuatro cinco seis", 5)];
    expect(startKindAt(paused, 3)).toBe("sentence");
  });

  it("accepts a clause that stands alone and refuses one that leans on the one before", () => {
    const clauses = wordsOf("Dijo que sí, nosotros ganamos mucho, que además es bueno, y se fue", 0);
    expect(startKindAt(clauses, clauses.findIndex((word) => word.text === "nosotros"))).toBe("clause");
    expect(startKindAt(clauses, clauses.findIndex((word) => word.text === "que" && word.start > 2))).toBe("middle");
    expect(startKindAt(clauses, clauses.findIndex((word) => word.text === "y"))).toBe("middle");
  });

  it("is the middle of a sentence when nothing marks a break", () => {
    expect(startKindAt(words, index("frase") + 1)).toBe("middle");
    expect(startKindAt(words, 99)).toBe("middle");
  });
});

describe("clauseWindows", () => {
  it("offers spans of 1,8 to 3,2 s that start and end at a clause, also in the middle of a long sentence", () => {
    const words = wordsOf("Primero pasa esto que importa, nosotros ganamos mucho dinero siempre, todo cambia para bien luego", 0);
    const found = clauseWindows(words, 0, words.length - 1);
    expect(found.length).toBeGreaterThan(1);
    for (const { from, to } of found) {
      expect(startKindAt(words, from)).not.toBe("middle");
      expect(words[to].end - words[from].start).toBeLessThanOrEqual(3.2 + 1e-9);
      expect(words[to].end - words[from].start).toBeGreaterThanOrEqual(1.8);
    }
    expect(found.some(({ from }) => words[from].text === "nosotros")).toBe(true);
  });
});

describe("alignToIdea", () => {
  const words = [...wordsOf("Fuera del consenso.", 0), ...wordsOf("Si todo el mundo piensa que es buena, probablemente no lo sea.", 4)];

  it("moves a start that fell just inside the first word of the idea back to it", () => {
    const todo = words.find((word) => word.text === "todo")!;
    const moved = alignToIdea({ start: todo.start - 0.05, end: todo.start + 3.2 }, words);
    expect(moved.start).toBeLessThan(todo.start - 0.3);
    expect(moved.start).toBeGreaterThanOrEqual(3.9);
    expect(moved.end).toBe(todo.start + 3.2);
  });

  it("leaves it alone when the start is already clean, or when the idea began too far back or the whole would be too long", () => {
    const si = words.find((word) => word.text === "Si")!;
    expect(alignToIdea({ start: si.start, end: si.start + 3 }, words)).toEqual({ start: si.start, end: si.start + 3 });
    const late = words.find((word) => word.text === "probablemente")!;
    expect(alignToIdea({ start: late.start, end: late.start + 1.5 }, words)).toEqual({ start: late.start, end: late.start + 1.5 });
    const todo = words.find((word) => word.text === "todo")!;
    expect(alignToIdea({ start: todo.start, end: todo.start + 3.6 }, words)).toEqual({ start: todo.start, end: todo.start + 3.6 });
  });
});

describe("cleanAdjustment", () => {
  const base = { kind: "sentence" as const, text: "La inversión que nadie quiere explicar bien.", offset: 30, clipSeconds: 60, opening: new Set<string>(), keywords: new Set(["inversión"]) };

  it("rewards a whole idea and refuses a fragment", () => {
    expect(cleanAdjustment(base)).toMatchObject({ eligible: true, delta: 0, notes: ["idea completa"] });
    expect(cleanAdjustment({ ...base, kind: "clause" })).toMatchObject({ eligible: true, delta: 0 });
    const middle = cleanAdjustment({ ...base, kind: "middle" });
    expect(middle.eligible).toBe(false);
    expect(middle.notes).toContain("empieza a mitad de frase");
  });

  it("penalises what sits at the very start of the clip or repeats it", () => {
    expect(cleanAdjustment({ ...base, offset: 5 }).notes).toContain("muy cerca del inicio");
    const opening = captionKeywords("descifrar ese número de libertad financiera número");
    const repeated = cleanAdjustment({ ...base, offset: 20, opening, keywords: captionKeywords("descifrar ese número de libertad financiera") });
    expect(repeated.notes).toContain("repite lo que se dijo al empezar");
  });

  it("penalises stutters, asking to subscribe and repeated fillers, and rewards a figure with contrast", () => {
    expect(cleanAdjustment({ ...base, text: "un recurso recurso infinito que es dinero" }).notes).toContain("tartamudeo");
    expect(cleanAdjustment({ ...base, text: "lo hizo de de calcular" }).notes).toContain("tartamudeo");
    expect(cleanAdjustment({ ...base, text: "Recuerden suscribirse para llegar a los 3000000." }).notes).toContain("pide suscripción o seguir");
    expect(cleanAdjustment({ ...base, text: "Sí, sí, sí. Hablémoslo en dólares, ¿no?" }).notes).toContain("empieza con muletillas repetidas");
    expect(cleanAdjustment({ ...base, text: "ha perdido el 97 por 100 de su valor en 100 años" }).notes).toContain("cifra con contraste");
    expect(cleanAdjustment({ ...base, text: "perdió el 97 por ciento" }).notes).not.toContain("cifra con contraste");
  });
});

describe("the hook of a conversation with clean starts", () => {
  const RANGE = { start: 100, end: 170 };
  const talk = speech([
    { at: 100.5, text: "Hoy les voy a contar la verdad sobre las inversiones de mi vida." },
    { at: 118, text: "Si todo el mundo piensa que es buena, probablemente no lo sea." },
    { at: 140, text: "Mi tío perdió todo su dinero porque nunca preguntó nada a nadie." },
  ]);
  const signals: HookSignals = { ...talk, contextText: "Si todos piensan que es buena inversión, probablemente no lo sea" };
  afterEach(() => { delete process.env.CLIPS_HOOK_CLEAN; });

  it("never starts in the middle of a sentence, and finds the part of a long sentence that stands alone", () => {
    const found = hookCandidates(RANGE, "talk", signals);
    expect(found.length).toBeGreaterThan(0);
    for (const candidate of found) expect(candidate.notes).not.toContain("empieza a mitad de frase");
    expect(found.some((candidate) => candidate.text.startsWith("Si todo el mundo"))).toBe(true);
  });

  it("with the switch off the old fragments come back", () => {
    process.env.CLIPS_HOOK_CLEAN = "false";
    const found = hookCandidates(RANGE, "talk", signals);
    expect(found.some((candidate) => !/^[A-ZÁÉÍÓÚ¿¡]/.test(candidate.text))).toBe(true);
  });

  it("moves an AI proposal that starts mid-sentence back to the start of the idea, and keeps it first", () => {
    const todo = talk.words.find((word) => word.text === "todo" && word.start > 117)!;
    const best = hookOptions(RANGE, "talk", { ...signals, proposed: { start: todo.start, end: todo.start + 3.2 } }, 1)[0];
    expect(best.kind).toBe("propuesta");
    expect(best.text.startsWith("Si todo el mundo")).toBe(true);
  });

  it("a weak proposal (a fragment near the start) does not win just for being the AI's", () => {
    const fragment = talk.words.find((word) => word.text === "contar")!;
    const options = hookOptions(RANGE, "talk", { ...signals, proposed: { start: fragment.start, end: fragment.start + 2.4 } }, 3);
    expect(options.every((option) => option.kind !== "propuesta" || !option.notes.includes("muy cerca del inicio"))).toBe(true);
  });

  it("does not touch sports and streams", () => {
    const peaks: HookSignals = { ...signals, audioCues: [{ startSeconds: 140, endSeconds: 143, peakSeconds: 141.5, excessDb: 9 }] };
    const on = hookCandidates(RANGE, "sport", peaks);
    process.env.CLIPS_HOOK_CLEAN = "false";
    expect(hookCandidates(RANGE, "sport", peaks)).toEqual(on);
    expect(hookCandidates(RANGE, "stream", peaks)).toEqual(hookCandidates(RANGE, "stream", peaks));
  });

  it("works as before when there are no words with precise times", () => {
    const onlySegments: HookSignals = { segments: talk.segments, contextText: signals.contextText };
    const on = hookCandidates(RANGE, "talk", onlySegments);
    process.env.CLIPS_HOOK_CLEAN = "false";
    expect(hookCandidates(RANGE, "talk", onlySegments)).toEqual(on);
  });
});
