import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  History,
  Globe,
  Plus,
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
  attachmentKey,
  isGroupSession,
  prepareChatAttachment,
  type ChatAttachment,
  type LabSession,
  type LabSessionSummary,
} from "@/bridge/lab-api";
import { createRoundtableSession, startRoundtable } from "@/bridge/roundtable-api";
import { fetchPaperDetail, type ResearchPaper } from "@/bridge/research-api";
import { navigate, useAppLocation, withModernQuery } from "@/bridge/router";
import {
  fetchProjects,
  getCachedProjects,
  updateStudioSettings,
  type ResearchProject,
} from "@/bridge/studio-api";
import { useModelCatalog } from "@/bridge/model-catalog";
import { CitationPanel } from "@/components/ai/CitationPanel";
import { FloatingComposer, type ModelOption } from "@/components/ai/FloatingComposer";
import { ReasoningDisclosure } from "@/components/ai/ReasoningDisclosure";
import { DiscoverySkillCard } from "@/components/ai/DiscoverySkillCard";
import { ProjectAttachmentDialog } from "@/components/ai/ProjectAttachmentDialog";
import { RoundtableRightPanel, type PanelTab } from "@/components/ai/RoundtableRightPanel";
import type { ChatCommand } from "@/components/ai/FloatingComposer";
import {
  buildPrefilledRoundtableProposal,
  RoundtableToolCard,
  type RoundtableToolProposal,
} from "@/components/ai/RoundtableToolCard";
import { ScientificMarkdown } from "@/components/ai/ScientificMarkdown";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

type ChatCard =
  | { key: number; afterRound: number; kind: "discover"; query: string; project: string }
  | { key: number; afterRound: number; kind: "receipt"; session: LabSession };

function sessionFromQuery(params: URLSearchParams) {
  return params.get("session") || params.get("run") || "";
}

function projectQuery(project: string) {
  return { project, scope: project ? "" : "global" };
}

