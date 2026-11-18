import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { and, count, desc, eq, inArray } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips, mediaAssets, projects, videoJobs } from "@/lib/db/schema";
import { projectsOfChannel, readActiveChannel } from "@/lib/channels-server";
import { normalizeImportUrl } from "@/lib/imports";
import { AppShell } from "@/app/dashboard/app-shell";
import { MediaLibrary, type MediaItem } from "@/app/dashboard/media/media-library";

export const dynamic = "force-dynamic";

/** Every video already uploaded or imported, kept so new clips can be made from it without importing it again. */
export default async function MediaPage() {
  const session = await getSession(await headers()).catch(() => null);
  if (!session) redirect("/login");
  const db = getDatabase();
  const ownerId = session.user.id;

  const assets = await db.select({
    id: mediaAssets.id,
    projectId: mediaAssets.projectId,
    projectName: projects.name,
    originalName: mediaAssets.originalName,
    mediaType: mediaAssets.mediaType,
    sizeBytes: mediaAssets.sizeBytes,
    durationSeconds: mediaAssets.durationSeconds,
    hasVideo: mediaAssets.hasVideo,
    sourceUrl: mediaAssets.sourceUrl,
    state: mediaAssets.state,
    createdAt: mediaAssets.createdAt,
  }).from(mediaAssets).innerJoin(projects, eq(projects.id, mediaAssets.projectId))
    .where(and(eq(mediaAssets.ownerId, ownerId), inArray(mediaAssets.state, ["uploaded", "importing"]), projectsOfChannel(await readActiveChannel(ownerId))))
    .orderBy(desc(mediaAssets.createdAt)).limit(300);

  const ids = assets.map((asset) => asset.id);
  const [clipCounts, jobs] = ids.length ? await Promise.all([
    db.select({ assetId: clips.assetId, value: count() }).from(clips).where(and(eq(clips.ownerId, ownerId), inArray(clips.assetId, ids))).groupBy(clips.assetId),
    db.select({ assetId: videoJobs.assetId, kind: videoJobs.kind, state: videoJobs.state }).from(videoJobs).where(and(eq(videoJobs.ownerId, ownerId), inArray(videoJobs.assetId, ids))),
  ]) : [[], []];
  const clipsBy = new Map(clipCounts.map((row) => [row.assetId, row.value]));
  const busy = new Set(["queued", "running", "retrying"]);

  const items: MediaItem[] = assets.map((asset) => {
    const assetJobs = jobs.filter((job) => job.assetId === asset.id);
    const working = assetJobs.find((job) => busy.has(job.state));
    return {
      id: asset.id,
      projectId: asset.projectId,
      title: asset.projectName || asset.originalName,
      isAudio: asset.mediaType.startsWith("audio") || asset.hasVideo === false,
      sizeBytes: asset.sizeBytes,
      durationSeconds: asset.durationSeconds,
      source: asset.sourceUrl ? normalizeImportUrl(asset.sourceUrl)?.platform ?? "Enlace" : "Subido desde tu PC",
      sourceUrl: asset.sourceUrl,
      ready: asset.state === "uploaded",
      transcribed: assetJobs.some((job) => job.kind === "transcribe" && job.state === "completed"),
      working: asset.state === "importing" ? "import" : working ? working.kind : null,
      clips: clipsBy.get(asset.id) ?? 0,
      createdAt: asset.createdAt.toISOString(),
    };
  });
  const totalBytes = items.reduce((sum, item) => sum + item.sizeBytes, 0);

  return <AppShell user={session.user} active="media" crumbs={[{ label: "Inicio", href: "/dashboard" }, { label: "Multimedia" }]}>
    <div className="project-header">
      <div>
        <span className="eyebrow">Multimedia</span>
        <h1>Tus videos guardados</h1>
        <p>{items.length} {items.length === 1 ? "video" : "videos"} · {(totalBytes / 1024 ** 3).toFixed(totalBytes >= 10 * 1024 ** 3 ? 0 : 1)} GB en tu PC. Cada video queda guardado: crea clips nuevos cuando quieras sin volver a importarlo.</p>
      </div>
    </div>
    <MediaLibrary items={items} />
  </AppShell>;
}
