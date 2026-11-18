// A targeted second pass for speaker framing: only wide shots with speech and signs of a small or intermittently
// detected face are rescanned. The extra result is kept only when it recovers a persistent face track.

import { linkFaceTracks } from "@/lib/video/framing/av-sync";
import { faceAppearanceSimilarity, toSourceX, toSourceY, type SpeechInterval } from "@/lib/video/framing/geometry";
import { cameraMotionForFaceTracking, scanCutMarks, sceneCutMarks, type ClipScan, type ScanFace } from "./clip-scan";
import { usesHalves } from "./wide-shot-faces";

function speechSamples(scan: ClipScan, intervals: SpeechInterval[]) {
  if (intervals.length) {
    return scan.times.flatMap((time, index) => intervals.some((interval) => time >= interval.start - 0.02 && time < interval.end + 0.02) ? [index] : []);
  }
  if (!scan.voice?.length) return [] as number[];
  const sorted = scan.voice.filter((value) => value > 0).sort((a, b) => a - b);
  if (sorted.length < 8) return [] as number[];
  const floor = sorted[Math.floor(sorted.length * 0.15)];
  const typical = sorted[Math.floor(sorted.length * 0.6)];
  const threshold = floor + (typical - floor) * 0.35;
  return scan.times.flatMap((_, index) => (scan.voice?.[index] ?? 0) > threshold ? [index] : []);
}

const sourceFaceHeight = (face: ScanFace, scan: ClipScan) =>
  toSourceY(face.y2, scan.sourceWidth, scan.sourceHeight) - toSourceY(face.y1, scan.sourceWidth, scan.sourceHeight);

const sourceFaceWidth = (face: ScanFace, scan: ClipScan) =>
  toSourceX(face.x2, scan.sourceWidth, scan.sourceHeight) - toSourceX(face.x1, scan.sourceWidth, scan.sourceHeight);

/** A conservative side-view risk signal, not a claim that pose has been classified. */
function profileRiskFace(face: ScanFace, scan: ClipScan) {
  const height = sourceFaceHeight(face, scan);
  const width = sourceFaceWidth(face, scan);
  const aspect = width / Math.max(0.001, height);
  const awayFromEdge = face.x1 > 0.008 && face.x2 < 0.992;
  return awayFromEdge && height >= 0.025 && height <= 0.22
    && ((aspect <= 0.72 && face.score < 0.84) || (face.score <= 0.68 && height <= 0.16));
}

const persistentSamplesNeeded = (speechSampleCount: number) =>
  Math.max(6, Math.min(16, Math.ceil(speechSampleCount * 0.03)));

function sameShot(cuts: Array<number | null | undefined>, first: number, second: number) {
  const low = Math.min(first, second);
  const high = Math.max(first, second);
  for (let index = low + 1; index <= high; index += 1) if (cuts[index] != null) return false;
  return true;
}

/** Whether a sharper half-frame scan is worth its cost for this speaker-framing case. */
function highMotionSpeechFrames(scan: ClipScan, speech: number[], sceneMode = false) {
  const motionFrames: number[] = [];
  const dropoutFrames: number[] = [];
  const cuts = sceneMode ? sceneCutMarks(scan) : scanCutMarks(scan);
  for (const index of speech) {
    const motion = scan.motion[index];
    if (!motion || (!sceneMode && scan.jumps[index]) || cuts[index] != null) continue;
    const displacement = Math.abs(motion.dx) + Math.abs(motion.dy);
    // Camera-shift estimates are in 160x120 pixels. Ignore cuts, unreliable differences,
    // and extreme jumps that are more likely to be a cut or a bad estimate than a pan.
    if (displacement < 3 || displacement > 24 || motion.difference > 30) continue;
    motionFrames.push(index);
    const usable = (scan.faces[index] ?? []).some((face) => face.score >= 0.55 && sourceFaceHeight(face, scan) >= 0.025);
    if (!usable) dropoutFrames.push(index);
  }
  return { motionFrames, dropoutFrames };
}

