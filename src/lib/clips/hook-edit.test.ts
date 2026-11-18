import { describe, expect, it } from "vitest";
import { DEFAULT_HOOK_SECONDS, inClipSeconds, spokenIn, withEdge } from "./hook-edit";
import { manualHook } from "./hook-manual";

const RANGE = { start: 100, end: 140 };

describe("spokenIn", () => {
  const segments = [
    { start: 98, end: 101, text: "Antes del clip y entra un poco." },
    { start: 110, end: 113, text: "  Lo que dijo   Pedro. " },
    { start: 113, end: 116, text: "Y la respuesta." },
    { start: 130, end: 133, text: "Más adelante." },
  ];

  it("joins what is said inside the span, in order, with tidy spaces", () => {
    expect(spokenIn(segments, { start: 110, end: 116 })).toBe("Lo que dijo Pedro. Y la respuesta.");
    expect(spokenIn(segments, { start: 112, end: 114 })).toBe("Lo que dijo Pedro. Y la respuesta.");
  });

  it("ignores what barely touches the span", () => {
    expect(spokenIn(segments, { start: 113.95, end: 114.5 })).toBe("Y la respuesta.");
    expect(spokenIn(segments, { start: 116, end: 117 })).toBe("");
    expect(spokenIn(segments, { start: 100, end: 100.05 })).toBe("");
  });

  it("is empty without segments, without a span or with an empty span", () => {
    expect(spokenIn(undefined, { start: 110, end: 116 })).toBe("");
    expect(spokenIn([], { start: 110, end: 116 })).toBe("");
    expect(spokenIn(segments, null)).toBe("");
    expect(spokenIn(segments, { start: 120, end: 120 })).toBe("");
  });

  it("cuts a long line with an ellipsis", () => {
    const long = [{ start: 110, end: 116, text: "palabra ".repeat(60) }];
    const text = spokenIn(long, { start: 110, end: 116 }, 50);
    expect(text.length).toBeLessThanOrEqual(50);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("withEdge", () => {
  it("moves the start and keeps the end", () => {
    expect(withEdge({ start: 110, end: 113 }, "start", 111.234, RANGE)).toEqual({ start: 111.23, end: 113 });
  });

  it("moves the end and keeps the start", () => {
    expect(withEdge({ start: 110, end: 113 }, "end", 114.5, RANGE)).toEqual({ start: 110, end: 114.5 });
  });

  it("without a hook, the edge not touched starts a default length away", () => {
    expect(withEdge(null, "start", 120, RANGE)).toEqual({ start: 120, end: 120 + DEFAULT_HOOK_SECONDS });
    expect(withEdge(null, "end", 125, RANGE)).toEqual({ start: 125 - DEFAULT_HOOK_SECONDS, end: 125 });
  });

  it("never leaves the clip", () => {
    expect(withEdge(null, "start", 139, RANGE)).toEqual({ start: 139, end: 140 });
    expect(withEdge(null, "end", 100.1, RANGE).start).toBeGreaterThanOrEqual(100.5);
    expect(withEdge({ start: 110, end: 113 }, "end", 200, RANGE).end).toBe(140);
    expect(withEdge({ start: 110, end: 113 }, "start", 50, RANGE).start).toBe(100);
  });

  it("a hook made from one edge in the middle of the clip is a valid one", () => {
    expect(manualHook(withEdge(null, "start", 120, RANGE), RANGE)).not.toBeNull();
    expect(manualHook(withEdge(null, "end", 125, RANGE), RANGE)).not.toBeNull();
  });

  it("does not modify the hook it was given", () => {
    const current = { start: 110, end: 113 };
    withEdge(current, "start", 111, RANGE);
    expect(current).toEqual({ start: 110, end: 113 });
  });
});

describe("inClipSeconds", () => {
  it("shows seconds from the start of the clip with one decimal", () => {
    expect(inClipSeconds(112.349, 100)).toBe(12.3);
    expect(inClipSeconds(100, 100)).toBe(0);
  });
});
