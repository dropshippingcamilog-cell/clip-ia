"use client";

export type TopicSelectionMode = "automatic" | "specific";

export function TopicSelector({
  mode,
  onModeChange,
  focus,
  onFocusChange,
  name,
  disabled = false,
  compact = false,
}: {
  mode: TopicSelectionMode;
  onModeChange: (mode: TopicSelectionMode) => void;
  focus: string;
  onFocusChange: (focus: string) => void;
  name: string;
  disabled?: boolean;
  compact?: boolean;
}) {
  return <div className={`topic-selector${compact ? " topic-selector-compact" : ""}`}>
    <label className="topic-selector-choice">
      <span>Tema del clip</span>
      <select name={name} value={mode} onChange={(event) => onModeChange(event.target.value as TopicSelectionMode)} disabled={disabled}>
        <option value="automatic">Detectar automáticamente</option>
        <option value="specific">Priorizar un tema</option>
      </select>
      <small>{mode === "automatic" ? "Analiza de qué trata el video y encuentra sus mejores momentos." : "La búsqueda prioriza una idea concreta y su contexto."}</small>
    </label>
    {mode === "specific" && <label className="topic-selector-focus"><span>Tema, idea o pregunta</span><input value={focus} maxLength={300} onChange={(event) => onFocusChange(event.target.value)} placeholder="Ej.: la decisión más difícil que cuenta el invitado" required disabled={disabled} /><small>La IA buscará coincidencias con el contexto, no solo con palabras clave.</small></label>}
  </div>;
}
