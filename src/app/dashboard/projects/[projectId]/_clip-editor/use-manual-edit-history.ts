import { useCallback, useEffect, useRef, useState } from "react";
import type { ManualEditSettings } from "@/lib/clips/manual-edit";

const HISTORY_LIMIT = 40;
/** Changes of the same kind closer than this (e.g. dragging the zoom slider) become one undo step. */
const COALESCE_MS = 850;

type History = { past: ManualEditSettings[]; future: ManualEditSettings[]; lastAction: string; lastChangeAt: number };
const emptyHistory = (): History => ({ past: [], future: [], lastAction: "", lastChangeAt: 0 });

/** Manual framing settings with undo/redo (also Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y while `shortcutsEnabled`). */
export function useManualEditHistory(initial: ManualEditSettings, shortcutsEnabled: boolean) {
  const [manualEdit, setManualEdit] = useState<ManualEditSettings>(initial);
  const manualEditRef = useRef(manualEdit);
  const historyRef = useRef<History>(emptyHistory());
  const [manualHistoryState, setManualHistoryState] = useState({ canUndo: false, canRedo: false });

  function changeManualEdit(updater: (current: ManualEditSettings) => ManualEditSettings, action: string, coalesce = false) {
    const current = manualEditRef.current;
    const next = updater(current);
    if (JSON.stringify(current) === JSON.stringify(next)) return;
    const history = historyRef.current;
    const now = Date.now();
    if (!coalesce || history.lastAction !== action || now - history.lastChangeAt > COALESCE_MS) {
      history.past = [...history.past.slice(-(HISTORY_LIMIT - 1)), current];
    }
    history.future = [];
    history.lastAction = action;
    history.lastChangeAt = now;
    manualEditRef.current = next;
    setManualEdit(next);
    setManualHistoryState({ canUndo: history.past.length > 0, canRedo: false });
  }

  const undoManualEdit = useCallback(() => {
    const history = historyRef.current;
    const previous = history.past.pop();
    if (!previous) return;
    history.future.push(manualEditRef.current);
    history.lastAction = "";
    manualEditRef.current = previous;
    setManualEdit(previous);
    setManualHistoryState({ canUndo: history.past.length > 0, canRedo: true });
  }, []);

  const redoManualEdit = useCallback(() => {
    const history = historyRef.current;
    const next = history.future.pop();
    if (!next) return;
    history.past.push(manualEditRef.current);
    history.lastAction = "";
    manualEditRef.current = next;
    setManualEdit(next);
    setManualHistoryState({ canUndo: true, canRedo: history.future.length > 0 });
  }, []);

  /** Replaces the settings and forgets the history (e.g. after restoring the saved values). */
  function restoreManualEdit(value: ManualEditSettings) {
    historyRef.current = emptyHistory();
    manualEditRef.current = value;
    setManualEdit(value);
    setManualHistoryState({ canUndo: false, canRedo: false });
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shortcutsEnabled || !(event.ctrlKey || event.metaKey)) return;
      const target = event.target as HTMLElement | null;
      if (target?.matches("input, textarea, select, [contenteditable='true']")) return;
      if (event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redoManualEdit();
        else undoManualEdit();
      } else if (event.key.toLowerCase() === "y") {
        event.preventDefault();
        redoManualEdit();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcutsEnabled, redoManualEdit, undoManualEdit]);

  return { manualEdit, manualHistoryState, changeManualEdit, undoManualEdit, redoManualEdit, restoreManualEdit };
}
