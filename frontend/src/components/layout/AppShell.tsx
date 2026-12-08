import * as React from "react";
import { useMemo, useState } from "react";
import {
  BookOpen,
  ChevronLeft,
  Folder,
  LayoutGrid,
  MessageSquare,
  PanelLeft,
  Search,
  Settings,
  Sparkles,
  Users,
  Wrench,
} from "lucide-react";
import { COLOR_SUITES, type ColorSuite, type ReadingFont, type ThemeMode } from "@/bridge/appearance";
import type { ResearchProject } from "@/bridge/studio-api";
import { Button } from "@/components/ui/button";
import { CommandPalette, type CommandAction } from "@/components/ui/command-palette";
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
  settingsNavItems?: readonly SidebarItem[];
  projects?: readonly ResearchProject[];
  theme: ThemeMode;
  readingFont: ReadingFont;
  onToggleTheme: () => void;
  onSelectColorSuite: (suite: ColorSuite) => void;
  onToggleReadingFont: () => void;
  topbarActions?: React.ReactNode;
  children: React.ReactNode;
}

function withModernQuery(path: string): string {
  try {
    const keepModern = new URLSearchParams(window.location.search).get("ui") === "modern";
    if (!keepModern) return path;
    const url = new URL(path, window.location.origin);
    url.searchParams.set("ui", "modern");
    return url.pathname + url.search;
  } catch {
    return path;
  }
}

