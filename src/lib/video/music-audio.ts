import { spawn } from "node:child_process";
import { currentSignal, WorkCancelledError } from "@/lib/cancellation";
import { ffmpegBinary, ffmpegResourceArgs } from "@/lib/video/ffmpeg";

const SAMPLE_RATE = 8_000;
const FFT_SIZE = 1_024;
const HOP_SIZE = 1_024;
const PROFILE_STEP = HOP_SIZE / SAMPLE_RATE;
const LEVEL_WINDOW = SAMPLE_RATE / 2;
const BAND_LIMITS = [1, 8, 24, 48, 96, 192, FFT_SIZE / 2] as const;
const BAND_COUNT = BAND_LIMITS.length - 1;
const BIN_BAND = new Uint8Array(FFT_SIZE / 2);
for (let band = 0; band < BAND_COUNT; band += 1) {
  for (let bin = BAND_LIMITS[band]; bin < BAND_LIMITS[band + 1]; bin += 1) BIN_BAND[bin] = band;
}

export type MusicAudioProfile = {
  stepSeconds: number;
  rmsDb: Float32Array;
  onset: Float32Array;
  bands: Float32Array;
  /** Half-second RMS windows, shared with the ordinary audio-energy scanner. */
  levels: number[];
};

const reverseBits = new Uint16Array(FFT_SIZE);
const hann = new Float32Array(FFT_SIZE);
const cosine = new Float32Array(FFT_SIZE / 2);
const sine = new Float32Array(FFT_SIZE / 2);
for (let index = 0; index < FFT_SIZE; index += 1) {
  let value = index;
  let reversed = 0;
  for (let bit = 0; bit < 10; bit += 1) { reversed = (reversed << 1) | (value & 1); value >>>= 1; }
  reverseBits[index] = reversed;
  hann[index] = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (FFT_SIZE - 1));
}
for (let index = 0; index < FFT_SIZE / 2; index += 1) {
  cosine[index] = Math.cos((2 * Math.PI * index) / FFT_SIZE);
  sine[index] = -Math.sin((2 * Math.PI * index) / FFT_SIZE);
}

function fft(real: Float32Array, imaginary: Float32Array) {
  for (let index = 0; index < FFT_SIZE; index += 1) {
    const reversed = reverseBits[index];
    if (reversed <= index) continue;
    [real[index], real[reversed]] = [real[reversed], real[index]];
    [imaginary[index], imaginary[reversed]] = [imaginary[reversed], imaginary[index]];
  }
  for (let width = 2; width <= FFT_SIZE; width *= 2) {
    const half = width / 2;
    const twiddleStep = FFT_SIZE / width;
    for (let start = 0; start < FFT_SIZE; start += width) {
      for (let offset = 0; offset < half; offset += 1) {
        const twiddle = offset * twiddleStep;
        const right = start + offset + half;
        const left = start + offset;
        const productReal = cosine[twiddle] * real[right] - sine[twiddle] * imaginary[right];
        const productImaginary = cosine[twiddle] * imaginary[right] + sine[twiddle] * real[right];
        real[right] = real[left] - productReal;
        imaginary[right] = imaginary[left] - productImaginary;
        real[left] += productReal;
        imaginary[left] += productImaginary;
      }
    }
  }
}

function createFrame(ring: Float32Array, sampleCount: number, previousLogMagnitude: Float32Array, currentLogMagnitude: Float32Array, hasPrevious: boolean, real: Float32Array, imaginary: Float32Array, bandPower: Float64Array, bandOutput: Float32Array, frameOutput: Float64Array) {
  let squareSum = 0;
  for (let index = 0; index < FFT_SIZE; index += 1) {
    const sample = ring[(sampleCount - FFT_SIZE + index) % FFT_SIZE];
    squareSum += sample * sample;
    real[index] = sample * hann[index];
    imaginary[reverseBits[index]] = 0;
  }
  fft(real, imaginary);

  bandPower.fill(0);
  let spectralFlux = 0;
  currentLogMagnitude.fill(0);
  for (let bin = 1; bin < FFT_SIZE / 2; bin += 1) {
    const magnitude = Math.hypot(real[bin], imaginary[bin]);
    const logMagnitude = Math.log1p(magnitude * 100);
    currentLogMagnitude[bin] = logMagnitude;
    if (hasPrevious && logMagnitude > previousLogMagnitude[bin]) spectralFlux += logMagnitude - previousLogMagnitude[bin];
    bandPower[BIN_BAND[bin]] += magnitude * magnitude;
  }
  for (let band = 0; band < BAND_COUNT; band += 1) {
    const bins = BAND_LIMITS[band + 1] - BAND_LIMITS[band];
    bandOutput[band] = 10 * Math.log10(bandPower[band] / Math.max(1, bins) + 1e-10);
  }
  frameOutput[0] = squareSum > 0 ? Math.max(-90, 10 * Math.log10(squareSum / FFT_SIZE)) : -90;
  frameOutput[1] = spectralFlux / (FFT_SIZE / 2);
}

