"use client";

import { useRef, useState } from "react";

const MIN_CLIP_SECONDS = 3;
const MAX_CLIP_SECONDS = 180;
const FRAME_STEP = 1 / 30;

function snapToFrame(value: number) {
  return Math.round(value / FRAME_STEP) * FRAME_STEP;
}

function clock(value: number) {
  const safe = Math.max(0, value);
  const minutes = Math.floor(safe / 60);
  const seconds = Math.floor(safe % 60);
  const frames = Math.floor((safe % 1) * 30);
  return String(minutes) + ":" + String(seconds).padStart(2, "0") + "." + String(frames).padStart(2, "0");
}

export function ClipTimeline({
  src,
  start,
  end,
  onChange,
}: {
  src: string;
  start: number;
  end: number;
  onChange: (start: number, end: number) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState(end);
  const [playhead, setPlayhead] = useState(start);
  const [playingSelection, setPlayingSelection] = useState(false);
  const [zoom, setZoom] = useState(1);
  const usableDuration = Math.max(duration, end, MIN_CLIP_SECONDS);
  const startMin = Math.max(0, end - MAX_CLIP_SECONDS);
  const startMax = Math.max(startMin, end - MIN_CLIP_SECONDS);
  const endMin = Math.min(usableDuration, start + MIN_CLIP_SECONDS);
  const endMax = Math.max(endMin, Math.min(usableDuration, start + MAX_CLIP_SECONDS));
  const visibleDuration = Math.min(usableDuration, Math.max(usableDuration / zoom, (end - start) * 1.15));
  const center = (start + end) / 2;
  const viewStart = Math.max(0, Math.min(usableDuration - visibleDuration, center - visibleDuration / 2));
  const viewEnd = viewStart + visibleDuration;
  const rangeStartMin = Math.max(startMin, viewStart);
  const rangeStartMax = Math.max(rangeStartMin, Math.min(startMax, viewEnd));
  const rangeEndMin = Math.min(viewEnd, Math.max(endMin, viewStart));
  const rangeEndMax = Math.max(rangeEndMin, Math.min(endMax, viewEnd));
  const left = String(((start - viewStart) / visibleDuration) * 100) + "%";
  const width = String((Math.max(0, end - start) / visibleDuration) * 100) + "%";
  const cursor = String(((Math.min(viewEnd, Math.max(viewStart, playhead)) - viewStart) / visibleDuration) * 100) + "%";

  function setStart(value: number) {
    onChange(Math.min(startMax, Math.max(startMin, snapToFrame(value))), end);
  }

  function setEnd(value: number) {
    onChange(start, Math.min(endMax, Math.max(endMin, snapToFrame(value))));
  }

  function seek(value: number) {
    const next = Math.min(usableDuration, Math.max(0, value));
    setPlayhead(next);
    if (video.current) video.current.currentTime = next;
  }

  function markStart() {
    setStart(Math.min(playhead, end - MIN_CLIP_SECONDS));
  }

  function markEnd() {
    setEnd(Math.max(playhead, start + MIN_CLIP_SECONDS));
  }

  function toggleSelectionPlayback() {
    if (!video.current) return;
    if (playingSelection) {
      video.current.pause();
      setPlayingSelection(false);
      return;
    }
    video.current.currentTime = start;
    setPlayhead(start);
    setPlayingSelection(true);
    void video.current.play().catch(() => setPlayingSelection(false));
  }

  function updatePlayhead() {
    if (!video.current) return;
    const current = video.current.currentTime;
    setPlayhead(current);
    if (playingSelection && current >= end) {
      video.current.pause();
      video.current.currentTime = end;
      setPlayhead(end);
      setPlayingSelection(false);
    }
  }

  return <div className="clip-timeline">
    <video
      ref={video}
      className="clip-timeline-video"
      src={src}
      controls
      preload="metadata"
      playsInline
      onLoadedMetadata={(event) => {
        const detectedDuration = event.currentTarget.duration;
        if (Number.isFinite(detectedDuration) && detectedDuration > 0) {
          setDuration(Math.max(end, detectedDuration));
          const initialTime = Math.min(start, Math.max(0, detectedDuration - 0.1));
          event.currentTarget.currentTime = initialTime;
          setPlayhead(initialTime);
        }
      }}
      onTimeUpdate={updatePlayhead}
      onEnded={() => setPlayingSelection(false)}
    />
    <div className="clip-timeline-heading">
      <strong>Recorte del video</strong>
      <span>{clock(start)} – {clock(end)}</span>
    </div>
    <div className="clip-timeline-track" aria-label="Línea de tiempo del clip" onPointerDown={(event) => {
      if ((event.target as HTMLElement).closest("input")) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      seek(viewStart + ((event.clientX - bounds.left) / bounds.width) * visibleDuration);
    }}>
      <div className="clip-timeline-selection" style={{ left, width }} />
      <div className="clip-timeline-playhead" style={{ left: cursor }} />
      <input
        className="clip-timeline-range clip-timeline-start"
        type="range"
        min={rangeStartMin}
        max={rangeStartMax}
        step={FRAME_STEP}
        value={Math.min(rangeStartMax, Math.max(rangeStartMin, start))}
        onChange={(event) => setStart(Number(event.target.value))}
        aria-label="Inicio del clip"
        title="Arrastra para ajustar el inicio"
      />
      <input
        className="clip-timeline-range clip-timeline-end"
        type="range"
        min={rangeEndMin}
        max={rangeEndMax}
        step={FRAME_STEP}
        value={Math.min(rangeEndMax, Math.max(rangeEndMin, end))}
        onChange={(event) => setEnd(Number(event.target.value))}
        aria-label="Final del clip"
        title="Arrastra para ajustar el final"
      />
    </div>
    <div className="clip-timeline-labels"><span>{clock(viewStart)}</span><span>{clock(viewEnd)}</span></div>
    <div className="clip-timeline-tools">
      <button type="button" className="clip-link" onClick={toggleSelectionPlayback}>{playingSelection ? "Pausar selección" : "Reproducir selección"}</button>
      <button type="button" className="clip-link" onClick={markStart}>Marcar inicio aquí</button>
      <button type="button" className="clip-link" onClick={markEnd}>Marcar final aquí</button>
      <button type="button" className="clip-link" disabled={zoom <= 1} onClick={() => setZoom(Math.max(1, zoom / 2))}>Alejar</button>
      <button type="button" className="clip-link" disabled={zoom >= 32} onClick={() => setZoom(Math.min(32, zoom * 2))}>Acercar</button>
    </div>
    <small>Arrastra los controles verdes para recortar. Usa el reproductor o el cursor para elegir el momento exacto. El clip debe durar entre 3 y 180 segundos.</small>
  </div>;
}