export function shouldScanForDistantSpeaker(scan: ClipScan, intervals: SpeechInterval[], speakerFocused = false, sceneMode = false, profileRecovery = false) {
  if (!scan.withFaces || !usesHalves(scan.sourceWidth, scan.sourceHeight) || (scan.wideShotFaces && !profileRecovery)) return false;
  const speech = speechSamples(scan, intervals);
  if (speech.length < 6) return false;
  const speechSet = new Set(speech);
  let faceSamples = 0;
  let smallFaceSamples = 0;
  scan.faces.forEach((faces, index) => {
    if (!speechSet.has(index)) return;
    const usable = faces.filter((face) => face.score >= 0.55 && sourceFaceHeight(face, scan) >= 0.025);
    if (usable.length) faceSamples += 1;
    if (usable.some((face) => sourceFaceHeight(face, scan) <= 0.16)) smallFaceSamples += 1;
  });

  const repeatedSmallFace = smallFaceSamples >= persistentSamplesNeeded(speech.length);
  if (profileRecovery) {
    // This optional, speaker-follow-only path catches a sustained narrow/weak profile even when
    // the detector technically found a face in most speech samples.
    const cuts = sceneMode ? sceneCutMarks(scan) : scanCutMarks(scan);
    const tracks = linkFaceTracks(scan.faces, cuts, sceneMode ? cameraMotionForFaceTracking(scan, cuts, true) : undefined);
    const profileFramesByTrack = new Map<number, Set<number>>();
    scan.faces.forEach((faces, frame) => {
      if (!speechSet.has(frame)) return;
      faces.forEach((face, faceIndex) => {
        if (!profileRiskFace(face, scan)) return;
        const id = tracks[frame]?.[faceIndex];
        if (id == null) return;
        const seen = profileFramesByTrack.get(id) ?? new Set<number>();
        seen.add(frame);
        profileFramesByTrack.set(id, seen);
      });
    });
    if ([...profileFramesByTrack.values()].some((frames) => frames.size >= persistentSamplesNeeded(speech.length))) return true;
  }
  // A clip already scanned with wide-shot faces needs another pass only for the new profile refinement path.
  if (scan.wideShotFaces) return false;
  // In an explicitly selected speaker mode, poor face coverage during speech is itself a useful reason to look
  // harder. Auto framing stays conservative so a narrator or sports/action clip is not rerouted on audio alone.
  if (speakerFocused && (faceSamples / speech.length < 0.75 || repeatedSmallFace)) return true;
  if (sceneMode) {
    const { motionFrames, dropoutFrames } = highMotionSpeechFrames(scan, speech, true);
    return repeatedSmallFace
      || (motionFrames.length >= Math.max(4, Math.ceil(speech.length * 0.15))
        && dropoutFrames.length >= Math.max(3, Math.ceil(motionFrames.length * 0.25)));
  }
  return repeatedSmallFace;
}

/** Limits profile recovery to automatic/manual-free speaker-follow variants, never neighboring framing modes. */
export function isSpeakerProfileRecoveryMode(options: {
  layout?: string;
  exteriorMode?: boolean;
  manualTargetCount?: number;
  streamerMode?: boolean;
  musicMode?: boolean;
  hookMode?: boolean;
}) {
  return options.layout === "follow"
    && options.exteriorMode !== true
    && (options.manualTargetCount ?? 0) === 0
    && options.streamerMode !== true
    && options.musicMode !== true
    && options.hookMode !== true;
}

