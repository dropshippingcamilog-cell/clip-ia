// Caras fantasma. Una mano que se mueve junto a la cara (o un brazo, un hombro) a veces se detecta como una segunda
// cara: más pequeña, con poca seguridad y que aparece y desaparece en ráfagas. Medido en un clip real de una persona
// que gesticula: 18 apariciones en 30 s, siempre en el mismo sitio (donde estaba la mano), de 100 a 140 px frente a
// los 205 px de la cara verdadera, con seguridad de 0,60 a 0,76 frente a 1,00. La cámara se iba hacia esa «cara»
// (hasta 90 px) y volvía: el encuadre temblaba cada vez que movía la mano.
// Aquí se ignoran esas caras, y solo esas: pequeña, poco segura, junto a una cara grande y segura en el mismo
// instante, y que no se queda en su sitio. Una segunda persona de verdad (se queda) sigue contando.

export type GhostCandidate = { x1: number; y1: number; x2: number; y2: number; score: number };

/** The main face of the instant is at least this sure; the ghost is less sure than this. */
export const MAIN_SCORE = 0.9;
export const GHOST_SCORE = 0.8;
/** A ghost is at most this share of the main face's width. */
export const GHOST_WIDTH_SHARE = 0.72;
/** A face that stays in its place for this share of the surrounding seconds is a person, not a ghost. */
export const STAYS_SHARE = 0.6;
/** Seconds looked at on each side of the instant. */
export const STAYS_WINDOW = 1;

const width = (face: GhostCandidate) => face.x2 - face.x1;
const height = (face: GhostCandidate) => face.y2 - face.y1;
const centreX = (face: GhostCandidate) => (face.x1 + face.x2) / 2;
const centreY = (face: GhostCandidate) => (face.y1 + face.y2) / 2;

/** Index of the first sample of the shot each sample belongs to (a cut starts a new shot). */
function shotStartOf(length: number, cuts: Array<number | null | undefined>) {
  const starts: number[] = [];
  let current = 0;
  for (let index = 0; index < length; index += 1) {
    if (index > 0 && cuts[index] != null) current = index;
    starts.push(current);
  }
  return starts;
}

/**
 * The same observations without the ghost faces. Frames without a clear main face are left as they are, and the faces
 * that stay are the very same objects (the callers keep their tracks by identity). `ignored` counts what was dropped.
 */
export function withoutGhostFaces<T extends GhostCandidate>(frames: T[][], times: number[], cuts: Array<number | null | undefined> = []): { frames: T[][]; ignored: number } {
  const shotStart = shotStartOf(frames.length, cuts);
  const shotEnd: number[] = new Array(frames.length);
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    shotEnd[index] = index === frames.length - 1 || shotStart[index + 1] !== shotStart[index] ? index : shotEnd[index + 1];
  }
  const mainOf = (frame: T[]) => frame.reduce<T | null>((best, face) => (!best || height(face) > height(best) ? face : best), null);
  const isCandidate = (face: T, main: T | null) => main !== null && face !== main && main.score >= MAIN_SCORE && face.score < GHOST_SCORE && width(face) <= width(main) * GHOST_WIDTH_SHARE;
  const stays = (face: T, index: number) => {
    let seen = 0;
    let total = 0;
    for (let other = index; other >= shotStart[index] && times[index] - times[other] <= STAYS_WINDOW; other -= 1) { total += 1; if (near(frames[other], face)) seen += 1; }
    for (let other = index + 1; other <= shotEnd[index] && times[other] - times[index] <= STAYS_WINDOW; other += 1) { total += 1; if (near(frames[other], face)) seen += 1; }
    return total > 0 && seen / total >= STAYS_SHARE;
  };
  const near = (frame: T[], face: T) => frame.some((other) => Math.abs(centreX(other) - centreX(face)) <= width(face) * 0.75 && Math.abs(centreY(other) - centreY(face)) <= height(face) * 0.75);
  let ignored = 0;
  const result = frames.map((frame, index) => {
    if (frame.length < 2) return frame;
    const main = mainOf(frame);
    const kept = frame.filter((face) => {
      if (!isCandidate(face, main)) return true;
      if (stays(face, index)) return true;
      ignored += 1;
      return false;
    });
    return kept.length === frame.length ? frame : kept;
  });
  return { frames: ignored ? result : frames, ignored };
}
