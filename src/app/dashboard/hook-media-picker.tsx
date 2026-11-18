"use client";

import { useEffect, useRef, useState } from "react";
import { fileMime, type HookPanelSelection } from "@/app/dashboard/upload-client";

/** Hook-only picker for the lower panel. Videos get an independently selectable in-point. */
export function HookMediaPicker({ value, onChange, disabled = false, compact = false, hasCurrentMedia = false, currentLabel }: {
  value: HookPanelSelection | null;
  onChange: (selection: HookPanelSelection | null) => void;
  disabled?: boolean;
  compact?: boolean;
  hasCurrentMedia?: boolean;
  currentLabel?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [duration, setDuration] = useState(0);
  const isVideo = Boolean(value && fileMime(value.file).startsWith("video/"));
  const previewFile = isVideo ? value?.file : null;
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!previewFile) return;
    const url = URL.createObjectURL(previewFile);
    // This effect synchronizes a browser-managed object URL with the selected file.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [previewFile]);

  function select(file: File | null) {
    if (!file) { onChange(null); setDuration(0); return; }
    const mime = fileMime(file);
    if (!mime.startsWith("video/") && !["image/jpeg", "image/png", "image/webp"].includes(mime)) return;
    onChange({ file, startSeconds: 0 });
    setDuration(0);
  }

  function updateStart(startSeconds: number) {
    if (!value || !Number.isFinite(startSeconds)) return;
    onChange({ ...value, startSeconds: Math.max(0, Math.min(duration > 0 ? Math.max(0, duration - 0.05) : Number.MAX_SAFE_INTEGER, startSeconds)) });
  }

  return <div className={`hook-image-picker${compact ? " compact" : ""}`}>
    <div><b>Medio del panel inferior</b><small>Elige JPG, PNG, WebP o un video MP4, MOV o WebM. El video puede seguir al hablante con un inicio propio.</small></div>
    <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm" hidden disabled={disabled} onChange={(event) => { select(event.target.files?.[0] ?? null); event.target.value = ""; }} />
    <button type="button" className="button button-secondary button-small" disabled={disabled} onClick={() => input.current?.click()}>{value ? "Cambiar medio" : hasCurrentMedia ? "Reemplazar medio" : "Elegir medio"}</button>
    {value && <span className="hook-image-name" title={value.file.name}>{value.file.name}</span>}
    {!value && hasCurrentMedia && <span className="hook-image-name">{currentLabel ?? "Medio Hook guardado"}</span>}
    {isVideo && value && previewUrl && <div className="hook-video-inpoint">
      <video src={previewUrl} controls preload="metadata" playsInline aria-label="Vista previa del video inferior" onLoadedMetadata={(event) => {
        const length = Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0;
        setDuration(length);
        if (length > 0 && value.startSeconds > Math.max(0, length - 0.05)) onChange({ ...value, startSeconds: Math.max(0, length - 0.05) });
      }} />
      <label>Inicio del video inferior (s)
        <input type="number" min={0} max={duration > 0 ? Math.max(0, duration - 0.05) : undefined} step="0.1" value={value.startSeconds.toFixed(1)} disabled={disabled} onChange={(event) => updateStart(Number(event.target.value))} />
      </label>
      {duration > 0 && <input type="range" aria-label="Elegir inicio del video inferior" min={0} max={Math.max(0, duration - 0.05)} step="0.1" value={Math.min(Math.max(0, duration - 0.05), value.startSeconds)} disabled={disabled} onChange={(event) => updateStart(Number(event.target.value))} />}
      <small>El inicio del panel inferior se guarda por separado del video principal.</small>
    </div>}
  </div>;
}
