// The scoreboard of a sports broadcast: a small box with text that stays at the same place (usually a top corner)
// while the game moves. Found once, it is shown in the vertical clip, tells when it is on screen (broadcasts hide it
// during replays) and when its numbers change (a goal, a point).

import { cropKeyPositionAt } from "./crop-path";

export type ScoreboardRect = { x1: number; y1: number; x2: number; y2: number };
export type Span = { start: number; end: number };

/** Per-tile measures of grey frames of one size, accumulated over a clip or a whole video. */
export function createScoreboardTiles(width: number, height: number, tile = 8) {
  const columns = Math.floor(width / tile);
  const rows = Math.floor(height / tile);
  const edges = new Float64Array(columns * rows);
  const change = new Float64Array(columns * rows);
  let frames = 0;
  let previous: Uint8Array | null = null;
  return {
    columns, rows, tile, width, height,
    add(gray: Uint8Array) {
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          let edge = 0;
          let diff = 0;
          let count = 0;
          for (let y = row * tile; y < Math.min(height - 1, (row + 1) * tile); y += 1) {
            for (let x = column * tile; x < Math.min(width - 1, (column + 1) * tile); x += 1) {
              const at = y * width + x;
              edge += Math.abs(gray[at] - gray[at + 1]) + Math.abs(gray[at] - gray[at + width]);
              if (previous) diff += Math.abs(gray[at] - previous[at]);
              count += 1;
            }
          }
          const index = row * columns + column;
          edges[index] += count ? edge / count : 0;
          if (previous) change[index] += count ? diff / count : 0;
        }
      }
      previous = gray;
      frames += 1;
    },
    get frames() { return frames; },
    /** Mean edges and change per tile. */
    stats() {
      return {
        edges: Array.from(edges, (value) => (frames ? value / frames : 0)),
        change: Array.from(change, (value) => (frames > 1 ? value / (frames - 1) : 0)),
      };
    },
  };
}

/**
 * The scoreboard: in the top quarter or bottom sixth, a strip of tiles with a lot of fine detail (digits, names) that
 * barely changes while the rest of the picture does. It is found as rows of such tiles (runs with small gaps) stacked
 * at least two rows high and filled densely, so thin fixed lines (court lines, a frame border) never count.
 * A plausible box: 0.6–12 % of the picture, wider than tall. Fractions of the frame, or null.
 */
export function findScoreboard(tiles: ReturnType<typeof createScoreboardTiles>): ScoreboardRect | null {
  if (tiles.frames < 6) return null;
  const { edges, change } = tiles.stats();
  const sortedChange = [...change].sort((a, b) => a - b);
  const sortedEdges = [...edges].sort((a, b) => a - b);
  const typicalChange = sortedChange[Math.floor(sortedChange.length * 0.6)] || 0;
  const typicalEdges = sortedEdges[Math.floor(sortedEdges.length * 0.5)] || 0;
  const candidate = (row: number, column: number) => {
    const index = row * tiles.columns + column;
    return edges[index] >= Math.max(typicalEdges * 1.6, 6) && change[index] <= Math.max(typicalChange * 0.35, 1.5);
  };
  const minimumRun = Math.max(4, Math.round(tiles.columns * 0.06));
  const bands = [
    { from: 0, to: Math.ceil(tiles.rows * 0.25) },
    { from: Math.floor(tiles.rows * (1 - 1 / 6)), to: tiles.rows },
  ];
  type Box = { top: number; bottom: number; left: number; right: number; filled: number };
  const boxes: Box[] = [];
  for (const band of bands) {
    let open: Box[] = [];
    for (let row = band.from; row < band.to; row += 1) {
      // Runs of candidate tiles along this row, bridging gaps of up to two tiles (spaces between words).
      const runs: Array<{ left: number; right: number; filled: number }> = [];
      let current: { left: number; right: number; filled: number } | null = null;
      let gap = 0;
      for (let column = 0; column < tiles.columns; column += 1) {
        if (candidate(row, column)) {
          if (current) { current.right = column + 1; current.filled += 1; } else current = { left: column, right: column + 1, filled: 1 };
          gap = 0;
        } else if (current && ++gap > 2) { runs.push(current); current = null; gap = 0; }
      }
      if (current) runs.push(current);
      const usable = runs.filter((run) => run.right - run.left >= minimumRun && run.filled >= (run.right - run.left) * 0.5);
      const next: Box[] = [];
      for (const run of usable) {
        const above = open.find((box) => Math.min(box.right, run.right) - Math.max(box.left, run.left) >= (run.right - run.left) * 0.5);
        if (above) {
          above.bottom = row + 1;
          above.left = Math.min(above.left, run.left);
          above.right = Math.max(above.right, run.right);
          above.filled += run.filled;
          next.push(above);
        } else next.push({ top: row, bottom: row + 1, left: run.left, right: run.right, filled: run.filled });
      }
      for (const box of open) if (!next.includes(box)) boxes.push(box);
      open = next;
    }
    boxes.push(...open);
  }
  const plausible = boxes.filter((box) => {
    const rows = box.bottom - box.top;
    const width = (box.right - box.left) / tiles.columns;
    const height = rows / tiles.rows;
    const area = width * height;
    return rows >= 2 && area >= 0.006 && area <= 0.12 && width >= height * 1.6 && box.filled >= (box.right - box.left) * rows * 0.45;
  }).sort((a, b) => b.filled - a.filled);
  const best = plausible[0];
  if (!best) return null;
  return { x1: best.left / tiles.columns, x2: best.right / tiles.columns, y1: best.top / tiles.rows, y2: best.bottom / tiles.rows };
}

