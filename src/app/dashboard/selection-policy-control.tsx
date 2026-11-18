"use client";

import type { ClipSelectionPolicy } from "@/lib/clips/select";

export function SelectionPolicyControl({
  value,
  onChange,
  disabled = false,
  compact = false,
}: {
  value: ClipSelectionPolicy;
  onChange: (value: ClipSelectionPolicy) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  return <label className={`${compact ? "link-option" : "generation-control"} clip-selection-policy`}>
    <span>Prioridad de selección</span>
    <select value={value} onChange={(event) => onChange(event.target.value as ClipSelectionPolicy)} disabled={disabled}>
      <option value="quality">Calidad primero</option>
      <option value="quantity">Completar cantidad</option>
    </select>
    <small>{value === "quality"
      ? "Puede devolver menos si los candidatos no alcanzan el mínimo editorial."
      : "Intenta completar los espacios con las mejores alternativas disponibles."}</small>
  </label>;
}
