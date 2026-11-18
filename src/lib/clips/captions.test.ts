import { describe, expect, it } from "vitest";
import { buildAssSubtitles } from "@/lib/clips/captions";
import { captionStyleForEditorialProfile, CAPTION_STYLES, CAPTION_STYLE_LABELS } from "@/lib/clips/caption-style";

describe("editorial subtitle styles", () => {
  it("has a named, renderable preset for each editorial format", () => {
    for (const style of CAPTION_STYLES) {
      const ass = buildAssSubtitles([
        { start: 0, end: 0.35, text: "Una" },
        { start: 0.35, end: 0.8, text: "buena idea." },
      ], style);

      expect(CAPTION_STYLE_LABELS[style].length).toBeGreaterThan(0);
      expect(ass).toContain("Format: Name, Fontname, Fontsize");
      expect(ass).toContain("Style: Default,");
      expect(ass).toContain("Dialogue:");
      expect(ass).toContain(style === "bold" || style === "streamer" || style === "entertainment" || style === "sports" ? "UNA" : "Una");
    }
  });

  it("applies a safe custom colour, scale and fixed caption position", () => {
    const ass = buildAssSubtitles([
      { start: 0, end: 0.35, text: "Prueba" },
      { start: 0.35, end: 0.8, text: "visual." },
    ], "bold", 1080, 1920, [], 960, new Set(), [], { scale: 80, highlightColor: "#FF0000", position: "top" });

    expect(ass).toContain("Style: Default,Arial Black,74,");
    expect(ass).toContain("\\c&H000000FF&");
    expect(ass).toContain("\\an8\\pos(540,346)");
  });

  it("matches generated subtitles to the selected editorial profile", () => {
    expect(captionStyleForEditorialProfile("podcast")).toBe("podcast");
    expect(captionStyleForEditorialProfile("streamer")).toBe("streamer");
    expect(captionStyleForEditorialProfile("sports")).toBe("sports");
    expect(captionStyleForEditorialProfile("entertainment")).toBe("entertainment");
    expect(captionStyleForEditorialProfile("educational")).toBe("educational");
    expect(captionStyleForEditorialProfile("general")).toBe("bold");
  });
});
