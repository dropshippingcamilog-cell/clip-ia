import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AppShell } from "@/app/dashboard/app-shell";
import { AnalyzeConsole } from "@/app/dashboard/analyze/analyze-console";
import { clipDetectionConfigured, transcriptionConfigured } from "@/lib/clips/jobs";
import { getSession } from "@/lib/auth";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { mediaAssets, projects, transcripts, videoJobs } from "@/lib/db/schema";
import { projectsOfChannel, readActiveChannel } from "@/lib/channels-server";

export const dynamic = "force-dynamic";

export default async function AnalyzePage() {
  const session = await getSession(await headers()).catch(() => null);
  if (!session) redirect("/login");
  const [transcriptionReady, clipsReady] = await Promise.all([transcriptionConfigured(), clipDetectionConfigured()]);
  const db = getDatabase();
  const assets = await db.select({
    id: mediaAssets.id,
    projectId: mediaAssets.projectId,
    projectName: projects.name,
    title: mediaAssets.originalName,
    mediaType: mediaAssets.mediaType,
    hasVideo: mediaAssets.hasVideo,
    durationSeconds: mediaAssets.durationSeconds,
    createdAt: mediaAssets.createdAt,
  }).from(mediaAssets).innerJoin(projects, eq(projects.id, mediaAssets.projectId))
    .where(and(eq(mediaAssets.ownerId, session.user.id), eq(mediaAssets.state, "uploaded"), isNull(mediaAssets.hookVideoParentAssetId), projectsOfChannel(await readActiveChannel(session.user.id))))
    .orderBy(desc(mediaAssets.createdAt)).limit(300);
  const assetIds = assets.filter((asset) => asset.hasVideo !== false && asset.mediaType.startsWith("video/")).map((asset) => asset.id);
  const [transcriptRows, activeJobs] = assetIds.length ? await Promise.all([
    db.select({ assetId: videoJobs.assetId }).from(videoJobs).innerJoin(transcripts, eq(transcripts.jobId, videoJobs.id))
      .where(and(eq(videoJobs.ownerId, session.user.id), eq(videoJobs.kind, "transcribe"), eq(videoJobs.state, "completed"), inArray(videoJobs.assetId, assetIds))),
    db.select({ assetId: videoJobs.assetId, kind: videoJobs.kind }).from(videoJobs)
      .where(and(eq(videoJobs.ownerId, session.user.id), inArray(videoJobs.assetId, assetIds), inArray(videoJobs.state, ["queued", "running", "retrying"]), inArray(videoJobs.kind, ["transcribe", "clips"]))),
  ]) : [[], []];
  const availableVideos = assets.filter((asset) => assetIds.includes(asset.id)).map((asset) => ({
    id: asset.id,
    projectId: asset.projectId,
    title: asset.title,
    projectName: asset.projectName,
    durationSeconds: asset.durationSeconds,
    createdAt: asset.createdAt.toISOString(),
    transcribed: transcriptRows.some((row) => row.assetId === asset.id),
    working: activeJobs.find((job) => job.assetId === asset.id)?.kind ?? null,
  }));
  return <AppShell user={session.user} active="analyze" crumbs={[{ label: "Inicio", href: "/dashboard" }, { label: "Analizar" }]}>
    <div className="analyze-hero">
      <span className="eyebrow">ASISTENTE DE ENCUADRE</span>
      <h1>Encuentra el modo ideal para tu video</h1>
      <p>Analizar revisa el título y la transcripción, recomienda cómo encuadrar la historia o la acción y genera los clips con ese modo.</p>
    </div>
    <AnalyzeConsole ready={transcriptionReady && clipsReady} transcriptionReady={transcriptionReady} clipsReady={clipsReady} availableVideos={availableVideos} />
  </AppShell>;
}
