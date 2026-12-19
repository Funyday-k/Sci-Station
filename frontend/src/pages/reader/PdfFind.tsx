import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { requestJSON } from "@/bridge/api-client";
import { Button } from "@/components/ui/button";

export interface PdfHit {
  page: number;
  start: number;
  end: number;
}
type Results = { items: PdfHit[]; limited?: boolean };

export function PdfFind({ root, en, pages, onHit }: {
  root: string; en: boolean; pages: number; onHit: (hit: PdfHit | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Results | null>(null);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const label = en ? "Find in PDF" : "查找全文";
  const previous = en ? "Previous match" : "上一个结果";
  const next = en ? "Next match" : "下一个结果";
  const closeLabel = en ? "Close find" : "关闭查找";
  const term = query.trim();

  function cancel() {
    window.clearTimeout(timer.current);
    request.current?.abort();
  }
  useEffect(() => cancel, []);
  function show() {
    setOpen(true);
    input.current?.focus();
    input.current?.select();
  }
  function close() {
    cancel();
    setOpen(false);
    setBusy(false);
    onHit(null);
    trigger.current?.focus();
  }

  async function find(direction: number) {
    cancel();
    if (!term) return;
    if (results?.items.length) {
      const i = (index + direction + results.items.length) % results.items.length;
      setIndex(i);
      onHit({ ...results.items[i] });
      return;
    }
    if ([...term].length > 240) {
      setError(en ? "Use up to 240 characters." : "最多 240 个字符");
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const data = await requestJSON<Results>(root + "/pages/search?q=" + encodeURIComponent(term),
        { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!Array.isArray(data?.items)) throw Error();
      const items = data.items.filter(hit => Number.isSafeInteger(hit?.page) && hit.page > 0 && hit.page <= pages &&
        Number.isSafeInteger(hit.start) && Number.isSafeInteger(hit.end) && hit.start >= 0 && hit.end > hit.start);
      const i = direction < 0 && items.length ? items.length - 1 : 0;
      setResults({ items, limited: data.limited });
      setIndex(i);
      onHit(items[i] ?? null);
    } catch {
      if (!controller.signal.aborted) setError(en ? "Search failed. Try again." : "查找失败，请重试");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    input.current?.select();
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented) {
        event.preventDefault();
        close();
      }
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [open]);
  useEffect(() => {
    function command(event: Event) {
      if (event.defaultPrevented || !(event instanceof CustomEvent) ||
          !["find", "findNext", "findPrevious"].includes(event.detail)) return;
      event.preventDefault();
      if (document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')) return;
      show();
      if (event.detail !== "find") void find(event.detail === "findNext" ? 1 : -1);
    }
    window.addEventListener("scistation:command", command);
    return () => window.removeEventListener("scistation:command", command);
  });
  useEffect(() => {
    if (open && term && !results) timer.current = window.setTimeout(() => void find(1), 260);
    return () => window.clearTimeout(timer.current);
  }, [open, query]);

  return <>
    <Button ref={trigger} variant="ghost" size="icon" aria-label={label} title={label + " (⌘F / Ctrl+F)"}
      aria-expanded={open} aria-controls={open ? "pdf-find" : undefined} onClick={open ? close : show}
      className="aria-expanded:bg-accent-soft aria-expanded:text-accent">
      <Search size={16} />
    </Button>
    {open && <form id="pdf-find" role="search" aria-label={label}
      className="absolute top-full right-2 z-20 mt-1 flex max-w-[calc(100%-16px)] items-center gap-1 rounded-lg border border-line bg-elevated p-2 shadow-md"
      onSubmit={event => { event.preventDefault(); void find(1); }}>
      <input ref={input} type="search" aria-label={label} placeholder={label} value={query} autoComplete="off"
        className="h-8 w-48 min-w-16 rounded-md border border-button-line bg-surface px-2 text-sm"
        onChange={event => {
          cancel();
          setQuery(event.target.value);
          setBusy(false);
          setError("");
          setResults(null);
          onHit(null);
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "g")) {
            event.preventDefault();
            void find(event.shiftKey ? -1 : 1);
          }
          if (event.key === "Escape") { event.preventDefault(); close(); }
        }} />
      <span role="status" className="px-1 text-xs text-ink-muted tabular-nums">
        {error || (busy ? en ? "Finding…" : "查找中…" : !results ? "" : !results.items.length
          ? en ? "No matches" : "无匹配" : (index + 1) + "/" + results.items.length + (results.limited ? "+" : ""))}
      </span>
      <Button variant="ghost" size="icon" disabled={!term || busy} aria-label={previous} title={previous}
        onClick={() => void find(-1)}><ChevronLeft size={16} /></Button>
      <Button variant="ghost" size="icon" type="submit" disabled={!term || busy} aria-label={next} title={next}><ChevronRight size={16} /></Button>
      <Button variant="ghost" size="icon" aria-label={closeLabel} title={closeLabel} onClick={close}><X size={16} /></Button>
    </form>}
  </>;
}
