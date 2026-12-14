import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  Compass,
  Download,
  FileSpreadsheet,
  FileText,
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
  createProject,
  createProjectTask,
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";

type WorkbenchTab = "overview" | "projects" | "library" | "tasks" | "notes";

function resolveTabFromParams(params: URLSearchParams): WorkbenchTab {
  const view = params.get("view");
  if (view === "projects") return "projects";
  if (view === "library" || view === "papers") return "library";
  if (view === "tasks" || view === "notes") return view;
  return "overview";
}

function initialQuery(key: string): string {
  try {
    return new URLSearchParams(window.location.search).get(key) || "";
  } catch {
    return "";
  }
}

export function ResearchPage() {
  const { theme, readingFont, setTheme, setColorTheme, setReadingFont } = useAppearance({
    persist: true,
  });

  const { locale } = useInterfaceLanguage();
  const { search } = useAppLocation();
  const [activeTab, setActiveTab] = useState<WorkbenchTab>(() => {
    try {
      return resolveTabFromParams(new URLSearchParams(window.location.search));
    } catch {
      return "overview";
    }
  });
  const [selectedProjectId, setSelectedProjectId] = useState<string>(() =>
    initialQuery("project")
  );
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);

  useEffect(() => {
    const params = new URLSearchParams(search);
    const nextProject = params.get("project") || "";
    setSelectedProjectId(nextProject);
    setActiveTab(resolveTabFromParams(params));
  }, [search]);
  const [papers, setPapers] = useState<ResearchPaper[]>([]);
  const [tasks, setTasks] = useState<ResearchTask[]>([]);
  const [notes, setNotes] = useState<ResearchNote[]>([]);
  const [claims, setClaims] = useState<KnowledgeRecordSummary[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedPaperIds, setSelectedPaperIds] = useState<Set<string>>(() => new Set());
  const [activeNote, setActiveNote] = useState<ResearchNote | null>(null);

  // Create Project Dialog
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);

  // Quick Task Creation
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [statusMessage, setStatusMessage] = useState("");

  const isEn = locale === "en";

  const loadWorkspaceData = useCallback(async (projectId: string) => {
    const [projList, paperList] = await Promise.all([
      fetchProjects().catch(() => [] as ResearchProject[]),
      fetchPapers(projectId || undefined).catch(() => [] as ResearchPaper[]),
    ]);
    setProjects(projList);
    setPapers(paperList);

    if (projectId) {
      const [taskList, noteList, claimList] = await Promise.all([
        fetchProjectTasks(projectId).catch(() => [] as ResearchTask[]),
        fetchProjectNotes(projectId).catch(() => [] as ResearchNote[]),
        fetchKnowledgeRecords(projectId).catch(() => [] as KnowledgeRecordSummary[]),
      ]);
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

  async function handleCreateProject(event: React.FormEvent) {
    event.preventDefault();
    const name = newProjectName.trim();
    if (!name) return;
    setCreatingProject(true);
    try {
      const created = await createProject({ name });
      setNewProjectName("");
      setCreateDialogOpen(false);
      setSelectedProjectId(created.id);
      setStatusMessage(
        isEn ? `Created project "${created.name}"` : `已新建项目「${created.name}」`
      );
      await loadWorkspaceData(created.id);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : isEn ? "Create failed" : "创建失败");
    } finally {
      setCreatingProject(false);
    }
  }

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
      setStatusMessage(err instanceof Error ? err.message : isEn ? "Failed to add task" : "新增任务失败");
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
                onClick={() => setActiveTab(tabId)}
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
              {isEn
                ? `${papers.length} papers · ${projects.length} projects${activeProject ? ` · ${claims.length} reviewed claims` : ""}`
                : `${papers.length} 篇文献 · ${projects.length} 个科研项目${activeProject ? ` · ${claims.length} 条来源锚定知识` : ""}`}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {selectedProjectId && (
              <Button variant="secondary" size="sm" onClick={() => navigate("/research?view=projects")}>
                {isEn ? "All Projects" : "返回项目列表"}
              </Button>
            )}

            <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
              <DialogTrigger
                render={
                  <Button variant="primary">
                    <FolderPlus className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
                    <span>{isEn ? "New Project" : "新建项目"}</span>
                  </Button>
                }
              />
              <DialogContent
                title={isEn ? "Create Research Project" : "新建科研项目"}
                closeLabel={isEn ? "Close" : "关闭"}
                footer={
                  <>
                    <span className="text-[12px] text-ink-muted">
                      {isEn ? "Saved in active workspace" : "写入当前工作区目录"}
                    </span>
                    <div className="flex items-center gap-2">
                      <DialogClose
                        render={<Button variant="secondary">{isEn ? "Cancel" : "取消"}</Button>}
                      />
                      <Button
                        variant="primary"
                        disabled={creatingProject || !newProjectName.trim()}
                        onClick={(e) => void handleCreateProject(e)}
                      >
                        {isEn ? "Create Project" : "确认新建"}
                      </Button>
                    </div>
                  </>
                }
              >
                <form onSubmit={(e) => void handleCreateProject(e)} className="space-y-3">
                  <label className="block space-y-1.5 text-[12.5px] font-medium text-ink-muted">
                    <span>{isEn ? "Project name" : "项目名称"}</span>
                    <input
                      type="text"
                      required
                      maxLength={160}
                      autoFocus
                      value={newProjectName}
                      onChange={(e) => setNewProjectName(e.target.value)}
                      placeholder={isEn ? "e.g. Molecular Flow Matching" : "例如：分子扩散采样研究"}
                      className="h-9 w-full rounded-[6px] border border-control-line bg-surface px-3 text-[13.5px] text-ink-strong"
                    />
                  </label>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        </header>

        {statusMessage && (
          <p className="m-0 text-[12.5px] text-success" role="status" aria-live="polite">
            {statusMessage}
          </p>
        )}

        {(activeTab === "overview" || activeTab === "projects") && (
          <div className="space-y-6">
            {activeTab === "overview" && (
              <div className="grid gap-3.5 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={() => navigate("/research?view=projects")}
                  className="cursor-pointer rounded-[12px] border border-line bg-elevated p-4 text-left shadow-xs transition-all hover:-translate-y-[1px] hover:border-button-line"
                >
                  <div className="flex items-center justify-between text-[12px] text-ink-muted">
                    <span>{isEn ? "Projects" : "项目管理"}</span>
                    <FolderKanban className="h-4 w-4 text-accent" strokeWidth={1.65} aria-hidden="true" />
                  </div>
                  <div className="mt-1.5 text-[24px] font-semibold tracking-tight text-ink-strong tabular-nums">
                    {projects.length}
                  </div>
                  <div className="mt-1 text-[11.5px] text-ink-muted">
                    {activeProject
                      ? activeProject.name
                      : isEn
                        ? "Manage projects, tasks, and notes"
                        : "集中管理科研项目、任务与笔记"}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => navigate("/research?view=library")}
                  className="cursor-pointer rounded-[12px] border border-line bg-elevated p-4 text-left shadow-xs transition-all hover:-translate-y-[1px] hover:border-button-line"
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
                  onClick={() =>
                    navigate(
                      activeProject
                        ? `/lab?project=${encodeURIComponent(activeProject.id)}`
                        : "/lab"
                    )
                  }
                  className="cursor-pointer rounded-[12px] border border-line bg-elevated p-4 text-left shadow-xs transition-all hover:-translate-y-[1px] hover:border-button-line"
                >
                  <div className="flex items-center justify-between text-[12px] text-ink-muted">
                    <span>
                      {activeProject
                        ? isEn
                          ? "Knowledge Claims"
                          : "项目知识主张"
                        : isEn
                          ? "AI Assistant"
                          : "AI 助手"}
                    </span>
                    <MessageSquare className="h-4 w-4 text-accent" strokeWidth={1.65} aria-hidden="true" />
                  </div>
                  <div className="mt-1.5 text-[24px] font-semibold tracking-tight text-ink-strong tabular-nums">
                    {activeProject ? claims.length : isEn ? "Chat" : "启动"}
                  </div>
                  <div className="mt-1 text-[11.5px] text-ink-muted">
                    {activeProject
                      ? isEn
                        ? "Source-grounded claims in project"
                        : "实时核对源文件摘要健康度"
                      : isEn
                        ? "Chat & built-in Roundtable plugin"
                        : "单人科研对话与内置圆桌插件"}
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
                          "cursor-pointer rounded-[10px] border p-4 text-left transition-all",
                          selected
                            ? "border-accent bg-elevated ring-2 ring-accent/20"
                            : "border-line bg-elevated hover:-translate-y-[1px] hover:border-button-line"
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <strong className="truncate text-[14px] font-semibold text-ink-strong">
                            {project.name}
                          </strong>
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

        {(activeTab === "overview" || activeTab === "library") && (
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

            {filteredPapers.length > 0 ? (
              <div className="overflow-hidden rounded-[10px] border border-line bg-elevated shadow-xs">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-line bg-canvas text-[11.5px] font-semibold text-ink-muted">
                      <th className="w-9 px-3 py-2.5">
                        <span className="sr-only">{isEn ? "Select" : "选择"}</span>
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
                              .join(" · ") || "Local Library"}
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
                    <div className="flex items-center gap-2.5">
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
                    </div>
                    <Badge variant={task.status === "done" ? "success" : "neutral"}>
                      {task.status}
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
                    ? "Select a project from Overview to browse its notes and Knowledge V1 graph."
                    : "请先在概览中选择一个项目以浏览笔记与 Knowledge V1 知识主张。"}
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
                        <span>{isEn ? "Knowledge V1 Records" : "Knowledge V1 记录"}</span>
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
                            <Badge variant="success" className="mt-1">
                              {claim.source_health}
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
