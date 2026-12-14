import { useReorder } from "./useReorder";
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { Popover } from "@base-ui/react/popover";
import { Check, Funnel, Search, Tags, X } from "lucide-react";
import type { ResearchPaper } from "@/bridge/research-api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { statuses, type PaperRow } from "./libraryDisplay";
import { PaperTag, tagKey } from "./PaperTag";

const modes = {
  one: ["单选标签", "Single tag"],
  any: ["包含任一标签", "Any selected tag"],
  all: ["包含全部标签", "All selected tags"],
  exclude: ["排除所选标签", "Exclude selected tags"],
  none: ["无标签", "Untagged"],
} as const;

export interface LibraryFilter {
  mode: keyof typeof modes;
  tags: string[];
  status: string;
  year: string;
  venue: string;
  query: string;
}

export function emptyLibraryFilter(): LibraryFilter {
  return { mode: "one", tags: [], status: "", year: "", venue: "", query: "" };
}

export function hasLibraryFilter({ mode, tags, status, year, venue, query }: LibraryFilter) {
  return mode !== "one" || !!(tags.length || status || year || venue || query.trim());
}

// An edit can remove the last occurrence of a tag. Keep valid conditions even
// when their intersection has no results, and retain identity when unchanged.
export function normalizeLibraryFilter(filter: LibraryFilter, papers: ResearchPaper[]): LibraryFilter {
  const tags = filter.tags.filter(tag => papers.some(paper => paper.tags?.includes(tag)));
  const year = filter.year && papers.some(paper => String(paper.year) === filter.year) ? filter.year : "";
  const venue = filter.venue && papers.some(paper => paper.venue === filter.venue) ? filter.venue : "";
  if (tags.length === filter.tags.length && year === filter.year && venue === filter.venue) return filter;
  return { ...filter, tags, year, venue };
}

export function filterPapers(rows: PaperRow[], { mode, tags, status, year, venue, query }: LibraryFilter): PaperRow[] {
  const needle = query.trim().toLocaleLowerCase();
  return rows.filter(({ paper, values }) => {
    if (status && (paper.status || "unread") !== status) return false;
    if (year && String(paper.year) !== year) return false;
    if (venue && paper.venue !== venue) return false;
    if (mode === "none") {
      if (paper.tags?.length) return false;
    } else if (tags.length) {
      const matches = (tag: string) => paper.tags?.includes(tag);
      const matched = mode === "all" ? tags.every(matches) : tags.some(matches);
      if (mode === "exclude" ? matched : !matched) return false;
    }
    return !needle || [values.title, values.authors, values.year, values.venue, values.tags, values.identifier,
      values.projects, values.citekey, values.publisher, values.url].join(" ").toLocaleLowerCase().includes(needle);
  });
}

interface FilterProps {
  focusSearch?: Ref<() => void>;
  en: boolean;
  papers: ResearchPaper[];
  value: LibraryFilter;
  onChange: (next: LibraryFilter) => void;
  disabled: boolean;
  compact: boolean;
  count: number;
}

