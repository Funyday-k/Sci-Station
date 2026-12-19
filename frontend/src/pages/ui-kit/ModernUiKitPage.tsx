import { useMemo, useState } from "react";
import {
  ArrowUp,
  BookOpen,
  ChevronRight,
  Paperclip,
  Search,
  Sparkles,
} from "lucide-react";
import { COLOR_SUITES, useAppearance, useInterfaceLanguage } from "@/bridge/appearance";
import { shortcutLabel, useShortcuts } from "@/bridge/shortcuts";
import { ModelPicker } from "@/components/ai/ModelPicker";
import type { ModelFavorites } from "@/bridge/model-favorites";
import { FittedTags } from "@/components/research/FittedTags";
import { LibraryColumns } from "@/components/research/LibraryColumns";
import { defaultDisplay } from "@/components/research/libraryDisplay";
import { ProjectBadge } from "@/components/research/ProjectBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { CommandPalette, type CommandAction } from "@/components/ui/command-palette";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { ThemeSuitePicker } from "@/components/ui/theme-suite-picker";

const sampleModels = [
  { id: "external-magpie/codex/gpt-5.4", label: "GPT-5.4" },
  { id: "external-magpie/openrouter/openai/gpt-5.4", label: "GPT-5.4" },
  { id: "external-magpie/claude/claude-sonnet", label: "Claude Sonnet" },
  { id: "deepseek", label: "DeepSeek Chat", source: "deepseek" },
];

