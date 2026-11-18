"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { ClipView } from "@/app/dashboard/projects/[projectId]/clips-panel";
import { initialRenderLayout } from "@/lib/clips/render-layout";
import { ClipResults } from "@/app/dashboard/projects/[projectId]/clip-results";
import { savedExtras } from "@/app/dashboard/projects/[projectId]/_clip-editor/extras";
import { PublishButton } from "@/app/dashboard/projects/[projectId]/publish-panel";
import { AUTO_FRAMING_LABELS } from "@/lib/clips/auto-framing-choices";
import { CaptionStyleSettings } from "@/app/caption-style-settings";
import { RenderPresetSettings } from "@/app/render-preset-settings";
import { CAPTION_STYLE_LABELS } from "@/lib/clips/caption-style";
import type { CaptionCustomization } from "@/lib/clips/caption-style";
import type { RenderPresetChoice } from "@/lib/video/render-presets";
import { HookMediaPicker } from "@/app/dashboard/hook-media-picker";
import { KingLeagueLogoPicker } from "@/app/dashboard/king-league-logo-picker";
import { uploadHookPanel, uploadKingLeagueLogo, type HookPanelSelection } from "@/app/dashboard/upload-client";
import { CLIP_REVIEW_LABELS, type ClipReviewStatus } from "@/lib/clips/review";
import { ClipVersionHistory } from "@/app/dashboard/projects/[projectId]/clip-version-history";
import type { KickStreamerProfile } from "@/lib/clips/select";
import type { ClipTechnicalQuality, TechnicalQualityCheck } from "@/lib/db/schema";
import { Icon, type IconName } from "@/app/icons";

type ClipLayout = "crop" | "blur" | "follow" | "exterior" | "motion" | "kick_streamer";
type CaptionStyle = keyof typeof CAPTION_STYLE_LABELS | "none";
type MotionTarget = "auto" | "ball" | "action";
type CardTab = "details" | "render" | "cover" | "results";
type CardMenu = "more" | "download";
const RING = 2 * Math.PI * 17;
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
const TECHNICAL_CHECK_LABELS: Record<keyof ClipTechnicalQuality["checks"], string> = {
  integrity: "Archivo",
  dimensions: "Resolución",
  duration: "Duración",
  audio: "Audio presente",
  captions: "Subtítulos",
  picture: "Imagen",
  framing: "Encuadre",
  continuity: "Continuidad",
};
const TECHNICAL_STATUS_LABELS: Record<TechnicalQualityCheck, string> = {
  passed: "Correcto",
  review: "Revisar",
  not_available: "No disponible",
  not_applicable: "No aplica",
  not_requested: "No solicitado",
  source_preserved: "Original conservado",
};

async function requestThumbnail(clipId: string, arrow?: false) {
  const response = await fetch(`/api/clips/${clipId}/thumbnail`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify(arrow === false ? { arrow } : {}),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message ?? "No se pudo crear la miniatura.");
}

