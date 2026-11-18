// "Follow the speaker" and the face-aware fixed 9:16 crop.

import { VideoProcessingError } from "@/lib/video/ffmpeg";
import { choosePrimarySpeaker, chooseSpeakerPath, chooseStaticCropCenter, cropExpression, cropKeyPositionAt, estimateFaceTrackConfidence, fillGaps, fitCropCenterToFace, guardFaceEdgeMargin, medianSmooth, planCrop, planSpeakerSplitScreen, planSplitScreen, retainStableFaceObservations, toDetectorX, toDetectorY, toSourceX, toSourceY, verticalCropWidth, type CropKey, type CutMarks, type FaceBox, type FaceObservation, type ManualFaceTarget, type SpeakerInterval, type SpeechInterval, type SplitPlan, type SplitShot } from "@/lib/video/reframe";
import { analyseFrames, grabFrame, MAX_ANALYSIS_SECONDS, SAMPLES_PER_SECOND, videoSize } from "./frames";
import { cameraMotionForFaceTracking, scanClip, scanCutMarks, sceneCutMarks, type ClipScan } from "./clip-scan";
import { inferSpeakerFollowCutMarks } from "./speaker-cut-detection";
import { linkFaceTracks, speakingSync, voiceRhythm } from "@/lib/video/framing/av-sync";
import { getDetector } from "./models";
import { clipSplitLayoutToAvailableSpans, foldBriefSplitSegments, planLayout, smoothLayoutSamples, type LayoutSample, type LayoutSegment, type SplitMode } from "@/lib/video/framing/layout-plan";
import { bodyFallbackPath } from "@/lib/video/framing/body-fallback";
import { facelessStretches } from "@/lib/video/framing/faceless-stretches";
import { planShotZooms, type ShotZoom } from "@/lib/video/framing/shot-zoom";
import { steadySparseShots } from "@/lib/video/framing/sparse-shots";
import { guardKeysFaceMargin } from "@/lib/video/framing/crop-path";
import { planProtagonistTargets } from "@/lib/video/framing/protagonist";
import { withoutStaticFaces } from "@/lib/video/framing/static-faces";
import { writeFollowTrace } from "./follow-trace";
import { addFacesFromHalves, halvesFrameSize, usesHalves } from "./wide-shot-faces";
import { CAMERA_STYLES, calmPath, holdUnconfirmedSpeakerChanges, speakerCropNeedsHandoff, sustainedSoloSpeakerWindows } from "@/lib/video/framing/calm-camera";
import { involvedFaces } from "@/lib/video/framing/involvement";
import { withoutBackgroundActivity } from "@/lib/video/framing/background-faces";
import { withoutGhostFaces } from "@/lib/video/framing/ghost-faces";
import { selectContinuousSpeakerCandidate } from "@/lib/video/framing/speaker-identity";
import { EXCURSION_SECONDS, fastPanSpans, holdBriefFramings, holdExcursions, MIN_FRAMING_SECONDS, SCENE_LAYOUT, SCENE_STABILITY_STYLE, SCENE_STYLE, scenePath, steadyLayout } from "@/lib/video/framing/busy-scene";
import { EXTERIOR_SPEAKER_POLICY } from "@/lib/video/framing/exterior-camera";
import { facesOnConfirmedSpeakerTracks, FOLLOW_LAYOUT_STABILITY, FOLLOW_LONG_LAYOUT_STABILITY, isSustainedCameraSpeakerTurn, SHARED_SPEAKER_FOLLOW_POLICY, shouldEnableAutomaticSpeakerLayout, usesSharedSpeakerFollowPolicy } from "@/lib/video/framing/speaker-follow-policy";
import { preferPersistentCropFaces } from "@/lib/video/framing/persistent-crop-faces";
import { confirmedSingerTracks, musicVoiceIntervals } from "@/lib/video/framing/music-follow";
import { hookCameraCropWidth, hookCameraProfile, type HookStability } from "./hook-camera";
import { activityFromScore, scoreActiveSpeakers } from "./active-speaker";
import { speechAtSamples } from "./voice-activity";
import { cornerSplitEvidence, splitSpeakerEvidence } from "@/lib/video/framing/wide-split-evidence";
import { detectFaces } from "./face-detector";

/** `split`: shots shown as a split screen (two people too far apart for one vertical frame), when there are any. */
/** `faceY`: typical height of the followed face in the source (0 top … 1 bottom), null when unknown. */
export type FollowCrop = { calmCamera?: boolean; stableFallback?: boolean; speakerHandoffTransitions?: Array<{ start: number; end: number }>; speakingSync?: { confident: boolean; contested: number; clear: number }; musicSingerPathCoverage?: number; musicSingerCropCoverage?: number; wide?: { expression: string; cropWidth: number; keys: CropKey[]; shots: Array<{ start: number; end: number }> } | null; fullShots?: Array<{ start: number; end: number }>; layout?: LayoutSegment[] | null; expression: string; sourceWidth: number; cropWidth: number; height: number; keys: CropKey[]; keyframes: number; facesFound: number; samples: number; cuts: number; split: SplitPlan | null; faceEdgeRiskRatio: number; wideShotRatio?: number; wideTinyFaceRatio?: number; manualTrackedTargets: number; confidence: number; faceY: number | null; faceWidth?: number | null; shotZooms?: ShotZoom[] };

const medianOf = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/** Normal speaker follow waits for a meaningful contribution before moving the camera to another participant. */
const NORMAL_SPEAKER_HANDOFF_SECONDS = 2.8;

/** Below this share of frames with a face the speaker path is a guess, so plain follow holds one steady framing. */
const STABLE_FALLBACK_MIN_FACE_COVERAGE = 0.5;

/**
 * One fixed crop for the whole clip: centred on the median position of the largest face seen, or on the middle of
 * the frame when too few faces were found to trust. Used instead of a wandering path when faces are rare.
 */
export function stableFallbackKeys(observations: FaceObservation[][], width: number, height: number, cropWidth: number): CropKey[] {
  const centres: number[] = [];
  for (const faces of observations) {
    const largest = faces.reduce<FaceObservation | null>((best, face) => (!best || (face.x2 - face.x1) * (face.y2 - face.y1) > (best.x2 - best.x1) * (best.y2 - best.y1) ? face : best), null);
    if (largest) centres.push((largest.x1 + largest.x2) / 2);
  }
  const detectorCentre = centres.length >= 3 ? medianOf(centres) : null;
  const centre = detectorCentre === null ? 0.5 : toSourceX(detectorCentre, width, height);
  const x = Math.round(centre * width - cropWidth / 2);
  return [{ t: 0, x: Math.max(0, Math.min(width - cropWidth, x)) }];
}

export type FollowFacePreview = {
  sourceWidth: number;
  sourceHeight: number;
  faces: Array<{ x: number; y: number; width: number; height: number; cx: number; cy: number; score: number }>;
};

/** Detects faces in one low-resolution frame for an explicit manual framing preview. */
export async function previewFollowFaces(sourcePath: string, at: number): Promise<FollowFacePreview> {
  const detector = await getDetector();
  if (!detector) throw new VideoProcessingError("El detector de caras no está configurado.", "face_model_unavailable");
  const { width: sourceWidth, height: sourceHeight } = await videoSize(sourcePath);
  const frame = await grabFrame(sourcePath, Math.max(0, at));
  if (!frame) throw new VideoProcessingError("No se pudo leer ese fotograma del video.", "preview_frame_unavailable");
  const found = await withHalves(detector, await detectFaces(detector, frame, 0.6), sourcePath, Math.max(0, at), sourceWidth, sourceHeight, 0.6);
  const faces = found.map((face) => {
    const x = toSourceX(face.x1, sourceWidth, sourceHeight);
    const y = toSourceY(face.y1, sourceWidth, sourceHeight);
    const right = toSourceX(face.x2, sourceWidth, sourceHeight);
    const bottom = toSourceY(face.y2, sourceWidth, sourceHeight);
    return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y), cx: (x + right) / 2, cy: (y + bottom) / 2, score: face.score };
  }).filter((face) => face.width > 0 && face.height > 0);
  return { sourceWidth, sourceHeight, faces };
}

/** Adds the faces that only the halves of a sharper copy of the frame at `t` reveal (wide pictures only). */
async function withHalves(detector: Awaited<ReturnType<typeof getDetector>> & object, whole: FaceBox[], sourcePath: string, t: number, width: number, height: number, threshold: number) {
  if (!usesHalves(width, height)) return whole;
  const size = halvesFrameSize(width, height);
  const sharp = await grabFrame(sourcePath, t, size).catch(() => null);
  return sharp ? addFacesFromHalves(detector, whole, sharp, size.width, size.height, width, height, threshold) : whole;
}

/** Shots of a clip between camera cuts (seconds from the clip start). Cuts closer than 1 s to another are ignored. */
export function shotsBetweenCuts(cuts: number[], duration: number) {
  const boundaries = [0];
  for (const cut of [...cuts].sort((a, b) => a - b)) {
    if (cut - boundaries[boundaries.length - 1] >= 1 && duration - cut >= 1) boundaries.push(cut);
  }
  return boundaries.map((shotStart, index) => ({ start: shotStart, end: boundaries[index + 1] ?? duration }));
}

/** Sample times inside a shot, away from its edges where a cross-fade can still show the other shot. */
function shotSampleTimes(shot: { start: number; end: number }, count: number) {
  const length = shot.end - shot.start;
  const margin = Math.min(0.4, length * 0.15);
  return Array.from({ length: count }, (_, index) => shot.start + margin + ((length - margin * 2) * (index + 0.5)) / count);
}

