import { useSyncExternalStore, type ReactNode } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import "./PaperTag.css";

const tones = [
  ["蓝色", "Blue"], ["青绿", "Teal"], ["紫色", "Violet"],
  ["橙色", "Orange"], ["玫红", "Rose"], ["靛蓝", "Indigo"],
] as const;

// Only a local color preference is stored. Never add color codes to paper tags.
const prefix = "sci-station.library.tag-color.";
const listeners = new Set<() => void>();
const colors = new Map<number, number>();
function tagKey(name: string) {
  let hash = 2166136261;
  for (const c of name) hash = Math.imul(hash ^ c.codePointAt(0)!, 16777619);
  return hash >>> 0;
}
function readColor(key: number) {
  if (!colors.has(key)) {
    let color = key % tones.length;
    try {
      const value = localStorage.getItem(prefix + key);
      if (value && /^\d$/.test(value) && tones[Number(value)]) color = Number(value);
    } catch { /* Keep the automatic color if storage is unavailable. */ }
    colors.set(key, color);
  }
  return colors.get(key)!;
}
function refresh(event: StorageEvent) {
  if (event.key !== null && !event.key.startsWith(prefix)) return;
  if (event.key === null) colors.clear();
  else colors.delete(Number(event.key.slice(prefix.length)));
  listeners.forEach(update => update());
}
function subscribe(update: () => void) {
  if (!listeners.size) window.addEventListener("storage", refresh);
  listeners.add(update);
  return () => {
    listeners.delete(update);
    if (!listeners.size) window.removeEventListener("storage", refresh);
  };
}

export function saveTagColor(name: string, color: number) {
  const key = tagKey(name);
  colors.set(key, color);
  listeners.forEach(update => update());
  try {
    localStorage.setItem(prefix + key, String(color));
    return true;
  } catch { return false; }
}

export function useTagColor(name: string) {
  const key = tagKey(name);
  return useSyncExternalStore(subscribe, () => readColor(key));
}

export function PaperTag({ name, className, children }: { name: string; className?: string; children?: ReactNode }) {
  const color = useTagColor(name);
  return <span data-tag-tone={color} className={cn("paper-tag-chip inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border px-1.5 py-px font-medium", className)}>
    <span className="min-w-0 truncate" title={name}>{name}</span>
    {children}
  </span>;
}

export function TagColors({ en, color, onSelect }: { en: boolean; color: number; onSelect: (color: number) => void }) {
  return <div role="group" aria-label={en ? "Tag color" : "标签颜色"} className="flex flex-wrap items-center gap-2">
    {tones.map((names, index) => {
      const label = names[en ? 1 : 0];
      return <Button key={index} size="icon" variant="ghost" className="paper-tag-swatch rounded-full"
        data-tag-tone={index} title={label} aria-label={label} aria-pressed={color === index} onClick={() => onSelect(index)}>
        {color === index && <Check size={14} aria-hidden="true" />}
      </Button>;
    })}
  </div>;
}
