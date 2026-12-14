import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  History,
  MessageSquare,
  MessageSquarePlus,
  Search,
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
  fetchConversationHistory,
  sessionStatusLabel,
  parseRecordedSources,
  runLabRound,
  type LabSession,
  type LabSessionSummary,
} from "@/bridge/lab-api";
import { createRoundtableSession, startRoundtable } from "@/bridge/roundtable-api";
import { fetchPaperDetail, type ResearchPaper } from "@/bridge/research-api";
import { navigate, useAppLocation } from "@/bridge/router";
import {
  fetchModelCatalog,
  fetchProjects,
  getCachedProjects,
  updateStudioSettings,
  type ResearchProject,
} from "@/bridge/studio-api";
import { CitationPanel } from "@/components/ai/CitationPanel";
import { FloatingComposer, type ModelOption } from "@/components/ai/FloatingComposer";
import { ReasoningDisclosure } from "@/components/ai/ReasoningDisclosure";
import { RoundtableJoinOverlay } from "@/components/ai/RoundtableJoinOverlay";
import {
  buildPrefilledRoundtableProposal,
  RoundtableToolCard,
  SEAT_COLORS,
  type RoundtableToolProposal,
} from "@/components/ai/RoundtableToolCard";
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

function replaceLabQuery(values: Record<string, string>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  navigate(url.pathname + url.search + url.hash, { replace: true });
}

function isGroupSession(session: { seats?: unknown[] } | null | undefined): boolean {
  return Boolean(session?.seats && session.seats.length > 1);
}

function sessionSuggestedRoundtable(session: LabSession | null): boolean {
  if (!session || isGroupSession(session)) return false;
  const lastRound = session.rounds?.[session.rounds.length - 1];
  if (!lastRound) return false;
  return (lastRound.turns || []).some((turn) =>
    (turn.activity || []).some((act) =>
      /roundtable|圆桌/i.test(`${act.tool || ""} ${act.title || ""} ${act.summary || ""}`)
    )
  );
}

