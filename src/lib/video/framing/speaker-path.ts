// Who is speaking, and which face the camera follows from sample to sample.

import { type CutMarks, DETECT_HEIGHT, DETECT_WIDTH, faceAppearanceSimilarity, type FaceBox, type FaceObservation, type ManualFaceTarget, type SpeakerInterval, type SpeechInterval, type TrackSample } from "./geometry";
import type { SplitShot } from "./split-screen";

/** A speaker change warrants a full camera pan only after a sustained, voice/face-confirmed turn. */
export function isSustainedCameraHandoff(confirmedSeconds: number, spokenSeconds: number, minimumSeconds: number) {
  return Number.isFinite(confirmedSeconds) && Number.isFinite(spokenSeconds) && Number.isFinite(minimumSeconds)
    && minimumSeconds > 0 && confirmedSeconds >= minimumSeconds && spokenSeconds >= minimumSeconds * 0.75;
}

/**
 * How much a face's mouth moves between two grey frames (detector resolution), minus the movement of the upper face,
 * so talking scores high while nodding, turning the head or camera shake mostly cancel out.
 */
export function mouthActivity(previous: Uint8Array, current: Uint8Array, face: FaceBox, previousFace: FaceBox = face) {
  const left = face.x1 * DETECT_WIDTH;
  const top = face.y1 * DETECT_HEIGHT;
  const width = (face.x2 - face.x1) * DETECT_WIDTH;
  const height = (face.y2 - face.y1) * DETECT_HEIGHT;
  const previousLeft = previousFace.x1 * DETECT_WIDTH;
  const previousTop = previousFace.y1 * DETECT_HEIGHT;
  const previousWidth = (previousFace.x2 - previousFace.x1) * DETECT_WIDTH;
  const previousHeight = (previousFace.y2 - previousFace.y1) * DETECT_HEIGHT;
  const regionDiff = (x0: number, y0: number, x1: number, y1: number) => {
    const fromX = Math.max(0, Math.floor(x0));
    const toX = Math.min(DETECT_WIDTH, Math.ceil(x1));
    const fromY = Math.max(0, Math.floor(y0));
    const toY = Math.min(DETECT_HEIGHT, Math.ceil(y1));
    let sum = 0;
    let count = 0;
    for (let y = fromY; y < toY; y += 1) {
      for (let x = fromX; x < toX; x += 1) {
        const index = y * DETECT_WIDTH + x;
        // Align the previous face box to this one before comparing pixels. This removes much of the false
        // "mouth" activity caused by a nod, head turn, or a camera pan moving the whole face between samples.
        const relativeX = (x + 0.5 - left) / Math.max(1, width);
        const relativeY = (y + 0.5 - top) / Math.max(1, height);
        const previousX = Math.max(0, Math.min(DETECT_WIDTH - 1, Math.floor(previousLeft + relativeX * previousWidth)));
        const previousY = Math.max(0, Math.min(DETECT_HEIGHT - 1, Math.floor(previousTop + relativeY * previousHeight)));
        sum += Math.abs(current[index] - previous[previousY * DETECT_WIDTH + previousX]);
        count += 1;
      }
    }
    return count ? sum / count : 0;
  };
  // Use the central lip/jaw area instead of the full lower half of the face. That avoids scoring a beard,
  // shoulders or a moving head as speech, especially when several people stand close together.
  const mouth = regionDiff(left + width * 0.28, top + height * 0.68, left + width * 0.72, top + height * 0.94);
  const upper = regionDiff(left + width * 0.18, top + height * 0.12, left + width * 0.82, top + height * 0.48);
  return Math.max(0, mouth - 0.8 * upper);
}

/** Approximate path confidence from observed face coverage and detector scores (not identity certainty). */
export function estimateFaceTrackConfidence(samples: TrackSample[]) {
  if (!samples.length) return 0;
  const observed = samples.filter((sample) => sample.confidence != null && Number.isFinite(sample.confidence));
  if (!observed.length) return 0;
  const coverage = observed.length / samples.length;
  const meanScore = observed.reduce((sum, sample) => sum + Math.max(0, Math.min(1, sample.confidence!)), 0) / observed.length;
  return Math.round(100 * coverage * (0.55 + 0.45 * meanScore));
}

/** Maps transcript speech timestamps to analysis samples, merging natural word gaps and small timing jitter. */
function speechSamples(times: number[], intervals: SpeechInterval[]) {
  const valid = intervals
    .filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start)
    .map((item) => ({ start: Math.max(0, item.start - 0.14), end: item.end + 0.14 }))
    .sort((a, b) => a.start - b.start);
  if (!valid.length) return null;
  const merged: SpeechInterval[] = [];
  for (const interval of valid) {
    const previous = merged[merged.length - 1];
    if (previous && interval.start <= previous.end + 0.12) previous.end = Math.max(previous.end, interval.end);
    else merged.push({ ...interval });
  }
  let cursor = 0;
  return times.map((time) => {
    while (cursor < merged.length && merged[cursor].end < time) cursor += 1;
    return cursor < merged.length && merged[cursor].start <= time;
  });
}

/**
 * Keeps borderline face detections only when the same face is also seen close in time and space.
 * This recovers real faces that turn away or move while rejecting isolated low-confidence hits.
 */
export function retainStableFaceObservations(frames: FaceObservation[][], strongScore = 0.67, radius = 2, cuts: CutMarks = []): FaceObservation[][] {
  const shotAt: number[] = [];
  frames.forEach((_, index) => { shotAt[index] = index === 0 ? 0 : shotAt[index - 1] + (cuts[index] != null ? 1 : 0); });
  return frames.map((faces, frameIndex) => faces.filter((face) => {
    if (face.score >= strongScore) return true;
    const cx = (face.x1 + face.x2) / 2;
    const cy = (face.y1 + face.y2) / 2;
    const width = face.x2 - face.x1;
    for (let index = Math.max(0, frameIndex - radius); index <= Math.min(frames.length - 1, frameIndex + radius); index += 1) {
      if (index === frameIndex || shotAt[index] !== shotAt[frameIndex]) continue;
      const gap = Math.abs(index - frameIndex);
      if (frames[index].some((other) => {
        const otherWidth = other.x2 - other.x1;
        const sizeRatio = Math.min(width, otherWidth) / Math.max(width, otherWidth);
        return sizeRatio >= 0.4
          && Math.hypot(cx - (other.x1 + other.x2) / 2, (cy - (other.y1 + other.y2) / 2) * 0.75) <= 0.1 + gap * 0.012;
      })) return true;
    }
    return false;
  }));
}

/**
 * Confirms visible speaker turns and keeps a stable lead within each camera shot. A sustained contribution can
 * hand leadership to the other person; meaningful replies are reserved for split-screen while the lead holds.
 * When speech cannot be identified, the crop holds the last reliable face and then returns to the source centre.
 */
