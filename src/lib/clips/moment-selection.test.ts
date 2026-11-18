import { describe, expect, it } from "vitest";
import { buildJudgePrompt, excerptForJudge, judgeScore, mergeVisualVerdict, parseJudgeReply, rankPool, type JudgeVerdict } from "./judge";
import { openingCheck } from "./opening";
import { parseHeatmap, replayCues, replayStrength, type HeatSegment } from "./replay-heatmap";
import { applyRefinements, buildCutPoints, buildClipInstructions, clipRequestSchema, clipSelectionScoreFloor, formatReplayCues, MIN_CLIP_SCORE, normalizeCandidates, POOL_MIN_SCORE, type ClipCandidate, type SelectedClip, type TimedSegment } from "./select";
import { clipSignals, paceScore, signalScore, speechPace, type ClipSignals } from "./signals";

const none: ClipSignals = { replay: null, audio: null, motion: null, pace: null };

/** A YouTube graph: 20 pieces of 30 s; values given per piece. */
const graph = (values: number[]) => values.map((value, index) => ({ start_time: index * 30, end_time: (index + 1) * 30, value }));

describe("lo más repetido de YouTube", () => {
  it("lee la gráfica de yt-dlp", () => {
    const values = [0.2, 0.3, 0.9, 1, 0.7, 0.3, 0.2, 0.2, 0.5, 0.4];
    const segments = parseHeatmap(graph(values));
    expect(segments).toHaveLength(10);
    expect(segments[3]).toEqual({ start: 90, end: 120, value: 1 });
  });

  it("ignora gráficas planas, cortas o dañadas", () => {
    expect(parseHeatmap(undefined)).toEqual([]);
    expect(parseHeatmap([{ start_time: "a" }])).toEqual([]);
    expect(parseHeatmap(graph([0.5, 0.5, 0.5, 0.52, 0.5, 0.5]))).toEqual([]);
    expect(parseHeatmap(graph([0.1, 1, 0.2]))).toEqual([]);
  });

  it("encuentra los tramos que la gente repitió, uniendo los vecinos", () => {
    const cues = replayCues(parseHeatmap(graph([0.2, 0.3, 0.7, 1, 0.8, 0.3, 0.2, 0.65, 0.3, 0.2])));
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({ startSeconds: 60, endSeconds: 150, peakSeconds: 105 });
    expect(cues[0].strength).toBe(83);
    expect(cues[1]).toMatchObject({ startSeconds: 210, endSeconds: 240, strength: 65 });
  });

  it("mide cuánto se vio un tramo del clip", () => {
    const segments: HeatSegment[] = parseHeatmap(graph([0.2, 0.3, 0.7, 1, 0.8, 0.3, 0.2, 0.65, 0.3, 0.2]));
    const peak = replayStrength(segments, 70, 130)!;
    expect(peak.max).toBe(1);
    expect(peak.mean).toBeGreaterThan(0.7);
    expect(replayStrength(segments, 600, 660)).toBeNull();
  });

  it("se la cuenta a la IA como la mejor pista", () => {
    const text = formatReplayCues([{ startSeconds: 60, endSeconds: 150, peakSeconds: 105, strength: 83 }]);
    expect(text).toContain("[60-150 s | most replayed at 105 s | audience interest 83/100]");
    expect(text).toContain("real viewer data");
    expect(formatReplayCues(undefined)).toBe("");
    expect(buildClipInstructions({ maxClips: 5, layout: "follow", duration: "auto", contentMode: "general", motionTarget: "auto" } as never, "es", [], { replayCues: [{ startSeconds: 60, endSeconds: 150, peakSeconds: 105, strength: 83 }] })).toContain("<most_replayed_moments>");
  });
});

