import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { getLocalObjectPath, getLocalUploadTempPath } from "@/lib/storage";
import { appRequest, createOwner, createProject, fakeMp4, params, resetDatabase } from "@/test/integration/fixtures";
import { getDatabase } from "@/lib/db";
import { mediaAssets } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { POST as reserve } from "./route";
import { GET as offsetOf, PUT as sendChunk } from "./[assetId]/chunks/route";
import { POST as complete } from "./[assetId]/complete/route";

// The README tells people to open http://127.0.0.1:3100 while .env may say localhost: both must work.
const OTHER_LOOPBACK = { origin: "http://127.0.0.1:3100" };

async function reserveUpload(projectId: string, size: number, sessionKey = randomUUID()) {
  const response = await reserve(appRequest("/api/uploads", { method: "POST", body: { projectId, name: "entrevista.mp4", size, type: "video/mp4", sessionKey }, headers: OTHER_LOOPBACK }));
  return { response, body: await response.json() as { asset: { id: string } } };
}

const put = (assetId: string, bytes: Buffer, start: number, total: number) =>
  sendChunk(appRequest(`/api/uploads/${assetId}/chunks`, { method: "PUT", rawBody: new Uint8Array(bytes), headers: { ...OTHER_LOOPBACK, "content-type": "video/mp4", "content-range": `bytes ${start}-${start + bytes.length - 1}/${total}` } }), params({ assetId }));
const finish = (assetId: string) => complete(appRequest(`/api/uploads/${assetId}/complete`, { method: "POST", headers: OTHER_LOOPBACK }), params({ assetId }));
const asset = async (id: string) => (await getDatabase().select().from(mediaAssets).where(eq(mediaAssets.id, id)))[0];

describe("subida de videos por partes", () => {
  beforeEach(resetDatabase);

  it("sube un video en dos partes, puede consultar el avance y lo verifica al final", async () => {
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const video = fakeMp4(100);
    const { response, body } = await reserveUpload(project.id, video.length);
    expect(response.status).toBe(201);
    const id = body.asset.id;

    expect((await put(id, video.subarray(0, 40), 0, video.length)).status).toBe(200);
    const progress = await offsetOf(appRequest(`/api/uploads/${id}/chunks`, { headers: OTHER_LOOPBACK }), params({ assetId: id }));
    expect(await progress.json()).toMatchObject({ offset: 40, size: 100 });
    expect((await put(id, video.subarray(40), 40, video.length)).status).toBe(200);

    expect((await finish(id)).status).toBe(200);
    const saved = await asset(id);
    expect(saved.state).toBe("uploaded");
    expect(saved.mediaType).toBe("video/mp4");
    expect(saved.sha256).toBe(createHash("sha256").update(video).digest("hex"));
    expect(readFileSync(getLocalObjectPath(saved.objectKey))).toEqual(video);
    expect(existsSync(getLocalUploadTempPath(saved.objectKey))).toBe(false);
  });

  it("al recargar la página con el mismo archivo continúa la misma carga", async () => {
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const sessionKey = randomUUID();
    const first = await reserveUpload(project.id, 100, sessionKey);
    const again = await reserveUpload(project.id, 100, sessionKey);
    expect(again.response.status).toBe(200);
    expect(again.body.asset.id).toBe(first.body.asset.id);
  });

  it("si un fragmento llega fuera de orden indica desde dónde seguir", async () => {
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const video = fakeMp4(100);
    const { body } = await reserveUpload(project.id, video.length);
    await put(body.asset.id, video.subarray(0, 40), 0, video.length);
    const response = await put(body.asset.id, video.subarray(60), 60, video.length);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ offset: 40 });
  });

  it("rechaza un archivo que no es un video aunque diga serlo", async () => {
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const notVideo = Buffer.from("esto es texto y no un video ".repeat(4));
    const { body } = await reserveUpload(project.id, notVideo.length);
    await put(body.asset.id, notVideo, 0, notVideo.length);
    expect((await finish(body.asset.id)).status).toBe(415);
    expect((await asset(body.asset.id)).state).toBe("failed");
  });

  it("confirmar sin haber enviado nada responde que falta el archivo", async () => {
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const { body } = await reserveUpload(project.id, 100);
    expect((await finish(body.asset.id)).status).toBe(409);
  });

  it("no acepta subidas desde otro sitio web", async () => {
    const owner = await createOwner();
    const project = await createProject(owner.id);
    const response = await reserve(appRequest("/api/uploads", { method: "POST", body: { projectId: project.id, name: "a.mp4", size: 10, type: "video/mp4" }, headers: { origin: "https://evil.example" } }));
    expect(response.status).toBe(403);
  });
});
