/**
 * Local changes in sustained audio energy that can help locate interesting parts of a song.
 * These cues describe intensity only; they do not identify a chorus, lyric, drop or instrument.
 */
export type MusicCue = {
  startSeconds: number;
  endSeconds: number;
  peakSeconds: number;
  energy: number;
  contrastDb: number;
  /** Estimated quarter-note tempo; null when the measured onset pattern is too weak to trust. */
  tempoBpm?: number | null;
  beatPeriodSeconds?: number | null;
  beatOffsetSeconds?: number | null;
  /** Change in timbre/texture around this point, measured from adjacent spectral bands. */
  sectionNovelty?: number;
  /** Same group means the audio around these points has a very similar feature contour. */
  repetitionGroup?: number;
};

const WINDOW_SECONDS = 0.5;
const SMOOTH_WINDOWS = 8; // Four seconds: reduce individual beats and transients.
const BASELINE_RADIUS = 60; // Thirty seconds on either side.
const LOCAL_PEAK_RADIUS = 16; // Eight seconds on either side.
const MIN_CUE_SPACING_SECONDS = 18;

function percentile(values: number[], fraction: number) {
  if (!values.length) return -90;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))];
}

/** Finds distinct, sustained energy peaks and rises from half-second RMS levels. */
export function musicCuesFromLevels(levels: number[], limit = 48): MusicCue[] {
  if (levels.length < 30 || limit <= 0) return [];
  const smooth = levels.map((_, index) => {
    const from = Math.max(0, index - Math.floor(SMOOTH_WINDOWS / 2));
    const to = Math.min(levels.length, from + SMOOTH_WINDOWS);
    const active = levels.slice(from, to).filter((level) => level > -65);
    return active.length ? active.reduce((sum, level) => sum + level, 0) / active.length : -90;
  });
  const activeLevels = smooth.filter((level) => level > -65);
  if (activeLevels.length < 20) return [];
  const lower = percentile(activeLevels, 0.2);
  const upper = percentile(activeLevels, 0.95);
  const levelRange = Math.max(3, upper - lower);
  const totalSeconds = levels.length * WINDOW_SECONDS;
  const margin = Math.min(4, totalSeconds * 0.1);
  const candidates: MusicCue[] = [];

  for (let index = 0; index < smooth.length; index += 1) {
    const peak = smooth[index];
    const at = index * WINDOW_SECONDS;
    if (peak <= -65 || at < margin || at > totalSeconds - margin) continue;
    const left = Math.max(0, index - BASELINE_RADIUS);
    const right = Math.min(smooth.length, index + BASELINE_RADIUS + 1);
    const baseline = percentile(smooth.slice(left, right).filter((level) => level > -65), 0.5);
    const contrastDb = Math.max(0, peak - baseline);
    const peakLeft = Math.max(0, index - LOCAL_PEAK_RADIUS);
    const peakRight = Math.min(smooth.length, index + LOCAL_PEAK_RADIUS + 1);
    const neighbors = smooth.slice(peakLeft, peakRight);
    if (peak < Math.max(...neighbors) - 0.05) continue;

    const relativeEnergy = Math.max(0, Math.min(100, ((peak - lower) / levelRange) * 100));
    const rise = Math.max(0, Math.min(100, (contrastDb / 6) * 100));
    const energy = Math.round(relativeEnergy * 0.6 + rise * 0.4);
    const startSeconds = Math.max(0, at - 3);
    const endSeconds = Math.min(totalSeconds, at + 3);
    candidates.push({
      startSeconds: Math.round(startSeconds * 10) / 10,
      endSeconds: Math.round(endSeconds * 10) / 10,
      peakSeconds: Math.round(at * 10) / 10,
      energy,
      contrastDb: Math.round(contrastDb * 10) / 10,
    });
  }

  const chosen: MusicCue[] = [];
  for (const cue of candidates.sort((a, b) => b.energy - a.energy || b.contrastDb - a.contrastDb || a.peakSeconds - b.peakSeconds)) {
    if (chosen.length >= limit) break;
    if (chosen.some((other) => Math.abs(other.peakSeconds - cue.peakSeconds) < MIN_CUE_SPACING_SECONDS)) continue;
    chosen.push(cue);
  }
  return chosen.sort((a, b) => a.peakSeconds - b.peakSeconds);
}
import type { MusicAudioProfile } from "./music-audio";


