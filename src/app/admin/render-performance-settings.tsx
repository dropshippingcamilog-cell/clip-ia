"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { RENDER_PERFORMANCE_PROFILES, type RenderPerformanceProfile } from "@/lib/video/render-performance-profile";

export function RenderPerformanceSettings({ initialProfile }: { initialProfile: RenderPerformanceProfile }) {
  const router = useRouter();
  const [profile, setProfile] = useState(initialProfile);
  const [savedProfile, setSavedProfile] = useState(initialProfile);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || profile === savedProfile) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/admin/render-performance", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message ?? "No se pudo guardar el perfil.");
      setSavedProfile(profile);
      setMessage({ text: `Perfil ${RENDER_PERFORMANCE_PROFILES[profile].label} guardado. Se aplicará a los próximos renderizados.`, error: false });
      router.refresh();
    } catch (caught) {
      setMessage({ text: caught instanceof Error ? caught.message : "No se pudo guardar el perfil.", error: true });
    } finally {
      setBusy(false);
    }
  }

  return <section className="admin-panel render-performance-panel">
    <div className="panel-heading"><div><h2>Velocidad de renderizado</h2><p>Elige cuánta capacidad del procesador puede usar cada clip.</p></div></div>
    <form className="render-performance-form" onSubmit={save}>
      <label htmlFor="render-performance-profile">Perfil</label>
      <select id="render-performance-profile" value={profile} onChange={(event) => setProfile(event.target.value as RenderPerformanceProfile)} disabled={busy}>
        {Object.entries(RENDER_PERFORMANCE_PROFILES).map(([value, option]) => <option key={value} value={value}>{option.label}</option>)}
      </select>
      <p className="render-performance-description">{RENDER_PERFORMANCE_PROFILES[profile].description}</p>
      <small>Los cuatro perfiles conservan 1080×1920 y CRF 18. Los perfiles más rápidos pueden crear archivos más grandes para mantener esa calidad.</small>
      <button className="button button-primary button-small" type="submit" disabled={busy || profile === savedProfile}>{busy ? "Guardando…" : "Guardar perfil"}</button>
      {message && <p className={message.error ? "form-error render-performance-message" : "render-performance-message ok"} role="status">{message.text}</p>}
    </form>
  </section>;
}
