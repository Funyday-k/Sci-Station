import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Copy,
  History,
  MessageSquare,
  MessageSquarePlus,
  Puzzle,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import {
  useAppearance,
  useInterfaceLanguage,
  type ColorSuite,
  type ReadingFont,
} from "@/bridge/appearance";
import {
  cancelLabSession,
  cleanMessageText,
  createLabSession,
  fetchLabSession,
  fetchLabSessions,
  parseRecordedSources,
  runLabRound,
  type LabSession,
  type LabSessionSummary,
} from "@/bridge/lab-api";
import {
  fetchModelCatalog,
  fetchProjects,
  getCachedProjects,
  updateStudioSettings,
  type ResearchProject,
} from "@/bridge/studio-api";
import { navigate, useAppLocation } from "@/bridge/router";
import { CitationPanel } from "@/components/ai/CitationPanel";
import { FloatingComposer, type ModelOption } from "@/components/ai/FloatingComposer";
import { ReasoningDisclosure } from "@/components/ai/ReasoningDisclosure";
import { ScientificMarkdown } from "@/components/ai/ScientificMarkdown";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

function initialQueryParam(name: string): string {
  try {
    return new URLSearchParams(window.location.search).get(name) || "";
  } catch {
    return "";
  }
}

export function LabPage() {
  const {
    theme,
    readingFont,
    setTheme,
    setColorTheme,
    setReadingFont,
  } = useAppearance({ persist: true });

  const { locale } = useInterfaceLanguage();
  const { search } = useAppLocation();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);
  const [sessions, setSessions] = useState<LabSessionSummary[]>([]);
  const [activeSession, setActiveSession] = useState<LabSession | null>(null);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [selectedModel, setSelectedModel] = useState("");
  const [autoRetrieve, setAutoRetrieve] = useState(true);
  const [draft, setDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [copiedKey, setCopiedKey] = useState("");

  const activeProjectId = useMemo(
    () => new URLSearchParams(search).get("project") || initialQueryParam("project"),
    [search]
  );
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const isEn = locale === "en";

  const refreshSessions = useCallback(async () => {
    const list = await fetchLabSessions();
    setSessions(list);
    return list;
  }, []);

  const openSession = useCallback(async (id: string) => {
    setErrorText("");
    try {
      const full = await fetchLabSession(id);
      setActiveSession(full);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : isEn ? "Failed to open thread" : "无法读取会话");
    }
  }, [isEn]);

  useEffect(() => {
    let active = true;
    void fetchProjects()
      .then((items) => {
        if (active) setProjects(items);
      })
      .catch(() => {});

    void fetchModelCatalog()
      .then((catalog) => {
        if (!active) return;
        const opts: ModelOption[] = (catalog.models || []).map((m) => ({
          id: m.id,
          label: m.label || m.id,
        }));
        setModels(opts);
        if (opts.length > 0) {
          setSelectedModel((prev) => prev || opts[0].id);
        }
      })
      .catch(() => {});

    void refreshSessions()
      .then((list) => {
        if (!active) return;
        const requestedRun = initialQueryParam("run");
        if (requestedRun) {
          void openSession(requestedRun);
        } else if (list.length > 0) {
          const scoped = activeProjectId
            ? list.find((s) => s.project_id === activeProjectId)
            : list[0];
          if (scoped) void openSession(scoped.id);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [activeProjectId, openSession, refreshSessions]);

  // Poll active session while a turn is running.
  useEffect(() => {
    if (!activeSession || activeSession.status !== "running") return;
    const id = activeSession.id;
    const timer = window.setInterval(() => {
      void fetchLabSession(id)
        .then((next) => {
          setActiveSession(next);
          if (next.status !== "running") {
            void refreshSessions();
          }
        })
        .catch(() => {});
    }, 1200);
    return () => window.clearInterval(timer);
  }, [activeSession, refreshSessions]);

  const running = submitting || activeSession?.status === "running";

  async function handleSend() {
    const prompt = draft.trim();
    if (!prompt || !selectedModel || running) return;
    setSubmitting(true);
    setErrorText("");
    try {
      let room = activeSession;
      if (!room) {
        room = await createLabSession({
          topic: prompt,
          model: selectedModel,
          projectId: activeProjectId || undefined,
        });
        setActiveSession(room);
        const started = await runLabRound(room.id, room.rounds?.length ?? 0);
        setActiveSession(started);
      } else {
        const started = await runLabRound(room.id, room.rounds?.length ?? 0, prompt);
        setActiveSession(started);
      }
      setDraft("");
      void refreshSessions();
      transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : isEn ? "Failed to send message" : "发送失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel() {
    if (!activeSession) return;
    try {
      await cancelLabSession(activeSession.id);
      const updated = await fetchLabSession(activeSession.id);
      setActiveSession(updated);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : isEn ? "Cancel failed" : "停止失败");
    }
  }

  function handleCopy(key: string, text: string) {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? "" : prev)), 1500);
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

  const sources = useMemo(
    () =>
      parseRecordedSources(
        activeSession?.materials,
        activeSession?.project_id || activeProjectId || undefined,
        locale
      ),
    [activeProjectId, activeSession?.materials, activeSession?.project_id, locale]
  );

  const starterPrompts = isEn
    ? [
        "Summarize the core theoretical assumptions and experimental boundaries of this paper.",
        "Compare the ablation results across key baselines and flag potential confounding factors.",
        "Draft a structured literature note with LaTeX formulations ready for review.",
      ]
    : [
        "梳理当前研究主题的核心理论假设、关键公式推导与实验结论边界。",
        "对比几种主流方法在少步采样与数值稳定性上的优劣，给出消融实验建议。",
        "帮我整理一份结构化文献精读卡片，包含方法逻辑、核心公式与局限性分析。",
      ];

  const activeProjectName =
    projects.find((p) => p.id === activeProjectId)?.name ||
    (isEn ? "AI Assistant" : "AI 助手");

  return (
    <AppShell
      title={
        activeSession
          ? cleanMessageText(activeSession.topic, true) || (isEn ? "Chat" : "单人对话")
          : isEn
            ? "AI Assistant"
            : "AI 助手"
      }
      breadcrumbParent={activeSession ? activeProjectName : "Sci-Station"}
      locale={locale}
      mode="workspace"
      projects={projects}
      theme={theme}
      readingFont={readingFont}
      onToggleTheme={() => syncTheme(theme === "dark" ? "light" : "dark")}
      onSelectColorSuite={syncSuite}
      onToggleReadingFont={() => syncReadingFont(readingFont === "serif" ? "sans" : "serif")}
      topbarActions={
        <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={historyOpen}
            aria-label={isEn ? "Conversations" : "对话管理"}
            onClick={() => setHistoryOpen((open) => !open)}
          >
            <History className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
            <span>{isEn ? "History" : "对话管理"}</span>
          </Button>

          <div
            className="inline-flex shrink-0 rounded-[8px] border border-line bg-subtle p-0.5 whitespace-nowrap"
            role="navigation"
            aria-label={isEn ? "AI mode" : "AI 模式"}
          >
            <button
              type="button"
              onClick={() => {
                setActiveSession(null);
                setErrorText("");
              }}
              className={cn(
                "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-[6px] px-2.5 py-1 text-[12px] font-medium whitespace-nowrap transition-colors",
                !activeSession
                  ? "bg-elevated text-ink-strong shadow-xs"
                  : "text-ink-muted hover:text-ink-strong"
              )}
            >
              <Sparkles className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Launcher" : "启动页"}</span>
            </button>
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-[6px] px-2.5 py-1 text-[12px] font-medium whitespace-nowrap",
                activeSession ? "bg-elevated text-ink-strong shadow-xs" : "text-ink-muted"
              )}
            >
              <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Chat" : "单人对话"}</span>
            </span>
            <a
              href={activeProjectId ? `/studio?project=${encodeURIComponent(activeProjectId)}` : "/studio"}
              className="inline-flex shrink-0 items-center gap-1 rounded-[6px] px-2.5 py-1 text-[12px] font-medium text-ink-muted whitespace-nowrap no-underline hover:text-ink-strong"
            >
              <Users className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Roundtable Plugin" : "圆桌插件"}</span>
            </a>
          </div>
        </div>
      }
    >
      <div className="flex h-full min-h-0">
        {historyOpen && (
          <aside
            aria-label={isEn ? "Conversations" : "对话历史"}
            className="flex w-[240px] shrink-0 flex-col border-r border-line bg-canvas"
          >
            <div className="flex items-center justify-between border-b border-line px-3 py-2.5">
              <strong className="text-[12.5px] font-semibold text-ink-strong">
                {isEn ? "Conversations" : "对话管理"}
              </strong>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={isEn ? "New conversation" : "新建对话"}
                  onClick={() => {
                    setActiveSession(null);
                    setErrorText("");
                  }}
                >
                  <MessageSquarePlus className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={isEn ? "Close history" : "收起对话管理"}
                  onClick={() => setHistoryOpen(false)}
                >
                  <X className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
                </Button>
              </div>
            </div>

            <div className="flex-1 space-y-1 overflow-y-auto p-2">
              {sessions.length === 0 ? (
                <p className="px-2 py-4 text-[12px] text-ink-muted">
                  {isEn ? "No saved conversations yet." : "暂无历史对话。"}
                </p>
              ) : (
                sessions.map((session) => {
                  const selected = activeSession?.id === session.id;
                  const title = cleanMessageText(session.topic, true) || session.id;
                  return (
                    <button
                      key={session.id}
                      type="button"
                      onClick={() => void openSession(session.id)}
                      className={cn(
                        "w-full cursor-pointer rounded-[7px] px-2.5 py-2 text-left transition-colors",
                        selected
                          ? "bg-elevated text-ink-strong shadow-xs"
                          : "text-ink hover:bg-hover"
                      )}
                    >
                      <div className="truncate text-[13px] font-medium">{title}</div>
                      <div className="mt-0.5 text-[11px] text-ink-muted tabular-nums">
                        {session.status}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>
        )}

        <div className="flex min-w-0 flex-1 flex-col bg-surface">
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-7">
            <div className="mx-auto max-w-[74ch]">
              {models.length === 0 && (
                <div
                  role="status"
                  className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line bg-canvas px-4 py-2.5 text-[13px] text-ink-muted"
                >
                  <span>
                    {isEn
                      ? "No active model configured yet. Add a provider or Magpie bridge to start chatting."
                      : "当前尚未配置可用模型，请先前往设置添加直连服务商或 Magpie 桥接。"}
                  </span>
                  <a
                    href="/settings?ui=modern&section=models"
                    className="font-medium text-accent no-underline hover:underline"
                  >
                    {isEn ? "Configure Models →" : "前往配置模型 →"}
                  </a>
                </div>
              )}

              {errorText && (
                <div
                  role="alert"
                  className="mb-4 rounded-[10px] border border-danger/30 bg-danger-soft px-4 py-2.5 text-[13px] text-danger"
                >
                  {errorText}
                </div>
              )}

              {!activeSession ? (
                <div className="space-y-6 py-8">
                  <div>
                    <h1 className="m-0 font-reading text-[26px] font-semibold tracking-tight text-ink-strong">
                      {isEn ? "AI Assistant" : "AI 助手"}
                    </h1>
                    <p className="mt-1.5 mb-0 text-[13.5px] text-ink-muted">
                      {isEn
                        ? "Start a direct research conversation, or launch built-in plugins such as Roundtable."
                        : "直接在下方开始科研对话，或启用圆桌讨论等内置插件协作分析。"}
                    </p>
                  </div>

                  <section aria-label={isEn ? "Assistant modes and plugins" : "助手模式与插件"} className="space-y-2.5">
                    <div className="text-[12px] font-semibold text-ink-muted">
                      {isEn ? "Modes & Built-in Plugins" : "模式与内置插件"}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <button
                        type="button"
                        onClick={() => {
                          const input = document.querySelector<HTMLTextAreaElement>(
                            'textarea[aria-label="输入研究问题"], textarea[aria-label="Research message"]'
                          );
                          input?.focus();
                        }}
                        className="cursor-pointer rounded-[12px] border border-accent/40 bg-elevated p-4 text-left shadow-xs transition-all hover:-translate-y-[1px] hover:border-accent"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] bg-accent-soft text-accent">
                            <MessageSquare className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
                          </span>
                          <Badge variant="accent">{isEn ? "Default" : "默认"}</Badge>
                        </div>
                        <div className="mt-3 text-[14px] font-semibold text-ink-strong">
                          {isEn ? "Direct Chat" : "单人科研对话"}
                        </div>
                        <p className="mt-1 mb-0 text-[12px] leading-relaxed text-ink-muted">
                          {isEn
                            ? "Ask questions with project papers, notes, math formulas, and source excerpts."
                            : "围绕项目文献、笔记与公式开展连续问答与原文检索。"}
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          navigate(
                            activeProjectId
                              ? `/studio?project=${encodeURIComponent(activeProjectId)}`
                              : "/studio"
                          )
                        }
                        className="cursor-pointer rounded-[12px] border border-line bg-elevated p-4 text-left shadow-xs transition-all hover:-translate-y-[1px] hover:border-accent/50"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] bg-subtle text-ink-strong">
                            <Users className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
                          </span>
                          <Badge variant="neutral">{isEn ? "Plugin" : "内置插件"}</Badge>
                        </div>
                        <div className="mt-3 flex items-center justify-between text-[14px] font-semibold text-ink-strong">
                          <span>{isEn ? "Roundtable" : "圆桌讨论"}</span>
                          <ArrowUpRight className="h-3.5 w-3.5 text-ink-muted" strokeWidth={1.65} aria-hidden="true" />
                        </div>
                        <p className="mt-1 mb-0 text-[12px] leading-relaxed text-ink-muted">
                          {isEn
                            ? "Orchestrate multi-model seats for seminar, debate, or mock peer review."
                            : "作为 AI 助手插件启动多模型席位，进行学术研讨、辩论与模拟审稿。"}
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() => navigate("/settings?section=extensions")}
                        className="cursor-pointer rounded-[12px] border border-line bg-elevated p-4 text-left shadow-xs transition-all hover:-translate-y-[1px] hover:border-button-line"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] bg-subtle text-ink-strong">
                            <Puzzle className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
                          </span>
                          <Badge variant="neutral">{isEn ? "Extensions" : "扩展"}</Badge>
                        </div>
                        <div className="mt-3 flex items-center justify-between text-[14px] font-semibold text-ink-strong">
                          <span>{isEn ? "Plugin Center" : "插件管理"}</span>
                          <ArrowUpRight className="h-3.5 w-3.5 text-ink-muted" strokeWidth={1.65} aria-hidden="true" />
                        </div>
                        <p className="mt-1 mb-0 text-[12px] leading-relaxed text-ink-muted">
                          {isEn
                            ? "Manage research connectors (MCP), skills, and installed plugins."
                            : "管理科研连接（MCP）、项目技能与已安装的扩展插件。"}
                        </p>
                      </button>
                    </div>
                  </section>

                  <section aria-label={isEn ? "Starter prompts" : "快捷提问"} className="space-y-2.5">
                    <div className="text-[12px] font-semibold text-ink-muted">
                      {isEn ? "Quick Prompts" : "快捷开始"}
                    </div>
                    <div className="grid gap-2.5 sm:grid-cols-3">
                      {starterPrompts.map((prompt, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setDraft(prompt)}
                          className="cursor-pointer rounded-[10px] border border-line bg-canvas p-3 text-left text-[12.5px] leading-relaxed text-ink transition-colors hover:border-accent/40 hover:bg-elevated hover:text-ink-strong"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </section>

                  {sessions.length > 0 && (
                    <section aria-label={isEn ? "Recent sessions" : "最近会话"} className="space-y-2">
                      <div className="text-[12px] font-semibold text-ink-muted">
                        {isEn ? "Recent Conversations" : "继续最近对话"}
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {sessions.slice(0, 4).map((session) => (
                          <button
                            key={session.id}
                            type="button"
                            onClick={() => void openSession(session.id)}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded-[9px] border border-line bg-elevated px-3.5 py-2.5 text-left text-[13px] text-ink transition-colors hover:border-button-line hover:text-ink-strong"
                          >
                            <span className="truncate font-medium">
                              {cleanMessageText(session.topic, true) || session.id}
                            </span>
                            <span className="shrink-0 text-[11px] text-ink-muted">
                              {session.status}
                            </span>
                          </button>
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              ) : (
                <div className="space-y-6">
                  {cleanMessageText(activeSession.topic, true) && (
                    <article className="ml-auto max-w-[84%] rounded-[18px] rounded-br-[4px] border border-line bg-subtle px-4 py-3 text-[14px] leading-relaxed text-ink-strong">
                      {cleanMessageText(activeSession.topic, true)}
                    </article>
                  )}

                  {(activeSession.rounds || []).map((round) => (
                    <div key={round.number} className="space-y-5">
                      {round.note && cleanMessageText(round.note, false) && (
                        <article className="ml-auto max-w-[84%] rounded-[18px] rounded-br-[4px] border border-line bg-subtle px-4 py-3 text-[14px] leading-relaxed text-ink-strong">
                          {cleanMessageText(round.note, false)}
                        </article>
                      )}

                      {(round.turns || []).map((turn, turnIdx) => {
                        const turnKey = `${round.number}-${turn.seat}-${turnIdx}`;
                        const reasoningLines = [
                          ...(turn.thinking ? [turn.thinking] : []),
                          ...(turn.activity || [])
                            .map((item) => item.summary || item.title || item.tool || "")
                            .filter(Boolean),
                        ];

                        return (
                          <article key={turnKey} className="space-y-2.5">
                            <header className="flex items-center justify-between gap-2 text-[12px] text-ink-muted">
                              <div className="flex items-center gap-2">
                                <span className="grid h-5 w-5 place-items-center rounded-[6px] bg-accent-soft font-reading text-[11px] font-bold text-accent">
                                  S
                                </span>
                                <strong className="font-semibold text-ink-strong">
                                  {turn.model_label || turn.model || turn.seat}
                                </strong>
                                {turn.status !== "done" && (
                                  <Badge variant={turn.status === "running" ? "accent" : "warning"}>
                                    {turn.status}
                                  </Badge>
                                )}
                              </div>
                              {turn.text && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => handleCopy(turnKey, turn.text || "")}
                                >
                                  {copiedKey === turnKey ? (
                                    <Check className="h-3.5 w-3.5 text-success" strokeWidth={1.75} aria-hidden="true" />
                                  ) : (
                                    <Copy className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                                  )}
                                  <span>
                                    {copiedKey === turnKey
                                      ? isEn
                                        ? "Copied"
                                        : "已复制"
                                      : isEn
                                        ? "Copy"
                                        : "复制"}
                                  </span>
                                </Button>
                              )}
                            </header>

                            {reasoningLines.length > 0 && (
                              <ReasoningDisclosure
                                summary={
                                  isEn
                                    ? `Reasoning & tool steps (${reasoningLines.length})`
                                    : `思考与检索过程（${reasoningLines.length} 步）`
                                }
                                details={reasoningLines}
                              />
                            )}

                            {turn.error ? (
                              <div className="rounded-[10px] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger">
                                {turn.error}
                              </div>
                            ) : turn.text ? (
                              <ScientificMarkdown content={turn.text} />
                            ) : turn.status === "running" ? (
                              <p className="text-[13px] text-ink-muted">
                                {isEn ? "Generating response…" : "正在思考并生成回复…"}
                              </p>
                            ) : null}
                          </article>
                        );
                      })}
                    </div>
                  ))}

                  <CitationPanel sources={sources} locale={locale} />
                  <div ref={transcriptEndRef} />
                </div>
              )}
            </div>
          </div>

          <FloatingComposer
            value={draft}
            onChange={setDraft}
            onSubmit={() => void handleSend()}
            onCancel={() => void handleCancel()}
            running={running}
            disabled={models.length === 0}
            models={models}
            selectedModel={selectedModel}
            onSelectModel={setSelectedModel}
            autoRetrieve={autoRetrieve}
            onToggleAutoRetrieve={setAutoRetrieve}
            locale={locale}
          />
        </div>
      </div>
    </AppShell>
  );
}
