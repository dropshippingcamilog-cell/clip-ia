import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { clips } from "@/lib/db/schema";
import type { ClipRenderOptions } from "@/lib/db/schema";
import { appRequest, createAsset, createClip, createJob, createMember, createOwner, createProject, params, resetDatabase } from "@/test/integration/fixtures";
import { POST as renderClip } from "@/app/api/clips/[clipId]/render/route";
import { POST as writeMeme } from "@/app/api/clips/[clipId]/meme/route";

vi.mock("@/lib/ai/meme-text", () => ({ writeMemeText: vi.fn(), grabMemeFrames: vi.fn(async () => ({ times: [1.5], frames: [Buffer.from("frame")] })) }));

const memeText = await import("@/lib/ai/meme-text");

const SAMPLE = { setup: "Cuando mi mamá me da permiso hasta las 11pm", punch: "Yo a las 3am:", punchAt: 12 };
const OPTION = { format: "when_me", ...SAMPLE };

async function setupClip(ownerId: string, renderOptions?: ClipRenderOptions) {
  const project = await createProject(ownerId);
  const asset = await createAsset(ownerId, project.id);
  const job = await createJob({ ownerId, projectId: project.id, assetId: asset.id, kind: "clips", state: "completed" });
  const clip = await createClip({ ownerId, projectId: project.id, assetId: asset.id, jobId: job.id, renderState: "completed" });
  if (renderOptions) await getDatabase().update(clips).set({ renderOptions }).where(eq(clips.id, clip.id));
  return clip;
}

const savedOptions = async (clipId: string) => (await getDatabase().select({ renderOptions: clips.renderOptions }).from(clips).where(eq(clips.id, clipId)))[0].renderOptions;
const render = (clipId: string, body: Record<string, unknown>) => renderClip(appRequest(`/api/clips/${clipId}/render`, { method: "POST", body: { layout: "follow", captions: true, captionStyle: "bold", ...body } }), params({ clipId }));

describe("modo Humor en el render de un clip", () => {
  beforeEach(async () => {
    await resetDatabase();
    process.env.ANTHROPIC_API_KEY = "anthropic-test-key";
    vi.mocked(memeText.writeMemeText).mockReset();
  });

  it("guarda el texto del meme limpio, su estilo y las otras versiones", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    const response = await render(clip.id, { contentMode: "humor", memeText: { ...SAMPLE, setup: "  Cuando   mi mamá me da permiso hasta las 11pm {x} " }, memeStyle: "outline", memeOptions: [OPTION] });
    expect(response.status).not.toBe(400);
    expect(await savedOptions(clip.id)).toMatchObject({
      contentMode: "humor",
      memeText: { setup: "Cuando mi mamá me da permiso hasta las 11pm x", punch: "Yo a las 3am:", punchAt: 12 },
      memeStyle: "outline",
      memeOptions: [OPTION],
    });
  });

  it("corrige el segundo en que aparece el giro para que quepa en el clip (de 30 s)", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    await render(clip.id, { contentMode: "humor", memeText: { ...SAMPLE, punchAt: 99 } });
    expect((await savedOptions(clip.id))?.memeText?.punchAt).toBe(28.8);
  });

  it("rechaza un texto que no sirve", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    for (const memeTextValue of [{ setup: "ok", punch: null, punchAt: null }, { setup: "a".repeat(120), punch: null, punchAt: null }]) {
      const response = await render(clip.id, { contentMode: "humor", memeText: memeTextValue });
      expect(response.status).toBe(400);
      expect((await response.json()).message).toMatch(/texto del meme/i);
    }
    expect(await savedOptions(clip.id)).toBeNull();
  });

  it("conserva el texto cuando se vuelve a renderizar sin enviarlo (desde la tarjeta del clip), y lo quita si se envía vacío", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id, { layout: "follow", captions: true, captionStyle: "bold", contentMode: "humor", memeText: SAMPLE, memeStyle: "outline", memeOptions: [OPTION] });
    await render(clip.id, { contentMode: "humor" });
    expect(await savedOptions(clip.id)).toMatchObject({ contentMode: "humor", memeText: SAMPLE, memeStyle: "outline", memeOptions: [OPTION] });

    await getDatabase().update(clips).set({ renderState: "completed" }).where(eq(clips.id, clip.id));
    await render(clip.id, { contentMode: "humor", memeText: null });
    const options = await savedOptions(clip.id);
    expect(options?.contentMode).toBe("humor");
    expect(options?.memeText).toBeUndefined();
  });

  it("no guarda nada de meme en los otros modos", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id, { layout: "follow", captions: true, captionStyle: "bold", contentMode: "humor", memeText: SAMPLE });
    await render(clip.id, { contentMode: null, memeText: SAMPLE, memeStyle: "bar", memeOptions: [OPTION] });
    const options = await savedOptions(clip.id);
    expect(options?.contentMode).toBeUndefined();
    expect(options?.memeText).toBeUndefined();
    expect(options?.memeStyle).toBeUndefined();
    expect(options?.memeOptions).toBeUndefined();
  });

  it("no acepta un estilo desconocido ni más de tres versiones", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    expect((await render(clip.id, { contentMode: "humor", memeStyle: "neon" })).status).toBe(400);
    expect((await render(clip.id, { contentMode: "humor", memeOptions: [OPTION, OPTION, OPTION, OPTION] })).status).toBe(400);
  });
});

