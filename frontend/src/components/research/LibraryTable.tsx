import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp } from "lucide-react";
import { navigate } from "@/bridge/router";
import type { ResearchPaper } from "@/bridge/research-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { PaneDivider } from "@/components/layout/PaneDivider";
import { LibraryLayout, usePaneSize } from "@/components/layout/libraryLayout";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import type { PaperImportMode } from "./ImportPaperDialog";
import { useLibraryCommands } from "./useLibraryCommands";
import { LibraryColumns } from "./LibraryColumns";
import { LibraryFilters, emptyLibraryFilter, filterPapers, hasLibraryFilter, normalizeLibraryFilter, type LibraryFilter } from "./LibraryFilters";
import { LibraryToolbar, type PaperAction } from "./LibraryToolbar";
import { displayKey, paperFields, readDisplay, sortRows, type Display } from "./libraryDisplay";
import { PaperGrid, type RowSelection } from "./PaperGrid";
import type { PaperRowAction } from "./PaperRowMenu";
import { PaperMetadataDialog } from "./PaperMetadataDialog";
import { PaperOrganizationDialog, type PaperOrganizationPatch } from "./PaperOrganizationDialog";
import { ExportCitationsDialog } from "./ExportCitationsDialog";
import { useAnnotationDrafts } from "@/components/research/annotationDrafts";
import { PaperDetailsPane } from "./PaperDetailsPane";

export type { PaperAction };

const organizationActions = {
  addProjects: { mode: "projects", intent: "add" },
  removeProjects: { mode: "projects", intent: "remove" },
  addTags: { mode: "tags", intent: "add" },
  removeTags: { mode: "tags", intent: "remove" },
  manageTags: { mode: "tags", intent: "manage" },
} as const;
type Organization = typeof organizationActions[keyof typeof organizationActions];

interface ActionDialogs {
  metadata: { action: "editMetadata" | "updateSource"; paper: ResearchPaper } | null;
  organize: (Organization & { papers: ResearchPaper[] }) | null;
  export: ResearchPaper[] | null;
}

interface TableProps {
  en: boolean;
  papers: ResearchPaper[];
  projects: ResearchProject[];
  projectId: string;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onChange: (paper: ResearchPaper) => void;
  readerHref: (id: string) => string;
  onImport: (mode?: PaperImportMode) => void;
  onGraph: () => void;
  onAction: (action: PaperAction, records: ResearchPaper[], patch?: PaperOrganizationPatch) => Promise<Set<string> | undefined>;
}