/** Candidate samples for the expensive half-frame pass. Expands only uncertain speech spans by 2 samples. */
export function speakerDetailFrames(scan: ClipScan, intervals: SpeechInterval[], sceneMode = false) {
  const speech = speechSamples(scan, intervals);
  if (speech.length < 6) return [] as number[];
  const speechSet = new Set(speech);
  const cuts = sceneMode ? sceneCutMarks(scan) : scanCutMarks(scan);
  const tracks = linkFaceTracks(scan.faces, cuts, sceneMode ? cameraMotionForFaceTracking(scan, cuts, true) : undefined);
  const profileFramesByTrack = new Map<number, Set<number>>();
  scan.faces.forEach((faces, frame) => {
    if (!speechSet.has(frame)) return;
    faces.forEach((face, faceIndex) => {
      if (!profileRiskFace(face, scan)) return;
      const id = tracks[frame]?.[faceIndex];
      if (id == null) return;
      const seen = profileFramesByTrack.get(id) ?? new Set<number>();
      seen.add(frame);
      profileFramesByTrack.set(id, seen);
    });
  });
  const persistentProfileTracks = new Set([...profileFramesByTrack]
    .filter(([, frames]) => frames.size >= persistentSamplesNeeded(speech.length))
    .map(([id]) => id));
  const uncertain = new Set<number>();
  const movingDropouts = sceneMode ? new Set(highMotionSpeechFrames(scan, speech, true).dropoutFrames) : new Set<number>();
  for (const index of speech) {
    const faces = scan.faces[index] ?? [];
    const profile = faces.some((face, faceIndex) => profileRiskFace(face, scan) && persistentProfileTracks.has(tracks[index]?.[faceIndex] ?? -1));
    const small = faces.some((face) => sourceFaceHeight(face, scan) <= 0.16);
    const weak = faces.some((face) => face.score < 0.72);
    const nearbyProfile = [-2, -1, 1, 2].some((offset) => {
      const neighbor = index + offset;
      if (!speechSet.has(neighbor) || !sameShot(cuts, index, neighbor)) return false;
      return (scan.faces[neighbor] ?? []).some((face, faceIndex) => profileRiskFace(face, scan)
        && persistentProfileTracks.has(tracks[neighbor]?.[faceIndex] ?? -1));
    });
    const movingDropout = !faces.length && movingDropouts.has(index);
    const nearbyFace = !faces.length && Array.from({ length: 16 }, (_, offset) => offset - 8)
      .some((offset) => offset !== 0 && speechSet.has(index + offset)
        && sameShot(cuts, index, index + offset)
        && (scan.faces[index + offset] ?? []).length > 0);
    if (profile || nearbyProfile || small || weak || movingDropout || nearbyFace) uncertain.add(index);
  }
  // A short dropout next to a profile candidate is part of the same recovery window.
  const selected = new Set(uncertain);
  for (const index of uncertain) for (const offset of [-2, -1, 1, 2]) {
    const neighbor = index + offset;
    if (speechSet.has(neighbor) && sameShot(cuts, index, neighbor)) selected.add(neighbor);
  }
  // If speech has broad face dropouts, inspect the speech samples themselves even when no profile anchor survived.
  if (!selected.size && speech.some((index) => !(scan.faces[index] ?? []).length)) for (const index of speech) selected.add(index);
  return [...selected].sort((a, b) => a - b);
}

function spansForSamples(scan: ClipScan, indexes: number[]) {
  if (!indexes.length) return [] as Array<{ start: number; end: number }>;
  const spans: Array<{ start: number; end: number }> = [];
  let first = indexes[0];
  let previous = first;
  for (const index of indexes.slice(1)) {
    if (index > previous + 1) {
      spans.push({ start: scan.times[first] ?? first / scan.fps, end: (scan.times[previous] ?? previous / scan.fps) + 1 / scan.fps });
      first = index;
    }
    previous = index;
  }
  spans.push({ start: scan.times[first] ?? first / scan.fps, end: (scan.times[previous] ?? previous / scan.fps) + 1 / scan.fps });
  return spans;
}

