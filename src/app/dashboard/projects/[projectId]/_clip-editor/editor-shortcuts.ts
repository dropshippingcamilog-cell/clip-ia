// Keyboard shortcuts of the clip editor: what a key press means, given where the focus is. Pure, so it can be tested.
// Undo and redo (Ctrl+Z / Ctrl+Shift+Z) already live in use-manual-edit-history.

export type ShortcutAction =
  | { type: "save" }
  | { type: "toggle-play" }
  /** Move the video by this many seconds (negative: back). */
  | { type: "step"; delta: number };

export type ShortcutEvent = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  /** What has the focus. */
  target: { tag: string; type?: string; role?: string | null; editable?: boolean } | null;
};

/** One video frame and a bigger jump (with Shift), in seconds. */
export const STEP_FRAME = 0.04;
export const STEP_SECOND = 1;

const TEXT_INPUT_BLOCKERS = new Set(["range", "checkbox", "radio", "button", "submit", "reset", "file", "color"]);

function isTyping(target: ShortcutEvent["target"]): boolean {
  if (!target) return false;
  if (target.editable) return true;
  if (target.tag === "TEXTAREA" || target.tag === "SELECT") return true;
  return target.tag === "INPUT" && !TEXT_INPUT_BLOCKERS.has(target.type ?? "text");
}

/** What the key does, or null when it is not ours (so the browser keeps it). */
export function shortcutFor(event: ShortcutEvent, state: { canSave: boolean; playerOpen: boolean }): ShortcutAction | null {
  const modifier = event.ctrlKey || event.metaKey;
  if (modifier && !event.altKey && event.key.toLowerCase() === "s") return state.canSave ? { type: "save" } : null;
  if (modifier || event.altKey || !state.playerOpen) return null;

  const target = event.target;
  if (isTyping(target)) return null;
  const tag = target?.tag ?? "";
  // Controls that already use the key (a button is pressed with Space, a slider moves with the arrows, a video has its own).
  if (tag === "VIDEO" || target?.role === "tab" || (tag === "INPUT" && target?.type === "range")) return null;

  if (event.key === " ") {
    if (["BUTTON", "A", "SUMMARY", "INPUT"].includes(tag) || target?.role === "button") return null;
    return { type: "toggle-play" };
  }
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    const size = event.shiftKey ? STEP_SECOND : STEP_FRAME;
    return { type: "step", delta: event.key === "ArrowLeft" ? -size : size };
  }
  return null;
}

/** Describes the element that has the focus, for shortcutFor. */
export function describeTarget(element: EventTarget | null): ShortcutEvent["target"] {
  if (!element || !(element as HTMLElement).tagName) return null;
  const node = element as HTMLElement;
  return { tag: node.tagName, type: (node as HTMLInputElement).type, role: node.getAttribute("role"), editable: node.isContentEditable };
}
