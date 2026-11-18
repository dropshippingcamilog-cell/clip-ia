import { describe, expect, it } from "vitest";
import { planPunchIns, punchInZoomExpression } from "./zoom";

/** Words of `sentences`, spoken at 3 words per second one after another. */
function speech(sentences: string[], pause = 0.1) {
  const words: Array<{ start: number; end: number; text: string }> = [];
  let t = 0;
  for (const sentence of sentences) {
    for (const text of sentence.split(" ")) { words.push({ start: t, end: t + 0.3, text }); t += 0.333; }
    t += pause;
  }
  return { words, duration: t };
}

describe("acercamientos automáticos", () => {
  it("hace un solo acercamiento suave en una pausa natural y lo mantiene", () => {
    const { words, duration } = speech(Array.from({ length: 10 }, (_, i) => `Esta es la frase numero ${i} del ejemplo largo.`));
    const spans = planPunchIns(words, duration);
    expect(spans).toHaveLength(1);
    const [span] = spans;
    const word = words.find((item) => Math.abs(item.start - span.start) < 0.002)!;
    const index = words.indexOf(word);
    expect(words[index - 1].text.endsWith(".")).toBe(true);
    expect(Math.abs(span.end - duration)).toBeLessThan(0.002);
  });

  it("mantiene el plano en un monologo sin pausas ni finales de frase", () => {
    const { words, duration } = speech([Array.from({ length: 60 }, (_, i) => `palabra${i}`).join(" ") + "."]);
    expect(planPunchIns(words, duration)).toEqual([]);
  });

  it("no hace nada en clips muy cortos", () => {
    const { words, duration } = speech(["Hola a todos.", "Gracias."]);
    expect(planPunchIns(words, duration)).toEqual([]);
  });

  it("genera un acercamiento suave del 8 por ciento y luego lo mantiene", () => {
    const expression = punchInZoomExpression({ start: 12, end: 30 });
    expect(expression).toContain("if(lt(time,12),1,1+0.08*");
    expect(expression).toContain("(time-12)/0.35");
  });
});