function movingAverage(values: ArrayLike<number>, radius: number) {
  const prefix = new Float64Array(values.length + 1);
  for (let index = 0; index < values.length; index += 1) prefix[index + 1] = prefix[index] + values[index];
  return Float32Array.from({ length: values.length }, (_, index) => {
    const from = Math.max(0, index - radius);
    const to = Math.min(values.length, index + radius + 1);
    return (prefix[to] - prefix[from]) / Math.max(1, to - from);
  });
}

function normalizeToHundred(value: number, low: number, high: number) {
  return Math.round(Math.max(0, Math.min(100, ((value - low) / Math.max(0.0001, high - low)) * 100)));
}

function estimateBeatGrid(onset: Float32Array, stepSeconds: number) {
  if (onset.length < 80) return null;
  let mean = 0;
  for (const value of onset) mean += value;
  mean /= onset.length;
  let variance = 0;
  for (const value of onset) variance += (value - mean) ** 2;
  if (variance < onset.length * 1e-5) return null;

  const minLag = Math.max(2, Math.floor(60 / (180 * stepSeconds)));
  const maxLag = Math.ceil(60 / (60 * stepSeconds));
  let bestLag = 0;
  let bestCorrelation = 0;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let product = 0;
    let leftPower = 0;
    let rightPower = 0;
    for (let index = lag; index < onset.length; index += 1) {
      const left = onset[index] - mean;
      const right = onset[index - lag] - mean;
      product += left * right;
      leftPower += left * left;
      rightPower += right * right;
    }
    const correlation = product / Math.sqrt(Math.max(1e-9, leftPower * rightPower));
    const bpm = 60 / (lag * stepSeconds);
    // Prefer plausible song tempo and avoid reporting a slow half-time alias when both periods fit.
    const tempoPreference = bpm < 75 ? 0.92 : bpm > 160 ? 0.96 : 1;
    const score = correlation * tempoPreference;
    if (score > bestCorrelation) { bestCorrelation = score; bestLag = lag; }
  }
  if (!bestLag || bestCorrelation < 0.08) return null;

  let phase = 0;
  let phaseScore = Number.NEGATIVE_INFINITY;
  for (let offset = 0; offset < bestLag; offset += 1) {
    let score = 0;
    for (let index = offset; index < onset.length; index += bestLag) score += Math.max(0, onset[index] - mean);
    if (score > phaseScore) { phaseScore = score; phase = offset; }
  }
  return { bpm: 60 / (bestLag * stepSeconds), period: bestLag * stepSeconds, offset: phase * stepSeconds, confidence: bestCorrelation };
}

function sectionNovelty(profile: MusicAudioProfile, index: number) {
  const radius = Math.round(3 / profile.stepSeconds);
  const gap = Math.round(0.75 / profile.stepSeconds);
  const bandCount = 6;
  const means = (from: number, to: number) => {
    const result = new Float64Array(bandCount);
    let count = 0;
    for (let frame = Math.max(0, from); frame < Math.min(profile.rmsDb.length, to); frame += 1) {
      count += 1;
      for (let band = 0; band < bandCount; band += 1) result[band] += profile.bands[frame * bandCount + band];
    }
    if (count) for (let band = 0; band < bandCount; band += 1) result[band] /= count;
    return result;
  };
  const before = means(index - radius, index - gap);
  const after = means(index + gap, index + radius);
  let beforeMean = 0;
  let afterMean = 0;
  for (let band = 0; band < bandCount; band += 1) {
    beforeMean += before[band];
    afterMean += after[band];
  }
  beforeMean /= bandCount;
  afterMean /= bandCount;
  let dot = 0;
  let beforePower = 0;
  let afterPower = 0;
  for (let band = 0; band < bandCount; band += 1) {
    // Center the log-band energies so mastering volume changes do not masquerade as a new section.
    const left = before[band] - beforeMean;
    const right = after[band] - afterMean;
    dot += left * right;
    beforePower += left * left;
    afterPower += right * right;
  }
  if (beforePower < 0.03 && afterPower < 0.03) return 0;
  const similarity = dot / Math.sqrt(Math.max(1e-9, beforePower * afterPower));
  const spectralChange = Math.max(0, Math.min(100, (1 - similarity) * 60));
  const energyChange = Math.min(25, Math.abs(profile.rmsDb[Math.min(index + gap, profile.rmsDb.length - 1)] - profile.rmsDb[Math.max(0, index - gap)]) * 2.5);
  return Math.round(Math.min(100, spectralChange + energyChange));
}

