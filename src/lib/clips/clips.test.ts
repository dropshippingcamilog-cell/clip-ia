import { describe, expect, it } from "vitest";
import { buildAssSubtitles, escapeAssText, paginateWords, wordsForRange } from "@/lib/clips/captions";
import { applyRefinements, buildCutPoints, clipRequestSchema, formatTranscriptForPrompt, nextWordStart, normalizeCandidates, snapToSentences, type TimedSegment, type TimedWord } from "@/lib/clips/select";
import { buildRenderArgs, buildVideoFilter } from "@/lib/video/render";
import { parseRange } from "@/lib/range";

// 120 one-second words: "w0" .. "w119", a sentence break every 10 words.
const words: TimedWord[] = Array.from({ length: 120 }, (_, index) => ({ start: index, end: index + 0.8, text: `w${index}${index % 10 === 9 ? "." : ""}` }));
const segments: TimedSegment[] = Array.from({ length: 12 }, (_, index) => ({ start: index * 10, end: index * 10 + 9.8, text: words.slice(index * 10, index * 10 + 10).map((word) => word.text).join(" ") }));
const candidate = (start: number, end: number, score: number) => ({ start_seconds: start, end_seconds: end, title: `Clip ${start}`, hook: "hook", reason: "reason", score, hashtags: ["#Tag One", "tag_two"], payoff: "" });

describe("clip selection", () => {
  it("formats transcript lines with machine-readable seconds", () => {
    expect(formatTranscriptForPrompt([{ start: 61.25, end: 65, text: " hola ", speaker: "speaker_0" }])).toBe("[61.3-65.0 | 1:01.3] speaker_0: hola");
  });

  it("ranks cut points: punctuation and punctuated segments (Whisper) are strong, phrase breaks weak", () => {
    const points = buildCutPoints(segments, words);
    expect(points.ends.find((point) => point.t === 9.8)?.strength).toBe(2);
    expect(points.ends.find((point) => point.t === 0.8)?.strength).toBe(0);
    expect(points.starts.find((point) => point.t === 10)?.strength).toBe(2);
    // Whisper words carry no punctuation; the segment that ends with a period closes the sentence, a pause closes a phrase.
    const bare = [{ start: 0, end: 0.5, text: "hola" }, { start: 0.6, end: 1, text: "mundo" }, { start: 1.1, end: 1.5, text: "otra" }, { start: 3, end: 3.5, text: "idea" }];
    expect(buildCutPoints([{ start: 0, end: 1, text: "Hola mundo." }, { start: 1.1, end: 3.5, text: "otra idea" }], bare).ends.map((point) => point.strength)).toEqual([0, 2, 1, 2]);
  });

  it("ends clips at the end of a sentence, never mid-sentence, and respects min and max with whole sentences", () => {
    const points = buildCutPoints(segments, words);
    // A proposed end in the middle of a sentence moves to where that sentence finishes.
    expect(snapToSentences(10.4, 25, points, 10, 90, null)).toEqual({ start: 10, end: 29.97 });
    // Too long: the latest sentence end that fits, not a hard cut at the maximum.
    expect(snapToSentences(0, 100, points, 10, 30, null)).toEqual({ start: 0, end: 29.97 });
    // Too short: extended to a sentence end past the minimum.
    expect(snapToSentences(0, 5, points, 30, 90, null)).toEqual({ start: 0, end: 29.97 });
    // A start inside a sentence goes back to where that sentence (the hook) begins.
    expect(snapToSentences(16, 45, points, 10, 90, null)!.start).toBe(10);
  });

  it("keeps the best clip when candidates overlap and ranks by score", () => {
    const request = clipRequestSchema.parse({ maxClips: 5 });
    const result = normalizeCandidates([candidate(0, 30, 60), candidate(5, 35, 90), candidate(60, 90, 70)], { segments, words }, request, 120);
    expect(result.map((clip) => [clip.rank, clip.startSeconds, clip.score])).toEqual([[1, 0, 90], [2, 60, 70]]);
    expect(result[0].hashtags).toEqual(["TagOne", "tag_two"]);
    expect(result[0].excerpt).toContain("w0");
  });

  it("clamps scores and respects the media duration", () => {
    const request = clipRequestSchema.parse({});
    const [clip] = normalizeCandidates([candidate(80, 130, 140)], { segments, words }, request, 115);
    expect(clip.score).toBe(100);
    expect(clip.endSeconds).toBeLessThanOrEqual(115);
  });

  it("applies second-pass ranges and keeps the first cut when the model skipped a clip", () => {
    const request = clipRequestSchema.parse({});
    const first = normalizeCandidates([candidate(0, 30, 80), candidate(60, 90, 70)], { segments, words }, request, 120);
    const refined = applyRefinements(first, [{ ...candidate(0, 45, 85), title: "Mejor título" }], { segments, words }, request, 120);
    expect(refined.map((clip) => [clip.startSeconds, clip.endSeconds, clip.title])).toEqual([[0, 49.97, "Mejor título"], [60, 89.97, "Clip 60"]]);
  });
});