export function LibraryTable({ en, papers, projects, projectId, busy, onBusy, onAction, onChange, readerHref, onImport, onGraph }: TableProps) {
  const { drafts, leaveDialog } = useAnnotationDrafts(en);
  const frame = useContext(LibraryLayout)!;
  const [display, setDisplay] = useState(readDisplay);
  const [storageFailed, setStorageFailed] = useState(false);
  const [rawFilter, setFilter] = useState(emptyLibraryFilter);
  const [inspected, setInspected] = useState("");
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  useEffect(() => { if (!frame.toolbarSlot) setAnchor(null); }, [frame.toolbarSlot]);
  const [annotationRequest, setAnnotationRequest] = useState(0);
  const [blocked, setBlocked] = useState<ResearchPaper | null>(null);
  const annotationRemovalMessage = en ? "Save or cancel this annotation before removing the paper." : "请先保存或取消这条批注，再移除文献。";
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const selectionAnchor = useRef("");
  const [metadata, setMetadata] = useState<ActionDialogs["metadata"]>(null);
  const [organize, setOrganize] = useState<ActionDialogs["organize"]>(null);
  const [exportPapers, setExportPapers] = useState<ActionDialogs["export"]>(null);
  const [wide, setWide] = usePaneSize("studio.library-detail-width", 320);
  const [overlayWidth, setOverlayWidth] = usePaneSize("studio.library-drawer-width", 356);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawer = frame.available < frame.minList + 288;
  const open = drawer ? drawerOpen : frame.pinned;
  const maxWidth = Math.max(1, Math.min(456, drawer ? Math.floor(frame.available * 0.94) : frame.available - frame.minList - 8));
  const minWidth = Math.min(280, maxWidth);
  const width = Math.max(minWidth, Math.min(maxWidth, drawer ? overlayWidth : wide));
  useEffect(() => { if (!drawer) setDrawerOpen(false); }, [drawer]);
  const pendingDrawer = useRef<number | undefined>(undefined);
  function cancelDrawer() {
    window.clearTimeout(pendingDrawer.current);
    pendingDrawer.current = undefined;
  }
  useEffect(() => cancelDrawer, [drawer, busy, rawFilter, width]);

  function inspect(id: string, show: boolean, clientX?: number) {
    cancelDrawer();
    setInspected(id);
    if (!drawer || !show || open) return;
    // Select immediately. Only delay the overlay when it would intercept
    // the second click on the same cell (including the divider's 8px).
    if (clientX !== undefined && clientX >= window.innerWidth - width - 8) {
      pendingDrawer.current = window.setTimeout(() => setDrawerOpen(true), 500);
    } else setDrawerOpen(true);
  }

  // The keyed parent resets all transient state on a project change. A filter
  // remains valid even when a combination of multiple conditions matches zero.
  const managingTags = organize?.mode === "tags" && organize.intent === "manage";
  // During a workspace tag rename, receipts arrive before the dialog can
  // confirm the new filter. Keep matching the old conditions in the meantime.
  const filter = useMemo(() => managingTags ? rawFilter : normalizeLibraryFilter(rawFilter, papers),
    [managingTags, rawFilter, papers]);
  useEffect(() => { if (filter !== rawFilter) setFilter(filter); }, [filter, rawFilter]);
  const filtered = hasLibraryFilter(filter);
  const tags = useMemo(() => Array.from(new Set(papers.flatMap(paper => paper.tags ?? [])))
    .sort(new Intl.Collator(en ? "en" : "zh-CN", { numeric: true }).compare), [papers, en]);
  const rows = useMemo(() => {
    const names = new Map(projects.map(project => [project.id, project.name]));
    return papers.map(paper => ({ paper, values: paperFields(paper, names, en) }));
  }, [papers, projects, en]);
  const matches = useMemo(() => filterPapers(rows, filter), [rows, filter]);
  const visible = useMemo(() => sortRows(matches, display, en, projectId), [matches, display, en, projectId]);
  const picked = useMemo(() => selection === null ? visible.slice(0, 1).map(row => row.paper)
    : visible.filter(row => selection.has(row.paper.id)).map(row => row.paper), [selection, visible]);
  const selected = useMemo(() => new Set(picked.map(paper => paper.id)), [picked]);
  const batch = picked.length > 1;
  const active = selected.has(inspected) ? inspected : picked.at(-1)?.id || "";
  const index = visible.findIndex(row => row.paper.id === active);
  const current = visible[index];

  useEffect(() => {
    // The tag manager can make a selected row temporarily disappear from
    // the old filter. Actions still use picked, which only contains visible rows.
    if (managingTags) return;
    if (selection === null ? selected.size > 0 : selected.size !== selection.size) setSelection(selected);
  }, [managingTags, selected, selection]);

  function selectRow(id: string, { extend, toggle, showDetails, clientX }: RowSelection) {
    const savedAnchor = visible.findIndex(row => row.paper.id === selectionAnchor.current);
    const start = savedAnchor < 0 ? index : savedAnchor;
    let next: Set<string>;
    if (extend && start !== -1) {
      selectionAnchor.current = visible[start].paper.id;
      const end = visible.findIndex(row => row.paper.id === id);
      const range = visible.slice(Math.min(start, end), Math.max(start, end) + 1).map(row => row.paper.id);
      next = new Set(toggle ? [...selected, ...range] : range);
    } else {
      selectionAnchor.current = id;
      next = toggle ? new Set(selected) : new Set();
      if (!toggle || !next.delete(id)) next.add(id);
    }
    setSelection(next);
    inspect(id, showDetails, clientX);
  }

  function selectOne(id: string, showDetails = false) {
    selectRow(id, { extend: false, toggle: false, showDetails });
  }

  function changeDisplay(next: Display) {
    setDisplay(next);
    try {
      localStorage.setItem(displayKey, JSON.stringify(next));
      setStorageFailed(false);
    } catch { setStorageFailed(true); }
  }

  function applyFilter(next: LibraryFilter) {
    if (busy) return;
    setAnchor(null);
    setFilter(next);
    setDrawerOpen(false);
  }

  function showInfo() {
    cancelDrawer();
    if (drawer) setDrawerOpen(true);
    else if (!frame.pinned) frame.setPinned(true);
  }

  function customizeColumns(event: React.SyntheticEvent) {
    const header = (event.target as Element).closest<HTMLElement>("thead th[data-reorder-item]");
    if (busy || !header) return;
    event.preventDefault();
    setAnchor(header);
  }

  function toggleInfo() {
    cancelDrawer();
    setAnchor(null);
    setAnnotationRequest(0);
    if (drawer) setDrawerOpen(!open);
    else frame.setPinned(!open);
    if (open) frame.toolbarSlot?.querySelector<HTMLButtonElement>("[data-library-details]")?.focus();
  }

  function runAction(action: PaperAction, records: ResearchPaper[], patch?: PaperOrganizationPatch) {
    if (busy || !records.length) return;
    const leavesLibrary = action === "remove" ||
      (action === "organizeProjects" && projectId && patch?.remove.includes(projectId));
    if (leavesLibrary) {
      const unsaved = records.find(paper =>
        (action === "remove" || paper.project_ids?.includes(projectId)) && hasPendingAnnotation(paper.id));
      if (unsaved) {
        setBlocked(unsaved);
        return;
      }
    }
    return onAction(action, records, patch);
  }

  function hasPendingAnnotation(id: string) {
    return drafts.isDirty(id) || drafts.read(id).saving;
  }

  function reviewMetadataWrite(paper: ResearchPaper, changes: Record<string, unknown>) {
    const memberships = changes.project_ids;
    if (projectId && Array.isArray(memberships) && !memberships.includes(projectId) && hasPendingAnnotation(paper.id)) {
      return annotationRemovalMessage;
    }
  }

  function finishTagRename({ from, to }: NonNullable<PaperOrganizationPatch["rename"]>, sourceRemains: boolean) {
    if (sourceRemains) return;
    setFilter(current => ({
      ...current,
      tags: [...new Set(current.tags.map(tag => tag === from ? to : tag))],
    }));
  }

  async function applyOrganization(patch: PaperOrganizationPatch, records: ResearchPaper[]) {
    return runAction(organize?.mode === "tags" ? "organizeTags" : "organizeProjects", records, patch);
  }

  function paperAction(action: PaperRowAction, records: ResearchPaper[]) {
    if (busy || !records.length) return;
    const [paper] = records;
    if (action === "read" || action === "remove") {
      void runAction(action, records);
    } else if (action === "export") {
      setExportPapers(records);
    } else if (action === "editMetadata" || action === "updateSource") {
      setMetadata({ action, paper });
    } else if (action === "inspect" || action === "annotate") {
      selectOne(paper.id);
      showInfo();
      setAnnotationRequest(previous => action === "annotate" ? previous + 1 : 0);
    } else {
      setOrganize({ ...organizationActions[action], papers: records });
    }
  }

  function openReader(id: string) {
    cancelDrawer();
    navigate(readerHref(id));
  }

  const { focusSearch, status } = useLibraryCommands({
    en, busy, projectId, papers: picked,
    onImport, onInspect: toggleInfo, onOpen: openReader,
    onRemove: () => { void runAction("remove", picked); },
    onFindStep: step => {
      if (!visible.length) return;
      const next = index < 0 ? (step > 0 ? 0 : visible.length - 1) : (index + step + visible.length) % visible.length;
      selectOne(visible[next].paper.id);
    },
  });
  const filters = <LibraryFilters en={en} papers={papers} focusSearch={focusSearch} value={filter} onChange={applyFilter}
    count={visible.length} disabled={busy} compact={frame.compact || !frame.slot} />;
  const split = <PaneDivider reverse controls="library-inspector" label={en ? "Resize paper details" : "调整文献信息栏宽度"}
    value={width} min={minWidth} max={maxWidth} initial={drawer ? 356 : 320} onResize={drawer ? setOverlayWidth : setWide} />;

  return <div className="flex h-full min-h-0 min-w-0 flex-col bg-surface" style={{fontSize:"var(--library-font)"}}
    onContextMenuCapture={cancelDrawer}
    onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing ||
          !(event.currentTarget.contains(event.target as Node) || frame.toolbarSlot?.contains(event.target as Node)) ||
          (event.target as Element).closest("input:not([type=checkbox]),select,textarea,[role=dialog]")) return;
      cancelDrawer();
      // A pointer-opened popover can leave focus on its trigger in WebKit.
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      if (open) toggleInfo();
    }}>
    {anchor && frame.toolbarSlot && <LibraryColumns en={en} display={display} onChange={changeDisplay}
      anchor={anchor} open onOpenChange={open => { if (!open) setAnchor(null); }} />}
    {status}
    {leaveDialog}
    {metadata && <PaperMetadataDialog key={metadata.paper.id} {...metadata} en={en} projects={projects}
      onChange={onChange} onClose={() => setMetadata(null)} onBeforeSave={reviewMetadataWrite} />}
    {organize && <PaperOrganizationDialog {...organize} en={en} allTags={tags} projects={projects} busy={busy}
      onOpenChange={next => { if (!next) setOrganize(null); }}
      onApply={applyOrganization} onRenameComplete={finishTagRename} />}
    {exportPapers && <ExportCitationsDialog en={en} papers={exportPapers} open
      onOpenChange={next => { if (!next) setExportPapers(null); }} />}
    {blocked && <Dialog open onOpenChange={open => { if (!open) setBlocked(null); }}>
      <DialogContent title={en ? "Unsaved annotation" : "有未保存的批注"} closeLabel={en ? "Close" : "关闭"}
        footer={<>
          <DialogClose render={<Button>{en ? "Cancel" : "取消"}</Button>} />
          <Button variant="primary" onClick={() => {
            setOrganize(null);
            selectOne(blocked.id);
            showInfo();
            setAnnotationRequest(n => n + 1);
            setBlocked(null);
          }}>{en ? "View annotation" : "查看批注"}</Button>
        </>}>
        <p className="break-words">{blocked.title || blocked.id}</p>
        {annotationRemovalMessage}
      </DialogContent>
    </Dialog>}
    {frame.slot && createPortal(filters, frame.slot)}
    <LibraryToolbar en={en} projectId={projectId} count={visible.length} total={papers.length}
      busy={busy} selectedCount={picked.length} infoOpen={open} toggleInfo={toggleInfo}
      onGraph={onGraph} onImport={() => onImport()}
      exportIds={filtered ? visible.map(row => row.paper.id) : undefined}
      compactFilter={!frame.slot ? filters : undefined}
      clearFilter={filtered && frame.compact ? () => applyFilter(emptyLibraryFilter()) : undefined} />
    {storageFailed && <p role="alert" className="text-warning">
      {en ? "Display changes apply to this view only. Local storage is unavailable." : "本地存储不可用，列表设置仅在当前页面生效。"}
    </p>}
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <section aria-label={en ? "Paper list" : "文献列表"} onContextMenu={customizeColumns}
        onKeyDown={e => {
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) customizeColumns(e);
          if (e.defaultPrevented || e.nativeEvent.isComposing || e.altKey || e.shiftKey || busy ||
              e.key.toLowerCase() !== "a" || e.ctrlKey === e.metaKey ||
              !(e.target instanceof HTMLTableRowElement) || !e.target.dataset.paperId) return;
          e.preventDefault();
          cancelDrawer();
          setSelection(new Set(visible.map(row => row.paper.id)));
          selectionAnchor.current = e.target.dataset.paperId;
          setInspected(e.target.dataset.paperId);
        }}
        className="flex min-h-0 min-w-0 flex-1 flex-col">
        {visible.length ? <PaperGrid key={JSON.stringify(filter)} en={en} rows={visible} display={display} onDisplay={changeDisplay}
          active={active} selected={selected} onSelect={selectRow} onOpen={openReader} busy={busy}
          onContextTarget={id => { if (!selected.has(id)) selectOne(id); }} onPaperAction={paperAction} /> :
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
        <PaperDetailsPane en={en} width={width} batch={batch} empty={!visible.length} selectionCount={picked.length} annotationRequest={annotationRequest}
          record={!batch && current ? { en, projects, row: current, reader: readerHref(active), allTags: tags, drafts, busy, onBusy, onChange,
            onBeforeMetadataSave: reviewMetadataWrite,
            onPage: (page, mark) => navigate(readerHref(active) + "&page=" + page +
              (mark?.id ? "&annotation=" + encodeURIComponent(mark.id) : "")) } : undefined}
          navigation={current && !batch && visible.length > 1 && <>
            <span className="truncate text-xs max-[1150px]:hidden text-ink-muted tabular-nums">{index + 1} / {visible.length}</span>
            {[-1,1].map(step => <Button key={step} size="icon" variant="ghost" disabled={busy || !visible[index + step]}
              aria-label={step < 0 ? en ? "Previous paper" : "上一篇" : en ? "Next paper" : "下一篇"}
              onClick={() => selectOne(visible[index + step].paper.id)}>
              {step < 0 ? <ChevronUp size={17} /> : <ChevronDown size={17} />}</Button>)}
          </>} />
      </div>}
    </div>
  </div>;
}
