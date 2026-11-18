import { beforeEach, describe, expect, it } from "vitest";
import { getDatabase } from "@/lib/db";
import { mediaAssets } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { getJobQueue, RENDER_QUEUE, THUMBNAIL_QUEUE, TRANSCRIPTION_QUEUE } from "@/lib/queue";
import { appRequest, clipState, createAsset, createClip, createJob, createMember, createOwner, createProject, jobState, params, queueEntries, resetDatabase } from "@/test/integration/fixtures";
import { POST } from "./route";

const act = (projectId: string, action: string, headers?: Record<string, string>) =>
  POST(appRequest(`/api/projects/${projectId}/work`, { method: "POST", body: { action }, headers }), params({ projectId }));

async function setupProject() {
  const owner = await createOwner();
  const project = await createProject(owner.id);
  const asset = await createAsset(owner.id, project.id);
  return { owner, project, asset };
}

describe("pausar, reanudar y cancelar el trabajo de un proyecto", () => {
  beforeEach(resetDatabase);

  it("pausa todo lo pendiente y lo saca de la cola", async () => {
    const { owner, project, asset } = await setupProject();
    const queue = await getJobQueue();
    const queued = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe" });
    await queue.send(TRANSCRIPTION_QUEUE, { jobId: queued.id, assetId: asset.id, ownerId: owner.id }, { singletonKey: queued.id });
    const running = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", state: "running" });
    const done = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", state: "completed" });
    const render = await createClip({ ownerId: owner.id, projectId: project.id, assetId: asset.id, jobId: running.id, renderState: "queued", thumbnailState: "running" });
    await queue.send(RENDER_QUEUE, { clipId: render.id, ownerId: owner.id }, { singletonKey: render.id });

    const response = await act(project.id, "pause");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, paused: 4 });

    expect((await jobState(queued.id)).state).toBe("paused");
    expect((await jobState(running.id)).state).toBe("paused");
    expect((await jobState(done.id)).state).toBe("completed");
    const clip = await clipState(render.id);
    expect(clip.renderState).toBe("paused");
    expect(clip.thumbnailState).toBe("paused");
    // Nothing paused keeps a turn in the queue.
    expect((await queueEntries(queued.id)).map((entry) => entry.state)).toEqual(["cancelled"]);
    expect((await queueEntries(render.id)).map((entry) => entry.state)).toEqual(["cancelled"]);
  });

  it("al reanudar vuelve a encolar cada tarea una sola vez", async () => {
    const { owner, project, asset } = await setupProject();
    const paused = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe", state: "paused" });
    const render = await createClip({ ownerId: owner.id, projectId: project.id, assetId: asset.id, jobId: paused.id, renderState: "paused", thumbnailState: "paused" });

    expect((await act(project.id, "resume")).status).toBe(200);
    // Pressing it twice (double click, two tabs) must not create a second copy of the work.
    expect((await act(project.id, "resume")).status).toBe(200);

    expect((await jobState(paused.id)).state).toBe("queued");
    expect((await clipState(render.id)).renderState).toBe("queued");
    const waiting = (rows: Array<{ state: string }>) => rows.filter((entry) => entry.state === "created" || entry.state === "retry").length;
    expect(waiting(await queueEntries(paused.id))).toBe(1);
    expect(waiting(await queueEntries(render.id))).toBe(1);
    expect(waiting(await queueEntries(`cover:${render.id}`))).toBe(1);
    expect((await queueEntries(`cover:${render.id}`))[0].name).toBe(THUMBNAIL_QUEUE);
  });

  it("cancela trabajos, renders e importaciones en curso", async () => {
    const { owner, project, asset } = await setupProject();
    const importing = await createAsset(owner.id, project.id, { state: "importing" });
    const importJob = await createJob({ ownerId: owner.id, projectId: project.id, assetId: importing.id, kind: "import", state: "retrying" });
    const paused = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "clips", state: "paused" });
    const render = await createClip({ ownerId: owner.id, projectId: project.id, assetId: asset.id, jobId: paused.id, renderState: "running" });

    const response = await act(project.id, "cancel");
    expect(await response.json()).toMatchObject({ ok: true, cancelled: 3 });
    expect((await jobState(importJob.id)).state).toBe("cancelled");
    expect((await jobState(paused.id)).state).toBe("cancelled");
    expect((await clipState(render.id)).renderState).toBe("none");
    const [importedAsset] = await getDatabase().select().from(mediaAssets).where(eq(mediaAssets.id, importing.id));
    expect(importedAsset.state).toBe("cancelled");
  });

  it("no deja tocar proyectos ajenos ni peticiones de otro sitio", async () => {
    const { owner, project, asset } = await setupProject();
    const job = await createJob({ ownerId: owner.id, projectId: project.id, assetId: asset.id, kind: "transcribe" });
    expect((await act(project.id, "pause", { origin: "https://evil.example" })).status).toBe(403);

    const member = await createMember();
    const foreign = await createProject(member.id);
    expect((await act(foreign.id, "pause")).status).toBe(404);
    expect((await act(project.id, "explode")).status).toBe(400);
    expect((await jobState(job.id)).state).toBe("queued");
  });
});
