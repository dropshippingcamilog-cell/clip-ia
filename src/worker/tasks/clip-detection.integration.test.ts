import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDatabase } from "@/lib/db";
import { clips, mediaAssets, transcripts } from "@/lib/db/schema";
import type { ClipCandidate, ClipContext } from "@/lib/clips/select";
import { createAsset, createClip, createJob, createOwner, createProject, jobState, resetDatabase } from "@/test/integration/fixtures";
import { processClipDetection } from "./analysis";

// The AI and the audio scan are replaced; the rest of the clip search runs for real against the test database.
vi.mock("@/lib/ai/clips", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/clips")>()),
  proposeClips: vi.fn(),
  refineClips: vi.fn(),
}));
vi.mock("@/lib/video/audio-energy", () => ({ audioCuesFor: vi.fn(async () => [{ startSeconds: 41, endSeconds: 44, peakSeconds: 42, excessDb: 11 }]) }));
vi.mock("@/lib/video/audio-events", () => ({ audioEventsFor: vi.fn(async () => []) }));
vi.mock("@/lib/ai/clip-judge", () => ({
  judgeClips: vi.fn(async (_config: import("@/lib/ai/clips").ClipModelConfig, candidates: import("@/lib/clips/judge").JudgeClipInput[]) => new Map<number, import("@/lib/clips/judge").JudgeVerdict>(candidates.map(({ number }) => [number, {
    number, hook: 8, standalone: 8, payoff: 8, emotion: 8, novelty: 8, overall: 80, repeats: null, note: "Momento coherente",
  }]))),
}));
vi.mock("@/lib/ai/clip-visual-judge", () => ({
  judgeClipsWithFrames: vi.fn(async (_config: import("@/lib/ai/clips").ClipModelConfig, _path: string, candidates: import("@/lib/clips/judge").JudgeClipInput[]) => new Map<number, import("@/lib/clips/judge").JudgeVerdict>(candidates.map(({ number }) => [number, {
    number, hook: 1, standalone: 1, payoff: 1, emotion: 1, novelty: 1, overall: 10, repeats: null, note: "",
  }]))),
}));
vi.mock("@/lib/video/faces", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/video/faces")>()),
  sampleSparseVisualActionCues: vi.fn(async () => []),
  sampleStreamerVisualActionCues: vi.fn(async () => []),
}));

const ai = await import("@/lib/ai/clips");
const audioEnergy = await import("@/lib/video/audio-energy");
const clipJudge = await import("@/lib/ai/clip-judge");
const clipVisualJudge = await import("@/lib/ai/clip-visual-judge");

/** Sixty sentences of two seconds each. */
const segments = Array.from({ length: 60 }, (_, index) => ({ start: index * 2, end: index * 2 + 1.9, text: `Frase número ${index} del video.` }));

