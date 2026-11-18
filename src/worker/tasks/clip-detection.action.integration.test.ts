import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDatabase } from "@/lib/db";
import { clips, mediaAssets, transcripts } from "@/lib/db/schema";
import type { ClipCandidate, ClipContext } from "@/lib/clips/select";
import { createAsset, createJob, createOwner, createProject, jobState, resetDatabase } from "@/test/integration/fixtures";
import { processClipDetection } from "./analysis";

// The AI, the audio scan and the picture scans are replaced; the rest of the clip search runs for real against the test database.
vi.mock("@/lib/ai/clips", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/clips")>()),
  proposeClips: vi.fn(),
  refineClips: vi.fn(),
}));
vi.mock("@/lib/video/audio-energy", () => ({ audioCuesFor: vi.fn(async () => []) }));
vi.mock("@/lib/video/faces", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/video/faces")>()),
  // Movement found in eight places of a two-minute video.
  sampleSparseVisualActionCues: vi.fn(async () => [10, 28, 47, 66, 84, 100, 112, 118].map((peak, index) => ({ startSeconds: peak - 4, endSeconds: peak + 4, peakSeconds: peak, strength: 100 - index * 5 }))),
}));
vi.mock("@/lib/video/tracking/round-trace", () => ({ traceRound: vi.fn(async () => ({ breaks: [], impact: null })) }));

const ai = await import("@/lib/ai/clips");
const faces = await import("@/lib/video/faces");

// What a compilation of rounds says: only the countdown.
const countdown = Array.from({ length: 12 }, (_, index) => ({ start: index * 10, end: index * 10 + 2, text: "3, 2, 1, run it!" }));

const talk = Array.from({ length: 60 }, (_, index) => ({ start: index * 2, end: index * 2 + 1.9, text: `Esta es la frase número ${index} de una entrevista donde se explica con calma cómo funciona la empresa` }));

async function setup(name: string, extra: { options?: Record<string, unknown>; segments?: Array<{ start: number; end: number; text: string }> } = {}) {
  const spoken = extra.segments ?? countdown;
  const owner = await createOwner();
  const project = await createProject(owner.id);
  const asset = await createAsset(owner.id, project.id);
  await getDatabase().update(mediaAssets).set({ originalName: name, durationSeconds: 120, hasVideo: true }).where(eq(mediaAssets.id, asset.id));
  const transcriptJob = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "completed" });
  await getDatabase().insert(transcripts).values({ jobId: transcriptJob.id, ownerId: owner.id, provider: "groq", model: "whisper", language: "English", text: spoken.map((s) => s.text).join(" "), timedSegments: spoken });
  const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", sourceJobId: transcriptJob.id, options: { maxClips: 3, duration: "auto", layout: "motion", motionTarget: "auto", contentMode: "general", __workerRecoveryAttempts: 1, ...extra.options } });
  return { owner, asset, job };
}

