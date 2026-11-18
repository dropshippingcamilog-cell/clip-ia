import { and, desc, eq, notInArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clipRenderVersions, clips, mediaAssets } from "@/lib/db/schema";
import { getJobQueue, RENDER_QUEUE } from "@/lib/queue";
import { hasSameOrigin, noStore } from "@/lib/http";
import { normalizeManualMotionLayout } from "@/lib/clips/render-layout";
import { manualEditSchema, resolveManualEdit, validateManualEditRange } from "@/lib/clips/manual-edit";
import { channelOfProject, recordAutoCorrection } from "@/lib/clips/auto-learning";
import { AUTO_FRAMING_LAYOUTS, isAutoFraming, type AutoFramingLayout } from "@/lib/clips/auto-framing-choices";
import { buildClipRenderVersionKey, copyObject, removeObject } from "@/lib/storage";
import { captionOverrideSchema } from "@/lib/clips/caption-edit";
import { MEME_STYLES, normalizeMeme } from "@/lib/clips/humor";
import { CAPTION_STYLES } from "@/lib/clips/caption-style";
import { RENDER_PRESETS, type RenderPreset } from "@/lib/video/render-presets";
import { viralEditSchema } from "@/lib/viral-edit/plan";

const memeTextSchema = z.object({
  setup: z.string().max(200),
  punch: z.string().max(200).nullable(),
  punchAt: z.number().finite().min(0).max(3600).nullable(),
});
const memeOptionSchema = memeTextSchema.extend({ format: z.string().max(40) });

const motionFollowTargetSchema = z.object({
  t: z.number().finite().nonnegative(),
  cx: z.number().finite().min(0).max(1),
  cy: z.number().finite().min(0).max(1),
  width: z.number().finite().min(0.005).max(1),
  height: z.number().finite().min(0.005).max(1),
});

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const renderSchema = z.object({
  layout: z.enum(["follow", "exterior", "crop", "blur", "motion", "kick_streamer"]).default("follow"),
  kickStreamerProfile: z.enum(["normal", "gtavi", "charla"]).optional(),
  contentMode: z.enum(["music", "hook", "humor", "king_league_italy", "movie_story", "movie_highlights"]).nullable().optional(),
  // Humor: the meme text over the picture (null removes it), its look, and the other texts the AI proposed.
  memeText: memeTextSchema.nullable().optional(),
  memeStyle: z.enum(MEME_STYLES).optional(),
  memeOptions: z.array(memeOptionSchema).max(3).optional(),
  // "Edición viral": not sent keeps the clip's own; null turns it off.
  viralEdit: viralEditSchema.nullable().optional(),
  captions: z.boolean().default(true),
  captionStyle: z.enum(CAPTION_STYLES).default("bold"),
  captionCustomization: z.object({
    scale: z.number().int().min(70).max(125).optional(),
    highlightColor: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
    position: z.enum(["auto", "top", "bottom"]).optional(),
  }).strict().optional(),
  renderPreset: z.enum(Object.keys(RENDER_PRESETS) as [RenderPreset, ...RenderPreset[]]).nullable().optional(),
  autoZoom: z.boolean().optional(),
  tightenPauses: z.boolean().optional(),
  coldOpen: z.boolean().optional(),
  plainHook: z.boolean().optional(),
  captionKeywords: z.boolean().optional(),
  softColorCorrection: z.boolean().optional(),
  audioNoiseReduction: z.boolean().optional(),
  streamerLayout: z.boolean().optional(),
  fps60: z.boolean().optional(),
  smoothCamera: z.boolean().optional(),
  busyScene: z.boolean().optional(),
  edgeSafety: z.boolean().optional(),
  smoothJumps: z.boolean().optional(),
  captionAvoidance: z.boolean().optional(),
  gtaviFaceFollow: z.boolean().optional(),
  gtaviReactionZoom: z.boolean().optional(),
  gtaviMainCharacter: z.boolean().optional(),
  gtaviVehicleFollow: z.boolean().optional(),
  gtaviActionFollow: z.boolean().optional(),
  gtaviMoreGameplay: z.boolean().optional(),
  gtaviSteadyChase: z.boolean().optional(),
  wideShotFaces: z.boolean().optional(),
  splitMode: z.enum(["auto", "never", "always"]).optional(),
  focusMonologues: z.boolean().optional(),
  autoLayout: z.boolean().optional(),
  // «Probar otro encuadre»: "Automático" uses this framing on the next render, and skips the ones already tried.
  autoTry: z.enum(AUTO_FRAMING_LAYOUTS).optional(),
  autoTried: z.array(z.enum(AUTO_FRAMING_LAYOUTS)).max(4).optional(),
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
  manualEdit: manualEditSchema.nullable().optional(),
  captionOverrides: captionOverrideSchema.nullable().optional(),
}).strict();

