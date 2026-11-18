"use client";

import { FormEvent, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { modelCost, PROVIDER_COST_NOTE, type AiSelection, type Capability, type ModelOption, type ProviderId } from "@/lib/ai/catalog";
import type { ModelChecks } from "@/lib/ai/model-checks";

export type ProviderView = {
  id: ProviderId;
  label: string;
  capabilities: Capability[];
  keyUrl: string;
  keyHint: string;
  configured: boolean;
  storedHint: string | null;
  models: { clips: ModelOption[]; transcription: ModelOption[] } | null;
  modelsFetchedAt: string | null;
  modelsError: string | null;
};
export type EffectiveView = { provider: ProviderId; model: string; source: "panel" | "env" } | null;

const capabilityLabel: Record<Capability, string> = { clips: "Clips con IA", transcription: "Transcripción" };

async function call(url: string, method: string, body?: unknown) {
  const response = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message ?? "La solicitud no se pudo completar.");
  return payload;
}

function ago(iso: string | null) {
  if (!iso) return "nunca";
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return "hace un momento";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `hace ${hours} h` : `hace ${Math.round(hours / 24)} días`;
}

function ProviderCard({ provider }: { provider: ProviderView }) {
  const router = useRouter();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "refresh" | "remove">("");
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const counts = provider.models ? provider.capabilities.map((capability) => `${provider.models![capability].length} de ${capabilityLabel[capability].toLowerCase()}`).join(" · ") : "";

  async function act(kind: "save" | "refresh" | "remove", action: () => Promise<string>) {
    setBusy(kind);
    setMessage(null);
    try {
      setMessage({ text: await action(), error: false });
      router.refresh();
    } catch (caught) {
      setMessage({ text: caught instanceof Error ? caught.message : "No se pudo completar.", error: true });
    } finally {
      setBusy("");
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void act("save", async () => {
      const result = await call(`/api/admin/providers/${provider.id}`, "PUT", { apiKey: key });
      setKey("");
      return `Clave verificada y guardada. Modelos disponibles: ${result.models.clips + result.models.transcription}.`;
    });
  }

  return <article className={`provider-card${provider.configured ? " configured" : ""}`}>
    <header>
      <div><h3>{provider.label}</h3><div className="provider-caps">{provider.capabilities.map((capability) => <span key={capability}>{capabilityLabel[capability]}</span>)}</div></div>
      <span className={`provider-status${provider.configured ? " on" : ""}`}>{provider.configured ? `Conectado ${provider.storedHint ?? ""}` : "Sin clave"}</span>
    </header>
    {provider.configured && <p className="provider-meta">{counts} · actualizado {ago(provider.modelsFetchedAt)}{provider.modelsError ? <span className="provider-warning"> · Último intento: {provider.modelsError}</span> : null}</p>}
    {provider.configured && provider.models && <details className="provider-models"><summary>Ver modelos</summary>{provider.capabilities.map((capability) => <div key={capability}><b>{capabilityLabel[capability]}</b>{provider.models![capability].length ? <ul>{provider.models![capability].map((option) => <li key={option.id}><code>{option.id}</code></li>)}</ul> : <p>Ninguno disponible.</p>}</div>)}</details>}
    <form onSubmit={save} className="provider-form">
      <input className="field" type="password" autoComplete="off" spellCheck={false} placeholder={provider.configured ? "Pega una clave nueva para reemplazarla" : provider.keyHint} value={key} onChange={(event) => setKey(event.target.value)} aria-label={`Clave de API de ${provider.label}`} />
      <button type="submit" className="button button-primary button-small" disabled={!key.trim() || Boolean(busy)}>{busy === "save" ? "Verificando…" : "Guardar"}</button>
    </form>
    <div className="provider-actions">
      <a href={provider.keyUrl} target="_blank" rel="noreferrer">Obtener clave ↗</a>
      {provider.configured && <>
        <button type="button" className="clip-link" disabled={Boolean(busy)} onClick={() => void act("refresh", async () => { const result = await call(`/api/admin/providers/${provider.id}/refresh`, "POST"); return `Lista actualizada: ${result.models.clips + result.models.transcription} modelos.`; })}>{busy === "refresh" ? "Actualizando…" : "Actualizar modelos"}</button>
        <button type="button" className="clip-link danger" disabled={Boolean(busy)} onClick={() => { if (confirm(`¿Quitar la clave de ${provider.label}?`)) void act("remove", async () => { await call(`/api/admin/providers/${provider.id}`, "DELETE"); return "Clave eliminada."; }); }}>Quitar</button>
      </>}
    </div>
    {message && <p className={message.error ? "form-error provider-message" : "provider-message ok"} role="status">{message.text}</p>}
  </article>;
}

/** Small labels next to a model: whether it costs money and what «Probar modelo» found with this key. */
function ModelBadges({ provider, option, checks }: { provider: ProviderId; option: ModelOption; checks: ModelChecks }) {
  const check = checks[`${provider}:${option.id}`];
  const cost = modelCost(provider, option);
  return <span className="model-badges">
    {check?.status === "payment_required" ? <em className="model-badge needs-payment" title="La prueba con tu clave respondió 402">Requiere pago</em>
      : cost === "free" ? <em className="model-badge free">Gratis</em>
      : cost === "paid" ? <em className="model-badge paid">De pago</em> : null}
    {check?.status === "ok" && <em className="model-badge tested" title="La prueba con tu clave funcionó">Probado ✓</em>}
  </span>;
}

function SelectionPanel({ capability, providers, saved, effective, checks }: { capability: Capability; providers: ProviderView[]; saved: AiSelection | null; effective: EffectiveView; checks: ModelChecks }) {
  const router = useRouter();
  const usable = providers.filter((provider) => provider.configured && provider.capabilities.includes(capability));
  const [providerId, setProviderId] = useState<ProviderId | "">(saved?.provider ?? effective?.provider ?? usable[0]?.id ?? "");
  const [model, setModel] = useState(saved?.model ?? effective?.model ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [filter, setFilter] = useState("");
  const [onlyFree, setOnlyFree] = useState(false);
  const options = useMemo(() => usable.find((provider) => provider.id === providerId)?.models?.[capability] ?? [], [usable, providerId, capability]);
  const freeIds = useMemo(() => new Set(providerId ? options.filter((option) => checks[`${providerId}:${option.id}`]?.status !== "payment_required" && modelCost(providerId, option) === "free").map((option) => option.id) : []), [options, providerId, checks]);
  // The "only free" switch helps only when a list mixes free and paid models (OpenRouter).
  const canFilterFree = freeIds.size > 0 && freeIds.size < options.length;
  const visible = useMemo(() => {
    const term = filter.trim().toLowerCase();
    const matching = term ? options.filter((option) => option.id.toLowerCase().includes(term) || option.label.toLowerCase().includes(term)) : options;
    return onlyFree && canFilterFree ? matching.filter((option) => freeIds.has(option.id)) : matching;
  }, [options, filter, onlyFree, canFilterFree, freeIds]);
  const custom = Boolean(model) && !options.some((option) => option.id === model);

  const [testing, setTesting] = useState(false);
  async function test() {
    setTesting(true);
    setMessage(null);
    try {
      const result = await call("/api/admin/ai-test", "POST", { capability, provider: providerId, model: model.trim() });
      setMessage({ text: result.message, error: !result.ok });
      // The result is saved on the server; reload so the model's label updates.
      router.refresh();
    } catch (caught) {
      setMessage({ text: caught instanceof Error ? caught.message : "La prueba falló.", error: true });
    } finally {
      setTesting(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await call("/api/admin/ai-settings", "PUT", { capability, provider: providerId, model: model.trim() });
      setMessage({ text: "Guardado. Los próximos trabajos usarán este modelo.", error: false });
      router.refresh();
    } catch (caught) {
      setMessage({ text: caught instanceof Error ? caught.message : "No se pudo guardar.", error: true });
    } finally {
      setBusy(false);
    }
  }

  return <section className="admin-panel selection-panel">
    <div className="panel-heading"><div><h2>{capabilityLabel[capability]}</h2><p>{effective ? <>En uso: <b>{providers.find((provider) => provider.id === effective.provider)?.label}</b> · <code>{effective.model}</code>{effective.source === "env" ? " (desde el archivo .env)" : ""}</> : "Sin configurar todavía."}</p></div></div>
    {usable.length === 0 ? <p className="empty-audit">Primero guarda la clave de un proveedor compatible: {providers.filter((provider) => provider.capabilities.includes(capability)).map((provider) => provider.label).join(", ")}.</p> :
      <form className="selection-form" onSubmit={save}>
        <label>Proveedor<select className="field" value={providerId} onChange={(event) => { setProviderId(event.target.value as ProviderId); setModel(""); setFilter(""); setOnlyFree(false); }}>{usable.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}</option>)}</select></label>
        {providerId && <p className="cost-note">{PROVIDER_COST_NOTE[providerId]}</p>}
        <div className="model-picker">
          <div className="model-picker-head"><span>Modelo</span><small>{options.length} disponibles{canFilterFree ? ` · ${freeIds.size} gratis` : ""}{model ? <> · elegido: <code>{model}</code></> : ""}</small></div>
          {canFilterFree && <label className="free-toggle"><input type="checkbox" checked={onlyFree} onChange={(event) => setOnlyFree(event.target.checked)} /> Mostrar solo los gratis ({freeIds.size})</label>}
          {options.length > 8 && <input className="field model-search" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={`Buscar entre ${options.length} modelos…`} aria-label="Buscar modelo" />}
          {options.length === 0
            ? <p className="empty-audit">Este proveedor no devolvió modelos para esta función. Pulsa «Actualizar modelos» en su tarjeta o escribe el identificador abajo.</p>
            : <ul className="model-list" role="listbox" aria-label={`Modelos de ${capabilityLabel[capability]}`}>
                {visible.map((option) => <li key={option.id}><button type="button" role="option" aria-selected={option.id === model} className={option.id === model ? "selected" : ""} onClick={() => setModel(option.id)}><span className="model-row"><b>{option.id}</b><ModelBadges provider={providerId as ProviderId} option={option} checks={checks} /></span>{option.label !== option.id && <span>{option.label.replace(` (${option.id})`, "")}</span>}</button></li>)}
                {visible.length === 0 && <li className="model-empty">{filter ? <>Ningún modelo coincide con «{filter}».</> : "No hay modelos gratis en esta lista."}</li>}
              </ul>}
          <details className="model-custom" open={custom}><summary>Escribir otro identificador</summary><input className="field" value={model} onChange={(event) => setModel(event.target.value)} placeholder="p. ej. un modelo nuevo que aún no aparece en la lista" aria-label="Identificador del modelo" /></details>
        </div>
        <div className="selection-buttons">
          <button type="submit" className="button button-primary button-small" disabled={busy || testing || !providerId || !model.trim()}>{busy ? "Guardando…" : "Usar este modelo"}</button>
          <button type="button" className="button button-soft button-small" disabled={busy || testing || !providerId || !model.trim()} onClick={() => void test()}>{testing ? "Probando…" : "Probar modelo"}</button>
        </div>
      </form>}
    {message && <p className={message.error ? "form-error provider-message" : "provider-message ok"} role="status">{message.text}</p>}
  </section>;
}

export function AiSettings({ providers, selections, effective, checks }: { providers: ProviderView[]; selections: Partial<Record<Capability, AiSelection>>; effective: Record<Capability, EffectiveView>; checks: ModelChecks }) {
  return <div className="ai-settings">
    <div className="section-row"><h2>Modelos en uso</h2></div>
    <div className="admin-columns">
      <SelectionPanel capability="clips" providers={providers} saved={selections.clips ?? null} effective={effective.clips} checks={checks} />
      <SelectionPanel capability="transcription" providers={providers} saved={selections.transcription ?? null} effective={effective.transcription} checks={checks} />
    </div>
    <p className="section-note">Respaldo opcional: configura <code>AI_CLIPS_FALLBACKS</code> o <code>AI_TRANSCRIPTION_FALLBACKS</code> en el archivo .env con pares <code>proveedor:modelo</code>. Solo se usa si falla el modelo principal y la clave alterna está guardada en Administración; el modelo elegido puede tener otro costo.</p>
    <div className="section-row"><h2>Proveedores de IA</h2><span className="section-note">Las claves se guardan cifradas y nunca se muestran completas. La lista de modelos se actualiza sola cada 12 horas.</span></div>
    <div className="provider-grid">{providers.map((provider) => <ProviderCard key={provider.id} provider={provider} />)}</div>
  </div>;
}
