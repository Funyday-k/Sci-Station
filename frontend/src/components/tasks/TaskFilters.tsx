import { useState } from "react";
import { Tags } from "lucide-react";
import { requestJSON } from "@/bridge/api-client";
import type { ResearchProject } from "@/bridge/studio-api";
import { textColorForHex } from "@/components/research/ProjectBadge";
import { eventSource, type CalendarItem } from "@/components/research/schedule";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { tagEndpoint, taskLabels, type TagCatalog, type TaskFilter } from "./taskModel";

function TagStyles({en, catalog, updated}: {en: boolean; catalog: TagCatalog; updated: (data: TagCatalog) => void}) {
  const [name, setName] = useState("");
  const [color, setColor] = useState("#DBEAFE");
  const [textColor, setTextColor] = useState("");
  function choose(value: string) {
    setName(value);
    const tag = catalog.tags.find(t => t.name === value.trim());
    setColor(tag?.definition?.color || "#DBEAFE");
    setTextColor(tag?.definition?.textColor || "");
  }
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const selected = catalog.tags.find(t => t.name === name.trim());
  async function change(operation: "set" | "delete") {
    if (pending || !name.trim()) return;
    setPending(true); setError("");
    try {
      const data = await requestJSON<TagCatalog>(tagEndpoint, {
        method: "PATCH", body: {name:name.trim(), revision:catalog.revision, operation, color, textColor},
      });
      updated(data); choose("");
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setPending(false); }
  }
  return <details className="border-t border-line pt-3">
    <summary className="cursor-pointer"><Tags className="mr-1 inline-block" size={14} />{en ? "Manage task tags" : "管理任务标签"}</summary>
    <div className="mt-2 flex max-h-28 flex-wrap gap-1 overflow-y-auto">
      {catalog.tags.map(t => <Button key={t.name} size="sm" disabled={pending} onClick={() => choose(t.name)}>
        <span className="size-2 rounded-full bg-ink-muted" style={{backgroundColor:t.definition?.color}} />
        <span className="max-w-48 truncate">{t.name}</span>
      </Button>)}
    </div>
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <input className="settings-input flex-1" maxLength={80} disabled={pending} aria-label={en ? "Tag name" : "标签名称"}
        placeholder={en ? "Tag name" : "标签名称"} value={name} onChange={e => choose(e.target.value)} />
      <Button size="sm" disabled={pending || !name.trim()} onClick={() => void change("set")}>{en ? "Save tag" : "保存标签"}</Button>
    </div>
    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
      <label className="flex items-center gap-1">{en ? "Background" : "背景色"}
        <input className="w-7" type="color" disabled={pending} value={color} onChange={e => setColor(e.target.value)} />
      </label>
      <label className="flex items-center gap-1">{en ? "Text" : "文字色"}
        <input type="color" className="w-7" disabled={pending} value={textColor || textColorForHex(color)}
          onChange={e => setTextColor(e.target.value)} />
      </label>
      {textColor && <Button size="sm" variant="ghost" disabled={pending} onClick={() => setTextColor("")}>
        {en ? "Auto" : "自动"}</Button>}
      <span className="max-w-32 truncate rounded-sm px-2 py-1" style={{backgroundColor:color, color:textColor || textColorForHex(color)}}>
        {name.trim() || (en ? "Preview" : "预览")}
      </span>
    </div>
    {selected?.definition && <Button size="sm" className="mt-2" disabled={pending} onClick={() => void change("delete")}>
      {en ? "Reset style and keep assignments" : "移除自定义样式，保留任务标签"}</Button>}
    {error && <p role="alert" className="text-danger">{error}</p>}
  </details>;
}

export function TaskFilters({en, value, projects, defaultScope, tags, catalog, updated, apple, sources, onApply, close}: {
  en: boolean; value: TaskFilter; projects: ResearchProject[]; defaultScope: string; tags: string[];
  sources: CalendarItem[]; catalog: TagCatalog | null; updated: (data: TagCatalog) => void; apple: boolean;
  onApply: (filter: TaskFilter) => void; close: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const calendars = new Map(sources.map(item => [eventSource(item), item]));
  function toggle(key: "tags" | "hiddenCalendars", name: string) {
    const values = draft[key];
    setDraft({...draft, [key]: values.includes(name) ? values.filter(v => v !== name) : [...values, name]});
  }
  const all = en ? "All" : "全部";
  return <Dialog open onOpenChange={v => {if (!v) close();}}>
    <DialogContent title={en ? "Filter tasks" : "筛选任务"} closeLabel={en ? "Close" : "关闭"}
      footer={<>
        <Button size="sm" variant="ghost" onClick={() => onApply({scope:defaultScope,kind:"",tags:[],events:true,hiddenCalendars:[]})}>
          {en ? "Clear filters" : "清除筛选"}</Button>
        <div className="flex gap-2">
          <Button onClick={close}>{en ? "Cancel" : "取消"}</Button>
          <Button variant="primary" onClick={() => onApply(draft)}>{en ? "Apply" : "应用"}</Button>
        </div>
      </>}>
      <div className="grid gap-3 text-[13px]">
        <label className="grid gap-1">{en ? "Project scope" : "项目范围"}
          <select value={draft.scope} className="settings-input" onChange={e=>setDraft({...draft,scope:e.target.value})}>
            <option value="">{en ? "All projects" : "全部项目"}</option>
            <option value=":unassigned">{en ? "Unassigned" : "未分配"}</option>
            {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="grid gap-1">{en ? "Type" : "类型"}
          <select value={draft.kind} className="settings-input" onChange={e=>setDraft({...draft,kind:e.target.value})}>
            <option value="">{all}</option>
            {Object.entries(taskLabels(en).types).map(([k,v])=><option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        {tags.length > 0 && <fieldset className="flex max-h-28 flex-wrap gap-x-4 gap-y-1 overflow-auto">
          <legend className="mb-1">{en ? "Any of these tags" : "匹配任一标签"}</legend>
          {tags.map(tag => <label key={tag} className="flex min-w-0 items-center gap-1.5">
            <input type="checkbox" className="accent-accent" checked={draft.tags.includes(tag)}
              onChange={()=>toggle("tags",tag)} /><span className="truncate">{tag}</span>
          </label>)}
        </fieldset>}
        {apple && <label className="flex items-center gap-2">
          <input type="checkbox" className="accent-accent" checked={draft.events} onChange={e=>setDraft({...draft,events:e.target.checked})} />
          {en ? "Include system events and reminders" : "在日历中显示系统日程与提醒事项"}
        </label>}
        {apple && draft.events && calendars.size > 0 && <div className="grid max-h-24 gap-1 overflow-y-auto pl-4">
          {[...calendars].map(([key,item]) => <label key={key} className="flex items-center gap-1.5">
            <input type="checkbox" checked={!draft.hiddenCalendars.includes(key)} className="accent-accent"
              onChange={()=>toggle("hiddenCalendars",key)} />
            <span className="truncate">{item.calendar || (item.kind === "event" ? en ? "Calendar" : "日历" : en ? "Reminders" : "提醒事项")}</span>
          </label>)}
        </div>}
        {catalog && <TagStyles en={en} catalog={catalog} updated={updated} />}
      </div>
    </DialogContent>
  </Dialog>;
}
