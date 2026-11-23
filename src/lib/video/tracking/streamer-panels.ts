// Streamer layout for Kick/Twitch VODs: the streamer's webcam on top, enlarged, and the game below. A gameplay
// stream shows the webcam as a small overlay that never moves; following that face with a 9:16 strip left the face
// tiny or lost the game. Streams without an overlay (just chatting, IRL) keep the normal speaker tracking.

export const OUTPUT_WIDTH = 1080;
export const OUTPUT_HEIGHT = 1920;
/** Share of the portrait frame given to the webcam; the game gets the rest. */
export const CAMERA_SHARE = 0.4;
/** GTAVI gives the game more vertical room while keeping the webcam visible as a secondary panel. */
export const GTAVI_CAMERA_SHARE = 0.33;
/** GTAVI «Cámara pequeña, más juego»: the webcam keeps a readable face while the game gets most of the frame. */
export const GTAVI_SMALL_CAMERA_SHARE = 0.26;
/** «Charla y reacciones» puts the streamer's face first: a bigger webcam, with the reacted content smaller below. */
export const CHARLA_CAMERA_SHARE = 0.52;
export const CAMERA_PANEL_HEIGHT = Math.round((OUTPUT_HEIGHT * CAMERA_SHARE) / 2) * 2;
export const GAME_PANEL_HEIGHT = OUTPUT_HEIGHT - CAMERA_PANEL_HEIGHT;
/** The manual editor lets the creator change that share between these limits (more than that leaves one panel too flat). */
export const MIN_CAMERA_SHARE = 0.25;
export const MAX_CAMERA_SHARE = 0.55;

/** Heights (pixels, even) of the webcam and game panels for a given webcam share of the 9:16 frame. */
export function streamerPanelHeights(share: number = CAMERA_SHARE): { camera: number; game: number } {
  const bounded = Number.isFinite(share) ? Math.max(MIN_CAMERA_SHARE, Math.min(MAX_CAMERA_SHARE, share)) : CAMERA_SHARE;
  const camera = Math.round((OUTPUT_HEIGHT * bounded) / 2) * 2;
  return { camera, game: OUTPUT_HEIGHT - camera };
}

/** A rectangle of the source picture, in pixels. */
export type Panel = { x: number; y: number; width: number; height: number };
export type StreamerPanels = {
  camera: Panel;
  game: Panel;
  gameFit?: boolean;
  cameraShare?: number;
  /** GTAVI: zoom of the fitted game view towards the locked player (factor > 1; anchorY is the player's height, 0..1). */
  gameZoom?: { factor: number; anchorY: number } | null;
  /** GTAVI: a small webcam enlarged a lot is scaled with lanczos and a light sharpen. */
  cameraSharpen?: boolean;
};
/** A face seen in a sample frame, in source pixels. */
export type SeenFace = { cx: number; cy: number; width: number; height: number; /** Detector confidence, when known. */ score?: number };

/**
 * Looser rules for gameplay streams that switch scenes (webcam in a corner, full-screen camera, game alone): the webcam
 * is there only part of the clip and the person moves inside the box, so a steady corner face seen in a third of the
 * samples is the overlay. Game characters are kept out by the face score and by the side of the frame.
 */
const RELAXED = { radius: 0.07, presence: 0.3, drift: 0.07, minFrames: 3, score: 0.85, side: 0.32 };
const medianOf = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const onSide = (cx: number, sourceWidth: number) => cx < sourceWidth * RELAXED.side || cx > sourceWidth * (1 - RELAXED.side);
/** Median detector confidence of a cluster of faces; clusters without scores count as confident enough to tie. */
const clusterScore = (members: SeenFace[]) => {
  const scores = members.flatMap((member) => (member.score === undefined ? [] : [member.score]));
  return scores.length ? medianOf(scores) : 0.9;
};
const confidentFace = (members: SeenFace[]) => {
  const scores = members.flatMap((member) => (member.score === undefined ? [] : [member.score]));
  return !scores.length || medianOf(scores) >= RELAXED.score;
};

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
export const clampPanel = (x: number, y: number, width: number, height: number, sourceWidth: number, sourceHeight: number): Panel => {
  const w = Math.min(even(width), sourceWidth - (sourceWidth % 2));
  const h = Math.min(even(height), sourceHeight - (sourceHeight % 2));
  const evenDown = (value: number) => Math.max(0, Math.floor(value / 2) * 2);
  return { x: evenDown(Math.min(sourceWidth - w, x)), y: evenDown(Math.min(sourceHeight - h, y)), width: w, height: h };
};

