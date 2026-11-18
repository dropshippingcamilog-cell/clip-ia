import { describe, expect, it } from "vitest";
import { longestFacelessSeconds, type RenderedFaceObservation } from "./review";

const seen = (...times: number[]): RenderedFaceObservation[] => times.map((t) => ({ t, cx: 0.5, left: 0.4, right: 0.6, score: 0.9 }));
const everyHalfSecond = (from: number, to: number) => Array.from({ length: Math.round((to - from) * 2) + 1 }, (_, index) => from + index * 0.5);

describe("longestFacelessSeconds", () => {
  it("es 0 cuando hay rostro en todas las muestras", () => {
    expect(longestFacelessSeconds({ samples: 20, observations: seen(...everyHalfSecond(0, 9.5)) })).toBe(0);
  });

  it("mide el hueco más largo entre dos avistamientos", () => {
    // Caras de 0 a 6 s y de 14 a 19,5 s: sin cara desde 6,5 hasta 13,5 s (8 s).
    const observations = seen(...everyHalfSecond(0, 6), ...everyHalfSecond(14, 19.5));
    expect(longestFacelessSeconds({ samples: 40, observations })).toBe(7.5);
  });

  it("cuenta el principio y el final del clip sin rostro", () => {
    expect(longestFacelessSeconds({ samples: 20, observations: seen(...everyHalfSecond(4, 9.5)) })).toBe(4);
    expect(longestFacelessSeconds({ samples: 20, observations: seen(...everyHalfSecond(0, 5)) })).toBe(4.5);
  });

  it("no cuenta los tramos de pantalla completa planeados a propósito", () => {
    const observations = seen(...everyHalfSecond(12.5, 19.5));
    // Sin rostro de 0 a 12 s; los primeros 12 s son pantalla completa deliberada.
    expect(longestFacelessSeconds({ samples: 40, observations })).toBe(12.5);
    expect(longestFacelessSeconds({ samples: 40, observations }, [{ start: 0, end: 12.5 }])).toBe(0);
    // Un tramo ignorado en medio solo resta su parte: quedan 3 s antes y 4,5 s después.
    const gap = seen(...everyHalfSecond(0, 2.5), ...everyHalfSecond(12, 19.5));
    expect(longestFacelessSeconds({ samples: 40, observations: gap }, [{ start: 6, end: 7.5 }])).toBe(4.5);
  });

  it("devuelve toda la duración si nunca se vio un rostro y 0 sin muestras", () => {
    expect(longestFacelessSeconds({ samples: 20, observations: [] })).toBe(10);
    expect(longestFacelessSeconds({ samples: 0, observations: [] })).toBe(0);
  });
});
