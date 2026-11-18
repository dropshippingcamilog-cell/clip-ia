import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips, mediaAssets, transcripts } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";
import { getLocalObjectPath } from "@/lib/storage";
import { planFixedCrop, planFollowCrop, planMotionCrop, previewFollowFaces } from "@/lib/video/faces";
import type { ManualFaceTarget } from "@/lib/video/reframe";
import { cameraPathFromStreamerPanels, cameraPathFromTracking, renderedPathMatches, type CameraPathPoint } from "@/lib/clips/camera-path";
import type { ManualStreamerCamera } from "@/lib/clips/manual-edit";
import { planStreamerLayout } from "@/lib/video/tracking/streamer-layout";
import { EXTERIOR_CAMERA_TRACKING } from "@/lib/video/framing/exterior-camera";

const motionFollowTargetSchema = z.object({
  t: z.number().finite().nonnegative(),
  cx: z.number().finite().min(0).max(1),
  cy: z.number().finite().min(0).max(1),
  width: z.number().finite().min(0.005).max(1),
  height: z.number().finite().min(0.005).max(1),
});

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const previewSchema = z.object({
  mode: z.enum(["faces", "path"]).default("faces"),
  time: z.number().finite().nonnegative().optional(),
  layout: z.enum(["follow", "exterior", "motion", "kick_streamer", "crop"]).optional(),
  contentMode: z.enum(["music", "hook", "humor", "king_league_italy"]).optional(),
  motionTarget: z.enum(["auto", "ball", "action"]).default("auto"),
  followTarget: z.object({
    t: z.number().finite().nonnegative(),
    cx: z.number().finite().min(0).max(1),
    cy: z.number().finite().min(0).max(1),
  }).optional(),
  followTargets: z.array(z.object({
    t: z.number().finite().nonnegative(),
    cx: z.number().finite().min(0).max(1),
    cy: z.number().finite().min(0).max(1),
  })).min(1).max(2).optional(),
  motionFollowTarget: z.object({
    t: z.number().finite().nonnegative(),
    cx: z.number().finite().min(0).max(1),
    cy: z.number().finite().min(0).max(1),
    width: z.number().finite().min(0.005).max(1),
    height: z.number().finite().min(0.005).max(1),
  }).optional(),
  motionFollowTargets: z.array(motionFollowTargetSchema).min(1).max(2).optional(),
  /** Manual editor: return the camera the last render used, when it still matches the clip, instead of analysing again. */
  useRendered: z.boolean().optional(),
  /** Manual editor in streamer mode: look for the webcam overlay and return it with the game position. */
  streamerPanels: z.boolean().optional(),
}).strict();
const previewCache = new Map<string, { expiresAt: number; value: Awaited<ReturnType<typeof previewFollowFaces>> }>();
type CameraPathPreview = {
  duration: number;
  sourceWidth: number;
  cropWidth: number;
  points: CameraPathPoint[];
  keyframes: number;
  cuts: number;
  splitShots: number;
  target: string;
  /** Streamer layout: the webcam box shown on top; the points then place the game panel. */
  streamer?: { camera: ManualStreamerCamera };
  /** True when this is the camera the last render used rather than a fresh analysis. */
  rendered?: boolean;
  confidence?: number;
  sport?: string | null;
  manualTrackedSamples?: number;
  manualTrackedTargets?: number;
  splits?: Array<{ start: number; end: number; top: { cx: number; cy: number }; bottom: { cx: number; cy: number } }>;
};
const pathCache = new Map<string, { expiresAt: number; value: CameraPathPreview }>();
let previewRunning = false;

