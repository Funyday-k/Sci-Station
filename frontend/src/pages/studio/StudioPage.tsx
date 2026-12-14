import { useCallback, useEffect, useState } from "react";
import {
  ArrowUp,
  History,
  MessageSquare,
  Plus,
  Sparkles,
  Square,
  Trash2,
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
  fetchLabSession,
  runLabRound,
  type LabSession,
  type LabSessionSummary,
} from "@/bridge/lab-api";
import {
  createRoundtableSession,
  fetchRoundtableSessions,
  type RoundtableMemberDraft,
} from "@/bridge/roundtable-api";
import {
  fetchModelCatalog,
  fetchProjects,
  getCachedProjects,
  updateStudioSettings,
  type ResearchProject,
} from "@/bridge/studio-api";
import type { ModelOption } from "@/components/ai/FloatingComposer";
import { ReasoningDisclosure } from "@/components/ai/ReasoningDisclosure";
import { ScientificMarkdown } from "@/components/ai/ScientificMarkdown";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/cn";

const PRESETS = [
  { id: "seminar", zh: "学术研讨", en: "Seminar", descZh: "多视角拆解假设与证据链", descEn: "Explore hypotheses from complementary angles" },
  { id: "debate", zh: "批判辩论", en: "Debate", descZh: "正反交锋检验论证薄弱点", descEn: "Stress-test claims with structured opposition" },
  { id: "review", zh: "模拟审稿", en: "Mock Review", descZh: "对标高水平期刊审稿维度", descEn: "Rigorous peer-review critique before submission" },
  { id: "work", zh: "协作攻关", en: "Synthesis", descZh: "收敛方案并形成可执行计划", descEn: "Converge on concrete action plans" },
] as const;

const SEAT_DOT_COLORS = [
  "var(--seat-blue)",
  "var(--seat-green)",
  "var(--seat-amber)",
  "var(--seat-rose)",
];

