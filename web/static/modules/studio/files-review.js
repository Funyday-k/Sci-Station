// Workspace file editor, patch review queue, review worker metrics, and diff panel (#79).

import { loadStudioStyle } from "./styles.js";
import { renderDiffContent } from "./diff.js";
import { closedFileCatalog } from "./rounds.js";
import { adaptPlatformCopy } from "../shared/platform.js";

export const normalizeNewlines = (text) => String(text).replace(/\r\n|\r/g, "\n");

export function restoreNewlines(original, edited) {
  const normalized = normalizeNewlines(original);
  const next = normalizeNewlines(edited);
  if (normalized === next) return original;
  const before = normalized.split("\n");
  const after = next.split("\n");
  const endings = original.match(/\r\n|\r|\n/g) || [];
  let prefix = 0;
  let suffix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++;
  }
  const local = endings.slice(
    Math.max(0, prefix - 1),
    Math.max(prefix + 1, before.length - suffix),
  );
  const counts = new Map();
  for (const ending of local.length ? local : endings) {
    counts.set(ending, (counts.get(ending) || 0) + 1);
  }
  const preferred = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || "\n";
  // Keep unchanged edge lines' separators; align replacement lines with the old interval.
  return after
    .map((line, index) => {
      if (index === after.length - 1) return line;
      const oldIndex = index >= after.length - suffix ? before.length - after.length + index : index;
      return line + (endings[oldIndex] || preferred);
    })
    .join("");
}

export function reviewCounts(record, unit = "lines") {
  const value = unit === "lines"
    ? record?.serverLines || record?.metrics?.lines
    : record?.metrics?.[unit];
  return value && Number.isFinite(value.added) && Number.isFinite(value.removed) ? value : null;
}

export function countLabel(record, unit = "lines") {
  const counts = reviewCounts(record, unit);
  return counts
    ? `+${counts.added} −${counts.removed} ${{ lines: "行", characters: "字", words: "词" }[unit]}`
    : record?.loading || !record?.metrics
      ? "核对中…"
      : "精确统计不可用";
}

export function metricReason(reason) {
  return ({
    "missing-unified-diff": "缺少可核对的统一补丁。",
    "diff-size-budget-exceeded": "补丁较大，暂不提供精确字词统计。",
    "incomplete-or-invalid-hunk": "补丁片段不完整，无法可靠统计。",
    "unsupported-hunk-header": "这份补丁的片段格式暂不支持。",
    "unsupported-diff-content": "这份补丁含暂不支持的内容。",
    "no-unified-hunks": "没有可核对的行补丁。",
    "unicode-segmenter-unavailable": "当前环境不支持精确字词分段。",
    "fragment-size-budget-exceeded": "改动片段较大，暂不提供精确字词统计。",
    "tokenization-budget-exceeded": "文本较大，暂不提供精确字词统计。",
    "exact-comparison-budget-exceeded": "精确比较超过本机统计预算。",
    "worker-comparison-failed": "统计服务暂不可用。",
  })[reason] || reason || "";
}

