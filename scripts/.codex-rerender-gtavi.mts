import { and, desc, eq } from "drizzle-orm";
import { getDatabase, closeDatabase } from "../src/lib/db/index.ts";
import { clips, clipRenderVersions } from "../src/lib/db/schema.ts";
import { buildClipRenderVersionKey, copyObject } from "../src/lib/storage.ts";
import { processRender } from "../src/worker/tasks/render.ts";

const clipIds = [
  "2e1a341c-5e74-47f9-8e43-7e86fd66a81c",
  "33e3c92d-72dc-4b65-86fb-4429adc1b97d",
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
      if (!clip || clip.renderState !== "completed" || !clip.renderObjectKey || clip.renderOptions?.layout !== "kick_streamer" || clip.renderOptions?.kickStreamerProfile !== "gtavi") {
        throw new Error("El clip ya no coincide con el modo GTAVI completado; no se modificó.");
      }
      const [claim] = await db.update(clips).set({ renderState: "queued", renderProgress: 0, renderErrorCode: null, renderErrorMessage: null, updatedAt: new Date() })
        .where(and(eq(clips.id, clipId), eq(clips.renderState, "completed"))).returning({ id: clips.id });
      if (!claim) throw new Error("No se pudo reservar el clip porque su estado cambió.");
      const [latest] = await db.select({ version: clipRenderVersions.version }).from(clipRenderVersions).where(eq(clipRenderVersions.clipId, clipId)).orderBy(desc(clipRenderVersions.version)).limit(1);
      const version = (latest?.version ?? 0) + 1;
      versionKey = buildClipRenderVersionKey(clip.ownerId, clip.assetId, clipId, version);
      await copyObject(clip.renderObjectKey, versionKey);
      await db.insert(clipRenderVersions).values({ clipId, ownerId: clip.ownerId, version, objectKey: versionKey, sizeBytes: clip.renderSizeBytes, renderOptions: clip.renderOptions });
      versionSaved = true;
      console.log(JSON.stringify({ phase: "render_started", clipId, preservedVersion: version }));
      await processRender({ clipId, ownerId: clip.ownerId }, 0);
      const [after] = await db.select().from(clips).where(eq(clips.id, clipId)).limit(1);
      if (!after || after.renderState !== "completed" || !after.renderSizeBytes) throw new Error(`El worker terminó en estado ${after?.renderState ?? "missing"}.`);
      const path = after.renderOptions?.renderedPath;
      console.log(JSON.stringify({ phase: "render_completed", clipId, preservedVersion: version, bytesBefore: clip.renderSizeBytes, bytesAfter: after.renderSizeBytes, quality: after.renderOptions?.technicalQuality?.score ?? null, framing: after.renderOptions?.technicalQuality?.checks.framing ?? null, warnings: after.renderOptions?.qualityWarnings ?? [], pathPointCount: path?.points.length ?? null, initialCenter: path?.points[0]?.center ?? null }));
    } catch (error) {
      failed = true;
      if (clip?.renderObjectKey && versionSaved && versionKey) await copyObject(versionKey, clip.renderObjectKey).catch(() => undefined);
      if (clip) await db.update(clips).set({ renderState: "completed", renderProgress: 100, renderErrorCode: null, renderErrorMessage: null, renderObjectKey: clip.renderObjectKey, renderSizeBytes: clip.renderSizeBytes, renderOptions: clip.renderOptions, updatedAt: new Date() }).where(eq(clips.id, clipId)).catch(() => undefined);
      console.error(JSON.stringify({ phase: "render_failed_restored", clipId, detail: error instanceof Error ? error.message : String(error) }));
    }
  }
} finally { await closeDatabase(); }
if (failed) process.exitCode = 1;
