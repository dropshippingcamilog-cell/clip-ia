// Small pure helpers of the hook editor in Editar (the browser needs them; see lib/clips/hook-manual for the rules a
// hook chosen by hand must meet: inside the clip, 1 to 5 s, not in its first half second).

type Span = { start: number; end: number };
export type TextSegment = { start: number; end: number; text: string };

/** Length a new hook starts with when the creator moves only one of its edges. */
export const DEFAULT_HOOK_SECONDS = 2.5;

const tenth = (value: number) => Math.round(value * 10) / 10;
const hundredth = (value: number) => Math.round(value * 100) / 100;

/** What is said inside a span, as one line (the segments that overlap it by at least a tenth of a second). */
export function spokenIn(segments: TextSegment[] | undefined, span: Span | null, maxChars = 180): string {
  if (!segments?.length || !span || !(span.end > span.start)) return "";
  const text = segments
    .filter((segment) => Math.min(segment.end, span.end) - Math.max(segment.start, span.start) >= 0.1 && segment.text.trim())
    .map((segment) => segment.text.trim())
    .join(" ")
    .replace(/\s+/g, " ");
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text;
}

/**
 * The hook after the creator sets one of its edges to `at` (seconds of the whole video). The edge the creator did not touch
 * stays where it was (`current`, the draft or the saved hook); with no hook yet, it starts DEFAULT_HOOK_SECONDS away, inside
 * the clip. Never moves outside the clip.
 */
export function withEdge(current: Span | null, edge: "start" | "end", at: number, range: Span): Span {
  const clamped = hundredth(Math.min(range.end, Math.max(range.start, at)));
  if (edge === "start") {
    const end = current ? current.end : Math.min(range.end, clamped + DEFAULT_HOOK_SECONDS);
    return { start: clamped, end: hundredth(end) };
  }
  const start = current ? current.start : Math.max(range.start + 0.5, clamped - DEFAULT_HOOK_SECONDS);
  return { start: hundredth(start), end: clamped };
}

/** Seconds from the start of the clip, as the fields of the editor show them (one decimal). */
export const inClipSeconds = (seconds: number, clipStart: number) => tenth(seconds - clipStart);