export async function POST(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para renderizar este clip." }, { status: 401 });
    const parsed = renderSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) return NextResponse.json({ message: "Opciones de renderizado no válidas." }, { status: 400 });
    const { clipId } = await params;
    const db = getDatabase();
    const [existing] = await db.select({ assetId: clips.assetId, startSeconds: clips.startSeconds, endSeconds: clips.endSeconds, renderOptions: clips.renderOptions, renderState: clips.renderState, renderObjectKey: clips.renderObjectKey, renderSizeBytes: clips.renderSizeBytes, projectId: clips.projectId }).from(clips).where(and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id))).limit(1);
    if (existing && parsed.data.captionOverrides?.some((segment) => segment.end > existing.endSeconds - existing.startSeconds + 0.001)) {
      return NextResponse.json({ message: "Un subtitulo corregido queda fuera del recorte del clip." }, { status: 400 });
    }
    if (!existing) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
    const { manualEdit: requestedManualEdit, kickStreamerProfile, contentMode, captionOverrides: requestedCaptionOverrides, memeText: requestedMemeText, memeStyle, memeOptions: requestedMemeOptions, renderPreset: requestedRenderPreset, viralEdit: requestedViralEdit, ...requestedOptions } = parsed.data;
    if (contentMode === "movie_story" && (!existing.renderOptions?.storyNarrationText || !existing.renderOptions.storyNarrationAudioKey)) {
      return NextResponse.json({ message: "Este clip no tiene voz narradora de película. Genera sus partes desde el video original." }, { status: 409 });
    }
    // The meme text only exists in Humor; it is cleaned the same way the AI's texts are, and an unusable one is refused.
    let memeText: ReturnType<typeof normalizeMeme> = null;
    if (contentMode === "humor" && requestedMemeText) {
      memeText = normalizeMeme(requestedMemeText, existing.endSeconds - existing.startSeconds);
      if (!memeText) return NextResponse.json({ message: "El texto del meme no es válido: escribe entre 3 y 90 letras arriba y, si pones segunda parte, hasta 60." }, { status: 400 });
    }
    if (contentMode === "hook") {
      const [asset] = await db.select({ mediaType: mediaAssets.mediaType, imageKey: mediaAssets.hookImageObjectKey, imageAspect: mediaAssets.hookImageAspectRatio, panelKind: mediaAssets.hookPanelKind, videoAssetId: mediaAssets.hookVideoAssetId }).from(mediaAssets)
        .where(and(eq(mediaAssets.id, existing.assetId), eq(mediaAssets.ownerId, session.user.id))).limit(1);
      const imageReady = asset?.panelKind !== "video" && Boolean(asset?.imageKey && asset.imageAspect && asset.imageAspect > 0);
      const [panelVideo] = asset?.panelKind === "video" && asset.videoAssetId
        ? await db.select({ id: mediaAssets.id }).from(mediaAssets).where(and(eq(mediaAssets.id, asset.videoAssetId), eq(mediaAssets.hookVideoParentAssetId, existing.assetId), eq(mediaAssets.ownerId, session.user.id), eq(mediaAssets.state, "uploaded"))).limit(1)
        : [undefined];
      if (!asset?.mediaType.startsWith("video/") || (!imageReady && !panelVideo)) {
        return NextResponse.json({ message: "Para renderizar en modo Hook, adjunta una imagen o un video al panel inferior." }, { status: 400 });
      }
      if (requestedOptions.layout !== "follow") return NextResponse.json({ message: "El modo Hook requiere el seguimiento del hablante." }, { status: 400 });
    }
    if (contentMode === "king_league_italy") {
      if (existing.endSeconds - existing.startSeconds > 60) return NextResponse.json({ message: "King League Italy permite como máximo 60 segundos. Recorta el clip en Editar y vuelve a renderizar." }, { status: 400 });
      const [asset] = await db.select({ mediaType: mediaAssets.mediaType, hasVideo: mediaAssets.hasVideo, logoKey: mediaAssets.kingLeagueLogoObjectKey, logoAspect: mediaAssets.kingLeagueLogoAspectRatio }).from(mediaAssets)
        .where(and(eq(mediaAssets.id, existing.assetId), eq(mediaAssets.ownerId, session.user.id))).limit(1);
      if (!asset || (!asset.mediaType.startsWith("video/") && asset.hasVideo !== true) || !asset.logoKey || !asset.logoAspect || asset.logoAspect <= 0) return NextResponse.json({ message: "Para renderizar en King League Italy, adjunta primero el logo de campaña al video." }, { status: 400 });
    }
    const manualEdit = contentMode === "hook" || contentMode === "king_league_italy" ? null : resolveManualEdit(requestedManualEdit, existing.renderOptions?.manualEdit);
    if (manualEdit) {
      const problem = validateManualEditRange(manualEdit, existing.endSeconds - existing.startSeconds);
      if (problem) return NextResponse.json({ message: problem }, { status: 400 });
    }
    // The AI's other proposals are not asked for again on each render: they stay unless the editor sent its own list.
    const memeOptions = contentMode === "humor" ? requestedMemeOptions ?? existing.renderOptions?.memeOptions : undefined;
    // Not sent at all (the clip card re-renders without knowing the text): the clip keeps the one it has. Sent as null: removed.
    const keptText = requestedMemeText === undefined ? existing.renderOptions?.memeText : undefined;
    const humorOptions = contentMode === "humor" ? { ...(memeText ?? keptText ? { memeText: memeText ?? keptText } : {}), ...(memeStyle ?? existing.renderOptions?.memeStyle ? { memeStyle: memeStyle ?? existing.renderOptions?.memeStyle } : {}), ...(memeOptions?.length ? { memeOptions } : {}) } : {};
    const kingLeagueOptions = contentMode === "king_league_italy"
      ? { layout: "follow" as const, autoLayout: false, autoZoom: false, smoothCamera: true, splitMode: "auto" as const, busyScene: false, captions: true, captionStyle: requestedOptions.captionStyle }
      : {};
    const savedStoryNarration = existing.renderOptions?.storyNarrationAudioKey
      ? { storyNarrationText: existing.renderOptions.storyNarrationText, storyNarrationAudioKey: existing.renderOptions.storyNarrationAudioKey, storyNarrationDuration: existing.renderOptions.storyNarrationDuration, storyNarrationSegments: existing.renderOptions.storyNarrationSegments }
      : {};
    const kickStreamerOptions = requestedOptions.layout === "kick_streamer"
      ? { kickStreamerProfile: kickStreamerProfile ?? existing.renderOptions?.kickStreamerProfile ?? "normal" }
      : existing.renderOptions?.kickStreamerProfile ? { kickStreamerProfile: existing.renderOptions.kickStreamerProfile } : {};
    const renderSettings = {
      ...requestedOptions,
      ...(requestedOptions.captionCustomization === undefined && existing.renderOptions?.captionCustomization
        ? { captionCustomization: existing.renderOptions.captionCustomization }
        : {}),
    };
    const viralEdit = requestedViralEdit === undefined ? existing.renderOptions?.viralEdit : requestedViralEdit ?? undefined;
    const resolvedRenderPreset = requestedRenderPreset === undefined ? existing.renderOptions?.renderPreset : requestedRenderPreset ?? undefined;
    const renderOptions = { ...normalizeManualMotionLayout(renderSettings), ...(resolvedRenderPreset ? { renderPreset: resolvedRenderPreset } : {}), ...kickStreamerOptions, ...kingLeagueOptions, ...savedStoryNarration, ...(contentMode ? { contentMode } : {}), ...humorOptions, ...(requestedCaptionOverrides ? { captionOverrides: requestedCaptionOverrides } : {}), ...(manualEdit ? { manualEdit } : {}), ...(viralEdit ? { viralEdit } : {}) };

    // Conditional update: only one request can move a clip into the queue, so double clicks never render twice.
    const [clip] = await db.update(clips)
      .set({ renderState: "queued", renderProgress: 0, renderOptions, renderErrorCode: null, renderErrorMessage: null, updatedAt: new Date() })
      .where(and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id), notInArray(clips.renderState, ["queued", "running"])))
      .returning();
    if (!clip) {
      const [existing] = await db.select({ id: clips.id }).from(clips).where(and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id))).limit(1);
      return existing
        ? NextResponse.json({ message: "Este clip ya se está renderizando." }, { status: 409 })
        : NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
    }
    if (existing.renderState === "completed" && existing.renderObjectKey) {
      let versionKey: string | null = null;
      try {
        const [latest] = await db.select({ version: clipRenderVersions.version }).from(clipRenderVersions)
          .where(eq(clipRenderVersions.clipId, clipId)).orderBy(desc(clipRenderVersions.version)).limit(1);
        const version = (latest?.version ?? 0) + 1;
        versionKey = buildClipRenderVersionKey(session.user.id, existing.assetId, clipId, version);
        await copyObject(existing.renderObjectKey, versionKey);
        await db.insert(clipRenderVersions).values({
          clipId,
          ownerId: session.user.id,
          version,
          objectKey: versionKey,
          sizeBytes: existing.renderSizeBytes,
          renderOptions: existing.renderOptions,
        });
      } catch (error) {
        if (versionKey) await removeObject(versionKey).catch(() => undefined);
        console.warn("Could not preserve the previous clip render before rerender", { clipId, error: error instanceof Error ? error.message : String(error) });
      }
    }
    try {
      const queue = await getJobQueue();
      const queueId = await queue.send(RENDER_QUEUE, { clipId: clip.id, ownerId: session.user.id }, { singletonKey: clip.id });
      if (!queueId) throw new Error("QUEUE_SEND_REJECTED");
    } catch {
      await db.update(clips).set({ renderState: "failed", renderErrorCode: "queue_unavailable", renderErrorMessage: "La cola de procesamiento no está disponible. Vuelve a intentarlo.", updatedAt: new Date() }).where(eq(clips.id, clip.id));
      return NextResponse.json({ message: "No se pudo enviar el renderizado a la cola." }, { status: 503 });
    }
    // "Automático" learns from the owner (lib/clips/auto-learning): the framing it chose was replaced by another one,
    // by hand or with «Probar otro encuadre». Counted per channel; a failure here never blocks the render.
    const before = existing.renderOptions;
    const changedTo = requestedOptions.autoTry ?? (!requestedOptions.autoLayout && !manualEdit ? requestedOptions.layout : undefined);
    if (existing.renderState === "completed" && before?.autoLayout && isAutoFraming(before.layout) && isAutoFraming(changedTo) && changedTo !== before.layout) {
      await channelOfProject(existing.projectId).then((channelId) => recordAutoCorrection(channelId, before.layout as AutoFramingLayout, changedTo)).catch(() => undefined);
    }
    return NextResponse.json({ clip }, { status: 202, headers: noStore });
  } catch {
    return NextResponse.json({ message: "No fue posible preparar el renderizado." }, { status: 503 });
  }
}
