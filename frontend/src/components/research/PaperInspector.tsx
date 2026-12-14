import { useRef, useState } from "react";
import { X } from "lucide-react";
import { ApiError } from "@/bridge/api-client";
import { fetchPaperBibTeX, fetchPaperDetail, updatePaperReading, type ResearchPaper } from "@/bridge/research-api";
import { Button, buttonVariants } from "@/components/ui/button";
import { displayValue, statuses, type PaperRow } from "./libraryDisplay";

interface InspectorProps {
  en: boolean;
  row: PaperRow;
  allTags: string[];
  reader: string;
  busy: boolean;
  onChange: (updated: ResearchPaper) => void;
  onBusy: (busy: boolean) => void;
  onRemove: () => void;
  onClose: () => void;
}

export function PaperInspector({ en, row, allTags, reader, busy, onChange, onBusy, onRemove, onClose }: InspectorProps) {
  const { paper, values } = row;
  const tags = paper.tags ?? [];
  const [editing, setEditing] = useState("");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const locked = busy || !paper.revision;

  async function save(patch: Parameters<typeof updatePaperReading>[1]) {
    if (locked) return;
    setError("");
    setNotice("");
    onBusy(true);
    try {
      onChange(await updatePaperReading(paper, patch));
      setNotice(en ? "Saved" : "已保存");
      if ("tags" in patch) {
        setEditing("");
        setDraft("");
      }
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
    void save({ tags: editing ? tags.map(tag => tag === editing ? name : tag) : [...tags, name] });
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
    return <div className="grid grid-cols-[5.5em_minmax(0,1fr)] gap-2">
      <dt className="text-ink-muted">{label}</dt>
      <dd>{href && /^https?:\/\//i.test(href)
        ? <a href={href} target="_blank" rel="noreferrer" className="text-accent hover:underline">{value}</a>
        : value}</dd>
    </div>;
  }

  return <aside aria-label={en ? "Paper details" : "文献信息"}
    className="max-h-[max(240px,calc(100vh-265px))] @max-[600px]:absolute @max-[600px]:top-0 @max-[600px]:right-0 @max-[600px]:z-20 @max-[600px]:w-[min(320px,100%)] @max-[600px]:shadow-lg min-w-0 space-y-3 overflow-y-auto overscroll-contain rounded-[10px] border border-line bg-elevated p-4 text-[13px] [overflow-wrap:anywhere]">
    <div className="flex items-start justify-between gap-2">
      <h2 className="min-w-0 text-[15px] leading-snug font-semibold text-ink-strong">{values.title}</h2>
      <Button size="icon" variant="ghost" className="-mt-1 -mr-1 h-7 w-7 shrink-0" onClick={onClose}
        aria-label={en ? "Close paper details" : "关闭文献信息"}><X size={15} /></Button>
    </div>
    <div className="flex flex-wrap gap-2">
      <a className={buttonVariants({ size: "sm" })} href={reader}>{en ? "Open in reader" : "在阅读器打开"}</a>
      <Button size="sm" variant="ghost" onClick={copyBibTeX}>{en ? "Copy BibTeX" : "复制 BibTeX"}</Button>
    </div>
    <label className="flex flex-wrap items-center justify-between gap-2">
      {en ? "Reading status" : "阅读状态"}
      <select className="settings-input" disabled={locked} value={paper.status || "unread"}
        onChange={event => void save({ status: event.target.value as keyof typeof statuses })}>
        {Object.entries(statuses).map(([key, labels]) => <option key={key} value={key}>{labels[en ? 1 : 0]}</option>)}
      </select>
    </label>
    <section className="space-y-2 border-y border-line py-3">
      <h3 className="font-semibold">{en ? "Tags" : "标签"}</h3>
      {tags.length > 0 && <div className="flex flex-wrap gap-1.5">
        {tags.map(tag => <span key={tag} className="inline-flex max-w-full items-center rounded-md bg-subtle">
          <Button variant="ghost" size="sm" className="min-w-0 justify-start px-2 text-ink" disabled={locked}
            aria-label={en ? `Rename tag ${tag}` : `编辑标签 ${tag}`} onClick={() => {
              setEditing(tag); setDraft(tag); setError(""); setNotice(""); inputRef.current?.focus();
            }}>
            <span className="truncate" title={tag}>{tag}</span>
          </Button>
          <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0" disabled={locked || !!editing}
            aria-label={en ? `Remove tag ${tag}` : `移除标签 ${tag}`}
            onClick={() => void save({ tags: tags.filter(name => name !== tag) })}><X size={12} /></Button>
        </span>)}
      </div>}
      <form className="flex flex-wrap items-center gap-1.5" onSubmit={event => { event.preventDefault(); submitTag(); }}>
        <input ref={inputRef} className="settings-input w-24 flex-1" maxLength={128} list="paper-tag-suggestions" value={draft}
          disabled={locked} placeholder={en ? "Tag name" : "标签名"} aria-label={en ? "Tag name" : "标签名"}
          onChange={event => setDraft(event.target.value)} />
        <datalist id="paper-tag-suggestions">{allTags.filter(tag => !tags.includes(tag)).map(tag => <option key={tag} value={tag} />)}</datalist>
        <Button type="submit" size="sm" disabled={locked || !draft.trim() || editing === draft.trim()}>
          {editing ? en ? "Rename" : "保存标签" : en ? "Add tag" : "添加标签"}
        </Button>
        {editing && <Button variant="ghost" size="sm" disabled={busy} onClick={() => {
          setEditing(""); setDraft(""); setError("");
        }}>{en ? "Cancel" : "取消"}</Button>}
      </form>
      {error && <p role="alert" className="text-danger">{error}</p>}
      {notice && <p role="status" className="text-ink-muted">{notice}</p>}
    </section>
    <dl className="space-y-2">
      {field(en ? "Authors" : "作者", values.authors)}
      {field(en ? "Year" : "年份", values.year)}
      {field(en ? "Journal" : "期刊 / 会议", values.venue)}
      {field(en ? "Publisher" : "出版方", values.publisher)}
      {field("DOI", paper.doi, "https://doi.org/" + paper.doi)}
      {field("arXiv", paper.arxiv_id, "https://arxiv.org/abs/" + paper.arxiv_id)}
      {field("URL", paper.url, paper.url)}
      {field(en ? "Citekey" : "引用键", values.citekey)}
      {field(en ? "Projects" : "所属项目", values.projects || (en ? "Unassigned" : "未分配"))}
      {field(en ? "Format" : "格式", values.format)}
      {field(en ? "Annotations" : "批注数", values.annotations)}
      {paper.updated_at && field(en ? "Updated" : "更新时间", displayValue(row, "updated", en))}
    </dl>
    {([["abstract", en ? "Abstract" : "摘要"], ["notes", en ? "Notes" : "笔记"]] as const).map(([key, title]) =>
      paper[key] && <details key={key} className="border-t border-line pt-3" open>
        <summary className="cursor-pointer font-semibold">{title}</summary>
        <p className="mt-2 whitespace-pre-wrap">{paper[key]}</p>
      </details>)}
    <Button variant="ghost" size="sm" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={onRemove} disabled={busy}>
      {en ? "Remove paper…" : "移除文献…"}
    </Button>
  </aside>;
}
