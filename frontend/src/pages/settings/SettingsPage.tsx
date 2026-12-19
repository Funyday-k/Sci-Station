import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight, CalendarDays, Cpu, FolderKanban, Info, Keyboard, Monitor, Moon, Palette, Puzzle, Settings, Sun, Terminal,
} from "lucide-react";
import { requestJSON } from "@/bridge/api-client";
import {
  COLOR_SUITES, interfaceSizes, presetContrast, runtimeMeta, type CustomPreset,
  useAppearance,
  useInterfaceLanguage,
  type ColorSuite,
  type LanguagePreference,
  type ReadingFont,
  type TextSize,
} from "@/bridge/appearance";
import {
  fetchProjects,
  fetchStudioSettings,
  fetchWorkspaceInfo,
  getCachedProjects,
  updateStudioSettings,
  type ResearchProject,
  type StudioSettings,
  type WorkspaceInfo,
  type WorkspaceModule,
} from "@/bridge/studio-api";
import { getCredentialSession } from "@/bridge/provider-api";
import { navigate, settingsReturnPath, useAppLocation, withModernQuery } from "@/bridge/router";
import { displayKey, readDisplay, type Display } from "@/components/research/libraryDisplay";
import { ShortcutsPanel } from "@/components/settings/ShortcutsPanel";
import { CitationKeySettings } from "@/components/settings/CitationKeySettings";
import { ProviderSettingsPanel } from "@/components/settings/ProviderSettingsPanel";
import { AppShell, type AppShellProps, type SidebarItem } from "@/components/layout/AppShell";
import { CliHealthPanel } from "@/components/settings/CliHealthPanel";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { DiscardChangesDialog, useUnsavedChanges } from "@/components/ui/unsaved-changes";
import { readRoundtablePreferences, saveRoundtablePreferences } from "@/bridge/roundtable-preferences";
import { Switch } from "@/components/ui/switch";
import { ExtensionsPanel } from "@/components/settings/ExtensionsPanel";
import { ThemeSuitePicker } from "@/components/ui/theme-suite-picker";
import { cn } from "@/lib/cn";

const sections = [
  ["general", "通用", "General", Settings, "语言 language 启动 startup sidebar"],
  ["appearance", "外观与主题", "Appearance & Themes", Palette, "显示 模式 对比度 自定义 预设 阅读 字体 字号 font size contrast dark color"],
  ["shortcuts", "快捷键", "Shortcuts", Keyboard, "键盘 keyboard commands"],
  ["models", "模型与服务商", "Models & Providers", Cpu, "provider magpie api"],
  ["cli", "AI、CLI 与提示词", "AI, CLI & Prompts", Terminal, "审批 运行 模板 圆桌 共享 范围 背景 approval execution templates roundtable sharing scope"],
  ["storage", "工作区与存储", "Workspace & Storage", FolderKanban, "目录 文件夹 文献库 引用 引用键 格式 行距 密度 项目 模块 转换 日历 提醒 Apple library citations citekey BibTeX RIS density row spacing projects modules mineru pdf calendar reminders"],
  ["extensions", "扩展与插件", "Extensions & Plugins", Puzzle, "连接器 MCP 扩展 插件 connectors plugins installed"],
  ["about", "关于", "About", Info, "api 文档 runtime"],
] as const;
export type SettingsSectionId = typeof sections[number][0];

function parseSectionParam(raw: string | null, hash: string): SettingsSectionId {
  if (raw === "projects" || raw === "library" || (!raw && ["#mineru", "#calendar"].includes(hash))) return "storage";
  if (raw === "ai") return "cli";
  if (raw === "plugins") return "extensions";
  if (raw === "calendar") return "storage";
  return sections.find(([id]) => id === raw)?.[0] ?? "general";
}

export function useSettingsSidebar(
  locale: AppShellProps["locale"],
  section: SettingsSectionId,
  onSelectSection?: (id: SettingsSectionId, href: string) => void
): Pick<AppShellProps, "mode" | "backHref" | "settingsNavItems" | "settingsSearch"> {
  const [filter, setFilter] = useState("");
  const { search } = useAppLocation();
  const projectQuery = settingsProjectQuery(search);
  const isEn = locale === "en";
  const query = filter.trim().toLowerCase();
  const items: SidebarItem[] = sections.filter(([id, zh, en, , keywords]) =>
    [id, zh, en, keywords].join(" ").toLowerCase().includes(query)
  ).map(([id, zh, en, Icon]) => ({
    id,
    label: isEn ? en : zh,
    active: section === id,
    onClick: () => {
      const href = `/settings?section=${id}${projectQuery ? `&${projectQuery}` : ""}`;
      if (onSelectSection) onSelectSection(id, href);
      else navigate(href);
    },
    icon: <Icon className="h-4 w-4" aria-hidden="true" />,
  }));

  return {
    mode: "settings",
    backHref: settingsReturnPath(projectQuery ? `/research?${projectQuery}` : "/research"),
    settingsNavItems: items,
    settingsSearch: <div className="mb-3">
      <input type="search" value={filter} onChange={event => setFilter(event.target.value)}
        className="settings-input w-full" aria-label={isEn ? "Search settings" : "搜索设置"}
        placeholder={isEn ? "Search settings…" : "搜索设置…"} />
      {!items.length && <p className="mt-2 text-xs text-ink-muted">{isEn ? "No matching settings" : "未找到匹配设置"}</p>}
    </div>,
  };
}

function settingsProjectQuery(search: string): string {
  const project = new URLSearchParams(search).get("project");
  return project ? new URLSearchParams({ project }).toString() : "";
}

