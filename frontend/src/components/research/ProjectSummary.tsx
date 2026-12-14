import { useMemo, useState } from "react";
import type { ResolvedLocale } from "@/bridge/appearance";
import type { ResearchPaper, ResearchTask } from "@/bridge/research-api";
import type { ResearchProject } from "@/bridge/studio-api";
import { cn } from "@/lib/cn";

export interface ProjectSummaryProps {
  locale: ResolvedLocale;
  projects: ResearchProject[];
  papers: ResearchPaper[];
  tasksByProject: ReadonlyMap<string, ResearchTask[]>;
  projectsReady: boolean;
  failedTaskProjects: ReadonlySet<string>;
  loadError: boolean;
  papersReady: boolean;
  onToggleTask: (projectId: string, task: ResearchTask) => Promise<void>;
  onCreateProject: () => void;
}

export function isOpen(task: ResearchTask) {
  return task.status !== "done" && task.status !== "cancelled";
}

// A task can appear under several projects. Disable every copy while its revision is being written.
export function useProjectSummary({locale, papers, onToggleTask}: ProjectSummaryProps) {
  const en = locale === "en";
  const [saving, setSaving] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState("");
  const paperCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const paper of papers) {
      for (const id of paper.project_ids ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [papers]);

  function countLabel(count: number | undefined, zhUnit: string, noun: string) {
    const n = count ?? "—";
    return en ? `${n} ${noun}${count === 1 ? "" : "s"}` : `${n} ${zhUnit}`;
  }

  async function toggle(project: ResearchProject, task: ResearchTask) {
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

  function checkbox(project: ResearchProject, task: ResearchTask, compact = false) {
    return <label className={cn("flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm", compact ? "py-0.5" : "py-1.5")}>
      <input type="checkbox" checked={task.status === "done"} disabled={saving.has(task.id) || !task.revision}
        onChange={() => void toggle(project, task)} className="size-4 shrink-0 accent-accent" />
      <span title={compact ? task.title : undefined} className={cn("min-w-0", compact ? "truncate" : "break-words",
        task.status === "done" ? "text-ink-muted line-through" : "text-ink-strong")}>{task.title}</span>
    </label>;
  }

  return { error, checkbox, countLabel, paperCounts };
}
