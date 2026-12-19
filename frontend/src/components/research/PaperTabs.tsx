import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { FileText, Library, X } from "lucide-react";
import { navigate, withModernQuery } from "@/bridge/router";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";

type Tab = { id: string; title: string; project: string };
const sessionKey = "studio.reader.tabs";
const listeners = new Set<() => void>();

// The native host gives each workspace its own origin. Keep tab identity in
// this window only. Durable reading positions belong to the paper service.
function restore(): Tab[] {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(sessionKey) || "[]");
    if (!Array.isArray(parsed)) return [];
    const ids = new Set<string>();
    return parsed.filter(tab => {
      if (!tab || typeof tab.id !== "string" || !tab.id || ids.has(tab.id) ||
          typeof tab.title !== "string" || typeof tab.project !== "string") return false;
      ids.add(tab.id);
      return true;
    });
  } catch { return []; }
}
let currentTabs = restore();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function update(tabs: Tab[]) {
  currentTabs = tabs;
  try { sessionStorage.setItem(sessionKey, JSON.stringify(tabs)); } catch { /* In-memory navigation still works. */ }
  for (const notify of listeners) notify();
}
function paperRoute(tab: Tab) {
  return "/reader?paper=" + encodeURIComponent(tab.id) + (tab.project ? "&project=" + encodeURIComponent(tab.project) : "");
}
function libraryRoute(project: string) {
  return "/research?view=library" + (project ? "&project=" + encodeURIComponent(project) : "");
}

export function PaperTabs({ en, active, activeId, project = "", reader = false }: {
  en: boolean;
  activeId?: string;
  active?: { id: string; title?: string } | null;
  project?: string;
  reader?: boolean;
}) {
  const tabs = useSyncExternalStore(subscribe, () => currentTabs);
  const activeButton = useRef<HTMLButtonElement>(null);
  const id = activeId || active?.id;
  const loaded = !!id && active?.id === id;
  const title = active?.title;
  useLayoutEffect(() => {
    if (!id || !loaded) return;
    const old = currentTabs.find(t => t.id === id);
    const next = { id, title: title || old?.title || id, project };
    if (!old) update([...currentTabs, next]);
    else if (old.project !== project || old.title !== next.title) update(currentTabs.map(t => t.id === id ? next : t));
  }, [id, title, project, loaded]);
  useLayoutEffect(() => {
    activeButton.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [id, tabs]);

  function close(tab: Tab, index: number) {
    const remove = () => {
      update(currentTabs.filter(t => t.id !== tab.id));
      requestAnimationFrame(() => {
        const controls = document.querySelectorAll<HTMLButtonElement>("[data-paper-tab] button:first-child");
        (controls[Math.min(index, controls.length - 1)] ?? document.getElementById("main-content"))?.focus();
      });
    };
    if (tab.id !== id) { remove(); return; }
    const neighbor = tabs[index + 1] ?? tabs[index - 1];
    // A dirty annotation can veto the route change. Remove the tab only
    // after a successful navigation, including a later approved retry.
    navigate(neighbor ? paperRoute(neighbor) : libraryRoute(project), { replace: true, onCommit: remove });
  }

  if (!reader && !tabs.length) return null;
  const back = en ? "Back to library" : "返回文献库";
  return <>
    {reader && <a href={withModernQuery(libraryRoute(project))} aria-label={back} title={back}
      className={buttonVariants({ variant: "ghost", size: "sm", className: "shrink-0" })}>
      <Library size={16} /><span className="max-[999px]:sr-only">{en ? "Library" : "文献库"}</span>
    </a>}
    <nav aria-label={en ? "Open papers" : "已打开的论文"} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1 [scrollbar-width:none]">
      {tabs.map((tab, index) => {
        const selected = tab.id === id;
        const label = (en ? "Close tab · " : "关闭标签 · ") + tab.title;
        return <div key={tab.id} data-paper-tab={tab.id} className={cn(
          "flex h-8 max-w-[248px] min-w-[108px] flex-[1_1_228px] items-center gap-1 rounded-[7px] border py-0.5 pr-1 pl-2",
          selected ? "border-line bg-subtle text-ink-strong" : "border-transparent text-ink-muted hover:bg-hover"
        )}>
          <button type="button" ref={selected ? activeButton : undefined}
            aria-current={selected ? "page" : undefined} title={tab.title}
            onClick={() => { if (!selected) navigate(paperRoute(tab)); }}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-[13px] aria-[current=page]:font-semibold">
            <FileText size={14} className={cn("shrink-0", selected && "text-accent")} aria-hidden="true" />
            <span className="truncate">{tab.title}</span>
          </button>
          <Button size="icon" variant="ghost" className="size-5 shrink-0" title={label} aria-label={label} onClick={() => close(tab, index)}>
            <X size={13} aria-hidden="true" />
          </Button>
        </div>;
      })}
    </nav>
  </>;
}
