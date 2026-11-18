import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips, mediaAssets, transcripts } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";
import { hookOptions, type HookMode } from "@/lib/clips/hook";
import { loadHeatmap } from "@/lib/clips/replay-heatmap";
import { getLocalObjectPath } from "@/lib/storage";
import { localAudioCues } from "@/lib/video/hook-envelope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * «Otra opción de adelanto»: up to four moments of the clip that would work as the hook (the sound, what the audience
 * replayed most and the words), best first, with where they are and what they say. Nothing is saved: the editor shows
 * them and the creator picks one (PATCH of the clip with `teaser`).
 */
export async function POST(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para ver las opciones." }, { status: 401 });
    const { clipId } = await params;
    const db = getDatabase();
    const [clip] = await db.select().from(clips).where(and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id))).limit(1);
    if (!clip) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
    const [asset] = await db.select({ objectKey: mediaAssets.objectKey }).from(mediaAssets).where(eq(mediaAssets.id, clip.assetId)).limit(1);
    const [transcript] = await db.select({ timedSegments: transcripts.timedSegments, timedWords: transcripts.timedWords, provider: transcripts.provider }).from(transcripts).where(eq(transcripts.jobId, clip.transcriptJobId)).limit(1);
    const range = { start: clip.startSeconds, end: clip.endSeconds };
    const layout = clip.renderOptions?.layout;
    const mode: HookMode = layout === "kick_streamer" ? "stream" : layout === "motion" ? "sport" : "talk";
    const audioCues = asset?.objectKey ? await localAudioCues(getLocalObjectPath(asset.objectKey), range).catch(() => []) : [];
    const heatmap = await loadHeatmap(clip.assetId).catch(() => []);
    const options = hookOptions(range, mode, {
      words: transcript?.provider === "deepgram" ? transcript.timedWords : null,
      segments: transcript?.timedSegments ?? [],
      contextText: [clip.title, clip.hook, clip.reason].filter(Boolean).join(" "),
      audioCues,
      heatmap,
      proposed: clip.teaser,
    }, 4);
    return NextResponse.json({
      current: clip.teaser,
      options: options.map((option) => ({ start: option.start, end: option.end, kind: option.kind, score: option.score, text: option.text.slice(0, 140), notes: option.notes })),
    }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No fue posible buscar opciones de adelanto." }, { status: 503 });
  }
}
