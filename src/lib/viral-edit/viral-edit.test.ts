import { describe, expect, it } from "vitest";
import { buildTimeline } from "./timeline";
import { keyMoment, pickTemplate, planEdit, templateScores, type DirectorChoice } from "./planner";
import { buildEffectsArgs } from "./render-args";
import { buildViralAss, cleanOverlayText, remapAssTimes, textPositions, wrapLines } from "./ass";
import { analyseBeats, type EditSignals } from "./signals-core";
import { clampPlan, INTENSITY_INFO, nextTemplate, STRONG_EFFECTS, VIRAL_TEMPLATES, viralPlanSchema, type SfxKind, type ViralEffect } from "./plan";
import { buildDirectorPrompt, parseDirectorReply } from "@/lib/ai/viral-director";
import { groupWords, linesFromAss, withoutRepeatedKeywords } from "./lines";

const signals = (overrides: Partial<EditSignals> = {}): EditSignals => ({
  duration: 30,
  moments: [
    { t: 6, kind: "loud", strength: 0.5 },
    { t: 14, kind: "laugh", strength: 0.9 },
    { t: 22, kind: "impact", strength: 0.7 },
  ],
  beats: [],
  drop: null,
  musical: false,
  faces: [{ t: 14, cx: 0.4, cy: 0.3 }],
  ...overrides,
});
const choice = (overrides: Partial<DirectorChoice> = {}): DirectorChoice => ({ template: "hook_punch", hook: "Nadie esperaba esto", punch: { text: "Y SE CAYÓ", at: 14 }, keywords: [{ at: 4, text: "dinero" }, { at: 9, text: "policía" }], reaction: null, keyAt: 14, ...overrides });
const sfxFiles = Object.fromEntries(["whoosh", "impact", "boom", "ding", "riser", "pop", "scratch"].map((kind) => [kind, `${kind}.wav`])) as Record<SfxKind, string>;

describe("buildTimeline", () => {
  it("keeps the clip as it is without time effects", () => {
    const timeline = buildTimeline([{ type: "punch", t: 3, duration: 1, scale: 1.2, cx: 0.5, cy: 0.5 }], 20);
    expect(timeline.changed).toBe(false);
    expect(timeline.duration).toBe(20);
    expect(timeline.map(7)).toBe(7);
  });

  it("adds a freeze, a slow-motion stretch and an instant replay in order", () => {
    const effects: ViralEffect[] = [
      { type: "slowmo", t: 4, duration: 2, speed: 0.5 },
      { type: "freeze", t: 10, duration: 0.5 },
      { type: "replay", t: 14, duration: 2, speed: 0.5 },
    ];
    const timeline = buildTimeline(effects, 20);
    // 20 s + 2 s more for the slow motion + 0.5 s freeze + 4 s replay.
    expect(timeline.duration).toBeCloseTo(26.5, 5);
    expect(timeline.map(5)).toBeCloseTo(6, 5); // halfway through the slow stretch
    expect(timeline.map(9)).toBeCloseTo(11, 5);
    expect(timeline.map(10.5)).toBeCloseTo(12 + 0.5 + 0.5, 5); // after the freeze
    // The replay starts when [14, 16] ends (18.5 s into the edited clip) and runs at half speed.
    expect(timeline.mapReplay(15)).toBeCloseTo(20.5, 5);
    expect(timeline.pieces.filter((piece) => piece.kind === "play" && piece.replay)).toHaveLength(1);
  });

  it("ignores a second overlapping slow-motion stretch", () => {
    const timeline = buildTimeline([{ type: "slowmo", t: 2, duration: 3, speed: 0.5 }, { type: "slowmo", t: 4, duration: 3, speed: 0.5 }], 10);
    expect(timeline.duration).toBeCloseTo(13, 5);
  });
});

