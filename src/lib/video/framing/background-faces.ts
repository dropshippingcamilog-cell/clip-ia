// Una cara pequeña del fondo que mueve la boca de vez en cuando no es quien habla. Medido en un clip real: una mujer
// sentada atrás, con la mano sobre la cara, daba un «movimiento de boca» de 13 a 29 (lo normal para hablar pasa de
// 4,2), y era la única cara por encima del umbral: la cámara se quedó en ella toda la toma y dejó fuera de cuadro a
// la persona de perfil que hablaba, cuya boca casi no se mide. Una cara así solo cuenta como quien habla si lo
// demuestra: mueve la boca en una parte sostenida del tiempo que se habla.

export type BackgroundFace = { activity: number; score: number; x1: number; x2: number; y1: number; y2: number };

/** A face this much smaller than the biggest one in the same shot (square root of the area) is a background face. */
export const BACKGROUND_SCALE = 0.5;
/** The share of the speaking time a background face must move its mouth to count as the speaker. */
export const BACKGROUND_ACTIVE_SHARE = 0.35;
/** The mouth movement from which the speaker detector counts a face as talking. */
export const TALKING_ACTIVITY = 4.2;
/**
 * A face narrower than this share of the picture is too far away to read its mouth: a few pixels move at random and the
 * measure jumps (a face of 40 px in a 1920 px video gave 6 to 10 while the near speaker gave 0). Only applied to faces that
 * are also much smaller than the biggest one of the same frame, so a scene where everybody is far keeps its evidence.
 */
export const UNMEASURABLE_WIDTH = 0.028;
/** A track seen fewer times than this says nothing. */
const MINIMUM_SAMPLES = 6;

const area = (face: BackgroundFace) => Math.max(0, (face.x2 - face.x1) * (face.y2 - face.y1));

/** Samples where someone speaks, from the speech intervals of the transcript (null when there are none: always). */
function speaking(times: number[], intervals: Array<{ start: number; end: number }>) {
  if (!intervals.length) return times.map(() => true);
  return times.map((time) => intervals.some((item) => time >= item.start - 0.14 && time <= item.end + 0.14));
}

/**
 * The tracks that are small faces behind the main ones and do not move the mouth in at least 35 % of the time that
 * is spoken. Their mouth movement is not evidence of speech (a hand on the face, a laugh, someone eating).
 */
export function unprovenBackgroundTracks<T extends BackgroundFace>(frames: T[][], trackOf: Map<T, number>, times: number[], speech: Array<{ start: number; end: number }> = []): Set<number> {
  const talking = speaking(times, speech);
  const stats = new Map<number, { seen: number; scale: number; spoken: number; active: number }>();
  frames.forEach((frame, index) => {
    const largest = Math.max(0, ...frame.filter((face) => face.score >= 0.67).map(area));
    for (const face of frame) {
      const track = trackOf.get(face);
      if (track === undefined || track < 0 || face.score < 0.67 || largest <= 0) continue;
      const entry = stats.get(track) ?? { seen: 0, scale: 0, spoken: 0, active: 0 };
      entry.seen += 1;
      entry.scale += Math.sqrt(area(face) / largest);
      if (talking[index]) {
        entry.spoken += 1;
        if (face.activity >= TALKING_ACTIVITY) entry.active += 1;
      }
      stats.set(track, entry);
    }
  });
  const unproven = new Set<number>();
  for (const [track, entry] of stats) {
    if (entry.seen < MINIMUM_SAMPLES || entry.spoken === 0) continue;
    if (entry.scale / entry.seen < BACKGROUND_SCALE && entry.active / entry.spoken < BACKGROUND_ACTIVE_SHARE) unproven.add(track);
  }
  return unproven;
}

/** Whether the face is so far behind the biggest one of its frame that its mouth cannot be measured. */
function unmeasurable(face: BackgroundFace, largest: number): boolean {
  return largest > 0 && face.score >= 0.67 && face.x2 - face.x1 < UNMEASURABLE_WIDTH && Math.sqrt(area(face) / largest) < BACKGROUND_SCALE;
}

/** The same observations with the mouth movement of the unproven background faces (and of the unmeasurable ones) set to zero. */
export function withoutBackgroundActivity<T extends BackgroundFace>(frames: T[][], trackOf: Map<T, number>, times: number[], speech: Array<{ start: number; end: number }> = []): { frames: T[][]; muted: number } {
  const unproven = unprovenBackgroundTracks(frames, trackOf, times, speech);
  const muted = new Map<T, T>();
  const result = frames.map((frame) => {
    const largest = Math.max(0, ...frame.filter((face) => face.score >= 0.67).map(area));
    return frame.map((face) => {
      const track = trackOf.get(face);
      const silenced = (track !== undefined && unproven.has(track)) || unmeasurable(face, largest);
      if (!silenced || face.activity === 0) return face;
      const copy = { ...face, activity: 0 };
      muted.set(copy, face);
      return copy;
    });
  });
  if (!unproven.size && !muted.size) return { frames, muted: 0 };
  // The copies keep the track of the original faces.
  for (const [copy, original] of muted) trackOf.set(copy, trackOf.get(original)!);
  return { frames: result, muted: unproven.size };
}
