import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useSpaLeaveGuard } from "@/bridge/router";
import { ApiError, requestJSON } from "@/bridge/api-client";
import { createProjectTask, fetchPapers, taskEndpoint, updateProjectTask, type ResearchPaper, type ResearchTask } from "@/bridge/research-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { suggestions, taskLabels, taskPapers, taskProjects, type TaskFields } from "./taskModel";

type Operation = "save" | "remove" | "publish";
export interface EditTarget { task?: ResearchTask; date?: string; project: string }

function initialFields({ task, project, date }: EditTarget): TaskFields {
  return {
    title: task?.title ?? "", description: task?.description ?? "", kind: task?.kind || "general",
    status: task?.status || "open", priority: task?.priority || "medium",
    startDate: task?.startDate || "", dueDate: task?.dueDate || date || "", dueTime: task?.dueTime || "",
    tags: task?.tags ?? [], projectIds: task ? taskProjects(task) : project ? [project] : [],
    relatedPaperIds: task ? taskPapers(task) : [],
  };
}

export function TaskEditor({ en, today, target, projects, papers, tagNames, apple, close, saved, refresh }: {
  en: boolean; today: string; target: EditTarget; projects: ResearchProject[]; papers: ResearchPaper[];
  tagNames: string[]; apple: boolean; close: () => void;
  saved: (task: ResearchTask, removed: boolean) => void; refresh: () => void;
}) {
  const { task, project } = target;
  const [draft, setDraft] = useState(() => initialFields(target));
  const [pendingTags, setPendingTags] = useState("");
  const [newId] = useState(() => crypto.randomUUID());
  const [catalog, setCatalog] = useState(papers);
  const [query, setQuery] = useState("");
  const [allPapers, setAllPapers] = useState(!project);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [review, setReview] = useState<Operation>("save");
  const [missingPapers, setMissingPapers] = useState(false);
  const formId = useId();
  const labels = taskLabels(en);
  const disabled = saving || conflict || !!task && !task.revision;
  const same = JSON.stringify(initialFields(target)) === JSON.stringify(draft) && !pendingTags.trim();
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const released = useRef(false);
  function finish() {
    released.current = true;
    close();
  }
  const guard = useCallback((retry: () => void) => {
    if (released.current || (!saving && same)) return true;
    if (!saving) setLeave(previous => previous ?? retry);
    return false;
  }, [same, saving]);
  useSpaLeaveGuard(guard, true);
  useEffect(() => {
    if (same) return;
    function protect(event: BeforeUnloadEvent) {
      if (!released.current) event.preventDefault();
    }
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [same]);
  useEffect(() => {
    let active = true;
    void fetchPapers().then(rows => { if (active) setCatalog(rows); })
      .catch(() => { if (active) setMissingPapers(true); });
    return () => { active = false; };
  }, []);
  function patch(values: Partial<TaskFields>) { setDraft(old => ({...old, ...values})); }
  function member(key: "projectIds" | "tags" | "relatedPaperIds", value: string, label: string) {
    const values = draft[key];
    return <label key={value} className="flex min-w-0 cursor-pointer items-center gap-1.5">
      <input className="size-3.5 shrink-0 accent-accent" type="checkbox" checked={values.includes(value)}
        onChange={e => patch({[key]: e.target.checked ? [...values, value] : values.filter(v => v !== value)})} />
      <span title={label} className="truncate">{label}</span>
    </label>;
  }
  function select(key: "status" | "priority" | "kind", title: string, choices: Record<string, string>) {
    return <label className="grid min-w-0 gap-1">{title}
      <select className="settings-input w-full" value={draft[key]} onChange={e => patch({[key]:e.target.value})}>
        {Object.entries(choices).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
      </select>
    </label>;
  }
  async function submit() {
    if (disabled) return;
    setError("");
    if (review === "save") {
      if (!draft.title.trim()) return setError(en ? "Enter a task title." : "请输入任务标题。");
      if (draft.startDate && draft.dueDate && draft.startDate > draft.dueDate) {
        return setError(en ? "The due date is before the start." : "截止日期不能早于开始日期。");
      }
      if (draft.dueTime && !draft.dueDate) return setError(en ? "Choose a date for the time." : "请先选择截止日期。");
    }
    setSaving(true);
    try {
      if (task && review === "remove") {
        await requestJSON(taskEndpoint(project) + "/" + encodeURIComponent(task.id) + "?revision=" + task.revision, {method:"DELETE"});
        saved(task, true);
      } else if (task && review === "publish") {
        await requestJSON("/api/research/tools/reminder", {body:{project, task: task.id, revision: task.revision}});
        refresh();
      } else {
        const values = { ...draft, title:draft.title.trim(),
          tags:[...new Set([...draft.tags, ...pendingTags.split(/[,，、]/).map(s => s.trim()).filter(Boolean)])] };
        if (task) {
          const changed: Partial<TaskFields> = {};
          for (const key of Object.keys(values) as (keyof TaskFields)[]) {
            if (JSON.stringify(values[key]) !== JSON.stringify(initialFields(target)[key])) Object.assign(changed, {[key]:values[key]});
          }
          if (Object.keys(changed).length) saved(await updateProjectTask(project, task.id, {...changed, revision:task.revision!}), false);
        } else {
          // Keep a single idempotency scope if memberships change during a retry.
          saved(await createProjectTask("", {...values, idempotencyKey:newId}), false);
        }
      }
      finish();
    } catch (err) {
      const stale = review !== "publish" && err instanceof ApiError && (err.status === 409 || err.status === 404);
      if (stale) { setConflict(true); refresh(); }
      if (review === "publish") refresh();
      setError(String(err instanceof Error ? err.message : err) + (stale
        ? en ? " Your draft is preserved. Reopen the latest task before retrying." : "。草稿仍保留，请重新打开最新任务后再试。" : ""));
    } finally { setSaving(false); }
  }

  const search = query.trim().toLocaleLowerCase();
  const matched = catalog.filter(p => draft.relatedPaperIds.includes(p.id) ||
    ((allPapers || p.project_ids?.includes(project)) &&
      [p.title, p.doi, p.arxiv_id, ...(p.authors ?? [])].some(s => s?.toLocaleLowerCase().includes(search))));
  const title = review === "remove" ? en ? "Delete task?" : "删除任务？" :
    review === "publish" ? en ? "Publish to Apple Reminders?" : "发布到 Apple 提醒事项？" :
    task ? en ? "Edit task" : "编辑任务" : en ? "New task" : "新建任务";
  if (leave) return <Dialog open onOpenChange={open => { if (!open) setLeave(null); }}>
    <DialogContent title={en ? "Discard task changes?" : "放弃任务修改？"} closeLabel={en ? "Close" : "关闭"}
      footer={<>
        <Button onClick={() => setLeave(null)}>{en ? "Keep editing" : "继续编辑"}</Button>
        <Button variant="danger" onClick={() => {
          released.current = true;
          setLeave(null);
          leave();
        }}>{en ? "Discard changes" : "放弃修改"}</Button>
      </>}>
      <p className="text-sm">{en ? "Your changes have not been saved." : "任务修改尚未保存。"}</p>
    </DialogContent>
  </Dialog>;
  return <Dialog open onOpenChange={open => {
    if (open || saving) return;
    if (review !== "save") setReview("save");
    else if (same) finish();
    else setLeave(() => finish);
  }}>
    <DialogContent title={title} closeLabel={en ? "Close" : "关闭"} className="w-[min(550px,calc(100vw-32px))]"
      footer={<>
        {review === "save" && task && <Button variant="ghost" className="text-danger" disabled={disabled}
          onClick={() => setReview("remove")}>{en ? "Delete task" : "删除任务"}</Button>}
        <div className="ml-auto flex gap-2">
          {review === "save" ? <Button disabled={saving} onClick={finish}>{en ? "Cancel" : "取消"}</Button>
            : <Button disabled={saving} onClick={() => setReview("save")}>{en ? "Back" : "返回"}</Button>}
          <Button type="submit" form={formId} variant={review === "remove" ? "danger" : "primary"} disabled={disabled}>
            {review === "remove" ? en ? "Confirm deletion" : "确认删除" : review === "publish" ? en ? "Publish" : "发布" :
              task ? en ? "Save" : "保存" : en ? "Add" : "添加"}
          </Button>
        </div>
      </>}>
      <form id={formId} className="grid gap-3 text-[13px]" onSubmit={e => {e.preventDefault(); void submit();}}>
        {review !== "save" ? <p className="wrap-anywhere">{review === "remove"
          ? en ? `Delete “${task?.title}” from all associated projects? Linked papers will be kept.`
            : `确认从所有关联项目中删除「${task?.title}」？关联文献将保留。`
          : en ? `Send the title, notes and due date of “${task?.title}” to Apple Reminders?`
            : `将「${task?.title}」的标题、备注和截止日期写入 Apple 提醒事项？`}</p> :
          <fieldset disabled={saving} className="grid min-w-0 gap-3">
            <label className="grid gap-1">{en ? "Task title" : "任务标题"}
              <input className="settings-input h-9" maxLength={240} value={draft.title} onChange={e=>patch({title:e.target.value})} />
            </label>
            <div className="grid grid-cols-3 gap-3">
              {select("kind", en ? "Type" : "类型", labels.types)}
              {select("status", en ? "Status" : "状态", labels.states)}
              {select("priority", en ? "Priority" : "优先级", labels.priority)}
            </div>
            <div className="grid grid-cols-[1fr_1fr_.8fr] gap-2">
              {(["startDate", "dueDate", "dueTime"] as const).map((key, i) => <label key={key} className="grid min-w-0 gap-1">
                {(en ? ["Starts","Due date","Due time"] : ["开始日期","截止日期","截止时间"])[i]}
                <input className="settings-input w-full" type={key === "dueTime" ? "time" : "date"} value={draft[key]}
                  onChange={e => patch({[key]:e.target.value})} />
              </label>)}
            </div>
            <div className="flex flex-wrap gap-1">
              {suggestions(today, en).map(({label,date}) => <Button key={label} variant="ghost" size="sm" className="bg-subtle px-2"
                onClick={() => patch({startDate:"",dueDate:date,dueTime:date ? draft.dueTime : ""})}>{label}</Button>)}
            </div>
            <fieldset className="flex max-h-28 min-w-0 flex-wrap gap-x-4 gap-y-1 overflow-auto">
              <legend className="mb-1">{en ? "Projects" : "所属项目"}</legend>
              {projects.map(p=>member("projectIds",p.id,p.name))}
              {draft.projectIds.filter(id => !projects.some(p => p.id === id)).map(id =>
                member("projectIds",id,en ? "Unavailable project" : "不可用的项目"))}
              {!draft.projectIds.length && <span className="text-ink-muted">{en ? "Unassigned" : "未分配"}</span>}
            </fieldset>
            <div className="grid gap-1">
              <label className="grid gap-1">{en ? "Tags" : "标签"}
                <input className="settings-input" value={pendingTags} placeholder={en ? "Separate new tags with commas" : "新标签用逗号分隔"}
                  onChange={e => setPendingTags(e.target.value)} />
              </label>
              <div className="flex max-h-20 flex-wrap gap-x-3 gap-y-1 overflow-y-auto">
                {[...new Set([...draft.tags,...tagNames])].map(tag => member("tags", tag, tag))}
              </div>
            </div>
            <fieldset className="grid min-w-0 gap-1.5">
              <legend>{en ? "Linked papers" : "关联论文"}</legend>
              {project && catalog.some(p => !p.project_ids?.includes(project)) && <label className="flex items-center gap-1.5 text-xs text-ink-muted">
                <input type="checkbox" checked={allPapers} onChange={e => setAllPapers(e.target.checked)} />
                {en ? "Include other library papers" : "包含文献库中的其他论文"}
              </label>}
              {catalog.length > 5 && <input type="search" className="settings-input" value={query} onChange={e=>setQuery(e.target.value)}
                aria-label={en ? "Find papers" : "搜索文献"} placeholder={en ? "Title, author, DOI or arXiv" : "标题、作者、DOI 或 arXiv"} />}
              <div className="grid max-h-28 gap-1 overflow-auto">
                {matched.map(p=>member("relatedPaperIds",p.id,p.title || p.id))}
                {draft.relatedPaperIds.filter(id=>!catalog.some(p=>p.id===id)).map(id=>member("relatedPaperIds",id,en ? "Unavailable paper" : "不可用的文献"))}
                {!matched.length && <span className="text-ink-muted">{en ? "No matching papers" : "暂无匹配文献"}</span>}
              </div>
              {missingPapers && <p role="status">{en ? "Only cached papers are available." : "暂时只能显示已加载的文献。"}</p>}
            </fieldset>
            <label className="grid gap-1">{en ? "Notes" : "备注"}
              <textarea rows={2} className="settings-input" value={draft.description} onChange={e=>patch({description:e.target.value})} />
            </label>
            {task && (task.evidence?.length || task.externalSource) ? <details>
              <summary className="cursor-pointer">{en ? "Source" : "来源"}{task.externalSource && " · " + task.externalSource}</summary>
              {task.evidence?.map((item, i) => <blockquote key={i} className="mt-2 border-l-2 border-line pl-2 text-ink-muted wrap-anywhere">
                {item.page && <span>{en ? `Page ${item.page} · ` : `第 ${item.page} 页 · `}</span>}{item.quote}
              </blockquote>)}
            </details> : null}
            {task && apple && !["done","cancelled"].includes(task.status) &&
              <Button size="sm" className="justify-self-start" disabled={disabled || !same} onClick={() => setReview("publish")}>
                {task.appleReminderId ? en ? "Update Apple reminder" : "更新 Apple 提醒事项" : en ? "Publish to Apple Reminders" : "发布到 Apple 提醒事项"}
              </Button>}
          </fieldset>}
        {error && <p role="alert" className="wrap-anywhere text-danger">{error}</p>}
      </form>
    </DialogContent>
  </Dialog>;
}
