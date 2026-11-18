// Finds the borders of a webcam overlay: a straight edge that is there in every sampled frame at the same place,
// while the edges of the game behind it come and go.

export type Rect = { left: number; top: number; right: number; bottom: number };

/** Mean absolute grey difference across a row boundary (between y-1 and y) for columns from..to. */
function rowEdge(gray: Uint8Array, width: number, y: number, from: number, to: number) {
  let sum = 0;
  for (let x = from; x < to; x += 1) sum += Math.abs(gray[y * width + x] - gray[(y - 1) * width + x]);
  return sum / Math.max(1, to - from);
}

/** Same across a column boundary (between x-1 and x) for rows from..to. */
function columnEdge(gray: Uint8Array, width: number, x: number, from: number, to: number) {
  let sum = 0;
  for (let y = from; y < to; y += 1) sum += Math.abs(gray[y * width + x] - gray[y * width + x - 1]);
  return sum / Math.max(1, to - from);
}

/**
 * The line in [from, to) whose edge is strong in every frame (weakest frame counts), or null when no line stands out.
 * `strength(frame, line)` measures the edge in one frame.
 */
function steadyEdge(frames: number, from: number, to: number, strength: (frame: number, line: number) => number) {
  const scores: Array<{ line: number; score: number }> = [];
  for (let line = Math.max(1, from); line < to; line += 1) {
    let weakest = Infinity;
    for (let frame = 0; frame < frames; frame += 1) weakest = Math.min(weakest, strength(frame, line));
    scores.push({ line, score: weakest });
  }
  if (!scores.length) return null;
  const sorted = [...scores].map((item) => item.score).sort((a, b) => a - b);
  const typical = sorted[Math.floor(sorted.length / 2)];
  const best = scores.reduce((top, item) => (item.score > top.score ? item : top));
  // A real border is clearly stronger than the rest of the search range, in all frames.
  return best.score >= Math.max(12, typical * 3) ? best.line : null;
}

/**
 * Borders of the overlay around `face` (pixels of the grey frames). Each side is searched within a few face sizes;
 * a side with no steady edge stays where `fallback` puts it.
 */
export function findOverlayEdges(grays: Uint8Array[], width: number, height: number, face: Rect, fallback: Rect): Rect {
  const faceWidth = face.right - face.left;
  const faceHeight = face.bottom - face.top;
  const reach = Math.max(faceWidth, faceHeight) * 3;
  const left = Math.max(1, Math.round(face.left - reach));
  const right = Math.min(width - 1, Math.round(face.right + reach));
  const top = Math.max(1, Math.round(face.top - reach));
  const bottom = Math.min(height - 1, Math.round(face.bottom + reach));
  const spanX = [Math.round(face.left), Math.round(face.right)] as const;
  const spanY = [Math.round(face.top), Math.round(face.bottom)] as const;
  const frames = grays.length;
  // Search outward from the face only, so the face's own outline never counts as a border.
  const edgeTop = steadyEdge(frames, top, Math.round(face.top - faceHeight * 0.3), (frame, y) => rowEdge(grays[frame], width, y, spanX[0], spanX[1]));
  const edgeBottom = steadyEdge(frames, Math.round(face.bottom + faceHeight * 0.3), bottom, (frame, y) => rowEdge(grays[frame], width, y, spanX[0], spanX[1]));
  const edgeLeft = steadyEdge(frames, left, Math.round(face.left - faceWidth * 0.3), (frame, x) => columnEdge(grays[frame], width, x, spanY[0], spanY[1]));
  const edgeRight = steadyEdge(frames, Math.round(face.right + faceWidth * 0.3), right, (frame, x) => columnEdge(grays[frame], width, x, spanY[0], spanY[1]));
  return {
    left: edgeLeft ?? fallback.left,
    top: edgeTop ?? fallback.top,
    right: edgeRight ?? fallback.right,
    bottom: edgeBottom ?? fallback.bottom,
  };
}

/** Largest rectangle of the given aspect inside `area`, as close to centred on (cx, cy) as the area allows. */
export function fitAspectInside(area: Rect, aspect: number, cx: number, cy: number): Rect {
  const areaWidth = area.right - area.left;
  const areaHeight = area.bottom - area.top;
  const width = Math.min(areaWidth, areaHeight * aspect);
  const height = width / aspect;
  const left = Math.max(area.left, Math.min(area.right - width, cx - width / 2));
  const top = Math.max(area.top, Math.min(area.bottom - height, cy - height / 2));
  return { left, top, right: left + width, bottom: top + height };
}