describe("otras versiones del texto con la IA", () => {
  beforeEach(async () => {
    await resetDatabase();
    process.env.ANTHROPIC_API_KEY = "anthropic-test-key";
    vi.mocked(memeText.writeMemeText).mockReset();
  });

  const ask = (clipId: string, body: unknown = {}) => writeMeme(appRequest(`/api/clips/${clipId}/meme`, { method: "POST", body }), params({ clipId }));

  it("devuelve las opciones de la IA con la picardía elegida y evita los textos que ya hay", async () => {
    vi.mocked(memeText.writeMemeText).mockResolvedValue({ summary: "x", title: "y", best: 0, options: [{ format: "pov", setup: "POV: es viernes", punch: null, punchAt: null }] });
    const owner = await createOwner();
    const clip = await setupClip(owner.id);

    const response = await ask(clip.id, { level: "medium", avoid: ["Cuando llueve"] });

    expect(response.status).toBe(200);
    expect((await response.json()).options).toEqual([{ format: "pov", setup: "POV: es viernes", punch: null, punchAt: null }]);
    expect(vi.mocked(memeText.writeMemeText).mock.calls[0][1]).toMatchObject({ level: "medium", taken: ["Cuando llueve"], seconds: 30, frameTimes: [1.5] });
    expect(vi.mocked(memeText.writeMemeText).mock.calls[0][2]).toHaveLength(1);
  });

  it("usa la picardía suave si no se indica ninguna, y no cambia el clip", async () => {
    vi.mocked(memeText.writeMemeText).mockResolvedValue({ summary: "", title: "", best: 0, options: [{ format: "pov", setup: "POV: es lunes", punch: null, punchAt: null }] });
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    await ask(clip.id);
    expect(vi.mocked(memeText.writeMemeText).mock.calls[0][1]).toMatchObject({ level: "soft" });
    expect(await savedOptions(clip.id)).toBeNull();
  });

  it("avisa cuando la IA no pudo escribir un texto o falla", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    vi.mocked(memeText.writeMemeText).mockResolvedValueOnce(null);
    const empty = await ask(clip.id);
    expect(empty.status).toBe(502);
    expect((await empty.json()).message).toMatch(/Escríbelo tú/);
    vi.mocked(memeText.writeMemeText).mockRejectedValueOnce(new Error("sin cuota"));
    expect((await ask(clip.id)).status).toBe(502);
  });

  it("rechaza una picardía que no existe, y no atiende clips de otra persona", async () => {
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    expect((await ask(clip.id, { level: "explicit" })).status).toBe(400);
    const member = await createMember();
    const foreign = await setupClip(member.id);
    expect((await ask(foreign.id)).status).toBe(404);
    expect(memeText.writeMemeText).not.toHaveBeenCalled();
  });

  it("explica que falta la IA cuando no hay ninguna configurada", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const owner = await createOwner();
    const clip = await setupClip(owner.id);
    const response = await ask(clip.id);
    expect(response.status).toBe(503);
  });
});
