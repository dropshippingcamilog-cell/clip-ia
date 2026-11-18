"use client";

import type { PointerEvent } from "react";
import { TAB_LABELS, type EditorTab } from "./editor-tabs";
import type { Timeline } from "./timeline-model";

/**
 * The clip at a glance: one row per kind of mark along the clip. Pressing a mark opens the tab that edits it (and moves the
 * video there when a player is open); dragging along the rows moves the video, and the line follows it.
 */
export function OverviewTimeline({ timeline, playhead, onSeek, onOpenTab, hint }: {
  timeline: Timeline;
  /** Second of the clip the video is at, or null when no player is open. */
  playhead: number | null;
  /** Moves the video to a second of the clip; null when no player is open. */
  onSeek: ((seconds: number) => void) | null;
  onOpenTab: (tab: EditorTab) => void;
  hint: string;
}) {
  const seekFrom = (event: PointerEvent<HTMLDivElement>) => {
    if (!onSeek) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    onSeek(Math.min(timeline.duration, Math.max(0, ((event.clientX - box.left) / box.width) * timeline.duration)));
  };
  const lineAt = playhead === null ? null : Math.min(100, Math.max(0, (playhead / timeline.duration) * 100));

  return <section className="clip-overview" aria-label="Línea de tiempo del clip">
    <div className="clip-overview-heading"><b>Línea de tiempo</b><small>{hint}</small></div>
    <div className="clip-overview-body">
      <div className="clip-overview-labels" aria-hidden="true">
        <span className="clip-overview-ruler-label" />
        {timeline.tracks.map((track) => <span key={track.id}>{track.label}</span>)}
      </div>
      <div
        className={`clip-overview-tracks${onSeek ? " is-seekable" : ""}`}
        onPointerDown={(event) => { if (!onSeek) return; event.currentTarget.setPointerCapture(event.pointerId); seekFrom(event); }}
        onPointerMove={(event) => { if (event.buttons === 1 && event.currentTarget.hasPointerCapture(event.pointerId)) seekFrom(event); }}
      >
        <div className="clip-overview-ruler" aria-hidden="true">{timeline.ticks.map((tick) => <span key={tick.left} style={{ left: `${tick.left}%` }}>{tick.label}</span>)}</div>
        {timeline.tracks.map((track) => <div className="clip-overview-row" key={track.id}>
          {track.blocks.map((block) => <button
            key={block.key}
            type="button"
            className={`clip-overview-block is-${block.tone}${block.point ? " is-point" : ""}`}
            style={{ left: `${block.left}%`, ...(block.point ? {} : { width: `${block.width}%` }) }}
            title={`${block.label} · ${TAB_LABELS[block.tab]}`}
            aria-label={`${track.label}: ${block.label}. Abrir ${TAB_LABELS[block.tab]}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => { onOpenTab(block.tab); onSeek?.(block.at); }}
          >{block.point ? null : <span>{block.label}</span>}</button>)}
        </div>)}
        {lineAt !== null && <div className="clip-overview-playhead" style={{ left: `${lineAt}%` }} aria-hidden="true" />}
      </div>
    </div>
  </section>;
}
