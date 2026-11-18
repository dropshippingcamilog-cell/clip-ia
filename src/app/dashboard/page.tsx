import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { and, count, desc, eq, inArray, isNull, like, or } from "drizzle-orm";
import { getSession, type AppSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips, mediaAssets, projects } from "@/lib/db/schema";
import { clipDetectionConfigured, transcriptionConfigured } from "@/lib/clips/jobs";
import { AppShell } from "@/app/dashboard/app-shell";
import { ProjectCreate } from "@/app/dashboard/project-create";
import { QuickStart } from "@/app/dashboard/quick-start";
import { WorkerWarning } from "@/app/dashboard/worker-warning";
import { ProjectBrowser, type ProjectBrowserItem } from "@/app/dashboard/project-browser";
import { isWorkerAlive } from "@/lib/worker-status";
import { listChannels, projectsOfChannel, readActiveChannel, type ActiveChannel, type ChannelSummary } from "@/lib/channels-server";
import { quickStartDefaults } from "@/lib/channels";
import { installedMovieNarrationVoices } from "@/lib/ai/movie-narration";

export const dynamic = "force-dynamic";

type ProjectItem = ProjectBrowserItem;

export default async function DashboardPage() {
  let session: AppSession | null = null;
  let projectItems: ProjectItem[] = [];
  let channelList: ChannelSummary[] = [];
  let active: ActiveChannel = null;
  try {
    session = await getSession(await headers());
    if (session) {
      const db = getDatabase();
      const ownerId = session.user.id;
      // Each channel profile shows only its own projects; with no channel chosen yet, the picker opens first.
      channelList = (await listChannels(ownerId)).channels;
      active = await readActiveChannel(ownerId, channelList);
      const ofChannel = and(eq(projects.ownerId, ownerId), projectsOfChannel(active));
      const latestProjectIds = db.select({ id: projects.id }).from(projects).where(ofChannel).orderBy(desc(projects.updatedAt)).limit(60);
      const [rows, assetCounts, clipCounts, previewAssets] = await Promise.all([
        db.select({ id: projects.id, channelId: projects.channelId, name: projects.name, tags: projects.tags, createdAt: projects.createdAt, updatedAt: projects.updatedAt }).from(projects).where(ofChannel).orderBy(desc(projects.updatedAt)).limit(60),
        db.select({ projectId: mediaAssets.projectId, value: count() }).from(mediaAssets).where(and(eq(mediaAssets.ownerId, ownerId), isNull(mediaAssets.hookVideoParentAssetId))).groupBy(mediaAssets.projectId),
        db.select({ projectId: clips.projectId, value: count() }).from(clips).where(eq(clips.ownerId, ownerId)).groupBy(clips.projectId),
        db.selectDistinctOn([mediaAssets.projectId], { projectId: mediaAssets.projectId, id: mediaAssets.id })
          .from(mediaAssets)
          .where(and(
            eq(mediaAssets.ownerId, ownerId),
            isNull(mediaAssets.hookVideoParentAssetId),
            inArray(mediaAssets.projectId, latestProjectIds),
            eq(mediaAssets.state, "uploaded"),
            or(eq(mediaAssets.hasVideo, true), and(isNull(mediaAssets.hasVideo), like(mediaAssets.mediaType, "video/%"))),
          ))
          .orderBy(mediaAssets.projectId, desc(mediaAssets.createdAt), desc(mediaAssets.id)),
      ]);
      const assetsBy = new Map(assetCounts.map((row) => [row.projectId, row.value]));
      const clipsBy = new Map(clipCounts.map((row) => [row.projectId, row.value]));
      const previewByProject = new Map(previewAssets.map((asset) => [asset.projectId, asset.id]));
      projectItems = rows.map((row) => ({ ...row, assets: assetsBy.get(row.id) ?? 0, clips: clipsBy.get(row.id) ?? 0, previewAssetId: previewByProject.get(row.id) ?? null }));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const setupMessage = /DATABASE_URL|BETTER_AUTH_SECRET|BETTER_AUTH_URL/.test(message)
      ? message
      : "No se pudo conectar con PostgreSQL o cargar la sesión. Inicia la plataforma con \"Iniciar Clip IA.cmd\".";
    return <main className="setup-shell"><Link href="/" className="brand"><span className="brand-mark"><span /></span><span>clip<span className="brand-accent">ia</span></span></Link><section className="setup-card"><div className="eyebrow"><span className="eyebrow-dot" /> Configuración pendiente</div><h1>El espacio todavía no está conectado.</h1><p>{setupMessage}</p><Link className="button button-primary" href="/">Volver al inicio</Link></section></main>;
  }

  if (!session) redirect("/login");
  if (!active) redirect("/channels");
  const channel = active.kind === "channel" ? active.channel : null;
  const startWith = quickStartDefaults(channel?.defaults);
  const moveTargets = channelList.map((item) => ({ id: item.id, name: item.name }));
  const [analysisConfigured, clipsConfigured, workerAlive] = await Promise.all([transcriptionConfigured(), clipDetectionConfigured(), isWorkerAlive().catch(() => true)]);
  const tools = [
    { icon: "✂", label: "Clips con IA", ready: analysisConfigured && clipsConfigured },
    { icon: "≡", label: "Transcripción", ready: analysisConfigured },
    { icon: "Aa", label: "Subtítulos dinámicos", ready: analysisConfigured },
    { icon: "▯", label: "Reencuadre 9:16", ready: analysisConfigured && clipsConfigured },
    { icon: "⌕", label: "Buscar momentos", ready: analysisConfigured && clipsConfigured },
    { icon: "✦", label: "Resúmenes", ready: false, soon: true },
  ];

  return <AppShell user={session.user} active="home" crumbs={[{ label: "Inicio" }]}>
    <div className="home-hero">
      <h1>¿Qué quieres <span className="gradient-text">crear hoy</span>{channel ? <> para {channel.name}</> : null}?</h1>
      <p>Sube un video largo y la IA encontrará los mejores momentos para convertirlos en clips verticales con subtítulos.</p>
    </div>
    {!workerAlive && <WorkerWarning />}
    <QuickStart key={channel?.id ?? "none"} analysisConfigured={analysisConfigured} defaults={startWith} movieNarrationVoices={installedMovieNarrationVoices()} />
    <div className="tool-chips">{tools.map((tool) => <span key={tool.label} className={`tool-chip${tool.ready ? " ready" : ""}`}><span aria-hidden="true">{tool.icon}</span>{tool.label}<small>{tool.soon ? "Pronto" : tool.ready ? "Activo" : "Falta clave"}</small></span>)}</div>

    <div className="section-row"><h2>{channel ? <>Proyectos de {channel.name}</> : "Proyectos sin canal"} <span className="heading-count">{projectItems.length}</span></h2><ProjectCreate /></div>
    {projectItems.length === 0
      ? <div className="empty-state"><span aria-hidden="true">▶</span><p>{channel ? `Todavía no hay proyectos en ${channel.name}. Sube su primer video arriba para empezar.` : "No hay proyectos sin canal."}</p></div>
      : <ProjectBrowser projects={projectItems} channels={moveTargets} />}
  </AppShell>;
}