/** The scoreboard area of a grey frame, downsampled to a small signature (to compare frames). */
export function scoreboardSignature(gray: Uint8Array, width: number, height: number, rect: ScoreboardRect, size = { columns: 32, rows: 6 }) {
  const signature = new Float32Array(size.columns * size.rows);
  const x0 = rect.x1 * width;
  const y0 = rect.y1 * height;
  const cellWidth = ((rect.x2 - rect.x1) * width) / size.columns;
  const cellHeight = ((rect.y2 - rect.y1) * height) / size.rows;
  for (let row = 0; row < size.rows; row += 1) {
    for (let column = 0; column < size.columns; column += 1) {
      let sum = 0;
      let count = 0;
      for (let y = Math.floor(y0 + row * cellHeight); y < Math.floor(y0 + (row + 1) * cellHeight); y += 1) {
        for (let x = Math.floor(x0 + column * cellWidth); x < Math.floor(x0 + (column + 1) * cellWidth); x += 1) {
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          sum += gray[y * width + x];
          count += 1;
        }
      }
      signature[row * size.columns + column] = count ? sum / count : 0;
    }
  }
  return signature;
}

/** How alike two signatures are (normalised correlation, -1..1). */
export function signatureSimilarity(a: Float32Array, b: Float32Array) {
  let meanA = 0;
  let meanB = 0;
  for (let index = 0; index < a.length; index += 1) { meanA += a[index]; meanB += b[index]; }
  meanA /= a.length;
  meanB /= b.length;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let index = 0; index < a.length; index += 1) {
    cov += (a[index] - meanA) * (b[index] - meanB);
    varA += (a[index] - meanA) ** 2;
    varB += (b[index] - meanB) ** 2;
  }
  return varA > 1e-6 && varB > 1e-6 ? cov / Math.sqrt(varA * varB) : 0;
}

/** Median signature: what the scoreboard usually looks like. */
export function typicalSignature(signatures: Float32Array[]) {
  if (!signatures.length) return null;
  const out = new Float32Array(signatures[0].length);
  for (let index = 0; index < out.length; index += 1) {
    const values = signatures.map((signature) => signature[index]).sort((a, b) => a - b);
    out[index] = values[Math.floor(values.length / 2)];
  }
  return out;
}

/**
 * Times (by sample) when the scoreboard is on screen: most of its box still looks as usual. A new score or the
 * running clock change a few parts of it; a replay or a close-up replaces almost all of it.
 */
export function scoreboardPresence(signatures: Float32Array[], typical: Float32Array, share = 0.6) {
  return signatures.map((signature) => {
    let matching = 0;
    for (let cell = 0; cell < typical.length; cell += 1) if (Math.abs(signature[cell] - typical[cell]) <= 25) matching += 1;
    return matching / typical.length >= share;
  });
}

