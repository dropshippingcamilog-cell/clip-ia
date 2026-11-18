export type MovieNarrationTiming = { start: number; end: number; text: string };

export const MAX_MOVIE_NARRATION_SENTENCES = 72;

/** Piper's local Spanish voice averages about 2.6 words per second; 2.2 leaves room for breaths and scene rhythm. */
export function movieNarrationWordBounds(durationSeconds: number) {
  const seconds = Math.max(1, Number.isFinite(durationSeconds) ? durationSeconds : 1);
  return {
    min: Math.ceil(seconds * 1.95),
    target: Math.round(seconds * 2.2),
    max: Math.min(760, Math.ceil(seconds * 2.45)),
  };
}

export function movieNarrationLengthStatus(wordCount: number, durationSeconds: number) {
  const bounds = movieNarrationWordBounds(durationSeconds);
  const words = Math.max(0, Number.isFinite(wordCount) ? Math.floor(wordCount) : 0);
  return words < bounds.min ? "expand" : words > bounds.max ? "condense" : "valid";
}

export function normalizeMovieChapterSummary(text: string) {
  const summary = text.replace(/\s+/g, " ").trim();
  const words = summary.split(/\s+/).filter(Boolean).length;
  return words >= 12 && words <= 58 ? summary : null;
}

export function movieNarrationSynthesisTimeoutMs(sentenceCount: number, wordCount: number) {
  const sentences = Math.max(1, Number.isFinite(sentenceCount) ? Math.floor(sentenceCount) : 1);
  const words = Math.max(1, Number.isFinite(wordCount) ? Math.floor(wordCount) : 1);
  return Math.min(10 * 60_000, Math.max(3 * 60_000, 120_000 + sentences * 5_000 + words * 200));
}

type PcmWav = { sampleRate: number; channels: number; bitsPerSample: number; data: Buffer };

function parsePcmWav(bytes: Buffer): PcmWav {
  if (bytes.length < 44 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Piper generó un WAV ilegible.");
  }

  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let audioFormat = 0;
  let data: Buffer | null = null;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const tag = bytes.toString("ascii", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = Math.min(bytes.length, start + size);
    if (tag === "fmt " && size >= 16) {
      audioFormat = bytes.readUInt16LE(start);
      channels = bytes.readUInt16LE(start + 2);
      sampleRate = bytes.readUInt32LE(start + 4);
      bitsPerSample = bytes.readUInt16LE(start + 14);
    } else if (tag === "data") {
      data = bytes.subarray(start, end);
    }
    offset = start + size + (size % 2);
  }

  if (audioFormat !== 1 || bitsPerSample !== 16 || !sampleRate || !channels || !data?.length) {
    throw new Error("La voz local generó un formato de audio que no se puede sincronizar.");
  }
  return { sampleRate, channels, bitsPerSample, data };
}

export function splitMovieNarrationSentences(text: string) {
  const sentences = text.replace(/\s+/g, " ").trim().match(/[^.!?]+[.!?]+["')\]}»”’]*|[^.!?]+$/gu)?.map((sentence) => sentence.trim()).filter(Boolean) ?? [];
  while (sentences.length > MAX_MOVIE_NARRATION_SENTENCES) sentences.splice(sentences.length - 2, 2, `${sentences[sentences.length - 2]} ${sentences[sentences.length - 1]}`);
  return sentences;
}

/** Stitches Piper's per-sentence WAVs while returning exact caption timings from the resulting audio. */
export function joinMovieNarrationWavs(wavs: readonly Buffer[], sentences: readonly string[], pauseSeconds = 0.22) {
  if (!wavs.length || wavs.length !== sentences.length) throw new Error("Las frases y los fragmentos de voz no coinciden.");
  const parsed = wavs.map(parsePcmWav);
  const first = parsed[0];
  if (parsed.some((part) => part.sampleRate !== first.sampleRate || part.channels !== first.channels || part.bitsPerSample !== first.bitsPerSample)) {
    throw new Error("Los fragmentos de voz tienen formatos de audio incompatibles.");
  }

  const pauseFrames = Math.max(0, Math.round(first.sampleRate * pauseSeconds));
  const bytesPerFrame = first.channels * first.bitsPerSample / 8;
  const pause = Buffer.alloc(pauseFrames * bytesPerFrame);
  const pieces: Buffer[] = [];
  const segments: MovieNarrationTiming[] = [];
  let cursorFrames = 0;
  parsed.forEach((part, index) => {
    const usableBytes = part.data.length - (part.data.length % bytesPerFrame);
    const audio = part.data.subarray(0, usableBytes);
    const start = cursorFrames / first.sampleRate;
    pieces.push(audio);
    cursorFrames += audio.length / bytesPerFrame;
    segments.push({ start, end: cursorFrames / first.sampleRate, text: sentences[index] });
    if (index < parsed.length - 1) {
      pieces.push(pause);
      cursorFrames += pauseFrames;
    }
  });

  const pcm = Buffer.concat(pieces);
  const wav = Buffer.alloc(44 + pcm.length);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + pcm.length, 4);
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(first.channels, 22);
  wav.writeUInt32LE(first.sampleRate, 24);
  wav.writeUInt32LE(first.sampleRate * bytesPerFrame, 28);
  wav.writeUInt16LE(bytesPerFrame, 32);
  wav.writeUInt16LE(first.bitsPerSample, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(pcm.length, 40);
  pcm.copy(wav, 44);

  return { wav, duration: cursorFrames / first.sampleRate, segments };
}
