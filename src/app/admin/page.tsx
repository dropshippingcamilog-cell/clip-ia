import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { count, desc, eq } from "drizzle-orm";
import { getSession, type AppSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { adminAuditLog, mediaAssets, projects, user, videoJobs } from "@/lib/db/schema";
import { AppShell } from "@/app/dashboard/app-shell";
import { AiSettings, type EffectiveView, type ProviderView } from "@/app/admin/ai-settings";
import { ImportCookiesPanel, type CookiesStatus } from "@/app/admin/import-cookies";
import { RenderPerformanceSettings } from "@/app/admin/render-performance-settings";
import { getImportCookiesStatus } from "@/lib/import-settings";
import { getRenderPerformanceProfile } from "@/lib/video/render-performance-settings";
import type { RenderPerformanceProfile } from "@/lib/video/render-performance-profile";
import { getSelections, listProviderStatus, refreshStaleProviderModels, resolveAi } from "@/lib/ai/settings";
import { getModelChecks, type ModelChecks } from "@/lib/ai/model-checks";
import { SocialSettings } from "@/app/admin/social-settings";

export const dynamic = "force-dynamic";

function setupError() {
  return <main className="setup-shell"><Link href="/" className="brand"><span className="brand-mark"><span /></span><span>clip<span className="brand-accent">ia</span></span></Link><section className="setup-card"><div className="eyebrow">Panel de administración</div><h1>No se pudo cargar el panel.</h1><p>Comprueba la sesión, PostgreSQL y que las migraciones estén aplicadas.</p><Link href="/dashboard" className="button button-primary">Volver al espacio</Link></section></main>;
}

export default async function AdminPage() {
  let session: AppSession | null = null;
  try {
    session = await getSession(await headers());
  } catch {
    return setupError();
  }
  if (!session) redirect("/login");
  if (session.user.role !== "owner") redirect("/dashboard");

  let totals = { users: 0, projects: 0, assets: 0, processing: 0 };
  let recentAudit: Array<{ id: string; action: string; resourceId: string | null; outcome: string; createdAt: Date }> = [];
  let providers: ProviderView[] = [];
  let selections: Awaited<ReturnType<typeof getSelections>> = {};
  const effective: Record<"clips" | "transcription", EffectiveView> = { clips: null, transcription: null };
  let cookiesStatus: CookiesStatus = { configured: false };
  let modelChecks: ModelChecks = {};
  let renderPerformanceProfile: RenderPerformanceProfile = "medium";
  try {
    const db = getDatabase();
    // Lists older than 12 h are refreshed in the background; the worker also does this on a timer.
    void refreshStaleProviderModels().catch(() => undefined);
    const [users, projectRows, assetRows, jobRows, providerRows, savedSelections, clipsAi, transcriptionAi, cookies, checks, savedRenderPerformanceProfile] = await Promise.all([
      db.select({ value: count() }).from(user),
      db.select({ value: count() }).from(projects),
      db.select({ value: count() }).from(mediaAssets),
      db.select({ value: count() }).from(videoJobs).where(eq(videoJobs.state, "running")),
      listProviderStatus(),
      getSelections(),
      resolveAi("clips"),
      resolveAi("transcription"),
      getImportCookiesStatus(),
      getModelChecks(),
      getRenderPerformanceProfile(),
    ]);
    cookiesStatus = cookies;
    modelChecks = checks;
    renderPerformanceProfile = savedRenderPerformanceProfile;
    recentAudit = await db.select({ id: adminAuditLog.id, action: adminAuditLog.action, resourceId: adminAuditLog.resourceId, outcome: adminAuditLog.outcome, createdAt: adminAuditLog.createdAt }).from(adminAuditLog).orderBy(desc(adminAuditLog.createdAt)).limit(8);
    totals = { users: users[0]?.value ?? 0, projects: projectRows[0]?.value ?? 0, assets: assetRows[0]?.value ?? 0, processing: jobRows[0]?.value ?? 0 };
    providers = providerRows.map((row) => ({
      id: row.id,
      label: row.label,
      capabilities: row.capabilities,
      keyUrl: row.keyUrl,
      keyHint: row.keyHint,
      configured: row.configured,
      storedHint: "updatedAt" in row ? row.keyHint : null,
      models: "models" in row ? row.models ?? null : null,
      modelsFetchedAt: "modelsFetchedAt" in row && row.modelsFetchedAt ? row.modelsFetchedAt.toISOString() : null,
      modelsError: "modelsError" in row ? row.modelsError ?? null : null,
    }));
    selections = savedSelections;
    // Only provider, model and origin reach the browser; keys stay on the server.
    if (clipsAi) effective.clips = { provider: clipsAi.provider, model: clipsAi.model, source: clipsAi.source };
    if (transcriptionAi) effective.transcription = { provider: transcriptionAi.provider, model: transcriptionAi.model, source: transcriptionAi.source };
  } catch {
    return setupError();
  }

  const services = [
    ["PostgreSQL", true],
    ["Transcripción", Boolean(effective.transcription)],
    ["Clips con IA", Boolean(effective.clips)],
    ["Importar desde enlaces (yt-dlp)", Boolean(process.env.YTDLP_PATH)],
  ] as const;

  return <AppShell user={session.user} active="admin" crumbs={[{ label: "Inicio", href: "/dashboard" }, { label: "Administración" }]}>
    <div className="workspace-heading"><div><div className="eyebrow">Control de plataforma</div><h1>Administración</h1><p>Claves de IA, modelos y estado de los servicios.</p></div><span className="owner-unlimited">Propietario</span></div>
    <div className="admin-metric-grid">{([["Usuarios", totals.users], ["Proyectos", totals.projects], ["Archivos", totals.assets], ["Trabajos en curso", totals.processing]] as const).map(([label, value]) => <article className="admin-metric" key={label}><span>{label}</span><strong>{value}</strong></article>)}</div>

    <AiSettings providers={providers} selections={selections} effective={effective} checks={modelChecks} />

    <RenderPerformanceSettings initialProfile={renderPerformanceProfile} />

    <div className="section-row"><h2>Importación desde enlaces</h2></div>
    <ImportCookiesPanel status={cookiesStatus} />

    <div className="section-row" id="redes-sociales"><h2>Publicación en redes</h2></div>
    <SocialSettings />

    <div className="admin-columns admin-bottom">
      <section className="admin-panel"><div className="panel-heading"><div><h2>Servicios</h2><p>Configuración detectada en el servidor.</p></div></div>{services.map(([label, ready]) => <div className="config-line" key={label}><span className={ready ? "config-dot ready" : "config-dot"} /><span>{label}</span><b>{ready ? "Configurado" : "Pendiente"}</b></div>)}</section>
      <section className="admin-panel"><div className="panel-heading"><div><h2>Auditoría</h2><p>Últimas acciones administrativas. Nunca incluye claves.</p></div></div>{recentAudit.length ? recentAudit.map((event) => <div className="audit-line" key={event.id}><span>{event.action}{event.resourceId ? ` · ${event.resourceId}` : ""}</span><b>{event.outcome}</b><time>{new Intl.DateTimeFormat("es-CO", { dateStyle: "short", timeStyle: "short" }).format(event.createdAt)}</time></div>) : <div className="empty-audit">Aún no hay acciones registradas.</div>}</section>
    </div>
  </AppShell>;
}
