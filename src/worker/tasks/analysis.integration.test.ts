import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "@/lib/ai/crypto";
import { runCancellable } from "@/lib/cancellation";
import { getDatabase } from "@/lib/db";
import { aiProviders, transcriptionChunks, transcripts, videoJobs } from "@/lib/db/schema";
import { ProviderError, type DeepgramTranscript } from "@/lib/providers/deepgram";
import { createAsset, createJob, createOwner, createProject, fakeMp4, jobState, resetDatabase } from "@/test/integration/fixtures";
import { processTranscription } from "./analysis";

// FFmpeg is not needed: the source is "probed" and "cut" into audio chunks by these doubles.
vi.mock("@/lib/video/ffmpeg", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/video/ffmpeg")>()),
  probeStreams: vi.fn(),
  extractAudioChunks: vi.fn(),
  extractAudioChunkForRetry: vi.fn(async () => undefined),
}));
// Provider calls are replaced per test; one test runs the real provider code with a fake network.
vi.mock("@/lib/ai/transcribe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/transcribe")>();
  return { ...actual, transcribeWith: vi.fn(actual.transcribeWith) };
});

const ffmpeg = await import("@/lib/video/ffmpeg");
const transcribe = await import("@/lib/ai/transcribe");
const actualTranscribe = (await vi.importActual<typeof import("@/lib/ai/transcribe")>("@/lib/ai/transcribe")).transcribeWith;

let audioDirectory: string;

/** Three 8-minute audio chunks with a few real bytes each. */
async function useChunks(count = 3) {
  const chunks = [];
  for (let index = 0; index < count; index += 1) {
    const path = join(audioDirectory, `chunk-${index}.wav`);
    await writeFile(path, Buffer.from(`RIFF chunk ${index}`));
    chunks.push({ path, offsetSeconds: index * 480, durationSeconds: 480 });
  }
  vi.mocked(ffmpeg.extractAudioChunks).mockResolvedValue({ chunks, sourceDuration: count * 480 });
  return chunks;
}

const spoken = (text: string, start = 0): DeepgramTranscript => ({ text, language: "es", requestId: null, durationSeconds: 480, timedSegments: [{ start, end: start + 5, text }], timedWords: [] });

async function setup() {
  const owner = await createOwner();
  const project = await createProject(owner.id);
  const asset = await createAsset(owner.id, project.id, { bytes: fakeMp4() });
  const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe" });
  return { owner, project, asset, job, task: { jobId: job.id, assetId: asset.id, ownerId: owner.id } };
}

async function storeProviderKey(provider: string) {
  await getDatabase().insert(aiProviders).values({ provider, encryptedKey: encryptSecret("test-key"), keyHint: "••••-key", models: { clips: [], transcription: [{ id: "whisper-large-v3", label: "Whisper" }] } });
}

const clipSearchFor = async (jobId: string) =>
  getDatabase().select().from(videoJobs).where(and(eq(videoJobs.kind, "clips"), eq(videoJobs.sourceJobId, jobId)));

