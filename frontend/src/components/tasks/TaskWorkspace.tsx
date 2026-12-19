import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, CalendarDays, Circle, CircleCheck, Flag, LayoutGrid, List, ListFilter } from "lucide-react";
import { runtimeMeta } from "@/bridge/appearance";
import { fetchProjectTasks, updateProjectTask, type ResearchPaper, type ResearchTask } from "@/bridge/research-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { navigate, withModernQuery } from "@/bridge/router";
import { isOpen } from "@/components/research/ProjectSummary";
import { dayKey, dayOffset, taskDate, taskOn, useCalendar, useToday } from "@/components/research/schedule";
import { textColorForHex } from "@/components/research/ProjectBadge";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { TaskCalendar } from "./TaskCalendar";
import { TaskEditor, type EditTarget } from "./TaskEditor";
import { TaskFilters } from "./TaskFilters";
import { byDeadline, getTags, priorities, taskLabels, taskPapers, taskProjects, type TagCatalog, type TaskFilter } from "./taskModel";

type Mode = "open" | "unscheduled" | "closed";

function initialTaskView() {
  const params = new URLSearchParams(location.search);
  const day = params.get("date") ?? "";
  const sub = params.get("sub");
  const mode: Mode = sub === "closed" || sub === "unscheduled" ? sub : "open";
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(day) && dayKey(dayOffset(day, 0)) === day;
  return {mode, day: valid && mode !== "unscheduled" ? day : ""};
}

interface Props {
  projectId: string;
  requestedTask?: string;
  calendarRequested?: boolean;
  projects: ResearchProject[];
  papers: ResearchPaper[];
  tasks: ResearchTask[];
  en: boolean;
  busy: boolean;
  update: (project: string, task: ResearchTask, removed?: boolean) => void;
  reload: () => void;
}

