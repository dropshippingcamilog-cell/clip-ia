import type { VisualActionCue } from "./select";

type ClipRange = { startSeconds: number; endSeconds: number };
type Span = { start: number; end: number };

/**
 * Pulls an already selected action clip back slightly when its measured peak starts at the very first beat.
 * This only edits the in-point after selection; it never scores, rejects, adds, or reorders clips.
 */
export function actionSetupStart(
  clip: ClipRange,
  cues: VisualActionCue[],
  options: { maxDuration: number; previousClipEnds?: number[]; replays?: Span[]; maxExtra?: number },
) {
  const { startSeconds: start, endSeconds: end } = clip;
  if (![start, end, options.maxDuration].every(Number.isFinite) || end <= start || end - start >= options.maxDuration) return start;
  const candidate = cues
    .filter((cue) => [cue.startSeconds, cue.endSeconds, cue.peakSeconds, cue.strength].every(Number.isFinite)
      && cue.startSeconds < start - 0.1
      && cue.endSeconds >= start - 0.1
      && cue.peakSeconds >= start - 0.25
      && cue.peakSeconds <= start + 1.6)
    .sort((a, b) => b.strength - a.strength || Math.abs(a.peakSeconds - start) - Math.abs(b.peakSeconds - start))[0];
  if (!candidate) return start;

  const maxExtra = Math.max(0, Math.min(3, options.maxExtra ?? 2.2));
  let target = Math.max(candidate.startSeconds, start - maxExtra, end - options.maxDuration);
  const previousClipEnd = options.previousClipEnds
    ?.filter((time) => Number.isFinite(time) && time <= start && time > target)
    .sort((a, b) => b - a)[0];
  if (previousClipEnd != null) target = Math.max(target, previousClipEnd + 0.15);
  // Don't pull the clip into a known replay; it should resume after that replay instead.
  const replay = options.replays
    ?.filter((span) => Number.isFinite(span.start) && Number.isFinite(span.end) && span.end > target && span.start < start)
    .sort((a, b) => b.end - a.end)[0];
  if (replay) target = Math.max(target, replay.end);
  return target < start - 0.1 ? Math.round(target * 1000) / 1000 : start;
}

/**
 * Extends an already selected action clip just enough to show the aftermath of a visual peak near its end.
 * This edits only that clip's endpoint: it never scores, rejects, adds, or reorders selected clips.
 */
export function actionFollowThroughEnd(
  clip: ClipRange,
  cues: VisualActionCue[],
  options: { videoEnd: number; maxDuration: number; nextClipStarts?: number[]; replays?: Span[]; maxExtra?: number },
) {
  const { startSeconds: start, endSeconds: end } = clip;
  if (![start, end, options.videoEnd, options.maxDuration].every(Number.isFinite) || end <= start) return end;
  const candidate = cues
    .filter((cue) => [cue.startSeconds, cue.endSeconds, cue.peakSeconds, cue.strength].every(Number.isFinite)
      && cue.endSeconds > end + 0.15
      && cue.peakSeconds >= end - 3.5
      && cue.peakSeconds <= end + 0.4)
    .sort((a, b) => b.strength - a.strength || Math.abs(a.peakSeconds - end) - Math.abs(b.peakSeconds - end))[0];
  if (!candidate) return end;

  const maxExtra = Math.max(0, Math.min(4, options.maxExtra ?? 2.8));
  const durationLimit = start + options.maxDuration;
  let target = Math.min(candidate.endSeconds + 0.55, end + maxExtra, durationLimit, options.videoEnd);
  const replayStart = options.replays?.filter((span) => span.start >= end - 0.25 && span.start < target).sort((a, b) => a.start - b.start)[0]?.start;
  if (replayStart != null) target = Math.min(target, replayStart);
  const nextClipStart = options.nextClipStarts?.filter((time) => Number.isFinite(time) && time > start && time < target).sort((a, b) => a - b)[0];
  if (nextClipStart != null) target = Math.min(target, nextClipStart - 0.15);
  return target > end + 0.1 ? Math.round(target * 1000) / 1000 : end;
}