/** Internal per-span evidence used to see whether a profile, small face, dropout, or cut needs attention. */
export function speakerFaceDiagnostics(scan: ClipScan, intervals: SpeechInterval[], sceneMode = false) {
  const speech = speechSamples(scan, intervals);
  const speechSet = new Set(speech);
  const cuts = sceneMode ? sceneCutMarks(scan) : scanCutMarks(scan);
  const profile: number[] = [];
  const small: number[] = [];
  const weak: number[] = [];
  const missing: number[] = [];
  const movingDropout: number[] = [];
  scan.faces.forEach((faces, index) => {
    if (!speechSet.has(index)) return;
    if (!faces.length) missing.push(index);
    if (faces.some((face) => profileRiskFace(face, scan))) profile.push(index);
    if (faces.some((face) => sourceFaceHeight(face, scan) <= 0.16)) small.push(index);
    if (faces.some((face) => face.score < 0.72)) weak.push(index);
  });
  if (sceneMode) movingDropout.push(...highMotionSpeechFrames(scan, speech, true).dropoutFrames);
  const cutSamples = cuts.flatMap((cut, index) => cut != null && speechSet.has(index) ? [index] : []);
  return {
    speechSamples: speech.length,
    faceCoverage: speech.length ? (speech.length - missing.length) / speech.length : 0,
    profileRiskSamples: profile.length,
    profileRiskSpans: spansForSamples(scan, profile),
    smallFaceSamples: small.length,
    smallFaceSpans: spansForSamples(scan, small),
    lowConfidenceSamples: weak.length,
    lowConfidenceSpans: spansForSamples(scan, weak),
    missedFaceSamples: missing.length,
    missedFaceSpans: spansForSamples(scan, missing),
    movingCameraDropoutSamples: movingDropout.length,
    movingCameraDropoutSpans: spansForSamples(scan, movingDropout),
    cutSamples: cutSamples.length,
  };
}

function isSameDetection(first: ScanFace, second: ScanFace) {
  const firstWidth = Math.max(0, first.x2 - first.x1);
  const firstHeight = Math.max(0, first.y2 - first.y1);
  const secondWidth = Math.max(0, second.x2 - second.x1);
  const secondHeight = Math.max(0, second.y2 - second.y1);
  const firstX = (first.x1 + first.x2) / 2;
  const firstY = (first.y1 + first.y2) / 2;
  const secondX = (second.x1 + second.x2) / 2;
  const secondY = (second.y1 + second.y2) / 2;
  const distance = Math.hypot(firstX - secondX, (firstY - secondY) * 0.75);
  if (distance <= Math.max(0.018, Math.max(firstHeight, secondHeight) * 0.6)) return true;
  const intersectionWidth = Math.max(0, Math.min(first.x2, second.x2) - Math.max(first.x1, second.x1));
  const intersectionHeight = Math.max(0, Math.min(first.y2, second.y2) - Math.max(first.y1, second.y1));
  const intersection = intersectionWidth * intersectionHeight;
  const union = firstWidth * firstHeight + secondWidth * secondHeight - intersection;
  return union > 0 && intersection / union >= 0.2;
}