export function SettingsPage() {
  const appearance = useAppearance({ loadsSettings: true });
  const { theme, colorTheme, readingFont, setTheme, setColorTheme, setReadingFont, setTextSize, restoreServerAppearance } = appearance;
  const { preference: languagePref, locale, setLanguagePreference } = useInterfaceLanguage();
  const { search, hash } = useAppLocation();
  const section = parseSectionParam(new URLSearchParams(search).get("section"), hash);
  const projectQuery = settingsProjectQuery(search);
  const promptsHref = projectQuery ? `/prompts?${projectQuery}` : "/prompts";
  const apiDocsHref = projectQuery ? `/api-docs?${projectQuery}` : "/api-docs";
  const [sharing, setSharing] = useState(readRoundtablePreferences);
  const [sharingDraft, setSharingDraft] = useState(sharing);
  const [sharingStatus, setSharingStatus] = useState("");
  const sharingDirty = sharingDraft.scope !== sharing.scope ||
    (sharingDraft.scope === "custom" && sharingDraft.background !== sharing.background);
  useEffect(() => {
    if (section === "storage" && (hash === "#calendar" || hash === "#mineru" || hash === "#library" || hash === "#citations")) {
      document.getElementById(hash.slice(1))?.scrollIntoView();
    }
  }, [hash, section]);
  const [appearanceStatus, setAppearanceStatus] = useState("");
  const [settings, setSettings] = useState<StudioSettings | null>(null);
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);

  const [workspace, setWorkspace] = useState<(WorkspaceInfo & { folder?: string; desktop?: boolean }) | null>(null);
  const [reminderSync, setReminderSync] = useState<{
    available?: boolean;
    syncNewAppleReminders?: boolean;
  } | null>(null);
  const [reminderStatus, setReminderStatus] = useState("");
  const [savingReminder, setSavingReminder] = useState(false);
  const [storageStatus, setStorageStatus] = useState("");

  // Explicit-save collaboration draft
  const [draftTimeout, setDraftTimeout] = useState("180");
  const [draftMaxSteps, setDraftMaxSteps] = useState("10");
  const [draftMaxChildren, setDraftMaxChildren] = useState("1");
  const [draftAutoRead, setDraftAutoRead] = useState(true);
  const [collabStatus, setCollabStatus] = useState("");
  const [savingCollab, setSavingCollab] = useState(false);

  const isEn = locale === "en";
  const runtime = runtimeMeta();
  const appleAvailable = runtime ? runtime.dataset.apple === "true" : workspace?.desktop === true;

  useEffect(() => {
    let active = true;
    void fetchStudioSettings()
      .then((data) => {
        if (!active) return;
        setSettings(data);
        restoreServerAppearance(data);
        setDraftTimeout(String(data.timeout));
        setDraftMaxSteps(String(data.max_steps));
        setDraftMaxChildren(String(data.max_children));
        setDraftAutoRead(data.tool_budget?.auto_read ?? true);
      })
      .catch(() => {
        if (active) setAppearanceStatus(isEn ? "Unable to load settings" : "无法读取设置");
      });

    void fetchProjects()
      .then((items) => {
        if (active) setProjects(items);
      })
      .catch(() => {});

    void fetchWorkspaceInfo()
      .then((info) => {
        if (active) setWorkspace(info);
      })
      .catch(() => {});

    void requestJSON<{ available?: boolean; syncNewAppleReminders?: boolean }>(
      "/api/research/tools/reminder-settings"
    )
      .then((data) => {
        if (active) setReminderSync(data);
      })
      .catch(error => { if (active) setReminderStatus(String(error)); });

    return () => {
      active = false;
    };
  }, [restoreServerAppearance]);

  const collabDirty = useMemo(() => {
    if (!settings) return false;
    return (
      Number(draftTimeout) !== settings.timeout ||
      Number(draftMaxSteps) !== settings.max_steps ||
      Number(draftMaxChildren) !== settings.max_children ||
      draftAutoRead !== (settings.tool_budget?.auto_read ?? true)
    );
  }, [draftAutoRead, draftMaxChildren, draftMaxSteps, draftTimeout, settings]);

  const { confirmLeave, cancelLeave } = useUnsavedChanges(collabDirty || sharingDirty, savingCollab);
  const settingsSidebar = useSettingsSidebar(locale, section, (id, href) => {
    if (id !== section) navigate(href);
  });

  function saveSharing() {
    try {
      const saved = saveRoundtablePreferences(sharingDraft);
      setSharing(saved);
      setSharingDraft(saved);
      setSharingStatus(isEn ? "Saved on this device." : "已保存到本机。");
    } catch {
      setSharingStatus(isEn ? "Unable to save on this device." : "无法保存到本机。");
    }
  }

  async function saveInstantAppearance(
    patch: Partial<Pick<StudioSettings, "appearance" | "color_theme" | "text_size" | "reading_font">>,
    savedMessage: string
  ) {
    setAppearanceStatus(isEn ? "Saving…" : "保存中…");
    try {
      const updated = await updateStudioSettings(patch);
      setSettings(updated);
      setAppearanceStatus(savedMessage);
    } catch (err) {
      const msg = err instanceof Error ? err.message : isEn ? "Save failed" : "保存失败";
      setAppearanceStatus(msg);
    }
  }

  async function handleLanguagePreference(next: LanguagePreference) {
    setAppearanceStatus(next === "en" ? "Saving language…" : "正在保存界面语言…");
    try {
      await setLanguagePreference(next);
      setAppearanceStatus(
        next === "en" ? "Interface language saved" : "界面语言已即时保存"
      );
    } catch (err) {
      setAppearanceStatus(
        err instanceof Error ? err.message : isEn ? "Save failed" : "保存失败"
      );
    }
  }

  function handleAppearanceMode(next: "system" | "light" | "dark") {
    setTheme(next);
    void saveInstantAppearance(
      { appearance: next },
      isEn ? "Theme mode saved" : "明暗主题已即时保存"
    );
  }

  function handleColorSuite(suite: ColorSuite) {
    setColorTheme(suite);
    const meta = COLOR_SUITES.find((item) => item.id === suite);
    if (suite === "codex-gray" || suite === "clean") {
      setAppearanceStatus(isEn ? "Color theme saved" : "主题已保存");
      return;
    }
    void saveInstantAppearance(
      { color_theme: suite },
      isEn
        ? `Color suite saved: ${meta?.enLabel ?? suite}`
        : `已即时切换并保存：${meta?.zhLabel ?? suite}`
    );
  }

  function handleReadingFont(next: ReadingFont) {
    setReadingFont(next);
    void saveInstantAppearance(
      { reading_font: next },
      isEn
        ? `Reading font saved: ${next}`
        : next === "serif"
          ? "已即时切换为衬线字体"
          : "已即时切换为无衬线字体"
    );
  }

  function handleTextSize(next: TextSize) {
    setTextSize(next);
    void saveInstantAppearance(
      { text_size: next },
      isEn ? "Interface size saved" : "界面字号已保存"
    );
  }

  async function handleSaveCollaboration(event: React.FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setSavingCollab(true);
    setCollabStatus(isEn ? "Saving…" : "正在保存…");
    try {
      const updated = await updateStudioSettings({
        timeout: Number(draftTimeout),
        max_steps: Number(draftMaxSteps),
        max_children: Number(draftMaxChildren),
        tool_budget: {
          ...(settings.tool_budget ?? {
            max_calls: 240,
            context_chars: 5_000_000,
            total_results: 5_000_000,
            per_result: 5_000_000,
            auto_read: true,
          }),
          auto_read: draftAutoRead,
        },
      });
      setSettings(updated);
      setCollabStatus(isEn ? "Execution settings saved" : "协作与执行参数已保存");
    } catch (err) {
      setCollabStatus(err instanceof Error ? err.message : isEn ? "Save failed" : "保存失败");
    } finally {
      setSavingCollab(false);
    }
  }

  function resetCollaborationDraft() {
    if (!settings) return;
    setDraftTimeout(String(settings.timeout));
    setDraftMaxSteps(String(settings.max_steps));
    setDraftMaxChildren(String(settings.max_children));
    setDraftAutoRead(settings.tool_budget?.auto_read ?? true);
    setCollabStatus(isEn ? "Changes discarded" : "已还原未保存修改");
  }

  async function handleWorkspaceStorageAction(
    endpoint: "/api/workspace/choose-storage" | "/api/workspace/default-storage" | "/api/workspace/reveal",
    doneMessage: string
  ) {
    setStorageStatus(isEn ? "Working…" : "处理中…");
    try {
      const result = await requestJSON<{ opened?: boolean }>(endpoint, { method: "POST", body: {} });
      setStorageStatus(result?.opened === false ? (isEn ? "Cancelled" : "已取消") : doneMessage);
      void fetchWorkspaceInfo().then(setWorkspace).catch(() => {});
      void fetchProjects().then(setProjects).catch(() => {});
    } catch (err) {
      setStorageStatus(
        err instanceof Error ? err.message : isEn ? "Action unavailable in browser preview." : "此操作请在桌面应用中使用。"
      );
    }
  }

  async function handleToggleReminderSync(enabled: boolean) {
    setSavingReminder(true);
    setReminderStatus(isEn ? "Saving…" : "正在保存…");
    try {
      const updated = await requestJSON<{ available?: boolean; syncNewAppleReminders?: boolean }>(
        "/api/research/tools/reminder-settings",
        {
          method: "PATCH",
          body: { syncNewAppleReminders: enabled },
        }
      );
      setReminderSync(updated);
      setReminderStatus(isEn ? "Reminder sync preference saved" : "提醒同步偏好已保存");
    } catch (err) {
      setReminderStatus(err instanceof Error ? err.message : isEn ? "Save failed" : "保存失败");
    } finally { setSavingReminder(false); }
  }

  const current = sections.find(([id]) => id === section)!;
  const activeCategoryTitle = isEn ? current[2] : current[1];

  return (
    <AppShell
      title={activeCategoryTitle}
      breadcrumbParent={isEn ? "Settings" : "设置"}
      locale={locale}
      {...settingsSidebar}
      projects={projects}
      theme={theme}
      readingFont={readingFont}
      onToggleTheme={() => handleAppearanceMode(theme === "dark" ? "light" : "dark")}
      onSelectColorSuite={handleColorSuite}
      onToggleReadingFont={() => handleReadingFont(readingFont === "serif" ? "sans" : "serif")}
    >
      <div className="mx-auto max-w-[760px] space-y-6 px-8 py-7">
        <div>
          <h1 className="m-0 font-reading text-[24px] font-semibold tracking-tight text-ink-strong">
            {activeCategoryTitle}
          </h1>
        </div>

        {section === "general" && (
          <Card>
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-[13.5px] font-medium text-ink-strong">
                    {isEn ? "Interface language" : "界面语言"}
                  </div>
                  <div className="text-[12px] text-ink-muted">
                    {isEn
                      ? "Switch workspace language immediately across all surfaces."
                      : "全站即时切换界面语言，并与工作区偏好保持同步。"}
                  </div>
                </div>
                <div className="inline-flex shrink-0 rounded-[8px] border border-line bg-subtle p-0.5 whitespace-nowrap">
                  {(
                    [
                      ["system", isEn ? "System" : "跟随系统"],
                      ["zh-Hans", "简体中文"],
                      ["en", "English"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={languagePref === val}
                      onClick={() => void handleLanguagePreference(val)}
                      className={cn(
                        "shrink-0 cursor-pointer rounded-[6px] px-2.5 py-1 text-[12px] font-medium whitespace-nowrap transition-colors",
                        languagePref === val
                          ? "bg-elevated text-ink-strong shadow-xs"
                          : "text-ink-muted hover:text-ink-strong"
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <StartupPreference isEn={isEn} />
              <p role="status" className="text-sm text-ink-muted">{appearanceStatus}</p>
            </div>
          </Card>
        )}

        {section === "appearance" && <div className="space-y-4">
          <Card className="space-y-3">
            <CardTitle>{isEn ? "Typography" : "字体与字号"}</CardTitle>
            <PreferenceSelect label={isEn ? "Interface font" : "界面字体"} value={appearance.uiFont}
              options={[["inter", "Inter"], ["system", isEn ? "System" : "系统字体"]]} onChange={appearance.setUiFont} />
            <PreferenceSelect label={isEn ? "Interface size" : "界面字号"} value={appearance.textSize}
              options={interfaceSizes} onChange={handleTextSize} />
            <PreferenceSelect label={isEn ? "Reading font" : "阅读字体"} value={readingFont}
              options={[["serif", isEn ? "Serif" : "衬线体"], ["sans", isEn ? "Sans serif" : "无衬线体"]]} onChange={handleReadingFont} />
            <PreferenceSelect label={isEn ? "Code font" : "代码字体"} value={appearance.codeFont}
              options={[["jetbrains", "JetBrains Mono"], ["system", isEn ? "System monospace" : "系统等宽字体"]]} onChange={appearance.setCodeFont} />
            <div className="overflow-hidden rounded-md border border-line bg-surface">
              <div className="settings-row bg-subtle px-3 py-1.5">
                <span>{isEn ? "Library preview" : "文献库预览"}</span>
                <Button size="sm" onClick={() => navigate(`/settings?section=storage${projectQuery ? "&" + projectQuery : ""}#library`)}>
                  {isEn ? "Row spacing" : "列表行距"} <ArrowRight size={14} aria-hidden="true" />
                </Button>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-y border-line px-3 py-2">
                <span className="truncate font-medium text-ink-strong">Solar capture beyond the isothermal limit</span>
                <span className="text-sm text-ink-muted">A. Chen, J. Lin · 2026</span>
              </div>
              <p className="editorial-prose px-3 py-2">
                {isEn ? "A good research note starts with a question." : "一篇研究笔记，始于一个值得追问的问题。"}
              </p>
            </div>
          </Card>
          <p role="status" className="text-sm text-ink-muted">{appearanceStatus}</p>
          <Card className="space-y-5">
            <div className="settings-row"><span>{isEn ? "Display mode" : "显示模式"}</span>
              <div className="settings-segments" role="group" aria-label={isEn ? "Display mode" : "显示模式"}>
                {([[ "system", Monitor, isEn ? "System" : "跟随系统"], ["light", Sun, isEn ? "Light" : "浅色"],
                  ["dark", Moon, isEn ? "Dark" : "深色"]] as const).map(([mode, Icon, label]) =>
                    <Button key={mode} size="icon" variant="ghost" aria-label={label} title={label}
                      aria-pressed={(appearance.activePreset?.polarity ?? appearance.displayMode) === mode}
                      onClick={() => handleAppearanceMode(mode)}><Icon size={16} /></Button>)}
              </div>
            </div>
            <div className="settings-row"><span>{isEn ? "Contrast" : "对比度"}</span>
              <div className="settings-segments" role="group" aria-label={isEn ? "Contrast" : "对比度"}>
                {(["default", "strong"] as const).map((value, index) =>
                  <Button key={value} size="sm" variant="ghost" aria-pressed={appearance.contrast === value}
                    onClick={() => appearance.setContrast(value)}>{(isEn ? ["Default", "Strong"] : ["默认", "增强"])[index]}</Button>)}
              </div>
            </div>
            <ThemeSuitePicker value={appearance.activePreset ? undefined : colorTheme} onChange={handleColorSuite} locale={locale} />
          </Card>
          <CustomThemes appearance={appearance} isEn={isEn} />
        </div>}

        {section === "shortcuts" && <ShortcutsPanel isEn={isEn} />}

        {section === "storage" && (
          <div className="space-y-5">
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle>{isEn ? "Workspace data folder" : "工作区数据文件夹"}</CardTitle>
                  <CardDescription>
                    {isEn
                      ? "The active data folder stores both your shared library and your projects."
                      : "当前数据文件夹同时存储公共文献库和各个项目。"}
                    {(workspace?.root || workspace?.folder) && (
                      <span className="mt-1 block break-all font-mono">{workspace.root || workspace.folder}</span>
                    )}
                  </CardDescription>
                </div>
                <a
                  href="/research?view=projects"
                  className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-button-line bg-elevated px-3 text-[12.5px] font-medium text-ink-strong no-underline hover:bg-subtle"
                >
                  <FolderKanban className="h-3.5 w-3.5 text-accent" strokeWidth={1.65} aria-hidden="true" />
                  <span>{isEn ? `Projects (${projects.length})` : `管理项目（${projects.length}）`}</span>
                </a>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!workspace?.desktop}
                  onClick={() =>
                    void handleWorkspaceStorageAction(
                      "/api/workspace/choose-storage",
                      isEn ? "Data folder updated." : "数据文件夹已更新。"
                    )
                  }
                >
                  {isEn ? "Choose data folder…" : "选择数据文件夹…"}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!workspace?.desktop}
                  onClick={() =>
                    void handleWorkspaceStorageAction(
                      "/api/workspace/default-storage",
                      isEn ? "Switched to default folder." : "已恢复默认数据位置。"
                    )
                  }
                >
                  {isEn ? "Use default location" : "使用默认位置"}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!workspace?.desktop}
                  onClick={() =>
                    void handleWorkspaceStorageAction(
                      "/api/workspace/reveal",
                      isEn ? "Revealed in file manager." : "已在文件管理器中显示。"
                    )
                  }
                >
                  {isEn ? "Show in file manager" : "在文件管理器中显示"}
                </Button>
              </div>
              {storageStatus && (
                <p className="mt-2 mb-0 text-[12px] text-ink-muted" role="status" aria-live="polite">
                  {storageStatus}
                </p>
              )}

              <a href="/api/research/papers/bibliography" download="library.bib" className="mt-3 inline-block text-accent">
                {isEn ? "Download workspace bibliography (library.bib)" : "下载工作区书目原文件（library.bib）"}
              </a>
            </Card>
            <LibraryDensity isEn={isEn} />
            <CitationKeySettings en={isEn} />
            <ModuleSettings projects={projects} isEn={isEn} />
            <MinerSettings isEn={isEn} />
            <Card id="calendar">
              <CardTitle>{isEn ? "System calendar & reminders" : "系统日历与提醒"}</CardTitle>
              <div className="mt-4 space-y-3">
                <div className="flex items-center justify-between gap-4 border-t border-line pt-3">
                  <div>
                    <div className="text-[13.5px] font-medium text-ink-strong">
                      {isEn ? "Sync new tasks to Apple Reminders" : "将新任务自动同步到 Apple 提醒事项"}
                    </div>
                    <div className="text-[12px] text-ink-muted">
                      {!appleAvailable || reminderSync?.available === false
                        ? isEn
                          ? "Apple Reminders integration requires macOS desktop permissions."
                          : "需要 macOS 桌面应用与系统提醒事项权限。"
                        : isEn
                          ? "Automatically mirrors newly created project tasks."
                          : "开启后，在项目中创建的新任务将同步至系统提醒事项。"}
                    </div>
                  </div>
                  <Switch
                    checked={Boolean(reminderSync?.syncNewAppleReminders)}
                    disabled={savingReminder || !appleAvailable || !reminderSync || reminderSync.available === false}
                    onCheckedChange={(checked) => void handleToggleReminderSync(checked)}
                    aria-label={isEn ? "Sync new tasks to Apple Reminders" : "将新任务自动同步到 Apple 提醒事项"}
                  />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[12px] text-success" role="status" aria-live="polite">
                    {reminderStatus || <span className="text-ink-muted">{isEn ? "Check calendar and reminder access" : "检查日历与提醒事项权限"}</span>}
                  </span>
                  <CalendarStatus isEn={isEn} desktop={appleAvailable} />
                </div>
              </div>
            </Card>
          </div>
        )}

        {section === "models" && <ProviderSettingsPanel locale={locale} />}

        {section === "cli" && (
          <div className="space-y-5">
            <CliHealthPanel isEn={isEn} />

            <Card>
              <CardTitle>{isEn ? "Roundtable · Sharing scope" : "圆桌 · 共享范围"}</CardTitle>
              <CardDescription>
                {isEn
                  ? "Choose the context for new roundtables. This preference stays on this device. Materials you add are included. Later private messages stay private."
                  : "仅对新圆桌生效，偏好保存在本机。你添加的讨论材料会随问题提供，后续私聊不会自动共享。"}
              </CardDescription>
              <fieldset className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-[13px] text-ink-strong">
                <legend className="sr-only">{isEn ? "Shared context" : "共享范围"}</legend>
                {([
                  ["question", "仅本次提问", "This question only"],
                  ["summary", "当前对话摘要", "Current conversation summary"],
                  ["custom", "自定义背景", "Custom background"],
                ] as const).map(([scope, zh, en]) => (
                  <label key={scope} className="flex cursor-pointer items-center gap-2">
                    <input type="radio" name="roundtable-sharing" value={scope} checked={sharingDraft.scope === scope}
                      onChange={() => {
                        setSharingDraft({ ...sharingDraft, scope });
                        setSharingStatus("");
                      }}
                    />
                    {isEn ? en : zh}
                  </label>
                ))}
              </fieldset>
              {sharingDraft.scope === "custom" && (
                <textarea
                  rows={3}
                  className="mt-3 w-full rounded-[6px] border border-control-line bg-surface px-3 py-2 text-[13px] text-ink-strong"
                  aria-label={isEn ? "Background to share" : "要共享的背景"}
                  placeholder={isEn ? "Enter only the context you want to share." : "仅填写希望共享给圆桌的背景信息。"}
                  value={sharingDraft.background}
                  onChange={(event) => {
                    setSharingDraft({ ...sharingDraft, background: event.target.value });
                    setSharingStatus("");
                  }}
                />
              )}
              <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
                {sharingStatus && <span className="text-xs text-ink-muted" role="status">{sharingStatus}</span>}
                <Button variant="secondary" size="sm" disabled={!sharingDirty ||
                  (sharingDraft.scope === "custom" && !sharingDraft.background.trim())} onClick={saveSharing}>
                  {isEn ? "Save sharing preference" : "保存共享偏好"}
                </Button>
              </div>
            </Card>

            <Card>
              <form onSubmit={handleSaveCollaboration}>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <CardTitle>{isEn ? "Execution & Approval Rules" : "协作与执行审批规则"}</CardTitle>
                  <CardDescription>
                    {isEn
                      ? "Changes here require explicit confirmation with Save."
                      : "此处涉及运行限额与读取审批策略，修改后需显式点击保存。"}
                  </CardDescription>
                </div>
                {collabDirty && (
                  <Badge variant="warning">{isEn ? "Unsaved changes" : "有未保存修改"}</Badge>
                )}
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-3">
                <label className="block space-y-1.5 text-[12.5px] font-medium text-ink-muted">
                  <span>{isEn ? "Turn timeout (s)" : "单次超时（秒）"}</span>
                  <input
                    type="number"
                    min={10}
                    max={1800}
                    disabled={!settings || savingCollab}
                    value={draftTimeout}
                    onChange={(e) => setDraftTimeout(e.target.value)}
                    className="h-9 w-full rounded-[6px] border border-control-line bg-surface px-2.5 text-[13.5px] text-ink-strong tabular-nums"
                  />
                </label>

                <label className="block space-y-1.5 text-[12.5px] font-medium text-ink-muted">
                  <span>{isEn ? "Max steps" : "最大步骤数"}</span>
                  <input
                    type="number"
                    min={2}
                    max={40}
                    disabled={!settings || savingCollab}
                    value={draftMaxSteps}
                    onChange={(e) => setDraftMaxSteps(e.target.value)}
                    className="h-9 w-full rounded-[6px] border border-control-line bg-surface px-2.5 text-[13.5px] text-ink-strong tabular-nums"
                  />
                </label>

                <label className="block space-y-1.5 text-[12.5px] font-medium text-ink-muted">
                  <span>{isEn ? "Subagents per seat" : "每席子代理数"}</span>
                  <input
                    type="number"
                    min={0}
                    max={5}
                    disabled={!settings || savingCollab}
                    value={draftMaxChildren}
                    onChange={(e) => setDraftMaxChildren(e.target.value)}
                    className="h-9 w-full rounded-[6px] border border-control-line bg-surface px-2.5 text-[13.5px] text-ink-strong tabular-nums"
                  />
                </label>
              </div>

              <div className="mt-4 flex items-center justify-between gap-4 border-t border-line pt-4">
                <div>
                  <div className="text-[13.5px] font-medium text-ink-strong">
                    {isEn ? "Automatically allow discussion reads" : "自动批准讨论中的读取"}
                  </div>
                  <div className="text-[12px] text-ink-muted">
                    {isEn
                      ? "When off, each requested file or statement read prompts for explicit approval."
                      : "关闭后，每次文件或发言读取申请均需人工逐项批准。"}
                  </div>
                </div>
                <Switch
                  disabled={!settings || savingCollab}
                  checked={draftAutoRead}
                  onCheckedChange={setDraftAutoRead}
                  aria-label={isEn ? "Automatically allow discussion reads" : "自动批准讨论中的读取"}
                />
              </div>

              <div className="mt-5 flex items-center justify-between gap-3 border-t border-line pt-4">
                <span className="text-[12px] text-ink-muted" role="status" aria-live="polite">
                  {collabStatus}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    disabled={!collabDirty || savingCollab}
                    onClick={resetCollaborationDraft}
                  >
                    {isEn ? "Discard" : "还原"}
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={!collabDirty || savingCollab}
                  >
                    {isEn ? "Save Changes" : "保存设置"}
                  </Button>
                </div>
                </div>
              </form>
            </Card>

            <Card>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <CardTitle>{isEn ? "Workspace Prompts" : "工作区提示词模板"}</CardTitle>
                  <CardDescription>
                    {isEn
                      ? "Manage default templates for agenda planning, roundtable discussion, and paper reading."
                      : "管理议程规划、讨论与论文精读的默认提示词模板。"}
                  </CardDescription>
                </div>
                <a
                  href={withModernQuery(promptsHref)}
                  className={cn(buttonVariants(), "no-underline")}
                >
                  {isEn ? "Open Prompt Management" : "打开提示词管理"}
                  <ArrowRight size={14} aria-hidden="true" />
                </a>
              </div>
            </Card>
          </div>
        )}

        {section === "extensions" && (
          <ExtensionsPanel isEn={isEn} projects={projects} projectId={new URLSearchParams(search).get("project")} />
        )}

        {section === "about" && (
          <Card>
            <CardTitle>Sci-Station</CardTitle>
            <CardDescription>
              {isEn
                ? "Organize papers, notes, and research projects in your local workspace."
                : "在本地工作区整理论文、笔记和研究项目。"}
            </CardDescription>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {runtime && <span className="w-full">{runtime.dataset.version} ({runtime.dataset.build}) · {runtime.content}</span>}
              {workspace?.name && (
                <span>{isEn ? "Workspace" : "当前工作区"} · {workspace.name}</span>
              )}
              {typeof workspace?.desktop === "boolean" && (
                <Badge variant="neutral">
                  {workspace.desktop
                    ? (isEn ? "Desktop app" : "桌面应用")
                    : (isEn ? "Local server" : "本地服务器")}
                </Badge>
              )}
              <a
                href={withModernQuery(apiDocsHref)}
                className="ml-auto text-[13px] font-medium text-accent no-underline hover:underline"
              >
                {isEn ? "Local API Guide →" : "本机 API 文档 →"}
              </a>
            </div>
          </Card>
        )}
      </div>
      <DiscardChangesDialog
        isEn={isEn}
        open={confirmLeave}
        saving={savingCollab}
        description={isEn ? "Leaving will discard your unsaved settings." : "离开将放弃本次尚未保存的设置。"}
        onCancel={cancelLeave}
        onDiscard={() => {
          if (collabDirty) resetCollaborationDraft();
          setSharingDraft(sharing);
          setSharingStatus("");
        }}
      />
    </AppShell>
  );
}

function PreferenceSelect<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void;
}) {
  return <label className="settings-row">
    <span>{label}</span>
    <select className="settings-input max-w-full pr-8" value={value} onChange={event => onChange(event.target.value as T)}>
      {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </label>;
}

function LibraryDensity({ isEn }: { isEn: boolean }) {
  const [density, setDensity] = useState(() => readDisplay().density);
  const [status, setStatus] = useState("");
  function update(next: Display["density"]) {
    try {
      // Read the latest column order, labels and widths before changing only
      // density. Keep fields introduced by newer clients intact.
      const existing = localStorage.getItem(displayKey);
      let current = readDisplay();
      if (existing) {
        try {
          const stored = JSON.parse(existing);
          if (Array.isArray(stored?.columns)) current = stored;
        } catch { /* The display reader already supplied safe defaults. */ }
      }
      localStorage.setItem(displayKey, JSON.stringify({ ...current, density: next }));
      setDensity(next);
      setStatus(isEn ? "Library row spacing saved" : "文献库行距已保存");
    } catch {
      setStatus(isEn ? "Cannot save row spacing on this device." : "无法在此设备上保存行距。");
    }
  }
  return <Card id="library" className="space-y-3">
    <CardTitle>{isEn ? "Library" : "文献库"}</CardTitle>
    <PreferenceSelect label={isEn ? "Row spacing" : "列表行距"} value={density} onChange={update}
      options={[["compact", isEn ? "Compact" : "紧凑"], ["standard", isEn ? "Standard" : "标准"],
        ["relaxed", isEn ? "Relaxed" : "宽松"]]} />
    {status && <p role="status" className="text-sm text-ink-muted">{status}</p>}
  </Card>;
}

function StartupPreference({ isEn }: { isEn: boolean }) {
  const [value, setValue] = useState(() => {
    try { return localStorage.getItem("studio.sidebar-on-start") || "expanded"; }
    catch { return "expanded"; }
  });
  return <PreferenceSelect label={isEn ? "Sidebar on startup" : "启动时的侧栏"} value={value}
    options={[["expanded", isEn ? "Expanded" : "展开"], ["collapsed", isEn ? "Collapsed" : "收起"]]}
    onChange={next => {
      setValue(next);
      try { localStorage.setItem("studio.sidebar-on-start", next); } catch { /* Storage unavailable. */ }
    }} />;
}

const initialPreset: CustomPreset = {
  name: "", polarity: "light", canvas: "#f4f4f5", surface: "#ffffff", ink: "#18181b", accent: "#2563eb",
};

function CustomThemes({ appearance, isEn }: { appearance: ReturnType<typeof useAppearance>; isEn: boolean }) {
  const [draft, setDraft] = useState<CustomPreset | null>(null);
  const [original, setOriginal] = useState<CustomPreset | null>(null);
  const ratio = draft ? presetContrast(draft) : 0;
  const name = draft?.name.trim() || "";
  const duplicate = original?.name !== name && appearance.customPresets.some(preset => preset.name === name);
  return <Card className="space-y-3">
    <div className="settings-row">
      <CardTitle>{isEn ? "Custom presets" : "自定义预设"}</CardTitle>
      {!draft && <Button size="sm" onClick={() => { setOriginal(null); setDraft(initialPreset); }}>{isEn ? "+ New custom theme" : "+ 新建自定义主题"}</Button>}
    </div>
    {appearance.customPresets.map(preset => <div key={preset.name} className="settings-row">
      <Button className="max-w-full" aria-pressed={appearance.activePreset?.name === preset.name}
        onClick={() => appearance.selectPreset(preset.name)}>
        <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: preset.accent }} />
        <span className="truncate">{preset.name}</span>
      </Button>
      <span className="flex gap-1">
      <Button size="sm" variant="ghost" aria-label={(isEn ? "Edit " : "编辑 ") + preset.name}
        onClick={() => { setOriginal(preset); setDraft(preset); }}>{isEn ? "Edit" : "编辑"}</Button>
      <Button size="sm" variant="ghost" aria-label={(isEn ? "Delete " : "删除 ") + preset.name}
        onClick={() => {
          appearance.deletePreset(preset.name);
          if (original?.name === preset.name) setDraft(null);
        }}>{isEn ? "Delete" : "删除"}</Button>
      </span>
    </div>)}
    {appearance.activePreset && <Button size="sm" variant="ghost" onClick={() => appearance.selectPreset("")}>
      {isEn ? "Restore built-in theme" : "恢复内置主题"}
    </Button>}
    {draft && <form className="space-y-3 border-t border-line pt-3" onSubmit={event => {
      event.preventDefault();
      if (name && !duplicate && ratio >= 4.5) {
        appearance.savePreset({ ...draft, name }, original?.name);
        setDraft(null);
      }
    }}>
      <label className="settings-row">{isEn ? "Preset name" : "预设名称"}
        <input required autoFocus maxLength={60} className="settings-input" value={draft.name}
          onChange={event => setDraft({ ...draft, name: event.target.value })} />
      </label>
      {duplicate && <p role="alert">{isEn ? "Choose a different name." : "此名称已被使用。"}</p>}
      <PreferenceSelect label={isEn ? "Theme polarity" : "主题明暗"} value={draft.polarity}
        options={[["light", isEn ? "Light" : "浅色"], ["dark", isEn ? "Dark" : "深色"]]}
        onChange={polarity => setDraft({ ...draft, polarity })} />
      <div className="grid grid-cols-2 gap-3">
        {([["canvas", "背景", "Background"], ["surface", "表面", "Surface"], ["ink", "文字", "Ink"],
          ["accent", "强调色", "Accent"]] as const).map(([key, zh, en]) =>
          <label key={key} className="settings-row">{isEn ? en : zh}
            <input type="color" value={draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
          </label>)}
      </div>
      <div className="rounded-md p-3" style={{ backgroundColor: draft.canvas, color: draft.ink }}>
        <span className="block rounded px-2 py-1" style={{ backgroundColor: draft.surface }}>
          {isEn ? "Preview" : "预览"} · <span style={{ color: draft.accent }}>{name || (isEn ? "Accent" : "强调色")}</span>
        </span>
      </div>
      <div aria-live="polite"><Badge variant={ratio >= 4.5 ? "success" : "warning"}>
        WCAG AA · {ratio.toFixed(2)}:1 · {ratio >= 4.5 ? (isEn ? "Pass" : "通过") : (isEn ? "Requires 4.5:1" : "需达到 4.5:1")}
      </Badge></div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={!name || duplicate || ratio < 4.5}>{isEn ? "Save preset" : "保存预设"}</Button>
        <Button onClick={() => setDraft(original ?? initialPreset)}>{isEn ? "Reset" : "重置"}</Button>
        <Button variant="ghost" onClick={() => setDraft(null)}>{isEn ? "Cancel" : "取消"}</Button>
      </div>
    </form>}
  </Card>;
}