describe("señales medibles", () => {
  const segments: TimedSegment[] = [{ start: 0, end: 30, text: Array.from({ length: 80 }, () => "palabra").join(" ") }, { start: 30, end: 60, text: "uno dos tres" }];

  it("el ritmo premia el habla ágil y castiga el silencio", () => {
    expect(paceScore(2.7, 0)).toBe(1);
    expect(paceScore(0.4, 0)).toBe(0);
    expect(paceScore(2.7, 0.5)).toBeLessThan(0.5);
    expect(paceScore(6, 0)).toBeLessThan(0.2);
    expect(speechPace({ start: 0, end: 30 }, segments).wordsPerSecond).toBeCloseTo(80 / 30, 2);
    expect(speechPace({ start: 30, end: 60 }, segments).wordsPerSecond).toBeLessThan(0.2);
  });

  it("combina lo repetido, el volumen y el ritmo de un clip", () => {
    const heatmap = parseHeatmap(graph([0.2, 0.3, 0.7, 1, 0.8, 0.3, 0.2, 0.65, 0.3, 0.2]));
    const loud = clipSignals({ start: 70, end: 130 }, { heatmap, segments: [{ start: 70, end: 130, text: Array.from({ length: 150 }, () => "x").join(" ") }], audioCues: [{ startSeconds: 100, endSeconds: 108, peakSeconds: 104, excessDb: 12 }, { startSeconds: 500, endSeconds: 505, peakSeconds: 502, excessDb: 9 }] });
    expect(loud.replay).toBeGreaterThan(0.8);
    expect(loud.audio).toBeGreaterThan(0.65);
    expect(loud.pace).toBeGreaterThan(0.9);
    const quiet = clipSignals({ start: 300, end: 360 }, { heatmap, segments, audioCues: [{ startSeconds: 100, endSeconds: 108, peakSeconds: 104, excessDb: 12 }] });
    expect(quiet.audio).toBeNull();
    expect(clipSignals({ start: 0, end: 60 }, { segments: [] })).toEqual({ replay: null, audio: null, motion: null, pace: null });
  });

  it("sin ninguna señal no mueve nada, y con señales fuertes lo dice", () => {
    expect(signalScore(none)).toEqual({ score: null, notes: [], evidence: [] });
    const strong = signalScore({ replay: 0.9, audio: 0.8, motion: null, pace: 0.9 });
    expect(strong.score).toBeGreaterThan(80);
    expect(strong.notes).toEqual(["parte muy repetida en YouTube", "pico de energía de audio", "ritmo ágil"]);
    expect(strong.evidence[0]).toContain("replayed");
  });
});

describe("los primeros 3 segundos", () => {
  const check = (segments: TimedSegment[], range = { start: 0, end: 50 }) => openingCheck(range, { segments, points: buildCutPoints(segments, null), minSeconds: 20 });

  it("quita un saludo suelto del inicio", () => {
    const result = check([{ start: 0, end: 2, text: "Hola, ¿qué tal?" }, { start: 2.2, end: 9, text: "Hoy te cuento cómo perdí todo mi dinero en un mes." }, { start: 9, end: 50, text: "Fue así." }]);
    expect(result).toEqual({ problem: "greeting", newStart: 2.2, penalty: 0 });
  });

  it("quita el silencio antes de la primera palabra", () => {
    const result = check([{ start: 3, end: 9, text: "Perdí todo mi dinero en un mes." }, { start: 9, end: 50, text: "Fue así." }]);
    expect(result.problem).toBe("dead_air");
    expect(result.newStart).toBeCloseTo(2.7, 5);
  });

  it("no recorta un saludo largo ni una referencia, solo baja un poco el puntaje", () => {
    const long = check([{ start: 0, end: 12, text: "Hola a todos y bienvenidos al canal de hoy vamos a hablar de cómo perdí todo mi dinero." }, { start: 12, end: 50, text: "Fue así." }]);
    expect(long).toEqual({ problem: "long_greeting", newStart: null, penalty: 3 });
    const reference = check([{ start: 0, end: 8, text: "Eso fue lo que nunca me dijeron." }, { start: 8, end: 50, text: "Fue así." }]);
    expect(reference).toEqual({ problem: "reference", newStart: null, penalty: 2 });
  });

  it("deja en paz un buen arranque, y un «pues» que abre una frase de verdad", () => {
    expect(check([{ start: 0, end: 8, text: "Perdí todo mi dinero en un solo mes." }, { start: 8, end: 50, text: "Fue así." }]).problem).toBeNull();
    expect(check([{ start: 0, end: 9, text: "Pues resulta que mi socio vendió todo sin avisarme." }, { start: 9, end: 50, text: "Fue así." }]).problem).toBeNull();
  });

  it("si recortar el saludo dejaría el clip más corto que el mínimo, no lo recorta", () => {
    const result = openingCheck({ start: 0, end: 21 }, { segments: [{ start: 0, end: 2, text: "Hola, ¿qué tal?" }, { start: 2.2, end: 21, text: "Sigue la historia." }], points: buildCutPoints([{ start: 0, end: 2, text: "Hola, ¿qué tal?" }, { start: 2.2, end: 21, text: "Sigue la historia." }], null), minSeconds: 20 });
    expect(result).toEqual({ problem: "long_greeting", newStart: null, penalty: 3 });
  });
});