export function ModernUiKitPage() {
  const {
    theme,
    colorTheme,
    readingFont,
    setTheme,
    setColorTheme,
    setReadingFont,
  } = useAppearance({ persist: false });

  const { locale } = useInterfaceLanguage();
  const [liveStatus, setLiveStatus] = useState("");
  const shortcuts = useShortcuts();
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  const isEn = locale === "en";
  const [columns, setColumns] = useState(defaultDisplay);
  const [sampleModel, setSampleModel] = useState(sampleModels[0].id);
  const sampleFavorites = useMemo<ModelFavorites>(() => {
    const ids = new Set([sampleModels[1].id]);
    return async change => {
      if (change) {
        if (change.favorite) ids.add(change.model_id);
        else ids.delete(change.model_id);
      }
      return [...ids];
    };
  }, []);
  const tags = isEn ? ["Solar", "Orbit", "Evaporation", "Review"] : ["太阳", "轨道", "蒸发", "综述"];

  const commands = useMemo<CommandAction[]>(
    () => [
      {
        id: "toggle-theme",
        label: isEn ? "Toggle Light / Soft Dark mode" : "切换浅色纸感 / 柔和暗色",
        hint: isEn ? "Theme" : "主题",
        keywords: ["dark", "light", "theme", "暗色", "浅色"],
        onSelect: () => {
          const next = theme === "dark" ? "light" : "dark";
          setTheme(next);
          setLiveStatus(
            isEn
              ? `Switched to ${next} mode`
              : next === "dark"
                ? "已切换至柔和暗色模式"
                : "已切换至浅色纸感模式"
          );
        },
      },
      {
        id: "toggle-font",
        label: isEn ? "Toggle Serif / Sans reading font" : "切换衬线 / 无衬线阅读字体",
        hint: isEn ? "Font" : "字体",
        keywords: ["serif", "sans", "font", "衬线", "字体"],
        onSelect: () => {
          const next = readingFont === "serif" ? "sans" : "serif";
          setReadingFont(next);
          setLiveStatus(
            isEn
              ? `Reading font set to ${next}`
              : next === "serif"
                ? "已切换为衬线字体"
                : "已切换为无衬线字体"
          );
        },
      },
      ...COLOR_SUITES.map((suite) => ({
        id: `suite-${suite.id}`,
        label: isEn ? `Theme Suite · ${suite.enLabel}` : `切换主题 · ${suite.zhLabel} (${suite.subLabel})`,
        hint: isEn ? "Theme" : "主题",
        keywords: [suite.id, suite.enLabel, suite.zhLabel],
        onSelect: () => {
          setColorTheme(suite.id);
          setLiveStatus(
            isEn ? `Theme suite: ${suite.enLabel}` : `已切换主题：${suite.zhLabel}`
          );
        },
      })),
    ],
    [isEn, readingFont, setColorTheme, setReadingFont, setTheme, theme]
  );

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <header className="sticky top-0 z-10 border-b border-line bg-surface/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-6 py-3">
          <div className="flex items-center gap-2.5">
            <Badge variant="accent">
              <Sparkles className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              <span>{isEn ? "Modern UI Kit v2" : "现代组件图谱 v2"}</span>
            </Badge>
            <strong className="text-[14px] font-semibold text-ink-strong">
              Sci-Station UI Kit
            </strong>
          </div>

          <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            <Button variant="ghost" size="sm" onClick={() => setCmdkOpen(true)}>
              <Search className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <kbd className="rounded border border-line bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">
                {shortcutLabel(shortcuts.search)}
              </kbd>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-6 py-8">
        <section className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="m-0 font-reading text-[26px] font-semibold tracking-tight text-ink-strong">
              {isEn ? "Sci-Station Design System" : "Sci-Station 组件与主题系统"}
            </h1>
            <p className="mt-1 mb-0 text-[13.5px] text-ink-muted">
              {isEn
                ? "Five lighter harmonized paper suites powered by React 19, Tailwind CSS v4, Base UI, and shared tokens.css."
                : "基于 React 19 + Tailwind CSS v4 + Base UI 与共享 tokens.css，提供 5 套浅明度全联动纸感主题。"}
            </p>
          </div>

          <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
            <DialogTrigger
              render={
                <Button variant="primary">
                  {isEn ? "Open Canonical Dialog" : "打开标准确认弹窗"}
                </Button>
              }
            />
            <DialogContent
              title={isEn ? "Confirm Reviewed Writeback" : "确认知识审阅写回"}
              closeLabel={isEn ? "Close dialog" : "关闭对话框"}
              footer={
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setColorTheme("terracotta");
                      setReadingFont("serif");
                      setTheme("light");
                      setLiveStatus(isEn ? "Reset to Warm Clay defaults" : "已重置为暖陶纸默认外观");
                      setDialogOpen(false);
                    }}
                  >
                    {isEn ? "Reset Defaults" : "恢复默认"}
                  </Button>
                  <div className="flex items-center gap-2">
                    <DialogClose
                      render={
                        <Button variant="secondary">{isEn ? "Cancel" : "取消"}</Button>
                      }
                    />
                    <Button
                      variant="primary"
                      onClick={() => {
                        setLiveStatus(isEn ? "Confirmed action" : "已确认执行");
                        setDialogOpen(false);
                      }}
                    >
                      {isEn ? "Confirm" : "确认"}
                    </Button>
                  </div>
                </>
              }
            >
              <p className="m-0 text-[13.5px] leading-relaxed text-ink">
                {isEn
                  ? "Standard modal dialogs isolate destructive or persisted writes with a leading tertiary action, trailing Cancel, and a single primary confirmation."
                  : "标准弹窗严格遵循左侧低频操作、右侧取消与唯一主确认按钮的桌面交互契约。"}
              </p>
            </DialogContent>
          </Dialog>
        </section>

        <Card>
          <CardTitle>{isEn ? "Five Harmonized Paper Suites" : "五套全联动纸感色彩主题"}</CardTitle>
          <CardDescription>
            {isEn
              ? "Switching a suite updates canvas, reading surface, ink, hairline border, and accent together."
              : "切换任意一套主题时，底布、阅读面、墨色、极细分割线与强调色整套协同联动。"}
          </CardDescription>
          <div className="mt-4">
            <ThemeSuitePicker
              value={colorTheme}
              onChange={(suite) => {
                setColorTheme(suite);
                const meta = COLOR_SUITES.find((item) => item.id === suite);
                setLiveStatus(
                  isEn
                    ? `Applied suite: ${meta?.enLabel ?? suite}`
                    : `已切换主题：${meta?.zhLabel ?? suite}`
                );
              }}
              locale={locale}
            />
          </div>

          <div className="mt-5 flex items-center justify-between gap-4 border-t border-line pt-4">
            <div>
              <div className="text-[13.5px] font-medium text-ink-strong">
                {isEn ? "Serif font for AI prose & paper notes" : "AI 对话与笔记使用衬线字体"}
              </div>
              <div className="text-[12px] text-ink-muted">
                {isEn
                  ? "UI controls remain sans-serif while long-form reading uses serif."
                  : "界面控件保持无衬线字体，正文与笔记采用衬线排版。"}
              </div>
            </div>
            <Switch
              checked={readingFont === "serif"}
              onCheckedChange={(checked) => {
                const next = checked ? "serif" : "sans";
                setReadingFont(next);
                setLiveStatus(
                  isEn
                    ? `Saved immediately: ${next}`
                    : checked
                      ? "已即时生效：衬线字体"
                      : "已即时生效：无衬线字体"
                );
              }}
              aria-label={isEn ? "Enable serif reading font" : "启用衬线阅读字体"}
            />
          </div>
          <p className="mt-2 mb-0 min-h-[18px] text-[12px] text-success" role="status" aria-live="polite">
            {liveStatus}
          </p>
        </Card>

        <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          <Card className="bg-surface">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-accent" strokeWidth={1.65} aria-hidden="true" />
                <CardTitle>{isEn ? "Reading Prose Sample" : "长文阅读样本"}</CardTitle>
              </div>
              <Badge variant="success">{isEn ? "SHA-256 Verified" : "原文已核验"}</Badge>
            </div>

            <details className="mb-4 rounded-[10px] border border-line bg-canvas">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[12px] font-medium text-ink-muted hover:text-ink-strong">
                <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                <span>
                  {isEn
                    ? "Verified Lipman et al. (2023) p. 5 & local notes · 2.1s"
                    : "已核验 Lipman et al. (2023) 第 5 页与项目笔记 · 2.1 秒"}
                </span>
              </summary>
              <div className="border-t border-line px-3 py-2.5 text-[12px] leading-relaxed text-ink-muted">
                {isEn
                  ? "Checked Optimal Transport conditional vector fields and confirmed straight-line ODE trajectories under NFE = 15."
                  : "核对最优传输条件向量场公式，确认在 NFE = 15 步下直线轨迹显著降低截断误差。"}
              </div>
            </details>

            <article className="editorial-prose">
              <h3 className="mt-0 mb-2 font-reading text-[17px] font-semibold text-ink-strong">
                {isEn
                  ? "Why Straight-Line Probability Paths Excel at Low NFE"
                  : "为什么直线概率路径在少步采样下更稳定"}
              </h3>
              <p className="mt-0 mb-3">
                {isEn
                  ? "Optimal Transport conditional vector fields yield constant-velocity trajectories between prior noise and target observations, reducing discretization drift for scientific sampling."
                  : "在最优传输条件向量场设定下，先验噪声与目标数据之间形成恒速直线插值轨迹，因此在少步 ODE 求解时能够显著压低局部截断误差，保持分子构象的物理合理性。"}
              </p>
            </article>

            <div className="mt-4 rounded-[16px] border border-line bg-elevated p-3 shadow-md">
              <div className="text-[13px] text-ink-muted">
                {isEn
                  ? "Ask a follow-up or type @ to cite papers in this project…"
                  : "继续追问，或输入 @ 引用当前项目内的论文与实验笔记…"}
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-line pt-2.5">
                <div className="flex items-center gap-1.5">
                  <Badge variant="neutral">
                    <Paperclip className="h-3 w-3" strokeWidth={1.65} aria-hidden="true" />
                    <span>{isEn ? "2 Papers" : "已关联 2 篇文献"}</span>
                  </Badge>
                </div>
                <Button variant="primary" size="icon" aria-label={isEn ? "Send" : "发送"}>
                  <ArrowUp className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </div>
            </div>
          </Card>

          <Card>
            <CardTitle>{isEn ? "Canonical Controls" : "标准控件原语"}</CardTitle>
            <CardDescription>
              {isEn
                ? "Single focus ring, consistent 1.65px Lucide strokes, and restrained accents."
                : "统一焦点环、1.65px 线性图标与克制的强调色层级。"}
            </CardDescription>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="primary">{isEn ? "Primary" : "主操作"}</Button>
              <Button variant="secondary">{isEn ? "Secondary" : "次操作"}</Button>
              <Button variant="ghost">{isEn ? "Ghost" : "轻量"}</Button>
              <Button variant="danger">{isEn ? "Danger" : "高风险"}</Button>
              <ModelPicker models={sampleModels} selectedId={sampleModel} onSelect={setSampleModel}
                en={isEn} label={isEn ? "Select model" : "选择模型"} placeholder="" favorites={sampleFavorites} />
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Badge variant="neutral">Neutral</Badge>
              <Badge variant="accent">Accent</Badge>
              <Badge variant="success">Verified</Badge>
              <Badge variant="warning">Pending</Badge>
              <Badge variant="danger">Conflict</Badge>
            </div>
          </Card>
        </div>
        <Card className="min-w-0">
          <div className="flex items-center justify-between gap-2">
            <CardTitle>{isEn ? "Paper library" : "文献库"}</CardTitle>
            <LibraryColumns en={isEn} display={columns} onChange={setColumns} />
          </div>
          <div className="mt-3 flex items-center gap-2 text-sm font-medium">
            <ProjectBadge badgeLabel="D" size={20} colorHex="#6c58c7" /> Dark Matter
          </div>
          <div className="mt-2 w-48 max-w-full resize-x overflow-hidden">
            <FittedTags tags={tags} title={tags.join(" · ")} />
          </div>
        </Card>
      </main>

      <CommandPalette
        open={cmdkOpen}
        onOpenChange={setCmdkOpen}
        actions={commands}
        label={isEn ? "Command palette" : "命令面板"}
        emptyText={isEn ? "No matching commands." : "未找到匹配的命令"}
        placeholder={isEn ? "Type a command or theme suite…" : "输入命令或切换纸感主题…"}
      />
    </div>
  );
}
