import "server-only";

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderError, providerDetail } from "@/lib/providers/deepgram";
import { joinMovieNarrationWavs, MAX_MOVIE_NARRATION_SENTENCES, movieNarrationSynthesisTimeoutMs, splitMovieNarrationSentences } from "@/lib/ai/movie-narration-audio";
import { DEFAULT_MOVIE_NARRATION_VOICE, MOVIE_NARRATION_VOICES, type MovieNarrationVoice } from "@/lib/clips/movie-narration-voices";

const MODEL_DIRECTORY = join(process.cwd(), "var", "models", "movie-narration");

function modelPath(voice: MovieNarrationVoice) { return join(MODEL_DIRECTORY, `${voice}.onnx`); }

export function movieNarrationVoiceInstalled(voice: MovieNarrationVoice = DEFAULT_MOVIE_NARRATION_VOICE) {
  const model = modelPath(voice);
  return existsSync(model) && existsSync(`${model}.json`);
}

export function installedMovieNarrationVoices() {
  return MOVIE_NARRATION_VOICES.filter((voice) => movieNarrationVoiceInstalled(voice));
}

export const MOVIE_VOICE_SETUP_MESSAGE = "Instala la voz local con `python -m pip install -r requirements-movie-voice.txt` y luego `npm run models:install:movie-voice`.";

async function runPiper(inputPath: string, outputDirectory: string, model: string, timeoutMs: number) {
  const python = process.env.PIPER_PYTHON?.trim() || (process.platform === "win32" ? "python" : "python3");
  await new Promise<void>((resolveRun, rejectRun) => {
    const child = spawn(python, ["-m", "piper", "-m", model, "-d", outputDirectory, "--output-dir-naming", "timestamp", "-i", inputPath], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    const errors: Buffer[] = [];
    let errorBytes = 0;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stderr.on("data", (chunk: Buffer) => {
      if (errorBytes >= 16_000) return;
      errors.push(chunk.subarray(0, 16_000 - errorBytes));
      errorBytes += chunk.length;
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      rejectRun(new ProviderError(`No se pudo iniciar Piper. Comprueba Python y la instalación local de la voz. ${MOVIE_VOICE_SETUP_MESSAGE}`, "movie_tts_local_unavailable", false, { detail: error.message }));
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (timedOut) {
        rejectRun(new ProviderError(`La generación local de voz superó su límite de ${Math.ceil(timeoutMs / 60_000)} minutos.`, "movie_tts_local_timeout", true));
        return;
      }
      if (code !== 0) {
        const detail = providerDetail(Buffer.concat(errors).toString("utf8"));
        rejectRun(new ProviderError(`Piper no pudo generar la narración local. ${detail || MOVIE_VOICE_SETUP_MESSAGE}`, "movie_tts_local_failed", false, { detail }));
        return;
      }
      resolveRun();
    });
  });
}

/** Generates a Spanish Movie Story voiceover locally; no speech API or provider key is used. */
export async function synthesizeMovieNarration(text: string, voice: MovieNarrationVoice = DEFAULT_MOVIE_NARRATION_VOICE) {
  const narration = text.replace(/\s+/g, " ").trim();
  if (!narration) throw new ProviderError("El resumen de la película está vacío.", "movie_tts_empty_text", false);
  const sentences = splitMovieNarrationSentences(narration);
  if (!sentences.length || sentences.length > MAX_MOVIE_NARRATION_SENTENCES) throw new ProviderError("La narración de Película contiene demasiadas frases para sincronizar.", "movie_tts_sentence_count", false);
  const model = modelPath(voice);
  if (!movieNarrationVoiceInstalled(voice)) throw new ProviderError(`${MOVIE_VOICE_SETUP_MESSAGE} Falta el modelo ${voice}.`, "movie_tts_local_not_installed", false);

  const tempDirectory = await mkdtemp(join(tmpdir(), "clip-ia-movie-voice-"));
  const inputPath = join(tempDirectory, "narration.txt");
  const outputDirectory = join(tempDirectory, "sentences");
  try {
    await writeFile(inputPath, sentences.join("\n"), "utf8");
    const wordCount = narration.split(/\s+/).filter(Boolean).length;
    await runPiper(inputPath, outputDirectory, model, movieNarrationSynthesisTimeoutMs(sentences.length, wordCount));
    const wavPaths = (await readdir(outputDirectory)).filter((name) => name.toLowerCase().endsWith(".wav")).sort().map((name) => join(outputDirectory, name));
    if (wavPaths.length !== sentences.length) throw new ProviderError("Piper no generó todas las frases de la narración.", "movie_tts_local_invalid", false);
    const joined = joinMovieNarrationWavs(await Promise.all(wavPaths.map((path) => readFile(path))), sentences);
    if (!joined.duration || joined.duration < 1) throw new ProviderError("Piper generó un archivo de voz vacío o ilegible.", "movie_tts_local_invalid", false);
    return { ...joined, model: voice };
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
}
