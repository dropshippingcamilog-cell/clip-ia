// The spoken lines of a rendered clip, read back from its burned captions (ASS events already carry the times of
// the final clip, after the hook teaser and the removed pauses).

const toSeconds = (value: string) => {
  const match = /^(\d+):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + (match[4] ? Number(`0.${match[4]}`) : 0);
};

export function linesFromAss(ass: string | null): Array<{ start: number; end: number; text: string }> {
  if (!ass) return [];
  const lines: Array<{ start: number; end: number; text: string }> = [];
  for (const row of ass.split(/\r?\n/)) {
    if (!row.startsWith("Dialogue:")) continue;
    const fields = row.slice("Dialogue:".length).split(",");
    if (fields.length < 10) continue;
    const start = toSeconds(fields[1]);
    const end = toSeconds(fields[2]);
    const text = fields.slice(9).join(",").replace(/\{[^}]*\}/g, "").replace(/\\N/g, " ").replace(/\s+/g, " ").trim();
    if (start === null || end === null || !text) continue;
    const last = lines[lines.length - 1];
    // Word-by-word caption styles repeat the same line with a different highlighted word.
    if (last && last.text === text && start - last.end < 0.3) last.end = Math.max(last.end, end);
    else lines.push({ start, end, text });
  }
  return lines.sort((a, b) => a.start - b.start);
}

/** Words grouped into short lines (a pause or 7 words ends a line). */
export function groupWords(words: Array<{ start: number; end: number; text: string }>) {
  const lines: Array<{ start: number; end: number; text: string }> = [];
  for (const word of words) {
    const last = lines[lines.length - 1];
    if (last && word.start - last.end < 0.6 && last.text.split(" ").length < 7) {
      last.end = word.end;
      last.text = `${last.text} ${word.text}`;
    } else lines.push({ start: word.start, end: word.end, text: word.text });
  }
  return lines;
}

const plain = (text: string) => text.toLocaleLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

/** Pop-up words the captions already show at that moment would appear twice on screen: they are left out. */
export function withoutRepeatedKeywords<T extends { at: number; text: string }>(keywords: T[], lines: Array<{ start: number; end: number; text: string }>): T[] {
  return keywords.filter((keyword) => {
    const words = plain(keyword.text).split(" ").filter((word) => word.length > 2);
    if (!words.length) return true;
    const shown = plain(lines.filter((line) => line.end > keyword.at - 0.2 && line.start < keyword.at + 1.2).map((line) => line.text).join(" "));
    return !words.every((word) => shown.includes(word));
  });
}
