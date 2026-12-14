import { useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { LibraryLayout } from "@/components/layout/libraryLayout";
import { Popover } from "@base-ui/react/popover";
import { Check, Compass, Download, Ellipsis, FileUp, FolderKanban, FolderPlus, ListChecks, Network, PanelRight, Settings, Trash2 } from "lucide-react";
import { withModernQuery } from "@/bridge/router";
import type { ResearchProject } from "@/bridge/studio-api";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { useLibraryExport } from "./useLibraryExport";

export type PaperAction = "assign" | "read" | "remove";

interface LibraryToolbarProps {
  en: boolean;
  projectId: string;
  projects: ResearchProject[];
  count: number;
  total: number;
  busy: boolean;
  batch: boolean;
  selected: string[];
  infoOpen: boolean;
  toggleInfo: () => void;
  onGraph: () => void;
  onImport: () => void;
  onBatch: (batch: boolean) => void;
  onApply: (action: PaperAction, target?: string) => void;
  exportIds?: string[];
  compactFilter?: ReactNode;
  clearFilter?: () => void;
}

const menuItem = cn(buttonVariants({variant: "ghost"}), "w-full justify-start gap-2 px-2");
const popup = "rounded-lg border border-line bg-elevated p-2 text-ink shadow-lg";

function bibHref(projectId: string, ids?: string[]) {
  const params = new URLSearchParams();
  if (projectId) params.set("project", projectId);
  ids?.forEach(id => params.append("paper", id));
  return "/api/research/papers/bibtex" + (params.size ? "?" + params : "");
}

export function LibraryToolbar({ en, projectId, projects, count, total, busy, batch, selected, infoOpen,
  toggleInfo, onGraph, onImport, onBatch, onApply, exportIds, compactFilter, clearFilter }: LibraryToolbarProps) {
  const frame = useContext(LibraryLayout);
  const { exportBibTeX, status } = useLibraryExport(en);
  const [target, setTarget] = useState("");
  const [more, setMore] = useState(false);
  const narrow = (frame?.available ?? Infinity) < 580;
  const tiny = (frame?.available ?? Infinity) < 440;
  const scopeQuery = projectId ? "&project=" + encodeURIComponent(projectId) : "";
  const disabled = busy || !selected.length;
  const assign = en ? "Add to project" : "添加到项目";
  const read = en ? "Mark as read" : "标为已读";
  const remove = en ? "Remove from library…" : "从文献库移除…";
  const download = en ? "Export selected BibTeX" : "导出所选 BibTeX";
  const multi = en ? "Select papers" : "多选";
  const info = en ? "Paper details" : "文献信息";
  const menu = en ? "More paper actions" : "更多文献操作";
  const add = en ? "Import files" : "导入文件";
  const reset = en ? "Clear filters" : "清除筛选";
  const countText = count === total ? total : `${count} / ${total}`;
  const countLabel = en ? `${countText} ${total === 1 ? "paper" : "papers"}` : `${countText} 篇`;
  const selectionText = en ? `${selected.length} / ${count} selected` : `已选 ${selected.length} / ${count} 篇`;
  const summary = <>
    <span className={cn("whitespace-nowrap text-[13px] tabular-nums",
      batch ? "font-medium text-accent" : "text-ink-muted", tiny && "sr-only")} aria-live="polite">
      {!batch && !en && frame?.projectActions ? "文献 · " : ""}
      {batch ? selectionText : countLabel}
    </span>
    {!batch && clearFilter && !narrow && <Button size="sm" variant="ghost" className="text-accent" onClick={clearFilter}>{reset}</Button>}
  </>;
  const actions = batch ? <div role="group" className="flex items-center gap-1" aria-label={en ? "Bulk actions" : "批量操作"}>
    <Button size="icon" variant="ghost" disabled={disabled} aria-label={read} title={read} onClick={() => onApply("read")}><Check size={18} /></Button>
    <Popover.Root>
      <Popover.Trigger render={<Button variant="ghost" size="icon" />} disabled={disabled || !projects.length}
        title={assign} aria-label={assign}><FolderPlus size={18} /></Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={5} align="end" className="z-30">
          <Popover.Popup className={cn(popup, "grid w-64 gap-3 p-3")}>
            <Popover.Title className="text-sm font-medium">{assign}</Popover.Title>
            <select aria-label={en ? "Target project" : "目标项目"} value={target} className="settings-input"
              onChange={e => setTarget(e.target.value)}>
              <option value="">{en ? "Choose project" : "选择项目"}</option>
              {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <Popover.Close render={<Button variant="primary" />} disabled={disabled || !projects.some(p => p.id === target)}
              onClick={() => onApply("assign", target)}>{en ? "Confirm" : "确认添加"}</Popover.Close>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
    <a className={buttonVariants({variant: "ghost", size: "icon", className: disabled ? "opacity-50" : ""})}
      aria-label={download} title={download} aria-disabled={disabled} download="selected.bib" onClick={exportBibTeX}
      href={disabled ? undefined : bibHref(projectId, selected)}><Download size={17} /></a>
    <Button size="icon" variant="ghost" disabled={disabled} aria-label={remove} title={remove} onClick={() => onApply("remove")}><Trash2 size={17} /></Button>
    <Button disabled={busy} onClick={() => onBatch(false)}>{en ? "Done" : "退出多选"}</Button>
  </div> : <div role="group" className="flex items-center gap-1" aria-label={en ? "Paper actions" : "文献操作"}>
    {compactFilter}
    <Button variant="primary" size={narrow ? "icon" : "md"} disabled={busy} title={add} aria-label={add} onClick={onImport}>
      <FileUp size={17} />{!narrow && <span>{add}</span>}
    </Button>
    <span aria-hidden="true" className="mx-1 h-5 w-px bg-line" />
    <Button variant="ghost" size="icon" data-library-select disabled={!count || busy} title={multi} aria-label={multi}
      onClick={() => onBatch(true)}><ListChecks size={18} /></Button>
    <Popover.Root open={more} onOpenChange={setMore}>
      <Popover.Trigger render={<Button variant="ghost" size="icon" />} aria-label={menu} title={menu}>
        <Ellipsis size={18} />
      </Popover.Trigger>
      {more && <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="end" className="z-30">
          <Popover.Popup className={cn(popup,"max-h-[var(--available-height)] max-w-[calc(100vw-16px)] overflow-auto")} aria-label={menu}>
            {frame?.projectActions && <div className="mb-1 border-b border-line pb-2" onClick={() => setMore(false)}>
              {frame.projectActions}
            </div>}
            {clearFilter && narrow && <Button variant="ghost" className={menuItem} onClick={() => { clearFilter(); setMore(false); }}>{reset}</Button>}
            <a className={menuItem} href={withModernQuery("/lab?skill=discover" + scopeQuery)}><Compass size={16} />{en ? "Discover papers" : "发现论文"}</a>
            <Button className={menuItem} variant="ghost" onClick={onGraph}><Network size={16} />{en ? "Knowledge graph" : "知识图谱"}</Button>
            {projectId && !frame?.projectActions && <a className={menuItem} href={withModernQuery("/research?view=overview" + scopeQuery)}>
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
