// Finds the webcam overlay of a gameplay stream in the source video (see ./streamer-panels for the layout itself).

import { toSourceX, toSourceY } from "@/lib/video/reframe";
import { grabFrame, videoSize } from "./frames";
import { getDetector } from "./models";
import { findOverlayEdges, fitAspectInside } from "./overlay-edges";
import { CAMERA_SHARE, clampPanel, gamePanelBeside, OUTPUT_WIDTH, streamerOverlayShots, streamerPanelsFromFaces, streamerPanelHeights, type Panel, type SeenFace, type StreamerPanels } from "./streamer-panels";
import { addFacesFromHalves, halvesFrameSize, usesHalves } from "./wide-shot-faces";
import type { ClipScan } from "./clip-scan";
import { detectFaces } from "./face-detector";

/**
 * A stretch of the clip with its own webcam and game panels (clip-relative seconds): the stream changed scene and moved
 * the overlay. `changeBetween` is the last sampled second of the previous place and the first of this one: the change
 * happened somewhere in between (the render snaps it to the nearest cut of the picture).
 */
export type StreamerSegment = { start: number; end: number; camera: Panel; game: Panel; changeBetween?: { from: number; to: number } };
export type StreamerLayoutResult = { camera: Panel; game: Panel; samples: number; sourceWidth: number; sourceHeight: number; cameraShare?: number; segments?: StreamerSegment[] };

/**
 * Looks at a dozen frames of the clip for a webcam overlay. `preferred` is a face the user marked (source 0..1).
 * When the overlay changes place during the clip, `segments` lists each place with its stretch of the clip (camera and
 * game are then those of the first one); otherwise it is absent and one layout serves the whole clip.
 */
export async function planStreamerLayout(sourcePath: string, start: number, end: number, preferred?: { cx: number; cy: number }, maxFaceHeightShare = 0.22, cameraShare = CAMERA_SHARE, relaxed = false): Promise<StreamerLayoutResult | null> {
  const detector = await getDetector();
  if (!detector) return null;
  const { width, height } = await videoSize(sourcePath);
  if (width / height < 1.2) return null;
  const duration = end - start;
  const count = 12;
  const frames: SeenFace[][] = [];
  const sharpSize = halvesFrameSize(width, height);
  const grays: Uint8Array[] = [];
  // The second of each sampled frame (from the start of the clip) and its picture, to place the changes of the overlay.
  const times: number[] = [];
  const graysBySample: Array<Uint8Array | null> = [];
  for (let index = 0; index < count; index += 1) {
    const t = start + duration * ((index + 0.5) / count);
    const small = await grabFrame(sourcePath, t).catch(() => null);
    if (!small) continue;
    let faces = await detectFaces(detector, small, 0.6);
    // Webcam overlays are small: the halves of a sharper copy find faces the whole picture misses.
    const sharp = await grabFrame(sourcePath, t, sharpSize).catch(() => null);
    let gray: Uint8Array | null = null;
    if (sharp) {
      if (usesHalves(width, height)) faces = await addFacesFromHalves(detector, faces, sharp, sharpSize.width, sharpSize.height, width, height, 0.6);
      gray = grayOf(sharp);
      grays.push(gray);
    }
    times.push(t - start);
    graysBySample.push(gray);
    frames.push(faces.map((face) => {
      const left = toSourceX(face.x1, width, height) * width;
      const right = toSourceX(face.x2, width, height) * width;
      const top = toSourceY(face.y1, width, height) * height;
      const bottom = toSourceY(face.y2, width, height) * height;
      return { cx: (left + right) / 2, cy: (top + bottom) / 2, width: right - left, height: bottom - top, score: face.score };
    }));
  }
  // The webcam moved during the clip (a scene change): each place with its stretch. A face the user marked keeps the single layout.
  const shots = preferred ? null : streamerOverlayShots(frames, width, height, maxFaceHeightShare, cameraShare, relaxed);
  if (shots && shots.length >= 2) {
    const segments: StreamerSegment[] = shots.map((shot, index) => {
      const place = { camera: shot.camera, game: shot.game, face: shot.face };
      const pictures = shot.frames.map((frame) => graysBySample[frame]).filter((picture): picture is Uint8Array => picture !== null);
      const panels = pictures.length >= 3 ? fitToOverlay(place, pictures, sharpSize, width, height, cameraShare) : place;
      const previous = shots[index - 1];
      const next = shots[index + 1];
      return {
        start: previous ? (times[previous.toFrame] + times[shot.fromFrame]) / 2 : 0,
        end: next ? (times[shot.toFrame] + times[next.fromFrame]) / 2 : duration,
        camera: panels.camera,
        game: panels.game,
        ...(previous ? { changeBetween: { from: times[previous.toFrame], to: times[shot.fromFrame] } } : {}),
      };
    });
    return { camera: segments[0].camera, game: segments[0].game, samples: frames.length, sourceWidth: width, sourceHeight: height, ...(cameraShare === CAMERA_SHARE ? {} : { cameraShare }), segments };
  }
  const found = streamerPanelsFromFaces(frames, width, height, preferred ? { cx: preferred.cx * width, cy: preferred.cy * height } : undefined, maxFaceHeightShare, cameraShare, relaxed);
  if (!found) return null;
  // The overlay's borders are steady only in the frames that show the overlay (not the full-screen camera or the game alone).
  const withOverlay = graysBySample.filter((gray, index): gray is Uint8Array => gray !== null && (frames[index] ?? []).some((face) => Math.hypot(face.cx - found.face.cx, face.cy - found.face.cy) < width * 0.07));
  const edgeFrames = withOverlay.length >= 3 ? withOverlay : grays;
  const panels = edgeFrames.length >= 3 ? fitToOverlay(found, edgeFrames, sharpSize, width, height, cameraShare) : found;
  return { camera: panels.camera, game: panels.game, samples: frames.length, sourceWidth: width, sourceHeight: height, ...(cameraShare === CAMERA_SHARE ? {} : { cameraShare }) };
}

