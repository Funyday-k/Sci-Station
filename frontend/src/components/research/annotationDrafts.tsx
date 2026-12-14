import { useCallback, useEffect, useState } from "react";
import type { PaperAnnotation } from "@/bridge/research-api";
import { useSpaLeaveGuard } from "@/bridge/router";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";

export interface Draft {
  revision: number;
  original?: PaperAnnotation;
  page: string;
  note: string;
}

interface EditorState {
  draft: Draft | null;
  message: string;
  error: string;
  needsRefresh: boolean;
}

const empty: EditorState = { draft: null, message: "", error: "", needsRefresh: false };

function dirty({ draft }: EditorState) {
  return !!draft && draft.note !== (draft.original?.note ?? "");
}

// One in-memory session per route. Only the mounted editor subscribes, so
// typing doesn't redraw the entire table. A delayed write also updates an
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
  const [pending, setPending] = useState<(() => void) | null>(null);
  const guard = useCallback((retry: () => void) => {
    if (!drafts.isDirty()) return true;
    setPending(() => retry);
    return false;
  }, [drafts]);
  useSpaLeaveGuard(guard, true);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!drafts.isDirty()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [drafts]);

  const leaveDialog = <Dialog open={!!pending} onOpenChange={open => { if (!open) setPending(null); }}>
    <DialogContent title={en ? "Discard unsaved annotations?" : "放弃未保存的批注？"}
      closeLabel={en ? "Close" : "关闭"} footer={<>
        <DialogClose render={<Button>{en ? "Keep editing" : "继续编辑"}</Button>} />
        <Button variant="danger" onClick={() => {
          drafts.discard();
          setPending(null);
          pending?.();
        }}>{en ? "Discard and leave" : "放弃并离开"}</Button>
      </>}>
      {en ? "Leaving this page discards all unsaved annotation drafts." : "离开此页会丢失所有未保存的批注草稿。"}
    </DialogContent>
  </Dialog>;
  return { drafts, leaveDialog };
}
