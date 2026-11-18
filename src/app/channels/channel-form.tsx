"use client";

import { ChangeEvent, FormEvent, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CLIP_COUNT_OPTIONS, CHANNEL_COLORS, CHANNEL_MODE_LABELS, CHANNEL_MODES, COVER_ACCENT_LABELS, COVER_ACCENTS, COVER_TILT_LABELS, COVER_TILTS, LOGO_TYPES, MAX_LOGO_BYTES, type ChannelDefaults, type ChannelMode, type CoverStyle } from "@/lib/channels";
import { DURATION_PRESETS, type DurationPreset } from "@/lib/clips/select";
import { CaptionStyleSettings } from "@/app/caption-style-settings";
import { type CaptionCustomization, type CaptionStyle } from "@/lib/clips/caption-style";
import { RenderPresetSettings } from "@/app/render-preset-settings";
import type { RenderPresetChoice } from "@/lib/video/render-presets";
import { ChannelAvatar } from "@/app/channels/channel-avatar";

export type ChannelFormValues = { id?: string; name: string; color: string; logoUrl: string | null; sourceUrl: string | null; defaults: ChannelDefaults };

/** Create or edit a channel profile: link (fills name and logo), logo, name, colour and starting settings. */
export function ChannelForm({ initial }: { initial?: ChannelFormValues }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(initial?.name ?? "");
  const [color, setColor] = useState(initial?.color ?? CHANNEL_COLORS[0]);
  const [sourceUrl, setSourceUrl] = useState(initial?.sourceUrl ?? "");
  const [mode, setMode] = useState<ChannelMode>(initial?.defaults.mode ?? "follow");
  const [duration, setDuration] = useState<DurationPreset>(initial?.defaults.duration ?? "auto");
  const [maxClips, setMaxClips] = useState(initial?.defaults.maxClips ?? 8);
  const [captionStyle, setCaptionStyle] = useState<CaptionStyle>(initial?.defaults.captionStyle ?? "bold");
  const [captionCustomization, setCaptionCustomization] = useState<CaptionCustomization>(initial?.defaults.captionCustomization ?? {});
  const [renderPreset, setRenderPreset] = useState<RenderPresetChoice>(initial?.defaults.renderPreset ?? "automatic");
  const [tone, setTone] = useState(initial?.defaults.tone ?? "");
  const [fixedTags, setFixedTags] = useState((initial?.defaults.hashtags ?? []).map((tag) => `#${tag}`).join(" "));
  const [coverAccent, setCoverAccent] = useState<NonNullable<CoverStyle["accent"]>>(initial?.defaults.coverStyle?.accent ?? "auto");
  const [coverTilt, setCoverTilt] = useState<NonNullable<CoverStyle["tilt"]>>(initial?.defaults.coverStyle?.tilt ?? "auto");
  const [coverLogo, setCoverLogo] = useState(initial?.defaults.coverStyle?.logo === true);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [busy, setBusy] = useState<"" | "lookup" | "save" | "delete">("");
  const [message, setMessage] = useState("");

  useEffect(() => () => { if (filePreview) URL.revokeObjectURL(filePreview); }, [filePreview]);
  const previewLogo = filePreview ?? avatarUrl ?? (removeLogo ? null : initial?.logoUrl ?? null);
  const isMovieMode = mode === "movie_story" || mode === "movie_highlights";

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!LOGO_TYPES[file.type]) return setMessage("El logo debe ser una imagen PNG, JPG o WebP.");
    if (file.size > MAX_LOGO_BYTES) return setMessage("El logo debe pesar menos de 3 MB.");
    setMessage("");
    setLogoFile(file);
    setFilePreview(URL.createObjectURL(file));
    setAvatarUrl(null);
    setRemoveLogo(false);
  }

  function clearLogo() {
    setLogoFile(null);
    setFilePreview(null);
    setAvatarUrl(null);
    setRemoveLogo(true);
  }

  async function lookup() {
    if (!sourceUrl.trim()) return setMessage("Pega primero el enlace del canal.");
    setBusy("lookup");
    setMessage("");
    try {
      const response = await fetch("/api/channels/lookup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: sourceUrl.trim() }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "No se pudo leer ese canal.");
      if (body.name) setName(body.name);
      if (body.avatarUrl && !logoFile) { setAvatarUrl(body.avatarUrl); setRemoveLogo(false); }
      setMessage(body.avatarUrl ? "Listo: trajimos el nombre y el logo del canal." : "Trajimos el nombre; el logo súbelo a mano.");
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "No se pudo leer ese canal.");
    } finally {
      setBusy("");
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setMessage("Escribe el nombre del canal.");
    setBusy("save");
    setMessage("");
    const data = new FormData();
    data.set("name", name.trim());
    data.set("color", color);
    data.set("sourceUrl", sourceUrl.trim());
    const hashtags = fixedTags.split(/[\s,]+/).map((tag) => tag.replace(/^#+/, "").trim()).filter(Boolean).slice(0, 10);
    // Only what differs from the usual look is saved, so a channel that never touches this keeps its covers as they were.
    const coverStyle: CoverStyle = { ...(coverAccent !== "auto" ? { accent: coverAccent } : {}), ...(coverTilt !== "auto" ? { tilt: coverTilt } : {}), ...(coverLogo ? { logo: true } : {}) };
  data.set("defaults", JSON.stringify({ mode, duration, maxClips, captionStyle, ...(Object.keys(captionCustomization).length ? { captionCustomization } : {}), ...(renderPreset !== "automatic" ? { renderPreset } : {}), ...(tone.trim() ? { tone: tone.trim().slice(0, 200) } : {}), ...(hashtags.length ? { hashtags } : {}), ...(Object.keys(coverStyle).length ? { coverStyle } : {}) } satisfies ChannelDefaults));
    if (logoFile) data.set("logo", logoFile);
    else if (avatarUrl) data.set("avatarUrl", avatarUrl);
    if (removeLogo) data.set("removeLogo", "true");
    try {
      const response = await fetch(initial?.id ? `/api/channels/${initial.id}` : "/api/channels", { method: initial?.id ? "PATCH" : "POST", body: data });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "No se pudo guardar el canal.");
      router.push("/channels");
      router.refresh();
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "No se pudo guardar el canal.");
      setBusy("");
    }
  }

  async function remove() {
    if (!initial?.id) return;
    if (!confirm(`¿Eliminar el perfil «${initial.name}»?\n\nSus proyectos y clips NO se borran: pasan a «Sin canal».`)) return;
    setBusy("delete");
    try {
      const response = await fetch(`/api/channels/${initial.id}`, { method: "DELETE" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "No se pudo eliminar el canal.");
      router.push("/channels");
      router.refresh();
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "No se pudo eliminar el canal.");
      setBusy("");
    }
  }

  return <form className="channel-form" onSubmit={save}>
    <div className="channel-form-logo">
      <button type="button" className="channel-form-logo-button" onClick={() => fileRef.current?.click()} disabled={Boolean(busy)} aria-label="Cambiar el logo">
        <ChannelAvatar name={name || "Canal"} color={color} logoUrl={previewLogo} size={132} />
        <span className="channel-form-logo-hint">{previewLogo ? "Cambiar logo" : "Subir logo"}</span>
      </button>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={chooseFile} />
      {previewLogo && <button type="button" className="text-link channel-form-remove" onClick={clearLogo} disabled={Boolean(busy)}>Quitar logo</button>}
      <small>Sin logo, el círculo muestra las iniciales sobre el color que elijas.</small>
    </div>

    <div className="channel-form-fields">
      <label className="channel-field">
        <span>Enlace del canal <small>opcional</small></span>
        <div className="channel-field-row">
          <input type="url" value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} placeholder="https://www.youtube.com/@tucanal" disabled={Boolean(busy)} />
          <button type="button" className="button button-soft button-small" onClick={lookup} disabled={Boolean(busy)}>{busy === "lookup" ? "Buscando…" : "Traer nombre y logo"}</button>
        </div>
      </label>

      <label className="channel-field">
        <span>Nombre del canal</span>
        <input type="text" value={name} onChange={(event) => setName(event.target.value)} maxLength={60} placeholder="Ej.: Millonarios Miami" required disabled={Boolean(busy)} />
      </label>

      <fieldset className="channel-field channel-colors" disabled={Boolean(busy)}>
        <legend>Color del círculo</legend>
        <div>{CHANNEL_COLORS.map((swatch) => <label key={swatch} className={`channel-swatch${swatch === color ? " selected" : ""}`} style={{ background: swatch }} title={swatch}>
          <input type="radio" name="channel-color" value={swatch} checked={swatch === color} onChange={() => setColor(swatch)} />
        </label>)}</div>
      </fieldset>

      <fieldset className="channel-field channel-defaults" disabled={Boolean(busy)}>
        <legend>Así arrancan los videos de este canal</legend>
        <p>Se usan de entrada al subir un video; siempre puedes cambiarlos en cada uno.</p>
        <div className="channel-defaults-grid">
          <label><span>Modo de encuadre</span>
            <select value={isMovieMode ? "movie" : mode} onChange={(event) => {
              const selected = event.target.value;
              setMode(selected === "movie" ? (mode === "movie_highlights" ? "movie_highlights" : "movie_story") : selected as ChannelMode);
            }}>{CHANNEL_MODES.filter((item) => item !== "movie_highlights").map((item) => <option key={item === "movie_story" ? "movie" : item} value={item === "movie_story" ? "movie" : item}>{item === "movie_story" ? "Película" : CHANNEL_MODE_LABELS[item]}</option>)}</select>
          </label>
          {isMovieMode && <label><span>Modalidad de película</span>
            <select value={mode} onChange={(event) => setMode(event.target.value as ChannelMode)}><option value="movie_story">Resumen narrado</option><option value="movie_highlights">Mejores escenas</option></select>
          </label>}
          <label><span>Duración de los clips</span>
            <select value={duration} onChange={(event) => setDuration(event.target.value as DurationPreset)}>{(Object.keys(DURATION_PRESETS) as DurationPreset[]).map((item) => <option key={item} value={item}>{DURATION_PRESETS[item].label}</option>)}</select>
          </label>
          <label><span>Clips por video</span>
            <select value={maxClips} onChange={(event) => setMaxClips(Number(event.target.value))}>{CLIP_COUNT_OPTIONS.map((value) => <option key={value} value={value}>{value} clips</option>)}</select>
          </label>
          <CaptionStyleSettings value={captionStyle} onChange={(value) => { if (value !== "none") setCaptionStyle(value); }} customization={captionCustomization} onCustomizationChange={setCaptionCustomization} disabled={Boolean(busy)} />
          <RenderPresetSettings value={renderPreset} onChange={setRenderPreset} disabled={Boolean(busy)} />
        </div>
      </fieldset>

      <fieldset className="channel-field channel-defaults" disabled={Boolean(busy)}>
        <legend>Portadas (miniaturas)</legend>
        <p>Para que las portadas de este canal se reconozcan como una familia. Si lo dejas en automático, cada portada cambia de color e inclinación.</p>
        <div className="channel-defaults-grid">
          <label><span>Color de la palabra clave</span>
            <select value={coverAccent} onChange={(event) => setCoverAccent(event.target.value as NonNullable<CoverStyle["accent"]>)}>{COVER_ACCENTS.map((item) => <option key={item} value={item}>{COVER_ACCENT_LABELS[item]}</option>)}</select>
          </label>
          <label><span>Inclinación del texto</span>
            <select value={coverTilt} onChange={(event) => setCoverTilt(event.target.value as NonNullable<CoverStyle["tilt"]>)}>{COVER_TILTS.map((item) => <option key={item} value={item}>{COVER_TILT_LABELS[item]}</option>)}</select>
          </label>
          <label><span>Logo del canal</span>
            <select value={coverLogo ? "yes" : "no"} onChange={(event) => setCoverLogo(event.target.value === "yes")}><option value="no">No ponerlo</option><option value="yes">En la esquina de cada portada</option></select>
          </label>
        </div>
        {coverLogo && !previewLogo && <small>Sube el logo del canal para que aparezca en las portadas.</small>}
      </fieldset>

      <fieldset className="channel-field channel-defaults" disabled={Boolean(busy)}>
        <legend>Textos de las publicaciones</legend>
        <p>La IA los usa al escribir títulos y descripciones para las redes de este canal.</p>
        <div className="channel-defaults-grid">
          <label><span>Tono del canal</span>
            <input type="text" value={tone} maxLength={200} onChange={(event) => setTone(event.target.value)} placeholder="Ej.: cercano y con humor" />
          </label>
          <label><span>Hashtags fijos</span>
            <input type="text" value={fixedTags} onChange={(event) => setFixedTags(event.target.value)} placeholder="#futbol #golazos" />
          </label>
        </div>
      </fieldset>

      {message && <p className="channel-form-message" role="status">{message}</p>}
      <div className="channel-form-actions">
        <button type="submit" className="button button-primary" disabled={Boolean(busy)}>{busy === "save" ? "Guardando…" : initial?.id ? "Guardar cambios" : "Crear canal"}</button>
        <button type="button" className="button button-soft" onClick={() => router.push("/channels")} disabled={Boolean(busy)}>Cancelar</button>
        {initial?.id && <button type="button" className="button button-soft channel-form-delete" onClick={remove} disabled={Boolean(busy)}>{busy === "delete" ? "Eliminando…" : "Eliminar perfil"}</button>}
      </div>
    </div>
  </form>;
}
