import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Globe,
  Paperclip,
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
  ATTACHMENT_MARKER,
  cancelLabSession,
  changeChatModel,
  cleanMessageText,
  createLabSession,
  fetchLabSession,
  fetchConversationHistory,
  sessionStatusLabel,
  parseRecordedSources,
  roundFileNames,
  runLabRound,
  attachmentKey,
  checkAttachmentScopes,
  fileKey,
  isGroupSession,
  MAX_ATTACHMENTS,
  MAX_MATERIAL_BYTES,
  prepareChatAttachment,
  uploadLabMaterial,
  type ChatAttachment,
  type LabRound,
  type LabSession,
  type LabSessionSummary,
} from "@/bridge/lab-api";
import { createRoundtableSession, startRoundtable, planRoundtable, prepareRoundtableMaterials } from "@/bridge/roundtable-api";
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
import { ConversationSplit } from "@/components/ai/ConversationSplit";
import { ConversationHistory } from "@/components/ai/ConversationHistory";
import { RoundtableIcon } from "@/components/ai/RoundtableIcon";
import { ModelLogo } from "@/components/ai/ModelLogo";
import { latestQuestion, questionText, linkedTo, organizerContext, sharedBackground, statements } from "./linked-discussions";
import { RoundtableRightPanel, type RoundtableDraftMeta } from "@/components/ai/RoundtableRightPanel";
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
import { DiscardChangesDialog, useUnsavedChanges } from "@/components/ui/unsaved-changes";

type ChatCard = { key: number; afterRound: number; query: string; project: string };
type SubmittedRun = { id: string; round: number; requestId: string; response: Promise<LabSession> };
type ChatSubmission = { draft: string; controller: AbortController; run?: SubmittedRun; stopping?: boolean };

function sessionFromQuery(params: URLSearchParams) {
  return params.get("session") || params.get("run") || "";
}

