import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Check, LayoutGrid, Search, Star } from "lucide-react";
import { unconfirmedFavorite, workspaceModelFavorites, type FavoriteChange, type ModelFavorites } from "@/bridge/model-favorites";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { BrandMark } from "./ModelLogo";
import type { PickerGroup } from "./model-picker-options";

type Category = "all" | "favorites" | PickerGroup["key"];

export function ModelPickerMenu({ groups, selectedId, onSelect, input, favorites, en }: {
  groups: PickerGroup[];
  selectedId: string;
  onSelect: (id: string) => void;
  input: RefObject<HTMLInputElement | null>;
  favorites: ModelFavorites;
  en: boolean;
}) {
  const [filter, setFilter] = useState<Category>("all");
  const [query, setQuery] = useState("");
  const [stars, setStars] = useState<Set<string>>();
  const [failed, setFailed] = useState<"load" | FavoriteChange>();
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const results = useRef<HTMLDivElement>(null);
  const restore = useRef<number | null>(null);
  const active = filter === "favorites" || groups.some(group => group.key === filter) ? filter : "all";
  // Size against the entire catalog so filtering does not move the menu or
  // the search field under the pointer. Allow space for the two shortcuts.
  const slots = Math.max(groups.length + 2, groups.reduce((count, group) => count + group.items.length, 0));
  const words = query.trim().toLowerCase().split(/\s+/);
  const available = (id: string) => groups.some(group => group.items.some(item => item.id === id));
  const rows = groups.flatMap(group => active === "all" || active === "favorites" || active === group.key
    ? group.items : []).filter(entry => {
      if (active === "favorites" && !stars?.has(entry.id)) return false;
      const text = [entry.vendor, entry.name, entry.route, entry.id].join(" ").toLowerCase();
      return words.every(word => text.includes(word));
    });

  useEffect(() => {
    let cancelled = false;
    void favorites().then(ids => {
      if (cancelled) return;
      const next = new Set(ids);
      setStars(next);
      if (favorites === workspaceModelFavorites) setFailed(unconfirmedFavorite(next, available));
    }).catch(() => {
      if (!cancelled) setFailed("load");
    });
    return () => { cancelled = true; };
  }, [favorites, attempt]);

  useLayoutEffect(() => {
    if (results.current) results.current.scrollTop = 0;
  }, [active, query]);

  // Removing the focused favorite removes its whole row. Move to a surviving
  // star or to search, without stealing focus from a user who moved on.
  useLayoutEffect(() => {
    const index = restore.current;
    if (index === null) return;
    restore.current = null;
    const buttons = results.current?.querySelectorAll<HTMLButtonElement>("[data-model-star]");
    (buttons?.[index] ?? buttons?.[index - 1] ?? input.current)?.focus();
  }, [stars, input]);

  async function save(change: FavoriteChange) {
    if (!stars || saving) return;
    setSaving(true);
    setFailed(undefined);
    try {
      const ids = new Set(await favorites(change));
      if (favorites === workspaceModelFavorites) setFailed(unconfirmedFavorite(ids, available));
      const focused = results.current?.querySelector<HTMLButtonElement>("[data-model-star]:focus");
      if (focused && focused.dataset.modelStar === change.model_id && !ids.has(change.model_id) &&
        results.current?.dataset.category === "favorites") {
        restore.current = Array.from(results.current.querySelectorAll("[data-model-star]")).indexOf(focused);
      }
      setStars(ids);
    } catch {
      setFailed(change);
    } finally {
      setSaving(false);
    }
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    const target = event.target as HTMLElement;
    if (target === input.current && event.key === "Enter") {
      event.preventDefault();
      if (rows.length) onSelect(rows[0].id);
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const nav = target.closest("nav");
    if (!nav && target !== input.current && !results.current?.contains(target)) return;
    const buttons = nav ? nav.querySelectorAll("button") :
      results.current?.querySelectorAll<HTMLButtonElement>(target.hasAttribute("data-model-star")
        ? "[data-model-star]" : "[data-model-choice]");
    if (!buttons?.length) return;
    event.preventDefault();
    const index = Array.from(buttons).indexOf(target as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? index + 1 : index === -1 ? buttons.length - 1 : index - 1;
    (buttons[next] ?? input.current)?.focus();
  }

  const category = (id: Category, name: string, icon: React.ReactNode) =>
    <Button key={id} variant="ghost" title={name} aria-pressed={active === id} onClick={() => {
      setFilter(id);
      input.current?.focus();
    }} className={cn("h-auto min-h-[34px] w-full justify-start gap-2 px-2 py-1 font-normal text-ink",
      active === id && "bg-accent-soft font-semibold text-accent hover:bg-accent-soft hover:text-accent")}>
      <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center">{icon}</span>
      <span className="min-w-0 whitespace-normal text-left [overflow-wrap:anywhere]">{name}</span>
    </Button>;

  const loading = !stars && failed !== "load";
  const failedModel = failed && failed !== "load" ? groups.flatMap(group => group.items).find(entry => entry.id === failed.model_id) : undefined;
  return <div data-model-picker="" onKeyDown={navigate} className="flex min-h-0 min-w-0 flex-col">
    <label className="flex min-w-0 shrink-0 items-center gap-2 border-b border-line px-4 text-ink-muted focus-within:border-accent">
      <Search size={15} className="shrink-0" aria-hidden="true" />
      <input type="search" ref={input} value={query} onChange={event => setQuery(event.target.value)}
        aria-label={en ? "Search models and sources" : "搜索模型和来源"}
        placeholder={en ? "Search models or sources…" : "搜索模型或来源…"}
        className="h-10 w-full min-w-0 border-0 bg-transparent text-sm text-ink-strong placeholder:text-ink-muted focus-visible:outline-none" />
    </label>
    <div className="grid min-h-0 grid-cols-[140px_minmax(0,1fr)] max-[520px]:grid-cols-[112px_minmax(0,1fr)]"
      style={{ height: Math.min(310, 36 * slots + 26) }}>
      <nav aria-label={en ? "Model categories" : "模型分类"} className="min-h-0 space-y-0.5 overflow-y-auto overscroll-contain border-r border-line p-1.5">
        {category("all", en ? "All models" : "全部模型", <LayoutGrid aria-hidden="true" size={16} />)}
        {category("favorites", en ? "Favorites" : "收藏", <Star aria-hidden="true" size={16} />)}
        <div className="mx-2 my-1.5 border-t border-line" />
        {groups.map(group => category(group.key, group.label, <BrandMark mark={group.mark} />))}
      </nav>
      <div ref={results} role="group" data-category={active} aria-label={en ? "Available models" : "可用模型"}
        className="min-h-0 min-w-0 overflow-y-auto overscroll-contain p-1.5">
        {!rows.length && !(active === "favorites" && failed === "load") &&
          <p role="status" className="grid h-full place-items-center px-2 text-center text-sm text-ink-muted">
            {active === "favorites" && loading ? (en ? "Loading favorites…" : "正在加载收藏…")
              : active === "favorites" && !query.trim() ? (en ? "No favorites available" : "暂无可用收藏")
              : (en ? "No matching models" : "未找到匹配模型")}
          </p>}
        {rows.map(entry => {
          const current = selectedId === entry.id;
          const starred = !!stars?.has(entry.id);
          const title = [entry.name, entry.route].filter(Boolean).join(" · ");
          const action = starred ? (en ? "Remove from favorites" : "取消收藏") : (en ? "Add to favorites" : "收藏");
          return <div key={entry.id} className="flex min-w-0 items-center rounded-[7px] hover:bg-hover focus-within:bg-hover">
            <Button variant="ghost" data-model-choice={entry.id} aria-pressed={current} title={title}
              onClick={() => onSelect(entry.id)}
              className="h-auto min-h-9 min-w-0 flex-1 justify-start gap-2 px-2 py-1 font-normal text-ink hover:bg-transparent">
              <span className="flex min-w-0 flex-1 items-center gap-x-2 max-[520px]:flex-col max-[520px]:items-start">
                <span className="max-w-full min-w-0 flex-1 truncate text-left max-[520px]:flex-none">{entry.name}</span>
                {entry.route && <span dir="rtl" className="max-w-[48%] min-w-0 truncate text-left text-[length:var(--text-xs)] text-ink-muted max-[520px]:max-w-full"><bdi dir="auto">{entry.route}</bdi></span>}
              </span>
              <span className="size-3.5 shrink-0">{current && <Check size={14} aria-hidden="true" className="text-accent" />}</span>
            </Button>
            <Button data-model-star={entry.id} variant="ghost" size="icon" title={action}
              aria-label={`${en ? "Favorite" : "收藏"} ${title}`} aria-pressed={starred}
              aria-disabled={!stars || saving} onClick={() => void save({ model_id: entry.id, favorite: !starred })}
              className={cn("shrink-0 hover:text-warning", starred && "text-warning")}>
              <Star size={15} strokeWidth={1.65} aria-hidden="true" fill={starred ? "currentColor" : "none"} />
            </Button>
          </div>;
        })}
      </div>
    </div>
    {failed && (failed === "load" || failedModel) && <div role="alert" className="flex shrink-0 items-center justify-between gap-2 border-t border-line px-3 py-1 text-xs text-danger">
      <span className="min-w-0 truncate" title={failedModel?.route}>
        {failed === "load" ? (en ? "Could not load favorites" : "未能读取收藏")
          : [en ? "Could not save favorites" : "未能保存收藏", failedModel?.name, failedModel?.route].filter(Boolean).join(" · ")}
      </span>
      <Button variant="ghost" size="sm" onClick={() => {
        input.current?.focus();
        if (failed === "load") { setFailed(undefined); setAttempt(n => n + 1); }
        else void save(failed);
      }}>{en ? "Retry" : "重试"}</Button>
    </div>}
  </div>;
}
