import { describe, expect, it } from "vitest";
import { chooseHook, hookCandidates, hookLabel, hookOptions, HOOK_MAX_SECONDS, HOOK_MIN_SCORE, manualHook, snapHookToWords, type HookSignals } from "./hook";
import type { TimedSegment, TimedWord } from "@/lib/providers/deepgram";

/** Words of 0.3 s each, one sentence after another with a 0.5 s pause between them. */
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

const RANGE = { start: 100, end: 160 };
const TALK = speech([
  { at: 100.5, text: "Bueno hola a todos y bienvenidos al programa de hoy." },
  { at: 112, text: "Eso es lo que pasa cuando uno trabaja mucho." },
  { at: 125, text: "¿Nadie gana 120 mil euros en tres meses?" },
  { at: 140, text: "Fue un día normal sin nada especial que contar." },
]);

describe("elección del adelanto en una conversación", () => {
  it("prefiere la frase con pregunta, cifra y palabra tajante a una frase corriente o con muletilla", () => {
    const best = chooseHook(RANGE, "talk", { ...TALK });
    expect(best).not.toBeNull();
    expect(best!.text).toContain("120 mil euros");
    expect(best!.kind).toBe("frase");
    expect(best!.notes).toEqual(expect.arrayContaining(["pregunta", "cifra"]));
  });

  it("nunca sale de los dos primeros segundos del clip", () => {
    for (const candidate of hookCandidates(RANGE, "talk", { ...TALK })) expect(candidate.start).toBeGreaterThanOrEqual(RANGE.start + 2 - 1e-6);
  });

  it("un sonido fuerte y lo más repetido de YouTube suben una frase", () => {
    const signals: HookSignals = { ...TALK, audioCues: [{ startSeconds: 140, endSeconds: 143, peakSeconds: 141.5, excessDb: 9 }], heatmap: [{ start: 138, end: 146, value: 1 }] };
    const best = chooseHook(RANGE, "talk", signals)!;
    expect(best.notes).toEqual(expect.arrayContaining(["sonido fuerte"]));
  });

  it("la propuesta de la IA da ventaja a la frase que coincide con ella", () => {
    const plain = speech([
      { at: 110, text: "Esa decisión cambió toda mi vida por completo." },
      { at: 130, text: "Aquella otra decisión cambió toda mi vida entera." },
    ]);
    const proposed = chooseHook(RANGE, "talk", { ...plain, proposed: { start: 130, end: 133 } })!;
    expect(proposed.start).toBeGreaterThanOrEqual(129.9);
    expect(proposed.notes).toEqual(expect.arrayContaining(["propuesta de la IA"]));
  });

  it("usa el tema del clip para desempatar ganchos de fuerza parecida", () => {
    const plain = speech([
      { at: 110, text: "¿Nadie pagó 120 millones por una promesa imposible?" },
      { at: 130, text: "¿Nunca dijo que 80 millones era una locura completa?" },
    ]);
    const best = chooseHook(RANGE, "talk", { ...plain, contextText: "La locura de pagar 80 millones" })!;

    expect(best.start).toBeGreaterThanOrEqual(129.9);
  });

  it("un saludo nunca es el adelanto, aunque parezca una pregunta", () => {
    const small = speech([{ at: 110, text: "¿Qué tal? ¿Qué tal? ¿Todo bien con ustedes hoy?" }, { at: 130, text: "y entonces eso fue lo que hicimos ese día." }]);
    expect(chooseHook(RANGE, "talk", { ...small })).toBeNull();
  });

  it("una línea cortada a medias (sin punto y de pocas palabras) pierde puntos", () => {
    const cut = speech([{ at: 110, text: "Yo soy muy parcero de" }, { at: 130, text: "y entonces eso fue lo que hicimos ese día." }]);
    const found = hookCandidates(RANGE, "talk", { ...cut }).find((candidate) => candidate.text.startsWith("Yo soy"));
    expect(found?.notes ?? ["frase cortada"]).toContain("frase cortada");
  });

  it("la propuesta de la IA se queda aunque tenga poca fuerza en el texto: ella leyó lo que significa", () => {
    const plain = speech([{ at: 110, text: "y entonces eso fue lo que hicimos ese día." }, { at: 130, text: "luego volvimos a casa tranquilamente al final." }]);
    const kept = chooseHook(RANGE, "talk", { ...plain, proposed: { start: 110, end: 113 } });
    expect(kept).not.toBeNull();
    expect(kept!.start).toBeLessThan(113);
  });

  it("solo se cambia por otro momento si es claramente más fuerte (sonido fuerte, pregunta, cifra y lo más repetido)", () => {
    const signals: HookSignals = { ...TALK, proposed: { start: 112, end: 115 }, audioCues: [{ startSeconds: 125, endSeconds: 130, peakSeconds: 127, excessDb: 9 }], heatmap: [{ start: 124, end: 132, value: 1 }] };
    const best = chooseHook(RANGE, "talk", signals)!;
    expect(best.text).toContain("120 mil euros");
    // Without that extra evidence the proposal stays.
    const modest = chooseHook(RANGE, "talk", { ...TALK, proposed: { start: 112, end: 115 } })!;
    expect(modest.start).toBeLessThan(115);
    expect(modest.end).toBeGreaterThan(112);
  });

  it("si nada tiene fuerza no hay adelanto", () => {
    const flat = speech([{ at: 110, text: "y entonces eso fue lo que hicimos ese día." }, { at: 130, text: "luego volvimos a casa tranquilamente al final." }]);
    expect(chooseHook(RANGE, "talk", { ...flat })).toBeNull();
    expect(HOOK_MIN_SCORE).toBeGreaterThan(0.3);
  });

  it("ofrece hasta tres opciones que no se pisan, la mejor primero", () => {
    const options = hookOptions(RANGE, "talk", { ...TALK, audioCues: [{ startSeconds: 112, endSeconds: 115, peakSeconds: 113, excessDb: 8 }] });
    expect(options.length).toBeGreaterThanOrEqual(1);
    expect(options.length).toBeLessThanOrEqual(3);
    for (let index = 1; index < options.length; index += 1) {
      expect(options[index].score).toBeLessThanOrEqual(options[index - 1].score);
      expect(options[index].start >= options[index - 1].end || options[index].end <= options[index - 1].start).toBe(true);
    }
  });
});

