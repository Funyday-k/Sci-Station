import { useMemo, useState, useSyncExternalStore } from "react";
import type { AnnotationStore } from "./annotationDrafts";

export interface PaperTagDraft {
  editing: string;
  name: string;
  color: number | string | null;
}

function createTagDraftStore() {
  const records = new Map<string, PaperTagDraft>();
  const listeners = new Set<() => void>();
  return {
    read: (id: string) => records.get(id) ?? null,
    write(id: string, draft: PaperTagDraft | null) {
      if (draft) records.set(id, draft);
      else records.delete(id);
      listeners.forEach(listener => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

// The details pane can unmount while its route stays open. Use that route's
// annotation session as the owner, with separate state for tags and annotations.
const stores = new WeakMap<AnnotationStore, ReturnType<typeof createTagDraftStore>>();

export function usePaperTagDraft(id: string, route?: AnnotationStore) {
  const [standalone] = useState(createTagDraftStore);
  const store = useMemo(() => {
    if (!route) return standalone;
    const existing = stores.get(route);
    if (existing) return existing;
    const created = createTagDraftStore();
    stores.set(route, created);
    return created;
  }, [route, standalone]);
  const draft = useSyncExternalStore(store.subscribe, () => store.read(id));
  return [draft, (next: PaperTagDraft | null) => store.write(id, next)] as const;
}