// The chat owns conversation switching and route normalization. Other
// workspaces unmount it, including a document load for secure settings.
function staysInChat(route: string) {
  return /^\/(?:app\/)?lab(?:[?#]|$)/.test(route);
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

export function LabPage() {
  const { theme, readingFont, setTheme, setColorTheme, setReadingFont } = useAppearance({
    persist: true,
  });

  const { locale } = useInterfaceLanguage();
  const { pathname, search } = useAppLocation();
  const [expandKey, setExpandKey] = useState(0);
  const [side, setSide] = useState<"chat" | "group">("chat");
  const [focusTurn, setFocusTurn] = useState("");
  const [groupMeta, setGroupMeta] = useState<Record<string, RoundtableDraftMeta>>({});
  const [groupDrafts, setGroupDrafts] = useState<Record<string, string>>({});
  const [snapshots, setSnapshots] = useState<Record<string, LabSession>>({});
  const launch = useRef<{ proposal: RoundtableToolProposal; fingerprint: string; files: File[]; requestId: string; ids: string[] } | null>(null);
  const [group, setGroup] = useState<LabSession | null>(null);
  const launchController = useRef<AbortController | null>(null);
  const [cards, setCards] = useState<ChatCard[]>([]);
  const cardSequence = useRef(0);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [externalFiles, setExternalFiles] = useState<File[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const filePickerOwner = useRef<number | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [projects, setProjects] = useState<ResearchProject[]>(getCachedProjects);
  const [sessions, setSessions] = useState<LabSessionSummary[]>([]);
  // History can show a comparison beside a chat without replacing its draft.
  // A workspace search outside the current scope opens the destination's route.
  const [routeSession, setRouteSession] = useState<LabSession | null>(null);
  const activeSession = routeSession && !isGroupSession(routeSession) ? routeSession : null;
  const { catalog, error: catalogError, loading: loadingModels, refresh: refreshModels } = useModelCatalog();
  const models = useMemo<ModelOption[]>(() => (catalog?.models ?? []).map(m => ({
    ...m, label: m.label || m.id,
  })), [catalog]);
  const [chosenModel, setSelectedModel] = useState("");
  const [changingModel, setChangingModel] = useState(false);
  const seat = activeSession?.seats?.[0];
  const defaultModel = models.find(m => m.id === chosenModel)?.id
    || models.find(m => m.id === catalog?.default_model)?.id || models[0]?.id || "";
  const selectedModel = seat?.model ? models.find(m => m.id === seat.model)?.id || "" : defaultModel;
  const planningModels = useMemo(() => [...models].sort((a, b) =>
    Number(b.id === selectedModel) - Number(a.id === selectedModel)), [models, selectedModel]);
  const [paper, setPaper] = useState<ResearchPaper | null>(null);
  const [failedPaperId, setFailedPaperId] = useState("");
  const params = new URLSearchParams(search);
  const requestedSession = sessionFromQuery(params);
  const draftProject = requestedSession ? "" : params.get("project") || "";
  // New conversations have no session yet. Give each scope a separate text
  // draft while leaving file selections tied to the live conversation.
  const [chatDrafts, setChatDrafts] = useState<Record<string, string>>({});
  const draftKey = requestedSession ? "session:" + requestedSession : "new:" + draftProject;
  const draft = chatDrafts[draftKey] ?? "";
  function setDraft(value: string, key = draftKey) {
    setChatDrafts(current => {
      const updated = { ...current };
      if (value) updated[key] = value;
      else delete updated[key];
      return updated;
    });
  }
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [copiedKey, setCopiedKey] = useState("");

  const [roundtableProposal, setRoundtableProposal] = useState<RoundtableToolProposal | null>(null);
  const [roundtableDirty, setRoundtableDirty] = useState(false);
  // Freeze the approved sharing policy for retries, including creation of a
  // previously empty organizer, which must not change the material digest.
  const proposalBackground = useMemo(() => roundtableProposal ? sharedBackground(activeSession) : "", [roundtableProposal]);
  const [launchingRoundtable, setLaunchingRoundtable] = useState(false);
  const unsent = Object.values(groupDrafts).some(value => value.trim()) ||
    Object.values(chatDrafts).some(value => value.trim()) ||
    (!!roundtableProposal && roundtableDirty && !launchingRoundtable) ||
    (!submitting && !launchingRoundtable && (attachments.length > 0 || externalFiles.length > 0));
  const {confirmLeave, cancelLeave} = useUnsavedChanges(unsent, false, staysInChat);


  const requestedChild = params.get("roundtable") || "";
  const requestedGroupPanel = params.get("panel") === "roundtable";
  const loaded = routeSession?.id === requestedSession;
  const openingSession = !!requestedSession && !loaded;
  const activeProjectId = routeSession ? routeSession.project_id || "" : params.get("project") || "";
  const selectedProject = projects.find(p => p.id === activeProjectId);
  const paperId = params.get("paper") || "";
  const currentPaper = paperId && paper?.id === paperId ? paper : null;
  const waitingForPaper = Boolean(paperId && !currentPaper);
  useEffect(() => {
    const picker = fileInput.current;
    const cancel = () => { filePickerOwner.current = null; };
    picker?.addEventListener("cancel", cancel);
    return () => picker?.removeEventListener("cancel", cancel);
  }, [requestedSession, activeProjectId]);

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

  const historyRequest = useRef(0);
  const refreshSessions = useCallback(async () => {
    const request = ++historyRequest.current;
    const merged = (await fetchConversationHistory()).sort((a, b) =>
      String(b.updated_at || b.created_at || "").localeCompare(
        String(a.updated_at || a.created_at || "")
      )
    );
    if (request === historyRequest.current) setSessions(merged);
    return merged;
  }, []);

  const conversationEpoch = useRef(0);
  const pendingSend = useRef<ChatSubmission | null>(null);
  const lastRun = useRef<Pick<SubmittedRun, "id" | "round" | "requestId"> | null>(null);
  const groupRequest = useRef(0);
  const resetConversation = useCallback(() => {
    ++conversationEpoch.current;
    ++groupRequest.current;
    pendingSend.current?.controller.abort();
    pendingSend.current = null;
    lastRun.current = null;
    filePickerOwner.current = null;
    setRouteSession(null);
    setAttachments([]);
    setExternalFiles([]);
    setAttachOpen(false);
    setCards([]);
    setRoundtableProposal(null);
    setErrorText("");
    setSubmitting(false);
    setChangingModel(false);
    setLaunchingRoundtable(false);
    setGroup(null);
    setFocusTurn("");
    setSide("chat");
    launch.current = null;
    launchController.current?.abort();
  }, []);

  const discussionRevision = useRef(new Map<string, number>());
  const updateGroup = useCallback((fresh: LabSession) => {
    const revisions = discussionRevision.current;
    revisions.set(fresh.id, (revisions.get(fresh.id) || 0) + 1);
    setGroup(prev => prev?.id === fresh.id ? fresh : prev);
    setSnapshots(prev => ({ ...prev, [fresh.id]: fresh }));
    setSessions(prev => prev.some(s => s.id === fresh.id)
      ? prev.map(s => s.id === fresh.id ? fresh : s) : [fresh, ...prev]);
  }, []);

  function showGroup(fresh: LabSession, turn = "") {
    setFocusTurn(turn);
    setSide("group");
    setExpandKey(key => key + 1);
    setGroup(fresh);
    updateGroup(fresh);
    if (turn) window.requestAnimationFrame(() => document.getElementById(turn)?.scrollIntoView({ block: "center" }));
  }

  async function openGroup(id: string, turn = "", fromSearch = false) {
    const request = ++groupRequest.current;
    try {
      const fresh = await fetchLabSession(id);
      if (request !== groupRequest.current) return;
      if (fresh.id !== id || !isGroupSession(fresh)) throw new Error("Invalid roundtable");
      if (fresh.project && !fresh.project_id) {
        window.location.assign(withModernQuery("/studio?session=" + encodeURIComponent(id)));
        return;
      }
      if (!fresh.parent_session_id && ((!activeSession && routeSession?.id !== id) ||
          (fromSearch && (fresh.project_id || "") !== activeProjectId))) {
        replaceLabQuery({ session: id, roundtable: "", paper: "", panel: "", run: "", skill: "", tool: "",
          ...projectQuery(fresh.project_id || "") });
        return;
      }
      if (fresh.parent_session_id && !linkedTo(fresh, activeSession)) {
        replaceLabQuery({ session: fresh.parent_session_id, roundtable: id, paper: "", panel: "", run: "",
          ...projectQuery(fresh.project_id || "") });
        return;
      }
      replaceLabQuery({ roundtable: fresh.parent_session_id ? id : "" });
      showGroup(fresh, turn);
    } catch (err) { if (request === groupRequest.current) setErrorText(err instanceof Error ? err.message : String(err)); }
  }

  function closeGroup() {
    ++groupRequest.current;
    setGroup(null);
    setSide("chat");
    if (routeSession && isGroupSession(routeSession)) newConversation();
    else if (requestedChild) replaceLabQuery({ roundtable: "" });
  }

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
        if (fresh.parent_session_id) {
          replaceLabQuery({ session: fresh.parent_session_id, roundtable: fresh.id, run: "", panel: "",
            ...projectQuery(fresh.project_id || "") });
          return;
        }
        showGroup(fresh);
        setRouteSession({ ...fresh, conversation_mode: "roundtable" });
      } else {
        setRouteSession(fresh);
      }
    }).catch(err => { if (current) setErrorText(String(err.message || err)); });
    return () => { current = false; };
  }, [requestedSession, requestedGroupPanel, draftProject, loaded, resetConversation]);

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

  // A saved pair is valid only when the server confirms the parent and scope.
  useEffect(() => {
    if (!loaded || !activeSession || !requestedChild || requestedChild === group?.id) return;
    const request = ++groupRequest.current;
    let current = true;
    void fetchLabSession(requestedChild).then(child => {
      if (!current || groupRequest.current !== request) return;
      if (child.id !== requestedChild || !linkedTo(child, activeSession)) throw new Error("Invalid roundtable link");
      showGroup(child);
    }).catch(err => {
      if (!current || groupRequest.current !== request) return;
      setErrorText(String(err.message || err));
      replaceLabQuery({ roundtable: "" });
    });
    return () => { current = false; };
  }, [requestedChild, loaded, activeSession?.id, group?.id]);

  const linked = sessions.filter(s => linkedTo(s, activeSession));
  const tracked = new Set(linked.filter(s => !snapshots[s.id] || s.status === "running" ||
    snapshots[s.id].status === "running" || (s.updated_at && s.updated_at !== snapshots[s.id].updated_at)).map(s => s.id));
  if (group && group.status === "running") tracked.add(group.id);
  const trackingKey = JSON.stringify([...tracked]);
  useEffect(() => {
    const ids: string[] = JSON.parse(trackingKey);
    if (!ids.length) return;
    let live = true;
    let timer: number;
    async function poll() {
      await Promise.all(ids.map(async id => {
        try {
          const revision = discussionRevision.current.get(id);
          const fresh = await fetchLabSession(id);
          if (!live || revision !== discussionRevision.current.get(id) || fresh.id !== id || !isGroupSession(fresh)) return;
          if (fresh.parent_session_id && !linkedTo(fresh, activeSession)) return;
          updateGroup(fresh);
        } catch (err) { if (live) setErrorText(String(err instanceof Error ? err.message : err)); }
      }));
      if (live) timer = window.setTimeout(poll, 1500);
    }
    timer = window.setTimeout(poll, ids.some(id => !snapshots[id]) ? 0 : 1500);
    return () => { live = false; window.clearTimeout(timer); };
  }, [trackingKey, activeSession?.id, updateGroup]);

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
      pendingSend.current?.controller.abort();
      launchController.current?.abort();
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
      if (waitingForPaper && failedPaperId !== paperId) return;
      replaceLabQuery({ tool: "" });
      setRoundtableProposal(
        buildPrefilledRoundtableProposal({
          contextTopic: draft.trim() || latestQuestion(activeSession) || currentPaper?.title,
          projectId: activeProjectId,
          models: planningModels,
          locale,
        })
      );
    }
  }, [activeProjectId, activeSession, draft, locale, planningModels, search, currentPaper, waitingForPaper, failedPaperId, paperId, requestedSession, routeSession, projectsLoaded]);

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
          }
        })
        .catch(() => {});
    }, 1500);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [activeSession, refreshSessions]);

  function openRoundtableToolCard(seedTopic?: string) {
    const contextTopic =
      seedTopic ??
      (draft.trim() || (activeSession ? cleanMessageText(activeSession.topic, true) : ""));
    setRoundtableProposal(
      buildPrefilledRoundtableProposal({
        contextTopic,
        projectId: activeProjectId,
        models: planningModels,
        locale,
      })
    );
    window.setTimeout(() => {
      transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }, 60);
  }

  const scope = { projectId: activeProjectId || undefined, conversationGeneration: selectedProject?.conversationGeneration };
  const paperAttachment: ChatAttachment[] = currentPaper ? [{
    kind: "paper", projectId: currentPaper.project_ids?.includes(activeProjectId) ? activeProjectId : "",
    id: currentPaper.id, title: currentPaper.title || currentPaper.id,
  }] : [];

  async function handleLaunchRoundtable(config: RoundtableToolProposal) {
    if (!config.plan || launchingRoundtable || !roundtableProposal || running) return;
    setErrorText("");
    setLaunchingRoundtable(true);
    const controller = new AbortController();
    launchController.current = controller;
    const epoch = conversationEpoch.current;
    const request = ++groupRequest.current;
    let owner = requestedSession;
    const stillHere = () => {
      const params = new URLSearchParams(window.location.search);
      return epoch === conversationEpoch.current && request === groupRequest.current &&
        pathname === window.location.pathname && sessionFromQuery(params) === owner &&
        (params.get("project") || "") === activeProjectId;
    };
    try {
      if (config.projectId !== activeProjectId || config.seats.some(seat => !models.some(m => m.id === seat.model))) {
        throw new Error(isEn ? "Check the project and model selection." : "请检查项目和模型选择。");
      }
      const files = config.files ?? [];
      const background = proposalBackground;
      const fingerprint = JSON.stringify([config.plan, config.seats, config.continuous, config.attachments, background, activeSession?.rounds?.length || 0]);
      const previous = launch.current;
      if (!previous || previous.proposal !== roundtableProposal || fingerprint !== previous.fingerprint ||
        files.length !== previous.files.length || files.some((file, i) => file !== previous.files[i])) {
        const ids = await prepareRoundtableMaterials(activeProjectId, config.attachments ?? [], files, background, controller.signal, locale);
        if (!stillHere()) return;
        launch.current = { proposal: roundtableProposal, fingerprint, files, ids, requestId: crypto.randomUUID() };
      }
      const attempt = launch.current!;
      let parent = activeSession;
      if (!parent) {
        parent = await createLabSession({ ...scope, topic: config.plan.question, model: selectedModel || config.seats[0].model });
        if (!stillHere()) return;
        if (isGroupSession(parent) || (parent.project_id || "") !== activeProjectId) throw new Error("Invalid organizer");
        owner = parent.id;
        // The researcher can still type while the organizer is being created.
        // Move the latest draft in one update, never the value at launch time.
        const organizerKey = "session:" + owner;
        setChatDrafts(current => {
          if (!current[draftKey]) return current;
          const next = { ...current, [organizerKey]: current[draftKey] };
          delete next[draftKey];
          return next;
        });
        setRouteSession(parent);
        replaceLabQuery({ session: parent.id, run: "", panel: "", roundtable: "", ...projectQuery(activeProjectId) });
      }
      const created = await createRoundtableSession({
        ...scope, parent, requestId: attempt.requestId, materialIds: attempt.ids, plan: config.plan,
        continuous: config.continuous, members: config.seats,
      });
      if (!stillHere()) return;
      if (!linkedTo(created, parent)) throw new Error("Invalid roundtable link");
      setRoundtableProposal(null);
      setAttachments(current => current.filter(item => !config.attachments?.includes(item)));
      launch.current = null;
      replaceLabQuery({ roundtable: created.id });
      showGroup(created);
      setSessions(prev => [parent!, created, ...prev.filter(s => s.id !== parent!.id && s.id !== created.id)]);
      if (!created.rounds?.length && created.status !== "running") {
        const fresh = await startRoundtable(created);
        if (epoch === conversationEpoch.current) updateGroup(fresh);
      }
    } catch (err) {
      if (epoch === conversationEpoch.current) setErrorText(err instanceof Error ? err.message :
        isEn ? "Could not start the discussion" : "无法启动圆桌");
    } finally {
      if (launchController.current === controller) launchController.current = null;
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
    setCards(prev => [...prev, { key, afterRound: activeSession?.rounds?.length || 0, query, project: activeProjectId }]);
    window.requestAnimationFrame(() => transcriptEndRef.current?.scrollIntoView({ block: "nearest" }));
  }

  function invoke(command: ChatCommand, fromSlash: boolean) {
    const input = draft.trim();
    const consumesSlash = fromSlash && input.startsWith("/");
    const topic = (consumesSlash ? input.replace(/^\/\S*\s*/, "") : input) ||
      latestQuestion(activeSession) || currentPaper?.title || "";
    if (consumesSlash) setDraft("");
    if (command === "roundtable") openRoundtableToolCard(topic);
    else addDiscovery(topic);
  }

  async function selectModel(id: string) {
    if (!activeSession) { setSelectedModel(id); return; }
    if (!seat || id === seat.model || changingModel || running) return;
    const epoch = conversationEpoch.current;
    setChangingModel(true);
    setErrorText("");
    try {
      const fresh = await changeChatModel(activeSession.id, seat, id);
      if (epoch !== conversationEpoch.current) return;
      if (fresh.id !== activeSession.id || isGroupSession(fresh) || fresh.seats?.[0]?.model !== id ||
          (fresh.project_id || "") !== activeProjectId) throw new Error(isEn ? "Model change failed" : "模型切换失败");
      setRouteSession(fresh);
    } catch (err) {
      if (epoch !== conversationEpoch.current) return;
      setErrorText(err instanceof Error ? err.message : String(err));
      // A response may have been lost after the model change was saved.
      const fresh = await fetchLabSession(activeSession.id).catch(() => null);
      if (epoch === conversationEpoch.current && fresh?.id === activeSession.id &&
          !isGroupSession(fresh) && (fresh.project_id || "") === activeProjectId) setRouteSession(fresh);
    } finally {
      if (epoch === conversationEpoch.current) setChangingModel(false);
    }
  }

  function attachFiles(files: File[]) {
    const owner = filePickerOwner.current;
    filePickerOwner.current = null;
    if (owner !== conversationEpoch.current || !files.length || openingSession || running || launchingRoundtable) return;
    const next = new Map(externalFiles.map(file => [fileKey(file), file]));
    for (const file of files) {
      if (!file.size || file.size > MAX_MATERIAL_BYTES) {
        setErrorText(file.name + (isEn ? " — choose a nonempty file up to 12 MiB." : " — 请选择非空且不超过 12 MiB 的文件。"));
        return;
      }
      if (!next.has(fileKey(file))) next.set(fileKey(file), file);
    }
    if (next.size + attachments.length > MAX_ATTACHMENTS) {
      setErrorText(isEn ? "Select up to 12 attachments at a time." : "每次最多添加 12 项附件。");
      return;
    }
    setErrorText("");
    setExternalFiles([...next.values()]);
  }

  async function handleSend() {
    const text = draft.trim();
    if (!text || waitingForPaper || openingSession || changingModel || running || launchingRoundtable || pendingSend.current) return;
    const command = /^\/(roundtable|discover|圆桌)(?:\s|$)/i.exec(text);
    if (command) {
      invoke(command[1].toLowerCase() === "discover" ? "discover" : "roundtable", true);
      return;
    }
    if (!selectedModel) return;
    setErrorText("");
    const submission: ChatSubmission = { draft, controller: new AbortController() };
    const { signal } = submission.controller;
    pendingSend.current = submission;
    setSubmitting(true);
    setDraft("");
    const epoch = conversationEpoch.current;
    let owner = requestedSession;
    const stillCurrent = () => {
      const params = new URLSearchParams(window.location.search);
      return !signal.aborted && pendingSend.current === submission && epoch === conversationEpoch.current &&
        pathname === window.location.pathname && sessionFromQuery(params) === owner &&
        (params.get("project") || "") === activeProjectId;
    };

    try {
      const prepared = [];
      if (attachments.length || externalFiles.length) {
        await checkAttachmentScopes(activeProjectId, activeSession?.id || "", attachments, signal);
        if (!stillCurrent()) return;
      }
      for (const item of attachments) {
        prepared.push(await prepareChatAttachment(item, activeProjectId, signal));
        if (!stillCurrent()) return;
      }
      const materialIds = prepared.map(item => item.materialId).filter(Boolean);
      const context = [paperContext, ...prepared.map(item => item.context)].filter(Boolean);
      const question = activeSession && (activeSession.topic !== text || activeSession.rounds?.length) ? text : "";
      // The server accepts 12,000 Unicode characters per round. Share the remaining
      // space across selected excerpts without truncating the user's question.
      const perSource = Math.floor((12000 - Array.from(question + ATTACHMENT_MARKER).length) / Math.max(1, context.length)) - 2;
      if (context.length && perSource < 1) {
        throw new Error(isEn ? "Shorten the message to leave room for sources." : "请缩短消息，为引用资料留出空间。");
      }
      let note = question;
      if (context.length) {
        note += ATTACHMENT_MARKER + context.map(source => Array.from(source).slice(0, perSource).join("")).join("\n\n");
      }
      if (activeSession && linked.length) {
        const ids = linked.map(s => s.id);
        if (group && ids.includes(group.id)) ids.unshift(...ids.splice(ids.indexOf(group.id), 1));
        const records = await Promise.allSettled(ids.map(id => fetchLabSession(id, signal)));
        if (!stillCurrent()) return;
        const allowed = records.flatMap((result, index) => result.status === "fulfilled" &&
          result.value.id === ids[index] && linkedTo(result.value, activeSession) ? [result.value] : []);
        if (allowed.length !== ids.length) {
          setErrorText(isEn ? "Some discussions were unavailable. Your message was sent without those updates."
            : "部分圆桌暂时无法读取，本次提问未包含这些进展。");
        }
        for (const item of allowed) updateGroup(item);
        note += organizerContext(allowed, 12000 - Array.from(note).length);
      }
      // Stage one file at a time only after Send. Stopping a pending upload
      // must not continue with the rest of the batch or create a conversation.
      for (const file of externalFiles) {
        const material = await uploadLabMaterial(file, signal);
        if (!stillCurrent()) return;
        if (material.read_status && material.read_status !== "text" &&
            material.mime !== "image/png" && material.mime !== "image/jpeg") {
          throw new Error(file.name + (isEn ? " — no readable content. Remove the file or choose a text version."
            : " — 未提取到可读内容，请移除或改选文本版本。"));
        }
        materialIds.push(material.id);
      }
      if (!stillCurrent()) return;
      let target = activeSession;
      if (!target) {
        target = await createLabSession({
          topic: text, model: selectedModel, projectId: activeProjectId || undefined,
          conversationGeneration: selectedProject?.conversationGeneration,
        }, signal);
        if (!stillCurrent()) return;
        if (!target.id || (target.project_id || "") !== activeProjectId || (target.project && !target.project_id) || isGroupSession(target)) {
          throw new Error(isEn ? "Conversation scope changed." : "对话范围已变更。");
        }
        owner = target.id;
        setRouteSession(target);
        replaceLabQuery({ session: owner, run: "", panel: "", ...projectQuery(activeProjectId) });
      }
      const round = (target.rounds?.length || 0) + 1;
      const requestId = crypto.randomUUID();
      const response = runLabRound(target.id, round - 1, note || undefined, undefined,
        materialIds.length ? materialIds : undefined, selectedModel, requestId);
      submission.run = { id: target.id, round, requestId, response };
      const updated = await response;
      if (submission.stopping || !stillCurrent()) return;
      if (updated.id !== target.id || (updated.project_id || "") !== activeProjectId || isGroupSession(updated)) {
        throw new Error(isEn ? "Conversation scope changed." : "对话范围已变更。");
      }
      lastRun.current = { id: target.id, round, requestId };
      setRouteSession(updated);
      setAttachments([]);
      setExternalFiles([]);
      void refreshSessions().catch(() => {});
      transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
    } catch (err) {
      if (submission.stopping || !stillCurrent()) return;
      setErrorText(err instanceof Error ? err.message : isEn ? "Request failed" : "发送失败");
      setDraft(submission.draft, owner ? "session:" + owner : draftKey);
    } finally {
      if (!submission.stopping && pendingSend.current === submission) {
        pendingSend.current = null;
        if (epoch === conversationEpoch.current) setSubmitting(false);
      }
    }
  }

  async function handleCancel() {
    const submission = pendingSend.current;
    if (submission) {
      if (submission.run) {
        if (submission.stopping) return;
        submission.stopping = true;
        const { id, round, requestId, response } = submission.run;
        try {
          // Stop is independent of route lifetime. A lost 202 cannot strand the
          // run, and a late Stop cannot cancel a new turn in the same chat.
          const fresh = await cancelLabSession(id, round, requestId).catch(async () => {
            // A Stop can reach the desktop before its run acquires the lock.
            await response.catch(() => {});
            return cancelLabSession(id, round, requestId);
          });
          if (pendingSend.current !== submission || submission.controller.signal.aborted || fresh.id !== id) return;
          setRouteSession(fresh);
          setAttachments([]);
          setExternalFiles([]);
          void refreshSessions().catch(() => {});
        } catch (err) {
          if (pendingSend.current !== submission || submission.controller.signal.aborted) return;
          const fresh = await fetchLabSession(id).catch(() => null);
          if (pendingSend.current !== submission || submission.controller.signal.aborted) return;
          if (fresh?.id === id) setRouteSession(fresh);
          setErrorText(err instanceof Error ? err.message : isEn ? "Cancel failed" : "停止失败");
          if (!fresh || (fresh.rounds?.length || 0) < round) setDraft(submission.draft, "session:" + id);
        } finally {
          if (pendingSend.current === submission) {
            pendingSend.current = null;
            setSubmitting(false);
          }
        }
      } else {
        submission.controller.abort();
        pendingSend.current = null;
        setDraft(submission.draft);
        setSubmitting(false);
      }
      return;
    }
    if (!activeSession) return;
    const epoch = conversationEpoch.current;
    const round = activeSession.rounds?.at(-1)?.number;
    const run = lastRun.current;
    try {
      if (!round) throw new Error(isEn ? "Refresh to check the running round." : "请刷新以确认当前轮次。");
      const fresh = await cancelLabSession(activeSession.id, round,
        run?.id === activeSession.id && run.round === round ? run.requestId : undefined);
      if (epoch === conversationEpoch.current) setRouteSession(prev =>
        prev?.id === fresh.id && prev.rounds?.at(-1)?.number === round ? fresh : prev);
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
    replaceLabQuery({ session: "", roundtable: "", run: "", panel: "", skill: "", paper: "", tool: "", ...projectQuery(activeProjectId) });
    resetConversation();
    setGroup(null);
  }

  function openHistorySession(session: LabSessionSummary, fromSearch = false) {
    if (submitting || launchingRoundtable) return;
    if (isGroupSession(session)) { void openGroup(session.id, "", fromSearch); return; }
    ++groupRequest.current;
    setErrorText("");
    setGroup(null);
    if (activeSession?.id === session.id) {
      replaceLabQuery({ roundtable: "" });
      return;
    }
    replaceLabQuery({ paper: "", panel: "", run: "", roundtable: "", session: session.id, ...projectQuery(session.project_id || "") });
  }

  const live = linked.map(s => snapshots[s.id]).filter(s => s && !s.continuous?.finish_requested &&
    ["active", "paused"].includes(s.continuous?.status || ""));
  const target = group ? live.find(s => s.id === group.id) : live[0];
  function forward(question: string) {
    if (!target) return;
    setGroupDrafts(prev => ({ ...prev, [target.id]: [prev[target.id], question].filter(Boolean).join("\n") }));
    if (group?.id !== target.id) void openGroup(target.id).then(focusFollowUp);
    else { setSide("group"); focusFollowUp(); }
  }

  function focusFollowUp() {
    window.requestAnimationFrame(() => document.getElementById("roundtable-follow-up")?.focus());
  }

  function userMessage(value: string, round?: LabRound) {
    const files = roundFileNames(round, activeSession?.materials);
    // Cross-project excerpts are embedded in the private context, not
    // stored as file IDs. Acknowledge them without rendering raw passages.
    const note = round?.note ?? "";
    const excerpts = note.includes(ATTACHMENT_MARKER) || note.startsWith(ATTACHMENT_MARKER.trimStart());
    const names = [excerpts && (isEn ? "Source excerpts" : "资料摘录"), ...files].filter(Boolean).join(" · ");
    return <div className="flex flex-col items-end gap-1">
      <article className="max-w-[84%] whitespace-pre-wrap rounded-[18px] rounded-br-[4px] border border-line bg-subtle px-4 py-3 text-sm leading-relaxed text-ink-strong [overflow-wrap:anywhere]">{value}</article>
      {!!names && <div className="flex max-w-[84%] items-center gap-1.5 text-xs text-ink-muted">
        <Paperclip size={13} className="shrink-0" aria-hidden="true" />
        <span className="sr-only">{isEn ? "Attachments" : "附件"}</span>
        <span className="truncate" title={names}>{names}</span>
      </div>}
      {target && <Button variant="ghost" size="sm" onClick={() => forward(value)}>
        <RoundtableIcon size={14} />{isEn ? "Bring to roundtable" : "带到圆桌"}
      </Button>}
    </div>;
  }

  function renderReferences(text: string) {
    if (!text.includes("turn-")) return null;
    return linked.flatMap(s => snapshots[s.id] ? statements(snapshots[s.id])
      .filter(turn => text.includes(turn.key)).map(turn =>
        <Button key={turn.key} variant="ghost" size="sm" onClick={() => void openGroup(s.id, turn.key)}>
          <RoundtableIcon size={14} />{isEn ? "Locate" : "定位"} · {turn.model}
        </Button>) : []);
  }

  function renderCards(afterRound: number) {
    return <>
      {cards.filter(c => c.afterRound === afterRound).map(c => <DiscoverySkillCard key={c.key} initialQuery={c.query}
        scope={c.project} projects={projects} locale={locale} />)}
      {linked.filter(s => (s.parent_round || 0) === afterRound).map(entry => {
        const session = snapshots[entry.id];
        const turns = session ? statements(session) : [];
        const last = turns.at(-1);
        const stage = session?.continuous?.status;
        const done = stage === "completed" && last?.synthesis;
        return <article key={entry.id} className="my-3 space-y-3 rounded-xl border border-line bg-elevated p-4 text-sm [overflow-wrap:anywhere]">
          <header className="flex items-center gap-2 font-medium">
            <RoundtableIcon />{done ? (isEn ? "Discussion result" : "讨论结果") : (isEn ? "Roundtable" : "圆桌讨论")}
            <span className="ml-auto text-xs text-ink-muted">{sessionStatusLabel(stage === "paused" || done ? stage! : entry.status, locale)}</span>
          </header>
          <strong className="block">{entry.topic}</strong>
          {done ? <ScientificMarkdown content={last.text} /> : last ?
            <p className="line-clamp-3 text-ink">{last.model} · {last.text}</p> :
            <p className="text-ink-muted">{entry.roundtable_plan?.method || session?.roundtable_plan?.method}</p>}
          <div className="flex flex-wrap items-center gap-1">
            <Button size="sm" variant="ghost" onClick={() => void openGroup(entry.id)}>
              {isEn ? "View discussion" : "查看圆桌讨论"}</Button>
            {last && <Button size="sm" variant="ghost" onClick={() => void openGroup(entry.id, last.key)}>
              {done ? (isEn ? "Locate conclusion" : "定位综合判断") : (isEn ? "Latest statement" : "定位最新发言")}
            </Button>}
          </div>
          {turns.length > 1 && <details className="text-xs text-ink-muted">
            <summary className="cursor-pointer">{isEn ? "Earlier statements" : "查看前序发言"}</summary>
            {turns.slice(0, -1).map(turn => <button type="button" key={turn.key}
              className="mt-1 flex w-full cursor-pointer items-baseline gap-2 rounded-md p-1.5 text-left hover:bg-subtle"
              title={turn.text.slice(0, 160)} onClick={() => void openGroup(entry.id, turn.key)}>
              <strong className="max-w-[40%] shrink-0 truncate text-ink">{turn.model}</strong>
              <span className="truncate">{turn.text}</span>
            </button>)}
          </details>}
        </article>;
      })}
    </>;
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
        <select aria-label={isEn ? "Conversation scope" : "对话范围"} value={activeProjectId} title={activeProjectName}
          disabled={!!routeSession || openingSession || submitting || launchingRoundtable || !!roundtableProposal}
          className="h-7 min-w-0 max-w-[clamp(112px,16vw,200px)] truncate bg-transparent text-ink"
          onChange={e => replaceLabQuery(projectQuery(e.target.value))}>
          <option value="">{isEn ? "Global" : "全局"}</option>
          {activeProjectId && !projects.some(p => p.id === activeProjectId) && <option value={activeProjectId}>{activeProjectId}</option>}
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>}
      conversationSidebar={<ConversationHistory sessions={sessions} onOpen={openHistorySession}
        current={activeSession?.id} discussion={group?.id} locale={locale} onNew={newConversation} busy={submitting || launchingRoundtable} />}
      conversationSearch={{sessions, busy: submitting || launchingRoundtable, open: session => openHistorySession(session, true)}}
      expandSidebarKey={expandKey}
      topbarEndActions={
        <Button variant="ghost" size="sm" disabled={submitting || launchingRoundtable} onClick={newConversation}>
          <Plus size={15} />{isEn ? "New conversation" : "新建对话"}</Button>
      }
    >
      <ConversationSplit en={isEn} selected={side} onSelect={setSide} discussion={group &&
        <RoundtableRightPanel key={group.id} current={group} onClose={closeGroup} models={models}
          starting={launchingRoundtable} draft={groupDrafts[group.id] || ""} focusTurn={focusTurn}
          metadata={groupMeta[group.id]} onMetadata={next => setGroupMeta(prev => ({ ...prev, [group.id]: next }))}
          onDraft={value => setGroupDrafts(prev => ({ ...prev, [group.id]: value }))}
          onUpdate={updateGroup} locale={locale} />}>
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
                      disabled={submitting || launchingRoundtable}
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
                <div className="py-8">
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

                </div>
              )}
              <div className="space-y-6">
                  {activeSession && cleanMessageText(activeSession.topic, true) && userMessage(cleanMessageText(activeSession.topic, true),
                    questionText(activeSession.rounds?.[0]?.note, true) ? undefined : activeSession.rounds?.[0])}
                  {renderCards(0)}
                  {(activeSession?.rounds || []).map((round, roundIndex) => (
                    <div key={round.number} className="space-y-5">
                      {questionText(round.note, roundIndex === 0) && userMessage(questionText(round.note, roundIndex === 0), round)}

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
                                <ModelLogo model={turn.model || ""} label={turn.model_label} size={18} />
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
                              <><ScientificMarkdown content={turn.text} />{renderReferences(turn.text)}</>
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
                  onDirtyChange={setRoundtableDirty}
                  hasBackground={!!proposalBackground.trim()}
                  models={planningModels}
                  locale={locale}
                  launching={launchingRoundtable}
                  projects={projects}
                  initialAttachments={[...attachments, ...paperAttachment.filter(p => !attachments.some(a => a.kind === "paper" && a.id === p.id))]}
                  disabled={waitingForPaper || openingSession || running || (!!activeProjectId && !projectsLoaded)}
                  onPlan={(topic, ids, suggestion, previous, materials, signal) => {
                    const names = [...(materials?.attachments.map(a => a.title) || []), ...(materials?.files.map(f => f.name) || [])];
                    const background = [proposalBackground, ...names].filter(Boolean).join("\n");
                    return planRoundtable({ ...scope, topic, models: ids, suggestion, previous, language: locale,
                      background: Array.from(background).slice(0, 12000).join("") || undefined }, signal);
                  }}
                  onDismiss={() => setRoundtableProposal(null)}
                  onLaunch={(cfg) => void handleLaunchRoundtable(cfg)}
                />
              )}

              <div ref={transcriptEndRef} />
            </div>
          </div>

          <input key={JSON.stringify([requestedSession, activeProjectId])} hidden multiple type="file"
            ref={fileInput} aria-label={isEn ? "Choose external files" : "选择外部文件"}
            onChange={event => {
              const files = Array.from(event.currentTarget.files || []);
              event.currentTarget.value = "";
              attachFiles(files);
            }} />
          <FloatingComposer
            value={draft}
            onChange={setDraft}
            onSubmit={() => void handleSend()}
            onCancel={() => void handleCancel()}
            running={running}
            disabled={waitingForPaper || launchingRoundtable || openingSession || changingModel}
            models={models}
            selectedModel={selectedModel}
            onSelectModel={id => void selectModel(id)}
            onCommand={invoke}
            onAttach={from => {
              if (from === "project") setAttachOpen(true);
              else {
                filePickerOwner.current = conversationEpoch.current;
                fileInput.current?.click();
              }
            }}
            attachments={[...attachments, ...externalFiles]}
            projects={projects}
            scope={activeProjectId}
            onRemove={item => {
              if (item instanceof File) setExternalFiles(prev => prev.filter(file => file !== item));
              else setAttachments(prev => prev.filter(a => attachmentKey(a) !== attachmentKey(item)));
            }}
            locale={locale}
          />
      </ConversationSplit>
      {attachOpen && <ProjectAttachmentDialog projects={projects} scope={activeProjectId} selected={attachments} reservedCount={externalFiles.length}
        onClose={() => setAttachOpen(false)} onApply={items => { setAttachments(items); setAttachOpen(false); }} locale={locale} />}
      <DiscardChangesDialog isEn={isEn} open={confirmLeave} onCancel={cancelLeave}
        description={isEn ? "Leaving chat will discard unsent drafts and attachment selections. Your files stay intact."
          : "离开 AI 助手会丢弃未发送的草稿和附件选择。原文件会保留。"}
        onDiscard={() => {
          setChatDrafts({});
          setGroupDrafts({});
          setAttachments([]);
          setExternalFiles([]);
          setRoundtableProposal(null);
        }} />
    </AppShell>
  );
}