function featureSignature(profile: MusicAudioProfile, center: number) {
  const sampleCount = 24;
  const bandCount = 6;
  const signature = new Array<number>(sampleCount * bandCount);
  for (let sample = 0; sample < sampleCount; sample += 1) {
    const offsetSeconds = (sample / (sampleCount - 1) - 0.5) * 16;
    const frame = Math.max(0, Math.min(profile.rmsDb.length - 1, Math.round(center + offsetSeconds / profile.stepSeconds)));
    for (let band = 0; band < bandCount; band += 1) signature[sample * bandCount + band] = profile.bands[frame * bandCount + band];
  }
  for (let band = 0; band < bandCount; band += 1) {
    let mean = 0;
    for (let sample = 0; sample < sampleCount; sample += 1) mean += signature[sample * bandCount + band];
    mean /= sampleCount;
    let variance = 0;
    for (let sample = 0; sample < sampleCount; sample += 1) variance += (signature[sample * bandCount + band] - mean) ** 2;
    const deviation = Math.sqrt(variance / sampleCount);
    for (let sample = 0; sample < sampleCount; sample += 1) signature[sample * bandCount + band] = deviation < 0.12 ? 0 : (signature[sample * bandCount + band] - mean) / deviation;
  }
  return signature;
}

function signatureSimilarity(left: number[], right: number[]) {
  if (left.length !== right.length || !left.length) return 0;
  let dot = 0;
  let leftPower = 0;
  let rightPower = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftPower += left[index] * left[index];
    rightPower += right[index] * right[index];
  }
  return dot / Math.sqrt(Math.max(1e-9, leftPower * rightPower));
}

/**
 * Builds song cues from short-time spectral features: onset rhythm, broad timbre changes and repeated audio sections.
 * It deliberately reports measurements and estimates instead of claiming to recognize lyrics or exact song structure.
 */
