import { requestJSON } from "@/bridge/api-client";
import type { ResearchTask } from "@/bridge/research-api";
import { dayKey, dayOffset, taskDate } from "@/components/research/schedule";

export interface TaskTag {
  name: string;
  inUse?: boolean;
  definition?: { color: string; textColor?: string };
}
export interface TagCatalog {
  revision: number;
  tags: TaskTag[];
}
export interface TaskFilter {
  scope: string;
  kind: string;
  tags: string[];
  hiddenCalendars: string[];
  events: boolean;
}
export type TaskFields = Required<Pick<ResearchTask, "title" | "description" | "kind" | "status" | "priority" |
  "startDate" | "dueDate" | "dueTime" | "projectIds" | "tags" | "relatedPaperIds">>;

export const tagEndpoint = "/api/research/task-tags";
export function getTags(signal: AbortSignal) {
  return requestJSON<TagCatalog>(tagEndpoint, {signal}).then(data =>
    Number.isInteger(data?.revision) && Array.isArray(data.tags) ? data : null);
}
export const taskProjects = (task: ResearchTask) => task.projectIds ?? (task.projectId ? [task.projectId] : []);
export const taskPapers = (task: ResearchTask) => task.relatedPaperIds ?? (task.paperId ? [task.paperId] : []);
export const priorities = ["low", "medium", "high", "urgent"];
export function taskLabels(en: boolean) {
  return {
    types: { general: en ? "General" : "普通任务", reading: en ? "Paper reading" : "论文阅读" },
    states: { open: en ? "To do" : "待办", inProgress: en ? "In progress" : "进行中", done: en ? "Done" : "已完成", cancelled: en ? "Cancelled" : "已取消" },
    priority: { low: en ? "Low" : "低", medium: en ? "Medium" : "中", high: en ? "High" : "高", urgent: en ? "Urgent" : "紧急" },
  };
}
export function byDeadline(a: ResearchTask, b: ResearchTask) {
  return (taskDate(a) || "9999-12-32").localeCompare(taskDate(b) || "9999-12-32") ||
    (a.dueTime || "").localeCompare(b.dueTime || "") ||
    priorities.indexOf(b.priority || "medium") - priorities.indexOf(a.priority || "medium") ||
    a.title.localeCompare(b.title);
}
export function suggestions(today: string, en: boolean) {
  const day = (dayOffset(today, 0).getDay() + 6) % 7;
  return [
    { label: en ? "Today" : "今天", date: today },
    { label: en ? "Tomorrow" : "明天", date: dayKey(dayOffset(today, 1)) },
    { label: en ? "This weekend" : "本周末", date: dayKey(dayOffset(today, (5 - day + 7) % 7)) },
    { label: en ? "Next week" : "下周", date: dayKey(dayOffset(today, 7 - day)) },
    { label: en ? "Clear dates" : "清除日期", date: "" },
  ];
}

export function monthGrid(selected: string) {
  const start = dayOffset(selected, 0);
  start.setDate(1);
  const offset = (start.getDay() + 6) % 7;
  const last = new Date(start);
  last.setMonth(last.getMonth() + 1, 0);
  const count = Math.ceil((last.getDate() + offset) / 7) * 7;
  const first = dayKey(start);
  return Array.from({length: count}, (_, i) => dayKey(dayOffset(first, i - offset)));
}

export function moveMonth(selected: string, amount: number) {
  const date = dayOffset(selected, 0);
  date.setMonth(date.getMonth() + amount, 1);
  return dayKey(date);
}
