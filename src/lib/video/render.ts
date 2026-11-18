import { readFile, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { ffmpegBinary, run, VideoProcessingError } from "@/lib/video/ffmpeg";
import { cropExpression, type SplitPlan } from "@/lib/video/reframe";
import { resolveRenderEncoding, type RenderEncodingSettings, type RenderPerformanceProfile } from "@/lib/video/render-performance-profile";
import { manualOutputSize, STREAMER_CAMERA_ASPECT, STREAMER_GAME_ASPECT, streamerCameraAt, streamerCameraSegments, usesAdvancedStreamer, type ManualEditSettings, type ManualPoint, type ManualStreamerCamera } from "@/lib/clips/manual-edit";
import { punchInZoomExpression, type ZoomSpan } from "@/lib/video/zoom";
import { shotValueExpression, type ShotZoom } from "@/lib/video/framing/shot-zoom";
import { keepExpression, type KeepSpan } from "@/lib/clips/tighten";
import { CAMERA_PANEL_HEIGHT, GAME_PANEL_HEIGHT, streamerPanelHeights, type StreamerPanels } from "@/lib/video/tracking/streamer-panels";
import { intersectSpans, type StreamerShot } from "@/lib/video/tracking/streamer-shots";
import { gtaviVisibleGameArea } from "@/lib/video/tracking/gtavi-framing";
import { parsePictureMetadata, type PictureProblem } from "@/lib/video/framing/plan-check";
import { withScreenLabels } from "@/lib/clips/screen-labels";
import type { HookSubtitleMask } from "@/lib/video/tracking/hook-subtitles";

export const OUTPUT_WIDTH = 1080;
export const OUTPUT_HEIGHT = 1920;
export const DEFAULT_FPS = 30;

/**
 * Output frame rate. Action and gameplay (motion and Kick modes) keep 60 fps when the source has 50–60, so fast
 * movement stays fluid; talking heads gain nothing from it and would take twice as long to render.
 */
export function outputFrameRate(layout: RenderLayout, sourceFps: number | null | undefined, manual = false) {
  const fluid = !manual && (layout === "motion" || layout === "kick_streamer");
  return fluid && sourceFps != null && sourceFps >= 49 ? 60 : DEFAULT_FPS;
}

export type RenderLayout = "crop" | "blur" | "follow" | "exterior" | "motion" | "kick_streamer";
/** A moving 9:16 crop; speaker tracking or two manually marked motion targets can add split-screen shots. */
export type TrackedCropFilter = {
  /** Wider shot over a blurred background (two people a little too far apart for 9:16), with its own camera. */
  wide?: { expression: string; cropWidth: number; shots: Array<{ start: number; end: number }> } | null;
  /** Clip-relative spans with no face: the whole picture over a blurred background instead of a strip. */
  fullShots?: Array<{ start: number; end: number }>;
  expression: string;
  cropWidth: number;
  height: number;
  split?: SplitPlan | null;
  /** Clip-relative spans shown closer (automatic punch-ins). */
  punchIns?: ZoomSpan[];
  /** Height of the face in the source (0 top … 1 bottom); punch-ins keep it at the same place on screen. */
  zoomAnchorY?: number | null;
  /** Clip-relative camera shots shown closer because the face is tiny in them (lib/video/framing/shot-zoom). */
  shotZooms?: ShotZoom[];
  /** Sports broadcast scoreboard (source pixels), shown small at the top of the clip while it is on screen. */
  scoreboard?: { x: number; y: number; width: number; height: number; spans: Array<{ start: number; end: number }> } | null;
  /** Kick streamer layout: webcam on top and game below, instead of a moving strip (see streamerGraph). */
  streamer?: (StreamerPanels & { gameX?: string | null; stackSpans?: Array<{ start: number; end: number }> | null; shots?: StreamerShot[] | null }) | null;
  /** Football with the ball chosen by hand: `expression` and `cropWidth` are the wide camera, shown over the whole clip (see wideBaseGraph). */
  wideBase?: boolean;
  /** Whole-picture layout: show only this area of the source (fractions), e.g. the text of a still screen. */
  focus?: { x1: number; y1: number; x2: number; y2: number } | null;
  /** Automatic landscape layouts may show at most this share of the source width in a fallback frame. */
  autoFullFrameCoverage?: number;
};

/** Aspect-aware image panel; caps tall images so the speaker still has a useful upper panel. */
export function hookImagePanelHeight(aspectRatio: number) {
  const safeAspect = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  return Math.max(2, Math.floor(Math.min(OUTPUT_HEIGHT * 0.45, OUTPUT_WIDTH / safeAspect) / 2) * 2);
}

function hookCompositionGraph(tracking: TrackedCropFilter | null, subtitles: string, fps: number, panelHeight: number, subtitleMask?: HookSubtitleMask | null, bottomVideoTracking?: TrackedCropFilter | null, bottomVideo = false) {
  const W = OUTPUT_WIDTH;
  const H = OUTPUT_HEIGHT;
  const imageHeight = Math.max(2, Math.min(H - 2, Math.floor(panelHeight / 2) * 2));
  const topHeight = H - imageHeight;
  const hookSource = subtitleMask ? "[hookclean]" : "[0:v]";
  const subtitleMaskEnable = subtitleMask?.spans?.map((span) => `between(t,${span.start.toFixed(3)},${span.end.toFixed(3)})`).join("+");
  const removeBurnedSubtitles = subtitleMask
    ? `[0:v]delogo=x=${subtitleMask.x}:y=${subtitleMask.y}:w=${subtitleMask.width}:h=${subtitleMask.height}:show=0${subtitleMaskEnable ? `:enable='${subtitleMaskEnable}'` : ""}[hookclean];`
    : "";
  const trackedTop = tracking?.cropWidth && tracking.height
    ? `${hookSource}split=2[hooktopbgsrc][hooktopsrc],[hooktopbgsrc]scale=${W}:${topHeight}:force_original_aspect_ratio=increase,crop=${W}:${topHeight},boxblur=18:3[hooktopbg],[hooktopsrc]crop=w=${tracking.cropWidth}:h=${tracking.height}:x='${boundedCropPosition(tracking.expression, "x")}':y=0,scale=${W}:${topHeight}:force_original_aspect_ratio=decrease,setsar=1,fps=${fps}[hooktopfg],[hooktopbg][hooktopfg]overlay=(W-w)/2:(H-h)/2:shortest=1,fps=${fps}[hooktop]`
    : `${hookSource}split=2[hooktopbgsrc][hooktopsrc],[hooktopbgsrc]scale=${W}:${topHeight}:force_original_aspect_ratio=increase,crop=${W}:${topHeight},boxblur=18:3[hooktopbg],[hooktopsrc]scale=${W}:${topHeight}:force_original_aspect_ratio=decrease,setsar=1,fps=${fps}[hooktopfg],[hooktopbg][hooktopfg]overlay=(W-w)/2:(H-h)/2:shortest=1,fps=${fps}[hooktop]`;
  const bottomTrack = bottomVideoTracking?.cropWidth && bottomVideoTracking.height
    ? `[1:v]split=2[hooklowerbgsrc][hooklowersrc],[hooklowerbgsrc]scale=${W}:${imageHeight}:force_original_aspect_ratio=increase,crop=${W}:${imageHeight},boxblur=16:3[hooklowerbg],[hooklowersrc]crop=w=${bottomVideoTracking.cropWidth}:h=${bottomVideoTracking.height}:x='${boundedCropPosition(bottomVideoTracking.expression, "x")}':y=0,scale=${W}:${imageHeight}:force_original_aspect_ratio=decrease,setsar=1,fps=${fps}[hooklowerfg],[hooklowerbg][hooklowerfg]overlay=(W-w)/2:(H-h)/2:shortest=1,fps=${fps}[hookimage]`
    : null;
  const image = bottomVideo
    ? bottomTrack ?? `[1:v]split=2[hooklowerbgsrc][hooklowersrc],[hooklowerbgsrc]scale=${W}:${imageHeight}:force_original_aspect_ratio=increase,crop=${W}:${imageHeight},boxblur=16:3[hooklowerbg],[hooklowersrc]scale=${W}:${imageHeight}:force_original_aspect_ratio=decrease,setsar=1,fps=${fps}[hooklowerfg],[hooklowerbg][hooklowerfg]overlay=(W-w)/2:(H-h)/2:shortest=1,fps=${fps}[hookimage]`
    : `[1:v]split=2[hookimagebgsrc][hookimagesrc],[hookimagebgsrc]scale=${W}:${imageHeight}:force_original_aspect_ratio=increase,crop=${W}:${imageHeight},boxblur=16:3[hookimagebg],[hookimagesrc]scale=${W}:${imageHeight}:force_original_aspect_ratio=decrease,setsar=1[hookimagefg],[hookimagebg][hookimagefg]overlay=(W-w)/2:(H-h)/2:shortest=1[hookimage]`;
  const zoom = tracking?.punchIns?.[0];
  const topLayer = zoom
    ? `[hooktop]zoompan=z='${punchInZoomExpression(zoom)}':x='iw/2-iw/zoom/2':y='ih*${Math.max(0, Math.min(1, tracking.zoomAnchorY ?? 0.4)).toFixed(3)}-ih*${Math.max(0, Math.min(1, tracking.zoomAnchorY ?? 0.4)).toFixed(3)}/zoom':d=1:s=${W}x${topHeight}:fps=${fps},setsar=1[hooktopzoom];[hooktopzoom]`
    : "[hooktop]";
  return `${removeBurnedSubtitles}${trackedTop};${image};${topLayer}[hookimage]vstack=inputs=2,drawbox=x=0:y=${topHeight - 3}:w=iw:h=6:color=black@0.9:t=fill,fps=${fps},format=yuv420p${subtitles}[v]`;
}

/**
 * `select` that keeps the frames inside `spans` and one frame in 30 (about one per second). A view that is only shown
 * during some spans is then worked out for those frames only, instead of for the whole clip. The one-in-30 frame
 * keeps the picture it is laid over from queuing up in memory while it waits for the first frame of a view that
 * starts late (the first version without it used 3.9 GB). The frames that are shown are the same ones as before.
 */
export function onlyDuring(spans: Array<{ start: number; end: number }>, heartbeat = true) {
  const during = spans.map((span) => `between(t,${Number(span.start.toFixed(3))},${Number(span.end.toFixed(3))})`).join("+");
  return `select='${during}${heartbeat ? "+not(mod(n,30))" : ""}'`;
}

/** Overlay of a view that only exists during some spans (see onlyDuring). */
const OVERLAY_SPARSE = "overlay=0:0:eof_action=pass:repeatlast=0";

/** Ends a framed 1080x1920 chain with one smooth, subtle automatic push-in when the planner selected one. */
function finishFramed(tracking: TrackedCropFilter, fps: number, subtitles: string) {
  const span = tracking.punchIns?.[0];
  const shots = tracking.shotZooms ?? [];
  if (!span && !shots.length) return `,fps=${fps},format=yuv420p${subtitles}[v]`;
  const anchor = Math.max(0, Math.min(1, tracking.zoomAnchorY ?? 0.4)).toFixed(3);
  // A closer camera shot replaces the punch-in during that shot (never both at once: the face would be pushed too far).
  const punch = span ? punchInZoomExpression(span) : "1";
  if (!shots.length) return `,fps=${fps},zoompan=z='${punch}':x='iw/2-iw/zoom/2':y='ih*${anchor}-ih*${anchor}/zoom':d=1:s=${OUTPUT_WIDTH}x${OUTPUT_HEIGHT}:fps=${fps},setsar=1,format=yuv420p${subtitles}[v]`;
  const zoom = shotValueExpression(shots, (shot) => shot.zoom, punch);
  const anchorX = shotValueExpression(shots, (shot) => shot.anchorX, "0.5");
  const anchorY = shotValueExpression(shots, (shot) => shot.anchorY, anchor);
  return `,fps=${fps},zoompan=z='${zoom}':x='iw*(${anchorX})-iw*(${anchorX})/zoom':y='ih*(${anchorY})-ih*(${anchorY})/zoom':d=1:s=${OUTPUT_WIDTH}x${OUTPUT_HEIGHT}:fps=${fps},setsar=1,format=yuv420p${subtitles}[v]`;
}

function keyframeCenterExpression(keyframes: ManualEditSettings["keyframes"], axis: "cx" | "cy") {
  const sorted = [...keyframes].sort((a, b) => a.t - b.t);
  if (!sorted.length) return "0.5";
  // Keyframes imported from an automatic path keep its straight moves, so the camera moves as in the clip.
  return cropExpression(sorted.map((keyframe) => ({ t: keyframe.t, x: keyframe[axis], ...(keyframe.linear ? { linear: true } : {}) })));
}

function manualCropFilter(input: string, output: string, point: ManualPoint | null, aspect: number, zoom: number, width: number, height: number, keyframes?: ManualEditSettings["keyframes"], fps = DEFAULT_FPS) {
  const centerX = point ? String(point.cx) : keyframeCenterExpression(keyframes ?? [], "cx");
  const centerY = point ? String(point.cy) : keyframeCenterExpression(keyframes ?? [], "cy");
  const safeAspect = Math.max(0.1, aspect).toFixed(6);
  const safeZoom = Math.max(1, Math.min(2, zoom)).toFixed(4);
  const cropWidth = `trunc(min(iw,ih*${safeAspect})/${safeZoom}/2)*2`;
  const cropHeight = `trunc(min(ih,iw/${safeAspect})/${safeZoom}/2)*2`;
  const cropX = `min(max((${centerX})*iw-ow/2,0),max(0,iw-ow))`;
  const cropY = `min(max((${centerY})*ih-oh/2,0),max(0,ih-oh))`;
  return `[${input}]crop=w='${cropWidth}':h='${cropHeight}':x='${cropX}':y='${cropY}',scale=${width}:${height}:flags=lanczos,setsar=1,fps=${fps},format=yuv420p[${output}]`;
}

/** Manual streamer layout: the webcam box on top, the game below following the keyframes, as in the automatic one. */
function manualStreamerFilter(manualEdit: ManualEditSettings, finalFilter: string, fps: number) {
  const camera = manualEdit.streamer!.camera;
  const aspect = STREAMER_CAMERA_ASPECT.toFixed(6);
  const boxHeight = `min(ih*${Math.max(0.05, Math.min(1, camera.height)).toFixed(4)},iw/${aspect})`;
  const cameraCrop = `crop=w='trunc(${boxHeight}*${aspect}/2)*2':h='trunc(${boxHeight}/2)*2':x='min(max(${camera.cx.toFixed(4)}*iw-ow/2,0),iw-ow)':y='min(max(${camera.cy.toFixed(4)}*ih-oh/2,0),ih-oh)'`;
  return [
    "[0:v]split=2[streamercamsource][streamergamesource]",
    `[streamercamsource]${cameraCrop},scale=${OUTPUT_WIDTH}:${CAMERA_PANEL_HEIGHT}:flags=lanczos,setsar=1,fps=${fps},format=yuv420p[streamercam]`,
    manualCropFilter("streamergamesource", "streamergame", null, STREAMER_GAME_ASPECT, manualEdit.zoom, OUTPUT_WIDTH, GAME_PANEL_HEIGHT, manualEdit.keyframes, fps),
    `[streamercam][streamergame]vstack=inputs=2,drawbox=x=0:y=${CAMERA_PANEL_HEIGHT - 3}:w=iw:h=6:color=black@0.85:t=fill,${finalFilter}[v]`,
  ].join(";");
}

/** The webcam box as an FFmpeg crop for a panel of the given aspect (as a string, to keep the digits identical in every use). */
function streamerCameraCrop(box: ManualStreamerCamera, aspect: string) {
  const boxHeight = `min(ih*${Math.max(0.05, Math.min(1, box.height)).toFixed(4)},iw/${aspect})`;
  return `crop=w='trunc(${boxHeight}*${aspect}/2)*2':h='trunc(${boxHeight}/2)*2':x='min(max(${box.cx.toFixed(4)}*iw-ow/2,0),iw-ow)':y='min(max(${box.cy.toFixed(4)}*ih-oh/2,0),ih-oh)'`;
}

/**
 * The game panel of a streamer edit. With a zoom chosen at some points, the window is cut at zoom 1 following the points
 * and zoompan eases the zoom between them; without one, the general zoom is a plain crop as always.
 */
function manualGamePanelFilter(input: string, output: string, manualEdit: ManualEditSettings, aspect: number, width: number, height: number, fps: number) {
  const keyframes = manualEdit.keyframes;
  if (!keyframes.some((keyframe) => keyframe.zoom !== undefined)) return manualCropFilter(input, output, null, aspect, manualEdit.zoom, width, height, keyframes, fps);
  const sorted = [...keyframes].sort((a, b) => a.t - b.t);
  const safeAspect = Math.max(0.1, aspect).toFixed(6);
  const centerX = keyframeCenterExpression(sorted, "cx");
  const centerY = keyframeCenterExpression(sorted, "cy");
  // zoompan reads the time as `time`; the path expression is written with `t`.
  const zoom = cropExpression(sorted.map((keyframe) => ({ t: keyframe.t, x: Math.max(1, Math.min(2, keyframe.zoom ?? manualEdit.zoom)), ...(keyframe.linear ? { linear: true } : {}) }))).replace(/\(t-/g, "(time-");
  const cropX = `min(max((${centerX})*iw-ow/2,0),max(0,iw-ow))`;
  const cropY = `min(max((${centerY})*ih-oh/2,0),max(0,ih-oh))`;
  return `[${input}]crop=w='trunc(min(iw,ih*${safeAspect})/2)*2':h='trunc(min(ih,iw/${safeAspect})/2)*2':x='${cropX}':y='${cropY}',zoompan=z='${zoom}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=${width}x${height}:fps=${fps},setsar=1,format=yuv420p[${output}]`;
}

/**
 * Streamer edit that goes beyond one webcam box and one zoom: the webcam in other places during some stretches, a share of
 * the frame other than 40 %, a zoom chosen at some points, and stretches shown as one full-frame view (the webcam alone or
 * the game alone). Each extra view exists only while it shows (see onlyDuring) and is laid over the stacked layout.
 */
function manualStreamerLayersFilter(manualEdit: ManualEditSettings, finalFilter: string, fps: number, duration?: number) {
  const streamer = manualEdit.streamer!;
  const heights = streamerPanelHeights(streamer.share);
  const cameraAspect = (OUTPUT_WIDTH / heights.camera).toFixed(6);
  const gameAspect = OUTPUT_WIDTH / heights.game;
  const extents = [...(streamer.cameraShots ?? []), ...(streamer.scenes ?? [])].map((span) => span.end);
  const total = duration && duration > 0 ? duration : Math.max(1, ...extents);
  const segments = streamerCameraSegments(streamer, total);
  const scenes = [...(streamer.scenes ?? [])].sort((a, b) => a.start - b.start);
  const overlay = (base: string, layer: string, output: string, span: { start: number; end: number }) =>
    `[${base}][${layer}]${OVERLAY_SPARSE}:enable='between(t,${span.start.toFixed(3)},${span.end.toFixed(3)})'[${output}]`;
  const sources = ["game", ...segments.map((_, index) => `cam${index}`), ...scenes.map((_, index) => `scene${index}`)];
  const graph = [`[0:v]split=${sources.length}${sources.map((source) => `[${source}src]`).join("")}`];
  graph.push(manualGamePanelFilter("gamesrc", "game", manualEdit, gameAspect, OUTPUT_WIDTH, heights.game, fps));
  // The webcam panel: the first box over the whole clip, and each later box laid over it during its stretch.
  segments.forEach((segment, index) => {
    const only = index === 0 ? "" : `${onlyDuring([segment], true)},`;
    graph.push(`[cam${index}src]${only}${streamerCameraCrop(segment.box, cameraAspect)},scale=${OUTPUT_WIDTH}:${heights.camera}:flags=lanczos,setsar=1${index === 0 ? `,fps=${fps},format=yuv420p` : ""}[cam${index}]`);
  });
  let camera = "cam0";
  segments.slice(1).forEach((segment, index) => {
    const output = `camera${index + 1}`;
    graph.push(overlay(camera, `cam${index + 1}`, output, segment));
    camera = output;
  });
  graph.push(`[${camera}][game]vstack=inputs=2,drawbox=x=0:y=${heights.camera - 3}:w=iw:h=6:color=black@0.85:t=fill[stack0]`);
  let composed = "stack0";
  scenes.forEach((scene, index) => {
    const label = `scene${index}`;
    // The scene is a full 9:16 frame: the game following the points, or the webcam (or a full-screen camera) around its centre.
    graph.push(`[${label}src]${onlyDuring([scene], true)}[${label}only]`);
    if (scene.mode === "game") {
      graph.push(manualCropFilter(`${label}only`, label, null, OUTPUT_WIDTH / OUTPUT_HEIGHT, manualEdit.zoom, OUTPUT_WIDTH, OUTPUT_HEIGHT, manualEdit.keyframes, fps));
    } else {
      const center = scene.cx !== undefined && scene.cy !== undefined ? { cx: scene.cx, cy: scene.cy } : streamerCameraAt(streamer, scene.start);
      graph.push(manualCropFilter(`${label}only`, label, { cx: center.cx, cy: center.cy }, OUTPUT_WIDTH / OUTPUT_HEIGHT, 1, OUTPUT_WIDTH, OUTPUT_HEIGHT, undefined, fps));
    }
    const output = `composed${index + 1}`;
    graph.push(overlay(composed, label, output, scene));
    composed = output;
  });
  graph.push(`[${composed}]${finalFilter}[v]`);
  return graph.join(";");
}

function manualVideoFilter(manualEdit: ManualEditSettings, subtitles: string, fps = DEFAULT_FPS, duration?: number) {
  const { width, height } = manualOutputSize(manualEdit.format);
  const aspect = width / height;
  const finalFilter = subtitles ? subtitles.slice(1) : "format=yuv420p";
  if (manualEdit.streamer) return usesAdvancedStreamer(manualEdit) ? manualStreamerLayersFilter(manualEdit, finalFilter, fps, duration) : manualStreamerFilter(manualEdit, finalFilter, fps);
  const shots = [...manualEdit.splitShots].sort((a, b) => a.start - b.start);
  if (!shots.length) return `${manualCropFilter("0:v", "manualbase", null, aspect, manualEdit.zoom, width, height, manualEdit.keyframes, fps)};[manualbase]${finalFilter}[v]`;

  const graph: string[] = [];
  const inputs = Array.from({ length: shots.length * 2 + 1 }, (_, index) => `[manualsrc${index}]`).join("");
  graph.push(`[0:v]split=${shots.length * 2 + 1}${inputs}`);
  graph.push(manualCropFilter("manualsrc0", "manualbase", null, aspect, manualEdit.zoom, width, height, manualEdit.keyframes, fps));
  shots.forEach((shot, index) => {
    const panelAspect = width / (height / 2);
    const topSource = `manualsplitinputtop${index}`;
    const bottomSource = `manualsplitinputbottom${index}`;
    const start = shot.start.toFixed(3);
    const end = shot.end.toFixed(3);
    // Split panels must use the frames from their selected interval. Shifting an untrimmed source stream
    // with PTS alone makes the split appear at the right time but show footage from the clip's beginning.
    graph.push(`[manualsrc${index * 2 + 1}]trim=start=${start}:end=${end},setpts=PTS-STARTPTS[${topSource}]`);
    graph.push(`[manualsrc${index * 2 + 2}]trim=start=${start}:end=${end},setpts=PTS-STARTPTS[${bottomSource}]`);
    graph.push(manualCropFilter(topSource, `manualtop${index}`, shot.top, panelAspect, 1, width, height / 2, undefined, fps));
    graph.push(manualCropFilter(bottomSource, `manualbottom${index}`, shot.bottom, panelAspect, 1, width, height / 2, undefined, fps));
    graph.push(`[manualtop${index}][manualbottom${index}]vstack=inputs=2,drawbox=x=0:y=ih/2-3:w=iw:h=6:color=black@0.85:t=fill[manualsplit${index}]`);
    const duration = Math.max(0.01, shot.end - shot.start);
    const fade = Math.min(0.22, duration / 2);
    const fadeOutStart = Math.max(0, duration - fade);
    graph.push(`[manualsplit${index}]format=yuva420p,fade=t=in:st=0:d=${fade.toFixed(3)}:alpha=1,fade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fade.toFixed(3)}:alpha=1,setpts=PTS+${shot.start.toFixed(3)}/TB[manualoverlay${index}]`);
    const previous = index === 0 ? "manualbase" : `manualcomposed${index - 1}`;
    const composed = `manualcomposed${index}`;
    graph.push(`[${previous}][manualoverlay${index}]overlay=0:0:eof_action=pass:shortest=0:repeatlast=0:enable='between(t,${shot.start.toFixed(3)},${shot.end.toFixed(3)})'[${composed}]`);
  });
  graph.push(`[manualcomposed${shots.length - 1}]${finalFilter}[v]`);
  return graph.join(";");
}

/** Clamp tracker coordinates to the dimensions FFmpeg actually sees after applying display rotation. */
function boundedCropPosition(expression: string, axis: "x" | "y") {
  const input = axis === "x" ? "iw" : "ih";
  const output = axis === "x" ? "ow" : "oh";
  return `min(max(${expression},0),max(0,${input}-${output}))`;
}

/** Keep automatic fallback views from exposing the entire horizontal source frame. */
function automaticFrameCrop(tracking: TrackedCropFilter) {
  const coverage = tracking.autoFullFrameCoverage;
  if (coverage == null || !Number.isFinite(coverage)) return "";
  const bounded = Math.max(0.1, Math.min(0.7, coverage));
  return `crop=w='trunc(iw*${bounded.toFixed(3)}/2)*2':h=ih:x='trunc((iw-ow)/2)':y=0,`;
}

/**
 * Streamer layout: webcam panel on top, game panel below (a thin line between them). The game panel can move with
 * the game action (`gameX`). With `stackSpans`, the stacked layout shows only during those spans and the rest of the
 * clip is the normal speaker framing (the streamer alone on screen: just chatting, a full-screen camera).
 */
function streamerGraph(tracking: TrackedCropFilter, fps: number, subtitles: string) {
  const panels = tracking.streamer!;
  const panelHeights = streamerPanelHeights(panels.cameraShare);
  // The webcam overlay changes place during the clip: each place has its own stacked layer (see streamerShotsGraph).
  if (panels.shots?.length) return streamerShotsGraph(tracking, fps, subtitles);
  const { camera, game } = panels;
  const gameX = panels.gameX ? `'${boundedCropPosition(panels.gameX, "x")}'` : String(game.x);
  const spans = panels.stackSpans ?? [];
  const mixed = spans.length > 0 && tracking.cropWidth > 0;
  const stack = [
    `[camerasource]crop=w=${camera.width}:h=${camera.height}:x=${camera.x}:y=${camera.y},${streamerCameraScale(camera, panelHeights.camera, panels.cameraSharpen === true)}[camera]`,
    panels.gameFit
      ? streamerGamePanelGraph("gamesource", game, gameX, "game", true, "", panelHeights.game, panels.gameZoom)
      : `[gamesource]crop=w=${game.width}:h=${game.height}:x=${gameX}:y=${game.y},scale=${OUTPUT_WIDTH}:${panelHeights.game},setsar=1[game]`,
  ];
  const seam = `drawbox=x=0:y=${panelHeights.camera - 3}:w=iw:h=6:color=black@0.85:t=fill`;
  if (!mixed) return ["[0:v]split=2[camerasource][gamesource]", ...stack, `[camera][game]vstack=inputs=2,${seam},fps=${fps},format=yuv420p${subtitles}[v]`].join(";");
  const enable = spans.map((span) => `between(t,${span.start.toFixed(3)},${span.end.toFixed(3)})`).join("+");
  const only = onlyDuring(spans);
  return [
    "[0:v]split=3[fullsource][camerasource][gamesource]",
    `[fullsource]crop=w=${tracking.cropWidth}:h=${tracking.height}:x='${boundedCropPosition(tracking.expression, "x")}':y=0,scale=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT},setsar=1,fps=${fps}[full]`,
    // The webcam and game panels are made only for the frames where they are shown.
    ...stack.map((line) => {
      const label = line.startsWith("[camerasource]") ? "[camerasource]" : "[gamesource]";
      return `${label}${only},${line.slice(label.length)}`;
    }),
    `[camera][game]vstack=inputs=2,${seam},fps=${fps}[stack]`,
    `[full][stack]${OVERLAY_SPARSE}:enable='${enable}',fps=${fps},format=yuv420p${subtitles}[v]`,
  ].join(";");
}

/**
 * Webcam panel scale. GTAVI's webcam overlay is small and is enlarged about 3x: lanczos and a light sharpen keep the
 * face from looking soft. Other profiles keep the default scaler.
 */
function streamerCameraScale(camera: StreamerPanels["camera"], panelHeight: number, sharpen: boolean) {
  if (!sharpen) return `scale=${OUTPUT_WIDTH}:${panelHeight},setsar=1`;
  const enlarged = camera.width * 1.5 < OUTPUT_WIDTH;
  return `scale=${OUTPUT_WIDTH}:${panelHeight}:flags=lanczos${enlarged ? ",unsharp=5:5:0.55:5:5:0.0" : ""},setsar=1`;
}

/** Fills GTAVI's lower panel by cropping to its aspect ratio (and its player zoom) before the final scale. */
function streamerGamePanelGraph(source: string, game: StreamerPanels["game"], gameX: string, output: string, fit: boolean, select = "", panelHeight = GAME_PANEL_HEIGHT, zoom?: StreamerPanels["gameZoom"]) {
  const crop = "[" + source + "]" + (select ? select + "," : "")
    + "crop=w=" + game.width + ":h=" + game.height + ":x=" + gameX + ":y=" + game.y;
  if (!fit) return crop + ",scale=" + OUTPUT_WIDTH + ":" + panelHeight + ",setsar=1[" + output + "]";
  const area = gtaviVisibleGameArea(game, panelHeight, zoom);
  const fillCrop = area.width < game.width || area.height < game.height
    ? ",crop=w=" + area.width + ":h=" + area.height + ":x=" + area.x + ":y=" + area.y
    : "";
  return crop + fillCrop + ",scale=" + OUTPUT_WIDTH + ":" + panelHeight + ":flags=lanczos,setsar=1[" + output + "]";
}

/**
 * Streamer layout when the webcam overlay changes place during the clip (a scene change moved it): every place has its own
 * webcam and game panels, laid over the previous layer only while it lasts. With `stackSpans` the single speaker shot is the
 * base and the stacked layers show only where they overlap those spans; without them the first place is the base for the
 * whole clip and each later place covers it during its own stretch.
 */
function streamerShotsGraph(tracking: TrackedCropFilter, fps: number, subtitles: string) {
  const panels = tracking.streamer!;
  const panelHeights = streamerPanelHeights(panels.cameraShare);
  const shots = panels.shots!;
  const spans = panels.stackSpans ?? [];
  const mixed = spans.length > 0 && tracking.cropWidth > 0;
  const seam = `drawbox=x=0:y=${panelHeights.camera - 3}:w=iw:h=6:color=black@0.85:t=fill`;
  const layers = shots.map((shot, index) => ({ shot, index, spans: mixed ? intersectSpans(spans, shot) : index === 0 ? null : [{ start: shot.start, end: shot.end }] }))
    // A place that never shows (all its stretch is a full-screen camera) makes no layer.
    .filter((layer) => layer.spans === null || layer.spans.length > 0);
  const sources = [...(mixed ? ["fullsource"] : []), ...layers.flatMap((layer) => [`camerasource${layer.index}`, `gamesource${layer.index}`])];
  const graph = [`[0:v]split=${sources.length}${sources.map((source) => `[${source}]`).join("")}`];
  if (mixed) graph.push(`[fullsource]crop=w=${tracking.cropWidth}:h=${tracking.height}:x='${boundedCropPosition(tracking.expression, "x")}':y=0,scale=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT},setsar=1,fps=${fps}[full]`);
  for (const { shot, index, spans: shown } of layers) {
    const only = shown ? `${onlyDuring(shown)},` : "";
    const gameX = shot.gameX ? `'${boundedCropPosition(shot.gameX, "x")}'` : String(shot.game.x);
    graph.push(
      `[camerasource${index}]${only}crop=w=${shot.camera.width}:h=${shot.camera.height}:x=${shot.camera.x}:y=${shot.camera.y},${streamerCameraScale(shot.camera, panelHeights.camera, panels.cameraSharpen === true)}[camera${index}]`,
      streamerGamePanelGraph("gamesource" + index, shot.game, gameX, "game" + index, shot.gameFit ?? panels.gameFit === true, shown ? onlyDuring(shown) : "", panelHeights.game, shot.gameZoom ?? panels.gameZoom),
      `[camera${index}][game${index}]vstack=inputs=2,${seam},fps=${fps}[stack${index}]`,
    );
  }
  const enable = (shown: Array<{ start: number; end: number }>) => shown.map((span) => `between(t,${span.start.toFixed(3)},${span.end.toFixed(3)})`).join("+");
  // The base is the speaker shot (mixed) or the first stacked layer; every other layer is laid over it while it lasts.
  let composed = mixed ? "full" : `stack${layers[0].index}`;
  const overlays = mixed ? layers : layers.slice(1);
  overlays.forEach((layer, position) => {
    const last = position === overlays.length - 1;
    const label = last ? "v" : `composed${position}`;
    const tail = last ? `,fps=${fps},format=yuv420p${subtitles}` : "";
    graph.push(`[${composed}][stack${layer.index}]${OVERLAY_SPARSE}:enable='${enable(layer.spans ?? [{ start: layer.shot.start, end: layer.shot.end }])}'${tail}[${label}]`);
    composed = label;
  });
  // Only one place (the others never show): the base is the picture.
  if (!overlays.length) graph.push(`[${composed}]fps=${fps},format=yuv420p${subtitles}[v]`);
  return graph.join(";");
}

/** Two people stacked (left one on top), each in a 1080x960 half with a thin line between, while both are useful. */
/**
 * Talking clip with several layouts: the single shot underneath, and the split screen, the wide shot and the
 * whole picture laid over it only while their segments last (see lib/video/framing/layout-plan).
 */
function layeredFollowGraph(tracking: TrackedCropFilter, subtitles: string, fps: number) {
  const W = OUTPUT_WIDTH;
  const H = OUTPUT_HEIGHT;
  const split = tracking.split?.shots.length ? tracking.split : null;
  const wide = tracking.wide?.shots.length ? tracking.wide : null;
  const full = tracking.fullShots?.length ? tracking.fullShots : [];
  const sources = ["camsrc", ...(split ? ["splittopsrc", "splitbottomsrc"] : []), ...(wide ? ["widebgsrc", "widefgsrc"] : []), ...(full.length ? ["fullbgsrc", "fullfgsrc"] : [])];
  // Each extra view is made only for the frames where it shows (see onlyDuring).
  const blurred = (input: string, output: string, spans: Array<{ start: number; end: number }>) => `[${input}]${onlyDuring(spans)},scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase,crop=${W / 4}:${H / 4},boxblur=10:2,scale=${W}:${H},setsar=1[${output}]`;
  const graph = [
    `[0:v]split=${sources.length}${sources.map((source) => `[${source}]`).join("")}`,
    `[camsrc]crop=w=${tracking.cropWidth}:h=${tracking.height}:x='${boundedCropPosition(tracking.expression, "x")}':y=0,scale=${W}:${H},setsar=1,fps=${fps}[cam]`,
  ];
  const layers: Array<{ label: string; spans: Array<{ start: number; end: number }> }> = [];
  if (split) {
    const topWidth = split.top.width ?? split.windowWidth;
    const topHeight = split.top.height ?? split.windowHeight;
    const bottomWidth = split.bottom.width ?? split.windowWidth;
    const bottomHeight = split.bottom.height ?? split.windowHeight;
    graph.push(
      `[splittopsrc]${onlyDuring(split.shots)},crop=w=${topWidth}:h=${topHeight}:x='${boundedCropPosition(split.top.x, "x")}':y='${boundedCropPosition(split.top.y, "y")}',scale=${W}:${H / 2},setsar=1,fps=${fps}[splittop]`,
      `[splitbottomsrc]${onlyDuring(split.shots)},crop=w=${bottomWidth}:h=${bottomHeight}:x='${boundedCropPosition(split.bottom.x, "x")}':y='${boundedCropPosition(split.bottom.y, "y")}',scale=${W}:${H / 2},setsar=1,fps=${fps}[splitbottom]`,
      "[splittop][splitbottom]vstack=inputs=2,drawbox=x=0:y=ih/2-3:w=iw:h=6:color=black@0.85:t=fill[splitlayer]",
    );
    layers.push({ label: "splitlayer", spans: split.shots });
  }
  if (wide) {
    graph.push(
      blurred("widebgsrc", "widebg", wide.shots),
      `[widefgsrc]${onlyDuring(wide.shots)},crop=w=${wide.cropWidth}:h=ih:x='${boundedCropPosition(wide.expression, "x")}':y=0,scale=${W}:-2,setsar=1[widefg]`,
      `[widebg][widefg]overlay=(W-w)/2:(H-h)/2,fps=${fps}[widelayer]`,
    );
    layers.push({ label: "widelayer", spans: wide.shots });
  }
  if (full.length) {
    graph.push(
      `[fullbgsrc]${onlyDuring(full)},${automaticFrameCrop(tracking)}scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase,crop=${W / 4}:${H / 4},boxblur=10:2,scale=${W}:${H},setsar=1[fullbg]`,
      `[fullfgsrc]${onlyDuring(full)},${automaticFrameCrop(tracking)}scale=${W}:${H}:force_original_aspect_ratio=decrease,setsar=1[fullfg]`,
      `[fullbg][fullfg]overlay=(W-w)/2:(H-h)/2,fps=${fps}[fulllayer]`,
    );
    layers.push({ label: "fulllayer", spans: full });
  }
  let current = "cam";
  layers.forEach((layer, index) => {
    const enable = layer.spans.map((span) => `between(t,${span.start.toFixed(3)},${span.end.toFixed(3)})`).join("+");
    const last = index === layers.length - 1;
    graph.push(`[${current}][${layer.label}]${OVERLAY_SPARSE}:enable='${enable}'${last ? finishFramed(tracking, fps, subtitles) : `[layered${index}]`}`);
    current = `layered${index}`;
  });
  return graph.join(";");
}

/**
 * "Balón de fútbol": the wide view (a nearly square crop over a blurred background, with its own calm camera) shows
 * the whole clip. `fullShots` are the moments the play does not fit it (a lost ball, a fast counter-attack): the whole
 * picture, over the same blurred background. The extra view is made only for those frames (see onlyDuring).
 */
function wideBaseGraph(tracking: TrackedCropFilter, subtitles: string, fps: number) {
  const W = OUTPUT_WIDTH;
  const H = OUTPUT_HEIGHT;
  const full = tracking.fullShots?.length ? tracking.fullShots : [];
  const sources = ["widebgsrc", "widefgsrc", ...(full.length ? ["fullbgsrc", "fullfgsrc"] : [])];
  const blurred = (input: string, output: string, spans?: Array<{ start: number; end: number }>) => `[${input}]${spans ? `${onlyDuring(spans)},` : ""}scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase,crop=${W / 4}:${H / 4},boxblur=10:2,scale=${W}:${H},setsar=1[${output}]`;
  const graph = [
    `[0:v]split=${sources.length}${sources.map((source) => `[${source}]`).join("")}`,
    blurred("widebgsrc", "widebg"),
    `[widefgsrc]crop=w=${tracking.cropWidth}:h=ih:x='${boundedCropPosition(tracking.expression, "x")}':y=0,scale=${W}:-2,setsar=1[widefg]`,
  ];
  if (!full.length) return [...graph, `[widebg][widefg]overlay=(W-w)/2:(H-h)/2${finishFramed(tracking, fps, subtitles)}`].join(";");
  const enable = full.map((span) => `between(t,${span.start.toFixed(3)},${span.end.toFixed(3)})`).join("+");
  return [
    ...graph,
    "[widebg][widefg]overlay=(W-w)/2:(H-h)/2[widelayer]",
    `[fullbgsrc]${onlyDuring(full)},${automaticFrameCrop(tracking)}scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase,crop=${W / 4}:${H / 4},boxblur=10:2,scale=${W}:${H},setsar=1[fullbg]`,
    `[fullfgsrc]${onlyDuring(full)},${automaticFrameCrop(tracking)}scale=${W}:${H}:force_original_aspect_ratio=decrease,setsar=1[fullfg]`,
    "[fullbg][fullfg]overlay=(W-w)/2:(H-h)/2[fulllayer]",
    `[widelayer][fulllayer]${OVERLAY_SPARSE}:enable='${enable}'${finishFramed(tracking, fps, subtitles)}`,
  ].join(";");
}

function splitScreenGraph(follow: TrackedCropFilter & { split: SplitPlan }, subtitles: string, duration?: number, fps = DEFAULT_FPS) {
  const W = OUTPUT_WIDTH;
  const H = OUTPUT_HEIGHT;
  const { split } = follow;
  const topWidth = split.top.width ?? split.windowWidth;
  const topHeight = split.top.height ?? split.windowHeight;
  const bottomWidth = split.bottom.width ?? split.windowWidth;
  const bottomHeight = split.bottom.height ?? split.windowHeight;
  const fixed = (value: number) => value.toFixed(3);
  const shots = [...split.shots].sort((a, b) => a.start - b.start);
  const graph = [
    "[0:v]split=3[follow][first][second]",
    `[follow]crop=w=${follow.cropWidth}:h=${follow.height}:x='${boundedCropPosition(follow.expression, "x")}':y=0,scale=${W}:${H},setsar=1,fps=${fps}[base]`,
    `[first]${onlyDuring(shots, false)},crop=w=${topWidth}:h=${topHeight}:x='${boundedCropPosition(split.top.x, "x")}':y='${boundedCropPosition(split.top.y, "y")}',scale=${W}:${H / 2},setsar=1,fps=${fps}[top]`,
    `[second]${onlyDuring(shots, false)},crop=w=${bottomWidth}:h=${bottomHeight}:x='${boundedCropPosition(split.bottom.x, "x")}':y='${boundedCropPosition(split.bottom.y, "y")}',scale=${W}:${H / 2},setsar=1,fps=${fps}[bottom]`,
    "[top][bottom]vstack=inputs=2,drawbox=x=0:y=ih/2-3:w=iw:h=6:color=black@0.85:t=fill[stack]",
  ];
  const parts: Array<{ kind: "base"; start: number; end?: number } | { kind: "split"; shot: SplitPlan["shots"][number] }> = [];
  let cursor = 0;
  for (const shot of shots) {
    const start = Math.max(cursor, shot.start);
    const end = Math.max(start, shot.end);
    if (start > cursor) parts.push({ kind: "base", start: cursor, end: start });
    if (end > start) parts.push({ kind: "split", shot: { start, end } });
    cursor = Math.max(cursor, end);
  }
  if (duration !== undefined && cursor < duration - 0.001) parts.push({ kind: "base", start: cursor, end: duration });

  const baseIndexes = parts.flatMap((part, index) => part.kind === "base" ? [index] : []);
  const splitIndexes = parts.flatMap((part, index) => part.kind === "split" ? [index] : []);
  const baseUseCount = baseIndexes.length + splitIndexes.length;
  const baseLabels = baseUseCount > 1 ? Array.from({ length: baseUseCount }, (_, index) => `basepart${index}`) : ["base"];
  const stackLabels = splitIndexes.length > 1 ? splitIndexes.map((_, index) => `splitstack${index}`) : ["stack"];
  if (baseLabels.length > 1) graph.push(`[base]split=${baseLabels.length}${baseLabels.map((label) => `[${label}]`).join("")}`);
  if (stackLabels.length > 1) graph.push(`[stack]split=${stackLabels.length}${stackLabels.map((label) => `[${label}]`).join("")}`);

  let baseIndex = 0;
  let splitIndex = 0;
  const outputLabels: string[] = [];
  parts.forEach((part, index) => {
    const output = `segment${index}`;
    outputLabels.push(`[${output}]`);
    if (part.kind === "base") {
      const input = baseLabels.length > 1 ? baseLabels[baseIndex] : "base";
      baseIndex += 1;
      const end = part.end === undefined ? "" : `:end=${fixed(part.end)}`;
      graph.push(`[${input}]trim=start=${fixed(part.start)}${end},setpts=PTS-STARTPTS,format=yuv420p[${output}]`);
      return;
    }

    const shot = part.shot;
    const start = fixed(shot.start);
    const end = fixed(shot.end);
    const duration = Math.max(0.01, shot.end - shot.start);
    // A soft, longer opacity ramp avoids a flash when the conversation briefly changes distance or speaker.
    const fade = Math.min(0.42, duration / 2);
    const fadeOutStart = Math.max(0, duration - fade);
    const baseInput = baseLabels.length > 1 ? baseLabels[baseIndex] : "base";
    baseIndex += 1;
    const stack = stackLabels[splitIndex];
    splitIndex += 1;
    const baseTurn = `turnbase${index}`;
    const splitTurn = `turnsplit${index}`;
    graph.push(`[${baseInput}]trim=start=${start}:end=${end}[${baseTurn}]`);
    graph.push(`[${stack}]trim=start=${start}:end=${end},setpts=PTS-STARTPTS,format=yuva420p,fade=t=in:st=0:d=${fixed(fade)}:alpha=1,fade=t=out:st=${fixed(fadeOutStart)}:d=${fixed(fade)}:alpha=1,setpts=PTS+${start}/TB[${splitTurn}]`);
    graph.push(`[${baseTurn}][${splitTurn}]overlay=0:0:eof_action=pass:shortest=1:repeatlast=0:enable='between(t,${start},${end})',setpts=PTS-STARTPTS,fps=${fps},format=yuv420p[${output}]`);
  });
  const joined = outputLabels.length === 1 ? outputLabels[0] : outputLabels.join("");
  const concat = outputLabels.length === 1 ? "" : `concat=n=${outputLabels.length}:v=1:a=0,`;
  graph.push(`${joined}${concat}fps=${fps},format=yuv420p${subtitles}[v]`);
  return graph.join(";");
}

/**
 * Filter graph for a 9:16 frame. Crop fills a fixed or tracked window; blur fits the whole picture over a blurred copy.
 * `inputFps`: frame rate of the source. When it is clearly higher than the output's (a 50 or 60 fps source for a 30 fps
 * clip), the frames the output drops are dropped first, before any cropping and scaling, instead of at the end: the
 * same frames are kept, with half the work.
 */
export function buildVideoFilter(layout: RenderLayout, hasVideo: boolean, subtitlesFile: string | null, tracking: TrackedCropFilter | null = null, duration?: number, manualEdit?: ManualEditSettings | null, fps = DEFAULT_FPS, inputFps: number | null = null, hookPanelHeight?: number, hookSubtitleMask?: HookSubtitleMask | null, hookBottomVideoTracking?: TrackedCropFilter | null, hookBottomVideo = false): string {
  const graph = buildGraph(layout, hasVideo, subtitlesFile, tracking, duration, manualEdit, fps, hookPanelHeight, hookSubtitleMask, hookBottomVideoTracking, hookBottomVideo);
  return hasVideo && inputFps !== null && inputFps > fps + 1 ? graph.replace("[0:v]", `[0:v]fps=${fps},`) : graph;
}

function buildGraph(layout: RenderLayout, hasVideo: boolean, subtitlesFile: string | null, tracking: TrackedCropFilter | null = null, duration?: number, manualEdit?: ManualEditSettings | null, fps = DEFAULT_FPS, hookPanelHeight?: number, hookSubtitleMask?: HookSubtitleMask | null, hookBottomVideoTracking?: TrackedCropFilter | null, hookBottomVideo = false): string {
  const W = OUTPUT_WIDTH;
  const H = OUTPUT_HEIGHT;
  const subtitles = subtitlesFile ? `,ass=${subtitlesFile}` : "";
  if (!hasVideo) return `[1:v]format=yuv420p${subtitles}[v]`;
  if (layout === "follow" && hookPanelHeight !== undefined) return hookCompositionGraph(tracking, subtitles, fps, hookPanelHeight, hookSubtitleMask, hookBottomVideoTracking, hookBottomVideo);
  if (manualEdit) return manualVideoFilter(manualEdit, subtitles, fps, duration);
  // The scoreboard goes over the finished framing (and under the captions), only while it shows in the source.
  if (tracking?.scoreboard?.spans.length && layout !== "blur") {
    const board = tracking.scoreboard;
    const base = buildGraph(layout, hasVideo, null, { ...tracking, scoreboard: null }, duration, manualEdit, fps).replace(/\[v\]$/, "[vbase]");
    const width = Math.min(Math.round((W * 0.62) / 2) * 2, Math.round((board.width * 3) / 2) * 2);
    const enable = board.spans.map((span) => `between(t,${span.start.toFixed(3)},${span.end.toFixed(3)})`).join("+");
    return [
      base,
      `[0:v]crop=w=${board.width}:h=${board.height}:x=${board.x}:y=${board.y},scale=${width}:-2:flags=lanczos,setsar=1[scoreboard]`,
      `[vbase][scoreboard]overlay=(W-w)/2:70:enable='${enable}',format=yuv420p${subtitles}[v]`,
    ].join(";");
  }
  if (layout === "kick_streamer" && tracking?.streamer) return streamerGraph(tracking, fps, subtitles);
  if (layout === "motion" && tracking?.wideBase) return wideBaseGraph(tracking, subtitles, fps);
  // "Follow the speaker" plans layouts (lib/video/framing/layout-plan); "follow the action" opens the shot on fast plays.
  if ((layout === "follow" || layout === "exterior" || layout === "motion") && tracking && (tracking.wide?.shots.length || tracking.fullShots?.length)) return layeredFollowGraph(tracking, subtitles, fps);
  if ((layout === "follow" || layout === "exterior" || layout === "motion" || layout === "kick_streamer") && tracking?.split?.shots.length) return splitScreenGraph({ ...tracking, split: tracking.split }, subtitles, duration, fps);
  if ((layout === "follow" || layout === "exterior" || layout === "motion" || layout === "kick_streamer") && tracking) {
    // Re-evaluate the crop on each frame so speaker or action tracking pans before scaling to 1080x1920.
    return `[0:v]crop=w=${tracking.cropWidth}:h=${tracking.height}:x='${boundedCropPosition(tracking.expression, "x")}':y=0,scale=${W}:${H},setsar=1${finishFramed(tracking, fps, subtitles)}`;
  }
  if (layout === "crop" && tracking) {
    // Fixed mode: one still, face-aware position per camera shot.
    return `[0:v]crop=w=${tracking.cropWidth}:h=${tracking.height}:x='${boundedCropPosition(tracking.expression, "x")}':y=0,scale=${W}:${H},setsar=1${finishFramed(tracking, fps, subtitles)}`;
  }
  if (layout === "crop" || layout === "follow" || layout === "exterior" || layout === "motion" || layout === "kick_streamer") {
    return `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${fps},format=yuv420p${subtitles}[v]`;
  }
  // A still screen with text: only the text area is shown, so it fills the width and reads bigger.
  const focus = tracking?.focus;
  const focusCrop = focus
    ? `crop=w='trunc(iw*${(focus.x2 - focus.x1).toFixed(4)}/2)*2':h='trunc(ih*${(focus.y2 - focus.y1).toFixed(4)}/2)*2':x='trunc(iw*${focus.x1.toFixed(4)})':y='trunc(ih*${focus.y1.toFixed(4)})',`
    : "";
  const automaticCrop = tracking && !focus ? automaticFrameCrop(tracking) : "";
  return [
    `[0:v]${focusCrop}${automaticCrop}split=2[bgsrc][fgsrc]`,
    `[bgsrc]scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase,crop=${W / 4}:${H / 4},boxblur=10:2,scale=${W}:${H},setsar=1[bg]`,
    `[fgsrc]scale=${W}:${H}:force_original_aspect_ratio=decrease,setsar=1[fg]`,
    `[bg][fg]overlay=(W-w)/2:(H-h)/2,fps=${fps},format=yuv420p${subtitles}[v]`,
  ].join(";");
}

/** Clip-relative seconds shown first as a flash-forward hook. */
export type TeaserSpan = { start: number; end: number };

/**
 * What marks the hook as a preview, so it does not feel like a strange cut: a quick white flash as it ends and the clip
 * begins, a short fade of the sound at both cuts (no clicks) and, optionally, a label over the picture while it plays
 * (`labelFile`: an ASS file in the work folder whose times are those of the finished video).
 */
export type TeaserCue = { flash: boolean; fades: boolean; labelFile: string | null };
/** Seconds of the flash and of the sound fades. */
export const HOOK_FLASH_SECONDS = 0.1;
export const HOOK_FADE_IN_SECONDS = 0.03;
export const HOOK_FADE_OUT_SECONDS = 0.06;

function kingLeagueAssTime(seconds: number) {
  const centiseconds = Math.max(0, Math.round(seconds * 100));
  const hours = Math.floor(centiseconds / 360000);
  const minutes = Math.floor((centiseconds % 360000) / 6000);
  const secs = Math.floor((centiseconds % 6000) / 100);
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(centiseconds % 100).padStart(2, "0")}`;
}

function kingLeagueBrandAss(duration: number, anchor: "top-left" | "top-right", hookText?: string | null) {
  const align = anchor === "top-left" ? 7 : 9;
  const x = anchor === "top-left" ? 42 : OUTPUT_WIDTH - 42;
  const cleanHook = (hookText ?? "").replace(/[{}\\\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 110);
  const hookEnd = kingLeagueAssTime(Math.min(2.8, duration));
  return [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${OUTPUT_WIDTH}`, `PlayResY: ${OUTPUT_HEIGHT}`, "WrapStyle: 2", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Brand,Arial,27,&H00FFFFFF,&H00FFFFFF,&H00101010,&H80000000,-1,0,0,0,100,100,0,0,1,2,1,7,0,0,0,1",
    "Style: CampaignHook,Arial,52,&H00FFFFFF,&H00FFFFFF,&H00101010,&HC0000000,-1,0,0,0,100,100,0,0,1,3,2,8,46,46,0,1", "",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    `Dialogue: 0,${kingLeagueAssTime(0)},${kingLeagueAssTime(duration)},Brand,,0,0,0,,{\\an${align}\\pos(${x},132)}@kingsleagueit`,
    ...(cleanHook ? [`Dialogue: 2,${kingLeagueAssTime(0)},${hookEnd},CampaignHook,,0,0,0,,{\\an8\\pos(${OUTPUT_WIDTH / 2},238)\\fad(150,180)}${cleanHook}`] : []),
    "",
  ].join("\n");
}

