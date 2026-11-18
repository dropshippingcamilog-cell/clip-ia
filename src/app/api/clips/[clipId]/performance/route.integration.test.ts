import { beforeEach, describe, expect, it } from "vitest";
import { appRequest, clipState, createAsset, createClip, createJob, createMember, createOwner, createProject, params, resetDatabase } from "@/test/integration/fixtures";
import { POST } from "./route";

const note = (clipId: string, body: unknown, headers?: Record<string, string>) =>
  POST(appRequest(`/api/clips/${clipId}/performance`, { method: "POST", body, headers }), params({ clipId }));

async function setupClip(ownerId: string) {
  const project = await createProject(ownerId);
  const asset = await createAsset(ownerId, project.id);
  const job = await createJob({ ownerId, projectId: project.id, assetId: asset.id, kind: "clips", state: "completed" });
  return createClip({ ownerId, projectId: project.id, assetId: asset.id, jobId: job.id, renderState: "completed" });
}

describe("resultado de un clip publicado", () => {
  beforeEach(resetDatabase);

  it("guarda cómo le fue y lo puede borrar", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    expect((await note(clip.id, { rating: "great", views: 15000 })).status).toBe(200);
    expect((await clipState(clip.id)).performance).toMatchObject({ rating: "great", views: 15000 });
    expect((await note(clip.id, { rating: null })).status).toBe(200);
    expect((await clipState(clip.id)).performance).toBeNull();
  });

  it("no deja anotar clips ajenos ni datos raros", async () => {
    await createOwner();
    const member = await createMember();
    const foreign = await setupClip(member.id);
    expect((await note(foreign.id, { rating: "great" })).status).toBe(404);
    expect((await note(foreign.id, { rating: "viral" })).status).toBe(400);
    expect((await note(foreign.id, { rating: "great" }, { origin: "https://evil.example" })).status).toBe(403);
  });
});
