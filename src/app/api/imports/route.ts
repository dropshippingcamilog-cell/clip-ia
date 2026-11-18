import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { mediaAssets, projects } from "@/lib/db/schema";
import { enqueueImport } from "@/lib/clips/jobs";
import { clipRequestSchema, IMPORT_PLACEHOLDER_NAME } from "@/lib/clips/select";
import { IMPORT_PLATFORMS, importMatchKey, normalizeImportUrl } from "@/lib/imports";
import { buildObjectKey } from "@/lib/storage";
import { removeObject } from "@/lib/storage";
import { storeHookImage } from "@/lib/hook-image";
import { storeKingLeagueLogo } from "@/lib/king-league-logo";
import { hasSameOrigin, noStore } from "@/lib/http";
import { channelForNewProject } from "@/lib/channels-server";
import { DEFAULT_MOVIE_NARRATION_VOICE } from "@/lib/clips/movie-narration-voices";
import { MOVIE_VOICE_SETUP_MESSAGE, movieNarrationVoiceInstalled } from "@/lib/ai/movie-narration";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const importSchema = z.object({
  url: z.string().trim().min(1).max(2000),
  projectId: z.uuid().optional(),
  confirmRights: z.literal(true),
  clipRequest: clipRequestSchema.optional(),
  autoRecommend: z.literal(true).optional(),
}).strict();