describe("el segundo revisor", () => {
  const verdict = (number: number, overall: number, mean = overall / 10, repeats: number | null = null): JudgeVerdict => ({ number, hook: mean, standalone: mean, payoff: mean, emotion: mean, novelty: mean, overall, repeats, note: "" });
  const clip = (index: number, score: number): SelectedClip => ({ rank: index, startSeconds: index * 100, endSeconds: index * 100 + 50, title: `Clip ${index}`, hook: "gancho", reason: "porque sí", score, hashtags: [], excerpt: `texto ${index}` });

  it("lee la respuesta aunque venga con texto alrededor o como lista", () => {
    const reply = '{"clips":[{"number":1,"hook":8,"standalone":7,"payoff":9,"emotion":6,"novelty":7,"overall":82,"repeats":null,"note":"buen remate"}]}';
    expect(parseJudgeReply(reply)?.[0]).toMatchObject({ number: 1, overall: 82, repeats: null, note: "buen remate" });
    expect(parseJudgeReply(`Aquí va:\n${reply}\nListo.`)?.[0].overall).toBe(82);
    expect(parseJudgeReply(`[${reply.slice(10, -2)}]`)?.[0].payoff).toBe(9);
    expect(parseJudgeReply('{"clips":[{"number":"2","hook":"11","standalone":7,"payoff":9,"emotion":6,"novelty":7,"overall":120}]}')?.[0]).toMatchObject({ number: 2, hook: 10, overall: 100 });
    expect(parseJudgeReply("no es json")).toBeNull();
    expect(parseJudgeReply('{"clips":[{"number":1}]}')).toBeNull();
  });

  it("da más peso al revisor independiente que a la nota preliminar de búsqueda", () => {
    expect(judgeScore(verdict(1, 90, 9))).toBe(90);
    expect(judgeScore(verdict(1, 80, 5))).toBe(73);
    const ranked = rankPool([clip(1, 80), clip(2, 90)], new Map([[1, verdict(1, 90, 9)], [2, verdict(2, 60, 6)]]), [none, none], { limit: 5, minScore: 60 });
    expect(ranked.map((item) => [item.title, item.score])).toEqual([["Clip 1", 88], ["Clip 2", 66]]);
    expect(ranked.map((item) => item.rank)).toEqual([1, 2]);
  });

  it("califica un gran clip educativo sin castigar que no sea dramático", () => {
    const educational: JudgeVerdict = { number: 1, hook: 9.5, standalone: 9.5, payoff: 9.5, emotion: 2, novelty: 9.5, overall: 94, repeats: null, note: "" };
    expect(judgeScore(educational, { editorialProfile: "educational" })).toBeGreaterThanOrEqual(90);
    expect(judgeScore(educational, { editorialProfile: "educational" })).toBeGreaterThan(judgeScore(educational));
    const published = rankPool([clip(1, 95)], new Map([[1, educational]]), [none], { limit: 1, minScore: 82, editorialProfile: "educational" });
    expect(published[0]?.score).toBeGreaterThanOrEqual(90);
  });

  it("usa el análisis visual como apoyo y no deja que una valoración visual baja borre el contenido", () => {
    const semantic = verdict(1, 92, 9.2);
    const visual = verdict(1, 50, 5);
    const merged = mergeVisualVerdict(semantic, visual, { layout: "follow", editorialProfile: "podcast" });
    expect(merged.overall).toBe(87);
    expect(merged.payoff).toBe(9);
    expect(merged.novelty).toBe(9.2);
  });

  it("usa el objetivo del encuadre solo para desempatar momentos parecidos, sin cambiar puntajes ni cantidad", () => {
    const candidates = [clip(1, 80), clip(2, 80)];
    const verdicts = new Map<number, JudgeVerdict>([
      [1, { number: 1, hook: 10, standalone: 5, payoff: 5, emotion: 5, novelty: 5, overall: 80, repeats: null, note: "" }],
      [2, { number: 2, hook: 5, standalone: 7, payoff: 9, emotion: 5, novelty: 4, overall: 80, repeats: null, note: "" }],
    ]);
    const before = rankPool(candidates, verdicts, [none, none], { limit: 2, minScore: 0 });
    const follow = rankPool(candidates, verdicts, [none, none], { limit: 2, minScore: 0, layout: "follow" });

    expect(before.map((item) => item.title)).toEqual(["Clip 1", "Clip 2"]);
    expect(follow.map((item) => item.title)).toEqual(["Clip 2", "Clip 1"]);
    expect(follow).toHaveLength(before.length);
    expect(follow.map((item) => item.score)).toEqual(before.map((item) => item.score));
    expect(rankPool(candidates, verdicts, [none, none], { limit: 2, minScore: 0, layout: "follow" }).filter((item) => item.score >= 70)).toHaveLength(2);
  });

  it("separa clips con notas distintas y descarta el tercero bajo el umbral", () => {
    const ranked = rankPool([clip(1, 85), clip(2, 85), clip(3, 85)], new Map([[1, verdict(1, 92, 9)], [2, verdict(2, 75, 7)], [3, verdict(3, 58, 5)]]), [none, none, none], { limit: 5, minScore: 70 });
    expect(ranked.map((item) => item.score)).toEqual([91, 76]);
  });

  it("las señales mueven el puntaje como mucho 12 puntos y no cambian nada sin datos", () => {
    const strong: ClipSignals = { replay: 1, audio: 1, motion: null, pace: 1 };
    const weak: ClipSignals = { replay: 0, audio: 0, motion: null, pace: 0 };
    const ranked = rankPool([clip(1, 80), clip(2, 80), clip(3, 80)], null, [strong, weak, none], { limit: 5, minScore: 60 });
    expect(ranked.map((item) => [item.title, item.score])).toEqual([["Clip 1", 92], ["Clip 3", 80], ["Clip 2", 68]]);
    expect(ranked[0].reason).toBe("porque sí · Señales: parte muy repetida en YouTube, pico de energía de audio, ritmo ágil.");
    expect(ranked[1].reason).toBe("porque sí");
  });

  it("deja fuera lo repetido, lo que no llega al mínimo y lo que pasa del límite", () => {
    const verdicts = new Map([[1, verdict(1, 90, 9)], [2, verdict(2, 88, 9, 1)], [3, verdict(3, 62, 6)], [4, verdict(4, 84, 8)]]);
    const ranked = rankPool([clip(1, 85), clip(2, 85), clip(3, 85), clip(4, 85)], verdicts, [none, none, none, none], { limit: 5, minScore: 80 });
    expect(ranked.map((item) => item.title)).toEqual(["Clip 1", "Clip 4"]);
    expect(rankPool([clip(1, 85), clip(4, 85)], new Map([[1, verdict(1, 90, 9)], [2, verdict(2, 84, 8)]]), [none, none], { limit: 1, minScore: 70 }).map((item) => item.title)).toEqual(["Clip 1"]);
  });

  it("sin respuesta del revisor, queda la primera pasada con el mínimo de siempre", () => {
    const ranked = rankPool([clip(1, 82), clip(2, 66), clip(3, 74)], null, [none, none, none], { limit: 5, minScore: MIN_CLIP_SCORE });
    expect(ranked.map((item) => item.score)).toEqual([82, 74]);
  });

  it("le pide los mismos criterios a todos y le muestra el inicio y el final", () => {
    const long = Array.from({ length: 400 }, (_, index) => `p${index}`).join(" ");
    const shortened = excerptForJudge(long);
    expect(shortened.length).toBeLessThanOrEqual(920);
    expect(shortened.startsWith("p0 p1")).toBe(true);
    expect(shortened.endsWith("p399")).toBe(true);
    const prompt = buildJudgePrompt([{ number: 1, title: "Título", hook: "Gancho", reason: "Razón", score: 84, seconds: 52, excerpt: long, signals: ["a prominent audio-energy peak lands inside the clip; the scan does not identify its source"] }], { sourceTitle: "20 participantes en un reto", videoOverview: "Formato de reto con varias rondas, interacciones y reacciones.", language: "es" });
    expect(prompt).toContain('<clip number="1" seconds="52">');
    expect(prompt).not.toContain("proposer_score");
    expect(prompt).toContain("evidence from the video itself: a prominent audio-energy peak");
    expect(prompt).toContain("Video-wide transcript context (topic and format only");
    expect(prompt).toContain("For a challenge or reality format, count a clear interaction, stakes, escalation, surprise, visible reaction or outcome");
    expect(prompt).toContain("do not require a spoken hook when the supplied frames show the moment");
    expect(prompt).not.toContain("after the first 3 seconds");
    expect(prompt).toContain("A 90+ is allowed when the evidence earns it");
    expect(prompt).toContain("Write note in es.");
    const humorPrompt = buildJudgePrompt([{ number: 1, title: "Meme", hook: "", reason: "", score: 90, seconds: 12, excerpt: "", signals: [] }], { contentMode: "humor" });
    expect(humorPrompt).toContain("For Humor mode, judge whether the real visual or spoken beat works as a short meme");
    expect(humorPrompt).toContain("does the beat reach its punchline, twist, reaction or visual payoff?");
  });
});

