import { describe, expect, it } from "vitest";
import { buildAssSubtitles } from "@/lib/clips/captions";

const dialogues = (ass: string) => ass.split("\n").filter((line) => line.startsWith("Dialogue:"));
const seconds = (stamp: string) => { const [h, m, s] = stamp.split(":").map(Number); return h * 3600 + m * 60 + s; };

describe("captions in split-screen shots", () => {
  const words = [
    { start: 0.0, end: 0.5, text: "hola" }, { start: 0.5, end: 1.0, text: "a" }, { start: 1.0, end: 1.6, text: "todos" },
    // Estimated word times can overlap the next page a little.
    { start: 1.55, end: 2.1, text: "esto" }, { start: 2.1, end: 2.6, text: "es" }, { start: 2.6, end: 3.0, text: "Maquinón." },
  ];

  it("sits on the seam during split shots and in its usual place elsewhere", () => {
    const lines = dialogues(buildAssSubtitles(words, "bold", 1080, 1920, [{ start: 1.5, end: 10 }]));
    expect(lines[0]).not.toContain("\\pos(");
    expect(lines.at(-1)).toContain("{\\an5\\pos(540,960)}");
  });

  it("never shows two lines at once", () => {
    const lines = dialogues(buildAssSubtitles(words, "bold", 1080, 1920, [{ start: 0, end: 10 }]));
    const spans = lines.map((line) => line.split(",").slice(1, 3).map(seconds));
    for (let i = 1; i < spans.length; i += 1) expect(spans[i][0]).toBeGreaterThanOrEqual(spans[i - 1][1] - 0.005);
  });

  it("moves only caption cues in an obstructed interval and keeps seam placement for a split", () => {
    const lines = dialogues(buildAssSubtitles(words, "bold", 1080, 1920, [{ start: 2, end: 3 }], 960, new Set(), [{ start: 0.5, end: 2.5, position: "top" }]));
    expect(lines[0]).not.toContain("\\pos(");
    expect(lines[1]).toContain("{\\an8\\pos(540,384)}");
    expect(lines.at(-1)).toContain("{\\an5\\pos(540,960)}");
  });

  it("supports a custom caption lane inside the GTAVI gameplay panel", () => {
    const lines = dialogues(buildAssSubtitles(words, "bold", 1080, 1920, [], 960, new Set(), [{ start: 0, end: 3, position: "top", y: 1180 }]));
    expect(lines[0]).toContain("{\\an8\\pos(540,1180)}");
  });
});
