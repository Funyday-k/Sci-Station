import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Copy, FileText, Pencil, Plus } from "lucide-react";
import { PaperAnnotations } from "./PaperAnnotations";
import type { AnnotationStore } from "./annotationDrafts";
import { defaults, sectionNames, type Section, type PanelLayout } from "./paperSections";
import { ApiError } from "@/bridge/api-client";
import { fetchPaperBibTeX, fetchPaperDetail, updatePaperReading, type ResearchPaper } from "@/bridge/research-api";
import { Button, buttonVariants } from "@/components/ui/button";
import { displayValue, statuses, type PaperRow } from "./libraryDisplay";
import { PaperTag, saveTagColor, TagColors, useTagColor } from "./PaperTag";

export interface InspectorProps {
  en: boolean;
  row: PaperRow;
  allTags: string[];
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

export function PaperInspector({ en, row, allTags, reader, busy, onChange, onBusy, currentPage, drafts, onPage, layout = defaults, onFold }: InspectorProps) {
  const { paper, values } = row;
  const tags = paper.tags ?? [];
  // null means closed, an empty string means adding a new tag.
  const [editing, setEditing] = useState<string | null>(null);
  const [color, setColor] = useState<number | string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const suggestionsId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement | null>(null);
  const automaticColor = useTagColor(draft.trim());
  const locked = busy || !paper.revision;

  useEffect(() => {
    if (editing !== null) inputRef.current?.focus();
    else if (editButton.current) {
      (editButton.current.isConnected ? editButton.current : addButton.current)?.focus({ preventScroll: true });
      editButton.current = null;
    }
  }, [editing]);

  function editTag(name: string | null, button?: HTMLButtonElement) {
    if (button) editButton.current = button;
    setEditing(name);
    setDraft(name ?? "");
    setColor(null);
    setError("");
    setNotice("");
    if (name !== null) inputRef.current?.focus();
  }

  function finishTag(name?: string) {
    const persisted = !name || color == null || saveTagColor(name, color);
    editTag(null);
    if (!persisted) setError(en ? "Color applied for this session only. Local storage is unavailable." : "本地存储不可用，标签颜色仅在本次使用期间生效。");
    else setNotice(en ? "Saved" : "已保存");
  }

  async function save(patch: Parameters<typeof updatePaperReading>[1], tagName?: string) {
    if (locked) return;
    setError("");
    setNotice("");
    onBusy(true);
    try {
      onChange(await updatePaperReading(paper, patch));
      if ("tags" in patch) finishTag(tagName);
      else setNotice(en ? "Saved" : "已保存");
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
    setNotice("");
    try {
      // WebKit requires the clipboard write to begin during the user gesture.
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        const text = fetchPaperBibTeX(paper.id).then(value => new Blob([value], { type: "text/plain" }));
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]);
      } else {
        await navigator.clipboard.writeText(await fetchPaperBibTeX(paper.id));
      }
      setNotice(en ? "BibTeX copied" : "已复制 BibTeX");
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

  const fields = {
    info: <dl className="space-y-1.5">
      <div className="grid grid-cols-[minmax(0,5.4em)_minmax(0,1fr)] items-center gap-2">
        <dt className="text-ink-muted">{en ? "Reading status" : "阅读状态"}</dt>
        <dd><select className="settings-input w-full" aria-label={en ? "Reading status" : "阅读状态"} disabled={locked}
          value={paper.status || "unread"} onChange={event => void save({ status: event.target.value as keyof typeof statuses })}>
          {Object.entries(statuses).map(([key, labels]) => <option key={key} value={key}>{labels[en ? 1 : 0]}</option>)}
        </select></dd>
      </div>
      {field(en ? "Year" : "年份", values.year)}
      {field(en ? "Journal" : "期刊 / 会议", values.venue)}
      {field(en ? "Publisher" : "出版方", values.publisher)}
      {field(en ? "Citekey" : "引用键", values.citekey)}
      {paper.updated_at && field(en ? "Updated" : "更新时间", displayValue(row, "updated", en))}
    </dl>,
    identifiers: (paper.doi || paper.arxiv_id || paper.arxiv || paper.url) && <dl className="space-y-1.5">
      {field("DOI", paper.doi, "https://doi.org/" + paper.doi)}
      {field("arXiv", paper.arxiv_id || paper.arxiv, "https://arxiv.org/abs/" + (paper.arxiv_id || paper.arxiv))}
      {field("URL", paper.url, paper.url)}
    </dl>,
    attachments: <div className="flex flex-wrap items-center justify-between gap-1">
      <span className="inline-flex items-center gap-1.5 text-ink-muted"><FileText size={15} />{values.format}</span>
      {reader && <a className={buttonVariants({ variant: "ghost", size: "sm", className: "px-1.5 text-accent" })} href={reader}>
        {paper.has_pdf ? en ? "Open PDF" : "打开 PDF" : en ? "Open in reader" : "在阅读器打开"}
      </a>}
    </div>,
    projects: <p>{values.projects || (en ? "Unassigned" : "未分配")}</p>,
    tags: <>
      <div className="flex flex-wrap items-center gap-1.5">
        {tags.map(tag => <Button key={tag} variant="ghost" size="sm" className="h-auto min-w-0 max-w-full border-0 p-0"
          disabled={locked} aria-label={en ? `Edit tag ${tag}` : `编辑标签 ${tag}`} onClick={event => editTag(tag, event.currentTarget)}>
          <PaperTag name={tag}><Pencil size={12} className="shrink-0" aria-hidden="true" /></PaperTag>
        </Button>)}
        <Button variant="ghost" size="sm" className="text-[length:inherit] text-accent"
          ref={addButton} disabled={locked} onClick={event => editTag("", event.currentTarget)}>
          <Plus size={15} aria-hidden="true" />{en ? "Add tag" : "添加标签"}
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
    annotations: <PaperAnnotations en={en} paper={paper} busy={busy} onBusy={onBusy} onChange={onChange}
      currentPage={currentPage} drafts={drafts} onPage={onPage} />,
    abstract: paper.abstract && <p className="font-reading leading-relaxed whitespace-pre-wrap">{paper.abstract}</p>,
    notes: paper.notes && <p className="leading-relaxed whitespace-pre-wrap">{paper.notes}</p>,
  };
  return <div className="min-w-0 divide-y divide-line text-[length:calc(var(--library-font,16px)-1px)] [overflow-wrap:anywhere]">
    <div className="space-y-1.5 px-4 pt-3 pb-2">
      <h3 className="text-[length:calc(var(--library-font,16px)+2px)] leading-snug font-semibold text-ink-strong">{values.title}</h3>
      {values.authors && <p className="text-ink-muted">{values.authors}</p>}
      <div className="flex flex-wrap items-center gap-1">
        <Button size="sm" variant="ghost" className="-ml-1.5 px-1.5 text-ink-muted" onClick={copyBibTeX}>
          <Copy size={14} aria-hidden="true" />{en ? "Copy BibTeX" : "复制 BibTeX"}
        </Button>
        {notice && <span role="status" className="text-sm text-ink-muted">{notice}</span>}
      </div>
      {error && <p role="alert" className="text-danger">{error}</p>}
    </div>
    {layout.order.map(key => {
      if (!fields[key]) return null;
      const expanded = !layout.folded.includes(key);
      const label = sectionNames[key][en ? 1 : 0];
      return <section key={key} hidden={layout.hidden.includes(key)} data-paper-section={key}>
        <h3>
          <Button variant="ghost" aria-expanded={expanded} onClick={() => onFold?.(key)}
            className="h-9 w-full justify-start gap-1.5 rounded-none px-3 text-[length:inherit] font-semibold">
            <ChevronDown aria-hidden="true" size={15} className={expanded ? "" : "-rotate-90"} />
            {label}
            {(key === "tags" || key === "annotations") && <span className="ml-auto text-sm font-normal text-ink-muted tabular-nums">
              {key === "tags" ? tags.length : values.annotations}
            </span>}
          </Button>
        </h3>
        <div hidden={!expanded} className="px-4 pb-3">{fields[key]}</div>
      </section>;
    })}
  </div>;
}