/**
 * The webcam overlay from faces seen across the clip: a small face that appears in most frames at the same place.
 * Null when there is none (a full-frame camera, or no steady face). `preferred` is a face the user marked.
 */
export function streamerPanelsFromFaces(frames: SeenFace[][], sourceWidth: number, sourceHeight: number, preferred?: { cx: number; cy: number }, maxFaceHeightShare = 0.22, cameraShare = CAMERA_SHARE, relaxed = false): (StreamerPanels & { face: SeenFace }) | null {
  if (frames.length < 4) return null;
  type Cluster = { cx: number; cy: number; members: Array<SeenFace & { frame: number }> };
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const clusters: Cluster[] = [];
  frames.forEach((faces, frame) => {
    for (const face of faces) {
      // A webcam box can wobble a little between detector passes. Match to the nearest robust centre, and never
      // merge two faces from one frame into the same camera candidate.
      const near = clusters
        .filter((cluster) => !cluster.members.some((member) => member.frame === frame))
        .map((cluster) => ({ cluster, distance: Math.hypot(cluster.cx - face.cx, cluster.cy - face.cy) }))
        .filter((item) => item.distance < sourceWidth * (relaxed ? RELAXED.radius : 0.055))
        .sort((a, b) => a.distance - b.distance)[0]?.cluster;
      if (near) {
        near.members.push({ ...face, frame });
        near.cx = median(near.members.map((member) => member.cx));
        near.cy = median(near.members.map((member) => member.cy));
      } else clusters.push({ cx: face.cx, cy: face.cy, members: [{ ...face, frame }] });
    }
  });
  const percentile = (values: number[], share: number) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * share) - 1)];
  const candidates = clusters.map((cluster) => ({
    cluster,
    presence: new Set(cluster.members.map((member) => member.frame)).size / frames.length,
    // Ignore one or two bad detections while still rejecting a webcam that genuinely travels around the screen.
    drift: percentile(cluster.members.map((member) => Math.hypot(member.cx - cluster.cx, member.cy - cluster.cy)), 0.9) / sourceWidth,
    faceHeight: median(cluster.members.map((member) => member.height)),
  }))
    // An overlay webcam: there most of the time, does not move, and the face is small next to the whole picture.
    .filter((item) => relaxed
      ? item.presence >= RELAXED.presence && new Set(item.cluster.members.map((member) => member.frame)).size >= RELAXED.minFrames && item.drift <= RELAXED.drift
        && item.faceHeight <= sourceHeight * maxFaceHeightShare && onSide(item.cluster.cx, sourceWidth) && confidentFace(item.cluster.members)
      : item.presence >= 0.5 && item.drift <= 0.03 && item.faceHeight <= sourceHeight * maxFaceHeightShare)
    .filter((item) => !preferred || Math.hypot(item.cluster.cx - preferred.cx, item.cluster.cy - preferred.cy) < sourceWidth * 0.08)
    // Two steady "faces" in the same overlay (the real one and a poster or a mask behind it): the one the detector is
    // surer about wins, and only then the steadiest. A frozen false face must not beat a living one for being still.
    .sort((a, b) => {
      if (Math.abs(a.presence - b.presence) > 0.15) return b.presence - a.presence;
      const scoreA = clusterScore(a.cluster.members);
      const scoreB = clusterScore(b.cluster.members);
      if (Math.abs(scoreA - scoreB) > 0.04) return scoreB - scoreA;
      return b.presence - a.presence || a.drift - b.drift;
    });
  const best = candidates[0];
  if (!best) return null;

  // Webcam panel: the face about a third of the panel height, slightly above its centre.
  const cameraHeightInOutput = streamerPanelHeights(cameraShare).camera;
  const cameraAspect = OUTPUT_WIDTH / cameraHeightInOutput;
  let cameraHeight = Math.min(sourceHeight, best.faceHeight * 2.8);
  let cameraWidth = cameraHeight * cameraAspect;
  if (cameraWidth > sourceWidth) { cameraWidth = sourceWidth; cameraHeight = cameraWidth / cameraAspect; }
  const camera = clampPanel(best.cluster.cx - cameraWidth / 2, best.cluster.cy - cameraHeight * 0.45, cameraWidth, cameraHeight, sourceWidth, sourceHeight);

  const face = { cx: best.cluster.cx, cy: best.cluster.cy, width: median(best.cluster.members.map((member) => member.width)), height: best.faceHeight };
  // Until its borders are known, the overlay is taken to reach two face heights to each side.
  const game = gamePanelBeside({ left: face.cx - face.height * 2, right: face.cx + face.height * 2 }, sourceWidth, sourceHeight, cameraShare);
  return { camera, game, face, ...(cameraShare === CAMERA_SHARE ? {} : { cameraShare }) };
}

