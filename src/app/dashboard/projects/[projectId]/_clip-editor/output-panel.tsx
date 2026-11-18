// Right-hand column of the clip editor: the last render (or a placeholder), a summary of the settings and render status.
import type { ClipView } from "@/app/dashboard/projects/[projectId]/clips-panel";
import type { ManualEditSettings } from "@/lib/clips/manual-edit";
import { EditorStepHeading } from "./parts";
import type { CaptionStyle, Layout } from "./types";
import { CAPTION_STYLE_LABELS } from "@/lib/clips/caption-style";

const LAYOUT_LABELS: Record<Layout, string> = {
  follow: "Seguir hablante",
  exterior: "Cámara exterior",
  kick_streamer: "Streamer de Kick",
  motion: "Seguir movimiento",
  crop: "Recorte fijo",
  blur: "Cuadro completo",
};
const FORMAT_RATIO: Record<ManualEditSettings["format"], string> = { portrait: "9:16", square: "1:1", landscape: "16:9" };
const FORMAT_LABEL: Record<ManualEditSettings["format"], string> = { portrait: "Vertical · 9:16", square: "Cuadrado · 1:1", landscape: "Horizontal · 16:9" };

export function ClipOutputPanel({ clip, hasVideo, manualMode, manualEdit, manualOutput, layout, captionStyle, autoZoom, tightenPauses, coldOpen, markedSubjects, settingsPending, rendering }: {
  clip: ClipView;
  hasVideo: boolean;
  manualMode: boolean;
  manualEdit: ManualEditSettings;
  manualOutput: { width: number; height: number };
  layout: Layout;
  captionStyle: CaptionStyle;
  autoZoom: boolean;
  tightenPauses: boolean;
  coldOpen: boolean;
  markedSubjects: number;
  /** Unsaved edits or settings that the shown render does not include yet. */
  settingsPending: boolean;
  rendering: boolean;
}) {
  const outputAspect = manualMode ? { aspectRatio: manualOutput.width + " / " + manualOutput.height } : undefined;
  return <aside className="clip-editor-preview-column">
    <section id="editor-preview" className="clip-editor-section clip-editor-preview-card">
      <EditorStepHeading number={hasVideo ? "03" : "02"} title={clip.renderState === "completed" ? "Último render" : "Salida del clip"} description={manualMode ? "Salida " + manualEdit.format + " · " + manualOutput.width + "×" + manualOutput.height : clip.renderState === "completed" ? "Resultado guardado · formato 9:16" : "Vista vertical 9:16"} />
      {clip.renderState === "completed"
        ? <video className="clip-editor-output" style={outputAspect} src={`/api/clips/${clip.id}/file?v=${clip.renderVersion}`} controls preload="metadata" playsInline />
        : <div className="clip-editor-output-placeholder"><div style={outputAspect}><b>{manualMode ? FORMAT_RATIO[manualEdit.format] : "9:16"}</b><span>{manualMode ? "EDICIÓN MANUAL" : "VIDEO VERTICAL"}</span></div><p>{manualMode ? "Guarda y renderiza para aplicar tus encuadres, divisiones y formato." : "El resultado aparecerá aquí cuando termines de renderizar."}</p></div>}
      <dl className="clip-editor-summary">
        <div><dt>Cámara</dt><dd>{manualMode ? "Edición manual" : LAYOUT_LABELS[layout]}</dd></div>
        {hasVideo && manualMode && <div><dt>Formato</dt><dd>{FORMAT_LABEL[manualEdit.format]}</dd></div>}
        <div><dt>Subtítulos</dt><dd>{captionStyle === "none" ? "Sin subtítulos" : CAPTION_STYLE_LABELS[captionStyle]}</dd></div>
        {hasVideo && !manualMode && autoZoom && <div><dt>Acercamientos</dt><dd>Automáticos</dd></div>}
        {coldOpen && <div><dt>Inicio</dt><dd>Con adelanto</dd></div>}
        {tightenPauses && <div><dt>Pausas</dt><dd>Recortadas</dd></div>}
        {layout === "motion" && <div><dt>Sujetos marcados</dt><dd>{markedSubjects} de 2</dd></div>}
      </dl>
      {clip.renderState === "completed" && settingsPending && <p className="clip-editor-render-note" role="status">Esta vista corresponde al render anterior. Renderiza de nuevo para aplicar los ajustes actuales.</p>}
      {clip.renderState === "completed" && clip.renderOptions?.tightened && <p className="clip-editor-render-note" role="status">Se quitaron {clip.renderOptions.tightened.removedSeconds.toLocaleString("es", { maximumFractionDigits: 1 })} s de pausas{clip.renderOptions.tightened.fillers ? ` y ${clip.renderOptions.tightened.fillers} muletilla${clip.renderOptions.tightened.fillers === 1 ? "" : "s"}` : ""}.</p>}
      {rendering && <div className="clip-editor-render-progress" role="status"><div><span>Renderizando</span><b>{clip.renderProgress}%</b></div><i><span style={{ width: `${clip.renderProgress}%` }} /></i></div>}
      {clip.renderState === "failed" && <p className="clip-editor-render-error" role="status">{clip.renderErrorMessage ?? "El renderizado falló."}</p>}
      {clip.renderState === "completed" && clip.renderOptions?.fallback === "full_frame_blur" && <p className="clip-editor-render-note" role="status">Se conservó el cuadro completo con fondo desenfocado.</p>}
      {clip.renderState === "completed" && clip.renderOptions?.fallback === "center_crop" && <p className="clip-editor-render-note" role="status">Se usó un recorte vertical central porque no fue posible aplicar el seguimiento automático.</p>}
      {clip.renderState === "completed" && <a className="clip-editor-download" href={`/api/clips/${clip.id}/file?download=1`}>Descargar MP4 <span aria-hidden="true">↓</span></a>}
    </section>
  </aside>;
}