export function musicCuesFromFeatures(profile: MusicAudioProfile, limit = 48): MusicCue[] {
  const { rmsDb, onset, bands, stepSeconds } = profile;
  if (rmsDb.length < 80 || onset.length !== rmsDb.length || bands.length !== rmsDb.length * 6 || limit <= 0) return [];
  const smoothEnergy = movingAverage(rmsDb, Math.max(2, Math.round(2 / stepSeconds)));
  const smoothOnset = movingAverage(onset, Math.max(1, Math.round(0.5 / stepSeconds)));
  const active = Array.from(smoothEnergy).filter((value) => value > -65);
  if (active.length < 50) return [];
  const energyLow = percentile(active, 0.2);
  const energyHigh = percentile(active, 0.95);
  const onsetLow = percentile(Array.from(smoothOnset), 0.2);
  const onsetHigh = percentile(Array.from(smoothOnset), 0.95);
  const totalSeconds = rmsDb.length * stepSeconds;
  const margin = Math.min(6, totalSeconds * 0.08);
  const beatGrid = estimateBeatGrid(onset, stepSeconds);
  const candidates: MusicCue[] = [];
  const candidateFrames = new WeakMap<MusicCue, number>();
  const noveltyValues = new Float32Array(rmsDb.length);
  for (let index = 0; index < rmsDb.length; index += 1) noveltyValues[index] = sectionNovelty(profile, index);
  const energyRadius = Math.round(4 / stepSeconds);
  const noveltyRadius = Math.round(1.5 / stepSeconds);
  const baselineRadius = Math.round(24 / stepSeconds);
  const stride = Math.max(1, Math.round(0.5 / stepSeconds));

  for (let index = energyRadius; index < rmsDb.length - energyRadius; index += stride) {
    const at = index * stepSeconds;
    if (at < margin || at > totalSeconds - margin || smoothEnergy[index] <= -65) continue;
    const localFrom = Math.max(0, index - energyRadius);
    const localTo = Math.min(smoothEnergy.length, index + energyRadius + 1);
    let localMax = -90;
    for (let item = localFrom; item < localTo; item += 1) localMax = Math.max(localMax, smoothEnergy[item]);
    const energyPeak = smoothEnergy[index] >= localMax - 0.03;
    const novelty = noveltyValues[index];
    const noveltyFrom = Math.max(0, index - noveltyRadius);
    const noveltyTo = Math.min(rmsDb.length, index + noveltyRadius + 1);
    let localNoveltyMax = 0;
    for (let item = noveltyFrom; item < noveltyTo; item += stride) localNoveltyMax = Math.max(localNoveltyMax, noveltyValues[item]);
    const sectionChange = novelty >= Math.max(12, localNoveltyMax - 0.5);
    if (!energyPeak && !(sectionChange && novelty >= 18)) continue;

    let baseline = 0;
    let baselineCount = 0;
    for (let item = Math.max(0, index - baselineRadius); item <= Math.min(rmsDb.length - 1, index + baselineRadius); item += 4) {
      baseline += smoothEnergy[item];
      baselineCount += 1;
    }
    baseline = baselineCount ? baseline / baselineCount : energyLow;
    const contrastDb = Math.max(0, smoothEnergy[index] - baseline);
    let localOnset = 0;
    const onsetFrom = Math.max(0, index - stride * 2);
    const onsetTo = Math.min(smoothOnset.length, index + stride * 2 + 1);
    for (let item = onsetFrom; item < onsetTo; item += 1) localOnset += smoothOnset[item];
    localOnset /= Math.max(1, onsetTo - onsetFrom);
    const energyScore = normalizeToHundred(smoothEnergy[index], energyLow, energyHigh);
    const rhythmScore = normalizeToHundred(localOnset, onsetLow, onsetHigh);
    const score = Math.round(energyScore * 0.35 + novelty * 0.4 + rhythmScore * 0.25);
    const startSeconds = Math.max(0, at - 3);
    const endSeconds = Math.min(totalSeconds, at + 3);
    const cue: MusicCue = {
      startSeconds: Math.round(startSeconds * 100) / 100,
      endSeconds: Math.round(endSeconds * 100) / 100,
      peakSeconds: Math.round(at * 100) / 100,
      energy: score,
      contrastDb: Math.round(contrastDb * 10) / 10,
      ...(beatGrid ? { tempoBpm: Math.round(beatGrid.bpm), beatPeriodSeconds: beatGrid.period, beatOffsetSeconds: beatGrid.offset } : {}),
      sectionNovelty: novelty,
    };
    candidateFrames.set(cue, index);
    candidates.push(cue);
  }

  const chosen: MusicCue[] = [];
  for (const cue of candidates.sort((a, b) => b.energy - a.energy || (b.sectionNovelty ?? 0) - (a.sectionNovelty ?? 0) || a.peakSeconds - b.peakSeconds)) {
    if (chosen.length >= limit) break;
    if (chosen.some((other) => Math.abs(other.peakSeconds - cue.peakSeconds) < 12)) continue;
    chosen.push(cue);
  }

  const representatives: Array<{ cue: MusicCue; group: number; signature: number[] }> = [];
  let nextGroup = 1;
  for (const cue of chosen) {
    const index = candidateFrames.get(cue);
    if (index === undefined) continue;
    const signature = featureSignature(profile, index);
    const match = representatives.find((candidate) => Math.abs(candidate.cue.peakSeconds - cue.peakSeconds) >= 24
      && signatureSimilarity(signature, candidate.signature) >= 0.96);
    if (match) {
      cue.repetitionGroup = match.group;
      match.cue.repetitionGroup = match.group;
    } else representatives.push({ cue, group: nextGroup++, signature });
  }
  return chosen.sort((a, b) => a.peakSeconds - b.peakSeconds);
}
