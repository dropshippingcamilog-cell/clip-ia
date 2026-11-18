import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwner } from "@/lib/admin";
import { PROVIDER_IDS, PROVIDERS } from "@/lib/ai/catalog";
import { proposeClips } from "@/lib/ai/clips";
import { getProviderKey, MODEL_ID_PATTERN } from "@/lib/ai/settings";
import { recordModelCheck } from "@/lib/ai/model-checks";
import { transcribeWith } from "@/lib/ai/transcribe";
import { clipRequestSchema, normalizeCandidates, type TimedSegment } from "@/lib/clips/select";
import { ProviderError } from "@/lib/providers/deepgram";
import { run } from "@/lib/video/ffmpeg";
import { noStore } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const testSchema = z.object({ capability: z.enum(["clips", "transcription"]), provider: z.enum(PROVIDER_IDS), model: z.string().trim().regex(MODEL_ID_PATTERN) }).strict();

// A short conversation with a clear hook and payoff, so a working model always has something to return.
const SAMPLE: TimedSegment[] = [
  ["¿Saben cuál fue el peor error que cometí con mi primer negocio?", 0, 4],
  ["Gastarme todo el dinero en publicidad antes de saber si alguien quería el producto.", 4, 9],
  ["Invertí cinco millones en anuncios durante dos meses.", 9, 13],
  ["Y vendí exactamente tres unidades, dos a mi familia.", 13, 17],
  ["Ahí entendí algo que hoy le repito a todo el mundo.", 17, 21],
  ["Primero vende a mano, uno por uno, y solo cuando funcione, pon dinero en publicidad.", 21, 27],
  ["Ese consejo me ahorró muchísimo dinero en el siguiente negocio.", 27, 31],
  ["Ahora cambiemos de tema, hablemos de cómo contratar.", 31, 35],
  ["Contratar bien es lo más difícil que hay en una empresa.", 35, 40],
  ["Mi regla es simple: contrato actitud y enseño la técnica.", 40, 45],
].map(([text, start, end]) => ({ text: text as string, start: start as number, end: end as number }));

/** Runs a tiny real request with the chosen provider and model, without saving anything, so the owner can check it works. */
export async function POST(request: Request) {
  const auth = await requireOwner(request);
  if (auth.error) return auth.error;
  const parsed = testSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: "Prueba no válida." }, { status: 400 });
  const { capability, provider, model } = parsed.data;
  if (!PROVIDERS[provider].capabilities.includes(capability)) return NextResponse.json({ message: `${PROVIDERS[provider].label} no se usa para esta función.` }, { status: 400 });
  const apiKey = await getProviderKey(provider);
  if (!apiKey) return NextResponse.json({ message: "Primero guarda la clave de este proveedor." }, { status: 400 });

  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 100) / 10;
  // A failed save of the result must not hide the test outcome.
  const remember = (status: "ok" | "payment_required") => recordModelCheck(provider, model, status).catch(() => undefined);
  try {
    if (capability === "clips") {
      const request = clipRequestSchema.parse({ maxClips: 2, duration: "short" });
      const rawCandidates = await proposeClips({ provider, model, apiKey }, SAMPLE, "es", request);
      const candidates = normalizeCandidates(rawCandidates, { segments: SAMPLE, words: null }, request, 45)
        .map((clip) => ({ ...clip, start_seconds: clip.startSeconds, end_seconds: clip.endSeconds }));
      if (!candidates.length) throw new ProviderError("El modelo respondió, pero no produjo ningún clip válido para una transcripción de prueba de 10 a 30 segundos.", "llm_invalid_clip_selection", false);
      await remember("ok");
      const first = candidates[0];
      return NextResponse.json({ ok: true, seconds: seconds(), message: candidates.length ? `Funciona: respondió en ${seconds()} s con ${candidates.length} clip(s) válidos (p. ej. «${first.title}», ${first.start_seconds}–${first.end_seconds} s).` : `Respondió en ${seconds()} s en el formato correcto, aunque sin clips para la muestra.` }, { headers: noStore });
    }
    // Transcription: a 2-second tone proves the key, the model and the request format without needing a real recording.
    const directory = await mkdtemp(join(tmpdir(), "clipia-ai-test-"));
    try {
      const audio = join(directory, "prueba.ogg");
      await run(process.env.FFMPEG_PATH || "ffmpeg", ["-nostdin", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-ac", "1", "-ar", "16000", "-c:a", "libopus", "-b:a", "32k", audio]);
      await transcribeWith({ provider, model, apiKey }, audio, 0);
      await remember("ok");
      return NextResponse.json({ ok: true, seconds: seconds(), message: `Funciona: el modelo aceptó el audio y respondió en ${seconds()} s.` }, { headers: noStore });
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch (error) {
    // HTTP 402 means the account has to pay (or add credit) to use this model.
    if (error instanceof ProviderError && /(^|_)402$/.test(error.code)) await remember("payment_required");
    const message = error instanceof ProviderError || error instanceof Error ? error.message : "La prueba falló.";
    return NextResponse.json({ ok: false, seconds: seconds(), message: `No funcionó: ${message}` }, { status: 200, headers: noStore });
  }
}