export async function POST(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para ajustar este clip." }, { status: 401 });
    const parsed = previewSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ message: "El momento seleccionado no es válido." }, { status: 400 });

    const { clipId } = await params;
    if (parsed.data.mode === "faces" && parsed.data.time === undefined) return NextResponse.json({ message: "Selecciona un momento del video." }, { status: 400 });
    if (parsed.data.mode === "path" && !parsed.data.layout) return NextResponse.json({ message: "Selecciona el modo de seguimiento." }, { status: 400 });
    const db = getDatabase();
    const [clip] = await db.select().from(clips).where(and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id))).limit(1);
    if (!clip) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
    if (parsed.data.mode === "faces" && (parsed.data.time ?? 0) > clip.endSeconds - clip.startSeconds) return NextResponse.json({ message: "El momento debe estar dentro del clip." }, { status: 400 });
    const [asset] = await db.select().from(mediaAssets).where(and(eq(mediaAssets.id, clip.assetId), eq(mediaAssets.ownerId, session.user.id))).limit(1);
    if (!asset || asset.state !== "uploaded" || !asset.hasVideo) return NextResponse.json({ message: "El video original no está disponible." }, { status: 409 });

    if (parsed.data.mode === "path") {
      const saved = clip.renderOptions?.renderedPath;
      if (parsed.data.useRendered) {
        const usable = clip.renderState === "completed" && saved && parsed.data.layout
          && renderedPathMatches(saved, { start: clip.startSeconds, end: clip.endSeconds, layout: parsed.data.layout, motionTarget: parsed.data.motionTarget });
        // Not saved (rendered before this existed) or the clip changed since: the editor then asks for an analysis.
        if (!usable || !saved) return NextResponse.json({ message: "Este clip no tiene guardada la cámara de su último render." }, { status: 404, headers: noStore });
        const value: CameraPathPreview = {
          duration: clip.endSeconds - clip.startSeconds,
          sourceWidth: 0,
          cropWidth: 0,
          points: saved.points,
          keyframes: saved.points.length,
          cuts: saved.cuts,
          splitShots: saved.splits?.length ?? 0,
          ...(saved.splits?.length ? { splits: saved.splits } : {}),
          target: saved.target ?? "Encuadre del clip renderizado",
          ...(saved.streamer ? { streamer: saved.streamer } : {}),
          rendered: true,
        };
        return NextResponse.json(value, { headers: noStore });
      }
      const pathKey = [clip.id, clip.title, clip.excerpt, asset.originalName, clip.startSeconds, clip.endSeconds, parsed.data.layout, parsed.data.motionTarget, parsed.data.contentMode ?? "", parsed.data.streamerPanels ? "panels" : "", JSON.stringify(parsed.data.followTargets ?? parsed.data.followTarget ?? null), JSON.stringify(parsed.data.motionFollowTargets ?? parsed.data.motionFollowTarget ?? null)].join(":");
      const cachedPath = pathCache.get(pathKey);
      if (cachedPath && cachedPath.expiresAt > Date.now()) return NextResponse.json(cachedPath.value, { headers: noStore });
      if (previewRunning) return NextResponse.json({ message: "Ya se esta analizando otro seguimiento. Intentalo de nuevo en un momento." }, { status: 429, headers: noStore });

      previewRunning = true;
      try {
        const sourcePath = getLocalObjectPath(asset.objectKey);
        let tracking: Awaited<ReturnType<typeof planFollowCrop>> | Awaited<ReturnType<typeof planMotionCrop>> = null;
        let targetDescription = "Hablante";
        let manualTrackedSamples: number | undefined;
        let manualTrackedTargets: number | undefined;
        let trackingConfidence: number | undefined;
        if (parsed.data.layout === "follow" || parsed.data.layout === "exterior" || parsed.data.layout === "kick_streamer") {
          const [transcript] = await db.select({ timedSegments: transcripts.timedSegments, timedWords: transcripts.timedWords }).from(transcripts)
            .where(and(eq(transcripts.jobId, clip.transcriptJobId), eq(transcripts.ownerId, session.user.id))).limit(1);
          const speakers = (transcript?.timedSegments ?? []).flatMap((segment) => {
            if (!segment.speaker || segment.end <= clip.startSeconds || segment.start >= clip.endSeconds) return [];
            return [{ start: Math.max(0, segment.start - clip.startSeconds), end: Math.min(clip.endSeconds - clip.startSeconds, segment.end - clip.startSeconds), speaker: segment.speaker }];
          });
          const speechSource = transcript?.timedWords?.length ? transcript.timedWords : transcript?.timedSegments ?? [];
          const speechIntervals = speechSource.flatMap((item) => {
            if (item.end <= clip.startSeconds || item.start >= clip.endSeconds) return [];
            return [{ start: Math.max(0, item.start - clip.startSeconds), end: Math.min(clip.endSeconds - clip.startSeconds, item.end - clip.startSeconds) }];
          });
          const selectedTargets = parsed.data.followTargets ?? (parsed.data.followTarget ? [parsed.data.followTarget] : []);
          if (selectedTargets.some((target) => target.t > clip.endSeconds - clip.startSeconds)) {
            return NextResponse.json({ message: "Selecciona las dos caras dentro del recorte." }, { status: 400, headers: noStore });
          }
          const manualTargets: ManualFaceTarget[] = selectedTargets;
          const streamerMode = parsed.data.layout === "kick_streamer";
          if (streamerMode && parsed.data.streamerPanels) {
            // Webcam overlay on top and game below; without an overlay the editor falls back to following the face.
            const panels = await planStreamerLayout(sourcePath, clip.startSeconds, clip.endSeconds, manualTargets[0]).catch(() => null);
            if (panels) {
              // When the webcam changes place during the clip, each place becomes a webcam shot the editor can adjust.
              const { points, streamer } = cameraPathFromStreamerPanels({ camera: panels.camera, game: panels.game, shots: "segments" in panels ? panels.segments : null }, panels.sourceWidth, panels.sourceHeight);
              const value: CameraPathPreview = {
                duration: clip.endSeconds - clip.startSeconds,
                sourceWidth: panels.sourceWidth,
                cropWidth: panels.game.width,
                points,
                keyframes: points.length,
                cuts: 0,
                splitShots: 0,
                target: "Cámara del streamer y juego",
                streamer,
              };
              pathCache.set(pathKey, { expiresAt: Date.now() + 60_000, value });
              return NextResponse.json(value, { headers: noStore });
            }
          }
          const exteriorMode = parsed.data.layout === "exterior";
          const followTracking = await planFollowCrop(sourcePath, clip.startSeconds, clip.endSeconds, {
            speakers,
            speechIntervals,
            manualTargets,
            streamerMode,
            ...(parsed.data.contentMode === "music" && parsed.data.layout === "follow" ? { musicMode: true, smoothCamera: true, splitMode: "never" as const } : {}),
            ...(parsed.data.contentMode === "hook" && parsed.data.layout === "follow" ? { smoothCamera: true, splitMode: "never" as const } : {}),
            ...(exteriorMode ? EXTERIOR_CAMERA_TRACKING : {}),
          });
          tracking = followTracking;
          trackingConfidence = followTracking?.confidence;
          manualTrackedTargets = followTracking?.manualTrackedTargets;
          if (streamerMode) targetDescription = manualTargets.length > 1 ? "Streamer e invitado seleccionados" : manualTargets.length ? "Streamer principal seleccionado" : "Streamer principal";
          else if (exteriorMode) targetDescription = manualTargets.length ? "Hablante marcado · Cámara exterior" : "Hablante principal · Cámara exterior";
          else if (manualTargets.length) targetDescription = manualTargets.length > 1 ? "Dos hablantes seleccionados" : "Hablante seleccionado";
        } else if (parsed.data.layout === "motion") {
          const selectedTargets = parsed.data.motionFollowTargets ?? (parsed.data.motionFollowTarget ? [parsed.data.motionFollowTarget] : []);
          if (selectedTargets.some((target) => target.t > clip.endSeconds - clip.startSeconds)) {
            return NextResponse.json({ message: "Marca el objeto dentro del recorte seleccionado." }, { status: 400, headers: noStore });
          }
          const [transcript] = await db.select({ timedSegments: transcripts.timedSegments }).from(transcripts)
            .where(and(eq(transcripts.jobId, clip.transcriptJobId), eq(transcripts.ownerId, session.user.id))).limit(1);
          const clipTranscript = (transcript?.timedSegments ?? [])
            .filter((segment) => segment.end > clip.startSeconds && segment.start < clip.endSeconds)
            .map((segment) => segment.text.trim())
            .join(" ");
          const contextText = [asset.originalName, clip.title, clip.excerpt, clipTranscript].filter(Boolean).join("\n").slice(0, 12_000);
          const motionTracking = await planMotionCrop(sourcePath, clip.startSeconds, clip.endSeconds, {
            motionTarget: parsed.data.motionTarget,
            contextText,
            manualTargets: selectedTargets,
          });
          tracking = motionTracking;
          manualTrackedSamples = motionTracking?.manualTrackedSamples;
          manualTrackedTargets = motionTracking?.manualTrackedTargets;
          targetDescription = selectedTargets.length && (motionTracking?.manualTrackedTargets ?? 0) < selectedTargets.length
            ? "Sujetos marcados (seguimiento parcial)"
            : motionTracking?.objective ?? "Acción principal";
        } else {
          tracking = await planFixedCrop(sourcePath, clip.startSeconds, clip.endSeconds);
          targetDescription = "Encuadre fijo automático";
        }
        if (!tracking) return NextResponse.json({ message: "No se pudo calcular el seguimiento. Comprueba el modelo y el recorte vertical." }, { status: 409, headers: noStore });
        const result = tracking;
        // Same conversion the render uses when it saves its camera (lib/clips/camera-path).
        const { points, splits } = cameraPathFromTracking(result);
        const value: CameraPathPreview = {
          duration: clip.endSeconds - clip.startSeconds,
          sourceWidth: result.sourceWidth,
          cropWidth: result.cropWidth,
          points,
          keyframes: result.keyframes,
          cuts: result.cuts,
          splitShots: result.split?.shots.length ?? 0,
          ...(splits.length ? { splits } : {}),
          target: targetDescription,
          ...(trackingConfidence !== undefined ? { confidence: trackingConfidence } : {}),
          ...(parsed.data.layout === "motion" ? { sport: (tracking as Awaited<ReturnType<typeof planMotionCrop>>)?.sport ?? null } : {}),
          ...(manualTrackedSamples !== undefined ? { manualTrackedSamples } : {}),
          ...(manualTrackedTargets !== undefined ? { manualTrackedTargets } : {}),
        };
        pathCache.set(pathKey, { expiresAt: Date.now() + 60_000, value });
        while (pathCache.size > 12) pathCache.delete(pathCache.keys().next().value!);
        return NextResponse.json(value, { headers: noStore });
      } finally {
        previewRunning = false;
      }
    }

    const time = clip.startSeconds + (parsed.data.time ?? 0);
    const cacheKey = `${clip.id}:${time.toFixed(2)}`;
    const cached = previewCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return NextResponse.json({ ...cached.value, time: parsed.data.time }, { headers: noStore });
    if (previewRunning) return NextResponse.json({ message: "Ya se está analizando otro fotograma. Inténtalo de nuevo en un momento." }, { status: 429, headers: noStore });

    previewRunning = true;
    try {
      const sourcePath = getLocalObjectPath(asset.objectKey);
      const value = await previewFollowFaces(sourcePath, time);
      previewCache.set(cacheKey, { expiresAt: Date.now() + 30_000, value });
      while (previewCache.size > 16) previewCache.delete(previewCache.keys().next().value!);
      return NextResponse.json({ ...value, time: parsed.data.time }, { headers: noStore });
    } finally {
      previewRunning = false;
    }
  } catch (error) {
    const errorCode = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
    const detail = error instanceof Error ? error.message : String(error);
    const safeDetail = process.env.FACE_MODEL_PATH ? detail.replaceAll(process.env.FACE_MODEL_PATH, "<FACE_MODEL_PATH>") : detail;
    console.error("Tracking preview failed", { code: errorCode ?? "unknown", detail: safeDetail });
    const message = errorCode === "face_model_unavailable"
      ? "El detector de caras no está configurado en esta instalación."
      : errorCode === "face_model_load_failed"
        ? "El modelo de caras está configurado, pero no se pudo cargar. Verifica que FACE_MODEL_PATH apunte a un modelo ONNX compatible."
        : errorCode === "preview_frame_unavailable"
          ? "No se pudo extraer el fotograma elegido. Prueba pausando el video en otro momento."
          : errorCode === "video_size_unavailable" || errorCode?.startsWith("ffprobe_")
            ? "No se pudo leer el video original. Verifica que FFprobe esté instalado y que el archivo se pueda abrir."
            : errorCode === "ENOENT" || errorCode?.startsWith("ffmpeg_")
              ? "No se pudo extraer el fotograma con FFmpeg. Verifica que FFMPEG_PATH apunte a ffmpeg.exe."
              : `No se pudo analizar ese fotograma${errorCode ? ` (${errorCode})` : ""}.`;
    return NextResponse.json({ message, code: errorCode ?? "tracking_preview_failed" }, { status: 503, headers: noStore });
  }
}