/**
 * Keys of a fixed crop: one still position per shot, jumping exactly on each camera cut. A shot whose best position
 * is almost the same as the previous one keeps it, so the frame never twitches on a cut for nothing.
 */
export function fixedCropKeys(shotCenters: Array<{ start: number; center: number }>, sourceWidth: number, cropWidth: number): CropKey[] {
  const maxX = Math.max(0, sourceWidth - cropWidth);
  const leftFor = (center: number) => Math.round(Math.max(0, Math.min(maxX, center * sourceWidth - cropWidth / 2)));
  const keys: CropKey[] = [];
  for (const shot of shotCenters) {
    const x = leftFor(shot.center);
    if (!keys.length) { keys.push({ t: 0, x }); continue; }
    const current = keys[keys.length - 1].x;
    if (Math.abs(x - current) < cropWidth * 0.06) continue;
    keys.push({ t: Math.max(keys[keys.length - 1].t + 0.02, shot.start - 0.01), x: current }, { t: shot.start, x });
  }
  return keys;
}

/**
 * Fixed 9:16 mode: the camera never pans, but each camera shot of the source gets its own face-aware position.
 * Multi-camera podcasts show the speaker in a different place in every shot; one position for the whole clip missed
 * them in half of the shots.
 */
export async function planFixedCrop(sourcePath: string, start: number, end: number): Promise<FollowCrop | null> {
  const detector = await getDetector();
  if (!detector) return null;
  const { width, height } = await videoSize(sourcePath);
  const cropWidth = verticalCropWidth(width, height);
  const duration = Math.max(0, end - start);
  if (!cropWidth || duration <= 0) return null;
  // Cuts only: a tiny grey stream at 4 fps is enough for FFmpeg's scene score and costs little.
  const sceneCuts = await analyseFrames(sourcePath, start, duration, async () => undefined, { width: 64, height: 48, fps: 4, pixelFormat: "gray" }).catch(() => []);
  const shots = shotsBetweenCuts(sceneCuts, duration);
  const perShot = Math.max(2, Math.min(5, Math.floor(24 / shots.length)));
  let facesFound = 0;
  let samples = 0;
  const all: Array<{ left: number; right: number; weight: number }> = [];
  const byShot: Array<Array<Array<{ left: number; right: number; weight: number }>>> = [];
  const faceHeights: number[] = [];
  for (const shot of shots) {
    const sampledFaces: Array<Array<{ left: number; right: number; weight: number }>> = [];
    const frames = await Promise.all(shotSampleTimes(shot, perShot).map((t) => grabFrame(sourcePath, start + t).then((small) => (small ? { small, t: start + t } : null), () => null)));
    for (const frame of frames) {
      if (!frame) continue;
      samples += 1;
      const sampleFaces: Array<{ left: number; right: number; weight: number }> = [];
      const found = await withHalves(detector, await detectFaces(detector, frame.small, 0.58), sourcePath, frame.t, width, height, 0.58);
      if (found.length) facesFound += 1;
      for (const face of found) {
        const left = toSourceX(face.x1, width, height);
        const right = toSourceX(face.x2, width, height);
        const top = toSourceY(face.y1, width, height);
        const bottom = toSourceY(face.y2, width, height);
        const faceArea = Math.max(0, right - left) * Math.max(0, bottom - top);
        if (right <= left || faceArea <= 0) continue;
        const observation = { left, right, weight: face.score * Math.sqrt(faceArea) };
        sampleFaces.push(observation);
        faceHeights.push((top + bottom) / 2);
      }
      sampledFaces.push(sampleFaces);
    }
    byShot.push(sampledFaces);
    all.push(...preferPersistentCropFaces(sampledFaces, width));
  }
  if (!all.length) return null;
  const cropFraction = cropWidth / width;
  // A shot without a face (a wide or cutaway shot) keeps the position that suits the clip as a whole.
  const overall = chooseStaticCropCenter(all, cropFraction);
  const keys = fixedCropKeys(shots.map((shot, index) => {
    const stableFaces = preferPersistentCropFaces(byShot[index], width);
    return { start: shot.start, center: stableFaces.length ? chooseStaticCropCenter(stableFaces, cropFraction) : overall };
  }), width, cropWidth);
  return {
    expression: cropExpression(keys), sourceWidth: width, cropWidth, height, keys, keyframes: keys.length,
    facesFound, samples, cuts: shots.length - 1, split: null, faceEdgeRiskRatio: 0, manualTrackedTargets: 0, confidence: 0, faceY: medianOf(faceHeights),
  };
}

/**
 * Finds where the speaker is through the clip and returns a moving 9:16 crop that keeps them in frame.
 * Null when the detector is not available or the source is already vertical. If speech/face confidence is
 * insufficient, it safely returns a centred crop rather than chasing an unverified face.
 */
