import { useEffect, useState, type ReactNode } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { BookOpen, Check, Copy, Download, FolderMinus, FolderPlus, Highlighter, History, Link, Minus, PanelRight, Pencil, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import type { ResearchPaper } from "@/bridge/research-api";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { useLibraryExport } from "./useLibraryExport";
import type { PaperRow } from "./libraryDisplay";

export type PaperRowAction = "read" | "inspect" | "annotate" | "remove" | "editMetadata" | "updateSource" |
  "addProjects" | "removeProjects" | "addTags" | "removeTags" | "manageTags" | "export";

interface RowMenuProps {
  en: boolean;
  rows: PaperRow[];
  selected: ReadonlySet<string>;
  disabled: boolean;
  onOpen: (id: string) => void;
  onTarget: (id: string) => void;
  onAction: (action: PaperRowAction, records: ResearchPaper[]) => void;
  children: ReactNode;
}

const item = cn(buttonVariants({ variant: "ghost" }),
  "w-full justify-start gap-2 px-2 text-[length:calc(var(--library-font,16px)-1px)] text-ink outline-none",
  "[&>svg]:shrink-0 data-highlighted:bg-hover data-disabled:pointer-events-none data-disabled:opacity-50");
const separator = "my-1 h-px bg-line";

export function PaperRowMenu({ en, rows, selected, disabled, onOpen, onTarget, onAction, children }: RowMenuProps) {
  const [target, setTarget] = useState<HTMLTableRowElement | null>(null);
  const { status, setNotice } = useLibraryExport(en);
  const paper = target && !disabled ? rows.find(row => row.paper.id === target.dataset.paperId)?.paper : null;
  const records = !paper ? [] : selected.has(paper.id)
    ? rows.filter(row => selected.has(row.paper.id)).map(row => row.paper) : [paper];
  const single = records.length === 1 ? paper : null;
  useEffect(() => {
    if (!paper && target) setTarget(null);
  }, [paper, target]);

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(en ? "Copied to clipboard" : "已复制到剪贴板");
    } catch {
      setNotice(en ? "Could not copy. Check clipboard access." : "无法复制，请检查剪贴板权限。");
    }
  }

  function act(action: PaperRowAction) {
    onAction(action, records);
  }

  return <ContextMenu.Root open={records.length > 0} disabled={disabled} onOpenChange={(open, details) => {
    if (!open) { setTarget(null); return; }
    const node = details.event.target;
    const row = node instanceof Element && node.closest<HTMLTableRowElement>("tr[data-paper-id]");
    if (!disabled && row && row.dataset.paperId) {
      onTarget(row.dataset.paperId);
      setTarget(row);
    }
  }}>
    <ContextMenu.Trigger render={<tbody />} onKeyDown={event => {
      if (disabled || event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing ||
        !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
      const el = event.target;
      if (!(el instanceof HTMLTableRowElement)) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const left = el.closest("table")!.parentElement!.getBoundingClientRect().left;
      el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2,
        clientX: Math.max(left, rect.left) + 20, clientY: rect.bottom - 4 }));
    }}>{children}</ContextMenu.Trigger>
    {paper && <ContextMenu.Portal>
      <ContextMenu.Positioner className="z-30" collisionPadding={8}>
        <ContextMenu.Popup aria-label={en ? "Paper actions" : "文献操作"} finalFocus={() => target}
          className="max-h-[var(--available-height)] w-[min(260px,calc(100vw-16px))] overflow-auto rounded-lg border border-line bg-elevated p-1 text-ink shadow-lg">
          <p className="truncate px-2 py-1.5 text-xs text-ink-muted" title={single ? paper.title : undefined}>
            {single ? paper.title || paper.id : en ? `${records.length} papers selected` : `已选 ${records.length} 篇文献`}
          </p>
          {single && <>
            <ContextMenu.Item className={item} onClick={() => onOpen(single.id)}>
              <BookOpen size={15} aria-hidden="true" />{en ? "Open in reader" : "在阅读器打开"}
            </ContextMenu.Item>
            <ContextMenu.Item className={item} onClick={() => act("inspect")}>
              <PanelRight size={15} aria-hidden="true" />{en ? "Paper details" : "文献信息"}
            </ContextMenu.Item>
            <ContextMenu.Item className={item} onClick={() => act("annotate")}>
              <Highlighter size={15} aria-hidden="true" />{en ? "Annotations" : "批注"}
            </ContextMenu.Item>
            <ContextMenu.Item className={item} onClick={() => act("editMetadata")}>
              <Pencil size={15} aria-hidden="true" />{en ? "Edit all metadata…" : "编辑全部元数据…"}
            </ContextMenu.Item>
            <ContextMenu.Item className={item} onClick={() => act("updateSource")}>
              <History size={15} aria-hidden="true" />{en ? "Preview source version update…" : "预览来源版本更新…"}
            </ContextMenu.Item>
            <ContextMenu.Separator className={separator} />
          </>}
          <ContextMenu.Item className={item} onClick={() => act("addProjects")}>
            <FolderPlus size={15} aria-hidden="true" />{en ? "Add to projects…" : "加入项目…"}
          </ContextMenu.Item>
          <ContextMenu.Item className={item} disabled={!records.some(record => record.project_ids?.length)} onClick={() => act("removeProjects")}>
            <FolderMinus size={15} aria-hidden="true" />{en ? "Remove from projects…" : "移出项目…"}
          </ContextMenu.Item>
          <ContextMenu.Separator className={separator} />
          <ContextMenu.Item className={item} onClick={() => act("addTags")}>
            <Plus size={15} aria-hidden="true" />{en ? "Add tags…" : "添加标签…"}
          </ContextMenu.Item>
          <ContextMenu.Item className={item} disabled={!records.some(record => record.tags?.length)} onClick={() => act("removeTags")}>
            <Minus size={15} aria-hidden="true" />{en ? "Remove tags…" : "移除标签…"}
          </ContextMenu.Item>
          <ContextMenu.Item className={item} onClick={() => act("manageTags")}>
            <SlidersHorizontal size={15} aria-hidden="true" />{en ? "Manage tags…" : "管理标签…"}
          </ContextMenu.Item>
          <ContextMenu.Separator className={separator} />
          <ContextMenu.Item className={item} disabled={records.every(record => record.status === "read")} onClick={() => act("read")}>
            <Check size={15} aria-hidden="true" />{en ? "Mark as read" : "标为已读"}
          </ContextMenu.Item>
          {single?.title && <ContextMenu.Item className={item} onClick={() => void copy(single.title!)}>
            <Copy size={15} aria-hidden="true" />{en ? "Copy title" : "复制标题"}
          </ContextMenu.Item>}
          {single?.doi && <ContextMenu.Item className={item} onClick={() => void copy(single.doi!)}>
            <Link size={15} aria-hidden="true" />{en ? "Copy DOI" : "复制 DOI"}
          </ContextMenu.Item>}
          <ContextMenu.Item className={item} onClick={() => act("export")}>
            <Download size={15} aria-hidden="true" />{en ? "Export references…" : "导出引用…"}
          </ContextMenu.Item>
          <ContextMenu.Item className={cn(item, "text-danger")} onClick={() => act("remove")}>
            <Trash2 size={15} aria-hidden="true" />{en ? "Remove from library…" : "从文献库移除…"}
          </ContextMenu.Item>
        </ContextMenu.Popup>
      </ContextMenu.Positioner>
    </ContextMenu.Portal>}
    {status}
  </ContextMenu.Root>;
}
