// The tabs of the clip editor: which ones a clip has (depends on its mode), and which one a link such as «…/edit#editor-hook» opens.

export type EditorTab = "trim" | "frame" | "meme" | "captions" | "hook" | "viral" | "extras";

export const TAB_LABELS: Record<EditorTab, string> = {
  trim: "Recorte",
  frame: "Encuadre",
  meme: "Texto del meme",
  captions: "Subtítulos",
  hook: "Adelanto",
  viral: "Edición viral",
  extras: "Mejoras",
};

export type TabContext = {
  hasVideo: boolean;
  humorMode: boolean;
  manualMode: boolean;
  kingLeagueMode: boolean;
  /** The layout is «Seguir al hablante» (the meme text belongs to that one). */
  followLayout: boolean;
};

/** The tabs this clip shows, in order. The same conditions the sections had when everything was one long page. */
export function availableTabs(context: TabContext): EditorTab[] {
  const { hasVideo, humorMode, manualMode, kingLeagueMode, followLayout } = context;
  const tabs: EditorTab[] = [];
  if (hasVideo) tabs.push("trim");
  tabs.push("frame");
  if (hasVideo && !manualMode && followLayout && humorMode) tabs.push("meme");
  tabs.push("captions");
  if (hasVideo && !humorMode) tabs.push("hook");
  if (hasVideo) tabs.push("viral");
  if (hasVideo && !manualMode && !kingLeagueMode) tabs.push("extras");
  return tabs;
}

/** The tab to show: the one asked for if this clip has it, otherwise the first one. */
export function resolveTab(requested: EditorTab, available: EditorTab[]): EditorTab {
  return available.includes(requested) ? requested : available[0] ?? "frame";
}

const HASH_TABS: Record<string, EditorTab> = {
  "editor-trim": "trim",
  "editor-camera": "frame",
  "editor-meme": "meme",
  "editor-captions": "captions",
  "editor-hook": "hook",
  "editor-viral": "viral",
  "editor-extras": "extras",
};

/** The tab a link such as «#editor-hook» points to, or null for any other address. */
export function tabForHash(hash: string): EditorTab | null {
  return HASH_TABS[hash.replace(/^#/, "")] ?? null;
}