type ModuleSnapshot = { revision: string; modules: (WorkspaceModule & { enabled: boolean; missing?: string[] })[] };

function ModuleSettings({ projects, isEn }: { projects: ResearchProject[]; isEn: boolean }) {
  const [project, setProject] = useState("");
  const [snapshot, setSnapshot] = useState<ModuleSnapshot | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const url = "/api/research/modules" + (project ? "?project=" + encodeURIComponent(project) : "");
  useEffect(() => {
    let active = true;
    setSnapshot(null);
    setStatus("");
    void requestJSON<ModuleSnapshot>(url)
      .then(data => { if (active) setSnapshot(data); })
      .catch(error => { if (active) setStatus(error.message); });
    return () => { active = false; };
  }, [url]);
  async function toggle(id: string, enabled: boolean) {
    if (!snapshot || busy) return;
    setBusy(true);
    setStatus("");
    try {
      setSnapshot(await requestJSON<ModuleSnapshot>(url, {
        method: "PATCH", body: { revision: snapshot.revision, action: "set", id, enabled },
      }));
    } catch (error) {
      setStatus(String(error));
      setSnapshot(await requestJSON<ModuleSnapshot>(url).catch(() => null));
    } finally { setBusy(false); }
  }
  return <Card className="space-y-3">
    <CardTitle>{isEn ? "Workspace & project modules" : "工作区与项目模块"}</CardTitle>
    <label className="settings-row">{isEn ? "Scope" : "作用范围"}
      <select className="settings-input max-w-full pr-8" value={project} disabled={busy}
        onChange={event => { setSnapshot(null); setProject(event.target.value); }}>
        <option value="">{isEn ? "Workspace" : "工作区"}</option>
        {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
    {snapshot?.modules?.map(mod => <div key={mod.id} className="settings-row border-t border-line pt-2">
      <span>{isEn ? mod.title : mod.chineseTitle}{!!mod.missing?.length && <small className="block text-ink-muted">
        {isEn ? "Requires" : "依赖"} · {mod.missing.join(", ")}
      </small>}</span>
      <Switch checked={mod.enabled ?? mod.effective} disabled={busy || mod.configurable === false}
        aria-label={isEn ? mod.title : mod.chineseTitle} onCheckedChange={checked => void toggle(mod.id, checked)} />
    </div>)}
    {status && <p role="alert">{status}</p>}
  </Card>;
}

function MinerSettings({ isEn }: { isEn: boolean }) {
  const [session, setSession] = useState(getCredentialSession);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const url = "/api/research/tools/mineru/credential";
  useEffect(() => {
    const sync = () => setSession(getCredentialSession());
    window.addEventListener("scistation:credential-session", sync);
    sync();
    return () => window.removeEventListener("scistation:credential-session", sync);
  }, []);
  useEffect(() => {
    if (!session) return;
    let active = true;
    setConfigured(null);
    setError("");
    void requestJSON<{ configured: boolean }>(url, {
      trusted: true, headers: { "X-Sci-Station-Credential-Session": session },
    }).then(result => { if (active) setConfigured(result.configured); })
      .catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [session]);
  async function write(action: "save" | "clear") {
    if (busy || !session) return;
    if (action === "clear" && !window.confirm(isEn ? "Clear the stored MinerU token?" : "清除已保存的 MinerU 令牌？")) return;
    setBusy(true);
    setError("");
    try {
      const result = await requestJSON<{ configured: boolean }>(url, {
        headers: { "X-Sci-Station-Credential-Session": session },
        body: action === "save" ? { action, token: token.trim() } : { action },
      });
      setToken("");
      setConfigured(result.configured);
    } catch (err) { setError(String(err)); }
    finally { setBusy(false); }
  }
  return <Card id="mineru" className="space-y-3">
    <CardTitle>{isEn ? "PDF conversion (MinerU)" : "PDF 转换（MinerU）"}</CardTitle>
    <p role="status">{!session ? (isEn ? "Open Settings in the desktop app to manage your token." : "请在桌面应用设置中管理令牌。")
      : configured === null ? (error ? (isEn ? "Status unavailable" : "状态不可用") : (isEn ? "Loading…" : "读取中…"))
      : configured ? (isEn ? "Token configured" : "已配置令牌") : (isEn ? "No token configured" : "尚未配置令牌")}</p>
    <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void write("save"); }}>
      <input type="password" autoComplete="off" spellCheck={false} aria-label="MinerU Token" placeholder="MinerU Token"
        disabled={!session || busy} className="settings-input flex-1" value={token} onChange={event => setToken(event.target.value)} />
      <Button type="submit" disabled={!session || !token.trim() || busy}>{isEn ? "Save token" : "保存令牌"}</Button>
      <Button variant="ghost" disabled={!session || !configured || busy} onClick={() => void write("clear")}>{isEn ? "Clear token" : "清除令牌"}</Button>
    </form>
    {error && <p role="alert">{error}</p>}
  </Card>;
}

function CalendarStatus({ isEn, desktop }: { isEn: boolean; desktop: boolean }) {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  async function check() {
    setBusy(true);
    const now = new Date();
    const reference = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
    try {
      const result = await requestJSON<{ eventsError?: string; remindersError?: string }>("/api/research/tools/schedule", {
        body: { reference, prompt: true },
      });
      const available = isEn ? "Available" : "可用";
      setStatus([(isEn ? "Calendar" : "日历") + " · " + (result.eventsError || available),
        (isEn ? "Reminders" : "提醒事项") + " · " + (result.remindersError || available)].join(" / "));
    } catch (err) { setStatus(String(err)); }
    finally { setBusy(false); }
  }
  return <div className="space-y-2">
    <Button size="sm" disabled={!desktop || busy} onClick={() => void check()}><CalendarDays size={14} aria-hidden="true" />{isEn ? "Connect Apple Calendar" : "连接 Apple 日历"}</Button>
    <p role="status">{desktop ? status : (isEn ? "Requires the macOS desktop app" : "需要 macOS 桌面应用")}</p>
  </div>;
}
