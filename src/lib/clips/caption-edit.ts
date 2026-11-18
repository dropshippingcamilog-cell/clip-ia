import { z } from "zod";

export const captionOverrideSchema = z.array(z.object({
  start: z.number().finite().nonnegative(),
  end: z.number().finite().positive(),
  text: z.string().max(500),
}).strict().refine((segment) => segment.end > segment.start)).max(2_000);

export type CaptionDraft = { start: number; end: number; text: string };

function timingKey(segment: CaptionDraft) {
  return `${segment.start.toFixed(3)}:${segment.end.toFixed(3)}`;
}

/** Keeps caption corrections aligned with the selected clip range. */
export function captionOverridesForRange(drafts: CaptionDraft[], originals: CaptionDraft[], rangeStart: number, rangeEnd: number) {
  const originalText = new Map(originals.map((segment) => [timingKey(segment), segment.text]));
  const corrected = drafts.some((segment) => originalText.get(timingKey(segment)) !== segment.text);
  if (!corrected) return null;
  return drafts.filter((segment) => segment.end > rangeStart && segment.start < rangeEnd)
    .map((segment) => ({
      start: Math.max(0, Math.max(segment.start, rangeStart) - rangeStart),
      end: Math.min(rangeEnd, segment.end) - rangeStart,
      text: segment.text.trim(),
    }))
    .filter((segment) => segment.end > segment.start);
}
