// Session history list, title generation, context menu, and project path dialog (#79).

import { RoundtableIcons } from "../shared/ui-icons.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { sessionProjectKey } from "./projects.js";
import { setIcon } from "./dom.js";
import { cleanTitle, historyId } from "./state.js";

export function scopedRoundtables(sessions, scope) {
  return sessions.filter((session) => session.conversation_mode === "roundtable" && sessionProjectKey(session) === scope);
}

export function archivedRoundtables(sessions) {
  return sessions.filter((session) => session.conversation_mode === "roundtable" && !session.project_id && session.project);
}

export function createHistoryController(deps) {
  const { $, state, api, identity } = deps;

  function menuSummary() {
    return (
      state.sessions.find((session) => session.id === state.menuSession) ||
      (state.session?.id === state.menuSession ? state.session : null)
    );
  }

  function updateHistoryMenu() {
    if (!state.menuSession) return;
    const summary = menuSummary();
    const path = summary?.project || "";
    $("menu-project-path").textContent = path || "未记录项目路径";
    $("menu-project-path").title = path;
    $("menu-view-project").disabled = !path;
    $("menu-copy-project").disabled = !path;
    const canRetry =
      summary?.status !== "closed" &&
      state.enteredSessions.has(state.menuSession) &&
      !state.titles.has(state.menuSession) &&
      !cleanTitle(summary?.title);
    $("menu-regenerate-title").hidden = !canRetry;
    $("title-menu-separator").hidden = !canRetry;
    $("menu-regenerate-title").disabled = Boolean(state.titleJobs.get(state.menuSession)?.pending);
    $("menu-regenerate-title").textContent = state.titleJobs.get(state.menuSession)?.pending
      ? "正在命名…"
      : "重试命名";
    $("menu-regenerate-title").title = state.titleErrors.get(state.menuSession) || "";
  }

  function menuItems() {
    return [
      $("menu-view-project"),
      $("menu-copy-project"),
      $("menu-regenerate-title"),
    ].filter((button) => !button.disabled && !button.hidden);
  }

  function closeHistoryMenu(restoreFocus = true) {
    const opener = state.menuOpener;
    const id = state.menuSession;
    $("history-menu").hidden = true;
    state.menuSession = null;
    state.menuOpener = null;
    const current = id ? document.getElementById(historyId("more", id)) : null;
    if (current) current.setAttribute("aria-expanded", "false");
    if (restoreFocus) {
      (current || (opener?.isConnected ? opener : null))?.focus({ preventScroll: true });
    }
  }

  function openHistoryMenu(id, { x, y, opener } = {}) {
    closeHistoryMenu(false);
    state.menuSession = id;
    state.menuOpener = opener;
    updateHistoryMenu();
    if (opener) opener.setAttribute("aria-expanded", "true");
    const menu = $("history-menu");
    menu.hidden = false;
    const point = opener?.getBoundingClientRect?.() || { left: 8, bottom: 8 };
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(x ?? point.left, innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y ?? point.bottom, innerHeight - rect.height - 8))}px`;
    (menuItems()[0] || menu).focus({ preventScroll: true });
  }

  function showHistoryFeedback(text) {
    clearTimeout(state.actionToast);
    $("history-action-status").textContent = text;
    $("history-action-status").hidden = false;
    state.actionToast = setTimeout(() => {
      $("history-action-status").hidden = true;
    }, 1800);
  }

  function showProjectPath(summary, opener = state.menuOpener) {
    if (!summary?.project) return;
    state.dialogOpener = opener?.id || historyId("more", summary.id);
    closeHistoryMenu(false);
    $("project-dialog-path").value = summary.project;
    $("project-copy-status").textContent = "";
    if (!$("project-dialog").open) $("project-dialog").showModal();
    $("project-dialog-path").focus({ preventScroll: true });
  }

  async function copyProjectPath(path, summary, opener) {
    if (!path) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(path);
      if ($("project-dialog").open) $("project-copy-status").textContent = "已复制";
      else showHistoryFeedback("项目路径已复制");
    } catch (_) {
      if (!$("project-dialog").open) showProjectPath(summary || { project: path }, opener);
      $("project-dialog-path").focus({ preventScroll: true });
      $("project-dialog-path").select();
      $("project-copy-status").textContent = "路径已选中，请按 ⌘C 复制。";
    }
  }

  function renderHistory() {
    const key = JSON.stringify([
      state.selected,
      state.activeProject,
      state.sessions,
      [...state.titleJobs].map(([id, job]) => [id, job.pending, state.titleErrors.has(id)]),
    ]);
    if (key === state.historyKey) return;
    state.historyKey = key;
    const archive = $("studio-legacy-archive");
    const legacy = archivedRoundtables(state.sessions);
    archive.hidden = !legacy.length;
    archive.querySelector("ul").replaceChildren(...legacy.map((item) => {
      const li = document.createElement("li");
      const link = document.createElement("a");
      link.href = "/studio?session=" + encodeURIComponent(item.id);
      link.textContent = identity.sessionTitle(item);
      if (item.id === state.selected) link.setAttribute("aria-current", "page");
      link.addEventListener("click", (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        deps.openSession(item.id);
      });
      li.append(link);
      return li;
    }));
    const rows = [];
    for (const session of scopedRoundtables(state.sessions, state.activeProject)) {
      const row = document.createElement("div");
      row.className = `history-row${session.id === state.selected ? " selected" : ""}`;
      row.dataset.sessionId = session.id;
      const button = document.createElement("button");
      button.className = "button ghost history-item";
      button.type = "button";
      button.id = historyId("open", session.id);
      if (session.id === state.selected) button.setAttribute("aria-current", "page");
      const title = document.createElement("span");
      title.className = "history-topic";
      title.textContent = identity.sessionTitle(session);
      const icon = RoundtableIcons.iconNode("roundtable");
      if (icon) button.append(icon);
      button.append(title);
      button.addEventListener("click", () => deps.openSession(session.id));
      const more = document.createElement("button");
      more.className = "history-more icon-button";
      more.type = "button";
      more.id = historyId("more", session.id);
      more.setAttribute("aria-label", SciStationI18n.text("更多操作", "More actions") + " · " + title.textContent);
      more.setAttribute("aria-haspopup", "menu");
      more.setAttribute("aria-expanded", String(state.menuSession === session.id));
      more.title = more.getAttribute("aria-label");
      setIcon(more, "more");
      more.addEventListener("click", (event) => {
        event.stopPropagation();
        openHistoryMenu(session.id, { opener: more });
      });
      const menuKey = (event) => {
        if (
          event.key === "ContextMenu" ||
          (event.shiftKey && event.key === "F10") ||
          (event.target === more && event.key === "ArrowDown")
        ) {
          event.preventDefault();
          event.stopPropagation();
          openHistoryMenu(session.id, { opener: more });
        }
      };
      row.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        event.stopPropagation();
        openHistoryMenu(session.id, { x: event.clientX, y: event.clientY, opener: more });
      });
      row.addEventListener("keydown", menuKey);
      row.append(button, more);
      rows.push(row);
    }
    if (!rows.length) {
      const empty = document.createElement("p");
      empty.className = "empty-row";
      empty.textContent = SciStationI18n.text("暂无圆桌会话", "No roundtables yet");
      rows.push(empty);
    }
    $("history").replaceChildren(...rows);
  }

  function requestTitle(id, { force = false } = {}) {
    if (!id || !state.enteredSessions.has(id)) return Promise.resolve(null);
    const active = state.session?.id === id ? state.session : null;
    if (!force && (active?.board?.source_seat || ["pending", "drafting", "failed"].includes(active?.agenda_draft_status))) {
      return Promise.resolve(null);
    }
    const current = state.titleJobs.get(id);
    if (current?.pending) return current.promise;
    const known =
      state.sessions.find((item) => item.id === id) ||
      (state.session?.id === id ? state.session : null);
    if (
      known?.status === "closed" ||
      state.titles.has(id) ||
      cleanTitle(known?.title) ||
      (!force && state.titleAttempts.has(id))
    ) {
      return Promise.resolve(null);
    }
    state.titleAttempts.add(id);
    state.titleErrors.delete(id);
    const job = { pending: true, generation: (current?.generation || 0) + 1 };
    job.promise = new Promise((resolve) => {
      job.timer = setTimeout(async () => {
        let value = null;
        try {
          const result = await api(`/sessions/${encodeURIComponent(id)}/title`, {});
          value = cleanTitle(result.title);
          if (!value) throw new Error("未返回有效标题。");
          if (state.titleJobs.get(id) !== job) return;
          if (state.session?.id === id && state.session.board?.source_seat) value = state.session.board.title;
          state.titles.set(id, value);
          state.titleErrors.delete(id);
          const summary = state.sessions.find((item) => item.id === id);
          if (summary) summary.title = value;
          if (state.session?.id === id) state.session.title = value;
          renderHistory();
        } catch (error) {
          if (state.titleJobs.get(id) === job) {
            state.titleErrors.set(id, error.message || "标题生成失败。");
          }
        } finally {
          job.pending = false;
          renderHistory();
          if (state.selected === id) deps.renderHeading();
          updateHistoryMenu();
          resolve(value);
        }
      }, 120);
    });
    state.titleJobs.set(id, job);
    renderHistory();
    if (state.selected === id) deps.renderHeading();
    updateHistoryMenu();
    return job.promise;
  }

  async function loadHistory() {
    const result = await api("/sessions");
    state.sessions = result.sessions || [];
    deps.recovery.render(result.unreadable_sessions);
    renderHistory();
  }

  function bindHistoryListeners() {
    $("menu-view-project").addEventListener("click", () => showProjectPath(menuSummary()));
    $("menu-copy-project").addEventListener("click", () => {
      const summary = menuSummary();
      const opener = state.menuOpener;
      closeHistoryMenu(true);
      copyProjectPath(summary?.project, summary, opener);
    });
    $("menu-regenerate-title").addEventListener("click", () => {
      const id = state.menuSession;
      closeHistoryMenu(true);
      requestTitle(id, { force: true });
    });
    for (const id of ["close-project-dialog", "done-project-dialog"]) {
      $(id).addEventListener("click", () => $("project-dialog").close());
    }
    $("copy-project-dialog").addEventListener("click", () => copyProjectPath($("project-dialog-path").value));
    $("project-dialog").addEventListener("close", () => {
      const opener = state.dialogOpener ? document.getElementById(state.dialogOpener) : null;
      opener?.focus({ preventScroll: true });
    });
    document.addEventListener("pointerdown", (event) => {
      if (!$("history-menu").hidden && !$("history-menu").contains(event.target)) closeHistoryMenu(false);
    });
    const historyScroller = $("history").closest(".workspace-sidebar-scroll") || $("history");
    historyScroller.addEventListener("scroll", () => closeHistoryMenu(false));
    window.addEventListener("resize", () => closeHistoryMenu(false));
    window.addEventListener("blur", () => closeHistoryMenu(false));
    document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented) return;
      if (deps.getRoom()?.reportUI.isOpen() || deps.getPluginsUI()?.isOpen()) return;
      if ($("project-dialog").open) return;
      if (!$("history-menu").hidden) {
        const items = menuItems();
        const index = items.indexOf(document.activeElement);
        if (["Escape", "Tab"].includes(event.key)) {
          event.preventDefault();
          closeHistoryMenu(true);
          return;
        }
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? items.length - 1
                : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
          items[next]?.focus({ preventScroll: true });
          return;
        }
      }
      if (event.key === "Escape" && state.filePanelOpen) {
        event.preventDefault();
        deps.closeChanges();
      }
    });
  }

  return {
    requestTitle,
    renderHistory,
    menuSummary,
    updateHistoryMenu,
    menuItems,
    openHistoryMenu,
    closeHistoryMenu,
    showHistoryFeedback,
    showProjectPath,
    copyProjectPath,
    loadHistory,
    bindHistoryListeners,
  };
}
