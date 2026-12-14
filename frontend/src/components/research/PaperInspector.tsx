import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, Copy, FileText, Plus } from "lucide-react";
import { ApiError } from "@/bridge/api-client";
import { fetchPaperBibTeX, fetchPaperDetail, updatePaperReading, type ResearchPaper } from "@/bridge/research-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import type { AnnotationStore } from "./annotationDrafts";
import { displayValue, statuses, type PaperRow } from "./libraryDisplay";
import { PaperAnnotations } from "./PaperAnnotations";
import { defaults, sectionNames, type Section, type PanelLayout } from "./paperSections";
import { PaperTag, saveTagColor, TagColors, useTagColor } from "./PaperTag";
import { ProjectBadge } from "./ProjectBadge";
import { useReorder } from "./useReorder";

export interface InspectorProps {
  en: boolean;
  row: PaperRow;
  allTags: string[];
  projects?: readonly ResearchProject[];
  reader?: string;
  currentPage?: number;
  drafts?: AnnotationStore;
  onPage: (page: number) => void;
  layout?: PanelLayout;
  onFold?: (key: Section) => void;
  busy: boolean;
  onChange: (updated: ResearchPaper) => void;
  onBusy: (busy: boolean) => void;
}

export function PaperInspector({ en, row, allTags, projects = [], reader, busy, onChange, onBusy,
  currentPage, drafts, onPage, layout = defaults, onFold }: InspectorProps) {
  const { paper, values } = row;
  const tags = paper.tags ?? [];
  // null means closed, an empty string means adding a new tag.
  const [editing, setEditing] = useState<string | null>(null);
  const [color, setColor] = useState<number | string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<"copied" | "saved" | null>(null);
  const suggestionsId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement | null>(null);
  const automaticColor = useTagColor(draft.trim());
  const locked = busy || !paper.revision;
  const canReorder = editing === null && tags.length > 1;
  const { bind, dragging, target } = useReorder(tags, next => {
    if (canReorder) void save({ tags: next });
  }, "wrap");

  useEffect(() => {
    if (editing !== null) inputRef.current?.focus();
    else if (editButton.current) {
      (editButton.current.isConnected ? editButton.current : addButton.current)?.focus({ preventScroll: true });
      editButton.current = null;
    }
  }, [editing]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 1800);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function editTag(name: string | null, button?: HTMLButtonElement) {
    if (button) editButton.current = button;
    setEditing(name);
    setDraft(name ?? "");
    setColor(null);
    setError("");
    setNotice(null);
    if (name !== null) inputRef.current?.focus();
  }

  function finishTag(name?: string) {
    const persisted = !name || color == null || saveTagColor(name, color);
    editTag(null);
    if (!persisted) setError(en ? "Color applied for this session only. Local storage is unavailable." : "本地存储不可用，标签颜色仅在本次使用期间生效。");
    else setNotice("saved");
  }

  async function save(patch: Parameters<typeof updatePaperReading>[1], tagName?: string) {
    if (locked) return;
    setError("");
    setNotice(null);
    onBusy(true);
    try {
      onChange(await updatePaperReading(paper, patch));
      if ("tags" in patch) finishTag(tagName);
      else setNotice("saved");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        try {
          onChange(await fetchPaperDetail(paper.id));
          setError(en ? "This paper changed elsewhere. Check the refreshed record before retrying." : "文献已在其他位置更新，请核对最新信息后重试。");
        } catch {
          setError(en ? "Could not refresh this paper. Reopen it before retrying." : "无法刷新文献，请重新打开后重试。");
        }
      } else {
        setError(err instanceof Error ? err.message : en ? "Could not save" : "保存失败");
      }
    } finally {
      onBusy(false);
    }
  }

  function submitTag() {
    const name = draft.trim();
    if (!name || locked) return;
    if (tags.includes(name) && name !== editing) {
      setError(en ? "This tag is already attached." : "该文献已有此标签。");
      return;
    }
    if (editing && !tags.includes(editing)) {
      setError(en ? "This tag was removed. Cancel to add a new one." : "此标签已被移除，请取消编辑后重新添加。");
      return;
    }
    // A color-only edit is a local preference. For a rename or addition,
    // only publish its color after the revision-checked paper write succeeds.
    if (editing === name) finishTag(name);
    else void save({ tags: editing ? tags.map(tag => tag === editing ? name : tag) : [...tags, name] }, name);
  }

  async function copyBibTeX() {
    setError("");
    setNotice(null);
    try {
      // WebKit requires the clipboard write to begin during the user gesture.
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        const text = fetchPaperBibTeX(paper.id).then(value => new Blob([value], { type: "text/plain" }));
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]);
      } else {
        await navigator.clipboard.writeText(await fetchPaperBibTeX(paper.id));
      }
      setNotice("copied");
    } catch {
      setError(en ? "Could not copy BibTeX. Check clipboard access." : "无法复制 BibTeX，请检查剪贴板权限。");
    }
  }

  function field(label: string, value?: string | number, href?: string) {
    if (value == null || value === "") return null;
    return <div className="grid grid-cols-[minmax(0,5.4em)_minmax(0,1fr)] gap-2">
      <dt className="text-ink-muted">{label}</dt>
      <dd>{href && /^https?:\/\//i.test(href)
        ? <a href={href} target="_blank" rel="noreferrer" className="text-accent hover:underline">{value}</a>
        : value}</dd>
    </div>;
  }

  const copyLabel = en ? "Copy BibTeX" : "复制 BibTeX";
  const copied = notice === "copied";
  const addLabel = en ? "Add tag" : "添加标签";
  const fields = {
    info: <>
      <h4 className="text-[length:var(--library-font,16px)] leading-snug font-semibold text-ink-strong">{values.title}</h4>
      <dl className="mt-2 space-y-1.5">
        {field(en ? "Authors" : "作者", values.authors)}
        {field(en ? "Year" : "年份", values.year)}
        {field(en ? "Journal" : "期刊 / 会议", values.venue)}
        {field(en ? "Publisher" : "出版方", values.publisher)}
        {field("DOI", paper.doi, "https://doi.org/" + paper.doi)}
        {field("arXiv", paper.arxiv_id || paper.arxiv, "https://arxiv.org/abs/" + (paper.arxiv_id || paper.arxiv))}
        {field("URL", paper.url, paper.url)}
        {field(en ? "Citekey" : "引用键", values.citekey)}
        {paper.updated_at && field(en ? "Updated" : "更新时间", displayValue(row, "updated", en))}
        <div className="grid grid-cols-[minmax(0,5.4em)_minmax(0,1fr)] items-center gap-2">
          <dt className="text-ink-muted">{en ? "Reading status" : "阅读状态"}</dt>
          <dd><select className="settings-input h-7 max-w-full" aria-label={en ? "Reading status" : "阅读状态"} disabled={locked}
            value={paper.status || "unread"} onChange={event => void save({ status: event.target.value as keyof typeof statuses })}>
            {Object.entries(statuses).map(([key, labels]) => <option key={key} value={key}>{labels[en ? 1 : 0]}</option>)}
          </select></dd>
        </div>
      </dl>
    </>,
    abstract: paper.abstract
      ? <AbstractText text={paper.abstract} en={en} />
      : <p className="text-ink-muted">{en ? "No abstract available" : "暂无摘要"}</p>,
    projects: <>
      <div role="group" className="space-y-1.5" aria-label={en ? "Projects" : "所属项目"}>
        {paper.project_ids?.length ? paper.project_ids.map(id => {
          const project = projects.find(item => item.id === id);
          return <div key={id} className="flex min-w-0 items-center gap-1.5 font-medium text-ink-strong">
            <ProjectBadge size={20} colorHex={project?.colorHex || project?.color}
              badgeShape={project?.badgeShape} badgeLabel={project?.badgeLabel} />
            <span className="min-w-0">{project?.name || id}</span>
          </div>;
        }) : <span className="text-ink-muted">{en ? "Unassigned" : "未分配项目"}</span>}
      </div>
      <div role="group" className="mt-2 flex flex-wrap items-center gap-1.5" aria-label={en ? "Tags" : "标签"}>
        {tags.map(tag => <Button key={tag} variant="ghost" size="sm" data-reorder-item={tag}
          {...(canReorder ? bind(tag) : {})}
          className={cn("h-auto min-w-0 max-w-full border-0 p-0",
            canReorder && "touch-none cursor-grab select-none active:cursor-grabbing",
            dragging === tag && "opacity-60", target === tag && "ring-2 ring-accent")}
          aria-keyshortcuts={canReorder ? "Alt+ArrowLeft Alt+ArrowRight" : undefined}
          title={canReorder ? en ? "Click to edit or drag to reorder" : "单击编辑，拖动调整顺序" : tag}
          disabled={locked} aria-label={en ? `Edit tag ${tag}` : `编辑标签 ${tag}`} onClick={event => editTag(tag, event.currentTarget)}>
          <PaperTag name={tag} />
        </Button>)}
        <Button variant="ghost" size="icon" className="size-6 shrink-0" title={addLabel}
          aria-label={addLabel} ref={addButton} disabled={locked} onClick={event => editTag("", event.currentTarget)}>
          <Plus size={15} aria-hidden="true" />
        </Button>
      </div>
      {editing !== null && <form className="space-y-2 pt-1" onSubmit={event => {
        event.preventDefault();
        submitTag();
      }} onKeyDown={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          if (!busy) editTag(null);
        }
      }}>
        <fieldset disabled={locked} className="min-w-0 space-y-2">
          <TagColors en={en} color={color ?? automaticColor} onSelect={setColor} />
          <p className="text-sm text-ink-muted">{en ? "Color applies to all tags with this name on this device." : "本机所有同名标签使用同一颜色。"}</p>
          <input ref={inputRef} className="settings-input w-full" maxLength={128} list={suggestionsId} value={draft} required
            placeholder={en ? "Tag name" : "标签名"} aria-label={en ? "Tag name" : "标签名"}
            onChange={event => setDraft(event.target.value)} />
          <datalist id={suggestionsId}>{allTags.filter(tag => !tags.includes(tag)).map(tag => <option key={tag} value={tag} />)}</datalist>
          <div className="flex flex-wrap gap-1">
            <Button type="submit" size="sm" className="text-[length:inherit]"
              disabled={!draft.trim() || (editing === draft.trim() && (color == null || color === automaticColor))}>
              {en ? "Save tag" : "保存标签"}
            </Button>
            <Button variant="ghost" size="sm" className="text-[length:inherit]" onClick={() => editTag(null)}>{en ? "Cancel" : "取消"}</Button>
            {editing && <Button variant="ghost" size="sm" className="text-[length:inherit] text-danger" disabled={!tags.includes(editing)}
              aria-label={en ? `Remove tag ${editing}` : `移除标签 ${editing}`}
              onClick={() => void save({ tags: tags.filter(name => name !== editing) })}>{en ? "Remove" : "移除"}</Button>}
          </div>
        </fieldset>
      </form>}
    </>,
    attachments: <div className="flex flex-wrap items-center justify-between gap-1">
      <span className="inline-flex items-center gap-1.5 text-ink"><FileText size={16} aria-hidden="true" />{values.format}</span>
      {reader && <a className={buttonVariants({ variant: "ghost", size: "sm", className: "px-1.5 text-accent" })} href={reader}>
        {paper.has_pdf ? en ? "Open PDF" : "打开 PDF" : en ? "Open in reader" : "在阅读器打开"}
      </a>}
    </div>,
    annotations: <PaperAnnotations en={en} paper={paper} busy={busy} onBusy={onBusy} onChange={onChange}
      currentPage={currentPage} drafts={drafts} onPage={onPage} />,
    notes: paper.notes && <p className="leading-relaxed whitespace-pre-wrap">{paper.notes}</p>,
  };
  return <div className="min-w-0 divide-y divide-line text-[length:calc(var(--library-font,16px)-2px)] leading-snug [overflow-wrap:anywhere]">
    {error && <p role="alert" className="px-4 py-2 text-danger">{error}</p>}
    {notice && <span role="status" className="sr-only">
      {copied ? en ? "BibTeX copied" : "已复制 BibTeX" : en ? "Saved" : "已保存"}
    </span>}
    {layout.order.map(key => {
      if (!fields[key]) return null;
      const expanded = !layout.folded.includes(key);
      const label = sectionNames[key][en ? 1 : 0];
      return <section key={key} hidden={layout.hidden.includes(key)} data-paper-section={key}>
        <div className="flex items-center">
          <h3 className="min-w-0 flex-1">
            <Button variant="ghost" aria-expanded={expanded} onClick={() => onFold?.(key)}
              className="h-9 w-full justify-start gap-1.5 rounded-none px-3 text-[length:inherit] font-semibold text-ink-strong">
              <ChevronDown aria-hidden="true" size={14} className={cn("shrink-0 text-ink-muted", !expanded && "-rotate-90")} />
              {label}
              {key === "annotations" && <span className="ml-auto text-xs font-normal text-ink-muted tabular-nums">{values.annotations}</span>}
            </Button>
          </h3>
          {key === "info" && <Button variant="ghost" size="icon" title={copyLabel} aria-label={copyLabel}
            className="mr-2 size-7 shrink-0" onClick={copyBibTeX}>
            {copied ? <Check size={14} className="text-accent" aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          </Button>}
        </div>
        <div hidden={!expanded} className="px-4 pb-3">{fields[key]}</div>
      </section>;
    })}
  </div>;
}

function AbstractText({ text, en }: { text: string; en: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  const prose = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (expanded) return;
    const node = prose.current!;
    const measure = () => {
      if (node.clientHeight > 0) setLong(node.scrollHeight > node.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, expanded]);
  return <>
    <p ref={prose} className={cn("font-reading leading-relaxed whitespace-pre-wrap", !expanded && "line-clamp-5")}>{text}</p>
    {long && <Button variant="ghost" size="sm" className="-ml-1 mt-1 px-1 text-accent" aria-expanded={expanded}
      onClick={() => setExpanded(value => !value)}>
      {expanded ? en ? "Show less" : "收起摘要" : en ? "Read full abstract" : "展开摘要"}
    </Button>}
  </>;
}
