import { useEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { ApiError, requestJSON } from "@/bridge/api-client";

// Classic API defaults preserve provider BibTeX. Every modern export uses
// current metadata, including links opened without a click handler.
export function currentBibQuery(projectId: string, ids?: string[]) {
  const params = new URLSearchParams({ current: "true" });
  if (projectId) params.set("project", projectId);
  ids?.forEach(id => params.append("paper", id));
  return "?" + params;
}

export function citationExportError(err: unknown, en: boolean, fallback: string) {
  if (err instanceof ApiError && err.status === 422) return en
    ? "Check missing or duplicate citation keys in Paper details before exporting BibTeX."
    : "引用键缺失或重复，请先在文献详情中确认各篇的引用键。";
  if (err instanceof ApiError && err.status === 409) return en
    ? "Refresh the library and select the papers again."
    : "所选文献已变化，请刷新后重新选择。";
  return fallback;
}

// Start the clipboard write during the user gesture, even if WebKit must
// wait for a bibliography request to produce the actual plain text.
export async function copyPaperText(value: string | Promise<string>) {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    const text = Promise.resolve(value).then(content => new Blob([content], { type: "text/plain" }));
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]);
  } else {
    const text = await value;
    await navigator.clipboard.writeText(text);
  }
}

interface SaveResult {
  saved?: boolean;
  browser_download?: boolean;
}

export function useLibraryExport(en: boolean) {
  const pending = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(""), 2300);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  function exportBibTeX(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    const link = event.currentTarget;
    if (!link.hasAttribute("href") || link.getAttribute("aria-disabled") === "true") return;
    // Snapshot before the menu closes. Desktop and browser resolve the same
    // project and repeated paper parameters, even if selection later changes.
    return saveBibTeX(link.search, link.download);
  }

  async function saveBibTeX(search: string, download: string) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setNotice("");
    try {
      const result = await requestJSON<SaveResult>("/api/research/papers/bibtex/save" + search,
        { method: "POST", body: {}, signal: controller.signal });
      if (controller.signal.aborted || result.saved === false) return;
      if (result.saved === true) {
        setNotice(en ? "BibTeX saved" : "已保存 BibTeX");
      } else if (result.browser_download === true) {
        const fallback = document.createElement("a");
        fallback.href = "/api/research/papers/bibtex" + search;
        fallback.download = download;
        document.body.append(fallback);
        try { fallback.click(); } finally { fallback.remove(); }
      } else {
        throw new Error("Unexpected bibliography export response");
      }
    } catch (err) {
      if (!controller.signal.aborted) setNotice(citationExportError(err, en,
        en ? "Could not export BibTeX. Please try again." : "导出 BibTeX 失败，请重试。"));
    } finally {
      pending.current = null;
    }
  }

  const status = notice && createPortal(
    <div role="status" className="pointer-events-none fixed bottom-4 left-1/2 z-40 -translate-x-1/2 rounded-md bg-ink-strong px-3 py-2 text-sm text-surface shadow-md">
      {notice}
    </div>, document.body);
  return { exportBibTeX, saveBibTeX, status, setNotice };
}
