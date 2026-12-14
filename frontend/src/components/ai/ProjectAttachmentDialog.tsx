import { useEffect, useRef, useState } from "react";
import { Paperclip, X } from "lucide-react";
import { attachmentKey, listChatAttachments, type ChatAttachment } from "@/bridge/lab-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";

// Mirrors meeting.MaxMaterialBytes, enforced by /api/studio/materials.
const MAX_MATERIAL_BYTES = 12 * 1024 * 1024;

export function fileKey(file: File) {
  return JSON.stringify([file.name, file.size, file.lastModified]);
}

export function ProjectAttachmentDialog({ projects, scope, selected, localFiles, onApply, onClose, locale }: {
  projects: ResearchProject[]; scope: string; selected: ChatAttachment[]; localFiles?: File[];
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
  const [items, setItems] = useState<ChatAttachment[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let current = true;
    setItems([]);
    setError("");
    const canLoad = !!projectId || (roundtable && kind === "paper");
    setLoading(canLoad);
    if (canLoad) void listChatAttachments(projectId, kind)
      .then(rows => { if (current) setItems(rows); })
      .catch(err => { if (current) setError(String(err.message || err)); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [projectId, kind, roundtable]);

  const visible = items.filter(item => item.title.toLowerCase().includes(query.trim().toLowerCase()));
  const title = roundtable ? (en ? "Add discussion materials" : "添加讨论材料") : (en ? "Attach project sources" : "引用资料");
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent title={title} closeLabel={en ? "Close" : "关闭"}
      footer={<><span className="text-xs text-ink-muted">{en ? "Selected" : "已选择"} · {selection.length + files.length}</span>
        <Button variant="primary" disabled={tooLarge} onClick={() => onApply(selection, files)}>
          {roundtable ? (en ? "Add" : "添加") : (en ? "Apply" : "确认引用")}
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
              if (!e.target.value) setKind("paper");
            }}>
            {roundtable && <option value="">{en ? "All papers" : "全部文献"}</option>}
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-1">
          {(["paper", "note", "file"] as const).map((key, i) =>
            <Button key={key} size="sm" variant={kind === key ? "secondary" : "ghost"}
              disabled={!projectId && key !== "paper"} aria-pressed={kind === key} onClick={() => setKind(key)}>
              {(en ? ["Papers", "Notes", "Project files"] : ["论文", "笔记", "项目文档"])[i]}
            </Button>)}
        </div>
        <input type="search" className="w-full rounded-md border border-line bg-surface p-2"
          value={query} onChange={e => setQuery(e.target.value)} aria-label={en ? "Search sources" : "搜索资料"}
          placeholder={en ? "Search sources…" : "搜索资料…"} />
        {error ? <p role="alert" className="text-danger">{error}</p> :
          loading ? <p role="status">{en ? "Loading…" : "加载中…"}</p> :
          !visible.length && <p className="text-ink-muted">{en ? "No matching sources" : "没有匹配的资料"}</p>}
        {visible.map(item => {
          const key = attachmentKey(item);
          return <label key={key} className="flex items-start gap-2 break-all">
            <input type="checkbox" className="mt-1" checked={selection.some(s => attachmentKey(s) === key)}
              onChange={e => setSelection(e.target.checked ? [...selection, item] : selection.filter(s => attachmentKey(s) !== key))} />
            {item.title}
          </label>;
        })}
      </div>
    </DialogContent>
  </Dialog>;
}