describe("captions", () => {
  it("shifts words to clip time and estimates timings when words are missing", () => {
    const [first] = wordsForRange(words, segments, 10, 12);
    expect(first.text).toBe("w10");
    expect(first.start).toBe(0);
    expect(first.end).toBeCloseTo(0.8);
    const estimated = wordsForRange(null, [{ start: 0, end: 4, text: "uno dos" }], 0, 4);
    expect(estimated).toHaveLength(2);
    expect(estimated[1].start).toBeCloseTo(estimated[0].end);
  });

  it("keeps precise words from available chunks and fills only untimed words or chunk ranges", () => {
    const mixed = wordsForRange(
      [{ start: 0.1, end: 0.45, text: "uno" }],
      [{ start: 0, end: 1, text: "uno dos" }, { start: 2, end: 4, text: "tres cuatro" }],
      0,
      4,
    );
    expect(mixed.map((word) => word.text)).toEqual(["uno", "dos", "tres", "cuatro"]);
    expect(mixed[0].start).toBe(0.1);
    expect(mixed[1].start).toBeGreaterThanOrEqual(mixed[0].end);
  });

  it("removes an overlapping duplicate word from chunk boundaries but keeps spoken repetitions", () => {
    const cleaned = wordsForRange(
      [
        { start: 0.1, end: 0.45, text: "Gol" },
        { start: 0.11, end: 0.46, text: "gol." },
        { start: 0.5, end: 0.72, text: "no" },
        { start: 0.73, end: 0.91, text: "no" },
      ],
      [{ start: 0, end: 1, text: "Gol gol no no" }],
      0,
      1,
    );

    expect(cleaned.map((word) => word.text)).toEqual(["Gol", "no", "no"]);
  });

  it("breaks pages at sentence ends and pauses", () => {
    const pages = paginateWords([{ start: 0, end: 0.3, text: "Hola." }, { start: 0.4, end: 0.6, text: "Esto" }, { start: 2, end: 2.3, text: "sigue" }]);
    expect(pages.map((page) => page.map((word) => word.text))).toEqual([["Hola."], ["Esto"], ["sigue"]]);
  });

  it("highlights the active word and neutralises override injection", () => {
    expect(escapeAssText("a{\\pos(1,1)}b\\N")).toBe("a/pos(1,1)b/N");
    const ass = buildAssSubtitles([{ start: 0, end: 0.5, text: "hola" }, { start: 0.5, end: 1, text: "mundo" }]);
    expect(ass).toContain("PlayResY: 1920");
    expect(ass).toContain("Dialogue: 0,0:00:00.00,0:00:00.50,Default,,0,0,0,,{\\c&H0000E5FF&}HOLA{\\r} MUNDO");
    expect(ass).toContain("Dialogue: 0,0:00:00.50,0:00:01.00,Default,,0,0,0,,HOLA {\\c&H0000E5FF&}MUNDO{\\r}");
  });
});

describe("render", () => {
  it("builds crop, blur and audio-only filter graphs", () => {
    expect(buildVideoFilter("crop", true, "captions.ass")).toBe("[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,fps=30,format=yuv420p,ass=captions.ass[v]");
    expect(buildVideoFilter("blur", true, null)).toContain("[bg][fg]overlay=(W-w)/2:(H-h)/2");
    expect(buildVideoFilter("crop", false, null)).toBe("[1:v]format=yuv420p[v]");
  });

  it("keeps a face-aware fixed crop stationary and does not turn it into a blurred frame", () => {
    const graph = buildVideoFilter("crop", true, null, { expression: "420", cropWidth: 606, height: 1080 });
    expect(graph).toContain("crop=w=606:h=1080:x='min(max(420,0),max(0,iw-ow))':y=0");
    expect(graph).not.toContain("[bg]");
  });

  it("allows independently sized panels when two selected subjects differ in scale", () => {
    const graph = buildVideoFilter("motion", true, null, {
      expression: "10",
      cropWidth: 400,
      height: 700,
      split: {
        shots: [{ start: 0, end: 20 }],
        windowWidth: 360,
        windowHeight: 320,
        top: { x: "20", y: "30", width: 520, height: 462 },
        bottom: { x: "60", y: "40" },
      },
    });
    // Each panel is made only for the frames of the split shots (see onlyDuring).
    expect(graph).toContain("[first]select='between(t,0,20)',crop=w=520:h=462:");
    expect(graph).toContain("[second]select='between(t,0,20)',crop=w=360:h=320:");
  });

  it("seeks on the input and adds a colour source for audio-only media", () => {
    const args = buildRenderArgs({ input: "/tmp/in", output: "clip.mp4", start: 12.5, duration: 30, layout: "crop", hasVideo: false, subtitlesFile: null });
    const seek = args.indexOf("-ss");
    expect(args.slice(seek, seek + 8)).toEqual(["-ss", "12.500", "-t", "30.000", "-threads", expect.any(String), "-i", "/tmp/in"]);
    expect(args).toContain("lavfi");
    expect(args.slice(args.indexOf("-crf"), args.indexOf("-crf") + 2)).toEqual(["-crf", "18"]);
    expect(args.at(-1)).toBe("clip.mp4");
  });
});

