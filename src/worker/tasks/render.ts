import "@/lib/network";
import { isCancelled } from "@/lib/cancellation";
import { copyFile, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, notInArray } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { channels, clips, mediaAssets, projects, transcripts, videoJobs, type ClipRenderOptions } from "@/lib/db/schema";
import { getJobQueue, THUMBNAIL_QUEUE, type RenderTask, type ThumbnailTask } from "@/lib/queue";
import { buildClipObjectKey, buildClipThumbnailKey, getLocalObjectPath, uploadFileToObject } from "@/lib/storage";
import { type TimedSegment, type TimedWord } from "@/lib/providers/deepgram";

import { withProviderWaits } from "@/lib/ai/rate-limit";

import { resolveAi } from "@/lib/ai/settings";
import { viralEditForClip } from "@/lib/viral-edit/for-clip";
import { burnCaptionsOnly } from "@/lib/viral-edit/apply";



import { normalizeManualMotionLayout } from "@/lib/clips/render-layout";
import { manualOutputSize, validateManualEditRange, validateManualSplitGeometry } from "@/lib/clips/manual-edit";
import { cameraPathFromStreamerPanels, cameraPathFromTracking, type RenderedCameraPath } from "@/lib/clips/camera-path";
import { getRenderPerformanceProfile } from "@/lib/video/render-performance-settings";
import { isRenderPreset, RENDER_PRESETS } from "@/lib/video/render-presets";
import { buildAssSubtitles, wordsForRange } from "@/lib/clips/captions";
import { planCaptionPlacement } from "@/lib/clips/caption-placement";
import { continuityReviewWarnings } from "@/lib/video/tracking/continuity-review";
import { captionKeywords } from "@/lib/clips/caption-emphasis";
import { planPunchIns, type ZoomSpan } from "@/lib/video/zoom";
import { planTightCut, sourceTimeFor, type TightCut } from "@/lib/clips/tighten";
import { speechSpans } from "@/lib/video/tracking/voice-activity";
import { hookImagePanelHeight, OUTPUT_HEIGHT as RENDER_OUTPUT_HEIGHT, renderedDuration, type TeaserSpan } from "@/lib/video/render";
import { cropExpression } from "@/lib/video/reframe";
import { hookLabel, snapHookToWords } from "@/lib/clips/hook";
import { cleanHookByAudio } from "@/lib/clips/hook-audio";
import { measureEnvelope } from "@/lib/video/hook-envelope";
import { planStreamerLayout, planStreamerLayoutFromScan } from "@/lib/video/tracking/streamer-layout";
import { cachedClipScan, readCachedClipScan, scanClip, scanCutMarks, sceneCutMarks, scanEmbeddedCaptions, type ClipScan } from "@/lib/video/tracking/clip-scan";
import { withShotDetector } from "@/lib/video/tracking/shot-cuts";
import { detailedScanImprovesSpeakerEvidence, isSpeakerProfileRecoveryMode, shouldScanForDistantSpeaker, speakerDetailFrames, speakerFaceDiagnostics } from "@/lib/video/tracking/speaker-detail";
import { momentsFromScan } from "@/lib/video/tracking/thumbnail-moments";
import { fixCoverAccents } from "@/lib/clips/cover-accents";
import { goalMoment, looksLikeGoalClip } from "@/lib/clips/goal-moment";
import { localAudioCues } from "@/lib/video/hook-envelope";
import { chooseAutoLayout, findChatRegion, panelRect, mergeScenePaths, planGamePath, planGtaviSceneTimeline, planStreamerTimeline, summarizeScan, talksAboutChat, type Rect } from "@/lib/video/tracking/scan-decisions";
import { applyGtaviCharacterAnchors, applyGtaviDialogueAnchors, applyGtaviVehicleAnchors, applyStreamerCharacterAnchors, compactGtaviCropPath, gtaviGameZoom, isolatedGtaviCuts, planGtaviCaptionY, planGtaviPlayerLock, type GtaviPersonSample } from "@/lib/video/tracking/gtavi-framing";
import { cameraJitter } from "@/lib/video/framing/plan-check";
import { smoothPlanJumps } from "@/lib/video/framing/jump-smoothing";
import { hookCameraCropWidth, hookStabilizationImproves, shouldRetryHookStabilization } from "@/lib/video/tracking/hook-camera";
import { HOOK_SUBTITLE_CONFIDENCE, hookSubtitleMaskFromRegion } from "@/lib/video/tracking/hook-subtitles";
import { EXTERIOR_CAMERA_TRACKING } from "@/lib/video/framing/exterior-camera";
import { venueFromColors } from "@/lib/video/framing/sports-play";
import { spansOutsideCrop } from "@/lib/video/framing/scoreboard";
import { withScreenLabels } from "@/lib/clips/screen-labels";
import { DEFAULT_MEME_STYLE, withMemeText } from "@/lib/clips/humor";
import { CAMERA_PANEL_HEIGHT, CAMERA_SHARE, CHARLA_CAMERA_SHARE, GTAVI_CAMERA_SHARE, GTAVI_SMALL_CAMERA_SHARE, gtaviGameplayPanel, streamerPanelHeights, type StreamerPanels } from "@/lib/video/tracking/streamer-panels";
import { cutTimesOf, intersectSpans, snapStreamerChanges, type StreamerShot } from "@/lib/video/tracking/streamer-shots";
import { streamerStackSpans } from "@/lib/clips/manual-edit";
import { autoAlternatives, findTextFocus, learnedChoice, planModeSpans, voiceOnScreen, withSecondCamera, type AutoFramingLayout, type ModeSpan } from "@/lib/video/tracking/auto-framing";
import { detectSportsObjects, getSportsDetector, sportSeenInFrames, sportsFrameSize } from "@/lib/video/tracking/sports-detector";
import { analyseFrames } from "@/lib/video/tracking/frames";
import { channelOfProject, readAutoLearning } from "@/lib/clips/auto-learning";
import { defaultImprovements } from "@/lib/clips/render-defaults";
import { planKingLeagueLogoAnchor } from "@/lib/video/framing/king-league-logo";
import type { AutoLayout } from "@/lib/video/tracking/scan-decisions";

/**
 * "Automático"'s second opinion: the framing it chose came out badly, so the clip is made again with the next best
 * one. The scan of the clip is reused.
 */
type AutoRetry = { scan: ClipScan | null; layout: AutoFramingLayout; why: string; tried: AutoFramingLayout[] };

/** Short reasons for a framing picked by hand («Probar otro encuadre») when it was not among the alternatives. */
const FRAMING_REASONS: Record<AutoFramingLayout, string> = {
  follow: "Seguir a la persona que habla.",
  motion: "Seguir el movimiento principal.",
  kick_streamer: "Cámara del streamer arriba y juego abajo.",
  blur: "Mostrar el cuadro completo con fondo.",
};

/**
 * The hook cut clean: at the words when the transcript has precise times, at the pauses of the audio otherwise, never
 * longer than about 3 s (see lib/clips/hook and hook-audio). Times in and out are seconds of the clip. Whatever goes
 * wrong, the hook is used as it was.
 */
async function cleanTeaser(span: TeaserSpan, context: { sourcePath: string; clipStart: number; clipLength: number; words: TimedWord[] | null }): Promise<TeaserSpan> {
  const absolute = { start: span.start + context.clipStart, end: span.end + context.clipStart };
  let cleaned = absolute;
  try {
    if (context.words && context.words.length >= 4) cleaned = snapHookToWords(absolute, context.words);
    else {
      const [startLevels, endLevels] = await Promise.all([measureEnvelope(context.sourcePath, absolute.start - 0.6, 1.2), measureEnvelope(context.sourcePath, absolute.end - 0.6, 1.2)]);
      cleaned = cleanHookByAudio(absolute, startLevels, endLevels);
    }
  } catch {
    return span;
  }
  const start = Math.max(0.5, cleaned.start - context.clipStart);
  const end = Math.min(context.clipLength, cleaned.end - context.clipStart);
  return end - start >= 1 && end - start <= 5 ? { start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000 } : span;
}

/** Second of the clip (from its start) where a goal is scored, or null: see lib/clips/goal-moment. */
async function goalMomentOf(sourcePath: string, clip: { title: string; hook: string; reason: string; startSeconds: number; endSeconds: number }, allowAudioOnly = false) {
  const text = `${clip.title} ${clip.hook} ${clip.reason}`;
  // Explicit football-ball tracking can use a strong crowd roar even when the clip has no useful transcript.
  if (!allowAudioOnly && !looksLikeGoalClip(text)) return null;
  const cues = await localAudioCues(sourcePath, { start: clip.startSeconds, end: clip.endSeconds });
  const at = goalMoment({ text, length: clip.endSeconds - clip.startSeconds, allowAudioOnly, cues: cues.map((cue) => ({ peakSeconds: cue.peakSeconds - clip.startSeconds, excessDb: cue.excessDb })) });
  if (at !== null) console.info("Goal moment found", { at, loudestDb: Math.round(Math.max(...cues.map((cue) => cue.excessDb))) });
  return at;
}

/** The streamer layout of one clip: the two boxes, the moving game panel and the spans where it shows. */
type GameCropPath = { keys: Array<{ t: number; x: number; linear?: boolean }>; expression: string };
type StreamerShotPlan = StreamerShot & { gameKeys?: GameCropPath["keys"] };
type StreamerLayout = StreamerPanels & { gameKeys?: GameCropPath["keys"]; gameX?: string | null; stackSpans?: Array<{ start: number; end: number }> | null; shots?: StreamerShotPlan[] | null };

function gtaviVisibleCropWidth(game: StreamerPanels["game"], cameraShare = GTAVI_CAMERA_SHARE) {
  const targetRatio = OUTPUT_WIDTH / streamerPanelHeights(cameraShare).game;
  return game.width / game.height <= targetRatio
    ? game.width
    : Math.max(2, Math.floor((game.height * targetRatio) / 2) * 2);
}




import { probeStreams, probeSubtitleTracks, VideoProcessingError } from "@/lib/video/ffmpeg";
import { OUTPUT_HEIGHT, OUTPUT_WIDTH, renderVerticalClip } from "@/lib/video/render";
import { longestFacelessSeconds, plannedActionReview, plannedFaceReview, reviewPictureProblems, reviewStreamerCamera } from "@/lib/video/tracking/review";
import { actionFramingQuality, correctFixedCropFromRenderedFaces, correctFollowCropFromRenderedFaces, correctMotionCropFromRenderedAction, faceFramingQuality, findThumbnailMoments, planFixedCrop, planFollowCrop, planMotionCrop, reviewRenderedAction, reviewRenderedFaces, shouldKeepFramingCorrection } from "@/lib/video/faces";
import { identifySportsProfile } from "@/lib/video/sports";
import { coverBrand, renderThumbnail } from "@/lib/video/thumbnail";
import { fallbackCoverText, writeCoverText } from "@/lib/ai/thumbnail-text";
import { DEFAULT_RENDER_OPTIONS, failure, maxRetries } from "../shared";
import { assessTechnicalQuality, FACELESS_STRETCH_REVIEW_SECONDS } from "@/lib/video/quality-score";

/** Clips whose technical score falls below this are flagged for review (still delivered). */
const QUALITY_GATE_MIN_SCORE = 80;
/** Smallest median face width (share of the source width) for which the whole-picture fallback is still worth it. */
const WHOLE_PICTURE_MIN_FACE_WIDTH = 0.14;


export async function processRender(task: RenderTask, attempt: number) {
  // Films are edited footage with real cuts and dissolves: their cuts come from TransNetV2. On the 5 film clips checked
  // by eye it found 4 real cuts FFmpeg missed (3 hard cuts, 1 fade from black) against 1 false one (a screen turning on).
  // Hand-held clips keep FFmpeg's, whose «cuts» on whip pans hide framing jumps best (see shot-cuts.ts).
  const [saved] = await getDatabase().select({ renderOptions: clips.renderOptions }).from(clips).where(and(eq(clips.id, task.clipId), eq(clips.ownerId, task.ownerId))).limit(1);
  const contentMode = saved?.renderOptions?.contentMode;
  const editedFootage = contentMode === "movie_story" || contentMode === "movie_highlights";
  await withShotDetector(editedFootage ? "transnet" : "ffmpeg", async () => {
    // At most one second opinion: the first framing came out badly, the next best one is tried once.
    let retry: AutoRetry | undefined;
    for (let round = 0; round < 2; round += 1) {
      const next = await renderOnce(task, attempt, retry);
      if (!next) return;
      retry = next;
    }
  });
}