/** Turns per-sample flags into spans of at least `minimum` seconds. */
export function flagsToSpans(flags: boolean[], times: number[], minimum: number, end: number): Span[] {
  const spans: Span[] = [];
  let start: number | null = null;
  flags.forEach((flag, index) => {
    if (flag && start === null) start = times[index];
    if (!flag && start !== null) { spans.push({ start, end: times[index] }); start = null; }
  });
  if (start !== null) spans.push({ start, end });
  return spans.filter((span) => span.end - span.start >= minimum);
}

/**
 * Replays: the scoreboard disappears for 3–45 seconds between two stretches where it shows (broadcasts hide it
 * while they repeat the play). Spans in the same time base as `times`.
 */
export function replaySpans(present: boolean[], times: number[]): Span[] {
  const absent = flagsToSpans(present.map((value) => !value), times, 3, times[times.length - 1] ?? 0);
  const first = present.indexOf(true);
  const last = present.lastIndexOf(true);
  if (first < 0) return [];
  return absent.filter((span) => span.start > times[first] && span.end <= times[last] && span.end - span.start <= 45);
}

/**
 * Score changes: the scoreboard is on screen, has looked the same for a while, then a few of its fixed parts look
 * different and stay that way (the numbers changed). Parts that change all the time (the game clock) are learned
 * and ignored. Returns the times of the new look.
 */
export function scoreChanges(signatures: Float32Array[], present: boolean[], times: number[], options: { stableBefore?: number; stableAfter?: number } = {}) {
  const before = options.stableBefore ?? 3;
  const after = options.stableAfter ?? 2;
  const visible = signatures.map((signature, index) => ({ signature, index })).filter((item) => present[item.index]);
  if (visible.length < before + after) return [];
  const cells = visible[0].signature.length;
  // How often each cell changes between consecutive visible samples: the clock changes almost every time.
  const flips = new Float32Array(cells);
  for (let index = 1; index < visible.length; index += 1) {
    for (let cell = 0; cell < cells; cell += 1) if (Math.abs(visible[index].signature[cell] - visible[index - 1].signature[cell]) > 12) flips[cell] += 1;
  }
  const steady = Array.from(flips, (count) => count / (visible.length - 1) <= 0.2);
  const differs = (a: Float32Array, b: Float32Array) => {
    let changed = 0;
    for (let cell = 0; cell < cells; cell += 1) if (steady[cell] && Math.abs(a[cell] - b[cell]) > 15) changed += 1;
    return changed >= 2;
  };
  const changes: number[] = [];
  let reference = visible[0].signature;
  let streak = 1;
  for (let position = 1; position < visible.length; position += 1) {
    const current = visible[position].signature;
    if (!differs(current, reference)) { streak += 1; continue; }
    let holds = 0;
    for (let next = position; next < visible.length && holds < after; next += 1) {
      if (differs(visible[next].signature, current)) break;
      holds += 1;
    }
    if (streak >= before && holds >= after) changes.push(times[visible[position].index]);
    reference = current;
    streak = 1;
  }
  return changes;
}

/**
 * The moments of `spans` when the scoreboard is not wholly inside the crop of the camera (keys of the crop's left
 * edge, in source pixels): only then is it worth showing it again at the top. Checked every quarter second; gaps of
 * less than 0.6 s are joined and anything shorter than half a second is ignored.
 */
export function spansOutsideCrop(spans: Span[], rect: ScoreboardRect, crop: { keys: Array<{ t: number; x: number }>; cropWidth: number; sourceWidth: number }, step = 0.25): Span[] {
  const left = rect.x1 * crop.sourceWidth;
  const right = rect.x2 * crop.sourceWidth;
  const times: number[] = [];
  const flags: boolean[] = [];
  for (const span of spans) {
    for (let t = span.start; t <= span.end + 1e-6; t += step) {
      const cropLeft = cropKeyPositionAt(crop.keys, t);
      times.push(t);
      flags.push(!(left >= cropLeft - 6 && right <= cropLeft + crop.cropWidth + 6));
    }
  }
  const raw = flagsToSpans(flags, times, 0, times.length ? times[times.length - 1] + step : 0);
  const joined: Span[] = [];
  for (const span of raw) {
    const last = joined[joined.length - 1];
    if (last && span.start - last.end <= 0.6) last.end = span.end;
    else joined.push({ ...span });
  }
  return joined.filter((span) => span.end - span.start >= 0.5);
}
