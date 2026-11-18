import { spawn } from "node:child_process";
import { envelopeFromSamples, type Envelope } from "@/lib/clips/hook-audio";
import { ffmpegBinary, ffmpegResourceArgs } from "@/lib/video/ffmpeg";
import { audioCuesFromLevels, measureAudioLevels, type AudioCue } from "@/lib/video/audio-energy";

const SAMPLE_RATE = 8000;

/**
 * The loud moments inside one clip, with times of the whole video. The profile of the whole video keeps only the 30
 * strongest peaks (at most two a minute); a clip needs the ones of its own seconds, to find where the sound rises.
 */
export async function localAudioCues(sourcePath: string, range: { start: number; end: number }): Promise<AudioCue[]> {
  const levels = await measureAudioLevels(sourcePath, { start: range.start, duration: range.end - range.start }).catch(() => []);
  return audioCuesFromLevels(levels, 6, { margin: 1, perMinute: 4, minimumLevels: 10 })
    .map((cue) => ({ ...cue, startSeconds: cue.startSeconds + range.start, endSeconds: cue.endSeconds + range.start, peakSeconds: cue.peakSeconds + range.start }));
}

/**
 * How loud a short stretch of the video's audio is, in steps of 10 ms (see lib/clips/hook-audio), to find the pauses
 * between words around the cuts of a hook. Null when it cannot be read: the hook is then cut where it was.
 */
export async function measureEnvelope(sourcePath: string, start: number, duration: number): Promise<Envelope | null> {
  const from = Math.max(0, start);
  return new Promise((resolve) => {
    const child = spawn(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", ...ffmpegResourceArgs(), "-ss", from.toFixed(3), "-t", duration.toFixed(3), "-i", sourcePath, "-vn", "-sn", "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "pipe:1"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", () => resolve(null));
    child.once("close", (code) => {
      const data = Buffer.concat(chunks);
      if (code !== 0 || data.length < SAMPLE_RATE * 0.2 * 2) return resolve(null);
      const samples = new Int16Array(data.buffer, data.byteOffset, Math.floor(data.length / 2));
      resolve(envelopeFromSamples(samples, SAMPLE_RATE, from));
    });
  });
}
