// Short labels drawn over the clip at given moments (for example "REPETICIÓN" during a sports replay). They are added
// to the clip's subtitle file, so they cost nothing extra in the render.

export type ScreenLabel = { start: number; end: number; text: string };

const assTime = (seconds: number) => {
  const total = Math.max(0, Math.round(seconds * 100));
  const hours = Math.floor(total / 360000);
  const minutes = Math.floor((total % 360000) / 6000);
  const secs = Math.floor((total % 6000) / 100);
  const centis = total % 100;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(centis).padStart(2, "0")}`;
};

const labelStyle = (fontSize: number) => `Style: Label,Arial Black,${fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H9E0F0F0F,-1,0,0,0,100,100,2,0,3,10,0,7,48,48,200,1`;

/**
 * Adds the labels to an ASS subtitle file (top-left corner, white on a dark box), or makes a file with only the labels
 * when the clip has no captions. Returns the subtitles unchanged when there are no labels.
 */
export function withScreenLabels(subtitles: string | null, labels: ScreenLabel[], width: number, height: number, fontSize = 46): string | null {
  const valid = labels.filter((label) => label.end - label.start >= 0.5 && label.text.trim());
  if (!valid.length) return subtitles;
  const events = valid.map((label) => `Dialogue: 2,${assTime(label.start)},${assTime(label.end)},Label,,0,0,0,,${label.text.replace(/[{}\\]/g, "").trim()}`);
  if (!subtitles) {
    return [
      "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${width}`, `PlayResY: ${height}`, "WrapStyle: 0", "ScaledBorderAndShadow: yes", "",
      "[V4+ Styles]",
      "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
      labelStyle(fontSize), "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      ...events, "",
    ].join("\n");
  }
  // The label style goes right after the caption style, before the blank line that ends the styles section.
  const withStyle = subtitles.includes("\n\n[Events]") ? subtitles.replace("\n\n[Events]", `\n${labelStyle(fontSize)}\n\n[Events]`) : subtitles.replace("\n[Events]", `\n${labelStyle(fontSize)}\n[Events]`);
  return `${withStyle.replace(/\s*$/, "")}\n${events.join("\n")}\n`;
}
