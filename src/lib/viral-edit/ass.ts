// On-screen text of the viral edit (hook, pop-up keywords, punchline, reaction, labels) as an ASS file, drawn over
// the edited clip after the zooms so the text never shakes or scales with the picture. Texts are placed away from
// the face: below it when the face is high in the frame (a streamer's webcam on top), above it otherwise.
import type { TextKind } from "./plan";
import type { TimelinePiece } from "./timeline";

export type PlacedText = { start: number; end: number; text: string; kind: TextKind };

const timestamp = (seconds: number) => {
  const centis = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(centis / 360000);
  const m = Math.floor((centis % 360000) / 6000);
  const s = Math.floor((centis % 6000) / 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(centis % 100).padStart(2, "0")}`;
};

/** Text safe for an ASS event: no override blocks or line breaks, emoji removed (libass draws them without colour). */
export function cleanOverlayText(text: string) {
  return text
    .replace(/\{[^}]*\}/g, "")
    .replace(/[{}\\]/g, "")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, "")
    // The ordinal sign (1º) is drawn as a degree sign by the bold font.
    .replace(/(\d)\s*[ºª°]/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Splits a text into balanced lines of at most `max` characters (a longer single word keeps its own line). */
export function wrapLines(text: string, max: number, maxLines = 3): string[] {
  const words = text.split(" ").filter(Boolean);
  const total = words.join(" ").length;
  const count = Math.min(maxLines, Math.max(1, Math.ceil(total / max)));
  const target = total / count;
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (line && (next.length > max || (next.length > target * 1.15 && lines.length < count - 1))) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines.length > maxLines ? [...lines.slice(0, maxLines - 1), lines.slice(maxLines - 1).join(" ")] : lines;
}

// Colours are &HAABBGGRR.
const STYLES = [
  // BorderStyle 3: the outline colour is a dark box behind the text.
  "Style: Hook,Arial Black,74,&H00FFFFFF,&H00FFFFFF,&H5A000000,&H5A000000,-1,0,0,0,100,100,0,0,3,16,0,5,60,60,0,1",
  "Style: Keyword,Arial Black,100,&H0000E1FF,&H0000E1FF,&H00000000,&H96000000,-1,0,0,0,100,100,1,0,1,9,4,5,60,60,0,1",
  "Style: Punch,Arial Black,84,&H00FFFFFF,&H00FFFFFF,&H001A1AE6,&H96000000,-1,0,0,0,100,100,0,0,1,9,4,5,60,60,0,1",
  "Style: Reaction,Arial Black,150,&H0000E1FF,&H0000E1FF,&H00000000,&H96000000,-1,0,0,0,100,100,2,0,1,11,6,5,40,40,0,1",
  "Style: Label,Arial Black,60,&H00FFFFFF,&H00FFFFFF,&H001A1AE6,&H001A1AE6,-1,0,0,0,100,100,1,0,3,14,0,5,60,60,0,1",
];

/** Vertical positions (share of the height) for each kind of text, from where the face is. */
export function textPositions(headY: number | null) {
  if (headY === null) return { hook: 0.1, label: 0.17, center: 0.3 };
  if (headY < 0.3) {
    // Face high (webcam on top): texts on the seam below it, the big ones a bit lower.
    const below = Math.min(0.62, headY + 0.2);
    return { hook: below, label: below, center: Math.min(0.64, below + 0.05) };
  }
  // Face in the middle: texts above the head.
  const above = Math.max(0.09, headY - 0.24);
  return { hook: Math.min(0.1, above), label: Math.max(0.12, above), center: Math.max(0.14, above) };
}

function event(text: PlacedText, width: number, height: number, headY: number | null) {
  const clean = cleanOverlayText(text.text).toLocaleUpperCase();
  if (!clean) return null;
  const x = Math.round(width / 2);
  const at = textPositions(headY);
  const y = (share: number) => Math.round(height * share);
  // Pop-ins: grow past full size and settle, with a short fade out.
  const pop = (from: number, overshoot: number) => `\\fscx${from}\\fscy${from}\\t(0,110,\\fscx${overshoot}\\fscy${overshoot})\\t(110,220,\\fscx100\\fscy100)`;
  const lines = (max: number) => wrapLines(clean, max).join("\\N");
  const line = (layer: number, style: string, tags: string, body: string) => `Dialogue: ${layer},${timestamp(text.start)},${timestamp(text.end)},${style},,0,0,0,,{${tags}}${body}`;
  switch (text.kind) {
    case "hook": return line(2, "Hook", `\\an5\\pos(${x},${y(at.hook)})\\fad(60,160)${pop(70, 108)}`, wrapLines(clean, 26, 2).join("\\N"));
    case "keyword": return line(3, "Keyword", `\\an5\\pos(${x},${y(at.center)})\\fad(0,140)${pop(40, 122)}`, lines(14));
    case "punch": return line(3, "Punch", `\\an5\\pos(${x},${y(at.center)})\\fad(0,180)${pop(30, 118)}`, lines(16));
    case "reaction": return line(4, "Reaction", `\\an5\\pos(${x},${y(at.center)})\\frz-8\\fad(0,160)${pop(20, 132)}`, lines(10));
    case "label": return line(4, "Label", `\\an5\\pos(${x},${y(at.label)})\\fad(80,120)${pop(60, 106)}`, lines(18));
  }
}

export function buildViralAss(texts: PlacedText[], width: number, height: number, headY: number | null = null): string | null {
  const events = texts.filter((text) => text.end > text.start).map((text) => event(text, width, height, headY)).filter((line): line is string => Boolean(line));
  if (!events.length) return null;
  return [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${width}`, `PlayResY: ${height}`, "WrapStyle: 2", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    ...STYLES,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events,
    "",
  ].join("\n");
}

const toSeconds = (value: string) => {
  const match = /^(\d+):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + (match[4] ? Number(`0.${match[4]}`) : 0);
};

/**
 * The clip's own captions moved to the edited timeline. A caption is split across the pieces it overlaps: it follows
 * slow motion at its speed, is cut where a freeze or a replay is inserted, and shows again (in step with the sound)
 * during an instant replay of its stretch instead of staying frozen on screen.
 */
export function remapAssTimes(ass: string, pieces: readonly TimelinePiece[]): string {
  const placed: Array<{ from: number; to: number; speed: number; out: number }> = [];
  let out = 0;
  for (const piece of pieces) {
    if (piece.kind === "freeze") { out += piece.duration; continue; }
    placed.push({ from: piece.from, to: piece.to, speed: piece.speed, out });
    out += (piece.to - piece.from) / piece.speed;
  }
  const rows: string[] = [];
  for (const row of ass.split(/\r?\n/)) {
    if (!row.startsWith("Dialogue:")) { rows.push(row); continue; }
    const fields = row.slice("Dialogue:".length).split(",");
    const start = toSeconds(fields[1] ?? "");
    const end = toSeconds(fields[2] ?? "");
    if (start === null || end === null) { rows.push(row); continue; }
    for (const part of placed) {
      const from = Math.max(start, part.from);
      const to = Math.min(end, part.to);
      if (to - from < 0.04) continue;
      const copy = [...fields];
      copy[1] = timestamp(part.out + (from - part.from) / part.speed);
      copy[2] = timestamp(part.out + (to - part.from) / part.speed);
      rows.push(`Dialogue:${copy.join(",")}`);
    }
  }
  return rows.join("\n");
}
