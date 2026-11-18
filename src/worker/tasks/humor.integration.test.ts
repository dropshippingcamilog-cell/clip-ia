import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDatabase } from "@/lib/db";
import { clips, mediaAssets, transcripts } from "@/lib/db/schema";
import type { ClipCandidate } from "@/lib/clips/select";
import type { MemeResult } from "@/lib/ai/meme-text";
import { createAsset, createJob, createOwner, createProject, jobState, resetDatabase } from "@/test/integration/fixtures";
import { processClipDetection } from "./analysis";

// The AI, the picture reading and the audio scan are replaced; the rest of the search runs for real against the test database.
vi.mock("@/lib/ai/clips", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/clips")>()),
  proposeClips: vi.fn(),
  refineClips: vi.fn(),
}));
vi.mock("@/lib/ai/meme-text", () => ({ writeMemeText: vi.fn(), grabMemeFrames: vi.fn(async () => ({ times: [1, 5], frames: [Buffer.from("a"), Buffer.from("b")] })) }));
vi.mock("@/lib/video/audio-energy", () => ({ audioCuesFor: vi.fn(async () => []) }));
vi.mock("@/lib/video/audio-events", () => ({ audioEventsFor: vi.fn(async () => []) }));
vi.mock("@/lib/ai/clip-judge", () => ({
  judgeClips: vi.fn(async (_config: import("@/lib/ai/clips").ClipModelConfig, candidates: import("@/lib/clips/judge").JudgeClipInput[]) => new Map<number, import("@/lib/clips/judge").JudgeVerdict>(candidates.map(({ number }) => [number, {
    number, hook: 8, standalone: 8, payoff: 8, emotion: 8, novelty: 8, overall: 80, repeats: null, note: "Momento coherente",
  }]))),
}));
vi.mock("@/lib/ai/clip-visual-judge", () => ({ judgeClipsWithFrames: vi.fn(async () => null) }));
vi.mock("@/lib/video/faces", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/video/faces")>()),
  sampleSparseVisualActionCues: vi.fn(async () => []),
  sampleStreamerVisualActionCues: vi.fn(async () => []),
}));

const ai = await import("@/lib/ai/clips");
const memeText = await import("@/lib/ai/meme-text");

const MEME: MemeResult = {
  summary: "Una persona baila en la sala.",
  title: "Baila en la sala",
  best: 0,
  options: [
    { format: "when_me", setup: "Cuando mi mamá me da permiso hasta las 11pm", punch: "Yo a las 3am:", punchAt: 6 },
    { format: "pov", setup: "POV: es viernes", punch: null, punchAt: null },
    { format: "nobody_me", setup: "Nadie:", punch: "Yo cuando suena mi canción:", punchAt: 5 },
  ],
};
const segments = Array.from({ length: 60 }, (_, index) => ({ start: index * 2, end: index * 2 + 1.9, text: `Frase número ${index} del video.` }));

async function setup(options: { duration: number; segments: typeof segments | []; hasVideo?: boolean }) {
  const owner = await createOwner();
  const project = await createProject(owner.id);
  const asset = await createAsset(owner.id, project.id);
  await getDatabase().update(mediaAssets).set({ hasVideo: options.hasVideo ?? true, durationSeconds: options.duration }).where(eq(mediaAssets.id, asset.id));
  const transcriptJob = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "completed" });
  await getDatabase().insert(transcripts).values({ jobId: transcriptJob.id, ownerId: owner.id, provider: "deepgram", model: "nova-3", language: "es", text: options.segments.map((s) => s.text).join(" "), timedSegments: options.segments });
  const search = (request: Record<string, unknown>) => createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", sourceJobId: transcriptJob.id, options: request });
  return { owner, asset, search };
}