export async function POST(request: Request) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para importar videos." }, { status: 401 });
    let hookImage: File | null = null;
    let kingLeagueLogo: File | null = null;
    let rawBody: unknown;
    if (request.headers.get("content-type")?.toLowerCase().includes("multipart/form-data")) {
      const form = await request.formData();
      const clipRequestText = form.get("clipRequest");
      let clipRequest: unknown;
      try { clipRequest = typeof clipRequestText === "string" ? JSON.parse(clipRequestText) : undefined; } catch { clipRequest = undefined; }
      hookImage = form.get("hookImage") instanceof File ? form.get("hookImage") as File : null;
      kingLeagueLogo = form.get("kingLeagueLogo") instanceof File ? form.get("kingLeagueLogo") as File : null;
      rawBody = {
        url: form.get("url"),
        confirmRights: form.get("confirmRights") === "true" ? true : form.get("confirmRights"),
        ...(typeof form.get("projectId") === "string" ? { projectId: form.get("projectId") } : {}),
        ...(clipRequest !== undefined ? { clipRequest } : {}),
      };
    } else rawBody = await request.json().catch(() => null);
    const parsed = importSchema.safeParse(rawBody);
    if (!parsed.success) return NextResponse.json({ message: "Pega un enlace y confirma que tienes permiso para usar ese video." }, { status: 400 });
    if (hookImage && parsed.data.clipRequest?.contentMode !== "hook") return NextResponse.json({ message: "La imagen solo se usa cuando eliges el modo Hook." }, { status: 400 });
    if (parsed.data.clipRequest?.contentMode === "king_league_italy" && !kingLeagueLogo) return NextResponse.json({ message: "King League Italy necesita el logo de campaña adjunto." }, { status: 400 });
    if (kingLeagueLogo && parsed.data.clipRequest?.contentMode !== "king_league_italy") return NextResponse.json({ message: "El logo solo se usa cuando eliges King League Italy." }, { status: 400 });
    const target = normalizeImportUrl(parsed.data.url);
    if (!target) return NextResponse.json({ message: `Ese enlace no es de una plataforma admitida. Puedes usar: ${IMPORT_PLATFORMS.map((platform) => platform.label).join(", ")}.` }, { status: 400 });

    const db = getDatabase();
    const ownerId = session.user.id;

    // The same video imported before (finished or still downloading) is reused: no second download, and its
    // transcript and clips are already there to make more clips from.
    const matchKey = importMatchKey(target.url);
    if (matchKey && !parsed.data.autoRecommend) {
      const previous = await db.select({ id: mediaAssets.id, projectId: mediaAssets.projectId, ownerId: mediaAssets.ownerId, sourceUrl: mediaAssets.sourceUrl, hookImageObjectKey: mediaAssets.hookImageObjectKey, kingLeagueLogoObjectKey: mediaAssets.kingLeagueLogoObjectKey })
        .from(mediaAssets).where(and(eq(mediaAssets.ownerId, ownerId), isNotNull(mediaAssets.sourceUrl), inArray(mediaAssets.state, ["uploaded", "importing"])))
        .orderBy(desc(mediaAssets.createdAt));
      const existing = previous.find((asset) => asset.sourceUrl && importMatchKey(asset.sourceUrl) === matchKey);
      if (existing) {
        if (hookImage) {
          const stored = await storeHookImage(ownerId, existing.id, hookImage);
          await db.update(mediaAssets).set({ hookImageObjectKey: stored.key, hookImageAspectRatio: stored.aspectRatio, hookPanelKind: "image" }).where(and(eq(mediaAssets.id, existing.id), eq(mediaAssets.ownerId, ownerId)));
          if (existing.hookImageObjectKey && existing.hookImageObjectKey !== stored.key) await removeObject(existing.hookImageObjectKey).catch(() => undefined);
        }
        if (kingLeagueLogo) {
          const stored = await storeKingLeagueLogo(ownerId, existing.id, kingLeagueLogo);
          await db.update(mediaAssets).set({ kingLeagueLogoObjectKey: stored.key, kingLeagueLogoAspectRatio: stored.aspectRatio }).where(and(eq(mediaAssets.id, existing.id), eq(mediaAssets.ownerId, ownerId)));
          if (existing.kingLeagueLogoObjectKey && existing.kingLeagueLogoObjectKey !== stored.key) await removeObject(existing.kingLeagueLogoObjectKey).catch(() => undefined);
        }
        return NextResponse.json({ projectId: existing.projectId, assetId: existing.id, platform: target.platform, existing: true }, { status: 200, headers: noStore });
      }
    }

    let projectId = parsed.data.projectId;
    if (projectId) {
      const [project] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId))).limit(1);
      if (!project) return NextResponse.json({ message: "No se encontró el proyecto." }, { status: 404 });
    } else {
      const [project] = await db.insert(projects).values({ ownerId, channelId: await channelForNewProject(ownerId), name: IMPORT_PLACEHOLDER_NAME }).returning({ id: projects.id });
      projectId = project.id;
    }

    const assetId = randomUUID();
    await db.insert(mediaAssets).values({
      id: assetId,
      projectId,
      ownerId,
      originalName: `Video de ${target.platform}`,
      objectKey: buildObjectKey(ownerId, assetId),
      mediaType: "video/mp4",
      sizeBytes: 0,
      state: "importing",
      sourceUrl: target.url,
    });
    if (hookImage) {
      try {
        const stored = await storeHookImage(ownerId, assetId, hookImage);
        await db.update(mediaAssets).set({ hookImageObjectKey: stored.key, hookImageAspectRatio: stored.aspectRatio, hookPanelKind: "image" }).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.ownerId, ownerId)));
      } catch (error) {
        await db.delete(mediaAssets).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.ownerId, ownerId)));
        return NextResponse.json({ message: error instanceof Error ? error.message : "No se pudo guardar la imagen Hook." }, { status: 400 });
      }
    }
    if (kingLeagueLogo) {
      try {
        const stored = await storeKingLeagueLogo(ownerId, assetId, kingLeagueLogo);
        await db.update(mediaAssets).set({ kingLeagueLogoObjectKey: stored.key, kingLeagueLogoAspectRatio: stored.aspectRatio }).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.ownerId, ownerId)));
      } catch (error) {
        await db.delete(mediaAssets).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.ownerId, ownerId)));
        return NextResponse.json({ message: error instanceof Error ? error.message : "No se pudo guardar el logo de King League Italy." }, { status: 400 });
      }
    }
    await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
    const clipRequest = parsed.data.clipRequest ?? clipRequestSchema.parse({});
    if (clipRequest.contentMode === "movie_story" && !movieNarrationVoiceInstalled(clipRequest.movieNarrationVoice ?? DEFAULT_MOVIE_NARRATION_VOICE)) return NextResponse.json({ message: MOVIE_VOICE_SETUP_MESSAGE }, { status: 409 });
    const { job } = await enqueueImport({ ownerId, projectId, assetId, url: target.url, clipRequest, autoRecommend: parsed.data.autoRecommend === true, idempotencyKey: `import:${assetId}` });
    if (job.state === "failed") return NextResponse.json({ message: job.errorMessage ?? "No se pudo iniciar la importación." }, { status: 503 });
    return NextResponse.json({ projectId, assetId, platform: target.platform }, { status: 202, headers: noStore });
  } catch {
    return NextResponse.json({ message: "No fue posible iniciar la importación. Revisa PostgreSQL y la cola de trabajos." }, { status: 503 });
  }
}
