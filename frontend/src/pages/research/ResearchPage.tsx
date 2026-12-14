import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  Compass,
  Download,
  FileSpreadsheet,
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
import { navigate, useAppLocation } from "@/bridge/router";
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

function claimHealth(value: string, en: boolean) {
  switch (value.toLowerCase()) {
    case "healthy": case "ok": case "fresh":
      return { variant: "success", label: en ? "Source verified" : "来源已核验" } as const;
    case "stale": case "changed":
      return { variant: "warning", label: en ? "Source changed" : "来源已变更" } as const;
    case "invalidlocator":
      return { variant: "warning", label: en ? "Invalid locator" : "来源定位无效" } as const;
    case "unreadable": case "missing": case "broken":
      return { variant: "danger", label: en ? "Source unavailable" : "来源不可用" } as const;
    default:
      return { variant: "neutral", label: en ? "Unverified" : "待核验" } as const;
  }
}

export function ResearchPage() {
  const { search } = useAppLocation();
  const params = new URLSearchParams(search);
  const project = params.get("project") || "";
  const [created, setCreated] = useState<ResearchProject | null>(null);
  return <ResearchWorkspace key={project} selectedProjectId={project}
    activeTab={resolveTabFromParams(params)} newProject={params.get("new") === "1"}
    created={created?.id === project ? created : null} onCreated={setCreated} />;
}

