// Session lifecycle, polling, draft setup, round execution, and route sync (#79).

import { SciShellLayout } from "../shell/shell-navigation.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { SciStationNav } from "../shell/workspace-nav.js";
import { isBudgetPaused } from "./continuous.js";
import { renderActivityBar } from "./dom.js";
import { resolveSelection, sessionProjectKey } from "./projects.js";
import { syncAppearanceFromSettings as applyAppearanceSettings } from "./settings-bridge.js";
import { sessionWorking, statusText } from "./state.js";

export async function submitCreateForm(deps) {
  const { $, state, paintTextLimit, projects, topicMention, setup, prepareRoom, api } = deps;
  if (state.rebinding || state.writing || !state.draftOpen || $("create-form").hidden) return;
  if (!paintTextLimit("new-topic")) {
    $("new-topic").reportValidity();
    return;
  }
  const topic = $("new-topic").value.trim();
  if (!topic || !setup.canSubmit() || !setup.validateContinuous()) return;
  const chief = topicMention.resolve();
  if (chief.error) {
    $("new-topic").focus();
    return;
  }
  const payload = setup.payload(chief.target);
  const scope = payload.scope === "global" ? "@global" : payload.projectId;
  if (scope !== state.activeProject || !resolveSelection(projects.available(), scope)) return;
  state.writing = true;
  deps.updateControls();
  deps.clearError();
  try {
    // Prepare the room before creating it so an asset retry cannot create a second meeting.
    await prepareRoom();
    if (state.rebinding || !setup.canSubmit()) return;
    const session = await api("/sessions", { topic, ...payload, conversation_mode: "roundtable" });
    if (state.rebinding) return;
    setup.complete();
    state.roundsKey = "";
    state.seatKeys = {};
    deps.syncUrl(session.id, false, session.project_id);
    deps.updateSession(session, { animateInitial: true });
    $("table-scroll").focus({ preventScroll: true });
    state.enteredSessions.add(session.id);
    deps.requestTitle(session.id);
    $("new-topic").value = "";
  } catch (error) {
    deps.showError(error);
  } finally {
    state.writing = false;
    deps.updateControls();
    if (!state.rebinding) deps.schedulePoll();
  }
}

export async function executeRoundRun(deps, { resumeBudget = false } = {}) {
  const {
    $, state, continuousUI, seatMention, runMaterials, paintTextLimit,
    discussionChoice, latestRound, board, sessionPath, api,
  } = deps;
  const isWorking = deps.sessionWorking || (() => sessionWorking(state.session));
  const needsBudgetConfirmation = () => isBudgetPaused(state.session) && $("run-continuous-enabled").checked;
  if (state.catalogStatus !== "ready") return;
  if (state.writing || state.rebinding || !state.session || state.session.status === "closed" || isWorking() || state.session.agenda_draft_status === "drafting") {
    return;
  }
  if (resumeBudget !== needsBudgetConfirmation() || (resumeBudget && state.session.status === "running")) return;
  if (!resumeBudget && (runMaterials.busy() || runMaterials.failed())) return;
  const recipient = resumeBudget ? null : seatMention.resolve();
  if (recipient?.error) {
    $("run-note").focus();
    return;
  }
  if (!continuousUI.valid((input) => {
    $("run-continuous-options").querySelector("details").open = true;
    deps.openRoundSettings?.(input);
    input.focus();
  }, { budgetOnly: resumeBudget })) return;
  if (!resumeBudget && !paintTextLimit("run-note")) {
    $("run-note").reportValidity();
    return;
  }
  const continuous = continuousUI.payload(state.session.topic);
  const resumeButton = resumeBudget ? $("run-continuous-resume") : null;
  const returnFocus = resumeButton && document.activeElement === resumeButton;
  const id = state.selected;
  state.writing = true;
  deps.stopPoll();
  deps.updateControls();
  deps.clearError();
  try {
    if (!(await board.flush())) {
      board.revealDraft();
      return;
    }
    if (
      state.catalogStatus !== "ready" || state.rebinding || !state.session || state.selected !== id || state.session.status === "closed" ||
      isWorking() || state.session.agenda_draft_status === "drafting"
    ) return;
    if (resumeBudget !== needsBudgetConfirmation() || (resumeBudget && state.session.status === "running")) return;
    const previous = latestRound();
    const payload = {
      agenda_version: state.session.agenda_version || 0,
      expected_round: previous?.number || 0,
    };
    if (resumeBudget) {
      if (!previous || !continuous) return;
      // The server resumes the previous phase, target and materials when these are omitted.
      payload.preset = previous.preset || state.session.preset;
      payload.continuous = { ...state.session.continuous.config, max_tokens_budget: continuous.max_tokens_budget };
    } else {
      const choice = discussionChoice();
      payload.note = $("run-note").value.trim();
      payload.target = recipient.target;
      payload.preset = choice.preset;
      payload.phase = choice.preset === "work" ? "work" : choice.phases[choice.preset];
      const materialIDs = runMaterials.ready().map((item) => item.id);
      if (materialIDs.length) payload.material_ids = materialIDs;
      if (continuous) payload.continuous = continuous;
    }
    if (!state.session.lab_thread && (state.settings?.max_children ?? 1) >= 1 && state.session.members?.length === 1) {
      payload.require_subagent = true;
    }
    const session = await api(sessionPath("/run"), payload);
    if (state.selected === id) {
      if (!resumeBudget) {
        deps.clearModeFollowup(id);
        state.agendaNote = "";
        seatMention.clear();
        runMaterials.reset();
      }
      const focusStatus = returnFocus && (document.activeElement === resumeButton || document.activeElement === document.body);
      deps.updateSession(session);
      if (focusStatus && !$("run-continuous-window-active").hidden) $("run-continuous-window-active").focus();
    }
  } catch (error) {
    await deps.handleSessionError(error, id);
  } finally {
    state.writing = false;
    deps.updateControls();
    seatMention.updateStatus();
    deps.schedulePoll();
  }
}

