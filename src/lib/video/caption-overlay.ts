/** Small image-only check for subtitle-shaped text in the lower part of a frame. */
export type CaptionRegion = { x: number; y: number; width: number; height: number };
export type CaptionTimeSpan = { start: number; end: number };
export type CaptionFrameSignal = { baseline: number; signature: string; region?: CaptionRegion } | null;
export type EmbeddedCaptionEvidence = { confidence: number; coverage: number; samples: number; region?: CaptionRegion; spans?: CaptionTimeSpan[] };

const FRAME_WIDTH = 320;
const FRAME_HEIGHT = 240;

/**
 * Looks for a compact, text-like run of bright shapes in the usual subtitle band. Geometry is only candidate evidence,
 * not OCR; suppression also requires a stable baseline and changing text-like shapes across multiple frames.
 */
export function captionFrameSignal(frame: Uint8Array, sourceWidth: number, sourceHeight: number): CaptionFrameSignal {
  if (frame.length < FRAME_WIDTH * FRAME_HEIGHT * 3 || sourceWidth <= 0 || sourceHeight <= 0) return null;
  const activeWidth = sourceWidth / sourceHeight > FRAME_WIDTH / FRAME_HEIGHT
    ? FRAME_WIDTH
    : Math.max(1, Math.round(FRAME_HEIGHT * sourceWidth / sourceHeight));
  const activeHeight = sourceWidth / sourceHeight > FRAME_WIDTH / FRAME_HEIGHT
    ? Math.max(1, Math.round(FRAME_WIDTH * sourceHeight / sourceWidth))
    : FRAME_HEIGHT;
  const xOffset = Math.floor((FRAME_WIDTH - activeWidth) / 2);
  const yOffset = Math.floor((FRAME_HEIGHT - activeHeight) / 2);
  const left = xOffset + Math.floor(activeWidth * 0.08);
  const right = xOffset + Math.ceil(activeWidth * 0.92);
  const top = yOffset + Math.floor(activeHeight * 0.7);
  const bottom = Math.min(FRAME_HEIGHT - 1, yOffset + Math.floor(activeHeight * 0.98));
  const mask = new Uint8Array(FRAME_WIDTH * FRAME_HEIGHT);
  const lumaAt = (x: number, y: number) => {
    const offset = (y * FRAME_WIDTH + x) * 3;
    return (frame[offset] * 77 + frame[offset + 1] * 150 + frame[offset + 2] * 29) >> 8;
  };

  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const luma = lumaAt(x, y);
      if (luma < 188) continue;
      // Outline or shadow contrast rejects broad bright surfaces such as a white shirt or a lit field.
      if (Math.abs(luma - lumaAt(Math.max(left, x - 1), y)) < 38
        && Math.abs(luma - lumaAt(Math.min(right - 1, x + 1), y)) < 38
        && Math.abs(luma - lumaAt(x, Math.max(top, y - 1))) < 38
        && Math.abs(luma - lumaAt(x, Math.min(bottom, y + 1))) < 38) continue;
      mask[y * FRAME_WIDTH + x] = 1;
    }
  }

  const visited = new Uint8Array(FRAME_WIDTH * FRAME_HEIGHT);
  const queue = new Int32Array(420);
  const components: Array<{ x1: number; x2: number; y1: number; y2: number; area: number }> = [];
  for (let y = top; y <= bottom; y += 1) for (let x = left; x < right; x += 1) {
    const initial = y * FRAME_WIDTH + x;
    if (!mask[initial] || visited[initial]) continue;
    let head = 0;
    let tail = 0;
    let x1 = x; let x2 = x; let y1 = y; let y2 = y; let area = 0;
    queue[tail++] = initial;
    visited[initial] = 1;
    while (head < tail) {
      const at = queue[head++];
      const px = at % FRAME_WIDTH;
      const py = Math.floor(at / FRAME_WIDTH);
      x1 = Math.min(x1, px); x2 = Math.max(x2, px); y1 = Math.min(y1, py); y2 = Math.max(y2, py); area += 1;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        if (!dx && !dy) continue;
        const nx = px + dx; const ny = py + dy;
        if (nx < left || nx >= right || ny < top || ny > bottom) continue;
        const next = ny * FRAME_WIDTH + nx;
        if (mask[next] && !visited[next]) {
          visited[next] = 1;
          if (tail < queue.length) queue[tail++] = next;
        }
      }
    }
    const width = x2 - x1 + 1;
    const height = y2 - y1 + 1;
    if (tail !== area || area < 2 || area > 150 || width < 2 || width > Math.min(34, activeWidth * 0.12) || height < 2 || height > 16) continue;
    components.push({ x1, x2, y1, y2, area });
  }

  if (components.length < 4) return null;
  components.sort((a, b) => (a.y1 + a.y2) - (b.y1 + b.y2) || a.x1 - b.x1);
  const lines: Array<{ items: typeof components; centerY: number }> = [];
  for (const component of components) {
    const centerY = (component.y1 + component.y2) / 2;
    const line = lines.find((candidate) => Math.abs(candidate.centerY - centerY) <= 5.5);
    if (line) {
      line.items.push(component);
      line.centerY = line.items.reduce((sum, item) => sum + (item.y1 + item.y2) / 2, 0) / line.items.length;
    } else lines.push({ items: [component], centerY });
  }
  const textLines = lines.filter((line) => {
    const left = Math.min(...line.items.map((item) => item.x1));
    const right = Math.max(...line.items.map((item) => item.x2));
    const top = Math.min(...line.items.map((item) => item.y1));
    const bottom = Math.max(...line.items.map((item) => item.y2));
    const span = right - left + 1;
    const baseline = (bottom - yOffset) / activeHeight;
    const glyphDensity = line.items.length / span;
    // A line that starts at the very top of the broad scan band or contains only a few scattered edges
    // is more likely to be hands, tableware or scenery than readable subtitles.
    return line.items.length >= 6
      && baseline >= 0.78
      && span >= Math.max(30, activeWidth * 0.15)
      && glyphDensity >= 0.09
      && glyphDensity <= 0.45
      && bottom - top + 1 <= 16;
  }).sort((a, b) => a.centerY - b.centerY).slice(-2);
  const used = textLines.flatMap((line) => line.items);
  if (!textLines.length || used.length < 4) return null;
  const baseline = Math.max(...used.map((item) => item.y2));
  const region = {
    x: (Math.min(...used.map((item) => item.x1)) - xOffset) / activeWidth,
    y: (Math.min(...used.map((item) => item.y1)) - yOffset) / activeHeight,
    width: (Math.max(...used.map((item) => item.x2)) - Math.min(...used.map((item) => item.x1)) + 1) / activeWidth,
    height: (Math.max(...used.map((item) => item.y2)) - Math.min(...used.map((item) => item.y1)) + 1) / activeHeight,
  };
  const signature = used
    .sort((a, b) => a.x1 - b.x1)
    .map((item) => `${Math.round(((item.x1 + item.x2) / 2 - xOffset) / activeWidth * 24)}:${Math.round((item.x2 - item.x1 + 1) / activeWidth * 100)}:${Math.round((item.y2 - item.y1 + 1) / activeHeight * 24)}`)
    .join("|");
  return { baseline: (baseline - yOffset) / activeHeight, signature, region };
}

