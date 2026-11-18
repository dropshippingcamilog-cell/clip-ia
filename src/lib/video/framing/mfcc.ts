// MFCC of a 16 kHz voice, the audio input of the active speaker model (lib/video/tracking/active-speaker): 13
// coefficients every 10 ms over 25 ms windows, computed exactly as the model was trained (python_speech_features
// defaults: pre-emphasis 0.97, 26 mel filters, 512-point FFT, lifter 22, the first coefficient replaced by log energy).

const FRAME = 400;
const STEP = 160;
const NFFT = 512;
const FILTERS = 26;
const COEFFICIENTS = 13;
const LIFTER = 22;

let filterBank: Float64Array[] | null = null;
let dctTable: Float64Array | null = null;

function melFilters(rate: number) {
  const mel = (hz: number) => 2595 * Math.log10(1 + hz / 700);
  const hz = (value: number) => 700 * (10 ** (value / 2595) - 1);
  const low = mel(0);
  const high = mel(rate / 2);
  const bins = Array.from({ length: FILTERS + 2 }, (_, index) => Math.floor(((NFFT + 1) * hz(low + ((high - low) * index) / (FILTERS + 1))) / rate));
  return Array.from({ length: FILTERS }, (_, filter) => {
    const weights = new Float64Array(NFFT / 2 + 1);
    for (let bin = bins[filter]; bin < bins[filter + 1]; bin += 1) weights[bin] = (bin - bins[filter]) / (bins[filter + 1] - bins[filter]);
    for (let bin = bins[filter + 1]; bin < bins[filter + 2]; bin += 1) weights[bin] = (bins[filter + 2] - bin) / (bins[filter + 2] - bins[filter + 1]);
    return weights;
  });
}

/** In-place radix-2 FFT of `re`/`im` (length a power of two). */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let index = 1, swap = 0; index < n; index += 1) {
    let bit = n >> 1;
    for (; swap & bit; bit >>= 1) swap ^= bit;
    swap ^= bit;
    if (index < swap) {
      [re[index], re[swap]] = [re[swap], re[index]];
      [im[index], im[swap]] = [im[swap], im[index]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = (-2 * Math.PI) / size;
    const stepRe = Math.cos(angle);
    const stepIm = Math.sin(angle);
    for (let start = 0; start < n; start += size) {
      let wRe = 1;
      let wIm = 0;
      for (let offset = 0; offset < size / 2; offset += 1) {
        const a = start + offset;
        const b = a + size / 2;
        const tRe = re[b] * wRe - im[b] * wIm;
        const tIm = re[b] * wIm + im[b] * wRe;
        re[b] = re[a] - tRe;
        im[b] = im[a] - tIm;
        re[a] += tRe;
        im[a] += tIm;
        const nextRe = wRe * stepRe - wIm * stepIm;
        wIm = wRe * stepIm + wIm * stepRe;
        wRe = nextRe;
      }
    }
  }
}

/**
 * MFCC of 16-bit samples (raw integer scale, as the model saw them), one row of 13 values per 10 ms, flattened.
 * Returns the values and the number of rows.
 */
export function mfcc(samples: Int16Array, rate = 16000): { values: Float32Array; frames: number } {
  filterBank ??= melFilters(rate);
  if (!dctTable) {
    dctTable = new Float64Array(COEFFICIENTS * FILTERS);
    for (let k = 0; k < COEFFICIENTS; k += 1) {
      const scale = k === 0 ? Math.sqrt(1 / FILTERS) : Math.sqrt(2 / FILTERS);
      for (let n = 0; n < FILTERS; n += 1) dctTable[k * FILTERS + n] = scale * Math.cos((Math.PI * k * (2 * n + 1)) / (2 * FILTERS));
    }
  }
  const length = samples.length;
  const emphasised = new Float64Array(length);
  for (let index = 0; index < length; index += 1) emphasised[index] = index === 0 ? samples[0] : samples[index] - 0.97 * samples[index - 1];
  const frames = length > FRAME ? 1 + Math.ceil((length - FRAME) / STEP) : 1;
  const values = new Float32Array(frames * COEFFICIENTS);
  const re = new Float64Array(NFFT);
  const im = new Float64Array(NFFT);
  const power = new Float64Array(NFFT / 2 + 1);
  const energies = new Float64Array(FILTERS);
  for (let frame = 0; frame < frames; frame += 1) {
    re.fill(0);
    im.fill(0);
    const offset = frame * STEP;
    for (let index = 0; index < FRAME; index += 1) re[index] = offset + index < length ? emphasised[offset + index] : 0;
    fft(re, im);
    let energy = 0;
    for (let bin = 0; bin <= NFFT / 2; bin += 1) {
      power[bin] = (re[bin] * re[bin] + im[bin] * im[bin]) / NFFT;
      energy += power[bin];
    }
    for (let filter = 0; filter < FILTERS; filter += 1) {
      const weights = filterBank[filter];
      let sum = 0;
      for (let bin = 0; bin <= NFFT / 2; bin += 1) if (weights[bin]) sum += weights[bin] * power[bin];
      energies[filter] = Math.log(sum > 0 ? sum : Number.EPSILON);
    }
    for (let k = 0; k < COEFFICIENTS; k += 1) {
      let sum = 0;
      for (let n = 0; n < FILTERS; n += 1) sum += dctTable[k * FILTERS + n] * energies[n];
      values[frame * COEFFICIENTS + k] = sum * (1 + (LIFTER / 2) * Math.sin((Math.PI * k) / LIFTER));
    }
    values[frame * COEFFICIENTS] = Math.log(energy > 0 ? energy : Number.EPSILON);
  }
  return { values, frames };
}
