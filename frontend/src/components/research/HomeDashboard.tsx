import { useEffect, useState } from "react";
import { ArrowRight, CalendarDays, ChevronRight } from "lucide-react";
import { requestJSON } from "@/bridge/api-client";
import { runtimeMeta, type ResolvedLocale } from "@/bridge/appearance";
import type { ResearchPaper, ResearchTask } from "@/bridge/research-api";
import { withModernQuery } from "@/bridge/router";
import type { ResearchProject } from "@/bridge/studio-api";
import { ProjectBadge } from "@/components/research/ProjectBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/cn";

type HomeTask = ResearchTask & {
  due_date?: string;
  startDate?: string;
  dueTime?: string;
  appleReminderId?: string;
};

interface CalendarItem {
  id?: string;
  kind: "event" | "reminder";
  start: string;
  end?: string;
  title: string;
  calendar: string;
  hasTime?: boolean;
}

interface HomeDashboardProps {
  locale: ResolvedLocale;
  projects: ResearchProject[];
  papers: ResearchPaper[];
  tasksByProject: ReadonlyMap<string, HomeTask[]>;
  projectsReady: boolean;
  failedTaskProjects: ReadonlySet<string>;
  loadError: boolean;
  papersReady: boolean;
  reminderStatus: "loading" | "on" | "off" | "unknown";
  onToggleTask: (projectId: string, task: ResearchTask) => Promise<void>;
  onCreateProject: () => void;
}

function dayKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function dayOffset(today: string, days: number) {
  const date = new Date(today + "T00:00:00");
  date.setDate(date.getDate() + days);
  return date;
}