function replaceLabQuery(values: Record<string, string>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  navigate(url.pathname + url.search + url.hash, { replace: true });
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
  const { pathname, search } = useAppLocation();
  const [tab, setTab] = useState<PanelTab | null>(null);
  const [group, setGroup] = useState<LabSession | null>(null);
  const [cards, setCards] = useState<ChatCard[]>([]);
  const cardSequence = useRef(0);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [attachOpen, setAttachOpen] = useState(false);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [projects, setProjects] = useState<Array<ResearchProject & { conversationGeneration?: number }>>(getCachedProjects);
  const [sessions, setSessions] = useState<LabSessionSummary[]>([]);
  // A standalone roundtable can own the route. Opening a side discussion
  // from history never changes that route or the direct chat's draft.
  const [routeSession, setRouteSession] = useState<LabSession | null>(null);
  const activeSession = routeSession && !isGroupSession(routeSession) ? routeSession : null;
  const { catalog, error: catalogError, loading: loadingModels, refresh: refreshModels } = useModelCatalog();
  const models = useMemo<ModelOption[]>(() => (catalog?.models ?? []).map(m => ({
    id: m.id, label: m.label || m.id,
  })), [catalog]);
  const [chosenModel, setSelectedModel] = useState("");
  const selectedModel = models.find(m => m.id === chosenModel)?.id
    || models.find(m => m.id === catalog?.default_model)?.id || models[0]?.id || "";
  const [paper, setPaper] = useState<ResearchPaper | null>(null);
  const [failedPaperId, setFailedPaperId] = useState("");
  const [draft, setDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [copiedKey, setCopiedKey] = useState("");

  const [roundtableProposal, setRoundtableProposal] = useState<RoundtableToolProposal | null>(null);
  const [launchingRoundtable, setLaunchingRoundtable] = useState(false);


  const params = new URLSearchParams(search);
  const requestedSession = sessionFromQuery(params);
  const requestedGroupPanel = params.get("panel") === "roundtable";
  const loaded = routeSession?.id === requestedSession;
  const openingSession = !!requestedSession && !loaded;
  const activeProjectId = routeSession ? routeSession.project_id || "" : params.get("project") || "";
  const selectedProject = projects.find(p => p.id === activeProjectId);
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

  const refreshSessions = useCallback(async () => {
    const merged = (await fetchConversationHistory()).sort((a, b) =>
      String(b.updated_at || b.created_at || "").localeCompare(
        String(a.updated_at || a.created_at || "")
      )
    );
    setSessions(merged);
    return merged;
  }, []);

  const conversationEpoch = useRef(0);
  const groupRequest = useRef(0);
  const resetConversation = useCallback(() => {
    ++conversationEpoch.current;
    ++groupRequest.current;
    setRouteSession(null);
    setAttachments([]);
    setAttachOpen(false);
    setCards([]);
    setRoundtableProposal(null);
    setDraft("");
    setErrorText("");
    setSubmitting(false);
    setLaunchingRoundtable(false);
    setTab(null);
  }, []);

  const updateGroup = useCallback((fresh: LabSession) => {
    setGroup(prev => prev?.id === fresh.id ? fresh : prev);
    setCards(prev => prev.map(card => card.kind === "receipt" && card.session.id === fresh.id
      ? { ...card, session: fresh } : card));
    setSessions(prev => prev.map(s => s.id === fresh.id ? fresh : s));
  }, []);

  const openGroup = useCallback(async (id: string) => {
    const request = ++groupRequest.current;
    try {
      const fresh = await fetchLabSession(id);
      if (request !== groupRequest.current) return;
      setGroup(fresh);
      setTab("current");
      updateGroup(fresh);
    } catch (err) { if (request === groupRequest.current) setErrorText(err instanceof Error ? err.message : String(err)); }
  }, [updateGroup]);

  useEffect(() => {
    if (loaded || sessionFromQuery(new URLSearchParams(window.location.search)) !== requestedSession) return;
    resetConversation();
    if (!requestedSession) return;
    let current = true;
    void fetchLabSession(requestedSession).then(fresh => {
      const url = new URL(window.location.href);
      if (!current || sessionFromQuery(url.searchParams) !== requestedSession) return;
      if (fresh.id !== requestedSession) throw new Error("Session ID mismatch");
      if (fresh.project && !fresh.project_id) {
        if (!["/lab", "/app/lab"].includes(url.pathname)) return;
        // Re-enter the host's archive route to validate a path-only session.
        url.pathname = "/studio";
        url.searchParams.set("session", fresh.id);
        url.searchParams.delete("run");
        window.location.replace(url.href);
        return;
      }
      if (isGroupSession(fresh) || (!fresh.conversation_mode && requestedGroupPanel)) {
        setGroup(fresh);
        setTab("current");
        setRouteSession({ ...fresh, conversation_mode: "roundtable" });
      } else {
        setRouteSession(fresh);
      }
    }).catch(err => { if (current) setErrorText(String(err.message || err)); });
    return () => { current = false; };
  }, [requestedSession, requestedGroupPanel, loaded, resetConversation]);

  // The shell also reads the URL. Repair a stale scope without reopening the
  // transcript, changing browser history, or replaying a deep-linked tool.
  useEffect(() => {
    if (!loaded || search !== window.location.search) return;
    const params = new URLSearchParams(search);
    if (params.get("project") !== (activeProjectId || null) ||
        (activeProjectId && params.has("scope"))) {
      replaceLabQuery(projectQuery(activeProjectId));
    }
  }, [activeProjectId, loaded, search]);

  const groupId = group?.id || "";
  const groupStatus = group?.status;
  useEffect(() => {
    if (!groupId || groupStatus !== "running") return;
    let live = true;
    let timer: number;
    async function poll() {
      try {
        const fresh = await fetchLabSession(groupId);
        if (!live) return;
        updateGroup(fresh);
        if (fresh.status !== "running") { void refreshSessions().catch(() => {}); return; }
      } catch (err) { if (live) setErrorText(String(err instanceof Error ? err.message : err)); }
      if (live) timer = window.setTimeout(poll, 1500);
    }
    timer = window.setTimeout(poll, 1500);
    return () => { live = false; window.clearTimeout(timer); };
  }, [groupId, groupStatus, refreshSessions, updateGroup]);

  useEffect(() => {
    let active = true;

    void fetchProjects()
      .then((list) => {
        if (active) setProjects(list);
      })
      .catch(() => {}).finally(() => { if (active) setProjectsLoaded(true); });

    void refreshSessions().catch(() => {});

    return () => {
      active = false;
      ++conversationEpoch.current;
      ++groupRequest.current;
    };
  }, [refreshSessions]);

  // Read the live URL so a consumed deep link is not replayed by StrictMode.
  useEffect(() => {
    if (search !== window.location.search || (routeSession?.id || "") !== requestedSession) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("skill") === "discover") {
      if ((activeProjectId && !projectsLoaded) || (waitingForPaper && failedPaperId !== paperId)) return;
      replaceLabQuery({ skill: "" });
      addDiscovery(params.get("query") || params.get("q") || draft || currentPaper?.title || cleanMessageText(activeSession?.topic, true));
    }
    const tool = params.get("tool");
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
  }, [activeProjectId, activeSession, draft, locale, models, search, currentPaper, waitingForPaper, failedPaperId, paperId, requestedSession, routeSession, projectsLoaded]);

  // Poll while running
  const running = submitting || activeSession?.status === "running";
  useEffect(() => {
    if (!activeSession || activeSession.status !== "running") return;
    let current = true;
    const timer = window.setInterval(() => {
      void fetchLabSession(activeSession.id)
        .then((fresh) => {
          if (!current) return;
          setRouteSession(fresh);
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
    const epoch = conversationEpoch.current;
    const request = ++groupRequest.current;
    try {
      const created = await createRoundtableSession({
        topic: config.topic, preset: config.preset, projectId: activeProjectId || undefined,
        conversationGeneration: selectedProject?.conversationGeneration,
        continuous: config.continuous, members: config.seats,
      });
      if (epoch !== conversationEpoch.current) return;
      if (request === groupRequest.current) {
        setGroup(created);
        setTab("current");
      }
      setRoundtableProposal(null);
      const key = ++cardSequence.current;
      setCards(prev => [...prev, { key, afterRound: activeSession?.rounds?.length || 0, kind: "receipt", session: created }]);
      updateGroup(await startRoundtable(created, config, paperContext));
    } catch (err) {
      if (epoch !== conversationEpoch.current) return;
      setErrorText(
        err instanceof Error
          ? err.message
          : isEn
            ? "Could not start roundtable group chat"
            : "无法启动圆桌群聊"
      );
    } finally {
      if (epoch === conversationEpoch.current) setLaunchingRoundtable(false);
      void refreshSessions().catch(() => {});
    }
  }

  const paperContext = currentPaper
    ? [isEn ? "Discussing paper:" : "当前伴读文献：", currentPaper.title || currentPaper.id,
       currentPaper.doi, currentPaper.abstract?.slice(0, 4000)].filter(Boolean).join(" ")
    : "";

  function addDiscovery(topic: string) {
    const key = ++cardSequence.current;
    const query = (topic.trim() || selectedProject?.name || "").slice(0, 350);
    setCards(prev => [...prev, { key, afterRound: activeSession?.rounds?.length || 0, kind: "discover", query, project: activeProjectId }]);
    window.requestAnimationFrame(() => transcriptEndRef.current?.scrollIntoView({ block: "nearest" }));
  }

  function invoke(command: ChatCommand, fromSlash: boolean) {
    const input = draft.trim();
    const consumesSlash = fromSlash && input.startsWith("/");
    const topic = (consumesSlash ? input.replace(/^\/\S*\s*/, "") : input) ||
      cleanMessageText(activeSession?.topic, true) || currentPaper?.title || "";
    if (consumesSlash) setDraft("");
    if (command === "roundtable") openRoundtableToolCard(topic);
    else addDiscovery(topic);
  }

  async function handleSend() {
    const text = draft.trim();
    if (!text || waitingForPaper || openingSession || running) return;
    const command = /^\/(roundtable|discover|圆桌)(?:\s|$)/i.exec(text);
    if (command) {
      invoke(command[1].toLowerCase() === "discover" ? "discover" : "roundtable", true);
      return;
    }
    if (!selectedModel) return;
    setErrorText("");
    setSubmitting(true);
    setDraft("");
    const epoch = conversationEpoch.current;
    let owner = requestedSession;
    const stillCurrent = () => {
      const params = new URLSearchParams(window.location.search);
      return epoch === conversationEpoch.current && pathname === window.location.pathname &&
        sessionFromQuery(params) === owner && (!!owner || (params.get("project") || "") === activeProjectId);
    };

    try {
      const prepared = await Promise.all(attachments.map(item => prepareChatAttachment(item, activeProjectId)));
      if (!stillCurrent()) return;
      const materialIds = prepared.map(item => item.materialId).filter(Boolean);
      const context = [paperContext, ...prepared.map(item => item.context)].filter(Boolean);
      const question = activeSession && (activeSession.topic !== text || activeSession.rounds?.length) ? text : "";
      // The server accepts 12,000 Unicode characters per round. Share the remaining
      // space across selected excerpts without truncating the user's question.
      const perSource = Math.floor((12000 - Array.from(question).length) / Math.max(1, context.length)) - 2;
      if (context.length && perSource < 1) {
        throw new Error(isEn ? "Shorten the message to leave room for sources." : "请缩短消息，为引用资料留出空间。");
      }
      const note = [question, ...context.map(source => Array.from(source).slice(0, perSource).join(""))]
        .filter(Boolean).join("\n\n");
      let target = activeSession;
      if (!target) {
        target = await createLabSession({
          topic: text, model: selectedModel, projectId: activeProjectId || undefined,
          conversationGeneration: selectedProject?.conversationGeneration,
        });
        if (!stillCurrent()) return;
        if ((target.project_id || "") !== activeProjectId || isGroupSession(target)) {
          throw new Error(isEn ? "Conversation scope changed." : "对话范围已变更。");
        }
        owner = target.id;
        setRouteSession(target);
        replaceLabQuery({ session: owner, run: "", panel: "", ...projectQuery(activeProjectId) });
      }
      const updated = await runLabRound(target.id, target.rounds?.length || 0, note || undefined, undefined,
        materialIds.length ? materialIds : undefined);
      if (!stillCurrent()) return;
      setRouteSession(updated);
      setAttachments([]);
      void refreshSessions().catch(() => {});
      transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
    } catch (err) {
      if (!stillCurrent()) return;
      setErrorText(err instanceof Error ? err.message : isEn ? "Request failed" : "发送失败");
      setDraft(text);
    } finally {
      if (epoch === conversationEpoch.current) setSubmitting(false);
    }
  }

  async function handleCancel() {
    if (!activeSession) return;
    const epoch = conversationEpoch.current;
    try {
      const fresh = await cancelLabSession(activeSession.id);
      if (epoch === conversationEpoch.current) setRouteSession(prev => prev?.id === fresh.id ? fresh : prev);
    } catch (err) {
      if (epoch !== conversationEpoch.current) return;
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
    replaceLabQuery({ session: "", run: "", panel: "", skill: "", paper: "", tool: "", ...projectQuery(activeProjectId) });
    resetConversation();
    setGroup(null);
  }

  function openHistorySession(session: LabSessionSummary) {
    if (submitting || launchingRoundtable) return;
    if (isGroupSession(session)) { void openGroup(session.id); return; }
    ++groupRequest.current;
    setErrorText("");
    setTab(null);
    if (activeSession?.id === session.id) return;
    replaceLabQuery({ paper: "", panel: "", run: "", session: session.id, ...projectQuery(session.project_id || "") });
  }

  function renderCards(afterRound: number) {
    return cards.filter(card => card.afterRound === afterRound).map(card => {
      if (card.kind === "discover") return <DiscoverySkillCard key={card.key} initialQuery={card.query}
        scope={card.project} projects={projects} locale={locale} />;
      const session = card.session;
      return <article key={card.key} className="my-3 space-y-1 rounded-xl border border-line bg-canvas p-3">
        <strong className="block text-sm">{session.topic}</strong>
        <p className="text-xs text-ink-muted">{session.seats?.length} {isEn ? "seats" : "个席位"} · {sessionStatusLabel(session.status, locale)}</p>
        <Button size="sm" variant="ghost" onClick={() => void openGroup(session.id)}>
          {isEn ? "View roundtable →" : "查看右侧圆桌讨论 →"}</Button>
      </article>;
    });
  }

  const activeProjectName =
    selectedProject?.name ||
    (activeProjectId || activeSession?.project || (isEn ? "Global workspace" : "全局工作区"));

  return (
    <AppShell
      title={
        activeSession
          ? cleanMessageText(activeSession.topic, true) ||
            (isEn ? "Conversation" : "科研对话")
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
      topbarActions={<label className="flex min-w-0 items-center gap-1 rounded-md border border-line bg-canvas px-2 text-xs">
        <Globe size={14} aria-hidden="true" />
        <select aria-label={isEn ? "Conversation scope" : "对话范围"} value={activeProjectId}
          disabled={!!routeSession || openingSession || submitting || launchingRoundtable}
          className="h-7 max-w-28 truncate bg-transparent text-ink"
          onChange={e => replaceLabQuery(projectQuery(e.target.value))}>
          <option value="">{isEn ? "Global" : "全局"}</option>
          {activeProjectId && !projects.some(p => p.id === activeProjectId) && <option value={activeProjectId}>{activeProjectId}</option>}
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>}
      topbarEndActions={<>
        <Button variant="ghost" size="sm" disabled={submitting || launchingRoundtable} onClick={newConversation}>
          <Plus size={15} />{isEn ? "New conversation" : "新建对话"}</Button>
        <Button variant="ghost" size="sm" aria-pressed={tab !== null}
          onClick={() => setTab(tab ? null : group ? "current" : "history")}>
          <History size={15} />{isEn ? "Conversations & discussions" : "会话与讨论"}
          {group && (group.status === "running" || tab === "current") && <span className="size-1.5 rounded-full bg-success" />}
        </Button>
      </>}
    >
      <div className="relative flex h-full min-h-0">
        <div className="flex min-w-0 flex-1 flex-col bg-canvas">
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
            <div className="mx-auto max-w-[74ch]">
              <div className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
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
              {!loadingModels && (catalogError || models.length === 0) && (
                <div
                  role="status"
                  className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line bg-canvas px-4 py-2.5 text-[13px] text-ink-muted"
                >
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {catalogError || (isEn
                      ? "No active model configured yet. Add a provider or connect Magpie in Settings."
                      : "当前尚未配置可用模型，请先前往设置添加模型服务商或连接 Magpie。")}
                  </span>
                  <Button size="sm" onClick={refreshModels}>{isEn ? "Refresh" : "刷新"}</Button>
                  <a
                    href={withModernQuery("/settings?section=models" + (activeProjectId ? "&project=" + encodeURIComponent(activeProjectId) : ""))}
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

              {!activeSession && !openingSession && !cards.length && !roundtableProposal && (
                <div className="space-y-6 py-8">
                  <div>
                    <h1 className="m-0 font-reading text-[26px] font-semibold tracking-tight text-ink-strong">
                      {isEn ? "AI Assistant" : "AI 助手"}
                    </h1>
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
                          className="cursor-pointer rounded-[10px] border border-line bg-elevated p-3 text-left text-[12.5px] leading-relaxed text-ink transition-colors hover:border-accent/40 hover:bg-subtle hover:text-ink-strong"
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
                            onClick={() => openHistorySession(session)}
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
              )}
              <div className="space-y-6">
                  {activeSession && cleanMessageText(activeSession.topic, true) && (
                    <article className="ml-auto max-w-[84%] rounded-[18px] rounded-br-[4px] border border-line bg-subtle px-4 py-3 text-[14px] leading-relaxed text-ink-strong">
                      {cleanMessageText(activeSession.topic, true)}
                    </article>
                  )}

                  {renderCards(0)}
                  {(activeSession?.rounds || []).map((round, roundIndex) => (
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
                                <span className="grid h-5 w-5 place-items-center rounded-md bg-accent-soft text-xs text-accent">S</span>
                                <strong className="font-semibold text-ink-strong">{turn.model_label || turn.model || turn.seat}</strong>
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
                      {renderCards(roundIndex + 1)}
                    </div>
                  ))}

                  <CitationPanel sources={sources} locale={locale} />
              </div>
              {roundtableProposal && (
                <RoundtableToolCard
                  proposal={roundtableProposal}
                  models={models}
                  locale={locale}
                  launching={launchingRoundtable}
                  disabled={waitingForPaper || openingSession || submitting}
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
            disabled={waitingForPaper || launchingRoundtable || openingSession}
            models={models}
            selectedModel={selectedModel}
            onSelectModel={setSelectedModel}
            onCommand={invoke}
            onAttach={() => setAttachOpen(true)}
            attachments={attachments}
            onRemove={item => setAttachments(prev => prev.filter(a => attachmentKey(a) !== attachmentKey(item)))}
            locale={locale}
          />
        </div>

        {tab && <RoundtableRightPanel tab={tab} setTab={setTab} current={group} sessions={sessions}
          starting={launchingRoundtable} onClose={() => { ++groupRequest.current; setTab(null); }} onOpen={openHistorySession}
          onUpdate={updateGroup} locale={locale} />}
      </div>
      {attachOpen && <ProjectAttachmentDialog projects={projects} scope={activeProjectId} selected={attachments}
        onClose={() => setAttachOpen(false)} onApply={items => { setAttachments(items); setAttachOpen(false); }} locale={locale} />}
    </AppShell>
  );
}
