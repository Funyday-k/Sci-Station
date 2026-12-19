import { useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { LibraryLayout } from "@/components/layout/libraryLayout";
import { Popover } from "@base-ui/react/popover";
import { Compass, Download, Ellipsis, FileUp, FolderKanban, Network, PanelRight, Settings } from "lucide-react";
import { withModernQuery } from "@/bridge/router";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { currentBibQuery, useLibraryExport } from "./useLibraryExport";

export type PaperAction = "read" | "remove" | "organizeTags" | "organizeProjects";

interface LibraryToolbarProps {
  en: boolean;
  projectId: string;
  count: number;
  selectedCount: number;
  total: number;
  busy: boolean;
  infoOpen: boolean;
  toggleInfo: () => void;
  onGraph: () => void;
  onImport: () => void;
  exportIds?: string[];
  compactFilter?: ReactNode;
  clearFilter?: () => void;
}

const menuItem = cn(buttonVariants({variant: "ghost"}), "w-full justify-start gap-2 px-2");
const popup = "rounded-lg border border-line bg-elevated p-2 text-ink shadow-lg";

function bibHref(projectId: string, ids?: string[]) {
  return "/api/research/papers/bibtex" + currentBibQuery(projectId, ids);
}

export function LibraryToolbar({ en, projectId, count, total, busy, selectedCount, infoOpen,
  toggleInfo, onGraph, onImport, exportIds, compactFilter, clearFilter }: LibraryToolbarProps) {
  const frame = useContext(LibraryLayout);
  const { exportBibTeX, status } = useLibraryExport(en);
  const [more, setMore] = useState(false);
  const narrow = (frame?.available ?? Infinity) < 580;
  const tiny = (frame?.available ?? Infinity) < 440;
  const scopeQuery = projectId ? "&project=" + encodeURIComponent(projectId) : "";
  const info = en ? "Paper details" : "文献信息";
  const menu = en ? "More paper actions" : "更多文献操作";
  const add = en ? "Import files" : "导入文件";
  const reset = en ? "Clear filters" : "清除筛选";
  const countText = count === total ? total : `${count} / ${total}`;
  const countLabel = en ? `${countText} ${total === 1 ? "paper" : "papers"}` : `${countText} 篇`;
  const multiple = selectedCount > 1;
  const selectionText = en ? `${selectedCount} selected` : `已选 ${selectedCount} 篇`;
  const summary = <>
    <span className={cn("whitespace-nowrap text-[13px] tabular-nums",
      multiple ? "font-medium text-accent" : "text-ink-muted", tiny && "sr-only")} aria-live="polite">
      {multiple ? selectionText : countLabel}
    </span>
    {clearFilter && !narrow && <Button size="sm" variant="ghost" className="text-accent" onClick={clearFilter}>{reset}</Button>}
  </>;
  const actions = <div role="group" className="flex items-center gap-1" aria-label={en ? "Paper actions" : "文献操作"}>
    {compactFilter}
    <Button variant="primary" size={narrow ? "icon" : "md"} disabled={busy} title={add} aria-label={add} onClick={onImport}>
      <FileUp size={17} />{!narrow && <span>{add}</span>}
    </Button>
    <Popover.Root open={more} onOpenChange={setMore}>
      <Popover.Trigger render={<Button variant="ghost" size="icon" />} aria-label={menu} title={menu}>
        <Ellipsis size={18} />
      </Popover.Trigger>
      {more && <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="end" className="z-30">
          <Popover.Popup className={cn(popup,"max-h-[var(--available-height)] max-w-[calc(100vw-16px)] overflow-auto")} aria-label={menu}>
            {clearFilter && narrow && <Button variant="ghost" className={menuItem} onClick={() => { clearFilter(); setMore(false); }}>{reset}</Button>}
            <a className={menuItem} href={withModernQuery("/lab?skill=discover" + scopeQuery)}><Compass size={16} />{en ? "Discover papers" : "发现论文"}</a>
            <Button className={menuItem} variant="ghost" onClick={onGraph}><Network size={16} />{en ? "Knowledge graph" : "知识图谱"}</Button>
            {projectId && <a className={menuItem} href={withModernQuery("/research?view=overview" + scopeQuery)}>
              <FolderKanban size={16} />{en ? "Project overview" : "项目概览"}</a>}
            <a className={menuItem} aria-disabled={!count} onClick={exportBibTeX} download={projectId ? "project.bib" : "library.bib"}
              href={count ? bibHref(projectId,exportIds) : undefined}><Download size={16} />
              {exportIds ? en ? "Filtered BibTeX" : "当前结果 BibTeX" : projectId ? en ? "Project BibTeX" : "项目 BibTeX" : en ? "All BibTeX" : "全部 BibTeX"}
            </a>
            {compactFilter && <a className={menuItem} href={withModernQuery("/settings" + (scopeQuery ? "?" + scopeQuery.slice(1) : ""))}>
              <Settings size={16} />{en ? "Settings" : "设置"}</a>}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>}
    </Popover.Root>
    <Button variant="ghost" size="icon" data-library-details aria-pressed={infoOpen} aria-controls="library-inspector"
      title={infoOpen ? en ? "Hide details" : "收起文献信息" : en ? "Show details" : "显示文献信息"} aria-label={info}
      className="aria-pressed:bg-accent-soft aria-pressed:text-accent" onClick={toggleInfo}><PanelRight size={18} /></Button>
  </div>;

  if (!frame) return <>{status}{summary}{actions}</>;
  return <>
    {status}
    {frame.countSlot && createPortal(summary, frame.countSlot)}
    {frame.toolbarSlot && createPortal(actions, frame.toolbarSlot)}
  </>;
}