function ResearchWorkspace({ selectedProjectId, activeTab, newProject, created, onCreated }: {
  selectedProjectId: string; activeTab: WorkbenchTab; newProject: boolean;
  created: ResearchProject | null; onCreated: (project: ResearchProject) => void;
}) {
  const { theme, readingFont, setTheme, setColorTheme, setReadingFont } = useAppearance({
    persist: true,
  });

  const { locale } = useInterfaceLanguage();
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);

  // Dialogs
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [importPaperOpen, setImportPaperOpen] = useState(false);

  useEffect(() => {
    if (newProject) setCreateDialogOpen(true);
  }, [newProject]);
  const [papers, setPapers] = useState<ResearchPaper[]>([]);
  const [tasks, setTasks] = useState<ResearchTask[]>([]);
  const [notes, setNotes] = useState<ResearchNote[]>([]);
  const [claims, setClaims] = useState<KnowledgeRecordSummary[]>([]);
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
  const loadGeneration = useRef(0);

  const isEn = locale === "en";

  const loadWorkspaceData = useCallback(async (projectId: string) => {
    const generation = ++loadGeneration.current;
    const [projList, paperList] = await Promise.all([
      fetchProjects().catch(() => [] as ResearchProject[]),
      fetchPapers(projectId || undefined).catch(() => [] as ResearchPaper[]),
    ]);
    if (generation !== loadGeneration.current) return;
    setProjects(projList);
    setPapers(paperList);

    if (projectId) {
      const [taskList, noteList, claimList] = await Promise.all([
        fetchProjectTasks(projectId).catch(() => [] as ResearchTask[]),
        fetchProjectNotes(projectId).catch(() => [] as ResearchNote[]),
        fetchKnowledgeRecords(projectId).catch(() => [] as KnowledgeRecordSummary[]),
      ]);
      if (generation !== loadGeneration.current) return;
      setTasks(taskList);
      setNotes(noteList);
      setClaims(claimList);
    } else {
      setTasks([]);
      setNotes([]);
      setClaims([]);
    }
  }, []);

  useEffect(() => {
    void loadWorkspaceData(selectedProjectId);
  }, [loadWorkspaceData, selectedProjectId]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId]
  );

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
    if (!selectedProjectId || !newTaskTitle.trim()) return;
    try {
      await createProjectTask(selectedProjectId, { title: newTaskTitle.trim() });
      setNewTaskTitle("");
      setStatusMessage(isEn ? "Task added" : "已新增项目任务");
      const updated = await fetchProjectTasks(selectedProjectId);
      setTasks(updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : isEn ? "Failed to add task" : "新增任务失败");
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

  function openTab(view: WorkbenchTab) {
    const params = new URLSearchParams({ project: selectedProjectId, view });
    navigate(`/research?${params}`);
  }

  async function toggleTask(task: ResearchTask) {
    if (!task.revision || pendingTask) return;
    setPendingTask(task.id);
    setActionError("");
    try {
      const updated = await updateProjectTask(selectedProjectId, task.id, {
        status: task.status === "done" ? "open" : "done", revision: task.revision,
      });
      setTasks((rows) => rows.map((row) => row.id === updated.id ? updated : row));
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

  const visibleSelected = filteredPapers.filter((paper) => selectedPaperIds.has(paper.id)).length;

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

  const readerHref = (paperId: string) => {
    const qs = new URLSearchParams({ paper: paperId, ui: "modern" });
    if (selectedProjectId) qs.set("project", selectedProjectId);
    return `/reader?${qs.toString()}`;
  };

  const pageTitle = activeProject
    ? activeProject.name
    : activeTab === "projects"
      ? isEn
        ? "Projects"
        : "项目管理"
      : activeTab === "library"
        ? isEn
          ? "Library"
          : "文献库"
        : isEn
          ? "Home"
          : "主页";

  return (
    <AppShell
      title={pageTitle}
      breadcrumbParent={activeProject ? (isEn ? "Projects" : "项目管理") : "Sci-Station"}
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
                ["notes", isEn ? "Notes & Graph" : "笔记与知识"],
              ] as const
            ).map(([tabId, label]) => (
              <button
                key={tabId}
                type="button"
                aria-pressed={activeTab === tabId}
                onClick={() => openTab(tabId)}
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
              href="/tools?tab=discover"
              className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-line bg-surface px-2.5 text-[12px] font-medium text-ink no-underline hover:bg-hover"
            >
              <Compass className="h-3.5 w-3.5 text-ink-muted" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Discover" : "文献发现"}</span>
            </a>
            <a
              href="/tools?tab=convert"
              className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-line bg-surface px-2.5 text-[12px] font-medium text-ink no-underline hover:bg-hover"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-ink-muted" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "PDF Convert" : "PDF 转换"}</span>
            </a>
            <a
              href="/settings?section=library"
              className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-line bg-surface px-2.5 text-[12px] font-medium text-ink no-underline hover:bg-hover"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-ink-muted" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Library Settings" : "文献库设置"}</span>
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
      <div className="mx-auto max-w-[980px] space-y-6 px-8 py-7">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="m-0 font-reading text-[26px] font-semibold tracking-tight text-ink-strong">
              {pageTitle}
            </h1>
            <p className="mt-1 mb-0 text-[13.5px] text-ink-muted">
              {selectedProjectId ? activeProject?.description || (isEn ? "Project workspace" : "项目工作区")
                : isEn ? `${papers.length} papers · ${projects.length} projects` : `${papers.length} 篇文献 · ${projects.length} 个科研项目`}

            </p>
          </div>

          <div className="flex items-center gap-2">
            {selectedProjectId && (
              <Button variant="secondary" size="sm" onClick={() => navigate("/research?view=projects")}>
                {isEn ? "All Projects" : "返回项目列表"}
              </Button>
            )}

            <Button variant={activeTab === "library" ? "primary" : "secondary"} onClick={() => setImportPaperOpen(true)}>
              <FileUp className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Import Paper" : "导入文献"}</span>
            </Button>

            {!selectedProjectId && <Button variant={activeTab === "library" ? "secondary" : "primary"} onClick={() => setCreateDialogOpen(true)}>
              <FolderPlus className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "New Project" : "新建项目"}</span>
            </Button>}
          </div>
        </header>

        <ProjectEditorDialog
          open={createDialogOpen}
          onOpenChange={setCreateDialogOpen}
          locale={locale}
          onCreated={(created) => {
            onCreated(created);
            navigate(`/research?project=${encodeURIComponent(created.id)}`);
          }}
        />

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

        {actionError && <p role="alert" className="text-danger">{actionError}</p>}
        {activeProject && activeTab === "overview" && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="break-all text-ink-muted">{activeProject.path}</span>
              <Button onClick={() => navigate(`/lab?project=${encodeURIComponent(activeProject.id)}`)}>
                <MessageSquare size={16} />{isEn ? "Project AI Assistant" : "项目 AI 助手"}
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              {([
                ["library", BookOpen, isEn ? "Project Papers" : "项目文献", papers.length],
                ["tasks", CheckCircle2, isEn ? "Project Tasks" : "项目任务", `${tasks.filter(t => t.status === "done").length} / ${tasks.length}`],
                ["notes", Network, isEn ? "Notes & Claims" : "笔记与知识主张", `${notes.length} / ${claims.length}`],
              ] as const).map(([view, Icon, label, count]) => (
                <button key={view} type="button" onClick={() => openTab(view)}
                  className="rounded-[12px] border border-line bg-elevated p-4 text-left shadow-xs hover:bg-surface">
                  <span className="flex items-center justify-between">{label}<Icon size={16} aria-hidden="true" /></span>
                  <strong className="mt-2 block text-[24px] tabular-nums">{count}</strong>
                </button>
              ))}
            </div>
          </section>
        )}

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

            {projects.length > 0 ? (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="m-0 text-[14px] font-semibold text-ink-strong">
                    {isEn ? "My Projects" : "我的科研项目"}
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
                  {projects.map((project) => {
                    const selected = project.id === selectedProjectId;
                    return (
                      <button
                        key={project.id}
                        type="button"
                        onClick={() => navigate(`/research?project=${encodeURIComponent(project.id)}`)}
                        className={cn(
                          "cursor-pointer rounded-[10px] border p-4 text-left transition-[transform,border-color,background-color]",
                          selected
                            ? "border-accent bg-elevated ring-2 ring-accent/20"
                            : "border-line bg-elevated hover:-translate-y-[1px] hover:border-button-line"
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <ProjectBadge
                              colorHex={project.colorHex || project.color}
                              badgeShape={project.badgeShape}
                              badgeLabel={project.badgeLabel}
                              size={20}
                            />
                            <strong className="truncate text-[14px] font-semibold text-ink-strong">
                              {project.name}
                            </strong>
                          </div>
                          {selected && <Badge variant="accent">{isEn ? "Active" : "当前"}</Badge>}
                        </div>
                        <div className="mt-1.5 truncate text-[12px] text-ink-muted">
                          {project.path || project.id}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : (
              <div className="flex h-13 items-center justify-between rounded-[10px] border border-dashed border-button-line bg-canvas px-4 text-[13px] text-ink-muted">
                <span>{isEn ? "No research projects yet." : "当前工作区尚未创建科研项目。"}</span>
                <button
                  type="button"
                  onClick={() => setCreateDialogOpen(true)}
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
                {isEn ? "Paper Library" : "文献库"}
              </h2>
              <div className="flex flex-wrap items-center gap-2">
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
              </div>
            </div>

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
            {filteredPapers.length > 0 ? (
              <div className="overflow-hidden rounded-[10px] border border-line bg-elevated shadow-xs">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-line bg-canvas text-[11.5px] font-semibold text-ink-muted">
                      <th className="w-9 px-3 py-2.5">
                        <input type="checkbox" data-checkbox-role="selection" disabled={bulkBusy}
                          aria-label={isEn ? "Select all visible papers" : "全选可见文献"}
                          checked={visibleSelected === filteredPapers.length}
                          ref={el => { if (el) el.indeterminate = visibleSelected > 0 && visibleSelected < filteredPapers.length; }}
                          onChange={e => {
                            const next = new Set(selectedPaperIds);
                            for (const paper of filteredPapers) {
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
                    {filteredPapers.map((paper) => (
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
                  href="/tools?ui=modern"
                  className="font-medium text-accent no-underline hover:underline"
                >
                  {isEn ? "Discover Literature →" : "前往文献发现 →"}
                </a>
              </div>
            )}
          </section>
        )}

        {activeTab === "tasks" && (
          <Card>
            <CardTitle>{isEn ? "Project Tasks" : "科研任务清单"}</CardTitle>
            <CardDescription>
              {activeProject
                ? isEn
                  ? `Tasks scoped to ${activeProject.name}`
                  : `当前项目「${activeProject.name}」的实验与阅读任务`
                : isEn
                  ? "Select a project from Overview to manage project tasks."
                  : "请先在概览中选中一个项目以管理任务。"}
            </CardDescription>

            {activeProject && (
              <form onSubmit={(e) => void handleAddTask(e)} className="mt-4 flex gap-2">
                <input
                  type="text"
                  value={newTaskTitle}
                  onChange={(e) => setNewTaskTitle(e.target.value)}
                  placeholder={isEn ? "Add a follow-up task…" : "输入新任务标题，例如：复现 Table 1 消融实验…"}
                  className="h-9 flex-1 rounded-[6px] border border-control-line bg-surface px-3 text-[13.5px] text-ink-strong"
                />
                <Button type="submit" variant="primary" disabled={!newTaskTitle.trim()}>
                  <Plus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  <span>{isEn ? "Add Task" : "添加"}</span>
                </Button>
              </form>
            )}

            <div className="mt-4 space-y-2">
              {tasks.length > 0 ? (
                tasks.map((task) => (
                  <div
                    key={task.id}
                    className="flex items-center justify-between rounded-[8px] border border-line bg-surface px-3.5 py-2.5"
                  >
                    <button type="button" aria-pressed={task.status === "done"} disabled={!!pendingTask || !task.revision || task.status === "cancelled"}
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
        )}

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
                          {claim.source_health && (
                            <Badge variant={claimHealth(claim.source_health, isEn).variant} className="mt-1">
                              {claimHealth(claim.source_health, isEn).label}
                            </Badge>
                          )}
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
    </AppShell>
  );
}
