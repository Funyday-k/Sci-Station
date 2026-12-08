import { useEffect, useMemo, useState } from "react";
import {
  Cpu,
  HardDrive,
  Info,
  Palette,
  Puzzle,
  RefreshCw,
  Terminal,
} from "lucide-react";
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
import { useAppLocation } from "@/bridge/router";
import { AppShell, type SidebarItem } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { ThemeSuitePicker } from "@/components/ui/theme-suite-picker";
import { cn } from "@/lib/cn";

type SectionId = "general" | "models" | "cli" | "storage" | "extensions" | "about";

const SECTION_IDS: readonly SectionId[] = [
  "general",
  "models",
  "cli",
  "storage",
  "extensions",
  "about",
];

function initialSectionFromURL(): SectionId {
  try {
    const section = new URLSearchParams(window.location.search).get("section");
    if (section && (SECTION_IDS as readonly string[]).includes(section)) {
      return section as SectionId;
    }
  } catch {
    // Ignore invalid URL environments.
  }
  return "general";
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
  const [section, setSection] = useState<SectionId>(initialSectionFromURL);
  const [appearanceMode, setAppearanceMode] = useState<"system" | "light" | "dark">("system");
  const [appearanceStatus, setAppearanceStatus] = useState("");
  const [settings, setSettings] = useState<StudioSettings | null>(null);
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);

  useEffect(() => {
    const nextSection = new URLSearchParams(search).get("section");
    if (nextSection && (SECTION_IDS as readonly string[]).includes(nextSection)) {
      setSection(nextSection as SectionId);
    }
  }, [search]);
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
  const [modulesState, setModulesState] = useState<WorkspaceModulesResponse | null>(null);
  const [moduleStatus, setModuleStatus] = useState("");
  const [catalog, setCatalog] = useState<ModelCatalogResponse | null>(null);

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
          ? "已即时切换为温润衬线阅读体"
          : "已即时切换为清晰无衬线阅读体"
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

  const navItems: SidebarItem[] = [
    {
      id: "general",
      label: isEn ? "General & Appearance" : "通用与外观",
      active: section === "general",
      onClick: () => setSection("general"),
      icon: <Palette className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />,
    },
    {
      id: "models",
      label: isEn ? "Models & Providers" : "模型与服务商",
      active: section === "models",
      onClick: () => setSection("models"),
      icon: <Cpu className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />,
    },
    {
      id: "cli",
      label: isEn ? "AI, CLI & Prompts" : "AI、CLI 与提示词",
      active: section === "cli",
      onClick: () => setSection("cli"),
      icon: <Terminal className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />,
    },
    {
      id: "storage",
      label: isEn ? "Workspace & Storage" : "工作区与存储",
      active: section === "storage",
      onClick: () => setSection("storage"),
      icon: <HardDrive className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />,
    },
    {
      id: "extensions",
      label: isEn ? "Extensions" : "扩展插件",
      active: section === "extensions",
      onClick: () => setSection("extensions"),
      icon: <Puzzle className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />,
    },
    {
      id: "about",
      label: isEn ? "About" : "关于",
      active: section === "about",
      onClick: () => setSection("about"),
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
            <CardTitle>{isEn ? "Appearance & Reading" : "外观与温润阅读排版"}</CardTitle>
            <CardDescription>
              {isEn
                ? "Preferences below apply and persist immediately without a separate Save button."
                : "以下低风险视觉偏好即时生效并自动持久化，无需额外点击保存。"}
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
                    {isEn ? "Editorial serif for AI prose & notes" : "AI 回复与论文笔记启用温润衬线体"}
                  </div>
                  <div className="text-[12px] text-ink-muted">
                    {isEn
                      ? "Keeps UI controls crisp sans-serif while giving reading views an editorial serif voice."
                      : "界面控件保持清晰无衬线，长文阅读与科研笔记默认采用书卷衬线排版。"}
                  </div>
                </div>
                <Switch
                  checked={readingFont === "serif"}
                  onCheckedChange={(checked) => handleReadingFont(checked ? "serif" : "sans")}
                  aria-label={isEn ? "Enable editorial serif reading font" : "启用温润衬线阅读字体"}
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

        {section === "models" && (
          <Card>
            <div className="flex items-start justify-between gap-4">
              <div>
                <CardTitle>{isEn ? "Available Model Catalog" : "当前可用模型目录"}</CardTitle>
                <CardDescription>
                  {isEn
                    ? "Credentials stay inside OS Keychain / Credential Manager. Open Classic Provider Manager for key rotation."
                    : "所有 API 密钥均托管在系统 Keychain / 凭证管理器中；增删密钥与桥接配置可一键打开服务商管理器。"}
                </CardDescription>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  void fetchModelCatalog().then(setCatalog).catch(() => {});
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{isEn ? "Refresh" : "刷新"}</span>
              </Button>
            </div>

            <div className="mt-4 space-y-2">
              {catalog?.models && catalog.models.length > 0 ? (
                catalog.models.slice(0, 12).map((model) => (
                  <div
                    key={model.id}
                    className="flex items-center justify-between rounded-[8px] border border-line bg-surface px-3.5 py-2.5"
                  >
                    <div>
                      <div className="text-[13px] font-medium text-ink-strong">
                        {model.label || model.id}
                      </div>
                      <div className="font-mono text-[11.5px] text-ink-muted">{model.id}</div>
                    </div>
                    <Badge variant="neutral">{model.provider || model.source || "Direct"}</Badge>
                  </div>
                ))
              ) : (
                <div className="flex h-12 items-center justify-between rounded-[8px] border border-dashed border-button-line bg-canvas px-4 text-[13px] text-ink-muted">
                  <span>{isEn ? "No models configured yet." : "当前尚未配置可用模型。"}</span>
                  <a
                    href="/settings?section=models"
                    className="font-medium text-accent no-underline hover:underline"
                  >
                    {isEn ? "Configure providers →" : "前往配置服务商 →"}
                  </a>
                </div>
              )}
            </div>
          </Card>
        )}

        {section === "cli" && (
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
        )}

        {section === "storage" && (
          <Card>
            <CardTitle>{isEn ? "Workspace & Modules" : "工作区目录与模块开关"}</CardTitle>
            <CardDescription>
              {workspace?.root
                ? `${isEn ? "Active data folder:" : "当前数据目录："}${workspace.root}`
                : isEn
                  ? "Manage active workspace modules."
                  : "管理当前工作区启用的科研模块。"}
            </CardDescription>

            <div className="mt-4 divide-y divide-line">
              {modulesState?.modules?.map((mod) => (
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

        {section === "extensions" && (
          <Card>
            <CardTitle>{isEn ? "Extensions & Plugins" : "扩展插件管理"}</CardTitle>
            <CardDescription>
              {isEn
                ? "Manage versioned plugin catalogs and installed tools."
                : "查看并管理工作区已安装的版本化科研插件。"}
            </CardDescription>
            <div className="mt-4 flex h-12 items-center justify-between rounded-[8px] border border-dashed border-button-line bg-canvas px-4 text-[13px] text-ink-muted">
              <span>{isEn ? "Open full plugin catalog in classic view." : "在完整插件目录中浏览与安装扩展。"}</span>
              <a
                href="/settings?section=extensions"
                className="font-medium text-accent no-underline hover:underline"
              >
                {isEn ? "Open Extensions →" : "前往插件目录 →"}
              </a>
            </div>
          </Card>
        )}

        {section === "about" && (
          <Card>
            <CardTitle>Sci-Station</CardTitle>
            <CardDescription>
              {isEn
                ? "Warm Editorial Research Workstation · Go/Wails host + React 19 / Tailwind CSS v4 / Base UI."
                : "温润阅读感科研工作台 · Go/Wails 原生内核 + React 19 / Tailwind CSS v4 / Base UI。"}
            </CardDescription>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Badge variant="accent">Warm Editorial v1</Badge>
              <Badge variant="success">100% Offline Fonts</Badge>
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
    </AppShell>
  );
}
