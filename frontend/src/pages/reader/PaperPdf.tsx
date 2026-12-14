import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, FileText, LoaderCircle } from "lucide-react";
import { requestJSON } from "@/bridge/api-client";
import type { ResearchPaper } from "@/bridge/research-api";
import { Button } from "@/components/ui/button";

interface PdfProps {
  paper: ResearchPaper;
  en: boolean;
  page: number;
  continuous?: boolean;
  onPage: (page: number, continuous?: boolean) => void;
}

export function PaperPdf(props: PdfProps) {
  // A replaced PDF may have a different page count and reading position.
  return <PdfDocument key={JSON.stringify([props.paper.id, props.paper.file_sha256])} {...props} />;
}

function PdfDocument({ paper, en, page, continuous, onPage }: PdfProps) {
  const root = "/api/research/papers/" + encodeURIComponent(paper.id);
  const title = paper.title || "PDF Preview";
  const hasPage = Number.isSafeInteger(page) && page > 0;
  const jumping = !continuous && hasPage;
  // null = not probed yet, 0 = native page rendering unavailable.
  const [pages, setPages] = useState<number | null>(null);
  const [missing, setMissing] = useState(0);
  const [failed, setFailed] = useState(0);
  const [loaded, setLoaded] = useState(0);

  useEffect(() => {
    // Keep a pending bounds check alive if the user resumes immediately.
    if (!hasPage || pages !== null) return;
    const controller = new AbortController();
    const { signal } = controller;
    void requestJSON<{ pages: number; renderer?: string }>(root + "/pages", { signal })
      .then(info => {
        if (signal.aborted) return;
        setPages(info.renderer !== "browser" && Number.isSafeInteger(info.pages) && info.pages > 0 ? info.pages : 0);
      })
      .catch(() => { if (!signal.aborted) setPages(0); });
    return () => controller.abort();
  }, [root, hasPage, pages]);

  const current = hasPage ? Math.min(page, pages || 1_000_000) : 0;
  useEffect(() => {
    if (hasPage && current !== page) {
      setMissing(jumping ? page : 0);
      onPage(current, !jumping);
    } else if (!jumping || current !== pages) setMissing(0);
  }, [hasPage, jumping, page, current, onPage, pages]);

  // Keep the selectable original as the default. Fragments are only hints to
  // the embedded viewer; use PDFKit for exact annotation jumps when available.
  const fallback = jumping && (pages === 0 || failed === current);
  const src = root + "/pdf" + (current ? `#page=${current}&zoom=page-width` : "");
  const loading = jumping && !fallback && (pages === null || loaded !== current);
  return <div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden">
    {jumping && <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line bg-surface px-2 py-1">
      <Button size="icon" variant="ghost" disabled={current <= 1 || pages === null}
        aria-label={en ? "Previous page" : "上一页"} onClick={() => onPage(current - 1)}>
        <ChevronLeft size={16} aria-hidden="true" />
      </Button>
      <span className="text-sm text-ink-muted tabular-nums" aria-live="polite">
        {pages ? `${current} / ${pages}` : en ? `Page ${current}` : `第 ${current} 页`}
      </span>
      <Button size="icon" variant="ghost" disabled={current >= (pages || 1_000_000) || pages === null}
        aria-label={en ? "Next page" : "下一页"} onClick={() => onPage(current + 1)}>
        <ChevronRight size={16} aria-hidden="true" />
      </Button>
      {loading && <LoaderCircle className="animate-spin text-ink-muted motion-reduce:animate-none"
        size={15} role="status" aria-label={en ? "Loading page" : "正在读取页面"} />}
      {missing > 0 && <span role="alert" className="text-xs text-warning">
        {en ? "Page " + missing + " is unavailable. Showing page " + current + "." : "未找到第 " + missing + " 页，已显示第 " + current + " 页。"}
      </span>}
      {fallback && <span role="status" className="text-xs text-ink-muted">
        {en ? "Check the page in the original PDF" : "已打开 PDF 原件，请核对页码"}
      </span>}
      <Button className="ml-auto" size="sm" variant="ghost" onClick={() => onPage(current, true)}>
        <FileText size={14} aria-hidden="true" />{en ? "Continuous view" : "返回连续阅读"}
      </Button>
    </div>}
    {!jumping || fallback ? <iframe key={src} title={title} src={src} referrerPolicy="no-referrer"
      className="h-full min-h-0 w-full flex-1 border-0" />
      : pages !== null && <div key={current} className="min-h-0 flex-1 overflow-auto overscroll-contain">
        <img alt={en ? `${title}, page ${current}` : `${title}，第 ${current} 页`}
          className="block h-auto w-full" src={`${root}/pages/${current}/image`}
          onLoad={() => setLoaded(current)} onError={() => setFailed(current)} />
      </div>}
  </div>;
}
