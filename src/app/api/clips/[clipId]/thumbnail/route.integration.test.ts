import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDatabase } from "@/lib/db";
import { appRequest, clipState, createAsset, createClip, createJob, createMember, createOwner, createProject, params, resetDatabase } from "@/test/integration/fixtures";
import { POST } from "./route";

const request = (clipId: string, body?: unknown, headers?: Record<string, string>) =>
  POST(appRequest(`/api/clips/${clipId}/thumbnail`, { method: "POST", body, headers }), params({ clipId }));

async function setupClip(ownerId: string) {
  const project = await createProject(ownerId);
  const asset = await createAsset(ownerId, project.id);
  const job = await createJob({ ownerId, projectId: project.id, assetId: asset.id, kind: "clips", state: "completed" });
  return createClip({ ownerId, projectId: project.id, assetId: asset.id, jobId: job.id, renderState: "completed" });
}

async function lastCoverJob(clipId: string) {
  const result = await getDatabase().execute<{ data: { arrow?: boolean } }>(sql`select data from pgboss.job where singleton_key = ${`cover:${clipId}`} order by created_on desc limit 1`);
  return result.rows[0]?.data;
}

describe("miniatura del clip", () => {
  beforeEach(resetDatabase);

  it("pide la miniatura de siempre, con flecha, cuando no se dice nada", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    expect((await request(clip.id, {})).status).toBe(202);
    expect((await clipState(clip.id)).thumbnailState).toBe("queued");
    expect((await lastCoverJob(clip.id))?.arrow).toBeUndefined();
  });

  it("«Otra sin flecha» manda la orden al procesador", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    expect((await request(clip.id, { arrow: false })).status).toBe(202);
    expect((await lastCoverJob(clip.id))?.arrow).toBe(false);
  });

  it("no deja pedir miniaturas de clips ajenos", async () => {
    await createOwner();
    const member = await createMember();
    const foreign = await setupClip(member.id);
    expect((await request(foreign.id, { arrow: false })).status).toBe(404);
    expect((await request(foreign.id, {}, { origin: "https://evil.example" })).status).toBe(403);
  });
});
