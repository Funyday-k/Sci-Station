import { useEffect, useState } from "react";
import { attachmentKey, listChatAttachments, type ChatAttachment } from "@/bridge/lab-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";

export function ProjectAttachmentDialog({ projects, scope, selected, onApply, onClose, locale }: {
  projects: ResearchProject[]; scope: string; selected: ChatAttachment[];
  onApply: (items: ChatAttachment[]) => void; onClose: () => void; locale: "en" | "zh-CN";
}) {
  const en = locale === "en";
  const [project, setProject] = useState(scope);
  const projectId = project || projects[0]?.id || "";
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
    setLoading(!!projectId);
    if (projectId) void listChatAttachments(projectId, kind)
      .then(rows => { if (current) setItems(rows); })
      .catch(err => { if (current) setError(String(err.message || err)); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [projectId, kind]);

  const visible = items.filter(item => item.title.toLowerCase().includes(query.trim().toLowerCase()));
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent title={en ? "Attach project sources" : "引用资料"} closeLabel={en ? "Close" : "关闭"}
      footer={<><span className="text-xs text-ink-muted">{en ? "Selected" : "已选择"} · {selection.length}</span>
        <Button variant="primary" onClick={() => onApply(selection)}>{en ? "Apply" : "确认引用"}</Button></>}>
      <div className="space-y-3 text-sm">
        <label className="flex items-center gap-3">{en ? "Project" : "项目"}
          <select className="min-w-0 flex-1 rounded-md border border-line bg-surface p-1.5" value={projectId}
            onChange={e => setProject(e.target.value)}>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-1">
          {(["paper", "note", "file"] as const).map((key, i) =>
            <Button key={key} size="sm" variant={kind === key ? "secondary" : "ghost"}
              aria-pressed={kind === key} onClick={() => setKind(key)}>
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
