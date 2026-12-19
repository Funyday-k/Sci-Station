import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronRight,
  FileText,
  FileUp,
  FolderPlus,
  MessageSquare,
  Network,
  Plus,
  SlidersHorizontal,
} from "lucide-react";
import {
  useAppearance,
  useInterfaceLanguage,
  type ColorSuite,
  type ReadingFont,
  type ResolvedLocale,
} from "@/bridge/appearance";
import {
  createProjectTask,
  updateProjectTask,
  updatePaperReading,
  previewPaperRemoval,
  removePaper,
  fetchKnowledgeRecords,
  fetchPapers,
  fetchProjectNotes,
  fetchProjectTasks,
  type KnowledgeRecordSummary,
  type ResearchNote,
  type ResearchPaper,
  type ResearchTask,
} from "@/bridge/research-api";
import {
  cacheProjectChange,
  fetchProjects,
  getCachedProjects,
  updateStudioSettings,
  type ResearchProject,
} from "@/bridge/studio-api";
import { organizePaper, type PaperOrganizationPatch } from "@/bridge/paper-organization-api";
import { navigate, useAppLocation, withModernQuery } from "@/bridge/router";
import { ApiError, requestJSON } from "@/bridge/api-client";
import { LibraryTable, type PaperAction } from "@/components/research/LibraryTable";
import { ClaimHealthBadge, LibraryGraphPanel } from "@/components/research/LibraryGraphPanel";
import { ScientificMarkdown } from "@/components/ai/ScientificMarkdown";
import { AppShell } from "@/components/layout/AppShell";
import { HomeDashboard } from "@/components/research/HomeDashboard";
import { ImportPaperDialog, type PaperImportMode } from "@/components/research/ImportPaperDialog";
import { TaskWorkspace } from "@/components/tasks/TaskWorkspace";
import { ProjectManager } from "@/components/research/ProjectManager";
import { ProjectBadge } from "@/components/research/ProjectBadge";
import { ProjectEditorDialog } from "@/components/research/ProjectEditorDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";

type WorkbenchTab = "overview" | "projects" | "library" | "tasks" | "notes";

function resolveTabFromParams(params: URLSearchParams): WorkbenchTab {
  const view = params.get("view");
  if (view === "projects") return "projects";
  if (view === "library" || view === "papers") return "library";
  if (view === "tasks" || view === "notes") return view;
  return "overview";
}

function taskLabel(status: string, en: boolean) {
  switch (status) {
    case "open": case "todo": return en ? "To do" : "待办";
    case "inProgress": case "doing": return en ? "In progress" : "进行中";
    case "done": return en ? "Done" : "已完成";
    case "cancelled": return en ? "Cancelled" : "已取消";
    default: return en ? "Unknown" : "未知状态";
  }
}

interface ProjectData {
  papers: ResearchPaper[];
  tasks: ResearchTask[];
  notes: ResearchNote[];
  claims: KnowledgeRecordSummary[];
}

const projectCache = new Map<string, ProjectData>();
const emptyData: ProjectData = { papers: [], tasks: [], notes: [], claims: [] };

function reconcilePapers(scope: string, rows: ResearchPaper[], changes: ReadonlyMap<string, ResearchPaper | null>) {
  if (!changes.size) return rows;
  const missing = new Map(changes);
  const next = rows.flatMap(row => {
    const latest = missing.get(row.id);
    missing.delete(row.id);
    if (latest === null) return [];
    if (!latest || (latest.revision ?? 0) < (row.revision ?? 0)) return [row];
    return scope && latest.project_ids && !latest.project_ids.includes(scope) ? [] : [latest];
  });
  for (const paper of missing.values()) {
    if (paper && (!scope || paper.project_ids?.includes(scope))) next.push(paper);
  }
  return next;
}


function workspaceTitle(projectId: string, project: ResearchProject | undefined, tab: WorkbenchTab, en: boolean) {
  if (projectId) return project?.name || (en ? "Project" : "项目");
  if (tab === "projects") return en ? "Projects" : "项目管理";
  if (tab === "tasks") return en ? "Tasks & calendar" : "任务与日历";
  if (tab === "library") return en ? "Library" : "文献库";
  return en ? "Home" : "首页";
}

function openTab(project: string, view: WorkbenchTab, sub?: string, graphProject?: string) {
  const params = new URLSearchParams({ view });
  if (project) params.set("project", project);
  if (sub) params.set("sub", sub);
  if (graphProject) params.set("graphProject", graphProject);
  navigate(`/research?${params}`);
}

