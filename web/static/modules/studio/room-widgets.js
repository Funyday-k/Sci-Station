// Mount the meeting controls together once their modules, styles and Markdown renderer are ready.

import { RoundtableMemberEditor } from "../shared/member-editor.js";
import { SciStationReadReview } from "../shared/model-read-review.js";
import { mountAgenda } from "./agenda.js";
import { RoundtableBoardEdit } from "./board-edit.js";
import { RoundtableBoardPresence } from "./board-presence.js";
import { mountChildrenPanel } from "./children-panel.js";
import { mountCLIEditReview } from "./cli-edit-review.js";
import { RoundtableActions } from "./meeting-actions.js";
import { RoundtableBoard } from "./meeting-board.js";
import { RoundtableReport } from "./report-ui.js";
import { revealRoomTarget } from "./room.js";
import { closedFileCatalog } from "./rounds.js";

export function mountRoomWidgets(deps) {
  const { $, state, api, sessionPath, showError, identity } = deps;
  const reportUI = RoundtableReport.mount({
    identity,
    layout: deps.layout,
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
        setChatVisible: deps.layout.setChatVisible,
        showRoomDrawer: deps.layout.showRoomDrawer,
        openRoomTab: deps.layout.openRoomTab,
        scrollToMessage: deps.scrollToMessage,
      });
    },
  });

  const agenda = mountAgenda({identity, jump: reportUI.jump});
  const board = RoundtableBoard.mount({
    identity,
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
    onOpinions() { deps.layout.openRoomTab("opinions", { focus: true }); },
    onSource(source, opener) {
      deps.layout.setBoardSourceOpener(opener);
      reportUI.jump(source.round, source.seat, source.model || undefined);
    },
    onChat(opener) {
      deps.layout.setBoardSourceOpener(opener);
      deps.layout.openRoomTab("chat", { focus: true });
    },
    onRetry() { agenda.retry(); },
  });

  const seatEditor = RoundtableMemberEditor.mount({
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

  const boardPresence = RoundtableBoardPresence.mount((snapshot) => {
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

  return {
    reportUI,
    agenda,
    board,
    boardPresence,
    seatEditor,
    children: mountChildrenPanel(identity),
    meetingActions: RoundtableActions.mount(),
    cliEdit: mountCLIEditReview(),
    readReview: SciStationReadReview,
    canEditSeats: RoundtableMemberEditor.canEdit,
    snapshotIsOlder: RoundtableBoardEdit.snapshotIsOlder,
    reportIsWorking: RoundtableReport.isWorking,
  };
}
