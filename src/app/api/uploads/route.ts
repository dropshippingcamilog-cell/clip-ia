import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { hasSameOrigin } from "@/lib/http";
import { mediaAssets, projects } from "@/lib/db/schema";
import { ALLOWED_MEDIA_TYPES, buildObjectKey, getUploadLimit } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const uploadRequest = z.object({
  projectId: z.string().uuid(),
  name: z.string().trim().min(1).max(255),
  size: z.number().int().positive(),
  type: z.string().min(1).max(100),
  sessionKey: z.string().uuid().optional(),
  hookVideoParentAssetId: z.string().uuid().optional(),
}).strict();

function safeFileName(input: string) {
  const normalized = input.replace(/[\\/\u0000-\u001f\u007f]/g, "_").trim();
  return normalized.slice(0, 255) || "video";
}

export async function POST(request: Request) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const authSession = await getSession(request.headers);
    if (!authSession) return NextResponse.json({ message: "Inicia sesión para subir un archivo." }, { status: 401 });

    const parsed = uploadRequest.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ message: "Revisa el proyecto y los datos del archivo." }, { status: 400 });
    const maxBytes = getUploadLimit();
    if (parsed.data.size > maxBytes) return NextResponse.json({ message: `El archivo supera el límite configurado de ${Math.floor(maxBytes / 1024 ** 2)} MiB.` }, { status: 413 });
    if (!ALLOWED_MEDIA_TYPES.has(parsed.data.type)) return NextResponse.json({ message: "Formato declarado no compatible. Se admiten MP4, MOV, WebM, MP3, WAV, FLAC y OGG." }, { status: 415 });
    if (parsed.data.hookVideoParentAssetId && !parsed.data.type.startsWith("video/")) return NextResponse.json({ message: "El panel inferior de Hook solo admite archivos de video." }, { status: 415 });

    const db = getDatabase();
    const [project] = await db.select({ id: projects.id }).from(projects).where(
      and(eq(projects.id, parsed.data.projectId), eq(projects.ownerId, authSession.user.id)),
    ).limit(1);
    if (!project) return NextResponse.json({ message: "No se encontró el proyecto." }, { status: 404 });

    if (parsed.data.hookVideoParentAssetId) {
      const [parent] = await db.select({ id: mediaAssets.id, projectId: mediaAssets.projectId, state: mediaAssets.state, mediaType: mediaAssets.mediaType, hasVideo: mediaAssets.hasVideo, hookVideoParentAssetId: mediaAssets.hookVideoParentAssetId })
        .from(mediaAssets).where(and(eq(mediaAssets.id, parsed.data.hookVideoParentAssetId), eq(mediaAssets.ownerId, authSession.user.id))).limit(1);
      if (!parent || parent.projectId !== project.id || !(parent.state === "uploaded" || parent.state === "importing") || parent.hookVideoParentAssetId || (!parent.mediaType.startsWith("video/") && parent.hasVideo !== true)) {
        return NextResponse.json({ message: "El video principal de Hook debe estar importándose o disponible en este proyecto." }, { status: 409 });
      }
    }

    const sessionKey = parsed.data.sessionKey ?? randomUUID();
    const originalName = safeFileName(parsed.data.name);
    const [existing] = await db.select({
      id: mediaAssets.id,
      projectId: mediaAssets.projectId,
      state: mediaAssets.state,
      originalName: mediaAssets.originalName,
      objectKey: mediaAssets.objectKey,
      sizeBytes: mediaAssets.sizeBytes,
      mediaType: mediaAssets.mediaType,
      hookVideoParentAssetId: mediaAssets.hookVideoParentAssetId,
    }).from(mediaAssets).where(and(eq(mediaAssets.ownerId, authSession.user.id), eq(mediaAssets.uploadSessionKey, sessionKey))).limit(1);
    if (existing) {
      if (existing.state !== "pending_upload" || existing.projectId !== project.id || existing.originalName !== originalName || existing.sizeBytes !== parsed.data.size || existing.mediaType !== parsed.data.type || existing.hookVideoParentAssetId !== (parsed.data.hookVideoParentAssetId ?? null)) {
        return NextResponse.json({ message: "Esta sesión de carga ya no coincide con el archivo seleccionado." }, { status: 409 });
      }
      return NextResponse.json({ asset: { id: existing.id, state: existing.state, originalName: existing.originalName } }, { status: 200, headers: { "Cache-Control": "no-store" } });
    }

    const assetId = randomUUID();
    const objectKey = buildObjectKey(authSession.user.id, assetId);
    const [asset] = await db.insert(mediaAssets).values({
      id: assetId,
      projectId: project.id,
      ownerId: authSession.user.id,
      originalName,
      objectKey,
      mediaType: parsed.data.type,
      sizeBytes: parsed.data.size,
      hookVideoParentAssetId: parsed.data.hookVideoParentAssetId ?? null,
      sha256: null,
      state: "pending_upload",
      uploadSessionKey: sessionKey,
    }).onConflictDoNothing({ target: mediaAssets.uploadSessionKey }).returning({ id: mediaAssets.id, state: mediaAssets.state, originalName: mediaAssets.originalName });

    if (!asset) {
      const [raced] = await db.select({
        id: mediaAssets.id,
        projectId: mediaAssets.projectId,
        state: mediaAssets.state,
        originalName: mediaAssets.originalName,
        objectKey: mediaAssets.objectKey,
        sizeBytes: mediaAssets.sizeBytes,
        mediaType: mediaAssets.mediaType,
        hookVideoParentAssetId: mediaAssets.hookVideoParentAssetId,
      }).from(mediaAssets).where(and(eq(mediaAssets.ownerId, authSession.user.id), eq(mediaAssets.uploadSessionKey, sessionKey))).limit(1);
      if (!raced) throw new Error("The upload session could not be recovered after a duplicate request.");
      if (raced.state !== "pending_upload" || raced.projectId !== project.id || raced.originalName !== originalName || raced.sizeBytes !== parsed.data.size || raced.mediaType !== parsed.data.type || raced.hookVideoParentAssetId !== (parsed.data.hookVideoParentAssetId ?? null)) {
        return NextResponse.json({ message: "Esta sesión de carga ya no coincide con el archivo seleccionado." }, { status: 409 });
      }
      return NextResponse.json({ asset: { id: raced.id, state: raced.state, originalName: raced.originalName } }, { status: 200, headers: { "Cache-Control": "no-store" } });
    }

    return NextResponse.json({ asset }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ code: "UPLOAD_SETUP_UNAVAILABLE", message: "No fue posible preparar la carga. Comprueba la base de datos y el almacenamiento privado." }, { status: 503 });
  }
}
