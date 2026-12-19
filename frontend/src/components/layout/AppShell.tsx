import * as React from "react";
import { useMemo, useState } from "react";
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  Home,
  History,
  MessageSquare,
  PanelLeft,
  Plus,
  Search,
  Settings,
} from "lucide-react";
import { COLOR_SUITES, type ColorSuite, type TextSize, type ReadingFont, type ThemeMode } from "@/bridge/appearance";
import { invokeRoundtable, navigate, useAppLocation, withModernQuery } from "@/bridge/router";
import { ariaShortcut, shortcutChord, shortcutLabel, useShortcuts } from "@/bridge/shortcuts";
import type { ResearchProject } from "@/bridge/studio-api";
import { positionFailed, retryPositions, subscribePositionErrors } from "@/pages/reader/readingPosition";
import { PaperTabs } from "@/components/research/PaperTabs";
import { ProjectBadge } from "@/components/research/ProjectBadge";
import { Button } from "@/components/ui/button";
import { CommandPalette, type CommandAction } from "@/components/ui/command-palette";
import { useWorkspaceSearch, type ChatSearch } from "./useWorkspaceSearch";
import { PaneDivider } from "./PaneDivider";
import { defaultNavigationWidth, LibraryLayout, useLibraryLayout } from "./libraryLayout";
import { cn } from "@/lib/cn";

export interface SidebarItem {
  id: string;
  label: string;
  href?: string;
  active?: boolean;
  onClick?: () => void;
  icon?: React.ReactNode;
}

export interface AppShellProps {
  title: string;
  breadcrumbParent?: string;
  locale: "zh-CN" | "en";
  mode?: "workspace" | "settings";
  backHref?: string;
  settingsSearch?: React.ReactNode;
  settingsNavItems?: readonly SidebarItem[];
  projects?: readonly ResearchProject[];
  theme: ThemeMode;
  readingFont: ReadingFont;
  onToggleTheme: () => void;
  onSelectColorSuite: (suite: ColorSuite) => void;
  onToggleReadingFont: () => void;
  libraryTextSize?: TextSize;
  librarySwitching?: boolean;
  topbarActions?: React.ReactNode;
  topbarEndActions?: React.ReactNode;
  onCreateProject?: () => void;
  conversationSidebar?: React.ReactNode;
  expandSidebarKey?: number;
  conversationSearch?: ChatSearch;
  projectNavigation?: React.ReactNode;
  readerNavigation?: React.ReactNode;
  children: React.ReactNode;
}

const activeSidebarItem = "relative bg-subtle font-semibold text-ink-strong before:absolute before:left-0 before:top-1/2 before:h-4 before:w-0.5 before:-translate-y-1/2 before:rounded-full before:bg-accent";

let rememberedSidebarOpen: boolean | undefined;

function initiallyOpen() {
  if (rememberedSidebarOpen !== undefined) return rememberedSidebarOpen;
  try { rememberedSidebarOpen = localStorage.getItem("studio.sidebar-on-start") !== "collapsed"; }
  catch { rememberedSidebarOpen = true; }
  return rememberedSidebarOpen;
}

