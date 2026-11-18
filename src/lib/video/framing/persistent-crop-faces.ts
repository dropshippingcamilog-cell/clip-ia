/**
 * Prefer faces seen in several samples of the same camera shot. A passer-by or a detector blip can be large enough
 * to pull a still crop away from its subject; when there is no persistent face, keep the original observations.
 */
export function preferPersistentCropFaces<T extends { left: number; right: number }>(frames: T[][], sourceWidth: number): T[] {
  const frameCount = frames.length;
  if (frameCount < 2 || !Number.isFinite(sourceWidth) || sourceWidth <= 0) return frames.flat();

  type Member = { frame: number; face: T; center: number };
  type Cluster = { members: Member[]; center: number };
  const clusters: Cluster[] = [];
  const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const radius = sourceWidth * 0.075;

  frames.forEach((faces, frame) => {
    for (const face of faces) {
      if (!Number.isFinite(face.left) || !Number.isFinite(face.right) || face.right <= face.left) continue;
      const center = (face.left + face.right) / 2;
      const nearest = clusters
        .filter((cluster) => !cluster.members.some((member) => member.frame === frame))
        .map((cluster) => ({ cluster, distance: Math.abs(cluster.center - center) }))
        .filter((item) => item.distance <= radius)
        .sort((a, b) => a.distance - b.distance)[0]?.cluster;
      const member = { frame, face, center };
      if (nearest) {
        nearest.members.push(member);
        nearest.center = median(nearest.members.map((item) => item.center));
      } else clusters.push({ members: [member], center });
    }
  });

  const minimumFrames = Math.max(2, Math.ceil(frameCount * 0.4));
  const persistent = new Set(clusters.filter((cluster) => new Set(cluster.members.map((member) => member.frame)).size >= minimumFrames));
  if (!persistent.size) return frames.flat();
  return clusters.filter((cluster) => persistent.has(cluster)).flatMap((cluster) => cluster.members.map((member) => member.face));
}
