// Caras estáticas. Un muñeco, un póster o un cuadro a veces se detecta como una cara pequeña y poco segura. A diferencia
// de la mano de ghost-faces.ts (aparece y desaparece), esta «cara» no se mueve nunca ni mueve la boca, y en un clip real
// la cámara la tomó por el hablante durante varios segundos y dejó fuera a la persona que hablaba.
// Aquí se ignoran solo esas: un grupo de detecciones casi idénticas en posición y tamaño, durante varios segundos, menos
// seguras que una cara verdadera, más pequeñas que las caras principales y con la boca siempre quieta.

export type StaticFaceCandidate = { x1: number; y1: number; x2: number; y2: number; score: number; activity: number };

/** Shortest total time a still spot must keep «showing a face» to be taken for an object (seconds). */
export const STATIC_MIN_SECONDS = 4;
/** The still spot must appear in at least this share of the samples. */
export const STATIC_MIN_SHARE = 0.15;
/** A real face is surer than this; the object is not (median of its detections). */
export const STATIC_MAX_SCORE = 0.85;
/** The object is at most this share of the width of the main faces (median over the clip). */
export const STATIC_MAX_WIDTH_SHARE = 0.7;
/** Mouth movement above this counts as speaking; the object may exceed it only in a tiny share of its detections. */
export const STATIC_ACTIVITY = 1;
export const STATIC_MAX_ACTIVE_SHARE = 0.03;

const centreX = (face: StaticFaceCandidate) => (face.x1 + face.x2) / 2;
const centreY = (face: StaticFaceCandidate) => (face.y1 + face.y2) / 2;
const widthOf = (face: StaticFaceCandidate) => face.x2 - face.x1;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

type Cluster<T> = { cx: number; cy: number; width: number; members: Array<{ index: number; face: T }> };

/**
 * The same observations without static objects taken for faces. The faces that stay are the very same objects (callers
 * keep their tracks by identity). `ignored` counts the detections dropped.
 */
export function withoutStaticFaces<T extends StaticFaceCandidate>(frames: T[][], times: number[]): { frames: T[][]; ignored: number } {
  if (frames.length < 8 || times.length < 2) return { frames, ignored: 0 };
  const interval = (times[times.length - 1] - times[0]) / Math.max(1, times.length - 1);

  // Greedy clustering by position and size: a still object lands every time within a hair of the same place.
  const clusters: Array<Cluster<T>> = [];
  frames.forEach((frame, index) => {
    for (const face of frame) {
      const width = widthOf(face);
      if (!(width > 0)) continue;
      const cluster = clusters.find((candidate) => Math.abs(candidate.cx - centreX(face)) <= Math.max(0.004, candidate.width * 0.2)
        && Math.abs(candidate.cy - centreY(face)) <= Math.max(0.006, candidate.width * 0.3)
        && Math.abs(candidate.width - width) <= candidate.width * 0.3);
      if (cluster) cluster.members.push({ index, face });
      else clusters.push({ cx: centreX(face), cy: centreY(face), width, members: [{ index, face }] });
    }
  });

  const mainWidths = frames.flatMap((frame) => (frame.length ? [Math.max(...frame.map(widthOf))] : []));
  const mainWidth = mainWidths.length ? median(mainWidths) : 0;
  const drop = new Set<T>();
  for (const cluster of clusters) {
    const samples = new Set(cluster.members.map((member) => member.index)).size;
    if (samples * interval < STATIC_MIN_SECONDS || samples < frames.length * STATIC_MIN_SHARE) continue;
    const scores = cluster.members.map((member) => member.face.score);
    if (median(scores) >= STATIC_MAX_SCORE) continue;
    if (cluster.width > mainWidth * STATIC_MAX_WIDTH_SHARE) continue;
    const active = cluster.members.filter((member) => member.face.activity > STATIC_ACTIVITY).length;
    if (active / cluster.members.length > STATIC_MAX_ACTIVE_SHARE) continue;
    // Never leave the clip without any face: the object only goes when another, different face exists somewhere.
    const hasOtherFace = clusters.some((other) => other !== cluster && other.members.length >= Math.max(3, cluster.members.length * 0.25) && median(other.members.map((member) => member.face.score)) >= STATIC_MAX_SCORE);
    if (!hasOtherFace) continue;
    cluster.members.forEach((member) => drop.add(member.face));
  }
  if (!drop.size) return { frames, ignored: 0 };
  return { frames: frames.map((frame) => (frame.some((face) => drop.has(face)) ? frame.filter((face) => !drop.has(face)) : frame)), ignored: drop.size };
}