export function chooseSpeakerPath(frames: FaceObservation[][], times: number[], cuts: CutMarks = [], options: { speakers?: SpeakerInterval[]; speechIntervals?: SpeechInterval[]; primarySpeaker?: string | null; manualTarget?: ManualFaceTarget; manualTargets?: ManualFaceTarget[]; visualOtherTurns?: SplitShot[]; speakerFollowTurns?: SplitShot[]; sceneFastHandoffs?: SplitShot[]; activeSpeakerFollows?: boolean; adaptiveSpeakerTurns?: boolean; adaptiveMultiParticipant?: boolean; protectDistantSpeaker?: boolean; musicMode?: boolean; cameraMotion?: Array<{ dx: number; dy: number } | null>; reidentifyAcrossCuts?: boolean; sceneFastSpeakerHandoffs?: boolean; minimumActiveTurn?: number; minimumLeadTurn?: number; minimumCameraHandoffSeconds?: number; leadWindowSeconds?: number; minimumLeadShare?: number; holdOcclusionSeconds?: number } = {}): TrackSample[] {
  type Track = { centers: Array<number | null>; centersY: Array<number | null>; lefts: Array<number | null>; rights: Array<number | null>; activity: Array<number | null>; voiceSync: Array<number | null>; musicSinger: boolean[]; area: Array<number | null>; quality: Array<number | null>; appearance: number[] | null; lastCenterX: number; lastCenterY: number; lastWidth: number; velocityX: number; velocityY: number; lastSeen: number };
  const sampleInterval = times.length > 1 ? (times[times.length - 1] - times[0]) / (times.length - 1) : 0.2;
  // Keep the same person linked through brief turns, occlusions, and missed detections.
  const maxTrackGap = Math.max(10, Math.ceil(5 / Math.max(0.05, sampleInterval)));
  const tracks: Track[] = [];
  const shotAt: number[] = [];
  let shot = 0;
  const center = (face: FaceBox) => (face.x1 + face.x2) / 2;
  const centerY = (face: FaceBox) => (face.y1 + face.y2) / 2;
  const cameraShiftBetween = (from: number, to: number) => {
    if (!options.cameraMotion || to <= from) return { dx: 0, dy: 0 };
    let dx = 0;
    let dy = 0;
    let valid = 0;
    let total = 0;
    for (let index = from + 1; index <= to; index += 1) {
      if (cuts[index] != null) continue;
      total += 1;
      const shift = options.cameraMotion[index];
      if (!shift || !Number.isFinite(shift.dx) || !Number.isFinite(shift.dy)) continue;
      dx += shift.dx;
      dy += shift.dy;
      valid += 1;
    }
    // Do not extrapolate from a partial, uncertain motion trail across a long detection gap.
    return total > 0 && valid / total < 0.6 ? { dx: 0, dy: 0 } : { dx, dy };
  };
  // A camera cut ends every track: a person in the new shot is not whoever stood at that spot in the previous one.
  let firstAfterCut = 0;
  frames.forEach((faces, frameIndex) => {
    if (cuts[frameIndex] != null) { firstAfterCut = frameIndex; shot += 1; }
    shotAt[frameIndex] = shot;
    const taken = new Set<Track>();
    for (const face of [...faces].sort((a, b) => (b.x2 - b.x1) - (a.x2 - a.x1))) {
      const faceX = center(face);
      const faceY = centerY(face);
      const faceWidth = face.x2 - face.x1;
      const match = tracks.map((track) => {
        const gap = frameIndex - track.lastSeen;
        const reach = Math.min(0.22, 0.1 + gap * 0.012);
        const sizeRatio = Math.min(track.lastWidth, faceWidth) / Math.max(track.lastWidth, faceWidth);
        const cameraShift = cameraShiftBetween(track.lastSeen, frameIndex);
        const predictedX = track.lastCenterX + cameraShift.dx + Math.max(-reach * 0.55, Math.min(reach * 0.55, track.velocityX * gap));
        const predictedY = track.lastCenterY + cameraShift.dy + Math.max(-reach * 0.55, Math.min(reach * 0.55, track.velocityY * gap));
        const predicted = Math.hypot(predictedX - faceX, (predictedY - faceY) * 0.75);
        const previous = Math.hypot(track.lastCenterX + cameraShift.dx - faceX, (track.lastCenterY + cameraShift.dy - faceY) * 0.75);
        const appearance = faceAppearanceSimilarity(track.appearance, face.appearance);
        const appearanceReacquired = gap >= 3 && appearance !== null && appearance >= 0.78
          && sizeRatio >= 0.32 && predicted <= 0.65;
        // After a longer gap, position alone can swap two people who crossed.
        // When both signatures exist and disagree, prefer a new track over a false identity link.
        const appearanceConflict = gap >= 3 && appearance !== null && appearance < 0.55;
        return {
          track,
          valid: !taken.has(track) && track.lastSeen >= firstAfterCut && gap <= maxTrackGap
            && ((!appearanceConflict && sizeRatio >= 0.4 && predicted <= reach * 1.15 && previous <= reach * 1.5) || appearanceReacquired),
          distance: predicted * 0.75 + previous * 0.25 + (1 - sizeRatio) * 0.035 + (appearance === null ? 0 : (1 - appearance) * 0.45),
        };
      }).filter((candidate) => candidate.valid).sort((a, b) => a.distance - b.distance)[0]?.track;
      const track = match ?? { centers: [], centersY: [], lefts: [], rights: [], activity: [], voiceSync: [], musicSinger: [], area: [], quality: [], appearance: null, lastCenterX: faceX, lastCenterY: faceY, lastWidth: faceWidth, velocityX: 0, velocityY: 0, lastSeen: frameIndex };
      if (!match) tracks.push(track);
      taken.add(track);
      if (match) {
        const gap = Math.max(1, frameIndex - track.lastSeen);
        const cameraShift = cameraShiftBetween(track.lastSeen, frameIndex);
        const observedVelocityX = (faceX - track.lastCenterX - cameraShift.dx) / gap;
        const observedVelocityY = (faceY - track.lastCenterY - cameraShift.dy) / gap;
        track.velocityX = Math.max(-0.04, Math.min(0.04, track.velocityX * 0.35 + observedVelocityX * 0.65));
        track.velocityY = Math.max(-0.04, Math.min(0.04, track.velocityY * 0.35 + observedVelocityY * 0.65));
      }
      track.centers[frameIndex] = faceX;
      track.centersY[frameIndex] = faceY;
      track.lefts[frameIndex] = face.x1;
      track.rights[frameIndex] = face.x2;
      track.activity[frameIndex] = face.activity;
      track.voiceSync[frameIndex] = face.voiceSync ?? 1;
      track.musicSinger[frameIndex] = face.musicSinger === true;
      track.area[frameIndex] = (face.x2 - face.x1) * (face.y2 - face.y1);
      track.quality[frameIndex] = face.score;
      if (face.appearance?.length) {
        track.appearance = track.appearance?.length === face.appearance.length
          ? track.appearance.map((value, index) => value * 0.82 + face.appearance![index] * 0.18)
          : [...face.appearance];
      }
      track.lastCenterX = faceX;
      track.lastCenterY = faceY;
      track.lastWidth = faceWidth;
      track.lastSeen = frameIndex;
    }
  });
  const trackProminence = new Map<Track, number>();
  for (const track of tracks) {
    const areas = track.area.filter((area): area is number => area != null);
    trackProminence.set(track, areas.length ? areas.reduce((sum, area) => sum + area, 0) / areas.length : 0);
  }
  // Mouth motion is noisy frame to frame: smiles, swallowing and reactions can look like a syllable.
  // Average across a quarter second before allowing it to influence the speaker decision.
  const window = Math.max(1, Math.round(0.24 / Math.max(0.05, sampleInterval)));
  const minTalkingActivity = 4.2;
  // In normal speaker-follow only, synchronized lips can rescue a quiet distant speaker; unconfirmed small faces
  // retain the higher mouth-motion threshold used by the other framing modes.
  const activityThreshold = (track: Track, index: number) => options.protectDistantSpeaker && (track.voiceSync[index] ?? 1) >= 1.2
    ? minTalkingActivity * 0.75
    : minTalkingActivity;
  const speechMask = speechSamples(times, options.speechIntervals ?? []);
  const isSpeech = (index: number) => !speechMask || speechMask[index];
  const average = (track: Track, values: Array<number | null>, index: number) => {
    let sum = 0;
    let count = 0;
    for (let k = Math.max(0, index - window); k <= Math.min(frames.length - 1, index + window); k += 1) {
      if (!isSpeech(k)) continue;
      const value = values[k];
      if (value !== undefined && value !== null) { sum += value; count += 1; }
    }
    return count ? sum / count : 0;
  };
  const edgeReliability = (track: Track, index: number) => {
    const left = track.lefts[index];
    const right = track.rights[index];
    if (left == null || right == null) return 1;
    const margin = Math.min(left, 1 - right);
    // Faces clipped at the very edge are often bystanders or partial detections. Keep them as a fallback,
    // but require stronger evidence before their head motion can outweigh a clearly framed speaker.
    if (margin < 0.025) return 0.2;
    if (margin < 0.06) return 0.4;
    if (margin < 0.08) return 0.65;
    return 1;
  };
  const faceQuality = (track: Track, index: number) => track.quality[index] ?? 0;
  const score = (track: Track, index: number) => isSpeech(index)
    ? average(track, track.activity, index) * edgeReliability(track, index) * (0.75 + faceQuality(track, index) * 0.25)
    : 0;
  const prominence = (track: Track, index: number) => average(track, track.area, index);
  const present = (track: Track, index: number) => track.centers[index] !== undefined && track.centers[index] !== null;
  const recentProminence = (track: Track, index: number, seconds: number) => {
    const from = Math.max(0, index - Math.ceil(seconds / Math.max(0.05, sampleInterval)));
    let sum = 0;
    let count = 0;
    for (let sample = from; sample <= index; sample += 1) {
      if (shotAt[sample] !== shotAt[index] || !present(track, sample)) continue;
      const value = track.area[sample];
      if (value == null) continue;
      sum += value;
      count += 1;
    }
    return count ? sum / count : 0;
  };
  const locallyStable = (track: Track, index: number) => {
    const from = Math.max(0, index - window);
    const to = Math.min(frames.length - 1, index + window);
    let visible = 0;
    for (let sample = from; sample <= to; sample += 1) if (present(track, sample)) visible += 1;
    return visible >= Math.min(3, to - from + 1);
  };
  const clearlyVisible = (track: Track, index: number) => faceQuality(track, index) >= 0.67
    && edgeReliability(track, index) >= 0.65
    && locallyStable(track, index);
  let heldCenter: number | null = null;
  const speakerIntervals = [...(options.speakers ?? [])].filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end >= item.start)
    .sort((a, b) => a.start - b.start);
  const activeSpeakers: Array<SpeakerInterval | undefined> = [];
  let speakerCursor = 0;
  let overlappingSpeakers: SpeakerInterval[] = [];
  for (let index = 0; index < times.length; index += 1) {
    const at = times[index];
    while (speakerCursor < speakerIntervals.length && speakerIntervals[speakerCursor].start <= at) overlappingSpeakers.push(speakerIntervals[speakerCursor++]);
    overlappingSpeakers = overlappingSpeakers.filter((item) => item.end >= at);
    activeSpeakers[index] = overlappingSpeakers[overlappingSpeakers.length - 1];
  }
  const hasMultipleDiarizedSpeakers = new Set(speakerIntervals.map((item) => item.speaker)).size >= 2;
  // A single diarization label across a multi-person shot cannot identify which face is speaking. In
  // Normal follow, use visible evidence instead of pinning that one label to whichever face moved most.
  // Escena movida and other callers keep their established diarization mapping.
  const useDiarizedFaceMapping = hasMultipleDiarizedSpeakers || !options.adaptiveMultiParticipant
    || options.sceneFastSpeakerHandoffs === true || options.musicMode === true || options.reidentifyAcrossCuts === true;
  // Audio diarization is useful only when lip motion clearly identifies a visible track in the same camera shot.
  // Voiceovers and off-screen speakers therefore fall back to the visual tracker instead of picking a random face.
  type SpeakerEvidence = { sum: number; count: number; values: number[]; activeCount: number; visibleCount: number };
  const speakerScores = new Map<string, Map<Track, SpeakerEvidence>>();
  for (let index = 0; index < frames.length; index += 1) {
    const segment = activeSpeakers[index];
    if (!segment) continue;
    // Timed diarization segments can include leading/trailing silence. In speaker-follow, do not
    // associate that padding with a face: a listener may laugh or react after the labelled turn.
    // Other framing modes keep their established mapping unless they opt into adaptive speaker turns.
    if (options.adaptiveSpeakerTurns && !isSpeech(index)) continue;
    const key = `${shotAt[index]}:${segment.speaker}`;
    let byTrack = speakerScores.get(key);
    if (!byTrack) { byTrack = new Map(); speakerScores.set(key, byTrack); }
    for (const track of tracks) {
      const activity = track.activity[index];
      if (!present(track, index) || activity === undefined || activity === null) continue;
      const total = byTrack.get(track) ?? { sum: 0, count: 0, values: [], activeCount: 0, visibleCount: 0 };
      total.sum += activity;
      total.count += 1;
      total.values.push(activity);
      total.visibleCount += 1;
      if (activity >= minTalkingActivity) total.activeCount += 1;
      byTrack.set(track, total);
    }
  }
  const speakerTracks = new Map<string, Track>();
  for (const [key, values] of speakerScores) {
    const ranked = [...values.entries()].filter(([, value]) => value.count >= 2)
      .map(([track, value]) => {
        const ordered = value.values.slice().sort((a, b) => a - b);
        const percentile60 = ordered[Math.floor((ordered.length - 1) * 0.6)] ?? 0;
        return {
          track,
          // A trimmed activity estimate limits the effect of a listener opening their mouth for a
          // few samples while preserving a real speaker whose mouth naturally closes between words.
          robustActivity: (value.sum / value.count) * 0.45 + percentile60 * 0.55,
          activeShare: value.visibleCount ? value.activeCount / value.visibleCount : 0,
        };
      })
      .sort((a, b) => b.robustActivity - a.robustActivity || b.activeShare - a.activeShare);
    const [best, second] = ranked;
    // A diarization label is only useful after it is anchored to a face with a clear, sustained
    // visual advantage. A listener's isolated lip motion must not become the identity for an
    // entire utterance and force the crop to the wrong side of the frame.
    const averageLead = !second || (best.robustActivity >= second.robustActivity * 1.25 && best.robustActivity - second.robustActivity >= 1.35);
    const shareLead = !second || (best.activeShare >= second.activeShare + 0.22 && best.activeShare >= 0.45);
    if (best && best.robustActivity >= minTalkingActivity * 0.9 && (averageLead || shareLead)) speakerTracks.set(key, best.track);
  }

  // Whisper transcripts often have no diarization. In that case estimate the main visible speaker from
  // accumulated mouth activity per camera shot, so a large listener cannot win just by occupying more pixels.
  const tracksByShot = new Map<number, Track[]>();
  for (const track of tracks) {
    const firstIndex = track.centers.findIndex((value) => value !== undefined && value !== null);
    if (firstIndex < 0) continue;
    const id = shotAt[firstIndex];
    const candidates = tracksByShot.get(id) ?? [];
    candidates.push(track);
    tracksByShot.set(id, candidates);
  }
  const visualPrimaryByShot = new Map<number, Track>();
  const sampleSeconds = Math.max(0.05, sampleInterval);
  const centrality = (track: Track, index: number) => Math.max(0.25, 1 - Math.abs((track.centers[index] ?? 0.5) - 0.5) * 1.5);
  const speakerLabelAt = (time: number) => speakerIntervals.filter((item) => item.start <= time && item.end >= time).at(-1)?.speaker ?? null;
  let previousConfirmedLeader: Track | null = null;
  let previousShotLabel: string | null = null;
  let recentConfirmedMusicSingers: Array<{ appearance: number[]; at: number }> = [];
  for (const [shotId, candidates] of [...tracksByShot].sort(([first], [second]) => first - second)) {
    const shotStart = shotAt.findIndex((id) => id === shotId);
    const currentShotLabel = shotStart >= 0 ? speakerLabelAt(times[shotStart]) : null;
    const sameDiarizedSpeaker = Boolean(currentShotLabel && previousShotLabel && currentShotLabel === previousShotLabel);
    const evidence = candidates.map((track) => {
      let activeSamples = 0;
      let weightedActivity = 0;
      let strongSyncSamples = 0;
      let activeActivityTotal = 0;
      let visibleSamples = 0;
      let totalProminence = 0;
      let totalCentrality = 0;
      for (let index = 0; index < times.length; index += 1) {
        if (shotAt[index] !== shotId || !present(track, index)) continue;
        visibleSamples += 1;
        totalProminence += prominence(track, index);
        totalCentrality += centrality(track, index);
        if (!isSpeech(index)) continue;
        const activity = score(track, index);
        if (activity < activityThreshold(track, index) || faceQuality(track, index) < 0.6 || edgeReliability(track, index) < 0.65) continue;
        const largestFace = Math.max(0, ...candidates.filter((candidate) => present(candidate, index)).map((candidate) => prominence(candidate, index)));
        const relativeSize = largestFace > 0 ? Math.sqrt(prominence(track, index) / largestFace) : 0;
        activeSamples += 1;
        activeActivityTotal += activity;
        if ((track.voiceSync[index] ?? 1) >= 1.2) strongSyncSamples += 1;
        // Prefer the foreground face over small faces in the background; a central camera operator should not
        // outweigh the visibly larger person carrying the conversation.
        // Foreground size is a tie-breaker, not a multiplier that lets a smaller guest's movement
        // outweigh several seconds of speech from the main face.
        // The talking signal is the primary criterion. Face size only breaks close ties; using it as a
        // multiplier makes a silent foreground guest defeat the person actually carrying the conversation.
        weightedActivity += (Math.max(0, activity - minTalkingActivity) + 1) * (0.9 + 0.1 * relativeSize) * (0.9 + 0.1 * centrality(track, index));
      }
      return {
        track,
        musicSingerSamples: track.musicSinger.filter(Boolean).length,
        activeSeconds: activeSamples * sampleSeconds,
        strongSyncSeconds: strongSyncSamples * sampleSeconds,
        averageActiveActivity: activeSamples ? activeActivityTotal / activeSamples : 0,
        weightedActivity,
        averageProminence: visibleSamples ? totalProminence / visibleSamples : 0,
        averageCentrality: visibleSamples ? totalCentrality / visibleSamples : 0,
      };
    }).sort((a, b) => b.weightedActivity - a.weightedActivity || b.activeSeconds - a.activeSeconds);
    const mostActive = evidence[0];
    const runnerUp = evidence[1];
    const mostProminent = [...evidence].sort((a, b) => b.averageProminence - a.averageProminence || b.averageCentrality - a.averageCentrality)[0];
    const activeFaceScale = mostActive && mostProminent
      ? Math.sqrt(mostActive.averageProminence / Math.max(mostProminent.averageProminence, 1e-6))
      : 0;
    // Mouth motion on a tiny background face is noisy at 320x240. Keep the sustained foreground face as
    // the shot anchor unless the smaller face is also clearly sized as a real conversational subject.
    // A real secondary speaker may be a little smaller than the listener or foreground face. Sustained
    // mouth activity, clean bounds and face confidence can establish the speaker without requiring equal size.
    // A little mouth motion is not enough to replace the composed lead: listeners also move their
    // mouths, drink, smile, or react. Require a sustained and clearly stronger signal before using it.
    const activityClearlyDominates = !runnerUp
      || mostActive.weightedActivity >= runnerUp.weightedActivity * 1.05;
    // A small face may replace the foreground anchor only with voice/lip agreement or stronger sustained speech.
    const smallFaceHasSpeakerEvidence = mostActive && (
      (mostActive.strongSyncSeconds >= 0.75 && mostActive.activeSeconds >= 1.0)
      || (mostActive.activeSeconds >= 1.5
        && mostActive.averageActiveActivity >= minTalkingActivity * 1.45
        && (!runnerUp || mostActive.weightedActivity >= runnerUp.weightedActivity * 1.3))
    );
    const directConfirmedSinger = options.musicMode
      ? [...evidence].filter((item) => item.musicSingerSamples > 0)
        .sort((a, b) => b.musicSingerSamples - a.musicSingerSamples || b.strongSyncSeconds - a.strongSyncSeconds || b.weightedActivity - a.weightedActivity)[0]
      : undefined;
    let continuedSinger = directConfirmedSinger;
    const shotTime = shotStart >= 0 ? times[shotStart] : 0;
    if (options.musicMode && !directConfirmedSinger) {
      // Short music-video inserts often end before lip sync can gather enough samples. Carry an already
      // confirmed singer into that shot only when its coarse appearance match is exceptionally clear,
      // the face is visibly active, and no competing face has a similar match.
      recentConfirmedMusicSingers = recentConfirmedMusicSingers.filter((reference) => shotTime >= reference.at && shotTime - reference.at <= 2.5);
      const references = recentConfirmedMusicSingers;
      const continuations = evidence.filter((item) => item.musicSingerSamples === 0
        && item.activeSeconds >= sampleSeconds * 2
        && item.averageActiveActivity >= minTalkingActivity * 0.9
        && item.track.appearance?.length)
        .map((item) => ({
          ...item,
          similarity: Math.max(0, ...references.map((reference) => faceAppearanceSimilarity(reference.appearance, item.track.appearance) ?? 0)),
        }))
        .sort((a, b) => b.similarity - a.similarity || b.weightedActivity - a.weightedActivity);
      const [bestContinuation, runnerUpContinuation] = continuations;
      if (bestContinuation && bestContinuation.similarity >= 0.94
        && (!runnerUpContinuation || bestContinuation.similarity - runnerUpContinuation.similarity >= 0.08)) {
        for (let index = shotStart; index < times.length && shotAt[index] === shotId; index += 1) {
          if (present(bestContinuation.track, index)) bestContinuation.track.musicSinger[index] = true;
        }
        bestContinuation.musicSingerSamples = bestContinuation.track.musicSinger.filter(Boolean).length;
        continuedSinger = bestContinuation;
      }
    }
    const directSingerAppearance = directConfirmedSinger?.track.appearance;
    if (options.musicMode && directSingerAppearance?.length && directConfirmedSinger) {
      const appearance = [...directSingerAppearance];
      const existingReference = recentConfirmedMusicSingers.find((reference) => (faceAppearanceSimilarity(reference.appearance, appearance) ?? 0) >= 0.94);
      if (existingReference) {
        existingReference.appearance = appearance;
        existingReference.at = times[directConfirmedSinger.track.lastSeen] ?? shotTime;
      } else recentConfirmedMusicSingers.push({ appearance, at: times[directConfirmedSinger.track.lastSeen] ?? shotTime });
      recentConfirmedMusicSingers = recentConfirmedMusicSingers.slice(-6);
    }
    const confirmedSinger = options.musicMode ? continuedSinger : undefined;
    let primary = options.musicMode
      ? confirmedSinger?.track ?? null
      : mostActive && mostActive.activeSeconds >= 0.75 && activeFaceScale >= 0.30 && activityClearlyDominates
        && (!options.protectDistantSpeaker || activeFaceScale >= 0.55 || smallFaceHasSpeakerEvidence)
        ? mostActive.track
        : mostProminent?.track;
    // Across a camera cut, positions are unrelated. Re-identify only when appearance is clear and
    // the returning face is itself confirmed speaking; a matching diarization label is extra evidence.
    // This is a tie-break for the busy-scene mode, never a reason to ignore a clearly stronger speaker.
    if (options.reidentifyAcrossCuts && previousConfirmedLeader && shotStart > 0) {
      const matches = evidence.map((item) => ({
        ...item,
        similarity: faceAppearanceSimilarity(previousConfirmedLeader!.appearance, item.track.appearance),
      })).filter((item) => item.similarity !== null
        && item.similarity >= (sameDiarizedSpeaker ? 0.72 : 0.84)
        && (!options.musicMode || item.musicSingerSamples > 0)
        && item.activeSeconds >= (sameDiarizedSpeaker ? 0.75 : 0.75)
        && (sameDiarizedSpeaker || item.strongSyncSeconds >= 0.5))
        .sort((a, b) => b.similarity! - a.similarity! || b.weightedActivity - a.weightedActivity);
      const [match, runnerUpMatch] = matches;
      const identityIsClear = Boolean(match) && (!runnerUpMatch || match.similarity! - runnerUpMatch.similarity! >= 0.08);
      const activityIsPlausible = Boolean(match) && match.weightedActivity >= (mostActive?.weightedActivity ?? 0) * 0.75;
      if (match && identityIsClear && activityIsPlausible) {
        primary = match.track;
        if (sameDiarizedSpeaker && currentShotLabel) speakerTracks.set(`${shotId}:${currentShotLabel}`, match.track);
      }
    }
    if (primary) visualPrimaryByShot.set(shotId, primary);
    const primaryEvidence = evidence.find((item) => item.track === primary);
    previousConfirmedLeader = primaryEvidence && primaryEvidence.activeSeconds >= 0.75 ? primary : null;
    previousShotLabel = currentShotLabel;
  }

  // Anchor Normal follow to the first stable subject in each camera shot. Choosing a "primary" by
  // activity over the whole shot lets a later reply or reaction become the anchor retroactively,
  // which starts a pan before that person has actually taken over the conversation.
  const openingTrackByShot = new Map<number, Track>();
  if (options.adaptiveMultiParticipant && options.protectDistantSpeaker && !options.sceneFastSpeakerHandoffs
    && !options.musicMode && !options.reidentifyAcrossCuts && !hasMultipleDiarizedSpeakers) {
    for (const [shotId, candidates] of tracksByShot) {
      const shotStart = shotAt.findIndex((id) => id === shotId);
      if (shotStart < 0) continue;
      const openingEndTime = times[shotStart] + 1.25;
      const openingCandidates = candidates.map((track) => {
        let visibleSamples = 0;
        let firstVisible = Number.POSITIVE_INFINITY;
        let totalProminence = 0;
        for (let index = shotStart; index < times.length && shotAt[index] === shotId && times[index] <= openingEndTime; index += 1) {
          if (!present(track, index) || faceQuality(track, index) < 0.67) continue;
          visibleSamples += 1;
          firstVisible = Math.min(firstVisible, index);
          totalProminence += prominence(track, index);
        }
        return { track, visibleSamples, firstVisible, prominence: visibleSamples ? totalProminence / visibleSamples : 0 };
      }).filter((item) => item.visibleSamples >= Math.min(3, Math.ceil(0.4 / sampleSeconds)))
        .sort((a, b) => a.firstVisible - b.firstVisible || b.prominence - a.prominence);
      const opening = openingCandidates[0]?.track;
      if (opening) openingTrackByShot.set(shotId, opening);
    }
  }

  const requestedManualTargets = (options.manualTargets?.length ? options.manualTargets : options.manualTarget ? [options.manualTarget] : []).slice(0, 2);
  const manualTracks: Array<{ track: Track; shot: number }> = [];
  if (times.length) for (const target of requestedManualTargets) {
    let anchorIndex = 0;
    for (let index = 1; index < times.length; index += 1) if (Math.abs(times[index] - target.t) < Math.abs(times[anchorIndex] - target.t)) anchorIndex = index;
    const shotId = shotAt[anchorIndex];
    const usedInShot = new Set(manualTracks.filter((item) => item.shot === shotId).map((item) => item.track));
    const candidates = tracks.filter((track) => present(track, anchorIndex) && !usedInShot.has(track));
    const track = candidates.sort((a, b) => Math.hypot((a.centers[anchorIndex] ?? 0) - target.cx, (a.centersY[anchorIndex] ?? 0) - target.cy)
      - Math.hypot((b.centers[anchorIndex] ?? 0) - target.cx, (b.centersY[anchorIndex] ?? 0) - target.cy))[0];
    if (track) manualTracks.push({ track, shot: shotId });
  }
  // Reacquire a manually selected person in later camera angles by the face/upper-body colour signature.
  // If the appearance evidence is weak, leave that shot to the normal speaker detector instead of guessing.
  const manualTrackByShot = new Map<string, Track>();
  if (manualTracks.length) for (const shotId of tracksByShot.keys()) {
    const candidates = tracksByShot.get(shotId) ?? [];
    const assigned = new Set<Track>();
    for (let targetIndex = 0; targetIndex < manualTracks.length; targetIndex += 1) {
      const reference = manualTracks[targetIndex];
      if (reference.shot === shotId) {
        manualTrackByShot.set(`${shotId}:${targetIndex}`, reference.track);
        assigned.add(reference.track);
        continue;
      }
      const best = candidates.map((track) => ({ track, similarity: faceAppearanceSimilarity(reference.track.appearance, track.appearance) }))
        .filter((candidate) => !assigned.has(candidate.track) && candidate.similarity !== null && candidate.similarity >= 0.55)
        .sort((a, b) => b.similarity! - a.similarity!)[0];
      if (best) {
        manualTrackByShot.set(`${shotId}:${targetIndex}`, best.track);
        assigned.add(best.track);
      }
    }
  }
  const speechTrackBySample: Array<Track | null> = Array.from({ length: frames.length }, () => null);
  let heldTrack: Track | null = null;
  let heldTrackIndex = -1;
  let previousShot = -1;
  const path = frames.map((_, index) => {
    const at = (track: Track | null, cx: number | null): TrackSample => ({
      t: times[index],
      cx,
      left: track?.lefts[index] ?? null,
      right: track?.rights[index] ?? null,
      confidence: track?.quality[index] ?? null,
      ...(options.musicMode ? { musicSinger: track?.musicSinger[index] === true } : {}),
    });
    if (shotAt[index] !== previousShot) {
      if (previousShot >= 0) {
        heldCenter = null;
        heldTrack = null;
        heldTrackIndex = -1;
      }
      previousShot = shotAt[index];
    }
    const visible = tracks.filter((track) => present(track, index) && (!options.musicMode || track.musicSinger[index] === true));
    const primaryTrack = options.primarySpeaker && useDiarizedFaceMapping ? speakerTracks.get(`${shotAt[index]}:${options.primarySpeaker}`) : undefined;
    const visualPrimaryTrack = openingTrackByShot.get(shotAt[index]) ?? visualPrimaryByShot.get(shotAt[index]);
    // A selected track can disappear when its speaker turns away, is occluded, or leaves the camera view.
    // Do not keep aiming at their last position while another face is visible: recover the current visible speaker.
    const pinnedPrimaryCandidate = manualTrackByShot.get(`${shotAt[index]}:0`);
    const pinnedPrimary = pinnedPrimaryCandidate && present(pinnedPrimaryCandidate, index) ? pinnedPrimaryCandidate : null;
    const visualPrimary = pinnedPrimary ?? (primaryTrack && present(primaryTrack, index)
      ? primaryTrack
      : visualPrimaryTrack && present(visualPrimaryTrack, index) ? visualPrimaryTrack : null);
    const largestFace = visible.length ? Math.max(...visible.map((track) => prominence(track, index))) : 0;
    const ranked = visible.map((track) => {
      const activity = score(track, index);
      const relativeSize = largestFace > 0 ? Math.sqrt(prominence(track, index) / largestFace) : 0;
      // Let clear mouth movement beat a larger listener, while still discounting tiny background faces.
      return { track, activity, relativeSize, value: activity * (0.8 + 0.2 * relativeSize) };
    }).sort((a, b) => b.value - a.value);
    const diarizedTrack = useDiarizedFaceMapping && activeSpeakers[index]
      ? speakerTracks.get(`${shotAt[index]}:${activeSpeakers[index]!.speaker}`)
      : undefined;
    const markedSpeakers = requestedManualTargets.flatMap((_, targetIndex) => {
      const track = manualTrackByShot.get(shotAt[index] + ":" + targetIndex);
      if (!track || !present(track, index)) return [];
      const activity = score(track, index);
      const stable = faceQuality(track, index) >= 0.6 && edgeReliability(track, index) >= 0.2 && locallyStable(track, index);
      return stable && activity >= minTalkingActivity * 0.25 ? [{ track, activity }] : [];
    }).sort((a, b) => b.activity - a.activity);
    const markedBest = markedSpeakers[0];
    const markedRunnerUp = markedSpeakers[1];
    const markedClearlyWins = Boolean(markedBest) && (!markedRunnerUp
      || markedBest.activity >= markedRunnerUp.activity * 1.18
      || markedBest.activity - markedRunnerUp.activity >= 1.8);
    const markedSpeaker = markedClearlyWins ? markedBest!.track : undefined;
    const speakingCandidates = ranked.filter((candidate) => candidate.activity >= activityThreshold(candidate.track, index) && clearlyVisible(candidate.track, index));
    const [bestSpeaker, runnerUpSpeaker] = speakingCandidates;
    // If both faces move, treat the sample as ambiguous and keep the established lead. A listener's
    // isolated mouth movement must not start a camera pan by itself.
    const bestClearlyWins = Boolean(bestSpeaker) && (!runnerUpSpeaker
      || bestSpeaker.activity >= runnerUpSpeaker.activity * 1.18
      || bestSpeaker.activity - runnerUpSpeaker.activity >= 1.8);
    const foregroundCompetitor = bestSpeaker && ranked.find((candidate) => candidate.track !== bestSpeaker.track && candidate.relativeSize >= 0.55);
    // Keep the established foreground anchor as context during a short detection gap. Otherwise a small face can
    // look like the only candidate for one frame and steal focus before it has speaker evidence.
    const recentlyLostPrimary = options.protectDistantSpeaker && bestSpeaker && visualPrimaryTrack && visualPrimaryTrack !== bestSpeaker.track
      && !present(visualPrimaryTrack, index)
      && Math.max(recentProminence(visualPrimaryTrack, index, 0.9), trackProminence.get(visualPrimaryTrack) ?? 0)
        >= prominence(bestSpeaker.track, index) / (0.55 * 0.55);
    const foregroundActivity = foregroundCompetitor?.activity ?? (recentlyLostPrimary && visualPrimaryTrack ? score(visualPrimaryTrack, index) : 0);
    const hasForegroundCompetitor = Boolean(foregroundCompetitor || recentlyLostPrimary);
    const distantCandidateHasEvidence = Boolean(bestSpeaker && (
      (bestSpeaker.track.voiceSync[index] ?? 1) >= 1.2
      || (bestSpeaker.activity >= minTalkingActivity * 1.45
        && bestSpeaker.activity - foregroundActivity >= 2
        && bestSpeaker.activity >= foregroundActivity * 1.35)
    ));
    const visibleSpeaker = bestClearlyWins && (!options.protectDistantSpeaker
      || !hasForegroundCompetitor || distantCandidateHasEvidence) ? bestSpeaker!.track : undefined;
    const diarizedActivity = diarizedTrack && present(diarizedTrack, index) ? score(diarizedTrack, index) : 0;
    const strongestVisualActivity = ranked[0]?.activity ?? 0;
    // Keep diarization as a strong hint only when the mapped face is visibly speaking now. If its
    // score falls behind another face, defer to the visual detector instead of making a hard jump.
    const diarizedIsSupported = Boolean(diarizedTrack && present(diarizedTrack, index)
      && clearlyVisible(diarizedTrack, index)
      && diarizedActivity >= minTalkingActivity * 0.9
      && (diarizedTrack === bestSpeaker?.track || (bestClearlyWins && diarizedActivity >= strongestVisualActivity * 0.86)));
    speechTrackBySample[index] = markedSpeaker ?? (diarizedIsSupported ? diarizedTrack! : visibleSpeaker ?? null);
    if (visible.length && visualPrimary) {
      const center = visualPrimary.centers[index];
      if (center !== undefined && center !== null) heldCenter = center;
      heldTrack = visualPrimary;
      heldTrackIndex = index;
      return at(visualPrimary, center ?? heldCenter);
    }
    if (!visible.length) return at(null, heldCenter);
    // The planned speaker is off screen or not detectable in this frame. Recover to a visible moving mouth first;
    // if no face is clearly speaking, briefly hold the last framing through occlusion instead of jumping to a listener.
    const activeVisible = options.protectDistantSpeaker
      ? visibleSpeaker ?? (diarizedIsSupported ? diarizedTrack : undefined)
      : ranked.find((candidate) => candidate.activity >= activityThreshold(candidate.track, index) && clearlyVisible(candidate.track, index))?.track;
    if (options.protectDistantSpeaker && recentlyLostPrimary && heldCenter !== null && !activeVisible) {
      // Keep the established speaker's crop through an unresolved disappearance; a small background face
      // cannot take the camera simply because the foreground track is temporarily missing.
      return at(null, heldCenter);
    }
    const holdFrames = Math.ceil(Math.max(0, options.holdOcclusionSeconds ?? 0.45) / sampleSeconds);
    if (!activeVisible && heldTrack && index - heldTrackIndex <= holdFrames) {
      if (present(heldTrack, index)) {
        const center = heldTrack.centers[index];
        if (center !== undefined && center !== null) heldCenter = center;
        heldTrackIndex = index;
        return at(heldTrack, center ?? heldCenter);
      }
      return at(null, heldCenter);
    }
    const fallback = activeVisible ?? visible.sort((a, b) => options.protectDistantSpeaker
      ? prominence(b, index) - prominence(a, index) || centrality(b, index) - centrality(a, index)
      : centrality(b, index) - centrality(a, index))[0];
    const center = fallback.centers[index];
    if (center !== undefined && center !== null) heldCenter = center;
    heldTrack = fallback;
    heldTrackIndex = index;
    return at(fallback, center ?? heldCenter);
  });
  // Confirm speaker identities over time, then let conversational leadership change after a sustained
  // contribution. This keeps main and secondary as momentary roles instead of fixed people.
  type SpeakerTurn = { shot: number; track: Track; startIndex: number; endIndex: number; start: number; end: number; spokenSeconds: number; strongSyncSeconds: number };
  const confirmedSpeakerBySample: Array<Track | null> = Array.from({ length: frames.length }, () => null);
  let confirmedTrack: Track | null = null;
  let lastConfirmedAt = Number.NEGATIVE_INFINITY;
  let candidateTrack: Track | null = null;
  let candidateStart = -1;
  let candidateLast = -1;
  let currentShot = -1;
  // Require a sustained visual turn before changing speakers. This filters lip twitches and reactions
  // without making a real response feel late.
  const confirmationSeconds = Math.max(0.6, sampleSeconds * 4.5);
  for (let index = 0; index < frames.length; index += 1) {
    if (shotAt[index] !== currentShot) {
      currentShot = shotAt[index];
      confirmedTrack = null;
      lastConfirmedAt = Number.NEGATIVE_INFINITY;
      candidateTrack = null;
      candidateStart = -1;
      candidateLast = -1;
    }
    const observed = speechTrackBySample[index];
    const at = times[index];
    if (observed && observed === confirmedTrack) {
      confirmedSpeakerBySample[index] = observed;
      lastConfirmedAt = at;
      candidateTrack = null;
      candidateStart = -1;
      candidateLast = -1;
      continue;
    }
    if (!observed) {
      if (confirmedTrack && at - lastConfirmedAt <= 0.7) confirmedSpeakerBySample[index] = confirmedTrack;
      else confirmedTrack = null;
      if (candidateLast < 0 || at - times[candidateLast] > 0.45) {
        candidateTrack = null;
        candidateStart = -1;
        candidateLast = -1;
      }
      continue;
    }
    if (candidateTrack !== observed || candidateLast < 0 || at - times[candidateLast] > 0.45) {
      candidateTrack = observed;
      candidateStart = index;
    }
    candidateLast = index;
    if (at - times[candidateStart] + sampleSeconds >= confirmationSeconds) {
      confirmedTrack = observed;
      lastConfirmedAt = at;
      for (let sample = candidateStart; sample <= index; sample += 1) confirmedSpeakerBySample[sample] = observed;
      candidateTrack = null;
      candidateStart = -1;
      candidateLast = -1;
    } else if (confirmedTrack && at - lastConfirmedAt <= 0.7) {
      confirmedSpeakerBySample[index] = confirmedTrack;
    }
  }

  const speakerTurns: SpeakerTurn[] = [];
  let runTrack: Track | null = null;
  let runShot = -1;
  let runStart = -1;
  let runEnd = -1;
  const closeSpeakerRun = () => {
    if (!runTrack || runStart < 0 || runEnd < runStart) return;
    let spokenSamples = 0;
    let strongSyncSamples = 0;
    for (let sample = runStart; sample <= runEnd; sample += 1) {
      if (speechTrackBySample[sample] !== runTrack) continue;
      spokenSamples += 1;
      if ((runTrack.voiceSync[sample] ?? 1) >= 1.2) strongSyncSamples += 1;
    }
    speakerTurns.push({
      shot: runShot,
      track: runTrack,
      startIndex: runStart,
      endIndex: runEnd,
      start: Math.max(0, times[runStart] - sampleSeconds / 2),
      end: times[runEnd] + sampleSeconds / 2,
      spokenSeconds: spokenSamples * sampleSeconds,
      strongSyncSeconds: strongSyncSamples * sampleSeconds,
    });
    runTrack = null;
    runShot = -1;
    runStart = -1;
    runEnd = -1;
  };
  for (let index = 0; index < confirmedSpeakerBySample.length; index += 1) {
    const track = confirmedSpeakerBySample[index];
    if (track !== runTrack || (track && shotAt[index] !== runShot)) closeSpeakerRun();
    if (!track) continue;
    if (!runTrack) { runTrack = track; runShot = shotAt[index]; runStart = index; }
    runEnd = index;
  }
  closeSpeakerRun();

  const turnAtSample: Array<SpeakerTurn | null> = Array.from({ length: frames.length }, () => null);
  for (const turn of speakerTurns) for (let index = turn.startIndex; index <= turn.endIndex; index += 1) turnAtSample[index] = turn;
  const visualTurns: SplitShot[] = [];
  const minimumActiveTurn = Math.max(0.7, options.minimumActiveTurn ?? 1.05);
  const minimumLeadTurn = Math.max(minimumActiveTurn, options.minimumLeadTurn ?? 2.3);
  const confirmedSpeakerFollow = options.adaptiveMultiParticipant && !options.musicMode;
  // Existing minimum for sustained turns and split eligibility. Normal follow can apply a separate
  // stronger threshold to full camera pans without changing who qualifies for split composition.
  const minimumFollowTurn = confirmedSpeakerFollow
    ? Math.max(minimumActiveTurn, minimumLeadTurn)
    : Math.max(1.0, minimumActiveTurn);
  // Camera travel between participants can require stronger evidence than whether both speakers
  // qualify for split composition. This separate threshold keeps split eligibility unchanged.
  const minimumCameraFollowTurn = confirmedSpeakerFollow
    ? Math.max(minimumFollowTurn, options.minimumCameraHandoffSeconds ?? 0)
    : minimumFollowTurn;
  const leadWindowSeconds = Math.max(minimumLeadTurn, options.leadWindowSeconds ?? 8);
  const minimumLeadShare = Math.max(0.5, Math.min(0.8, options.minimumLeadShare ?? 0.58));
  // Record short, clear replies for the split planner, which applies the stricter on-screen
  // minimum duration later. This preserves evidence without making a brief reply flash split-screen.
  // With no diarization, lip motion alone is prone to confuse smiles, reactions and listening
  // gestures with speech. Use the full sustained-turn threshold for automatic split candidates;
  // diarized conversations can still use the shorter response threshold supplied by the caller.
  const hasExplicitPair = (options.manualTargets?.length ?? (options.manualTarget ? 1 : 0)) > 1;
  const minimumSplitSpeech = hasExplicitPair
    ? Math.max(0.3, Math.min(0.45, minimumActiveTurn * 0.35))
    : Math.max(0.3, Math.min(minimumLeadTurn * 0.8, minimumLeadTurn), confirmedSpeakerFollow ? minimumFollowTurn * 0.75 : 0);
  const minimumSplitDuration = hasExplicitPair
    ? Math.max(0.3, Math.min(0.5, minimumActiveTurn * 0.35))
    : Math.max(minimumActiveTurn, Math.min(minimumLeadTurn, 3.5), confirmedSpeakerFollow ? minimumFollowTurn : 0);
  // Keep the established composition through short replies and ambiguous reactions. Camera handoff
  // uses its stricter threshold while split eligibility and lead contribution retain their baseline.
  // Escena movida may react to a shorter reply only when voice/lip agreement confirms it.
  // Other variants retain the existing sustained-turn threshold.
  const isFastSceneTurn = (turn: SpeakerTurn) => Boolean(options.sceneFastSpeakerHandoffs)
    && turn.end - turn.start >= 0.9
    && turn.spokenSeconds >= 0.75
    && turn.strongSyncSeconds >= 0.5;
  // Plain automatic speaker-follow needs stronger identity evidence before panning between distant
  // faces. A temporary visual/diarization winner can still be a listener reacting while the actual
  // speaker stays put. Scene-movida keeps its dedicated fast-handoff policy below.
  const requireClearHandoffEvidence = confirmedSpeakerFollow && options.protectDistantSpeaker && !options.sceneFastSpeakerHandoffs;
  const handoffEvidenceStart = (turn: SpeakerTurn): number | null => {
    if (!requireClearHandoffEvidence) return turn.start;
    let hasSeparatedCompanionInShot = false;
    for (let index = 0; index < frames.length && !hasSeparatedCompanionInShot; index += 1) {
      if (shotAt[index] !== turn.shot || !present(turn.track, index)) continue;
      const targetCenter = turn.track.centers[index]!;
      hasSeparatedCompanionInShot = tracks.some((other) => other !== turn.track
        && present(other, index)
        && faceQuality(other, index) >= 0.67
        && Math.abs((other.centers[index] ?? targetCenter) - targetCenter) >= 0.16);
    }
    // A genuinely solo shot keeps the existing visual-follow response.
    if (!hasSeparatedCompanionInShot) return turn.start;
    let evidenceRun: number[] = [];
    for (let index = turn.startIndex; index <= turn.endIndex; index += 1) {
      if (speechTrackBySample[index] !== turn.track || !present(turn.track, index)) continue;
      const targetCenter = turn.track.centers[index]!;
      const competitors = tracks.filter((other) => other !== turn.track
        && present(other, index)
        && faceQuality(other, index) >= 0.67
        // Ignore duplicate/overlapping detections: only a separate face could cause the unwanted pan.
        && Math.abs((other.centers[index] ?? targetCenter) - targetCenter) >= 0.16);
      // If another participant is part of this shot, a brief detector gap is not proof that the
      // candidate became the only subject. Require evidence while both faces are actually visible.
      if (!competitors.length) {
        if (evidenceRun.length && times[index] - evidenceRun[evidenceRun.length - 1] > sampleSeconds * 1.6) evidenceRun = [];
        continue;
      }
      const targetVoice = turn.track.voiceSync[index] ?? 1;
      const strongestCompetingVoice = Math.max(...competitors.map((other) => other.voiceSync[index] ?? 1));
      const clearVoice = targetVoice >= 1.2 && targetVoice >= strongestCompetingVoice + 0.12;
      const targetActivity = score(turn.track, index);
      const strongestCompetingActivity = Math.max(...competitors.map((other) => score(other, index)));
      const clearVisual = targetActivity >= strongestCompetingActivity * 1.45
        || targetActivity - strongestCompetingActivity >= 2.5;
      if (clearVoice || clearVisual) {
        if (evidenceRun.length && times[index] - evidenceRun[evidenceRun.length - 1] > sampleSeconds * 1.6) evidenceRun = [];
        evidenceRun.push(times[index]);
        if (evidenceRun.length * sampleSeconds >= 0.55) return times[index];
      } else if (evidenceRun.length && times[index] - evidenceRun[evidenceRun.length - 1] > sampleSeconds * 1.6) {
        evidenceRun = [];
      }
    }
    return null;
  };
  const handoffStarts = new Map(speakerTurns.map((turn) => [turn, handoffEvidenceStart(turn)]));
  const hasClearHandoffEvidence = (turn: SpeakerTurn) => handoffStarts.get(turn) != null;
  const confirmedDuration = (turn: SpeakerTurn) => turn.end - (handoffStarts.get(turn) ?? turn.end);
  const isConfirmedFollowTurn = (turn: SpeakerTurn) => hasClearHandoffEvidence(turn)
    && (isSustainedCameraHandoff(confirmedDuration(turn), turn.spokenSeconds, minimumCameraFollowTurn) || isFastSceneTurn(turn));
  // In the dedicated speaker-follow mode, a confirmed, sustained turn is enough to hand off the lead.
  // A panel's older speaking time should not keep the crop locked on one person after another participant
  // has clearly taken over. Other framing modes keep the established contribution-share rule below.
  if (options.adaptiveMultiParticipant && options.speakerFollowTurns) {
    options.speakerFollowTurns.push(...speakerTurns
      .filter(isConfirmedFollowTurn)
      .map((turn) => ({ start: handoffStarts.get(turn)!, end: turn.end })));
  }
  if (options.sceneFastSpeakerHandoffs && options.sceneFastHandoffs) {
    const currentLeadByShot = new Map(visualPrimaryByShot);
    for (const turn of speakerTurns) {
      const followsConfirmedTurn = isConfirmedFollowTurn(turn);
      const currentLead = currentLeadByShot.get(turn.shot);
      if (followsConfirmedTurn && currentLead && turn.track !== currentLead && turn.strongSyncSeconds >= 0.5) {
        options.sceneFastHandoffs.push({ start: handoffStarts.get(turn)!, end: turn.end });
      }
      if (followsConfirmedTurn) currentLeadByShot.set(turn.shot, turn.track);
    }
  }
  const recentContribution = (track: Track | null, shot: number, at: number) => {
    if (!track) return 0;
    const from = at - leadWindowSeconds;
    return speakerTurns.reduce((sum, turn) => {
      if (turn.track !== track || turn.shot !== shot || turn.end <= from || turn.start >= at) return sum;
      const overlap = Math.max(0, Math.min(at, turn.end) - Math.max(from, turn.start));
      return sum + turn.spokenSeconds * overlap / Math.max(0.01, turn.end - turn.start);
    }, 0);
  };
  let leadTrack: Track | null = null;
  let activeTurn: SpeakerTurn | null = null;
  let roleShot = -1;
  let lastLeadCenter: number | null = null;
  let lastLeadSeenAt = Number.NEGATIVE_INFINITY;
  // A track can start after the beginning of a shot when the detector misses its first frames.
  // Never replace that missing speaker with a centred crop: recover the best visible face instead.
  const recoverVisibleTrack = (index: number, preferred: Track | null) => {
    // Music mode must not replace a lost singer with a dancer, actor or audience member just because
    // that face is currently visible. If the singer is uncertain, the crop planner holds/centres.
    if (options.musicMode && !preferred) return null;
    if (preferred && present(preferred, index)) return preferred;
    const visible = tracks.filter((track) => present(track, index) && (!options.musicMode || track.musicSinger[index] === true));
    if (!visible.length) return null;
    if (preferred) {
      if (options.protectDistantSpeaker) {
        // Reacquire against this moment's last known position, never the track's final position in the clip.
        // A clear appearance match can recover the speaker across a larger movement; ambiguous matches hold.
        let previous: { cx: number; cy: number; index: number } | null = null;
        const first = Math.max(0, index - maxTrackGap);
        for (let sample = index - 1; sample >= first; sample -= 1) {
          const cx = preferred.centers[sample];
          const cy = preferred.centersY[sample];
          if (cx != null && cy != null) { previous = { cx, cy, index: sample }; break; }
        }
        const candidates = visible.map((track) => {
          const cx = track.centers[index] ?? track.lastCenterX;
          const cy = track.centersY[index] ?? track.lastCenterY;
          const similarity = faceAppearanceSimilarity(preferred.appearance, track.appearance);
          const position = previous ? Math.hypot(cx - previous.cx, (cy - previous.cy) * 0.75) : Number.POSITIVE_INFINITY;
          const appearanceConflict = previous && index - previous.index >= 3 && similarity !== null && similarity < 0.55;
          return { track, similarity, position, appearanceConflict, score: previous
            ? position + (similarity === null ? 0 : (1 - similarity) * 0.35)
            : 1 - (similarity ?? 0) };
        });
        const plausible = candidates.filter((item) => previous
          ? !item.appearanceConflict && (item.position <= 0.2 || (item.similarity !== null && item.similarity >= 0.58))
          : item.similarity !== null && item.similarity >= 0.72)
          .sort((a, b) => a.score - b.score || (b.similarity ?? 0) - (a.similarity ?? 0));
        const best = plausible[0];
        const runnerUp = plausible[1];
        if (!best) return null;
        const ambiguous = runnerUp && (previous
          ? runnerUp.score - best.score < 0.035 && (best.similarity ?? 0) < 0.78 && (runnerUp.similarity ?? 0) < 0.78
          : (best.similarity ?? 0) - (runnerUp.similarity ?? 0) < 0.08);
        if (ambiguous) return null;
        return best.track;
      }
      // A detector can split one speaker into several tracks after a brief occlusion. Reconnect the
      // visible fragment by its last position/signature before considering a different participant.
      const linked = visible.map((track) => {
        const position = Math.hypot(track.lastCenterX - preferred.lastCenterX, (track.lastCenterY - preferred.lastCenterY) * 0.75);
        const similarity = faceAppearanceSimilarity(preferred.appearance, track.appearance);
        return { track, position, similarity, score: position + (similarity === null ? 0 : (1 - similarity) * 0.35) };
      }).filter((item) => item.position <= 0.2 || (item.similarity !== null && item.similarity >= 0.58))
        .sort((a, b) => a.score - b.score)[0]?.track;
      if (linked) return linked;
      // The preferred person is temporarily undetected. Returning another visible face here creates
      // the false handoff this mode must avoid; the caller will hold the previous crop instead.
      return null;
    }
    const active = visible
      .map((track) => ({ track, activity: score(track, index), prominence: prominence(track, index) }))
      .filter((item) => clearlyVisible(item.track, index) && item.activity >= activityThreshold(item.track, index))
      .sort((a, b) => b.activity - a.activity || b.prominence - a.prominence)[0]?.track;
    return active ?? visible.sort((a, b) => prominence(b, index) - prominence(a, index))[0] ?? null;
  };
  for (let index = 0; index < frames.length; index += 1) {
    const shotId = shotAt[index];
    if (shotId !== roleShot) {
      roleShot = shotId;
      const initialLead = manualTrackByShot.get(shotId + ":0")
        ?? (options.primarySpeaker && useDiarizedFaceMapping ? speakerTracks.get(shotId + ":" + options.primarySpeaker) : undefined)
        // The visual primary is the stable anchor even when the first confirmed turn starts later
        // in the shot. This prevents the first visible reply after an occlusion from becoming the
        // lead before the handoff timer has elapsed.
        ?? openingTrackByShot.get(shotId)
        ?? visualPrimaryByShot.get(shotId)
        ?? null;
      // Do not pin a track that is absent at the start of this shot. It would force a centred
      // fallback for the whole opening until that track appears and makes the speaker look lost.
      // Keep the selected lead as an identity anchor even if its first detector sample is missing;
      // recoverVisibleTrack will link it to the visible fragment at the opening of the shot.
      leadTrack = initialLead;
      activeTurn = null;
      lastLeadCenter = null;
      lastLeadSeenAt = Number.NEGATIVE_INFINITY;
    }
    if (activeTurn && index > activeTurn.endIndex) {
      if (activeTurn.track !== leadTrack) {
        const challengerSpeech = recentContribution(activeTurn.track, shotId, times[activeTurn.endIndex]);
        const currentLeadSpeech = recentContribution(leadTrack, shotId, times[activeTurn.endIndex]);
        const recentTotal = challengerSpeech + currentLeadSpeech;
        const hasConfirmedHandoff = hasClearHandoffEvidence(activeTurn)
          && confirmedDuration(activeTurn) >= minimumLeadTurn;
        const recentHandoff = hasConfirmedHandoff
          && challengerSpeech >= Math.max(minimumLeadTurn, minimumActiveTurn * 1.5)
          && challengerSpeech >= currentLeadSpeech * 1.1
          && recentTotal > 0
          && challengerSpeech / recentTotal >= minimumLeadShare;
        const sustainedMultiParticipantHandoff = options.adaptiveMultiParticipant
          && activeTurn.spokenSeconds >= minimumLeadTurn
          && hasConfirmedHandoff;
        if (options.activeSpeakerFollows && (recentHandoff || sustainedMultiParticipantHandoff)) leadTrack = activeTurn.track;
      }
      activeTurn = null;
    }
    const turn = turnAtSample[index];
    if (turn && turn !== activeTurn) {
      activeTurn = turn;
      if (!leadTrack) leadTrack = turn.track;
      if (turn.track !== leadTrack && confirmedDuration(turn) >= minimumSplitDuration && turn.spokenSeconds >= minimumSplitSpeech
        && hasClearHandoffEvidence(turn)) {
        visualTurns.push({ start: handoffStarts.get(turn)!, end: turn.end });
      }
    }
    if (!leadTrack && turn && turn.spokenSeconds >= minimumSplitSpeech) leadTrack = turn.track;
    const leadCenter = leadTrack?.centers[index];
    if (leadCenter !== undefined && leadCenter !== null) {
      lastLeadCenter = leadCenter;
      lastLeadSeenAt = times[index];
    }
    if (!options.activeSpeakerFollows) {
      // Even when no singer can be confirmed, Music mode must still produce a usable portrait crop.
      // Keep any confirmed-singer samples above and use the source centre for the unconfirmed stretches.
      if (options.musicMode && path[index].cx === null) path[index] = { t: times[index], cx: 0.5, left: null, right: null };
      continue;
    }

    // In a close shot follow a meaningful secondary turn; a wide shot will show both people in the split layout.
    // Short acknowledgements keep the crop anchored, and a sustained turn becomes the new lead after it ends.
    const observedTurnDuration = turn ? Math.min(turn.spokenSeconds, (index - turn.startIndex + 1) * sampleSeconds) : 0;
    // This is an offline plan, so a turn confirmed as sustained can be framed from its onset instead
    // of showing the previous participant while the camera waits for the threshold to elapse.
    const followEvidenceDuration = requestedManualTargets.length > 1 || options.adaptiveMultiParticipant
      ? turn?.spokenSeconds ?? 0
      : observedTurnDuration;
    const confirmedStart = turn ? handoffStarts.get(turn) : undefined;
    const plannedTrack = turn && (turn.track === leadTrack
      || (confirmedStart != null && times[index] >= confirmedStart && confirmedDuration(turn) >= minimumCameraFollowTurn && followEvidenceDuration >= minimumCameraFollowTurn)
      || isFastSceneTurn(turn)) ? turn.track : leadTrack;
    const focusTrack = recoverVisibleTrack(index, plannedTrack);
    if (!leadTrack && focusTrack) leadTrack = focusTrack;
    const focusCenter = focusTrack?.centers[index];
    if (focusTrack && focusCenter !== undefined && focusCenter !== null) {
      path[index] = { t: times[index], cx: focusCenter, left: focusTrack.lefts[index], right: focusTrack.rights[index], confidence: focusTrack.quality[index], ...(options.musicMode ? { musicSinger: focusTrack.musicSinger[index] === true } : {}) };
    } else if (lastLeadCenter !== null && times[index] - lastLeadSeenAt <= confirmationSeconds + minimumCameraFollowTurn) {
      // Hold the established lead for the full handoff decision through an occlusion. This prevents
      // a visible listener from taking over while the original speaker is covered.
      path[index] = { t: times[index], cx: lastLeadCenter, left: null, right: null };
    } else if (options.protectDistantSpeaker && leadTrack && lastLeadCenter !== null) {
      // In the dedicated speaker mode, keep the last known crop for the rest of this camera shot until
      // another identity is verified. A centered fallback could otherwise expose an unverified bystander.
      path[index] = { t: times[index], cx: lastLeadCenter, left: null, right: null };
    } else {
      path[index] = { t: times[index], cx: 0.5, left: null, right: null };
    }
  }
  if (options.visualOtherTurns) options.visualOtherTurns.push(...visualTurns);
  return path;
}