/**
 * Reuses the clip's already-computed face scan when the high-resolution overlay detector misses a GTAVI webcam.
 * Requiring a stable face near an edge avoids turning an in-game character or a full-screen camera into a fake overlay.
 */
export async function planStreamerLayoutFromScan(sourcePath: string, start: number, end: number, scan: ClipScan, maxFaceHeightShare = 0.32, cameraShare = CAMERA_SHARE): Promise<StreamerLayoutResult | null> {
  if (!scan.withFaces || scan.sourceWidth / scan.sourceHeight < 1.2) return null;
  const frames: SeenFace[][] = scan.faces.map((faces) => faces.map((face) => {
    const left = toSourceX(face.x1, scan.sourceWidth, scan.sourceHeight) * scan.sourceWidth;
    const right = toSourceX(face.x2, scan.sourceWidth, scan.sourceHeight) * scan.sourceWidth;
    const top = toSourceY(face.y1, scan.sourceWidth, scan.sourceHeight) * scan.sourceHeight;
    const bottom = toSourceY(face.y2, scan.sourceWidth, scan.sourceHeight) * scan.sourceHeight;
    return { cx: (left + right) / 2, cy: (top + bottom) / 2, width: right - left, height: bottom - top, score: face.score };
  }).filter((face) => face.cx < scan.sourceWidth * 0.4 || face.cx > scan.sourceWidth * 0.6 || face.cy < scan.sourceHeight * 0.35 || face.cy > scan.sourceHeight * 0.65));
  const found = streamerPanelsFromFaces(frames, scan.sourceWidth, scan.sourceHeight, undefined, maxFaceHeightShare, cameraShare, true);
  if (!found) return null;
  const sharpSize = halvesFrameSize(scan.sourceWidth, scan.sourceHeight);
  const grays: Uint8Array[] = [];
  const duration = end - start;
  for (let index = 0; index < 12; index += 1) {
    const time = start + duration * ((index + 0.5) / 12);
    const sharp = await grabFrame(sourcePath, time, sharpSize).catch(() => null);
    if (sharp) grays.push(grayOf(sharp));
  }
  const panels = grays.length >= 4 ? fitToOverlay(found, grays, sharpSize, scan.sourceWidth, scan.sourceHeight, cameraShare) : found;
  return { camera: panels.camera, game: panels.game, samples: frames.length, sourceWidth: scan.sourceWidth, sourceHeight: scan.sourceHeight, ...(cameraShare === CAMERA_SHARE ? {} : { cameraShare }) };
}

function grayOf(rgb: Buffer) {
  const gray = new Uint8Array(rgb.length / 3);
  for (let index = 0; index < gray.length; index += 1) gray[index] = (rgb[index * 3] * 77 + rgb[index * 3 + 1] * 150 + rgb[index * 3 + 2] * 29) >> 8;
  return gray;
}

/**
 * Shrinks the webcam panel to the borders of the overlay itself, so no strip of the game shows around the webcam,
 * and keeps the game panel clear of it. Without clear borders the face-based panels stay.
 */
function fitToOverlay(found: StreamerPanels & { face: SeenFace }, grays: Uint8Array[], sharp: { width: number; height: number }, width: number, height: number, cameraShare = CAMERA_SHARE): StreamerPanels {
  const scale = sharp.width / width;
  const { face, camera } = found;
  const faceRect = { left: (face.cx - face.width / 2) * scale, top: (face.cy - face.height / 2) * scale, right: (face.cx + face.width / 2) * scale, bottom: (face.cy + face.height / 2) * scale };
  const fallback = { left: camera.x * scale, top: camera.y * scale, right: (camera.x + camera.width) * scale, bottom: (camera.y + camera.height) * scale };
  const edges = findOverlayEdges(grays, sharp.width, sharp.height, faceRect, fallback);
  if (edges.left === fallback.left && edges.right === fallback.right && edges.top === fallback.top && edges.bottom === fallback.bottom) return found;
  // A small inset keeps the border line of the overlay out of the panel.
  const inset = 2;
  const overlay = { left: edges.left / scale + inset, top: edges.top / scale + inset, right: edges.right / scale - inset, bottom: edges.bottom / scale - inset };
  if (overlay.right - overlay.left < face.width * 1.5 || overlay.bottom - overlay.top < face.height * 1.5) return found;
  const fitted = fitAspectInside(overlay, OUTPUT_WIDTH / streamerPanelHeights(cameraShare).camera, face.cx, face.cy + face.height * 0.1);
  return {
    camera: clampPanel(fitted.left, fitted.top, fitted.right - fitted.left, fitted.bottom - fitted.top, width, height),
    game: gamePanelBeside(overlay, width, height, cameraShare),
    ...(cameraShare === CAMERA_SHARE ? {} : { cameraShare }),
  };
}
