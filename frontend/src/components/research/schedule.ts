import { useEffect, useState } from "react";
import { requestJSON } from "@/bridge/api-client";
import { runtimeMeta } from "@/bridge/appearance";
import type { ResearchTask } from "@/bridge/research-api";

export interface CalendarItem {
  id?: string;
  kind: "event" | "reminder";
  start: string;
  end?: string;
  title: string;
  calendar: string;
  hasTime?: boolean;
  allDay?: boolean;
  calendarId?: string;
}

export function dayKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

export function dayOffset(today: string, days: number) {
  const date = new Date(today + "T00:00:00");
  date.setDate(date.getDate() + days);
  return date;
}

export function useToday() {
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

export function useCalendar(today: string, enabled = true, version = 0) {
  const [schedule, setSchedule] = useState<{ items: CalendarItem[]; accessError: boolean }>({ items: [], accessError: false });
  useEffect(() => {
    setSchedule({items: [], accessError: false});
    if (!enabled || runtimeMeta()?.dataset.apple !== "true") return;
    const controller = new AbortController();
    void requestJSON<{ items: CalendarItem[]; eventsError?: string; remindersError?: string }>("/api/research/tools/schedule", {
      method: "POST", body: { reference: today, prompt: false }, signal: controller.signal,
    }).then(result => {
      if (!controller.signal.aborted) setSchedule({ items: result?.items ?? [], accessError: !!(result?.eventsError || result?.remindersError) });
    }).catch(() => {
      if (!controller.signal.aborted) setSchedule({ items: [], accessError: true });
    });
    return () => controller.abort();
  }, [today, enabled, version]);
  return schedule;
}

export const taskDate = (task: ResearchTask) => task.dueDate || task.startDate || "";
export function taskOn(task: ResearchTask, date: string) {
  const end = taskDate(task);
  return !!end && (task.startDate || end) <= date && end >= date;
}
export function eventTime(item: CalendarItem, from: Date, en: boolean) {
  if (item.allDay || (item.kind === "reminder" && !item.hasTime)) return en ? "All day" : "全天";
  const start = new Date(item.start);
  if (start < from) return en ? "Ongoing" : "延续";
  return start.toLocaleTimeString(en ? "en" : "zh-CN", {hour: "2-digit", minute: "2-digit", hourCycle: "h23"});
}

export function eventSource(item: CalendarItem) {
  return item.kind + "/" + (item.calendarId || item.calendar);
}

export function systemItems(items: CalendarItem[], tasks: ResearchTask[], start: Date, end: Date) {
  const linked = new Set(tasks.map(task => task.appleReminderId).filter(Boolean));
  return items.filter(item => {
    if (item.kind === "reminder" && item.id && linked.has(item.id)) return false;
    const from = Date.parse(item.start);
    return from < end.getTime() && (from >= start.getTime() || !!item.end && Date.parse(item.end) > start.getTime());
  });
}