/** Length of the finished video: the kept spans (or the whole clip) plus the flash-forward, if any. */
export function renderedDuration(duration: number, keep?: KeepSpan[] | null, teaser?: TeaserSpan | null) {
  const main = keep?.length ? keep.reduce((total, span) => total + span.end - span.start, 0) : duration;
  return main + (teaser ? teaser.end - teaser.start : 0);
}

/** FFmpeg branch that watches the finished picture for black screens and frozen frames, with the same settings the separate review used. */
export const PICTURE_CHECK_FILTER = "fps=10,scale=180:320,blackdetect=d=0.6:pix_th=0.08,freezedetect=n=0.003:d=2.5";

export function buildRenderArgs(options: { input: string; output: string; start: number; duration: number; layout: RenderLayout; hasVideo: boolean; hasAudio?: boolean; subtitlesFile: string | null; tracking?: TrackedCropFilter | null; manualEdit?: ManualEditSettings | null; performanceProfile?: RenderPerformanceProfile; encodingPreset?: RenderEncodingSettings["preset"]; crf?: number; fps?: number; inputFps?: number | null; keep?: KeepSpan[] | null; teaser?: TeaserSpan | null; teaserCue?: TeaserCue | null; pictureFile?: string | null; hookImagePath?: string | null; hookBottomVideoPath?: string | null; hookBottomVideoStartSeconds?: number; hookBottomVideoTracking?: TrackedCropFilter | null; hookPanelHeight?: number; hookSubtitleMask?: HookSubtitleMask | null; kingLeagueLogoPath?: string | null; kingLeagueLogoAnchor?: "top-left" | "top-right"; kingLeagueBrandFile?: string | null; softColorCorrection?: boolean; preserveAudioMix?: boolean; audioNoiseReduction?: boolean; narrationFile?: string | null }) {
  const { input, output, start, duration, layout, hasVideo, hasAudio = false, subtitlesFile, tracking = null, manualEdit = null, fps = DEFAULT_FPS, inputFps = null, keep = null, teaser = null, teaserCue = null, pictureFile = null, hookImagePath = null, hookBottomVideoPath = null, hookBottomVideoStartSeconds = 0, hookBottomVideoTracking = null, hookPanelHeight, hookSubtitleMask = null, kingLeagueLogoPath = null, kingLeagueLogoAnchor = "top-left", kingLeagueBrandFile = null, softColorCorrection = false, preserveAudioMix = false, audioNoiseReduction = false, narrationFile = null } = options;
  // Framing, punch-ins and captions run on the original timeline. Cutting pauses (keep) and adding the
  // flash-forward (teaser) happen last, on the finished picture and on the audio alike, so everything stays in sync.
  const cut = keep?.length ? keepExpression(keep) : null;
  const outputDuration = renderedDuration(duration, keep, teaser);
  const videoMain = cut ? `select='${cut}',setpts=N/FRAME_RATE/TB` : "setpts=PTS-STARTPTS";
  const audioMain = cut ? `aselect='${cut}',asetpts=N/SR/TB` : "asetpts=PTS-STARTPTS";
  const normalize = "loudnorm=I=-16:TP=-1.5:LRA=11";
  const denoise = audioNoiseReduction && !preserveAudioMix ? "afftdn=nr=8:nf=-40:tn=1," : "";
  const padToEnd = `apad=whole_dur=${outputDuration.toFixed(3)}`;
  const loudness = preserveAudioMix ? padToEnd : `${denoise}${normalize},${padToEnd}`;
  // After joining the flash-forward with the clip, loudnorm (which holds back about 3 s of audio) leaves the timestamps of
  // the first seconds out of order: ~90 packets share a time and a 2.4 s hole follows. A browser plays the samples
  // one after the other and does not notice; a desktop player or a phone waits at the hole and stutters. The timestamps
  // are made again from the samples, which loudnorm keeps in the same number and order.
  const loudnessAfterJoin = preserveAudioMix ? `asetpts=N/SR/TB,${padToEnd}` : `${denoise}${normalize},asetpts=N/SR/TB,${padToEnd}`;
  let graph = buildVideoFilter(layout, hasVideo, subtitlesFile, tracking, duration, manualEdit, fps, inputFps, hookPanelHeight, hookSubtitleMask, hookBottomVideoTracking, Boolean(hookBottomVideoPath));
  // A mild, opt-in look for ordinary footage. Keep the default graph byte-for-byte unchanged and do not
  // apply it to generated backgrounds or to Hook's image/video composition (the worker also excludes those modes).
  if (softColorCorrection && hasVideo && hookPanelHeight === undefined) {
    graph = graph.replace(/\[v\]$/, "[vcolorbase];[vcolorbase]eq=brightness=0.003:contrast=1.025:saturation=1.015[v]");
  }
  if (teaser) {
    const trim = `start=${teaser.start}:end=${teaser.end}`;
    const hookSeconds = teaser.end - teaser.start;
    // The flash: the hook fades out to white and the clip fades in from white (the length of the video does not change).
    const flashOut = teaserCue?.flash ? `,fade=t=out:st=${(hookSeconds - HOOK_FLASH_SECONDS).toFixed(3)}:d=${HOOK_FLASH_SECONDS}:color=white` : "";
    const flashIn = teaserCue?.flash ? `,fade=t=in:st=0:d=${HOOK_FLASH_SECONDS}:color=white` : "";
    const joined = teaserCue?.labelFile ? `[vjoined];[vjoined]ass=${teaserCue.labelFile}[v]` : "[v]";
    graph = `${graph.replace(/\[v\]$/, "[vfull]")};[vfull]split=2[vteasersource][vmainsource];[vteasersource]trim=${trim},setpts=PTS-STARTPTS${flashOut}[vteaser];[vmainsource]${videoMain}${flashIn}[vmain];[vteaser][vmain]concat=n=2:v=1:a=0${joined}`;
    // The sound of the hook fades in and out so the two cuts make no click.
    const soundOut = teaserCue?.fades ? `,afade=t=in:d=${HOOK_FADE_IN_SECONDS},afade=t=out:st=${Math.max(0, hookSeconds - HOOK_FADE_OUT_SECONDS).toFixed(3)}:d=${HOOK_FADE_OUT_SECONDS}` : "";
    const soundIn = teaserCue?.fades ? `,afade=t=in:d=${HOOK_FADE_IN_SECONDS}` : "";
    if (hasAudio) graph += `;[0:a:0]asplit=2[ateasersource][amainsource];[ateasersource]atrim=${trim},asetpts=PTS-STARTPTS${soundOut}[ateaser];[amainsource]${audioMain}${soundIn}[amain];[ateaser][amain]concat=n=2:v=0:a=1,${loudnessAfterJoin}[a]`;
  } else if (cut) {
    graph = graph.replace(/\[v\]$/, `,${videoMain}[v]`);
  }
  if (hasVideo && kingLeagueLogoPath) {
    const logoInput = (hookImagePath || hookBottomVideoPath) && hookPanelHeight !== undefined ? 2 : 1;
    const logoX = kingLeagueLogoAnchor === "top-right" ? "W-w-42" : "42";
    graph = graph.replace(/\[v\](?=$|;)/, "[vbeforebrand]");
    graph += `;[vbeforebrand]${kingLeagueBrandFile ? "ass=king-league-brand.ass" : "null"}[vbrandbase];[${logoInput}:v]scale=220:96:force_original_aspect_ratio=decrease,format=rgba,colorchannelmixer=aa=0.94[kingleaguelogo];[vbrandbase][kingleaguelogo]overlay=x=${logoX}:y=42:shortest=1:format=auto,fps=${fps},format=yuv420p[v]`;
  }
  let narrationInputIndex: number | null = null;
  if (narrationFile) {
    narrationInputIndex = 1 + Number(layout === "follow" && hookPanelHeight !== undefined && Boolean(hookImagePath || hookBottomVideoPath)) + Number(Boolean(hasVideo && kingLeagueLogoPath)) + Number(!hasVideo);
    const voice = "[" + narrationInputIndex + ":a:0]loudnorm=I=-16:TP=-1.5:LRA=11,alimiter=limit=0.95";
    const storyAudio = hasAudio
      ? "[0:a:0]volume=0.62[storybg];" + voice + "[storyvoicefull];[storyvoicefull]asplit=2[storysidechain][storyvoice];[storybg][storysidechain]sidechaincompress=threshold=0.025:ratio=6:attack=20:release=320:makeup=1[storyduck];[storyduck][storyvoice]amix=inputs=2:duration=longest:dropout_transition=0,loudnorm=I=-16:TP=-1.5:LRA=11,alimiter=limit=0.95," + padToEnd + "[storya]"
      : voice + "," + padToEnd + "[storya]";
    graph += ";" + storyAudio;
  }
  // Black screens and frozen frames are looked for in the same pass, on a small copy of the finished picture, instead of
  // opening the finished file again afterwards. The findings are printed to `pictureFile` (see parsePictureMetadata).
  const checkPicture = Boolean(pictureFile && hasVideo);
  // (The label [v] ends the video part; with a flash-forward the audio part follows it in the same graph.)
  if (checkPicture) graph = graph.replace(/\[v\](?=$|;)/, `[vcheckmain];[vcheckmain]split=2[v][vpicture];[vpicture]${PICTURE_CHECK_FILTER},metadata=mode=print:file=${pictureFile}[vchecked]`);
  const encoding = resolveRenderEncoding(options.performanceProfile ?? "medium", availableParallelism());
  const args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-progress", "pipe:1", "-nostats"];
  // Input seeking is frame-accurate when re-encoding and avoids decoding everything before the clip.
  args.push("-ss", start.toFixed(3), "-t", duration.toFixed(3), "-threads", String(encoding.threads), "-i", input);
  if (layout === "follow" && hookPanelHeight !== undefined && hookBottomVideoPath) args.push("-ss", hookBottomVideoStartSeconds.toFixed(3), "-stream_loop", "-1", "-i", hookBottomVideoPath);
  else if (layout === "follow" && hookPanelHeight !== undefined && hookImagePath) args.push("-t", duration.toFixed(3), "-loop", "1", "-framerate", String(fps), "-i", hookImagePath);
  if (hasVideo && kingLeagueLogoPath) args.push("-t", outputDuration.toFixed(3), "-loop", "1", "-framerate", String(fps), "-i", kingLeagueLogoPath);
  if (!hasVideo) args.push("-f", "lavfi", "-t", duration.toFixed(3), "-i", `color=c=0x111214:s=${OUTPUT_WIDTH}x${OUTPUT_HEIGHT}:r=${fps}`);
  if (narrationFile) args.push("-i", narrationFile);
  const audioInGraph = Boolean((teaser && hasAudio) || narrationFile);
  const crf = Number.isInteger(options.crf) ? Math.max(14, Math.min(28, options.crf!)) : 18;
  args.push(
    // Lanczos keeps edges cleaner when a narrow landscape crop is enlarged to portrait output.
    "-sws_flags", "lanczos+accurate_rnd",
    ...(hookPanelHeight !== undefined ? ["-sn"] : []),
    "-filter_complex", graph,
    "-map", "[v]", "-map", narrationFile ? "[storya]" : audioInGraph ? "[a]" : "0:a:0?",
    // The server's CPU profiles keep CRF 18. An explicit user render preset may trade time/size for image detail.
    "-c:v", "libx264", "-threads", String(encoding.threads), "-preset", options.encodingPreset ?? encoding.preset, "-crf", String(crf), "-profile:v", "high", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
    ...(hasAudio && !audioInGraph ? ["-af", `${cut ? `${audioMain},` : preserveAudioMix ? "asetpts=PTS-STARTPTS," : ""}${loudness}`] : []),
    "-movflags", "+faststart",
    ...(layout === "follow" && hookBottomVideoPath ? ["-t", outputDuration.toFixed(3)] : []),
    output,
    ...(checkPicture ? ["-map", "[vchecked]", "-f", "null", "-"] : []),
  );
  return args;
}

