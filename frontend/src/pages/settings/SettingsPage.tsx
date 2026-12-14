import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Calendar,
  Cpu,
  Download,
  FileSpreadsheet,
  FolderKanban,
  Info,
  Palette,
  Puzzle,
  Terminal,
  Users,
} from "lucide-react";
import { requestJSON } from "@/bridge/api-client";
import {
  COLOR_SUITES,
  useAppearance,
  useInterfaceLanguage,
  type ColorSuite,
  type LanguagePreference,
  type ReadingFont,
  type TextSize,
} from "@/bridge/appearance";
import {
  fetchModelCatalog,
  fetchProjects,
  fetchStudioSettings,
  fetchWorkspaceInfo,
  fetchWorkspaceModules,
  getCachedProjects,
  updateStudioSettings,
  updateWorkspaceModule,
  type ModelCatalogResponse,
  type ResearchProject,
  type StudioSettings,
  type WorkspaceInfo,
  type WorkspaceModulesResponse,
} from "@/bridge/studio-api";
import { navigate, useAppLocation } from "@/bridge/router";
import { ProviderSettingsPanel } from "@/components/settings/ProviderSettingsPanel";
import { AppShell, type SidebarItem } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { ThemeSuitePicker } from "@/components/ui/theme-suite-picker";
import { cn } from "@/lib/cn";

type SectionId = "general" | "library" | "projects" | "models" | "cli" | "extensions" | "about";

const SECTION_IDS: readonly SectionId[] = [
  "general",
  "library",
  "projects",
  "models",
  "cli",
  "extensions",
  "about",
];

const LIBRARY_MODULE_IDS = new Set(["paper-library", "recommendation"]);

function parseSectionParam(raw: string | null): SectionId | null {
  if (!raw) return null;
  if (raw === "storage") return "projects";
  if ((SECTION_IDS as readonly string[]).includes(raw)) {
    return raw as SectionId;
  }
  return null;
}

