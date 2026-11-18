import { and, eq, notInArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clipRenderVersions, clips, mediaAssets, transcripts } from "@/lib/db/schema";
import { excerptFor } from "@/lib/clips/select";
import { manualHook } from "@/lib/clips/hook";
import { normalizeManualMotionLayout } from "@/lib/clips/render-layout";
import { manualEditSchema, validateManualEditRange } from "@/lib/clips/manual-edit";
import { captionOverrideSchema } from "@/lib/clips/caption-edit";
import { hasSameOrigin, noStore } from "@/lib/http";
import { removeObject } from "@/lib/storage";

const motionFollowTargetSchema = z.object({
  t: z.number().finite().nonnegative(),
  cx: z.number().finite().min(0).max(1),
  cy: z.number().finite().min(0).max(1),
  width: z.number().finite().min(0.005).max(1),
  height: z.number().finite().min(0.005).max(1),
});

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Removes a clip and its generated media without touching its source video. */
export async function DELETE(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para eliminar este clip." }, { status: 401 });
    const { clipId } = await params;
    const db = getDatabase();
    const owned = and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id));
    const [existing] = await db.select({ id: clips.id, renderState: clips.renderState, thumbnailState: clips.thumbnailState, renderOptions: clips.renderOptions }).from(clips).where(owned).limit(1);
    if (!existing) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });

    const history = await db.select({ key: clipRenderVersions.objectKey }).from(clipRenderVersions)
      .where(and(eq(clipRenderVersions.clipId, existing.id), eq(clipRenderVersions.ownerId, session.user.id)));
    const [deleted] = await db.delete(clips)
      .where(and(
        owned,
        notInArray(clips.renderState, ["queued", "running"]),
        notInArray(clips.thumbnailState, ["queued", "running"]),
      ))
      .returning({ id: clips.id, renderObjectKey: clips.renderObjectKey, thumbnailObjectKey: clips.thumbnailObjectKey, renderOptions: clips.renderOptions });
    if (!deleted) {
      const [stillExists] = await db.select({ id: clips.id }).from(clips).where(owned).limit(1);
      return stillExists
        ? NextResponse.json({ message: "Espera a que termine el renderizado o la miniatura antes de eliminar el clip." }, { status: 409 })
        : NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
    }

    const storedFiles = [deleted.renderObjectKey, deleted.thumbnailObjectKey, deleted.renderOptions?.storyNarrationAudioKey, ...history.map((row) => row.key)].filter((key): key is string => Boolean(key));
    const removals = await Promise.allSettled(storedFiles.map((key) => removeObject(key)));
    const failed = removals.filter((result) => result.status === "rejected").length;
    if (failed) console.error("Clip deleted but some generated files could not be removed", { clipId: deleted.id, failed });
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No fue posible eliminar el clip." }, { status: 503 });
  }
}

const editSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  startSeconds: z.number().finite().nonnegative().optional(),
  endSeconds: z.number().finite().positive().optional(),
  hookBottomStartSeconds: z.number().finite().nonnegative().max(86_400).optional(),
  followTarget: z.object({
    t: z.number().finite().nonnegative(),
    cx: z.number().finite().min(0).max(1),
    cy: z.number().finite().min(0).max(1),
  }).nullable().optional(),
  followTargets: z.array(z.object({
    t: z.number().finite().nonnegative(),
    cx: z.number().finite().min(0).max(1),
    cy: z.number().finite().min(0).max(1),
  })).min(1).max(2).nullable().optional(),
  motionFollowTarget: z.object({
    t: z.number().finite().nonnegative(),
    cx: z.number().finite().min(0).max(1),
    cy: z.number().finite().min(0).max(1),
    width: z.number().finite().min(0.005).max(1),
    height: z.number().finite().min(0.005).max(1),
  }).nullable().optional(),
  motionFollowTargets: z.array(motionFollowTargetSchema).min(1).max(2).nullable().optional(),
  manualEdit: manualEditSchema.nullable().optional(),
  captionOverrides: captionOverrideSchema.nullable().optional(),
  /** The line shown first as a preview of the clip (absolute seconds of the video); null takes it away. */
  teaser: z.object({ start: z.number().finite().nonnegative(), end: z.number().finite().positive() }).nullable().optional(),
}).strict();

