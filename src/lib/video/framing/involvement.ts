// Quién aporta a la escena. Una cara grande que nunca habla en la toma (alguien que mira, escucha o pasa por detrás)
// no debe decidir si el cuadro es una persona, una vista ancha o una pantalla dividida. Cada cara se sigue a lo largo
// de la toma (su «pista»); cada pista se compara solo con las que están en pantalla al mismo tiempo (no con alguien de
// otra toma, que se ve más cerca o con otra luz y mueve más la boca), y la que casi no mueve la boca junto a quien sí
// habla no cuenta.

export type InvolvementFace = { activity: number; score: number };

/** Mean of the highest 35 % of the values: how much someone talks when they do, not how long they stay quiet. */
function topMean(values: number[]) {
  const sorted = [...values].sort((a, b) => b - a);
  const count = Math.max(1, Math.ceil(sorted.length * 0.35));
  return sorted.slice(0, count).reduce((sum, value) => sum + value, 0) / count;
}

/**
 * A test for "does this face take part": its track talks at least `share` (35 %) as much as the track that talks the
 * most among those on screen with it for at least half of its time. A track seen fewer than `minimumSamples` times
 * (a face in a very short shot) says nothing and does not count (the caller always keeps the biggest face of a
 * sample). Faces with a weak detection are left out of the measure. When nobody on screen moves a mouth at all,
 * everybody counts.
 */
export function involvedFaces<T extends InvolvementFace>(frames: T[][], trackOf: Map<T, number>, share = 0.35, minimumSamples = 8): (face: T) => boolean {
  const seen = new Map<number, { values: number[]; first: number; last: number }>();
  frames.forEach((frame, index) => {
    for (const face of frame) {
      if (face.score < 0.67) continue;
      const track = trackOf.get(face);
      if (track === undefined || track < 0) continue;
      const entry = seen.get(track);
      if (entry) { entry.values.push(face.activity); entry.last = index; }
      else seen.set(track, { values: [face.activity], first: index, last: index });
    }
  });
  const tracks = [...seen.entries()].filter(([, entry]) => entry.values.length >= minimumSamples).map(([id, entry]) => ({ id, talk: topMean(entry.values), first: entry.first, last: entry.last }));
  const involved = new Set<number>();
  for (const track of tracks) {
    const length = track.last - track.first + 1;
    let reference = track.talk;
    for (const other of tracks) {
      const together = Math.min(track.last, other.last) - Math.max(track.first, other.first) + 1;
      if (together >= length * 0.5) reference = Math.max(reference, other.talk);
    }
    if (reference <= 0.01 || track.talk >= reference * share) involved.add(track.id);
  }
  return (face: T) => {
    const track = trackOf.get(face);
    return track !== undefined && involved.has(track);
  };
}
