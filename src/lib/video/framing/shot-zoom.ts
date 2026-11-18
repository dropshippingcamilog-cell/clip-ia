// Acercamiento por toma. Cuando la fuente corta a un plano abierto, la cara del hablante queda diminuta dentro del
// recorte 9:16 (un 14 % del ancho). En esas tomas se acerca la imagen de forma fija durante toda la toma: el cambio
// coincide con el corte de cámara de la fuente, así que no se nota como un zoom, y no hay movimiento extra.

export type ShotZoomSample = {
  t: number;
  /** Followed face in source fractions, or null when no face is followed at this sample. */
  face: { left: number; right: number; cy: number } | null;
  /** Left edge of the 9:16 crop at this moment (source fraction). */
  cropLeft: number;
};
export type ShotZoom = { start: number; end: number; zoom: number; anchorX: number; anchorY: number };

/** Below this share of the crop width a face looks tiny; the zoom brings it up to about `TARGET_FACE_SHARE`. */
const SMALL_FACE_SHARE = 0.2;
const TARGET_FACE_SHARE = 0.26;
/** The source is upscaled already; more than this gets visibly soft. */
const MAX_ZOOM = 1.4;
const MIN_ZOOM = 1.12;
const MIN_SHOT_SECONDS = 1.5;
/** The face must be followed in most of the shot, otherwise nobody knows where to zoom. */
const MIN_FACE_SAMPLES = 0.6;
/** The zoomed picture has to keep the face (and some room around it) inside, wherever it moves in the shot. */
const FACE_ROOM = 0.06;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/**
 * `shotStarts` are the sample indexes where a new camera shot begins (0 included). `cropFraction` is the crop width
 * over the source width; `heightFraction` the crop height over the source height (1 for a full-height crop).
 */
export function planShotZooms(samples: ShotZoomSample[], shotStarts: number[], cropFraction: number, duration: number): ShotZoom[] {
  const zooms: ShotZoom[] = [];
  if (samples.length < 2 || !(cropFraction > 0)) return zooms;
  const starts = [...new Set([0, ...shotStarts])].filter((index) => index < samples.length).sort((a, b) => a - b);
  starts.forEach((from, shotIndex) => {
    const to = starts[shotIndex + 1] ?? samples.length;
    const start = samples[from].t;
    const end = to < samples.length ? samples[to].t : duration;
    if (end - start < MIN_SHOT_SECONDS) return;
    const shot = samples.slice(from, to);
    const withFace = shot.filter((sample) => sample.face);
    if (withFace.length < shot.length * MIN_FACE_SAMPLES) return;
    const share = median(withFace.map((sample) => (sample.face!.right - sample.face!.left) / cropFraction));
    if (!(share > 0) || share >= SMALL_FACE_SHARE) return;
    // Where the face sits inside the crop (0 = left edge, 1 = right edge) and how high in the picture.
    const positions = withFace.map((sample) => ({
      left: (sample.face!.left - sample.cropLeft) / cropFraction,
      right: (sample.face!.right - sample.cropLeft) / cropFraction,
      cy: sample.face!.cy,
    }));
    let zoom = Math.min(MAX_ZOOM, TARGET_FACE_SHARE / share);
    const anchorX = Math.max(0.2, Math.min(0.8, median(positions.map((position) => (position.left + position.right) / 2))));
    const anchorY = Math.max(0.2, Math.min(0.6, median(positions.map((position) => position.cy))));
    // Keep every followed face of the shot inside the zoomed window: a point p stays visible while
    // anchor - anchor/zoom <= p <= anchor + (1 - anchor)/zoom.
    const lowest = Math.min(...positions.map((position) => position.left)) - FACE_ROOM;
    const highest = Math.max(...positions.map((position) => position.right)) + FACE_ROOM;
    if (lowest < anchorX) zoom = Math.min(zoom, anchorX / Math.max(1e-6, anchorX - Math.max(0, lowest)));
    if (highest > anchorX) zoom = Math.min(zoom, (1 - anchorX) / Math.max(1e-6, Math.min(1, highest) - anchorX));
    if (zoom < MIN_ZOOM) return;
    zooms.push({ start, end, zoom: Number(zoom.toFixed(3)), anchorX: Number(anchorX.toFixed(3)), anchorY: Number(anchorY.toFixed(3)) });
  });
  return zooms;
}

/** FFmpeg piecewise expression of a per-shot value over `time`, `fallback` outside every shot. */
export function shotValueExpression(zooms: ShotZoom[], pick: (zoom: ShotZoom) => number, fallback: string) {
  return zooms.reduceRight((rest, zoom) => `if(between(time,${zoom.start.toFixed(3)},${zoom.end.toFixed(3)}),${pick(zoom).toFixed(3)},${rest})`, fallback);
}
