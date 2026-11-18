"use client";

import { MOVIE_HIGHLIGHT_TYPES, type MovieHighlightType } from "@/lib/clips/select";

const labels: Record<MovieHighlightType, string> = {
  action: "Acción",
  humor: "Humor",
  suspense: "Suspenso",
  emotion: "Emoción",
  memorable_dialogue: "Diálogo memorable",
};

export function MovieHighlightOptions({
  types,
  onTypesChange,
  spoilerSafe,
  onSpoilerSafeChange,
  disabled = false,
}: {
  types: MovieHighlightType[];
  onTypesChange: (types: MovieHighlightType[]) => void;
  spoilerSafe: boolean;
  onSpoilerSafeChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return <fieldset className="movie-highlight-preferences" disabled={disabled}>
    <legend>Preferencias de mejores escenas</legend>
    <span className="movie-highlight-preferences-note">Prioriza estos tipos si la película los ofrece. Sin selección, busca una mezcla equilibrada.</span>
    <div className="movie-highlight-type-list">
      {MOVIE_HIGHLIGHT_TYPES.map((type) => {
        const checked = types.includes(type);
        return <label className={checked ? "is-selected" : ""} key={type}>
          <input type="checkbox" checked={checked} onChange={() => onTypesChange(checked ? types.filter((item) => item !== type) : [...types, type])} />
          <span>{labels[type]}</span>
        </label>;
      })}
    </div>
    <label className="movie-highlight-spoiler-option"><input type="checkbox" checked={spoilerSafe} onChange={(event) => onSpoilerSafeChange(event.target.checked)} /><span>Evitar spoilers en el título y el gancho</span></label>
  </fieldset>;
}
