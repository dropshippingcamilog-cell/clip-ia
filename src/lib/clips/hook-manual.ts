// The hook chosen by hand. Kept apart from the chooser (lib/clips/hook) because the editor, which runs in the browser,
// needs this check and the chooser reaches modules that read files from the disk.

type Span = { start: number; end: number };

const round = (value: number) => Math.round(value * 1000) / 1000;

/** A hook chosen by hand: inside the clip, 0.1 to 5 s long, not in its first half second. */
export function manualHook(span: Span, range: Span): Span | null {
  if (![span.start, span.end].every(Number.isFinite)) return null;
  const length = span.end - span.start;
  // A tenth typed as 120.1 can subtract to 0.09999999999999432 in binary floating point.
  // Keep the editor's advertised 0.1-second boundary inclusive without accepting a visibly shorter span.
  const tolerance = 1e-9;
  if (length < 0.1 - tolerance || length > 5 + tolerance || span.start < range.start + 0.5 || span.end > range.end + 0.05) return null;
  return { start: round(span.start), end: round(Math.min(span.end, range.end)) };
}
