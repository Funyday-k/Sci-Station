import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { annotationOperation, deletePdfMark, writePdfMark } from "@/bridge/annotation-api";
import { AnnotationColors, annotationColor } from "./AnnotationColors";
import { createAnnotationStore, type AnnotationStore, type Draft } from "./annotationDrafts";
import { ApiError, requestJSON } from "@/bridge/api-client";
import { fetchPaperDetail, type PaperAnnotation, type ResearchPaper } from "@/bridge/research-api";
import { Button } from "@/components/ui/button";

interface AnnotationProps {
  en: boolean;
  paper: ResearchPaper;
  busy: boolean;
  currentPage?: number;
  drafts?: AnnotationStore;
  onBusy: (busy: boolean) => void;
  onChange: (updated: ResearchPaper) => void;
  onPage: (page: number, mark?: PaperAnnotation) => void;
}

function validPage(page?: number): page is number {
  return Number.isInteger(page) && !!page && page > 0 && page <= 1_000_000;
}

export function PaperAnnotations(props: AnnotationProps) {
  return <AnnotationList key={props.paper.id} {...props} />;
}

function AnnotationList({ en, paper, busy, onBusy, onChange, onPage, currentPage, drafts }: AnnotationProps) {
  const [local] = useState(createAnnotationStore);
  const store = drafts ?? local;
  const { draft, markup, selected: picked, focus, message, error, needsRefresh } = useSyncExternalStore(store.subscribe, () => store.read(paper.id));
  const update = (patch: Parameters<AnnotationStore["update"]>[1]) => store.update(paper.id, patch);
  const [confirm, setConfirm] = useState<{id: string; revision: number}>();
  const focused = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focus || !focused.current) return;
    focused.current.scrollIntoView?.({block: "nearest"});
    focused.current.querySelector("button")?.focus({preventScroll: true});
    store.update(paper.id, {focus: undefined});
  }, [focus, paper.id, store]);
  const setDraft = (draft: Draft | null) => update({ draft });
  const addingToPdf = !!(draft && !draft.original && paper.has_pdf);
  const [pages, setPages] = useState<number | "failed" | null>(null);
  const [probe, setProbe] = useState(0);
  useEffect(() => {
    if (!addingToPdf) return;
    const controller = new AbortController();
    const { signal } = controller;
    setPages(null);
    void requestJSON<{ pages?: number; renderer?: string }>("/api/research/papers/" + encodeURIComponent(paper.id) + "/pages", { signal })
      .then(result => {
        if (!signal.aborted) setPages(validPage(result.pages) ? result.pages :
          result.renderer === "browser" && result.pages === 0 ? 0 : "failed");
      })
      .catch(() => { if (!signal.aborted) setPages("failed"); });
    return () => controller.abort();
  }, [addingToPdf, paper.id, paper.file_sha256, probe]);
  const pageLimit = typeof pages === "number" && pages > 0 ? pages : 1_000_000;
  const outOfRange = !!(addingToPdf && draft && +draft.page > pageLimit);
  const pagePending = addingToPdf && typeof pages !== "number";
  const entries = [...(paper.annotations ?? [])].sort((a, b) => (a.page ?? 0) - (b.page ?? 0));
  const locked = busy || !paper.revision || needsRefresh || !!markup;
  const originalId = draft?.original?.id || draft?.operation;
  const current = originalId ? entries.find(item => item.id === originalId) : undefined;
  const stale = draft && draft.revision !== paper.revision;
  const missing = draft?.original && !current;
  const note = draft?.note.trim() ?? "";
  const tooLong = new TextEncoder().encode(note).length > 65536;
  const canClear = draft?.original && draft.original.kind !== "text" && (draft.original.selected_text?.trim() || draft.original.rects?.length);
  const changed = note !== (draft?.original?.note ?? "").trim() || draft?.color !== draft?.original?.color;

  function edit(original?: PaperAnnotation) {
    if (locked || !paper.revision) return;
    const position = paper.reading_position;
    const page = validPage(currentPage) ? currentPage :
      position?.sourceHash === paper.file_sha256 && validPage(position?.page) ? position.page : 1;
    setPages(null);
    setConfirm(undefined);
    update({ draft: { original, revision: paper.revision, note: original?.note ?? "", color: original?.color, page: String(original?.page ?? page),
      operation: original ? undefined : annotationOperation() },
      error: "", message: "" });
  }

  async function refresh() {
    try {
      const updated = await fetchPaperDetail(paper.id);
      if (updated.id !== paper.id || !updated.revision || updated.revision < (paper.revision ?? 0)) throw new Error();
      onChange(updated);
      update({ needsRefresh: false });
    } catch {
      update({ needsRefresh: true });
    }
  }

  async function save() {
    if (!draft || pagePending || outOfRange || locked || stale || missing || !changed || tooLong || (!note && !canClear) || !validPage(+draft.page)) return;
    update({ error: "", saving: true });
    onBusy(true);
    try {
      await writePdfMark(paper.id, draft.revision, draft.original ? {...draft.original, note, color: draft.color} :
        {id: "", kind: "note", page: +draft.page, note}, draft.operation);
      update({ draft: null, message: en ? "Annotation saved" : "批注已保存" });
      // The write returns the annotation only. A failed refresh must never retry the POST.
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        await refresh();
      } else {
        update({ error: en ? "Could not save this annotation. Your draft is still here." : "未能保存批注，已保留草稿。" });
      }
    } finally {
      update({ saving: false });
      onBusy(false);
    }
  }

  async function remove(id: string) {
    if (locked || draft || !paper.revision || store.read(paper.id).saving) return;
    if (confirm?.id !== id || confirm.revision !== paper.revision) {
      setConfirm({id, revision: paper.revision});
      return;
    }
    setConfirm(undefined);
    update({saving: true, error: "", message: ""});
    onBusy(true);
    try {
      await deletePdfMark(paper.id, confirm.revision, id);
      if (picked === id) update({selected: undefined});
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        update({error: en ? "This paper changed. Review the annotation before deleting." : "文献已更新，请核对批注后再删除。"});
        await refresh();
      } else update({error: en ? "Could not delete the annotation." : "未能删除批注。"});
    } finally {
      update({saving: false});
      onBusy(false);
    }
  }

  const editor = draft && <form className="space-y-2" onSubmit={event => {
    event.preventDefault();
    void save();
  }} onKeyDown={event => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.stopPropagation();
      if (!busy) { update({ draft: null, error: "" }); }
    }
  }}>
    {!draft.original && <label className="flex items-center gap-2">
      {en ? "Page" : "页码"}
      <input className="settings-input w-24" type="number" min={1} max={pageLimit} required value={draft.page}
        disabled={busy} onChange={event => setDraft({ ...draft, page: event.target.value })} />
    </label>}
    {addingToPdf && pages === "failed" && <div role="alert" className="text-warning">
      {en ? "Could not check the PDF page count." : "无法核对 PDF 页数。"}
      <Button size="sm" variant="ghost" onClick={() => { setPages(null); setProbe(n => n + 1); }}>
        {en ? "Retry page count" : "重新读取页数"}
      </Button>
    </div>}
    {addingToPdf && pages === 0 && <p className="text-sm text-ink-muted">
      {en ? "Page count unavailable. Check the page number in the PDF." : "当前阅读器无法获取总页数，请核对页码。"}
    </p>}
    {outOfRange && <p role="alert" className="text-danger">{en ? "Page must be at most " + pageLimit + "." : "这份 PDF 只有 " + pageLimit + " 页，请修改页码。"}</p>}
    {!!draft.original?.rects?.length && <AnnotationColors en={en} color={draft.color}
      text={draft.original.kind === "text"} disabled={busy} onChange={color => setDraft({...draft, color})} />}
    <textarea className="settings-input block w-full resize-y" rows={4} autoFocus
      aria-label={en ? "Annotation text" : "批注内容"} placeholder={en ? "Write a note…" : "写下批注…"}
      value={draft.note} disabled={busy} onChange={event => setDraft({ ...draft, note: event.target.value })} />
    {tooLong && <p role="alert" className="text-danger">{en ? "Keep notes under 64 KiB." : "批注不能超过 64 KiB。"}</p>}
    {error && <p role="alert" className="text-danger">{error}</p>}
    {missing ? <p role="alert" className="text-warning">{en ? "This annotation was removed. Copy your draft before closing." : "原批注已被删除，关闭前请复制草稿。"}</p>
      : stale && <p role="alert" className="text-warning">{en ? "This paper changed. Review the latest version before saving." : "文献已更新，请先核对最新内容。"}</p>}
    <div className="flex flex-wrap gap-1">
      {stale && !missing ? <Button size="sm" disabled={locked}
        onClick={() => { if (paper.revision) setDraft({ ...draft, revision: paper.revision, original: current,
          operation: current ? undefined : draft.operation,
          page: current?.page ? String(current.page) : draft.page,
          note: draft.note === (draft.original?.note ?? "") ? current?.note ?? "" : draft.note,
          color: draft.color === draft.original?.color ? current?.color : draft.color }); }}>
        {en ? "Continue after review" : "已核对，继续编辑"}
      </Button> : <Button size="sm" type="submit" disabled={pagePending || outOfRange || locked || !!missing || tooLong || !changed || (!note && !canClear) || !validPage(+draft.page)}>
        {en ? "Save annotation" : "保存批注"}
      </Button>}
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => { update({ draft: null, error: "" }); }}>
        {en ? "Cancel" : "取消"}
      </Button>
    </div>
  </form>;

  return <div className="mt-2 space-y-2 [overflow-wrap:anywhere]">
    {!draft && <Button size="sm" variant="ghost" className="px-1 text-accent" disabled={locked} onClick={() => edit()}>
      <Plus size={15} aria-hidden="true" />{en ? "Add annotation" : "添加批注"}
    </Button>}
    {message && <p role="status" className="text-sm text-ink-muted">{message}</p>}
    {!draft && error && <p role="alert" className="text-danger">{error}</p>}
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
        const confirming = confirm?.id === entry.id && confirm?.revision === paper.revision;
        const color = annotationColor(entry.color, entry.kind === "text");
        return <article key={entry.id || index} ref={focus?.id === entry.id ? focused : undefined}
          data-annotation-id={entry.id} data-active={!!entry.id && entry.id === picked}
          className="space-y-1.5 py-2 data-[active=true]:bg-accent-soft">
          <div className="flex items-center gap-1 text-sm text-ink-muted">
            {!!entry.rects?.length && <span className="size-3 shrink-0 rounded-full border border-line" style={{backgroundColor: color}} />}
            {paper.has_pdf && validPage(page)
              ? <Button variant="ghost" size="sm" className="px-1 text-accent" disabled={!!draft || busy || !!markup} onClick={() => {
                update({selected: entry.id});
                onPage(page, entry);
              }}>{pageLabel}</Button>
              : <span>{pageLabel}</span>}
            <span className="flex-1" />
            {!draft && (confirming ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(undefined)}>
              {en ? "Cancel" : "取消"}</Button> : <Button variant="ghost" size="icon" className="size-7" disabled={locked || !entry.id || !validPage(page)}
              title={en ? "Edit annotation" : "编辑批注"} aria-label={en ? `Edit annotation ${index + 1}` : `编辑批注 ${index + 1}`} onClick={() => edit(entry)}>
              <Pencil size={14} aria-hidden="true" />
            </Button>)}
            {!draft && <Button size={confirming ? "sm" : "icon"} variant={confirming ? "danger" : "ghost"}
              className={confirming ? "" : "size-7"} disabled={locked || !entry.id}
              aria-label={confirming ? en ? "Confirm deletion" : "确认删除" : en ? "Delete annotation " + (index + 1) : "删除批注 " + (index + 1)}
              title={en ? "Delete annotation" : "删除批注"} onClick={() => void remove(entry.id)}>
              {confirming ? en ? "Confirm deletion" : "确认删除" : <Trash2 size={14} />}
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
