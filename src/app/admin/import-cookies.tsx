"use client";

import { ChangeEvent, useState } from "react";
import { useRouter } from "next/navigation";

export type CookiesStatus = { configured: false } | { configured: true; count: number; domains: string[]; updatedAt: string };

async function call(method: "PUT" | "DELETE", body?: unknown) {
  const response = await fetch("/api/admin/import-cookies", { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message ?? "La solicitud no se pudo completar.");
  return payload as { count?: number; domains?: string[] };
}

/** Admin panel to give the link importer a signed-in session (cookies.txt) so YouTube's bot check lets downloads through. */
export function ImportCookiesPanel({ status }: { status: CookiesStatus }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  async function save(content: string) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await call("PUT", { cookies: content });
      setText("");
      setMessage({ text: `Guardadas ${result.count} cookies de ${result.domains?.join(", ")}. Las demás se descartaron.`, error: false });
      router.refresh();
    } catch (caught) {
      setMessage({ text: caught instanceof Error ? caught.message : "No se pudieron guardar.", error: true });
    } finally {
      setBusy(false);
    }
  }

  async function pick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) await save(await file.text());
  }

  async function remove() {
    if (!confirm("¿Quitar las cookies guardadas?")) return;
    setBusy(true);
    try {
      await call("DELETE");
      setMessage({ text: "Cookies eliminadas.", error: false });
      router.refresh();
    } catch (caught) {
      setMessage({ text: caught instanceof Error ? caught.message : "No se pudieron quitar.", error: true });
    } finally {
      setBusy(false);
    }
  }

  return <section className="admin-panel cookies-panel">
    <div className="panel-heading"><div>
      <h2>Importar desde enlaces: sesión de YouTube</h2>
      <p>Si YouTube pide «confirmar que no eres un bot», carga aquí las cookies de un navegador con YouTube abierto. Se guardan cifradas y solo se conservan las de YouTube y las demás plataformas de video.</p>
    </div></div>
    <p className={`cookies-status${status.configured ? " on" : ""}`}>
      {status.configured ? <>● Cookies cargadas: {status.count} de {status.domains.join(", ")} · actualizadas {new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short" }).format(new Date(status.updatedAt))}</> : "Sin cookies: las importaciones usan una conexión anónima."}
    </p>
    <ol className="cookies-steps">
      <li>Usa preferiblemente una <b>cuenta secundaria</b> de Google: YouTube puede marcar la cuenta cuyas cookies se usan para descargar.</li>
      <li>Abre youtube.com con esa cuenta en Firefox, o en Chrome/Edge con la extensión «Get cookies.txt LOCALLY».</li>
      <li>Exporta las cookies de youtube.com en formato <b>Netscape (cookies.txt)</b> y súbelas aquí. Si vuelven a fallar, cierra sesión y repite: caducan.</li>
    </ol>
    <div className="cookies-actions">
      <label className="button button-primary button-small">{busy ? "Guardando…" : "Subir cookies.txt"}<input type="file" accept=".txt,text/plain" hidden disabled={busy} onChange={pick} /></label>
      {status.configured && <button type="button" className="clip-link danger" disabled={busy} onClick={remove}>Quitar cookies</button>}
    </div>
    <details className="cookies-paste"><summary>O pegar el contenido del archivo</summary>
      <textarea className="field" rows={5} spellCheck={false} value={text} onChange={(event) => setText(event.target.value)} placeholder="# Netscape HTTP Cookie File" aria-label="Contenido de cookies.txt" />
      <button type="button" className="button button-soft button-small" disabled={busy || !text.trim()} onClick={() => void save(text)}>Guardar</button>
    </details>
    {message && <p className={message.error ? "form-error provider-message" : "provider-message ok"} role="status">{message.text}</p>}
  </section>;
}
