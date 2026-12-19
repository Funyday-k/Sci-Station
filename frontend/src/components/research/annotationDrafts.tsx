import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { PaperAnnotation } from "@/bridge/research-api";
import { useSpaLeaveGuard } from "@/bridge/router";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";

export interface Draft {
  revision: number;
  original?: PaperAnnotation;
  page: string;
  note: string;
  color?: string;
  operation?: string;
}

// One original PDF can have several independent annotations for a single
// cross-page selection. Retain only the unwritten pages after a partial save.
export interface MarkupDraft {
  revision: number;
  sourceHash?: string;
  marks: PaperAnnotation[];
  operations: string[];
  original?: PaperAnnotation;
  /** First unacknowledged creation, before any further typing. */
  attempted?: PaperAnnotation;
  reviewed?: boolean;
  mode: "comment" | "text" | "apply";
}

interface EditorState {
  draft: Draft | null;
  message: string;
  error: string;
  needsRefresh: boolean;
  saving: boolean;
  markup?: MarkupDraft;
  selected?: string;
  focus?: { id: string };
}

const empty: EditorState = { draft: null, message: "", error: "", needsRefresh: false, saving: false };

function dirty({ draft, markup }: EditorState) {
  return !!markup || !!draft && (draft.note !== (draft.original?.note ?? "") ||
    draft.color !== draft.original?.color);
}

// One in-memory session per route. The table subscribes only to save status,
// so typing redraws just the editor. A delayed write also updates an
// editor that was closed and reopened while the request was in flight.
export function createAnnotationStore() {
  const records = new Map<string, EditorState>();
  const listeners = new Set<() => void>();
  const read = (id: string) => records.get(id) ?? empty;
  return {
    read,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(id: string, patch: Partial<EditorState>) {
      records.set(id, { ...read(id), ...patch });
      listeners.forEach(listener => listener());
    },
    isSaving: () => [...records.values()].some(item => item.saving),
    isDirty: (id?: string) => id === undefined ? [...records.values()].some(dirty) : dirty(read(id)),
    discard() {
      records.clear();
      listeners.forEach(listener => listener());
    },
  };
}

export type AnnotationStore = ReturnType<typeof createAnnotationStore>;

export function useAnnotationDrafts(en: boolean) {
  const [drafts] = useState(createAnnotationStore);
  const saving = useSyncExternalStore(drafts.subscribe, drafts.isSaving);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const guard = useCallback((retry: () => void) => {
    if (!drafts.isDirty() && !drafts.isSaving()) return true;
    setPending(previous => previous ?? retry);
    return false;
  }, [drafts]);
  useSpaLeaveGuard(guard, true);
  // Leaving cannot retract an already submitted write. Resume only after it
  // finishes, and still ask if a failed save or another paper left a draft.
  useEffect(() => {
    if (!pending || saving || drafts.isDirty()) return;
    setPending(null);
    pending();
  }, [pending, saving, drafts]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!drafts.isDirty()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [drafts]);

  const leaveDialog = pending && <Dialog open onOpenChange={open => { if (!open) setPending(null); }}>
    <DialogContent title={saving ? en ? "Saving annotation" : "正在保存批注" :
      en ? "Discard unsaved annotations?" : "放弃未保存的批注？"}
      closeLabel={en ? "Close" : "关闭"} footer={<>
        <DialogClose render={<Button>{saving ? en ? "Stay here" : "留在此页" : en ? "Keep editing" : "继续编辑"}</Button>} />
        {!saving && <Button variant="danger" onClick={() => {
          drafts.discard();
          setPending(null);
          pending();
        }}>{en ? "Discard and leave" : "放弃并离开"}</Button>}
      </>}>
      {saving ? en ? "Waiting for the save to finish before leaving." : "正在等待保存结果，若无其他草稿会自动离开。" :
        en ? "Leaving this page discards all unsaved annotation drafts." : "离开此页会丢失所有未保存的批注草稿。"}
    </DialogContent>
  </Dialog>;
  return { drafts, leaveDialog };
}
