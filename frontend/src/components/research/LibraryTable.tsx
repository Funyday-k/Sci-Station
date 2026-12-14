import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Download, Search } from "lucide-react";
import { navigate } from "@/bridge/router";
import type { ResearchPaper } from "@/bridge/research-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { LibraryColumns } from "./LibraryColumns";
import { displayKey, displayValue, fieldName, paperFields, readDisplay, sortRows, statuses, type Display } from "./libraryDisplay";
import { PaperInspector } from "./PaperInspector";

interface TableProps {
  en: boolean;
  papers: ResearchPaper[];
  projects: ResearchProject[];
  projectId: string;
  selected: Set<string>;
  onSelect: (next: Set<string>) => void;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onRemove: (paper: ResearchPaper) => void;
  onChange: (paper: ResearchPaper) => void;
  readerHref: (id: string) => string;
  children?: ReactNode;
}

export function LibraryTable({ en, papers, projects, projectId, selected, onSelect, busy, onBusy, onRemove,
  onChange, readerHref, children }: TableProps) {
  const [display, setDisplay] = useState(readDisplay);
  const [storageFailed, setStorageFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [status, setStatus] = useState("");
  const [inspected, setInspected] = useState("");
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const pendingOpen = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(pendingOpen.current), []);

  const tags = useMemo(() => Array.from(new Set(papers.flatMap(paper => paper.tags ?? [])))
    .sort(new Intl.Collator(en ? "en" : "zh-CN", { numeric: true }).compare), [papers, en]);
  const rows = useMemo(() => {
    const names = new Map(projects.map(project => [project.id, project.name]));
    return papers.map(paper => ({ paper, values: paperFields(paper, names, en) }));
  }, [papers, projects, en]);
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return sortRows(rows.filter(({ paper, values }) => {
      if (tag && !paper.tags?.includes(tag)) return false;
      if (status && (paper.status || "unread") !== status) return false;
      return !needle || [values.title, values.authors, values.year, values.venue, values.tags, values.identifier,
        values.projects, values.citekey, values.publisher, values.url].join(" ").toLocaleLowerCase().includes(needle);
    }), display, en);
  }, [rows, query, tag, status, display, en]);

  const current = inspectorOpen && visible.find(({ paper }) => paper.id === inspected);
  // Highlight immediately, but keep the first pointer target in place for a possible
  // double-click. Keyboard navigation and switching an open inspector need no delay.
  function inspect(id: string, pointer = false) {
    window.clearTimeout(pendingOpen.current);
    setInspected(id);
    if (pointer && !current) {
      setInspectorOpen(false);
      pendingOpen.current = window.setTimeout(() => setInspectorOpen(true), 400);
    } else setInspectorOpen(!!id);
  }

  const visibleSelected = visible.filter(({ paper }) => selected.has(paper.id)).length;
  const columns = display.columns.filter(column => column.visible);
  // A user-sized column stays exact. Give surplus space to the widest automatic
  // column (normally the title) rather than stretching all configured columns.
  const fluid = columns.filter(c => !c.fixed).sort((a, b) => b.width - a.width)[0];
  const tableWidth = 36 + columns.reduce((sum, column) => sum + column.width, 0);
  const height = { compact: "h-8", standard: "h-10", relaxed: "h-12" }[display.density];

  function changeDisplay(next: Display) {
    setDisplay(next);
    try {
      localStorage.setItem(displayKey, JSON.stringify(next));
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }

  function select(ids: string[], checked: boolean) {
    const next = new Set(selected);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    onSelect(next);
  }

  return <div className="@container space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <label className="relative min-w-0 flex-[1_1_180px]">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-muted" size={14} aria-hidden="true" />
        <input type="search" className="settings-input h-8 w-full pl-8" value={query} onChange={event => setQuery(event.target.value)}
          placeholder={en ? "Search title, authors, tags, DOI…" : "搜索标题、作者、标签、DOI…"}
          aria-label={en ? "Search papers" : "搜索文献"} />
      </label>
      <select className="settings-input h-8 max-w-[154px] truncate" aria-label={en ? "Filter by tag" : "按标签筛选"}
        value={tag} onChange={event => setTag(event.target.value)}>
        <option value="">{en ? "All tags" : "全部标签"}</option>
        {tag && !tags.includes(tag) && <option value={tag}>{tag}</option>}
        {tags.map(name => <option key={name} value={name}>{name}</option>)}
      </select>
      <select className="settings-input h-8" aria-label={en ? "Filter by status" : "按阅读状态筛选"}
        value={status} onChange={event => setStatus(event.target.value)}>
        <option value="">{en ? "All statuses" : "全部状态"}</option>
        {Object.entries(statuses).map(([key, labels]) => <option key={key} value={key}>{labels[en ? 1 : 0]}</option>)}
      </select>
      <LibraryColumns en={en} display={display} onChange={changeDisplay} />
      <a className={buttonVariants()} download={projectId ? "project.bib" : "library.bib"}
        href={`/api/research/papers/bibtex${projectId ? "?" + new URLSearchParams({ project: projectId }) : ""}`}>
        <Download aria-hidden="true" size={14} />
        {projectId ? en ? "Project BibTeX" : "项目 BibTeX" : en ? "All BibTeX" : "全部 BibTeX"}
      </a>
      <span className="text-xs text-ink-muted tabular-nums">{visible.length} / {papers.length}</span>
    </div>
    {storageFailed && <p role="alert" className="text-warning">
      {en ? "Display changes apply to this view only. Local storage is unavailable." : "本地存储不可用，列表设置仅在当前页面生效。"}
    </p>}
    {children}
    {visible.length ? <div className={cn("relative grid min-w-0 grid-cols-1 gap-3",
      current && "@min-[600px]:grid-cols-[minmax(0,1fr)_clamp(270px,30%,360px)]")}>
      <div className="min-w-0 overflow-auto overscroll-contain rounded-[10px] border border-line bg-elevated shadow-xs max-h-[max(240px,calc(100vh-265px))]">
        <table aria-label={en ? "Papers" : "论文列表"} className="w-full table-fixed border-separate border-spacing-0 text-left text-[13px]"
          style={{ minWidth: tableWidth, width: fluid ? "100%" : tableWidth }}>
          <colgroup>
            <col style={{ width: 36 }} />
            {columns.map(column => <col key={column.id} style={{ width: column === fluid ? undefined : column.width }} />)}
          </colgroup>
          <thead className="sticky top-0 z-10 bg-subtle text-xs font-semibold text-ink-muted">
            <tr>
              <th className="border-b border-line text-center">
                <input type="checkbox" data-checkbox-role="selection" disabled={busy}
                  aria-label={en ? "Select all visible papers" : "全选可见文献"}
                  checked={visibleSelected === visible.length}
                  ref={el => { if (el) el.indeterminate = visibleSelected > 0 && visibleSelected < visible.length; }}
                  onChange={event => select(visible.map(row => row.paper.id), event.target.checked)} />
              </th>
              {columns.map(({ id, label }) => {
                const name = label.trim() || fieldName(id, en);
                const sorted = display.sort === id;
                return <th key={id} aria-sort={sorted ? display.ascending ? "ascending" : "descending" : undefined}
                  className="border-b border-line">
                  <button type="button" title={name} onClick={() => changeDisplay({ ...display, sort: id, ascending: !sorted || !display.ascending })}
                    className="flex h-9 w-full cursor-pointer items-center gap-1 px-2 hover:bg-hover hover:text-ink-strong">
                    <span className="truncate">{name}</span>
                    {sorted && (display.ascending ? <ArrowUp aria-hidden="true" size={12} /> : <ArrowDown aria-hidden="true" size={12} />)}
                  </button>
                </th>;
              })}
            </tr>
          </thead>
          <tbody>{visible.map(({ paper, values }, index) => (
            <tr key={paper.id} tabIndex={0} aria-selected={inspected === paper.id}
              className={cn("cursor-pointer hover:bg-subtle focus-visible:-outline-offset-2", height,
                inspected === paper.id && "bg-accent-soft hover:bg-accent-soft")}
              onClick={event => inspect(paper.id, event.detail > 0)}
              onDoubleClick={() => {
                window.clearTimeout(pendingOpen.current);
                navigate(readerHref(paper.id));
              }}
              onKeyDown={event => {
                if (event.currentTarget !== event.target || event.ctrlKey || event.metaKey ||
                  event.altKey || event.nativeEvent.isComposing) return;
                if (event.key === "Escape") inspect("");
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  inspect(paper.id);
                }
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const next = index + (event.key === "ArrowDown" ? 1 : -1);
                  if (!visible[next]) return;
                  inspect(visible[next].paper.id);
                  const sibling = event.key === "ArrowDown" ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
                  if (sibling instanceof HTMLElement) sibling.focus();
                }
              }}>
              <td className="border-b border-line text-center" onClick={event => event.stopPropagation()}
                onDoubleClick={event => event.stopPropagation()}>
                <input type="checkbox" data-checkbox-role="selection" disabled={busy} checked={selected.has(paper.id)}
                  aria-label={values.title} onChange={event => select([paper.id], event.target.checked)} />
              </td>
              {columns.map(({ id }) => {
                const value = displayValue({ paper, values }, id, en);
                return <td key={id} className={cn("border-b border-line px-2",
                  id === "title" ? "font-medium text-ink-strong" : "text-ink-muted")}>
                  <span className="block truncate" title={value}>{value}</span>
                </td>;
              })}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {current && <PaperInspector key={current.paper.id} en={en} row={current} reader={readerHref(current.paper.id)} allTags={tags}
        onClose={() => inspect("")} busy={busy} onBusy={onBusy} onChange={onChange} onRemove={() => onRemove(current.paper)} />}
    </div> : <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-dashed border-button-line px-4 py-3 text-[13px] text-ink-muted">
      {query || tag || status
        ? <span>{en ? "No matching papers found." : "未找到匹配的文献。"}</span>
        : <><span>{en ? "Your library is empty. Import a paper or discover new ones." : "文献库暂空，可检索或导入文献。"}</span>
          <a href="/lab?skill=discover" className="font-medium text-accent hover:underline">{en ? "Discover Literature →" : "前往文献发现 →"}</a></>}
    </div>}
  </div>;
}
