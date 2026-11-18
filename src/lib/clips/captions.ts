import type { TimedSegment, TimedWord } from "@/lib/clips/select";
import { emphasisPerPage } from "@/lib/clips/caption-emphasis";
import type { CaptionCustomization, CaptionStyle } from "@/lib/clips/caption-style";

export type { CaptionStyle } from "@/lib/clips/caption-style";
export type CaptionPositionSpan = { start: number; end: number; position: "top"; y?: number };
type CaptionWord = { start: number; end: number; text: string };
const normalizedCaptionWord = (text: string) => text.toLocaleLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]/gu, "");

/** Words inside [start, end], shifted so the clip starts at 0. Segments without word timings are split evenly by length. */
export function wordsForRange(words: TimedWord[] | null, segments: TimedSegment[], start: number, end: number): CaptionWord[] {
  const source = segments.flatMap((segment) => {
    const estimates = estimateWords(segment);
    const precise = (words ?? []).filter((word) => word.end > segment.start && word.start < segment.end && word.text.trim());
    if (!precise.length) return estimates;
    const unused = new Set(precise);
    return estimates.map((estimated) => {
      const normalize = (text: string) => text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
      const match = precise.find((word) => unused.has(word) && normalize(word.text) === normalize(estimated.text));
      if (!match) return estimated;
      unused.delete(match);
      return { start: match.start, end: match.end, text: match.text };
    });
  });
  const ordered = source
    .filter((word) => word.end > start && word.start < end && word.text.trim())
    .map((word) => ({ start: Math.max(0, word.start - start), end: Math.min(end, word.end) - start, text: word.text.trim() }))
    .filter((word) => word.end > word.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  return ordered.filter((word, index) => {
    const previous = ordered[index - 1];
    if (!previous || normalizedCaptionWord(previous.text) !== normalizedCaptionWord(word.text)) return true;
    const overlap = Math.min(previous.end, word.end) - Math.max(previous.start, word.start);
    const shorter = Math.min(previous.end - previous.start, word.end - word.start);
    // Overlapping transcript chunks can repeat the exact same timed word. Remove that duplicate,
    // while preserving genuine repetitions such as a quickly spoken "no, no" with separate timings.
    return Math.abs(previous.start - word.start) >= 0.08 || shorter <= 0 || overlap / shorter < 0.7;
  });
}

function estimateWords(segment: TimedSegment): CaptionWord[] {
  const tokens = segment.text.trim().split(/\s+/).filter(Boolean);
  const totalChars = tokens.reduce((sum, token) => sum + token.length, 0);
  const span = segment.end - segment.start;
  if (!tokens.length || span <= 0 || !totalChars) return [];
  let cursor = segment.start;
  return tokens.map((token) => {
    const duration = span * (token.length / totalChars);
    const word = { start: cursor, end: cursor + duration, text: token };
    cursor += duration;
    return word;
  });
}

/** Groups words into readable phrases, respecting spoken pauses, punctuation, line width and dwell time. */
export function paginateWords(words: CaptionWord[], maxWords = 4, maxChars = 18, maxGap = 0.48, maxDuration = 2.4) {
  const pages: CaptionWord[][] = [];
  let page: CaptionWord[] = [];
  for (const word of words) {
    const previous = page[page.length - 1];
    const chars = page.reduce((sum, item) => sum + item.text.length + 1, 0) + word.text.length;
    const sentenceEnd = previous && /[.!?…]["'’”)}\]]*$/u.test(previous.text);
    const clauseEnd = previous && page.length >= 3 && /[,;:]["'’”)}\]]*$/u.test(previous.text);
    const pageOverlong = page.length > 0 && word.end - page[0].start > maxDuration;
    if (page.length && (page.length >= maxWords || chars > maxChars || word.start - previous.end > maxGap || sentenceEnd || clauseEnd || pageOverlong)) {
      pages.push(page);
      page = [];
    }
    page.push(word);
  }
  if (page.length) pages.push(page);
  return pages;
}

function assTime(seconds: number) {
  const centis = Math.max(0, Math.round(seconds * 100));
  const hours = Math.floor(centis / 360_000);
  const minutes = Math.floor((centis % 360_000) / 6000);
  const secs = Math.floor((centis % 6000) / 100);
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(centis % 100).padStart(2, "0")}`;
}

/** ASS treats braces as override blocks and backslashes as escapes; user speech must never inject either. */
export function escapeAssText(text: string) {
  return text.replace(/[{}]/g, "").replace(/\\/g, "/").replace(/[\r\n]+/g, " ");
}

const STYLES: Record<CaptionStyle, { style: string; highlight: string; keyword: string; uppercase: boolean }> = {
  // ASS colours are &HAABBGGRR. Bold: white text, thick black outline, active word in yellow, keywords in green.
  bold: { style: "Style: Default,Arial Black,92,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,7,2,2,80,80,520,1", highlight: "&H0000E5FF&", keyword: "&H0066FF3D&", uppercase: true },
  clean: { style: "Style: Default,Arial,72,&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,3,14,0,2,90,90,460,1", highlight: "&H00A8F0B4&", keyword: "&H0000E5FF&", uppercase: false },
  podcast: { style: "Style: Default,Arial,68,&H00FFFFFF,&H00FFFFFF,&H00000000,&H78000000,-1,0,0,0,100,100,0,0,3,12,0,2,100,100,390,1", highlight: "&H00A8F0B4&", keyword: "&H0000E5FF&", uppercase: false },
  streamer: { style: "Style: Default,Arial Black,88,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,7,2,2,74,74,490,1", highlight: "&H0000E5FF&", keyword: "&H0066FF3D&", uppercase: true },
  entertainment: { style: "Style: Default,Arial Black,82,&H00FFFFFF,&H00FFFFFF,&H001A1024,&H78000000,-1,0,0,0,100,100,0,0,1,6,2,2,74,74,500,1", highlight: "&H00A8F0B4&", keyword: "&H00FF8BCB&", uppercase: true },
  sports: { style: "Style: Default,Arial Black,82,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,8,2,2,72,72,500,1", highlight: "&H0066FF3D&", keyword: "&H0000E5FF&", uppercase: true },
  educational: { style: "Style: Default,Arial,66,&H00FFFFFF,&H00FFFFFF,&H00000000,&H78000000,-1,0,0,0,100,100,0,0,3,13,0,2,100,100,420,1", highlight: "&H00FFD28A&", keyword: "&H00A8F0B4&", uppercase: false },
  minimal: { style: "Style: Default,Arial,58,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,3,1,2,100,100,360,1", highlight: "&H00A8F0B4&", keyword: "&H0000E5FF&", uppercase: false },
};
/** Keywords are drawn this much larger (percent). */
const KEYWORD_SCALE = 115;

function assColor(color: string) {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color);
  return match ? `&H00${match[3]}${match[2]}${match[1]}&` : null;
}

/**
 * `middle`: clip times (s) shown as two stacked panels; captions there sit on the seam between them, at height
 * `seamY` (halfway for split screens, lower for the streamer layout).
 */
export function buildAssSubtitles(words: CaptionWord[], style: CaptionStyle = "bold", width = 1080, height = 1920, middle: Array<{ start: number; end: number }> = [], seamY = height / 2, keywords: Set<string> = new Set(), positionSpans: CaptionPositionSpan[] = [], customization: CaptionCustomization = {}) {
  const placement = (time: number) => {
    if (middle.some((range) => time >= range.start && time < range.end)) return `{\\an5\\pos(${width / 2},${seamY})}`;
    if (customization.position === "top") return `{\\an8\\pos(${width / 2},${Math.round(height * 0.18)})}`;
    if (customization.position === "bottom") return `{\\an2\\pos(${width / 2},${Math.round(height * 0.9)})}`;
    const positionSpan = positionSpans.find((range) => time >= range.start && time < range.end);
    if (positionSpan) return `{\\an8\\pos(${width / 2},${Math.round(positionSpan.y ?? height * 0.2)})}`;
    return "";
  };
  const config = STYLES[style];
  const scale = Number.isFinite(customization.scale) ? Math.min(125, Math.max(70, customization.scale!)) : 100;
  const scaledStyle = config.style.replace(/(Style: Default,[^,]+,)(\d+)/, (_match, prefix: string, fontSize: string) => `${prefix}${Math.round(Number(fontSize) * scale / 100)}`);
  const compactStyle = words.some((word) => word.text.length > 18)
    ? scaledStyle.replace(/(Style: Default,[^,]+,)(\d+)/, (_match, prefix: string, fontSize: string) => `${prefix}${Math.round(Number(fontSize) * 0.84)}`)
    : scaledStyle;
  const highlight = assColor(customization.highlightColor ?? "") ?? config.highlight;
  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    compactStyle,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const cues: Array<{ start: number; end: number; text: string }> = [];
  const pages = paginateWords(words);
  // One word per phrase can stand out: numbers and the clip's keywords (see caption-emphasis).
  const emphasis = emphasisPerPage(pages, keywords ?? new Set());
  for (const [pageIndex, page] of pages.entries()) {
    const pageEnd = page[page.length - 1].end;
    page.forEach((active, index) => {
      // Each word stays highlighted until the next word starts, so the page never flickers between words.
      const start = active.start;
      const end = index + 1 < page.length ? page[index + 1].start : pageEnd;
      if (end - start < 0.01) return;
      const text = page.map((word, wordIndex) => {
        const visible = escapeAssText(config.uppercase ? word.text.toLocaleUpperCase() : word.text);
        const keyword = wordIndex === emphasis[pageIndex];
        const size = keyword ? `\\fscx${KEYWORD_SCALE}\\fscy${KEYWORD_SCALE}` : "";
        if (wordIndex === index) return `{\\c${highlight}${size}}${visible}{\\r}`;
        return keyword ? `{\\c${config.keyword}${size}}${visible}{\\r}` : visible;
      }).join(" ");
      cues.push({ start, end, text });
    });
  }
  // One line on screen at a time: a cue ends when the next begins (estimated word times can overlap a little, and
  // captions pinned to a position would then be drawn on top of each other).
  cues.sort((a, b) => a.start - b.start);
  const events = cues.flatMap((cue, index) => {
    const end = Math.min(cue.end, cues[index + 1]?.start ?? cue.end);
    return end - cue.start < 0.01 ? [] : [`Dialogue: 0,${assTime(cue.start)},${assTime(end)},Default,,0,0,0,,${placement(cue.start)}${cue.text}`];
  });
  return `${[...header, ...events].join("\n")}\n`;
}
