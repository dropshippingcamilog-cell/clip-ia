import { describe, expect, it } from "vitest";
import { DEFAULT_MEME_STYLE, clampPunchAt, cleanMemeLine, defaultPunchAt, memeEvents, memeFontSize, memeOutlineSize, normalizeMeme, withMemeText, wrapMeme } from "./humor";
import { withScreenLabels } from "./screen-labels";

const SAMPLE = { setup: "Cuando mi mamá me da permiso hasta las 11pm", punch: "Yo a las 3am:", punchAt: 4 };

describe("cleanMemeLine", () => {
  it("removes what would break the drawing and tidies the spaces", () => {
    expect(cleanMemeLine("  Yo   a las {3am}\\N #fiesta  ", 60)).toBe("Yo a las 3amN fiesta");
    expect(cleanMemeLine("Mi cara cuando 😂 llega el viernes 🎉", 60)).toBe("Mi cara cuando llega el viernes");
    expect(cleanMemeLine("línea uno\nlínea dos", 60)).toBe("línea uno línea dos");
  });

  it("refuses what is empty, too short or too long (a meme cut in half is worse than none)", () => {
    expect(cleanMemeLine("", 60)).toBeNull();
    expect(cleanMemeLine("ok", 60)).toBeNull();
    expect(cleanMemeLine("a".repeat(61), 60)).toBeNull();
    expect(cleanMemeLine(null, 60)).toBeNull();
    expect(cleanMemeLine(42 as unknown as string, 60)).toBeNull();
  });
});

describe("clampPunchAt", () => {
  it("keeps the twist inside the clip with time to read both parts", () => {
    expect(clampPunchAt(4, 10)).toBe(4);
    expect(clampPunchAt(0.2, 10)).toBe(1.2);
    expect(clampPunchAt(9.9, 10)).toBe(8.8);
  });

  it("gives no twist time to a clip too short for two moments, or to a missing time", () => {
    expect(clampPunchAt(1.5, 2.2)).toBeNull();
    expect(clampPunchAt(null, 10)).toBeNull();
    expect(clampPunchAt(Number.NaN, 10)).toBeNull();
  });
});

describe("defaultPunchAt", () => {
  it("is about two seconds in, pulled back on short clips, and nothing when the clip is too short for two moments", () => {
    expect(defaultPunchAt(20)).toBe(2);
    expect(defaultPunchAt(3)).toBe(1.8);
    expect(defaultPunchAt(2.2)).toBeNull();
  });
});

describe("normalizeMeme", () => {
  it("accepts a two-part meme and fixes the time of the twist", () => {
    expect(normalizeMeme({ ...SAMPLE, punchAt: 99 }, 10)).toEqual({ setup: SAMPLE.setup, punch: SAMPLE.punch, punchAt: 8.8 });
  });

  it("brings the twist in early (not mid-clip) when the AI gave no usable time", () => {
    expect(normalizeMeme({ setup: SAMPLE.setup, punch: SAMPLE.punch }, 10)).toEqual({ setup: SAMPLE.setup, punch: SAMPLE.punch, punchAt: 2 });
    expect(normalizeMeme({ setup: SAMPLE.setup, punch: SAMPLE.punch }, 60)?.punchAt).toBe(2);
    // A short clip still leaves time to read the second part.
    expect(normalizeMeme({ setup: SAMPLE.setup, punch: SAMPLE.punch }, 3)?.punchAt).toBe(1.8);
  });

  it("keeps a single line as a single line, and drops the second part that is unusable", () => {
    expect(normalizeMeme({ setup: "Eso no lo dijo mi mamá", punch: null }, 10)).toEqual({ setup: "Eso no lo dijo mi mamá", punch: null, punchAt: null });
    expect(normalizeMeme({ setup: SAMPLE.setup, punch: "x".repeat(80), punchAt: 4 }, 10)).toEqual({ setup: SAMPLE.setup, punch: null, punchAt: null });
  });

  it("rejects a meme without its first part", () => {
    expect(normalizeMeme({ punch: SAMPLE.punch, punchAt: 4 }, 10)).toBeNull();
    expect(normalizeMeme({ setup: "a" }, 10)).toBeNull();
  });
});

describe("wrapMeme", () => {
  it("breaks at words, never in the middle of one", () => {
    expect(wrapMeme("Cuando mi mamá me da permiso hasta las 11pm", 24)).toEqual(["Cuando mi mamá me da", "permiso hasta las 11pm"]);
    expect(wrapMeme("Anticonstitucionalmente es mucho", 10)).toEqual(["Anticonstitucionalmente", "es mucho"]);
    expect(wrapMeme("", 10)).toEqual([]);
  });
});

describe("memeEvents", () => {
  it("shows the first part from the start and both parts from the twist, in the same place", () => {
    const events = memeEvents(SAMPLE, 10);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ start: 0, end: 4 });
    expect(events[1]).toMatchObject({ start: 4, end: 10 });
    expect(events[1].lines.slice(0, events[0].lines.length)).toEqual(events[0].lines);
    expect(events[1].lines.at(-1)).toBe("Yo a las 3am:");
  });

  it("is a single event for a one-part meme or a clip too short for two moments", () => {
    expect(memeEvents({ setup: "Todo bien", punch: null, punchAt: null }, 8)).toEqual([{ start: 0, end: 8, lines: ["Todo bien"] }]);
    expect(memeEvents(SAMPLE, 2)).toHaveLength(1);
  });

  it("is empty without text or without a valid clip length", () => {
    expect(memeEvents({ setup: "  ", punch: null, punchAt: null }, 8)).toEqual([]);
    expect(memeEvents(SAMPLE, 0)).toEqual([]);
  });
});

