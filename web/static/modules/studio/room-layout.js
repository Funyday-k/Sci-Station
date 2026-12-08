// Room layout, responsive chat/board panel, drawers, heading, and view switching (#79).

import { SciContextRail } from "../shell/context-rail.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { SciStationNav } from "../shell/workspace-nav.js";
import { placeMeetingActions } from "./phase-layout.js";
import { statusText } from "./state.js";

export const contextDrawers = {
  "participants-toggle": "participants-panel",
  "agenda-toggle": "agenda-drawer",
  "progress-toggle": "progress-drawer",
};

export function hasBoard(session) {
  return session?.board?.state === "published";
}

export function createRoomLayoutController(deps) {
  const { $, state, identity } = deps;
  const tableView = $("table-view");
  let chatVisible = true;
  let boardSourceOpener = null;
  let roomTab = "chat";

  const roomTabs = () => [$("room-tab-chat"), $("room-tab-opinions")].filter(Boolean);

  function showRoomDrawer(active = "") {
    if (active === "participants-toggle") deps.getRoom()?.meetingActions.openSettings();
    else if (active) $("studio-room-controls").open = true;
    for (const [toggle, panel] of Object.entries(contextDrawers)) {
      const expanded = toggle === active;
      $(toggle).setAttribute("aria-expanded", String(expanded));
      $(panel).hidden = !expanded;
    }
  }

  function resetRoomDisclosures() {
    showRoomDrawer();
    $("studio-room-controls").open = false;
    $("room-usage").open = false;
    deps.getRoom()?.meetingActions.close();
    deps.getRunCommands().close();
    deps.getRoom()?.reportUI.closeOpinions();
    deps.getSeatMention().setContext();
  }

  function setRoomTab(next, { focus = false } = {}) {
    roomTab = next === "opinions" ? "opinions" : "chat";
    const chatTab = $("room-tab-chat");
    const opinionsTab = $("room-tab-opinions");
    const chatPanel = $("room-panel-chat");
    const opinionsPanel = $("meeting-opinions");
    const isOpinions = roomTab === "opinions";
    if (chatTab) {
      chatTab.setAttribute("aria-selected", String(!isOpinions));
      chatTab.tabIndex = isOpinions ? -1 : 0;
    }
    if (opinionsTab) {
      opinionsTab.setAttribute("aria-selected", String(isOpinions));
      opinionsTab.tabIndex = isOpinions ? 0 : -1;
    }
    if (chatPanel) chatPanel.hidden = isOpinions;
    if (opinionsPanel) opinionsPanel.hidden = !isOpinions;
    if (isOpinions) {
      const list = $("meeting-opinions-list");
      if (list && list.children.length === 1) list.firstElementChild.open = true;
    }
    if (isOpinions) deps.getRunCommands().close();
    placeMeetingActions($, !isOpinions && !!state.session && state.session.status !== "closed" && !$("room-chat").hidden);
    if (focus) (isOpinions ? opinionsTab : chatTab)?.focus({ preventScroll: true });
  }

  function paintChatLayout() {
    const loaded = Boolean(state.session);
    const published = hasBoard(state.session);
    const showChat = loaded && (!published || chatVisible);
    tableView.dataset.board = !loaded ? "absent" : published ? "published" : "empty";
    tableView.dataset.chat = showChat ? "on" : "off";
    $("meeting-board").hidden = !published || showChat;
    $("room-chat").hidden = !showChat;
    $("rail-to-board").hidden = !published;
    $("room-chat-toggle").hidden = !published;
    $("room-chat-toggle").setAttribute("aria-expanded", String(showChat));
    const text = SciStationI18n.text;
    const label = showChat ? text("打开议题板", "Open meeting board") : text("打开会议对话", "Open conversation");
    $("room-chat-toggle").title = label;
    $("room-chat-toggle").setAttribute("aria-label", label);
    placeMeetingActions($, showChat && roomTab === "chat" && state.session.status !== "closed");
    if (!showChat) deps.getRunCommands().close();
  }

  function setChatVisible(visible) {
    chatVisible = visible;
    paintChatLayout();
  }

  function openRoomTab(tab, { focus = false } = {}) {
    deps.closeChanges(false);
    deps.getRoom()?.children.close({ restoreFocus: false });
    setRoomTab(tab);
    setChatVisible(true);
    if (focus) {
      (tab === "opinions" ? $("meeting-opinions") : $("run-form").hidden ? $("table-scroll") : $("run-note"))?.focus({ preventScroll: true });
    }
  }

  function clearBoard() {
    deps.getRoom()?.boardPresence.stop();
    deps.getRoom()?.board.clear();
    boardSourceOpener = null;
    $("board-workspace").hidden = true;
    $("setup-view").hidden = !state.draftOpen;
    setRoomTab("chat");
    setChatVisible(true);
    SciContextRail.update();
  }

  function returnToBoard() {
    setChatVisible(false);
    deps.getRoom()?.board.focusTrigger(boardSourceOpener);
    boardSourceOpener = null;
  }

  function chatPosition() {
    const scroll = $("table-scroll");
    const viewport = scroll.getBoundingClientRect?.();
    if (viewport) {
      for (const node of $("rounds").querySelectorAll(".message[id]")) {
        const rect = node.getBoundingClientRect();
        if (rect.bottom > viewport.top) {
          return {
            node,
            id: node.id,
            offset: rect.top - viewport.top,
            top: scroll.scrollTop,
          };
        }
      }
    }
    return { top: scroll.scrollTop };
  }

  function restoreChatPosition(position) {
    requestAnimationFrame(() => {
      const scroll = $("table-scroll");
      const node = position.node?.isConnected
        ? position.node
        : position.id
          ? document.getElementById(position.id)
          : null;
      if (node?.getBoundingClientRect && scroll.getBoundingClientRect) {
        scroll.scrollTop +=
          node.getBoundingClientRect().top -
          scroll.getBoundingClientRect().top -
          position.offset;
      } else {
        scroll.scrollTop = position.top;
      }
    });
  }

  function renderHeading() {
    const projectName = deps.getProjects().available().find((project) => project.id === state.activeProject)?.name;
    const text = SciStationI18n.text;
    const title = state.selected ? identity.sessionTitle(identity.currentSummary()) : text("新建圆桌 · 讨论配置", "New roundtable · Setup");
    $("ai-session-title").textContent = title;
    $("ai-session-scope").textContent = projectName || state.session?.project ||
      (state.activeProject && state.activeProject !== "@global" ? text("项目不可用", "Project unavailable") : text("不关联项目", "No project"));
    $("ai-session-title").title =
      state.view === "table" && state.titleErrors.has(state.selected) && !state.titles.has(state.selected)
        ? "标题暂未生成，可在会话更多操作中重试命名。"
        : title;
    $("ai-session-title").setAttribute(
      "aria-busy",
      String(state.view === "table" && Boolean(state.titleJobs.get(state.selected)?.pending)),
    );
    const inMeeting = state.view === "table" && state.session && state.session.id === state.selected;
    $("chat-toolbar").hidden = !inMeeting;
    $("meeting-mode-status").hidden = !inMeeting;
    $("session-status").hidden = !state.session || state.session.status === "ready";
    document.title = `${title} · ${text("工作圆桌", "Roundtable")}`;
    SciContextRail.update();
  }

  function switchView(view) {
    deps.closeHistoryMenu(false);
    if ($("project-dialog").open) $("project-dialog").close();
    if (view === "files") {
      switchView("table");
      if (deps.allChanges().length) deps.openChanges();
      return;
    }
    state.view = "table";
    const viewURL = new URL(location.href);
    viewURL.searchParams.delete("view");
    if (!deps.isRestoringRoute()) SciStationNav.commitURL(viewURL, "push");
    $("table-view").hidden = false;
    deps.syncBoardPresence();
    if (state.session) deps.schedulePoll();
    if (!state.selected && !$("create-form").hidden) deps.getSetup()?.resume();
    renderHeading();
  }

  function meetingContext() {
    const active = state.view === "table" && state.session && state.session.id === state.selected ? state.session : null;
    if (!active) return null;
    const seats = identity.sessionMembers(active).map((member) => identity.seatName(member)).filter(Boolean);
    return {
      id: active.id,
      project: active.project_id || "",
      title: identity.sessionTitle(active),
      topic: active.topic || "",
      mode: $("meeting-mode-label")?.textContent?.trim() || "",
      access: $("meeting-mode-access")?.textContent?.trim() || "",
      status: statusText(active.status),
      seats,
    };
  }

  function bindLayoutListeners() {
    for (const [toggle, panel] of Object.entries(contextDrawers)) {
      $(toggle).addEventListener("click", () => showRoomDrawer($(panel).hidden ? toggle : ""));
    }
    $("chat-header").addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const active = Object.keys(contextDrawers).find((toggle) => !$(contextDrawers[toggle]).hidden);
      if (active) {
        event.preventDefault();
        showRoomDrawer();
        $(active).focus();
      }
    });
    $("room-tab-chat")?.addEventListener("click", () => openRoomTab("chat"));
    $("room-tab-opinions")?.addEventListener("click", () => openRoomTab("opinions"));
    document.querySelector(".room-panel-tabs")?.addEventListener("keydown", (event) => {
      const tabs = roomTabs();
      const index = tabs.indexOf(document.activeElement);
      if (index < 0 || !tabs.length) return;
      let next = -1;
      if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = tabs.length - 1;
      if (next < 0) return;
      event.preventDefault();
      setRoomTab(tabs[next].id === "room-tab-opinions" ? "opinions" : "chat", { focus: true });
      setChatVisible(true);
    });
    // Match the editor to the transcript even with macOS always-visible scrollbars.
    const chatScroll = $("table-scroll");
    new ResizeObserver(() => {
      const width = chatScroll.offsetWidth - chatScroll.clientWidth;
      $("room-chat").style.setProperty("--chat-scrollbar", width + "px");
    }).observe(chatScroll);
    $("room-chat-toggle").addEventListener("click", () => {
      deps.closeChanges(false);
      deps.getRoom()?.children.close({ restoreFocus: false });
      setChatVisible(!chatVisible);
      if (chatVisible) {
        if (roomTab === "opinions") $("meeting-opinions").focus();
        else ($("run-form").hidden ? $("table-scroll") : $("run-note")).focus();
      } else $("meeting-board").focus();
    });
    $("rail-to-board").addEventListener("click", returnToBoard);
  }

  return {
    showRoomDrawer,
    resetRoomDisclosures,
    setRoomTab,
    paintChatLayout,
    setChatVisible,
    openRoomTab,
    clearBoard,
    returnToBoard,
    chatPosition,
    restoreChatPosition,
    renderHeading,
    switchView,
    meetingContext,
    bindLayoutListeners,
    setBoardSourceOpener(opener) { boardSourceOpener = opener; },
  };
}