export function ClipSummaryCard({ projectId, clip, hasVideo, hasHookImage: initialHasHookImage = false, hasKingLeagueLogo: initialHasKingLeagueLogo = false }: { projectId: string; clip: ClipView; hasVideo: boolean; hasHookImage?: boolean; hasKingLeagueLogo?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [renderBusy, setRenderBusy] = useState(false);
  const [renderMessage, setRenderMessage] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteMessage, setDeleteMessage] = useState("");
  const [reviewStatus, setReviewStatus] = useState<ClipReviewStatus>(clip.reviewStatus ?? "pending");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewMessage, setReviewMessage] = useState("");
  const [appendCover, setAppendCover] = useState(false);
  const [layout, setLayout] = useState<ClipLayout>(initialRenderLayout(clip.renderOptions));
  const [kickStreamerProfile, setKickStreamerProfile] = useState<KickStreamerProfile>(clip.renderOptions?.kickStreamerProfile ?? "normal");
  const [musicMode, setMusicMode] = useState(clip.renderOptions?.contentMode === "music");
  const [hookMode, setHookMode] = useState(clip.renderOptions?.contentMode === "hook");
  const [humorMode, setHumorMode] = useState(clip.renderOptions?.contentMode === "humor");
  const [kingLeagueMode, setKingLeagueMode] = useState(clip.renderOptions?.contentMode === "king_league_italy");
  const [movieStoryMode, setMovieStoryMode] = useState(clip.renderOptions?.contentMode === "movie_story");
  const [movieHighlightsMode, setMovieHighlightsMode] = useState(clip.renderOptions?.contentMode === "movie_highlights");
  const [hookMedia, setHookMedia] = useState<HookPanelSelection | null>(null);
  const [hasHookImage, setHasHookImage] = useState(initialHasHookImage);
  const [kingLeagueLogo, setKingLeagueLogo] = useState<File | null>(null);
  const [hasKingLeagueLogo, setHasKingLeagueLogo] = useState(initialHasKingLeagueLogo);
  // «Escena movida»: "follow" with the steadier framing (a choice of this list that is saved as an option).
  const [busyScene, setBusyScene] = useState(clip.renderOptions?.busyScene === true);
  const [captionStyle, setCaptionStyle] = useState<CaptionStyle>(clip.renderOptions ? (clip.renderOptions.captions ? clip.renderOptions.captionStyle : clip.renderOptions.contentMode === "king_league_italy" ? "clean" : "none") : "bold");
  const [captionCustomization, setCaptionCustomization] = useState<CaptionCustomization>(clip.renderOptions?.captionCustomization ?? {});
  const [renderPreset, setRenderPreset] = useState<RenderPresetChoice>(clip.renderOptions?.renderPreset ?? "automatic");
  const [motionTarget, setMotionTarget] = useState<MotionTarget>(clip.renderOptions?.motionTarget ?? "auto");
  const followTargets = clip.renderOptions?.followTargets ?? (clip.renderOptions?.followTarget ? [clip.renderOptions.followTarget] : undefined);
  const motionFollowTargets = clip.renderOptions?.motionFollowTargets ?? (clip.renderOptions?.motionFollowTarget ? [clip.renderOptions.motionFollowTarget] : undefined);
  const rendering = clip.renderState === "queued" || clip.renderState === "running";
  const makingCover = clip.thumbnailState === "queued" || clip.thumbnailState === "running";
  const thumbnailUrl = `/api/clips/${clip.id}/thumbnail?v=${clip.thumbnailVariant}`;
  const canAppendCover = clip.thumbnailState === "completed" && Boolean(clip.thumbnailObjectKey);
  const clipDownloadUrl = `/api/clips/${clip.id}/file?download=1${appendCover && canAppendCover ? "&appendCover=1" : ""}`;
  // Compact card: the extra information lives in tabs (one open at a time) and the menus close on an outside click or Escape.
  const [tab, setTab] = useState<CardTab | null>(null);
  const [menu, setMenu] = useState<CardMenu | null>(null);
  const [started, setStarted] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const downloadRef = useRef<HTMLDivElement>(null);
  const ringId = `clip-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  useEffect(() => {
    if (!menu) return;
    const wrapper = menu === "more" ? moreRef.current : downloadRef.current;
    const onPointerDown = (event: PointerEvent) => { if (!wrapper?.contains(event.target as Node)) setMenu(null); };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setMenu(null); };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menu]);

  async function updateReviewStatus(status: ClipReviewStatus) {
    const previous = reviewStatus;
    setReviewStatus(status);
    setReviewBusy(true);
    setReviewMessage("");
    try {
      const response = await fetch(`/api/clips/${clip.id}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message ?? "No se pudo guardar la revisión.");
      router.refresh();
    } catch (error) {
      setReviewStatus(previous);
      setReviewMessage(error instanceof Error ? error.message : "No se pudo guardar la revisión.");
    } finally {
      setReviewBusy(false);
    }
  }

  async function deleteClip() {
    if (!window.confirm(`¿Eliminar el clip "${clip.title}"? Esta acción no se puede deshacer.`)) return;
    setDeleteBusy(true);
    setDeleteMessage("");
    try {
      const response = await fetch(`/api/clips/${clip.id}`, {
        method: "DELETE",
        headers: { "Idempotency-Key": crypto.randomUUID() },
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message ?? "No se pudo eliminar el clip.");
      router.refresh();
    } catch (error) {
      setDeleteMessage(error instanceof Error ? error.message : "No se pudo eliminar el clip.");
    } finally {
      setDeleteBusy(false);
    }
  }

  async function createThumbnail(arrow?: false) {
    setBusy(true);
    setMessage("");
    try {
      await requestThumbnail(clip.id, arrow);
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo crear la miniatura.");
    } finally {
      setBusy(false);
    }
  }

  async function renderClip() {
    if (hookMode && !hasHookImage && !hookMedia) {
      setRenderMessage("Adjunta una imagen o un video para el panel inferior del modo Hook.");
      setTab("render");
      return;
    }
    if (kingLeagueMode && (!hasVideo || !clip.assetId)) {
      setRenderMessage("King League Italy requiere un video.");
      return;
    }
    if (kingLeagueMode && !hasKingLeagueLogo && !kingLeagueLogo) {
      setRenderMessage("Adjunta el logo de campaña antes de renderizar en modo King League Italy.");
      setTab("render");
      return;
    }
    setRenderBusy(true);
    setRenderMessage("");
    try {
      if (hookMode && hookMedia) {
        if (!clip.assetId) throw new Error("No se encontró el video asociado a este clip.");
        await uploadHookPanel(projectId, clip.assetId, hookMedia);
        setHasHookImage(true);
        setHookMedia(null);
      }
      if (kingLeagueMode && kingLeagueLogo) {
        await uploadKingLeagueLogo(clip.assetId!, kingLeagueLogo);
        setHasKingLeagueLogo(true);
        setKingLeagueLogo(null);
      }
      const response = await fetch(`/api/clips/${clip.id}/render`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          layout,
          ...(layout === "kick_streamer" ? { kickStreamerProfile } : {}),
          contentMode: hookMode ? "hook" : musicMode ? "music" : humorMode ? "humor" : kingLeagueMode ? "king_league_italy" : movieStoryMode ? "movie_story" : movieHighlightsMode ? "movie_highlights" : null,
          captions: kingLeagueMode || captionStyle !== "none",
          captionStyle: captionStyle === "none" ? (kingLeagueMode ? "clean" : "bold") : captionStyle,
          captionCustomization,
          renderPreset: renderPreset === "automatic" ? null : renderPreset,
          ...(clip.renderOptions?.captionOverrides ? { captionOverrides: clip.renderOptions.captionOverrides } : {}),
          ...((layout === "follow" && !musicMode || layout === "exterior" || layout === "kick_streamer") && followTargets?.length ? { followTargets: followTargets.slice(0, 2) } : {}),
          ...(layout === "motion" ? { motionTarget, ...(motionFollowTargets?.length ? { motionFollowTargets } : {}) } : {}),
          ...(layout !== initialRenderLayout(clip.renderOptions) || musicMode !== (clip.renderOptions?.contentMode === "music") || hookMode !== (clip.renderOptions?.contentMode === "hook") || humorMode !== (clip.renderOptions?.contentMode === "humor") || kingLeagueMode !== (clip.renderOptions?.contentMode === "king_league_italy") || movieStoryMode !== (clip.renderOptions?.contentMode === "movie_story") || movieHighlightsMode !== (clip.renderOptions?.contentMode === "movie_highlights") ? { manualEdit: null } : {}),
          // "Automático" stays on while the mode it picked is kept; choosing another mode by hand turns it off.
          ...(clip.renderOptions?.autoLayout && !kingLeagueMode && layout === initialRenderLayout(clip.renderOptions) && musicMode === (clip.renderOptions?.contentMode === "music") && hookMode === (clip.renderOptions?.contentMode === "hook") && humorMode === (clip.renderOptions?.contentMode === "humor") && busyScene === (clip.renderOptions.busyScene === true) ? { autoLayout: true } : {}),
          // Choices made in the editor stay as they were.
          ...savedExtras(clip.renderOptions),
          busyScene: movieStoryMode || layout === "follow" && !musicMode && busyScene,
          ...(layout === "follow" && musicMode ? { contentMode: "music" as const, autoZoom: false, coldOpen: false, smoothCamera: true, splitMode: "never" as const, busyScene: false } : {}),
          ...(layout === "follow" && hookMode ? { contentMode: "hook" as const, autoZoom: false, smoothCamera: true, splitMode: "never" as const } : {}),
          ...(layout === "follow" && kingLeagueMode ? { contentMode: "king_league_italy" as const, autoZoom: false, smoothCamera: true, splitMode: "auto" as const } : {}),
          ...(layout === "follow" && movieHighlightsMode ? { contentMode: "movie_highlights" as const, autoZoom: false, coldOpen: false, smoothCamera: true, splitMode: "never" as const } : {}),
          ...(kingLeagueMode ? { autoLayout: false } : {}),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message ?? "No se pudo iniciar el renderizado.");
      router.refresh();
    } catch (error) {
      setRenderMessage(error instanceof Error ? error.message : "No se pudo iniciar el renderizado.");
    } finally {
      setRenderBusy(false);
    }
  }

  // «Probar otro encuadre»: the next framing "Automático" considered for this clip.
  const nextFraming = clip.renderState === "completed" && clip.renderOptions?.autoLayout && !clip.renderOptions.manualEdit ? clip.renderOptions.autoAlternatives?.[0] : undefined;

  async function tryOtherFraming() {
    if (!nextFraming) return;
    setRenderBusy(true);
    setRenderMessage("");
    try {
      // Only the improvements the owner turned on travel along; the rest come from the new framing's own defaults.
      const kept = Object.fromEntries(Object.entries(savedExtras(clip.renderOptions)).filter(([key, value]) => value !== false && key !== "busyScene"));
      const response = await fetch(`/api/clips/${clip.id}/render`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          layout: nextFraming.layout,
          captions: captionStyle !== "none",
          captionStyle: captionStyle === "none" ? "bold" : captionStyle,
          captionCustomization,
          renderPreset: renderPreset === "automatic" ? null : renderPreset,
          ...(clip.renderOptions?.captionOverrides ? { captionOverrides: clip.renderOptions.captionOverrides } : {}),
          manualEdit: null,
          autoLayout: true,
          autoTry: nextFraming.layout,
          ...(clip.renderOptions?.autoTried?.length ? { autoTried: clip.renderOptions.autoTried.slice(0, 4) } : {}),
          ...kept,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message ?? "No se pudo probar otro encuadre.");
      router.refresh();
    } catch (error) {
      setRenderMessage(error instanceof Error ? error.message : "No se pudo probar otro encuadre.");
    } finally {
      setRenderBusy(false);
    }
  }

  const completed = clip.renderState === "completed";
  const failed = clip.renderState === "failed";
  const quality = completed ? clip.renderOptions?.technicalQuality : undefined;
  const hasNotices = completed && Boolean(clip.renderOptions?.qualityWarnings?.length || clip.renderOptions?.fallback);
  const status = rendering
    ? { tone: "running", label: clip.renderState === "queued" ? "En cola" : `Renderizando ${clip.renderProgress} %` }
    : completed ? (hasNotices ? { tone: "warning", label: "Con avisos" } : { tone: "ready", label: "Listo" })
    : failed ? { tone: "failed", label: "Falló" }
    : clip.renderState === "paused" ? { tone: "warning", label: "En pausa" }
    : { tone: "idle", label: "Sin render" };
  const showTeaserLink = hasVideo && !humorMode && !movieStoryMode;
  const tabs: Array<{ id: CardTab; label: string; icon: IconName; done?: boolean }> = [
    { id: "details", label: "Detalles", icon: "info" },
    { id: "render", label: "Render", icon: "settings" },
    ...(hasVideo ? [{ id: "cover" as const, label: "Portada", icon: "image" as const, done: Boolean(clip.thumbnailObjectKey) }] : []),
    ...(completed ? [{ id: "results" as const, label: "Resultado", icon: "trendUp" as const, done: Boolean(clip.performance) }] : []),
  ];
  const toggleMenu = (name: CardMenu) => setMenu((current) => current === name ? null : name);
  const openTab = (name: CardTab) => { setMenu(null); setTab(name); };
  const startVideo = () => { setStarted(true); void videoRef.current?.play().catch(() => undefined); };

  return <article className={`clip-card${tab ? " has-open-tab" : ""}`} id={`clip-${clip.id}`}>
    <div className={`clip-media${started ? " is-started" : ""}`} onClick={completed && !started ? startVideo : undefined}>
      {completed
        ? <video ref={videoRef} key={`${clip.id}:${clip.renderVersion}`} src={`/api/clips/${clip.id}/file?v=${clip.renderVersion}`} controls={started} preload="metadata" playsInline onPlay={() => setStarted(true)} />
        : <div className="clip-placeholder"><b>{clip.hook || clip.title}</b></div>}
      <div className="clip-media-top">
        <span className="clip-score-ring" role="img" aria-label={`Contenido ${clip.score}/100`} title="Potencial del contenido estimado; no es una probabilidad de viralización">
          <svg viewBox="0 0 40 40" aria-hidden="true">
            <defs><linearGradient id={`${ringId}-g`} x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="#6de3a0" /><stop offset="1" stopColor="#c1f078" /></linearGradient></defs>
            <circle cx="20" cy="20" r="17" className="clip-score-track" />
            <circle cx="20" cy="20" r="17" stroke={`url(#${ringId}-g)`} strokeDasharray={RING} strokeDashoffset={RING * (1 - Math.max(0, Math.min(100, clip.score)) / 100)} />
          </svg>
          <b>{clip.score}</b><small>Potencial</small>
        </span>
        <span className={`clip-status is-${status.tone}`} title={hasNotices ? "El render terminó con avisos técnicos: míralos en Detalles." : undefined}><i aria-hidden="true" />{status.label}</span>
      </div>
      {completed && !started && <button type="button" className="clip-play" aria-label="Reproducir clip" onClick={(event) => { event.stopPropagation(); startVideo(); }}><Icon name="play" size={28} /></button>}
      <div className="clip-media-info">
        <div className="clip-media-chips"><span>#{clip.rank}</span><span>{clock(clip.startSeconds)} – {clock(clip.endSeconds)}</span><span>{Math.round(clip.endSeconds - clip.startSeconds)} s</span></div>
        <h4>{clip.title}</h4>
      </div>
      {rendering && <div className="clip-progress" role="progressbar" aria-label="Progreso del render" aria-valuemin={0} aria-valuemax={100} aria-valuenow={clip.renderProgress}><i style={{ width: `${Math.max(3, clip.renderProgress)}%` }} /></div>}
    </div>

    <div className="clip-main">
      <p className="clip-main-title" aria-hidden="true">{clip.title}</p>
      <p className="clip-main-meta" aria-hidden="true">#{clip.rank} · {clock(clip.startSeconds)} – {clock(clip.endSeconds)} · {Math.round(clip.endSeconds - clip.startSeconds)} s</p>
      <div className="clip-head">
        <label className="clip-review-pill" data-status={reviewStatus} title="Estado editorial">
          <span className="sr-only">Revisión</span>
          <i aria-hidden="true" />
          <select value={reviewStatus} onChange={(event) => void updateReviewStatus(event.target.value as ClipReviewStatus)} disabled={reviewBusy}>
            {(Object.keys(CLIP_REVIEW_LABELS) as ClipReviewStatus[]).map((status) => <option key={status} value={status}>{CLIP_REVIEW_LABELS[status]}</option>)}
          </select>
          <Icon name="chevronDown" size={14} />
        </label>
        {reviewBusy && <small className="clip-saving">Guardando…</small>}
        {quality && <button type="button" className={`clip-quality-chip${quality.score < 80 || quality.deductions.length ? " is-warning" : ""}`} onClick={() => openTab("details")} title={`Calidad técnica ${quality.score}/100 · controles ${quality.coverage.completed}/${quality.coverage.total}. Ver detalles.`}>
          <Icon name="shield" size={14} />{quality.score}
        </button>}
        <div className="clip-menu-wrap" ref={moreRef}>
          <button type="button" className="clip-icon-button" aria-label="Más acciones" aria-haspopup="menu" aria-expanded={menu === "more"} onClick={() => toggleMenu("more")}><Icon name="more" size={18} /></button>
          <div className="clip-menu" role="menu" hidden={menu !== "more"}>
            {showTeaserLink && <a role="menuitem" href={`/dashboard/projects/${projectId}/clips/${clip.id}/edit#editor-hook`} target="_blank" rel="noopener noreferrer" title="Abre el editor en el bloque del adelanto" onClick={() => setMenu(null)}><Icon name="bolt" size={16} />{clip.teaser ? "Editar adelanto" : "Crear adelanto"}</a>}
            <button type="button" role="menuitem" onClick={() => openTab("render")}><Icon name="history" size={16} />Historial de versiones</button>
            <hr />
            <button type="button" role="menuitem" className="is-danger" disabled={rendering || makingCover || renderBusy || deleteBusy} onClick={() => { setMenu(null); void deleteClip(); }}><Icon name="trash" size={16} />{deleteBusy ? "Eliminando…" : "Eliminar clip"}</button>
          </div>
        </div>
      </div>
      {reviewMessage && <p className="clips-message clips-error" role="status">{reviewMessage}</p>}
      {failed && <p className="clips-message clips-error clip-alert"><Icon name="alert" size={16} />{clip.renderErrorMessage ?? "El renderizado falló."}</p>}
      {renderMessage && <p className="clips-message clips-error" role="status">{renderMessage}</p>}
      {deleteMessage && <p className="clips-message clips-error" role="alert">{deleteMessage}</p>}
      <div className="clip-primary-actions">
        {completed
          ? <div className="clip-download" ref={downloadRef}>
              <a className="clip-cta" href={clipDownloadUrl}><Icon name="download" size={18} />{appendCover && canAppendCover ? "Descargar con portada" : "Descargar"}</a>
              <button type="button" className="clip-cta clip-cta-caret" aria-label="Opciones de descarga" aria-haspopup="menu" aria-expanded={menu === "download"} onClick={() => toggleMenu("download")}><Icon name="chevronDown" size={18} /></button>
              <div className="clip-menu" role="menu" hidden={menu !== "download"}>
                <a role="menuitem" href={`/api/clips/${clip.id}/file?download=1`} onClick={() => setMenu(null)}><Icon name="download" size={16} /><span>MP4<small>El clip tal cual</small></span></a>
                {canAppendCover && <a role="menuitem" href={`/api/clips/${clip.id}/file?download=1&appendCover=1`} onClick={() => setMenu(null)}><Icon name="image" size={16} /><span>MP4 con portada al final<small>Añade la miniatura 0,3 s al final</small></span></a>}
                {clip.thumbnailObjectKey && !makingCover && <a role="menuitem" href={`/api/clips/${clip.id}/thumbnail?download=1&v=${clip.thumbnailVariant}`} onClick={() => setMenu(null)}><Icon name="image" size={16} /><span>Solo la portada<small>La miniatura en imagen</small></span></a>}
              </div>
            </div>
          : rendering
            ? <button type="button" className="clip-cta" disabled><Icon name="spinner" size={18} className="clip-spin" />{status.label}…</button>
            : <button type="button" className={`clip-cta${failed ? " is-danger" : ""}`} disabled={renderBusy} onClick={() => void renderClip()}><Icon name={failed ? "refresh" : "play"} size={18} />{renderBusy ? "Enviando…" : failed ? "Reintentar render" : "Renderizar"}</button>}
        {completed && <PublishButton clipId={clip.id} className="clip-secondary-button is-publish"><Icon name="send" size={16} />Publicar</PublishButton>}
        {hasVideo && <a className={`clip-secondary-button${completed ? "" : " is-wide"}`} href={`/dashboard/projects/${projectId}/clips/${clip.id}/edit`} target="_blank" rel="noopener noreferrer"><Icon name="edit" size={16} />{completed ? "Editar" : "Editar clip"}</a>}
      </div>
    </div>

    <div className="clip-tabs" role="tablist" aria-label="Más información del clip" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
      {tabs.map((item) => <button key={item.id} type="button" role="tab" id={`${ringId}-tab-${item.id}`} aria-controls={`${ringId}-panel-${item.id}`} aria-selected={tab === item.id} className={`clip-tab${tab === item.id ? " is-active" : ""}`} onClick={() => setTab(tab === item.id ? null : item.id)}>
        <Icon name={item.icon} size={18} />{item.label}
        {item.done && <span className="clip-tab-badge" aria-label="Hecho"><Icon name="check" size={10} strokeWidth={3.5} /></span>}
      </button>)}
    </div>

    <div className="clip-panel" role="tabpanel" id={`${ringId}-panel-details`} aria-labelledby={`${ringId}-tab-details`} hidden={tab !== "details"}>
      {layout === "follow" && musicMode && <p className="clip-reason">Modo Música · seguimiento suave del intérprete, sin pantalla dividida.</p>}
      {layout === "follow" && hookMode && <p className="clip-reason">Modo Hook · seguimiento del hablante arriba e imagen fija abajo durante todo el clip.</p>}
      {layout === "follow" && humorMode && <p className="clip-reason">Modo Humor · {clip.renderOptions?.memeText ? `texto del meme: «${clip.renderOptions.memeText.setup}${clip.renderOptions.memeText.punch ? ` / ${clip.renderOptions.memeText.punch}` : ""}». Cámbialo en Editar.` : "escribe el texto del meme en Editar."}</p>}
      {kingLeagueMode && <p className="clip-reason">King League Italy: el encuadre cambia entre jugada, reacción y hablantes según la escena; máximo 60 segundos.</p>}
      <div className="clip-panel-section">
        <span className="clip-panel-label">Por qué este momento</span>
        {movieStoryMode && <><p className="clip-reason">Película: resumen narrado. {clip.reason}</p>{clip.renderOptions?.storyNarrationText && <details className="movie-story-script"><summary>Ver narración completa</summary><p>{clip.renderOptions.storyNarrationText}</p></details>}</>}
        {movieHighlightsMode && <p className="clip-reason">Película: mejor escena; conserva el audio original y no añade narración. {clip.reason}</p>}
        {!movieStoryMode && !movieHighlightsMode && <p className="clip-reason">{clip.reason}</p>}
      </div>
      {completed && clip.renderOptions?.autoLayout && clip.renderOptions.autoLayoutReason && <div className="clip-auto-layout" role="status">
        <span><b>Encuadre automático:</b> {clip.renderOptions.autoLayoutReason}</span>
        {nextFraming && <button type="button" className="clip-chip-button is-accent" disabled={rendering || renderBusy} onClick={() => void tryOtherFraming()} title={nextFraming.reason}><Icon name="refresh" size={14} />Probar otro encuadre: {AUTO_FRAMING_LABELS[nextFraming.layout]}</button>}
      </div>}
      {completed && clip.renderOptions?.qualityWarnings?.map((warning) => <p key={warning} className="clips-message" role="status">Revisión técnica: {warning}</p>)}
      {completed && clip.renderOptions?.fallback === "full_frame_blur" && <p className="clips-message" role="status">No se pudo aplicar el recorte con seguimiento; se conservó el cuadro completo con fondo desenfocado.</p>}
      {completed && clip.renderOptions?.fallback === "center_crop" && <p className="clips-message" role="status">No se pudo aplicar el seguimiento automático; se conservó un recorte vertical central.</p>}
      {layout === "motion" && clip.renderOptions?.motionObjective && <p className="clip-reason">Objetivo detectado en el último render: {clip.renderOptions.motionObjective}</p>}
      {quality && <div className="clip-panel-section clip-technical-quality">
        <span className="clip-panel-label">Calidad técnica · <b>{quality.score}/100</b> · Controles completados: {quality.coverage.completed}/{quality.coverage.total}</span>
        <ul className="clip-technical-checks">{(Object.keys(TECHNICAL_CHECK_LABELS) as Array<keyof ClipTechnicalQuality["checks"]>).map((key) => <li key={key} data-state={quality.checks[key]}><i aria-hidden="true" /><span>{TECHNICAL_CHECK_LABELS[key]}</span><b>{TECHNICAL_STATUS_LABELS[quality.checks[key]]}</b></li>)}</ul>
        {quality.deductions.length ? <ul className="clip-technical-deductions">{quality.deductions.map((item, index) => <li key={`${item.area}-${index}`}>{item.reason} (-{item.points} pts)</li>)}</ul> : <p className="clip-technical-clear">No se detectaron problemas en los controles disponibles.</p>}
      </div>}
      <details className="clip-excerpt"><summary>Transcripción del clip</summary><p>{clip.excerpt}</p></details>
      {clip.hashtags.length > 0 && <div className="clip-tags">{clip.hashtags.map((tag) => <span key={tag}>#{tag}</span>)}</div>}
    </div>

    <div className="clip-panel" role="tabpanel" id={`${ringId}-panel-render`} aria-labelledby={`${ringId}-tab-render`} hidden={tab !== "render"}>
      <div className="clip-render-fields">
        <label>Encuadre<select value={movieHighlightsMode && layout === "follow" ? "movie_highlights" : movieStoryMode && layout === "follow" ? "movie_story" : kingLeagueMode && layout === "follow" ? "king_league_italy" : hookMode && layout === "follow" ? "hook" : humorMode && layout === "follow" ? "humor" : musicMode && layout === "follow" ? "music" : layout} onChange={(event) => { const selectedMode = event.target.value as ClipLayout | "music" | "hook" | "humor" | "king_league_italy" | "movie_story" | "movie_highlights"; const turnsStoryOff = selectedMode === "follow" && layout === "follow" && movieStoryMode; const turnsHighlightsOff = selectedMode === "follow" && layout === "follow" && movieHighlightsMode; setMusicMode(selectedMode === "music"); setHookMode(selectedMode === "hook"); setHumorMode(selectedMode === "humor"); setKingLeagueMode(selectedMode === "king_league_italy"); setMovieStoryMode(selectedMode === "movie_story" || (movieStoryMode && !turnsStoryOff && !["music", "hook", "humor", "king_league_italy", "movie_highlights"].includes(selectedMode))); setMovieHighlightsMode(selectedMode === "movie_highlights" || (movieHighlightsMode && !turnsHighlightsOff && !["music", "hook", "humor", "king_league_italy", "movie_story"].includes(selectedMode))); if (selectedMode === "king_league_italy" && captionStyle === "none") setCaptionStyle("clean"); setLayout(selectedMode === "music" || selectedMode === "hook" || selectedMode === "humor" || selectedMode === "king_league_italy" || selectedMode === "movie_story" || selectedMode === "movie_highlights" ? "follow" : selectedMode); setBusyScene(selectedMode === "movie_highlights"); }} disabled={rendering || renderBusy}>
          <option value="follow">Seguir al hablante</option>
          <option value="music">Música</option>
          {hasVideo && <option value="hook">Hook</option>}
          {hasVideo && <option value="humor">Humor</option>}
          {hasVideo && <option value="king_league_italy">King League Italy</option>}
          {(clip.renderOptions?.storyNarrationAudioKey || clip.renderOptions?.contentMode === "movie_highlights") && <option value={clip.renderOptions?.contentMode === "movie_highlights" ? "movie_highlights" : "movie_story"}>Película</option>}
          <option value="exterior">Cámara exterior</option>
          <option value="kick_streamer">Streamer de Kick</option>
          <option value="motion">Seguir movimiento</option>
          <option value="crop">Recorte central 9:16</option>
          <option value="blur">Completo con fondo</option>
        </select></label>
        {layout === "kick_streamer" && <label>Perfil de Streamer de Kick<select value={kickStreamerProfile} onChange={(event) => setKickStreamerProfile(event.target.value as KickStreamerProfile)} disabled={rendering || renderBusy}>
          <option value="normal">Normal</option>
          <option value="gtavi">GTAVI</option>
          <option value="charla">Charla y reacciones</option>
        </select></label>}
        {layout === "follow" && !musicMode && !kingLeagueMode && !movieStoryMode && <label>Seguimiento<select value={busyScene ? "scene" : "normal"} onChange={(event) => setBusyScene(event.target.value === "scene")} disabled={rendering || renderBusy}>
          <option value="normal">Normal</option>
          <option value="scene">Escena movida</option>
        </select></label>}
        {layout === "motion" && <label>Seguimiento<select value={motionTarget} onChange={(event) => setMotionTarget(event.target.value as MotionTarget)} disabled={rendering || renderBusy}>
          <option value="auto">Detectar deporte y jugada</option>
          <option value="ball">Balón de fútbol</option>
          <option value="action">Acción principal</option>
        </select></label>}
      </div>
      {hookMode && <HookMediaPicker value={hookMedia} onChange={setHookMedia} disabled={rendering || renderBusy} compact hasCurrentMedia={hasHookImage} />}
      {kingLeagueMode && <KingLeagueLogoPicker image={kingLeagueLogo} onChange={setKingLeagueLogo} existingLogo={hasKingLeagueLogo} disabled={rendering || renderBusy} compact />}
      <CaptionStyleSettings value={kingLeagueMode && captionStyle === "none" ? "clean" : captionStyle} onChange={setCaptionStyle} customization={captionCustomization} onCustomizationChange={setCaptionCustomization} disabled={rendering || renderBusy} allowNone={!kingLeagueMode} />
      <RenderPresetSettings value={renderPreset} onChange={setRenderPreset} disabled={rendering || renderBusy} />
      <button type="button" className="clip-secondary-button is-wide" disabled={rendering || renderBusy} onClick={() => void renderClip()}><Icon name="refresh" size={16} />{renderBusy ? "Enviando…" : completed ? "Volver a renderizar" : "Renderizar"}</button>
      <ClipVersionHistory clipId={clip.id} />
    </div>

    {hasVideo && <div className="clip-panel" role="tabpanel" id={`${ringId}-panel-cover`} aria-labelledby={`${ringId}-tab-cover`} hidden={tab !== "cover"}>
      <div className="clip-cover">
        {clip.thumbnailObjectKey
          ? <a className="clip-cover-image" href={thumbnailUrl} target="_blank" rel="noreferrer" title="Ver la miniatura en grande">
              {/* eslint-disable-next-line @next/next/no-img-element -- private image served by the app itself. */}
              <img src={thumbnailUrl} alt={`Miniatura: ${clip.thumbnailText ?? clip.title}`} loading="lazy" />
            </a>
          : <span className="clip-cover-image empty" aria-hidden="true">{makingCover ? <Icon name="spinner" size={20} className="clip-spin" /> : <Icon name="image" size={22} />}</span>}
        <div className="clip-cover-body">
          <b>Miniatura</b>
          <small>{makingCover ? "Creando miniatura…" : clip.thumbnailState === "failed" ? clip.thumbnailErrorMessage ?? "No se pudo crear la miniatura." : clip.thumbnailText ? `“${clip.thumbnailText}”` : "Portada estilo clickbait con texto gancho."}</small>
          <div className="clip-cover-actions">
            {clip.thumbnailObjectKey && !makingCover && <a className="clip-chip-button" href={`/api/clips/${clip.id}/thumbnail?download=1&v=${clip.thumbnailVariant}`}><Icon name="download" size={14} />Descargar</a>}
            <button type="button" className={`clip-chip-button${clip.thumbnailObjectKey ? "" : " is-accent"}`} disabled={busy || makingCover} onClick={() => void createThumbnail()}><Icon name={clip.thumbnailObjectKey ? "refresh" : "sparkles"} size={14} />{busy ? "Enviando…" : makingCover ? "Creando…" : clip.thumbnailObjectKey ? "Otra miniatura" : "Crear miniatura"}</button>
            {clip.thumbnailObjectKey && !makingCover && <button type="button" className="clip-chip-button" disabled={busy} title="Hace otra miniatura sin la flecha roja" onClick={() => void createThumbnail(false)}>Otra sin flecha</button>}
          </div>
        </div>
      </div>
      {clip.thumbnailObjectKey && <label className="clip-switch" title="Añade la miniatura seleccionada al final del MP4 durante 0,3 segundos.">
        <input type="checkbox" checked={appendCover} disabled={!canAppendCover || makingCover} onChange={(event) => setAppendCover(event.target.checked)} />
        <i aria-hidden="true" />
        <span>Añadir portada al final (0,3 s) al descargar</span>
      </label>}
      {message && <p className="clips-message clips-error" role="status">{message}</p>}
    </div>}

    {completed && <div className="clip-panel" role="tabpanel" id={`${ringId}-panel-results`} aria-labelledby={`${ringId}-tab-results`} hidden={tab !== "results"}>
      <ClipResults clip={clip} />
    </div>}
  </article>;
}
