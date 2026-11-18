// Tramos largos sin ninguna cara (gráficos a pantalla completa, tarjetas con texto, metraje sin personas). Un recorte
// vertical fijo los corta por los lados, así que ahí conviene enseñar el cuadro completo con bandas.

export type FacelessFace = { score: number };
export type FacelessSpan = { start: number; end: number };

const MIN_FACE_SCORE = 0.6;
/** Una cara suelta dentro del tramo (falso positivo en un gráfico) no lo interrumpe si dura menos que esto. */
const BLIP_SECONDS = 0.7;

/**
 * Tramos de al menos `minSeconds` sin una cara fiable. Detecciones sueltas de menos de `BLIP_SECONDS` no cuentan.
 */
export function facelessStretches(faces: FacelessFace[][], times: number[], minSeconds = 3): FacelessSpan[] {
  if (faces.length < 2 || times.length !== faces.length) return [];
  const interval = (times[times.length - 1] - times[0]) / (times.length - 1);
  if (!(interval > 0)) return [];
  const present = faces.map((frame) => frame.some((face) => face.score >= MIN_FACE_SCORE));
  // Quita las caras sueltas: un grupo de muestras con cara más corto que BLIP_SECONDS entre dos tramos sin cara.
  const blipSamples = Math.max(1, Math.round(BLIP_SECONDS / interval));
  const cleaned = [...present];
  let index = 0;
  while (index < cleaned.length) {
    if (!cleaned[index]) { index += 1; continue; }
    let end = index;
    while (end + 1 < cleaned.length && cleaned[end + 1]) end += 1;
    const before = index > 0 && !present[index - 1];
    const after = end + 1 < cleaned.length && !present[end + 1];
    if (before && after && end - index + 1 <= blipSamples) for (let at = index; at <= end; at += 1) cleaned[at] = false;
    index = end + 1;
  }
  const spans: FacelessSpan[] = [];
  let from = -1;
  for (let at = 0; at <= cleaned.length; at += 1) {
    const empty = at < cleaned.length && !cleaned[at];
    if (empty && from < 0) from = at;
    if (!empty && from >= 0) {
      const start = times[from];
      const end = at < times.length ? times[at] : times[times.length - 1] + interval;
      if (end - start >= minSeconds) spans.push({ start, end });
      from = -1;
    }
  }
  return spans;
}
