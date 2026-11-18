import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDatabase } from "@/lib/db";
import { channels, clips, projects, transcripts } from "@/lib/db/schema";
import type { ClipCandidate, ClipContext } from "@/lib/clips/select";
import { createAsset, createClip, createJob, createOwner, createProject, jobState, resetDatabase } from "@/test/integration/fixtures";
import { processClipDetection } from "./analysis";

// The AI and the scans are replaced; the choice of moments, its checks and the database run for real.
vi.mock("@/lib/ai/clips", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/clips")>()),
  proposeClips: vi.fn(),
  refineClips: vi.fn(),
}));
vi.mock("@/lib/video/audio-energy", () => ({ audioCuesFor: vi.fn(async () => []) }));
vi.mock("@/lib/video/audio-events", () => ({ audioEventsFor: vi.fn(async () => []) }));
vi.mock("@/lib/video/faces", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/video/faces")>()),
  sampleSparseVisualActionCues: vi.fn(async () => []),
  sampleStreamerVisualActionCues: vi.fn(async () => []),
}));

const ai = await import("@/lib/ai/clips");

/** Sixty sentences of two seconds each; `special` replaces some of them. */
const talk = (special: Record<number, string> = {}) => Array.from({ length: 60 }, (_, index) => ({ start: index * 2, end: index * 2 + 1.9, text: special[index] ?? `Frase número ${index} del video.` }));

async function setup(special: Record<number, string>) {
  const owner = await createOwner();
  const project = await createProject(owner.id);
  const asset = await createAsset(owner.id, project.id);
  const spoken = talk(special);
  const transcriptJob = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "completed" });
  await getDatabase().insert(transcripts).values({ jobId: transcriptJob.id, ownerId: owner.id, provider: "groq", model: "whisper", language: "es", text: spoken.map((s) => s.text).join(" "), timedSegments: spoken });
  const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", sourceJobId: transcriptJob.id, options: { maxClips: 1, duration: "auto", __workerRecoveryAttempts: 1 } });
  return { owner, project, asset, transcriptJob, job };
}

const candidate = (start: number, end: number): ClipCandidate => ({ start_seconds: start, end_seconds: end, title: "Un momento claro", hook: "Mira esto", reason: "Idea completa", score: 88, hashtags: [], payoff: "" });

