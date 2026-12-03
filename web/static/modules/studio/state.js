// Shared state, storage, notice, API client, and utility helpers for Roundtable studio (#79).

import { SciStationI18n } from "../shared/interface-language.js";

/** @typedef {import('../shared/types.js').StudioState} StudioState */

export const detailText = (value) => (
  typeof value === "string" ? value : value ? JSON.stringify(value) : ""
);

export const cleanTitle = (value) => (
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() : ""
);

export const historyId = (kind, id) => (
  `history-${kind}-${encodeURIComponent(id).replace(/%/g, "_")}`
);

export function storageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch (_) {
    return null;
  }
}

export function storageSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (_) {}
}

export function sessionWorking(session) {
  const continuous = session?.continuous;
  if (session?.status !== "running") return false;
  if (continuous?.manual) return true;
  return !["paused", "completed"].includes(continuous?.status);
}

export function statusText(status) {
  return ({
    ready: "等待主持",
    closed: "会议已结束",
    running: "工作进行中",
    partial: "有工作未完成",
    pending: "等待开始",
    done: "已完成",
    error: "未完成",
    cancelled: "已停止",
    canceled: "已停止",
  })[status] || status || "等待开始";
}

export function createStudioState() {
  return {
    settings: null,
    workspace: "",
    sessions: [],
    selected: null,
    loadingSession: false,
    session: null,
    activeProject: null,
    rebinding: false,
    projectListStatus: "loading",
    draftOpen: false,
    view: "table",
    writing: false,
    poll: null,
    roundsKey: "",
    historyKey: "",
    seatKeys: {},
    expandedSeats: new Set(),
    files: [],
    file: null,
    fileText: "",
    fileRawText: "",
    diff: null,
    filesSession: null,
    anchor: "",
    fileRequest: 0,
    fileListRequest: 0,
    fileRefreshRequest: 0,
    fileLoading: false,
    savingFile: false,
    diskChanged: null,
    workspaceKey: "",
    workspaceSyncing: false,
    workspacePending: false,
    settingsDirty: false,
    filePanelOpen: false,
    panelOpener: null,
    reviewCache: new Map(),
    reviewUnit: "lines",
    metricsWorker: null,
    metricRequests: new Map(),
    reviewSummaries: new Map(),
    reviewQueue: [],
    reviewActive: 0,
    reviewEpoch: 0,
    enteredSessions: new Set(),
    titleAttempts: new Set(),
    titleJobs: new Map(),
    titles: new Map(),
    titleErrors: new Map(),
    menuSession: null,
    menuOpener: null,
    dialogOpener: null,
    actionToast: null,
    cancelling: false,
    discussionChoices: new Map(),
    agendaNote: "",
  };
}

export function createNoticeController({ $, getRetryFallback }) {
  let retryNotice = null;
  function showError(error, retry = null) {
    retryNotice = retry;
    $("retry-connect").textContent = retry
      ? SciStationI18n.text("重试", "Retry")
      : SciStationI18n.text("重新连接", "Reconnect");
    $("notice-text").textContent = error.message || String(error);
    $("notice").hidden = false;
  }
  function clearError() {
    retryNotice = null;
    $("notice").hidden = true;
  }
  function retryError() {
    const retry = retryNotice || getRetryFallback();
    clearError();
    return retry();
  }
  return { showError, clearError, retryError };
}

export function createStudioApi(fetchImpl = fetch) {
  return async function api(path, body, poll = null) {
    const response = await fetchImpl(`/api/studio${path}`, {
      cache: "no-store",
      ...(body === undefined
        ? { headers: poll?.etag ? { "If-None-Match": poll.etag } : {} }
        : {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Roundtable": "1",
            },
            body: JSON.stringify(body),
          }),
    });
    if (poll && response.status === 304) return null;
    if (poll && response.ok) poll.etag = response.headers.get("ETag") || "";
    let result;
    try {
      result = await response.json();
    } catch (_) {
      throw new Error("本机服务返回了无法读取的内容。");
    }
    if (!response.ok) {
      const error = new Error(
        typeof result.error === "string"
          ? result.error
          : result.error?.message || result.message || `请求未完成（${response.status}）`,
      );
      error.status = response.status;
      error.unreadableSession = result.unreadable_session;
      error.session = result.session;
      throw error;
    }
    return result;
  };
}

export function scrollToMessage($, target, block = "start") {
  const scroll = $("table-scroll");
  if (!target || !$("rounds").contains(target)) return;
  if (!target.getBoundingClientRect || !scroll.getBoundingClientRect) {
    scroll.scrollTop = block === "end" ? scroll.scrollHeight : 0;
    return;
  }
  const frame = scroll.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  const top = scroll.scrollTop + rect.top - frame.top - scroll.clientTop;
  scroll.scrollTop = Math.max(
    0,
    block === "end" ? top + rect.height - scroll.clientHeight : top,
  );
}