export function TaskWorkspace({ projectId, projects, papers, tasks, en, busy, update, reload, requestedTask, calendarRequested = false }: Props) {
  const today = useToday();
  const [initial] = useState(initialTaskView);
  const [day, setDay] = useState(initial.day);
  const [dateOnly, setDateOnly] = useState(Boolean(initial.day));
  const [mode, setMode] = useState<Mode>(initial.mode);
  const [cards, setCards] = useState(false);
  const [calendar, setCalendar] = useState(calendarRequested);
  const [filter, setFilter] = useState<TaskFilter>({scope: projectId, kind: "", tags: [], events: true, hiddenCalendars: []});
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [edit, setEdit] = useState<EditTarget>();
  const [catalog, setCatalog] = useState<TagCatalog | null>(null);
  const [workspace, setWorkspace] = useState<ResearchTask[]>();
  const [version, setVersion] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const apple = runtimeMeta()?.dataset.apple === "true";
  const selected = day || today;
  const schedule = useCalendar(selected.slice(0, 7) + "-01", apple && filter.events, version);
  const broad = filter.scope !== projectId || !projectId;
  const scope = filter.scope === ":unassigned" ? "" : filter.scope;
  const source = broad ? workspace ?? [] : tasks;
  const active = filter.scope !== projectId || !!filter.kind || !!filter.tags.length || !filter.events || !!filter.hiddenCalendars.length;
  const locked = busy || pending || (broad && !workspace);
  const labels = taskLabels(en);
  const openedTask = useRef("");

  useEffect(() => setCalendar(calendarRequested), [calendarRequested]);
  // Keep the selected day and task scope with the current history entry.
  // Wait for the editor to release its leave guard before replacing it.
  useEffect(() => {
    if (edit || requestedTask) return;
    const url = new URL(location.href);
    const query = url.searchParams;
    if (query.get("view") !== "tasks" || (query.get("project") || "") !== projectId) return;
    if (dateOnly && day) query.set("date", day); else query.delete("date");
    if (mode !== "open") query.set("sub", mode); else query.delete("sub");
    if (calendar) query.set("tab", "calendar"); else if (query.get("tab") === "calendar") query.delete("tab");
    query.delete("calendar");
    if (url.href !== location.href) navigate(url.pathname + url.search + url.hash, {replace: true});
  }, [calendar, day, dateOnly, edit, mode, projectId, requestedTask]);
  useEffect(() => {
    if (!requestedTask) {
      openedTask.current = "";
      return;
    }
    const inScope = projectId ? tasks : workspace;
    if (busy || !inScope || requestedTask === openedTask.current) return;
    openedTask.current = requestedTask;
    const task = inScope.find(row => row.id === requestedTask);
    if (!task) {
      setError(en ? "This task is unavailable in this scope." : "当前范围内找不到该任务。");
      return;
    }
    setMode(isOpen(task) ? "open" : "closed");
    setDay(taskDate(task));
    setEdit({ task, project: projectId });
  }, [requestedTask, projectId, tasks, workspace, busy, en]);

  function closeEditor() {
    setEdit(undefined);
    if (!requestedTask) return;
    const url = new URL(location.href);
    if (url.searchParams.get("task") !== requestedTask || (url.searchParams.get("project") || "") !== projectId) return;
    url.searchParams.delete("task");
    navigate(url.pathname + url.search + url.hash, {replace: true});
  }

  useEffect(() => {
    const controller = new AbortController();
    void getTags(controller.signal).then(data => {if (!controller.signal.aborted) setCatalog(data);}).catch(() => {
      if (!controller.signal.aborted) setCatalog(null);
    });
    return () => controller.abort();
  }, [version, filtersOpen]);

  useEffect(() => {
    if (!broad) return;
    let current = true;
    setWorkspace(undefined);
    void fetchProjectTasks("").then(rows => { if (current) setWorkspace(rows); })
      .catch(err => { if (current) setError(String(err)); });
    return () => {current = false;};
  }, [broad, version]);
  function refresh() {
    setVersion(v=>v+1);
    reload();
  }
  function acknowledge(task: ResearchTask, removed = false) {
    update(scope, task, removed);
    setWorkspace(old => old && [...old.filter(item => item.id !== task.id), ...(removed ? [] : [task])]);
    if (task.reminderSyncWarning) setNotice((en ? "Task saved. Reminder sync failed. " : "任务已保存，提醒同步失败。") + task.reminderSyncWarning);
  }

  async function toggle(task: ResearchTask) {
    if (locked || !task.revision) return;
    setPending(true);setError("");setNotice("");
    try {
      const changed = await updateProjectTask(scope, task.id, {revision:task.revision, status:isOpen(task) ? "done" : "open"});
      acknowledge(changed);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      refresh();
    } finally { setPending(false); }
  }
  function begin(task?: ResearchTask, date?: string) {
    if (locked) return;
    setError("");setNotice("");
    setEdit({task, date, project:scope});
  }

  const tags = useMemo(() => [...new Set([...(catalog?.tags.map(t=>t.name) ?? []),...source.flatMap(t=>t.tags ?? [])])].sort(),[catalog,source]);
  const definitions = new Map(catalog?.tags.map(t=>[t.name,t.definition]));
  const filtered = useMemo(()=>source.filter(t => {
    if (filter.scope === ":unassigned" && taskProjects(t).length) return false;
    if (broad && scope && !taskProjects(t).includes(scope)) return false;
    if (filter.kind && (t.kind || "general") !== filter.kind) return false;
    if (filter.tags.length && !filter.tags.some(tag => t.tags?.includes(tag))) return false;
    return mode === "closed" ? !isOpen(t) : isOpen(t);
  }).sort(byDeadline),[source,filter,broad,scope,mode]);
  const rows = filtered.filter(t=>dateOnly ? taskOn(t,selected) : mode !== "unscheduled" || !taskDate(t));
  const groups = new Map<string, ResearchTask[]>();
  for (const row of rows) {
    const key = dateOnly ? selected : taskDate(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  const formatter = new Intl.DateTimeFormat(en ? "en" : "zh-CN",{month:"short",day:"numeric"});
  const format = (date:string) => formatter.format(dayOffset(date,0));
  function row(task: ResearchTask) {
    const finished = !isOpen(task);
    const status = labels.states[task.status as keyof typeof labels.states];
    const flags = Math.min(3,Math.max(1,priorities.indexOf(task.priority || "medium")+1));
    const iconLabel = (finished ? en ? "Reopen" : "重新打开" : en ? "Complete" : "完成") + " · " + task.title;
    const priority = labels.priority[task.priority as keyof typeof labels.priority] ?? labels.priority.medium;
    return <li key={task.id} className={cn("flex min-w-0 items-start gap-2.5 py-3",cards && "rounded-md border border-line p-3")}>
      <button type="button" className="mt-0.5 shrink-0 cursor-pointer text-ink-muted hover:text-accent disabled:opacity-50"
        aria-label={iconLabel} disabled={locked || !task.revision} onClick={() => void toggle(task)}>
        {finished ? <CircleCheck size={17} aria-hidden="true" /> : <Circle size={17} aria-hidden="true" />}
      </button>
      <div className="min-w-0 flex-1">
        <button type="button" className="block w-full cursor-pointer text-left text-sm font-medium text-ink-strong wrap-anywhere hover:text-accent"
          disabled={locked} onClick={()=>begin(task)}>{task.title}</button>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
          {task.startDate && task.dueDate && task.startDate !== task.dueDate &&
            <span>{format(task.startDate)} – {format(task.dueDate)}</span>}
          {task.dueTime && (!dateOnly || task.dueDate === selected) && <time>{task.dueTime}</time>}
          {task.kind === "reading" && <span className="flex items-center gap-1"><BookOpen size={13}/>{labels.types.reading}</span>}
          {status && task.status !== "open" && <span>{status}</span>}
          {task.tags?.map(t => {
            const def = definitions.get(t);
            return <span key={t} style={def ? { backgroundColor: def.color, color: def.textColor || textColorForHex(def.color) } : undefined} className="inline-flex max-w-full items-center gap-1 rounded-sm bg-subtle px-1.5 py-0.5">
            <span className="truncate">{t}</span>
          </span>;})}
          {!scope && <span className="truncate">{taskProjects(task).map(id=>projects.find(p=>p.id===id)?.name).filter(Boolean).join(", ") ||
            (en?"Unassigned":"未分配")}</span>}
          {taskPapers(task).map(id=>{
            const p = papers.find(p=>p.id===id);
            return <a key={id} className="max-w-full truncate text-accent hover:underline" href={withModernQuery("/reader?paper="+encodeURIComponent(id)+
              (scope && p?.project_ids?.includes(scope) ? "&project="+encodeURIComponent(scope) : ""))}>
              {p?.title || (en ? "Open linked paper" : "打开关联论文")}</a>;
          })}
        </div>
      </div>
      <span className="mt-1 flex shrink-0 text-danger" role="img" aria-label={priority} title={priority}>
        {Array.from({length:flags},(_,i)=><Flag key={i} size={11} fill="currentColor" aria-hidden="true"/>)}
        {task.priority === "urgent" && <span className="ml-1 text-xs">{priority}</span>}
      </span>
    </li>;
  }

  const view = cards ? en ? "List view" : "列表视图" : en ? "Card view" : "卡片视图";
  return <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_clamp(298px,32%,360px)]">
    <Card className={cn("min-w-0 p-4 lg:block lg:p-5",calendar && "hidden")} aria-labelledby="task-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2"><CardTitle id="task-title">{en ? "Tasks" : "待办任务"}</CardTitle>
          <span className="text-xs text-ink-muted">{locked && !rows.length ? "—" : rows.length}</span></div>
        <div className="flex gap-1">
          <Button className="lg:hidden" variant="ghost" onClick={()=>setCalendar(true)}><CalendarDays size={15}/>{en ? "Calendar" : "月历"}</Button>
          <Button variant="primary" disabled={locked} onClick={()=>begin(undefined, dateOnly ? selected : undefined)}>
            <span aria-hidden="true">＋</span>{en ? "New task" : "新建任务"}</Button>
        </div>
      </div>
      <div className="my-3 flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label={en ? "Task view" : "任务范围"} className="inline-flex rounded-md bg-subtle p-0.5">
          {(["open","unscheduled","closed"] as const).map((key,i)=><Button key={key} size="sm" variant="ghost"
            className="px-2 aria-pressed:bg-surface aria-pressed:font-semibold aria-pressed:text-ink-strong aria-pressed:shadow-xs"
            aria-pressed={mode===key} onClick={()=>{setMode(key);setDateOnly(false);}}>
            {(en?["Open","Unscheduled","Closed"]:["待办","未排期","已关闭"])[i]}
          </Button>)}
        </div>
        <div className="flex items-center">
          <Button variant="ghost" size="sm" aria-pressed={active} className="px-2 aria-pressed:text-accent" onClick={()=>setFiltersOpen(true)}>
            <ListFilter size={15}/>{active ? en ? "Filtered" : "已筛选" : en ? "Filter" : "筛选"}</Button>
          <Button variant="ghost" size="icon" aria-label={view} title={view} onClick={()=>setCards(!cards)}>
            {cards ? <List size={15}/> : <LayoutGrid size={15}/>}</Button>
        </div>
      </div>
      {filter.scope !== projectId && <p className="mb-2 text-xs text-ink-muted">
        {projects.find(p=>p.id===scope)?.name || (filter.scope ? en ? "Unassigned" : "未分配" : en ? "All projects" : "全部项目")}
      </p>}
      {dateOnly && <div className="flex items-center justify-between text-xs text-ink-muted">
        <time>{selected}</time><Button size="sm" variant="ghost" className="text-accent" onClick={()=>setDateOnly(false)}>{en?"All dates":"显示全部日期"}</Button>
      </div>}
      {notice && <p role="status" className="text-xs text-ink-muted">{notice}</p>}
      {error && <div role="alert" className="flex items-center gap-2 text-sm text-danger">
        {error}<Button size="sm" onClick={()=>{setError("");refresh();}}>{en?"Retry":"重试"}</Button>
      </div>}
      {[...groups].map(([date,items])=><section key={date} className="border-t border-line pt-3">
        <h3 className={cn("mb-1 flex gap-2 text-xs font-medium text-ink-muted",date===today && "text-accent")}>
          {date ? <time dateTime={date}>
            {date===today ? en?"Today · ":"今天 · " : date<today && mode!=="closed" ? en?"Overdue · ":"逾期 · " : ""}
            {format(date)}
          </time> : en?"Unscheduled":"未排期"}<span>{items.length}</span>
        </h3>
        <ul className={cards ? "mb-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-2" : "divide-y divide-line"}>
          {items.map(row)}
        </ul>
      </section>)}
      {!rows.length && !error && <p className="py-3 text-center text-[13px] text-ink-muted">{locked ? en?"Loading…":"正在读取…" :
        en?"No tasks in this view.":"当前范围内没有任务。"}</p>}
    </Card>
    <TaskCalendar en={en} tasks={filtered} allTasks={source} projects={projects} selected={selected} today={today}
      choose={date=>{setDay(date);setDateOnly(true);if(mode==="unscheduled")setMode("open");}}
      add={()=>begin(undefined,selected)} edit={task=>begin(task)} mobile={calendar} list={()=>setCalendar(false)}
      events={apple && filter.events} schedule={schedule} hiddenCalendars={filter.hiddenCalendars}
      scope={filter.scope} refresh={refresh} busy={locked}/>
    {edit && <TaskEditor en={en} target={edit} today={today} projects={projects} papers={papers}
      tagNames={tags} close={closeEditor} refresh={refresh} apple={apple} saved={(task, removed)=>{
        acknowledge(task,removed);
        if (removed) return;
        setCalendar(false);
        const nextDate=taskDate(task);
        if (nextDate) setDay(nextDate); else setDateOnly(false);
        setMode(isOpen(task) ? mode==="unscheduled" && !nextDate ? mode : "open" : "closed");
        const links=taskProjects(task);
        if ((scope && !links.includes(scope)) || (filter.scope===":unassigned" && links.length) ||
            filter.kind && filter.kind!==task.kind || filter.tags.length && !filter.tags.some(tag => task.tags?.includes(tag))) {
          const nextScope = links.find(id => projects.some(p => p.id === id)) || task.projectId || ":unassigned";
          setFilter({...filter, scope: nextScope, kind: "", tags: []});
        }
      }} />}
    {filtersOpen && <TaskFilters en={en} value={filter} projects={projects} defaultScope={projectId} tags={tags}
      catalog={catalog} updated={setCatalog} apple={apple} sources={schedule.items} close={()=>setFiltersOpen(false)}
      onApply={next=>{setFilter(next);setFiltersOpen(false);setError("");}}/>}
  </div>;
}