/** Manual trim/title/framing edit. Changing the range invalidates any previous render. */
export async function PATCH(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para editar este clip." }, { status: 401 });
    const parsed = editSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      // Which field was rejected, so a bad editor request can be traced from the server log.
      console.warn("Clip edit rejected", { issues: parsed.error.issues.slice(0, 3).map((issue) => ({ path: issue.path.join("."), code: issue.code, message: issue.message })) });
      return NextResponse.json({ message: "Cambios no válidos.", field: parsed.error.issues[0]?.path.join(".") ?? null }, { status: 400 });
    }
    const { clipId } = await params;
    const db = getDatabase();
    const [clip] = await db.select().from(clips).where(and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id))).limit(1);
    if (!clip) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
    if (clip.renderState === "queued" || clip.renderState === "running") return NextResponse.json({ message: "Espera a que termine el renderizado antes de editar." }, { status: 409 });

    const start = parsed.data.startSeconds ?? clip.startSeconds;
    const end = parsed.data.endSeconds ?? clip.endSeconds;
    const [asset] = await db.select({ durationSeconds: mediaAssets.durationSeconds, hookVideoAssetId: mediaAssets.hookVideoAssetId }).from(mediaAssets).where(eq(mediaAssets.id, clip.assetId)).limit(1);
    if (end - start < 3 || end - start > 180 || (asset?.durationSeconds && end > asset.durationSeconds + 0.5)) {
      return NextResponse.json({ message: "El clip debe durar entre 3 y 180 segundos y quedar dentro del video." }, { status: 400 });
    }
    if (clip.renderOptions?.contentMode === "king_league_italy" && end - start > 60) {
      return NextResponse.json({ message: "Los clips King League Italy no pueden superar 60 segundos." }, { status: 400 });
    }
    if (parsed.data.motionFollowTarget && parsed.data.motionFollowTarget.t > end - start) {
      return NextResponse.json({ message: "Marca el objeto dentro del recorte seleccionado." }, { status: 400 });
    }
    if (parsed.data.motionFollowTargets?.some((target) => target.t > end - start)) {
      return NextResponse.json({ message: "Marca ambos sujetos dentro del recorte seleccionado." }, { status: 400 });
    }
    if (parsed.data.followTarget && parsed.data.followTarget.t > end - start) {
      return NextResponse.json({ message: "Selecciona una cara dentro del recorte seleccionado." }, { status: 400 });
    }
    if (parsed.data.followTargets?.some((target) => target.t > end - start)) {
      return NextResponse.json({ message: "Selecciona ambas caras dentro del recorte seleccionado." }, { status: 400 });
    }
    if (parsed.data.hookBottomStartSeconds !== undefined) {
      const [panelVideo] = asset?.hookVideoAssetId
        ? await db.select({ durationSeconds: mediaAssets.durationSeconds }).from(mediaAssets).where(and(eq(mediaAssets.id, asset.hookVideoAssetId), eq(mediaAssets.hookVideoParentAssetId, clip.assetId), eq(mediaAssets.ownerId, session.user.id), eq(mediaAssets.state, "uploaded"))).limit(1)
        : [undefined];
      if (!panelVideo?.durationSeconds || parsed.data.hookBottomStartSeconds >= panelVideo.durationSeconds) return NextResponse.json({ message: "El inicio inferior debe quedar dentro del video adjunto al panel Hook." }, { status: 400 });
    }
    if (parsed.data.captionOverrides?.some((segment) => segment.end > end - start + 0.001)) {
      return NextResponse.json({ message: "Un subtítulo corregido queda fuera del recorte del clip." }, { status: 400 });
    }
    if (parsed.data.manualEdit) {
      const problem = validateManualEditRange(parsed.data.manualEdit, end - start);
      if (problem) return NextResponse.json({ message: problem }, { status: 400 });
    }
    const rangeChanged = start !== clip.startSeconds || end !== clip.endSeconds;
    // The hook: chosen by hand (it has to fit in the clip), taken away, or kept; a new range that leaves it outside drops it.
    let teaser = clip.teaser;
    if (parsed.data.teaser !== undefined) {
      teaser = parsed.data.teaser === null ? null : manualHook(parsed.data.teaser, { start, end });
      if (parsed.data.teaser !== null && !teaser) return NextResponse.json({ message: "El adelanto debe durar de 0,1 a 5 segundos y quedar dentro del clip, después de su primer medio segundo." }, { status: 400 });
    } else if (rangeChanged && teaser && !manualHook(teaser, { start, end })) {
      teaser = null;
    }
    let excerpt = clip.excerpt;
    if (rangeChanged) {
      const [transcript] = await db.select({ timedSegments: transcripts.timedSegments }).from(transcripts).where(eq(transcripts.jobId, clip.transcriptJobId)).limit(1);
      excerpt = excerptFor(transcript?.timedSegments ?? [], start, end);
    }
    let renderOptions = clip.renderOptions;
    const hookBottomChanged = parsed.data.hookBottomStartSeconds !== undefined && parsed.data.hookBottomStartSeconds !== clip.renderOptions?.hookBottomStartSeconds;
    const targetOptionsChanged = parsed.data.followTarget !== undefined || parsed.data.followTargets !== undefined || parsed.data.motionFollowTarget !== undefined || parsed.data.motionFollowTargets !== undefined || parsed.data.manualEdit !== undefined || parsed.data.captionOverrides !== undefined || parsed.data.hookBottomStartSeconds !== undefined || rangeChanged;
    if (targetOptionsChanged && (renderOptions || parsed.data.followTarget || parsed.data.followTargets || parsed.data.motionFollowTarget || parsed.data.motionFollowTargets || parsed.data.manualEdit || parsed.data.captionOverrides !== undefined || parsed.data.hookBottomStartSeconds !== undefined)) {
      const nextOptions = { ...(renderOptions ?? { layout: "follow" as const, captions: true, captionStyle: "bold" as const }) };
      if (parsed.data.followTarget !== undefined) {
        if (parsed.data.followTarget === null) delete nextOptions.followTarget;
        else nextOptions.followTarget = parsed.data.followTarget;
      }
      if (parsed.data.followTargets !== undefined) {
        if (parsed.data.followTargets === null) {
          delete nextOptions.followTargets;
          delete nextOptions.followTarget;
        } else {
          nextOptions.followTargets = parsed.data.followTargets;
          delete nextOptions.followTarget;
        }
      }
      if (parsed.data.motionFollowTarget !== undefined) {
        if (parsed.data.motionFollowTarget === null) {
          delete nextOptions.motionFollowTarget;
          delete nextOptions.motionFollowTargets;
        } else {
          nextOptions.motionFollowTarget = parsed.data.motionFollowTarget;
          delete nextOptions.motionFollowTargets;
        }
      }
      if (parsed.data.motionFollowTargets !== undefined) {
        if (parsed.data.motionFollowTargets === null) {
          delete nextOptions.motionFollowTargets;
          delete nextOptions.motionFollowTarget;
        } else {
          nextOptions.motionFollowTargets = parsed.data.motionFollowTargets;
          delete nextOptions.motionFollowTarget;
        }
      }
      if (parsed.data.manualEdit !== undefined) {
        if (parsed.data.manualEdit === null) delete nextOptions.manualEdit;
        else nextOptions.manualEdit = parsed.data.manualEdit;
      }
      if (parsed.data.captionOverrides !== undefined) {
        if (parsed.data.captionOverrides === null) delete nextOptions.captionOverrides;
        else nextOptions.captionOverrides = parsed.data.captionOverrides;
      }
      if (parsed.data.hookBottomStartSeconds !== undefined) nextOptions.hookBottomStartSeconds = parsed.data.hookBottomStartSeconds;
      if (rangeChanged && parsed.data.manualEdit === undefined) delete nextOptions.manualEdit;
      if (rangeChanged && parsed.data.captionOverrides === undefined) delete nextOptions.captionOverrides;
      renderOptions = parsed.data.motionFollowTarget || parsed.data.motionFollowTargets?.length
        ? normalizeManualMotionLayout(nextOptions)
        : nextOptions;
    }
    const manualOptionsChanged = parsed.data.manualEdit !== undefined
      && JSON.stringify(parsed.data.manualEdit) !== JSON.stringify(clip.renderOptions?.manualEdit ?? null);
    const captionOptionsChanged = parsed.data.captionOverrides !== undefined
      && JSON.stringify(parsed.data.captionOverrides) !== JSON.stringify(clip.renderOptions?.captionOverrides ?? null);
    const [updated] = await db.update(clips).set({
      title: parsed.data.title ?? clip.title,
      startSeconds: start,
      endSeconds: end,
      excerpt,
      teaser,
      ...(targetOptionsChanged ? { renderOptions } : {}),
      ...(rangeChanged || hookBottomChanged || manualOptionsChanged || captionOptionsChanged ? { renderState: "none", renderProgress: 0, renderErrorCode: null, renderErrorMessage: null } : {}),
      updatedAt: new Date(),
    }).where(eq(clips.id, clip.id)).returning();
    return NextResponse.json({ clip: updated }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No fue posible guardar el clip." }, { status: 503 });
  }
}