/** Game panel: full height, centred, moved sideways if the webcam overlay (its left/right in pixels) would show in it. */
export function gamePanelBeside(overlay: { left: number; right: number }, sourceWidth: number, sourceHeight: number, cameraShare = CAMERA_SHARE): Panel {
  const gameAspect = OUTPUT_WIDTH / streamerPanelHeights(cameraShare).game;
  let gameHeight = sourceHeight;
  let gameWidth = gameHeight * gameAspect;
  if (gameWidth > sourceWidth) { gameWidth = sourceWidth; gameHeight = gameWidth / gameAspect; }
  let gameX = (sourceWidth - gameWidth) / 2;
  if (overlay.right > gameX && overlay.left < gameX + gameWidth) {
    const overlayCentre = (overlay.left + overlay.right) / 2;
    gameX = overlayCentre < sourceWidth / 2 ? Math.max(gameX, overlay.right) : Math.min(gameX, overlay.left - gameWidth);
  }
  return clampPanel(gameX, (sourceHeight - gameHeight) / 2, gameWidth, gameHeight, sourceWidth, sourceHeight);
}

/**
 * GTAVI keeps more of the landscape gameplay visible in its lower panel. It expands into the largest clear side
 * beside the webcam (up to 70% of the source width); the renderer fits that landscape view over a blurred fill.
 * Normal Kick keeps the existing portrait game crop unchanged.
 */
export function gtaviGameplayPanel(camera: Panel, sourceWidth: number, sourceHeight: number, fallback: Panel): Panel {
  const gap = Math.max(8, Math.round(sourceWidth * 0.006));
  const sides = [
    { x: 0, width: Math.max(0, camera.x - gap) },
    { x: camera.x + camera.width + gap, width: Math.max(0, sourceWidth - camera.x - camera.width - gap) },
  ].filter((side) => side.width >= fallback.width * 1.08)
    .sort((a, b) => b.width - a.width);
  const side = sides[0];
  if (!side) return fallback;
  const width = Math.min(side.width, Math.floor(sourceWidth * 0.7 / 2) * 2);
  if (width < fallback.width * 1.08) return fallback;
  return clampPanel(side.x, 0, width, sourceHeight, sourceWidth, sourceHeight);
}

/** A webcam place seen during part of the clip, as frame numbers of the sampled frames (both ends included). */
export type StreamerOverlayShot = { fromFrame: number; toFrame: number; camera: Panel; game: Panel; face: SeenFace; frames: number[] };

/** The two panels of an overlay webcam whose face is `face` (same rules as streamerPanelsFromFaces). */
function panelsAround(face: SeenFace, sourceWidth: number, sourceHeight: number, cameraShare = CAMERA_SHARE): StreamerPanels {
  const cameraAspect = OUTPUT_WIDTH / streamerPanelHeights(cameraShare).camera;
  let cameraHeight = Math.min(sourceHeight, face.height * 2.8);
  let cameraWidth = cameraHeight * cameraAspect;
  if (cameraWidth > sourceWidth) { cameraWidth = sourceWidth; cameraHeight = cameraWidth / cameraAspect; }
  const camera = clampPanel(face.cx - cameraWidth / 2, face.cy - cameraHeight * 0.45, cameraWidth, cameraHeight, sourceWidth, sourceHeight);
  const game = gamePanelBeside({ left: face.cx - face.height * 2, right: face.cx + face.height * 2 }, sourceWidth, sourceHeight, cameraShare);
  return { camera, game, ...(cameraShare === CAMERA_SHARE ? {} : { cameraShare }) };
}

/**
 * A webcam overlay that changes place during the clip (the stream switched scene and the overlay moved, or the game moved
 * to another side). Each place is a steady small face seen in at least three sampled frames and well away from the others;
 * every frame takes the place it shows, and the runs of the same place are the shots. Null when there is one place or none:
 * then streamerPanelsFromFaces' single layout is the right one.
 */
