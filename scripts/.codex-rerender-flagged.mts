import { and, desc, eq } from "drizzle-orm";
import { getDatabase, closeDatabase } from "../src/lib/db/index.ts";
import { clips, clipRenderVersions } from "../src/lib/db/schema.ts";
import { buildClipRenderVersionKey, copyObject, removeObject } from "../src/lib/storage.ts";
import { processRender } from "../src/worker/tasks/render.ts";

const clipIds = [
  "28ec3177-3cc9-4767-8ee5-aa9e72f7a2bd",
  "60e4aa34-4482-4445-9ee2-ee3671242c1f",
];
const db = getDatabase();
let failed = false;
try {
  for (const clipId of clipIds) {
    let clip: typeof clips.$inferSelect | undefined;
    let versionKey: string | null = null;
    let versionSaved = false;
    try {
      [clip] = await db.select().from(clips).where(eq(clips.id, clipId)).limit(1);
      if (!clip || clip.renderState !== "completed" || !clip.renderObjectKey || clip.renderOptions?.layout !== "follow") {
        throw new Error("El clip cambió de estado o no usa seguimiento de hablante; no se inició el render.");
      }
      const [claim] = await db.update(clips)
        .set({ renderState: "queued", renderProgress: 0, renderErrorCode: null, renderErrorMessage: null, updatedAt: new Date() })
        .where(and(eq(clips.id, clipId), eq(clips.renderState, "completed")))
        .returning({ id: clips.id });
      if (!claim) throw new Error("No se pudo reservar el clip porque su estado cambió.");
      const [latest] = await db.select({ version: clipRenderVersions.version })
        .from(clipRenderVersions).where(eq(clipRenderVersions.clipId, clipId))
        .orderBy(desc(clipRenderVersions.version)).limit(1);
      const version = (latest?.version ?? 0) + 1;
      versionKey = buildClipRenderVersionKey(clip.ownerId, clip.assetId, clipId, version);
      await copyObject(clip.renderObjectKey, versionKey);
      await db.insert(clipRenderVersions).values({ clipId, ownerId: clip.ownerId, version, objectKey: versionKey, sizeBytes: clip.renderSizeBytes, renderOptions: clip.renderOptions });
      versionSaved = true;
      console.log(JSON.stringify({ phase: "render_started", clipId, preservedVersion: version }));

      await processRender({ clipId, ownerId: clip.ownerId }, 0);
      const [after] = await db.select({ state: clips.renderState, size: clips.renderSizeBytes, options: clips.renderOptions }).from(clips).where(eq(clips.id, clipId)).limit(1);
      if (!after || after.state !== "completed") throw new Error(`El worker terminó en estado ${after?.state ?? "missing"}.`);
      console.log(JSON.stringify({ phase: "render_completed", clipId, preservedVersion: version, bytesBefore: clip.renderSizeBytes, bytesAfter: after.size, quality: after.options?.technicalQuality?.score ?? null, framing: after.options?.technicalQuality?.checks?.framing ?? null, warnings: after.options?.qualityWarnings ?? [], points: after.options?.renderedPath?.points?.length ?? null }));
    } catch (error) {
      failed = true;
      if (clip?.renderObjectKey && versionSaved && versionKey) await copyObject(versionKey, clip.renderObjectKey).catch(() => undefined);
      if (clip) await db.update(clips).set({ renderState: "completed", renderProgress: 100, renderErrorCode: null, renderErrorMessage: null, renderObjectKey: clip.renderObjectKey, renderSizeBytes: clip.renderSizeBytes, renderOptions: clip.renderOptions, updatedAt: new Date() }).where(eq(clips.id, clipId)).catch(() => undefined);
      if (versionKey && !versionSaved) await removeObject(versionKey).catch(() => undefined);
      console.error(JSON.stringify({ phase: "render_failed_restored", clipId, detail: error instanceof Error ? error.message : String(error) }));
    }
  }
} finally { await closeDatabase(); }
if (failed) process.exitCode = 1;
