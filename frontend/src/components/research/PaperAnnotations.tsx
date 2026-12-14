import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { ApiError } from "@/bridge/api-client";
import { fetchPaperDetail, savePaperAnnotation, type PaperAnnotation, type ResearchPaper } from "@/bridge/research-api";
import { Button } from "@/components/ui/button";

interface AnnotationProps {
  en: boolean;
  paper: ResearchPaper;
  busy: boolean;
  currentPage?: number;
  onBusy: (busy: boolean) => void;
  onChange: (updated: ResearchPaper) => void;
  onPage: (page: number) => void;
}

interface Draft {
  revision: number;
  original?: PaperAnnotation;
  page: string;
  note: string;
}

function validPage(page?: number): page is number {
  return Number.isInteger(page) && !!page && page > 0 && page <= 1_000_000;
}

export function PaperAnnotations(props: AnnotationProps) {
  return <AnnotationList key={props.paper.id} {...props} />;
}

function AnnotationList({ en, paper, busy, onBusy, onChange, onPage, currentPage }: AnnotationProps) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const entries = [...(paper.annotations ?? [])].sort((a, b) => (a.page ?? 0) - (b.page ?? 0));
  const locked = busy || !paper.revision || needsRefresh;
  const current = draft?.original && entries.find(item => item.id === draft.original?.id);
  const stale = draft && draft.revision !== paper.revision;
  const missing = draft?.original && !current;
  const note = draft?.note.trim() ?? "";
  const tooLong = new TextEncoder().encode(note).length > 65536;
  const canClear = draft?.original && (draft.original.selected_text?.trim() || draft.original.rects?.length);
  const changed = note !== (draft?.original?.note ?? "").trim();

  function edit(original?: PaperAnnotation) {
    if (locked || !paper.revision) return;
    const position = paper.reading_position;
    const page = validPage(currentPage) ? currentPage :
      position?.sourceHash === paper.file_sha256 && validPage(position?.page) ? position.page : 1;
    setDraft({ original, revision: paper.revision, note: original?.note ?? "", page: String(original?.page ?? page) });
    setError("");
    setMessage("");
  }

  async function refresh() {
    try {
      const updated = await fetchPaperDetail(paper.id);
      if (updated.id !== paper.id || !updated.revision || updated.revision < (paper.revision ?? 0)) throw new Error();
      onChange(updated);
      setNeedsRefresh(false);
    } catch {
      setNeedsRefresh(true);
    }
  }

  async function save() {
    if (!draft || locked || stale || missing || !changed || tooLong || (!note && !canClear) || !validPage(+draft.page)) return;
    setError("");
    onBusy(true);
    try {
      await savePaperAnnotation(paper.id, draft.revision, note, draft.original ?? +draft.page);
      setDraft(null);
      setMessage(en ? "Annotation saved" : "批注已保存");
      // The write returns the annotation only. A failed refresh must never retry the POST.
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        await refresh();
      } else {
        setError(en ? "Could not save this annotation. Your draft is still here." : "未能保存批注，已保留草稿。");
      }
    } finally {
      onBusy(false);
    }
  }

  const editor = draft && <form className="space-y-2" onSubmit={event => {
    event.preventDefault();
    void save();
  }} onKeyDown={event => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.stopPropagation();
      if (!busy) { setDraft(null); setError(""); }
    }
  }}>
    {!draft.original && <label className="flex items-center gap-2">
      {en ? "Page" : "页码"}
      <input className="settings-input w-24" type="number" min={1} max={1_000_000} required value={draft.page}
        disabled={busy} onChange={event => setDraft({ ...draft, page: event.target.value })} />
    </label>}
    <textarea className="settings-input block w-full resize-y" rows={4} autoFocus
      aria-label={en ? "Annotation text" : "批注内容"} placeholder={en ? "Write a note…" : "写下批注…"}
      value={draft.note} disabled={busy} onChange={event => setDraft({ ...draft, note: event.target.value })} />
    {tooLong && <p role="alert" className="text-danger">{en ? "Keep notes under 64 KiB." : "批注不能超过 64 KiB。"}</p>}
    {error && <p role="alert" className="text-danger">{error}</p>}
    {missing ? <p role="alert" className="text-warning">{en ? "This annotation was removed. Copy your draft before closing." : "原批注已被删除，关闭前请复制草稿。"}</p>
      : stale && <p role="alert" className="text-warning">{en ? "This paper changed. Review the latest version before saving." : "文献已更新，请先核对最新内容。"}</p>}
    <div className="flex flex-wrap gap-1">
      {stale && !missing ? <Button size="sm" disabled={locked}
        onClick={() => { if (paper.revision) setDraft({ ...draft, revision: paper.revision, original: current }); }}>
        {en ? "Continue after review" : "已核对，继续编辑"}
      </Button> : <Button size="sm" type="submit" disabled={locked || !!missing || tooLong || !changed || (!note && !canClear) || !validPage(+draft.page)}>
        {en ? "Save annotation" : "保存批注"}
      </Button>}
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setDraft(null); setError(""); }}>
        {en ? "Cancel" : "取消"}
      </Button>
    </div>
  </form>;

  return <div className="mt-2 space-y-2 [overflow-wrap:anywhere]">
    {!draft && <Button size="sm" variant="ghost" className="px-1 text-accent" disabled={locked} onClick={() => edit()}>
      <Plus size={15} aria-hidden="true" />{en ? "Add annotation" : "添加批注"}
    </Button>}
    {message && <p role="status" className="text-sm text-ink-muted">{message}</p>}
    {needsRefresh && <div role="alert" className="text-sm text-warning">
      {en ? "Could not reload the latest annotations." : "未能读取最新批注。"}
      <Button size="sm" variant="ghost" disabled={busy} onClick={async () => {
        onBusy(true);
        try { await refresh(); } finally { onBusy(false); }
      }}>{en ? "Reload" : "重新读取"}</Button>
    </div>}
    {(!draft?.original || missing) && editor}
    <div className="divide-y divide-line">
      {entries.map((entry, index) => {
        const page = entry.page;
        const pageLabel = validPage(page) ? (en ? `p. ${page}` : `第 ${page} 页`) : (en ? "Page unknown" : "页码未知");
        const selected = draft?.original && entry.id === draft.original.id;
        return <article key={entry.id || index} className="space-y-1.5 py-2">
          <div className="flex items-center justify-between gap-1 text-sm text-ink-muted">
            {paper.has_pdf && validPage(page)
              ? <Button variant="ghost" size="sm" className="px-1 text-accent" onClick={() => onPage(page)}>{pageLabel}</Button>
              : <span>{pageLabel}</span>}
            {!draft && <Button variant="ghost" size="icon" className="size-7" disabled={locked || !entry.id || !validPage(page)}
              title={en ? "Edit annotation" : "编辑批注"} aria-label={en ? `Edit annotation ${index + 1}` : `编辑批注 ${index + 1}`} onClick={() => edit(entry)}>
              <Pencil size={14} aria-hidden="true" />
            </Button>}
          </div>
          {entry.selected_text ? <Passage text={entry.selected_text} en={en} /> : !!entry.rects?.length && <p className="text-sm text-ink-muted">{en ? "Marked area" : "原文标记区域"}</p>}
          {entry.note && (!selected || stale) && <p className="whitespace-pre-wrap">{entry.note}</p>}
          {selected && editor}
        </article>;
      })}
    </div>
  </div>;
}

function Passage({ text, en }: { text: string; en: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 220;
  return <blockquote className="border-l-2 border-accent pl-2 font-reading text-ink-muted">
    {long && !expanded ? text.slice(0, 220) + "…" : text}
    {long && <Button size="sm" variant="ghost" className="px-1 font-sans text-accent"
      aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? en ? "Show less" : "收起" : en ? "Show passage" : "展开原文"}
    </Button>}
  </blockquote>;
}