describe("planEdit", () => {
  it("builds a valid plan for every template and intensity", () => {
    for (const template of VIRAL_TEMPLATES) {
      for (const intensity of ["soft", "normal", "max"] as const) {
        const plan = planEdit({ template, intensity, tone: "funny", signals: signals({ beats: Array.from({ length: 40 }, (_, index) => 1 + index * 0.6), drop: 12, musical: template === "beat" }), choice: choice({ template }) });
        expect(viralPlanSchema.safeParse(plan).success, `${template}/${intensity}`).toBe(true);
        expect(plan.effects.some((effect) => effect.type === "text" && effect.kind === "hook")).toBe(true);
        expect(plan.effects.every((effect) => effect.t >= 0 && effect.t < 30)).toBe(true);
      }
    }
  });

  it("keeps secondary strong effects apart by the intensity's spacing", () => {
    const busy = signals({ moments: Array.from({ length: 25 }, (_, index) => ({ t: 1 + index, kind: "loud" as const, strength: 0.8 })) });
    for (const intensity of ["soft", "normal", "max"] as const) {
      const plan = planEdit({ template: "hook_punch", intensity, tone: "funny", signals: busy, choice: choice({ punch: { text: null, at: 14 }, keywords: [] }) });
      const strong = plan.effects.filter((effect) => STRONG_EFFECTS.has(effect.type) && effect.type === "punch").map((effect) => effect.t).sort((a, b) => a - b);
      for (let index = 1; index < strong.length; index += 1) expect(strong[index] - strong[index - 1]).toBeGreaterThanOrEqual(INTENSITY_INFO[intensity].spacing - 1e-6);
    }
  });

  it("lands the reaction zoom on the face after the freeze", () => {
    const plan = planEdit({ template: "reaction", intensity: "normal", tone: "funny", signals: signals(), choice: choice({ template: "reaction", keyAt: 14 }) });
    const freeze = plan.effects.find((effect) => effect.type === "freeze");
    const punch = plan.effects.find((effect) => effect.type === "punch" && effect.t > 14);
    expect(freeze?.t).toBe(14);
    expect(punch).toMatchObject({ cx: 0.4, cy: 0.3 });
    expect(plan.effects.some((effect) => effect.type === "text" && effect.kind === "reaction" && effect.text === "JAJAJA")).toBe(true);
  });

  it("puts the replay's own effects on the replay", () => {
    const plan = planEdit({ template: "epic_replay", intensity: "normal", tone: "epic", signals: signals(), choice: choice({ template: "epic_replay", keyAt: 22 }) });
    expect(plan.effects.find((effect) => effect.type === "replay")).toMatchObject({ t: 20.6 });
    expect(plan.effects.filter((effect) => "onReplay" in effect && effect.onReplay).length).toBeGreaterThanOrEqual(4);
  });
});

describe("template choice", () => {
  it("follows what the clip contains", () => {
    expect(pickTemplate(signals({ musical: true, drop: 10 }), { wordsPerSecond: 0.5, action: false, music: true })).toBe("beat");
    expect(pickTemplate(signals(), { wordsPerSecond: 1, action: false, music: false })).toBe("reaction");
    expect(pickTemplate(signals({ moments: [{ t: 10, kind: "impact", strength: 0.8 }] }), { wordsPerSecond: 0.5, action: true, music: false })).toBe("epic_replay");
    expect(pickTemplate(signals({ moments: [] }), { wordsPerSecond: 3, action: false, music: false })).toBe("storytime");
  });

  it("is nudged by the creator's results", () => {
    const scores = templateScores([{ template: "storytime", rating: "great" }, { template: "storytime", rating: "great" }, { template: "storytime", rating: "great" }, { template: "reaction", rating: "poor" }]);
    expect(scores.storytime).toBeCloseTo(0.6);
    expect(scores.reaction).toBeLessThan(0);
    expect(pickTemplate(signals({ moments: [{ t: 14, kind: "laugh", strength: 0.3 }] }), { wordsPerSecond: 3, action: false, music: false }, scores)).toBe("storytime");
  });

  it("tries a template not used yet", () => {
    expect(nextTemplate("hook_punch")).toBe("reaction");
    expect(nextTemplate("hook_punch", ["reaction", "beat"])).toBe("storytime");
    expect(VIRAL_TEMPLATES).toContain(nextTemplate("epic_replay", [...VIRAL_TEMPLATES]));
  });

  it("finds the strongest moment of the wanted kinds", () => {
    expect(keyMoment(signals())).toBe(14);
    expect(keyMoment(signals({ moments: [] }))).toBe(18);
  });
});