describe("búsqueda de clips en videos de acción con poca voz", () => {
  beforeEach(async () => {
    await resetDatabase();
    process.env.ANTHROPIC_API_KEY = "anthropic-test-key";
    process.env.CLIPS_REFINE = "false";
    process.env.CLIPS_AUTO_RENDER = "false";
    process.env.CLIPS_SIGNAL_FALLBACK = "true";
    vi.mocked(ai.proposeClips).mockReset();
  });

  it("RUNIT: si la IA no propone nada, los clips salen de los picos de movimiento", async () => {
    const { owner, asset, job } = await setup("The Most Brutal Collisions From USA RUNIT.mp4");
    vi.mocked(ai.proposeClips).mockResolvedValue([]);
    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    const state = await jobState(job.id);
    expect(state.state).toBe("completed");
    expect(state.errorCode).toBeNull();
    const saved = await getDatabase().select().from(clips).where(eq(clips.assetId, asset.id));
    expect(saved).toHaveLength(3);
    for (const clip of saved) expect(clip.endSeconds - clip.startSeconds).toBeLessThanOrEqual(13.01);
    expect(new Set(saved.map((clip) => clip.title)).size).toBe(3);
  });

  it("modo de acción: si no hay segmentos de voz, busca la jugada con señales visuales sin fallar por transcripción vacía", async () => {
    const { owner, asset, job } = await setup("The Hardest Rugby Tackles EVER.mp4", { segments: [] });
    vi.mocked(ai.proposeClips).mockResolvedValue([]);

    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    expect(vi.mocked(ai.proposeClips)).not.toHaveBeenCalled();
    expect(vi.mocked(faces.sampleSparseVisualActionCues)).toHaveBeenCalledTimes(1);
    expect((await jobState(job.id)).state).toBe("completed");
    const saved = await getDatabase().select().from(clips).where(eq(clips.assetId, asset.id));
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.every((clip) => clip.endSeconds > clip.startSeconds)).toBe(true);
  });

  it("otra acción: la IA vuelve a intentarlo guiada por los picos y sus clips se guardan", async () => {
    const { owner, asset, job } = await setup("Mejores jugadas de la semana.mp4");
    const contexts: Array<ClipContext | undefined> = [];
    vi.mocked(ai.proposeClips).mockImplementation(async (_config, _segments, _language, _request, _hooks, _existing, context) => {
      contexts.push(context);
      if (!context?.cueFirst) return [];
      const candidate: ClipCandidate = { start_seconds: 44, end_seconds: 60, title: "Una jugada de alta intensidad", hook: "Mira esto", reason: "Pico de movimiento", score: 82, hashtags: [], payoff: "" };
      return [candidate];
    });
    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    expect(contexts.map((context) => Boolean(context?.cueFirst))).toEqual([false, true, false]);
    expect(contexts[2]).toMatchObject({ semanticRescue: true });
    const saved = await getDatabase().select().from(clips).where(eq(clips.assetId, asset.id));
    expect(saved).toHaveLength(1);
    expect(saved[0].title).toBe("Una jugada de alta intensidad");
  });

  it("si la IA encuentra clips por sí sola, no se toca su elección", async () => {
    const { owner, asset, job } = await setup("Mejores jugadas de la semana.mp4");
    const candidate: ClipCandidate = { start_seconds: 0, end_seconds: 40, title: "El gol del partido", hook: "Increíble", reason: "Gol", score: 90, hashtags: [], payoff: "" };
    vi.mocked(ai.proposeClips).mockResolvedValue([candidate]);
    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);
    expect(vi.mocked(ai.proposeClips).mock.calls.every((call) => !call[6]?.cueFirst)).toBe(true);
    const saved = await getDatabase().select().from(clips).where(eq(clips.assetId, asset.id));
    expect(saved.every((clip) => clip.title !== "La jugada más intensa")).toBe(true);
  });
});

describe("modo Automático en videos de acción", () => {
  beforeEach(async () => {
    await resetDatabase();
    process.env.ANTHROPIC_API_KEY = "anthropic-test-key";
    process.env.CLIPS_REFINE = "false";
    process.env.CLIPS_AUTO_RENDER = "false";
    vi.mocked(ai.proposeClips).mockReset();
    vi.mocked(faces.sampleSparseVisualActionCues).mockClear();
  });

  const auto = { layout: "follow", autoLayout: true };

  it("un video de rugby con casi nada hablado: si no hay clips, mide el movimiento y los saca de los picos", async () => {
    const { owner, asset, job } = await setup("The Hardest Rugby Tackles EVER.mp4", { options: auto });
    vi.mocked(ai.proposeClips).mockResolvedValue([]);
    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    expect(vi.mocked(faces.sampleSparseVisualActionCues)).toHaveBeenCalledTimes(1);
    const saved = await getDatabase().select().from(clips).where(eq(clips.assetId, asset.id));
    expect(saved.length).toBeGreaterThan(0);
    // Each clip keeps the Automático flag: the worker picks its framing from its picture when it renders it.
    expect(saved.every((clip) => clip.renderOptions?.autoLayout === true)).toBe(true);
  });

  it("un video hablado al que la IA no le encuentra nada no se llena de clips de lo que se mueve", async () => {
    const { owner, asset, job } = await setup("Entrevista con la directora.mp4", { options: auto, segments: talk });
    vi.mocked(ai.proposeClips).mockResolvedValue([]);
    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    expect(vi.mocked(faces.sampleSparseVisualActionCues)).toHaveBeenCalledTimes(1);
    const state = await jobState(job.id);
    expect(state.errorCode).toBe("no_clips_found");
    expect(await getDatabase().select().from(clips).where(eq(clips.assetId, asset.id))).toHaveLength(0);
  });

  it("si la IA encuentra clips en modo Automático, el escaneo visual no toca su elección", async () => {
    const { owner, asset, job } = await setup("The Hardest Rugby Tackles EVER.mp4", { options: auto });
    const candidate: ClipCandidate = { start_seconds: 0, end_seconds: 14, title: "El placaje más duro", hook: "Mira", reason: "Impacto", score: 90, hashtags: [], payoff: "" };
    vi.mocked(ai.proposeClips).mockResolvedValue([candidate]);
    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);
    expect(vi.mocked(faces.sampleSparseVisualActionCues)).toHaveBeenCalledTimes(1);
    const saved = await getDatabase().select().from(clips).where(eq(clips.assetId, asset.id));
    expect(saved.map((clip) => clip.title)).toContain("El placaje más duro");
  });
});
