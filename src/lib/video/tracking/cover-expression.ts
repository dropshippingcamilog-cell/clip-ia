// Qué tan buen momento de expresión es un cuadro para la portada. La elección del cuadro ya mide cara grande, nitidez, ojos
// abiertos, boca en movimiento y voz fuerte (thumbnail-moments). Aquí se suman cuatro cosas que salen del mismo escaneo del
// clip, sin modelos nuevos ni costo:
//  - ojos más abiertos que lo normal del clip (sorpresa),
//  - una reacción en curso: boca moviéndose y voz fuerte durante casi un segundo, no un destello suelto,
//  - cuadros pegados a un corte, que suelen mostrar una transición,
//  - cuadros movidos: cambio fuerte de imagen o una cara que se desplaza mucho entre un cuadro y el siguiente (borroso).
// Cada factor ronda 1 y el resultado multiplica el puntaje del cuadro. Se apaga con COVER_EXPRESSION=false.

/** Samples on each side that make "around this frame" (about half a second at 8 samples a second). */
const WINDOW = 3;

export type ExpressionSeries = {
  /** Open-eyes measure per sample (null where there is no face). */
  eyes: Array<number | null>;
  /** Mouth movement per sample (null when it could not be measured). */
  lips: Array<number | null>;
  /** Voice loudness per sample as a share of the clip's loud level (null without audio). */
  voice: Array<number | null>;
  /** Main face per sample in picture pixels: centre and height (null where there is none). */
  faces: Array<{ x: number; y: number; height: number } | null>;
  /** Picture change against the previous sample, and whether the sample follows a cut. */
  change: Array<number | null>;
  jumps: boolean[];
  usualEyes: number;
  usualChange: number;
};

const mean = (values: Array<number | null | undefined>) => {
  const present = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return present.length ? present.reduce((sum, value) => sum + value, 0) / present.length : null;
};
const around = <T,>(series: T[], index: number) => series.slice(Math.max(0, index - WINDOW), index + WINDOW + 1);

/** The factor (about 1) for the sample at `index`. */
export function expressionAt(index: number, series: ExpressionSeries): number {
  let factor = 1;

  const eyes = series.eyes[index];
  if (typeof eyes === "number") {
    const relative = eyes / Math.max(0.01, series.usualEyes);
    if (relative >= 1.3) factor *= 1.15;
    else if (relative >= 1.15) factor *= 1.08;
  }

  const lips = mean(around(series.lips, index));
  const voice = mean(around(series.voice, index));
  if (lips !== null && lips >= 2 && lips <= 14 && voice !== null && voice >= 0.6) factor *= 1.1;

  // A cut in this sample or its neighbours: the picture is in transition.
  if (series.jumps.slice(Math.max(0, index - 1), index + 2).some(Boolean)) factor *= 0.5;

  const change = series.change[index];
  if (typeof change === "number" && change > 8 && change > series.usualChange * 2.5) factor *= 0.75;

  const before = series.faces[index - 1];
  const after = series.faces[index + 1];
  const here = series.faces[index];
  if (before && after && here) {
    const drift = Math.hypot(after.x - before.x, after.y - before.y) / Math.max(1, here.height);
    if (drift > 0.7) factor *= 0.65;
    else if (drift > 0.35) factor *= 0.8;
  }

  return Math.max(0.3, Math.min(1.5, factor));
}

/** The middle value of the numbers that are there; `fallback` when none. */
export function medianOf(values: Array<number | null | undefined>, fallback: number) {
  const present = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value)).sort((a, b) => a - b);
  return present.length ? present[Math.floor(present.length / 2)] : fallback;
}
