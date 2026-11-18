import type { CaptionRegion, CaptionTimeSpan } from "@/lib/video/caption-overlay";

/** Confidence required before Hook hides source text or omits its own caption layer. */
export const HOOK_SUBTITLE_CONFIDENCE = 0.72;

export type HookSubtitleMask = { x: number; y: number; width: number; height: number; spans?: CaptionTimeSpan[] };

/** Converts detected normalized subtitle bounds into a padded, even-sized source-frame box for FFmpeg delogo. */
export function hookSubtitleMaskFromRegion(region: CaptionRegion | undefined, sourceWidth: number, sourceHeight: number, spans?: CaptionTimeSpan[]): HookSubtitleMask | null {
  if (!region || ![region.x, region.y, region.width, region.height, sourceWidth, sourceHeight].every(Number.isFinite)
    || sourceWidth < 2 || sourceHeight < 2 || region.width <= 0 || region.height <= 0) return null;

  const evenFloor = (value: number) => Math.floor(value / 2) * 2;
  const evenCeil = (value: number) => Math.ceil(value / 2) * 2;
  const x1 = Math.max(0, evenFloor(Math.max(0, region.x - 0.014) * sourceWidth));
  const y1 = Math.max(0, evenFloor(Math.max(0, region.y - 0.014) * sourceHeight));
  const x2 = Math.min(evenFloor(sourceWidth), evenCeil(Math.min(1, region.x + region.width + 0.014) * sourceWidth));
  const y2 = Math.min(evenFloor(sourceHeight), evenCeil(Math.min(1, region.y + region.height + 0.014) * sourceHeight));
  if (x2 - x1 < 2 || y2 - y1 < 2) return null;
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1, ...(spans?.length ? { spans } : {}) };
}