export function AppShell({
  title,
  breadcrumbParent = "Sci-Station",
  locale,
  mode = "workspace",
  backHref = "/research",
  settingsNavItems = [],
  projects = [],
  theme,
  readingFont,
  onToggleTheme,
  onSelectColorSuite,
  onToggleReadingFont,
  topbarActions,
  children,
}: AppShellProps) {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const isEn = locale === "en";

  const currentPathname = typeof window !== "undefined" ? window.location.pathname : "";

  const commands = useMemo<CommandAction[]>(() => {
    const navActions: CommandAction[] = [
      {
        id: "go-research",
        label: isEn ? "Go to Research Workbench" : "前往 · 科研工作台 (/research)",
        hint: "Home",
        keywords: ["home", "research", "library", "工作台", "文献"],
        onSelect: () => {
          window.location.assign(withModernQuery("/research"));
        },
      },
      {
        id: "go-lab",
        label: isEn ? "Go to AI Chat" : "前往 · AI 助手 (/lab)",
        hint: "Chat",
        keywords: ["ai", "chat", "lab", "对话"],
        onSelect: () => {
          window.location.assign(withModernQuery("/lab"));
        },
      },
      {
        id: "go-studio",
        label: isEn ? "Go to Roundtable" : "前往 · 科研圆桌 (/studio)",
        hint: "Roundtable",
        keywords: ["studio", "roundtable", "圆桌"],
        onSelect: () => {
          window.location.assign(withModernQuery("/studio"));
        },
      },
      {
        id: "go-reader",
        label: isEn ? "Go to Paper Reader" : "前往 · 论文阅读 (/reader)",
        hint: "PDF",
        keywords: ["reader", "pdf", "paper", "阅读"],
        onSelect: () => {
          window.location.assign(withModernQuery("/reader"));
        },
      },
      {
        id: "go-tools",
        label: isEn ? "Go to Science Tools" : "前往 · 科研工具 (/tools)",
        hint: "Tools",
        keywords: ["tools", "工具", "发现"],
        onSelect: () => {
          window.location.assign(withModernQuery("/tools"));
        },
      },
      {
        id: "go-settings",
        label: isEn ? "Open Settings" : "打开 · 设置 (/settings)",
        hint: "⌘,",
        keywords: ["settings", "preferences", "设置", "外观"],
        onSelect: () => {
          window.location.assign(withModernQuery("/settings"));
        },
      },
    ];

    const projectActions: CommandAction[] = projects.map((project) => ({
      id: `project-${project.id}`,
      label: isEn ? `Project · ${project.name}` : `项目 · ${project.name}`,
      hint: "Project",
      keywords: ["project", "项目", project.name],
      onSelect: () => {
        window.location.assign(withModernQuery(`/research?project=${encodeURIComponent(project.id)}`));
      },
    }));

    const appearanceActions: CommandAction[] = [
      {
        id: "toggle-theme",
        label: isEn
          ? `Switch to ${theme === "dark" ? "Light Paper" : "Soft Dark"} mode`
          : `切换至${theme === "dark" ? "浅色纸感" : "柔和暗色"}模式`,
        hint: "Theme",
        keywords: ["theme", "dark", "light", "明暗", "深色", "浅色"],
        onSelect: onToggleTheme,
      },
      {
        id: "toggle-reading-font",
        label: isEn
          ? `Switch reading font to ${readingFont === "serif" ? "Sans-serif" : "Editorial Serif"}`
          : `阅读字体切换为${readingFont === "serif" ? "清晰无衬线" : "温润衬线体"}`,
        hint: "Font",
        keywords: ["font", "serif", "sans", "衬线", "字体"],
        onSelect: onToggleReadingFont,
      },
      ...COLOR_SUITES.map((suite) => ({
        id: `suite-${suite.id}`,
        label: isEn
          ? `Color Suite · ${suite.enLabel}`
          : `色彩主题 · ${suite.zhLabel} (${suite.subLabel})`,
        hint: suite.id,
        keywords: [suite.id, suite.zhLabel, suite.enLabel],
        onSelect: () => onSelectColorSuite(suite.id),
      })),
    ];

    return [...navActions, ...projectActions, ...appearanceActions];
  }, [
    isEn,
    onSelectColorSuite,
    onToggleReadingFont,
    onToggleTheme,
    projects,
    readingFont,
    theme,
  ]);

  return (
    <div className="flex h-screen w-full overflow-hidden bg-canvas text-ink">
      {sidebarOpen && (
        <aside
          aria-label={isEn ? "Workspace navigation" : "工作区导航"}
          className="flex w-[244px] shrink-0 flex-col border-r border-line bg-canvas select-none"
        >
          <div className="flex h-12 items-center justify-between px-3.5">
            {mode === "settings" ? (
              <a
                href={withModernQuery(backHref)}
                className="inline-flex items-center gap-1.5 rounded-[6px] px-2 py-1 text-[13px] font-medium text-ink-muted no-underline transition-colors hover:bg-hover hover:text-ink-strong"
              >
                <ChevronLeft className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
                <span>{isEn ? "Back to Workspace" : "返回工作台"}</span>
              </a>
            ) : (
              <a
                href={withModernQuery("/research")}
                className="inline-flex items-center gap-2 text-[14px] font-semibold tracking-tight text-ink-strong no-underline"
              >
                <span className="grid h-6 w-6 place-items-center rounded-[6px] bg-accent font-reading text-[13px] font-bold text-accent-ink shadow-xs">
                  S
                </span>
                <span>Sci-Station</span>
              </a>
            )}
          </div>

          <div className="px-3 pb-2.5">
            <button
              type="button"
              onClick={() => setCmdkOpen(true)}
              aria-label={isEn ? "Open command palette" : "打开命令面板"}
              className="flex h-8 w-full cursor-pointer items-center justify-between rounded-[7px] border border-line bg-surface px-2.5 text-[12px] text-ink-muted transition-colors hover:border-button-line hover:bg-elevated hover:text-ink-strong"
            >
              <span className="inline-flex items-center gap-1.5">
                <Search className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{isEn ? "Quick jump…" : "快速跳转…"}</span>
              </span>
              <kbd className="rounded border border-line bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">
                ⌘K
              </kbd>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2.5 pb-4">
            {mode === "settings" ? (
              <nav
                aria-label={isEn ? "Settings categories" : "设置分类"}
                className="space-y-0.5"
              >
                <div className="px-2 pb-1.5 text-[11px] font-semibold tracking-wide text-ink-muted uppercase">
                  {isEn ? "Settings" : "设置"}
                </div>
                {settingsNavItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={item.active ? "page" : undefined}
                    onClick={item.onClick}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 py-2 text-left text-[13px] transition-colors",
                      item.active
                        ? "bg-elevated font-semibold text-ink-strong shadow-xs"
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
                  <div className="px-2 pb-1 text-[11px] font-semibold text-ink-muted">
                    {isEn ? "Workspace" : "工作台"}
                  </div>
                  {[
                    { href: "/research", label: isEn ? "Workbench" : "科研工作台", icon: LayoutGrid },
                    { href: "/lab", label: isEn ? "AI Chat" : "AI 助手", icon: MessageSquare },
                    { href: "/studio", label: isEn ? "Roundtable" : "科研圆桌", icon: Users },
                    { href: "/reader", label: isEn ? "Paper Reader" : "论文阅读", icon: BookOpen },
                    { href: "/tools", label: isEn ? "Science Tools" : "科研工具", icon: Wrench },
                  ].map(({ href, label, icon: Icon }) => {
                    const isCurrent =
                      currentPathname === href ||
                      (href === "/research" && currentPathname === "/");
                    return (
                      <a
                        key={href}
                        href={withModernQuery(href)}
                        aria-current={isCurrent ? "page" : undefined}
                        className={cn(
                          "flex items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-[13px] no-underline transition-colors",
                          isCurrent
                            ? "bg-elevated font-semibold text-ink-strong shadow-xs"
                            : "text-ink hover:bg-hover"
                        )}
                      >
                        <Icon
                          className={cn("h-4 w-4", isCurrent ? "text-accent" : "text-ink-muted")}
                          strokeWidth={1.65}
                          aria-hidden="true"
                        />
                        <span>{label}</span>
                      </a>
                    );
                  })}
                </nav>

                {projects.length > 0 && (
                  <section aria-label={isEn ? "My Projects" : "我的项目"} className="space-y-0.5">
                    <div className="px-2 pb-1 text-[11px] font-semibold text-ink-muted">
                      {isEn ? "My Projects" : "我的项目"}
                    </div>
                    {projects.map((project) => (
                      <a
                        key={project.id}
                        href={withModernQuery(`/research?project=${encodeURIComponent(project.id)}`)}
                        className="flex items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-[13px] text-ink no-underline transition-colors hover:bg-hover"
                      >
                        <Folder className="h-3.5 w-3.5 text-ink-muted" strokeWidth={1.65} aria-hidden="true" />
                        <span className="truncate">{project.name}</span>
                      </a>
                    ))}
                  </section>
                )}
              </div>
            )}
          </div>

          <div className="border-t border-line px-2.5 py-2.5">
            {mode === "settings" ? (
              <a
                href="/settings?ui=classic"
                className="flex items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-[12px] text-ink-muted no-underline transition-colors hover:bg-hover hover:text-ink-strong"
              >
                <Sparkles className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{isEn ? "Classic Settings View" : "切换经典设置视图"}</span>
              </a>
            ) : (
              <a
                href={withModernQuery("/settings")}
                className="flex items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-[13px] text-ink no-underline transition-colors hover:bg-hover"
              >
                <Settings className="h-4 w-4 text-ink-muted" strokeWidth={1.65} aria-hidden="true" />
                <span>{isEn ? "Settings" : "设置"}</span>
              </a>
            )}
          </div>
        </aside>
      )}

      <div className="flex min-w-0 flex-1 flex-col bg-surface">
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line bg-surface px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              aria-label={isEn ? "Toggle navigation" : "切换导航"}
              aria-expanded={sidebarOpen}
              onClick={() => setSidebarOpen((open) => !open)}
            >
              <PanelLeft className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
            </Button>
            <div className="flex min-w-0 items-center gap-1.5 truncate text-[13px] text-ink-muted">
              <span className="truncate">{breadcrumbParent}</span>
              <span className="shrink-0">/</span>
              <strong className="truncate font-semibold text-ink-strong">{title}</strong>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            {topbarActions}
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0"
              onClick={() => setCmdkOpen(true)}
              aria-label={isEn ? "Command palette" : "命令面板"}
            >
              <Search className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <kbd className="rounded border border-line bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">
                ⌘K
              </kbd>
            </Button>
          </div>
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
      </div>

      <CommandPalette
        open={cmdkOpen}
        onOpenChange={setCmdkOpen}
        actions={commands}
        placeholder={isEn ? "Jump to a screen, project, or theme…" : "搜索页面、项目或切换纸感主题…"}
      />
    </div>
  );
}
