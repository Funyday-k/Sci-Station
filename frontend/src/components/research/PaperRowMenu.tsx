import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ContextMenu } from "@base-ui/react/context-menu";
import { BookOpen, Check, Copy, Download, Highlighter, Link, PanelRight, Trash2 } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import type { PaperRow } from "./libraryDisplay";

export type PaperRowAction = "read" | "inspect" | "annotate" | "remove";

interface RowMenuProps {
  en: boolean;
  rows: PaperRow[];
  disabled: boolean;
  onOpen: (id: string) => void;
  onAction?: (action: PaperRowAction, id: string) => void;
  children: ReactNode;
}

const item = cn(buttonVariants({ variant: "ghost" }),
  "w-full justify-start gap-2 px-2 text-[length:calc(var(--library-font,16px)-1px)] text-ink outline-none",
  "data-highlighted:bg-hover data-disabled:pointer-events-none data-disabled:opacity-50");
const separator = "my-1 h-px bg-line";

// One delegated menu per table. Resolve actions by ID against the current view,
// never by the row index, bulk selection, or the previously inspected paper.
export function PaperRowMenu({ en, rows, disabled, onOpen, onAction, children }: RowMenuProps) {
  const [target, setTarget] = useState<HTMLTableRowElement | null>(null);
  const [notice, setNotice] = useState("");
  const paper = target && !disabled ? rows.find(row => row.paper.id === target.dataset.paperId)?.paper : null;
  useEffect(() => {
    if (!paper) setTarget(null);
  }, [paper]);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(""), 2300);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(en ? "Copied to clipboard" : "已复制到剪贴板");
    } catch {
      setNotice(en ? "Could not copy. Check clipboard access." : "无法复制，请检查剪贴板权限。");
    }
  }

  return <ContextMenu.Root open={!!paper} disabled={disabled} onOpenChange={(open, details) => {
    if (!open) { setTarget(null); return; }
    const el = details.event.target;
    if (el instanceof Element && !disabled) setTarget(el.closest<HTMLTableRowElement>("tr[data-paper-id]"));
  }}>
    <ContextMenu.Trigger render={<tbody />} onKeyDown={event => {
      if (disabled || event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing ||
        !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
      const el = event.target;
      if (!(el instanceof HTMLTableRowElement)) return;
      event.preventDefault();
      // Route keyboard activation through the same pointer-anchored menu.
      const rect = el.getBoundingClientRect();
      const left = el.closest("table")!.parentElement!.getBoundingClientRect().left;
      el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2,
        clientX: Math.max(left, rect.left) + 20, clientY: rect.bottom - 4 }));
    }}>{children}</ContextMenu.Trigger>
    <ContextMenu.Portal>
      <ContextMenu.Positioner className="z-30" collisionPadding={8}>
        <ContextMenu.Popup aria-label={en ? "Paper actions" : "文献操作"} finalFocus={() => target}
          className="max-h-[var(--available-height)] w-[min(244px,calc(100vw-16px))] overflow-auto rounded-lg border border-line bg-elevated p-1 text-ink shadow-lg">
          {paper && <>
            <p className="truncate px-2 py-1.5 text-xs text-ink-muted" title={paper.title}>{paper.title || paper.id}</p>
            <ContextMenu.Item className={item} onClick={() => onOpen(paper.id)}>
              <BookOpen size={15} aria-hidden="true" />{en ? "Open in reader" : "在阅读器打开"}
            </ContextMenu.Item>
            {onAction && <>
              <ContextMenu.Item className={item} onClick={() => onAction("inspect", paper.id)}>
                <PanelRight size={15} aria-hidden="true" />{en ? "Paper details" : "文献信息"}
              </ContextMenu.Item>
              <ContextMenu.Item className={item} onClick={() => onAction("annotate", paper.id)}>
                <Highlighter size={15} aria-hidden="true" />{en ? "Annotations" : "批注"}
              </ContextMenu.Item>
              <ContextMenu.Item className={item} disabled={paper.status === "read"} onClick={() => onAction("read", paper.id)}>
                <Check size={15} aria-hidden="true" />{en ? "Mark as read" : "标为已读"}
              </ContextMenu.Item>
            </>}
            <ContextMenu.Separator className={separator} />
            {paper.title && <ContextMenu.Item className={item} onClick={() => void copy(paper.title!)}>
              <Copy size={15} aria-hidden="true" />{en ? "Copy title" : "复制标题"}
            </ContextMenu.Item>}
            {paper.doi && <ContextMenu.Item className={item} onClick={() => void copy(paper.doi!)}>
              <Link size={15} aria-hidden="true" />{en ? "Copy DOI" : "复制 DOI"}
            </ContextMenu.Item>}
            <ContextMenu.LinkItem className={item} closeOnClick download="paper.bib"
              href={"/api/research/papers/bibtex?" + new URLSearchParams({ paper: paper.id })}>
              <Download size={15} aria-hidden="true" />{en ? "Export BibTeX" : "导出 BibTeX"}
            </ContextMenu.LinkItem>
            {onAction && <>
              <ContextMenu.Separator className={separator} />
              <ContextMenu.Item className={cn(item, "text-danger")} onClick={() => onAction("remove", paper.id)}>
                <Trash2 size={15} aria-hidden="true" />{en ? "Remove from library…" : "从文献库移除…"}
              </ContextMenu.Item>
            </>}
          </>}
        </ContextMenu.Popup>
      </ContextMenu.Positioner>
    </ContextMenu.Portal>
    {notice && createPortal(
      <div role="status" className="pointer-events-none fixed bottom-4 left-1/2 z-40 -translate-x-1/2 rounded-md bg-ink-strong px-3 py-2 text-sm text-surface shadow-md">
        {notice}
      </div>, document.body)}
  </ContextMenu.Root>;
}