describe("búsqueda de clips: elegir mejor el momento y el arranque", () => {
  beforeEach(async () => {
    await resetDatabase();
    process.env.ANTHROPIC_API_KEY = "anthropic-test-key";
    process.env.CLIPS_REFINE = "false";
    process.env.CLIPS_AUTO_RENDER = "false";
    vi.mocked(ai.proposeClips).mockReset();
  });

  it("aprende también de los clips aprobados o descartados, con los del mismo canal primero", async () => {
    const { owner, project, asset, transcriptJob, job } = await setup({});
    const db = getDatabase();
    const [channelA] = await db.insert(channels).values({ ownerId: owner.id, name: "Canal A" }).returning();
    const [channelB] = await db.insert(channels).values({ ownerId: owner.id, name: "Canal B" }).returning();
    await db.update(projects).set({ channelId: channelA.id }).where(eq(projects.id, project.id));
    let nextRank = 1;
    const addClip = async (channelId: string, title: string, review: "approved" | "discarded" | "pending", excerpt: string, sameAsset = false) => {
      const otherProject = sameAsset ? project : await createProject(owner.id, `Proyecto de ${title}`);
      if (!sameAsset) await db.update(projects).set({ channelId }).where(eq(projects.id, otherProject.id));
      const otherAsset = sameAsset ? asset : await createAsset(owner.id, otherProject.id);
      const clip = await createClip({ ownerId: owner.id, projectId: otherProject.id, assetId: otherAsset.id, jobId: transcriptJob.id, rank: nextRank++ });
      await db.update(clips).set({ title, reviewStatus: review, excerpt }).where(eq(clips.id, clip.id));
    };
    await addClip(channelB.id, "Aprobado del canal B", "approved", "¿Sabías que esto cambia todo?");
    await addClip(channelA.id, "Aprobado del canal A", "approved", "¿Y si lo haces al revés?");
    await addClip(channelA.id, "Descartado del canal A", "discarded", "Bueno pues eh como les decía");
    await addClip(channelA.id, "Pendiente", "pending", "Nada");
    await addClip(channelA.id, "Aprobado de este mismo video", "approved", "Nada", true);

    let seen: ClipContext | undefined;
    vi.mocked(ai.proposeClips).mockImplementation(async (_config, _segments, _language, _request, _hooks, _existing, context) => {
      seen = context;
      return [candidate(20, 60)];
    });
    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    expect((await jobState(job.id)).state).toBe("completed");
    expect(seen?.creatorResults?.map((result) => `${result.title} | ${result.rating} | ${result.source}`)).toEqual([
      "Aprobado del canal A | great | review",
      "Aprobado del canal B | great | review",
      "Descartado del canal A | poor | review",
    ]);
    expect(seen?.creatorResults?.[0].opening).toBe("¿Y si lo haces al revés?");
  });

  it("con CLIPS_TASTE_LEARNING=false solo cuentan los clips con calificación, como antes", async () => {
    process.env.CLIPS_TASTE_LEARNING = "false";
    try {
      const { owner, project, asset, transcriptJob, job } = await setup({});
      const clip = await createClip({ ownerId: owner.id, projectId: project.id, assetId: asset.id, jobId: transcriptJob.id, rank: 9 });
      await getDatabase().update(clips).set({ reviewStatus: "approved" }).where(eq(clips.id, clip.id));
      let seen: ClipContext | undefined;
      vi.mocked(ai.proposeClips).mockImplementation(async (_config, _segments, _language, _request, _hooks, _existing, context) => { seen = context; return [candidate(20, 60)]; });
      await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);
      expect(seen?.creatorResults ?? []).toEqual([]);
    } finally {
      delete process.env.CLIPS_TASTE_LEARNING;
    }
  });

  it("un clip que abre con una frase floja empieza en la frase fuerte que sigue", async () => {
    const { owner, asset, job } = await setup({
      50: "Entonces eso fue lo que pasó con la empresa en aquel momento.",
      51: "¿Sabías que el 90% de las empresas fracasa por este error?",
    });
    vi.mocked(ai.proposeClips).mockResolvedValue([candidate(100, 140)]);
    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    const [saved] = await getDatabase().select().from(clips).where(eq(clips.assetId, asset.id));
    expect(saved).toBeDefined();
    expect(saved.startSeconds).toBeGreaterThan(101);
    expect(saved.startSeconds).toBeLessThan(102.1);
    expect(saved.endSeconds).toBeGreaterThan(130);
    expect(saved.reason).toContain("Arranque");
    expect(saved.excerpt).toContain("Sabías que el 90%");
  });

  it("con CLIPS_OPENING_PICK=false el inicio no se mueve", async () => {
    process.env.CLIPS_OPENING_PICK = "false";
    try {
      const { owner, asset, job } = await setup({
        50: "Entonces eso fue lo que pasó con la empresa en aquel momento.",
        51: "¿Sabías que el 90% de las empresas fracasa por este error?",
      });
      vi.mocked(ai.proposeClips).mockResolvedValue([candidate(100, 140)]);
      await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);
      const [saved] = await getDatabase().select().from(clips).where(eq(clips.assetId, asset.id));
      expect(saved.startSeconds).toBeLessThan(100.5);
      expect(saved.reason).not.toContain("Arranque");
    } finally {
      delete process.env.CLIPS_OPENING_PICK;
    }
  });

  it("un clip que mira atrás («como te decía») empieza en la frase que presenta el tema", async () => {
    const { owner, asset, job } = await setup({
      49: "Mi mentor me enseñó una regla de inversión que cambió mi vida entera.",
      50: "Como te decía, esa regla tiene un solo paso muy sencillo de seguir.",
    });
    vi.mocked(ai.proposeClips).mockResolvedValue([candidate(100, 140)]);
    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);

    const [saved] = await getDatabase().select().from(clips).where(eq(clips.assetId, asset.id));
    expect(saved).toBeDefined();
    expect(saved.startSeconds).toBeGreaterThan(97);
    expect(saved.startSeconds).toBeLessThan(98.1);
    expect(saved.excerpt).toContain("Mi mentor");
  });

  it("un clip que ya abre bien queda exactamente donde la IA lo puso", async () => {
    const { owner, asset, job } = await setup({ 50: "Hoy te voy a enseñar cómo ahorrar dinero cada mes con calma." });
    vi.mocked(ai.proposeClips).mockResolvedValue([candidate(100, 140)]);
    await processClipDetection({ jobId: job.id, ownerId: owner.id }, 0);
    const [saved] = await getDatabase().select().from(clips).where(eq(clips.assetId, asset.id));
    expect(saved.startSeconds).toBeGreaterThan(99.9);
    expect(saved.startSeconds).toBeLessThan(100.1);
    expect(saved.reason).not.toContain("Arranque");
  });
});
