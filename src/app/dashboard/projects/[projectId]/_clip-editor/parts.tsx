// Small presentational pieces of the clip editor.
import { useEffect, useRef } from "react";
import type { CameraPathPreview } from "./types";

/** A muted, paused video held at one moment; used for split-screen and timeline previews. */
export function PreviewVideo({ src, time, objectPosition = "50% 50%", className }: { src: string; time: number; objectPosition?: string; className?: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = videoRef.current;
    if (video && video.readyState >= 1 && Math.abs(video.currentTime - time) > 0.04) video.currentTime = time;
  }, [time]);
  return <video
    ref={videoRef}
    className={className}
    src={src}
    muted
    playsInline
    preload="metadata"
    aria-hidden="true"
    style={{ objectPosition }}
    onLoadedMetadata={(event) => {
      if (Math.abs(event.currentTarget.currentTime - time) > 0.04) event.currentTarget.currentTime = time;
    }}
  />;
}

/** One rectangle of the source (fractions) filling its panel: the video is enlarged and shifted behind a mask. */
export function WindowPreview({ src, time, window }: { src: string; time: number; window: { left: number; top: number; width: number; height: number } }) {
  const width = Math.max(0.01, window.width);
  const height = Math.max(0.01, window.height);
  return <div className="clip-editor-window-preview" style={{ width: `${100 / width}%`, height: `${100 / height}%`, left: `${(-window.left / width) * 100}%`, top: `${(-window.top / height) * 100}%` }}>
    <PreviewVideo src={src} time={time} />
  </div>;
}

export function EditorStepHeading({ number, title, description }: { number: string; title: string; description: string }) {
  return <div className="clip-editor-section-heading">
    <span className="clip-editor-step-number">{number}</span>
    <div><h2>{title}</h2><p>{description}</p></div>
  </div>;
}

export function CameraPathChart({ path }: { path: CameraPathPreview }) {
  const duration = Math.max(0.01, path.duration);
  const points = path.points.map((point) => {
    const x = 12 + (Math.min(duration, Math.max(0, point.t)) / duration) * 456;
    const y = 10 + (1 - Math.min(1, Math.max(0, point.center))) * 78;
    return x.toFixed(1) + "," + y.toFixed(1);
  }).join(" ");
  const first = points.split(" ")[0]?.split(",");
  const confidence = path.confidence;
  const confidenceLabel = confidence == null ? null : confidence >= 75 ? "Alta" : confidence >= 48 ? "Media" : "Baja";
  return <div className="camera-path-preview">
    <div className="camera-path-heading"><strong>Ruta prevista: {path.target}</strong><span>{path.keyframes} movimientos · {path.cuts} cortes{path.splitShots ? ` · ${path.splitShots} planos divididos` : ""}</span></div>
    {confidence != null && <div className={`tracking-confidence confidence-${confidenceLabel?.toLocaleLowerCase("es")}`} aria-label={`Confianza estimada del seguimiento: ${confidenceLabel}, ${confidence}%`}>
      <div><span>Detección de rostro durante el clip</span><b>{confidenceLabel} · {confidence}%</b></div>
      <i><span style={{ width: `${confidence}%` }} /></i>
      <small>Estimación basada en la continuidad y confianza de las caras detectadas; revisa la ruta en tramos con oclusiones o cambios de cámara.</small>
    </div>}
    <svg viewBox="0 0 480 100" role="img" aria-label="Movimiento horizontal previsto de la cámara">
      <path d="M12 10V88H468" fill="none" stroke="var(--line-strong)" strokeWidth="1" />
      <line x1="12" y1="49" x2="468" y2="49" stroke="var(--line)" strokeWidth="1" strokeDasharray="4 5" />
      <polyline points={points} fill="none" stroke="var(--accent)" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      {first?.length === 2 && <circle cx={first[0]} cy={first[1]} r="4" fill="var(--accent)" />}
    </svg>
    <div className="camera-path-labels"><span>Inicio</span><span>Centro horizontal</span><span>Final</span></div>
  </div>;
}
