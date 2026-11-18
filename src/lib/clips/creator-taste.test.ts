import { describe, expect, it } from "vitest";
import { buildCreatorResults, openingOf, tasteSummary, type TasteRow } from "./creator-taste";
import { formatCreatorResults } from "./select";

const row = (extra: Partial<TasteRow> & { title: string }): TasteRow => ({ hook: "hook", reason: "reason", excerpt: "", start: 0, end: 30, performance: null, reviewStatus: "pending", channelId: null, ...extra });

describe("buildCreatorResults", () => {
  it("keeps the published clips as before: the most viewed that worked, then the ones that did poorly", () => {
    const rows = [
      row({ title: "poor 1", performance: { rating: "poor" } }),
      row({ title: "great 10k", performance: { rating: "great", views: 10_000 } }),
      row({ title: "great 90k", performance: { rating: "great", views: 90_000 } }),
      row({ title: "average", performance: { rating: "ok", views: 500 } }),
    ];
    const results = buildCreatorResults(rows);
    expect(results.map((result) => result.title)).toEqual(["great 90k", "great 10k", "poor 1"]);
    expect(results[0]).toMatchObject({ rating: "great", views: 90_000, source: "published" });
  });

  it("limits the published examples to 6 that worked and 4 that did poorly", () => {
    const rows = [
      ...Array.from({ length: 9 }, (_, index) => row({ title: `great ${index}`, performance: { rating: "great", views: index } })),
      ...Array.from({ length: 9 }, (_, index) => row({ title: `poor ${index}`, performance: { rating: "poor" } })),
    ];
    const results = buildCreatorResults(rows);
    expect(results.filter((result) => result.rating === "great")).toHaveLength(6);
    expect(results.filter((result) => result.rating === "poor")).toHaveLength(4);
  });

  it("learns from clips only reviewed: approved ones as good examples, discarded ones as weak ones", () => {
    const rows = [
      row({ title: "approved a", reviewStatus: "approved" }),
      row({ title: "discarded a", reviewStatus: "discarded" }),
      row({ title: "pending", reviewStatus: "pending" }),
    ];
    const results = buildCreatorResults(rows);
    expect(results).toEqual([
      expect.objectContaining({ title: "approved a", rating: "great", source: "review" }),
      expect.objectContaining({ title: "discarded a", rating: "poor", source: "review" }),
    ]);
    expect(results.every((result) => result.views === undefined)).toBe(true);
  });

  it("a clip with its own rating counts by the rating, not by the review", () => {
    const results = buildCreatorResults([row({ title: "both", performance: { rating: "poor" }, reviewStatus: "approved" })]);
    expect(results).toEqual([expect.objectContaining({ title: "both", rating: "poor", source: "published" })]);
  });

  it("puts the examples of the same channel first", () => {
    const rows = [
      row({ title: "other channel", channelId: "b", performance: { rating: "great", views: 100_000 } }),
      row({ title: "this channel", channelId: "a", performance: { rating: "great", views: 5 } }),
    ];
    expect(buildCreatorResults(rows, { channelId: "a" }).map((result) => result.title)).toEqual(["this channel", "other channel"]);
    expect(buildCreatorResults(rows).map((result) => result.title)).toEqual(["other channel", "this channel"]);
  });

  it("brings how each example opens", () => {
    const [result] = buildCreatorResults([row({ title: "t", reviewStatus: "approved", excerpt: "¿Sabías que el 90% de la gente lo hace mal?  Te lo cuento." })]);
    expect(result.opening).toBe("¿Sabías que el 90% de la gente lo hace mal? Te lo cuento.");
  });
});

describe("openingOf", () => {
  it("returns nothing for an empty text and shortens a long one at a word", () => {
    expect(openingOf("")).toBeUndefined();
    expect(openingOf(null)).toBeUndefined();
    const long = openingOf("palabra ".repeat(60));
    expect(long!.length).toBeLessThanOrEqual(141);
    expect(long!.endsWith("…")).toBe(true);
  });
});

describe("tasteSummary", () => {
  const good = (opening: string, seconds = 30) => ({ title: "t", hook: "h", reason: "r", seconds, rating: "great" as const, opening });
  const weak = (seconds: number) => ({ title: "t", hook: "h", reason: "r", seconds, rating: "poor" as const });

  it("says the usual length of what worked and of what did not", () => {
    const summary = tasteSummary([good("uno", 28), good("dos", 36), weak(70), weak(50)]);
    expect(summary).toContain("average 32 s");
    expect(summary).toContain("average 60 s");
  });

  it("notices when most of the good ones open with a question or a number", () => {
    expect(tasteSummary([good("¿Sabías esto?"), good("¿Y si no?"), good("Otra cosa")])).toContain("open with a question");
    expect(tasteSummary([good("3 errores"), good("5 pasos"), good("sin cifra")])).toContain("number");
  });

  it("needs at least two examples before it says anything", () => {
    expect(tasteSummary([good("¿Qué?")])).toBe("");
    expect(tasteSummary([])).toBe("");
  });
});

describe("formatCreatorResults", () => {
  it("shows reviewed clips as approved or discarded, with their opening and the pattern", () => {
    const text = formatCreatorResults([
      { title: "A", hook: "h", reason: "r", seconds: 30, rating: "great", source: "review", opening: "¿Sabías qué?" },
      { title: "B", hook: "h", reason: "r", seconds: 40, rating: "great", source: "published", views: 1200, opening: "¿Y tú?" },
      { title: "C", hook: "h", reason: "r", seconds: 80, rating: "poor", source: "review" },
    ]);
    expect(text).toContain("approved by the creator");
    expect(text).toContain("discarded by the creator");
    expect(text).toContain("worked well · 1200 views");
    expect(text).toContain("opens with: ¿Sabías qué?");
    expect(text).toContain("Pattern in these examples");
  });

  it("is empty without results", () => {
    expect(formatCreatorResults([])).toBe("");
    expect(formatCreatorResults(undefined)).toBe("");
  });
});