/** Requires repeated, horizontally stable text and changing glyph shapes across samples; a static lower-third is not enough. */
export function summarizeEmbeddedCaptionSignals(signals: CaptionFrameSignal[], sampleIntervalSeconds = 1): EmbeddedCaptionEvidence {
  const positives = signals.flatMap((signal, index) => signal ? [{ ...signal, index }] : []);
  const coverage = signals.length ? positives.length / signals.length : 0;
  if (signals.length < 12 || positives.length < 8 || coverage < 0.18) return { confidence: 0, coverage, samples: signals.length };

  const baselineMatches = positives.map((signal) => positives.filter((other) => Math.abs(other.baseline - signal.baseline) <= 0.025).length);
  const stablePosition = Math.max(...baselineMatches) / positives.length;
  const stableAnchor = positives[baselineMatches.indexOf(Math.max(...baselineMatches))];
  const stableSignals = positives.filter((signal) => Math.abs(signal.baseline - stableAnchor.baseline) <= 0.025 && signal.region);
  const signatures = new Set(positives.map((signal) => signal.signature));
  let changes = 0;
  for (let index = 1; index < positives.length; index += 1) {
    if (positives[index].index - positives[index - 1].index <= 2 && positives[index].signature !== positives[index - 1].signature) changes += 1;
  }
  const variation = Math.min(1, signatures.size / 3, changes / 2);
  const persistence = Math.min(1, coverage / 0.3);
  const confidence = stablePosition >= 0.65 && variation >= 0.5 ? persistence * stablePosition * variation : 0;
  const regions = stableSignals.flatMap((signal) => signal.region ? [signal.region] : []);
  const region = regions.length ? {
    x: Math.min(...regions.map((item) => item.x)),
    y: Math.min(...regions.map((item) => item.y)),
    width: Math.max(...regions.map((item) => item.x + item.width)) - Math.min(...regions.map((item) => item.x)),
    height: Math.max(...regions.map((item) => item.y + item.height)) - Math.min(...regions.map((item) => item.y)),
  } : undefined;
  const interval = Number.isFinite(sampleIntervalSeconds) && sampleIntervalSeconds > 0 ? sampleIntervalSeconds : 1;
  const maxGap = Math.max(1, Math.ceil(0.8 / interval));
  const captionIndexes = stableSignals.map((signal) => signal.index);
  const spans: Array<{ start: number; end: number }> = [];
  let groupStart: number | null = null;
  let previous = -1;
  let groupSamples = 0;
  const saveSpan = () => {
    if (groupStart !== null && groupSamples >= 2) spans.push({
      start: Math.max(0, Math.round((groupStart * interval - 0.12) * 1000) / 1000),
      end: Math.round(((previous + 1) * interval + 0.12) * 1000) / 1000,
    });
  };
  for (const index of captionIndexes) {
    if (groupStart === null || index - previous > maxGap) {
      saveSpan();
      groupStart = index;
      groupSamples = 1;
    } else groupSamples += 1;
    previous = index;
  }
  saveSpan();
  return {
    confidence: Math.round(confidence * 100) / 100,
    coverage: Math.round(coverage * 100) / 100,
    samples: signals.length,
    ...(region ? { region } : {}),
    ...(spans.length ? { spans } : {}),
  };
}