export function createFilesReviewController(deps) {
  const { $, state, api, sessionPath, showError, clearError } = deps;
  let reviewOpenRequest = 0;

  function hasFileDraft() {
    return Boolean(state.file && $("file-editor").value !== state.fileText);
  }

  function dirtyFile() {
    return Boolean(state.file && (state.file.version === "missing" || hasFileDraft()));
  }

  function fileControls() {
    const reviewing = Boolean(state.diff);
    const closed = state.session?.status === "closed";
    for (const id of ["copy-file", "reload-file"]) $(id).hidden = reviewing;
    $("save-file").hidden = reviewing || closed;
    $("edit-diff").hidden = !reviewing;
    $("edit-diff").textContent = closed ? "查看此文件" : "编辑此文件";
    $("file-dirty").hidden = !dirtyFile();
    $("file-dirty").textContent = state.file?.version === "missing" ? "新文件 · 尚未保存" : "有未保存修改";
    $("file-editor").readOnly = closed || state.fileLoading;
    $("save-file").disabled =
      closed || !dirtyFile() || state.writing || state.fileLoading || Boolean(state.diskChanged);
    $("reload-file").disabled = !state.file || state.fileLoading || state.savingFile;
    $("copy-file").disabled = !state.file || state.fileLoading;
    $("file-change-notice").hidden = !state.diskChanged;
    if (state.diskChanged) {
      $("file-change-text").textContent = "磁盘上的文件已变化。你的草稿已保留，请复制草稿，或重新载入后核对。";
    }
  }

  function resetFiles() {
    state.reviewEpoch++;
    state.reviewCache.clear();
    state.reviewSummaries.clear();
    state.reviewQueue = [];
    state.metricRequests.clear();
    state.metricsWorker?.terminate();
    state.metricsWorker = null;
    state.fileRequest++;
    state.fileRefreshRequest++;
    state.fileListRequest++;
    state.fileLoading = false;
    state.diskChanged = null;
    state.workspaceKey = "";
    state.files = [];
    state.fileText = "";
    state.fileRawText = "";
    state.workspacePending = false;
    $("file-change-notice").hidden = true;
    fileControls();
  }

  function canLeaveFile() {
    return !dirtyFile() || window.confirm("当前文件还有未保存的修改。是否放弃这些修改？");
  }

  async function openChanges(change = null, opener = document.activeElement) {
    if (!state.session || !deps.allChanges().length) return;
    const id = state.selected;
    const request = ++reviewOpenRequest;
    try {
      await loadStudioStyle("studio-diff.css");
    } catch (error) {
      if (request === reviewOpenRequest && state.selected === id) {
        showError(error, () => {
          if (request === reviewOpenRequest && state.selected === id) return openChanges(change, opener);
        });
      }
      return;
    }
    if (request !== reviewOpenRequest || state.selected !== id || !state.session || !deps.allChanges().length) return;
    if (state.view !== "table") deps.switchView("table");
    window.dispatchEvent(new CustomEvent("roundtable:sidepanel-open", { detail: "review" }));
    const position = deps.chatPosition();
    state.filePanelOpen = true;
    state.panelOpener = opener;
    $("files-view").hidden = false;
    $("files-toggle").setAttribute("aria-expanded", "true");
    const selected = change || state.diff || deps.allChanges().at(-1);
    if (selected) (deps.onShowDiff || showDiff)(selected);
    (deps.onLoadFiles || loadFiles)().catch(showError);
    deps.restoreChatPosition(position);
    $("close-changes").focus({ preventScroll: true });
  }

  function closeChanges(restoreFocus = true) {
    reviewOpenRequest++;
    if (!state.filePanelOpen) {
      $("files-view").hidden = true;
      return;
    }
    const position = deps.chatPosition();
    state.filePanelOpen = false;
    $("files-view").hidden = true;
    $("files-toggle").setAttribute("aria-expanded", "false");
    deps.restoreChatPosition(position);
    if (restoreFocus) {
      const target = state.panelOpener?.getClientRects().length
        ? state.panelOpener
        : $("meeting-actions-toggle");
      target.focus({ preventScroll: true });
    }
  }

  function renderFiles() {
    const query = $("file-filter").value.toLowerCase();
    $("file-list").replaceChildren();
    const filtered = state.files.filter((path) => path.toLowerCase().includes(query));
    if (!filtered.length) {
      const p = document.createElement("p");
      p.className = "quiet";
      p.textContent = state.files.length ? "没有匹配的文件。" : "项目中暂无可显示文件。";
      $("file-list").append(p);
    }
    for (const path of filtered) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `button ghost small file-item${state.file?.path === path ? " selected" : ""}`;
      button.textContent = path;
      button.addEventListener("click", () => openFile(path));
      $("file-list").append(button);
    }
  }

  function resolveRevision(change) {
    if (change.revision) return change;
    const existing = deps.allChanges().findLast(
      (item) =>
        item.path === change.path &&
        item.before === change.before &&
        item.after === change.after &&
        (!change.round || item.round === change.round) &&
        (!change.seat || item.seat === change.seat),
    );
    return existing ? { ...existing, ...change, revision: existing.revision } : change;
  }

  function reviewKey(change) {
    return JSON.stringify([
      state.selected,
      change.path,
      change.before,
      change.after,
      change.revision || "current",
    ]);
  }

  function summarizeReview(record) {
    state.reviewSummaries.delete(record.key);
    state.reviewSummaries.set(record.key, {
      serverLines: record.serverLines,
      metrics: record.metrics
        ? {
            status: record.metrics.status,
            lines: record.metrics.lines,
            reason: record.metrics.reason,
          }
        : null,
      loading: record.loading,
      error: record.error,
    });
    while (state.reviewSummaries.size > 256) {
      state.reviewSummaries.delete(state.reviewSummaries.keys().next().value);
    }
  }

  function analyzeReview(record) {
    try {
      if (!state.metricsWorker) {
        state.metricsWorker = new Worker(new URL("./review-worker.js", import.meta.url), { type: "module" });
        state.metricsWorker.onmessage = (event) => {
          const request = state.metricRequests.get(event.data.id);
          if (!request) return;
          state.metricRequests.delete(event.data.id);
          const current = state.reviewCache.get(request.key);
          if (!current || current.metricVersion !== request.version) return;
          current.metrics = event.data.metrics;
          summarizeReview(current);
          paintReviewCounts();
        };
        state.metricsWorker.onerror = () => {
          for (const cached of state.reviewCache.values()) {
            if (!cached.metrics) {
              cached.metrics = { status: "unavailable", reason: "统计服务暂不可用。", lines: null };
            }
          }
          paintReviewCounts();
        };
      }
      record.metricVersion = (record.metricVersion || 0) + 1;
      const id = `${record.key}:${record.metricVersion}`;
      state.metricRequests.set(id, { key: record.key, version: record.metricVersion });
      state.metricsWorker.postMessage({ id, diff: record.diff, path: record.change.path });
    } catch (_) {
      record.metrics = { status: "unavailable", reason: "统计服务暂不可用。", lines: null };
    }
  }

  function drainReviewQueue() {
    while (state.reviewActive < 3 && state.reviewQueue.length) {
      const task = state.reviewQueue.shift();
      state.reviewActive++;
      Promise.resolve()
        .then(task)
        .finally(() => {
          state.reviewActive--;
          drainReviewQueue();
        });
    }
  }

  function ensureReview(raw, analyze = true) {
    const change = resolveRevision(raw);
    const key = reviewKey(change);
    if (state.reviewCache.has(key)) {
      const existing = state.reviewCache.get(key);
      state.reviewCache.delete(key);
      state.reviewCache.set(key, existing);
      if (analyze && !existing.analyze) {
        existing.analyze = true;
        if (existing.normalized && !existing.metrics) analyzeReview(existing);
      }
      return existing;
    }
    const record = {
      key,
      change,
      diff: change.diff || "",
      loading: true,
      metrics: null,
      serverLines: null,
      error: "",
      analyze,
      normalized: false,
    };
    state.reviewCache.set(key, record);
    while (state.reviewCache.size > 32) {
      const oldest = [...state.reviewCache.keys()].find(
        (candidate) => !state.diff || candidate !== reviewKey(state.diff),
      );
      if (!oldest) break;
      state.reviewCache.delete(oldest);
    }
    const id = state.selected;
    const epoch = state.reviewEpoch;
    state.reviewQueue.push(async () => {
      if (epoch !== state.reviewEpoch || id !== state.selected) return;
      try {
        if (!change.before || !change.after) {
          throw new Error("这份记录缺少修订版本，正在显示原始补丁。");
        }
        const params = new URLSearchParams({
          path: change.path,
          before: change.before,
          after: change.after,
        });
        const result = await api(`/sessions/${encodeURIComponent(id)}/review?${params}`);
        if (epoch !== state.reviewEpoch || id !== state.selected) return;
        if (typeof result.diff !== "string") throw new Error("未取得可核对的规范补丁。");
        record.diff = result.diff;
        if (
          Number.isInteger(result.added) &&
          Number.isInteger(result.removed) &&
          result.added >= 0 &&
          result.removed >= 0
        ) {
          record.serverLines = { added: result.added, removed: result.removed };
        }
        record.metrics = null;
        record.normalized = true;
        if (record.analyze) analyzeReview(record);
      } catch (error) {
        record.error = error.message || "暂时无法核对这份补丁。";
        record.metrics = { status: "unavailable", reason: record.error, lines: null };
      } finally {
        if (epoch !== state.reviewEpoch || id !== state.selected) return;
        record.loading = false;
        summarizeReview(record);
        if (state.selected === id && state.diff && reviewKey(state.diff) === key) paintCurrentReview();
        paintReviewCounts();
      }
    });
    drainReviewQueue();
    return record;
  }

  function paintReviewCounts() {
    for (const element of document.querySelectorAll("[data-review-key]")) {
      const record =
        state.reviewCache.get(element.dataset.reviewKey) ||
        state.reviewSummaries.get(element.dataset.reviewKey);
      element.textContent = countLabel(record);
      element.title = metricReason(record?.metrics?.reason) || "实际补丁中的新增与删除行数";
    }
    if (state.diff) {
      const record = state.reviewCache.get(reviewKey(state.diff));
      $("review-stats").textContent = countLabel(record, state.reviewUnit);
      const definition = {
        lines: "此修订实际新增、删除的行数。",
        characters: "字：排除空白的可见字符，按文档源文件。",
        words: "词：按中英文分词，按文档源文件。",
      }[state.reviewUnit];
      $("review-stats").title = [definition, metricReason(record?.metrics?.reason)].filter(Boolean).join(" ");
      $("review-unit").hidden = !record?.metrics?.document;
      $("review-unit").title = "行｜字（排除空白的可见字符）｜词（中英文分词），均按文档源文件。";
      for (const option of $("review-unit").querySelectorAll("option")) {
        if (option.value !== "lines") {
          option.disabled = !reviewCounts(record, option.value);
          option.textContent = `${option.value === "characters" ? "字" : "词"}${option.disabled ? "（暂不可用）" : ""}`;
        }
      }
    }
  }

  function paintCurrentReview() {
    if (!state.diff) return;
    const record = state.reviewCache.get(reviewKey(state.diff));
    if (!record) return;
    $("diff-content").classList.toggle(
      "document-diff",
      record.metrics?.document ??
        /\.(?:tex|ltx|latex|md|mdx|markdown|mdown|mkd|txt|text|rst|rest|org|adoc|asciidoc)$/i.test(record.change.path),
    );
    renderDiffContent($("diff-content"), record);
    const { change } = record;
    const missingVersions = !change.before || !change.after;
    const missingPatch = !record.loading && !record.diff && (missingVersions || change.before !== change.after);
    let reviewNote = "";
    if (missingPatch) reviewNote = "这份历史记录没有可显示的补丁。";
    else if (record.error) {
      reviewNote = missingVersions
        ? "这份历史记录缺少版本信息。当前显示当时保存的原始补丁。"
        : "当前显示原始补丁，精确统计不可用。";
    }
    $("review-note").hidden = !reviewNote;
    $("review-note").textContent = reviewNote;
    $("review-note").title = record.error;
    $("retry-review").hidden = !record.error || missingVersions;
    paintReviewCounts();
  }

  function revisionContext(change) {
    if (change.seat === "user") {
      if (change.round === 0) return "会前 · 主持人";
      return change.round ? `第 ${change.round} 轮 · 主持人` : "主持人 · 轮次未记录";
    }
    return change.round
      ? `第 ${change.round} 轮 · ${deps.identity.sourceIdentity(change.seat, state.session, change.round, change).label}`
      : "当前保存";
  }

  function renderChanges() {
    if (!state.filePanelOpen) return;
    const list = $("changes-list");
    list.replaceChildren();
    const latest = new Map();
    for (const change of deps.allChanges()) latest.set(change.path, change);
    for (const change of [...latest.values()].reverse()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `button ghost small file-item review-file${state.diff?.path === change.path ? " selected" : ""}`;
      const path = document.createElement("span");
      path.textContent = change.path;
      button.append(path);
      const count = document.createElement("span");
      count.className = "review-file-count";
      count.dataset.reviewKey = reviewKey(change);
      button.append(count);
      button.addEventListener("click", () => showDiff(change));
      list.append(button);
      if (!state.reviewSummaries.has(reviewKey(change))) ensureReview(change, false);
    }
    paintReviewCounts();
  }

  function showDiff(raw) {
    const change = resolveRevision(raw);
    state.diff = change;
    state.reviewUnit = "lines";
    $("review-unit").value = "lines";
    $("file-path").textContent = change.path;
    const revisions = deps.allChanges().filter((item) => item.path === change.path);
    const latest = revisions.at(-1);
    const canIdentifyLatest = state.session?.status !== "closed" || closedFileCatalog(state.session).hasChronology;
    const isLatest = canIdentifyLatest && latest && reviewKey(latest) === reviewKey(change);
    $("diff-title").textContent = `${isLatest ? "最新 · " : ""}${revisionContext(change)}`;
    const select = $("review-revision");
    select.replaceChildren();
    for (const [index, revision] of revisions.entries()) {
      const option = document.createElement("option");
      option.value = reviewKey(revision);
      option.textContent = `${canIdentifyLatest && index === revisions.length - 1 ? "最新 · " : ""}修订 ${index + 1} · ${revisionContext(revision)}`;
      select.append(option);
    }
    if (!revisions.some((item) => reviewKey(item) === reviewKey(change))) {
      const option = document.createElement("option");
      option.value = reviewKey(change);
      option.textContent = "当前保存";
      select.append(option);
    }
    select.value = reviewKey(change);
    select.hidden = revisions.length < 2;
    ensureReview(change);
    paintCurrentReview();
    $("diff-pane").hidden = false;
    $("file-editor").hidden = true;
    $("editor-empty").hidden = true;
    fileControls();
    renderChanges();
  }

  async function loadFiles(force = false) {
    $("files-empty").hidden = Boolean(state.session);
    $("file-workspace").hidden = !state.session;
    if (!state.session) return;
    renderChanges();
    if (state.filesSession === state.selected && !force) {
      renderFiles();
      return;
    }
    const id = state.selected;
    const request = ++state.fileListRequest;
    const result = await api(sessionPath("/files"));
    if (state.selected !== id || request !== state.fileListRequest) return;
    state.files = (result.files || [])
      .map((file) => (typeof file === "string" ? file : file.path))
      .filter(Boolean);
    state.filesSession = id;
    renderFiles();
    if (!state.file && !state.diff) {
      $("editor-empty").hidden = false;
      $("file-editor").hidden = true;
      $("diff-pane").hidden = true;
      $("file-path").textContent = "选择一个文件";
      $("save-file").disabled = true;
      $("file-dirty").hidden = true;
      fileControls();
    }
  }

  function showFile(file, { preserveScroll = false } = {}) {
    const scrollTop = $("file-editor").scrollTop;
    state.file = file;
    state.fileRawText = file.text || "";
    state.diskChanged = null;
    $("file-editor").value = normalizeNewlines(state.fileRawText);
    state.fileText = $("file-editor").value;
    $("file-path").textContent = file.path;
    if (preserveScroll) $("file-editor").scrollTop = scrollTop;
    if (!state.diff) {
      $("file-editor").hidden = false;
      $("editor-empty").hidden = true;
      $("diff-pane").hidden = true;
    }
    fileControls();
    renderFiles();
  }

  async function openFile(path) {
    if (state.savingFile || !canLeaveFile()) return;
    const id = state.selected;
    const request = ++state.fileRequest;
    state.fileRefreshRequest++;
    state.fileLoading = true;
    fileControls();
    try {
      const file = await api(`${sessionPath("/file")}?path=${encodeURIComponent(path)}`);
      if (state.selected !== id || request !== state.fileRequest) return;
      state.diff = null;
      showFile(file);
    } catch (error) {
      if (state.selected === id && request === state.fileRequest) showError(error);
    } finally {
      if (request === state.fileRequest) {
        state.fileLoading = false;
        fileControls();
      }
    }
  }

  async function refreshOpenFile() {
    if (!state.file || state.fileLoading || state.savingFile) return;
    const id = state.selected;
    const file = state.file;
    const selection = state.fileRequest;
    const request = ++state.fileRefreshRequest;
    const fresh = await api(`${sessionPath("/file")}?path=${encodeURIComponent(file.path)}`);
    if (
      state.selected !== id ||
      selection !== state.fileRequest ||
      request !== state.fileRefreshRequest ||
      state.file?.path !== file.path ||
      state.savingFile
    ) return;
    if (fresh.version === state.file.version) return;
    if (hasFileDraft()) {
      state.diskChanged = fresh;
      fileControls();
    } else {
      showFile(fresh, { preserveScroll: true });
    }
  }

  async function refreshWorkspace() {
    state.workspacePending = true;
    if (state.workspaceSyncing) return;
    state.workspaceSyncing = true;
    try {
      while (state.workspacePending) {
        state.workspacePending = false;
        const id = state.selected;
        const results = await Promise.allSettled([loadFiles(true), refreshOpenFile()]);
        if (state.selected !== id) continue;
        const failure = results.find((result) => result.status === "rejected");
        if (failure) showError(failure.reason);
      }
    } finally {
      state.workspaceSyncing = false;
    }
  }

  function bindFileListeners() {
    $("file-editor").addEventListener("input", fileControls);
    $("new-file-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const path = $("new-file-path").value.trim();
      if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").includes("..") || path === ".") {
        showError(new Error("请输入项目内的相对文件路径，例如 notes/task.md。"));
        return;
      }
      await openFile(path);
    });
    $("reload-file").addEventListener("click", () => {
      if (state.file) openFile(state.file.path);
    });
    $("copy-file").addEventListener("click", async () => {
      const text = $("file-editor").value;
      try {
        if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
        await navigator.clipboard.writeText(text);
        $("file-change-text").textContent = "草稿已复制。";
      } catch (_) {
        $("diff-pane").hidden = true;
        $("file-editor").hidden = false;
        $("file-editor").focus({ preventScroll: true });
        $("file-editor").select();
        $("file-change-text").textContent = adaptPlatformCopy("草稿已选中，请按 ⌘C 复制。");
      }
      $("file-change-notice").hidden = false;
    });
    $("save-file").addEventListener("click", async () => {
      if (
        !state.file || state.writing || state.session?.status === "closed" ||
        state.fileLoading || state.diskChanged || !dirtyFile()
      ) return;
      const id = state.selected;
      const file = state.file;
      const selection = state.fileRequest;
      const editorText = $("file-editor").value;
      const text = restoreNewlines(state.fileRawText, editorText);
      state.writing = true;
      state.savingFile = true;
      fileControls();
      clearError();
      try {
        const result = await api(sessionPath("/file"), { path: file.path, text, version: file.version });
        if (state.selected !== id || selection !== state.fileRequest) return;
        state.fileText = editorText;
        state.fileRawText = text;
        const fresh = await api(`${sessionPath("/file")}?path=${encodeURIComponent(file.path)}`);
        if (state.selected !== id || selection !== state.fileRequest) return;
        state.file = fresh;
        if (fresh.text !== text) state.diskChanged = fresh;
        if (result.diff) showDiff(result);
        await loadFiles(true);
      } catch (error) {
        if (error.status === 409) {
          state.diskChanged = { path: file.path };
          showError(new Error("文件已被其他工作改动。你的草稿已保留，请复制或重新载入后核对。"));
        } else {
          showError(error);
        }
      } finally {
        state.writing = false;
        state.savingFile = false;
        fileControls();
        deps.updateControls();
        if (state.workspacePending) refreshWorkspace();
      }
    });
    $("close-diff").addEventListener("click", () => {
      state.diff = null;
      $("diff-pane").hidden = true;
      $("file-path").textContent = state.file?.path || "选择一个文件";
      fileControls();
      $("file-editor").hidden = !state.file;
      $("editor-empty").hidden = Boolean(state.file);
    });
    $("retry-review").addEventListener("click", () => {
      if (!state.diff) return;
      state.reviewCache.delete(reviewKey(state.diff));
      ensureReview(state.diff);
      paintCurrentReview();
    });
    $("review-revision").addEventListener("change", () => {
      const change = deps.allChanges().find((item) => reviewKey(item) === $("review-revision").value);
      if (change) showDiff(change);
    });
    $("review-unit").addEventListener("change", () => {
      state.reviewUnit = $("review-unit").value;
      paintReviewCounts();
    });
    window.addEventListener("roundtable:sidepanel-open", (event) => {
      if (event.detail === "children" || event.detail === "opinions") closeChanges(false);
    });
    $("edit-diff").addEventListener("click", () => {
      if (state.diff) openFile(state.diff.path);
    });
    $("files-toggle").addEventListener("click", () => {
      if (state.filePanelOpen) closeChanges();
      else openChanges(null, $("run-commands").getClientRects().length ? $("run-commands") : $("meeting-actions-toggle"));
    });
    $("close-changes").addEventListener("click", () => closeChanges());
    $("file-filter").addEventListener("input", renderFiles);
    $("refresh-files").addEventListener("click", refreshWorkspace);
  }

  return {
    hasFileDraft,
    dirtyFile,
    fileControls,
    resetFiles,
    canLeaveFile,
    openChanges,
    closeChanges,
    renderFiles,
    renderChanges,
    loadFiles,
    showFile,
    openFile,
    refreshOpenFile,
    refreshWorkspace,
    showDiff,
    bindFileListeners,
  };
}