export async function renderVerticalClip(options: {
  workDirectory: string;
  sourcePath: string;
  start: number;
  end: number;
  layout: RenderLayout;
  hasVideo: boolean;
  hasAudio?: boolean;
  /** Private Movie Story voiceover WAV, already stored so re-renders do not synthesize it again. */
  narrationPath?: string | null;
  performanceProfile?: RenderPerformanceProfile;
  /** Optional encoder override for a single render mode. */
  encodingPreset?: RenderEncodingSettings["preset"];
  /** User-selected quality level; validated on the render API, clamped for stored legacy settings. */
  crf?: number;
  /** Optional timeout override for a render mode whose filter graph is unusually expensive. */
  timeoutMs?: number;
  subtitles: string | null;
  tracking?: TrackedCropFilter | null;
  /** Private still image for the bottom of the Hook split-screen composition. */
  hookImagePath?: string | null;
  hookImageAspectRatio?: number | null;
  /** Private moving video for Hook's lower panel; it uses its own tracked camera and source in-point. */
  hookBottomVideoPath?: string | null;
  hookBottomVideoAspectRatio?: number | null;
  hookBottomVideoStartSeconds?: number;
  hookBottomVideoTracking?: TrackedCropFilter | null;
  /** Source-frame subtitle area to remove; available only in Hook. */
  hookSubtitleMask?: HookSubtitleMask | null;
  /** Campaign logo and Italian first-seconds hook, available only in King League Italy. */
  kingLeagueLogoPath?: string | null;
  kingLeagueLogoAnchor?: "top-left" | "top-right";
  kingLeagueHookText?: string | null;
  /** Subtle contrast/saturation adjustment, applied only to ordinary video modes. */
  softColorCorrection?: boolean;
  /** Music framing keeps the source mix instead of applying speech-oriented loudness normalization. */
  preserveAudioMix?: boolean;
  /** Mild optional denoising for voice-first clips; never combined with Music's original mix. */
  audioNoiseReduction?: boolean;
  manualEdit?: ManualEditSettings | null;
  /** Source frame rate; decides between 30 and 60 fps output (see outputFrameRate). */
  sourceFps?: number | null;
  /** Source frame rate, always: when it is higher than the output's, frames are dropped before the work (see buildVideoFilter). */
  inputFps?: number | null;
  /** Called with the black and frozen spans seen in the finished picture (null when they could not be read). */
  onPictureReview?: (review: { black: PictureProblem[]; frozen: PictureProblem[] } | null) => void;
  /** Clip-relative spans to keep when pauses and fillers are cut (see lib/clips/tighten). */
  keep?: KeepSpan[] | null;
  /** Clip-relative line shown first as a flash-forward hook. */
  teaser?: TeaserSpan | null;
  /** What marks the hook as a preview (flash, sound fades, label); `label` is the word shown over it, or null for none. */
  teaserCue?: { flash: boolean; fades: boolean; label: string | null } | null;
  onProgress?: (fraction: number) => void;
}) {
  const duration = options.end - options.start;
  const outputDuration = renderedDuration(duration, options.keep, options.teaser);
  if (!(duration > 0) || duration > 15 * 60) throw new VideoProcessingError("La duración del clip no es válida.", "invalid_clip_range");
  let subtitlesFile: string | null = null;
  if (options.subtitles) {
    // Referenced by relative name with cwd = workDirectory, which avoids filter-graph path escaping (Windows drive colons, quotes).
    subtitlesFile = "captions.ass";
    await writeFile(join(options.workDirectory, subtitlesFile), options.subtitles, "utf8");
  }
  // The label over the hook has its own subtitle file: its times are those of the finished video (the hook comes first).
  let labelFile: string | null = null;
  if (options.teaser && options.teaserCue?.label && options.hasVideo) {
    const label = withScreenLabels(null, [{ start: 0, end: options.teaser.end - options.teaser.start, text: options.teaserCue.label }], OUTPUT_WIDTH, OUTPUT_HEIGHT, 92);
    if (label) {
      labelFile = "hook.ass";
      await writeFile(join(options.workDirectory, labelFile), label, "utf8");
    }
  }
  const teaserCue = options.teaser && options.teaserCue ? { flash: options.teaserCue.flash, fades: options.teaserCue.fades, labelFile } : null;
  const kingLeagueLogoEnabled = options.hasVideo && Boolean(options.kingLeagueLogoPath);
  const kingLeagueBrandFile = kingLeagueLogoEnabled ? "king-league-brand.ass" : null;
  if (kingLeagueBrandFile) await writeFile(join(options.workDirectory, kingLeagueBrandFile), kingLeagueBrandAss(outputDuration, options.kingLeagueLogoAnchor ?? "top-left", options.kingLeagueHookText), "utf8");
  const outputName = "clip.mp4";
  let lastReported = 0;
  const pictureFile = options.onPictureReview && options.hasVideo ? "picture.txt" : null;
  const hookBottomVideoEnabled = options.layout === "follow" && Boolean(options.hookBottomVideoPath);
  const hookEnabled = options.layout === "follow" && Boolean(options.hookImagePath || options.hookBottomVideoPath);
  const hookAspectRatio = hookBottomVideoEnabled ? options.hookBottomVideoAspectRatio : options.hookImageAspectRatio;
  if (hookEnabled && !(Number.isFinite(hookAspectRatio) && (hookAspectRatio ?? 0) > 0)) throw new VideoProcessingError("El medio asociado al panel inferior de Hook no tiene una proporción válida.", "hook_panel_aspect_invalid");
  const hookPanelHeight = hookEnabled ? hookImagePanelHeight(hookAspectRatio!) : undefined;
  const args = buildRenderArgs({ input: options.sourcePath, output: outputName, start: options.start, duration, layout: options.layout, hasVideo: options.hasVideo, hasAudio: options.hasAudio, subtitlesFile, tracking: options.tracking ?? null, manualEdit: options.manualEdit ?? null, performanceProfile: options.performanceProfile, encodingPreset: options.encodingPreset, crf: options.crf, fps: outputFrameRate(options.layout, options.sourceFps, Boolean(options.manualEdit)), inputFps: options.inputFps ?? null, keep: options.keep ?? null, teaser: options.teaser ?? null, teaserCue, pictureFile, hookImagePath: hookEnabled && !hookBottomVideoEnabled ? options.hookImagePath : null, hookBottomVideoPath: hookBottomVideoEnabled ? options.hookBottomVideoPath : null, hookBottomVideoStartSeconds: options.hookBottomVideoStartSeconds, hookBottomVideoTracking: options.hookBottomVideoTracking ?? null, hookPanelHeight, hookSubtitleMask: hookEnabled ? options.hookSubtitleMask : null, kingLeagueLogoPath: kingLeagueLogoEnabled ? options.kingLeagueLogoPath : null, kingLeagueLogoAnchor: options.kingLeagueLogoAnchor, kingLeagueBrandFile, softColorCorrection: options.softColorCorrection && !hookEnabled && options.layout !== "kick_streamer" && options.layout !== "blur", preserveAudioMix: options.preserveAudioMix, audioNoiseReduction: options.audioNoiseReduction, narrationFile: options.narrationPath ?? null });
  // Windows refuses command lines over ~32,000 characters, and long clips with several camera paths reach that.
  // FFmpeg reads a long filter graph from a file instead ("-/option file" loads the option value from the file).
  const graphAt = args.indexOf("-filter_complex");
  if (graphAt >= 0 && args[graphAt + 1].length > 8_000) {
    await writeFile(join(options.workDirectory, "filter-graph.txt"), args[graphAt + 1], "utf8");
    args.splice(graphAt, 2, "-/filter_complex", "filter-graph.txt");
  }
  await run(ffmpegBinary(), args, {
    cwd: options.workDirectory,
    timeoutMs: options.timeoutMs ?? Math.max(5 * 60 * 1000, duration * 20 * 1000),
    onStdout: (chunk) => {
      const match = /out_time_us=(\d+)/.exec(chunk) ?? /out_time_ms=(\d+)/.exec(chunk);
      if (!match) return;
      const fraction = Math.min(1, Number(match[1]) / 1_000_000 / outputDuration);
      if (fraction - lastReported >= 0.1) {
        lastReported = fraction;
        options.onProgress?.(fraction);
      }
    },
  });
  if (pictureFile) {
    const text = await readFile(join(options.workDirectory, pictureFile), "utf8").catch(() => null);
    options.onPictureReview?.(text === null ? null : parsePictureMetadata(text, outputDuration));
  }
  return join(options.workDirectory, outputName);
}
