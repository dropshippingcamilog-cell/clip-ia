// A goal clip that stops on the goal misses the best part: the players and the crowd celebrating. When a score change
// or a loud crowd peak falls at the end of a clip, the clip runs on until the celebration calms down.

export type Peak = { startSeconds: number; endSeconds: number; peakSeconds: number };

/**
 * New end of a clip: when the score changed or the crowd peaked in its last seconds (or just after), it reaches the
 * end of that loud stretch plus a breath, at most `extraMax` seconds more, never into the next replay, never past
 * `videoEnd`, and never longer than `maxDuration` in total.
 */
export function celebrationEnd(clip: { startSeconds: number; endSeconds: number }, events: { scoreChanges: number[]; peaks: Peak[]; replays: Array<{ start: number; end: number }> }, limits: { maxDuration: number; videoEnd: number; extraMax?: number }) {
  const extraMax = limits.extraMax ?? 8;
  const end = clip.endSeconds;
  const nearEnd = (t: number) => t >= end - 5 && t <= end + 2;
  const goal = events.scoreChanges.some(nearEnd);
  const peak = events.peaks.filter((item) => nearEnd(item.peakSeconds) || (item.startSeconds <= end && item.endSeconds > end)).sort((a, b) => b.endSeconds - a.endSeconds)[0];
  if (!goal && !peak) return end;
  // Through the loud stretch and a second and a half more; a goal alone gets five seconds of celebration.
  let target = Math.max(peak ? peak.endSeconds + 1.5 : end, goal ? end + 5 : end);
  // The replay that follows is not celebration: stop where it starts.
  const replay = events.replays.find((span) => span.start > end - 1 && span.start < target);
  if (replay) target = Math.min(target, replay.start);
  const capped = Math.min(target, end + extraMax, limits.videoEnd, clip.startSeconds + limits.maxDuration);
  return Math.max(end, Math.round(capped * 10) / 10);
}
