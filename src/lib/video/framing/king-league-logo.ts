import type { ClipScan } from "@/lib/video/tracking/clip-scan";

export type KingLeagueLogoAnchor = "top-left" | "top-right";

/** Pick one steady upper corner for the full clip, avoiding faces and visually busy score/graphics regions. */
export function planKingLeagueLogoAnchor(scan: Pick<ClipScan, "faces" | "tiles"> | null): KingLeagueLogoAnchor {
  if (!scan) return "top-left";
  const candidates: Array<{ anchor: KingLeagueLogoAnchor; x1: number; x2: number }> = [
    { anchor: "top-left", x1: 0.025, x2: 0.25 },
    { anchor: "top-right", x1: 0.75, x2: 0.975 },
  ];
  const score = (candidate: typeof candidates[number]) => {
    const { tiles } = scan;
    let edge = 0;
    let change = 0;
    let count = 0;
    if (tiles.columns > 0 && tiles.rows > 0 && tiles.edges.length === tiles.columns * tiles.rows) {
      for (let row = 0; row < Math.max(1, Math.ceil(tiles.rows * 0.19)); row += 1) {
        for (let column = 0; column < tiles.columns; column += 1) {
          const x = (column + 0.5) / tiles.columns;
          if (x < candidate.x1 || x > candidate.x2) continue;
          const index = row * tiles.columns + column;
          edge += tiles.edges[index] ?? 0;
          change += tiles.change[index] ?? 0;
          count += 1;
        }
      }
    }
    const visualBusy = count ? edge / count + change / count * 0.7 : 0;
    let faceRisk = 0;
    for (const faces of scan.faces) {
      for (const face of faces) {
        if (face.y1 > 0.24) continue;
        const overlap = Math.max(0, Math.min(candidate.x2, face.x2) - Math.max(candidate.x1, face.x1));
        if (overlap > 0) faceRisk += overlap * Math.max(0.2, Math.min(1, face.score)) * 30;
      }
    }
    return visualBusy + faceRisk;
  };
  return score(candidates[0]) <= score(candidates[1]) ? "top-left" : "top-right";
}