describe("memeFontSize", () => {
  it("shrinks for long lines and stays between 44 and 72", () => {
    expect(memeFontSize(["Hola"], 1080)).toBe(72);
    const long = memeFontSize(["a".repeat(24)], 1080);
    expect(long).toBeLessThan(72);
    expect(long).toBeGreaterThanOrEqual(44);
    expect(memeFontSize(["a".repeat(80)], 1080)).toBe(44);
  });

  it("makes the longest line fit the width between the side margins", () => {
    for (const chars of [10, 18, 24]) {
      const size = memeFontSize(["a".repeat(chars)], 1080);
      expect(chars * size * 0.7).toBeLessThanOrEqual(1080 - 120 + 1e-6);
    }
  });
});

describe("memeOutlineSize", () => {
  it("stays between 46 and 58 and makes the longest line fit between the side margins", () => {
    expect(memeOutlineSize(["Hola"], 1080)).toBe(58);
    expect(memeOutlineSize(["a".repeat(80)], 1080)).toBe(46);
    for (const chars of [10, 18, 24]) {
      const size = memeOutlineSize(["a".repeat(chars)], 1080);
      expect(size).toBeGreaterThanOrEqual(46);
      expect(size).toBeLessThanOrEqual(58);
    }
  });
});

describe("withMemeText", () => {
  it("returns the subtitles as they were without a meme", () => {
    expect(withMemeText("subs", null, "bar", 10, 1080, 1920)).toBe("subs");
    expect(withMemeText(null, { setup: " ", punch: null, punchAt: null }, "bar", 10, 1080, 1920)).toBeNull();
  });

  it("makes a complete file of its own when the clip has no captions", () => {
    const ass = withMemeText(null, SAMPLE, "bar", 10, 1080, 1920)!;
    expect(ass).toContain("[Script Info]");
    expect(ass).toContain("PlayResX: 1080");
    expect(ass).toContain("Style: MemeBarText");
    // The white bar and the black text, for each of the two moments.
    expect(ass.match(/^Dialogue: 3,/gm)).toHaveLength(2);
    expect(ass.match(/^Dialogue: 4,/gm)).toHaveLength(2);
    expect(ass).toContain("0:00:00.00,0:00:04.00");
    expect(ass).toContain("0:00:04.00,0:00:10.00");
    expect(ass).toContain("Cuando mi mamá me da\\Npermiso hasta las 11pm");
    expect(ass).toContain("Yo a las 3am:");
  });

  it("bar height follows the number of lines, so the second moment has a taller bar", () => {
    const ass = withMemeText(null, SAMPLE, "bar", 10, 1080, 1920)!;
    const heights = [...ass.matchAll(/\\p1\}m 0 0 l 1080 0 1080 (\d+) 0 \d+/g)].map((match) => Number(match[1]));
    expect(heights).toHaveLength(2);
    expect(heights[1]).toBeGreaterThan(heights[0]);
  });

  it("outline style draws no bar", () => {
    const ass = withMemeText(null, SAMPLE, "outline", 10, 1080, 1920)!;
    expect(ass).not.toMatch(/^Dialogue: 3,/m);
    expect(ass).toContain("MemeOutlineText,,0,0,0,,");
  });

  it("outline is the default look: plain Arial lettering centred about a third down the video", () => {
    expect(DEFAULT_MEME_STYLE).toBe("outline");
    const ass = withMemeText(null, SAMPLE, "outline", 10, 1080, 1920)!;
    expect(ass).toContain("\\pos(540,576)");
    expect(ass).toMatch(/Style: MemeOutlineText,Arial,/);
    expect(ass).not.toMatch(/Style: MemeOutlineText,Arial Black/);
  });

  it("adds to the captions of the clip without touching them", () => {
    const captions = [
      "[Script Info]", "PlayResX: 1080", "PlayResY: 1920", "",
      "[V4+ Styles]", "Format: Name, Fontname", "Style: Caption,Arial Black,80", "",
      "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:01.00,0:00:02.00,Caption,,0,0,0,,hola", "",
    ].join("\n");
    const merged = withMemeText(captions, SAMPLE, "bar", 10, 1080, 1920)!;
    expect(merged).toContain("Dialogue: 0,0:00:01.00,0:00:02.00,Caption,,0,0,0,,hola");
    expect(merged.indexOf("Style: MemeBar,")).toBeLessThan(merged.indexOf("[Events]"));
    expect(merged.indexOf("Dialogue: 3,")).toBeGreaterThan(merged.indexOf("[Events]"));
    expect(merged.match(/^\[Events\]/gm)).toHaveLength(1);
  });

  it("can be added on top of the replay labels of a sports clip too", () => {
    const withLabel = withScreenLabels(null, [{ start: 1, end: 3, text: "REPETICIÓN" }], 1080, 1920)!;
    const merged = withMemeText(withLabel, SAMPLE, "bar", 10, 1080, 1920)!;
    expect(merged).toContain("REPETICIÓN");
    expect(merged).toContain("Yo a las 3am:");
  });
});
