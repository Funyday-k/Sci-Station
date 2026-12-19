import { useState, useSyncExternalStore } from "react";
import { ApiError } from "@/bridge/api-client";
import { annotationOperation, deletePdfMark, writePdfMark } from "@/bridge/annotation-api";
import { fetchPaperDetail, type PaperAnnotation, type ResearchPaper } from "@/bridge/research-api";
import type { AnnotationStore, MarkupDraft } from "@/components/research/annotationDrafts";

export interface MarkupProps {
  paper: ResearchPaper;
  en: boolean;
  drafts: AnnotationStore;
  busy: boolean;
  onBusy: (value: boolean) => void;
  onChange: (paper: ResearchPaper) => void;
  onShowAnnotations: () => void;
}

export function usePdfWrites({paper, en, drafts, busy, onBusy, onChange}: MarkupProps) {
  const id = paper.id;
  const state = useSyncExternalStore(drafts.subscribe, () => drafts.read(id));
  const update = (patch: Parameters<AnnotationStore["update"]>[1]) => drafts.update(id, patch);
  const [failure, setFailure] = useState("");
  const blocked = busy || state.saving || !paper.revision || !!state.draft || state.needsRefresh;
  const draft = state.markup?.sourceHash === paper.file_sha256 ? state.markup : undefined;
  const stale = !!draft && !state.saving && draft.revision !== paper.revision;

  async function refresh(minimum: number) {
    try {
      const latest = await fetchPaperDetail(id);
      if (!latest.revision || latest.revision < minimum || latest.id !== id || latest.file_sha256 !== paper.file_sha256) throw new Error();
      onChange(latest);
      update({needsRefresh: false});
    } catch {
      update({needsRefresh: true});
    }
  }

  function create(marks: PaperAnnotation[], mode: MarkupDraft["mode"]): MarkupDraft {
    const original = marks[0]?.id ? paper.annotations?.find(m => m.id === marks[0].id) : undefined;
    return {marks, mode, revision: paper.revision!, sourceHash: paper.file_sha256, original,
      operations: marks.map(mark => mark.id || annotationOperation())};
  }

  async function commit(value: MarkupDraft, remove = false): Promise<boolean> {
    if (blocked || drafts.read(id).saving || value.revision !== paper.revision || value.sourceHash !== paper.file_sha256) return false;
    let {marks, revision, operations} = value;
    if (!marks.length || marks.some(m => new TextEncoder().encode(m.note ?? "").length > 65536)) {
      setFailure(en ? "Keep notes under 64 KiB." : "批注不能超过 64 KiB。");
      return false;
    }
    update({saving: true, markup: remove ? undefined : value, error: "", message: ""});
    onBusy(true);
    setFailure("");
    try {
      // The existing API returns one annotation per call. Pin each request
      // to the exact next revision so a competing writer stops the batch.
      while (marks.length) {
        const mark = marks[0];
        const saved = remove ? await deletePdfMark(id, revision, mark.id) : await writePdfMark(id, revision, mark, operations[0]);
        if (!remove && !saved?.id) throw new Error("Missing annotation receipt");
        revision++;
        marks = marks.slice(1);
        operations = operations.slice(1);
        update({selected: saved?.id, markup: marks.length
          ? {...value, marks, operations, revision, original: undefined, attempted: undefined} : undefined});
      }
      await refresh(revision);
      return true;
    } catch (err) {
      const partial = marks.length < value.marks.length;
      const conflict = err instanceof ApiError && err.status === 409;
      if (!remove && marks.length && !marks[0].id) {
        update({markup: {...value, marks, operations, revision,
          attempted: partial ? marks[0] : value.attempted ?? marks[0]}});
      }
      setFailure(partial
        ? en ? "Some pages were saved. Only unsaved pages remain." : "部分页面已保存，草稿仅保留未保存的页面。"
        : conflict ? en ? "Paper changed. Check the latest annotations." : "文献已更新，请核对最新批注。"
        : remove ? en ? "Could not delete the annotation." : "未能删除批注。"
        : en ? "Could not save. Your draft is still here." : "保存失败，已保留草稿。");
      if (partial || conflict) await refresh(revision);
      return false;
    } finally {
      update({saving: false});
      onBusy(false);
    }
  }

  function cancel() {
    if (drafts.read(id).saving) return;
    update({markup: undefined, selected: undefined});
    setFailure("");
  }

  function review() {
    if (!draft || !paper.revision || blocked) return;
    const pending = draft.marks[0];
    // A lost POST receipt can leave a committed mark behind. The service
    // assigns the operation ID to that mark. After review, edit it by ID.
    const target = pending.id || draft.operations[0];
    const current = paper.annotations?.find(mark => mark.id === target);
    if ((pending.id && !current) || (current && current.kind !== pending.kind)) {
      setFailure(en ? "The original mark changed or was removed. Copy your note before closing." : "原标记已修改或删除，请先复制批注。");
      return;
    }
    // Reapply only local changes. A concurrent move, recoloring or note edit
    // must survive review of an independent change to the same annotation.
    const base = draft.original ?? draft.attempted ?? current;
    const marks = current && base ? [{
      ...current,
      ...(base.note !== pending.note && {note: pending.note}),
      ...(base.color !== pending.color && {color: pending.color}),
      ...(pending.kind === "text" && (base.page !== pending.page ||
        JSON.stringify(base.rects) !== JSON.stringify(pending.rects)) && {page: pending.page, rects: pending.rects}),
    }, ...draft.marks.slice(1)] : draft.marks;
    update({markup: {...draft, marks, original: current, attempted: undefined, reviewed: true, revision: paper.revision}});
    setFailure("");
  }

  return {state, draft, update, blocked, failure, stale, create, commit, cancel, review,
    reload: () => refresh(paper.revision ?? 1)};
}
