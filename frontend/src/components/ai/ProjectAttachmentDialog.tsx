import { useEffect, useRef, useState } from "react";
import { BookOpen, FileText, Notebook, Paperclip, X } from "lucide-react";
import { attachmentKey, fileKey, listChatAttachments, MAX_ATTACHMENTS, MAX_MATERIAL_BYTES, type ChatAttachment } from "@/bridge/lab-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";

export { fileKey };

export function ProjectAttachmentDialog({ projects, scope, selected, localFiles, reservedCount = 0, onApply, onClose, locale }: {
  projects: ResearchProject[]; scope: string; selected: ChatAttachment[]; localFiles?: File[];
  reservedCount?: number;
  onApply: (items: ChatAttachment[], files: File[]) => void; onClose: () => void; locale: "en" | "zh-CN";
}) {
  const en = locale === "en";
  const roundtable = localFiles !== undefined;
  const fileInput = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState(localFiles ?? []);
  const tooLarge = files.some(file => file.size > MAX_MATERIAL_BYTES);
  const [project, setProject] = useState(scope);
  const projectId = roundtable ? project : (project || projects[0]?.id || "");
  const [kind, setKind] = useState<ChatAttachment["kind"]>("paper");
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState(selected);
  const count = selection.length + files.length;
  const clearing = !count && (selected.length > 0 || !!localFiles?.length);
  const tooMany = count + reservedCount > MAX_ATTACHMENTS;
  const otherProject = selection.some(item => item.projectId && item.projectId !== scope);
  const [items, setItems] = useState<ChatAttachment[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setItems([]);
    setError("");
    const canLoad = projectId ? projects.some(p => p.id === projectId) : (roundtable && kind === "paper");
    setLoading(canLoad);
    if (canLoad) {
      // A missing folder should not hide the project's stored text documents.
      const sources: ChatAttachment["kind"][] = kind === "file" ? ["file", "material"] : [kind];
      void Promise.allSettled(sources.map(source => listChatAttachments(projectId, source, signal))).then(results => {
        if (signal.aborted) return;
        setItems(results.flatMap(result => result.status === "fulfilled" ? result.value : []));
        setError(results.flatMap(result => result.status === "rejected" ? [String(result.reason?.message || result.reason)] : []).join(" · "));
        setLoading(false);
      });
    }
    return () => controller.abort();
  }, [projectId, kind, roundtable, projects]);

  const visible = items.filter(item => (item.title + " " + (item.meta || "")).toLowerCase().includes(query.trim().toLowerCase()));
  const title = roundtable ? (en ? "Add discussion materials" : "添加讨论材料") : (en ? "Choose from a project" : "从项目中选择");
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent title={title} closeLabel={en ? "Close" : "关闭"} className="w-[min(520px,calc(100vw-40px))]"
      footer={<><span role="status" className="mr-auto text-xs text-ink-muted">
          {roundtable ? `${en ? "Selected" : "已选择"} · ${count}` : en ? `${count} selected` : `已选 ${count} 项`}</span>
        <Button variant="ghost" onClick={onClose}>{en ? "Cancel" : "取消"}</Button>
        <Button variant="primary" disabled={tooLarge || tooMany || (!count && !clearing)} onClick={() => onApply(selection, files)}>
          {clearing ? (en ? "Clear selection" : "清空所选") : roundtable ? (en ? "Add" : "添加") : (en ? "Add selected" : "确认添加")}
        </Button></>}>
      <div className="space-y-3 text-sm">
        {roundtable && <>
          <input type="file" hidden multiple ref={fileInput} aria-label={en ? "Local files" : "本地文件"}
            onChange={e => {
              const next = new Map(files.map(file => [fileKey(file), file]));
              for (const file of e.target.files ?? []) next.set(fileKey(file), file);
              setFiles([...next.values()]);
              e.target.value = "";
            }} />
          <Button onClick={() => fileInput.current?.click()}>
            <Paperclip size={15} aria-hidden="true" />{en ? "Choose local files" : "选择本地文件"}
          </Button>
          {files.map(file => <div key={fileKey(file)} className="flex items-center gap-2 text-xs">
            <span className="min-w-0 flex-1 truncate" title={file.name}>{file.name}</span>
            <span className={file.size > MAX_MATERIAL_BYTES ? "text-danger" : "text-ink-muted"}>
              {Math.ceil(file.size / 1024)} KiB
            </span>
            <Button size="icon" variant="ghost" aria-label={`${en ? "Remove" : "移除"} ${file.name}`}
              onClick={() => setFiles(files.filter(item => item !== file))}><X size={14} aria-hidden="true" /></Button>
          </div>)}
          {tooLarge && <p role="alert" className="text-danger">
            {en ? "Remove files over 12 MiB before continuing." : "请先移除超过 12 MiB 的文件。"}
          </p>}
        </>}
        <label className="flex items-center gap-3">{en ? "Project" : "项目"}
          <select className="min-w-0 flex-1 rounded-md border border-line bg-surface p-1.5" value={projectId}
            onChange={e => {
              setProject(e.target.value);
              setQuery("");
              setItems([]);
              if (!e.target.value) setKind("paper");
            }}>
            {roundtable && <option value="">{en ? "All papers" : "全部文献"}</option>}
            {!roundtable && !projects.length && <option value="">{en ? "No projects" : "暂无项目"}</option>}
            {projectId && !projects.some(p => p.id === projectId) &&
              <option value={projectId} disabled>{en ? "Project unavailable" : "项目不可用"}</option>}
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div role="group" aria-label={en ? "Source type" : "资料类型"} className="flex flex-wrap gap-1">
          {(["paper", "note", "file"] as const).map((key, i) =>
            <Button key={key} size="sm" variant={kind === key ? "secondary" : "ghost"}
              disabled={!projectId && key !== "paper"} aria-pressed={kind === key}
              onClick={() => { if (kind !== key) { setItems([]); setKind(key); } }}>
              {(en ? ["Papers", "Notes", "Project files"] : ["论文", "笔记", "项目文档"])[i]}
            </Button>)}
        </div>
        <input type="search" className="w-full rounded-md border border-line bg-surface p-2"
          value={query} onChange={e => setQuery(e.target.value)} aria-label={en ? "Search sources" : "搜索资料"}
          placeholder={en ? "Search sources…" : "搜索资料…"} />
        <div role="group" aria-label={en ? "Available sources" : "可选资料"} className="max-h-[30vh] min-h-24 overflow-auto">
          {error ? <p role="alert" className="text-danger">{error}</p> :
            loading ? <p role="status">{en ? "Loading…" : "加载中…"}</p> :
            !visible.length && <p className="text-ink-muted">{query.trim()
              ? en ? "No matching sources" : "没有匹配的资料"
              : !projectId && !roundtable ? en ? "No projects available." : "暂无可用项目。"
              : kind === "paper" ? en ? "No papers yet." : "暂无论文。"
              : kind === "note" ? en ? "No notes yet." : "暂无笔记。"
              : en ? "No project files yet." : "暂无项目文档。"}</p>}
          {visible.map(item => {
            const key = attachmentKey(item);
            const Icon = item.kind === "paper" ? BookOpen : item.kind === "note" ? Notebook : FileText;
            return <label key={key} className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-subtle has-checked:bg-subtle">
              <input type="checkbox" data-checkbox-role="selection" aria-label={item.title} className="shrink-0 accent-accent"
                checked={selection.some(s => attachmentKey(s) === key)}
                onChange={e => setSelection(e.target.checked ? [...selection, item] : selection.filter(s => attachmentKey(s) !== key))} />
              <Icon size={16} className="shrink-0 text-ink-muted" aria-hidden="true" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{item.title}
                {item.meta && <small className="block text-[11px] text-ink-muted">{item.meta}</small>}
              </span>
            </label>;
          })}
        </div>
        {otherProject && <p className="text-xs text-ink-muted">{en
          ? "Only excerpts from the selected sources in other projects will be shared."
          : "其他项目仅分享所选资料的摘录。"}</p>}
        {tooMany && <p role="alert" className="text-danger">{roundtable
          ? (en ? "Choose up to 12 materials including shared background." : "每次最多添加 12 项材料，含共享背景。")
          : (en ? "Select at most 12 attachments including external files." : "每次最多添加 12 项，含外部文件。")}</p>}
      </div>
    </DialogContent>
  </Dialog>;
}
