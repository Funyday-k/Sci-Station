import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { navigate } from "@/bridge/router";
import type { ResearchPaper } from "@/bridge/research-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { PaneDivider } from "@/components/layout/PaneDivider";
import { LibraryLayout, usePaneSize } from "@/components/layout/libraryLayout";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { LibraryColumns } from "./LibraryColumns";
import { LibraryFilters, emptyLibraryFilter, filterPapers, hasLibraryFilter, normalizeLibraryFilter, type LibraryFilter } from "./LibraryFilters";
import { LibraryToolbar, type PaperAction } from "./LibraryToolbar";
import { displayKey, paperFields, readDisplay, sortRows, type Display } from "./libraryDisplay";
import { PaperGrid } from "./PaperGrid";
import { PaperInspector } from "./PaperInspector";

export type { PaperAction };

interface TableProps {
  en: boolean;
  papers: ResearchPaper[];
  projects: ResearchProject[];
  projectId: string;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onChange: (paper: ResearchPaper) => void;
  readerHref: (id: string) => string;
  onImport: () => void;
  onGraph: () => void;
  onAction: (action: PaperAction, records: ResearchPaper[], project?: string) => Promise<Set<string> | undefined>;
}

export function LibraryTable({ en, papers, projects, projectId, busy, onBusy, onAction, onChange, readerHref, onImport, onGraph }: TableProps) {
  const frame = useContext(LibraryLayout)!;
  const root = useRef<HTMLDivElement>(null);
  const [display, setDisplay] = useState(readDisplay);
  const [storageFailed, setStorageFailed] = useState(false);
  const [rawFilter, setFilter] = useState(emptyLibraryFilter);
  const [inspected, setInspected] = useState("");
  const [batch, setBatch] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [wide, setWide] = usePaneSize("studio.library-detail-width", 320);
  const [overlayWidth, setOverlayWidth] = usePaneSize("studio.library-drawer-width", 356);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawer = frame.available < frame.minList + 288;
  const open = drawer ? drawerOpen && !batch : frame.pinned;
  const maxWidth = Math.max(1, Math.min(456, drawer ? Math.floor(frame.available * 0.94) : frame.available - frame.minList - 8));
  const minWidth = Math.min(280, maxWidth);
  const width = Math.max(minWidth, Math.min(maxWidth, drawer ? overlayWidth : wide));
  useEffect(() => { if (!drawer) setDrawerOpen(false); }, [drawer]);

  // The keyed parent resets all transient state on a project change. A filter
  // remains valid even when a combination of multiple conditions matches zero.
  const filter = useMemo(() => normalizeLibraryFilter(rawFilter, papers), [rawFilter, papers]);
  useEffect(() => { if (filter !== rawFilter) setFilter(filter); }, [filter, rawFilter]);
  const filtered = hasLibraryFilter(filter);
  const tags = useMemo(() => Array.from(new Set(papers.flatMap(paper => paper.tags ?? [])))
    .sort(new Intl.Collator(en ? "en" : "zh-CN", { numeric: true }).compare), [papers, en]);
  const rows = useMemo(() => {
    const names = new Map(projects.map(project => [project.id, project.name]));
    return papers.map(paper => ({ paper, values: paperFields(paper, names, en) }));
  }, [papers, projects, en]);
  const matches = useMemo(() => filterPapers(rows, filter), [rows, filter]);
  const visible = useMemo(() => sortRows(matches, display, en), [matches, display, en]);
  const index = Math.max(0, visible.findIndex(row => row.paper.id === inspected));
  const current = visible[index];
  const active = current?.paper.id || "";
  // Preserve the inspected paper, including the initially highlighted row, when sorting.
  useEffect(() => { if (active !== inspected) setInspected(active); }, [active, inspected]);
  const picked = visible.filter(row => selected.has(row.paper.id)).map(row => row.paper);

  function changeDisplay(next: Display) {
    setDisplay(next);
    try {
      localStorage.setItem(displayKey, JSON.stringify(next));
      setStorageFailed(false);
    } catch { setStorageFailed(true); }
  }

  function applyFilter(next: LibraryFilter) {
    if (batch || busy) return;
    setFilter(next);
    setDrawerOpen(false);
  }

  function toggleInfo() {
    if (drawer) setDrawerOpen(!open);
    else frame.setPinned(!open);
    if (open) root.current?.querySelector<HTMLButtonElement>("[data-library-details]")?.focus();
  }

  function changeBatch(next: boolean, id?: string) {
    if (busy) return;
    setBatch(next);
    setSelected(new Set(id ? [id] : []));
    setDrawerOpen(false);
  }
  const wasBatch = useRef(false);
  useEffect(() => {
    if (wasBatch.current === batch) return;
    wasBatch.current = batch;
    root.current?.querySelector<HTMLElement>(batch ? "th input" : "[data-library-select]")?.focus({preventScroll:true});
  }, [batch]);

  async function apply(action: PaperAction, target?: string) {
    if (busy || !batch || !picked.length) return;
    const remaining = await onAction(action, picked, target);
    if (remaining) {
      setSelected(remaining);
      setBatch(remaining.size > 0);
    }
  }
  const filters = <LibraryFilters en={en} papers={papers} value={filter} onChange={applyFilter}
    count={visible.length} disabled={batch || busy} compact={frame.compact} />;
  const details = en ? "Paper details" : "文献信息";
  const close = en ? "Close paper details" : "收起文献信息";
  const split = <PaneDivider reverse controls="library-inspector" label={en ? "Resize paper details" : "调整文献信息栏宽度"}
    value={width} min={minWidth} max={maxWidth} initial={drawer ? 356 : 320} onResize={drawer ? setOverlayWidth : setWide} />;

  return <div ref={root} className="flex h-full min-h-0 min-w-0 flex-col bg-surface" style={{fontSize:"var(--library-font)"}}
    onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing ||
          !event.currentTarget.contains(event.target as Node) ||
          (event.target as Element).closest("input:not([type=checkbox]),select,textarea,[role=dialog]")) return;
      if (batch) changeBatch(false);
      else if (open) toggleInfo();
    }}>
    {frame.slot && createPortal(filters, frame.slot)}
    <LibraryToolbar en={en} projectId={projectId} projects={projects} count={visible.length} total={papers.length}
      busy={busy} batch={batch} selected={picked.map(row => row.id)} infoOpen={open} toggleInfo={toggleInfo}
      onGraph={onGraph} onSearch={frame.searchWorkspace} onImport={onImport} onBatch={changeBatch} onApply={apply}
      exportIds={filtered ? visible.map(row => row.paper.id) : undefined}
      compactFilter={!frame.slot ? filters : undefined}
      clearFilter={filtered && frame.compact ? () => applyFilter(emptyLibraryFilter()) : undefined} />
    {storageFailed && <p role="alert" className="text-warning">
      {en ? "Display changes apply to this view only. Local storage is unavailable." : "本地存储不可用，列表设置仅在当前页面生效。"}
    </p>}
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <section aria-label={en ? "Paper list" : "文献列表"} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {visible.length ? <PaperGrid key={JSON.stringify(filter)} en={en} rows={visible} display={display} onDisplay={changeDisplay}
          active={active} onInspect={(id, show) => {setInspected(id);if (drawer && show) setDrawerOpen(true)}}
          onOpen={id => navigate(readerHref(id))} batch={batch} selected={selected} onSelect={setSelected}
          onStartBatch={id => changeBatch(true,id)} busy={busy} /> :
          <div className="grid justify-items-center gap-3 p-8 text-center text-sm text-ink-muted">
            {busy ? (en ? "Loading…" : "正在加载…") : filtered
              ? <><p>{en ? "No matching papers found." : "未找到匹配的文献。"}</p>
                <Button onClick={() => applyFilter(emptyLibraryFilter())}>{en ? "Clear filters" : "清除筛选"}</Button></>
              : <><p>{en ? "Your library is empty. Import a paper or discover new ones." : "文献库暂空，可检索或导入文献。"}</p>
                <a className="text-accent hover:underline" href={"/lab?skill=discover"+(projectId?"&project="+encodeURIComponent(projectId):"")}>
                  {en ? "Discover literature →" : "前往文献发现 →"}</a></>}
          </div>}
      </section>
      {open && <div className={cn("flex min-h-0 shrink-0 bg-surface", drawer && "absolute inset-y-0 right-0 z-20 shadow-lg")}>
        {split}
        <aside id="library-inspector" aria-label={details} className="flex min-h-0 flex-col" style={{width}}>
          <div className="flex h-12 shrink-0 items-center gap-0.5 border-b border-line px-2">
            <h2 className="ml-1 flex-1 truncate font-semibold">{details}</h2>
            {current && <span className="truncate text-xs text-ink-muted tabular-nums">{index + 1} / {visible.length}</span>}
            {[-1,1].map(step => <Button key={step} size="icon" variant="ghost" disabled={busy || batch || !visible[index+step]}
              aria-label={step < 0 ? en ? "Previous paper" : "上一篇" : en ? "Next paper" : "下一篇"}
              onClick={() => setInspected(visible[index+step].paper.id)}>
              {step < 0 ? <ChevronUp size={17} /> : <ChevronDown size={17} />}</Button>)}
            <Button size="icon" variant="ghost" title={close} aria-label={close} onClick={toggleInfo}><X size={17} /></Button>
          </div>
          <div key={active} tabIndex={0} inert={batch} className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain", batch && "opacity-60")}>
            {current ? <PaperInspector en={en} row={current} reader={readerHref(active)} allTags={tags}
              busy={busy} onBusy={onBusy} onChange={onChange} onRemove={() => void onAction("remove", [current.paper])} />
              : <p className="p-4 text-sm text-ink-muted">{en ? "No paper selected." : "暂无文献。"}</p>}
          </div>
          <div inert={batch} className="flex shrink-0 justify-end border-t border-line px-2 py-1.5">
            <LibraryColumns en={en} display={display} onChange={changeDisplay} />
          </div>
        </aside>
      </div>}
    </div>
  </div>;
}
