import { describe, expect, it } from "vitest";
import { endingCheck, ENDING_PENALTY } from "./ending";
import type { TimedSegment, TimedWord } from "./select";

const seg = (start: number, end: number, text: string): TimedSegment => ({ start, end, text });
const inputs = (segments: TimedSegment[], words: TimedWord[] | null = null) => ({ segments, words, minSeconds: 20, maxSeconds: 60 });

// A transcript with punctuation (as Deepgram gives it): every other line closes a sentence.
const punctuated = [
  seg(0, 10, "Empiezo contándote lo que pasó aquel año."),
  seg(10, 20, "Nadie creía que fuera posible lograrlo"),
  seg(20, 30, "pero lo hicimos con muy poco dinero."),
  seg(30, 40, "Después todo cambió para siempre."),
  seg(40, 50, "Y ahora te voy a explicar por qué"),
  seg(50, 60, "eso importa más de lo que parece."),
];

describe("revisión del final del clip", () => {
  it("deja igual un clip que termina cerrando la frase", () => {
    expect(endingCheck({ start: 0, end: 30 }, inputs(punctuated))).toEqual({ problem: null, newEnd: null, penalty: 0 });
  });

  it("alarga hasta el cierre cuando la siguiente línea continúa la idea", () => {
    const check = endingCheck({ start: 0, end: 20 }, inputs(punctuated));
    expect(check.problem).toBe("open");
    expect(check.newEnd).toBeGreaterThanOrEqual(30);
    expect(check.newEnd).toBeLessThanOrEqual(30.5);
    expect(check.penalty).toBe(0);
  });

  it("detecta un corte en mitad de una línea y lo lleva al final de esa frase", () => {
    const check = endingCheck({ start: 0, end: 25 }, inputs(punctuated));
    expect(check.problem).toBe("open");
    expect(check.newEnd).toBeGreaterThanOrEqual(30);
  });

  it("retrocede al último cierre si adelante no cabe", () => {
    const check = endingCheck({ start: 0, end: 48 }, { ...inputs(punctuated), maxSeconds: 48 });
    expect(check.problem).toBe("open");
    expect(check.newEnd).toBeGreaterThanOrEqual(40);
    expect(check.newEnd).toBeLessThanOrEqual(40.5);
  });

  it("baja el puntaje cuando no hay cierre cerca", () => {
    const rambling = [
      seg(0, 10, "Y entonces yo pensé que lo mejor era seguir"),
      seg(10, 20, "con todo lo que teníamos entre manos"),
      seg(20, 30, "porque en realidad no había otra salida."),
      seg(30, 40, "para nadie de los que estábamos allí"),
      seg(40, 50, "y aun así seguimos adelante con"),
      seg(50, 60, "lo poco que quedaba de aquello que"),
    ];
    const check = endingCheck({ start: 0, end: 40 }, { ...inputs(rambling), minSeconds: 35, maxSeconds: 41 });
    expect(check).toEqual({ problem: "open", newEnd: null, penalty: ENDING_PENALTY });
  });

  it("una palabra que no puede terminar una frase delata un final abierto", () => {
    const lines = [
      seg(0, 10, "Esto es lo que quería contarte sobre el tema."),
      seg(10, 20, "Sin guía ninguna yo me refiero a lo que es"),
      seg(20, 30, "sin formarte por ningún lado."),
    ];
    const check = endingCheck({ start: 0, end: 20 }, { ...inputs(lines), minSeconds: 15, maxSeconds: 40 });
    expect(check.problem).toBe("open");
    expect(check.newEnd).toBeGreaterThanOrEqual(30);
  });

  it("con palabras precisas, cortar en mitad de una frase se detecta por la falta de pausa", () => {
    const text = "uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis.".split(" ");
    const words: TimedWord[] = text.map((word, index) => ({ text: word, start: index * 1.5, end: index * 1.5 + 1.3 }));
    const segments = [seg(0, 24, text.join(" "))];
    const check = endingCheck({ start: 0, end: 15 }, { segments, words, minSeconds: 10, maxSeconds: 40 });
    expect(check.problem).toBe("open");
    expect(check.newEnd).toBeGreaterThan(23);
  });

  it("no toca un transcript sin datos suficientes", () => {
    expect(endingCheck({ start: 0, end: 20 }, inputs([seg(0, 20, "hola")]))).toEqual({ problem: null, newEnd: null, penalty: 0 });
  });
});

describe("revisión del final: casos que no se tocan", () => {
  it("no marca como abierto un final que cierra con punto aunque la línea siga en la transcripción", () => {
    const lines = [seg(0, 10, "Empiezo contándote lo que pasó."), seg(10, 21, "¡Increíble! Yo la conozco. ¿De dónde?"), seg(21, 30, "Del barrio de siempre.")];
    expect(endingCheck({ start: 0, end: 19 }, { ...inputs(lines), minSeconds: 15, maxSeconds: 40 }).problem).toBeNull();
  });

  it("en un tramo sin ninguna puntuación no se puede juzgar y no se castiga", () => {
    const bare = Array.from({ length: 8 }, (_, index) => seg(index * 10, index * 10 + 10, index % 2 ? "y entonces me contestó cuántos días te vas a quedar" : "porque yo le dije que no"));
    expect(endingCheck({ start: 0, end: 40 }, { ...inputs(bare), minSeconds: 20, maxSeconds: 60 })).toEqual({ problem: null, newEnd: null, penalty: 0 });
  });
});