describe("transcripción en el trabajador", () => {
  beforeEach(async () => {
    await resetDatabase();
    audioDirectory = await mkdtemp(join(tmpdir(), "clipia-test-audio-"));
    vi.mocked(ffmpeg.probeStreams).mockResolvedValue({ durationSeconds: 1440, hasVideo: true, hasAudio: true, width: 1920, height: 1080, frameRate: 30, videoCodec: "h264", audioCodec: "aac", videoBitRate: 4_000_000 });
    vi.mocked(transcribe.transcribeWith).mockReset();
    vi.mocked(ffmpeg.extractAudioChunkForRetry).mockClear();
    process.env.DEEPGRAM_API_KEY = "deepgram-test-key";
    process.env.ANTHROPIC_API_KEY = "anthropic-test-key";
    process.env.CLIPS_AUTO = "true";
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    delete process.env.AI_TRANSCRIPTION_FALLBACKS;
    await rm(audioDirectory, { recursive: true, force: true });
  });

  it("retoma desde los segmentos ya transcritos y lanza la búsqueda de clips", async () => {
    const { owner, job, task } = await setup();
    const chunks = await useChunks(3);
    await getDatabase().insert(transcriptionChunks).values({ jobId: job.id, ownerId: owner.id, chunkIndex: 0, startSeconds: 0, durationSeconds: 480, provider: "deepgram", model: "nova-3", text: "Primero.", timedSegments: [{ start: 0, end: 5, text: "Primero." }] });
    vi.mocked(transcribe.transcribeWith).mockImplementation(async (_ai, path, offset) => spoken(path === chunks[1].path ? "Segundo." : "Tercero.", offset));

    await processTranscription(task, 0);

    expect(vi.mocked(transcribe.transcribeWith).mock.calls.map((call) => call[1])).toEqual([chunks[1].path, chunks[2].path]);
    const [transcript] = await getDatabase().select().from(transcripts).where(eq(transcripts.jobId, job.id));
    expect(transcript.text).toBe("Primero.\nSegundo.\nTercero.");
    expect((await jobState(job.id)).state).toBe("completed");
    expect(await clipSearchFor(job.id)).toHaveLength(1);
  });

  it("pasa al proveedor de respaldo cuando el principal falla y sigue con él", async () => {
    const { job, task } = await setup();
    await useChunks(2);
    process.env.AI_TRANSCRIPTION_FALLBACKS = "groq:whisper-large-v3";
    await storeProviderKey("groq");
    vi.mocked(transcribe.transcribeWith).mockImplementation(async (ai, _path, offset) => {
      if (ai.provider === "deepgram") throw new ProviderError("Deepgram no está disponible.", "deepgram_http_503", true);
      return spoken("Hola.", offset);
    });

    await processTranscription(task, 0);

    const providers = vi.mocked(transcribe.transcribeWith).mock.calls.map((call) => call[0].provider);
    // The failing provider is tried once; the next chunk goes straight to the backup.
    expect(providers).toEqual(["deepgram", "groq", "groq"]);
    const saved = await getDatabase().select().from(transcriptionChunks).where(eq(transcriptionChunks.jobId, job.id));
    expect(saved.map((chunk) => chunk.provider)).toEqual(["groq", "groq"]);
    expect((await jobState(job.id)).state).toBe("completed");
  });

  it("normaliza y vuelve a transcribir una sola vez cuando un segmento no devuelve marcas de tiempo", async () => {
    const { job, task } = await setup();
    const [chunk] = await useChunks(1);
    vi.mocked(transcribe.transcribeWith)
      .mockResolvedValueOnce({ text: "", language: "en", requestId: null, durationSeconds: 480, timedSegments: [], timedWords: [] })
      .mockImplementationOnce(async (_ai, _path, offset) => spoken("Recovered speech.", offset));

    await processTranscription(task, 0);

    expect(ffmpeg.extractAudioChunkForRetry).toHaveBeenCalledTimes(1);
    expect(ffmpeg.extractAudioChunkForRetry).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(/retry-chunk-00000\.wav$/), 0, chunk.durationSeconds);
    expect(transcribe.transcribeWith).toHaveBeenCalledTimes(2);
    const [savedTranscript] = await getDatabase().select().from(transcripts).where(eq(transcripts.jobId, job.id));
    expect(savedTranscript.timedSegments).toEqual([{ start: 0, end: 5, text: "Recovered speech." }]);
    expect(await clipSearchFor(job.id)).toHaveLength(1);
  });

  it("permite buscar clips visuales de acción si el audio sigue sin dar texto con tiempos", async () => {
    const { job, task } = await setup();
    await useChunks(1);
    await getDatabase().update(videoJobs).set({ options: { maxClips: 3, duration: "auto", layout: "motion" } }).where(eq(videoJobs.id, job.id));
    process.env.CLIPS_AUTO = "true";
    vi.mocked(transcribe.transcribeWith).mockResolvedValue({ text: "", language: "id", requestId: null, durationSeconds: 480, timedSegments: [], timedWords: [] });

    await processTranscription(task, 0);

    expect(transcribe.transcribeWith).toHaveBeenCalledTimes(2);
    expect((await jobState(job.id)).state).toBe("completed");
    expect(await clipSearchFor(job.id)).toHaveLength(1);
  });

  it("mantiene el requisito de transcripción para los demás modos cuando no hay voz", async () => {
    const { job, task } = await setup();
    await useChunks(1);
    vi.mocked(transcribe.transcribeWith).mockResolvedValue({ text: "", language: null, requestId: null, durationSeconds: 480, timedSegments: [], timedWords: [] });

    await processTranscription(task, 0);

    expect((await jobState(job.id)).state).toBe("completed");
    expect(await clipSearchFor(job.id)).toHaveLength(0);
  });

  it("una pausa durante la llamada a la IA detiene el trabajo sin probar otro proveedor", async () => {
    const { job, task } = await setup();
    await useChunks(2);
    process.env.AI_TRANSCRIPTION_FALLBACKS = "groq:whisper-large-v3";
    await storeProviderKey("groq");
    vi.mocked(transcribe.transcribeWith).mockImplementation(actualTranscribe);
    const controller = new AbortController();
    const requested: string[] = [];
    // The real Deepgram code runs; the network only answers when the user pauses (the request is aborted).
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      requested.push(new URL(url).hostname);
      await getDatabase().update(videoJobs).set({ state: "paused" }).where(eq(videoJobs.id, job.id));
      controller.abort();
      if (init.signal?.aborted) throw new DOMException("This operation was aborted", "AbortError");
      throw new Error("unexpected");
    }));

    await runCancellable(controller.signal, () => processTranscription(task, 0)).catch((error: unknown) => {
      if (!(error instanceof Error) || error.name !== "WorkCancelledError") throw error;
    });

    expect(requested).toEqual(["api.deepgram.com"]);
    const row = await jobState(job.id);
    expect(row.state).toBe("paused");
    expect(row.errorCode).toBeNull();
  });

  it("si se cerró justo después de guardar la transcripción, al reanudar también busca los clips", async () => {
    const { owner, job, task } = await setup();
    await getDatabase().update(videoJobs).set({ state: "retrying" }).where(eq(videoJobs.id, job.id));
    await getDatabase().insert(transcripts).values({ jobId: job.id, ownerId: owner.id, provider: "deepgram", model: "nova-3", language: "es", text: "Hola.", timedSegments: [{ start: 0, end: 5, text: "Hola." }] });

    await processTranscription(task, 1);

    expect((await jobState(job.id)).state).toBe("completed");
    expect(transcribe.transcribeWith).not.toHaveBeenCalled();
    expect(await clipSearchFor(job.id)).toHaveLength(1);
  });

  it("si el usuario pausó mientras terminaba, no la marca como completada ni busca clips", async () => {
    const { job, task } = await setup();
    await useChunks(1);
    vi.mocked(transcribe.transcribeWith).mockImplementation(async (_ai, _path, offset) => {
      await getDatabase().update(videoJobs).set({ state: "paused" }).where(eq(videoJobs.id, job.id));
      return spoken("Hola.", offset);
    });

    await processTranscription(task, 0);

    expect((await jobState(job.id)).state).toBe("paused");
    expect(await clipSearchFor(job.id)).toHaveLength(0);
    // The work done is kept: resuming finishes without calling the provider again.
    await getDatabase().update(videoJobs).set({ state: "queued" }).where(eq(videoJobs.id, job.id));
    await processTranscription(task, 0);
    expect(transcribe.transcribeWith).toHaveBeenCalledTimes(1);
    expect((await jobState(job.id)).state).toBe("completed");
    expect(await clipSearchFor(job.id)).toHaveLength(1);
  });

  it("un error temporal deja el trabajo para reintentar y uno definitivo lo marca fallido", async () => {
    const { job, task } = await setup();
    await useChunks(1);
    vi.mocked(transcribe.transcribeWith).mockRejectedValueOnce(new ProviderError("Deepgram no está disponible.", "deepgram_http_503", true));
    await expect(processTranscription(task, 0)).rejects.toThrow("deepgram_http_503");
    expect((await jobState(job.id)).state).toBe("retrying");

    vi.mocked(transcribe.transcribeWith).mockRejectedValueOnce(new ProviderError("Deepgram rechazó el audio.", "deepgram_http_400", false));
    await processTranscription(task, 1);
    const row = await jobState(job.id);
    expect(row.state).toBe("failed");
    expect(row.errorMessage).toBe("Deepgram rechazó el audio.");
  });

  it("falla con un mensaje claro si no hay proveedor de transcripción", async () => {
    const { job, task } = await setup();
    delete process.env.DEEPGRAM_API_KEY;
    await processTranscription(task, 0);
    const row = await jobState(job.id);
    expect(row.state).toBe("failed");
    expect(row.errorCode).toBe("provider_not_configured");
  });
});