describe("buildEffectsArgs", () => {
  it("renders a plain plan without splitting the clip", () => {
    const plan = planEdit({ template: "hook_punch", intensity: "normal", tone: "funny", signals: signals(), choice: choice() });
    const { args, ass } = buildEffectsArgs({ plan, duration: 30, width: 1080, height: 1920, fps: 60, hasAudio: true, input: "in.mp4", output: "out.mp4", sfxFiles, assName: "viral.ass" });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).not.toContain("split=");
    expect(graph).toContain("eval=frame");
    expect(graph).toContain("ass=viral.ass");
    expect(graph).toContain("amix=");
    expect(ass).toContain("NADIE ESPERABA ESTO");
    expect(args).toContain("impact.wav");
  });

  it("splits and joins the clip for freezes and replays, with silence where the picture holds", () => {
    const plan = planEdit({ template: "epic_replay", intensity: "normal", tone: "epic", signals: signals(), choice: choice({ template: "epic_replay", keyAt: 22 }) });
    const { args, timeline } = buildEffectsArgs({ plan, duration: 30, width: 1080, height: 1920, fps: 60, hasAudio: true, input: "in.mp4", output: "out.mp4", sfxFiles, assName: "viral.ass" });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).toContain(`concat=n=${timeline.pieces.length}:v=1:a=1`);
    expect(graph).toContain("asetrate=24000");
    expect(args[args.indexOf("-t") + 1]).toBe(String(Number(timeline.duration.toFixed(3))));
  });

  it("works for a clip without sound", () => {
    const plan = planEdit({ template: "reaction", intensity: "max", tone: "funny", signals: signals(), choice: choice({ template: "reaction" }) });
    const { args } = buildEffectsArgs({ plan, duration: 30, width: 1080, height: 1920, fps: 30, hasAudio: false, input: "in.mp4", output: "out.mp4", sfxFiles, assName: "viral.ass" });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).not.toContain("[0:a]");
    expect(graph).toContain("anullsrc");
  });
});

describe("text", () => {
  it("removes emoji and ASS codes", () => {
    expect(cleanOverlayText("{\\b1}Hola 💀😂 mundo")).toBe("Hola mundo");
    expect(buildViralAss([{ start: 0, end: 1, text: "😂", kind: "keyword" }], 1080, 1920)).toBeNull();
  });
});

describe("analyseBeats", () => {
  it("finds regular beats and the drop", () => {
    const step = 0.02;
    const onset = Array.from({ length: 1000 }, (_, index) => (index % 25 === 0 ? 10 : 1));
    const rms = Array.from({ length: 1000 }, (_, index) => (index < 500 ? -30 : -14));
    const result = analyseBeats(onset, rms, step, 20);
    expect(result.musical).toBe(true);
    expect(result.beats.length).toBeGreaterThan(30);
    expect(result.drop).toBeGreaterThan(9);
    expect(result.drop).toBeLessThan(11);
  });
});

