// Lazy view asset loaders and external widget mount wrappers for Roundtable studio (#79).

import { revealRoomTarget } from "./room.js";
import { closedFileCatalog } from "./rounds.js";
import { storageGet, storageSet } from "./state.js";

export function createIntegrationsController(deps) {
  const { $, state, api, sessionPath, showError, identity, assetFor } = deps;
  let setup;
  let reportUI;
  let board;
  let boardPresence;
  let seatEditor;
  let meetingActions;
  let pluginsUI;

  const mountSetup = () => window.RoundtableSetup.mount({
    api,
    assetFor,
    storageGet,
    storageSet,
    materials: deps.getCreateMaterials(),
    subagentsEnabled: () => (state.settings?.max_children ?? 1) >= 1,
    onRosterChange() {
      const topicMention = deps.getTopicMention();
      topicMention.setContext();
      topicMention.updateStatus();
    },
  });

  const mountReport = () => window.RoundtableReport.mount({
    fileChanges: (session) => closedFileCatalog(session).cited,
    openRevision: (change) => deps.openChanges(change, $("meeting-report")),
    hasUnsentNote: () => Boolean($("run-note").value.trim() || deps.getRunMaterials().items().length),
    async write(id, payload) {
      if (state.writing || state.selected !== id) return;
      state.writing = true;
      deps.stopPoll();
      deps.updateControls();
      deps.fileControls();
      try {
        if (!(await board.flush())) {
          reportUI.close();
          board.revealDraft();
          return;
        }
        if (state.selected !== id || !state.session) return;
        const session = await api(sessionPath("/report"), {
          ...payload,
          expected_round: state.session.rounds?.length || 0,
          agenda_version: state.session.agenda_version || 0,
        });
        if (state.selected === id) deps.updateSession(session);
      } catch (error) {
        if (error.status === 409) {
          try {
            const current = await api(sessionPath());
            if (state.selected === id) deps.updateSession(current);
          } catch (_) {
            // Retain the server's conflict message for the host.
          }
        }
        throw error;
      } finally {
        state.writing = false;
        deps.updateControls();
        deps.fileControls();
        deps.schedulePoll();
      }
    },
    reveal(target, agenda) {
      revealRoomTarget(target, agenda, {
        $,
        state,
        switchView: deps.layout.switchView,
        compactWorkspace: deps.layout.getCompactWorkspace(),
        setChatVisible: deps.layout.setChatVisible,
        showRoomDrawer: deps.layout.showRoomDrawer,
        openRoomTab: deps.layout.openRoomTab,
        scrollToMessage: deps.scrollToMessage,
      });
    },
  });

  const mountBoard = () => window.RoundtableBoard.mount({
    root: $("meeting-board"),
    statusRoot: $("chat-board-status"),
    async writeEdit(id, payload) {
      const response = await fetch(`/api/studio/sessions/${encodeURIComponent(id)}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Roundtable": "1" },
        body: JSON.stringify(payload),
        keepalive: true,
      });
      const result = await response.json();
      if (response.ok) return result;
      const error = new Error(result.error || "议题板保存失败");
      error.status = response.status;
      error.session = result.session;
      throw error;
    },
    onEdit(session) {
      if (state.selected !== session.id || !state.session) return;
      deps.updateSession(session);
      if (!state.writing) deps.schedulePoll();
    },
    onError: showError,
    onAgenda(id) {
      deps.layout.showRoomDrawer("agenda-toggle");
      const row = Array.from($("meeting-agenda").querySelectorAll("[data-agenda-item]")).find((el) => el.dataset.agendaItem === id);
      if (row) {
        row.tabIndex = -1;
        row.focus();
      } else {
        $("agenda-toggle").focus();
      }
    },
    onOpinions() { window.RoundtableRoomPanel.openTab("opinions", { focus: true }); },
    onSource(source, opener) {
      deps.layout.setBoardSourceOpener(opener);
      window.RoundtableReferences.jump(source.round, source.seat, source.model || undefined);
    },
    onChat(opener) {
      deps.layout.setBoardSourceOpener(opener);
      window.RoundtableRoomPanel.openTab("chat", { focus: true });
    },
    onRetry() { window.MeetingAgenda.retry(); },
  });

  const mountSeatEditor = () => window.RoundtableMemberEditor.mount({
    loadModels: () => api("/models"),
    write: (id, payload) => api(`/sessions/${encodeURIComponent(id)}/members`, payload),
    acceptSession(session) {
      if (state.selected !== session.id || !state.session) return;
      deps.updateSession(session);
      if (!state.writing) deps.schedulePoll();
    },
    membersOf: identity.sessionMembers,
    displayName: identity.seatName,
  });

  const mountPresence = () => window.RoundtableBoardPresence.mount((snapshot) => {
    if (!snapshot || state.selected === snapshot.session_id) board.setPresence(snapshot);
  }, async (id) => {
    const current = state.session;
    if (current?.id !== id || state.writing) return;
    try {
      const next = await api(`/sessions/${encodeURIComponent(id)}`);
      if (state.session === current && state.selected === id && !state.writing) deps.updateSession(next);
    } catch (_) {
      // The normal meeting poll also reconciles the confirmed page.
    }
  });

  async function prepareRoom() {
    await Promise.all([
      window.SciShellLayout.loadViewAssets("room"),
      window.SciShellLayout.loadViewAssets("markdown"),
    ]);
    if (board) return;
    reportUI = mountReport();
    board = mountBoard();
    seatEditor = mountSeatEditor();
    boardPresence = mountPresence();
    meetingActions = window.RoundtableActions.mount();
  }

  async function prepareSetup() {
    await window.SciShellLayout.loadViewAssets("setup");
    setup ??= mountSetup();
  }

  async function openPluginTools() {
    if (pluginsUI || !state.session) return;
    const id = state.selected;
    try {
      await window.SciShellLayout.loadViewAssets("plugins");
      if (state.selected !== id || !state.session) return;
      pluginsUI ??= window.RoundtablePlugins.mount({ api });
      pluginsUI.updateSession(state.session);
      await pluginsUI.openTools();
    } catch (error) {
      if (state.selected === id) {
        showError(error, () => {
          if (state.selected === id) return openPluginTools();
        });
      }
    }
  }

  function syncBoardPresence() {
    boardPresence?.sync(state.session, state.view === "table" && !document.hidden);
  }

  function bindIntegrationListeners() {
    $("plugin-tools-open").addEventListener("click", openPluginTools);
    document.addEventListener("visibilitychange", syncBoardPresence);
    window.addEventListener("pagehide", () => boardPresence?.stop());
    window.addEventListener("pageshow", syncBoardPresence);
    window.addEventListener("sci:language", () => {
      if (state.draftOpen) {
        const global = $("create-project").options[0];
        if (global) global.text = window.SciStationI18n.text("不关联项目", "No project");
      }
      deps.layout.renderHeading();
    });
  }

  return {
    prepareRoom,
    prepareSetup,
    openPluginTools,
    syncBoardPresence,
    bindIntegrationListeners,
    getSetup: () => setup,
    getReportUI: () => reportUI,
    getBoard: () => board,
    getBoardPresence: () => boardPresence,
    getSeatEditor: () => seatEditor,
    getMeetingActions: () => meetingActions,
    getPluginsUI: () => pluginsUI,
  };
}