function useToday() {
  const [today, setToday] = useState(() => dayKey(new Date()));
  useEffect(() => {
    const refresh = () => setToday(dayKey(new Date()));
    const timer = window.setTimeout(refresh, Math.max(0, dayOffset(today, 1).getTime() - Date.now()));
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [today]);
  return today;
}

function useCalendar(today: string) {
  const [schedule, setSchedule] = useState<{ items: CalendarItem[]; accessError: boolean }>({ items: [], accessError: false });
  useEffect(() => {
    if (runtimeMeta()?.dataset.apple !== "true") return;
    const controller = new AbortController();
    void requestJSON<{ items: CalendarItem[]; eventsError?: string; remindersError?: string }>("/api/research/tools/schedule", {
      method: "POST", body: { reference: today, prompt: false }, signal: controller.signal,
    }).then(result => {
      if (!controller.signal.aborted) setSchedule({ items: result?.items ?? [], accessError: !!(result?.eventsError || result?.remindersError) });
    }).catch(() => {
      if (!controller.signal.aborted) setSchedule({ items: [], accessError: true });
    });
    return () => controller.abort();
  }, [today]);
  return schedule;
}

// The sky plate shares the mockup's chart coordinates and dish silhouette.
const skyPlate = (
  <svg aria-hidden="true" focusable="false" viewBox="0 0 960 240" preserveAspectRatio="xMaxYMid meet"
    className="pointer-events-none absolute inset-y-0 right-0 h-full w-full min-w-[704px] text-[#c1cce0]">
    <defs>
      <linearGradient id="home-sky-base" x1="0%" y1="0%" x2="100%" y2="85%">
        <stop stopColor="#18202f" /><stop offset=".66" stopColor="#344054" /><stop offset="1" stopColor="#222839" />
      </linearGradient>
      <radialGradient id="home-sky-halo">
        <stop stopColor="#d29d87" stopOpacity=".22" /><stop offset="1" stopColor="#d29d87" stopOpacity="0" />
      </radialGradient>
    </defs>
    <rect width="960" height="240" fill="url(#home-sky-base)" />
    <ellipse cx="738" cy="105" rx="173" ry="138" fill="url(#home-sky-halo)" />
    <g fill="none" stroke="currentColor" strokeWidth=".55" opacity=".27">
      {Array.from({ length: 17 }, (_, i) => <path key={i} d={`M${380 + i * 35} 0v240`} />)}
      {Array.from({ length: 9 }, (_, i) => <path key={i} d={`M350 ${12 + i * 27}H960`} />)}
    </g>
    <g fill="none" stroke="currentColor" strokeWidth=".63">
      {[[21, .46], [44, .34], [71, .3], [96, .31], [117, .22]].map(([r, opacity]) =>
        <circle key={r} cx="728" cy="105" r={r} opacity={opacity} />)}
      {[[159, 51, -22], [134, 42, -35], [165, 62, 20]].map(([rx, ry, tilt]) =>
        <ellipse key={rx} cx="728" cy="105" rx={rx} ry={ry} transform={`rotate(${tilt} 728 105)`} opacity=".56" />)}
    </g>
    <g fill="#f0e2d5">
      {Array.from({ length: 96 }, (_, i) => {
        const n = i + 1;
        return <circle key={n} cx={325 + n * 1553 % 635} cy={5 + n * 461 % 195}
          r={n % 13 === 0 ? 1.5 : (n % 3) * .21 + .4} opacity={(18 + n * 53 % 67) / 100} />;
      })}
    </g>
    <g fill="none" stroke="#d2a792" strokeWidth=".9">
      <path d="M728 10v189M630 105h196" opacity=".55" strokeDasharray="2 4" />
      <path d="M728 114v-18m-9 9h18M842 44v-12m-6 6h12M648 68v-12m-6 6h12" />
      <circle cx="728" cy="105" r="10" opacity=".85" />
      {[[537, 90], [571, 34], [613, 72], [687, 39], [819, 77], [865, 117], [919, 44]].map(([x, y]) =>
        <path key={x} d={`M${x - 3} ${y}h6 M${x} ${y - 3}v6`} opacity=".73" />)}
    </g>
    <g stroke="#b3c0d3" strokeWidth=".85" strokeLinejoin="round">
      <path d="M343 232 423 216 478 215 499 208 552 210 608 193 650 203 675 191 699 218 731 204 754 213 798 199 816 201 860 176 885 194 902 189 924 213 960 225v15H343Z" fill="#283244" strokeOpacity=".64" />
      <path d="M325 237 416 226 479 230 540 218 587 224 640 215 693 231 763 220 839 227 881 212 931 219 960 213v27H325Z" fill="#202a3b" strokeOpacity=".44" />
      <path d="M398 236C578 230 701 228 946 232M484 177C678 184 787 209 941 178" fill="none" strokeDasharray="4 5" strokeOpacity=".5" />
    </g>
    <g transform="translate(787 133)" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 91h88m-80 6h70M44 47l-6 40h29l-7-40m-12 4v14l9 15m-14-13 15-12m-18 29 21-8M29 90l5-8h38l8 8" stroke="#b5c4d8" strokeWidth="1.08" />
      <path d="M12 11c23 46 51 55 77 30L12 11Z" fill="#354259" stroke="#d6c7bb" strokeWidth="1.45" />
      <path d="M12 11c19 26 43 38 77 30M24 17c13 31 32 46 52 25M36 22c7 22 16 34 26 24m-5-17L44 1m-8 20L44 1l29 34M44 1l11 38" stroke="#d6c7bb" strokeWidth=".8" />
      <path d="M17 14 53 48m11-20-35 9m-2 45v-4h6m38 0h6v5" stroke="#b6c2d4" strokeWidth=".62" />
      <circle cx="44" cy="1" r="2.2" fill="#ebb096" />
    </g>
  </svg>
);

function isOpen(task: HomeTask) {
  return task.status !== "done" && task.status !== "cancelled";
}

function dueDate(task: HomeTask) {
  return task.dueDate || task.due_date || "";
}

function projectLink(project: ResearchProject) {
  return withModernQuery(`/research?project=${encodeURIComponent(project.id)}`);
}

function projectBadge(project: ResearchProject, size: number) {
  return <ProjectBadge size={size} colorHex={project.colorHex || project.color}
    badgeShape={project.badgeShape} badgeLabel={project.badgeLabel} />;
}

export function HomeDashboard({ locale, projects, papers, tasksByProject, projectsReady, papersReady,
  reminderStatus, failedTaskProjects, loadError, onToggleTask, onCreateProject }: HomeDashboardProps) {
  const en = locale === "en";
  const today = useToday();
  const calendar = useCalendar(today);
  const [upcoming, setUpcoming] = useState(false);
  const [saving, setSaving] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState("");

  const date = dayOffset(today, 0);
  const from = dayOffset(today, upcoming ? 1 : 0);
  const until = dayOffset(today, upcoming ? 8 : 1);
  const fromKey = dayKey(from);
  const untilKey = dayKey(until);
  const shortDate = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
  const heroDate = en ? date.toLocaleDateString("en", { weekday: "short", month: "short", day: "numeric" })
    : `${date.getMonth() + 1} 月 ${date.getDate()} 日 · ${date.toLocaleDateString(locale, { weekday: "long" })}`;
  const todayLabel = en ? shortDate.format(date) : `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  const rangeText = upcoming ? shortDate.formatRange(from, dayOffset(today, 7)) : todayLabel;

  const paperCounts = new Map<string, number>();
  for (const paper of papers) {
    for (const id of paper.project_ids ?? []) paperCounts.set(id, (paperCounts.get(id) ?? 0) + 1);
  }
  const groups = projects.map(project => ({ project, tasks: tasksByProject.get(project.id) }));
  const allTasksReady = projectsReady && failedTaskProjects.size === 0 && groups.every(({ tasks }) => tasks !== undefined);
  const uniqueTasks = new Map<string, { project: ResearchProject; task: HomeTask }>();
  for (const { project, tasks } of groups) {
    for (const task of tasks ?? []) {
      if (!uniqueTasks.has(task.id)) uniqueTasks.set(task.id, { project, task });
    }
  }
  const taskRows = Array.from(uniqueTasks.values());
  const openCount = taskRows.filter(({ task }) => isOpen(task)).length;
  const scheduled = taskRows.filter(({ task }) => {
    const start = task.startDate || dueDate(task);
    const end = dueDate(task) || start;
    return task.status !== "cancelled" && start < untilKey && end >= fromKey;
  }).sort((a, b) => (dueDate(a.task) || a.task.startDate || "").localeCompare(dueDate(b.task) || b.task.startDate || "")
    || (a.task.dueTime || "").localeCompare(b.task.dueTime || ""));
  const pending = groups.map(({ project, tasks }) => ({ project,
    tasks: tasks?.filter(task => isOpen(task) && !dueDate(task) && !task.startDate) ?? [],
  })).filter(group => group.tasks.length > 0);

  const linkedReminders = new Set(taskRows.map(({ task }) => task.appleReminderId).filter(Boolean));
  const events = calendar.items.filter(item => {
    if (item.kind === "reminder" && item.id && linkedReminders.has(item.id)) return false;
    const start = Date.parse(item.start);
    const end = item.end && Date.parse(item.end);
    return start < until.getTime() && (start >= from.getTime() || Boolean(end && end > from.getTime()));
  });

  function countLabel(count: number | undefined, zhUnit: string, noun: string) {
    const n = count ?? "—";
    return en ? `${n} ${noun}${count === 1 ? "" : "s"}` : `${n} ${zhUnit}`;
  }

  async function toggle(project: ResearchProject, task: HomeTask) {
    setSaving(previous => new Set(previous).add(task.id));
    setError("");
    try {
      await onToggleTask(project.id, task);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : en ? "Could not update task." : "未能更新任务。");
    } finally {
      setSaving(previous => {
        const next = new Set(previous);
        next.delete(task.id);
        return next;
      });
    }
  }

  function checkbox(project: ResearchProject, task: HomeTask) {
    return <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 text-sm">
      <input type="checkbox" checked={task.status === "done"} disabled={saving.has(task.id) || !task.revision}
        onChange={() => void toggle(project, task)} className="size-4 shrink-0 accent-accent" />
      <span className={cn("min-w-0 break-words", task.status === "done" ? "text-ink-muted line-through" : "text-ink-strong")}>{task.title}</span>
    </label>;
  }

  const synced = reminderStatus === "on" && !calendar.accessError;
  const syncLabel = synced ? (en ? "Calendar & Reminders synced" : "日历与提醒已同步")
    : reminderStatus === "off" && !calendar.accessError ? (en ? "Calendar & Reminders off" : "日历与提醒已关闭")
    : (en ? "Connect Apple Calendar" : "连接 Apple 日历");

  return <div className="mx-auto grid w-full max-w-[1320px] gap-5 px-4 py-5 sm:px-7 sm:py-7">
    <section className="relative isolate flex min-h-[176px] items-center overflow-hidden rounded-[14px] border border-[#383d4a] bg-[#192130] text-[#edf0f1]">
      {skyPlate}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,#192130_2%,#192130f0_18%,#192130b0_37%,transparent_70%)]" />
      <div className="relative grid gap-2 px-5 py-6 sm:px-8">
        <p className="flex items-center gap-2 text-sm text-[#e6b29e]"><CalendarDays size={16} aria-hidden="true" />
          <time dateTime={today}>{heroDate}</time></p>
        <h1 className="font-reading text-[24px] leading-tight font-semibold tracking-tight text-[#faf6f2]">{en ? "Research Workspace" : "研究工作台"}</h1>
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[#d7deeb]">
          <span>{countLabel(projectsReady ? projects.length : undefined, "个项目", "project")}</span><span aria-hidden="true">·</span>
          <span>{countLabel(papersReady ? papers.length : undefined, "篇文献", "paper")}</span><span aria-hidden="true">·</span>
          <span>{countLabel(allTasksReady ? openCount : undefined, "项待办", "open task")}</span>
        </p>
      </div>
    </section>

    {(loadError || failedTaskProjects.size > 0) && <p role="status" className="text-sm text-ink-muted">
      {en ? "Some workspace data could not be refreshed." : "部分工作区数据未能刷新。"}
    </p>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}

    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
      <Card aria-labelledby="home-schedule" className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle id="home-schedule">{en ? "Schedule" : "日程"}</CardTitle>
          <a href={withModernQuery("/settings?section=storage#calendar")} className={cn("inline-flex min-h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium hover:underline",
            synced ? "bg-success-soft text-success" : "bg-subtle text-ink-muted")}>
            <CalendarDays size={14} aria-hidden="true" />{syncLabel}
          </a>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label={en ? "Schedule range" : "日程时间范围"} className="inline-flex rounded-md bg-subtle p-0.5">
            {[false, true].map(next => <Button key={String(next)} variant="ghost" size="sm" aria-pressed={upcoming === next}
              onClick={() => setUpcoming(next)} className="aria-pressed:bg-surface aria-pressed:font-semibold aria-pressed:text-ink-strong aria-pressed:shadow-xs">
              {next ? (en ? "Upcoming" : "即将到来") : (en ? "Today" : "今天")}
            </Button>)}
          </div>
          <span className="text-xs text-ink-muted">{rangeText}</span>
        </div>
        {events.length > 0 && <ul className="divide-y divide-line border-t border-line">
          {events.map(item => {
            const start = new Date(item.start);
            const reminder = item.kind === "reminder";
            const kind = reminder ? (en ? "Reminder" : "提醒事项") : (en ? "Calendar" : "日历");
            const time = reminder && !item.hasTime ? (en ? "All day" : "全天")
              : start.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
            return <li key={`${item.kind}-${item.id || item.title}-${item.start}`} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 py-2">
              <time dateTime={item.start} className="grid gap-0.5 text-xs text-ink-muted"><strong className="font-mono text-ink-strong">{time}</strong>{shortDate.format(start)}</time>
              <span className="grid min-w-0 gap-0.5"><strong className="break-words text-sm font-medium text-ink-strong">{item.title}</strong>
                <span className="break-words text-xs text-ink-muted">{item.calendar || kind}</span></span>
              <Badge variant={reminder ? "warning" : "accent"} className={reminder ? undefined : "bg-[var(--highlight-blue)] text-[var(--seat-blue)]"}>{kind}</Badge>
            </li>;
          })}
        </ul>}
        {scheduled.length > 0 && <div className="border-t border-line pt-3">
          <h3 className="mb-1 text-sm font-semibold text-ink-muted">{en ? "Scheduled tasks" : "排期待办"}</h3>
          <ul>{scheduled.map(({ project, task }) => <li key={task.id} className="flex flex-wrap items-center gap-x-2">
            {checkbox(project, task)}
            {upcoming && <span className="text-xs text-ink-muted">{shortDate.format(dayOffset(dueDate(task) || task.startDate!, 0))}</span>}
            <a href={projectLink(project)} className="max-w-full truncate text-xs text-accent hover:underline">{project.name}</a>
          </li>)}</ul>
        </div>}
        {!events.length && !scheduled.length && allTasksReady && <CardDescription>{en ? "Nothing scheduled in this range." : "此范围没有日程。"}</CardDescription>}
      </Card>

      <Card aria-labelledby="home-projects" className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle id="home-projects">{en ? "My Projects" : "我的项目"}</CardTitle>
          <a href={withModernQuery("/research?view=projects")} className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
            {en ? "Manage projects" : "管理项目"}<ArrowRight size={14} aria-hidden="true" />
          </a>
        </div>
        {groups.length > 0 ? <ul className="divide-y divide-line">
          {groups.map(({ project, tasks }) => <li key={project.id}>
            <a href={projectLink(project)} className="flex min-w-0 items-center gap-3 rounded-md p-2 hover:bg-subtle">
              {projectBadge(project, 32)}
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="break-words text-sm font-medium text-ink-strong">{project.name}</span>
                <span className="text-xs text-ink-muted">{countLabel(papersReady ? paperCounts.get(project.id) ?? 0 : undefined, "篇文献", "paper")} · {countLabel(failedTaskProjects.has(project.id) ? undefined : tasks?.filter(isOpen).length, "项待办", "open task")}</span>
              </span>
              <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-ink-muted" />
            </a>
          </li>)}
        </ul> : projectsReady && <div className="flex flex-wrap items-center justify-between gap-2">
          <CardDescription>{en ? "No projects yet." : "暂无项目。"}</CardDescription>
          <Button size="sm" onClick={onCreateProject}>{en ? "New project" : "新建项目"}</Button>
        </div>}
      </Card>
    </div>

    <Card aria-labelledby="home-unscheduled" className="grid min-w-0 gap-3">
      <CardTitle id="home-unscheduled">{en ? "Unscheduled Tasks" : "未排期待办"}</CardTitle>
      {pending.length > 0 ? <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {pending.map(({ project, tasks }) => <section key={project.id} className="min-w-0">
          <h3 className="mb-1 flex items-center gap-2 break-words text-sm font-semibold text-ink-strong">{projectBadge(project, 18)}{project.name}</h3>
          <ul className="divide-y divide-line">{tasks.map(task => <li key={task.id}>{checkbox(project, task)}</li>)}</ul>
        </section>)}
      </div> : allTasksReady && <CardDescription>{en ? "No unscheduled tasks." : "暂无未排期待办。"}</CardDescription>}
    </Card>
  </div>;
}