describe("byte ranges", () => {
  it("parses open, closed and suffix ranges", () => {
    expect(parseRange("bytes=0-", 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=10-19", 100)).toEqual({ start: 10, end: 19 });
    expect(parseRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=200-", 100)).toBe("unsatisfiable");
    expect(parseRange(null, 100)).toBeNull();
  });
});

describe("el margen al final de un clip", () => {
  /** Words that follow each other without a pause (as Deepgram gives them): 0,4 s each, a sentence every 5 words. */
  const continuous: TimedWord[] = Array.from({ length: 100 }, (_, index) => ({ start: index * 0.4, end: (index + 1) * 0.4, text: `p${index}${index % 5 === 4 ? "." : ""}` }));

  it("sin pausa entre frases no entra en la primera palabra de la siguiente (los clips que terminaban en «Aparte», «Entonces», «Lo»)", () => {
    const points = buildCutPoints([], continuous);
    // The sentence ends at 30 s and the next word starts at that same instant: the end is that instant, not 30,37.
    expect(snapToSentences(0, 30, points, 10, 90, null)).toEqual({ start: 0, end: 30 });
  });

  it("con los tiempos de las palabras montados (la siguiente empieza antes de que acabe la anterior) corta en medio del solape", () => {
    const overlapping: TimedWord[] = [
      { start: 0, end: 2, text: "uno" }, { start: 2, end: 4, text: "dos" }, { start: 4, end: 5.2, text: "Ciudad" }, { start: 5.2, end: 5.8, text: "Nevada." },
      { start: 5.64, end: 6.2, text: "Tiene" }, { start: 6.2, end: 6.36, text: "más" }, { start: 6.36, end: 7, text: "poder" },
    ];
    // «Nevada.» ends at 5,8 and «Tiene» starts at 5,64: the cut is at 5,72, not 0,16 s inside «Tiene».
    expect(snapToSentences(0, 5.8, buildCutPoints([], overlapping), 3, 90, null)).toEqual({ start: 0, end: 5.72 });
  });

  it("con una pausa después de la frase conserva el margen de reacción, hasta 0,75 s", () => {
    const paused: TimedWord[] = [...continuous.slice(0, 75), ...continuous.slice(75).map((word) => ({ ...word, start: word.start + 2, end: word.end + 2 }))];
    expect(snapToSentences(0, 30, buildCutPoints([], paused), 10, 90, null)).toEqual({ start: 0, end: 30.75 });
  });

  it("con una pausa corta el margen cabe en ella y no llega a la palabra siguiente", () => {
    const short: TimedWord[] = [...continuous.slice(0, 75), ...continuous.slice(75).map((word) => ({ ...word, start: word.start + 0.2, end: word.end + 0.2 }))];
    expect(snapToSentences(0, 30, buildCutPoints([], short), 10, 90, null)).toEqual({ start: 0, end: 30.17 });
  });

  it("nextWordStart: la palabra que sigue a un final de palabra, aunque empiece a la vez o antes", () => {
    const points = buildCutPoints([], continuous);
    expect(nextWordStart(points, 30)).toBeCloseTo(30, 6);
    expect(nextWordStart(points, 40)).toBe(Number.POSITIVE_INFINITY);
  });

  it("nextWordStart: un corte dentro de una palabra no deja margen, y uno entre palabras usa la siguiente", () => {
    const points = buildCutPoints([], continuous);
    expect(nextWordStart(points, 30.2)).toBe(30.2);
    const gap = buildCutPoints([], [{ start: 0, end: 1, text: "a" }, { start: 2, end: 3, text: "b" }]);
    expect(nextWordStart(gap, 1.5)).toBe(2);
  });
});
