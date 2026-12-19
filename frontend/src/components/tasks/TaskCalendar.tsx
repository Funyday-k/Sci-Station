import { useState } from "react";
import { requestJSON } from "@/bridge/api-client";
import { ChevronLeft, ChevronRight, Plus, RefreshCw } from "lucide-react";
import type { ResearchTask } from "@/bridge/research-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { dayOffset, eventTime, eventSource, taskOn, systemItems, type useCalendar } from "@/components/research/schedule";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Card, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { monthGrid, moveMonth, taskProjects } from "./taskModel";

export function TaskCalendar({ en, tasks, allTasks, projects, selected, today, choose, add, edit, mobile, list, events, scope, hiddenCalendars, schedule,
  refresh, busy }: {
  en: boolean; tasks: ResearchTask[]; allTasks: ResearchTask[]; projects: ResearchProject[];
  selected: string; today: string; choose: (day: string) => void; add: () => void; edit: (task: ResearchTask) => void;
  mobile: boolean; list: () => void; events: boolean;
  scope: string; hiddenCalendars: string[]; schedule: ReturnType<typeof useCalendar>;
  refresh: () => void; busy: boolean;
}) {
  const locale = en ? "en" : "zh-CN";
  const month = selected.slice(0, 7);
  const anchor = dayOffset(selected, 0);
  const [confirmSync, setConfirmSync] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [result, setResult] = useState("");
  const [syncError, setSyncError] = useState("");
  const canSync = events && scope !== ":unassigned" && allTasks.some(t =>
    !!t.appleReminderId && (!scope || taskProjects(t).includes(scope)));
  async function pullReminders() {
    if (syncing || !canSync) return;
    setSyncing(true);
    setSyncError("");
    setResult("");
    try {
      const {updated, conflicts} = await requestJSON<{updated: number; conflicts: number}>("/api/research/tools/reminder-sync", {
        body: {project: scope, reference: selected, prompt: false},
      });
      setResult(en ? `${updated} updated · ${conflicts} conflicts` : `已更新 ${updated} 项，${conflicts} 项冲突`);
      setConfirmSync(false);
      refresh();
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : String(error));
    } finally {
      setSyncing(false);
    }
  }
  const dates = monthGrid(selected);
  const visible = systemItems(schedule.items.filter(item => !hiddenCalendars.includes(eventSource(item))), allTasks, dayOffset(dates[0], 0), dayOffset(dates[dates.length-1], 1));
  const live = visible.map(item => ({
    item, start:Date.parse(item.start), end:item.end && Date.parse(item.end),
  }));
  const agenda: {key:string; time:string; name:string; source:string; task?:ResearchTask}[] = [];
  const dots = dates.map(date => {
    const from = dayOffset(date, 0).getTime(), until = dayOffset(date, 1).getTime();
    const daily = live.filter(({start,end}) => start < until && (start >= from || (end && end > from)));
    const local = tasks.filter(task => taskOn(task, date));
    if (selected === date) {
      for (const task of local) {
        const names = taskProjects(task).map(id => projects.find(p=>p.id===id)?.name).filter(Boolean);
        const scope = names.join(en ? ", " : "、") || (en ? "Unassigned" : "未分配");
        const kind = task.kind === "reading" ? en ? "Reading" : "论文阅读" : en ? "Task" : "普通任务";
        agenda.push({key:task.id, task, time:task.dueDate === date ? task.dueTime || "" : "", name:task.title, source:scope+" · "+kind});
      }
      for (const {item} of daily) {
        const time = eventTime(item, new Date(from), en);
        const source = item.kind === "reminder" ? en ? "Apple Reminders" : "Apple 提醒事项" : en ? "Apple Calendar" : "Apple 日历";
        agenda.push({key:item.kind + ":" + (item.id || item.title) + ":" + item.start, time, name:item.title, source: item.calendar || source});
      }
    }
    return {date, local:local.length, system:daily.length};
  });
  agenda.sort((a,b)=>a.time.localeCompare(b.time));
  const weekdays = en ? ["M","T","W","T","F","S","S"] : [..."一二三四五六日"];
  const monthLabel = anchor.toLocaleDateString(locale,{year:"numeric",month:"long"});
  const dayLabel = anchor.toLocaleDateString(locale,{month:"long",day:"numeric",weekday:"long"});
  return <Card aria-label={en ? "Task calendar" : "任务日历"} className={cn("min-w-0 p-4 lg:block", !mobile && "hidden")}>
    <div className="flex items-center justify-between gap-1">
      <Button size="sm" variant="ghost" className="px-1 lg:hidden" onClick={list}>
        <ChevronLeft size={14}/>{en ? "Tasks" : "返回任务"}
      </Button>
      <CardTitle className="text-[14px]">{monthLabel}</CardTitle>
      <div className="flex items-center">
        <Button variant="ghost" size="icon" aria-label={en ? "Previous month" : "上个月"} onClick={()=>choose(moveMonth(selected,-1))}><ChevronLeft size={15}/></Button>
        <Button variant="ghost" size="sm" className="px-1" onClick={()=>choose(today)}>{en ? "Today" : "今天"}</Button>
        <Button variant="ghost" size="icon" aria-label={en ? "Next month" : "下个月"} onClick={()=>choose(moveMonth(selected,1))}><ChevronRight size={15}/></Button>
      </div>
    </div>
    <div className="mx-auto mt-3 grid max-w-[480px] grid-cols-7 gap-y-1 text-center">
      {weekdays.map((day,i)=><span key={i} className="py-1 text-xs text-ink-muted">{day}</span>)}
      {dots.map(({date,local,system})=><button key={date} type="button" aria-pressed={date===selected}
        aria-current={date===today?"date":undefined} data-day={date}
        aria-label={date + (en ? `, tasks ${local}, events ${system}` : `，${local} 项任务，${system} 项系统日程`)}
        onClick={()=>choose(date)}
        className="flex h-9 min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-md hover:bg-hover">
        <span className={cn("grid size-6 place-items-center rounded-full text-[12px] tabular-nums",
          !date.startsWith(month) && "text-ink-muted",date===today && "font-semibold ring-1 ring-accent",
          date===selected && "bg-accent font-semibold text-accent-ink")}>{Number(date.slice(-2))}</span>
        <span className="flex h-1 gap-0.5">
          {local>0 && <span className="size-1 rounded-full bg-accent" />}
          {system>0 && <span className="size-1 rounded-sm bg-success" />}
        </span>
      </button>)}
    </div>
    <div className="my-3 flex items-center justify-center gap-3 text-xs text-ink-muted">
      <span className="flex items-center gap-1.5"><i className="size-1.5 rounded-full bg-accent" />{en ? "Tasks" : "项目任务"}</span>
      {events && <span className="flex items-center gap-1.5"><i className="size-1.5 rounded-sm bg-success" />{en ? "System" : "系统日程"}</span>}
    </div>
    <div className="border-t border-line pt-3">
      <div className="flex items-center justify-between gap-1">
        <h3 className="text-[13px] font-semibold">{dayLabel}</h3>
        <div className="flex shrink-0">
          {events && <Button variant="ghost" size="icon" aria-label={en?"Refresh schedule":"刷新日程"} onClick={refresh}><RefreshCw size={14}/></Button>}
          <Button variant="ghost" size="icon" disabled={busy} aria-label={en?"Add task on this date":"当天添加任务"} onClick={add}><Plus size={16}/></Button>
        </div>
      </div>
      {schedule.accessError && <p role="status" className="mt-2 text-xs text-ink-muted">
        {en ? "Some system items are unavailable. Check calendar access in Settings." : "部分系统日程不可用，可在设置中检查权限。"}
      </p>}
      {!agenda.length && !schedule.accessError && <p className="py-3 text-center text-[13px] text-ink-muted">{en?"Nothing scheduled.":"当天没有日程。"}</p>}
      <ol className="space-y-4 pt-2">
        {agenda.map(({key,time,name,source,task})=><li key={key} className="flex items-baseline gap-2 text-[12.5px]">
          <time className="min-w-10 shrink-0 text-xs text-ink-muted tabular-nums">{time || (en ? "All day" : "全天")}</time>
          <div className={cn("min-w-0 border-l-2 pl-2.5 wrap-anywhere", task ? "border-accent" : "border-success")}>
            {task ? <button type="button" className="cursor-pointer text-left font-medium hover:text-accent" disabled={busy}
              onClick={()=>edit(task)}>{name}</button> : <span className="font-medium">{name}</span>}
            <p className="mt-0.5 text-xs text-ink-muted">{source}</p>
          </div>
        </li>)}
      </ol>
      {canSync && <Button variant="ghost" size="sm" disabled={busy || syncing} className="mt-2 px-1"
        onClick={() => {setConfirmSync(true);setSyncError("");}}>
        {en ? "Update from Apple Reminders…" : "从 Apple 提醒事项更新…"}
      </Button>}
      {result && <p role="status" className="text-xs text-ink-muted">{result}</p>}
      {confirmSync && <Dialog open onOpenChange={open => { if (!syncing) setConfirmSync(open); }}>
        <DialogContent title={en ? "Update linked tasks?" : "更新已关联任务？"} closeLabel={en ? "Close" : "关闭"}
          footer={<>
            <Button disabled={syncing} onClick={()=>setConfirmSync(false)}>{en ? "Cancel" : "取消"}</Button>
            <Button variant="primary" disabled={syncing || !canSync} onClick={()=>void pullReminders()}>{en ? "Update" : "更新"}</Button>
          </>}>
          <p className="text-sm">{en ? "Update linked task titles, notes and due dates from Apple Reminders for this month and the adjacent week on each side. Local conflicts will be skipped." :
            "从 Apple 提醒事项读取本月及前后各一周的关联任务，更新标题、备注和截止时间。存在本地冲突的任务将跳过。"}</p>
          <p className="mt-2 text-sm font-medium">{projects.find(p => p.id === scope)?.name || (en ? "Entire workspace" : "整个工作区")} · {monthLabel}</p>
          {syncError && <p role="alert" className="mt-2 text-sm text-danger">{syncError}</p>}
        </DialogContent>
      </Dialog>}
    </div>
  </Card>;
}