describe("modo Humor", () => {
  beforeEach(async () => {
    await resetDatabase();
    process.env.ANTHROPIC_API_KEY = "anthropic-test-key";
    process.env.CLIPS_REFINE = "false";
    process.env.CLIPS_AUTO_RENDER = "false";
    delete process.env.CLIPS_JUDGE;
    vi.mocked(ai.proposeClips).mockReset();
    vi.mocked(memeText.writeMemeText).mockReset().mockResolvedValue(MEME);
  });

  it("usa un video corto completo como un solo clip, con el texto del meme y sin las mejoras pensadas para hablar", async () => {
    const { owner, search } = await setup({ duration: 20, segments: [] });
    const job = await search({ maxClips: 3, duration: "auto", layout: "follow", contentMode: "humor" });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    const state = await jobState(job.id);
    expect(state.state).toBe("completed");
    expect(state.errorCode).toBeNull();
    expect(ai.proposeClips).not.toHaveBeenCalled();
    const saved = await getDatabase().select().from(clips).where(eq(clips.generationJobId, job.id));
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ startSeconds: 0, endSeconds: 20, title: "Baila en la sala", hook: "Una persona baila en la sala." });
    expect(saved[0].renderOptions).toMatchObject({
      layout: "follow",
      contentMode: "humor",
      smoothCamera: true,
      autoZoom: false,
      coldOpen: false,
      tightenPauses: false,
      captionKeywords: false,
      memeText: { setup: "Cuando mi mamá me da permiso hasta las 11pm", punch: "Yo a las 3am:", punchAt: 6 },
    });
    expect(saved[0].renderOptions?.memeOptions).toHaveLength(3);
    // The AI was asked with the cheekiness by default (soft), looking at frames of the whole clip.
    expect(memeText.writeMemeText).toHaveBeenCalledTimes(1);
    expect(vi.mocked(memeText.writeMemeText).mock.calls[0][1]).toMatchObject({ level: "soft", seconds: 20, language: "es", frameTimes: [1, 5] });
    expect(vi.mocked(memeText.writeMemeText).mock.calls[0][2]).toHaveLength(2);
  });

  it("pasa la picardía elegida a la IA", async () => {
    const { owner, search } = await setup({ duration: 15, segments: [] });
    const job = await search({ maxClips: 3, duration: "auto", layout: "follow", contentMode: "humor", humorLevel: "medium" });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    expect(vi.mocked(memeText.writeMemeText).mock.calls[0][1]).toMatchObject({ level: "medium" });
  });

  it("guarda el clip aunque la IA no pueda escribir el texto (se escribe a mano en Editar)", async () => {
    vi.mocked(memeText.writeMemeText).mockRejectedValue(new Error("sin cuota"));
    const { owner, search } = await setup({ duration: 18, segments: [] });
    const job = await search({ maxClips: 3, duration: "auto", layout: "follow", contentMode: "humor" });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    expect((await jobState(job.id)).state).toBe("completed");
    const [saved] = await getDatabase().select().from(clips).where(eq(clips.generationJobId, job.id));
    expect(saved.endSeconds).toBe(18);
    expect(saved.renderOptions).toMatchObject({ contentMode: "humor", coldOpen: false });
    expect(saved.renderOptions?.memeText).toBeUndefined();
  });

  it("no repite el clip entero si se busca otra vez en el mismo video corto", async () => {
    const { owner, search } = await setup({ duration: 20, segments: [] });
    const first = await search({ maxClips: 3, duration: "auto", layout: "follow", contentMode: "humor" });
    await processClipDetection({ jobId: first.id, ownerId: owner.id }, 0);
    const second = await search({ maxClips: 3, duration: "auto", layout: "follow", contentMode: "humor" });

    await processClipDetection({ jobId: second.id, ownerId: owner.id }, 0);

    expect((await jobState(second.id)).errorCode).toBe("no_clips_found");
    expect(await getDatabase().select().from(clips).where(eq(clips.generationJobId, second.id))).toHaveLength(0);
    expect(memeText.writeMemeText).toHaveBeenCalledTimes(1);
  });

  it("en un video largo busca momentos como siempre y le escribe el texto a cada clip", async () => {
    const candidate: ClipCandidate = { start_seconds: 30, end_seconds: 52, title: "El susto del gato", hook: "No se lo esperaba", reason: "Reacción exagerada", score: 88, hashtags: ["humor"], payoff: "" };
    vi.mocked(ai.proposeClips).mockResolvedValue([candidate]);
    const { owner, search } = await setup({ duration: 120, segments });
    const job = await search({ maxClips: 3, duration: "auto", layout: "follow", contentMode: "humor" });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    expect(ai.proposeClips).toHaveBeenCalled();
    // The search asked for funny moments.
    const request = vi.mocked(ai.proposeClips).mock.calls[0][3];
    expect(request).toMatchObject({ contentMode: "humor" });
    const saved = await getDatabase().select().from(clips).where(eq(clips.generationJobId, job.id));
    expect(saved).toHaveLength(1);
    expect(saved[0].title).toBe("El susto del gato");
    expect(saved[0].renderOptions).toMatchObject({ contentMode: "humor", coldOpen: false, autoZoom: false, memeText: { setup: "Cuando mi mamá me da permiso hasta las 11pm" } });
    expect(vi.mocked(memeText.writeMemeText).mock.calls[0][1]).toMatchObject({ title: "El susto del gato", seconds: saved[0].endSeconds - saved[0].startSeconds });
  });

  it("los otros modos no cambian: sin texto de meme, sin modo Humor y sin llamar a la IA del meme", async () => {
    const candidate: ClipCandidate = { start_seconds: 30, end_seconds: 70, title: "La frase que lo explica todo", hook: "Nadie lo esperaba", reason: "Giro fuerte", score: 88, hashtags: [], payoff: "" };
    vi.mocked(ai.proposeClips).mockResolvedValue([candidate]);
    const { owner, search } = await setup({ duration: 120, segments });
    const job = await search({ maxClips: 3, duration: "auto", layout: "follow" });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    const [saved] = await getDatabase().select().from(clips).where(eq(clips.generationJobId, job.id));
    expect(saved.renderOptions).toMatchObject({ layout: "follow", autoZoom: true, captionKeywords: true, coldOpen: true });
    expect(saved.renderOptions?.contentMode).toBeUndefined();
    expect(saved.renderOptions?.memeText).toBeUndefined();
    expect(memeText.writeMemeText).not.toHaveBeenCalled();
  });

  it("un video corto sin humor sigue el camino de siempre (no se usa entero)", async () => {
    vi.mocked(ai.proposeClips).mockResolvedValue([]);
    const { owner, search } = await setup({ duration: 20, segments });
    const job = await search({ maxClips: 3, duration: "auto", layout: "follow" });

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    expect(ai.proposeClips).toHaveBeenCalled();
    expect(memeText.writeMemeText).not.toHaveBeenCalled();
  });
});