export function createSessionFlowController(deps) {
  const { $, state, api, sessionPath, showError, clearError, identity, paintTextLimit } = deps;
  let restoringRoute = true;
  let pollState = { id: "", etag: "", delay: 700 };

  function setActiveProject(key = "") {
    state.activeProject = key;
  }

  function syncUrl(id, preserveHash = false, createdProject = "") {
    const url = new URL(location.href);
    url.pathname = "/studio";
    if (id) url.searchParams.set("session", id);
    else url.searchParams.delete("session");
    const project = id
      ? createdProject || state.sessions.find((item) => item.id === id)?.project_id || state.session?.project_id
      : deps.getProjects().available().find((item) => item.id === state.activeProject)?.id;
    url.searchParams.delete("new");
    if (project) url.searchParams.delete("scope");
    if (project) url.searchParams.set("project", project);
    else url.searchParams.delete("project");
    if (!preserveHash) url.hash = "";
    if (!restoringRoute) {
      url.searchParams.delete("view");
      SciStationNav.commitURL(url, "replace");
    }
  }

  function scrollAnchor() {
    const target = document.getElementById(location.hash.slice(1));
    if (target && $("rounds").contains(target)) {
      deps.openRoomTab("chat");
      requestAnimationFrame(() => deps.scrollToMessage(target));
    }
  }

  function stopPoll() {
    clearTimeout(state.poll);
    state.poll = null;
  }

  function schedulePoll() {
    stopPoll();
    if (!state.selected || !state.session || document.hidden) return;
    const working = sessionWorking(state.session) ||
      state.session.agenda_draft_status === "drafting" ||
      deps.getRoom().reportIsWorking(state.session.report);
    if (!working && (state.session.status === "closed" || state.view !== "table")) return;
    const id = state.selected;
    if (pollState.id !== id) pollState = { id, etag: "", delay: 700 };
    const request = pollState;
    state.poll = setTimeout(async () => {
      if (state.writing) {
        schedulePoll();
        return;
      }
      try {
        const previous = state.session;
        const poll = { etag: request.etag };
        const session = await api(`/sessions/${encodeURIComponent(id)}`, undefined, poll);
        if (state.selected === id && state.session === previous && !state.writing) {
          request.etag = poll.etag;
          request.delay = session ? 700 : Math.min(2100, request.delay + 350);
          if (session) updateSession(session);
          else deps.getRoom()?.readReview.update($("studio-read-review"), previous);
        }
      } catch (error) {
        if (state.selected === id) showError(error);
      }
      if (state.selected === id) schedulePoll();
    }, working ? request.delay : 2500);
  }

  function updateSession(session, { animateInitial = false } = {}) {
    const room = deps.getRoom();
    const current = state.session;
    if (current?.id === session.id && room.snapshotIsOlder(current, session)) return;
    if (state.session?.id !== session.id) {
      deps.layout.resetRoomDisclosures();
      deps.layout.setRoomTab("chat");
    }
    state.session = session;
    room.readReview.update($("studio-read-review"), session);
    state.selected = session.id;
    if (current?.id !== session.id && state.catalogStatus !== "ready") deps.refreshRoomModels();
    state.draftOpen = false;
    $("setup-view").hidden = true;
    $("board-workspace").hidden = false;
    deps.layout.paintChatLayout();
    setActiveProject(sessionProjectKey(session));
    if (current?.id !== session.id) deps.rememberSelection(session.id, session);
    deps.rounds.syncDiscussionRound(session);
    $("stage-layout").classList.remove("is-new");
    $("create-form").hidden = true;
    $("draft-project-required").hidden = true;
    $("session-content").hidden = false;
    $("run-form").hidden = session.status === "closed";
    if (session.board?.source_seat && session.board.title) {
      state.titles.set(session.id, session.board.title);
      state.titleErrors.delete(session.id);
    }
    if (state.titles.has(session.id)) session.title = state.titles.get(session.id);
    deps.layout.renderHeading();
    $("session-status").textContent = statusText(session.status);
    $("session-status").className = `session-status ${session.status}`;
    $("export-session").hidden = false;
    $("export-session").href = `/api/studio/sessions/${encodeURIComponent(session.id)}/export.md`;
    const event = session.events?.at(-1);
    $("activity-bar").hidden = true;
    if (event) renderActivityBar($("activity-bar"), identity.activityEvent(event));
    const index = state.sessions.findIndex((item) => item.id === session.id);
    const summary = {
      id: session.id,
      conversation_mode: session.conversation_mode || state.sessions.find((item) => item.id === session.id)?.conversation_mode,
      topic: session.topic,
      title: session.title,
      project_id: session.project_id,
      project: session.project,
      status: session.status,
      created_at: session.created_at,
    };
    if (index >= 0) state.sessions[index] = { ...state.sessions[index], ...summary };
    else state.sessions.unshift(summary);
    deps.history.renderHistory();
    deps.rounds.renderSeats();
    deps.rounds.renderRounds();
    deps.rounds.updateControls();
    room.children.update(session);
    room.agenda.render(session);
    const agenda = session.agenda || [];
    const agendaState = session.agenda_draft_status;
    $("agenda-summary").textContent = agendaState === "drafting"
      ? "起草中"
      : agendaState === "failed" && !agenda.length
        ? "待重试"
        : agendaState === "pending" && !agenda.length
          ? "待起草"
          : agenda.length
            ? `${agenda.filter((item) => item.status === "done").length}/${agenda.length}`
            : "0";
    $("agenda-toggle").title = deps.activeItem(session)?.title || "展开会议议程";
    room.reportUI.update(session);
    deps.scienceMeeting.update(session);
    room.cliEdit.setSession(
      session,
      deps.getProjects().available().find((item) => item.id === session.project_id)?.name || "",
    );
    room.board.render(session, { animateInitial });
    deps.syncBoardPresence();
    deps.getPluginsUI()?.updateSession(session);
    deps.files.fileControls();
    const workspaceKey = JSON.stringify([
      deps.rounds.allChanges().map((change) => [change.path, change.diff, change.after]),
      (session.events || [])
        .filter((ev) => ev.type === "write")
        .map((ev) => [ev.id, ev.at, ev.detail]),
    ]);
    if (workspaceKey !== state.workspaceKey) {
      state.workspaceKey = workspaceKey;
      state.filesSession = null;
      if (state.file || state.filePanelOpen) deps.files.refreshWorkspace();
    }
  }

  async function openSession(id, { preserveHash = false, rememberedScope } = {}) {
    if (state.writing || state.loadingSession || (!restoringRoute && state.session?.id === id)) return;
    if (!restoringRoute) {
      if (!deps.retainDraft()) return;
      const project = state.sessions.find((item) => item.id === id)?.project_id;
      SciShellLayout.dismissSessionNav(false, true);
      await SciShellLayout.flushSessionSidebar();
      location.assign(SciStationNav.route("/studio", { session: id, project }));
      return;
    }
    state.loadingSession = true;
    if (!deps.getRoom()) {
      try { await deps.prepareRoom(); } catch (error) {
        state.loadingSession = false;
        showError(error);
        return;
      }
    }
    const room = deps.getRoom();
    stopPoll();
    deps.files.closeChanges(false);
    room.children.close({ restoreFocus: false });
    deps.getCreateCommands().close();
    deps.getSetup()?.suspend();
    room.agenda.clear();
    room.reportUI.update(null);
    deps.scienceMeeting.update(null);
    room.cliEdit.setSession(null);
    deps.getPluginsUI()?.updateSession(null);
    $("create-form").hidden = true;
    $("draft-project-required").hidden = true;
    $("chat-header").hidden = true;
    $("session-content").hidden = true;
    $("run-form").hidden = true;
    deps.layout.resetRoomDisclosures();
    $("latest-message").hidden = true;
    state.agendaNote = "";
    $("run-note").value = "";
    deps.getRunMaterials().reset();
    state.selected = id;
    state.session = null;
    room.readReview.update($("studio-read-review"), null);
    state.draftOpen = false;
    deps.layout.clearBoard();
    deps.getContinuousUI().update(null);
    const summary = state.sessions.find((session) => session.id === id);
    const entryProject = new URL(location.href).searchParams.get("project") || "@global";
    setActiveProject(summary ? sessionProjectKey(summary) : entryProject);
    state.roundsKey = "";
    state.seatKeys = {};
    state.file = null;
    state.filesSession = null;
    state.diff = null;
    deps.files.resetFiles();
    state.anchor = preserveHash ? location.hash.slice(1) : "";
    syncUrl(id, preserveHash);
    clearError();
    deps.history.renderHistory();
    deps.layout.switchView("table");
    deps.layout.renderHeading();
    try {
      const session = await api(`/sessions/${encodeURIComponent(id)}`);
      if (state.selected === id) {
        if (rememberedScope && (sessionProjectKey(session) !== rememberedScope || session.conversation_mode !== "roundtable")) {
          await openDraft(rememberedScope);
          return;
        }
        updateSession(session);
        deps.restoreModeFollowup(session);
        state.enteredSessions.add(id);
        schedulePoll();
      }
    } catch (error) {
      if (state.selected === id) {
        if (rememberedScope && error.status === 404) {
          await openDraft(rememberedScope);
        } else {
          if (error.status === 404) deps.rememberSelection("", null, id);
          deps.recovery.reveal(error.payload?.unreadable_session);
          showError(error, () => location.reload());
        }
      }
    } finally {
      state.loadingSession = false;
    }
  }

  function paintDraftProject() {
    if (!state.draftOpen) return;
    const options = deps.getProjects().available();
    const project = state.workspace && resolveSelection(options, state.activeProject);
    $("create-form").hidden = !project;
    $("draft-project-required").hidden = !!project;
    deps.getCreateCommands().close();
    if (project) {
      const text = SciStationI18n.text;
      const chooser = $("create-project");
      chooser.replaceChildren(
        new Option(text("不关联项目", "No project"), "@global"),
        ...options.map((option) => new Option(option.name, option.id)),
      );
      chooser.value = project.id;
      setActiveProject(project.id);
      deps.getSetup().open(project, state.workspace);
      deps.getProjects().showRulesFor(project);
      paintTextLimit("new-topic");
      deps.history.renderHistory();
    } else {
      deps.getSetup()?.suspend();
      $("draft-clear-project").hidden = !state.workspace;
      $("draft-project-message").textContent = !state.workspace
        ? SciStationI18n.text("无法确认当前工作区", "Could not identify the current workspace")
        : state.projectListStatus === "loading"
        ? "正在读取项目…"
        : state.projectListStatus === "failed"
          ? "暂时无法读取项目"
          : "该项目当前不可用";
      $("draft-retry-projects").hidden = !!state.workspace && state.projectListStatus !== "failed";
    }
    deps.layout.renderHeading();
  }

  async function openDraft(project = new URL(location.href).searchParams.get("project") || "@global") {
    if (state.writing) return;
    if (!restoringRoute && (state.selected || project !== state.activeProject)) {
      // The visible form still edits the outgoing project's draft until navigation commits.
      if (state.draftOpen) $("create-project").value = state.activeProject;
      if (!deps.retainDraft()) return;
      SciShellLayout.dismissSessionNav(false, true);
      await SciShellLayout.flushSessionSidebar();
      location.assign(SciStationNav.route("/studio", { project: project === "@global" ? undefined : project, new: "1" }));
      return;
    }
    if (!deps.getSetup()) {
      await deps.prepareSetup();
    }
    const room = deps.getRoom();
    stopPoll();
    deps.files.closeChanges(false);
    room?.children.close({ restoreFocus: false });
    setActiveProject(project);
    state.selected = null;
    state.session = null;
    room?.readReview.update($("studio-read-review"), null);
    deps.getContinuousUI().update(null);
    state.draftOpen = true;
    deps.rememberSelection("");
    deps.layout.clearBoard();
    room?.agenda.clear();
    room?.reportUI.update(null);
    deps.scienceMeeting.update(null);
    room?.cliEdit.setSession(null);
    deps.getPluginsUI()?.updateSession(null);
    state.file = null;
    state.filesSession = null;
    state.diff = null;
    deps.files.resetFiles();
    state.roundsKey = "";
    state.seatKeys = {};
    syncUrl(null);
    $("stage-layout").classList.add("is-new");
    $("session-content").hidden = true;
    $("run-form").hidden = true;
    $("session-status").textContent = "准备开始";
    $("session-status").className = "session-status";
    $("export-session").hidden = true;
    $("files-toggle").hidden = true;
    $("change-count").hidden = true;
    deps.layout.resetRoomDisclosures();
    $("latest-message").hidden = true;
    state.agendaNote = "";
    $("run-note").value = "";
    deps.getRunMaterials().reset();
    $("rounds").replaceChildren();
    deps.rounds.renderSeats();
    deps.history.renderHistory();
    paintDraftProject();
    clearError();
    deps.layout.switchView("table");
    $("setup-scroll").scrollTop = 0;
    if (!restoringRoute || new URL(location.href).searchParams.get("new") === "1") {
      const historyOpen = document.body.classList.contains("workspace-nav-compact") && !$("workspace-session-sidebar").hidden;
      if (!historyOpen) ($("create-form").hidden ? $("draft-project-message") : $("new-topic")).focus({ preventScroll: true });
    }
  }

  async function handleSessionError(error, id) {
    if (error.status !== 409) {
      showError(error);
      return;
    }
    try {
      const session = await api(`/sessions/${encodeURIComponent(id)}`);
      if (state.selected === id) {
        updateSession(session);
        showError(new Error("圆桌已有更新，已刷新。你的消息草稿和材料仍保留，请确认后再发起。"));
      }
    } catch (failure) {
      showError(new Error(`圆桌已有更新，暂时无法刷新：${failure.message}。消息草稿和材料已保留。`));
    }
  }

  async function run(options) {
    return executeRoundRun({
      openRoundSettings: input => deps.getRoom()?.meetingActions.openSettings(input),
      $,
      state,
      continuousUI: deps.getContinuousUI(),
      seatMention: deps.getSeatMention(),
      runMaterials: deps.getRunMaterials(),
      paintTextLimit,
      discussionChoice: deps.rounds.discussionChoice,
      latestRound: deps.rounds.latestRound,
      board: deps.getRoom()?.board,
      sessionPath,
      api,
      stopPoll,
      updateControls: deps.rounds.updateControls,
      clearError,
      clearModeFollowup: deps.clearModeFollowup,
      updateSession,
      handleSessionError,
      schedulePoll,
    }, options);
  }

  async function cancelRun() {
    if (state.writing || !state.selected) return;
    state.writing = true;
    state.cancelling = true;
    deps.rounds.updateControls();
    deps.rounds.renderSeats();
    const id = state.selected;
    try {
      const session = await api(sessionPath("/cancel"), {});
      if (state.selected === id) updateSession(session);
    } catch (error) {
      showError(error);
    } finally {
      state.writing = false;
      state.cancelling = false;
      deps.rounds.updateControls();
      deps.rounds.renderSeats();
      schedulePoll();
    }
  }

  function syncAppearanceFromSettings() {
    if (!state.settings) return;
    applyAppearanceSettings(deps.appearance, state.settings);
    deps.rounds.renderSeats();
    deps.rounds.updateControls();
  }

  function bindSessionFlowListeners() {
    $("create-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      await submitCreateForm({
        $,
        state,
        paintTextLimit,
        projects: deps.getProjects(),
        topicMention: deps.getTopicMention(),
        setup: deps.getSetup(),
        prepareRoom: deps.prepareRoom,
        api,
        updateControls: deps.rounds.updateControls,
        clearError,
        syncUrl,
        updateSession,
        requestTitle: deps.history.requestTitle,
        showError,
        schedulePoll,
      });
    });
    for (const id of ["new-topic", "run-note"]) {
      $(id).addEventListener("input", () => paintTextLimit(id));
    }
    $("run-form").addEventListener("submit", (event) => {
      event.preventDefault();
      run();
    });
    window.addEventListener("meeting-agenda-updated", (event) => {
      const session = event.detail?.session;
      if (session?.id === state.selected) {
        updateSession(session);
        schedulePoll();
      }
    });
    $("cancel-run").addEventListener("click", cancelRun);
    $("run-continuous-pause").addEventListener("click", cancelRun);
    $("run-continuous-resume").addEventListener("click", () => run({ resumeBudget: true }));
    document.addEventListener("visibilitychange", schedulePoll);
    $("new-session").addEventListener("click", () => {
      if (state.draftOpen && !state.writing) {
        SciShellLayout.dismissSessionNav(false, true);
        ($("create-form").hidden ? $("draft-project-message") : $("new-topic")).focus({ preventScroll: true });
        return;
      }
      openDraft(state.activeProject || "@global").catch(showError);
    });
    $("create-project").addEventListener("change", (event) => openDraft(event.target.value).catch(showError));
    $("draft-clear-project").addEventListener("click", () => openDraft("@global").catch(showError));
    $("dismiss-notice").addEventListener("click", clearError);
    window.addEventListener("roundtable:navigate", (event) => {
      event.preventDefault();
      deps.layout.switchView("table");
    });
    // Re-enter through the same URL resolver as an externally opened session.
    // A fragment-only jump stays in the live meeting and retains its composer.
    window.addEventListener("popstate", () => {
      const url = new URL(location.href);
      const session = url.searchParams.get("session") || null;
      const requestedView = url.searchParams.get("view") === "files" ? "files" : "table";
      const draftProject = state.activeProject === "@global" ? "" : state.activeProject;
      if (requestedView === "table" && (!SciStationNav.aiAvailable(url.searchParams.get("project")) || (!state.selected && !state.draftOpen))) {
        location.reload();
      } else if (session !== state.selected || (!session && (url.searchParams.get("project") || "") !== draftProject)) {
        location.reload();
      } else if (state.view !== requestedView) {
        restoringRoute = true;
        try { deps.layout.switchView(requestedView); } finally { restoringRoute = false; }
      }
    });
    window.addEventListener("hashchange", scrollAnchor);
    window.addEventListener("pagehide", () => {
      if (state.session && !state.rebinding && !state.writing) deps.retainDraft();
    });
    window.addEventListener("beforeunload", (event) => {
      const materials = state.draftOpen ? deps.getCreateMaterials() : deps.getRunMaterials();
      if (!state.rebinding && (deps.files.dirtyFile() || materials.busy() || materials.failed())) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
  }

  return {
    setActiveProject,
    syncUrl,
    scrollAnchor,
    stopPoll,
    schedulePoll,
    updateSession,
    openSession,
    paintDraftProject,
    openDraft,
    handleSessionError,
    run,
    cancelRun,
    syncAppearanceFromSettings,
    isRestoringRoute: () => restoringRoute,
    setRestoringRoute: (value) => { restoringRoute = Boolean(value); },
    bindSessionFlowListeners,
  };
}
