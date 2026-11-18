// "Lo más repetido" de YouTube: la gráfica que muestra qué partes de un video vio la gente más veces. Es dato real de
// espectadores, gratis, y yt-dlp ya la trae en la información del video (`heatmap`). Solo existe en videos de YouTube con
// suficientes vistas. Se guarda junto al análisis (var/cache/heatmaps) para usarla cuando se buscan los momentos.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** One piece of the graph: seconds of the video and how much it was watched (1 = the most replayed part). */
export type HeatSegment = { start: number; end: number; value: number };
/** A stretch the audience replayed a lot, for the clip search. `strength`: 60-100. */
export type ReplayCue = { startSeconds: number; endSeconds: number; peakSeconds: number; strength: number };

/** yt-dlp's `heatmap` ([{ start_time, end_time, value }]) as clean segments; empty when it is missing or says nothing. */
export function parseHeatmap(raw: unknown): HeatSegment[] {
  if (!Array.isArray(raw)) return [];
  const segments = raw.flatMap((item): HeatSegment[] => {
    if (!item || typeof item !== "object") return [];
    const { start_time: start, end_time: end, value } = item as Record<string, unknown>;
    if (typeof start !== "number" || typeof end !== "number" || typeof value !== "number") return [];
    if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(value) || end <= start || start < 0) return [];
    return [{ start, end, value: Math.max(0, Math.min(1, value)) }];
  }).sort((a, b) => a.start - b.start);
  if (segments.length < 5) return [];
  const values = segments.map((segment) => segment.value);
  // A flat graph (every part watched the same) does not point at anything.
  return Math.max(...values) - Math.min(...values) >= 0.15 ? segments : [];
}

/**
 * The stretches watched much more than the rest (value 0.6 or more), neighbouring pieces joined. The strongest
 * `limit` come back in order of time.
 */
export function replayCues(segments: HeatSegment[], limit = 12): ReplayCue[] {
  const runs: Array<{ items: HeatSegment[] }> = [];
  for (const segment of segments) {
    if (segment.value < 0.6) continue;
    const last = runs[runs.length - 1];
    if (last && segment.start - last.items[last.items.length - 1].end <= 0.5) last.items.push(segment);
    else runs.push({ items: [segment] });
  }
  return runs
    .map(({ items }) => {
      const peak = items.reduce((best, item) => (item.value > best.value ? item : best));
      const mean = items.reduce((sum, item) => sum + item.value * (item.end - item.start), 0) / items.reduce((sum, item) => sum + (item.end - item.start), 0);
      return { startSeconds: items[0].start, endSeconds: items[items.length - 1].end, peakSeconds: (peak.start + peak.end) / 2, strength: Math.round(mean * 100) };
    })
    .sort((a, b) => b.strength - a.strength)
    .slice(0, limit)
    .sort((a, b) => a.startSeconds - b.startSeconds);
}

/** How much the audience watched [start, end]: the mean and the highest value of the graph there (0-1), or null when it does not cover it. */
export function replayStrength(segments: HeatSegment[], start: number, end: number): { mean: number; max: number } | null {
  let weight = 0;
  let sum = 0;
  let max = 0;
  for (const segment of segments) {
    const overlap = Math.min(end, segment.end) - Math.max(start, segment.start);
    if (overlap <= 0) continue;
    weight += overlap;
    sum += segment.value * overlap;
    max = Math.max(max, segment.value);
  }
  return weight >= Math.min(2, (end - start) * 0.5) ? { mean: sum / weight, max } : null;
}

const directory = () => join(process.cwd(), "var", "cache", "heatmaps");
const fileFor = (assetId: string) => (/^[0-9a-f-]{36}$/i.test(assetId) ? join(directory(), `${assetId}.json`) : null);

/** Keeps the graph of an imported video (nothing is written when there is none). */
export async function saveHeatmap(assetId: string, segments: HeatSegment[]) {
  const file = fileFor(assetId);
  if (!file || !segments.length) return;
  await mkdir(directory(), { recursive: true });
  await writeFile(file, JSON.stringify(segments), "utf8");
}

/** The saved graph of a video, or an empty list. */
export async function loadHeatmap(assetId: string): Promise<HeatSegment[]> {
  const file = fileFor(assetId);
  if (!file) return [];
  const text = await readFile(file, "utf8").catch(() => null);
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    return parseHeatmap(Array.isArray(parsed) ? parsed.map((item: { start?: number; end?: number; value?: number }) => ({ start_time: item.start, end_time: item.end, value: item.value })) : []);
  } catch {
    return [];
  }
}
