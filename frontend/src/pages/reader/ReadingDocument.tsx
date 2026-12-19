import { useEffect, useState, type RefObject } from "react";
import { requestJSON } from "@/bridge/api-client";
import type { ResearchPaper } from "@/bridge/research-api";
import { ContinuousPdf } from "./ContinuousPdf";
import { PaperPdf } from "./PaperPdf";
import { flushPosition, resumePosition, type Position } from "./readingPosition";

export interface Bookmark {
  page: number;
  title: string;
  depth: number;
}
export interface PageRequest {
  page: number;
  continuous: boolean;
  annotation?: string;
}
export interface DocumentView {
  paper: ResearchPaper;
  en: boolean;
  target: PageRequest;
  reading: RefObject<Position | null>;
  toolbar: HTMLElement | null;
  navigation: boolean;
  overlay: boolean;
  onNavigation: (open: boolean) => void;
  onVisible: (page: number) => void;
  onConsumed: () => void;
}

interface PageInfo {
  pages: number;
  renderer?: string;
  outline?: Bookmark[];
}

export function ReadingDocument({ original, onPage, ...view }: DocumentView & {
  original: boolean;
  onPage: (page: number, continuous?: boolean) => void;
}) {
  const { paper, en, target, reading, onVisible } = view;
  const [info, setInfo] = useState<PageInfo | null>(paper.file_sha256 ? null : { pages: 0 });
  const [fallback, setFallback] = useState(0);
  const id = paper.id;
  useEffect(() => {
    if (original || info !== null) return;
    const controller = new AbortController();
    void requestJSON<PageInfo>("/api/research/papers/" + encodeURIComponent(id) + "/pages",
      { signal: controller.signal }).then(data => {
        if (!controller.signal.aborted) setInfo(data?.renderer !== "browser" && Number.isSafeInteger(data?.pages) &&
          data.pages > 0 && data.pages <= 1_000_000 ? data : { pages: 0 });
      }).catch(() => { if (!controller.signal.aborted) setInfo({ pages: 0 }); });
    return () => controller.abort();
  }, [id, info, original]);

  useEffect(() => {
    const flush = () => { void flushPosition(id); };
    window.addEventListener("pagehide", flush);
    return () => { window.removeEventListener("pagehide", flush); flush(); };
  }, [id, original]);

  const tracked = !original && !!info?.pages && !fallback;
  const saved = reading.current ?? resumePosition(paper);
  const page = fallback || target.page || (saved.page > 1 ? saved.page : 0);
  useEffect(() => {
    if (!tracked && (original || info)) onVisible(page || 1);
  }, [tracked, info, original, page, onVisible]);

  if (!original && info === null) {
    return <div role="status" className="p-4 text-sm text-ink-muted">{en ? "Opening PDF…" : "正在打开 PDF…"}</div>;
  }
  if (tracked && info) {
    return <ContinuousPdf {...view} initial={saved} pages={info.pages}
      outline={Array.isArray(info.outline) ? info.outline : []} onFailure={setFallback} />;
  }

  // Browser PDF plug-ins do not report page/scroll changes. A fragment is
  // just a hint; never overwrite a measured position with it.
  return <div className="flex h-full min-h-0 flex-col">
    {fallback > 0 && !original && <p role="status" className="px-3 py-1 text-xs text-warning">
      {en ? "Page rendering failed. Check the page in the original PDF." : "分页加载失败，已打开 PDF 原件，请核对页码。"}
    </p>}
    <PaperPdf en={en} paper={paper} page={page} continuous={target.continuous || !!fallback || original} onPage={onPage} />
  </div>;
}