describe("director", () => {
  it("parses a reply and keeps texts short and inside the clip", () => {
    const reply = 'Aquí va: {"template":"reaction","hook":"POV: tu amigo dice que no le da miedo la policía 💀","key_at":14.2,"punch_text":"Y salió corriendo como nunca jamás","punch_at":null,"keywords":[{"at":3,"text":"policía"},{"at":3.5,"text":"muy cerca"},{"at":40,"text":"fuera"}],"reaction":"NOOOOOOOOOOOOOOOO"}';
    const parsed = parseDirectorReply(reply, { template: null, avoid: [], duration: 30 });
    expect(parsed?.template).toBe("reaction");
    expect(parsed?.hook?.length).toBeLessThanOrEqual(45);
    expect(parsed?.hook).not.toContain("💀");
    expect(parsed?.punch).toMatchObject({ at: 14.2 });
    expect(parsed?.punch?.text?.length).toBeLessThanOrEqual(28);
    expect(parsed?.keywords).toEqual([{ at: 3, text: "policía" }]);
    expect(parsed?.reaction?.length).toBeLessThanOrEqual(14);
  });

  it("refuses a template the user already tried and keeps a fixed one", () => {
    const reply = '{"template":"beat","hook":"x"}';
    expect(parseDirectorReply(reply, { template: null, avoid: ["beat"], duration: 30 })).toBeNull();
    expect(parseDirectorReply(reply, { template: "storytime", avoid: [], duration: 30 })?.template).toBe("storytime");
    expect(parseDirectorReply("no json", { template: null, avoid: [], duration: 30 })).toBeNull();
  });

  it("asks for texts tied to the clip and lists only the allowed templates", () => {
    const prompt = buildDirectorPrompt({ title: "T", hook: "H", language: "es", tone: "funny", intensity: "normal", template: null, avoid: ["beat"], lines: [{ start: 1, end: 2, text: "hola" }], signals: signals(), results: [{ template: "reaction", great: 2, ok: 0, poor: 0 }] });
    expect(prompt).not.toContain("- beat:");
    expect(prompt).toContain("- storytime:");
    expect(prompt).toContain("would fit any other video is wrong");
    expect(prompt).toContain("reaction: 2 worked");
  });
});

describe("clampPlan", () => {
  it("drops effects past the end and shortens the rest", () => {
    const plan = clampPlan({ template: "hook_punch", vivid: true, loop: true, effects: [{ type: "text", t: 9, duration: 5, text: "x", kind: "keyword" }, { type: "flash", t: 12, duration: 0.1 }] }, 10);
    expect(plan.effects).toHaveLength(1);
    expect(plan.effects[0]).toMatchObject({ duration: 1 });
  });
});

describe("spoken lines", () => {
  it("reads the caption lines back from the ASS file, merging word-by-word repeats", () => {
    const ass = ["[Events]", "Dialogue: 0,0:00:01.00,0:00:01.40,Default,,0,0,0,,{\\c&H00FFFF&}HOLA{\\c} AMIGOS", "Dialogue: 0,0:00:01.40,0:00:02.10,Default,,0,0,0,,HOLA {\\c&H00FFFF&}AMIGOS", "Dialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,otra, frase"].join("\n");
    expect(linesFromAss(ass)).toEqual([{ start: 1, end: 2.1, text: "HOLA AMIGOS" }, { start: 3, end: 4, text: "otra, frase" }]);
    expect(linesFromAss(null)).toEqual([]);
  });

  it("groups loose words into short lines", () => {
    const words = [{ start: 0, end: 0.3, text: "uno" }, { start: 0.4, end: 0.6, text: "dos" }, { start: 2, end: 2.3, text: "tres" }];
    expect(groupWords(words)).toEqual([{ start: 0, end: 0.6, text: "uno dos" }, { start: 2, end: 2.3, text: "tres" }]);
  });
});

