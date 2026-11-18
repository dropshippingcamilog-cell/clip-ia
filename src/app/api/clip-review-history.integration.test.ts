import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { clipRenderVersions, clips, projects } from "@/lib/db/schema";
import { buildClipObjectKey, buildClipRenderVersionKey, getLocalObjectPath, removeObject } from "@/lib/storage";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { appRequest, createAsset, createClip, createJob, createMember, createOwner, createProject, fakeMp4, params, resetDatabase } from "@/test/integration/fixtures";
import { PATCH as reviewClip } from "@/app/api/clips/[clipId]/review/route";
import { GET as listVersions, POST as restoreVersion } from "@/app/api/clips/[clipId]/versions/route";
import { GET as getClipFile } from "@/app/api/clips/[clipId]/file/route";
import { PATCH as updateProject } from "@/app/api/projects/[projectId]/route";

const objectKeys: string[] = [];

async function writeObject(key: string, bytes: Buffer) {
  const path = getLocalObjectPath(key);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
  objectKeys.push(key);
}

async function setupClip(ownerId: string) {
  const project = await createProject(ownerId);
  const asset = await createAsset(ownerId, project.id);
  const job = await createJob({ ownerId, projectId: project.id, assetId: asset.id, kind: "clips", state: "completed" });
  const clip = await createClip({ ownerId, projectId: project.id, assetId: asset.id, jobId: job.id, renderState: "completed" });
  return { project, asset, clip };
}

describe("revisión, organización e historial de clips", () => {
  beforeEach(resetDatabase);
  afterEach(async () => {
    await Promise.all(objectKeys.splice(0).map((key) => removeObject(key).catch(() => undefined)));
  });

  it("guarda el estado de revisión solo para clips del propietario", async () => {
    const owner = await createOwner();
    const { clip } = await setupClip(owner.id);
    const response = await reviewClip(appRequest(`/api/clips/${clip.id}/review`, { method: "PATCH", body: { status: "approved" } }), params({ clipId: clip.id }));
    expect(response.status).toBe(200);
    expect((await response.json()).status).toBe("approved");
    const [saved] = await getDatabase().select({ reviewStatus: clips.reviewStatus }).from(clips).where(eq(clips.id, clip.id));
    expect(saved.reviewStatus).toBe("approved");

    const member = await createMember();
    const foreign = await setupClip(member.id);
    const forbidden = await reviewClip(appRequest(`/api/clips/${foreign.clip.id}/review`, { method: "PATCH", body: { status: "discarded" } }), params({ clipId: foreign.clip.id }));
    expect(forbidden.status).toBe(404);
  });

  it("normaliza etiquetas del proyecto sin alterar los clips", async () => {
    const owner = await createOwner();
    const { project } = await setupClip(owner.id);
    const response = await updateProject(appRequest(`/api/projects/${project.id}`, { method: "PATCH", body: { tags: [" #Podcast ", "Podcast", "Finanzas"] } }), params({ projectId: project.id }));
    expect(response.status).toBe(200);
    const [saved] = await getDatabase().select({ tags: projects.tags }).from(projects).where(eq(projects.id, project.id));
    expect(saved.tags).toEqual(["Podcast", "Finanzas"]);
  });

  it("lista, previsualiza y restaura un render conservando el actual en historial", async () => {
    const owner = await createOwner();
    const { asset, clip } = await setupClip(owner.id);
    const currentBytes = fakeMp4(80);
    const previousBytes = fakeMp4(96);
    const currentKey = buildClipObjectKey(owner.id, asset.id, clip.id);
    const previousKey = buildClipRenderVersionKey(owner.id, asset.id, clip.id, 1);
    const previousOptions = { layout: "follow" as const, captions: true, captionStyle: "clean" as const, smoothCamera: true };
    await writeObject(currentKey, currentBytes);
    await writeObject(previousKey, previousBytes);
    await getDatabase().update(clips).set({ renderObjectKey: currentKey, renderSizeBytes: currentBytes.length, renderOptions: { ...previousOptions, autoZoom: true } }).where(eq(clips.id, clip.id));
    const [version] = await getDatabase().insert(clipRenderVersions).values({
      clipId: clip.id,
      ownerId: owner.id,
      version: 1,
      objectKey: previousKey,
      sizeBytes: previousBytes.length,
      renderOptions: previousOptions,
    }).returning();

    const history = await listVersions(appRequest(`/api/clips/${clip.id}/versions`), params({ clipId: clip.id }));
    expect(history.status).toBe(200);
    expect((await history.json()).versions).toEqual([expect.objectContaining({ id: version.id, version: 1 })]);

    const preview = await getClipFile(appRequest(`/api/clips/${clip.id}/file?version=${version.id}`), params({ clipId: clip.id }));
    expect(preview.status).toBe(200);
    expect(Buffer.from(await preview.arrayBuffer())).toEqual(previousBytes);

    const restored = await restoreVersion(appRequest(`/api/clips/${clip.id}/versions`, { method: "POST", body: { versionId: version.id } }), params({ clipId: clip.id }));
    expect(restored.status).toBe(200);
    const [saved] = await getDatabase().select().from(clips).where(eq(clips.id, clip.id));
    expect(saved.renderObjectKey).toBe(previousKey);
    expect(saved.renderOptions).toEqual(previousOptions);
    const snapshots = await getDatabase().select().from(clipRenderVersions).where(eq(clipRenderVersions.clipId, clip.id));
    expect(snapshots.map((row) => row.version).sort()).toEqual([1, 2]);
    const latest = snapshots.find((row) => row.version === 2)!;
    expect(Buffer.from(await import("node:fs/promises").then(({ readFile }) => readFile(getLocalObjectPath(latest.objectKey))))).toEqual(currentBytes);
  });
});