describe("la lista más amplia de la primera pasada", () => {
  const segments: TimedSegment[] = Array.from({ length: 12 }, (_, index) => ({ start: index * 10, end: index * 10 + 9.5, text: `Frase número ${index + 1} del video.` }));
  const candidate = (start: number, score: number): ClipCandidate => ({ start_seconds: start, end_seconds: start + 30, title: `Clip ${start}`, hook: "gancho", reason: "razón", score, hashtags: [], payoff: "" });
  const request = { maxClips: 10, layout: "follow", duration: "auto", contentMode: "general", motionTarget: "auto" } as never;

  it("aplica la prioridad elegida: calidad filtra y cantidad conserva la mejor alternativa", () => {
    const quality = clipRequestSchema.parse({ maxClips: 2 });
    const quantity = clipRequestSchema.parse({ maxClips: 2, selectionPolicy: "quantity" });
    const weak = [candidate(0, 68)];

    expect(quality.selectionPolicy).toBe("quality");
    expect(clipSelectionScoreFloor(quality)).toBe(MIN_CLIP_SCORE);
    expect(clipSelectionScoreFloor(quality, true)).toBe(POOL_MIN_SCORE);
    expect(clipSelectionScoreFloor({ ...quality, strictSelection: true })).toBe(82);
    expect(clipSelectionScoreFloor(quantity)).toBe(0);
    expect(normalizeCandidates(weak, { segments, words: null }, quality, 120)).toHaveLength(0);
    expect(normalizeCandidates(weak, { segments, words: null }, quantity, 120)).toHaveLength(1);

    const quantityPrompt = buildClipInstructions(quantity, "es", [], { fillRequestedCount: true });
    expect(quantityPrompt).toContain("Return exactly 2 clips");
    expect(quantityPrompt).toContain("never an inclusion floor");
    expect(buildClipInstructions(quality, "es")).toContain("Find up to 2");
  });

  it("acepta desde 62 solo cuando el revisor decidirá, y desde 70 si no", () => {
    const candidates = [candidate(0, 90), candidate(40, 65), candidate(80, 55)];
    expect(normalizeCandidates(candidates, { segments, words: null }, request, 120, {}, { minScore: POOL_MIN_SCORE })).toHaveLength(2);
    expect(normalizeCandidates(candidates, { segments, words: null }, request, 120)).toHaveLength(1);
  });

  it("no limita a 85 los momentos visuales de deportes de contacto", () => {
    const request = clipRequestSchema.parse({ maxClips: 1, duration: "auto", layout: "motion" });
    const candidate: ClipCandidate = { start_seconds: 30, end_seconds: 80, title: "Acción completa", hook: "La jugada decisiva", reason: "Acción y desenlace visibles", score: 96, hashtags: [], payoff: "" };
    const selected = normalizeCandidates([candidate], {
      segments: [{ start: 0, end: 120, text: "Run it! Run it! Yes!" }],
      words: null,
    }, request, 120, {
      sourceTitle: "RUNIT Run Nation",
      transcriptLanguage: "en",
      visualActionCues: [{ startSeconds: 35, endSeconds: 75, peakSeconds: 52, strength: 90 }],
    });
    expect(selected[0]?.score).toBe(96);
  });

  it("pide una lista de opciones distintas, no solo publicables", () => {
    const pool = buildClipInstructions({ maxClips: 12, layout: "follow", duration: "auto", contentMode: "general", motionTarget: "auto" } as never, "es", [], { candidatePool: true });
    expect(pool).toContain(`scoring at least ${POOL_MIN_SCORE}/100`);
    expect(pool).toContain("A second independent reviewer");
    expect(pool).toContain("62 is an inclusion floor, not a target or score ceiling");
    expect(buildClipInstructions({ maxClips: 12, layout: "follow", duration: "auto", contentMode: "general", motionTarget: "auto" } as never, "es")).toContain(`only publish-ready moments scoring at least ${MIN_CLIP_SCORE}/100`);
  });

  it("mantiene conversaciones en un intercambio y limita esta instrucción al seguimiento general", () => {
    const follow = buildClipInstructions({ maxClips: 5, layout: "follow", duration: "auto", contentMode: "general", motionTarget: "auto" } as never, "es");
    const motion = buildClipInstructions({ maxClips: 5, layout: "motion", duration: "auto", contentMode: "general", motionTarget: "auto" } as never, "es");
    const music = buildClipInstructions({ maxClips: 5, layout: "follow", duration: "auto", contentMode: "music", motionTarget: "auto" } as never, "es");

    expect(follow).toContain("keep each clip centered on one coherent exchange");
    expect(follow).toContain("Do not follow a listener, bystander or crowd reaction as the speaker");
    expect(motion).not.toContain("keep each clip centered on one coherent exchange");
    expect(music).not.toContain("keep each clip centered on one coherent exchange");
  });

  it("después de ajustar los bordes conserva la nota editorial sin volver a calificar el clip", () => {
    const selected = normalizeCandidates([candidate(0, 90)], { segments, words: null }, request, 120, {}, { minScore: POOL_MIN_SCORE }).map((clip) => ({ ...clip, score: 90 }));
    const refined = [{ ...candidate(0, 60), end_seconds: 30 }];
    expect(applyRefinements(selected, refined, { segments, words: null }, request, 120)[0].score).toBe(90);
    expect(applyRefinements(selected, refined, { segments, words: null }, request, 120)).toHaveLength(1);
  });
});