async function renderOnce(task: RenderTask, attempt: number, reuse?: AutoRetry): Promise<AutoRetry | undefined> {
  const db = getDatabase();
  const [clip] = await db.select().from(clips).where(and(eq(clips.id, task.clipId), eq(clips.ownerId, task.ownerId))).limit(1);
  if (!clip || clip.renderState === "completed" || clip.renderState === "none" || clip.renderState === "paused") return;
  const selectedPreset = isRenderPreset(clip.renderOptions?.renderPreset) ? RENDER_PRESETS[clip.renderOptions.renderPreset] : null;
  const performanceProfile = selectedPreset && "performanceProfile" in selectedPreset
    ? selectedPreset.performanceProfile
    : await getRenderPerformanceProfile().catch((error: unknown) => {
    console.warn("Render profile unavailable; using medium", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
    return "medium" as const;
  });
  const crf = selectedPreset?.crf ?? 18;
  const update = (values: Partial<typeof clips.$inferInsert>) => db.update(clips).set({ ...values, updatedAt: new Date() }).where(and(eq(clips.id, clip.id), notInArray(clips.renderState, ["paused", "none"])));
  // Repair legacy/inconsistent saved render options before choosing the filter graph. If subject boxes
  // survived alongside an old blur layout, the boxes mean the user asked for camera tracking. An explicit
  // blur request from the UI replaces the saved options and has no subject boxes, so it remains intentional.
  let options: ClipRenderOptions = normalizeManualMotionLayout(clip.renderOptions ?? DEFAULT_RENDER_OPTIONS);
  // Older generated clips did not save the Kick profile in renderOptions. Recover only the explicit GTAVI choice
  // from the source generation job so those clips gain the new framing when they are rerendered; Normal stays as-is.
  if (options.layout === "kick_streamer" && options.kickStreamerProfile === undefined) {
    const [generation] = await db.select({ options: videoJobs.options }).from(videoJobs)
      .where(and(eq(videoJobs.id, clip.generationJobId), eq(videoJobs.ownerId, clip.ownerId))).limit(1);
    const jobOptions = generation?.options;
    const nested = jobOptions?.clipRequest;
    const request = nested && typeof nested === "object" ? nested : jobOptions;
    if (request && typeof request === "object" && "contentMode" in request && request.contentMode === "kick_streamer"
      && "kickStreamerProfile" in request && request.kickStreamerProfile === "gtavi") {
      options = { ...options, kickStreamerProfile: "gtavi" };
    }
  }
  const gtaviStreamerMode = options.layout === "kick_streamer" && options.kickStreamerProfile === "gtavi";
  // GTAVI «Cámara pequeña, más juego» gives the game more of the frame.
  const gtaviCameraShare = options.gtaviMoreGameplay === true ? GTAVI_SMALL_CAMERA_SHARE : GTAVI_CAMERA_SHARE;
  // GTAVI only snaps the game crop on real, isolated cuts; fast racing and crashes pan instead (see isolatedGtaviCuts).
  const streamerCutMarks = (clipScan: ClipScan) => gtaviStreamerMode ? isolatedGtaviCuts(sceneCutMarks(clipScan), clipScan.times) : scanCutMarks(clipScan);
  // GTAVI «Seguir la acción» lets crashes and shots lead the game crop more.
  const gameActionTuning = gtaviStreamerMode && options.gtaviActionFollow === true ? { actionShareCap: 0.9 } : {};
  // «Charla y reacciones»: bigger webcam panel; every other Kick profile keeps its own share.
  const charlaStreamerMode = options.layout === "kick_streamer" && options.kickStreamerProfile === "charla";
  const musicModeRequested = options.contentMode === "music";
  // "Edición viral" brings its own zooms and hook text: the render's automatic punch-ins and the ADELANTO label would double them.
  if (options.viralEdit?.enabled && process.env.CLIPS_VIRAL_EDIT !== "false") options = { ...options, autoZoom: false, plainHook: true };
  const movieStoryRequested = options.contentMode === "movie_story";
  if (movieStoryRequested && options.layout === "follow") options = { ...options, busyScene: true };
  const hookModeRequested = options.layout === "follow" && options.contentMode === "hook";
  const kingLeagueModeRequested = options.contentMode === "king_league_italy";

  const [asset] = await db.select().from(mediaAssets).where(and(eq(mediaAssets.id, clip.assetId), eq(mediaAssets.ownerId, clip.ownerId))).limit(1);
  if (!asset || asset.state !== "uploaded") {
    await update({ renderState: "failed", renderErrorCode: "source_unavailable", renderErrorMessage: "El archivo original ya no está disponible." });
    return;
  }
  const hookPanelKind = asset.hookPanelKind ?? (asset.hookImageObjectKey ? "image" : null);
  const [hookVideoAsset] = hookModeRequested && hookPanelKind === "video" && asset.hookVideoAssetId
    ? await db.select().from(mediaAssets).where(and(eq(mediaAssets.id, asset.hookVideoAssetId), eq(mediaAssets.hookVideoParentAssetId, asset.id), eq(mediaAssets.ownerId, clip.ownerId), eq(mediaAssets.state, "uploaded"))).limit(1)
    : [undefined];
  const hasHookImage = (hookPanelKind === "image" || hookPanelKind === null) && Boolean(asset.hookImageObjectKey && asset.hookImageAspectRatio && asset.hookImageAspectRatio > 0);
  const hasHookVideo = hookPanelKind === "video" && Boolean(hookVideoAsset?.mediaType.startsWith("video/"));
  if (hookModeRequested && (!asset.mediaType.startsWith("video/") || (!hasHookImage && !hasHookVideo))) {
    await update({ renderState: "failed", renderErrorCode: "hook_panel_unavailable", renderErrorMessage: "El modo Hook necesita un video principal y una imagen o video válido para el panel inferior." });
    return;
  }
  if (kingLeagueModeRequested && ((!asset.mediaType.startsWith("video/") && asset.hasVideo !== true) || !asset.kingLeagueLogoObjectKey || !asset.kingLeagueLogoAspectRatio || asset.kingLeagueLogoAspectRatio <= 0)) {
    await update({ renderState: "failed", renderErrorCode: "king_league_logo_unavailable", renderErrorMessage: "King League Italy necesita un video y el logo de campaña adjunto." });
    return;
  }
  if (movieStoryRequested && (!options.storyNarrationText || !options.storyNarrationAudioKey)) {
    await update({ renderState: "failed", renderErrorCode: "movie_narration_unavailable", renderErrorMessage: "Falta el audio de voz en off de esta parte. Vuelve a generar las partes en modo Película." });
    return;
  }

  const workDirectory = await mkdtemp(join(tmpdir(), `clipia-render-${clip.id}-`));
  try {
    await update({ renderState: "running", renderProgress: 3, renderErrorCode: null, renderErrorMessage: null });
    // The source is read in place: copying a long video for every clip would cost gigabytes of disk writes.
    const sourcePath = getLocalObjectPath(asset.objectKey);
    const narrationPath = movieStoryRequested ? getLocalObjectPath(options.storyNarrationAudioKey!) : null;
    const hookImagePath = hookModeRequested && hasHookImage ? getLocalObjectPath(asset.hookImageObjectKey!) : null;
    const hookBottomVideoPath = hookModeRequested && hasHookVideo && hookVideoAsset ? getLocalObjectPath(hookVideoAsset.objectKey) : null;
    const hookBottomVideoStartSeconds = hookModeRequested && hookVideoAsset
      ? Math.max(0, Math.min(options.hookBottomStartSeconds ?? asset.hookVideoStartSeconds ?? 0, Math.max(0, (hookVideoAsset.durationSeconds ?? 0) - 0.05)))
      : 0;
    const kingLeagueLogoPath = kingLeagueModeRequested ? getLocalObjectPath(asset.kingLeagueLogoObjectKey!) : null;
    // `hasVideo` can be stale on assets created before stream probing finished (or by an old worker).
    // Probe the actual source for every render so video MIME types never hide tracking in the UI while
    // the worker mistakenly renders the audio-only background.
    const [sourceStreams, hookHasSubtitleTrack, hookBottomStreams] = await Promise.all([
      probeStreams(sourcePath),
      hookModeRequested
        ? probeSubtitleTracks(sourcePath).catch((error: unknown) => {
          console.info("Hook subtitle-track check unavailable", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
          return false;
        })
        : Promise.resolve(false),
      hookBottomVideoPath ? probeStreams(hookBottomVideoPath) : Promise.resolve(null),
    ]);
    await update({ renderProgress: 8 });
    const hasVideo = sourceStreams.hasVideo;
    const hasAudio = sourceStreams.hasAudio;
    const hookBottomAspectRatio = hookBottomStreams?.width && hookBottomStreams.height ? hookBottomStreams.width / hookBottomStreams.height : null;
    const hookLowerPanelHeight = hookModeRequested
      ? hookBottomVideoPath && hookBottomAspectRatio
        ? hookImagePanelHeight(hookBottomAspectRatio)
        : hookImagePath && asset.hookImageAspectRatio
          ? hookImagePanelHeight(asset.hookImageAspectRatio)
          : null
      : null;
    if (hookModeRequested && hookBottomVideoPath && (!hookBottomStreams?.hasVideo || !hookBottomAspectRatio)) throw new VideoProcessingError("El video inferior de Hook no contiene una pista de video utilizable.", "hook_panel_video_missing");
    if (hookModeRequested && !hasVideo) throw new VideoProcessingError("El modo Hook necesita un archivo de video con imagen.", "hook_video_stream_missing");
    if (options.manualEdit) {
      const rangeProblem = validateManualEditRange(options.manualEdit, clip.endSeconds - clip.startSeconds);
      if (rangeProblem) throw new VideoProcessingError(rangeProblem, "manual_edit_range_invalid");
      if (sourceStreams.width && sourceStreams.height) {
        const splitGeometryProblem = validateManualSplitGeometry(options.manualEdit, sourceStreams.width / sourceStreams.height);
        if (splitGeometryProblem) throw new VideoProcessingError(splitGeometryProblem, "manual_split_geometry_invalid");
      }
    }
    if (asset.hasVideo !== hasVideo) {
      await db.update(mediaAssets).set({ hasVideo }).where(eq(mediaAssets.id, asset.id));
    }
    let transcript: { timedSegments: TimedSegment[] | null; timedWords: TimedWord[] | null; language: string | null; provider: string } | undefined;
    // Speech timing helps every framing (who talks, chat mentions), and "Automático" only knows the mode later.
    if (hasVideo || options.captions) {
      const [stored] = await db.select({ timedSegments: transcripts.timedSegments, timedWords: transcripts.timedWords, language: transcripts.language, provider: transcripts.provider }).from(transcripts).where(and(eq(transcripts.jobId, clip.transcriptJobId), eq(transcripts.ownerId, clip.ownerId))).limit(1);
      transcript = stored;
    }
    // Both speaker modes use the same sustained-turn handoff rules. Kick changes clip discovery only;
    // identity, centering, occlusion recovery and split-screen decisions stay shared with conversations.
    let tracking: Awaited<ReturnType<typeof planFollowCrop>> | Awaited<ReturnType<typeof planMotionCrop>> = null;
    let hookBottomTracking: Awaited<ReturnType<typeof planFollowCrop>> = null;
    // Kick gameplay streams: webcam on top and game below, when the stream shows a webcam overlay. The game panel can
    // follow the game action, and the parts where the streamer fills the screen use the normal speaker framing.
    let streamerPanels: StreamerLayout | null = null;
    const reportTrackingProgress = (fraction: number) => {
      const renderProgress = 10 + Math.floor(Math.max(0, Math.min(1, fraction)) * 22);
      void update({ renderProgress }).catch(() => undefined);
    };
    await update({ renderProgress: 10 });
    const clipDuration = clip.endSeconds - clip.startSeconds;
    // Word or segment timing scopes the detail scan to moments when someone is actually speaking.
    const speechSource = transcript?.timedWords?.length ? transcript.timedWords : transcript?.timedSegments ?? [];
    const speechIntervals = speechSource.flatMap((item) => {
      if (item.end <= clip.startSeconds || item.start >= clip.endSeconds) return [];
      return [{ start: Math.max(0, item.start - clip.startSeconds), end: Math.min(clipDuration, item.end - clip.startSeconds) }];
    });
    const clipText = (transcript?.timedSegments ?? [])
      .filter((segment) => segment.end > clip.startSeconds && segment.start < clip.endSeconds)
      .map((segment) => segment.text.trim())
      .join(" ");
    // One look at the clip, shared by every decision below (lib/video/tracking/clip-scan): the video is decoded once.
    // A second opinion reuses the scan of the first try.
    let scan = (reuse?.scan ?? null) as ClipScan | null;
    const ensureScan = async () => {
      if (scan?.withFaces) return scan;
      scan = await cachedClipScan(asset.id, sourcePath, clip.startSeconds, clip.endSeconds, { wideShotFaces: options.wideShotFaces === true, onProgress: (fraction) => reportTrackingProgress(fraction * 0.7) }).catch((error: unknown) => {
        console.warn("Clip scan failed; each tracker reads the video itself", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
        return null;
      });
      return scan;
    };
    const ensureSpeakerDetailScan = async (speakerFocused: boolean, sceneMode = false, profileRecoveryMode = false) => {
      const base = await ensureScan();
      if (!base || !shouldScanForDistantSpeaker(base, speechIntervals, speakerFocused, sceneMode, profileRecoveryMode)) return base;
      const recoveryFrames = profileRecoveryMode ? speakerDetailFrames(base, speechIntervals, sceneMode) : [];
      const onDetailProgress = (fraction: number) => reportTrackingProgress(0.7 + fraction * 0.3);
      const detailed = await (profileRecoveryMode && recoveryFrames.length
        ? scanClip(sourcePath, clip.startSeconds, clip.endSeconds, {
          wideShotFaces: true,
          halfFaceScanFrames: recoveryFrames,
          preferSharperFaces: true,
          baseScan: base,
          onProgress: onDetailProgress,
        })
        : cachedClipScan(asset.id, sourcePath, clip.startSeconds, clip.endSeconds, {
          wideShotFaces: true,
          onProgress: onDetailProgress,
        })).catch((error: unknown) => {
        console.warn("Detailed speaker scan failed; keeping the original face scan", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
        return null;
      });
      const improved = Boolean(detailed && detailedScanImprovesSpeakerEvidence(base, detailed, speechIntervals, sceneMode, profileRecoveryMode));
      if (profileRecoveryMode) console.info("Speaker profile recovery review", {
        clipId: clip.id,
        sceneMode,
        base: speakerFaceDiagnostics(base, speechIntervals, sceneMode),
        detail: detailed ? speakerFaceDiagnostics(detailed, speechIntervals, sceneMode) : null,
        targetedFrames: recoveryFrames.length,
        accepted: improved,
      });
      if (detailed && improved) {
        scan = detailed;
        console.info("Distant speaker recovered from detailed scan", { clipId: clip.id });
        return detailed;
      }
      return base;
    };
    let foundStreamer: Awaited<ReturnType<typeof planStreamerLayout>> = null;
    // "Automático" (lib/video/tracking/auto-framing): parts of the clip with their own camera (people / action), and
    // whether a few frames of the detector showed a sport the title does not name.
    let autoParts: ModeSpan[] | null = null;
    let sportSeen = false;
    // The reason without the note about parts (used when the clip ends up with one framing after all).
    let singleReason: string | undefined;
    // «Probar otro encuadre» or a second opinion: the framing is not "Automático"'s own first choice.
    const forcedLayout = reuse?.layout ?? options.autoTry;
    // "Automático": this clip's framing mode from what its picture shows (people talking, gameplay with a webcam,
    // sport or action, a narrator off screen, a still screen with text, or nothing clear).
    if ((options.autoLayout === true || kingLeagueModeRequested) && !options.manualEdit && hasVideo) {
      const scanned = await ensureSpeakerDetailScan(false);
      if (scanned) {
        const cuts = scanCutMarks(scanned);
        const summary = summarizeScan(scanned, cuts);
        // A sport by its name in the title, or by its picture (a grass field, a court) with play moving on it.
        let sport = Boolean(identifySportsProfile([asset.originalName, clip.title, clip.excerpt].filter(Boolean).join("\n"))) || (Boolean(venueFromColors(scanned.colors)) && summary.motionShare >= 0.15);
        // In doubt (movement, few faces, no title or colours saying it), four frames through the sports detector.
        if (!sport && !summary.portrait && summary.motionShare >= 0.12 && summary.faceShare < 0.5) {
          sportSeen = await sportSeenInFrames(sourcePath, clip.startSeconds, clipDuration, scanned.sourceWidth, scanned.sourceHeight).catch(() => false);
          sport = sportSeen;
        }
        // Looking for a webcam overlay costs a dozen sharp frames: only when the picture could be gameplay.
        if (!summary.portrait && summary.bigFaceShare < 0.45) {
          foundStreamer = await planStreamerLayout(sourcePath, clip.startSeconds, clip.endSeconds).catch(() => null);
        }
        // Faces on screen while someone off screen talks (a narrator, a voice-over).
        const voice = !summary.portrait && summary.faceShare >= 0.25 ? voiceOnScreen(scanned, cuts) : null;
        const narrator = Boolean(voice?.offScreen);
        // A still screen with text (a tweet, a slide): its text area is shown bigger.
        const textFocus = !summary.portrait && summary.faceShare < 0.25 && summary.motionShare < 0.15 ? findTextFocus(scanned.tiles, scanned.sourceWidth, scanned.sourceHeight) : null;
        const context = { overlay: Boolean(foundStreamer), sport, narrator, text: Boolean(textFocus) };
        let choice: AutoLayout = chooseAutoLayout(summary, context);
        let alternatives = autoAlternatives(summary, context, choice.layout);
        const swap = (next: AutoLayout, reason: string) => {
          alternatives = [{ layout: choice.layout, reason: FRAMING_REASONS[choice.layout], ...(choice.layout === "kick_streamer" ? { streamerLayout: true } : {}) }, ...alternatives.filter((candidate) => candidate.layout !== next.layout)];
          choice = { ...next, reason };
        };
        // What the owner keeps choosing instead in this channel (their own changes), unless a framing was asked for.
        if (!kingLeagueModeRequested && !forcedLayout && !summary.portrait) {
          const learning = await channelOfProject(clip.projectId).then(readAutoLearning).catch(() => null);
          const learned = learnedChoice(choice, alternatives, learning);
          if (learned) swap(learned, learned.reason);
        }
        if (forcedLayout && forcedLayout !== choice.layout) {
          const forced = alternatives.find((candidate) => candidate.layout === forcedLayout) ?? { layout: forcedLayout, reason: FRAMING_REASONS[forcedLayout], ...(forcedLayout === "kick_streamer" ? { streamerLayout: true } : {}) };
          swap(forced, reuse ? `Segunda opinión: ${reuse.why} ${forced.reason}` : `Elegido con «Probar otro encuadre»: ${forced.reason}`);
        }
        const tried = [...new Set([...(options.autoTried ?? []), ...(reuse?.tried ?? []), choice.layout])];
        alternatives = alternatives.filter((candidate) => !tried.includes(candidate.layout));
        // One clip that changes between people talking and action: each part gets its own camera.
        if ((choice.layout === "follow" || choice.layout === "motion") && !summary.portrait && !narrator) autoParts = planModeSpans(scanned, cuts);
        const reason = autoParts
          ? `${choice.reason} ${choice.layout === "follow" ? "En las partes de acción se sigue el movimiento." : "Cuando alguien habla a cámara, se le sigue a él."}`
          : choice.reason;
        singleReason = choice.reason;
        // The improvements of the framing actually chosen (lib/clips/render-defaults), without touching the ones the
        // owner set: the calm camera of the streamer layout, 60 fps for action…
        const improvements = Object.fromEntries(Object.entries(defaultImprovements(choice.layout, {
          contentMode: options.contentMode,
          busyScene: options.busyScene,
          kickStreamerProfile: options.kickStreamerProfile,
        })).filter(([key]) => options[key as keyof ClipRenderOptions] === undefined)) as Partial<ClipRenderOptions>;
        options = {
          ...options,
          ...improvements,
          layout: choice.layout,
          autoLayoutReason: reason,
          autoAlternatives: alternatives,
          autoTried: tried,
          autoTry: undefined,
          autoParts: autoParts ?? undefined,
          textFocus: choice.layout === "blur" && textFocus ? textFocus : undefined,
          ...(choice.streamerLayout ? { streamerLayout: true } : {}),
        };
        console.info("Automatic framing mode", { clipId: clip.id, layout: choice.layout, reason, alternatives: alternatives.map((candidate) => candidate.layout), forced: forcedLayout ?? null, sportSeen, narrator, voiceAgreement: voice ? Number(voice.agreement.toFixed(2)) : null, textFocus, parts: autoParts?.map((part) => `${part.state} ${part.start.toFixed(1)}-${part.end.toFixed(1)}`), ...summary });
      }
    }
    let renderOptions = options;
    // GTAVI: the scenes of the clip (webcam over the game, full-screen camera, game alone), when the stream switches between them.
    let gtaviSceneSpans: Array<{ start: number; end: number; state: "stack" | "cam" | "game" }> = [];
    const speakerSegments = (transcript?.timedSegments ?? []).flatMap((segment) => {
      if (!segment.speaker || segment.end <= clip.startSeconds || segment.start >= clip.endSeconds) return [];
      return [{ start: Math.max(0, segment.start - clip.startSeconds), end: Math.min(clipDuration, segment.end - clip.startSeconds), speaker: segment.speaker }];
    });
    const automaticFullFrameCoverage = !options.manualEdit
      && sourceStreams.width !== null && sourceStreams.height !== null && sourceStreams.width > sourceStreams.height
      ? 0.7
      : undefined;
    // Most transcription models provide word timestamps but no speaker IDs. Use speech timing to ignore
    // listener reactions and head turns when estimating who is talking from lip movement.
    const motionContext = [asset.originalName, clip.title, clip.excerpt, clipText].filter(Boolean).join("\n").slice(0, 12_000);
    if (!options.manualEdit && (options.layout === "follow" || options.layout === "exterior" || options.layout === "kick_streamer") && hasVideo) {
      const configuredFollowTargets = options.followTargets ?? (options.followTarget ? [options.followTarget] : []);
      const requestedFollowTargets = configuredFollowTargets.slice(0, 2);
      if (requestedFollowTargets.length > 2 || requestedFollowTargets.some((target) => target.t > clipDuration)) {
        throw new VideoProcessingError("Una cara marcada queda fuera del recorte seleccionado. Vuelve al editor y marca ambas dentro del clip.", "manual_speaker_target_out_of_range");
      }
      const manualTargets = requestedFollowTargets;
      const streamerMode = options.layout === "kick_streamer";
      if (streamerMode && (options.streamerLayout === true || gtaviStreamerMode)) {
        // «Charla y reacciones» is planned again with its own bigger webcam share (the shared early plan used the default one).
        const detectedStreamer = (!gtaviStreamerMode && !charlaStreamerMode ? foundStreamer : null) ?? await planStreamerLayout(sourcePath, clip.startSeconds, clip.endSeconds, manualTargets[0], gtaviStreamerMode ? 0.32 : 0.22, gtaviStreamerMode ? gtaviCameraShare : charlaStreamerMode ? CHARLA_CAMERA_SHARE : CAMERA_SHARE, gtaviStreamerMode).catch((error: unknown) => {
          console.warn("Streamer layout analysis failed; following the speaker instead", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
          return null;
        });
        const scanned = await ensureScan();
        const streamer = detectedStreamer ?? (gtaviStreamerMode && scanned
          ? await planStreamerLayoutFromScan(sourcePath, clip.startSeconds, clip.endSeconds, scanned, 0.32, gtaviCameraShare)
          : null);
        if (!detectedStreamer && streamer && gtaviStreamerMode) {
          console.info("GTAVI streamer webcam recovered from the clip scan", { clipId: clip.id, samples: streamer.samples });
        }
        if (streamer) {
          streamerPanels = { camera: streamer.camera, game: streamer.game, ...(gtaviStreamerMode ? { cameraShare: gtaviCameraShare, gameFit: true } : charlaStreamerMode ? { cameraShare: CHARLA_CAMERA_SHARE } : {}) };
          const moved = "segments" in streamer && streamer.segments && streamer.segments.length > 1 ? streamer.segments : null;
          if (scanned && moved) {
            // Each detected webcam place gets its own source crop. GTAVI keeps the output's two-panel layout fixed.
            const cuts = streamerCutMarks(scanned);
            const placed = snapStreamerChanges(moved, cutTimesOf(scanned.times, cuts));
            const chat = findChatRegion(scanned.tiles, scanned.sourceWidth, scanned.sourceHeight);
            const showChat = Boolean(chat) && talksAboutChat(clipText);
            let hasFullCamera = false;
            const stackSpans: Array<{ start: number; end: number }> = [];
            const shots: StreamerShotPlan[] = placed.map((segment) => {
              const overlay = panelRect(segment.camera, scanned.sourceWidth, scanned.sourceHeight);
              const timeline = gtaviStreamerMode ? [] : planStreamerTimeline(scanned, cuts, overlay);
              if (!gtaviStreamerMode) {
                stackSpans.push(...intersectSpans(timeline.filter((span) => span.state === "stack"), segment));
                if (intersectSpans(timeline.filter((span) => span.state === "cam"), segment).length) hasFullCamera = true;
              }
              const gamePanel = gtaviStreamerMode
                ? gtaviGameplayPanel(segment.camera, scanned.sourceWidth, scanned.sourceHeight, segment.game)
                : segment.game;
              const plannedGame = planGamePath(scanned, cuts, { camera: segment.camera, game: gamePanel }, overlay, chat, showChat, gtaviStreamerMode ? gtaviVisibleCropWidth(gamePanel, gtaviCameraShare) : gamePanel.width, gameActionTuning);
              const game = gtaviStreamerMode ? compactGtaviCropPath(plannedGame, scanned.duration, cuts, 1, gtaviVisibleCropWidth(gamePanel, gtaviCameraShare) * 0.72) : plannedGame;
              return { start: segment.start, end: segment.end, camera: segment.camera, game: { ...gamePanel, x: game.keys[0]?.x ?? gamePanel.x }, gameX: game.keys.length > 1 ? game.expression : null, gameKeys: game.keys, ...(gtaviStreamerMode ? { gameFit: true } : {}) };
            });
            streamerPanels = gtaviStreamerMode
              ? { camera: shots[0].camera, game: shots[0].game, gameX: shots[0].gameX, gameKeys: shots[0].gameKeys, shots, gameFit: true, cameraShare: gtaviCameraShare }
              : stackSpans.length
              ? { camera: shots[0].camera, game: shots[0].game, gameX: shots[0].gameX, gameKeys: shots[0].gameKeys, shots, stackSpans: hasFullCamera ? stackSpans : null, ...(gtaviStreamerMode ? { gameFit: true, cameraShare: gtaviCameraShare } : charlaStreamerMode ? { cameraShare: CHARLA_CAMERA_SHARE } : {}) }
              : null;
            console.info("Kick streamer layout with the webcam in several places", { clipId: clip.id, samples: streamer.samples, shots: shots.map((shot) => `${shot.start.toFixed(1)}-${shot.end.toFixed(1)} cam ${shot.camera.x},${shot.camera.y}`), fullCamera: hasFullCamera, fixedTwoPanel: gtaviStreamerMode, chat, showChat });
          } else if (scanned) {
            const cuts = streamerCutMarks(scanned);
            const overlay = panelRect(streamer.camera, scanned.sourceWidth, scanned.sourceHeight);
            // GTAVI streamers switch between the webcam over the game, the full-screen camera and the game alone: each scene gets
            // its own framing (the stacked panels, the face, the action). Off with CLIPS_GTAVI_SCENES=false.
            const scenes = gtaviStreamerMode && process.env.CLIPS_GTAVI_SCENES !== "false" ? planGtaviSceneTimeline(scanned, cuts, overlay) : null;
            const mixedScenes = Boolean(scenes?.some((span) => span.state !== "stack"));
            gtaviSceneSpans = mixedScenes ? scenes ?? [] : [];
            const timeline = gtaviStreamerMode ? (mixedScenes ? scenes ?? [] : []) : planStreamerTimeline(scanned, cuts, overlay);
            const stackSpans = timeline.filter((span) => span.state === "stack").map(({ start, end }) => ({ start, end }));
            const chat = findChatRegion(scanned.tiles, scanned.sourceWidth, scanned.sourceHeight);
            const showChat = Boolean(chat) && talksAboutChat(clipText);
            const gamePanel = gtaviStreamerMode
              ? gtaviGameplayPanel(streamer.camera, scanned.sourceWidth, scanned.sourceHeight, streamer.game)
              : streamer.game;
            const plannedGame = planGamePath(scanned, cuts, { camera: streamer.camera, game: gamePanel }, overlay, chat, showChat, gtaviStreamerMode ? gtaviVisibleCropWidth(gamePanel, gtaviCameraShare) : gamePanel.width, gameActionTuning);
            const game = gtaviStreamerMode ? compactGtaviCropPath(plannedGame, scanned.duration, cuts, 1, gtaviVisibleCropWidth(gamePanel, gtaviCameraShare) * 0.72) : plannedGame;
            streamerPanels = gtaviStreamerMode
              ? { ...streamerPanels, gameFit: true, cameraShare: gtaviCameraShare, gameX: game.keys.length > 1 ? game.expression : null, game: { ...gamePanel, x: game.keys[0]?.x ?? gamePanel.x }, gameKeys: game.keys, stackSpans: mixedScenes ? stackSpans : null }
              : stackSpans.length
                ? { ...streamerPanels, gameX: game.keys.length > 1 ? game.expression : null, game: { ...gamePanel, x: game.keys[0]?.x ?? gamePanel.x }, gameKeys: game.keys, stackSpans: timeline.some((span) => span.state === "cam") ? stackSpans : null }
                // The streamer fills the screen in the whole clip: the normal speaker framing suits it.
                : null;
            console.info("Kick streamer layout", { clipId: clip.id, samples: streamer.samples, camera: streamer.camera, game: streamer.game, timeline: timeline.map((span) => `${span.state} ${span.start.toFixed(1)}-${span.end.toFixed(1)}`), chat, showChat, gameKeys: game.keys.length });
          } else console.info("Kick streamer layout", { clipId: clip.id, samples: streamer.samples, camera: streamer.camera, game: streamer.game });
        }
      }
      // The speaker framing is needed unless the whole clip is the stacked streamer layout.
      const needsSpeaker = !streamerPanels || Boolean(streamerPanels.stackSpans);
      const exteriorMode = options.layout === "exterior";
      const musicMode = options.contentMode === "music" && options.layout === "follow";
      const hookMode = options.contentMode === "hook" && options.layout === "follow";
      const sceneModeSpeakerFollow = options.layout === "follow" && options.busyScene === true && !exteriorMode && !musicMode;
      const profileRecoveryMode = isSpeakerProfileRecoveryMode({
        layout: options.layout,
        exteriorMode,
        manualTargetCount: manualTargets.length,
        streamerMode,
        musicMode,
        hookMode,
      });
      const followOptions = {
        speakers: speakerSegments,
        speechIntervals,
        manualTargets,
        streamerMode,
        smoothCamera: exteriorMode ? EXTERIOR_CAMERA_TRACKING.smoothCamera : musicMode || hookMode || options.smoothCamera === true,
        wideShotFaces: options.wideShotFaces === true,
        splitMode: exteriorMode ? EXTERIOR_CAMERA_TRACKING.splitMode : musicMode || hookMode ? "never" as const : options.splitMode ?? "never",
        focusMonologues: !musicMode && options.focusMonologues === true,
        busyScene: exteriorMode ? EXTERIOR_CAMERA_TRACKING.busyScene : !musicMode && options.layout === "follow" && options.busyScene === true,
        exteriorMode,
        adaptiveSpeakerTurns: options.layout === "follow" && !musicMode,
        musicMode,
        ...(hookMode && hookLowerPanelHeight !== null ? {
          hookStability: "standard" as const,
          hookPanelWidth: OUTPUT_WIDTH,
          hookPanelHeight: RENDER_OUTPUT_HEIGHT - hookLowerPanelHeight,
        } : {}),
        maxAutoFrameCoverage: automaticFullFrameCoverage,
        onProgress: reportTrackingProgress,
      };
      if (exteriorMode) console.info("Exterior camera stabilization enabled", { clipId: clip.id, splitMode: followOptions.splitMode, conservativeSpeakerSwitch: true });
      else if (musicMode) console.info("Music framing enabled", { clipId: clip.id, smoothCamera: followOptions.smoothCamera, splitMode: followOptions.splitMode });
      else if (followOptions.busyScene) console.info("Busy scene framing (Escena movida)", { clipId: clip.id });
      let speakerTrack = needsSpeaker ? await planFollowCrop(sourcePath, clip.startSeconds, clip.endSeconds, { ...followOptions, scan: await ensureSpeakerDetailScan(true, sceneModeSpeakerFollow, profileRecoveryMode) }).catch((error: unknown) => {
        console.error("Speaker tracking failed", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
        return null;
      }) : null;
      if (hookMode && hookBottomVideoPath && hookLowerPanelHeight !== null && hookBottomStreams) {
        const bottomEnd = Math.min(hookBottomStreams.durationSeconds, hookBottomVideoStartSeconds + clipDuration);
        if (bottomEnd > hookBottomVideoStartSeconds + 0.2) {
          hookBottomTracking = await planFollowCrop(hookBottomVideoPath, hookBottomVideoStartSeconds, bottomEnd, {
            hookStability: "standard",
            hookPanelWidth: OUTPUT_WIDTH,
            hookPanelHeight: hookLowerPanelHeight,
            smoothCamera: true,
            splitMode: "never",
            adaptiveSpeakerTurns: true,
            onProgress: reportTrackingProgress,
          }).catch((error: unknown) => {
            console.warn("Hook lower-panel speaker tracking failed", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
            return null;
          });
        }
        console.info("Hook lower panel tracking", { clipId: clip.id, hasTrack: Boolean(hookBottomTracking), startSeconds: hookBottomVideoStartSeconds, sourceDuration: hookBottomStreams.durationSeconds });
      }
      // Escena movida gets its own continuity check. It uses its stricter cut map and only retries this mode's
      // camera path; the Normal speaker-follow path below keeps its existing guard and behavior.
      if (speakerTrack && scan && sceneModeSpeakerFollow) {
        const cutTimes = sceneCutMarks(scan).filter((cut): cut is number => cut != null);
        const jitter = cameraJitter(speakerTrack.keys, cutTimes, speakerTrack.cropWidth, clipDuration);
        if (jitter.jittery) {
          const calmer = await planFollowCrop(sourcePath, clip.startSeconds, clip.endSeconds, { ...followOptions, sceneStabilityPass: true, scan }).catch(() => null);
          if (calmer) {
            const after = cameraJitter(calmer.keys, cutTimes, calmer.cropWidth, clipDuration);
            const preservesSpeakerTrack = calmer.confidence >= speakerTrack.confidence - 0.03
              && calmer.faceEdgeRiskRatio <= speakerTrack.faceEdgeRiskRatio + 0.03;
            const beforeScore = jitter.reversalsPerMinute + jitter.jumpsPerMinute;
            const afterScore = after.reversalsPerMinute + after.jumpsPerMinute;
            if (preservesSpeakerTrack && afterScore < beforeScore) speakerTrack = calmer;
            console.info("Escena movida camera continuity review", { clipId: clip.id, before: jitter, after, preservedSpeakerTrack: preservesSpeakerTrack, calmerPathSelected: speakerTrack === calmer });
          }
        }
      }
      // Hook has its own stability retry because smoothCamera=true intentionally skips the generic follow retry.
      // The source scan and lower image panel are unchanged; only the upper Hook camera path can be replaced.
      if (speakerTrack && scan && hookMode && hookLowerPanelHeight !== null && !manualTargets.length) {
        const cutTimes = scanCutMarks(scan).filter((cut): cut is number => cut != null);
        const jitter = cameraJitter(speakerTrack.keys, cutTimes, speakerTrack.cropWidth, clipDuration);
        const before = {
          reversalsPerMinute: jitter.reversalsPerMinute,
          jumpsPerMinute: jitter.jumpsPerMinute,
          confidence: speakerTrack.confidence,
          faceEdgeRiskRatio: speakerTrack.faceEdgeRiskRatio,
        };
        if (shouldRetryHookStabilization(before)) {
          const calmer = await planFollowCrop(sourcePath, clip.startSeconds, clip.endSeconds, {
            ...followOptions,
            hookStability: "strong",
            scan,
          }).catch(() => null);
          if (calmer) {
            const afterJitter = cameraJitter(calmer.keys, cutTimes, calmer.cropWidth, clipDuration);
            const after = {
              reversalsPerMinute: afterJitter.reversalsPerMinute,
              jumpsPerMinute: afterJitter.jumpsPerMinute,
              confidence: calmer.confidence,
              faceEdgeRiskRatio: calmer.faceEdgeRiskRatio,
            };
            const accepted = hookStabilizationImproves(before, after);
            if (accepted) speakerTrack = calmer;
            console.info("Hook camera stability review", { clipId: clip.id, before, after, strongerPathSelected: accepted });
          }
        }
      }
      // Checked before rendering: a camera that would twitch back and forth is planned again with the calm camera.
      // The scan is reused, so this costs a fraction of a second instead of a second render.
      if (speakerTrack && scan && options.smoothCamera !== true && !manualTargets.length && !followOptions.busyScene) {
        const cutTimes = scanCutMarks(scan).filter((cut): cut is number => cut != null);
        const jitter = cameraJitter(speakerTrack.keys, cutTimes, speakerTrack.cropWidth, clipDuration);
        if (jitter.jittery) {
          const calmer = await planFollowCrop(sourcePath, clip.startSeconds, clip.endSeconds, { ...followOptions, smoothCamera: true, scan }).catch(() => null);
          if (calmer) {
            const after = cameraJitter(calmer.keys, cutTimes, calmer.cropWidth, clipDuration);
            console.info("Nervous camera planned again with the calm camera", { clipId: clip.id, before: jitter, after });
            if (after.reversalsPerMinute + after.jumpsPerMinute < jitter.reversalsPerMinute + jitter.jumpsPerMinute) speakerTrack = calmer;
          }
        }
      }
      if (!streamerPanels && manualTargets.length && (speakerTrack?.manualTrackedTargets ?? 0) < manualTargets.length) {
        throw new VideoProcessingError("No se pudieron reconocer todas las caras marcadas. Elige fotogramas donde ambas personas se vean completas y vuelve a renderizar.", "manual_speaker_face_lost");
      }
      // Plain speaker follow softens sudden jumps that are not a source cut even when the user did not ask for it:
      // a speaker handoff off a cut as a 0.3 s snap reads as a glitch. Other modes keep the opt-in behaviour.
      const autoSmoothJumps = process.env.CLIPS_AUTO_SMOOTH_JUMPS !== "false"
        && options.layout === "follow" && !musicMode && !exteriorMode && !hookMode && !followOptions.busyScene;
      if ((options.smoothJumps === true || autoSmoothJumps) && speakerTrack && scan && !manualTargets.length) {
        const cutTimes = scanCutMarks(scan).filter((cut): cut is number => cut != null);
        speakerTrack = smoothPlanJumps(speakerTrack, cutTimes, { duration: clipDuration });
      }
      // The game alone has no face to follow: those stretches use the action camera, cropped to the same portrait width.
      if (gtaviSceneSpans.some((span) => span.state === "game") && speakerTrack && scan && streamerPanels?.stackSpans) {
        const gameSpans = gtaviSceneSpans.filter((span) => span.state === "game").map(({ start, end }) => ({ start, end }));
        const action = planGamePath(scan, scanCutMarks(scan), { camera: streamerPanels.camera, game: { x: 0, y: 0, width: speakerTrack.cropWidth, height: scan.sourceHeight } }, { x1: 0, y1: 0, x2: 0, y2: 0 }, null, false, speakerTrack.cropWidth, gameActionTuning);
        const keys = mergeScenePaths(speakerTrack.keys, action.keys, gameSpans, scan.duration);
        speakerTrack = { ...speakerTrack, keys, expression: cropExpression(keys), keyframes: keys.length };
        console.info("GTAVI scenes", { clipId: clip.id, scenes: gtaviSceneSpans.map((span) => `${span.state} ${span.start.toFixed(1)}-${span.end.toFixed(1)}`) });
      }
      tracking = speakerTrack;
      if (streamerPanels?.stackSpans && !speakerTrack) streamerPanels = { ...streamerPanels, stackSpans: null };
      if (gtaviStreamerMode && scan) {
        const cuts = streamerCutMarks(scan);
        const contextText = [clip.title, clip.hook, clip.excerpt, clip.reason, clipText].filter(Boolean).join("\n").slice(0, 12_000);
        const chat = findChatRegion(scan.tiles, scan.sourceWidth, scan.sourceHeight);
        const showChat = Boolean(chat) && talksAboutChat(clipText);
        let personSamples: GtaviPersonSample[] = [];
        if (streamerPanels) {
          const detector = await getSportsDetector().catch((error: unknown) => {
            console.info("GTAVI game-person detector unavailable; keeping the action camera", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
            return null;
          });
          if (detector) {
            const size = sportsFrameSize(scan.sourceWidth, scan.sourceHeight);
            const buffer = new Float32Array(3 * 640 * 640);
            let sampleIndex = 0;
            try {
              await analyseFrames(sourcePath, clip.startSeconds, clipDuration, async (frame) => {
                const rgb = new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
                const found = await detectSportsObjects(detector, rgb, size, buffer);
                personSamples.push({ t: sampleIndex, people: found.people, vehicles: found.vehicles ?? [] });
                sampleIndex += 1;
              }, { width: size.width, height: size.height, fps: 1, pixelFormat: "rgb24" });
            } catch (error) {
              if (isCancelled()) throw error;
              console.info("GTAVI game-person scan unavailable; keeping the action camera", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
              personSamples = [];
            }
          }
        }
        let faceSamples = 0;
        let characterSamples = 0;
        let vehicleSamples = 0;
        let dialogueSpans = 0;
        let characterSpans = 0;
        let vehicleSpans = 0;

        let lockedSpans = 0;

        const anchorCharacters = (base: GameCropPath, game: StreamerPanels["game"], overlay: Rect, scope?: { start: number; end: number }) => {
          const framed = applyGtaviCharacterAnchors({
            scan: scan!, cuts, base, cropWidth: game.width, visibleCropWidth: gtaviVisibleCropWidth(game, gtaviCameraShare),
            samples: personSamples, overlay, chat, showChat, scope, focusCharacter: options.gtaviMainCharacter === true,
          });
          characterSamples += framed.personSamples;
          characterSpans += framed.spans.length;
          return framed;
        };
        const anchorVehicles = (base: GameCropPath, game: StreamerPanels["game"], overlay: Rect, scope?: { start: number; end: number }) => {
          const framed = applyGtaviVehicleAnchors({
            scan: scan!, cuts, base, cropWidth: game.width, visibleCropWidth: gtaviVisibleCropWidth(game, gtaviCameraShare),
            samples: personSamples, overlay, chat, showChat, scope, focusVehicle: options.gtaviVehicleFollow === true,
          });
          vehicleSamples += framed.personSamples;
          vehicleSpans += framed.spans.length;
          return framed;
        };
        // The game crop of one webcam place: hold still on a confirmed third-person player (and zoom to it), otherwise
        // the action camera with the character and vehicle anchors; dialogue anchors go on top of either.
        const frameGame = (base: GameCropPath, game: StreamerPanels["game"], overlay: Rect, scope?: { start: number; end: number }) => {
          const visibleCropWidth = gtaviVisibleCropWidth(game, gtaviCameraShare);
          const lock = options.gtaviActionFollow === true ? null : planGtaviPlayerLock({
            scan: scan!, samples: personSamples, cropWidth: game.width, visibleCropWidth, overlay, chat, showChat, scope,
            loose: options.gtaviSteadyChase === true || options.gtaviMainCharacter === true,
          });
          if (lock) lockedSpans += 1;
          const character = lock ? { path: lock.path, changed: true } : anchorCharacters(base, game, overlay, scope);
          const vehicle = lock ? { path: lock.path, changed: false } : anchorVehicles(character.path, game, overlay, scope);
          const framed = applyGtaviDialogueAnchors({
            scan: scan!, cuts, base: vehicle.path, cropWidth: game.width, visibleCropWidth, overlay, chat, showChat, contextText,
            ...(scope ? { scope } : {}), minimumPeople: 1,
          });
          faceSamples += framed.faceSamples;
          dialogueSpans += framed.spans.length;
          let result = framed.changed ? framed.path : vehicle.changed ? vehicle.path : character.path;
          const changed = framed.changed || vehicle.changed || character.changed;
          // «Juego más firme en persecuciones»: a slower pan limit for the action camera (a locked crop already holds still).
          if (options.gtaviSteadyChase === true && !lock) result = compactGtaviCropPath(result, scan!.duration, cuts, 1, visibleCropWidth * 0.35);
          return { result, changed: changed || (options.gtaviSteadyChase === true && !lock), zoom: lock ? gtaviGameZoom(lock.cy) : null, lock };
        };

        if (streamerPanels?.shots?.length) {
          const shots = streamerPanels.shots.map((shot) => {
            const overlay = panelRect(shot.camera, scan!.sourceWidth, scan!.sourceHeight);
            const base: GameCropPath = {
              keys: shot.gameKeys ?? [{ t: 0, x: shot.game.x }],
              expression: shot.gameX ?? String(shot.game.x),
            };
            const { result, changed, zoom } = frameGame(base, shot.game, overlay, { start: shot.start, end: shot.end });
            return changed
              ? { ...shot, game: { ...shot.game, x: result.keys[0]?.x ?? shot.game.x }, gameX: result.keys.length > 1 ? result.expression : null, gameKeys: result.keys, gameZoom: zoom }
              : shot;
          });
          const first = shots[0];
          streamerPanels = { ...streamerPanels, cameraSharpen: true, shots, ...(first ? { game: first.game, gameX: first.gameX, gameKeys: first.gameKeys, gameZoom: first.gameZoom ?? null } : {}) };
        } else if (streamerPanels) {
          const overlay = panelRect(streamerPanels.camera, scan.sourceWidth, scan.sourceHeight);
          const base: GameCropPath = {
            keys: streamerPanels.gameKeys ?? [{ t: 0, x: streamerPanels.game.x }],
            expression: streamerPanels.gameX ?? String(streamerPanels.game.x),
          };
          const { result, changed, zoom, lock } = frameGame(base, streamerPanels.game, overlay);
          streamerPanels = changed ? {
            ...streamerPanels,
            cameraSharpen: true,
            game: { ...streamerPanels.game, x: result.keys[0]?.x ?? streamerPanels.game.x },
            gameX: result.keys.length > 1 ? result.expression : null,
            gameKeys: result.keys,
            gameZoom: zoom,
          } : { ...streamerPanels, cameraSharpen: true };
          if (lock) console.info("GTAVI third-person player lock", { clipId: clip.id, playerX: Number(lock.cx.toFixed(3)), playerY: Number(lock.cy.toFixed(3)), presence: Number(lock.presence.toFixed(2)), spread: Number(lock.spread.toFixed(3)) });
        } else if (speakerTrack) {
          // Some VODs have a moving/full-screen webcam instead of a fixed overlay. In that fallback,
          // require two in-game faces together before briefly steering the existing crop to them.
          const base: GameCropPath = { keys: speakerTrack.keys, expression: speakerTrack.expression };
          const framed = applyGtaviDialogueAnchors({
            scan, cuts, base, cropWidth: speakerTrack.cropWidth, contextText, minimumPeople: 2,
          });
          faceSamples = framed.faceSamples;
          dialogueSpans = framed.spans.length;
          if (framed.changed) {
            speakerTrack = { ...speakerTrack, keys: framed.path.keys, expression: framed.path.expression, keyframes: framed.path.keys.length };
            tracking = speakerTrack;
          }
        }

        console.info("GTAVI contextual subject framing", { clipId: clip.id, lockedSpans, characterSpans, stableGamePersonSamples: characterSamples, vehicleSpans, stableVehicleSamples: vehicleSamples, dialogueSpans, stableGameFaceSamples: faceSamples, separatedGamePanel: Boolean(streamerPanels) });
        if (!streamerPanels && sourceStreams.width !== null && sourceStreams.height !== null && sourceStreams.width > sourceStreams.height) {
          // If the streamer/game split cannot be identified, keep the landscape gameplay visible instead of
          // letting speaker tracking turn it into a narrow portrait strip. This fallback is exclusive to GTAVI.
          renderOptions = { ...options, layout: "blur", fallback: "full_frame_blur" };
          console.warn("GTAVI streamer split unavailable; preserving the full landscape gameplay", { clipId: clip.id });
        }
      }
      if (!gtaviStreamerMode && options.layout === "kick_streamer" && scan && streamerPanels) {
        const gameScan = scan;
        const currentPanels = streamerPanels;
        const cuts = scanCutMarks(gameScan);
        const chat = findChatRegion(gameScan.tiles, gameScan.sourceWidth, gameScan.sourceHeight);
        const showChat = Boolean(chat) && talksAboutChat(clipText);
        const detector = showChat ? null : await getSportsDetector().catch((error: unknown) => {
          console.info("Kick game-character detector unavailable; keeping the centered action camera", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
          return null;
        });
        let personSamples: GtaviPersonSample[] = [];
        if (detector) {
          const size = sportsFrameSize(gameScan.sourceWidth, gameScan.sourceHeight);
          const buffer = new Float32Array(3 * 640 * 640);
          let sampleIndex = 0;
          try {
            // One frame per second is enough for persistent subjects and keeps this optional pass bounded.
            await analyseFrames(sourcePath, clip.startSeconds, clipDuration, async (frame) => {
              const rgb = new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
              const found = await detectSportsObjects(detector, rgb, size, buffer);
              personSamples.push({ t: sampleIndex, people: found.people });
              sampleIndex += 1;
            }, { width: size.width, height: size.height, fps: 1, pixelFormat: "rgb24" });
          } catch (error) {
            if (isCancelled()) throw error;
            console.info("Kick game-character scan unavailable; keeping the centered action camera", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
            personSamples = [];
          }
        }

        let characterSamples = 0;
        let characterSpans = 0;
        const applyCharacterRange = (base: GameCropPath, game: StreamerPanels["game"], overlay: Rect, scope: { start: number; end: number }) => {
          const framed = applyStreamerCharacterAnchors({
            scan: gameScan, cuts, base, cropWidth: game.width, samples: personSamples, overlay, chat, showChat, scope,
          });
          characterSamples += framed.personSamples;
          characterSpans += framed.spans.length;
          return framed;
        };
        const gameRanges = (start: number, end: number) => {
          const active = currentPanels.stackSpans;
          if (!active?.length) return [{ start, end }];
          return active.map((span) => ({ start: Math.max(start, span.start), end: Math.min(end, span.end) }))
            .filter((span) => span.end - span.start >= 1.5);
        };

        if (personSamples.length && currentPanels.shots?.length) {
          const shots = currentPanels.shots.map((shot) => {
            const overlay = panelRect(shot.camera, gameScan.sourceWidth, gameScan.sourceHeight);
            let path: GameCropPath = {
              keys: shot.gameKeys ?? [{ t: shot.start, x: shot.game.x }],
              expression: shot.gameX ?? String(shot.game.x),
            };
            let changed = false;
            for (const scope of gameRanges(shot.start, shot.end)) {
              const framed = applyCharacterRange(path, shot.game, overlay, scope);
              if (framed.changed) { path = framed.path; changed = true; }
            }
            return changed
              ? { ...shot, game: { ...shot.game, x: path.keys[0]?.x ?? shot.game.x }, gameX: path.expression, gameKeys: path.keys }
              : shot;
          });
          const first = shots[0];
          streamerPanels = { ...currentPanels, shots, ...(first ? { game: first.game, gameX: first.gameX, gameKeys: first.gameKeys } : {}) };
        } else if (personSamples.length) {
          const overlay = panelRect(currentPanels.camera, gameScan.sourceWidth, gameScan.sourceHeight);
          let path: GameCropPath = {
            keys: currentPanels.gameKeys ?? [{ t: 0, x: currentPanels.game.x }],
            expression: currentPanels.gameX ?? String(currentPanels.game.x),
          };
          let changed = false;
          for (const scope of gameRanges(0, gameScan.duration)) {
            const framed = applyCharacterRange(path, currentPanels.game, overlay, scope);
            if (framed.changed) { path = framed.path; changed = true; }
          }
          if (changed) streamerPanels = {
            ...currentPanels,
            game: { ...currentPanels.game, x: path.keys[0]?.x ?? currentPanels.game.x },
            gameX: path.expression,
            gameKeys: path.keys,
          };
        }
        console.info("Kick centered gameplay framing", {
          clipId: clip.id,
          personTracking: detector ? "available" : "action-only fallback",
          stableCharacterSamples: characterSamples,
          characterSpans,
          centerBiasedActionTrack: true,
          chatProtected: showChat,
        });
      }
      if (speakerTrack) console.info(exteriorMode ? "Exterior camera tracking" : streamerMode ? "Kick streamer tracking" : "Speaker tracking", { clipId: clip.id, diarizedSegments: speakerSegments.length, speechIntervals: speechIntervals.length, manualTargets: manualTargets.length, manuallyTracked: speakerTrack.manualTrackedTargets, samples: speakerTrack.samples, withFace: speakerTrack.facesFound, keyframes: speakerTrack.keyframes, cuts: speakerTrack.cuts, splitShots: speakerTrack.split?.shots.length ?? 0, voiceMatch: speakerTrack.speakingSync });
      if (exteriorMode && !speakerTrack) {
        // In exterior footage a failed face path should preserve the scene, not guess with a center crop.
        const portraitSource = sourceStreams.width !== null && sourceStreams.height !== null && sourceStreams.height > sourceStreams.width;
        renderOptions = { ...options, layout: portraitSource ? "crop" : "blur", fallback: portraitSource ? "center_crop" : "full_frame_blur" };
        console.warn("Exterior camera tracking unavailable; preserving the full scene", { clipId: clip.id, fallback: renderOptions.fallback });
      }
    } else if (!options.manualEdit && options.layout === "motion" && hasVideo) {
      const configuredManualTargets = options.motionFollowTargets ?? (options.motionFollowTarget ? [options.motionFollowTarget] : []);
      const manualTargets = configuredManualTargets
        .filter((target) => target.t <= clipDuration)
        .slice(0, 2);
      if (manualTargets.length !== configuredManualTargets.length) {
        throw new VideoProcessingError("Uno de los sujetos marcados queda fuera de la duración del clip. Vuelve al editor y marca ambos dentro del recorte.", "manual_tracking_target_out_of_range");
      }
      // A goal clip: where the goal is scored, so the camera follows the ball into the net and then the celebration.
      // It is read from the clip's own text and the roar of the crowd; without both the camera works as always.
      const goalAt = process.env.CLIPS_GOAL_FOLLOW !== "false" && !manualTargets.length && options.motionTarget !== "action"
        ? await goalMomentOf(sourcePath, clip, options.motionTarget === "ball").catch(() => null)
        : null;
      const motionTrack = await planMotionCrop(sourcePath, clip.startSeconds, clip.endSeconds, {
        goalAt,
        motionTarget: options.motionTarget ?? "auto",
        contextText: motionContext,
        manualTargets,
        onProgress: reportTrackingProgress,
        // "Automático" already scanned this clip: the action tracker reuses the measured movement.
        scan,
        sportSeen,
        // "Balón de fútbol" chosen by hand: the wide view over the whole clip (see planMotionCrop). Nothing else changes.
        maxAutoFrameCoverage: automaticFullFrameCoverage,
        footballWide: options.motionTarget === "ball",
      }).catch((error: unknown) => {
        console.error("Motion tracking failed; using a centered vertical crop", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
        if (manualTargets.length) {
          throw new VideoProcessingError("No se pudo analizar el seguimiento de los sujetos marcados.", "manual_tracking_failed", false, error instanceof Error ? error.message : String(error));
        }
        return null;
      });
      if (manualTargets.length && !motionTrack) {
        throw new VideoProcessingError("No se pudo calcular el encuadre conjunto de los sujetos marcados.", "manual_tracking_failed");
      }
      if (manualTargets.length && (motionTrack?.manualTrackedTargets ?? 0) < manualTargets.length) {
        throw new VideoProcessingError("No se pudo seguir a todos los sujetos marcados. Prueba marcándolos en un fotograma donde se vean completos y separados.", "manual_tracking_subject_lost");
      }
      // Sparse ball detections are normal in football: the ball is tiny, blurred or briefly off-screen.
      // Keep the user's motion layout and use the smoothed action track; if analysis fails, render a
      // centered vertical crop instead of silently turning the clip into a blurred full-frame video.
      tracking = motionTrack;
      if (!motionTrack) console.warn("Motion tracking found no usable path; using a centered vertical crop", { clipId: clip.id });
      if (motionTrack) console.info("Motion tracking", {
        clipId: clip.id,
        samples: motionTrack.samples,
        keyframes: motionTrack.keyframes,
        cuts: motionTrack.cuts,
        target: options.motionTarget ?? "auto",
        actionConfidence: motionTrack.actionConfidence == null ? null : Number(motionTrack.actionConfidence.toFixed(2)),
        targetSwitches: motionTrack.targetSwitches ?? null,
        objective: motionTrack.objective,
        sport: motionTrack.sport,
        ballDetections: motionTrack.ballDetections ?? 0,
        soccerSegments: motionTrack.soccerSegments ?? 0,
        manualTrackedSamples: motionTrack.manualTrackedSamples ?? 0,
        manualTrackedTargets: motionTrack.manualTrackedTargets ?? 0,
        splitShots: motionTrack.split?.shots.length ?? 0,
        widerShots: motionTrack.wide?.shots.map((shot) => `${shot.start.toFixed(1)}-${shot.end.toFixed(1)}`) ?? [],
        playersDetected: motionTrack.playersDetected,
        scoreboard: motionTrack.scoreboardArea?.rect,
        replays: motionTrack.replays?.map((span) => `${span.start.toFixed(1)}-${span.end.toFixed(1)}`),
        reusedScan: Boolean(scan),
        wideBase: motionTrack.wideBase ?? false,
        footballGroupSamples: motionTrack.footballGroupSamples,
        fullShots: motionTrack.fullShots?.map((span) => `${span.start.toFixed(1)}-${span.end.toFixed(1)}`),
      });
      if (motionTrack) renderOptions = { ...options, motionObjective: `${motionTrack.objective ?? "Acción principal"}${motionTrack.wideBase ? " (vista ancha)" : ""}` };
    } else if (!options.manualEdit && options.layout === "crop" && hasVideo) {
      tracking = await planFixedCrop(sourcePath, clip.startSeconds, clip.endSeconds).catch((error: unknown) => {
        console.warn("Fixed crop face analysis failed; using a centered crop", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
        return null;
      });
      if (tracking) console.info("Fixed crop composition", { clipId: clip.id, facesFound: "facesFound" in tracking ? tracking.facesFound : undefined, samples: tracking.samples, shots: tracking.cuts + 1, positions: tracking.keys.map((key) => key.x) });
    }
    // "Automático" on a clip that changes between people talking and action: the other kind of parts get their own
    // camera (the speaker camera or the action camera), switching on the camera cuts. Both reuse the same scan.
    let mixedParts: ModeSpan[] = [];
    if (autoParts && tracking && hasVideo && !options.manualEdit && (options.layout === "follow" || options.layout === "motion")) {
      const primaryFollow = options.layout === "follow";
      const spans = autoParts.filter((part) => part.state === (primaryFollow ? "action" : "people"));
      const other = primaryFollow
        ? await planMotionCrop(sourcePath, clip.startSeconds, clip.endSeconds, { motionTarget: options.motionTarget ?? "auto", contextText: motionContext, scan, sportSeen, maxAutoFrameCoverage: automaticFullFrameCoverage }).catch(() => null)
        : await planFollowCrop(sourcePath, clip.startSeconds, clip.endSeconds, { speakers: speakerSegments, speechIntervals, smoothCamera: options.smoothCamera === true, splitMode: "never", maxAutoFrameCoverage: automaticFullFrameCoverage, scan: await ensureScan() }).catch(() => null);
      const merged = other ? withSecondCamera(tracking, other, spans, clipDuration) : null;
      if (merged) {
        tracking = merged;
        mixedParts = spans;
        console.info("Automatic framing parts", { clipId: clip.id, primary: options.layout, parts: autoParts.map((part) => `${part.state} ${part.start.toFixed(1)}-${part.end.toFixed(1)}`) });
      } else {
        // The second camera could not be planned: the whole clip keeps one framing.
        options = { ...options, autoParts: undefined, autoLayoutReason: singleReason };
        renderOptions = { ...renderOptions, autoParts: undefined, autoLayoutReason: singleReason };
      }
    }
    const mixed = mixedParts.length > 0;
    // The framing review before rendering (lib/video/tracking/review plannedFaceReview / plannedActionReview): the
    // faces or the action the scan found, seen through the planned camera. A correction goes into the first render,
    // so the clip is no longer made twice for it. The review of the finished clip still runs, and only a clear problem
    // left there (stricter limits) is worth a second render.
    let reviewedBeforeRender = false;
    if (!musicModeRequested && !mixed && hasVideo && tracking && !options.manualEdit && !streamerPanels && scan?.withFaces && "facesFound" in tracking && (options.layout === "follow" || options.layout === "exterior" || options.layout === "kick_streamer" || options.layout === "crop")) {
      // «Rostro seguro» (opt-in): the follow camera is corrected from a smaller share of frames with the face near the edge.
      const edgeSafety = options.edgeSafety === true;
      const correct = options.layout === "crop"
        ? correctFixedCropFromRenderedFaces
        : (plan: Parameters<typeof correctFollowCropFromRenderedFaces>[0], review: Parameters<typeof correctFollowCropFromRenderedFaces>[1], strict?: boolean) => correctFollowCropFromRenderedFaces(plan, review, strict, edgeSafety);
      const planned = scan;
      const before = correct(tracking, plannedFaceReview(planned, tracking, clipDuration));
      reviewedBeforeRender = true;
      if (before.adjusted) {
        const after = correct(before.tracking, plannedFaceReview(planned, before.tracking, clipDuration));
        const keep = shouldKeepFramingCorrection(faceFramingQuality(before), faceFramingQuality(after));
        if (keep) tracking = before.tracking;
        console.info("Face framing reviewed before rendering", { clipId: clip.id, kept: keep, beforeQuality: Number(faceFramingQuality(before).toFixed(3)), afterQuality: Number(faceFramingQuality(after).toFixed(3)) });
      }
    // (The calm camera of the action modes is not corrected by momentary peaks: that would bring the shaking back.)
    } else if (!mixed && hasVideo && tracking && !options.manualEdit && scan && options.layout === "motion" && "objective" in tracking) {
      const planned = scan;
      const firstReview = plannedActionReview(planned, tracking, clipDuration);
      const before = correctMotionCropFromRenderedAction(tracking, firstReview);
      reviewedBeforeRender = true;
      if (before.adjusted) {
        const afterReview = plannedActionReview(planned, before.tracking, clipDuration);
        const after = correctMotionCropFromRenderedAction(before.tracking, afterReview);
        const keep = shouldKeepFramingCorrection(actionFramingQuality(firstReview, before), actionFramingQuality(afterReview, after));
        if (keep) tracking = before.tracking;
        console.info("Action framing reviewed before rendering", { clipId: clip.id, kept: keep });
      }
    }
    // Automatic punch-ins on new sentences for talking framings, not during split screens (see lib/video/zoom).
    let punchIns: ZoomSpan[] = [];
    const zoomLayout = options.layout === "follow" || options.layout === "kick_streamer" || options.layout === "crop";
    if (tracking && hasVideo && zoomLayout && !options.manualEdit && options.autoZoom === true && !tracking.split?.shots.length) {
      punchIns = planPunchIns(wordsForRange(transcript?.timedWords ?? null, transcript?.timedSegments ?? [], clip.startSeconds, clip.endSeconds), clip.endSeconds - clip.startSeconds);
      // Punch-ins only in the single shot: never over a split screen, the wide shot or the whole picture.
      const notSingle = [...("wide" in tracking ? tracking.wide?.shots ?? [] : []), ...("fullShots" in tracking ? tracking.fullShots ?? [] : []), ...mixedParts];
      punchIns = punchIns.filter((span) => !notSingle.some((shot) => span.start < shot.end && span.end > shot.start));
      // «Rostro seguro» (opt-in): no punch-in while the planned face is already near the frame edge.
      if (options.edgeSafety === true && punchIns.length && scan?.withFaces && "facesFound" in tracking) {
        const nearEdge = plannedFaceReview(scan, tracking, clipDuration).observations.filter((face) => face.left < 0.025 || face.right > 0.975).map((face) => face.t);
        if (nearEdge.length) punchIns = punchIns.filter((span) => !nearEdge.some((t) => t > span.start - 0.5 && t < span.end + 0.5));
      }
      if (punchIns.length) console.info("Automatic punch-ins", { clipId: clip.id, count: punchIns.length });
    }
    if (tracking && "shotZooms" in tracking && tracking.shotZooms?.length) console.info("Closer camera shots", { clipId: clip.id, shots: tracking.shotZooms.map((shot) => `${shot.start.toFixed(1)}-${shot.end.toFixed(1)} x${shot.zoom}`) });
    if (tracking && "layout" in tracking && tracking.layout) console.info("Layout plan", { clipId: clip.id, segments: tracking.layout.map((segment) => `${segment.state} ${segment.start.toFixed(1)}-${segment.end.toFixed(1)}`) });
    // Shorter pauses and no filler sounds (see lib/clips/tighten), only from precise word timings.
    let tightCut: TightCut | null = null;
    // Never in motion clips: there a silence is often the action itself (a collision, a play). Kick clips only cut pauses
    // when the creator switched «Quitar silencios» on explicitly (it is off by default, see render-defaults).
    if (options.tightenPauses === true && options.layout !== "motion" && !mixed) {
      const clipDuration = clip.endSeconds - clip.startSeconds;
      const precise = (transcript?.timedWords ?? [])
        .filter((word) => word.end > clip.startSeconds && word.start < clip.endSeconds && word.text.trim())
        .map((word) => ({ start: Math.max(0, word.start - clip.startSeconds), end: Math.min(clipDuration, word.end - clip.startSeconds), text: word.text.trim() }));
      const spokenWords = wordsForRange(transcript?.timedWords ?? null, transcript?.timedSegments ?? [], clip.startSeconds, clip.endSeconds).length;
      // Speech the transcript missed (a quiet word, a mumble under music) is never cut as a pause (Silero VAD).
      const voiced = precise.length ? await speechSpans(sourcePath, clip.startSeconds, clipDuration).catch(() => null) : null;
      if (precise.length && precise.length >= spokenWords * 0.8) tightCut = planTightCut(precise, clipDuration, voiced ?? []);
      if (tightCut) console.info("Tightened clip", { clipId: clip.id, removedSeconds: tightCut.removedSeconds, pauses: tightCut.pauses, fillers: tightCut.fillers });
    }
    // Flash-forward hook: the strongest line of the clip, chosen by the AI, is shown first (see teaserWithin).
    const clipLength = clip.endSeconds - clip.startSeconds;
    const teaserStart = clip.teaser ? clip.teaser.start - clip.startSeconds : -1;
    const teaserEnd = clip.teaser ? clip.teaser.end - clip.startSeconds : -1;
    const proposedTeaser: TeaserSpan | null = !movieStoryRequested && options.coldOpen === true && clip.teaser && teaserStart >= 0.5 && teaserEnd <= clipLength && teaserEnd - teaserStart >= 1 && teaserEnd - teaserStart <= 5
      ? { start: Math.round(teaserStart * 1000) / 1000, end: Math.round(teaserEnd * 1000) / 1000 }
      : null;
    // The cut is made clean: at words when the transcript has precise times, at the pauses of the audio otherwise (lib/clips/hook).
    let teaser = proposedTeaser ? await cleanTeaser(proposedTeaser, { sourcePath, clipStart: clip.startSeconds, clipLength, words: transcript?.provider === "deepgram" ? transcript.timedWords : null }) : null;
    if (kingLeagueModeRequested && teaser && clipLength + teaser.end - teaser.start > 60) {
      console.info("King League Italy teaser omitted to keep the finished clip within 60 seconds", { clipId: clip.id, clipLength, teaserLength: teaser.end - teaser.start });
      teaser = null;
    }
    // What marks it as a preview: a flash, the sound fades and a label in the clip's language ("Adelanto sin marcas" turns the first and the last off).
    // Use the fixed preview label for every teaser; never replace it with the spoken line.
    // plainHook still removes branding as before.
    const teaserCue = teaser ? { flash: options.plainHook !== true, fades: true, label: options.plainHook === true ? null : hookLabel(transcript?.language) } : null;
    if (teaser) console.info("Flash-forward hook", { clipId: clip.id, start: teaser.start, end: teaser.end, proposed: proposedTeaser ? { start: proposedTeaser.start, end: proposedTeaser.end } : null, cue: teaserCue ? { flash: teaserCue.flash, label: teaserCue.label } : null });
    await update({ renderProgress: 34 });
    let embeddedCaptionEvidence = scan?.embeddedCaptions ?? null;
    let embeddedCaptionConfidence = embeddedCaptionEvidence?.confidence ?? 0;
    if ((options.captions || hookModeRequested) && hasVideo) {
      // Hook needs the detected box even when generated captions are off, so it can hide text already burned into the source.
      const needsHookRegion = hookModeRequested && embeddedCaptionConfidence >= HOOK_SUBTITLE_CONFIDENCE
        && (!embeddedCaptionEvidence?.region || !embeddedCaptionEvidence.spans?.length);
      // Recheck positive cached evidence with the stricter text-shape detector. Older cached scans used a looser
      // edge heuristic that could mistake hands, table edges or glassware for subtitles and suppress real captions.
      const needsCaptionRecheck = embeddedCaptionConfidence >= 0.72;
      const evidence = !embeddedCaptionEvidence || needsHookRegion || needsCaptionRecheck
        ? await scanEmbeddedCaptions(sourcePath, clip.startSeconds, clip.endSeconds).catch((error: unknown) => {
          console.info("Embedded subtitle scan unavailable", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
          return null;
        })
        : embeddedCaptionEvidence;
      embeddedCaptionEvidence = evidence;
      embeddedCaptionConfidence = embeddedCaptionEvidence?.confidence ?? 0;
      if (embeddedCaptionConfidence) console.info("Changing lower-band text check", { clipId: clip.id, confidence: embeddedCaptionConfidence, coverage: embeddedCaptionEvidence?.coverage, samples: embeddedCaptionEvidence?.samples });
    }
    // This is a conservative visual check, not OCR. Uncertain cases keep the normal generated captions.
    const embeddedCaptionsConfirmed = embeddedCaptionConfidence >= 0.72
      && Boolean(embeddedCaptionEvidence?.region && embeddedCaptionEvidence.spans?.length);
    const hookHasBurnedInSubtitles = hookModeRequested && embeddedCaptionConfidence >= HOOK_SUBTITLE_CONFIDENCE && embeddedCaptionsConfirmed;
    const hookHasSourceSubtitles = hookModeRequested && (hookHasSubtitleTrack || hookHasBurnedInSubtitles);
    const suppressGeneratedCaptions = hookModeRequested ? hookHasSourceSubtitles : embeddedCaptionsConfirmed;
    let hookSubtitleMask = hookHasBurnedInSubtitles
      ? hookSubtitleMaskFromRegion(embeddedCaptionEvidence?.region, sourceStreams.width ?? scan?.sourceWidth ?? 0, sourceStreams.height ?? scan?.sourceHeight ?? 0)
      : null;
    if (hookHasSourceSubtitles) console.info("Hook source subtitles detected", { clipId: clip.id, subtitleTrack: hookHasSubtitleTrack, burnedInConfidence: embeddedCaptionConfidence, maskApplied: Boolean(hookSubtitleMask) });
    let subtitles: string | null = null;
    let captionWordCount = 0;
    let longCaptionWordCount = 0;
    let captionPlacementCrowded = false;
    if (options.captions && !suppressGeneratedCaptions) {
      const storyCaptionSegments = movieStoryRequested && options.storyNarrationText
        ? options.storyNarrationSegments?.length
          ? options.storyNarrationSegments.map((segment) => ({
            start: clip.startSeconds + Math.max(0, Math.min(segment.start, clipDuration)),
            end: clip.startSeconds + Math.max(0, Math.min(segment.end, clipDuration)),
            text: segment.text,
          })).filter((segment) => segment.end > segment.start && segment.text.trim())
          : [{ start: clip.startSeconds, end: clip.startSeconds + Math.min(options.storyNarrationDuration ?? clipDuration, clipDuration), text: options.storyNarrationText }]
        : null;
      const captionSegments = options.captionOverrides?.length
        ? options.captionOverrides.map((segment) => ({ start: clip.startSeconds + segment.start, end: clip.startSeconds + segment.end, text: segment.text }))
        : storyCaptionSegments ?? transcript?.timedSegments ?? [];
      const words = wordsForRange(storyCaptionSegments && !options.captionOverrides?.length ? null : transcript?.timedWords ?? null, captionSegments, clip.startSeconds, clip.endSeconds);
      captionWordCount = words.length;
      longCaptionWordCount = words.filter((word) => word.text.length > 18).length;
      // In split-screen shots the captions sit on the seam between the two people instead of over the lower face.
      if (words.length) {
        const outputSize = hasVideo && options.manualEdit ? manualOutputSize(options.manualEdit.format) : { width: OUTPUT_WIDTH, height: OUTPUT_HEIGHT };
        const streamerLayout = Boolean(streamerPanels || (hasVideo && options.manualEdit?.streamer));
        // A stream that switches to the full-screen camera keeps the captions on the seam only while the game shows.
        const gtaviFixedPanels = gtaviStreamerMode && Boolean(streamerPanels);
        const splitCaptionRegions = hookModeRequested
          ? [{ start: 0, end: clipDuration }]
          : gtaviFixedPanels
          ? []
          : streamerLayout
          // In a manual streamer edit the full-frame scenes are not stacked: the captions sit on the seam only in the rest.
          ? streamerPanels?.stackSpans ?? (hasVideo && options.manualEdit?.streamer?.scenes?.length ? streamerStackSpans(options.manualEdit.streamer, clip.endSeconds - clip.startSeconds) : [{ start: 0, end: clip.endSeconds - clip.startSeconds }])
          : options.manualEdit ? options.manualEdit.splitShots.map(({ start, end }) => ({ start, end })) : tracking?.split?.shots ?? [];
        const captionPlacement = options.manualEdit || hookModeRequested || gtaviFixedPanels ? { topSpans: [], crowdedSamples: 0, captionSamples: 0 } : planCaptionPlacement(
          scan,
          streamerLayout ? null : tracking,
          {
            layout: renderOptions.layout,
            duration: clipDuration,
            captions: words.map(({ start, end }) => ({ start, end })),
            splitSpans: splitCaptionRegions,
            avoidCollisions: options.captionAvoidance === true,
          },
        );
        captionPlacementCrowded = captionPlacement.captionSamples >= 4 && captionPlacement.crowdedSamples / captionPlacement.captionSamples >= 0.25;
        // Standard streamer captions use the divider; GTAVI chooses a safe lane inside its game panel below.
        const seamY = hookModeRequested && hookLowerPanelHeight !== null ? RENDER_OUTPUT_HEIGHT - hookLowerPanelHeight : streamerLayout ? (hasVideo && options.manualEdit?.streamer ? streamerPanelHeights(options.manualEdit.streamer.share).camera : CAMERA_PANEL_HEIGHT) : undefined;
        const positionSpans = gtaviFixedPanels && streamerPanels
          ? [{ start: 0, end: clipDuration, position: "top" as const, y: planGtaviCaptionY(scan, { game: streamerPanels.game, gameKeys: streamerPanels.gameKeys, cameraShare: streamerPanels.cameraShare, shots: streamerPanels.shots ?? undefined, gameZoom: streamerPanels.gameZoom }, words.map(({ start, end }) => ({ start, end }))) }]
          : captionPlacement.topSpans.map(({ yShare, ...span }) => yShare == null ? span : { ...span, y: Math.round(outputSize.height * yShare) });
        subtitles = buildAssSubtitles(words, options.captionStyle, outputSize.width, outputSize.height, splitCaptionRegions, seamY, options.captionKeywords === true ? captionKeywords(clip.title, clip.hook) : undefined, positionSpans, options.captionCustomization);
      }
    }
    // Sports replays get a "REPETICIÓN" label (the broadcast hides its scoreboard while it repeats the play).
    const replays = tracking && "replays" in tracking ? tracking.replays ?? [] : [];
    if (hasVideo && replays.length && !options.manualEdit) subtitles = withScreenLabels(subtitles, replays.map((span) => ({ ...span, text: "REPETICIÓN" })), OUTPUT_WIDTH, OUTPUT_HEIGHT);
    // Humor: the meme text goes over the top of the picture, in two moments (see lib/clips/humor).
    if (hasVideo && options.contentMode === "humor" && options.memeText && !options.manualEdit) {
      subtitles = withMemeText(subtitles, options.memeText, options.memeStyle ?? DEFAULT_MEME_STYLE, clipDuration, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    }
    const subtitleCueCount = subtitles?.match(/^Dialogue:/gm)?.length ?? 0;
    // With the viral edit the captions are burned after its zooms (so they never leave the frame), not in this render.
    const viralCaptionsLater = hasVideo && options.viralEdit?.enabled === true && process.env.CLIPS_VIRAL_EDIT !== "false";
    if (captionWordCount && !subtitleCueCount) throw new VideoProcessingError("No se pudieron generar subtítulos legibles para el clip.", "render_caption_quality_failed");
    await update({ renderProgress: 38 });
    let correctionRender = false;
    // The broadcast scoreboard in source pixels (even sizes for FFmpeg), shown at the top of sports clips.
    const scoreboardArea = tracking && "scoreboardArea" in tracking ? tracking.scoreboardArea : null;
    const scoreboardPixels = scoreboardArea && tracking ? (() => {
      const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2);
      const x = even(scoreboardArea.rect.x1 * tracking.sourceWidth);
      const y = even(scoreboardArea.rect.y1 * tracking.height);
      // In the wide football view the broadcast's own scoreboard is usually inside the picture: it is added at the top only
      // for the moments the crop leaves it out.
      const spans = "wideBase" in tracking && tracking.wideBase ? spansOutsideCrop(scoreboardArea.spans, scoreboardArea.rect, { keys: tracking.keys, cropWidth: tracking.cropWidth, sourceWidth: tracking.sourceWidth }) : scoreboardArea.spans;
      if (!spans.length) return null;
      return { x, y, width: even((scoreboardArea.rect.x2 - scoreboardArea.rect.x1) * tracking.sourceWidth), height: even((scoreboardArea.rect.y2 - scoreboardArea.rect.y1) * tracking.height), spans };
    })() : null;
    // Notes from the checks after rendering, shown with the clip.
    const extraWarnings: string[] = [];
    // Share of the output samples that show a face in the single shot (speaker framing), after any correction.
    let outputFaceCoverage: number | null = null;
    let outputFaceEdgeRisk: number | null = null;
    let outputFacelessSeconds: number | null = null;
    // Whole-picture stretches the plan chose on purpose (no faces to frame): not counted as a lost speaker.
    const plannedFullSpans = (plan: unknown) => {
      const layout = plan && typeof plan === "object" && "layout" in plan ? (plan as { layout?: Array<{ state: string; start: number; end: number }> | null }).layout : null;
      // Whole-picture stretches chosen without a layout plan (faceless graphics in a low-face clip) count too.
      const fullShots = plan && typeof plan === "object" && "fullShots" in plan ? (plan as { fullShots?: Array<{ start: number; end: number }> | null }).fullShots ?? [] : [];
      return [...(layout ?? []).filter((segment) => segment.state === "full").map(({ start, end }) => ({ start, end })), ...fullShots];
    };
    let streamerCameraFaceShare: number | null = null;
    // Black and frozen frames, seen by the render itself in the same pass (the last render's, if there were several).
    let renderPicture: { black: Array<{ start: number; end: number }>; frozen: Array<{ start: number; end: number }> } | null = null;
    const render = (layout: ClipRenderOptions["layout"]) => {
      const hookComposition = hookModeRequested && layout === "follow";
      let hookTracking = tracking;
      if (hookComposition && tracking && "facesFound" in tracking && hookLowerPanelHeight !== null) {
        const topHeight = RENDER_OUTPUT_HEIGHT - hookLowerPanelHeight;
        const cropWidth = hookCameraCropWidth(tracking.sourceWidth, tracking.height, OUTPUT_WIDTH, topHeight) ?? tracking.cropWidth;
        const centerShift = (tracking.cropWidth - cropWidth) / 2;
        const keys = centerShift ? tracking.keys.map((keyframe) => ({ ...keyframe, x: keyframe.x + centerShift })) : tracking.keys;
        hookTracking = { ...tracking, cropWidth, keys, expression: cropExpression(keys), split: null, wide: null, fullShots: [], shotZooms: [] };
      }
      return renderVerticalClip({
      workDirectory,
      sourcePath,
      start: clip.startSeconds,
      end: clip.endSeconds,
      layout,
      hasVideo,
      hasAudio,
      narrationPath,
      performanceProfile,
      crf,
      // GTAVI's adaptive game crop is more expensive than a fixed layout. Keep the selected thread profile,
      // output fps and CRF; use a faster x264 preset only for this profile (unless the user already chose Super Fast).
      ...(gtaviStreamerMode ? {
        ...(performanceProfile === "super_fast" ? {} : { encodingPreset: "veryfast" as const }),
        timeoutMs: Math.max(15 * 60 * 1000, Math.min(60 * 60 * 1000, (clip.endSeconds - clip.startSeconds) * 40_000)),
      } : {}),
      subtitles: viralCaptionsLater ? null : subtitles,
      tracking: hookComposition ? hookTracking
        : layout === "kick_streamer" && streamerPanels
        ? { ...(streamerPanels.stackSpans && tracking ? { expression: tracking.expression, cropWidth: tracking.cropWidth, height: tracking.height } : { expression: "0", cropWidth: 0, height: 0 }), streamer: streamerPanels }
        : layout === "follow" || layout === "exterior" || layout === "motion" || layout === "kick_streamer" || (layout === "crop" && options.layout === "crop")
        ? tracking && { ...tracking, ...(automaticFullFrameCoverage ? { autoFullFrameCoverage: automaticFullFrameCoverage } : {}), punchIns: layout === options.layout ? punchIns : [], shotZooms: layout === options.layout && "shotZooms" in tracking ? tracking.shotZooms ?? [] : [], zoomAnchorY: "faceY" in tracking ? tracking.faceY : null, scoreboard: layout === "motion" ? scoreboardPixels : null }
        // A still screen with text ("Automático"): only the text area, shown bigger.
        : layout === "blur" && options.textFocus ? { expression: "0", cropWidth: 0, height: 0, focus: options.textFocus }
        : layout === "blur" && automaticFullFrameCoverage ? { expression: "0", cropWidth: 0, height: 0, autoFullFrameCoverage: automaticFullFrameCoverage }
        : null,
      manualEdit: hookComposition ? null : renderOptions.manualEdit ?? null,
      sourceFps: options.fps60 === true ? sourceStreams.frameRate : null,
      inputFps: sourceStreams.frameRate,
      onPictureReview: (review) => { if (review) renderPicture = review; },
      keep: tightCut?.keep ?? null,
      teaser,
      teaserCue,
      hookImagePath: hookComposition ? hookImagePath : null,
      hookImageAspectRatio: hookComposition ? asset.hookImageAspectRatio : null,
      hookBottomVideoPath: hookComposition ? hookBottomVideoPath : null,
      hookBottomVideoAspectRatio: hookComposition ? hookBottomAspectRatio : null,
      hookBottomVideoStartSeconds: hookComposition ? hookBottomVideoStartSeconds : undefined,
      hookBottomVideoTracking: hookComposition ? hookBottomTracking : null,
      hookSubtitleMask: hookComposition ? hookSubtitleMask : null,
      kingLeagueLogoPath: kingLeagueModeRequested ? kingLeagueLogoPath : null,
      kingLeagueLogoAnchor: kingLeagueModeRequested ? planKingLeagueLogoAnchor(scan) : undefined,
      kingLeagueHookText: kingLeagueModeRequested ? clip.hook : null,
      softColorCorrection: options.softColorCorrection === true && !hookModeRequested && options.contentMode !== "music" && layout !== "kick_streamer" && layout !== "blur",
      preserveAudioMix: musicModeRequested,
      audioNoiseReduction: options.audioNoiseReduction === true && !musicModeRequested && !hookModeRequested && layout !== "motion" && layout !== "kick_streamer" && layout !== "blur",
      onProgress: (fraction) => {
        const renderProgress = correctionRender ? 90 + Math.floor(fraction * 7) : 38 + Math.floor(fraction * 50);
        void update({ renderProgress }).catch(() => undefined);
      },
      });
    };
    let outputPath = "";
    try {
      outputPath = await render(renderOptions.layout);
    } catch (error) {
      if (renderOptions.manualEdit) {
        throw new VideoProcessingError("No se pudo aplicar el encuadre manual. Revisa los puntos y las divisiones e inténtalo de nuevo.", "manual_edit_render_failed", false, error instanceof VideoProcessingError ? error.detail : error instanceof Error ? error.message : String(error));
      }
      if (hookModeRequested) {
        if (hookSubtitleMask && error instanceof VideoProcessingError && error.code === "ffmpeg_process_failed") {
          hookSubtitleMask = null;
          try {
            outputPath = await render(renderOptions.layout);
            console.warn("Hook subtitle mask failed; kept the clip by retrying without the visual mask", { clipId: clip.id });
          } catch (retryError) {
            throw new VideoProcessingError("No se pudo renderizar la composición fija del modo Hook.", "hook_composition_render_failed", false, retryError instanceof VideoProcessingError ? retryError.detail : retryError instanceof Error ? retryError.message : String(retryError));
          }
        } else {
          throw new VideoProcessingError("No se pudo renderizar la composición fija del modo Hook.", "hook_composition_render_failed", false, error instanceof VideoProcessingError ? error.detail : error instanceof Error ? error.message : String(error));
        }
      }
      // Hook's own retry above preserves its fixed split composition. Never replace it with the generic crop fallback.
      if (!hookModeRequested) {
        // A manually selected target must never be reported as a successful render with the wrong framing.
        if (((renderOptions.layout === "follow" || renderOptions.layout === "exterior" || renderOptions.layout === "kick_streamer") && (renderOptions.followTarget || renderOptions.followTargets?.length)) || (renderOptions.layout === "motion" && (renderOptions.motionFollowTarget || renderOptions.motionFollowTargets?.length))) {
          throw new VideoProcessingError("No se pudo aplicar el seguimiento seleccionado. El clip no se renderizó con un encuadre distinto al solicitado.", "manual_tracking_render_failed", false, error instanceof VideoProcessingError ? error.detail : error instanceof Error ? error.message : String(error));
        }
        // Existing tracking modes keep their fixed-crop fallback; Cámara exterior preserves the whole landscape scene.
        if ((renderOptions.layout !== "follow" && renderOptions.layout !== "exterior" && renderOptions.layout !== "motion" && renderOptions.layout !== "kick_streamer") || !(error instanceof VideoProcessingError) || error.code !== "ffmpeg_process_failed") throw error;
        console.warn("Automatic tracking render failed; retrying with a safe framing fallback", { clipId: clip.id, detail: error.detail });
        const portraitSource = sourceStreams.width !== null && sourceStreams.height !== null && sourceStreams.height > sourceStreams.width;
        const exteriorFallback = renderOptions.layout === "exterior" && !portraitSource;
        renderOptions = exteriorFallback
          ? { ...options, layout: "blur", fallback: "full_frame_blur" }
          : { ...options, layout: "crop", fallback: "center_crop" };
        outputPath = await render(exteriorFallback ? "blur" : "crop");
      }
    }
    if (!outputPath) throw new VideoProcessingError("No se generó el archivo de salida del clip.", "render_output_missing", false);
    await update({ renderProgress: 89 });
    const expectedDuration = renderedDuration(clipLength, tightCut?.keep, teaser);
    // Reviews look at the finished video; with a flash-forward or cut pauses, their times are mapped back to the clip.
    const teaserLength = teaser ? teaser.end - teaser.start : 0;
    const toClipTime = (t: number) => (teaser && t < teaserLength ? teaser.start + t : tightCut ? sourceTimeFor(t - teaserLength, tightCut.keep) : t - teaserLength);
    const sourceTimed = <T extends { observations: Array<{ t: number }> } | null>(review: T): T => (review && (teaser || tightCut)
      ? { ...review, observations: review.observations.map((observation) => ({ ...observation, t: toClipTime(observation.t) })) }
      : review);
    // Share of the output samples that show action (follow-the-action framing), after any correction.
    let outputActionShare: number | null = null;
    // A clip with two cameras (people and action parts) is not corrected as if it had one.
    if (mixed) {
      // Nothing to correct.
    } else if (!hookModeRequested && hasVideo && tracking && !streamerPanels && ((renderOptions.layout === "follow" || renderOptions.layout === "exterior" || renderOptions.layout === "kick_streamer") || (renderOptions.layout === "crop" && options.layout === "crop"))) {
      if ("facesFound" in tracking) {
        const faceReview = await reviewRenderedFaces(outputPath, expectedDuration).then(sourceTimed).catch((error: unknown) => {
          console.warn("Rendered face review unavailable", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
          return null;
        });
        if (faceReview) {
          const baselineTracking = tracking;
          const genericCorrection = options.layout === "crop"
            ? correctFixedCropFromRenderedFaces(baselineTracking, faceReview, reviewedBeforeRender)
            : correctFollowCropFromRenderedFaces(baselineTracking, faceReview, reviewedBeforeRender, options.edgeSafety === true);
          const correction = musicModeRequested
            ? { ...genericCorrection, tracking: baselineTracking, adjusted: false }
            : genericCorrection;
          outputFaceCoverage = correction.faceCoverage;
          outputFaceEdgeRisk = correction.faceEdgeRisk;
          outputFacelessSeconds = longestFacelessSeconds(faceReview, plannedFullSpans(baselineTracking));
          console.info(musicModeRequested ? "Music output face visibility review" : "Rendered face framing review", { clipId: clip.id, samples: faceReview.samples, faceCoverage: Number(correction.faceCoverage.toFixed(3)), faceEdgeRisk: Number(correction.faceEdgeRisk.toFixed(3)), medianCenterOffset: Number(correction.medianCenterOffset.toFixed(3)), adjusted: correction.adjusted, singerPathCoverage: musicModeRequested && "musicSingerPathCoverage" in baselineTracking ? baselineTracking.musicSingerPathCoverage : undefined, singerCropCoverage: musicModeRequested && "musicSingerCropCoverage" in baselineTracking ? baselineTracking.musicSingerCropCoverage : undefined });
          if (correction.adjusted) {
            const correctedTracking = correction.tracking;
            const beforeQuality = faceFramingQuality(correction);
            const originalRenderPath = join(workDirectory, "clip-before-framing-review.mp4");
            await copyFile(outputPath, originalRenderPath);
            tracking = correctedTracking;
            correctionRender = true;
            await update({ renderProgress: 90 });
            let correctionRendered = false;
            try { outputPath = await render(renderOptions.layout); correctionRendered = true; }
            catch (error) {
              tracking = baselineTracking;
              await copyFile(originalRenderPath, outputPath);
              console.warn("Framing correction render failed; keeping the original output", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
            }
            finally { correctionRender = false; }
            const finalReview = correctionRendered ? await reviewRenderedFaces(outputPath, expectedDuration).then(sourceTimed).catch((error: unknown) => {
              console.warn("Corrected face framing review unavailable", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
              return null;
            }) : null;
            if (!correctionRendered) {
              // The first render has already been restored after the correction render failed.
            } else if (finalReview) {
              const finalCorrection = options.layout === "crop"
                ? correctFixedCropFromRenderedFaces(correctedTracking, finalReview)
                : correctFollowCropFromRenderedFaces(correctedTracking, finalReview, false, options.edgeSafety === true);
              console.info("Corrected face framing review", { clipId: clip.id, samples: finalReview.samples, faceCoverage: Number(finalCorrection.faceCoverage.toFixed(3)), faceEdgeRisk: Number(finalCorrection.faceEdgeRisk.toFixed(3)), medianCenterOffset: Number(finalCorrection.medianCenterOffset.toFixed(3)), stillNeedsAdjustment: finalCorrection.adjusted });
              const afterQuality = faceFramingQuality(finalCorrection);
              if (shouldKeepFramingCorrection(beforeQuality, afterQuality)) {
                tracking = correctedTracking;
                outputFaceCoverage = finalCorrection.faceCoverage;
                outputFaceEdgeRisk = finalCorrection.faceEdgeRisk;
                outputFacelessSeconds = longestFacelessSeconds(finalReview, plannedFullSpans(correctedTracking));
                console.info("Kept corrected face framing because output quality improved", { clipId: clip.id, beforeQuality: Number(beforeQuality.toFixed(3)), afterQuality: Number(afterQuality.toFixed(3)) });
              } else {
                tracking = baselineTracking;
                await copyFile(originalRenderPath, outputPath);
                console.info("Restored original face framing because the correction did not improve output", { clipId: clip.id, beforeQuality: Number(beforeQuality.toFixed(3)), afterQuality: Number(afterQuality.toFixed(3)) });
              }
              if (finalCorrection.adjusted) console.warn("Face framing still has edge risk after one correction pass", { clipId: clip.id });
            } else {
              tracking = baselineTracking;
              await copyFile(originalRenderPath, outputPath);
              console.warn("Corrected face framing could not be reviewed; keeping the original output", { clipId: clip.id });
            }
          }
        }
      }
    } else if (hasVideo && renderOptions.layout === "motion" && tracking && "objective" in tracking) {
      const actionReview = await reviewRenderedAction(outputPath, expectedDuration).then(sourceTimed).catch((error: unknown) => {
        console.warn("Rendered action review unavailable", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
        return null;
      });
      if (actionReview) {
        const baselineTracking = tracking;
        const correction = correctMotionCropFromRenderedAction(tracking, actionReview, reviewedBeforeRender);
        outputActionShare = actionReview.samples ? correction.samplesWithAction / actionReview.samples : null;
        console.info("Rendered action framing review", { clipId: clip.id, samples: actionReview.samples, samplesWithAction: correction.samplesWithAction, medianCenterOffset: Number(correction.medianCenterOffset.toFixed(3)), actionConfidence: tracking.actionConfidence == null ? null : Number(tracking.actionConfidence.toFixed(2)), targetSwitches: tracking.targetSwitches ?? null, adjusted: correction.adjusted });
        if (correction.adjusted) {
          const correctedTracking = correction.tracking;
          const beforeQuality = actionFramingQuality(actionReview, correction);
          const originalRenderPath = join(workDirectory, "clip-before-framing-review.mp4");
          await copyFile(outputPath, originalRenderPath);
          tracking = correctedTracking;
          correctionRender = true;
          await update({ renderProgress: 90 });
          let correctionRendered = false;
          try { outputPath = await render(renderOptions.layout); correctionRendered = true; }
          catch (error) {
            tracking = baselineTracking;
            await copyFile(originalRenderPath, outputPath);
            console.warn("Action framing correction render failed; keeping the original output", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
          }
          finally { correctionRender = false; }
          const finalReview = correctionRendered ? await reviewRenderedAction(outputPath, expectedDuration).then(sourceTimed).catch((error: unknown) => {
            console.warn("Corrected action framing review unavailable", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
            return null;
          }) : null;
          if (!correctionRendered) {
            // The first render has already been restored after the correction render failed.
          } else if (finalReview) {
            const finalCorrection = correctMotionCropFromRenderedAction(correctedTracking, finalReview);
            console.info("Corrected action framing review", { clipId: clip.id, samples: finalReview.samples, samplesWithAction: finalCorrection.samplesWithAction, medianCenterOffset: Number(finalCorrection.medianCenterOffset.toFixed(3)), stillNeedsAdjustment: finalCorrection.adjusted });
            const afterQuality = actionFramingQuality(finalReview, finalCorrection);
            if (shouldKeepFramingCorrection(beforeQuality, afterQuality)) {
              tracking = correctedTracking;
              outputActionShare = finalReview.samples ? finalCorrection.samplesWithAction / finalReview.samples : outputActionShare;
              console.info("Kept corrected action framing because output quality improved", { clipId: clip.id, beforeQuality: Number(beforeQuality.toFixed(3)), afterQuality: Number(afterQuality.toFixed(3)) });
            } else {
              tracking = baselineTracking;
              await copyFile(originalRenderPath, outputPath);
              console.info("Restored original action framing because the correction did not improve output", { clipId: clip.id, beforeQuality: Number(beforeQuality.toFixed(3)), afterQuality: Number(afterQuality.toFixed(3)) });
            }
            if (finalCorrection.adjusted) console.warn("Action framing still has edge risk after one correction pass", { clipId: clip.id });
          } else {
            tracking = baselineTracking;
            await copyFile(originalRenderPath, outputPath);
            console.warn("Corrected action framing could not be reviewed; keeping the original output", { clipId: clip.id });
          }
        }
      }
    }
    // "Automático"'s second opinion (once per clip): the framing it chose by itself came out badly (the faces kept
    // falling out of the frame, or the action did), so the clip is made again with the next best framing.
    const ownChoice = !musicModeRequested && !hookModeRequested && options.autoLayout === true && !reuse && !forcedLayout && !mixed && hasVideo && !renderOptions.fallback && !renderOptions.manualEdit;
    const nextFraming = options.autoAlternatives?.[0];
    if (ownChoice && nextFraming) {
      const sourceFaces = tracking && "facesFound" in tracking && tracking.samples ? tracking.facesFound / tracking.samples : 0;
      const why = renderOptions.layout === "follow" && nextFraming.layout !== "blur" && outputFaceCoverage !== null && outputFaceCoverage < 0.35 && outputFaceCoverage < sourceFaces * 0.6
        ? "el seguimiento perdía las caras."
        : renderOptions.layout === "motion" && outputActionShare !== null && outputActionShare < 0.3
        ? "la acción quedaba fuera del encuadre."
        : null;
      if (why) {
        console.info("Automatic framing second opinion", { clipId: clip.id, from: renderOptions.layout, to: nextFraming.layout, outputFaceCoverage, outputActionShare });
        return { scan, layout: nextFraming.layout, why, tried: options.autoTried ?? [renderOptions.layout as AutoFramingLayout] };
      }
    }
    // Second look, only when something serious came out wrong (at most one more render):
    // the webcam box of the streamer layout shows no face, or the speaker framing missed faces the source clearly has.
    const automaticFraming = !renderOptions.manualEdit && !renderOptions.fallback && !renderOptions.followTarget && !renderOptions.followTargets?.length;
    const followFaces = tracking && "facesFound" in tracking ? tracking : null;
    if (hasVideo && automaticFraming && streamerPanels && renderOptions.layout === "kick_streamer") {
      const outputStackSpans = (streamerPanels.stackSpans ?? [{ start: 0, end: clipLength }]).map((span) => ({ start: span.start + teaserLength, end: span.end + teaserLength }));
      const cameraShare = await reviewStreamerCamera(outputPath, expectedDuration, outputStackSpans, gtaviStreamerMode ? streamerPanels.cameraShare ?? gtaviCameraShare : charlaStreamerMode ? streamerPanels.cameraShare ?? CHARLA_CAMERA_SHARE : CAMERA_SHARE).catch(() => null);
      streamerCameraFaceShare = cameraShare;
      console.info("Streamer webcam panel review", { clipId: clip.id, faceShare: cameraShare });
      if (cameraShare !== null && cameraShare < 0.3 && !gtaviStreamerMode) {
        const fallbackTracking = followFaces ?? await planFollowCrop(sourcePath, clip.startSeconds, clip.endSeconds, { streamerMode: true, scan, smoothCamera: options.smoothCamera === true }).catch(() => null);
        if (fallbackTracking) {
          const before = join(workDirectory, "clip-before-streamer-review.mp4");
          await copyFile(outputPath, before);
          const keptPanels = streamerPanels;
          const keptTracking = tracking;
          streamerPanels = null;
          tracking = fallbackTracking;
          correctionRender = true;
          try {
            outputPath = await render(renderOptions.layout);
            extraWarnings.push("No se vio la cara en el recuadro de la cámara del streamer; se usó el seguimiento normal del hablante.");
            console.info("Streamer layout replaced by speaker framing: no face in the webcam panel", { clipId: clip.id });
          } catch (error) {
            streamerPanels = keptPanels;
            tracking = keptTracking;
            await copyFile(before, outputPath);
            console.warn("Speaker framing render failed; keeping the streamer layout", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
          } finally { correctionRender = false; }
        }
      }
    } else if (hasVideo && automaticFraming && followFaces && (renderOptions.layout === "follow" || renderOptions.layout === "exterior") && outputFaceCoverage !== null) {
      const sourceCoverage = followFaces.samples ? followFaces.facesFound / followFaces.samples : 0;
      // The whole picture only helps when the faces are big enough to stay readable in it: with a two-shot where each
      // face is a tenth of the width it leaves tiny faces and huge blurred bands, worse than any crop.
      const faceWidthShare = typeof followFaces.faceWidth === "number" ? followFaces.faceWidth : 1;
      const wholePictureKeepsFaces = process.env.CLIPS_WHOLE_PICTURE_FACE_GUARD === "false" || faceWidthShare >= WHOLE_PICTURE_MIN_FACE_WIDTH;
      if (!musicModeRequested && outputFaceCoverage < 0.3 && sourceCoverage >= 0.6 && wholePictureKeepsFaces) {
        const before = join(workDirectory, "clip-before-wide-review.mp4");
        await copyFile(outputPath, before);
        correctionRender = true;
        try {
          outputPath = await render("blur");
          renderOptions = { ...renderOptions, layout: "blur", fallback: "full_frame_blur" };
          extraWarnings.push("El seguimiento perdía las caras; se mostró el cuadro completo. Puedes ajustarlo en Editar.");
          console.info("Speaker framing replaced by the whole picture: faces missed in the output", { clipId: clip.id, outputFaceCoverage, sourceCoverage });
        } catch (error) {
          await copyFile(before, outputPath);
          console.warn("Whole-picture render failed; keeping the speaker framing", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
        } finally { correctionRender = false; }
      }
    }
    // Black screen or frozen frames: report evidence from the final output when it is available.
    const pictureReview = hasVideo ? renderPicture ?? await reviewPictureProblems(outputPath, expectedDuration).catch(() => null) : null;
    const blackSeconds = pictureReview?.black.reduce((sum, span) => sum + span.end - span.start, 0) ?? 0;
    const frozenSeconds = pictureReview?.frozen.reduce((sum, span) => sum + span.end - span.start, 0) ?? 0;
    if (hasVideo) {
      if (blackSeconds >= 1) extraWarnings.push(`El clip tiene ${blackSeconds.toFixed(1)} s de pantalla negra; revisa el inicio y el final en Editar.`);
      if (frozenSeconds >= 3) extraWarnings.push(`La imagen queda congelada ${frozenSeconds.toFixed(1)} s; puede venir así del video original.`);
      if (pictureReview) console.info("Picture review", { clipId: clip.id, blackSeconds: Number(blackSeconds.toFixed(2)), frozenSeconds: Number(frozenSeconds.toFixed(2)) });
    }
    const outputFileStat = await stat(outputPath).catch(() => null);
    if (!outputFileStat?.isFile() || outputFileStat.size <= 0) {
      throw new VideoProcessingError("La revisión final detectó un archivo vacío o inválido.", "render_quality_integrity_failed");
    }
    const renderedStreams = await probeStreams(outputPath);
    const durationDrift = Math.abs(renderedStreams.durationSeconds - expectedDuration);
    const expectedOutputSize = hasVideo && renderOptions.manualEdit ? manualOutputSize(renderOptions.manualEdit.format) : { width: OUTPUT_WIDTH, height: OUTPUT_HEIGHT };
    if (!renderedStreams.hasVideo || renderedStreams.width !== expectedOutputSize.width || renderedStreams.height !== expectedOutputSize.height) {
      throw new VideoProcessingError("La revisión final detectó dimensiones de video incorrectas.", "render_quality_dimensions_failed");
    }
    if (durationDrift > Math.max(0.75, expectedDuration * 0.01)) {
      throw new VideoProcessingError("La revisión final detectó que el video termina antes o después de lo esperado.", "render_quality_duration_failed");
    }
    if (hasAudio && !renderedStreams.hasAudio) throw new VideoProcessingError("La revisión final detectó que el audio no llegó al video renderizado.", "render_quality_audio_failed");
    const musicSingerReview = musicModeRequested && tracking && "musicSingerPathCoverage" in tracking ? tracking : null;
    const trackingReview = (options.layout === "follow" || options.layout === "exterior" || options.layout === "kick_streamer") && tracking && "facesFound" in tracking
      ? { faceCoverage: tracking.samples ? tracking.facesFound / tracking.samples : 0, faceEdgeRisk: tracking.faceEdgeRiskRatio }
      : null;
    // Wide shots with tiny people only matter for the simple «Seguir hablante»; other modes keep their own scoring.
    const simpleFollowRender = renderOptions.layout === "follow" && renderOptions.busyScene !== true && renderOptions.contentMode !== "music"
      && !renderOptions.followTarget && !renderOptions.followTargets?.length && !renderOptions.manualEdit;
    const reviewedWideShotRatio = simpleFollowRender && tracking && "wideShotRatio" in tracking ? tracking.wideShotRatio ?? null : null;
    const reviewedWideTinyFaceRatio = simpleFollowRender && tracking && "wideTinyFaceRatio" in tracking ? tracking.wideTinyFaceRatio ?? null : null;
    // Like the wide-shot ratios, the faceless stretch is only scored for the simple «Seguir hablante».
    const reviewedFacelessSeconds = simpleFollowRender ? outputFacelessSeconds : null;
    // GTAVI has no speaker tracking: its framing evidence is the streamer's face in the webcam panel of the output.
    const gtaviCameraReview = gtaviStreamerMode && streamerPanels && renderOptions.layout === "kick_streamer" ? streamerCameraFaceShare : null;
    const reviewedFaceCoverage = outputFaceCoverage ?? trackingReview?.faceCoverage ?? gtaviCameraReview ?? null;
    const reviewedFaceEdgeRisk = outputFaceEdgeRisk ?? trackingReview?.faceEdgeRisk ?? null;
    const finalCameraJitter = (renderOptions.layout === "follow" || renderOptions.layout === "exterior") && !renderOptions.manualEdit && tracking && "keys" in tracking
      ? cameraJitter(tracking.keys, scan ? (renderOptions.layout === "follow" && renderOptions.busyScene === true && renderOptions.contentMode !== "music" && !renderOptions.followTarget && !renderOptions.followTargets?.length ? sceneCutMarks(scan) : scanCutMarks(scan)).filter((cut): cut is number => cut != null) : [], tracking.cropWidth, expectedDuration)
      : null;
    const continuityWarnings = continuityReviewWarnings({
      layout: renderOptions.layout,
      duration: expectedDuration,
      cameraJitter: finalCameraJitter,
      actionTargetSwitches: tracking && "targetSwitches" in tracking ? tracking.targetSwitches ?? null : null,
      actionConfidence: tracking && "actionConfidence" in tracking ? tracking.actionConfidence ?? null : null,
      streamerCameraFaceShare: streamerPanels ? streamerCameraFaceShare : null,
    });
    const splitShots = tracking?.split?.shots ?? [];
    const briefSplitShots = splitShots.filter((shot) => shot.end - shot.start < 1.2).length;
    const splitChangesPerMinute = expectedDuration > 0 ? splitShots.length * 60 / expectedDuration : 0;
    const splitReviewNeeded = splitShots.length > 0 && (briefSplitShots > Math.max(1, splitShots.length * 0.4) || splitChangesPerMinute > 8);
    const trackingStableFallback = Boolean(tracking && "stableFallback" in tracking && tracking.stableFallback);
    const qualityWarnings = [
      ...(kingLeagueModeRequested && !/^it(?:alian)?(?:[-_]|$)/i.test(transcript?.language ?? "") ? ["La transcripción no confirmó italiano; revisa el audio original y los subtítulos antes de publicar para cumplir el brief."] : []),
      ...(suppressGeneratedCaptions ? ["Se detectó texto cambiante en la zona habitual de subtítulos; se omitió la capa automática para evitar duplicarla."] : []),
      ...(captionPlacementCrowded ? ["El rostro, la jugada o el marcador ocupan las zonas disponibles para subtítulos en algunos pasajes; revisa su ubicación en Editar."] : []),
      ...(musicSingerReview && (musicSingerReview.musicSingerPathCoverage ?? 0) < 0.25 ? ["No se pudo confirmar visualmente al intérprete en buena parte del clip; el encuadre se mantuvo estable en esos tramos."] : []),
      ...(musicSingerReview && (musicSingerReview.musicSingerPathCoverage ?? 0) >= 0.25 && (musicSingerReview.musicSingerCropCoverage ?? 0) < 0.85 ? ["El intérprete detectado quedó parcial o fuera del recorte en algunos tramos; revisa el seguimiento en Editar."] : []),
      ...(trackingStableFallback ? ["No se pudo seguir al hablante con fiabilidad (rostro en pocos fotogramas); se usó un encuadre fijo en vez de adivinar. Revisa el clip en Editar antes de publicar."] : []),
      ...(reviewedFaceCoverage !== null && reviewedFaceCoverage < 0.5 && !trackingStableFallback ? ["Se detectó el rostro en pocos fotogramas; revisa el seguimiento en Editar."] : []),
      ...(reviewedFaceEdgeRisk !== null && reviewedFaceEdgeRisk > 0.05 ? ["El rostro quedó cerca del borde en algunos momentos; revisa el encuadre en Editar."] : []),
      ...(reviewedFacelessSeconds !== null && reviewedFacelessSeconds >= FACELESS_STRETCH_REVIEW_SECONDS && !trackingStableFallback ? [`Hay un tramo de unos ${Math.round(reviewedFacelessSeconds)} s sin ningún rostro visible (el hablante pudo quedar fuera de cuadro); revisa el encuadre en Editar.`] : []),
      ...(reviewedWideTinyFaceRatio !== null && reviewedWideTinyFaceRatio > 0.2 ? ["Hay tramos en plano ancho con las personas muy pequeñas y bandas desenfocadas; revisa el encuadre en Editar."] : []),
      ...(renderOptions.layout === "motion" && outputActionShare !== null && outputActionShare < 0.3 ? ["La acción principal apareció en pocos fotogramas del encuadre; revisa el seguimiento en Editar."] : []),
      ...(splitShots.length && (briefSplitShots > Math.max(1, splitShots.length * 0.4) || splitChangesPerMinute > 8) ? ["La pantalla dividida cambió con frecuencia; revisa sus tramos en Editar."] : []),
      ...continuityWarnings,
      ...extraWarnings,
    ];
    const framingRelevant = hasVideo && ["follow", "exterior", "motion", "kick_streamer"].includes(renderOptions.layout);
    const framingEvidenceAvailable = Boolean(trackingReview || outputFaceCoverage !== null || outputActionShare !== null || musicSingerReview || gtaviCameraReview !== null);
    const continuityRelevant = hasVideo && ["follow", "exterior", "motion", "kick_streamer"].includes(renderOptions.layout);
    const speechDetected = captionWordCount > 0 || Boolean(transcript?.timedWords?.some((word) => word.end > clip.startSeconds && word.start < clip.endSeconds));
    const technicalQuality = assessTechnicalQuality({
      hasVideo,
      hasAudio,
      pictureChecked: Boolean(pictureReview),
      blackSeconds,
      frozenSeconds,
      captionsRequested: options.captions === true,
      sourceCaptionsPreserved: suppressGeneratedCaptions,
      speechDetected,
      subtitleCueCount,
      captionPlacementCrowded,
      longCaptionWordCount,
      framingRelevant,
      framingEvidenceAvailable,
      faceCoverage: reviewedFaceCoverage,
      faceEdgeRisk: reviewedFaceEdgeRisk,
      actionCoverage: outputActionShare,
      singerPathCoverage: musicSingerReview?.musicSingerPathCoverage ?? null,
      singerCropCoverage: musicSingerReview?.musicSingerCropCoverage ?? null,
      continuityRelevant,
      continuityChecked: Boolean(tracking || streamerPanels),
      continuityIssueCount: continuityWarnings.length,
      splitReviewNeeded,
      usedSafeFallback: Boolean(renderOptions.fallback),
      stableFallback: trackingStableFallback,
      wideShotRatio: reviewedWideShotRatio,
      wideTinyFaceRatio: reviewedWideTinyFaceRatio,
      facelessSeconds: reviewedFacelessSeconds,
    });
    // Quality gate: a clip that scores low is still delivered (the user may accept it) but is flagged loudly, not just scored.
    if (technicalQuality.score < QUALITY_GATE_MIN_SCORE) {
      qualityWarnings.unshift(`Calidad técnica baja (${technicalQuality.score}/100): revisa este clip antes de publicarlo.`);
    }
    // The camera this output actually used, after the review corrections, so the manual editor starts from it.
    const pathLayout = renderOptions.layout;
    const renderedPath: RenderedCameraPath | undefined = hasVideo && streamerPanels && !renderOptions.manualEdit && !renderOptions.fallback && sourceStreams.width && sourceStreams.height
      // Webcam on top and game below: the manual editor starts from these same two boxes.
      ? { start: clip.startSeconds, end: clip.endSeconds, layout: "kick_streamer", ...cameraPathFromStreamerPanels(streamerPanels, sourceStreams.width, sourceStreams.height), cuts: 0, target: "Cámara del streamer y juego" }
      : hasVideo && tracking && !renderOptions.manualEdit && !renderOptions.fallback && !streamerPanels && pathLayout !== "blur" && !("wideBase" in tracking && tracking.wideBase)
      ? {
        start: clip.startSeconds,
        end: clip.endSeconds,
        layout: pathLayout,
        ...(pathLayout === "motion" ? { motionTarget: options.motionTarget ?? "auto" } : {}),
        ...cameraPathFromTracking(tracking),
        cuts: tracking.cuts,
        ...("objective" in tracking && tracking.objective ? { target: tracking.objective } : {}),
      }
      : undefined;
    renderOptions = { ...renderOptions, qualityWarnings, technicalQuality, renderedPath, ...(tightCut ?{ tightened: { removedSeconds: tightCut.removedSeconds, pauses: tightCut.pauses, fillers: tightCut.fillers } } : { tightened: undefined }) };
    console.info("Clip quality review", {
      clipId: clip.id,
      width: renderedStreams.width,
      height: renderedStreams.height,
      durationDrift: Number(durationDrift.toFixed(3)),
      audioPresent: renderedStreams.hasAudio,
      audioNormalized: hasAudio,
      subtitleCues: subtitleCueCount,
      embeddedCaptionConfidence,
      captionPlacementCrowded,
      continuityWarnings,
      longCaptionWords: longCaptionWordCount,
      splitShots: splitShots.length,
      briefSplitShots,
      splitChangesPerMinute: Number(splitChangesPerMinute.toFixed(2)),
      qualityWarnings,
      technicalQuality,
      ...trackingReview,
    });
    if (longCaptionWordCount) console.warn("Caption review found unusually long words; compact subtitle styling was used", { clipId: clip.id, longCaptionWordCount });
    if (trackingReview && (trackingReview.faceCoverage < 0.5 || trackingReview.faceEdgeRisk > 0.05)) {
      console.warn("Speaker framing review found low face coverage or edge risk", { clipId: clip.id, ...trackingReview });
    }
    if (qualityWarnings.length) console.warn("Post-render framing review needs a manual look", { clipId: clip.id, qualityWarnings });
    // "Edición viral": template-style effects over the finished render (lib/viral-edit). If it fails, the clip is
    // still delivered without the effects, with a note.
    let finalPath = outputPath;
    let size = outputFileStat.size;
    const viralEdit = options.viralEdit;
    if (viralCaptionsLater && viralEdit) {
      await update({ renderProgress: 92 });
      const fallbackWords = subtitles ? [] : wordsForRange(transcript?.timedWords ?? null, transcript?.timedSegments ?? [], clip.startSeconds, clip.endSeconds)
        .map((word) => ({ start: word.start + teaserLength, end: word.end + teaserLength, text: word.text }));
      const edited = await viralEditForClip({ clip, options: { ...renderOptions, viralEdit }, workDirectory, inputPath: outputPath, subtitles, words: fallbackWords, language: transcript?.language ?? null })
        .catch((error: unknown) => {
          if (isCancelled()) throw error;
          console.warn("Viral edit failed; delivering the clip without effects", { clipId: clip.id, error: error instanceof Error ? error.message : String(error) });
          return null;
        });
      if (edited) {
        finalPath = edited.outputPath;
        size = (await stat(finalPath)).size;
        renderOptions = { ...renderOptions, viralEdit: edited.options };
        console.info("Viral edit applied", { clipId: clip.id, template: edited.plan.template, effects: edited.plan.effects.length, directedBy: edited.directedBy, seconds: Number(edited.duration.toFixed(2)), timings: edited.timings });
      } else {
        renderOptions = { ...renderOptions, qualityWarnings: [...(renderOptions.qualityWarnings ?? []), "No se pudo aplicar la edición viral; el clip se entregó sin efectos."] };
        // The captions were left for the viral edit: burn them alone so the clip still has them.
        if (subtitles) {
          finalPath = await burnCaptionsOnly(workDirectory, outputPath, subtitles);
          size = (await stat(finalPath)).size;
        }
      }
    }
    await update({ renderProgress: 98 });
    const objectKey = buildClipObjectKey(clip.ownerId, clip.assetId, clip.id);
    await uploadFileToObject(objectKey, finalPath);
    // A fallback says what this render did, not what the creator chose. Saving it would make every re-render of a Streamer de Kick
    // clip start from the blurred or centred picture and never look for the webcam again; the choice stays and the note explains.
    const keptChoice = options.layout === "kick_streamer" && renderOptions.layout !== "kick_streamer" && Boolean(renderOptions.fallback) && !renderOptions.manualEdit;
    const savedOptions = keptChoice
      ? { ...renderOptions, layout: options.layout, fallback: undefined, qualityWarnings: [...(renderOptions.qualityWarnings ?? []), "No se pudo armar el encuadre del streamer (cámara arriba y juego abajo); este render dejó el juego completo. Vuelve a renderizar o marca la cámara en Editar."] }
      : renderOptions;
    await update({ renderState: "completed", renderProgress: 100, renderOptions: savedOptions, renderObjectKey: objectKey, renderSizeBytes: size });
    console.info("Clip render completed", { clipId: clip.id, bytes: size });
    // Every rendered clip also gets its cover (once; "another cover" is the user's choice). Off with CLIPS_AUTO_COVER=false.
    if (clip.thumbnailState === "none" && hasVideo && process.env.CLIPS_AUTO_COVER !== "false") {
      await update({ thumbnailState: "queued" });
      await (await getJobQueue()).send(THUMBNAIL_QUEUE, { clipId: clip.id, ownerId: clip.ownerId }, { singletonKey: `cover:${clip.id}` }).catch(() => undefined);
    }
  } catch (error) {
    // Paused, cancelled or deleted by the user while running: their action already set the state.
    if (isCancelled()) return;
    const problem = failure(error);
    const canRetry = problem.retryable && attempt < maxRetries;
    await update({ renderState: canRetry ? "queued" : "failed", renderErrorCode: problem.code, renderErrorMessage: problem.message });
    if (canRetry) throw new Error(problem.code);
    console.error("Clip render failed", { clipId: clip.id, code: problem.code, detail: problem.detail });
  } finally {
    await rm(workDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Makes the clip's clickbait-style cover: the AI writes a short text (or the title is used), the best frame with a
 * big sharp face is chosen, and FFmpeg draws it as a 1080x1920 JPEG. Each new cover shows another moment and colour.
 */

/** The cover style of the project's channel; null for a project without channel or a channel with the usual look. */
async function channelCoverBrand(projectId: string) {
  const [row] = await getDatabase().select({ defaults: channels.defaults, logoObjectKey: channels.logoObjectKey }).from(projects).innerJoin(channels, eq(channels.id, projects.channelId)).where(eq(projects.id, projectId)).limit(1);
  const style = row?.defaults?.coverStyle;
  if (!style) return null;
  // The logo is used only when the file is really there.
  let logoPath: string | null = null;
  if (style.logo && row.logoObjectKey) {
    const candidate = getLocalObjectPath(row.logoObjectKey);
    logoPath = await stat(candidate).then((info) => (info.isFile() ? candidate : null), () => null);
  }
  return coverBrand(style, logoPath);
}

export async function processThumbnail(task: ThumbnailTask, attempt: number) {
  const db = getDatabase();
  const [clip] = await db.select().from(clips).where(and(eq(clips.id, task.clipId), eq(clips.ownerId, task.ownerId))).limit(1);
  if (!clip || clip.thumbnailState === "completed" || clip.thumbnailState === "none" || clip.thumbnailState === "paused") return;
  const update = (values: Partial<typeof clips.$inferInsert>) => db.update(clips).set({ ...values, updatedAt: new Date() }).where(and(eq(clips.id, clip.id), notInArray(clips.thumbnailState, ["paused", "none"])));
  const [asset] = await db.select().from(mediaAssets).where(and(eq(mediaAssets.id, clip.assetId), eq(mediaAssets.ownerId, clip.ownerId))).limit(1);
  if (!asset || asset.state !== "uploaded" || asset.hasVideo === false) {
    await update({ thumbnailState: "failed", thumbnailErrorMessage: asset?.hasVideo === false ? "Los archivos de solo audio no tienen imagen para la miniatura." : "El archivo original ya no está disponible." });
    return;
  }

  const workDirectory = await mkdtemp(join(tmpdir(), `clipia-cover-${clip.id}-`));
  try {
    await update({ thumbnailState: "running", thumbnailErrorMessage: null });
    // "Otra miniatura" clears the saved text in the database, so a new one is written whichever job runs first.
    let cover = clip.thumbnailText ? { text: clip.thumbnailText, highlight: clip.thumbnailHighlight } : null;
    // Why the AI text could not be used, shown next to the cover so the user knows the title was used instead.
    let textNote: string | null = null;
    let transcriptLanguage: string | null = null;
    const sportLabel = identifySportsProfile(asset.originalName)?.label;
    const [coverTranscript] = await db.select({ language: transcripts.language }).from(transcripts).where(eq(transcripts.jobId, clip.transcriptJobId)).limit(1);
    transcriptLanguage = coverTranscript?.language ?? null;
    if (!cover) {
      const ai = await resolveAi("clips");
      if (ai) {
        // Covers of the other clips of this video, so the AI does not write the same hook twice.
        const siblings = await db.select({ text: clips.thumbnailText }).from(clips).where(and(eq(clips.assetId, clip.assetId), eq(clips.ownerId, clip.ownerId)));
        const taken = siblings.map((row) => row.text).filter((text): text is string => Boolean(text) && text !== clip.thumbnailText).slice(0, 12);
        const coverClip = { title: clip.title, hook: clip.hook, excerpt: clip.excerpt, language: transcriptLanguage, sportLabel, style: clip.rank + clip.thumbnailVariant + (task.fresh ? 1 : 0), taken };
        // A short wait for a rate limit is fine; a long one is not worth it for a cover, so the title is used instead.
        cover = await withProviderWaits(() => writeCoverText(ai, coverClip, task.avoid ?? null), { maxWaitSeconds: 90, maxTotalWaitSeconds: 180, maxAttempts: 3 })
          .catch((error: unknown) => {
            const reason = error instanceof Error ? error.message : String(error);
            console.error("Cover text failed; using the clip title", { clipId: clip.id, error: reason });
            textNote = `La IA no pudo escribir el texto (${reason}); se usó una frase de respaldo basada en el título.`;
            return null;
          });
        if (!cover) textNote ??= "La IA no devolvió un texto válido; se usó una frase de respaldo basada en el título.";
      }
      cover ??= fallbackCoverText(clip.title, { sportLabel, language: transcriptLanguage });
    }

    // The accents the AI left out (GINECOLOGO), put back from the clip's own words and a list of words that cannot go without one.
    const accentContext = `${clip.title} ${clip.hook} ${clip.excerpt}`;
    cover = { text: fixCoverAccents(cover.text, { language: transcriptLanguage, context: accentContext }), highlight: cover.highlight ? fixCoverAccents(cover.highlight, { language: transcriptLanguage, context: accentContext }) : null };
    const sourcePath = getLocalObjectPath(asset.objectKey);
    const variant = task.fresh ? clip.thumbnailVariant + 1 : clip.thumbnailVariant;
    // The moments come from the clip's saved scan when there is one (the render just made it): no frames are grabbed
    // and analysed again. Otherwise (an older render, or a scan older than a week) they are looked for as before.
    const savedScan = await readCachedClipScan(clip.assetId, clip.startSeconds, clip.endSeconds, clip.renderOptions?.wideShotFaces === true).catch(() => null);
    const fromScan = savedScan ? momentsFromScan(savedScan, clip.startSeconds, { hook: clip.teaser }) : null;
    const moments = fromScan ?? await findThumbnailMoments(sourcePath, clip.startSeconds, clip.endSeconds);
    if (fromScan) console.info("Cover moments taken from the saved clip scan", { clipId: clip.id, moments: fromScan.length });
    const moment = moments[variant % moments.length];
    // The channel's cover style (highlight colour, tilt, logo in the corner), when it set one. Off with COVER_BRAND=false.
    const brand = process.env.COVER_BRAND === "false" ? null : await channelCoverBrand(clip.projectId).catch(() => null);
    const coverPath = await renderThumbnail({ workDirectory, sourcePath, moment, text: cover.text, highlight: cover.highlight, variant, arrow: task.arrow !== false, brand });
    const objectKey = buildClipThumbnailKey(clip.ownerId, clip.assetId, clip.id);
    await uploadFileToObject(objectKey, coverPath);
    await update({ thumbnailState: "completed", thumbnailObjectKey: objectKey, thumbnailText: cover.text, thumbnailHighlight: cover.highlight, thumbnailVariant: variant, thumbnailErrorMessage: textNote });
    console.info("Clip cover completed", { clipId: clip.id, text: cover.text, at: Number(moment.t.toFixed(1)), face: Boolean(moment.face) });
  } catch (error) {
    // Paused, cancelled or deleted by the user while running: their action already set the state.
    if (isCancelled()) return;
    const problem = failure(error);
    const canRetry = problem.retryable && attempt < maxRetries;
    await update({ thumbnailState: canRetry ? "queued" : "failed", thumbnailErrorMessage: problem.message });
    if (canRetry) throw new Error(problem.code);
    console.error("Clip cover failed", { clipId: clip.id, code: problem.code, detail: problem.detail });
  } finally {
    await rm(workDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Downloads a video from an allowed platform link, stores it like an upload and starts the analysis. */
