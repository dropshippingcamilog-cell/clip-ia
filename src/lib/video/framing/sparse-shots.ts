// Tomas con caras sueltas. En metraje de acción o de archivo (muchos cortes, gente de espaldas, caras que aparecen un
// cuarto de segundo) el detector encuentra una cara aquí y otra allá, y la cámara corre detrás de cada una: un lado,
// el otro, y vuelta. En esas tomas no hay a quién seguir, así que la cámara se queda quieta toda la toma, en el sitio
// donde más se vieron caras (o donde estaba, si no se vio ninguna).

export type SparseShotSample = { t: number; cx: number };

/** A shot counts as sparse when a face shows in fewer than this share of its samples. */
const SPARSE_FACE_SHARE = 0.5;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/**
 * `faceCentres[i]` is the centre of the face detected at sample i (source fraction) or null; `cuts[i] != null` marks
 * the first sample of a new camera shot. Returns the path with every sparse shot held at one place, and the mask of
 * the samples that belong to a sparse shot (the caller must not pull those back to a face).
 */
export function steadySparseShots(path: SparseShotSample[], faceCentres: Array<number | null>, cuts: Array<number | null | undefined>): { path: SparseShotSample[]; sparse: boolean[] } {
  const sparse = path.map(() => false);
  if (path.length < 2 || faceCentres.length !== path.length) return { path, sparse };
  const starts = [0];
  for (let index = 1; index < path.length; index += 1) if (cuts[index] != null) starts.push(index);
  const result = path.map((sample) => ({ ...sample }));
  starts.forEach((from, shotIndex) => {
    const to = starts[shotIndex + 1] ?? path.length;
    const centres = faceCentres.slice(from, to).filter((value): value is number => value !== null);
    if (centres.length >= (to - from) * SPARSE_FACE_SHARE) return;
    const place = centres.length >= 2 ? median(centres) : result[from].cx;
    for (let index = from; index < to; index += 1) {
      result[index].cx = place;
      sparse[index] = true;
    }
  });
  return { path: result, sparse };
}
