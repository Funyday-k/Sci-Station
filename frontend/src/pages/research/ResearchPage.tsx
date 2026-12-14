import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  Compass,
  Download,
  ChevronRight,
  FileText,
  FileUp,
  FolderKanban,
  FolderPlus,
  MessageSquare,
  Network,
  Plus,
  Search,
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
  addPaperToProject,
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
  fetchProjects,
  getCachedProjects,
  updateStudioSettings,
  type ResearchProject,
} from "@/bridge/studio-api";
import { navigate, useAppLocation, withModernQuery } from "@/bridge/router";
import { ApiError, requestJSON } from "@/bridge/api-client";
import { ClaimHealthBadge, LibraryGraphPanel } from "@/components/research/LibraryGraphPanel";
import { ScientificMarkdown } from "@/components/ai/ScientificMarkdown";
import { AppShell } from "@/components/layout/AppShell";
import { ImportPaperDialog } from "@/components/research/ImportPaperDialog";
import { ProjectBadge } from "@/components/research/ProjectBadge";
import { ProjectEditorDialog } from "@/components/research/ProjectEditorDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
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

function workspaceTitle(projectId: string, project: ResearchProject | undefined, tab: WorkbenchTab, en: boolean) {
  if (projectId) return project?.name || (en ? "Project" : "项目");
  if (tab === "projects") return en ? "Projects" : "项目管理";
  if (tab === "library") return en ? "Library" : "文献库";
  return en ? "Home" : "主页";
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
  const [created, setCreated] = useState<ResearchProject | null>(null);
  const { theme, readingFont, setTheme, setColorTheme, setReadingFont } = useAppearance({
    persist: true,
  });

  const { locale } = useInterfaceLanguage();
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);

  const isEn = locale === "en";
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const newProject = params.get("new") === "1";
  useEffect(() => { if (newProject) setCreateDialogOpen(true); }, [newProject]);

  useEffect(() => {
    let active = true;
    void fetchProjects().then(list => {
      if (!active) return;
      setProjects(list);
      const ids = new Set(list.map(project => project.id));
      for (const id of projectCache.keys()) if (!ids.has(id)) projectCache.delete(id);
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  const [lastLoaded, setLastLoaded] = useState<{ id: string; data: ProjectData } | null>(null);
  const [busy, setBusy] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const loadGenerationRef = useRef(0);
  const currentScope = useRef<string | null>(selectedProjectId);

  const loadWorkspaceData = useCallback(async (id: string) => {
    if (id !== currentScope.current) return;
    const generation = ++loadGenerationRef.current;
    setBusy(true);
    setLoadError(false);
    const previous = projectCache.get(id) ?? emptyData;
    let failed = false;
    function recover<T>(error: unknown, cached: T[]): T[] {
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return [];
      failed = true;
      return cached;
    }
    const [papers, tasks, notes, claims] = await Promise.all([
      fetchPapers(id || undefined).catch(error => recover(error, previous.papers)),
      id ? fetchProjectTasks(id).catch(error => recover(error, previous.tasks)) : [],
      id ? fetchProjectNotes(id).catch(error => recover(error, previous.notes)) : [],
      id ? fetchKnowledgeRecords(id).catch(error => recover(error, previous.claims)) : [],
    ]);
    if (loadGenerationRef.current !== generation) return;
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

  function updateTasks(id: string, update: (rows: ResearchTask[]) => ResearchTask[]) {
    const cached = projectCache.get(id);
    if (!cached) return;
    const next = { ...cached, tasks: update(cached.tasks) };
    projectCache.set(id, next);
    if (currentScope.current === id) setLastLoaded({ id, data: next });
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

  return (
    <AppShell
      title={workspaceTitle(selectedProjectId, activeProject, activeTab, isEn)}
      breadcrumbParent={activeProject ? (isEn ? "Projects" : "项目") : "Sci-Station"}
      locale={locale}
      mode="workspace"
      projects={projects}
      theme={theme}
      readingFont={readingFont}
      onToggleTheme={() => syncTheme(theme === "dark" ? "light" : "dark")}
      onSelectColorSuite={syncSuite}
      onToggleReadingFont={() => syncReadingFont(readingFont === "serif" ? "sans" : "serif")}
      onCreateProject={() => setCreateDialogOpen(true)}
      topbarActions={
        activeProject ? (
          <div className="inline-flex shrink-0 items-center rounded-[8px] border border-line bg-subtle p-0.5 whitespace-nowrap">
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
        ) : activeTab === "library" ? (
          <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
            <a
              href="/lab?skill=discover"
              className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-line bg-surface px-2.5 text-[12px] font-medium text-ink no-underline hover:bg-hover"
            >
              <Compass className="h-3.5 w-3.5 text-ink-muted" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Discover papers" : "发现论文"}</span>
            </a>
            <a
              href={withModernQuery("/settings?section=storage#mineru")}
              className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-line bg-surface px-2.5 text-[12px] font-medium text-ink no-underline hover:bg-hover"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-ink-muted" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Storage & conversion" : "存储与转换设置"}</span>
            </a>
          </div>
        ) : activeTab === "projects" ? (
          <a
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
        onCreated={(created) => {
          setCreated(created);
          setProjects(list => [...list.filter(p => p.id !== created.id), created]);
          navigate(`/research?project=${encodeURIComponent(created.id)}`);
        }}
      />

      <div aria-busy={busy || switching} inert={switching} className={switching ? "opacity-70" : undefined}>
        <WorkspaceContent key={displayedId} selectedProjectId={displayedId} projects={projects}
          activeProject={displayedProject} {...displayedView} reminderStatus={reminderStatus}
          locale={locale} data={data} busy={busy} loadError={loadError}
          created={created?.id === displayedId ? created : null} onCreate={() => setCreateDialogOpen(true)}
          loadWorkspaceData={loadWorkspaceData} updateTasks={updateTasks} />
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
  created: ResearchProject | null;
  onCreate: () => void;
  loadWorkspaceData: (id: string) => Promise<void>;
  updateTasks: (id: string, update: (rows: ResearchTask[]) => ResearchTask[]) => void;
}

function WorkspaceContent({ selectedProjectId, projects, activeProject, activeTab, locale, data,
  busy, loadError, reminderStatus, graph, graphProject, created, onCreate, loadWorkspaceData, updateTasks }: WorkspaceContentProps) {
  const isEn = locale === "en";
  const { papers, tasks, notes, claims } = data;
  const [importPaperOpen, setImportPaperOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedPaperIds, setSelectedPaperIds] = useState<Set<string>>(() => new Set());
  const [activeNote, setActiveNote] = useState<ResearchNote | null>(null);

  // Quick Task Creation
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [statusMessage, setStatusMessage] = useState(created
    ? (locale === "en" ? `Project created: ${created.name}` : `已新建项目：${created.name}`) : "");
  const [actionError, setActionError] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [targetProject, setTargetProject] = useState("");
  const [pendingTask, setPendingTask] = useState("");
  const filteredPapers = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    if (!needle) return papers;
    return papers.filter((paper) => {
      const haystack = [
        paper.title || "",
        (paper.authors || []).join(" "),
        paper.venue || "",
        paper.arxiv_id || "",
        paper.doi || "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [papers, searchQuery]);

  async function handleAddTask(event: React.FormEvent) {
    event.preventDefault();
    if (busy || pendingTask || !selectedProjectId || !newTaskTitle.trim()) return;
    setPendingTask("adding");
    setActionError("");
    try {
      const added = await createProjectTask(selectedProjectId, { title: newTaskTitle.trim() });
      setNewTaskTitle("");
      setStatusMessage(isEn ? "Task added" : "已新增项目任务");
      updateTasks(selectedProjectId, rows => [added, ...rows.filter(row => row.id !== added.id)]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : isEn ? "Failed to add task" : "新增任务失败");
    } finally {
      setPendingTask("");
    }
  }

  function togglePaperSelect(id: string) {
    setSelectedPaperIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function toggleTask(task: ResearchTask) {
    if (busy || !task.revision || pendingTask) return;
    setPendingTask(task.id);
    setActionError("");
    try {
      const updated = await updateProjectTask(selectedProjectId, task.id, {
        status: task.status === "done" ? "open" : "done", revision: task.revision,
      });
      updateTasks(selectedProjectId, (rows) => rows.map((row) => row.id === updated.id ? updated : row));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : isEn ? "Task update failed" : "任务更新失败");
      await loadWorkspaceData(selectedProjectId);
    } finally {
      setPendingTask("");
    }
  }

  async function bulkAction(action: "assign" | "remove") {
    const selected = papers.filter((paper) => selectedPaperIds.has(paper.id));
    if (bulkBusy || !selected.length || (action === "assign" && !targetProject)) return;
    setBulkBusy(true);
    setActionError("");
    setStatusMessage("");
    try {
      const impacts = action === "remove"
        ? await Promise.all(selected.map((paper) => previewPaperRemoval(paper.id))) : [];
      if (action === "remove") {
        const lines = impacts.map((impact) => {
          const pages = impact.projects.reduce((sum, project) => sum + project.wikiPages + project.archivedWikiPages, 0);
          return isEn
            ? `${impact.title} — ${impact.annotations} annotations, ${impact.relatedTasks} tasks, ${pages} wiki pages`
            : `${impact.title} — ${impact.annotations} 条批注、${impact.relatedTasks} 个任务、${pages} 篇 Wiki 笔记`;
        });
        const warning = isEn ? "Remove these papers and their local files from the entire library?"
          : "从整个文献库移除以下文献及其本地文件？";
        if (!window.confirm([warning, ...lines].join("\n"))) return;
      }
      const remaining = new Set<string>();
      const errors: string[] = [];
      for (const [index, paper] of selected.entries()) {
        try {
          if (action === "assign") await addPaperToProject(paper, targetProject);
          else await removePaper(paper.id, impacts[index]);
        } catch (err) {
          remaining.add(paper.id);
          errors.push(`${paper.title || paper.id}: ${err instanceof Error ? err.message : (isEn ? "Failed" : "操作失败")}`);
        }
      }
      setSelectedPaperIds(remaining);
      const count = selected.length - remaining.size;
      setStatusMessage(isEn ? `${count} papers updated` : `已处理 ${count} 篇文献`);
      setActionError(errors.join(" · "));
      await loadWorkspaceData(selectedProjectId);
    } catch (err) {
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
  const visiblePapers = overview ? filteredPapers.slice(0, 5) : filteredPapers;
  const visibleSelected = visiblePapers.filter(paper => selectedPaperIds.has(paper.id)).length;
  const recentNotes = notes.slice(0, 2);
  const recentClaims = useMemo(() => [...claims].sort((a, b) =>
    (b.updated_at ?? "").localeCompare(a.updated_at ?? "")).slice(0, 2), [claims]);
  const paperCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (!selectedProjectId) {
      for (const paper of papers) {
        for (const id of paper.project_ids ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }, [papers, selectedProjectId]);

  function tabLink(view: WorkbenchTab, label: string) {
    return <button type="button" className="text-xs font-medium text-accent hover:underline"
      onClick={() => openTab(selectedProjectId, view)}>{label}</button>;
  }

  const taskCard = (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>{isEn ? "Project Tasks" : "待办任务"}</CardTitle>
        {overview && tabLink("tasks", isEn ? "All tasks →" : "全部任务 →")}
      </div>
      {!overview && <CardDescription>
        {activeProject
          ? isEn
            ? `Tasks scoped to ${activeProject.name}`
            : `当前项目「${activeProject.name}」的实验与阅读任务`
          : isEn
            ? "Select a project from Overview to manage project tasks."
            : "请先在概览中选中一个项目以管理任务。"}
      </CardDescription>}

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
          <Button type="submit" variant={overview ? "secondary" : "primary"} disabled={busy || !!pendingTask || !newTaskTitle.trim()}>
            <Plus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span>{isEn ? "Add Task" : "添加"}</span>
          </Button>
        </form>
      )}

      <div className="mt-4 space-y-2">
        {tasks.length > 0 ? (
          (overview ? tasks.slice(0, 5) : tasks).map((task) => (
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

  return (
      <div className="mx-auto max-w-[980px] space-y-6 px-8 py-7">
        <header className="flex flex-wrap items-end justify-between gap-4">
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
            <Button variant={activeTab === "library" ? "primary" : "secondary"} onClick={() => setImportPaperOpen(true)}>
              <FileUp className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Import Paper" : "导入文献"}</span>
            </Button>

            {selectedProjectId && <Button variant="ghost" onClick={() => openTab("", "projects")}>
              {isEn ? "All Projects" : "返回项目列表"}
            </Button>}
            {!selectedProjectId && <Button variant={activeTab === "library" ? "secondary" : "primary"} onClick={onCreate}>
              <FolderPlus className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "New Project" : "新建项目"}</span>
            </Button>}
          </div>
        </header>

        <ImportPaperDialog
          open={importPaperOpen}
          onOpenChange={setImportPaperOpen}
          projectId={selectedProjectId || undefined}
          locale={locale}
          onImported={(summary) => {
            setStatusMessage(summary);
            void loadWorkspaceData(selectedProjectId);
          }}
        />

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
              <ScheduleCard en={isEn} status={reminderStatus} />
            </div>
          </div>
        </section>}

        {!selectedProjectId && (activeTab === "overview" || activeTab === "projects") && (
          <div className="space-y-6">
            {activeTab === "overview" && (
              <div className="grid gap-3.5 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={() => navigate("/research?view=projects")}
                  className="cursor-pointer rounded-[12px] border border-line bg-elevated p-4 text-left shadow-xs transition-[transform,border-color,background-color] hover:-translate-y-[1px] hover:border-button-line"
                >
                  <div className="flex items-center justify-between text-[12px] text-ink-muted">
                    <span>{isEn ? "Projects" : "项目管理"}</span>
                    <FolderKanban className="h-4 w-4 text-accent" strokeWidth={1.65} aria-hidden="true" />
                  </div>
                  <div className="mt-1.5 text-[24px] font-semibold tracking-tight text-ink-strong tabular-nums">
                    {projects.length}
                  </div>
                  <div className="mt-1 text-[11.5px] text-ink-muted">
                    {isEn ? "Manage projects, tasks, and notes" : "集中管理科研项目、任务与笔记"}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => navigate("/research?view=library")}
                  className="cursor-pointer rounded-[12px] border border-line bg-elevated p-4 text-left shadow-xs transition-[transform,border-color,background-color] hover:-translate-y-[1px] hover:border-button-line"
                >
                  <div className="flex items-center justify-between text-[12px] text-ink-muted">
                    <span>{isEn ? "Library" : "文献库"}</span>
                    <BookOpen className="h-4 w-4 text-accent" strokeWidth={1.65} aria-hidden="true" />
                  </div>
                  <div className="mt-1.5 text-[24px] font-semibold tracking-tight text-ink-strong tabular-nums">
                    {papers.length}
                  </div>
                  <div className="mt-1 text-[11.5px] text-ink-muted">
                    {isEn ? "PDF & Markdown papers and BibTeX" : "支持 PDF 原件、Markdown 精读与引文导出"}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => navigate("/lab")}
                  className="cursor-pointer rounded-[12px] border border-line bg-elevated p-4 text-left shadow-xs transition-[transform,border-color,background-color] hover:-translate-y-[1px] hover:border-button-line"
                >
                  <div className="flex items-center justify-between text-[12px] text-ink-muted">
                    <span>
                      {isEn ? "AI Assistant" : "AI 助手"}
                    </span>
                    <MessageSquare className="h-4 w-4 text-accent" strokeWidth={1.65} aria-hidden="true" />
                  </div>
                  <div className="mt-1.5 text-[24px] font-semibold tracking-tight text-ink-strong tabular-nums">
                    {isEn ? "Chat" : "启动"}
                  </div>
                  <div className="mt-1 text-[11.5px] text-ink-muted">
                    {isEn ? "AI chat & built-in Roundtable tool" : "科研对话与圆桌讨论工具"}
                  </div>
                </button>
              </div>
            )}

            {overview && <ScheduleCard en={isEn} status={reminderStatus} compact />}
            {projects.length > 0 ? (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="m-0 text-[14px] font-semibold text-ink-strong">
                    {isEn ? "My Projects" : "我的项目"}
                  </h2>
                  {activeTab === "overview" && !activeProject && (
                    <a
                      href="/research?view=projects"
                      className="text-[12.5px] font-medium text-accent no-underline hover:underline"
                    >
                      {isEn ? "Manage all →" : "全部项目 →"}
                    </a>
                  )}
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {projects.map(project => {
                    const cached = projectCache.get(project.id);
                    const count = paperCounts.get(project.id) ?? 0;
                    const pending = cached?.tasks.filter(task => task.status !== "done" && task.status !== "cancelled").length;
                    return <Card key={project.id} aria-label={project.name} className="flex min-w-0 flex-col gap-2 p-4">
                      <div className="flex min-w-0 items-center gap-2">
                        <ProjectBadge size={24} colorHex={project.colorHex || project.color} badgeShape={project.badgeShape} badgeLabel={project.badgeLabel} />
                        <h3 className="truncate text-sm font-semibold">{project.name}</h3>
                      </div>
                      <p className="line-clamp-2 text-sm text-ink-muted">{project.description?.trim() ||
                        (isEn ? "No description yet — open to browse papers and tasks." : "暂未填写项目简介，点击进入查看文献与任务。")}</p>
                      <div className="mt-auto flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                        {!busy && !loadError && <span>{isEn ? `${count} papers` : `${count} 篇文献`}</span>}
                        {pending !== undefined && <span>{isEn ? `${pending} pending tasks` : `${pending} 项待办`}</span>}
                      </div>
                      <footer className="flex flex-wrap items-center gap-1">
                        <Button size="sm" variant="secondary" onClick={() => navigate(`/research?project=${encodeURIComponent(project.id)}`)}>
                          {isEn ? "Open project" : "打开项目"}</Button>
                        <Button size="sm" variant="ghost" onClick={() => navigate(`/lab?project=${encodeURIComponent(project.id)}`)}>
                          {isEn ? "Discuss with AI" : "AI 讨论"}</Button>
                      </footer>
                    </Card>;
                  })}
                </div>
              </section>
            ) : (
              <div className="flex h-13 items-center justify-between rounded-[10px] border border-dashed border-button-line bg-canvas px-4 text-[13px] text-ink-muted">
                <span>{isEn ? "No research projects yet." : "当前工作区尚未创建科研项目。"}</span>
                <button
                  type="button"
                  onClick={onCreate}
                  className="cursor-pointer border-0 bg-transparent font-medium text-accent hover:underline"
                >
                  {isEn ? "Create first project →" : "新建首个项目 →"}
                </button>
              </div>
            )}
          </div>
        )}

        {((activeTab === "overview" && !selectedProjectId) || activeTab === "library") && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="m-0 text-[15px] font-semibold text-ink-strong">
                {overview ? (isEn ? "Recent papers" : "最近文献") : (isEn ? "Paper Library" : "文献库")}
              </h2>
              {!showGraph && <div className="flex flex-wrap items-center gap-2">
                <label className="relative inline-flex items-center">
                  <Search
                    className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-ink-muted"
                    strokeWidth={1.65}
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={isEn ? "Filter papers…" : "搜索标题、作者或 DOI…"}
                    aria-label={isEn ? "Search papers" : "搜索文献"}
                    className="h-8 w-56 rounded-[7px] border border-line bg-elevated pr-3 pl-8 text-[12.5px] text-ink-strong outline-none focus:border-accent"
                  />
                </label>
                <a
                  href="/api/research/papers/bibliography"
                  download="library.bib"
                  className="inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-button-line bg-elevated px-2.5 text-[12px] font-medium text-ink-strong no-underline hover:bg-subtle"
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                  <span>BibTeX</span>
                </a>
              </div>}
            </div>

            {activeTab === "library" && <div role="tablist" aria-label={isEn ? "Library views" : "文献库视图"} className="flex gap-1 border-b border-line pb-2">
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
            </div>}
            <div className="space-y-3" id="library-panel" role={overview ? undefined : "tabpanel"}
              aria-labelledby={overview ? undefined : `library-tab-${showGraph ? "graph" : "papers"}`}>
            {showGraph ? <LibraryGraphPanel en={isEn} projects={projects} papers={papers} projectId={graphScope}
              projectRecords={selectedProjectId === graphScope ? claims : undefined}
              onProjectChange={id => openTab(selectedProjectId ? id : "", "library", "graph", selectedProjectId ? undefined : id)} /> : <>
            {selectedPaperIds.size > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-line bg-subtle p-2">
                <strong aria-live="polite">{isEn ? `${selectedPaperIds.size} ${selectedPaperIds.size === 1 ? "paper" : "papers"} selected` : `已选 ${selectedPaperIds.size} 篇文献`}</strong>
                <select aria-label={isEn ? "Target project" : "目标项目"} value={targetProject}
                  disabled={bulkBusy} onChange={(e) => setTargetProject(e.target.value)} className="rounded border border-line bg-surface p-1">
                  <option value="">{isEn ? "Choose project" : "选择项目"}</option>
                  {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <Button size="sm" disabled={bulkBusy || !targetProject} onClick={() => void bulkAction("assign")}>{isEn ? "Add to project" : "添加到项目"}</Button>
                <a className="text-accent hover:underline" download="selected.bib"
                  href={`/api/research/papers/bibtex?${new URLSearchParams(Array.from(selectedPaperIds, id => ["paper", id]))}`}>
                  {isEn ? "Export selected BibTeX" : "导出所选 BibTeX"}
                </a>
                <Button size="sm" disabled={bulkBusy} onClick={() => void bulkAction("remove")}>{isEn ? "Remove from library…" : "从文献库移除…"}</Button>
                <Button size="sm" variant="ghost" disabled={bulkBusy} onClick={() => setSelectedPaperIds(new Set())}>{isEn ? "Clear selection" : "清除选择"}</Button>
              </div>
            )}
            {visiblePapers.length > 0 ? (
              <div className="overflow-hidden rounded-[10px] border border-line bg-elevated shadow-xs">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-line bg-canvas text-[11.5px] font-semibold text-ink-muted">
                      <th className="w-9 px-3 py-2.5">
                        <input type="checkbox" data-checkbox-role="selection" disabled={bulkBusy}
                          aria-label={isEn ? "Select all visible papers" : "全选可见文献"}
                          checked={visibleSelected === visiblePapers.length}
                          ref={el => { if (el) el.indeterminate = visibleSelected > 0 && visibleSelected < visiblePapers.length; }}
                          onChange={e => {
                            const next = new Set(selectedPaperIds);
                            for (const paper of visiblePapers) {
                              if (e.target.checked) next.add(paper.id);
                              else next.delete(paper.id);
                            }
                            setSelectedPaperIds(next);
                          }} />
                      </th>
                      <th className="px-3 py-2.5">{isEn ? "Title & Authors" : "文献标题与作者"}</th>
                      <th className="px-3 py-2.5">{isEn ? "Format" : "格式"}</th>
                      <th className="px-3 py-2.5 text-right">{isEn ? "Action" : "操作"}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {visiblePapers.map((paper) => (
                      <tr key={paper.id} className="transition-colors hover:bg-surface">
                        <td className="px-3 py-2.5">
                          <input
                            type="checkbox"
                            data-checkbox-role="selection"
                            disabled={bulkBusy}
                            checked={selectedPaperIds.has(paper.id)}
                            onChange={() => togglePaperSelect(paper.id)}
                            aria-label={paper.title || paper.id}
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-ink-strong">
                            {paper.title || paper.id}
                          </div>
                          <div className="mt-0.5 text-[11.5px] text-ink-muted">
                            {[
                              (paper.authors || []).slice(0, 3).join(", "),
                              paper.venue,
                              paper.year,
                            ]
                              .filter(Boolean)
                              .join(" · ") || (isEn ? "Local Library" : "本地文献库")}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap gap-1">
                            {paper.has_pdf && <Badge variant="success">PDF</Badge>}
                            {paper.markdown_source?.available && (
                              <Badge variant="accent">Markdown</Badge>
                            )}
                            {!paper.has_pdf && !paper.markdown_source?.available && (
                              <Badge variant="neutral">Metadata</Badge>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <a
                            href={readerHref(paper.id)}
                            className="inline-flex items-center gap-1 text-[12.5px] font-medium text-accent no-underline hover:underline"
                          >
                            <BookOpen className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                            <span>{isEn ? "Read" : "精读"}</span>
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="flex h-13 items-center justify-between rounded-[10px] border border-dashed border-button-line bg-canvas px-4 text-[13px] text-ink-muted">
                <span>
                  {searchQuery
                    ? isEn
                      ? "No matching papers found."
                      : "未找到匹配的文献。"
                    : isEn
                      ? "Library is empty — discover or import PDFs via Literature Discovery."
                      : "文献库暂空，可通过文献发现检索或导入本地 PDF。"}
                </span>
                <a
                  href="/lab?skill=discover"
                  className="font-medium text-accent no-underline hover:underline"
                >
                  {isEn ? "Discover Literature →" : "前往文献发现 →"}
                </a>
              </div>
            )}
            </>}
            </div>
          </section>
        )}

        {activeTab === "tasks" && taskCard}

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

function ScheduleCard({ en, status, compact = false }: { en: boolean; status: ReminderStatus; compact?: boolean }) {
  const labels = {
    loading: en ? "Checking…" : "读取中…",
    on: en ? "New tasks sync to Apple Reminders" : "已开启新任务同步至 Apple 提醒事项",
    off: en ? "New task sync to Apple Reminders is off" : "已关闭新任务同步至 Apple 提醒事项",
    unknown: en ? "Reminder sync status unavailable" : "提醒同步状态暂不可用",
  };
  return <Card className={cn("flex flex-wrap items-center justify-between gap-2", compact && "px-4 py-3")}>
    <div><CardTitle>{compact ? (en ? "Schedule & Reminders" : "日程与提醒") : (en ? "Schedule & Reminders" : "日程与提醒同步")}</CardTitle>
      <CardDescription>{labels[status]}</CardDescription></div>
    <a className="text-xs font-medium text-accent hover:underline" href={withModernQuery("/settings?section=storage#calendar")}>
      {en ? "Calendar & Reminders settings →" : "日历与提醒设置 →"}
    </a>
  </Card>;
}