export function StudioPage() {
  const { theme, readingFont, setTheme, setColorTheme, setReadingFont } = useAppearance({
    persist: true,
  });

  const { locale } = useInterfaceLanguage();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);
  const [sessions, setSessions] = useState<LabSessionSummary[]>([]);
  const [activeRoom, setActiveRoom] = useState<LabSession | null>(null);
  const [models, setModels] = useState<ModelOption[]>([]);

  // Setup state
  const [topic, setTopic] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [preset, setPreset] = useState<string>("seminar");
  const [continuous, setContinuous] = useState(false);
  const [seats, setSeats] = useState<RoundtableMemberDraft[]>([
    { seat: "seat-1", label: "主讲席位", model: "" },
    { seat: "seat-2", label: "评审席位", model: "" },
  ]);

  // Live room state
  const [followUp, setFollowUp] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState("");

  const isEn = locale === "en";

  const refreshSessions = useCallback(async () => {
    const list = await fetchRoundtableSessions();
    setSessions(list);
    return list;
  }, []);

  useEffect(() => {
    let active = true;
    void fetchProjects()
      .then((list) => {
        if (active) setProjects(list);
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
          setSeats((prev) =>
            prev.map((s, idx) => ({
              ...s,
              model: s.model || opts[idx % opts.length].id,
            }))
          );
        }
      })
      .catch(() => {});

    void refreshSessions().catch(() => {});
    return () => {
      active = false;
    };
  }, [refreshSessions]);

  useEffect(() => {
    if (!activeRoom || activeRoom.status !== "running") return;
    const id = activeRoom.id;
    const timer = window.setInterval(() => {
      void fetchLabSession(id)
        .then((next) => {
          setActiveRoom(next);
          if (next.status !== "running") void refreshSessions();
        })
        .catch(() => {});
    }, 1300);
    return () => window.clearInterval(timer);
  }, [activeRoom, refreshSessions]);

  const running = busy || activeRoom?.status === "running";

  async function openRoom(id: string) {
    setErrorText("");
    try {
      const room = await fetchLabSession(id);
      setActiveRoom(room);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : isEn ? "Failed to open roundtable" : "无法打开圆桌");
    }
  }

  async function handleStartRoundtable(event: React.FormEvent) {
    event.preventDefault();
    if (!topic.trim() || seats.length < 2 || seats.some((s) => !s.model)) return;
    setBusy(true);
    setErrorText("");
    try {
      const created = await createRoundtableSession({
        topic: topic.trim(),
        preset,
        projectId: selectedProjectId || undefined,
        members: seats,
        continuous,
      });
      setActiveRoom(created);
      const started = await runLabRound(created.id, created.rounds?.length ?? 0);
      setActiveRoom(started);
      void refreshSessions();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : isEn ? "Failed to start roundtable" : "启动圆桌失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleNextRound() {
    if (!activeRoom || running) return;
    setBusy(true);
    setErrorText("");
    try {
      const updated = await runLabRound(
        activeRoom.id,
        activeRoom.rounds?.length ?? 0,
        followUp.trim() || undefined
      );
      setActiveRoom(updated);
      setFollowUp("");
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : isEn ? "Failed to advance round" : "推进轮次失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleStop() {
    if (!activeRoom) return;
    try {
      await cancelLabSession(activeRoom.id);
      setActiveRoom(await fetchLabSession(activeRoom.id));
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : isEn ? "Stop failed" : "停止失败");
    }
  }

  function addSeat() {
    if (seats.length >= 4) return;
    const nextIdx = seats.length + 1;
    setSeats((prev) => [
      ...prev,
      {
        seat: `seat-${nextIdx}`,
        label: isEn ? `Seat ${nextIdx}` : `席位 ${nextIdx}`,
        model: models[0]?.id || "",
      },
    ]);
  }

  function removeSeat(index: number) {
    if (seats.length <= 2) return;
    setSeats((prev) => prev.filter((_, idx) => idx !== index));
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

  return (
    <AppShell
      title={activeRoom ? cleanMessageText(activeRoom.topic, true) : isEn ? "Roundtable Plugin" : "圆桌插件"}
      breadcrumbParent={isEn ? "AI Assistant" : "AI 助手"}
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
            onClick={() => setHistoryOpen((open) => !open)}
          >
            <History className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
            <span>{isEn ? "Sessions" : "圆桌历史"}</span>
          </Button>

          <div className="inline-flex shrink-0 rounded-[8px] border border-line bg-subtle p-0.5 whitespace-nowrap">
            <a
              href="/lab"
              className="inline-flex shrink-0 items-center gap-1 rounded-[6px] px-2.5 py-1 text-[12px] font-medium text-ink-muted whitespace-nowrap no-underline hover:text-ink-strong"
            >
              <Sparkles className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Launcher" : "启动页"}</span>
            </a>
            <a
              href="/lab"
              className="inline-flex shrink-0 items-center gap-1 rounded-[6px] px-2.5 py-1 text-[12px] font-medium text-ink-muted whitespace-nowrap no-underline hover:text-ink-strong"
            >
              <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Chat" : "单人对话"}</span>
            </a>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-[6px] bg-elevated px-2.5 py-1 text-[12px] font-medium text-ink-strong whitespace-nowrap shadow-xs">
              <Users className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Roundtable Plugin" : "圆桌插件"}</span>
            </span>
          </div>
        </div>
      }
    >
      <div className="flex h-full min-h-0">
        {historyOpen && (
          <aside
            aria-label={isEn ? "Roundtable sessions" : "圆桌历史"}
            className="flex w-[240px] shrink-0 flex-col border-r border-line bg-canvas"
          >
            <div className="flex items-center justify-between border-b border-line px-3 py-2.5">
              <strong className="text-[12.5px] font-semibold text-ink-strong">
                {isEn ? "Roundtable History" : "圆桌历史"}
              </strong>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={isEn ? "New roundtable" : "新建圆桌"}
                  onClick={() => setActiveRoom(null)}
                >
                  <Plus className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={isEn ? "Close history" : "收起圆桌历史"}
                  onClick={() => setHistoryOpen(false)}
                >
                  <X className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
                </Button>
              </div>
            </div>

            <div className="flex-1 space-y-1 overflow-y-auto p-2">
              {sessions.length === 0 ? (
                <p className="px-2 py-4 text-[12px] text-ink-muted">
                  {isEn ? "No roundtable sessions yet." : "暂无历史圆桌。"}
                </p>
              ) : (
                sessions.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void openRoom(item.id)}
                    className={cn(
                      "w-full cursor-pointer rounded-[7px] px-2.5 py-2 text-left transition-colors",
                      activeRoom?.id === item.id
                        ? "bg-elevated text-ink-strong shadow-xs"
                        : "text-ink hover:bg-hover"
                    )}
                  >
                    <div className="truncate text-[13px] font-medium">
                      {cleanMessageText(item.topic, true) || item.id}
                    </div>
                    <div className="mt-0.5 text-[11px] text-ink-muted">
                      {item.seats?.length ?? 0} {isEn ? "seats" : "席"} · {item.status}
                    </div>
                  </button>
                ))
              )}
            </div>
          </aside>
        )}

        <div className="flex min-w-0 flex-1 flex-col bg-surface">
          {!activeRoom ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-8 py-7">
              <form
                onSubmit={(e) => void handleStartRoundtable(e)}
                className="mx-auto max-w-[820px] space-y-6"
              >
                <header>
                  <div className="mb-2 flex items-center gap-2">
                    <Badge variant="accent">{isEn ? "AI Assistant Plugin" : "AI 助手内置插件"}</Badge>
                  </div>
                  <h1 className="m-0 font-reading text-[26px] font-semibold tracking-tight text-ink-strong">
                    {isEn ? "Roundtable Discussion" : "圆桌讨论"}
                  </h1>
                  <p className="mt-1 mb-0 text-[13.5px] text-ink-muted">
                    {isEn
                      ? "Coordinate multiple models around one topic, method preset, and shared project evidence."
                      : "围绕同一议题编排多模型席位，对比论证、交叉质询并沉淀结论。"}
                  </p>
                </header>

                {errorText && (
                  <div
                    role="alert"
                    className="rounded-[10px] border border-danger/30 bg-danger-soft px-4 py-2.5 text-[13px] text-danger"
                  >
                    {errorText}
                  </div>
                )}

                <Card>
                  <div className="grid gap-4 sm:grid-cols-[1.6fr_1fr]">
                    <label className="block space-y-1.5 text-[12.5px] font-medium text-ink-muted">
                      <span>{isEn ? "Discussion topic" : "讨论议题"}</span>
                      <textarea
                        rows={2}
                        required
                        value={topic}
                        onChange={(e) => setTopic(e.target.value)}
                        placeholder={
                          isEn
                            ? "e.g. Evaluate whether OT-CFM improves molecular conformation validity under NFE=15"
                            : "例如：评估 OT-CFM 在 NFE=15 少步采样下是否能稳定降低分子构象键长违例率"
                        }
                        className="w-full resize-none rounded-[8px] border border-control-line bg-surface p-2.5 text-[13.5px] text-ink-strong"
                      />
                    </label>

                    <label className="block space-y-1.5 text-[12.5px] font-medium text-ink-muted">
                      <span>{isEn ? "Project scope (optional)" : "关联项目（可选）"}</span>
                      <select
                        value={selectedProjectId}
                        onChange={(e) => setSelectedProjectId(e.target.value)}
                        className="h-9 w-full rounded-[6px] border border-control-line bg-surface px-2.5 text-[13px] text-ink-strong"
                      >
                        <option value="">{isEn ? "Global workspace" : "不关联特定项目（全局）"}</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="mt-5 border-t border-line pt-4">
                    <div className="mb-2.5 text-[12.5px] font-semibold text-ink-strong">
                      {isEn ? "Discussion method & round mode" : "讨论方法与轮次模式"}
                    </div>
                    <div className="grid gap-2.5 sm:grid-cols-4">
                      {PRESETS.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={preset === item.id}
                          onClick={() => setPreset(item.id)}
                          className={cn(
                            "cursor-pointer rounded-[9px] border p-3 text-left transition-all",
                            preset === item.id
                              ? "border-accent bg-accent-soft/60 text-ink-strong"
                              : "border-line bg-surface text-ink hover:border-button-line"
                          )}
                        >
                          <div className="text-[13px] font-semibold">
                            {isEn ? item.en : item.zh}
                          </div>
                          <div className="mt-1 text-[11.5px] leading-snug text-ink-muted">
                            {isEn ? item.descEn : item.descZh}
                          </div>
                        </button>
                      ))}
                    </div>

                    <div className="mt-4 flex flex-wrap items-center gap-5 text-[13px]">
                      <label className="inline-flex cursor-pointer items-center gap-2 whitespace-nowrap text-ink">
                        <input
                          type="radio"
                          name="modern-round-mode"
                          checked={!continuous}
                          onChange={() => setContinuous(false)}
                        />
                        <span>{isEn ? "Standard rounds" : "标准轮次"}</span>
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-2 whitespace-nowrap text-ink">
                        <input
                          type="radio"
                          name="modern-round-mode"
                          checked={continuous}
                          onChange={() => setContinuous(true)}
                        />
                        <span>{isEn ? "Continuous progress" : "持续推进"}</span>
                      </label>
                    </div>
                  </div>
                </Card>

                <Card>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <CardTitle>{isEn ? "Participant Seats" : "参会席位"}</CardTitle>
                      <CardDescription>
                        {isEn
                          ? "Assign 2–4 seats with independent models."
                          : "为圆桌配置 2–4 个独立发言席位与对应模型。"}
                      </CardDescription>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={seats.length >= 4}
                      onClick={addSeat}
                    >
                      <Plus className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
                      <span>{isEn ? "Add Seat" : "添加席位"}</span>
                    </Button>
                  </div>

                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    {seats.map((seat, idx) => (
                      <div
                        key={seat.seat}
                        className="flex flex-col gap-2 rounded-[9px] border border-line bg-surface p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className="h-2.5 w-2.5 rounded-full"
                              style={{ backgroundColor: SEAT_DOT_COLORS[idx % SEAT_DOT_COLORS.length] }}
                            />
                            <input
                              type="text"
                              value={seat.label}
                              aria-label={`${isEn ? "Seat label" : "席位名称"} ${idx + 1}`}
                              onChange={(e) =>
                                setSeats((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, label: e.target.value } : item
                                  )
                                )
                              }
                              className="w-32 border-0 bg-transparent text-[13px] font-semibold text-ink-strong outline-none"
                            />
                          </div>
                          {seats.length > 2 && (
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={isEn ? "Remove seat" : "移除席位"}
                              onClick={() => removeSeat(idx)}
                            >
                              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                            </Button>
                          )}
                        </div>

                        <select
                          value={seat.model}
                          aria-label={`${isEn ? "Seat model" : "席位模型"} ${idx + 1}`}
                          onChange={(e) =>
                            setSeats((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, model: e.target.value } : item
                              )
                            )
                          }
                          className="h-8 w-full rounded-[6px] border border-line bg-elevated px-2 text-[12.5px] text-ink-strong"
                        >
                          {models.length === 0 ? (
                            <option value="">{isEn ? "No models configured" : "请先配置可用模型"}</option>
                          ) : (
                            models.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.label}
                              </option>
                            ))
                          )}
                        </select>
                      </div>
                    ))}
                  </div>

                  <div className="mt-5 flex items-center justify-end border-t border-line pt-4">
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={running || !topic.trim() || models.length === 0}
                    >
                      {isEn ? "Confirm & Start Roundtable" : "确认并开始圆桌"}
                    </Button>
                  </div>
                </Card>
              </form>
            </div>
          ) : (
            <>
              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-7">
                <div className="mx-auto max-w-[78ch] space-y-6">
                  <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-4">
                    <div>
                      <h1 className="m-0 font-reading text-[22px] font-semibold text-ink-strong">
                        {cleanMessageText(activeRoom.topic, true)}
                      </h1>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        {(activeRoom.seats || []).map((s, idx) => (
                          <Badge key={s.seat} variant="neutral">
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: SEAT_DOT_COLORS[idx % SEAT_DOT_COLORS.length] }}
                            />
                            <span>{s.label || s.seat}</span>
                          </Badge>
                        ))}
                      </div>
                    </div>
                    <Button variant="secondary" size="sm" onClick={() => setActiveRoom(null)}>
                      {isEn ? "New Roundtable" : "新建圆桌"}
                    </Button>
                  </header>

                  {(activeRoom.rounds || []).map((round) => (
                    <section key={round.number} className="space-y-4">
                      <div className="flex items-center gap-2 text-[12px] font-semibold text-ink-muted">
                        <Badge variant="accent">
                          {isEn ? `Round ${round.number}` : `第 ${round.number} 轮`}
                        </Badge>
                        {round.note && <span>{round.note}</span>}
                      </div>

                      {(round.turns || []).map((turn, idx) => (
                        <Card key={`${round.number}-${turn.seat}-${idx}`} className="bg-elevated">
                          <div className="mb-2.5 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span
                                className="h-2.5 w-2.5 rounded-full"
                                style={{ backgroundColor: SEAT_DOT_COLORS[idx % SEAT_DOT_COLORS.length] }}
                              />
                              <strong className="text-[13.5px] font-semibold text-ink-strong">
                                {turn.model_label || turn.model || turn.seat}
                              </strong>
                            </div>
                            <Badge variant={turn.status === "done" ? "success" : "accent"}>
                              {turn.status}
                            </Badge>
                          </div>

                          {turn.thinking && (
                            <ReasoningDisclosure
                              summary={isEn ? "Seat reasoning" : "席位思考过程"}
                              details={[turn.thinking]}
                            />
                          )}

                          {turn.error ? (
                            <p className="m-0 text-[13px] text-danger">{turn.error}</p>
                          ) : (
                            <ScientificMarkdown content={turn.text || ""} />
                          )}
                        </Card>
                      ))}
                    </section>
                  ))}
                </div>
              </div>

              <div className="shrink-0 border-t border-line bg-surface px-6 py-3.5">
                <div className="mx-auto flex max-w-[78ch] items-center gap-2">
                  <input
                    type="text"
                    value={followUp}
                    disabled={running}
                    onChange={(e) => setFollowUp(e.target.value)}
                    placeholder={
                      isEn
                        ? "Optional host steering note for the next round…"
                        : "可选：输入主持人引导意见，然后推进下一轮讨论…"
                    }
                    className="h-9 flex-1 rounded-[10px] border border-line bg-elevated px-3.5 text-[13.5px] text-ink-strong outline-none focus:border-accent"
                  />
                  {running ? (
                    <Button variant="danger" onClick={() => void handleStop()}>
                      <Square className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                      <span>{isEn ? "Stop" : "停止"}</span>
                    </Button>
                  ) : (
                    <Button variant="primary" onClick={() => void handleNextRound()}>
                      <ArrowUp className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                      <span>{isEn ? "Next Round" : "推进一轮"}</span>
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </AppShell>
  );
}
