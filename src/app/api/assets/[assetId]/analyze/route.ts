import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { mediaAssets, transcripts, videoJobs } from "@/lib/db/schema";
import { clipDetectionConfigured, enqueueClipDetection, enqueueTranscription, transcriptionConfigured } from "@/lib/clips/jobs";
import { clipRequestSchema } from "@/lib/clips/select";
import { DEFAULT_MOVIE_NARRATION_VOICE } from "@/lib/clips/movie-narration-voices";
import { MOVIE_VOICE_SETUP_MESSAGE, movieNarrationVoiceInstalled } from "@/lib/ai/movie-narration";
import { hasSameOrigin, noStore } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para analizar este archivo." }, { status: 401 });
    const { assetId } = await params;
    const [asset] = await getDatabase().select().from(mediaAssets).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.ownerId, session.user.id))).limit(1);
    if (!asset) return NextResponse.json({ message: "No se encontró el archivo." }, { status: 404 });
    if (asset.state !== "uploaded") return NextResponse.json({ message: "El archivo debe terminar de cargarse antes de analizarlo." }, { status: 409 });
    const body = await request.json().catch(() => ({}));
    const guided = z.object({ clipRequest: clipRequestSchema.optional(), autoRecommend: z.literal(true).optional() }).strict().safeParse(body);
    const regular = guided.success ? null : clipRequestSchema.safeParse(body);
    if (!guided.success && !regular?.success) return NextResponse.json({ message: "Solicitud no válida." }, { status: 400 });
    const clipRequest = guided.success ? guided.data.clipRequest ?? clipRequestSchema.parse({}) : clipRequestSchema.parse(body);
    if (clipRequest.contentMode === "movie_story" && !movieNarrationVoiceInstalled(clipRequest.movieNarrationVoice ?? DEFAULT_MOVIE_NARRATION_VOICE)) return NextResponse.json({ message: MOVIE_VOICE_SETUP_MESSAGE }, { status: 409 });
    if (clipRequest.contentMode === "movie_story" && !asset.mediaType.startsWith("video/") && asset.hasVideo !== true) return NextResponse.json({ message: "El resumen narrado de Película necesita un archivo de video." }, { status: 415 });
    if (clipRequest.contentMode === "hook") {
      const imageReady = asset.hookPanelKind !== "video" && Boolean(asset.hookImageObjectKey && asset.hookImageAspectRatio && asset.hookImageAspectRatio > 0);
      const [panelVideo] = asset.hookPanelKind === "video" && asset.hookVideoAssetId
        ? await getDatabase().select({ id: mediaAssets.id }).from(mediaAssets).where(and(eq(mediaAssets.id, asset.hookVideoAssetId), eq(mediaAssets.hookVideoParentAssetId, asset.id), eq(mediaAssets.ownerId, session.user.id), eq(mediaAssets.state, "uploaded"))).limit(1)
        : [undefined];
      if (!imageReady && !panelVideo) return NextResponse.json({ message: "Para usar Hook, adjunta una imagen o un video válido para el panel inferior." }, { status: 400 });
    }
    if (clipRequest.contentMode === "hook" && !asset.mediaType.startsWith("video/")) return NextResponse.json({ message: "El modo Hook necesita un video para seguir al hablante." }, { status: 415 });
    if (clipRequest.contentMode === "king_league_italy" && (!asset.kingLeagueLogoObjectKey || !asset.kingLeagueLogoAspectRatio || asset.kingLeagueLogoAspectRatio <= 0)) return NextResponse.json({ message: "Adjunta el logo de campaña antes de analizar con King League Italy." }, { status: 400 });
    if (clipRequest.contentMode === "king_league_italy" && !asset.mediaType.startsWith("video/") && asset.hasVideo !== true) return NextResponse.json({ message: "King League Italy necesita un video para detectar jugadas y reacciones." }, { status: 415 });
    const providedKey = request.headers.get("idempotency-key");
    const idempotencyKey = z.uuid().safeParse(providedKey).success ? providedKey! : randomUUID();

    // A saved asset may already have a usable transcript. In that case recommend a mode
    // and generate clips from it directly instead of transcribing the same media again.
    if (guided.success && guided.data.autoRecommend) {
      const [transcriptJob] = await getDatabase().select({ id: videoJobs.id }).from(videoJobs)
        .innerJoin(transcripts, eq(transcripts.jobId, videoJobs.id))
        .where(and(eq(videoJobs.assetId, asset.id), eq(videoJobs.ownerId, session.user.id), eq(videoJobs.kind, "transcribe"), eq(videoJobs.state, "completed")))
        .orderBy(desc(videoJobs.updatedAt)).limit(1);
      if (transcriptJob) {
        if (!(await clipDetectionConfigured())) return NextResponse.json({ code: "CLIPS_NOT_CONFIGURED", message: "Configura un proveedor de IA para recomendar el encuadre y generar clips." }, { status: 503 });
        const { job, created } = await enqueueClipDetection({ ownerId: session.user.id, projectId: asset.projectId, assetId: asset.id, transcriptJobId: transcriptJob.id, request: clipRequest, autoRecommend: true, idempotencyKey: `auto-analyze:${asset.id}:${idempotencyKey}` });
        if (job.state === "failed" && job.errorCode === "queue_unavailable") return NextResponse.json({ job, message: job.errorMessage }, { status: 503 });
        return NextResponse.json({ job }, { status: created ? 202 : 200, headers: noStore });
      }
    }

    if (!(await transcriptionConfigured())) return NextResponse.json({ code: "TRANSCRIPTION_NOT_CONFIGURED", message: "La transcripción está pendiente: configura un proveedor (Deepgram, OpenAI o Groq) en Administración." }, { status: 503 });
    const { job, created } = await enqueueTranscription({ ownerId: session.user.id, projectId: asset.projectId, assetId: asset.id, idempotencyKey, clipRequest, autoRecommend: guided.success && guided.data.autoRecommend === true });
    if (job.state === "failed" && job.errorCode === "queue_unavailable") return NextResponse.json({ job, message: "No se pudo enviar la tarea a la cola persistente." }, { status: 503 });
    return NextResponse.json({ job }, { status: created ? 202 : 200, headers: noStore });
  } catch {
    return NextResponse.json({ code: "ANALYSIS_SETUP_UNAVAILABLE", message: "No fue posible preparar el análisis. Revisa PostgreSQL y la cola de trabajos." }, { status: 503 });
  }
}