export function streamerOverlayShots(frames: SeenFace[][], sourceWidth: number, sourceHeight: number, maxFaceHeightShare = 0.22, cameraShare = CAMERA_SHARE, relaxed = false): StreamerOverlayShot[] | null {
  if (frames.length < 6) return null;
  type Cluster = { cx: number; cy: number; members: Array<SeenFace & { frame: number }> };
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const clusters: Cluster[] = [];
  frames.forEach((faces, frame) => {
    for (const face of faces) {
      const near = clusters
        .filter((cluster) => !cluster.members.some((member) => member.frame === frame))
        .map((cluster) => ({ cluster, distance: Math.hypot(cluster.cx - face.cx, cluster.cy - face.cy) }))
        .filter((item) => item.distance < sourceWidth * (relaxed ? RELAXED.radius : 0.055))
        .sort((a, b) => a.distance - b.distance)[0]?.cluster;
      if (near) {
        near.members.push({ ...face, frame });
        near.cx = median(near.members.map((member) => member.cx));
        near.cy = median(near.members.map((member) => member.cy));
      } else clusters.push({ cx: face.cx, cy: face.cy, members: [{ ...face, frame }] });
    }
  });
  const percentile = (values: number[], share: number) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * share) - 1)];
  const steady = clusters
    .map((cluster) => ({
      cluster,
      frames: new Set(cluster.members.map((member) => member.frame)),
      drift: percentile(cluster.members.map((member) => Math.hypot(member.cx - cluster.cx, member.cy - cluster.cy)), 0.9) / sourceWidth,
      faceHeight: median(cluster.members.map((member) => member.height)),
    }))
    .filter((item) => item.frames.size >= 3 && item.drift <= (relaxed ? RELAXED.drift : 0.03) && item.faceHeight <= sourceHeight * maxFaceHeightShare
      && (!relaxed || (onSide(item.cluster.cx, sourceWidth) && confidentFace(item.cluster.members))))
    .sort((a, b) => b.frames.size - a.frames.size || a.drift - b.drift);
  // A real move, not one webcam seen twice: the places are well apart.
  const places: typeof steady = [];
  for (const item of steady) {
    if (places.every((place) => Math.hypot(place.cluster.cx - item.cluster.cx, place.cluster.cy - item.cluster.cy) >= sourceWidth * 0.1)) places.push(item);
  }
  if (places.length < 2) return null;

  // Each frame takes the commonest place that shows in it; frames that show none take the previous frame's place.
  const labels: number[] = frames.map((_, frame) => places.findIndex((place) => place.frames.has(frame)));
  for (let frame = 0; frame < labels.length; frame += 1) if (labels[frame] < 0 && frame > 0) labels[frame] = labels[frame - 1];
  for (let frame = labels.length - 1; frame >= 0; frame -= 1) if (labels[frame] < 0 && frame < labels.length - 1) labels[frame] = labels[frame + 1];
  if (labels.some((label) => label < 0)) return null;
  // A single odd frame between two equal ones is a bad detection, not a move.
  for (let frame = 1; frame < labels.length - 1; frame += 1) if (labels[frame] !== labels[frame - 1] && labels[frame - 1] === labels[frame + 1]) labels[frame] = labels[frame - 1];

  type Run = { from: number; to: number; label: number };
  let runs: Run[] = [];
  labels.forEach((label, frame) => {
    const last = runs[runs.length - 1];
    if (last && last.label === label) last.to = frame;
    else runs.push({ from: frame, to: frame, label });
  });
  // A place seen for a single sampled frame does not make a shot: it joins the shot before it (or the one after, at the start).
  runs = runs.reduce<Run[]>((kept, run, index) => {
    if (run.to - run.from + 1 < 2 && runs.length > 1) {
      if (kept.length) { kept[kept.length - 1].to = run.to; return kept; }
      runs[index + 1].from = run.from;
      return kept;
    }
    const last = kept[kept.length - 1];
    if (last && last.label === run.label) { last.to = run.to; return kept; }
    kept.push(run);
    return kept;
  }, []);
  if (new Set(runs.map((run) => run.label)).size < 2) return null;

  return runs.map((run) => {
    const place = places[run.label];
    const face: SeenFace = { cx: place.cluster.cx, cy: place.cluster.cy, width: median(place.cluster.members.map((member) => member.width)), height: place.faceHeight };
    return { fromFrame: run.from, toFrame: run.to, face, frames: [...place.frames].filter((frame) => frame >= run.from && frame <= run.to), ...panelsAround(face, sourceWidth, sourceHeight, cameraShare) };
  });
}