describe("text placement", () => {
  it("wraps long texts into balanced lines", () => {
    expect(wrapLines("NADIE ESPERABA LO QUE PASA AL FINAL", 20)).toEqual(["NADIE ESPERABA LO", "QUE PASA AL FINAL"]);
    expect(wrapLines("JAJAJA", 10)).toEqual(["JAJAJA"]);
  });

  it("keeps texts off the face", () => {
    // Webcam on top: below the face. Face in the middle: above the head.
    const high = textPositions(0.16);
    expect(high.hook).toBeGreaterThan(0.3);
    expect(high.center).toBeGreaterThan(high.hook);
    const middle = textPositions(0.45);
    expect(middle.center).toBeLessThan(0.3);
    expect(textPositions(null).hook).toBe(0.1);
  });

  it("splits the clip's captions across slow motion, freezes and replays", () => {
    const ass = ["[Events]", "Dialogue: 0,0:00:03.00,0:00:08.00,Default,,0,0,0,,hola"].join("\n");
    const timeline = buildTimeline([{ type: "freeze", t: 5, duration: 1 }, { type: "replay", t: 6, duration: 2, speed: 0.5 }], 12);
    const rows = remapAssTimes(ass, timeline.pieces).split("\n").filter((row) => row.startsWith("Dialogue:")).map((row) => row.split(",").slice(1, 3).join(" -> "));
    // 3–5 s as it is; the frozen picture (5–6 s) has no caption; 5–8 s goes on at 6–9 s; the replay (6–8 s at half speed) shows it again at 9–13 s.
    expect(rows).toEqual(["0:00:03.00 -> 0:00:05.00", "0:00:06.00 -> 0:00:09.00", "0:00:09.00 -> 0:00:13.00"]);
  });

  it("burns the captions after the zoom and before the viral texts", () => {
    const plan = planEdit({ template: "hook_punch", intensity: "normal", tone: "funny", signals: signals(), choice: choice() });
    const { args, captions } = buildEffectsArgs({ plan, duration: 30, width: 1080, height: 1920, fps: 60, hasAudio: true, input: "in.mp4", output: "out.mp4", sfxFiles, assName: "viral.ass", captionsAss: "Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,hola", captionsAssName: "captions.ass", headY: 0.2 });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph.indexOf("crop=")).toBeLessThan(graph.indexOf("ass=captions.ass"));
    expect(graph.indexOf("ass=captions.ass")).toBeLessThan(graph.indexOf("ass=viral.ass"));
    expect(captions).toContain("hola");
  });
});

describe("review fixes", () => {
  it("leaves out pop-up words the captions already show", () => {
    const lines = [{ start: 10, end: 12, text: "pero por qué llora el policía" }, { start: 24, end: 26, text: "y el Supra" }];
    const keywords = [{ at: 10.4, text: "¿POR QUÉ LLORA?" }, { at: 14.2, text: "1º DÍA" }, { at: 24.8, text: "EL SUPRA" }, { at: 26.3, text: "ENDEMONIADO" }];
    expect(withoutRepeatedKeywords(keywords, lines).map((keyword) => keyword.text)).toEqual(["1º DÍA", "ENDEMONIADO"]);
  });

  it("does not draw the ordinal sign as a degree sign and puts the hook in at most two lines", () => {
    expect(cleanOverlayText("su 1º día")).toBe("su 1 día");
    const ass = buildViralAss([{ start: 0, end: 2, text: "¿Por qué llora el policía en su 1º día?", kind: "hook" }], 1080, 1920, 0.16) ?? "";
    expect(ass.split("\\N").length).toBeLessThanOrEqual(2);
    expect(ass).toContain("BorderStyle");
    expect(ass).toMatch(/Style: Hook,Arial Black,74,.*,3,16,0,5/);
  });
});

describe("small punches", () => {
  it("are limited to about one per 12 s (8 s at Máximo) and none at Suave", () => {
    const busy = signals({ duration: 60, moments: Array.from({ length: 30 }, (_, index) => ({ t: 2 + index * 1.9, kind: "loud" as const, strength: 0.8 })) });
    const small = (intensity: "soft" | "normal" | "max") => planEdit({ template: "hook_punch", intensity, tone: "funny", signals: busy, choice: choice({ punch: { text: null, at: 30 }, keywords: [] }) })
      .effects.filter((effect) => effect.type === "punch" && effect.t !== 30).length;
    expect(small("soft")).toBe(0);
    expect(small("normal")).toBeLessThanOrEqual(5);
    expect(small("max")).toBeLessThanOrEqual(8);
  });
});
