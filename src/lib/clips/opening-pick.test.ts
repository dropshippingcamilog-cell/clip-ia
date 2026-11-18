import { describe, expect, it } from "vitest";
import { buildCutPoints, type TimedSegment } from "./select";
import { openingStrength, openingStrengthAt } from "./opening-strength";
import { pickOpening } from "./opening-pick";
import { standaloneCheck } from "./standalone";

const segs = (...lines: Array<[number, number, string]>): TimedSegment[] => lines.map(([start, end, text]) => ({ start, end, text }));

describe("openingStrength", () => {
  it("scores a plain statement as normal", () => {
    expect(openingStrength("La empresa abrió una nueva oficina en la ciudad.")).toBe(3);
  });

  it("rewards a question, a figure, a strong claim and talking to the viewer", () => {
    expect(openingStrength("¿Sabías que el 90% de la gente comete este error?")).toBeGreaterThanOrEqual(8);
    expect(openingStrength("Why do you always lose the first three minutes?")).toBeGreaterThanOrEqual(7);
    expect(openingStrength("Nadie te cuenta el peor error de tu primer año.")).toBeGreaterThanOrEqual(6);
  });

  it("penalises a greeting, a filler and a sentence that leans on what came before", () => {
    expect(openingStrength("Hola a todos, bienvenidos al canal de hoy.")).toBeLessThan(3);
    expect(openingStrength("Bueno pues eh como les iba diciendo.")).toBeLessThan(3);
    expect(openingStrength("Entonces eso es lo que pasó después.")).toBeLessThan(3);
  });

  it("only reads the first sentence", () => {
    expect(openingStrength("Fue un día normal. ¿Sabías que el 90% lo hace mal?")).toBe(3);
  });

  it("is zero for no words and always inside 0-10", () => {
    expect(openingStrength("")).toBe(0);
    expect(openingStrength("¿Sabías que nunca debes olvidar tu secreto, pero tú siempre lo olvidas 100 veces? Mira esto")).toBeLessThanOrEqual(10);
  });

  it("reads the opening of a clip from its transcript", () => {
    const segments = segs([10, 14, "¿Sabías que el 90% de la gente lo hace mal?"]);
    expect(openingStrengthAt(10, segments)).toBeGreaterThanOrEqual(8);
    expect(openingStrengthAt(60, segments)).toBe(0);
  });
});

describe("pickOpening", () => {
  const minSeconds = 20;

  it("moves a weak start to a clearly stronger sentence just after it", () => {
    const segments = segs(
      [100, 104, "Entonces eso fue lo que pasó con la empresa en aquel momento."],
      [104, 108, "¿Sabías que el 90% de las empresas fracasa por este error?"],
      [108, 140, "Te explico por qué pasa y cómo evitarlo paso a paso con calma."],
    );
    const pick = pickOpening({ start: 100, end: 140 }, { segments, points: buildCutPoints(segments, null), minSeconds });
    expect(pick).not.toBeNull();
    expect(pick!.newStart).toBeGreaterThan(103);
    expect(pick!.newStart).toBeLessThan(104.1);
    expect(pick!.to).toBeGreaterThanOrEqual(6.5);
  });

  it("leaves a clip that already opens well", () => {
    const segments = segs(
      [100, 104, "¿Sabías que el 90% de las empresas fracasa por este error?"],
      [104, 108, "¿Y si te digo que nadie te lo cuenta nunca?"],
      [108, 140, "Te explico por qué pasa y cómo evitarlo."],
    );
    expect(pickOpening({ start: 100, end: 140 }, { segments, points: buildCutPoints(segments, null), minSeconds })).toBeNull();
  });

  it("does not move for a gain that is not clear", () => {
    const segments = segs(
      [100, 104, "La empresa abrió una nueva oficina en la ciudad."],
      [104, 108, "Tiene dos pisos y una terraza grande para todos."],
      [108, 140, "Los empleados llegan temprano cada mañana a trabajar."],
    );
    expect(pickOpening({ start: 100, end: 140 }, { segments, points: buildCutPoints(segments, null), minSeconds })).toBeNull();
  });

  it("does not skip more than 10 seconds or more than a third of the clip", () => {
    const segments = segs(
      [100, 112, "Entonces eso fue lo que pasó con la empresa en aquel momento."],
      [112, 116, "¿Sabías que el 90% de las empresas fracasa por este error?"],
      [116, 150, "Te explico por qué pasa y cómo evitarlo paso a paso."],
    );
    expect(pickOpening({ start: 100, end: 150 }, { segments, points: buildCutPoints(segments, null), minSeconds })).toBeNull();
  });

  it("keeps the clip long enough", () => {
    const segments = segs(
      [100, 104, "Entonces eso fue lo que pasó con la empresa en aquel momento."],
      [104, 108, "¿Sabías que el 90% de las empresas fracasa por este error?"],
      [108, 120, "Te explico por qué pasa."],
    );
    expect(pickOpening({ start: 100, end: 120 }, { segments, points: buildCutPoints(segments, null), minSeconds })).toBeNull();
  });

  it("never starts on a sentence that leans on the past", () => {
    const segments = segs(
      [100, 104, "La empresa abrió una nueva oficina en la ciudad."],
      [104, 108, "Y eso que dijo el jefe no tiene nada de normal ni de común."],
      [108, 140, "Te explico por qué pasa y cómo evitarlo paso a paso con calma."],
    );
    expect(pickOpening({ start: 100, end: 140 }, { segments, points: buildCutPoints(segments, null), minSeconds })).toBeNull();
  });
});

