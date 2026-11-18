import type { EditorTab } from "./editor-tabs";

// Small line icons for the editor tabs (same drawing style as the rest of the app: 24×24, 1.8 stroke).
const PATHS: Record<EditorTab, string[]> = {
  trim: ["M6 8.6a2.6 2.6 0 100-5.2 2.6 2.6 0 000 5.2z", "M6 20.6a2.6 2.6 0 100-5.2 2.6 2.6 0 000 5.2z", "M8 7.6L20 17M8 16.4L20 7"],
  frame: ["M7 3v14h14", "M3 7h14v14"],
  meme: ["M12 21a9 9 0 100-18 9 9 0 000 18z", "M8.5 14.2a4.4 4.4 0 007 0", "M9 9.6h.01M15 9.6h.01"],
  captions: ["M6 5h12a3 3 0 013 3v8a3 3 0 01-3 3H6a3 3 0 01-3-3V8a3 3 0 013-3z", "M10 10.2a2.4 2.4 0 100 3.6", "M17 10.2a2.4 2.4 0 100 3.6"],
  hook: ["M13 3L5 13.5h6L10 21l9-11h-6z"],
  viral: ["M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z", "M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"],
  extras: ["M4 7h9M17 7h3M4 17h3M11 17h9", "M15 9a2 2 0 100-4 2 2 0 000 4z", "M9 19a2 2 0 100-4 2 2 0 000 4z"],
};

export function TabIcon({ tab }: { tab: EditorTab }) {
  return <svg className="clip-editor-tab-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {PATHS[tab].map((path) => <path key={path} d={path} />)}
  </svg>;
}
