/** Singer-focused evidence derived from the audio/face scan already shared by the render pipeline. */

export type MusicFaceEvidence = { score: number; activity: number; lips: number | null; voiceSync?: number };

/**
 * Require sustained mouth movement that tracks the voice before treating a face as a singer.
 * A dancer or a person who appears briefly cannot qualify on motion or size alone.
 */
export function confirmedSingerTracks(
  faces: MusicFaceEvidence[][],
  trackIds: number[][],
  voiced: boolean[],
  fps: number,
) {
  const samplesByTrack = new Map<number, number>();
  faces.forEach((frame, frameIndex) => {
    if (!voiced[frameIndex]) return;
    frame.forEach((face, faceIndex) => {
      const track = trackIds[frameIndex]?.[faceIndex];
      if (track == null || track < 0 || face.score < 0.67 || face.lips == null
        || face.activity < 3.2 || (face.voiceSync ?? 1) < 1.2) return;
      samplesByTrack.set(track, (samplesByTrack.get(track) ?? 0) + 1);
    });
  });
  const minimumSamples = Math.max(4, Math.ceil(Math.max(1, fps) * 0.65));
  return new Set([...samplesByTrack]
    .filter(([, samples]) => samples >= minimumSamples)
    .map(([track]) => track));
}

/** Turns the existing speech-band loudness samples into padded, stable vocal windows for singer tracking. */
export function musicVoiceIntervals(times: number[], voiced: boolean[]) {
  if (!times.length || !voiced.some(Boolean)) return [];
  const sampleSeconds = times.length > 1 ? Math.max(0.05, (times.at(-1)! - times[0]) / (times.length - 1)) : 0.125;
  const intervals: Array<{ start: number; end: number }> = [];
  let start: number | null = null;
  let lastVoiced = 0;
  const close = () => {
    if (start === null) return;
    intervals.push({ start: Math.max(0, start - 0.1), end: lastVoiced + sampleSeconds / 2 + 0.1 });
    start = null;
  };
  for (let index = 0; index < times.length; index += 1) {
    if (voiced[index]) {
      if (start === null) start = times[index];
      lastVoiced = times[index];
    } else if (start !== null && times[index] - lastVoiced > 0.3) close();
  }
  close();
  return intervals;
}