export function ResearchPage() {
  const { search } = useAppLocation();
  const params = new URLSearchParams(search);
  const selectedProjectId = params.get("project") || "";
  const activeTab = resolveTabFromParams(params);
  const graph = activeTab === "library" && params.get("sub") === "graph";
  const graphProject = params.get("graphProject") || "";
  const reminderStatus = useReminderStatus();
  const [created, setCreated] = useState("");
  useEffect(() => {
    if (!created) return;
    const timer = window.setTimeout(() => setCreated(""), 3000);
    return () => window.clearTimeout(timer);
  }, [created]);
  const { theme, textSize, readingFont, setTheme, setColorTheme, setReadingFont } = useAppearance({
    persist: true,
  });

  const { locale } = useInterfaceLanguage();
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);

  const [projectsReady, setProjectsReady] = useState(false);
  const [projectsFailed, setProjectsFailed] = useState(false);
  const [allProjectTasks, setAllProjectTasks] = useState<Map<string, ResearchTask[]>>(() => new Map());
  const [failedTaskProjects, setFailedTaskProjects] = useState<Set<string>>(() => new Set());
  const [projectRefresh, setProjectRefresh] = useState(0);
  const [taskRefresh, setTaskRefresh] = useState(0);
  const acknowledgedTasks = useRef(new Map<string, ResearchTask | null>());
  const needsProjectTasks = !selectedProjectId && (activeTab === "overview" || activeTab === "projects");
  const isEn = locale === "en";
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  useEffect(() => {
    // Consume the one-shot command so that cancelling and pressing Cmd/Ctrl+N again works.
    const url = new URL(window.location.href);
    if (url.search !== search || url.searchParams.get("new") !== "1") return;
    url.searchParams.delete("new");
    navigate(url.pathname + url.search + url.hash, { replace: true });
    setCreateDialogOpen(true);
  }, [search]);

  useEffect(() => {
    let active = true;
    void fetchProjects().then(list => {
      if (!active) return;
      setProjects(list);
      setProjectsReady(true);
      setProjectsFailed(false);
      const ids = new Set(list.map(project => project.id));
      for (const id of projectCache.keys()) if (!ids.has(id)) projectCache.delete(id);
    }).catch(() => { if (active) setProjectsFailed(true); });
    return () => { active = false; };
  }, [projectRefresh]);

  useEffect(() => {
    if (!needsProjectTasks || !projectsReady) return;
    let active = true;
    const scopes = projects.map(project => project.id);
    if (activeTab === "overview") scopes.push("");
    const reads = scopes.map(async id => {
      try {
        const list = await fetchProjectTasks(id);
        const rows = id ? list : list.filter(t => !t.projectId && !t.projectIds?.length);
        if (!active) return;
        setAllProjectTasks(previous => {
          // A shared task can be checked before a different project's read finishes.
          const tasks = rows.flatMap(row => {
            const newer = acknowledgedTasks.current.get(row.id);
            if (newer === null) return [];
            if (!newer || (newer.revision ?? 0) <= (row.revision ?? 0)) return [row];
            const moved = id ? newer.projectIds && !newer.projectIds.includes(id) : newer.projectIds?.length || newer.projectId;
            return moved ? [] : [{ ...newer, projectId: id }];
          });
          return new Map(previous).set(id, tasks);
        });
      } catch (error) {
        if (active && error instanceof ApiError && (error.status === 403 || error.status === 404)) {
          setAllProjectTasks(previous => {
            const next = new Map(previous);
            next.delete(id);
            return next;
          });
        }
        throw error;
      }
    });
    void Promise.allSettled(reads).then(results => {
      if (active) setFailedTaskProjects(new Set(scopes.filter((_, i) => results[i].status === "rejected")));
    });
    return () => { active = false; };
  }, [needsProjectTasks, activeTab, projects, projectsReady, taskRefresh]);

  const [lastLoaded, setLastLoaded] = useState<{ id: string; data: ProjectData } | null>(null);
  const [busy, setBusy] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const loadGenerationRef = useRef(0);
  // Keep acknowledgements only while a concurrent GET can still overwrite them.
  const pendingPapers = useRef<Map<string, ResearchPaper | null> | null>(null);
  const routeGeneration = useRef(0);
  // WebViews can silently decline browser prompts. Keep the reviewed impacts
  // in the app, and cancel the pending decision on navigation or unmount.
  const [removalLines, setRemovalLines] = useState<string[]>([]);
  const removalDecision = useRef<((approved: boolean) => void) | null>(null);
  const finishRemovalReview = useCallback((approved: boolean) => {
    if (!removalDecision.current) return;
    removalDecision.current(approved);
    removalDecision.current = null;
    setRemovalLines([]);
  }, []);
  useLayoutEffect(() => () => {
    ++routeGeneration.current;
    finishRemovalReview(false);
  }, [search, finishRemovalReview]);

  function confirmRemoval(lines: string[]) {
    if (removalDecision.current) return Promise.resolve(false);
    return new Promise<boolean>(resolve => {
      removalDecision.current = resolve;
      setRemovalLines(lines);
    });
  }

  const currentScope = useRef<string | null>(selectedProjectId);

  const loadWorkspaceData = useCallback(async (id: string) => {
    if (id !== currentScope.current) return;
    const generation = ++loadGenerationRef.current;
    const confirmed = new Map<string, ResearchPaper | null>();
    pendingPapers.current = confirmed;
    setBusy(true);
    setLoadError(false);
    const previous = projectCache.get(id) ?? emptyData;
    let failed = false;
    function recover<T>(error: unknown, cached: T[]): T[] {
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
        if (!id) failed = true;
        return [];
      }
      failed = true;
      return cached;
    }
    let papersForbidden = false;
    const [fetched, tasks, notes, claims] = await Promise.all([
      fetchPapers(id || undefined).catch(error => {
        papersForbidden = error instanceof ApiError && (error.status === 403 || error.status === 404);
        return recover(error, previous.papers);
      }),
      id ? fetchProjectTasks(id).catch(error => recover(error, previous.tasks)) : [],
      id ? fetchProjectNotes(id).catch(error => recover(error, previous.notes)) : [],
      id ? fetchKnowledgeRecords(id).catch(error => recover(error, previous.claims)) : [],
    ]);
    if (loadGenerationRef.current !== generation) return;
    pendingPapers.current = null;
    const papers = papersForbidden ? fetched : reconcilePapers(id, fetched, confirmed);
    // A task write acknowledged during this read owns the newer task list.
    const latestTasks = projectCache.get(id)?.tasks;
    const data = { papers, tasks: latestTasks && latestTasks !== previous.tasks ? latestTasks : tasks, notes, claims };
    if (id) projectCache.set(id, data);
    setLastLoaded({ id, data });
    setLoadError(failed);
    setBusy(false);
  }, []);

  useLayoutEffect(() => {
    currentScope.current = selectedProjectId;
    const cached = projectCache.get(selectedProjectId);
    if (cached) setLastLoaded({ id: selectedProjectId, data: cached });
    void loadWorkspaceData(selectedProjectId);
    return () => { ++loadGenerationRef.current; currentScope.current = null; };
  }, [selectedProjectId, loadWorkspaceData]);

  const cached = projectCache.get(selectedProjectId);
  const displayedId = cached ? selectedProjectId : lastLoaded?.id ?? selectedProjectId;
  const data = cached ?? lastLoaded?.data ?? emptyData;
  const switching = displayedId !== selectedProjectId;
  const lastView = useRef({ activeTab, graph, graphProject });
  useLayoutEffect(() => {
    if (!switching) lastView.current = { activeTab, graph, graphProject };
  }, [activeTab, graph, graphProject, switching]);

  function forgetPaper(paperId: string) {
    pendingPapers.current?.set(paperId, null);
    const without = (data: ProjectData) => ({ ...data, papers: data.papers.filter(row => row.id !== paperId) });
    for (const [id, cached] of projectCache) {
      if (cached.papers.some(row => row.id === paperId)) projectCache.set(id, without(cached));
    }
    setLastLoaded(previous => previous && { ...previous, data: without(previous.data) });
  }

  function updatePaper(updated: ResearchPaper) {
    const pending = pendingPapers.current;
    const acknowledged = pending?.get(updated.id);
    if (acknowledged === null || (acknowledged?.revision ?? 0) > (updated.revision ?? 0)) return;
    pending?.set(updated.id, updated);
    const change = new Map([[updated.id, updated]]);
    for (const [id, data] of projectCache) {
      if (updated.project_ids?.includes(id) || data.papers.some(paper => paper.id === updated.id)) {
        projectCache.set(id, { ...data, papers: reconcilePapers(id, data.papers, change) });
      }
    }
    setLastLoaded(previous => previous && {
      ...previous, data: { ...previous.data, papers: reconcilePapers(previous.id, previous.data.papers, change) },
    });
  }

  function updateTasks(id: string, task: ResearchTask, removed = false) {
    const latest = acknowledgedTasks.current.get(task.id);
    if (latest === null || (latest?.revision ?? 0) > (task.revision ?? 0)) return;
    acknowledgedTasks.current.set(task.id, removed ? null : task);

    function reconcile(projectId: string, rows: ResearchTask[]) {
      const current = rows.find(row => row.id === task.id);
      if (current && (current.revision ?? 0) > (task.revision ?? 0)) return rows;
      // A missing list is a legacy single-project reply. An empty list explicitly unassigns.
      const member = projectId
        ? task.projectIds?.includes(projectId) ?? (projectId === id || !!current)
        : task.projectIds ? !task.projectIds.length : !(task.projectId || id);
      if (removed || !member) return current ? rows.filter(row => row.id !== task.id) : rows;
      const projected = { ...task, projectId };
      return current ? rows.map(row => row.id === task.id ? projected : row) : [projected, ...rows];
    }

    for (const [projectId, cached] of projectCache) {
      const tasks = reconcile(projectId, cached.tasks);
      if (tasks === cached.tasks) continue;
      const next = { ...cached, tasks };
      projectCache.set(projectId, next);
      if (currentScope.current === projectId) setLastLoaded({ id: projectId, data: next });
    }
    setAllProjectTasks(previous => new Map(
      [...previous].map(([project, rows]) => [project, reconcile(project, rows)])
    ));
  }

  async function toggleSummaryTask(id: string, task: ResearchTask) {
    if (!task.revision) return;
    try {
      const updated = await updateProjectTask(id, task.id, {
        status: task.status === "done" ? "open" : "done", revision: task.revision,
      });
      updateTasks(id, updated);
    } catch (error) {
      setTaskRefresh(value => value + 1);
      throw error;
    }
  }

  function changeProject(project: ResearchProject, archived: boolean) {
    if (archived) projectCache.delete(project.id);
    setProjects(cacheProjectChange(project, archived));
  }

  const activeProject = projects.find(p => p.id === selectedProjectId);
  function syncTheme(next: "light" | "dark") {
    setTheme(next);
    void updateStudioSettings({ appearance: next }).catch(() => {});
  }

  function syncSuite(next: ColorSuite) {
    setColorTheme(next);
    void updateStudioSettings({ color_theme: next }).catch(() => {});
  }

  function syncReadingFont(next: ReadingFont) {
    setReadingFont(next);
    void updateStudioSettings({ reading_font: next }).catch(() => {});
  }

  const displayedProject = projects.find(p => p.id === displayedId);
  const displayedView = switching ? lastView.current : { activeTab, graph, graphProject };
  const showingLibrary = displayedView.activeTab === "library" && !displayedView.graph;
  const summary = {
    locale, projects, papers: data.papers, tasksByProject: allProjectTasks, projectsReady,
    papersReady: lastLoaded?.id === "" && !loadError, failedTaskProjects, loadError: projectsFailed || loadError,
    onToggleTask: toggleSummaryTask, onCreateProject: () => setCreateDialogOpen(true),
  };

  return (
    <AppShell
      title={workspaceTitle(selectedProjectId, activeProject, activeTab, isEn)}
      breadcrumbParent={activeProject ? (isEn ? "Projects" : "项目") : "Sci-Station"}
      locale={locale}
      mode="workspace"
      libraryTextSize={showingLibrary ? textSize : undefined}
      librarySwitching={switching}
      projects={projects}
      theme={theme}
      readingFont={readingFont}
      onToggleTheme={() => syncTheme(theme === "dark" ? "light" : "dark")}
      onSelectColorSuite={syncSuite}
      onToggleReadingFont={() => syncReadingFont(readingFont === "serif" ? "sans" : "serif")}
      onCreateProject={() => setCreateDialogOpen(true)}
      projectNavigation={
        activeProject ? (
          <div role="group" aria-label={isEn ? "Project navigation" : "项目导航"} className="inline-flex shrink-0 items-center rounded-[8px] border border-line bg-subtle p-0.5 whitespace-nowrap">
            {(
              [
                ["overview", isEn ? "Overview" : "概览"],
                ["library", isEn ? "Papers" : "文献"],
                ["tasks", isEn ? "Tasks" : "任务"],
                ["notes", isEn ? "Notes & Claims" : "笔记与知识"],
              ] as const
            ).map(([tabId, label]) => (
              <button
                key={tabId}
                type="button"
                aria-pressed={activeTab === tabId}
                onClick={() => openTab(selectedProjectId, tabId)}
                className={cn(
                  "shrink-0 cursor-pointer rounded-[6px] px-2.5 py-1 text-[12px] font-medium whitespace-nowrap transition-colors",
                  activeTab === tabId
                    ? "bg-elevated text-ink-strong shadow-xs"
                    : "text-ink-muted hover:text-ink-strong"
                )}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null
      }
      topbarActions={
        activeTab === "projects" ? (
          <a
            data-project-settings title={isEn ? "Project Settings" : "项目管理设置"}
            href="/settings?section=projects"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[7px] border border-line bg-surface px-2.5 text-[12px] font-medium text-ink whitespace-nowrap no-underline hover:bg-hover"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-ink-muted" strokeWidth={1.65} aria-hidden="true" />
            <span>{isEn ? "Project Settings" : "项目管理设置"}</span>
          </a>
        ) : null
      }
    >
      <ProjectEditorDialog
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
        locale={locale}
        onSaved={(created) => {
          setCreated(created.name);
          setProjects(cacheProjectChange(created));
          navigate(`/research?project=${encodeURIComponent(created.id)}`);
        }}
      />

      {/* A WebView can suspend animation frames in the background. Remove the backdrop with the decision. */}
      {removalLines.length > 0 && <Dialog open onOpenChange={open => { if (!open) finishRemovalReview(false); }}>
        <DialogContent title={isEn ? "Remove papers from library" : "从文献库移除文献"}
          closeLabel={isEn ? "Close" : "关闭"} footer={<>
            <DialogClose render={<Button>{isEn ? "Cancel" : "取消"}</Button>} />
            <Button variant="danger" onClick={() => finishRemovalReview(true)}>{isEn ? "Confirm removal" : "确认移除"}</Button>
          </>}>
          <p className="text-sm">{isEn
            ? `This permanently removes ${removalLines.length} ${removalLines.length === 1 ? "paper" : "papers"}, including local files and annotations, from the entire library and all projects. Tasks and Wiki pages are kept.`
            : `将从整个文献库和所有项目中永久移除以下 ${removalLines.length} 篇文献及其本地文件和批注。相关任务和 Wiki 笔记会保留。`}</p>
          <ul className="mt-3 divide-y divide-line text-sm">
            {removalLines.map((line, index) => <li key={index} className="wrap-anywhere py-2">{line}</li>)}
          </ul>
        </DialogContent>
      </Dialog>}

      {created && <p role="status" className="sr-only">{isEn ? "Project created" : "已新建项目"} · {created}</p>}
      <div aria-busy={busy || switching} inert={switching} className={cn(showingLibrary && "h-full", switching && "opacity-70")}>
        {!displayedId && displayedView.activeTab === "overview" ? (
          <HomeDashboard {...summary} />
        ) : !displayedId && displayedView.activeTab === "projects" ? (
          <ProjectManager {...summary} onProjectChange={changeProject} onRetry={() => {
            setProjectRefresh(n => n + 1);
            void loadWorkspaceData("");
          }} />
        ) : <WorkspaceContent key={displayedId} selectedProjectId={displayedId} projects={projects}
          activeProject={displayedProject} {...displayedView} reminderStatus={reminderStatus}
          locale={locale} data={data} busy={busy || switching} loadError={loadError}
          onCreate={() => setCreateDialogOpen(true)}
          routeGeneration={routeGeneration} forgetPaper={forgetPaper} confirmRemoval={confirmRemoval}
          loadWorkspaceData={loadWorkspaceData} updateTasks={updateTasks} updatePaper={updatePaper} />}
      </div>
    </AppShell>
  );
}

interface WorkspaceContentProps {
  selectedProjectId: string;
  projects: ResearchProject[];
  activeProject?: ResearchProject;
  activeTab: WorkbenchTab;
  locale: ResolvedLocale;
  data: ProjectData;
  busy: boolean;
  loadError: boolean;
  reminderStatus: ReminderStatus;
  graph: boolean;
  graphProject: string;
  onCreate: () => void;
  loadWorkspaceData: (id: string) => Promise<void>;
  updateTasks: (id: string, task: ResearchTask, removed?: boolean) => void;
  updatePaper: (paper: ResearchPaper) => void;
  forgetPaper: (id: string) => void;
  confirmRemoval: (lines: string[]) => Promise<boolean>;
  routeGeneration: { readonly current: number };
}

function WorkspaceContent({ selectedProjectId, projects, activeProject, activeTab, locale, data,
  busy, loadError, reminderStatus, graph, graphProject, onCreate, loadWorkspaceData, updateTasks, updatePaper, forgetPaper, confirmRemoval, routeGeneration }: WorkspaceContentProps) {
  const isEn = locale === "en";
  const { papers, tasks, notes, claims } = data;
  const [importPaper, setImportPaper] = useState<{ mode?: PaperImportMode } | null>(null);
  const [activeNote, setActiveNote] = useState<ResearchNote | null>(null);

  const { search } = useAppLocation();
  const taskParams = new URLSearchParams(search);
  const calendarRequested = taskParams.get("tab") === "calendar" ||
    (!taskParams.has("tab") && taskParams.get("calendar") === "1");

  // Quick Task Creation
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [pendingTask, setPendingTask] = useState("");
  useEffect(() => { setStatusMessage(""); }, [activeTab]);
  useEffect(() => {
    if (!statusMessage || actionError || loadError) return;
    const timer = window.setTimeout(() => setStatusMessage(""), 4000);
    return () => window.clearTimeout(timer);
  }, [statusMessage, actionError, loadError]);

  async function handleAddTask(event: React.FormEvent) {
    event.preventDefault();
    if (busy || pendingTask || !selectedProjectId || !newTaskTitle.trim()) return;
    setPendingTask("adding");
    setActionError("");
    try {
      const added = await createProjectTask(selectedProjectId, { title: newTaskTitle.trim() });
      setNewTaskTitle("");
      updateTasks(selectedProjectId, added);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : isEn ? "Failed to add task" : "新增任务失败");
    } finally {
      setPendingTask("");
    }
  }

  async function toggleTask(task: ResearchTask) {
    if (busy || !task.revision || pendingTask) return;
    setPendingTask(task.id);
    setActionError("");
    try {
      const updated = await updateProjectTask(selectedProjectId, task.id, {
        status: task.status === "done" ? "open" : "done", revision: task.revision,
      });
      updateTasks(selectedProjectId, updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : isEn ? "Task update failed" : "任务更新失败");
      await loadWorkspaceData(selectedProjectId);
    } finally {
      setPendingTask("");
    }
  }

  async function bulkAction(action: PaperAction, selected: ResearchPaper[], patch?: PaperOrganizationPatch) {
    const organizing = action === "organizeTags" || action === "organizeProjects";
    if (busy || bulkBusy || !selected.length || (organizing && !patch)) return;
    const started = routeGeneration.current;
    setBulkBusy(true);
    setActionError("");
    setStatusMessage("");
    try {
      const impacts = action === "remove"
        ? await Promise.all(selected.map((paper) => previewPaperRemoval(paper.id))) : [];
      if (started !== routeGeneration.current) return;
      if (action === "remove") {
        const lines = impacts.map((impact) => {
          const pages = impact.projects.reduce((sum, project) => sum + project.wikiPages + project.archivedWikiPages, 0);
          return isEn
            ? `${impact.title} — ${impact.annotations} annotations, ${impact.relatedTasks} tasks, ${pages} wiki pages`
            : `${impact.title} — ${impact.annotations} 条批注、${impact.relatedTasks} 个任务、${pages} 篇 Wiki 笔记`;
        });
        if (!(await confirmRemoval(lines))) return;
      }
      const remaining = new Set<string>();
      const errors: string[] = [];
      let changed = 0;
      for (const [index, paper] of selected.entries()) {
        // A new route cancels unsent writes, even if it switches back to the same project.
        if (started !== routeGeneration.current) return;
        try {
          if (action === "remove") {
            await removePaper(paper.id, impacts[index]);
            forgetPaper(paper.id);
          } else if (organizing && patch) {
            const updated = await organizePaper(paper, action === "organizeTags" ? "tags" : "projects", patch);
            if (updated !== paper) {
              updatePaper(updated);
              changed++;
            }
          } else if (action === "read" && paper.status !== "read") {
            updatePaper(await updatePaperReading(paper, { status: "read" }));
          }
        } catch (err) {
          remaining.add(paper.id);
          errors.push(`${paper.title || paper.id}: ${err instanceof Error ? err.message : (isEn ? "Failed" : "操作失败")}`);
        }
      }
      if (started !== routeGeneration.current) return;
      const count = organizing ? changed : selected.length - remaining.size;
      setStatusMessage(isEn ? `${count} papers updated` : `已处理 ${count} 篇文献`);
      setActionError(errors.join(" · "));
      await loadWorkspaceData(selectedProjectId);
      return remaining;
    } catch (err) {
      if (started !== routeGeneration.current) return;
      setActionError(err instanceof Error ? err.message : isEn ? "Could not review removal" : "无法获取移除影响");
    } finally {
      setBulkBusy(false);
    }
  }

  const readerHref = (paperId: string) => {
    const qs = new URLSearchParams({ paper: paperId, ui: "modern" });
    if (selectedProjectId) qs.set("project", selectedProjectId);
    return `/reader?${qs.toString()}`;
  };

  const overview = activeTab === "overview";
  const showGraph = activeTab === "library" && graph;
  const graphScope = activeProject?.id || projects.find(p => p.id === graphProject)?.id || projects[0]?.id || "";
  const recentNotes = notes.slice(0, 2);
  const recentClaims = useMemo(() => [...claims].sort((a, b) =>
    (b.updated_at ?? "").localeCompare(a.updated_at ?? "")).slice(0, 2), [claims]);

  function tabLink(view: WorkbenchTab, label: string) {
    return <button type="button" className="text-xs font-medium text-accent hover:underline"
      onClick={() => openTab(selectedProjectId, view)}>{label}</button>;
  }

  const taskCard = (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>{isEn ? "Project Tasks" : "待办任务"}</CardTitle>
        {tabLink("tasks", isEn ? "All tasks →" : "全部任务 →")}
      </div>
      {activeProject && (
        <form onSubmit={(e) => void handleAddTask(e)} className="mt-4 flex gap-2">
          <input
            aria-label={isEn ? "Task title" : "任务标题"}
            type="text"
            value={newTaskTitle}
            onChange={(e) => setNewTaskTitle(e.target.value)}
            placeholder={isEn ? "Add a task…" : "输入新任务标题…"}
            className="h-9 min-w-0 flex-1 rounded-[6px] border border-control-line bg-surface px-3 text-[13.5px] text-ink-strong"
          />
          <Button type="submit" variant="secondary" disabled={busy || !!pendingTask || !newTaskTitle.trim()}>
            <Plus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span>{isEn ? "Add Task" : "添加"}</span>
          </Button>
        </form>
      )}

      <div className="mt-4 space-y-2">
        {tasks.length > 0 ? (
          tasks.slice(0, 5).map((task) => (
            <div
              key={task.id}
              className="flex items-center justify-between rounded-[8px] border border-line bg-surface px-3.5 py-2.5"
            >
              <button type="button" aria-pressed={task.status === "done"} disabled={busy || !!pendingTask || !task.revision || task.status === "cancelled"}
                onClick={() => void toggleTask(task)} className="flex items-center gap-2.5">
                <CheckCircle2
                  className={cn(
                    "h-4 w-4",
                    task.status === "done" ? "text-success" : "text-ink-muted"
                  )}
                  strokeWidth={1.65}
                  aria-hidden="true"
                />
                <span className="text-[13.5px] font-medium text-ink-strong">
                  {task.title}
                </span>
              </button>
              <Badge variant={task.status === "done" ? "success" : "neutral"}>
                {taskLabel(task.status, isEn)}
              </Badge>
            </div>
          ))
        ) : (
          <div className="flex h-12 items-center rounded-[8px] border border-dashed border-button-line bg-canvas px-4 text-[13px] text-ink-muted">
            {isEn ? "No tasks in this scope yet." : "当前范围内暂无任务。"}
          </div>
        )}
      </div>
    </Card>
  );

  const importDialog = <ImportPaperDialog
          open={importPaper !== null}
          preferredMode={importPaper?.mode}
          onOpenChange={open => { if (!open) setImportPaper(null); }}
          projectId={selectedProjectId || undefined}
          locale={locale}
          onImported={(summary) => {
            setStatusMessage(summary);
            void loadWorkspaceData(selectedProjectId);
          }}
        />;
  if (activeTab === "library" && !showGraph) {
    return <div className="relative h-full min-w-0">
      {importDialog}
      <LibraryTable en={isEn} projectId={selectedProjectId} papers={papers} projects={projects}
        onImport={mode => setImportPaper({ mode })} onGraph={() => openTab(selectedProjectId, "library", "graph")}
        busy={busy || bulkBusy} onBusy={setBulkBusy} onChange={updatePaper} onAction={bulkAction} readerHref={readerHref} />
      {(statusMessage || actionError || loadError) && <div className="absolute inset-x-3 bottom-3 z-20 mx-auto flex max-w-fit items-center gap-3 rounded-lg border border-line bg-elevated px-3 py-2 text-sm shadow-md">
        <div className="max-h-32 overflow-y-auto break-words">
          {statusMessage && <p role="status">{statusMessage}</p>}
          {actionError && <p role="alert" className="text-danger">{actionError}</p>}
          {loadError && <p role="alert">{isEn ? "Could not refresh all data." : "部分数据未能刷新。"}</p>}
        </div>
        {loadError ? <Button onClick={() => void loadWorkspaceData(selectedProjectId)} disabled={busy}>{isEn ? "Retry" : "重试"}</Button>
          : actionError && <Button size="sm" variant="ghost" onClick={() => {setStatusMessage("");setActionError("")}}>{isEn ? "Dismiss" : "知道了"}</Button>}
      </div>}
    </div>;
  }

  return (
      <div className={showGraph ? "min-w-0 space-y-4 px-5 py-4" : cn("mx-auto space-y-6 px-7 py-7", activeTab === "tasks" ? "max-w-[1120px]" : "max-w-[980px]")}>
        {!showGraph && <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            {activeProject && <ProjectBadge size={36} colorHex={activeProject.colorHex || activeProject.color}
              badgeLabel={activeProject.badgeLabel} badgeShape={activeProject.badgeShape} />}
            <div className="min-w-0">
              <h1 className="m-0 break-words font-reading text-[26px] font-semibold tracking-tight text-ink-strong">{workspaceTitle(selectedProjectId, activeProject, activeTab, isEn)}</h1>
              <p className="mt-1 mb-0 text-[13.5px] text-ink-muted">
                {selectedProjectId ? activeProject?.description?.trim() || (isEn ? "Project workspace" : "项目工作区")
                  : isEn ? `${papers.length} papers · ${projects.length} projects` : `${papers.length} 篇文献 · ${projects.length} 个科研项目`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeProject && overview && <Button variant="primary" onClick={() => navigate(`/lab?project=${encodeURIComponent(selectedProjectId)}`)}>
              <MessageSquare size={16} />{isEn ? "Project AI Assistant" : "项目 AI 助手"}
            </Button>}
            {overview && <Button variant="secondary" onClick={() => setImportPaper({})}>
              <FileUp className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Import Paper" : "导入文献"}</span>
            </Button>}

            {!selectedProjectId && activeTab !== "tasks" && <Button variant="primary" onClick={onCreate}>
              <FolderPlus className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "New Project" : "新建项目"}</span>
            </Button>}
          </div>
        </header>}

        {importDialog}

        {statusMessage && (
          <p className="m-0 text-[12.5px] text-success" role="status" aria-live="polite">
            {statusMessage}
          </p>
        )}

        {loadError && <p role="alert" className="text-ink-muted">{isEn ? "Some workspace data could not be refreshed." : "部分工作区数据未能刷新。"}</p>}
        {actionError && <p role="alert" className="text-danger">{actionError}</p>}
        {activeProject && overview && <section className="space-y-4">
          <div className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-[10px] border border-line bg-elevated">
            {([
              ["library", isEn ? "Papers" : "文献数", papers.length],
              ["tasks", isEn ? "Task progress" : "待办进度", `${tasks.filter(t => t.status === "done").length} / ${tasks.length}`],
              ["notes", isEn ? "Notes & Claims" : "笔记与知识主张", notes.length + claims.length],
            ] as const).map(([view, label, count]) => <button key={view} type="button" onClick={() => openTab(selectedProjectId, view)}
              className="flex items-center justify-between gap-1 p-3 text-left hover:bg-subtle sm:px-4">
              <span><span className="block text-xs text-ink-muted">{label}</span>
                <strong className="block text-xl tabular-nums">{count}</strong></span>
              <ChevronRight size={14} className="shrink-0 text-ink-muted" aria-hidden="true" />
            </button>)}
          </div>
          <div className="grid items-start gap-4 md:grid-cols-2">
            <div className="min-w-0 space-y-4">
              <Card>
                <div className="flex items-center justify-between gap-2"><CardTitle>{isEn ? "Core Papers" : "核心文献"}</CardTitle>
                  {tabLink("library", isEn ? "View all →" : "查看全部 →")}</div>
                {papers.length ? <ul className="mt-2 divide-y divide-line">{papers.slice(0, 5).map(paper =>
                  <li key={paper.id} className="space-y-1 py-2">
                    <div className="line-clamp-2 text-sm font-medium">{paper.title || paper.id}</div>
                    <div className="flex flex-wrap gap-4 text-xs text-accent">
                      <a href={readerHref(paper.id)}>{isEn ? "Read" : "阅读"}</a>
                      <a href={`/lab?${new URLSearchParams({ paper: paper.id, project: selectedProjectId })}`}>{isEn ? "Ask AI" : "向 AI 提问"}</a>
                    </div>
                  </li>)}</ul> : <CardDescription>{isEn ? "No papers in this project yet." : "该项目暂无文献。"}</CardDescription>}
              </Card>
              <Card>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle>{isEn ? "Notes & Grounded Claims" : "项目笔记与溯源主张"}</CardTitle>
                  {tabLink("notes", isEn ? "View all →" : "查看全部 →")}
                </div>
                <ul className="mt-2 divide-y divide-line text-sm">
                  {recentNotes.map(note => <li key={note.id} className="py-2">
                    <button type="button" className="text-left hover:text-accent" onClick={() => {
                      setActiveNote(note); openTab(selectedProjectId, "notes");
                    }}>{note.title}</button>
                  </li>)}
                  {recentClaims.map(claim => <li key={claim.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="line-clamp-2">{claim.title || claim.statement}</span><ClaimHealthBadge value={claim.source_health} en={isEn} />
                  </li>)}
                </ul>
                {!notes.length && !claims.length && <CardDescription>{isEn ? "No notes or claims yet." : "该项目暂无笔记或知识主张。"}</CardDescription>}
              </Card>
            </div>
            <div className="min-w-0 space-y-4">
              {taskCard}
              <ScheduleCard en={isEn} status={reminderStatus} project={selectedProjectId} />
            </div>
          </div>
        </section>}

        {showGraph && (
          <section className="space-y-3">
            <div role="tablist" aria-label={isEn ? "Library views" : "文献库视图"} className="flex gap-1 border-b border-line pb-2">
              {([["papers", isEn ? "Papers" : "文献列表"], ["graph", isEn ? "Knowledge Graph" : "知识图谱"]] as const).map(([sub, label]) =>
                <Button key={sub} size="sm" role="tab" id={`library-tab-${sub}`} aria-controls="library-panel"
                  aria-selected={showGraph === (sub === "graph")} tabIndex={showGraph === (sub === "graph") ? 0 : -1}
                  onKeyDown={event => {
                    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const nextGraph = event.key === "End" || (event.key !== "Home" && !showGraph);
                    openTab(selectedProjectId, "library", nextGraph ? "graph" : undefined);
                    document.getElementById(`library-tab-${nextGraph ? "graph" : "papers"}`)?.focus();
                  }} variant={showGraph === (sub === "graph") ? "secondary" : "ghost"}
                  onClick={() => openTab(selectedProjectId, "library", sub === "graph" ? sub : undefined)}>{label}</Button>)}
            </div>
            <div className="space-y-3" id="library-panel" role={overview ? undefined : "tabpanel"}
              aria-labelledby={overview ? undefined : `library-tab-${showGraph ? "graph" : "papers"}`}>
            <LibraryGraphPanel en={isEn} projects={projects} papers={papers} projectId={graphScope}
              projectRecords={selectedProjectId === graphScope ? claims : undefined}
              onProjectChange={id => openTab(selectedProjectId ? id : "", "library", "graph", selectedProjectId ? undefined : id)} />
            </div>
          </section>
        )}

        {activeTab === "tasks" && <TaskWorkspace
          key={selectedProjectId} projectId={selectedProjectId} projects={projects} papers={papers} tasks={tasks}
          requestedTask={taskParams.get("task") || ""} calendarRequested={calendarRequested}
          en={isEn} busy={busy} update={updateTasks} reload={() => void loadWorkspaceData(selectedProjectId)}
        />}

        {activeTab === "notes" && (
          <div className="grid gap-5 lg:grid-cols-[1fr_1.3fr]">
            <Card>
              <div className="mb-3 flex items-center gap-2">
                <FileText className="h-4 w-4 text-accent" strokeWidth={1.65} aria-hidden="true" />
                <CardTitle>{isEn ? "Notes & Knowledge Claims" : "项目笔记与知识主张"}</CardTitle>
              </div>
              {!activeProject ? (
                <p className="text-[13px] text-ink-muted">
                  {isEn
                    ? "Select a project from Overview to browse its notes and Grounded Claims."
                    : "请先在概览中选择一个项目以浏览笔记与 溯源知识主张。"}
                </p>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    {notes.length > 0 ? (
                      notes.map((note) => (
                        <button
                          key={note.id}
                          type="button"
                          onClick={() => setActiveNote(note)}
                          className={cn(
                            "w-full cursor-pointer rounded-[8px] border px-3 py-2 text-left text-[13px] transition-colors",
                            activeNote?.id === note.id
                              ? "border-accent bg-accent-soft text-ink-strong"
                              : "border-line bg-surface text-ink hover:bg-hover"
                          )}
                        >
                          <div className="font-medium">{note.title}</div>
                        </button>
                      ))
                    ) : (
                      <div className="flex h-12 items-center rounded-[8px] border border-dashed border-button-line bg-canvas px-3 text-[12.5px] text-ink-muted">
                        {isEn ? "No notes in this project yet." : "该项目暂无笔记。"}
                      </div>
                    )}
                  </div>

                  {claims.length > 0 && (
                    <div className="space-y-1.5 border-t border-line pt-3">
                      <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ink-muted">
                        <Network className="h-3.5 w-3.5 text-accent" strokeWidth={1.65} aria-hidden="true" />
                        <span>{isEn ? "Grounded Claims" : "溯源知识主张"}</span>
                      </div>
                      {claims.slice(0, 8).map((claim) => (
                        <div
                          key={claim.id}
                          className="rounded-[8px] border border-line bg-canvas px-3 py-2 text-[12.5px]"
                        >
                          <div className="font-medium text-ink-strong">
                            {claim.title || claim.statement || claim.id}
                          </div>
                          <ClaimHealthBadge value={claim.source_health} en={isEn} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </Card>

            <Card className="bg-surface">
              {activeNote ? (
                <div>
                  <h2 className="m-0 mb-3 font-reading text-[20px] font-semibold text-ink-strong">
                    {activeNote.title}
                  </h2>
                  <ScientificMarkdown content={activeNote.body || ""} />
                </div>
              ) : (
                <div className="grid h-48 place-items-center text-[13px] text-ink-muted">
                  {isEn
                    ? "Select a note on the left to read."
                    : "在左侧选择一篇笔记进行阅读。"}
                </div>
              )}
            </Card>
          </div>
        )}
      </div>

  );
}

type ReminderStatus = "loading" | "on" | "off" | "unknown";

function useReminderStatus() {
  const [status, setStatus] = useState<ReminderStatus>("loading");
  useEffect(() => {
    let active = true;
    void requestJSON<{ syncNewAppleReminders?: boolean }>("/api/research/tools/reminder-settings")
      .then(data => {
        if (active) setStatus(typeof data?.syncNewAppleReminders === "boolean" ? data.syncNewAppleReminders ? "on" : "off" : "unknown");
      }).catch(() => { if (active) setStatus("unknown"); });
    return () => { active = false; };
  }, []);
  return status;
}

function ScheduleCard({ en, status, project }: { en: boolean; status: ReminderStatus; project: string }) {
  const settings = new URLSearchParams({section: "storage"});
  if (project) settings.set("project", project);
  const labels = {
    loading: en ? "Checking…" : "读取中…",
    on: en ? "New tasks sync to Apple Reminders" : "已开启新任务同步至 Apple 提醒事项",
    off: en ? "New task sync to Apple Reminders is off" : "已关闭新任务同步至 Apple 提醒事项",
    unknown: en ? "Reminder sync status unavailable" : "提醒同步状态暂不可用",
  };
  return <Card className="flex flex-wrap items-center justify-between gap-2">
    <div><CardTitle>{en ? "Schedule & Reminders" : "日程与提醒同步"}</CardTitle>
      <CardDescription>{labels[status]}</CardDescription></div>
    <a className="text-xs font-medium text-accent hover:underline" href={withModernQuery(`/settings?${settings}#calendar`)}>
      {en ? "Calendar & Reminders settings →" : "日历与提醒设置 →"}
    </a>
  </Card>;
}