describe("búsqueda de clips", () => {
  beforeEach(async () => {
    await resetDatabase();
    process.env.ANTHROPIC_API_KEY = "anthropic-test-key";
    process.env.CLIPS_REFINE = "false";
    process.env.CLIPS_AUTO_RENDER = "false";
    delete process.env.CLIPS_JUDGE;
    vi.mocked(ai.proposeClips).mockReset();
    vi.mocked(audioEnergy.audioCuesFor).mockReset().mockResolvedValue([{ startSeconds: 41, endSeconds: 44, peakSeconds: 42, excessDb: 11 }]);
    vi.mocked(clipJudge.judgeClips).mockClear();
    vi.mocked(clipVisualJudge.judgeClipsWithFrames).mockClear();
  });

  it("le pasa a la IA los picos de audio y los resultados del creador, y guarda adelanto y títulos alternativos", async () => {
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const asset = await createAsset(owner.id, project.id);
    const transcriptJob = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "completed" });
    await getDatabase().insert(transcripts).values({ jobId: transcriptJob.id, ownerId: owner.id, provider: "deepgram", model: "nova-3", language: "es", text: segments.map((s) => s.text).join(" "), timedSegments: segments });
    // An earlier clip the creator marked as a hit.
    const earlier = await createClip({ ownerId: owner.id, projectId: project.id, assetId: asset.id, jobId: transcriptJob.id, renderState: "completed" });
    await getDatabase().update(clips).set({ title: "El día que todo cambió", performance: { rating: "great", views: 50000, notedAt: new Date().toISOString() } }).where(eq(clips.id, earlier.id));

    let seen: ClipContext | undefined;
    vi.mocked(ai.proposeClips).mockImplementation(async (_config, _segments, _language, _request, _hooks, _existing, context) => {
      seen = context;
      const candidate: ClipCandidate = { start_seconds: 30, end_seconds: 70, title: "La frase que lo explica todo", hook: "Nadie lo esperaba", reason: "Giro fuerte", score: 88, hashtags: ["historia"], payoff: "", teaser_start_seconds: 50, teaser_end_seconds: 53.8, alt_titles: ["Lo que nadie esperaba", "El giro final"] };
      return [candidate];
    });
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", sourceJobId: transcriptJob.id, options: { maxClips: 3, duration: "medium", __workerRecoveryAttempts: 1 } });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    expect((await jobState(job.id)).state).toBe("completed");
    expect(seen?.audioCues).toEqual([{ startSeconds: 41, endSeconds: 44, peakSeconds: 42, excessDb: 11 }]);
    expect(seen?.creatorResults).toEqual([expect.objectContaining({ title: "El día que todo cambió", rating: "great", views: 50000 })]);
    const [saved] = await getDatabase().select().from(clips).where(eq(clips.generationJobId, job.id));
    expect(saved.title).toBe("La frase que lo explica todo");
    expect(saved.titleOptions).toEqual(["Lo que nadie esperaba", "El giro final"]);
    expect(saved.teaser).toEqual({ start: 50, end: 53.8 });
    // A talking clip starts with the improvements chosen for that kind of video.
    expect(saved.renderOptions).toMatchObject({ layout: "follow", autoZoom: true, captionKeywords: true, coldOpen: true });
  });

  it("espera al an\u00e1lisis visual antes de poner valores predeterminados de encuadre en Autom\u00e1tico", async () => {
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const asset = await createAsset(owner.id, project.id);
    const transcriptJob = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "completed" });
    await getDatabase().insert(transcripts).values({ jobId: transcriptJob.id, ownerId: owner.id, provider: "deepgram", model: "nova-3", language: "es", text: segments.map((s) => s.text).join(" "), timedSegments: segments });
    vi.mocked(ai.proposeClips).mockResolvedValue([{
      start_seconds: 30, end_seconds: 70, title: "Una reacci\u00f3n inesperada", hook: "Mira lo que ocurre", reason: "La secuencia tiene contexto", score: 88, hashtags: [], payoff: "La respuesta", teaser_start_seconds: null, teaser_end_seconds: null,
    }]);
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", sourceJobId: transcriptJob.id, options: { maxClips: 1, duration: "medium", layout: "follow", autoLayout: true } });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    const [saved] = await getDatabase().select().from(clips).where(eq(clips.generationJobId, job.id));
    expect(saved.renderOptions?.autoLayout).toBe(true);
    expect(saved.renderOptions?.autoZoom).toBeUndefined();
    expect(saved.renderOptions?.coldOpen).toBeUndefined();
  });

  it("conserva candidatos de 62–69 puntos del rescate para que el segundo revisor decida", async () => {
    process.env.CLIPS_JUDGE = "true";
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const asset = await createAsset(owner.id, project.id);
    const transcriptJob = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "completed" });
    await getDatabase().insert(transcripts).values({ jobId: transcriptJob.id, ownerId: owner.id, provider: "deepgram", model: "nova-3", language: "es", text: segments.map((s) => s.text).join(" "), timedSegments: segments });
    const candidate: ClipCandidate = { start_seconds: 30, end_seconds: 70, title: "El argumento que cambió la conversación", hook: "Esto casi nadie lo entiende", reason: "Desarrolla una idea completa", score: 65, hashtags: [], payoff: "" };
    vi.mocked(ai.proposeClips).mockImplementation(async (_config, _segments, _language, _request, _hooks, _existing, context) => context?.cueFirst ? [candidate] : []);
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", sourceJobId: transcriptJob.id, options: { maxClips: 3, duration: "auto", layout: "follow" } });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    const [saved] = await getDatabase().select().from(clips).where(eq(clips.generationJobId, job.id));
    expect(vi.mocked(clipJudge.judgeClips)).toHaveBeenCalledTimes(1);
    expect(saved?.title).toBe(candidate.title);
    expect(saved.endSeconds - saved.startSeconds).toBeGreaterThanOrEqual(24);
  });

  it("busca momentos complementarios cuando el primer pase solo conserva parte de lo pedido", async () => {
    process.env.CLIPS_JUDGE = "true";
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const asset = await createAsset(owner.id, project.id);
    await getDatabase().update(mediaAssets).set({ hasVideo: false, durationSeconds: 120 }).where(eq(mediaAssets.id, asset.id));
    const transcriptJob = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "completed" });
    await getDatabase().insert(transcripts).values({ jobId: transcriptJob.id, ownerId: owner.id, provider: "deepgram", model: "nova-3", language: "es", text: segments.map((s) => s.text).join(" "), timedSegments: segments });
    const first: ClipCandidate = { start_seconds: 0, end_seconds: 35, title: "La primera respuesta", hook: "Nadie esperaba esta respuesta", reason: "Una idea resuelta", score: 91, hashtags: [], payoff: "" };
    const second: ClipCandidate = { start_seconds: 40, end_seconds: 75, title: "El momento del reto", hook: "Mira lo que responde", reason: "Un giro con contexto", score: 86, hashtags: [], payoff: "" };
    const third: ClipCandidate = { start_seconds: 80, end_seconds: 115, title: "La reacción final", hook: "Esto cambia el reto", reason: "Una consecuencia distinta", score: 84, hashtags: [], payoff: "" };
    let refillAvoid: Array<{ start: number; end: number; title: string }> = [];
    vi.mocked(ai.proposeClips).mockImplementation(async (_config, _segments, _language, _request, _hooks, existing, context) => {
      if (context?.semanticRescue) {
        refillAvoid = existing ?? [];
        return [second, third];
      }
      return [first];
    });
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", sourceJobId: transcriptJob.id, options: { maxClips: 3, duration: "auto", layout: "follow" } });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    const saved = await getDatabase().select().from(clips).where(eq(clips.generationJobId, job.id));
    expect(saved).toHaveLength(3);
    expect(saved.map((clip) => clip.title)).toEqual(expect.arrayContaining([first.title, second.title, third.title]));
    expect(refillAvoid).toEqual(expect.arrayContaining([expect.objectContaining({ start: 0, end: 35, title: first.title })]));
    expect(vi.mocked(ai.proposeClips)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(clipJudge.judgeClips)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(clipJudge.judgeClips).mock.calls.map((call) => call[2]?.videoOverview)).toEqual([
      expect.stringContaining("Frase número 0 del video"),
      expect.stringContaining("Frase número 0 del video"),
    ]);
  });

  it("explica cuando el revisor descarta el primer momento y la búsqueda complementaria", async () => {
    process.env.CLIPS_JUDGE = "true";
    vi.mocked(audioEnergy.audioCuesFor).mockResolvedValue([]);
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const asset = await createAsset(owner.id, project.id);
    await getDatabase().update(mediaAssets).set({ hasVideo: false, durationSeconds: 120 }).where(eq(mediaAssets.id, asset.id));
    const transcriptJob = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "completed" });
    await getDatabase().insert(transcripts).values({ jobId: transcriptJob.id, ownerId: owner.id, provider: "deepgram", model: "nova-3", language: "es", text: segments.map((s) => s.text).join(" "), timedSegments: segments });
    const first: ClipCandidate = { start_seconds: 0, end_seconds: 35, title: "La primera parte del reto", hook: "Esto no se lo esperaba", reason: "Una interacción completa", score: 83, hashtags: [], payoff: "" };
    const second: ClipCandidate = { start_seconds: 40, end_seconds: 75, title: "La reacción del reto", hook: "Mira lo que pasó", reason: "Una reacción con contexto", score: 82, hashtags: [], payoff: "" };
    vi.mocked(ai.proposeClips).mockImplementation(async (_config, _segments, _language, _request, _hooks, _existing, context) => context?.semanticRescue ? [second] : [first]);
    const weakReview = async (_config: import("@/lib/ai/clips").ClipModelConfig, candidates: import("@/lib/clips/judge").JudgeClipInput[]) => new Map(candidates.map(({ number }) => [number, {
      number, hook: 0, standalone: 0, payoff: 0, emotion: 0, novelty: 0, overall: 10, repeats: null, note: "Sin señales suficientes",
    }]));
    vi.mocked(clipJudge.judgeClips).mockImplementationOnce(weakReview).mockImplementationOnce(weakReview);
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", sourceJobId: transcriptJob.id, options: { maxClips: 3, duration: "auto", layout: "follow" } });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    const state = await jobState(job.id);
    expect(state.errorCode).toBe("no_clips_found");
    expect(state.errorMessage).toContain("Se revisaron 2 momentos candidatos");
    expect(state.errorMessage).toContain("controles finales de calidad");
    expect(await getDatabase().select().from(clips).where(eq(clips.generationJobId, job.id))).toHaveLength(0);
  });

  it("completa los espacios solicitados cuando la prioridad es cantidad", async () => {
    process.env.CLIPS_JUDGE = "true";
    vi.mocked(audioEnergy.audioCuesFor).mockResolvedValue([]);
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const asset = await createAsset(owner.id, project.id);
    await getDatabase().update(mediaAssets).set({ hasVideo: false, durationSeconds: 120 }).where(eq(mediaAssets.id, asset.id));
    const transcriptJob = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "completed" });
    await getDatabase().insert(transcripts).values({ jobId: transcriptJob.id, ownerId: owner.id, provider: "deepgram", model: "nova-3", language: "es", text: segments.map((s) => s.text).join(" "), timedSegments: segments });
    const options = [0, 40, 80].map((start, index): ClipCandidate => ({
      start_seconds: start,
      end_seconds: start + 35,
      title: `Momento distinto ${index + 1}`,
      hook: "Gancho disponible",
      reason: "Alternativa distinta del video",
      score: 83,
      hashtags: [],
      payoff: "",
    }));
    vi.mocked(ai.proposeClips).mockImplementation(async (_config, _segments, _language, _request, _hooks, existing = []) => {
      const next = options.find((candidate) => existing.every((clip) => candidate.start_seconds >= clip.end || candidate.end_seconds <= clip.start));
      return next ? [next] : [];
    });
    vi.mocked(clipJudge.judgeClips).mockImplementation(async (_config, candidates) => new Map(candidates.map(({ number }) => [number, {
      number, hook: 0, standalone: 0, payoff: 0, emotion: 0, novelty: 0, overall: 10, repeats: null, note: "Alternativa débil",
    }])));
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", sourceJobId: transcriptJob.id, options: { maxClips: 3, duration: "auto", layout: "follow", selectionPolicy: "quantity" } });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    const saved = await getDatabase().select().from(clips).where(eq(clips.generationJobId, job.id));
    expect(saved).toHaveLength(3);
    expect(saved.some((clip) => clip.score < 70)).toBe(true);
    expect((await jobState(job.id)).errorCode).toBeNull();
  });

  it("no convierte picos de voz en clips finales cuando el rescate semántico no encuentra un momento", async () => {
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const asset = await createAsset(owner.id, project.id);
    const transcriptJob = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "completed" });
    await getDatabase().insert(transcripts).values({ jobId: transcriptJob.id, ownerId: owner.id, provider: "deepgram", model: "nova-3", language: "es", text: segments.map((s) => s.text).join(" "), timedSegments: segments });
    vi.mocked(audioEnergy.audioCuesFor).mockResolvedValue([{ startSeconds: 40, endSeconds: 44, peakSeconds: 42, excessDb: 16 }]);
    vi.mocked(ai.proposeClips).mockResolvedValue([]);
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", sourceJobId: transcriptJob.id, options: { maxClips: 3, duration: "auto", layout: "follow" } });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    expect((await jobState(job.id)).errorCode).toBe("no_clips_found");
    expect(await getDatabase().select().from(clips).where(eq(clips.generationJobId, job.id))).toHaveLength(0);
  });

  it("no deja que una revisión visual aislada descarte un clip si falla el revisor textual", async () => {
    process.env.CLIPS_JUDGE = "true";
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const asset = await createAsset(owner.id, project.id);
    await getDatabase().update(mediaAssets).set({ hasVideo: true, durationSeconds: 120 }).where(eq(mediaAssets.id, asset.id));
    const transcriptJob = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "completed" });
    await getDatabase().insert(transcripts).values({ jobId: transcriptJob.id, ownerId: owner.id, provider: "deepgram", model: "nova-3", language: "es", text: segments.map((s) => s.text).join(" "), timedSegments: segments });
    const candidate: ClipCandidate = { start_seconds: 30, end_seconds: 70, title: "La respuesta que cambió el reto", hook: "Nadie esperaba esa respuesta", reason: "Completa el planteamiento y su desenlace", score: 92, hashtags: [], payoff: "" };
    vi.mocked(ai.proposeClips).mockImplementation(async (_config, _segments, _language, _request, _hooks, _existing, context) => context?.cueFirst ? [candidate] : []);
    vi.mocked(clipJudge.judgeClips).mockRejectedValueOnce(new Error("La respuesta del revisor no tiene el formato esperado"));
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", sourceJobId: transcriptJob.id, options: { maxClips: 3, duration: "auto", layout: "follow" } });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    const [saved] = await getDatabase().select().from(clips).where(eq(clips.generationJobId, job.id));
    expect(vi.mocked(clipVisualJudge.judgeClipsWithFrames)).toHaveBeenCalledTimes(1);
    expect(saved?.title).toBe(candidate.title);
    expect(saved?.score).toBe(candidate.score);
  });

  it("reintenta por significado de la transcripción solo si la búsqueda normal no encuentra clips", async () => {
    process.env.CLIPS_JUDGE = "false";
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const asset = await createAsset(owner.id, project.id);
    const transcriptJob = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "completed" });
    await getDatabase().insert(transcripts).values({ jobId: transcriptJob.id, ownerId: owner.id, provider: "deepgram", model: "nova-3", language: "es", text: segments.map((s) => s.text).join(" "), timedSegments: segments });
    vi.mocked(audioEnergy.audioCuesFor).mockResolvedValue([]);
    const candidate: ClipCandidate = { start_seconds: 30, end_seconds: 70, title: "El dato que resuelve la duda", hook: "Esto cambia cómo se entiende", reason: "Explicación clara con una conclusión concreta", score: 88, hashtags: [], payoff: "" };
    vi.mocked(ai.proposeClips).mockImplementation(async (_config, _segments, _language, _request, _hooks, _existing, context) => context?.semanticRescue ? [candidate] : []);
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", sourceJobId: transcriptJob.id, options: { maxClips: 3, duration: "auto", layout: "follow" } });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    const [saved] = await getDatabase().select().from(clips).where(eq(clips.generationJobId, job.id));
    expect(vi.mocked(ai.proposeClips)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(ai.proposeClips).mock.calls[1]?.[6]).toMatchObject({ semanticRescue: true });
    expect(saved?.title).toBe(candidate.title);
  });
});
