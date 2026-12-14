import { useEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { requestJSON } from "@/bridge/api-client";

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

  async function exportBibTeX(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    const link = event.currentTarget;
    if (pending.current || !link.hasAttribute("href") || link.getAttribute("aria-disabled") === "true") return;
    // Snapshot before the menu closes. Desktop and browser resolve the same
    // project and repeated paper parameters, even if selection later changes.
    const { search, download } = link;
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
    } catch {
      if (!controller.signal.aborted) setNotice(en ? "Could not export BibTeX. Please try again." : "导出 BibTeX 失败，请重试。");
    } finally {
      pending.current = null;
    }
  }

  const status = notice && createPortal(
    <div role="status" className="pointer-events-none fixed bottom-4 left-1/2 z-40 -translate-x-1/2 rounded-md bg-ink-strong px-3 py-2 text-sm text-surface shadow-md">
      {notice}
    </div>, document.body);
  return { exportBibTeX, status, setNotice };
}