export function AppShell({
  title,
  breadcrumbParent = "Sci-Station",
  locale,
  mode = "workspace",
  backHref = "/research",
  settingsNavItems = [],
  settingsSearch,
  projects = [],
  theme,
  readingFont,
  onToggleTheme,
  onSelectColorSuite,
  onToggleReadingFont,
  libraryTextSize,
  librarySwitching = false,
  topbarActions,
  topbarEndActions,
  onCreateProject,
  conversationSidebar,
  expandSidebarKey,
  conversationSearch,
  projectNavigation,
  readerNavigation,
  children,
}: AppShellProps) {
  const focusMode = !!readerNavigation || !!conversationSidebar;
  const [sidebarOpen, setSidebarOpen] = useState(() => focusMode ? false : initiallyOpen());
  const [historyOpen, setHistoryOpen] = useState(true);
  const historyToggle = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (expandSidebarKey) setHistoryOpen(true);
  }, [expandSidebarKey]);
  const saveFailed = React.useSyncExternalStore(subscribePositionErrors, positionFailed);
  const [projectsOpen, setProjectsOpen] = useState(true);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const library = !!libraryTextSize;
  const panes = useLibraryLayout(libraryTextSize, sidebarOpen, librarySwitching, !!projectNavigation);
  // Measure project tabs against the same work area when the list takes over.
  const projectLayout = !!projectNavigation && panes.canExpand;
  const sharedNavigation = library || projectLayout;
  const mini = mode !== "settings" && (sharedNavigation ? panes.frame.compact : !sidebarOpen);
  const shortcuts = useShortcuts();
  const isEn = locale === "en";

  const { pathname: currentPathname, search: currentSearch } = useAppLocation();
  const currentParams = useMemo(() => new URLSearchParams(currentSearch), [currentSearch]);
  const project = currentParams.get("project");
  const available = panes.frame.available;
  const searchIconOnly = (library || !!projectNavigation || focusMode) && panes.width < 1000;
  const hideParent = !!conversationSidebar || (library && !projectNavigation) || (!!projectNavigation && panes.width < 1000);
  const settingsHref = project ? `/settings?project=${encodeURIComponent(project)}` : "/settings";
  const activeNavKey = useMemo(() => {
    if (project) return `project:${project}`;
    if (
      currentPathname === "/lab" ||
      currentPathname === "/app/lab" ||
      currentPathname === "/studio" ||
      currentPathname === "/app/studio"
    ) {
      return "lab";
    }
    if (
      currentPathname === "/reader" ||
      currentPathname === "/app/reader" ||
      currentPathname === "/tools" ||
      currentPathname === "/app/tools"
    ) {
      return "library";
    }
    if (
      currentPathname === "/" ||
      currentPathname === "/research" ||
      currentPathname === "/app/research"
    ) {
      const view = currentParams.get("view");
      if (view === "projects") return "projects";
      if (view === "library" || view === "papers") return "library";
      return "home";
    }
    return "";
  }, [currentParams, currentPathname, project]);

  const toggleSidebar = React.useCallback(() => {
    if (library && !projectNavigation && panes.narrow) {
      if (panes.canExpand) panes.toggleCompact();
      return;
    }
    setSidebarOpen((open) => {
      if (!focusMode && mode !== "settings") rememberedSidebarOpen = !open;
      return !open;
    });
  }, [library, projectNavigation, focusMode, mode, panes.narrow, panes.canExpand, panes.toggleCompact]);

  React.useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || cmdkOpen) return;
      const key = shortcutChord(event);
      if (key === shortcuts.sidebar) {
        event.preventDefault();
        toggleSidebar();
      } else if (key === shortcuts.settings) {
        event.preventDefault();
        if (currentPathname !== "/settings" && currentPathname !== "/app/settings") navigate(settingsHref);
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [currentPathname, cmdkOpen, settingsHref, shortcuts, toggleSidebar]);

  const results = useWorkspaceSearch(cmdkOpen, isEn, projects, conversationSearch);
  const commands = useMemo<CommandAction[]>(() => {
    const navActions: CommandAction[] = [
      {
        id: "go-home",
        label: isEn ? "Go to Home" : "前往 · 主页",
        hint: isEn ? "Navigate" : "导航",
        keywords: ["home", "research", "主页", "首页", "工作台"],
        onSelect: () => {
          navigate("/research");
        },
      },
      {
        id: "go-projects",
        label: isEn ? "Go to Projects" : "前往 · 项目管理",
        hint: isEn ? "Navigate" : "导航",
        keywords: ["projects", "project", "项目", "项目管理"],
        onSelect: () => {
          navigate("/research?view=projects");
        },
      },
      {
        id: "go-library",
        label: isEn ? "Go to Library" : "前往 · 文献库",
        hint: isEn ? "Navigate" : "导航",
        keywords: ["library", "papers", "文献", "文献库", "论文"],
        onSelect: () => {
          navigate("/research?view=library");
        },
      },
      {
        id: "go-lab",
        label: isEn ? "Go to AI Assistant" : "前往 · AI 助手",
        hint: isEn ? "Navigate" : "导航",
        keywords: ["ai", "chat", "lab", "助手", "对话"],
        onSelect: () => {
          navigate("/lab");
        },
      },
      {
        id: "go-roundtable",
        label: isEn ? "Invoke Roundtable Discussion Tool" : "调用 · 圆桌讨论工具",
        hint: isEn ? "Tool" : "工具",
        keywords: ["studio", "roundtable", "圆桌", "群聊", "工具"],
        onSelect: invokeRoundtable,
      },
      {
        id: "go-reader",
        label: isEn ? "Go to Paper Reader" : "打开 · 论文阅读",
        hint: isEn ? "Navigate" : "导航",
        keywords: ["reader", "pdf", "paper", "阅读"],
        onSelect: () => {
          navigate("/reader");
        },
      },
      {
        id: "go-settings",
        label: isEn ? "Open Settings" : "打开 · 设置",
        hint: shortcutLabel(shortcuts.settings),
        keywords: ["settings", "preferences", "设置", "外观", "文献库设置", "项目管理设置"],
        onSelect: () => {
          navigate(settingsHref);
        },
      },
    ];

    const projectActions: CommandAction[] = projects.map((project) => ({
      id: `project-${project.id}`,
      label: isEn ? `Project · ${project.name}` : `项目 · ${project.name}`,
      hint: isEn ? "Project" : "项目",
      keywords: ["project", "项目", project.name],
      onSelect: () => {
        navigate(`/research?project=${encodeURIComponent(project.id)}`);
      },
    }));

    const appearanceActions: CommandAction[] = [
      {
        id: "toggle-theme",
        label: isEn
          ? `Switch to ${theme === "dark" ? "Light" : "Dark"} mode`
          : `切换至${theme === "dark" ? "浅色" : "深色"}模式`,
        hint: isEn ? "Theme" : "主题",
        keywords: ["theme", "dark", "light", "明暗", "深色", "浅色"],
        onSelect: onToggleTheme,
      },
      {
        id: "toggle-reading-font",
        label: isEn
          ? `Switch reading font to ${readingFont === "serif" ? "Sans-serif" : "Serif"}`
          : `阅读字体切换为${readingFont === "serif" ? "无衬线体" : "衬线体"}`,
        hint: isEn ? "Font" : "字体",
        keywords: ["font", "serif", "sans", "衬线", "字体"],
        onSelect: onToggleReadingFont,
      },
      ...COLOR_SUITES.filter(suite => mode === "settings" || (suite.id !== "codex-gray" && suite.id !== "clean")).map((suite) => ({
        id: `suite-${suite.id}`,
        label: isEn
          ? `Color Suite · ${suite.enLabel}`
          : `色彩主题 · ${suite.zhLabel} (${suite.subLabel})`,
        hint: isEn ? "Theme" : "主题",
        keywords: [suite.id, suite.zhLabel, suite.enLabel],
        onSelect: () => onSelectColorSuite(suite.id),
      })),
    ];

    return [...navActions, ...projectActions, ...results, ...appearanceActions];
  }, [
    results,
    isEn,
    mode,
    onSelectColorSuite,
    onToggleReadingFont,
    onToggleTheme,
    projects,
    readingFont,
    settingsHref,
    shortcuts.settings,
    theme,
  ]);

  const sidebarToggle = (
    <Button variant="ghost" size="icon" aria-expanded={library ? !mini : sidebarOpen}
      aria-label={isEn ? "Toggle navigation" : "切换导航"} aria-keyshortcuts={ariaShortcut(shortcuts.sidebar)}
      title={shortcutLabel(shortcuts.sidebar)}
      onClick={toggleSidebar}>
      <PanelLeft className="h-4 w-4" aria-hidden="true" />
    </Button>
  );

  return (
    <div className="flex h-screen w-full overflow-hidden bg-canvas text-ink">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-30 focus:rounded-md focus:bg-elevated focus:px-3 focus:py-2 focus:text-ink-strong focus:shadow-sm"
      >
        {isEn ? "Skip to main content" : "跳至主要内容"}
      </a>
      {(library ? panes.navWidth > 0 : mode !== "settings" || sidebarOpen) && (
        <aside
          aria-label={isEn ? "Workspace navigation" : "工作区导航"}
          id="workspace-navigation"
          style={sharedNavigation ? { width: panes.navWidth } : mini ? { width: 58 } : undefined}
          className={cn("relative flex shrink-0 flex-col bg-surface select-none",
            !sharedNavigation && !mini && "w-[clamp(185px,23vw,236px)]", (!library || mini) && "border-r border-line")}
        >
          <div className={cn("flex h-12 shrink-0 items-center justify-between px-3", mini && "justify-center px-0")}>
            {mini ? null : mode === "settings" ? (
              <a
                href={withModernQuery(backHref)}
                className="inline-flex items-center gap-1.5 rounded-[6px] px-2 py-1 text-[13px] font-medium text-ink-muted no-underline transition-colors hover:bg-hover hover:text-ink-strong"
              >
                <ChevronLeft className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
                <span>{isEn ? "Back" : "返回"}</span>
              </a>
            ) : (
              <a
                href={withModernQuery("/research")}
                className="inline-flex min-w-0 items-center gap-2 text-[14px] font-semibold tracking-tight text-ink-strong no-underline"
              >
                {(!sharedNavigation || panes.navWidth >= 188) && <img src="/static/roundtable-mark.png" width={24} height={24} alt="" />}
                <span className="truncate">Sci-Station</span>
              </a>
            )}
            {(!library || panes.canExpand) && sidebarToggle}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-4">
            {mode === "settings" ? (
              <nav
                aria-label={isEn ? "Settings categories" : "设置分类"}
                className="space-y-0.5"
              >
                {settingsSearch}
                {settingsNavItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={item.active ? "page" : undefined}
                    onClick={item.onClick}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 py-2 text-left text-[13px] transition-colors",
                      item.active
                        ? activeSidebarItem
                        : "text-ink hover:bg-hover"
                    )}
                  >
                    {item.icon && (
                      <span className={item.active ? "text-accent" : "text-ink-muted"}>
                        {item.icon}
                      </span>
                    )}
                    <span className="truncate">{item.label}</span>
                  </button>
                ))}
              </nav>
            ) : (
              <div className="space-y-4">
                <nav aria-label={isEn ? "Primary destinations" : "主导航"} className="space-y-0.5">
                  <div hidden={mini} className="px-2 pb-1 text-[11px] font-semibold text-ink-muted">
                    {isEn ? "Workspace" : "工作台"}
                  </div>
                  {[
                    { key: "home", href: "/research", label: isEn ? "Home" : "首页", icon: Home },
                    {
                      key: "projects",
                      href: "/research?view=projects",
                      label: isEn ? "Projects" : "项目管理",
                      icon: FolderKanban,
                    },
                    {
                      key: "library",
                      href: "/research?view=library",
                      label: isEn ? "Library" : "文献库",
                      icon: BookOpen,
                    },
                    {
                      key: "lab",
                      href: "/lab",
                      label: isEn ? "AI Assistant" : "AI 助手",
                      icon: MessageSquare,
                    },
                  ].map(({ key, href, label, icon: Icon }) => {
                    const isCurrent = activeNavKey === key;
                    return (
                      <a
                        key={key}
                        title={mini ? label : undefined}
                        href={withModernQuery(href)}
                        aria-current={isCurrent ? "page" : undefined}
                        className={cn(
                          "flex items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-[13px] no-underline transition-colors",
                          isCurrent
                            ? activeSidebarItem
                            : "text-ink hover:bg-hover"
                        )}
                      >
                        <Icon
                          className={cn("h-4 w-4", isCurrent ? "text-accent" : "text-ink-muted")}
                          strokeWidth={1.65}
                          aria-hidden="true"
                        />
                        <span className={mini ? "sr-only" : "truncate"}>{label}</span>
                      </a>
                    );
                  })}
                </nav>

                <section aria-label={isEn ? "My Projects" : "我的项目"} className={cn("space-y-0.5", mini && "border-t border-line pt-3")}>
                  <div className={mini ? "hidden" : "flex items-center justify-between px-2 pb-1"}>
                    <Button variant="ghost" size="sm" className="gap-1 px-0" aria-expanded={projectsOpen}
                      aria-controls="shell-projects" onClick={() => setProjectsOpen(open => !open)}>
                      <ChevronRight className={cn("h-3.5 w-3.5", projectsOpen && "rotate-90")} aria-hidden="true" />
                      {isEn ? "My Projects" : "我的项目"}
                    </Button>
                    <button
                      type="button"
                      onClick={() => {
                        if (onCreateProject) onCreateProject();
                        else navigate("/research?view=projects&new=1");
                      }}
                      aria-label={isEn ? "New project" : "新建项目"}
                      title={isEn ? "New project" : "新建项目"}
                      className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent text-ink-muted transition-colors hover:bg-hover hover:text-ink-strong"
                    >
                      <Plus className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </div>
                  <nav id="shell-projects" hidden={!projectsOpen && !mini}>
                  {projects.length > 0 ? (
                    projects.map((project) => {
                      const isCurrent = activeNavKey === `project:${project.id}`;
                      return (
                        <a
                          key={project.id}
                          href={withModernQuery(`/research?project=${encodeURIComponent(project.id)}${library ? "&view=library" : ""}`)}
                          title={project.name}
                          aria-current={isCurrent ? "page" : undefined}
                          className={cn(
                            "flex items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-[13px] no-underline transition-colors",
                            isCurrent ? activeSidebarItem : "text-ink hover:bg-hover"
                          )}
                        >
                          <ProjectBadge
                            colorHex={project.colorHex || project.color}
                            badgeShape={project.badgeShape}
                            badgeLabel={project.badgeLabel}
                            size={16}
                          />
                          <span className={mini ? "sr-only" : "truncate"}>{project.name}</span>
                        </a>
                      );
                    })
                  ) : (
                    <div hidden={mini} className="px-2.5 py-1 text-[12px] text-ink-muted">
                      {isEn ? "No projects yet" : "暂无项目"}
                    </div>
                  )}
                  </nav>
                </section>
              </div>
            )}
          </div>

          {library && <>
            {!mini && <PaneDivider label={isEn ? "Resize tag area" : "调整标签区高度"} controls="library-tags"
              horizontal reverse min={108} max={panes.maxTags} value={panes.tags} initial={246} onResize={panes.setTagHeight} />}
            <div id="library-tags" ref={panes.setSlot} className="min-h-0 shrink-0 overflow-hidden"
              style={{ height: mini ? 44 : panes.tags }} />
            {!mini && <PaneDivider label={isEn ? "Resize navigation" : "调整导航栏宽度"} controls="workspace-navigation"
              className="absolute top-0 -right-1" min={172} max={panes.maxNav} value={panes.navWidth}
              initial={defaultNavigationWidth} onResize={panes.setNav} />}
          </>}
          {mode !== "settings" && (
            <div className="border-t border-line px-2.5 py-2.5">
              <a
                href={withModernQuery(settingsHref)}
                aria-keyshortcuts={ariaShortcut(shortcuts.settings)} title={mini ? isEn ? "Settings" : "设置" : shortcutLabel(shortcuts.settings)}
                className="flex items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-[13px] text-ink no-underline transition-colors hover:bg-hover"
              >
                <Settings className="h-4 w-4 text-ink-muted" strokeWidth={1.65} aria-hidden="true" />
                <span className={mini ? "sr-only" : undefined}>{isEn ? "Settings" : "设置"}</span>
              </a>
            </div>
          )}
        </aside>
      )}

      {conversationSidebar && historyOpen && (
        <aside id="conversation-history" aria-label={isEn ? "Conversation sidebar" : "对话侧边栏"}
          className={cn("w-[clamp(205px,19vw,250px)] shrink-0 border-r border-line bg-surface max-[780px]:absolute max-[780px]:top-12 max-[780px]:bottom-0 max-[780px]:z-20 max-[780px]:shadow-lg",
            mini ? "max-[780px]:left-[58px]" : "max-[780px]:left-[185px]")}
          onClick={event => {
            if (panes.width > 780 || !(event.target as Element).closest("button:enabled")) return;
            setHistoryOpen(false);
            historyToggle.current?.focus();
          }}
          onKeyDown={event => {
            if (event.key === "Escape") {
              setHistoryOpen(false);
              historyToggle.current?.focus();
            }
          }}>
          {conversationSidebar}
        </aside>
      )}
      <div className="flex min-w-0 flex-1 flex-col bg-canvas">
        <header className={cn("flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line bg-surface px-4",
          projectNavigation && "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]",
          (library && available < 640 || panes.width < 1000) && "gap-1 px-2")}>
          {readerNavigation || <div className={cn("flex min-w-0 flex-1 items-center gap-2", library && !project && "flex-none")}>
            {mode === "settings" && !sidebarOpen && sidebarToggle}
            {conversationSidebar ? <Button ref={historyToggle} variant="ghost" size="icon" className="shrink-0"
              aria-label={isEn ? "Toggle conversations" : "切换历史对话"} aria-controls="conversation-history"
              aria-expanded={historyOpen} title={isEn ? "Conversations" : "历史对话"}
              onClick={() => setHistoryOpen(value => !value)}><History size={16} /></Button>
              : <div className={cn("inline-flex shrink-0 items-center", (library && available < 460 || !!projectNavigation && panes.width < 820) && "hidden")}>
              <Button
                variant="ghost"
                size="icon"
                aria-label={isEn ? "Back" : "后退"}
                onClick={() => window.history.back()}
              >
                <ChevronLeft className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={isEn ? "Forward" : "前进"}
                onClick={() => window.history.forward()}
              >
                <ChevronRight className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
              </Button>
            </div>}
            <div className="flex min-w-0 items-center gap-1.5 truncate text-[13px] text-ink-muted">
              {!hideParent && <>
                <span className="truncate">{breadcrumbParent}</span>
                <span className="shrink-0">/</span>
              </>}
              {library || conversationSidebar
                ? <h1 className="m-0 truncate font-semibold text-ink-strong" title={title}
                    aria-label={library && project ? `${title} / ${isEn ? "Papers" : "文献"}` : undefined}>{title}</h1>
                : <strong className="truncate font-semibold text-ink-strong">{title}</strong>}
            </div>
          </div>}
          {projectNavigation}
          {library && !project && <PaperTabs en={isEn} />}
          <div className={cn("ml-auto flex shrink-0 items-center gap-2 whitespace-nowrap", searchIconOnly && "gap-1",
            (mini || panes.width < 1000) && "[&_[data-project-settings]]:w-8 [&_[data-project-settings]]:px-0 [&_[data-project-settings]>span]:sr-only")}>
            {topbarActions}
            <Button
              variant="ghost"
              size={searchIconOnly ? "icon" : "sm"}
              className="shrink-0"
              title={isEn ? "Search workspace" : "搜索工作区"}
              onClick={() => setCmdkOpen(true)}
              aria-label={isEn ? "Search workspace" : "搜索工作区"}
              aria-keyshortcuts={ariaShortcut(shortcuts.search)}
            >
              <Search className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              {!searchIconOnly && <>
                <span className="max-[760px]:sr-only">{isEn ? "Search workspace" : "搜索工作区"}</span>
                <kbd className="rounded border border-line bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">
                  {shortcutLabel(shortcuts.search)}
                </kbd>
              </>}
            </Button>
            {(!conversationSidebar || !historyOpen) && topbarEndActions}
          </div>
        </header>

        {library && <div role="group" aria-label={isEn ? "Library toolbar" : "文献工具栏"} className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line bg-surface px-4 max-[780px]:px-2">
          <div ref={panes.setCountSlot} className="flex shrink-0 items-center gap-1 empty:hidden" />
          {project && <PaperTabs en={isEn} />}
          <div ref={panes.setToolbarSlot} className="ml-auto flex shrink-0 items-center" />
        </div>}
        <main id="main-content" tabIndex={-1} className={cn("min-h-0 flex-1", library ? "overflow-hidden" : "overflow-y-auto")}>
          <LibraryLayout.Provider value={library ? panes.frame : null}>
            {children}
          </LibraryLayout.Provider>
        </main>
        {saveFailed && <div role="alert" className="flex items-center gap-2 border-t border-line bg-surface px-3 py-1 text-xs text-warning">
          {isEn ? "Could not save a PDF reading position." : "有论文的阅读进度未能保存。"}
          <Button size="sm" onClick={retryPositions}>{isEn ? "Retry" : "重试"}</Button>
        </div>}
      </div>

      <CommandPalette
        label={isEn ? "Command palette" : "命令面板"}
        open={cmdkOpen}
        onOpenChange={setCmdkOpen}
        actions={commands}
        emptyText={isEn ? "No matching commands." : "未找到匹配的命令"}
        placeholder={isEn ? "Search projects, papers, conversations or commands…" : "搜索项目、文献、历史对话或命令…"}
      />
    </div>
  );
}
