import { endingCheck } from "./ending";
import { openingCheck } from "./opening";
import { pickOpening } from "./opening-pick";
import { standaloneCheck } from "./standalone";
import { buildCutPoints, excerptFor, teaserWithin, type SelectedClip, type TimedSegment, type TimedWord } from "./select";

export type ReviewCutPrepOptions = {
  segments: TimedSegment[];
  words?: TimedWord[] | null;
  minSeconds: number;
  maxSeconds: number;
  mediaDuration: number | null;
  layout: string;
  contentMode: string;
  enabled?: boolean;
  standaloneEnabled?: boolean;
  openingEnabled?: boolean;
  openingPickEnabled?: boolean;
  endingEnabled?: boolean;
};

const CUTS_THAT_NEED_THEIR_NATURAL_SETUP = new Set([
  "hook",
  "humor",
  "king_league_italy",
  "movie_highlights",
  "movie_story",
  "music",
]);

function withRange(clip: SelectedClip, start: number, end: number, reason: string, segments: TimedSegment[]) {
  if (Math.abs(start - clip.startSeconds) < 0.01 && Math.abs(end - clip.endSeconds) < 0.01) return clip;
  const teaser = clip.teaser
    ? teaserWithin({ teaser_start_seconds: clip.teaser.start, teaser_end_seconds: clip.teaser.end }, { start, end })
    : null;
  return {
    ...clip,
    startSeconds: start,
    endSeconds: end,
    excerpt: excerptFor(segments, start, end),
    teaser,
    reason: `${clip.reason.trim()} · ${reason}.`.slice(0, 500),
  };
}

/**
 * Polishes transcript-led cut points before the independent reviewer sees them. Scene-led modes keep their own
 * cadence; this pass is only for dialogue clips and never invents or reorders words.
 */
export function prepareTranscriptCutsForReview(clips: SelectedClip[], options: ReviewCutPrepOptions): SelectedClip[] {
  if (!options.enabled || options.layout === "motion" || CUTS_THAT_NEED_THEIR_NATURAL_SETUP.has(options.contentMode) || !options.segments.length) return clips;

  const points = buildCutPoints(options.segments, options.words ?? null);
  return clips.map((clip) => {
    let start = clip.startSeconds;
    let end = clip.endSeconds;
    const reasons: string[] = [];

    const standalone = options.standaloneEnabled === false ? null : standaloneCheck({ start, end }, { segments: options.segments, words: options.words, points, maxSeconds: options.maxSeconds });
    if (standalone?.newStart !== null && standalone?.newStart !== undefined && standalone.newStart < start - 0.1
      && end - standalone.newStart <= options.maxSeconds + 0.5
      && !clips.some((other) => other !== clip && other.endSeconds > standalone.newStart! && other.startSeconds < start)) {
      start = standalone.newStart;
      reasons.push("se incluyó el contexto necesario para entender la idea");
    }

    const opening = options.openingEnabled === false ? null : openingCheck({ start, end }, { segments: options.segments, words: options.words, points, minSeconds: options.minSeconds });
    if (opening?.newStart !== null && opening?.newStart !== undefined && opening.newStart > start + 0.1 && end - opening.newStart >= options.minSeconds - 0.01) {
      start = opening.newStart;
      reasons.push("se recortó el saludo o el aire inicial");
    }

    const picked = options.openingPickEnabled === false ? null : pickOpening({ start, end }, { segments: options.segments, words: options.words, points, minSeconds: options.minSeconds });
    if (picked && picked.newStart > start + 0.1) {
      start = picked.newStart;
      reasons.push("se empieza en la frase más fuerte sin cambiar su sentido");
    }

    const ending = options.endingEnabled === false ? null : endingCheck({ start, end }, {
      segments: options.segments,
      words: options.words,
      minSeconds: options.minSeconds,
      maxSeconds: options.maxSeconds,
      mediaDuration: options.mediaDuration,
    });
    if (ending?.newEnd !== null && ending?.newEnd !== undefined
      && ending.newEnd > start + options.minSeconds * 0.9
      && ending.newEnd <= start + options.maxSeconds + 0.5
      && !clips.some((other) => other !== clip && other.startSeconds > start && other.startSeconds < ending.newEnd!)) {
      end = ending.newEnd;
      reasons.push("se conservó el cierre completo de la idea");
    }

    if (Math.abs(start - clip.startSeconds) < 0.01 && Math.abs(end - clip.endSeconds) < 0.01) return clip;
    return withRange(clip, start, end, reasons.join("; ") || "se ajustaron los cortes a límites naturales de frase", options.segments);
  });
}
