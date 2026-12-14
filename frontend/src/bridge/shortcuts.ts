import { useMemo, useSyncExternalStore, type KeyboardEvent as ReactKeyEvent } from "react";

// "Mod" keeps app shortcuts portable across Command and Control keyboards.
export const defaultShortcuts = {
  search: "Mod+K", sidebar: "Mod+B", settings: "Mod+,",
  close: "Escape", send: "Enter", newline: "Shift+Enter",
};
export type Shortcut = keyof typeof defaultShortcuts;
export type Shortcuts = Record<Shortcut, string>;
export const shortcutIds = Object.keys(defaultShortcuts) as Shortcut[];
const storageKey = "studio.shortcuts";
const changed = "scistation:shortcuts";

// Reserved by desktop_menu.go, the window manager or standard text editing.
const reserved = new Set([
  "Mod+O", "Mod+N", "Mod+1", "Mod+2", "Mod+[", "Mod+]", "Mod+F", "Mod+G", "Mod+Shift+G", "Mod+I", "Mod+S",
  "Mod+A", "Mod+C", "Mod+X", "Mod+V", "Mod+Shift+V", "Mod+Z", "Mod+Shift+Z", "Mod+Y",
  "Mod+W", "Mod+Q", "Mod+H", "Mod+M", "Mod+R", "Mod+Tab", "Mod+Backspace", "Mod+Delete",
]);

export function shortcutChord(event: KeyboardEvent): string {
  if (event.isComposing || event.keyCode === 229 || (event.metaKey && event.ctrlKey) ||
      event.getModifierState?.("AltGraph")) return "";
  // Option and Shift can change event.key to a symbol or dead key.
  const key = /^Key[A-Z]$|^Digit\d$/.test(event.code) && (event.altKey || event.shiftKey)
    ? event.code.slice(-1) : event.code === "Comma" ? ","
    : event.key.length === 1 ? event.key.toUpperCase() : event.key;
  return (event.metaKey || event.ctrlKey ? "Mod+" : "") + (event.altKey ? "Alt+" : "") +
    (event.shiftKey ? "Shift+" : "") + key;
}

function valid(id: Shortcut, chord: string) {
  if (id === "close" && chord === "Escape") return true;
  if ((id === "send" || id === "newline") && /^(Shift\+)?Enter$/.test(chord)) return true;
  return /^Mod\+(Alt\+)?(Shift\+)?([A-Z0-9,]|Enter)$/.test(chord);
}

export function shortcutProblem(bindings: Shortcuts, id: Shortcut, chord: string) {
  if (reserved.has(chord)) return "reserved";
  if (!valid(id, chord)) return "invalid";
  return shortcutIds.find(other => other !== id && bindings[other] === chord);
}

export function shortcutLabel(chord: string): string {
  if (chord === "Escape") return "Esc";
  if (chord === "Shift+Enter") return chord;
  if (/Win|Linux/.test(navigator.platform)) return chord.replace("Mod+", "Ctrl+");
  return chord.replace("Mod+", "⌘").replace("Alt+", "⌥").replace("Shift+", "⇧");
}

export function ariaShortcut(chord: string): string {
  return chord.startsWith("Mod+")
    ? chord.replace("Mod+", "Meta+") + " " + chord.replace("Mod+", "Control+")
    : chord;
}

function read() {
  try { return localStorage.getItem(storageKey); } catch { return null; }
}

function parse(raw: string | null): Shortcuts {
  if (!raw) return defaultShortcuts;
  try {
    const saved = JSON.parse(raw);
    const bindings = { ...defaultShortcuts };
    for (const id of shortcutIds) bindings[id] = saved[id] ?? bindings[id];
    // Validate the final set together so two actions can exchange bindings.
    if (shortcutIds.every(id => typeof bindings[id] === "string" && !shortcutProblem(bindings, id, bindings[id]))) {
      return bindings;
    }
  } catch { /* A damaged preference must never disable keyboard access. */ }
  return defaultShortcuts;
}

export function saveShortcuts(bindings: Shortcuts) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(bindings));
    window.dispatchEvent(new Event(changed));
    return true;
  } catch { return false; }
}

function subscribe(update: () => void) {
  window.addEventListener(changed, update);
  window.addEventListener("storage", update);
  return () => {
    window.removeEventListener(changed, update);
    window.removeEventListener("storage", update);
  };
}

export function useShortcuts() {
  const raw = useSyncExternalStore(subscribe, read, () => null);
  return useMemo(() => parse(raw), [raw]);
}

// Both composers are controlled textareas. Keep the native caret and selection
// when inserting a line break with a key that would not normally insert text.
export function handleComposerKey(event: ReactKeyEvent<HTMLTextAreaElement>, bindings: Shortcuts,
  send: () => void, change: (next: string) => void) {
  const chord = shortcutChord(event.nativeEvent);
  if (event.defaultPrevented || !chord) return;
  if (chord === bindings.send) {
    event.preventDefault();
    if (!event.repeat) send();
  } else if (chord === bindings.newline && chord !== "Enter" && chord !== "Shift+Enter") {
    event.preventDefault();
    const input = event.currentTarget;
    input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
    change(input.value);
  }
}
