import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { hasSameOrigin, noStore } from "@/lib/http";
import { DEFAULT_MOVIE_NARRATION_VOICE, MOVIE_NARRATION_VOICES } from "@/lib/clips/movie-narration-voices";
import { movieNarrationVoiceInstalled, MOVIE_VOICE_SETUP_MESSAGE, synthesizeMovieNarration } from "@/lib/ai/movie-narration";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const requestSchema = z.object({ voice: z.enum(MOVIE_NARRATION_VOICES).default(DEFAULT_MOVIE_NARRATION_VOICE) }).strict();
const previewText = "Cada decisión cambia el rumbo de esta historia. Pero cuando el pasado vuelve, el protagonista tendrá que elegir qué está dispuesto a perder.";

export async function POST(request: Request) {
  const session = await getSession(request.headers).catch(() => null);
  if (!session) return NextResponse.json({ message: "Inicia sesión para escuchar la muestra." }, { status: 401, headers: noStore });
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "La solicitud de muestra no es válida." }, { status: 403, headers: noStore });
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: "La voz seleccionada no es válida." }, { status: 400, headers: noStore });
  if (!movieNarrationVoiceInstalled(parsed.data.voice)) return NextResponse.json({ message: `${MOVIE_VOICE_SETUP_MESSAGE} Falta el modelo ${parsed.data.voice}.` }, { status: 409, headers: noStore });

  try {
    const result = await synthesizeMovieNarration(previewText, parsed.data.voice);
    return new Response(result.wav, { status: 200, headers: { ...noStore, "Content-Type": "audio/wav", "Content-Length": String(result.wav.length) } });
  } catch {
    return NextResponse.json({ message: "No se pudo sintetizar la muestra de voz local." }, { status: 503, headers: noStore });
  }
}
