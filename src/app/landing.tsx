"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

const phrases = [
  "Encuentra los mejores momentos de horas de video",
  "Recorta en vertical 9:16 sin abrir un editor",
  "Subtítulos dinámicos palabra por palabra",
  "Títulos, ganchos y hashtags listos para publicar",
];

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";
function subscribeReducedMotion(onChange: () => void) {
  const query = window.matchMedia(reducedMotionQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Typewriter line under the hero title. Respects reduced motion by showing the first phrase only. */
export function HeroRotator() {
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, () => window.matchMedia(reducedMotionQuery).matches, () => false);
  const [index, setIndex] = useState(0);
  const [length, setLength] = useState(0);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (reducedMotion) return;
    const phrase = phrases[index];
    const done = !deleting && length === phrase.length;
    const empty = deleting && length === 0;
    const delay = done ? 1800 : empty ? 300 : deleting ? 22 : 45;
    const timer = setTimeout(() => {
      if (done) setDeleting(true);
      else if (empty) { setDeleting(false); setIndex((index + 1) % phrases.length); }
      else setLength(length + (deleting ? -1 : 1));
    }, delay);
    return () => clearTimeout(timer);
  }, [index, length, deleting, reducedMotion]);

  return <p className="hero-rotator" aria-label={phrases[0]}><b>{reducedMotion ? phrases[0] : phrases[index].slice(0, length)}</b><span className="hero-caret" aria-hidden="true" /></p>;
}

type Tool = { icon: string; title: string; text: string; available: boolean };
const toolGroups: Array<{ id: string; label: string; tools: Tool[] }> = [
  {
    id: "clips",
    label: "Clips y edición",
    tools: [
      { icon: "✂", title: "Clips con IA", text: "La IA lee todo el video y propone los momentos con más potencial, con puntuación de 0 a 100.", available: true },
      { icon: "▯", title: "Reencuadre 9:16", text: "Recorte centrado o video completo sobre fondo desenfocado, en 1080×1920.", available: true },
      { icon: "Aa", title: "Subtítulos dinámicos", text: "Palabra activa resaltada, sincronizada con el audio y quemada en el video.", available: true },
      { icon: "⇆", title: "Ajuste de cortes", text: "Cambia el inicio, el final o el título de cada clip y vuelve a renderizar.", available: true },
    ],
  },
  {
    id: "learn",
    label: "Transcribe y entiende",
    tools: [
      { icon: "≡", title: "Transcripción con tiempos", text: "Texto con marcas de tiempo y hablantes; el idioma se detecta automáticamente.", available: true },
      { icon: "⌕", title: "Buscar momentos", text: "Escribe un tema y la IA solo devuelve los momentos que hablan de eso.", available: true },
      { icon: "⤓", title: "Exportar SRT, VTT y TXT", text: "Descarga los subtítulos para usarlos en cualquier editor.", available: true },
      { icon: "✦", title: "Resúmenes y notas", text: "Resumen por capítulos y puntos clave del video.", available: false },
    ],
  },
  {
    id: "social",
    label: "Redes sociales",
    tools: [
      { icon: "#", title: "Títulos y hashtags", text: "Cada clip llega con título, gancho de apertura y hashtags en el idioma del video.", available: true },
      { icon: "★", title: "Potencial del contenido", text: "Ordena los clips con una puntuación editorial estimada; no representa una probabilidad de viralización.", available: true },
      { icon: "◷", title: "Publicación programada", text: "Programa clips en TikTok, Reels y Shorts desde el mismo lugar.", available: false },
      { icon: "▣", title: "Miniaturas", text: "Portadas generadas a partir de los mejores fotogramas.", available: false },
    ],
  },
];

export function ToolTabs() {
  const [active, setActive] = useState(toolGroups[0].id);
  const group = toolGroups.find((item) => item.id === active) ?? toolGroups[0];
  return <div style={{ display: "flex", flexDirection: "column" }}>
    <div className="tool-tabs" role="tablist" aria-label="Categorías de herramientas">
      {toolGroups.map((item) => <button key={item.id} type="button" role="tab" className="tool-tab" aria-selected={item.id === active} onClick={() => setActive(item.id)}>{item.label}</button>)}
    </div>
    <div className="tool-grid" role="tabpanel">
      {group.tools.map((tool) => <article className="tool-card" key={tool.title}><span className="tool-icon" aria-hidden="true">{tool.icon}</span><h3>{tool.title}</h3><p>{tool.text}</p><span className={tool.available ? "tool-status" : "tool-status soon"}>{tool.available ? "● Disponible" : "Próximamente"}</span></article>)}
    </div>
  </div>;
}

/** Keep same-page section links smooth without changing Next.js route navigation behavior. */
export function SmoothHashNavigation() {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (!(event.target instanceof Element)) return;
      const anchor = event.target.closest<HTMLAnchorElement>('a[href*="#"]');
      if (!anchor || anchor.target || anchor.hasAttribute("download")) return;

      const destination = new URL(anchor.href, window.location.href);
      if (destination.origin !== window.location.origin || destination.pathname !== window.location.pathname || destination.search !== window.location.search || !destination.hash) return;
      let id: string;
      try { id = decodeURIComponent(destination.hash.slice(1)); } catch { return; }
      const target = document.getElementById(id);
      if (!target) return;

      event.preventDefault();
      if (window.location.hash !== destination.hash) window.history.pushState(window.history.state, "", destination.hash);
      const behavior: ScrollBehavior = window.matchMedia(reducedMotionQuery).matches ? "auto" : "smooth";
      target.scrollIntoView({ behavior, block: "start" });
    };

    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  return null;
}