export function SettingsPage() {
  const {
    theme,
    colorTheme,
    readingFont,
    textSize,
    setTheme,
    setColorTheme,
    setReadingFont,
    setTextSize,
  } = useAppearance({ persist: true });

  const { preference: languagePref, locale, setLanguagePreference } = useInterfaceLanguage();
  const { search } = useAppLocation();
  const section = parseSectionParam(new URLSearchParams(search).get("section")) ?? "general";
  const [pendingSection, setPendingSection] = useState<SectionId | null>(null);
  const [appearanceMode, setAppearanceMode] = useState<"system" | "light" | "dark">("system");
  const [appearanceStatus, setAppearanceStatus] = useState("");
  const [settings, setSettings] = useState<StudioSettings | null>(null);
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);

  const [workspace, setWorkspace] = useState<(WorkspaceInfo & { folder?: string; desktop?: boolean }) | null>(null);
  const [modulesState, setModulesState] = useState<WorkspaceModulesResponse | null>(null);
  const [moduleStatus, setModuleStatus] = useState("");
  const [catalog, setCatalog] = useState<ModelCatalogResponse | null>(null);
  const [reminderSync, setReminderSync] = useState<{
    available?: boolean;
    syncNewAppleReminders?: boolean;
  } | null>(null);
  const [reminderStatus, setReminderStatus] = useState("");
  const [storageStatus, setStorageStatus] = useState("");

  // Explicit-save collaboration draft
  const [draftTimeout, setDraftTimeout] = useState("180");
  const [draftMaxSteps, setDraftMaxSteps] = useState("10");
  const [draftMaxChildren, setDraftMaxChildren] = useState("1");
  const [draftAutoRead, setDraftAutoRead] = useState(true);
  const [collabStatus, setCollabStatus] = useState("");
  const [savingCollab, setSavingCollab] = useState(false);

  const isEn = locale === "en";

  useEffect(() => {
    let active = true;
    void fetchStudioSettings()
      .then((data) => {
        if (!active) return;
        setSettings(data);
        setAppearanceMode(data.appearance);
        if (data.appearance === "light" || data.appearance === "dark") {
          setTheme(data.appearance);
        }
        setColorTheme(data.color_theme);
        setTextSize(data.text_size);
        setReadingFont(data.reading_font ?? "serif");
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

    void fetchWorkspaceModules()
      .then((data) => {
        if (active) setModulesState(data);
      })
      .catch(() => {});

    void fetchModelCatalog()
      .then((data) => {
        if (active) setCatalog(data);
      })
      .catch(() => {});

    void requestJSON<{ available?: boolean; syncNewAppleReminders?: boolean }>(
      "/api/research/tools/reminder-settings"
    )
      .then((data) => {
        if (active) setReminderSync(data);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [isEn, setColorTheme, setReadingFont, setTextSize, setTheme]);

  const collabDirty = useMemo(() => {
    if (!settings) return false;
    return (
      Number(draftTimeout) !== settings.timeout ||
      Number(draftMaxSteps) !== settings.max_steps ||
      Number(draftMaxChildren) !== settings.max_children ||
      draftAutoRead !== (settings.tool_budget?.auto_read ?? true)
    );
  }, [draftAutoRead, draftMaxChildren, draftMaxSteps, draftTimeout, settings]);

  useEffect(() => {
    if (!collabDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [collabDirty]);

  function selectSection(id: SectionId) {
    if (id === section) return;
    if (collabDirty && section === "cli") {
      setPendingSection(id);
      return;
    }
    navigate(`/settings?section=${id}`);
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
    setAppearanceMode(next);
    if (next === "light" || next === "dark") {
      setTheme(next);
    } else {
      const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      setTheme(prefersDark ? "dark" : "light");
    }
    void saveInstantAppearance(
      { appearance: next },
      isEn ? "Theme mode saved" : "明暗主题已即时保存"
    );
  }

  function handleColorSuite(suite: ColorSuite) {
    setColorTheme(suite);
    const meta = COLOR_SUITES.find((item) => item.id === suite);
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
      isEn ? "Reading text size saved" : "阅读字号已即时保存"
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

  async function handleToggleModule(moduleId: string, enabled: boolean) {
    if (!modulesState) return;
    setModuleStatus(isEn ? "Updating module…" : "正在更新模块状态…");
    try {
      const updated = await updateWorkspaceModule(modulesState.revision, moduleId, enabled);
      setModulesState(updated);
      setModuleStatus(isEn ? "Workspace module updated" : "工作区模块已更新");
    } catch (err) {
      setModuleStatus(err instanceof Error ? err.message : isEn ? "Update failed" : "更新失败");
    }
  }

  async function handleWorkspaceStorageAction(
    endpoint: "/api/workspace/choose-storage" | "/api/workspace/default-storage" | "/api/workspace/reveal",
    doneMessage: string
  ) {
    setStorageStatus(isEn ? "Working…" : "处理中…");
    try {
      await requestJSON(endpoint, { method: "POST", body: {} });
      setStorageStatus(doneMessage);
      void fetchWorkspaceInfo().then(setWorkspace).catch(() => {});
      void fetchProjects().then(setProjects).catch(() => {});
    } catch (err) {
      setStorageStatus(
        err instanceof Error ? err.message : isEn ? "Action unavailable in browser preview." : "此操作请在桌面应用中使用。"
      );
    }
  }

  async function handleToggleReminderSync(enabled: boolean) {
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
    }
  }

  const libraryModules = useMemo(
    () => (modulesState?.modules ?? []).filter((mod) => LIBRARY_MODULE_IDS.has(mod.id)),
    [modulesState]
  );

  const projectModules = useMemo(
    () => (modulesState?.modules ?? []).filter((mod) => !LIBRARY_MODULE_IDS.has(mod.id)),
    [modulesState]
  );

  const navItems: SidebarItem[] = [
    {
      id: "general",
      label: isEn ? "General & Appearance" : "通用与外观",
      active: section === "general",
      onClick: () => selectSection("general"),
      icon: <Palette className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />,
    },
    {
      id: "library",
      label: isEn ? "Library Settings" : "文献库设置",
      active: section === "library",
      onClick: () => selectSection("library"),
      icon: <BookOpen className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />,
    },
    {
      id: "projects",
      label: isEn ? "Project Settings" : "项目管理设置",
      active: section === "projects",
      onClick: () => selectSection("projects"),
      icon: <FolderKanban className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />,
    },
    {
      id: "models",
      label: isEn ? "Models & Providers" : "模型与服务商",
      active: section === "models",
      onClick: () => selectSection("models"),
      icon: <Cpu className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />,
    },
    {
      id: "cli",
      label: isEn ? "AI, CLI & Prompts" : "AI、CLI 与提示词",
      active: section === "cli",
      onClick: () => selectSection("cli"),
      icon: <Terminal className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />,
    },
    {
      id: "extensions",
      label: isEn ? "Extensions & Plugins" : "扩展与插件",
      active: section === "extensions",
      onClick: () => selectSection("extensions"),
      icon: <Puzzle className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />,
    },
    {
      id: "about",
      label: isEn ? "About" : "关于",
      active: section === "about",
      onClick: () => selectSection("about"),
      icon: <Info className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />,
    },
  ];

  const activeCategoryTitle =
    navItems.find((item) => item.id === section)?.label ??
    (isEn ? "Settings" : "设置");

  return (
    <AppShell
      title={activeCategoryTitle}
      breadcrumbParent={isEn ? "Settings" : "设置"}
      locale={locale}
      mode="settings"
      settingsNavItems={navItems}
      projects={projects}
      theme={theme}
      readingFont={readingFont}
      onToggleTheme={() => handleAppearanceMode(theme === "dark" ? "light" : "dark")}
      onSelectColorSuite={handleColorSuite}
      onToggleReadingFont={() => handleReadingFont(readingFont === "serif" ? "sans" : "serif")}
    >
      <div className="mx-auto max-w-[760px] space-y-6 px-8 py-7">
        <header>
          <h1 className="m-0 font-reading text-[24px] font-semibold tracking-tight text-ink-strong">
            {activeCategoryTitle}
          </h1>
        </header>

        {section === "general" && (
          <Card>
            <CardTitle>{isEn ? "Appearance & Typography" : "外观与排版"}</CardTitle>
            <CardDescription>
              {isEn
                ? "Preferences below apply and persist immediately without a separate Save button."
                : "以下视觉与语言偏好即时生效并自动持久化，无需额外点击保存。"}
            </CardDescription>

            <div className="mt-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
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

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                <div>
                  <div className="text-[13.5px] font-medium text-ink-strong">
                    {isEn ? "Theme mode" : "明暗模式"}
                  </div>
                  <div className="text-[12px] text-ink-muted">
                    {isEn
                      ? "Choose light paper, soft dark charcoal, or follow OS appearance."
                      : "选择浅色纸感、柔和暗色，或跟随系统明暗自动切换。"}
                  </div>
                </div>
                <div className="inline-flex shrink-0 rounded-[8px] border border-line bg-subtle p-0.5 whitespace-nowrap">
                  {(
                    [
                      ["system", isEn ? "System" : "跟随系统"],
                      ["light", isEn ? "Light" : "浅色纸感"],
                      ["dark", isEn ? "Dark" : "柔和暗色"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={appearanceMode === val}
                      onClick={() => handleAppearanceMode(val)}
                      className={cn(
                        "shrink-0 cursor-pointer rounded-[6px] px-2.5 py-1 text-[12px] font-medium whitespace-nowrap transition-colors",
                        appearanceMode === val
                          ? "bg-elevated text-ink-strong shadow-xs"
                          : "text-ink-muted hover:text-ink-strong"
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-line pt-4">
                <div className="mb-3">
                  <div className="text-[13.5px] font-medium text-ink-strong">
                    {isEn ? "Harmonized Paper Color Suites" : "全套纸感色彩主题"}
                  </div>
                  <div className="text-[12px] text-ink-muted">
                    {isEn
                      ? "Each suite coordinates canvas, reading surface, ink, hairline borders, and accent."
                      : "每套主题整套联动底布、阅读面、墨色、分割线与强调色。"}
                  </div>
                </div>
                <ThemeSuitePicker
                  value={colorTheme}
                  onChange={handleColorSuite}
                  locale={locale}
                />
              </div>

              <div className="flex items-center justify-between gap-4 border-t border-line pt-4">
                <div>
                  <div className="text-[13.5px] font-medium text-ink-strong">
                    {isEn ? "Serif font for AI responses & paper notes" : "AI 回复与论文笔记使用衬线字体"}
                  </div>
                  <div className="text-[12px] text-ink-muted">
                    {isEn
                      ? "Keep UI controls sans-serif while rendering long-form reading and notes in serif."
                      : "界面控件保持无衬线字体，正文与科研笔记默认采用衬线排版。"}
                  </div>
                </div>
                <Switch
                  checked={readingFont === "serif"}
                  onCheckedChange={(checked) => handleReadingFont(checked ? "serif" : "sans")}
                  aria-label={isEn ? "Enable serif reading font" : "启用衬线阅读字体"}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                <div>
                  <div className="text-[13.5px] font-medium text-ink-strong">
                    {isEn ? "Reading text size" : "阅读字号"}
                  </div>
                  <p className="mt-1 mb-0 font-reading text-[14px] text-ink-muted">
                    {isEn
                      ? "Live preview: Straight-line probability paths reduce discretization drift."
                      : "排版预览：最优传输条件向量场使低步数 ODE 采样更稳定、更具可复现性。"}
                  </p>
                </div>
                <div className="inline-flex shrink-0 rounded-[8px] border border-line bg-subtle p-0.5 whitespace-nowrap">
                  {(
                    [
                      ["standard", isEn ? "Standard" : "标准"],
                      ["large", isEn ? "Large" : "大"],
                      ["extra-large", isEn ? "Extra large" : "特大"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={textSize === val}
                      onClick={() => handleTextSize(val)}
                      className={cn(
                        "shrink-0 cursor-pointer rounded-[6px] px-2.5 py-1 text-[12px] font-medium whitespace-nowrap transition-colors",
                        textSize === val
                          ? "bg-elevated text-ink-strong shadow-xs"
                          : "text-ink-muted hover:text-ink-strong"
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <p
                className="m-0 min-h-[18px] text-[12px] text-success"
                role="status"
                aria-live="polite"
              >
                {appearanceStatus}
              </p>
            </div>
          </Card>
        )}

        {section === "library" && (
          <div className="space-y-5">
            <Card>
              <CardTitle>{isEn ? "Library Storage & Conversion" : "文献库存储与解析"}</CardTitle>
              <CardDescription>
                {isEn
                  ? "Your shared library and projects use the same workspace data folder."
                  : "公共文献库和项目共用同一个工作区数据文件夹。"}
              </CardDescription>
              <Button variant="ghost" size="sm" onClick={() => selectSection("projects")}>
                {isEn ? "Change workspace data folder →" : "更改工作区数据文件夹 →"}
              </Button>

              <div className="mt-4 divide-y divide-line">
                <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <div className="text-[13.5px] font-medium text-ink-strong">
                      {isEn ? "PDF to Markdown Conversion (MinerU)" : "PDF 结构化转换（MinerU）"}
                    </div>
                    <div className="text-[12px] text-ink-muted">
                      {isEn
                        ? "Configure MinerU conversion token and inspect PDF Markdown conversion status."
                        : "管理 MinerU 转换令牌并查看本地 PDF 的 Markdown 解析状态。"}
                    </div>
                  </div>
                  <a
                    href="/tools?tab=convert"
                    className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-button-line bg-elevated px-3 text-[12.5px] font-medium text-ink-strong no-underline hover:bg-subtle"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5 text-accent" strokeWidth={1.65} aria-hidden="true" />
                    <span>{isEn ? "Open Converter" : "管理转换设置"}</span>
                  </a>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <div className="text-[13.5px] font-medium text-ink-strong">
                      {isEn ? "Literature Discovery & Import" : "文献发现与导入"}
                    </div>
                    <div className="text-[12px] text-ink-muted">
                      {isEn
                        ? "Search arXiv categories and import papers directly into the shared library."
                        : "检索 arXiv 分类与新文献，一键收录至当前公共文献库。"}
                    </div>
                  </div>
                  <a
                    href="/tools?tab=discover"
                    className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-button-line bg-elevated px-3 text-[12.5px] font-medium text-ink-strong no-underline hover:bg-subtle"
                  >
                    <BookOpen className="h-3.5 w-3.5 text-accent" strokeWidth={1.65} aria-hidden="true" />
                    <span>{isEn ? "Open Discovery" : "打开文献发现"}</span>
                  </a>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <div className="text-[13.5px] font-medium text-ink-strong">
                      {isEn ? "Bibliography Export (BibTeX)" : "引文导出（BibTeX）"}
                    </div>
                    <div className="text-[12px] text-ink-muted">
                      {isEn
                        ? "Download the complete bibliography file for all papers in the workspace."
                        : "导出当前文献库全部论文的标准 BibTeX 引文文件。"}
                    </div>
                  </div>
                  <a
                    href="/api/research/papers/bibliography"
                    download="library.bib"
                    className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-button-line bg-elevated px-3 text-[12.5px] font-medium text-ink-strong no-underline hover:bg-subtle"
                  >
                    <Download className="h-3.5 w-3.5 text-accent" strokeWidth={1.65} aria-hidden="true" />
                    <span>{isEn ? "Export library.bib" : "导出 library.bib"}</span>
                  </a>
                </div>
              </div>
            </Card>

            {libraryModules.length > 0 && (
              <Card>
                <CardTitle>{isEn ? "Library Modules" : "文献库功能模块"}</CardTitle>
                <CardDescription>
                  {isEn
                    ? "Enable or disable workspace-level library and recommendation modules."
                    : "控制当前工作区中文献库与文献推荐模块的启用状态。"}
                </CardDescription>
                <div className="mt-4 divide-y divide-line">
                  {libraryModules.map((mod) => (
                    <div key={mod.id} className="flex items-center justify-between gap-4 py-3">
                      <div>
                        <div className="text-[13.5px] font-medium text-ink-strong">
                          {isEn ? mod.title : mod.chineseTitle}
                        </div>
                        {(mod.chineseDescription || mod.description) && (
                          <div className="text-[12px] text-ink-muted">
                            {isEn ? mod.description : mod.chineseDescription}
                          </div>
                        )}
                      </div>
                      <Switch
                        checked={mod.effective}
                        disabled={mod.configurable === false}
                        onCheckedChange={(checked) => void handleToggleModule(mod.id, checked)}
                        aria-label={isEn ? mod.title : mod.chineseTitle}
                      />
                    </div>
                  ))}
                </div>
                <p className="mt-2 mb-0 min-h-[18px] text-[12px] text-success" role="status" aria-live="polite">
                  {moduleStatus}
                </p>
              </Card>
            )}
          </div>
        )}

        {section === "projects" && (
          <div className="space-y-5">
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle>{isEn ? "Workspace & Project Modules" : "工作区目录与项目模块"}</CardTitle>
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

              <div className="mt-4 divide-y divide-line border-t border-line pt-2">
                {projectModules.length > 0 ? (
                  projectModules.map((mod) => (
                    <div key={mod.id} className="flex items-center justify-between gap-4 py-3">
                      <div>
                        <div className="text-[13.5px] font-medium text-ink-strong">
                          {isEn ? mod.title : mod.chineseTitle}
                        </div>
                        {(mod.chineseDescription || mod.description) && (
                          <div className="text-[12px] text-ink-muted">
                            {isEn ? mod.description : mod.chineseDescription}
                          </div>
                        )}
                      </div>
                      <Switch
                        checked={mod.effective}
                        disabled={mod.configurable === false}
                        onCheckedChange={(checked) => void handleToggleModule(mod.id, checked)}
                        aria-label={isEn ? mod.title : mod.chineseTitle}
                      />
                    </div>
                  ))
                ) : (
                  <p className="py-3 text-[13px] text-ink-muted">
                    {isEn ? "No configurable project modules reported." : "暂无可配置的项目模块。"}
                  </p>
                )}
              </div>
              <p className="mt-2 mb-0 min-h-[18px] text-[12px] text-success" role="status" aria-live="polite">
                {moduleStatus}
              </p>
            </Card>

            <Card>
              <CardTitle>{isEn ? "Project Schedule & Reminders" : "项目任务与日程同步"}</CardTitle>
              <CardDescription>
                {isEn
                  ? "Sync new project tasks to system Calendar and Apple Reminders."
                  : "配置新建项目任务与系统日历、Apple 提醒事项的自动同步规则。"}
              </CardDescription>

              <div className="mt-4 space-y-3">
                <div className="flex items-center justify-between gap-4 border-t border-line pt-3">
                  <div>
                    <div className="text-[13.5px] font-medium text-ink-strong">
                      {isEn ? "Sync new tasks to Apple Reminders" : "将新任务自动同步到 Apple 提醒事项"}
                    </div>
                    <div className="text-[12px] text-ink-muted">
                      {reminderSync?.available === false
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
                    disabled={reminderSync?.available === false}
                    onCheckedChange={(checked) => void handleToggleReminderSync(checked)}
                    aria-label={isEn ? "Sync new tasks to Apple Reminders" : "将新任务自动同步到 Apple 提醒事项"}
                  />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[12px] text-success" role="status" aria-live="polite">
                    {reminderStatus}
                  </span>
                  <a
                    href="/tools?tab=calendar"
                    className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-button-line bg-elevated px-3 text-[12.5px] font-medium text-ink-strong no-underline hover:bg-subtle"
                  >
                    <Calendar className="h-3.5 w-3.5 text-accent" strokeWidth={1.65} aria-hidden="true" />
                    <span>{isEn ? "Calendar Permissions" : "管理日历权限"}</span>
                  </a>
                </div>
              </div>
            </Card>
          </div>
        )}

        {section === "models" && (
          <ProviderSettingsPanel
            locale={locale}
            catalog={catalog}
            onCatalogChange={setCatalog}
          />
        )}

        {section === "cli" && (
          <div className="space-y-5">
            {settings?.cli_status && Object.keys(settings.cli_status).length > 0 && (
              <Card>
                <CardTitle>{isEn ? "Detected CLIs" : "已检测的 CLI 工具"}</CardTitle>
                <CardDescription>
                  {isEn
                    ? "Local coding and research CLIs detected in your desktop environment."
                    : "当前桌面环境中已检测到的本地 AI 命令行工具及其版本。"}
                </CardDescription>
                <div className="mt-4 divide-y divide-line">
                  {Object.entries(settings.cli_status).map(([name, info]) => (
                    <div key={name} className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-medium text-ink-strong">{name}</div>
                        {(info.version || info.path) && (
                          <div className="truncate font-mono text-[11.5px] text-ink-muted">
                            {[info.version, info.path].filter(Boolean).join(" · ")}
                          </div>
                        )}
                      </div>
                      <Badge variant={info.available ? "success" : "neutral"}>
                        {info.available ? (isEn ? "Available" : "可用") : isEn ? "Not found" : "未安装"}
                      </Badge>
                    </div>
                  ))}
                </div>
              </Card>
            )}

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
                  href="/prompts"
                  className="inline-flex h-8 items-center rounded-[7px] border border-button-line bg-elevated px-3 text-[12.5px] font-medium text-ink-strong no-underline hover:bg-subtle"
                >
                  {isEn ? "Open Prompt Management →" : "打开提示词管理 →"}
                </a>
              </div>
            </Card>
          </div>
        )}

        {section === "extensions" && (
          <div className="space-y-4">
            <Card>
              <CardTitle>{isEn ? "Built-in AI Collaboration Tools" : "AI 助手内置协作工具"}</CardTitle>
              <CardDescription>
                {isEn
                  ? "Tools the AI Assistant can invoke directly inside a conversation."
                  : "AI 助手可在对话过程中自动或按需调用的内置协作工具。"}
              </CardDescription>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-line bg-surface px-4 py-3">
                <div className="flex items-center gap-3">
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-[8px] bg-accent-soft text-accent">
                    <Users className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
                  </span>
                  <div>
                    <div className="flex items-center gap-2 text-[13.5px] font-semibold text-ink-strong">
                      <span>{isEn ? "Roundtable Discussion Tool" : "圆桌讨论工具"}</span>
                      <Badge variant="success">{isEn ? "Built-in Tool" : "内置工具"}</Badge>
                    </div>
                    <div className="text-[12px] text-ink-muted">
                      {isEn
                        ? "Summoned inside AI chat with pre-filled topic & seats, launching a multi-AI group chat."
                        : "在对话中由 AI 调用并预填议题与席位，启动后自动拉起多 AI 群聊讨论。"}
                    </div>
                  </div>
                </div>
                <a
                  href="/lab?tool=roundtable"
                  className="inline-flex h-8 items-center rounded-[7px] border border-button-line bg-elevated px-3 text-[12.5px] font-medium text-ink-strong no-underline hover:bg-subtle"
                >
                  {isEn ? "Open in AI Assistant →" : "在 AI 助手中调用 →"}
                </a>
              </div>
            </Card>

            <Card>
              <CardTitle>{isEn ? "Extensions & Plugin Catalog" : "扩展插件目录"}</CardTitle>
              <CardDescription>
                {isEn
                  ? "Manage versioned plugin catalogs and installed research connectors."
                  : "查看并管理工作区已安装的版本化科研插件与连接器。"}
              </CardDescription>
              <div className="mt-4 flex h-12 items-center justify-between rounded-[8px] border border-dashed border-button-line bg-canvas px-4 text-[13px] text-ink-muted">
                <span>
                  {isEn
                    ? "Local plugin catalog is managed inside the active workspace."
                    : "工作区扩展插件按版本化清单进行权限校验与安装管理。"}
                </span>
                <Badge variant="neutral">{isEn ? "Ready" : "已就绪"}</Badge>
              </div>
            </Card>
          </div>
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
                href="/api-docs"
                className="ml-auto text-[13px] font-medium text-accent no-underline hover:underline"
              >
                {isEn ? "Local API Guide →" : "本机 API 文档 →"}
              </a>
            </div>
          </Card>
        )}
      </div>
      <Dialog open={pendingSection !== null} onOpenChange={(open) => { if (!open) setPendingSection(null); }}>
        <DialogContent
          title={isEn ? "Discard unsaved changes?" : "放弃未保存的修改？"}
          closeLabel={isEn ? "Close" : "关闭"}
          footer={
            <>
              <Button variant="secondary" onClick={() => setPendingSection(null)}>
                {isEn ? "Keep editing" : "继续编辑"}
              </Button>
              <Button variant="danger" onClick={() => {
                if (!pendingSection) return;
                resetCollaborationDraft();
                navigate(`/settings?section=${pendingSection}`);
                setPendingSection(null);
              }}>
                {isEn ? "Discard and leave" : "放弃修改并离开"}
              </Button>
            </>
          }
        >
          {isEn ? "Leaving will discard your changes to collaboration settings." : "离开将放弃本次对协作设置的修改。"}
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