describe("elección del adelanto en deportes y streams", () => {
  const COMMENTARY = speech([{ at: 110, text: "Y la pelota llega al area otra vez." }, { at: 135, text: "Gooool de Argelia increible lo que acaba de pasar." }]);

  it("el gol (pico de sonido junto a un cambio de marcador) gana a cualquier frase", () => {
    const best = chooseHook(RANGE, "sport", { ...COMMENTARY, audioCues: [{ startSeconds: 134, endSeconds: 140, peakSeconds: 136, excessDb: 8 }], scoreChanges: [137] })!;
    expect(best.kind).toBe("gol");
    expect(best.start).toBeCloseTo(135, 1);
    expect(best.end).toBeCloseTo(137.7, 1);
    expect(best.notes).toContain("cambia el marcador");
  });

  it("sin marcador, el rugido del público es el pico", () => {
    const best = chooseHook(RANGE, "sport", { ...COMMENTARY, audioCues: [{ startSeconds: 120, endSeconds: 124, peakSeconds: 122, excessDb: 9 }] })!;
    expect(best.kind).toBe("pico");
    expect(best.start).toBeCloseTo(121, 1);
  });

  it("en un stream cuentan el pico y la reacción", () => {
    const best = chooseHook(RANGE, "stream", { ...COMMENTARY, audioCues: [{ startSeconds: 150, endSeconds: 154, peakSeconds: 151, excessDb: 9 }] })!;
    expect(best.kind).toBe("pico");
  });

  it("en conversaciones y retos aprovecha una acción visual ya detectada aunque no sea deporte", () => {
    const best = chooseHook(RANGE, "talk", {
      segments: [],
      actionCues: [{ startSeconds: 130, endSeconds: 133, peakSeconds: 131, strength: 0.95 }],
    });

    expect(best?.kind).toBe("pico");
    expect(best?.notes).toContain("acción visual");
    expect(best?.start).toBeCloseTo(130.25, 2);
  });

  it("usa una risa o reacción sonora fiable como opción de adelanto en contenido general", () => {
    const best = chooseHook(RANGE, "talk", {
      segments: [],
      audioEvents: [{ startSeconds: 140, endSeconds: 143, peakSeconds: 141, label: "laughter", confidence: 0.92 }],
    });

    expect(best?.kind).toBe("pico");
    expect(best?.notes).toContain("laughter");
    expect(best?.start).toBeCloseTo(140.25, 2);
  });

  it("un pico en los dos primeros segundos del clip no sirve", () => {
    const early = hookCandidates(RANGE, "sport", { ...COMMENTARY, audioCues: [{ startSeconds: 100, endSeconds: 102, peakSeconds: 101, excessDb: 9 }] });
    expect(early.find((candidate) => candidate.kind === "pico" && candidate.start < 102)).toBeUndefined();
  });
});