export function LabPage() {
  const { theme, readingFont, setTheme, setColorTheme, setReadingFont } = useAppearance({
    persist: true,
  });

  const { locale } = useInterfaceLanguage();
  const { search } = useAppLocation();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);
  const [sessions, setSessions] = useState<LabSessionSummary[]>([]);
  const [activeSession, setActiveSession] = useState<LabSession | null>(null);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [selectedModel, setSelectedModel] = useState("");
  const [paper, setPaper] = useState<ResearchPaper | null>(null);
  const [failedPaperId, setFailedPaperId] = useState("");
  const [draft, setDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [copiedKey, setCopiedKey] = useState("");

  // Inline Roundtable Tool Card + Entrance Animation state
  const [roundtableProposal, setRoundtableProposal] = useState<RoundtableToolProposal | null>(null);
  const [launchingRoundtable, setLaunchingRoundtable] = useState(false);
  const [joiningOverlay, setJoiningOverlay] = useState<RoundtableToolProposal | null>(null);

  const params = new URLSearchParams(search);
  const activeProjectId = activeSession ? activeSession.project_id || "" : params.get("project") || "";
  const paperId = params.get("paper") || "";
  const currentPaper = paperId && paper?.id === paperId ? paper : null;
  const waitingForPaper = Boolean(paperId && !currentPaper);
  useEffect(() => {
    let current = true;
    setPaper(null);
    setFailedPaperId("");
    if (paperId) {
      void fetchPaperDetail(paperId).then((detail) => {
        if (detail.id !== paperId) throw new Error("Paper ID mismatch");
        if (current) setPaper(detail);
      }).catch(() => {
        if (current) setFailedPaperId(paperId);
      });
    }
    return () => { current = false; };
  }, [paperId]);

  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const isEn = locale === "en";

  const modelLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const m of models) map[m.id] = m.label;
    return map;
  }, [models]);

  const refreshSessions = useCallback(async () => {
    const merged = (await fetchConversationHistory()).sort((a, b) =>
      String(b.updated_at || b.created_at || "").localeCompare(
        String(a.updated_at || a.created_at || "")
      )
    );
    setSessions(merged);
    return merged;
  }, []);

  const openRequest = useRef(0);
  const openSession = useCallback(
    async (id: string) => {
      const request = ++openRequest.current;
      setErrorText("");
      setRoundtableProposal(null);
      try {
        const full = await fetchLabSession(id);
        if (request === openRequest.current) setActiveSession(full);
      } catch (err) {
        if (request !== openRequest.current) return;
        setErrorText(
          err instanceof Error ? err.message : isEn ? "Failed to open thread" : "无法读取会话"
        );
      }
    },
    [isEn]
  );

  useEffect(() => {
    let active = true;

    void fetchProjects()
      .then((list) => {
        if (active) setProjects(list);
      })
      .catch(() => {});

    void fetchModelCatalog()
      .then((cat) => {
        if (!active) return;
        const list = (cat.models || []).map((m) => ({
          id: m.id,
          label: m.label || m.id,
        }));
        setModels(list);
        if (list.length > 0) {
          setSelectedModel((prev) => prev || list[0].id);
        }
      })
      .catch(() => {});

    void refreshSessions().catch(() => {});

    const requestedSession = initialQueryParam("session");
    if (requestedSession) {
      void openSession(requestedSession);
    }

    return () => {
      active = false;
    };
  }, [openSession, refreshSessions]);

  // Open inline Roundtable tool card when navigated with ?tool=roundtable
  useEffect(() => {
    const tool = new URLSearchParams(search).get("tool");
    if (tool === "roundtable") {
      replaceLabQuery({ tool: "" });
      setRoundtableProposal(
        buildPrefilledRoundtableProposal({
          contextTopic: activeSession ? cleanMessageText(activeSession.topic, true) : draft,
          projectId: activeProjectId,
          models,
          locale,
        })
      );
    }
  }, [activeProjectId, activeSession, draft, locale, models, search]);

  // Poll while running
  const running = submitting || activeSession?.status === "running";
  useEffect(() => {
    if (!activeSession || activeSession.status !== "running") return;
    let current = true;
    const timer = window.setInterval(() => {
      void fetchLabSession(activeSession.id)
        .then((fresh) => {
          if (!current) return;
          setActiveSession(fresh);
          if (fresh.status !== "running") {
            void refreshSessions().catch(() => {});
            if (sessionSuggestedRoundtable(fresh)) {
              setRoundtableProposal((prev) =>
                prev ??
                buildPrefilledRoundtableProposal({
                  contextTopic: cleanMessageText(fresh.topic, true),
                  prefilledByAI: true,
                  projectId: activeProjectId,
                  models,
                  locale,
                })
              );
            }
          }
        })
        .catch(() => {});
    }, 1500);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [activeProjectId, activeSession, locale, models, refreshSessions]);

  function openRoundtableToolCard(seedTopic?: string) {
    const contextTopic =
      seedTopic ??
      (draft.trim() || (activeSession ? cleanMessageText(activeSession.topic, true) : ""));
    setRoundtableProposal(
      buildPrefilledRoundtableProposal({
        contextTopic,
        projectId: activeProjectId,
        models,
        locale,
      })
    );
    window.setTimeout(() => {
      transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }, 60);
  }

  async function handleLaunchRoundtable(config: RoundtableToolProposal) {
    setErrorText("");
    setLaunchingRoundtable(true);
    setJoiningOverlay(config);

    const minAnimMs = 300 + config.seats.length * 320 + 420;
    const animationDelay = new Promise<void>((resolve) => {
      window.setTimeout(resolve, minAnimMs);
    });

    try {
      const [created] = await Promise.all([
        createRoundtableSession({
          topic: config.topic,
          preset: config.preset,
          projectId: config.projectId || undefined,
          continuous: config.continuous,
          members: config.seats,
        }),
        animationDelay,
      ]);

      setJoiningOverlay(null);
      setRoundtableProposal(null);
      setActiveSession(created);

      // Immediately start Round 1 of the multi-AI group discussion.
      const updated = await startRoundtable(created, config, paperContext);
      setActiveSession(updated);
      void refreshSessions().catch(() => {});
    } catch (err) {
      setJoiningOverlay(null);
      setErrorText(
        err instanceof Error
          ? err.message
          : isEn
            ? "Could not start roundtable group chat"
            : "无法启动圆桌群聊"
      );
    } finally {
      setLaunchingRoundtable(false);
    }
  }

  const paperContext = currentPaper
    ? [isEn ? "Discussing paper:" : "当前伴读文献：", currentPaper.title || currentPaper.id,
       currentPaper.doi, currentPaper.abstract?.slice(0, 4000)].filter(Boolean).join(" ")
    : "";

  async function handleSend() {
    const text = draft.trim();
    if (!text || waitingForPaper || running) return;

    // Slash shortcut inside chat: /roundtable <topic> opens the pre-filled inline tool card.
    if (/^\/(?:roundtable|圆桌)(?:\s+(.*))?$/i.test(text)) {
      const extracted = text.replace(/^\/(?:roundtable|圆桌)\s*/i, "").trim();
      setDraft("");
      openRoundtableToolCard(extracted);
      return;
    }

    if (!selectedModel && !isGroupSession(activeSession)) return;
    setErrorText("");
    setSubmitting(true);
    setDraft("");

    try {
      let target = activeSession;
      if (!target) {
        target = await createLabSession({
          topic: text,
          model: selectedModel,
          projectId: activeProjectId || undefined,
        });
        setActiveSession(target);
        const updated = await runLabRound(target.id, target.rounds?.length ?? 0, paperContext || undefined);
        setActiveSession(updated);
      } else {
        const nextRound = target.rounds?.length ?? 0;
        const updated = await runLabRound(target.id, nextRound, paperContext ? `${text}\n\n${paperContext}` : text);
        setActiveSession(updated);
      }
      void refreshSessions().catch(() => {});
      transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : isEn ? "Request failed" : "发送失败");
      setDraft(text);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel() {
    if (!activeSession) return;
    try {
      await cancelLabSession(activeSession.id);
      const fresh = await fetchLabSession(activeSession.id);
      setActiveSession(fresh);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : isEn ? "Cancel failed" : "停止失败");
    }
  }

  function handleCopy(key: string, text: string) {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? "" : prev)), 1800);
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
    () => parseRecordedSources(activeSession?.materials, activeSession?.project_id, locale),
    [activeSession?.materials, activeSession?.project_id, locale]
  );
  const inGroupChat = isGroupSession(activeSession);

  const filteredSessions = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) =>
      `${cleanMessageText(s.topic, true)} ${s.id}`.toLowerCase().includes(q)
    );
  }, [historyQuery, sessions]);

  const starterPrompts = isEn
    ? [
        "Summarize the theoretical assumptions and main ablation limits of this project's papers.",
        "Compare Flow Matching vs. Diffusion under low-NFE sampling with key equations.",
        "Draft a structured literature note with source-backed claims and open questions.",
      ]
    : [
        "梳理当前研究主题的核心理论假设、关键公式推导与实验结论边界。",
        "对比几种主流方法在少步采样与数值稳定性上的优劣，给出消融实验建议。",
        "帮我整理一份结构化文献精读卡片，包含方法逻辑、核心公式与局限性分析。",
      ];

  function newConversation() {
    ++openRequest.current;
    replaceLabQuery({ session: "", paper: "", tool: "", project: activeProjectId });
    setActiveSession(null);
    setRoundtableProposal(null);
    setDraft("");
    setErrorText("");
    setHistoryOpen(false);
  }

  function openHistorySession(id: string) {
    replaceLabQuery({ paper: "", session: id });
    setDraft("");
    void openSession(id);
  }

  const activeProjectName =
    projects.find((p) => p.id === activeProjectId)?.name ||
    (activeProjectId || activeSession?.project || (isEn ? "Global workspace" : "全局工作区"));

  return (
    <AppShell
      title={
        activeSession
          ? cleanMessageText(activeSession.topic, true) ||
            (inGroupChat ? (isEn ? "Roundtable Group" : "圆桌群聊") : isEn ? "Conversation" : "科研对话")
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
      topbarEndActions={
        <>
          <Button variant="ghost" size="sm" disabled={submitting || launchingRoundtable} onClick={newConversation}>
            <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
            {isEn ? "New Conversation" : "新建对话"}
          </Button>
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
        </>
      }
    >
      <div className="flex h-full min-h-0">
        <div className="flex min-w-0 flex-1 flex-col bg-surface">
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-7">
            <div className="mx-auto max-w-[74ch]">
              <div className="mb-4 flex flex-wrap items-center gap-2 text-[13px] text-ink-muted">
                {activeSession ? (
                  <span>{isEn ? "Scope" : "对话范围"} · {activeProjectName}</span>
                ) : (
                  <label className="inline-flex items-center gap-2">
                    {isEn ? "Conversation scope" : "对话范围"}
                    <select value={activeProjectId}
                      disabled={submitting || launchingRoundtable}
                      onChange={(event) => replaceLabQuery({ project: event.target.value })}
                      className="rounded-md border border-line bg-canvas px-2 py-1 text-ink">
                      <option value="">{isEn ? "Global workspace" : "全局工作区"}</option>
                      {activeProjectId && !projects.some((p) => p.id === activeProjectId) && (
                        <option value={activeProjectId}>{activeProjectId}</option>
                      )}
                      {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                )}
                {paperId && (
                  <div className="inline-flex items-center gap-1 rounded-lg bg-accent-soft px-2 text-accent">
                    <span role="status">{currentPaper
                      ? `${isEn ? "Discussing paper: " : "当前伴读文献："}${currentPaper.title || paperId}`
                      : failedPaperId === paperId
                        ? (isEn ? "Could not load paper" : "无法加载伴读文献")
                        : (isEn ? "Loading paper…" : "正在加载伴读文献…")}</span>
                    <Button variant="ghost" size="icon" aria-label={isEn ? "Dismiss paper" : "移除伴读文献"}
                      onClick={() => replaceLabQuery({ paper: "" })}><X className="h-3.5 w-3.5" /></Button>
                  </div>
                )}
              </div>
              {models.length === 0 && !inGroupChat && (
                <div
                  role="status"
                  className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line bg-canvas px-4 py-2.5 text-[13px] text-ink-muted"
                >
                  <span>
                    {isEn
                      ? "No active model configured yet. Add a provider or connect Magpie in Settings."
                      : "当前尚未配置可用模型，请先前往设置添加模型服务商或链接 Magpie。"}
                  </span>
                  <a
                    href="/settings?section=models"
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
                        ? "Start a conversation below, or invoke the built-in Roundtable tool to assemble a multi-AI group chat."
                        : "在下方直接开始科研对话；需要多视角讨论时，AI 可自动或按需调用圆桌工具拉起多 AI 群聊。"}
                    </p>
                  </div>

                  <section aria-label={isEn ? "Starter prompts" : "快捷提问"} className="space-y-2.5">
                    <div className="text-[12px] font-semibold text-ink-muted">
                      {isEn ? "Quick Start" : "快捷开始"}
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

                  <section
                    aria-label={isEn ? "Built-in Roundtable tool" : "内置圆桌讨论工具"}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-line bg-canvas px-4 py-3"
                  >
                    <div className="flex items-center gap-3">
                      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-accent-soft text-accent">
                        <Users className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
                      </span>
                      <div>
                        <div className="flex items-center gap-2 text-[13.5px] font-semibold text-ink-strong">
                          <span>{isEn ? "Roundtable Tool" : "圆桌讨论工具"}</span>
                          <Badge variant="neutral">{isEn ? "AI Tool" : "对话工具"}</Badge>
                        </div>
                        <p className="mt-0.5 mb-0 text-[12px] text-ink-muted">
                          {isEn
                            ? "Invite multiple AI members to discuss a topic. You can also type /roundtable followed by a topic."
                            : "邀请多位 AI 成员讨论同一议题，也可输入 /圆桌 加上议题。"}
                        </p>
                      </div>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => openRoundtableToolCard()}
                    >
                      <Users className="h-3.5 w-3.5 text-accent" strokeWidth={1.65} aria-hidden="true" />
                      <span>{isEn ? "Configure Roundtable" : "呼出圆桌配置卡片"}</span>
                    </Button>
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
                            onClick={() => openHistorySession(session.id)}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded-[9px] border border-line bg-elevated px-3.5 py-2.5 text-left text-[13px] text-ink transition-colors hover:border-button-line hover:text-ink-strong"
                          >
                            <span className="truncate font-medium">
                              {cleanMessageText(session.topic, true) || session.id}
                            </span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {isGroupSession(session) && (
                                <Badge variant="accent">
                                  {isEn
                                    ? `Group · ${session.seats?.length}`
                                    : `群聊 · ${session.seats?.length} 席`}
                                </Badge>
                              )}
                              <span className="text-[11px] text-ink-muted">{sessionStatusLabel(session.status, locale)}</span>
                            </div>
                          </button>
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              ) : (
                <div className="space-y-6">
                  {inGroupChat && activeSession.seats && (
                    <header className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-line bg-canvas px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="accent">
                          <Users className="h-3 w-3" strokeWidth={1.7} aria-hidden="true" />
                          <span>
                            {isEn
                              ? `Multi-AI Group Chat · ${activeSession.seats.length} members`
                              : `多 AI 圆桌群聊 · ${activeSession.seats.length} 位成员`}
                          </span>
                        </Badge>
                        {activeSession.seats.map((seat, idx) => (
                          <span
                            key={seat.seat + idx}
                            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[11.5px] text-ink"
                          >
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: SEAT_COLORS[idx % SEAT_COLORS.length] }}
                              aria-hidden="true"
                            />
                            <strong className="font-medium text-ink-strong">
                              {seat.label || seat.seat}
                            </strong>
                            <span className="text-ink-muted">
                              {(seat.model && modelLabels[seat.model]) || seat.model || ""}
                            </span>
                          </span>
                        ))}
                      </div>
                    </header>
                  )}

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
                        const seatIndex = Math.max(
                          0,
                          (activeSession.seats || []).findIndex((s) => s.seat === turn.seat)
                        );
                        const seatMeta = activeSession.seats?.[seatIndex];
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
                                {inGroupChat ? (
                                  <span
                                    className="grid h-5 w-5 place-items-center rounded-full text-[10.5px] font-bold text-canvas"
                                    style={{
                                      backgroundColor: SEAT_COLORS[seatIndex % SEAT_COLORS.length],
                                    }}
                                  >
                                    {Array.from(seatMeta?.label || turn.seat)[0] || seatIndex + 1}
                                  </span>
                                ) : (
                                  <span className="grid h-5 w-5 place-items-center rounded-[6px] bg-accent-soft font-reading text-[11px] font-bold text-accent">
                                    S
                                  </span>
                                )}
                                <strong className="font-semibold text-ink-strong">
                                  {inGroupChat && seatMeta?.label
                                    ? `${seatMeta.label} · ${turn.model_label || turn.model || turn.seat}`
                                    : turn.model_label || turn.model || turn.seat}
                                </strong>
                                {turn.status !== "done" && (
                                  <Badge variant={turn.status === "running" ? "accent" : "warning"}>
                                    {sessionStatusLabel(turn.status, locale)}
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
                </div>
              )}

              {roundtableProposal && (
                <RoundtableToolCard
                  proposal={roundtableProposal}
                  models={models}
                  projects={projects}
                  locale={locale}
                  launching={launchingRoundtable}
                  disabled={waitingForPaper || submitting}
                  onDismiss={() => setRoundtableProposal(null)}
                  onLaunch={(cfg) => void handleLaunchRoundtable(cfg)}
                />
              )}

              <div ref={transcriptEndRef} />
            </div>
          </div>

          <FloatingComposer
            value={draft}
            onChange={setDraft}
            onSubmit={() => void handleSend()}
            onCancel={() => void handleCancel()}
            running={running}
            disabled={waitingForPaper || launchingRoundtable || (models.length === 0 && !inGroupChat)}
            models={models}
            selectedModel={selectedModel}
            onSelectModel={setSelectedModel}
            groupSeatCount={activeSession?.seats?.length ?? 0}
            onInvokeRoundtable={() => openRoundtableToolCard()}
            placeholder={
              inGroupChat
                ? isEn
                  ? "Send a follow-up prompt to all AI members in this roundtable group…"
                  : "向本群聊全体 AI 成员发送追问或下一轮指示…"
                : undefined
            }
            locale={locale}
          />
        </div>

        {/* Right-side Conversation Manager Drawer */}
        {historyOpen && (
          <aside
            aria-label={isEn ? "Conversations" : "对话历史"}
            className="flex w-[264px] shrink-0 flex-col border-l border-line bg-canvas"
          >
            <div className="flex items-center justify-between border-b border-line px-3 py-2.5">
              <strong className="text-[12.5px] font-semibold text-ink-strong">
                {isEn ? "Conversations" : "对话管理"}
              </strong>
              <div className="flex items-center gap-1">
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

            <div className="border-b border-line p-2">
              <label className="relative flex items-center">
                <Search
                  className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-ink-muted"
                  strokeWidth={1.65}
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={historyQuery}
                  onChange={(e) => setHistoryQuery(e.target.value)}
                  placeholder={isEn ? "Search conversations…" : "搜索对话或群聊…"}
                  aria-label={isEn ? "Search conversations" : "搜索对话"}
                  className="h-7 w-full rounded-[6px] border border-line bg-surface pr-2.5 pl-7 text-[12px] text-ink-strong outline-none focus:border-accent"
                />
              </label>
            </div>

            <div className="flex-1 space-y-1 overflow-y-auto p-2">
              {filteredSessions.length === 0 ? (
                <p className="px-2 py-4 text-[12px] text-ink-muted">
                  {isEn ? "No saved conversations yet." : "暂无历史对话。"}
                </p>
              ) : (
                filteredSessions.map((session) => {
                  const selected = activeSession?.id === session.id;
                  const title = cleanMessageText(session.topic, true) || session.id;
                  const group = isGroupSession(session);
                  return (
                    <button
                      key={session.id}
                      type="button"
                      onClick={() => openHistorySession(session.id)}
                      className={cn(
                        "w-full cursor-pointer rounded-[7px] px-2.5 py-2 text-left transition-colors",
                        selected
                          ? "bg-elevated text-ink-strong shadow-xs"
                          : "text-ink hover:bg-hover"
                      )}
                    >
                      <div className="flex items-center gap-1.5">
                        {group ? (
                          <Users className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.65} aria-hidden="true" />
                        ) : (
                          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-ink-muted" strokeWidth={1.65} aria-hidden="true" />
                        )}
                        <span className="truncate text-[13px] font-medium">{title}</span>
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[11px] text-ink-muted tabular-nums">
                        <span>
                          {group
                            ? isEn
                              ? `Group · ${session.seats?.length} AI`
                              : `圆桌群聊 · ${session.seats?.length} 席`
                            : isEn
                              ? "Direct chat"
                              : "单人对话"}
                        </span>
                        <span>{sessionStatusLabel(session.status, locale)}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>
        )}
      </div>

      <RoundtableJoinOverlay
        open={Boolean(joiningOverlay)}
        topic={joiningOverlay?.topic || ""}
        seats={joiningOverlay?.seats || []}
        modelLabels={modelLabels}
        locale={locale}
      />
    </AppShell>
  );
}