describe("standaloneCheck", () => {
  const maxSeconds = 60;

  it("passes a clip that opens on its own", () => {
    const segments = segs([100, 104, "Hoy te voy a enseñar cómo ahorrar dinero cada mes."], [104, 130, "Primero revisa tus gastos fijos."]);
    expect(standaloneCheck({ start: 100, end: 130 }, { segments, points: buildCutPoints(segments, null), maxSeconds })).toEqual({ problem: null, newStart: null, penalty: 0 });
  });

  it("starts one sentence earlier when the opening points back and that sentence introduces it", () => {
    const segments = segs(
      [90, 96, "Mi mentor me enseñó una regla de inversión que cambió mi vida."],
      [96, 102, "Como te decía, esa regla tiene un solo paso muy sencillo de seguir."],
      [102, 130, "Guarda el diez por ciento de todo lo que ganes siempre."],
    );
    const check = standaloneCheck({ start: 96, end: 130 }, { segments, points: buildCutPoints(segments, null), maxSeconds });
    expect(check.problem).toBe("looks_back");
    expect(check.newStart).toBeGreaterThan(89);
    expect(check.newStart).toBeLessThan(90.1);
    expect(check.penalty).toBe(0);
  });

  it("does not go back to a greeting or into a clip longer than allowed", () => {
    const greetingFirst = segs(
      [90, 96, "Hola a todos, bienvenidos de nuevo al canal de hoy."],
      [96, 102, "Como te decía, esa regla tiene un solo paso muy sencillo de seguir."],
      [102, 130, "Guarda el diez por ciento de todo lo que ganes siempre."],
    );
    const check = standaloneCheck({ start: 96, end: 130 }, { segments: greetingFirst, points: buildCutPoints(greetingFirst, null), maxSeconds });
    expect(check).toEqual({ problem: "looks_back", newStart: null, penalty: 3 });
    const tooLong = standaloneCheck({ start: 96, end: 130 }, { segments: greetingFirst, points: buildCutPoints(greetingFirst, null), maxSeconds: 36 });
    expect(tooLong.newStart).toBeNull();
  });

  it("takes points off a look back it cannot fix, but leaves a plain reference word to the opening check", () => {
    const segments = segs([96, 102, "Como te dije antes, esa regla tiene un solo paso."], [102, 130, "Guarda el diez por ciento de lo que ganes."]);
    expect(standaloneCheck({ start: 96, end: 130 }, { segments, points: buildCutPoints(segments, null), maxSeconds }).penalty).toBe(3);
    const reference = segs([96, 102, "Eso es lo que cambió todo para mí en poco tiempo."], [102, 130, "Guarda el diez por ciento de lo que ganes."]);
    const check = standaloneCheck({ start: 96, end: 130 }, { segments: reference, points: buildCutPoints(reference, null), maxSeconds });
    expect(check.problem).toBe("unintroduced");
    expect(check.penalty).toBe(0);
  });

  it("looks at one sentence at a time when the sentences are short", () => {
    const segments = segs(
      [96, 98, "Frase de relleno número uno del video."],
      [98, 100, "Mi mentor me enseñó una regla de inversión que cambió mi vida."],
      [100, 102, "Como te decía, esa regla tiene un solo paso muy sencillo."],
      [102, 130, "Guarda el diez por ciento de todo lo que ganes siempre."],
    );
    const check = standaloneCheck({ start: 100, end: 130 }, { segments, points: buildCutPoints(segments, null), maxSeconds });
    expect(check.problem).toBe("looks_back");
    expect(check.newStart).toBeGreaterThan(97.9);
    expect(check.newStart).toBeLessThan(98.1);
  });

  it("understands English too", () => {
    const segments = segs(
      [90, 96, "My mentor taught me one investing rule that changed everything."],
      [96, 102, "Like I said, that rule has one simple step you can follow today."],
      [102, 130, "Save ten percent of everything you earn, always."],
    );
    const check = standaloneCheck({ start: 96, end: 130 }, { segments, points: buildCutPoints(segments, null), maxSeconds });
    expect(check.problem).toBe("looks_back");
    expect(check.newStart).toBeLessThan(90.1);
  });
});

describe("openingStrength: words with an accent and look-alike connectors", () => {
  it("a connector that looks like a question word is not a question", () => {
    expect(openingStrength("Como te decía, esa regla tiene un solo paso muy sencillo.")).toBeLessThan(5);
    expect(openingStrength("Que lo hagas bien no significa que lo hagas rápido.")).toBeLessThan(5);
  });

  it("a real question counts, with or without the question mark", () => {
    expect(openingStrength("¿Cómo lo logró en solo tres meses?")).toBeGreaterThanOrEqual(6);
    expect(openingStrength("Sabías que esto lo hace casi todo el mundo")).toBeGreaterThanOrEqual(6);
    expect(openingStrength("Qué pasaría si dejaras de hacerlo")).toBeGreaterThan(3);
  });

  it("talking to the viewer counts also with the accent on tú", () => {
    expect(openingStrength("Tú puedes cambiar esto hoy mismo con calma.")).toBeGreaterThan(3);
  });

  it("a sentence that starts on ahí or allí leans on the past", () => {
    expect(openingStrength("Ahí fue cuando todo empezó a cambiar para siempre.")).toBeLessThan(3);
  });
});

describe("standaloneCheck: accented endings", () => {
  it("sees lo que comenté as a look back", () => {
    const segments = segs(
      [90, 96, "Mi mentor me enseñó una regla de inversión que cambió mi vida."],
      [96, 102, "Lo que comenté antes tiene un solo paso muy sencillo de seguir."],
      [102, 130, "Guarda el diez por ciento de todo lo que ganes siempre."],
    );
    const check = standaloneCheck({ start: 96, end: 130 }, { segments, points: buildCutPoints(segments, null), maxSeconds: 60 });
    expect(check.problem).toBe("looks_back");
    expect(check.newStart).toBeLessThan(90.1);
  });
});