export function LibraryFilters({ en, papers, value, onChange, disabled, compact, count, focusSearch }: FilterProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  useImperativeHandle(focusSearch, () => () => {
    setOpen(true);
    search.current?.focus();
    search.current?.select();
  }, []);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  const { tags, years, venues } = useMemo(() => {
    const totals = new Map<string, number>();
    const years = new Set<string>();
    const venues = new Set<string>();
    for (const paper of papers) {
      for (const tag of new Set(paper.tags)) totals.set(tag, (totals.get(tag) ?? 0) + 1);
      if (paper.year) years.add(String(paper.year));
      if (paper.venue) venues.add(paper.venue);
    }
    const { compare } = new Intl.Collator(en ? "en" : "zh-CN", { numeric: true });
    return {
      tags: Array.from(totals).sort(([a], [b]) => compare(a, b)),
      years: Array.from(years).sort(compare).reverse(),
      venues: Array.from(venues).sort(compare),
    };
  }, [papers, en]);

  // Keep the same local ordering across compact/expanded layouts without
  // duplicating the workspace's tag names in browser preferences.
  const orderKey = "sci-station.library.tag-order";
  const [order, setOrder] = useState<number[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(orderKey) || "[]");
      return Array.isArray(saved) ? saved.filter(Number.isInteger) : [];
    } catch { return []; }
  });
  const ordered = useMemo(() => {
    const byKey = new Map(order.map((key, index) => [key, index]));
    const rank = new Map(tags.map(([name]) => [name, byKey.get(tagKey(name)) ?? order.length]));
    return tags.slice().sort(([a], [b]) => rank.get(a)! - rank.get(b)!);
  }, [tags, order]);
  const reorder = useReorder(ordered.map(([name]) => name), names => {
    // A project may only show some tags. Preserve the positions of the rest.
    const visible = new Set(names.map(tagKey));
    const previous = [...new Set([...order, ...visible])];
    let index = 0;
    const next = previous.map(key => visible.has(key) ? tagKey(names[index++]) : key);
    setOrder(next);
    try { localStorage.setItem(orderKey, JSON.stringify(next)); } catch { /* Keep this session's order. */ }
  }, "wrap");
  const lang = en ? 1 : 0;
  const active = hasLibraryFilter(value);
  const summary = [value.mode === "one" ? "" : modes[value.mode][lang],
    statuses[value.status as keyof typeof statuses]?.[lang], value.year, value.venue, value.query.trim()].filter(Boolean).join(" · ");
  const label = en ? "Filter papers" : "筛选文献";
  const triggerLabel = compact ? en ? "Tags and filters" : "标签与筛选" : label;
  const hint = [triggerLabel, summary, ...value.tags].filter(Boolean).join(" · ");

  function changeMode(mode: LibraryFilter["mode"]) {
    const tags = mode === "none" ? [] : mode === "one" ? value.tags.slice(0, 1) : value.tags;
    onChange({ ...value, mode, tags });
  }

  function toggle(name: string) {
    const mode = value.mode === "none" ? "one" : value.mode;
    const tags = value.tags.includes(name)
      ? value.tags.filter(tag => tag !== name)
      : mode === "one" ? [name] : [...value.tags, name];
    onChange({ ...value, mode, tags });
    if (compact && mode === "one") setOpen(false);
  }

  function clear() {
    onChange(emptyLibraryFilter());
    setOpen(false);
    trigger.current?.focus();
  }

  function cloud(inPanel: boolean) {
    return <div data-reorder-scroll className={cn("flex min-h-0 flex-wrap content-start items-start gap-x-1 gap-y-[5px] overflow-y-auto overscroll-contain py-[5px]",
      inPanel ? "max-h-[172px] px-1" : "px-3")}>
      {!tags.length && <span className="text-sm text-ink-muted">{en ? "No tags yet" : "暂无标签"}</span>}
      {ordered.map(([name, total]) => {
        const selected = value.tags.includes(name);
        return <Button key={name} data-reorder-item={name} {...reorder.bind(name)} aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight" variant="ghost" disabled={disabled} aria-pressed={selected} title={name}
          aria-label={en ? `${name}, ${total} ${total === 1 ? "paper" : "papers"}` : `${name}，${total} 篇`}
          className={cn("relative h-auto min-h-[24px] min-w-0 max-w-full cursor-grab touch-none select-none border-0 p-0 active:cursor-grabbing",
            reorder.dragging === name && "opacity-50", reorder.target === name && "ring-2 ring-accent")}
          onClick={() => toggle(name)}>
          <PaperTag name={name} className={selected ? "ring-1 ring-current" : undefined}>
            <small className="shrink-0 text-[max(11px,0.87em)] tabular-nums">{total}</small>
          </PaperTag>
          {selected && <Check aria-hidden="true" size={12} strokeWidth={3} className="absolute -top-1 -right-1 rounded-full bg-accent p-px text-accent-ink" />}
        </Button>;
      })}
    </div>;
  }

  function field(key: "mode" | "status" | "year" | "venue", name: string, options: [string, string][]) {
    return <label className="flex items-center justify-between gap-2">
      <span>{name}</span>
      <select className="settings-input h-8 w-[61%] shrink-0 truncate py-1 [font-size:inherit]" aria-label={name}
        value={value[key]} onChange={event => key === "mode"
          ? changeMode(event.target.value as LibraryFilter["mode"])
          : onChange({ ...value, [key]: event.target.value })}>
        {key !== "mode" && <option value="">{en ? "All" : "全部"}</option>}
        {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select>
    </label>;
  }

  return <Popover.Root open={open && !disabled} onOpenChange={setOpen}>
    <div className={cn("flex min-h-0 min-w-0", compact ? "justify-center" : "h-full flex-col py-1")}>
      <div className={cn("flex shrink-0 items-center gap-1", !compact && "pr-2.5 pl-3.5")}>
        {!compact && <>
          <h2 className="mr-auto text-sm font-semibold text-ink-muted">{en ? "Tags" : "标签"}</h2>
          {active && <Button variant="ghost" size="sm" className="px-1.5 text-accent" disabled={disabled}
            aria-label={en ? "Show all papers" : "显示全部文献"} onClick={clear}>{en ? "All" : "全部"}</Button>}
        </>}
        <Popover.Trigger ref={trigger} disabled={disabled} aria-label={triggerLabel} title={hint}
          render={<Button variant="ghost" size="icon" className={cn("shrink-0", !compact && "size-7", (active || open) && "bg-accent-soft text-accent")} />}>
          {compact ? <Tags aria-hidden="true" size={18} /> : <Funnel aria-hidden="true" size={16} />}
        </Popover.Trigger>
      </div>
      {!compact && <>
        {summary && <Button variant="ghost" size="sm" title={hint} onClick={() => trigger.current?.click()} disabled={disabled}
          className="mx-2.5 mt-1 h-auto min-h-[24px] shrink-0 justify-start bg-accent-soft px-1.5 text-accent">
          <span className="truncate">{summary}</span>
        </Button>}
        {cloud(false)}
      </>}
    </div>
    {open && !disabled && <Popover.Portal>
      <Popover.Positioner side="right" align="end" sideOffset={8} collisionAvoidance={{ side: "shift", align: "shift" }} className="z-40">
        <Popover.Popup data-library-search initialFocus={search} className="flex max-h-[min(calc(100vh-24px),var(--available-height))] w-[min(340px,calc(100vw-24px))] flex-col rounded-[10px] border border-line bg-elevated text-ink shadow-lg"
          style={{ fontSize: "calc(var(--library-font, 16px) - 1px)" }}>
          <div className="flex shrink-0 items-center justify-between px-4 pt-3">
            <Popover.Title className="font-semibold text-ink-strong">{label}</Popover.Title>
            <Popover.Close render={<Button variant="ghost" size="icon" />} aria-label={en ? "Close" : "关闭"}><X size={16} /></Popover.Close>
          </div>
          <div className="min-h-0 space-y-2.5 overflow-y-auto overscroll-contain px-4 pt-2 pb-3">
            <label className="relative block">
              <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-muted" size={14} />
              <input ref={search} type="search" className="settings-input h-8 w-full pl-8 [font-size:inherit]" value={value.query}
                aria-label={en ? "Search papers" : "搜索文献"} placeholder={en ? "Title, authors, tags, DOI…" : "标题、作者、标签、DOI…"}
                onChange={event => onChange({ ...value, query: event.target.value })} />
            </label>
            {field("mode", en ? "Match tags" : "标签匹配", Object.entries(modes).map(([id, text]) => [id, text[lang]]))}
            {value.mode !== "none" && cloud(true)}
            <div className="space-y-2.5 border-t border-line pt-3">
              {field("status", en ? "Reading status" : "阅读状态", Object.entries(statuses).map(([id, text]) => [id, text[lang]]))}
              {field("year", en ? "Year" : "发表年份", years.map(v => [v, v]))}
              {field("venue", en ? "Journal / Venue" : "期刊 / 会议", venues.map(v => [v, v]))}
            </div>
          </div>
          <div className="flex shrink-0 items-center justify-between border-t border-line px-4 py-3">
            <Button variant="ghost" onClick={clear}>{en ? "Clear filters" : "清除筛选"}</Button>
            <Popover.Close render={<Button variant="primary" />}>
              {en ? `View ${count} ${count === 1 ? "paper" : "papers"}` : `查看 ${count} 篇`}
            </Popover.Close>
          </div>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>}
  </Popover.Root>;
}
