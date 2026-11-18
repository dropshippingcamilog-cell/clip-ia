import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips, mediaAssets, projects, transcripts } from "@/lib/db/schema";
import { hookEffectNote } from "@/lib/clips/hook-learning";
import { readHookEffect } from "@/lib/clips/hook-learning-store";
import { AppShell } from "@/app/dashboard/app-shell";
import { ClipEditor } from "@/app/dashboard/projects/[projectId]/clip-editor";

export const dynamic = "force-dynamic";

export default async function ClipEditorPage({ params }: { params: Promise<{ projectId: string; clipId: string }> }) {
  const session = await getSession(await headers()).catch(() => null);
  if (!session) redirect("/login");
  const { projectId, clipId } = await params;
  const db = getDatabase();
  const [project] = await db.select({ id: projects.id, name: projects.name, channelId: projects.channelId }).from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, session.user.id))).limit(1);
  if (!project) notFound();
  const [clipRow] = await db.select().from(clips)
    .where(and(eq(clips.id, clipId), eq(clips.projectId, project.id), eq(clips.ownerId, session.user.id))).limit(1);
  if (!clipRow) notFound();
  const [asset] = await db.select({ id: mediaAssets.id, mediaType: mediaAssets.mediaType, hasVideo: mediaAssets.hasVideo, state: mediaAssets.state, hookImageObjectKey: mediaAssets.hookImageObjectKey, hookPanelKind: mediaAssets.hookPanelKind, hookVideoAssetId: mediaAssets.hookVideoAssetId, hookVideoStartSeconds: mediaAssets.hookVideoStartSeconds, kingLeagueLogoObjectKey: mediaAssets.kingLeagueLogoObjectKey })
    .from(mediaAssets).where(and(eq(mediaAssets.id, clipRow.assetId), eq(mediaAssets.ownerId, session.user.id))).limit(1);
  if (!asset || asset.state !== "uploaded") notFound();
  const [hookVideo] = asset.hookPanelKind === "video" && asset.hookVideoAssetId
    ? await db.select({ id: mediaAssets.id, state: mediaAssets.state }).from(mediaAssets).where(and(eq(mediaAssets.id, asset.hookVideoAssetId), eq(mediaAssets.hookVideoParentAssetId, asset.id), eq(mediaAssets.ownerId, session.user.id))).limit(1)
    : [undefined];
  const [transcript] = await db.select({ timedSegments: transcripts.timedSegments }).from(transcripts)
    .where(and(eq(transcripts.jobId, clipRow.transcriptJobId), eq(transcripts.ownerId, session.user.id))).limit(1);
  const captionSegments = (transcript?.timedSegments ?? [])
    .filter((segment) => segment.end > clipRow.startSeconds && segment.start < clipRow.endSeconds)
    .map((segment) => ({ start: Math.max(segment.start, clipRow.startSeconds), end: Math.min(segment.end, clipRow.endSeconds), text: segment.text }));

  const clip = {
    id: clipRow.id,
    assetId: clipRow.assetId,
    rank: clipRow.rank,
    startSeconds: clipRow.startSeconds,
    endSeconds: clipRow.endSeconds,
    title: clipRow.title,
    hook: clipRow.hook,
    reason: clipRow.reason,
    score: clipRow.score,
    reviewStatus: clipRow.reviewStatus,
    hashtags: clipRow.hashtags,
    excerpt: clipRow.excerpt,
    teaser: clipRow.teaser,
    titleOptions: clipRow.titleOptions,
    performance: clipRow.performance,
    renderState: clipRow.renderState,
    renderProgress: clipRow.renderProgress,
    renderErrorMessage: clipRow.renderErrorMessage,
    renderOptions: clipRow.renderOptions,
    renderVersion: clipRow.updatedAt.getTime(),
    thumbnailState: clipRow.thumbnailState,
    thumbnailObjectKey: clipRow.thumbnailObjectKey,
    thumbnailText: clipRow.thumbnailText,
    thumbnailVariant: clipRow.thumbnailVariant,
    thumbnailErrorMessage: clipRow.thumbnailErrorMessage,
  };
  const hasVideo = asset.mediaType.startsWith("video/") || asset.hasVideo === true;
  const effect = await readHookEffect(session.user.id, project.channelId).catch(() => null);
  const hookNote = effect ? hookEffectNote(effect) : null;
  return <AppShell user={session.user} active="project" crumbs={[
    { label: "Inicio", href: "/dashboard" },
    { label: project.name, href: `/dashboard/projects/${project.id}#asset-${asset.id}` },
    { label: `Editar: ${clip.title}` },
  ]}>
    <ClipEditor projectId={project.id} assetId={asset.id} clip={clip} captionSegments={captionSegments} hasVideo={hasVideo} hookImageAvailable={asset.hookPanelKind === "video" ? hookVideo?.state === "uploaded" : Boolean(asset.hookImageObjectKey)} hookPanelKind={asset.hookPanelKind === "video" && hookVideo?.state === "uploaded" ? "video" : asset.hookImageObjectKey ? "image" : null} hookVideoUrl={hookVideo?.state === "uploaded" ? `/api/assets/${hookVideo.id}/download?preview=1` : null} hookVideoStartSeconds={asset.hookVideoStartSeconds ?? 0} kingLeagueLogoAvailable={Boolean(asset.kingLeagueLogoObjectKey)} hookNote={hookNote} />
  </AppShell>;
}