export async function planFollowCrop(sourcePath: string, start: number, end: number, options: { speakers?: SpeakerInterval[]; speechIntervals?: SpeechInterval[]; manualTarget?: ManualFaceTarget; manualTargets?: ManualFaceTarget[]; streamerMode?: boolean; smoothCamera?: boolean; wideShotFaces?: boolean; splitMode?: SplitMode; focusMonologues?: boolean; busyScene?: boolean; sceneStabilityPass?: boolean; exteriorMode?: boolean; adaptiveSpeakerTurns?: boolean; musicMode?: boolean; hookStability?: HookStability; hookPanelWidth?: number; hookPanelHeight?: number; maxAutoFrameCoverage?: number; onProgress?: (fraction: number) => void; scan?: ClipScan | null } = {}): Promise<FollowCrop | null> {
  // The clip's shared scan (faces, mouths, cuts, voice): reused when the caller already made it, made here otherwise.
  const usable = options.scan?.withFaces && (!options.wideShotFaces || options.scan.wideShotFaces) ? options.scan : null;
  const scan = usable ?? await scanClip(sourcePath, start, end, { wideShotFaces: options.wideShotFaces, onProgress: options.onProgress });
  if (!scan) return null;
  const width = scan.sourceWidth;
  const height = scan.sourceHeight;
  const hookCropWidth = options.hookStability && options.hookPanelWidth && options.hookPanelHeight
    ? hookCameraCropWidth(width, height, options.hookPanelWidth, options.hookPanelHeight)
    : null;
  const cropWidth = hookCropWidth ?? verticalCropWidth(width, height);
  if (!cropWidth) return null;
  const duration = end - start;
  const times = scan.times;
  const manualSelection = Boolean(options.manualTargets?.length || options.manualTarget);
  const sceneModeSpeakerFollow = options.busyScene === true && options.exteriorMode !== true && !manualSelection;
  // «Escena movida» steadier speaker choice: the protagonist plan, the false-face filters and a minimum time on each
  // person, as in the plain mode (lib/video/framing/busy-scene). Opt out with CLIPS_SCENE_STEADY=false.
  const sceneSteady = sceneModeSpeakerFollow && process.env.CLIPS_SCENE_STEADY !== "false";
  const exteriorMode = options.exteriorMode === true;
  const busy = exteriorMode || options.busyScene === true && !manualSelection;
  const speakerFollowVariant = exteriorMode ? "exterior" : options.busyScene === true ? "scene" : "normal";
  // The auxiliary cut check is limited to plain automatic speaker follow; scene, music,
  // exterior, streamer, Hook and manually marked paths keep the shared scan's boundaries.
  const sharedSpeakerFollowPolicy = usesSharedSpeakerFollowPolicy(
    speakerFollowVariant,
    options.adaptiveSpeakerTurns === true,
    manualSelection,
  );
  const musicMode = options.musicMode === true && !manualSelection;
  const normalSpeakerFollow = sharedSpeakerFollowPolicy && !busy && !exteriorMode && !options.streamerMode
    && !musicMode && !options.hookStability && options.splitMode !== "always";
  // Simple «Seguir hablante» only: no blurred-band wide shot, 6 s layouts, edge guard everywhere, last framing held.
  const simpleFollowAvoidsWide = normalSpeakerFollow && process.env.CLIPS_FOLLOW_AVOID_WIDE !== "false";
  const simpleFollowLongSegments = normalSpeakerFollow && process.env.CLIPS_FOLLOW_LONG_SEGMENTS !== "false";
  const simpleFollowHoldsFraming = normalSpeakerFollow && process.env.CLIPS_FOLLOW_HOLD_FRAMING !== "false";
  const simpleFollowEdgeGuard = normalSpeakerFollow && process.env.CLIPS_FACE_EDGE_GUARD !== "false";
  const simpleFollowBodyFallback = normalSpeakerFollow && process.env.CLIPS_FOLLOW_BODY_FALLBACK !== "false";
  const baseCuts = scanCutMarks(scan);
  const inferredSpeakerCuts = normalSpeakerFollow ? inferSpeakerFollowCutMarks(scan.faces, times, baseCuts, scan.fps) : null;
  const cuts: CutMarks = sceneModeSpeakerFollow ? sceneCutMarks(scan) : inferredSpeakerCuts ?? baseCuts;
  // A stable close-up after a wide two-person shot is strong composition evidence for the new shot's subject.
  // Confirm only this inferred boundary so ordinary camera cuts still keep the speaker-identity safeguard.
  const inferredSpeakerCutTransitions = inferredSpeakerCuts?.flatMap((cut, index) => cut != null && baseCuts[index] == null
    ? [{ start: cut, end: cut + 0.4 }]
    : []) ?? [];
  // Song lyric diarization is not a reliable face-to-person identity. Music follows visual vocal sync instead.
  const sceneCameraMotion = sceneModeSpeakerFollow ? cameraMotionForFaceTracking(scan, cuts, true) : undefined;
  // Voice and lips together: a mouth moving in step with the voice counts for more, one moving out of step (a
  // listener laughing, someone chewing) for less (lib/video/framing/av-sync).
  const trackIds = linkFaceTracks(scan.faces, cuts, sceneCameraMotion);
  const sync = speakingSync(scan.faces.map((faces) => faces.map((face) => face.lips)), trackIds, scan.voice, scan.fps, { allowSingleFace: musicMode });
  const musicVoiceActivity = musicMode && scan.voice ? voiceRhythm(scan.voice).voiced : null;
  const singerSpeechIntervals = musicVoiceActivity?.some(Boolean) ? musicVoiceIntervals(times, musicVoiceActivity) : [];
  const backgroundSpeechIntervals = musicMode && singerSpeechIntervals.length ? singerSpeechIntervals : options.speechIntervals ?? [];
  // «Escena movida» steady: who talks comes from the active speaker model, voice and mouth together
  // (lib/video/tracking/active-speaker), when it is installed. The mouth movement alone picked the person talking in a
  // group a third of the time. Opt out with CLIPS_ACTIVE_SPEAKER=false.
  // Plain «Seguir al hablante» (also Película → Mejores escenas) and Hook use it too when two or more people share the
  // picture; with one face there is nobody to choose between.
  const sharedPicture = scan.faces.filter((faces) => faces.length >= 2).length >= Math.max(3, scan.faces.length * 0.15);
  const modelForMode = sceneSteady
    || process.env.SX_ASD_FOLLOW !== "false" && sharedPicture && !manualSelection && !exteriorMode && (normalSpeakerFollow || options.hookStability !== undefined);
  const activeSpeaker = modelForMode && !musicMode && !options.streamerMode
    ? await scoreActiveSpeakers(sourcePath, start, end, scan).catch((error: unknown) => {
      console.warn("Active speaker model failed; using mouth movement", error instanceof Error ? error.message : String(error));
      return null;
    })
    : null;
  // While nobody speaks (Silero VAD, lib/video/tracking/voice-activity) a moving mouth is a laugh, a smile or chewing.
  const speech = activeSpeaker
    ? await speechAtSamples(sourcePath, start, Math.min(end - start, MAX_ANALYSIS_SECONDS), scan.fps, scan.faces.length).catch(() => null)
    : null;
  const trackOf = new Map<FaceObservation, number>();
  const measuredObservations: FaceObservation[][] = scan.faces.map((faces, index) => faces.map((face, faceIndex) => {
    const modelScore = activeSpeaker?.[index]?.[faceIndex];
    const voiceSync = activeSpeaker ? 1 : sync.factors[index]?.[faceIndex] ?? 1;
    const silent = speech !== null && (speech[index] ?? 1) < 0.3;
    const activity = activeSpeaker ? (modelScore == null ? 0 : activityFromScore(modelScore) * (silent ? 0.3 : 1)) : face.activity * voiceSync;
    const observation = { ...face, activity, voiceSync };
    trackOf.set(observation, trackIds[index]?.[faceIndex] ?? -1);
    return observation;
  }));
  // A small face in the background that moves its mouth now and then (a hand on the face, a laugh) is not the speaker
  // (lib/video/framing/background-faces). Faces marked by hand are never muted.
  const markedByHand = manualSelection;
  // A moving hand next to the face is sometimes detected as a small second face and pulls the camera towards it
  // (lib/video/framing/ghost-faces). Only the plain «Seguir al hablante»: not with faces marked by hand, music, the
  // streamer layout, hooks, exterior or busy scenes, which keep what they had.
  const ghostFree = process.env.CLIPS_GHOST_FACES !== "false" && !markedByHand && !musicMode && !options.streamerMode && !options.hookStability && options.exteriorMode !== true && (options.busyScene !== true || sceneSteady)
    ? withoutGhostFaces(measuredObservations, times, cuts)
    : null;
  if (ghostFree?.ignored) console.info("Ghost faces ignored (moving hand taken for a face)", { count: ghostFree.ignored, samples: times.length });
  // A doll, poster or picture taken for a small face never moves and never speaks, yet the camera followed it as the
  // speaker (lib/video/framing/static-faces). Plain «Seguir al hablante» only. Opt out with CLIPS_STATIC_FACES=false.
  const staticFree = (normalSpeakerFollow || sceneSteady) && !markedByHand && process.env.CLIPS_STATIC_FACES !== "false"
    ? withoutStaticFaces(ghostFree?.frames ?? measuredObservations, times)
    : null;
  if (staticFree?.ignored) console.info("Static face-like objects ignored (not a person)", { count: staticFree.ignored, samples: times.length });
  const checkedObservations = staticFree?.frames ?? ghostFree?.frames ?? measuredObservations;
  const rawObservations = markedByHand ? measuredObservations : withoutBackgroundActivity(checkedObservations, trackOf, times, backgroundSpeechIntervals).frames;
  const involved = involvedFaces(rawObservations, trackOf);
  const observations = retainStableFaceObservations(rawObservations, 0.67, Math.max(2, Math.round(SAMPLES_PER_SECOND * 0.4)), cuts);
  const facesFound = observations.filter((faces) => faces.length > 0).length;
  const requestedTargets = options.manualTargets?.length ? options.manualTargets : options.manualTarget ? [options.manualTarget] : [];
  const manualTargets = requestedTargets.slice(0, 2).map((target) => ({ ...target, cx: toDetectorX(target.cx, width, height), cy: toDetectorY(target.cy, width, height) }));
  // With a face in under half of the frames the speaker path is mostly a guess (empty rooms, objects, tiny
  // people). Plain «Seguir al hablante» then holds one steady framing instead of wandering. Never with
  // faces marked by hand, nor in the modes that keep their own camera (busy, music, hooks, exterior...).
  const lowFaceCoverage = process.env.CLIPS_STABLE_FALLBACK !== "false" && normalSpeakerFollow && manualTargets.length === 0
    && observations.length > 0 && facesFound / observations.length < STABLE_FALLBACK_MIN_FACE_COVERAGE;
  // «Escena movida» (lib/video/framing/busy-scene): the same speaker framing, steadier. Not with faces marked by hand.
  const manualTrackedTargets = manualTargets.filter((target) => {
    let anchorIndex = 0;
    for (let index = 1; index < times.length; index += 1) if (Math.abs(times[index] - target.t) < Math.abs(times[anchorIndex] - target.t)) anchorIndex = index;
    return observations[anchorIndex]?.some((face) => Math.hypot((face.x1 + face.x2) / 2 - target.cx, (face.y1 + face.y2) / 2 - target.cy) <= 0.12) ?? false;
  }).length;
  // Song lyric diarization is not a reliable face-to-person identity. Music follows visual vocal sync instead.
  const speakerLabels = musicMode ? [] : options.speakers ?? [];
  const primarySpeaker = choosePrimarySpeaker(speakerLabels);
  const diarizedSpeakerCount = new Set(speakerLabels.map((speaker) => speaker.speaker).filter(Boolean)).size;
  const hasDiarizedConversation = diarizedSpeakerCount >= 2;
  const timedSpeech = (options.speechIntervals ?? []).filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start).sort((a, b) => a.start - b.start);
  let speechCursor = 0;
  const timedSpeechMask = times.map((at) => {
    while (speechCursor < timedSpeech.length && timedSpeech[speechCursor].end + 0.14 < at) speechCursor += 1;
    const interval = timedSpeech[speechCursor];
    return Boolean(interval && at >= interval.start - 0.14 && at <= interval.end + 0.14);
  });
  const voiceActivity = !timedSpeech.length && scan.voice ? voiceRhythm(scan.voice).voiced : null;
  const trackingSpeechIntervals = musicMode && singerSpeechIntervals.length ? singerSpeechIntervals : options.speechIntervals;
  const soloSpeakerEvidence = normalSpeakerFollow ? observations.map((faces, index) => {
    const face = faces.length === 1 ? faces[0] : null;
    const track = face ? trackOf.get(face) : undefined;
    const inSpeech = timedSpeech.length ? timedSpeechMask[index] : Boolean(voiceActivity?.[index]);
    const active = Boolean(face && inSpeech && face.score >= 0.8 && face.activity >= 4.2);
    return { t: times[index], track: face && track !== undefined && track >= 0 ? track : null, active };
  }) : [];
  const soloSpeakerWindows = normalSpeakerFollow
    ? sustainedSoloSpeakerWindows(soloSpeakerEvidence, cuts, 1.2, Math.max(6, Math.ceil(SAMPLES_PER_SECOND * 0.65)))
    : [];
  const soloSpeakerFaces: Array<FaceObservation | null> = Array.from({ length: observations.length }, () => null);
  for (const window of soloSpeakerWindows) {
    for (let index = window.startIndex; index <= window.endIndex; index += 1) {
      const face = observations[index]?.[0];
      if (face && trackOf.get(face) === window.track) soloSpeakerFaces[index] = face;
    }
  }
  const soloSpeakerTransitions = soloSpeakerWindows.map(({ start, end }) => ({ start, end }));
  const musicSingerTracks = musicVoiceActivity
    ? confirmedSingerTracks(measuredObservations.map((faces, index) => faces.map((face, faceIndex) => ({
      ...face,
      lips: scan.faces[index]?.[faceIndex]?.lips ?? null,
    }))), trackIds, musicVoiceActivity, scan.fps)
    : new Set<number>();
  // A singer confirmation must reach the camera chooser. Raw mouth movement by itself is not enough in
  // music videos: dancers, actors and audience members often move their mouths while the song continues.
  const speakerObservations = musicMode
    ? observations.map((faces) => faces.map((face) => ({ ...face, musicSinger: musicSingerTracks.has(trackOf.get(face) ?? -1) })))
    : observations;
  const activeVisualTracks = new Map<number, number>();
  const activeVisualTracksByShot = new Map<number, Map<number, number>>();
  const visualShotAt: number[] = [];
  let visualShot = 0;
  if (sharedSpeakerFollowPolicy && (timedSpeech.length || voiceActivity?.some(Boolean))) {
    rawObservations.forEach((faces, index) => {
      if (index > 0 && cuts[index] != null) visualShot += 1;
      visualShotAt[index] = visualShot;
      const inSpeech = timedSpeech.length ? timedSpeechMask[index] : Boolean(voiceActivity?.[index]);
      if (!inSpeech) return;
      for (const face of faces) {
        const track = trackOf.get(face);
        // Reuse the existing involvement/background filtering and require several active samples,
        // so a passer-by or a listener's brief reaction cannot qualify as another speaker.
        if (!involved(face) || face.score < 0.67 || face.activity < 4.2 || track === undefined || track < 0) continue;
        activeVisualTracks.set(track, (activeVisualTracks.get(track) ?? 0) + 1);
        const shotTracks = activeVisualTracksByShot.get(visualShot) ?? new Map<number, number>();
        shotTracks.set(track, (shotTracks.get(track) ?? 0) + 1);
        activeVisualTracksByShot.set(visualShot, shotTracks);
      }
    });
  }
  const minimumSpeakerSamples = Math.max(6, Math.ceil(SAMPLES_PER_SECOND * 0.65));
  const sustainedVisualParticipants = [...activeVisualTracks.values()].filter((samples) => samples >= minimumSpeakerSamples).length;
  const sustainedVisualTracks = new Set([...activeVisualTracks]
    .filter(([, samples]) => samples >= minimumSpeakerSamples)
    .map(([track]) => track));
  const splitSpeakerTracksByShot = new Map([...activeVisualTracksByShot].map(([shot, tracks]) => [
    shot,
    new Set([...tracks]
      .filter(([, samples]) => samples >= minimumSpeakerSamples)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([track]) => track)),
  ]));
  const splitSpeakerTracksAtSample = visualShotAt.map((shot) => splitSpeakerTracksByShot.get(shot) ?? new Set<number>());
  const hasConfirmedSplitPair = [...splitSpeakerTracksByShot.values()].some((tracks) => tracks.size >= 2);
  const adaptiveMultiParticipant = musicMode
    ? musicSingerTracks.size > 0 || sync.confident
    : sharedSpeakerFollowPolicy && (hasDiarizedConversation || sustainedVisualParticipants >= 2);
  const hasExplicitPair = (options.manualTargets?.length ?? (options.manualTarget ? 1 : 0)) > 1;
  // When the voice clearly matches one face at a time, turns can be followed as with speaker labels, a little calmer.
  // The model's scores are a confident turn signal: the layout may open up and turns follow sooner. Measured
  // against a hand-made reference, the person talking was on screen 80 % (was 76 %) of a four-person table and 63 %
  // (was 39 %) of a car show cut between cameras.
  const modelTurns = activeSpeaker != null;
  const visualTurns = sync.confident || modelTurns;
  const canFollowAutomaticTurns = hasDiarizedConversation || hasExplicitPair || visualTurns || adaptiveMultiParticipant;
  // Without speaker labels, visual mouth motion is useful as a fallback for a long handoff but
  // too noisy for short automatic replies. Keeping the main speaker locked through those bursts
  // avoids the unnecessary camera moves seen in wide streamer interviews.
  const automaticTurnSeconds = Math.max(musicMode ? 1.0 : hasDiarizedConversation || hasExplicitPair ? 1.0 : visualTurns ? 1.8 : adaptiveMultiParticipant ? 1.5 : 3.4, exteriorMode ? EXTERIOR_SPEAKER_POLICY.minimumActiveTurn : 0);
  const automaticLeadSeconds = Math.max(musicMode ? 1.5 : hasDiarizedConversation || hasExplicitPair ? 1.8 : visualTurns ? 2.4 : adaptiveMultiParticipant ? 2.2 : 3.4, exteriorMode ? EXTERIOR_SPEAKER_POLICY.minimumLeadTurn : 0);
  const splitEnabled = !musicMode && (
    hasExplicitPair
    || options.splitMode === "always"
    || options.splitMode !== "never" && process.env.CLIPS_AUTO_SPLIT !== "false"
  );
  // Automatic conversation splits require two sustained participants in the same camera shot.
  // Manual pairs, explicit "always" mode, hooks, music and streamer layouts keep their existing behavior.
  const conservativeAutoSplit = sharedSpeakerFollowPolicy && !musicMode && !options.streamerMode
    && !options.hookStability && options.splitMode !== "always";
  // The exception: two people in the corners of a wide shot, too far apart for even the wide shot, with one of them clearly
  // talking. There the listener has no mouth movement to measure (his face is tiny) and the split is the only way to show
  // both faces. Two people close together are not this case: they keep the strict rule, and so do their geometry limits.
  const autoWideLimit = options.maxAutoFrameCoverage == null ? width : Math.floor(width * Math.min(0.7, Math.max(0.1, options.maxAutoFrameCoverage)) / 2) * 2;
  const wideCropWidth = Math.min(width - (width % 2), Math.round((cropWidth * 1.75) / 2) * 2, autoWideLimit);
  const relaxWideSplit = process.env.CLIPS_WIDE_SPLIT !== "false" && !busy && !musicMode && !options.hookStability;
  // Only the biggest face and the people who take part count: a bystander or a listener who never talks in this shot
  // does not turn a one-person shot into a wide or a split screen.
  const mainFacesAt = (faces: FaceObservation[]) => {
    const sorted = [...faces].sort((a, b) => (b.y2 - b.y1) - (a.y2 - a.y1));
    return sorted.filter((face, position) => (face.y2 - face.y1) >= (sorted[0].y2 - sorted[0].y1) * 0.45 && (position === 0 || involved(face))).slice(0, 3);
  };
  const spanFacesOf = (main: FaceObservation[]) => main.map((face) => {
    const track = trackOf.get(face);
    return { left: toSourceX(face.x1, width, height), right: toSourceX(face.x2, width, height), sustained: track !== undefined && sustainedVisualTracks.has(track) };
  });
  // A whole camera shot counts as «corners» when, in most of the moments that show two or more people, they are that far
  // apart with a clear talker at one end (and in at least as many moments as it takes to confirm a speaker). The decision is
  // per shot, not per moment: mixing the two kinds of face lists inside one shot breaks its split into pieces.
  const cornerShots = new Set<number>();
  if (conservativeAutoSplit && relaxWideSplit) {
    const perShot = new Map<number, { multi: number; corners: number }>();
    observations.forEach((faces, index) => {
      const shot = visualShotAt[index];
      if (shot === undefined || faces.length < 2) return;
      const entry = perShot.get(shot) ?? { multi: 0, corners: 0 };
      entry.multi += 1;
      if (cornerSplitEvidence(spanFacesOf(mainFacesAt(faces)), cropWidth / width, wideCropWidth / width)) entry.corners += 1;
      perShot.set(shot, entry);
    });
    for (const [shot, { multi, corners }] of perShot) if (corners >= minimumSpeakerSamples && corners / multi >= 0.5) cornerShots.add(shot);
  }
  const splitHasEnoughEvidence = !conservativeAutoSplit || hasConfirmedSplitPair;
  const splitFaces = conservativeAutoSplit
    ? facesOnConfirmedSpeakerTracks(observations, trackOf, splitSpeakerTracksAtSample)
    : observations;
  const splitScreenRules = sharedSpeakerFollowPolicy
    ? conservativeAutoSplit ? SHARED_SPEAKER_FOLLOW_POLICY.splitScreen : { maxOverlapFraction: 0.3, keepFaceOutOfOtherPanel: true }
    : undefined;
  const strictSplitGeometry = !splitEnabled || !splitHasEnoughEvidence ? null : planSplitScreen(
    splitFaces, times, cuts, width, height, cropWidth, duration, SAMPLES_PER_SECOND,
    manualTargets.length > 1 ? manualTargets : [],
    splitScreenRules,
  );
  // Only when the strict rule leaves no split at all: the corner shots get their own plan, with every face of the shot
  // (the listener's face is not a confirmed talker, and it is what the split has to show). It is a plan of its own because
  // one plan holds a single arrangement of windows: mixing both kinds of shots in it can drop the strict ones.
  const cornerSplitGeometry = strictSplitGeometry || !splitEnabled || !cornerShots.size ? null : planSplitScreen(
    observations.map((faces, index) => (cornerShots.has(visualShotAt[index]) ? faces : [])), times, cuts, width, height, cropWidth, duration, SAMPLES_PER_SECOND,
    [],
    splitScreenRules,
  );
  const splitGeometry = strictSplitGeometry ?? cornerSplitGeometry;
  const visualOtherTurns: SplitShot[] = [];
  const speakerFollowTurns: SplitShot[] = [];
  const sceneFastHandoffs: SplitShot[] = [];
  const chosenSpeakerPath = chooseSpeakerPath(speakerObservations, times, cuts, {
    speakers: speakerLabels, speechIntervals: trackingSpeechIntervals, primarySpeaker, manualTargets,
    // The tracker is shared, while adaptive multi-participant handoffs are enabled only by the
    // dedicated Follow mode. Streamer and exterior callers retain their existing handoff policy.
    visualOtherTurns, speakerFollowTurns, sceneFastHandoffs,
    activeSpeakerFollows: canFollowAutomaticTurns,
    adaptiveSpeakerTurns: sharedSpeakerFollowPolicy || musicMode,
    adaptiveMultiParticipant,
    // «Escena movida» steady: like the plain mode, keep the last person framed instead of falling back to the middle.
    protectDistantSpeaker: sharedSpeakerFollowPolicy || musicMode || sceneSteady,
    musicMode,
    cameraMotion: sceneCameraMotion,
    reidentifyAcrossCuts: sceneModeSpeakerFollow || musicMode || options.hookStability !== undefined
      || (sharedSpeakerFollowPolicy && !sceneModeSpeakerFollow && options.splitMode !== "always"
        && hasDiarizedConversation && !options.streamerMode && !options.hookStability),
    sceneFastSpeakerHandoffs: sceneModeSpeakerFollow,
    minimumActiveTurn: automaticTurnSeconds,
    minimumLeadTurn: automaticLeadSeconds,
    leadWindowSeconds: exteriorMode ? EXTERIOR_SPEAKER_POLICY.leadWindowSeconds : 8,
    minimumLeadShare: exteriorMode ? EXTERIOR_SPEAKER_POLICY.minimumLeadShare : 0.55,
    holdOcclusionSeconds: exteriorMode
      ? EXTERIOR_SPEAKER_POLICY.holdOcclusionSeconds
      : options.hookStability ? hookCameraProfile(options.hookStability).holdOcclusionSeconds
      : musicMode ? 1.2 : sharedSpeakerFollowPolicy ? SHARED_SPEAKER_FOLLOW_POLICY.holdOcclusionSeconds : undefined,
    // A short reply can be recognized correctly and still be too brief to justify a full-frame pan.
    // Keep this stricter camera threshold exclusive to Seguir al hablante / Normal; split eligibility
    // and all other framing variants continue using their existing thresholds.
    ...(normalSpeakerFollow ? { minimumCameraHandoffSeconds: NORMAL_SPEAKER_HANDOFF_SECONDS } : {}),
  });
  // The one who talks most is framed; the others only while they say something worth showing, and a moment without
  // the main speaker does not send the camera to someone who is not talking (lib/video/framing/protagonist).
  // Plain «Seguir al hablante» only. Opt out with CLIPS_FOLLOW_PROTAGONIST=false.
  const protagonist = normalSpeakerFollow && manualTargets.length === 0 && process.env.CLIPS_FOLLOW_PROTAGONIST !== "false"
    ? planProtagonistTargets(
      observations.map((faces) => faces.map((face) => ({ x1: face.x1, x2: face.x2, score: face.score, activity: face.activity, track: trackOf.get(face) ?? -1 }))),
      times, cuts, timedSpeech.length ? timedSpeechMask : voiceActivity ?? null,
    )
    : null;
  const plannedSpeakerPath = protagonist
    ? chosenSpeakerPath.map((sample, index) => {
      const target = protagonist.targets[index];
      return target ? { ...sample, cx: (target.x1 + target.x2) / 2, left: target.x1, right: target.x2 } : sample;
    })
    : chosenSpeakerPath;
  // The tracker puts the middle of the picture (0.5, no face) where it has nobody yet. In «Escena movida» steady, while
  // people are on screen, that is a gap instead: the shot takes the framing of a person it shows, so the camera does not
  // visit the empty middle between two people and come back. With nobody on screen (a pan over a car, a wall) the middle
  // stays: anchoring there on a face seen seconds later pinned the crop to an edge for the whole pan.
  const speakerPath = sceneSteady
    ? plannedSpeakerPath.map((sample, index) => (sample.cx === 0.5 && sample.left == null && sample.right == null && (observations[index]?.length ?? 0) > 0 ? { ...sample, cx: null } : sample))
    : plannedSpeakerPath;
  const protagonistTransitions = [...(protagonist?.transitions ?? []), ...(protagonist?.entries ?? [])];
  // Without speaker labels, retain the current group composition during ambiguous passages. Confirmed sustained
  // speaker turns below temporarily use the normal vertical face crop (lib/video/framing/layout-plan).
  // Only "follow the speaker": the streamer mode has its own layout (webcam on top, game below).
  const speakerLayout = shouldEnableAutomaticSpeakerLayout({
    musicMode,
    streamerMode: options.streamerMode === true,
    hasExplicitPair,
    manualTargets: manualTargets.length,
    hasDiarizedConversation,
    speakingSyncConfident: sync.confident || modelTurns,
  });
  // «Escena movida» steady, a group of three or more who do not fit in the 9:16 shot while voice and lips cannot tell who
  // talks (two voices, out-of-step lips): the wider shot or the whole picture instead of a guess. A guess left the person
  // talking out of the frame most of the time (a table of four, the one talking in profile: 18 % of the time on screen,
  // 88 % with this). Only those group stretches; one or two people keep the vertical shot. CLIPS_SCENE_GROUP_VIEW=false.
  const sceneGroupLayout = !speakerLayout && sceneSteady && process.env.CLIPS_SCENE_GROUP_VIEW !== "false"
    && !musicMode && !options.streamerMode && !hasExplicitPair && manualTargets.length === 0;
  const automaticLayout = speakerLayout || sceneGroupLayout;
  // Two people in the corners of a wide shot show in a split screen when one of them clearly talks
  // (lib/video/framing/wide-split-evidence). Only the plain «Seguir al hablante»: not music, hooks or busy scenes.
  // Seguir hablante normal with the protagonist plan is stricter: a split screen only where both people talk a lot in the
  // shot (`splitWorthy`); a second person who says little is shown in his turn instead. Opt out: CLIPS_SPLIT_BOTH_TALK=false.
  const protagonistSplitRule = protagonist !== null && options.splitMode !== "always" && process.env.CLIPS_SPLIT_BOTH_TALK !== "false";
  const layoutSamples: LayoutSample[] = observations.map((faces, index) => {
    const main = mainFacesAt(faces);
    const t = times[index];
    return {
      t,
      faces: main.length,
      ...(main.length ? { faceWidth: Math.max(...main.map((face) => toSourceX(face.x2, width, height) - toSourceX(face.x1, width, height))) } : {}),
      span: main.length >= 2 ? { left: Math.min(...main.map((face) => toSourceX(face.x1, width, height))), right: Math.max(...main.map((face) => toSourceX(face.x2, width, height))) } : null,
      splitAvailable: splitGeometry?.shots.some((shot) => t >= shot.start && t < shot.end) ?? false,
      splitSpeakerEvidence: protagonistSplitRule
        ? protagonist.splitWorthy[index] === true && main.length >= 2
        : splitSpeakerEvidence(spanFacesOf(main), cropWidth / width, wideCropWidth / width, relaxWideSplit),
    };
  });
  const cameraFollowTurns = speakerFollowTurns.filter((turn) => isSustainedCameraSpeakerTurn(turn, NORMAL_SPEAKER_HANDOFF_SECONDS));
  const followedSpeakerAt = (t: number) => adaptiveMultiParticipant && cameraFollowTurns.some((turn) => t >= turn.start && t < turn.end);
  const plannedLayout = automaticLayout && facesFound > 0
    ? planLayout(layoutSamples, { cropFraction: cropWidth / width, wideFraction: wideCropWidth / width, cuts, speech: options.speechIntervals ?? [], duration, mode: splitEnabled ? options.splitMode ?? "auto" : "never", requireSplitEvidence: protagonistSplitRule || (sharedSpeakerFollowPolicy && sustainedVisualTracks.size > 0), avoidWide: simpleFollowAvoidsWide, groupViewsOnly: sceneGroupLayout, ...(busy ? SCENE_LAYOUT : normalSpeakerFollow ? (simpleFollowLongSegments ? FOLLOW_LONG_LAYOUT_STABILITY : FOLLOW_LAYOUT_STABILITY) : {}) })
    : null;
  // Keep the existing group/wide/split choice when speaker evidence is unclear. During a confirmed
  // multi-person turn, switch only that interval to the normal vertical speaker crop.
  const adjustedLayout = plannedLayout && adaptiveMultiParticipant && speakerFollowTurns.length
    ? plannedLayout.flatMap((segment) => {
      const boundaries = [...new Set([
        segment.start,
        segment.end,
        ...cameraFollowTurns.flatMap((turn) => [turn.start, turn.end]).filter((time) => time > segment.start && time < segment.end),
      ])].sort((a, b) => a - b);
      return boundaries.slice(1).map((end, index) => {
        const start = boundaries[index];
        return { ...segment, start, end, ...(followedSpeakerAt((start + end) / 2) ? { state: "camera" as const } : {}) };
      });
    })
    : plannedLayout;
  const verifiedLayout = adjustedLayout && normalSpeakerFollow
    ? clipSplitLayoutToAvailableSpans(adjustedLayout, splitGeometry?.shots ?? [])
    : adjustedLayout;
  // «Escena movida» steady: views change on the video's own cuts and never for a second or two (busy-scene).
  const layout = verifiedLayout && normalSpeakerFollow ? foldBriefSplitSegments(verifiedLayout)
    : verifiedLayout && sceneSteady ? steadyLayout(verifiedLayout, cuts.filter((cut): cut is number => cut != null))
    : verifiedLayout;
  const layoutAt = (t: number) => layout?.find((segment) => t >= segment.start && t < segment.end) ?? layout?.at(-1) ?? null;
  const smoothed = layout ? smoothLayoutSamples(layoutSamples, cuts) : [];
  const fits = (sample: LayoutSample | undefined) => Boolean(sample?.span && sample.span.right - sample.span.left + (cropWidth / width) * 0.12 <= cropWidth / width);
  // In the single shot, two people who fit are framed together. "Focus monologues" (off unless asked) keeps the
  // camera on the speaker the picture suggests during long single-shot stretches instead.
  const path = !layout ? speakerPath : speakerPath.map((sample, index) => {
    const segment = layoutAt(sample.t);
    const longCamera = segment?.state === "camera" && segment.end - segment.start >= 15;
    if (followedSpeakerAt(sample.t)) return sample;
    if (segment?.state !== "camera" || !fits(smoothed[index]) || (options.focusMonologues && longCamera)) return sample;
    const span = smoothed[index].span!;
    return { ...sample, cx: toDetectorX((span.left + span.right) / 2, width, height), left: toDetectorX(span.left, width, height), right: toDetectorX(span.right, width, height) };
  });
  // When one clear face remains on screen and is active through sustained speech, use that visible
  // person as the local anchor. A brief second face in a wide shot cannot steal the crop.
  const identitySpeakerTransitions: Array<{ start: number; end: number }> = [];
  let establishedSpeakerCenter: number | null = null;
  const speakerEvidencePath = normalSpeakerFollow ? path.map((sample, index) => {
    // The protagonist plan is authoritative where it has a target: the identity-continuity safeguard below would pull
    // the camera back to the previous speaker during a secondary speaker's turn.
    const protagonistTarget = protagonist?.targets[index];
    if (protagonistTarget) {
      establishedSpeakerCenter = toSourceX((protagonistTarget.x1 + protagonistTarget.x2) / 2, width, height);
      return sample;
    }
    const soloFace = soloSpeakerFaces[index];
    if (soloFace) establishedSpeakerCenter = toSourceX((soloFace.x1 + soloFace.x2) / 2, width, height);
    // A voice-confirmed handoff is authoritative; reset visual continuity to the face already
    // selected by the speaker tracker so this safeguard cannot block a real change of speaker.
    if (!soloFace && followedSpeakerAt(sample.t)) {
      const selectedFace = observations[index]?.reduce<FaceObservation | null>((best, face) =>
        !best || Math.abs((face.x1 + face.x2) / 2 - (sample.cx ?? 0.5)) < Math.abs((best.x1 + best.x2) / 2 - (sample.cx ?? 0.5)) ? face : best, null);
      if (selectedFace) establishedSpeakerCenter = toSourceX((selectedFace.x1 + selectedFace.x2) / 2, width, height);
      return sample;
    }
    let identityFace: FaceObservation | null = null;
    if (!soloFace && establishedSpeakerCenter !== null) {
      const match = selectContinuousSpeakerCandidate((observations[index] ?? []).map((face) => ({
        value: face,
        center: toSourceX((face.x1 + face.x2) / 2, width, height),
        confidence: face.score,
      })), establishedSpeakerCenter);
      if (match) {
        identityFace = match.value;
        establishedSpeakerCenter = match.center;
        identitySpeakerTransitions.push({ start: sample.t, end: sample.t });
      }
    }
    const face = soloFace ?? identityFace;
    if (!face) return sample;
    const left = toSourceX(face.x1, width, height);
    const right = toSourceX(face.x2, width, height);
    return { ...sample, cx: toDetectorX((left + right) / 2, width, height), left: face.x1, right: face.x2 };
  }) : path;
  // Stretches of 2 s or more with no face: follow the strongest sustained movement (the speaker's body) instead of
  // holding a position that may sit on the gap between two people. Opt out with CLIPS_FOLLOW_BODY_FALLBACK=false.
  const evidenceSamples = speakerEvidencePath.map((sample) => ({ t: sample.t, cx: sample.cx === null ? null : toSourceX(sample.cx, width, height) }));
  const bodyFallback = simpleFollowBodyFallback && !lowFaceCoverage && manualTargets.length === 0
    ? bodyFallbackPath(evidenceSamples, scan.motion, cuts)
    : null;
  if (bodyFallback?.filled) console.info("Follow: no face for a while, following the movement of the body", { samples: bodyFallback.filled });
  const gapFilled = fillGaps(bodyFallback?.samples ?? evidenceSamples, cuts, { carryAcrossShots: simpleFollowHoldsFraming || sceneSteady });
  if (!gapFilled) return null;
  // Action or archive shots where faces only flash by: the camera holds one place for the whole shot instead of running
  // after each passing face (lib/video/framing/sparse-shots). Seguir hablante normal only; CLIPS_SPARSE_SHOTS=false.
  const steadied = normalSpeakerFollow && !lowFaceCoverage && manualTargets.length === 0 && process.env.CLIPS_SPARSE_SHOTS !== "false"
    ? steadySparseShots(gapFilled, observations.map((faces) => {
      const biggest = faces.filter((face) => face.score >= 0.6).sort((a, b) => (b.x2 - b.x1) - (a.x2 - a.x1))[0];
      return biggest ? (toSourceX(biggest.x1, width, height) + toSourceX(biggest.x2, width, height)) / 2 : null;
    }), cuts)
    : null;
  const filled = steadied?.path ?? gapFilled;
  const sparseShot = steadied?.sparse ?? [];
  if (sparseShot.some(Boolean)) console.info("Follow: faces only flash by in some shots, holding the camera there", { samples: sparseShot.filter(Boolean).length });
  // Keep the active speaker centred. The former left/right look-room and motion-lead offsets could
  // pull the crop away from the speaker, especially when the main face drifted between camera angles.
  const cropFraction = cropWidth / width;
  // Both automatic speaker-follow variants protect the same face margin; manual and exterior
  // framing keep their own established margins.
  const faceMargin = sharedSpeakerFollowPolicy ? SHARED_SPEAKER_FOLLOW_POLICY.faceMarginFraction : 0.2;
  const cropPath = filled.map((point, index) => {
    const detectorLeft = speakerEvidencePath[index].left;
    const detectorRight = speakerEvidencePath[index].right;
    if (detectorLeft == null || detectorRight == null || sparseShot[index]) return { ...point };
    const faceLeft = toSourceX(detectorLeft, width, height);
    const faceRight = toSourceX(detectorRight, width, height);
    return { ...point, cx: fitCropCenterToFace(point.cx, faceLeft, faceRight, cropFraction, faceMargin) };
  });
  const hookCamera = options.hookStability ? hookCameraProfile(options.hookStability) : null;
  const smoothedCropPath = medianSmooth(cropPath, cuts, hookCamera?.medianRadius ?? 2).map((point, index) => {
    const detectorLeft = speakerEvidencePath[index].left;
    const detectorRight = speakerEvidencePath[index].right;
    if (detectorLeft == null || detectorRight == null || sparseShot[index]) return point;
    const faceLeft = toSourceX(detectorLeft, width, height);
    const faceRight = toSourceX(detectorRight, width, height);
    return { ...point, cx: fitCropCenterToFace(point.cx, faceLeft, faceRight, cropFraction, faceMargin) };
  });
  // Streamer and conversation framing share the same camera response. This prevents the Kick mode
  // from holding the wrong face longer or reacting differently to the same speaker handoff.
  // Smooth camera (on request): holds while the face moves within 10 % of the frame and follows real moves with a spring.
  const camera = hookCamera
    ? { deadZoneFraction: Math.max(0.1, hookCamera.deadZoneFraction), panSeconds: hookCamera.panSeconds }
    : options.smoothCamera ? { deadZoneFraction: 0.1, panSeconds: 0.58 } : { deadZoneFraction: 0.05, panSeconds: 0.58 };
  // Several people in the picture (an interview, a panel, a broadcast with commentators), whether or not they all talk:
  // the camera stays on the speaker and only follows a real move or a change of speaker, not every small movement
  // (lib/video/framing/calm-camera). A scene with one person keeps the camera it had (it is already calm).
  const sceneShare = observations.length ? observations.filter((faces) => {
    const heights = faces.map((face) => face.y2 - face.y1).sort((a, b) => b - a);
    return heights.length >= 2 && heights[1] >= heights[0] * 0.45;
  }).length / observations.length : 0;
  const groupStyle = CAMERA_STYLES.group;
  const sceneStyle = options.sceneStabilityPass ? SCENE_STABILITY_STYLE : SCENE_STYLE;
  const calmCamera = normalSpeakerFollow || (sceneShare >= 0.35 && !options.smoothCamera && manualTargets.length === 0);
  const groupCameraPath = calmCamera
    ? calmPath(smoothedCropPath, cuts, groupStyle)
    : smoothedCropPath;
  const maxUnconfirmedDrift = Math.max(0.09, Math.min(0.13, cropFraction * 0.4));
  // A held crop must still show somebody: after a cut the old anchor can sit on an empty middle between two distant
  // people for many seconds. Looks 0.6 s around the sample, inside the same shot. Opt out with CLIPS_FOLLOW_ANCHOR_FACE=false.
  const anchorShowsFace = normalSpeakerFollow && process.env.CLIPS_FOLLOW_ANCHOR_FACE !== "false"
    ? (index: number, anchor: number) => {
      const left = anchor - cropFraction / 2;
      const right = anchor + cropFraction / 2;
      // A face counts when (almost) all of it is inside; one wider than the crop can only have its centre inside.
      const showsFace = (at: number) => (observations[at] ?? []).some((face) => {
        const faceLeft = toSourceX(face.x1, width, height);
        const faceRight = toSourceX(face.x2, width, height);
        const faceWidth = faceRight - faceLeft;
        if (faceWidth > cropFraction * 0.85) return (faceLeft + faceRight) / 2 > left && (faceLeft + faceRight) / 2 < right;
        return Math.min(faceRight, right) - Math.max(faceLeft, left) >= faceWidth * 0.9;
      });
      if (showsFace(index)) return true;
      for (let at = index - 1; at >= 0 && times[index] - times[at] <= 0.6 && cuts[at + 1] == null; at -= 1) if (showsFace(at)) return true;
      for (let at = index + 1; at < times.length && times[at] - times[index] <= 0.6 && cuts[at] == null; at += 1) if (showsFace(at)) return true;
      return false;
    }
    : undefined;
  const heldWithoutConfirmedTurn = normalSpeakerFollow
    ? holdUnconfirmedSpeakerChanges(groupCameraPath, cuts, [], maxUnconfirmedDrift, anchorShowsFace)
    : groupCameraPath;
  // Only reliable voice-to-face matches can switch to another person in a multi-face shot.
  // Sustained solo-face speech above is separate evidence and remains available when lip sync is uncertain.
  const speakerHandoffTransitions = normalSpeakerFollow && sync.confident
    ? speakerFollowTurns.flatMap((turn) => {
      const index = times.findIndex((time) => time >= turn.start);
      if (index <= 0 || index >= smoothedCropPath.length) return [];
      const previous = heldWithoutConfirmedTurn[index - 1]?.cx;
      const target = smoothedCropPath[index]?.cx;
      const detectorLeft = speakerEvidencePath[index]?.left;
      const detectorRight = speakerEvidencePath[index]?.right;
      const faceLeft = detectorLeft == null ? null : toSourceX(detectorLeft, width, height);
      const faceRight = detectorRight == null ? null : toSourceX(detectorRight, width, height);
      const handoffNeeded = speakerCropNeedsHandoff(previous, target, faceLeft, faceRight, cropFraction);
      // Keep the fast spring active long enough to finish the full cross-frame move. If it falls
      // back to the group camera after only a few samples, it crawls through the empty middle.
      return handoffNeeded ? [{ start: turn.start, end: turn.start + 1.0 }] : [];
    })
    : [];
  const confirmedSpeakerTransitions = [...speakerHandoffTransitions, ...soloSpeakerTransitions, ...identitySpeakerTransitions, ...inferredSpeakerCutTransitions, ...protagonistTransitions];
  const fastSpeakerTransitions = [...speakerHandoffTransitions, ...soloSpeakerTransitions, ...protagonistTransitions];
  const normalHandoffCamera = fastSpeakerTransitions.length
    ? { fastPanSeconds: 0.18, fastTransitions: fastSpeakerTransitions }
    : {};
  const heldCameraPath = normalSpeakerFollow
    ? holdUnconfirmedSpeakerChanges(groupCameraPath, cuts, confirmedSpeakerTransitions, maxUnconfirmedDrift, anchorShowsFace)
    : groupCameraPath;
  // Where the protagonist plan names the person to frame, the hold (which waits for a confirmed change of speaker)
  // must not keep the camera where the shot began while that same person leans or moves across: the camera goes with
  // the planned person. The plan itself only changes person on real turns.
  const heldGroupCameraPath = protagonist && process.env.CLIPS_PROTAGONIST_FOLLOWS !== "false"
    ? heldCameraPath.map((point, index) => (protagonist.targets[index] ? groupCameraPath[index] : point))
    : heldCameraPath;
  // Holding the anchor (or the calm smoothing) can leave the followed head sliced by the frame edge.
  // Only for normal follow: nudge a partly visible face back inside with a minimum margin. A face that is
  // fully outside the crop stays untouched (the camera may be deliberately holding another person).
  const stableGroupCameraPath = normalSpeakerFollow && process.env.CLIPS_FACE_EDGE_GUARD !== "false"
    ? heldGroupCameraPath.map((point, index) => {
      const detectorLeft = speakerEvidencePath[index]?.left;
      const detectorRight = speakerEvidencePath[index]?.right;
      if (detectorLeft == null || detectorRight == null) return point;
      const faceLeft = toSourceX(detectorLeft, width, height);
      const faceRight = toSourceX(detectorRight, width, height);
      return { ...point, cx: guardFaceEdgeMargin(point.cx, faceLeft, faceRight, cropFraction) };
    })
    : heldGroupCameraPath;
  // Mouth activity of the face the target points at, per sample: a short shot keeps the framing of whoever talks in it.
  const framedTalk = sceneSteady
    ? smoothedCropPath.map((point, index) => (observations[index] ?? []).reduce((best, face) => {
      if (face.score < 0.67) return best;
      const centre = (toSourceX(face.x1, width, height) + toSourceX(face.x2, width, height)) / 2;
      return Math.abs(centre - point.cx) <= cropFraction * 0.35 ? Math.max(best, face.activity) : best;
    }, 0))
    : null;
  // While the source camera pans fast the crop moves with the face at once (small dead zone, quick spring) instead of
  // trailing behind and catching up afterwards. Opt out with CLIPS_SCENE_PAN_FOLLOW=false.
  const scenePanTransitions = sceneModeSpeakerFollow && process.env.CLIPS_SCENE_PAN_FOLLOW !== "false"
    ? fastPanSpans(scan.motion, times, cuts).map((span) => ({ ...span, seconds: 0.3, deadZone: cropWidth * 0.08 }))
    : [];
  const plannedKeys = busy
    // «Escena movida» steady: a framing inside a shot lasts at least MIN_FRAMING_SECONDS (lib/video/framing/busy-scene).
    ? planCrop(scenePath(framedTalk && process.env.CLIPS_SCENE_EXCURSIONS !== "false"
      ? holdExcursions(holdBriefFramings(smoothedCropPath, cuts, cropFraction, MIN_FRAMING_SECONDS, framedTalk), cuts, cropFraction, EXCURSION_SECONDS, framedTalk)
      : framedTalk ? holdBriefFramings(smoothedCropPath, cuts, cropFraction, MIN_FRAMING_SECONDS, framedTalk) : smoothedCropPath, cuts, sceneStyle), width, cropWidth, duration, cuts, {
      deadZoneFraction: sceneStyle.deadZone,
      panSeconds: sceneStyle.panSeconds,
      ...(sceneModeSpeakerFollow && (sceneFastHandoffs.length || scenePanTransitions.length) ? { fastTransitions: [...sceneFastHandoffs, ...scenePanTransitions].sort((x, y) => x.start - y.start), fastPanSeconds: sceneStyle.fastPanSeconds } : {}),
      responsive: "smooth",
    })
    : calmCamera
    // Group scenes take this calmer branch. Preserve its damping for ordinary movement, while
    // still passing confirmed distant speaker handoffs so the camera doesn't sweep across the set.
    ? planCrop(stableGroupCameraPath, width, cropWidth, duration, cuts, { deadZoneFraction: groupStyle.deadZone, panSeconds: groupStyle.panSeconds, ...normalHandoffCamera, responsive: "smooth" })
    : planCrop(normalSpeakerFollow ? stableGroupCameraPath : smoothedCropPath, width, cropWidth, duration, cuts, { ...camera, ...normalHandoffCamera, responsive: options.smoothCamera ? "smooth" : true });
  // The camera's dead zone and spring can park the crop with the followed face almost touching an edge even though the
  // target path kept a margin; a last pass on the finished keys fixes that (plain follow; CLIPS_FACE_EDGE_GUARD=false).
  const edgeGuardedKeys = simpleFollowEdgeGuard && !busy
    ? guardKeysFaceMargin(plannedKeys, speakerEvidencePath.flatMap((sample, index) => (sample.left == null || sample.right == null || sparseShot[index]
      ? []
      : [{ t: times[index], left: toSourceX(sample.left, width, height), right: toSourceX(sample.right, width, height) }])), width, cropWidth)
    : plannedKeys;
  const keys = lowFaceCoverage ? stableFallbackKeys(observations, width, height, cropWidth) : edgeGuardedKeys;
  if (lowFaceCoverage) console.info("Follow: low face coverage, steady framing instead of a guessed path", { facesFound, samples: observations.length });
  let musicSingerPathCoverage: number | undefined;
  let musicSingerCropCoverage: number | undefined;
  if (musicMode) {
    const singerSampleIndexes = path.flatMap((sample, index) => sample.musicSinger ? [index] : []);
    musicSingerPathCoverage = path.length ? singerSampleIndexes.length / path.length : 0;
    let singerFaces = 0;
    let singerFacesKept = 0;
    for (const index of singerSampleIndexes) {
      const detectorLeft = path[index].left;
      const detectorRight = path[index].right;
      if (detectorLeft == null || detectorRight == null || detectorRight <= detectorLeft) continue;
      singerFaces += 1;
      const faceLeft = toSourceX(detectorLeft, width, height) * width;
      const faceRight = toSourceX(detectorRight, width, height) * width;
      const cropLeft = cropKeyPositionAt(keys, times[index]);
      const overlap = Math.max(0, Math.min(faceRight, cropLeft + cropWidth) - Math.max(faceLeft, cropLeft));
      if (overlap / Math.max(1, faceRight - faceLeft) >= 0.9) singerFacesKept += 1;
    }
    musicSingerCropCoverage = singerFaces ? singerFacesKept / singerFaces : 0;
  }
  // Height of the followed face: the observed face nearest the path in each sample.
  const followedHeights = path.flatMap((sample, index) => {
    if (sample.cx === null) return [];
    const nearest = observations[index]?.reduce<FaceObservation | null>((best, face) => (!best || Math.abs((face.x1 + face.x2) / 2 - sample.cx!) < Math.abs((best.x1 + best.x2) / 2 - sample.cx!) ? face : best), null);
    return nearest ? [toSourceY((nearest.y1 + nearest.y2) / 2, width, height)] : [];
  });
  // Width of the followed face as a share of the source width: tells whether showing the whole picture would leave faces tiny.
  const followedWidths = path.flatMap((sample, index) => {
    if (sample.cx === null) return [];
    const nearest = observations[index]?.reduce<FaceObservation | null>((best, face) => (!best || Math.abs((face.x1 + face.x2) / 2 - sample.cx!) < Math.abs((best.x1 + best.x2) / 2 - sample.cx!) ? face : best), null);
    return nearest ? [toSourceX(nearest.x2, width, height) - toSourceX(nearest.x1, width, height)] : [];
  });
  // Two manually marked faces stay together in wide follow shots in both modes. Streamer mode changes
  // how clips are found, not how marked people are identified or framed.
  const manuallySelectedPair = manualTargets.length > 1;
  const keepManualPairVisible = manuallySelectedPair;
  const plannedSplit = lowFaceCoverage || !splitEnabled || (exteriorMode && manualTargets.length === 1)
    ? null
    : keepManualPairVisible
      ? splitGeometry
      : options.splitMode === "never"
        ? null
      : layout
        ? splitGeometry && layout.some((segment) => segment.state === "split") ? { ...splitGeometry, shots: layout.filter((segment) => segment.state === "split").map(({ start, end }) => ({ start, end })) } : null
        : planSpeakerSplitScreen(
          splitGeometry,
          options.speakers ?? [],
          primarySpeaker,
          visualOtherTurns,
          1.0,
          automaticTurnSeconds,
          hasDiarizedConversation || hasExplicitPair ? 0.7 : visualTurns ? 1.4 : 2.7,
        );
  // A manually chosen face takes precedence over the automatic two-person layout in that shot.
  const splitShots = manualTargets.length === 1 && plannedSplit
    ? plannedSplit.shots.filter((shot) => manualTargets[0].t < shot.start || manualTargets[0].t >= shot.end)
    : plannedSplit?.shots;
  const split = plannedSplit && splitShots?.length ? { ...plannedSplit, shots: splitShots } : null;
  // The wider shot keeps the detected speaker as its anchor. Centering the pair's full span instead
  // can leave the active face against the edge even though the normal follow path found it correctly.
  const wideSegments = lowFaceCoverage ? [] : layout?.filter((segment) => segment.state === "wide").map(({ start, end }) => ({ start, end })) ?? [];
  const wide = wideSegments.length ? (() => {
    const wideFraction = wideCropWidth / width;
    const centers = smoothedCropPath.map((sample, index) => {
      const cx = sample.cx ?? filled[index]?.cx ?? 0.5;
      if (!simpleFollowEdgeGuard) return { t: times[index], cx };
      const detectorLeft = speakerEvidencePath[index]?.left;
      const detectorRight = speakerEvidencePath[index]?.right;
      if (detectorLeft == null || detectorRight == null) return { t: times[index], cx };
      return { t: times[index], cx: guardFaceEdgeMargin(cx, toSourceX(detectorLeft, width, height), toSourceX(detectorRight, width, height), wideFraction) };
    });
    const wideKeys = planCrop(busy ? scenePath(centers, cuts, sceneStyle) : centers, width, wideCropWidth, duration, cuts, { deadZoneFraction: 0.12, panSeconds: 0.9, responsive: "smooth" });
    return { expression: cropExpression(wideKeys), cropWidth: wideCropWidth, keys: wideKeys, shots: wideSegments };
  })() : null;
  // Edge risk: a face closer than 4 % of the crop to its border. Simple follow measures the real framing
  // (planned keys, or the wide keys inside a wide shot); the other modes keep the smoothed target path.
  // Wide shots also report how many followed faces end up tiny in the final 9:16 picture.
  const wideCover = wide?.shots ?? [];
  const wideKeysActive = wide?.keys ?? [];
  const TINY_WIDE_FACE_WIDTH = 0.14;
  let faceSamples = 0;
  let faceEdgeRiskSamples = 0;
  let wideTinyFaceSamples = 0;
  smoothedCropPath.forEach((point, index) => {
    const detectorLeft = path[index].left;
    const detectorRight = path[index].right;
    if (detectorLeft == null || detectorRight == null) return;
    faceSamples += 1;
    const faceLeft = toSourceX(detectorLeft, width, height);
    const faceRight = toSourceX(detectorRight, width, height);
    const inWide = wideKeysActive.length > 0 && wideCover.some((shot) => times[index] >= shot.start && times[index] < shot.end);
    const activeCropWidth = inWide ? wideCropWidth : cropWidth;
    const activeFraction = activeCropWidth / width;
    if (inWide && (faceRight - faceLeft) / activeFraction < TINY_WIDE_FACE_WIDTH) wideTinyFaceSamples += 1;
    const cropLeft = normalSpeakerFollow && !lowFaceCoverage
      ? cropKeyPositionAt(inWide ? wideKeysActive : keys, times[index]) / width
      : point.cx - cropFraction / 2;
    const cropRight = cropLeft + activeFraction;
    const margin = activeFraction * 0.04;
    if (faceLeft < cropLeft + margin || faceRight > cropRight - margin) faceEdgeRiskSamples += 1;
  });
  const faceEdgeRiskRatio = faceSamples ? faceEdgeRiskSamples / faceSamples : 0;
  const wideShotRatio = duration > 0 ? Math.min(1, wideCover.reduce((sum, shot) => sum + Math.max(0, shot.end - shot.start), 0) / duration) : 0;
  const wideTinyFaceRatio = faceSamples ? wideTinyFaceSamples / faceSamples : 0;
  // With almost no faces (full-screen graphics, text cards) the steady crop cuts the picture at the sides: the long
  // stretches without anyone show the whole frame instead; the stretches with a face keep the steady crop.
  const fullShots = lowFaceCoverage
    ? normalSpeakerFollow && process.env.CLIPS_FACELESS_FULL !== "false" ? facelessStretches(observations, times) : []
    : layout?.filter((segment) => segment.state === "full").map(({ start, end }) => ({ start, end })) ?? [];
  // Seguir hablante normal: a source shot that cuts to a wide angle leaves the speaker's face tiny in the 9:16 crop;
  // that shot is shown a little closer (lib/video/framing/shot-zoom). Never over a wide, split or whole-picture stretch.
  const otherLayouts = [...wideSegments, ...fullShots, ...(split?.shots ?? [])];
  const shotZooms = normalSpeakerFollow && !lowFaceCoverage && !busy && manualTargets.length === 0 && process.env.CLIPS_SHOT_ZOOM !== "false"
    ? planShotZooms(times.map((t, index) => {
      // The face the crop really shows (centre inside it, nearest its middle): the zoom is about what is on screen,
      // whatever the speaker evidence says at that moment.
      const cropLeft = cropKeyPositionAt(keys, t) / width;
      const cropMiddle = cropLeft + cropWidth / width / 2;
      const shown = (observations[index] ?? [])
        .map((face) => ({ face, left: toSourceX(face.x1, width, height), right: toSourceX(face.x2, width, height) }))
        .filter(({ face, left, right }) => face.score >= 0.6 && (left + right) / 2 > cropLeft && (left + right) / 2 < cropLeft + cropWidth / width)
        .sort((a, b) => Math.abs((a.left + a.right) / 2 - cropMiddle) - Math.abs((b.left + b.right) / 2 - cropMiddle))[0];
      return {
        t,
        face: shown ? { left: shown.left, right: shown.right, cy: toSourceY((shown.face.y1 + shown.face.y2) / 2, width, height) } : null,
        cropLeft,
      };
    }), times.flatMap((_, index) => (cuts[index] != null ? [index] : [])), cropWidth / width, duration)
      .filter((zoom) => !otherLayouts.some((span) => zoom.start < span.end && zoom.end > span.start))
    : [];
  writeFollowTrace({
    width, height, cropWidth, duration, lowFaceCoverage, normalSpeakerFollow, shotZooms, fullShots,
    cuts: times.flatMap((t, index) => (cuts[index] != null ? [Number(t.toFixed(2))] : [])),
    layout: layout?.map(({ state, start, end }) => ({ state, start: Number(start.toFixed(2)), end: Number(end.toFixed(2)) })) ?? null,
    keys: keys.map((key) => ({ t: Number(key.t.toFixed(2)), x: key.x })),
    samples: times.map((t, index) => ({
      t: Number(t.toFixed(2)),
      faces: (observations[index] ?? []).map((face) => [Number(toSourceX(face.x1, width, height).toFixed(3)), Number(toSourceX(face.x2, width, height).toFixed(3)), Number(face.score.toFixed(2)), Number(face.activity.toFixed(1)), trackOf.get(face) ?? -1]),
      target: protagonist?.targets[index] ? [protagonist.targets[index]!.track, protagonist.targets[index]!.kind] : null,
      speaker: path[index].cx === null ? null : Number(toSourceX(path[index].cx!, width, height).toFixed(3)),
      evidence: speakerEvidencePath[index].cx === null ? null : Number(toSourceX(speakerEvidencePath[index].cx!, width, height).toFixed(3)),
    })).filter((_, index) => index % 2 === 0),
  });
  return { ...(calmCamera || busy ? { calmCamera: true } : {}), ...(lowFaceCoverage ? { stableFallback: true } : {}), ...(speakerHandoffTransitions.length ? { speakerHandoffTransitions } : {}), ...(musicMode ? { musicSingerPathCoverage, musicSingerCropCoverage } : {}), wide, fullShots, layout: lowFaceCoverage ? null : layout, expression: cropExpression(keys), sourceWidth: width, cropWidth, height, keys, keyframes: keys.length, facesFound, samples: observations.length, cuts: cuts.filter((cut) => cut != null).length, split, faceEdgeRiskRatio, wideShotRatio, wideTinyFaceRatio, manualTrackedTargets, confidence: estimateFaceTrackConfidence(path), faceY: medianOf(followedHeights), faceWidth: medianOf(followedWidths), ...(shotZooms.length ? { shotZooms } : {}), speakingSync: { confident: sync.confident, contested: sync.contested, clear: sync.clear } };
}