describe("corte limpio", () => {
  const words = speech([{ at: 10, text: "uno dos tres cuatro cinco seis siete ocho nueve diez once doce" }]).words;

  it("empieza un poco antes de la primera palabra y termina un poco después de la última, sin entrar en las vecinas", () => {
    // words 3.. start at 11.2, 11.6, 12.0 ...
    const span = snapHookToWords({ start: 11.65, end: 12.5 }, words);
    expect(span.start).toBeLessThanOrEqual(11.6);
    expect(span.start).toBeGreaterThan(11.6 - 0.06);
    expect(words.some((word) => word.start < span.start && word.end > span.start)).toBe(false);
    expect(words.some((word) => word.start < span.end && word.end > span.end)).toBe(false);
  });

  it("un tramo largo pierde el principio y nunca pasa de 3,2 s", () => {
    const span = snapHookToWords({ start: 10, end: 14.8 }, words);
    expect(span.end - span.start).toBeLessThanOrEqual(HOOK_MAX_SECONDS + 0.2);
    expect(span.end).toBeGreaterThan(14.6);
  });

  it("un tramo corto se alarga con las palabras siguientes hasta 1,5 s", () => {
    const span = snapHookToWords({ start: 10, end: 10.7 }, words);
    expect(span.end - span.start).toBeGreaterThanOrEqual(1.5);
  });

  it("sin palabras con tiempos precisos devuelve el tramo como estaba", () => {
    expect(snapHookToWords({ start: 5, end: 8 }, null)).toEqual({ start: 5, end: 8 });
    expect(snapHookToWords({ start: 5, end: 8 }, words.slice(0, 2))).toEqual({ start: 5, end: 8 });
  });
});

describe("etiqueta y elección a mano", () => {
  it("la etiqueta va en el idioma del clip", () => {
    expect(hookLabel("es")).toBe("ADELANTO");
    expect(hookLabel("en")).toBe("SNEAK PEEK");
    expect(hookLabel("pt-BR")).toBe("PRÉVIA");
    expect(hookLabel(null)).toBe("ADELANTO");
    expect(hookLabel("ja")).toBe("ADELANTO");
  });

  it("puede marcar el adelanto con una frase breve tomada del propio clip", () => {
    expect(hookLabel("es", "Nadie esperaba este resultado tan increíble al final")).toBe("Nadie esperaba este resultado tan");
  });

  it("un adelanto a mano: dentro del clip, de 0,1 a 5 s y no en el primer medio segundo", () => {
    expect(manualHook({ start: 120, end: 123 }, RANGE)).toEqual({ start: 120, end: 123 });
    expect(manualHook({ start: 100.2, end: 103 }, RANGE)).toBeNull();
    expect(manualHook({ start: 120, end: 120.1 }, RANGE)).toEqual({ start: 120, end: 120.1 });
    expect(manualHook({ start: 120, end: 120.09 }, RANGE)).toBeNull();
    expect(manualHook({ start: 120, end: 126 }, RANGE)).toBeNull();
    expect(manualHook({ start: 158, end: 162 }, RANGE)).toBeNull();
    expect(manualHook({ start: Number.NaN, end: 3 }, RANGE)).toBeNull();
  });
});