/**
 * Measures a compact musical feature profile in one bounded FFmpeg pass. The scan only runs for the explicit Music
 * mode; frame data is kept as typed arrays so long source videos do not retain their decoded PCM in memory.
 */
export function measureMusicAudio(sourcePath: string): Promise<MusicAudioProfile> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", ...ffmpegResourceArgs(), "-i", sourcePath, "-vn", "-sn", "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "pipe:1"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const signal = currentSignal();
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    const ring = new Float32Array(FFT_SIZE);
    const real = new Float32Array(FFT_SIZE);
    const imaginary = new Float32Array(FFT_SIZE);
    const bandPower = new Float64Array(BAND_COUNT);
    const bandOutput = new Float32Array(BAND_COUNT);
    const frameOutput = new Float64Array(2);
    const rmsFrames: number[] = [];
    const onsetFrames: number[] = [];
    const bandFrames: number[][] = Array.from({ length: BAND_COUNT }, () => []);
    const levels: number[] = [];
    let previousLogMagnitude = new Float32Array(FFT_SIZE / 2);
    let currentLogMagnitude = new Float32Array(FFT_SIZE / 2);
    let hasPreviousLogMagnitude = false;
    let sampleCount = 0;
    let levelSquareSum = 0;
    let levelSampleCount = 0;
    let carry: Buffer | null = null;

    child.stdout.on("data", (chunk: Buffer) => {
      const data: Buffer = carry ? Buffer.concat([carry, chunk]) : chunk;
      const usable = data.length - (data.length % 2);
      carry = usable < data.length ? data.subarray(usable) : null;
      for (let offset = 0; offset < usable; offset += 2) {
        const sample = data.readInt16LE(offset) / 32768;
        ring[sampleCount % FFT_SIZE] = sample;
        sampleCount += 1;
        levelSquareSum += sample * sample;
        levelSampleCount += 1;
        if (levelSampleCount === LEVEL_WINDOW) {
          levels.push(levelSquareSum > 0 ? Math.max(-90, 10 * Math.log10(levelSquareSum / levelSampleCount)) : -90);
          levelSquareSum = 0;
          levelSampleCount = 0;
        }
        if (sampleCount < FFT_SIZE || (sampleCount - FFT_SIZE) % HOP_SIZE !== 0) continue;
        createFrame(ring, sampleCount, previousLogMagnitude, currentLogMagnitude, hasPreviousLogMagnitude, real, imaginary, bandPower, bandOutput, frameOutput);
        rmsFrames.push(frameOutput[0]);
        onsetFrames.push(frameOutput[1]);
        for (let band = 0; band < BAND_COUNT; band += 1) bandFrames[band].push(bandOutput[band]);
        [previousLogMagnitude, currentLogMagnitude] = [currentLogMagnitude, previousLogMagnitude];
        hasPreviousLogMagnitude = true;
      }
    });
    child.once("error", (error) => {
      signal?.removeEventListener("abort", stop);
      reject(error);
    });
    child.once("close", (code) => {
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) return reject(new WorkCancelledError());
      if (code !== 0 && !rmsFrames.length) return reject(new Error("MUSIC_AUDIO_SCAN_UNAVAILABLE"));
      const bands = new Float32Array(rmsFrames.length * BAND_COUNT);
      for (let index = 0; index < rmsFrames.length; index += 1) {
        for (let band = 0; band < BAND_COUNT; band += 1) bands[index * BAND_COUNT + band] = bandFrames[band][index] ?? -90;
      }
      resolve({ stepSeconds: PROFILE_STEP, rmsDb: Float32Array.from(rmsFrames), onset: Float32Array.from(onsetFrames), bands, levels });
    });
  });
}
