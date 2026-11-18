import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips, mediaAssets, transcripts } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";
import { resolveAi } from "@/lib/ai/settings";
import { withProviderWaits } from "@/lib/ai/rate-limit";
import { grabMemeFrames, writeMemeText } from "@/lib/ai/meme-text";
import { DEFAULT_HUMOR_LEVEL, HUMOR_LEVELS } from "@/lib/clips/humor";
import { getLocalObjectPath } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const requestSchema = z.object({
  level: z.enum(HUMOR_LEVELS).default(DEFAULT_HUMOR_LEVEL),
  /** Texts the editor already shows, so the new ones are different. */
  avoid: z.array(z.string().max(200)).max(8).default([]),
}).strict();

/**
 * Humor: asks the AI for new meme texts for a clip, looking at frames of it, with the cheekiness the creator picks.
 * It only answers; the editor keeps the options and saves them with the render.
 */
export async function POST(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  const session = await getSession(request.headers).catch(() => null);
  if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
  const parsed = requestSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ message: "Opciones no válidas." }, { status: 400 });
  const db = getDatabase();
  const [clip] = await db.select().from(clips).where(and(eq(clips.id, (await params).clipId), eq(clips.ownerId, session.user.id))).limit(1);
  if (!clip) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
  const ai = await resolveAi("clips").catch(() => null);
  if (!ai) return NextResponse.json({ message: "No hay IA configurada para escribir el texto. Escríbelo tú." }, { status: 503 });
  const [asset] = await db.select({ objectKey: mediaAssets.objectKey, originalName: mediaAssets.originalName }).from(mediaAssets).where(and(eq(mediaAssets.id, clip.assetId), eq(mediaAssets.ownerId, session.user.id))).limit(1);
  const [transcript] = await db.select({ language: transcripts.language }).from(transcripts).where(eq(transcripts.jobId, clip.transcriptJobId)).limit(1);
  try {
    const seen = asset?.objectKey ? await grabMemeFrames(getLocalObjectPath(asset.objectKey), clip.startSeconds, clip.endSeconds) : { times: [], frames: [] };
    const meme = await withProviderWaits(() => writeMemeText(ai, {
      language: transcript?.language ?? null,
      seconds: clip.endSeconds - clip.startSeconds,
      level: parsed.data.level,
      title: clip.title,
      hook: clip.hook,
      excerpt: clip.excerpt,
      sourceTitle: asset?.originalName.replace(/\.[^.]+$/, "").slice(0, 180),
      frameTimes: seen.times,
      taken: parsed.data.avoid,
      // Another structure each time the creator asks again.
      style: Math.floor(Math.random() * 7),
    }, seen.frames), { maxWaitSeconds: 60, maxTotalWaitSeconds: 120, maxAttempts: 2 });
    if (!meme) return NextResponse.json({ message: "La IA no pudo escribir un texto para este clip. Escríbelo tú." }, { status: 502, headers: noStore });
    return NextResponse.json({ options: meme.options, best: meme.best, summary: meme.summary }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "La IA no pudo escribir un texto para este clip. Inténtalo otra vez o escríbelo tú." }, { status: 502, headers: noStore });
  }
}
