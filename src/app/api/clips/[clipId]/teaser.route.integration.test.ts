import { beforeEach, describe, expect, it } from "vitest";
import { appRequest, clipState, createAsset, createClip, createJob, createMember, createOwner, createProject, params, resetDatabase } from "@/test/integration/fixtures";
import { PATCH } from "./route";

const patch = (clipId: string, body: unknown, headers?: Record<string, string>) =>
  PATCH(appRequest(`/api/clips/${clipId}`, { method: "PATCH", body, headers }), params({ clipId }));

async function setupClip(ownerId: string) {
  const project = await createProject(ownerId);
  const asset = await createAsset(ownerId, project.id);
  const job = await createJob({ ownerId, projectId: project.id, assetId: asset.id, kind: "clips", state: "completed" });
  return createClip({ ownerId, projectId: project.id, assetId: asset.id, jobId: job.id, renderState: "completed" });
}

// The fixture clip runs from second 10 to second 40.
describe("adelanto elegido a mano", () => {
  beforeEach(resetDatabase);

  it("guarda un adelanto de dentro del clip, sin tocar el video ya renderizado", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    expect((await patch(clip.id, { teaser: { start: 25, end: 28.2 } })).status).toBe(200);
    const saved = await clipState(clip.id);
    expect(saved.teaser).toEqual({ start: 25, end: 28.2 });
    expect(saved.renderState).toBe("completed");
  });

  it("rechaza adelantos demasiado cortos, largos, fuera del clip o pegados al inicio", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    for (const teaser of [{ start: 25, end: 25.09 }, { start: 20, end: 30 }, { start: 38, end: 43 }, { start: 5, end: 8 }, { start: 10.1, end: 13 }]) {
      expect((await patch(clip.id, { teaser })).status).toBe(400);
    }
    expect((await clipState(clip.id)).teaser).toBeNull();
  });

  it("lo quita con null", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    await patch(clip.id, { teaser: { start: 25, end: 28 } });
    expect((await patch(clip.id, { teaser: null })).status).toBe(200);
    expect((await clipState(clip.id)).teaser).toBeNull();
  });

  it("un recorte nuevo que deja el adelanto fuera lo quita", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    await patch(clip.id, { teaser: { start: 35, end: 38 } });
    expect((await patch(clip.id, { startSeconds: 10, endSeconds: 30 })).status).toBe(200);
    expect((await clipState(clip.id)).teaser).toBeNull();
  });

  it("no deja editar clips ajenos", async () => {
    await createOwner();
    const member = await createMember();
    const foreign = await setupClip(member.id);
    expect((await patch(foreign.id, { teaser: { start: 25, end: 28 } })).status).toBe(404);
  });
});
