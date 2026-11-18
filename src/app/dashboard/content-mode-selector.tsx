"use client";

import type { ClipContentMode } from "@/lib/clips/select";

export function ContentModeSelector({ value, onChange, name, disabled = false, compact = false }: {
  value: ClipContentMode;
  onChange: (value: ClipContentMode) => void;
  name: string;
  disabled?: boolean;
  compact?: boolean;
}) {
  return <fieldset className={`topic-selector content-mode-selector${compact ? " topic-selector-compact" : ""}`} disabled={disabled}>
    <legend>Tipo de contenido</legend>
    <div className="topic-selector-options">
      <label className={`topic-selector-option${value === "general" ? " selected" : ""}`}>
        <input type="radio" name={name} value="general" checked={value === "general"} onChange={() => onChange("general")} />
        <span><b>General</b><small>Encuentra los mejores momentos sin asumir un formato.</small></span>
      </label>
      <label className={`topic-selector-option${value === "kick_streamer" ? " selected" : ""}`}>
        <input type="radio" name={name} value="kick_streamer" checked={value === "kick_streamer"} onChange={() => onChange("kick_streamer")} />
        <span><b>Streamer de Kick</b><small>Gameplay, reacciones, historias, chat, retos y momentos IRL.</small></span>
      </label>
    </div>
  </fieldset>;
}
