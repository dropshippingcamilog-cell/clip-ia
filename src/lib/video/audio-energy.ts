// How loud the video is over time. Laughter, shouting, applause, arguments and reveals are louder than the usual
// talk; the clip finder gets those peaks with their times so it does not judge the moments from the words alone.

import { spawn } from "node:child_process";
import { currentSignal, WorkCancelledError } from "@/lib/cancellation";
import { ffmpegBinary, ffmpegResourceArgs } from "@/lib/video/ffmpeg";
import { measureMusicAudio, type MusicAudioProfile } from "./music-audio";
import { musicCuesFromFeatures, type MusicCue } from "./music-cues";

export const WINDOW_SECONDS = 0.5;
const SAMPLE_RATE = 8000;
const SILENCE_DB = -50;

/** A stretch clearly louder than the video's usual level. `excessDb`: how much louder its peak is. */
export type AudioCue = { startSeconds: number; endSeconds: number; peakSeconds: number; excessDb: number };

/** Loudness (dBFS) of each half second of the audio, decoded as 8 kHz mono. */
export async function measureAudioLevels(sourcePath: string, range?: { start: number; duration: number }): Promise<number[]> {
  const samplesPerWindow = SAMPLE_RATE * WINDOW_SECONDS;
  return new Promise((resolve, reject) => {
    // `range`: only that stretch (a clip, not the whole video), so the first level is the one at `range.start`.
    const child = spawn(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", ...ffmpegResourceArgs(), ...(range ? ["-ss", range.start.toFixed(3), "-t", range.duration.toFixed(3)] : []), "-i", sourcePath, "-vn", "-sn", "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "pipe:1"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const signal = currentSignal();
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    const levels: number[] = [];
    let sum = 0;
    let count = 0;
    let carry: Buffer | null = null;
    child.stdout.on("data", (chunk: Buffer) => {
      const data: Buffer = carry ? Buffer.concat([carry, chunk]) : chunk;
      const usable = data.length - (data.length % 2);
      carry = usable < data.length ? data.subarray(usable) : null;
      for (let offset = 0; offset < usable; offset += 2) {
        const sample = data.readInt16LE(offset) / 32768;
        sum += sample * sample;
        count += 1;
        if (count === samplesPerWindow) {
          levels.push(sum > 0 ? Math.max(-90, 10 * Math.log10(sum / count)) : -90);
          sum = 0;
          count = 0;
        }
      }
    });
    child.once("error", reject);
    child.once("close", (code) => {
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) return reject(new WorkCancelledError());
      if (code !== 0 && !levels.length) return reject(new Error("AUDIO_LEVELS_UNAVAILABLE"));
      resolve(levels);
    });
  });
}

/**
 * Peaks of the level profile: stretches at least 6 dB above the usual speech level, or a sudden jump of 8 dB over
 * the previous five seconds. The first and last 15 seconds (intro and outro music) are left out. Returns at most
 * `limit`, the strongest first chosen, spread at most two per minute, in time order.
 */
export function audioCuesFromLevels(levels: number[], limit = 30, options: { margin?: number; perMinute?: number; minimumLevels?: number } = {}): AudioCue[] {
  // The defaults are the ones for a whole video; a single clip asks for a shorter margin, more peaks and fewer levels.
  const { margin = 15, perMinute = 2, minimumLevels = 20 } = options;
  const speech = levels.filter((level) => level > SILENCE_DB).sort((a, b) => a - b);
  if (speech.length < minimumLevels) return [];
  const usual = speech[Math.floor(speech.length / 2)];
  const loud = levels.map((level, index) => {
    const before = levels.slice(Math.max(0, index - 10), index).filter((value) => value > SILENCE_DB);
    const recent = before.length ? before.reduce((total, value) => total + value, 0) / before.length : usual;
    return level >= usual + 6 || (level > SILENCE_DB && level - recent >= 8);
  });
  const cues: AudioCue[] = [];
  for (let index = 0; index < levels.length; index += 1) {
    if (!loud[index]) continue;
    let end = index;
    // Join loud windows separated by at most one second.
    while (end + 1 < levels.length && (loud[end + 1] || (end + 2 < levels.length && loud[end + 2]))) end += 1;
    let peak = index;
    for (let at = index; at <= end; at += 1) if (levels[at] > levels[peak]) peak = at;
    cues.push({ startSeconds: index * WINDOW_SECONDS, endSeconds: (end + 1) * WINDOW_SECONDS, peakSeconds: peak * WINDOW_SECONDS, excessDb: Math.round((levels[peak] - usual) * 10) / 10 });
    index = end;
  }
  const total = levels.length * WINDOW_SECONDS;
  const chosen: AudioCue[] = [];
  for (const cue of [...cues].sort((a, b) => b.excessDb - a.excessDb)) {
    if (cue.peakSeconds < margin || cue.peakSeconds > total - margin) continue;
    if (chosen.length >= limit) break;
    const sameMinute = chosen.filter((other) => Math.abs(other.peakSeconds - cue.peakSeconds) < 60).length;
    if (sameMinute < perMinute) chosen.push(cue);
  }
  return chosen.sort((a, b) => a.startSeconds - b.startSeconds);
}

// The worker keeps the last few profiles: "find more clips" on the same video does not decode its audio again.
const cache = new Map<string, AudioCue[]>();
const levelCache = new Map<string, Promise<number[]>>();
const musicProfileCache = new Map<string, Promise<MusicAudioProfile>>();

async function levelsFor(cacheKey: string, sourcePath: string) {
  const cached = levelCache.get(cacheKey);
  if (cached) return cached;
  const pending = measureAudioLevels(sourcePath);
  levelCache.set(cacheKey, pending);
  try {
    const levels = await pending;
    if (levelCache.size > 6) levelCache.delete(levelCache.keys().next().value!);
    return levels;
  } catch (error) {
    levelCache.delete(cacheKey);
    throw error;
  }
}

/** Audio peaks of a stored video, measured once per worker run. */
export async function audioCuesFor(cacheKey: string, sourcePath: string) {
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const cues = audioCuesFromLevels(await levelsFor(cacheKey, sourcePath));
  cache.set(cacheKey, cues);
  if (cache.size > 6) cache.delete(cache.keys().next().value!);
  return cues;
}

/** Song-only cues share the measured profile with the ordinary audio scan without changing its results. */
export async function musicCuesFor(cacheKey: string, sourcePath: string): Promise<MusicCue[]> {
  let pending = musicProfileCache.get(cacheKey);
  if (!pending) {
    pending = measureMusicAudio(sourcePath);
    musicProfileCache.set(cacheKey, pending);
  }
  try {
    const profile = await pending;
    // Share half-second RMS measurements with the ordinary cue reader, avoiding a second decode in Music mode.
    if (!levelCache.has(cacheKey)) {
      levelCache.set(cacheKey, Promise.resolve(profile.levels));
      if (levelCache.size > 6) levelCache.delete(levelCache.keys().next().value!);
    }
    if (musicProfileCache.size > 6) musicProfileCache.delete(musicProfileCache.keys().next().value!);
    return musicCuesFromFeatures(profile);
  } catch (error) {
    musicProfileCache.delete(cacheKey);
    throw error;
  }
}