/** Use the detailed scan only if it adds a stable, small-face identity during speech. */
export function detailedScanImprovesSpeakerEvidence(base: ClipScan, detailed: ClipScan, intervals: SpeechInterval[], sceneMode = false, profileRecovery = false) {
  if (!detailed.withFaces || !detailed.wideShotFaces || detailed.times.length !== base.times.length) return false;
  const speech = speechSamples(detailed, intervals);
  if (speech.length < 6) return false;
  const speechSet = new Set(speech);
  const detailedCuts = sceneMode ? sceneCutMarks(detailed) : scanCutMarks(detailed);
  const tracks = linkFaceTracks(detailed.faces, detailedCuts, sceneMode ? cameraMotionForFaceTracking(detailed, detailedCuts, true) : undefined);

  if (profileRecovery) {
    const candidateFrames = new Set(speakerDetailFrames(base, intervals, sceneMode));
    const profileTrackFrames = new Map<number, Set<number>>();
    detailed.faces.forEach((faces, frame) => {
      if (!speechSet.has(frame) || !candidateFrames.has(frame)) return;
      faces.forEach((face, faceIndex) => {
        const baseFace = (base.faces[frame] ?? []).find((known) => isSameDetection(known, face));
        const profileEvidence = profileRiskFace(face, detailed) || Boolean(baseFace && profileRiskFace(baseFace, base));
        if (!profileEvidence || (baseFace && face.score < baseFace.score + 0.035)) return;
        const id = tracks[frame]?.[faceIndex];
        if (id == null) return;
        const seen = profileTrackFrames.get(id) ?? new Set<number>();
        seen.add(frame);
        profileTrackFrames.set(id, seen);
      });
    });
    const needed = persistentSamplesNeeded(speech.length);
    const sameDetailedShot = (first: number, second: number) => sameShot(detailedCuts, first, second);
    const anchored = (trackId: number, frames: Set<number>) => [...frames].some((frame) => {
      const faceIndex = tracks[frame]?.findIndex((id) => id === trackId) ?? -1;
      const face = faceIndex >= 0 ? detailed.faces[frame]?.[faceIndex] : undefined;
      if (!face) return false;
      for (let near = Math.max(0, frame - 4); near <= Math.min(base.faces.length - 1, frame + 4); near += 1) {
        if (!sameDetailedShot(frame, near)) continue;
        if ((base.faces[near] ?? []).some((known) => isSameDetection(known, face)
          || (faceAppearanceSimilarity(known.appearance, face.appearance) ?? 0) >= 0.72
            && Math.hypot((known.x1 + known.x2 - face.x1 - face.x2) / 2, (known.y1 + known.y2 - face.y1 - face.y2) / 2) <= 0.12)) return true;
      }
      return false;
    });
    if ([...profileTrackFrames].some(([id, frames]) => frames.size >= needed && anchored(id, frames))) return true;
  }

  const addedFrames = new Map<number, Set<number>>();
  detailed.faces.forEach((faces, frame) => {
    if (!speechSet.has(frame)) return;
    faces.forEach((face, faceIndex) => {
      if (face.score < 0.55 || sourceFaceHeight(face, detailed) > 0.18) return;
      if ((base.faces[frame] ?? []).some((known) => isSameDetection(known, face))) return;
      const id = tracks[frame]?.[faceIndex];
      if (id == null) return;
      const seen = addedFrames.get(id) ?? new Set<number>();
      seen.add(frame);
      addedFrames.set(id, seen);
    });
  });
  const required = persistentSamplesNeeded(speech.length);
  if ([...addedFrames.values()].some((frames) => frames.size >= required)) return true;
  if (!sceneMode) return false;

  // In Escena movida, accept detail only when it restores the same face across several
  // speech samples where camera motion caused a missing detection in the base pass.
  const { dropoutFrames } = highMotionSpeechFrames(base, speech, true);
  if (dropoutFrames.length < 3) return false;
  const dropoutSet = new Set(dropoutFrames);
  const recoveredFrames = new Map<number, Set<number>>();
  detailed.faces.forEach((faces, frame) => {
    if (!dropoutSet.has(frame)) return;
    faces.forEach((face, faceIndex) => {
      if (face.score < 0.55 || sourceFaceHeight(face, detailed) < 0.025) return;
      if ((base.faces[frame] ?? []).some((known) => isSameDetection(known, face))) return;
      const id = tracks[frame]?.[faceIndex];
      if (id == null) return;
      const seen = recoveredFrames.get(id) ?? new Set<number>();
      seen.add(frame);
      recoveredFrames.set(id, seen);
    });
  });
  const neededDropoutRecoveries = Math.max(3, Math.ceil(dropoutFrames.length * 0.5));
  return [...recoveredFrames.values()].some((frames) => frames.size >= neededDropoutRecoveries);
}
