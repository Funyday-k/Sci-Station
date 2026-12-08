import { element, option } from "./plugin-copy.js";

const $ = id => document.getElementById(id);
const errorMessage = error => error?.message || String(error);

export function mountPluginTools(api, loadRegistry) {
  const toolsDialog = /** @type {HTMLDialogElement} */ ($("plugin-tools-dialog"));
  const toolsOpen = $("plugin-tools-open");
  const toolSelect = /** @type {HTMLSelectElement} */ ($("plugin-tools-action"));
  const toolStatus = $("plugin-tools-status");
  const toolRun = /** @type {HTMLButtonElement} */ ($("plugin-tools-run"));
  const toolPreview = $("plugin-tools-result");
  const toolDownload = /** @type {HTMLAnchorElement} */ ($("plugin-tools-download"));
  const fromRound = /** @type {HTMLInputElement} */ ($("plugin-tools-from"));
  const toRound = /** @type {HTMLInputElement} */ ($("plugin-tools-to"));

  let session = null;
  let toolsScope = null;
  let choices = [];
  let actionRequest = null;
  let saveRequest = null;
  let toolOutput = null;
  let downloadURL = "";

  function clearToolResult() {
    toolOutput = null;
    if (downloadURL) URL.revokeObjectURL(downloadURL);
    downloadURL = "";
    toolPreview.textContent = "";
    toolPreview.hidden = true;
    toolDownload.removeAttribute("href");
    toolDownload.removeAttribute("aria-disabled");
    toolDownload.hidden = true;
  }

  function setToolStatus(message, error = false) {
    toolStatus.textContent = message;
    toolStatus.classList.toggle("plugin-error", error);
  }

  const publicRoundCount = record =>
    Math.max(0, (record?.rounds?.length || 0) - (record?.status === "running" ? 1 : 0));

  function paintToolControls() {
    const selection = choices[toolSelect.value];
    const readsTurns = selection?.action.input === "public_turns";
    const needsReport = selection?.action.input === "report";
    const canRun = Boolean(selection && (readsTurns || (needsReport && session?.report?.status === "ready")));
    const busy = Boolean(actionRequest || saveRequest);
    $("plugin-tools-action-label").hidden = !choices.length;
    toolSelect.hidden = !choices.length;
    $("plugin-tools-input").hidden = !selection;
    const last = publicRoundCount(session);
    $("plugin-tools-input").textContent = readsTurns
      ? last
        ? "可读取会议议题，以及所选轮次的已公开发言、席位和模型信息。留空时覆盖全部 " + last + " 个公开轮次。"
        : "可读取会议议题。已有发言公开后，也可读取发言、席位和模型信息。"
      : needsReport ? "可读取会议议题和定稿的会议报告。" : "";
    $("plugin-tools-range").hidden = !readsTurns || !last;
    fromRound.max = String(last);
    toRound.max = String(last);
    fromRound.disabled = !readsTurns || !last || busy;
    toRound.disabled = fromRound.disabled;
    toolSelect.disabled = busy;
    toolRun.hidden = !selection;
    toolRun.disabled = !canRun || busy;
    toolRun.textContent = actionRequest ? "正在运行…" : "运行工具";
    if (toolOutput?.nativeSave) toolDownload.setAttribute("aria-disabled", String(Boolean(saveRequest)));
    else toolDownload.removeAttribute("aria-disabled");
  }

  function drawToolChoices(view) {
    choices = [];
    const groups = [];
    for (const plugin of view?.installed || []) {
      if (!plugin.enabled) continue;
      const group = element("optgroup");
      group.label = [plugin.name, plugin.version, plugin.source_name].filter(Boolean).join(" · ");
      for (const action of plugin.actions || []) {
        if (!["public_turns", "report"].includes(action.input)) continue;
        group.append(option(action.label, String(choices.length)));
        choices.push({ plugin, action });
      }
      if (group.children.length) groups.push(group);
    }
    toolSelect.replaceChildren(...groups);
    toolSelect.value = choices.length ? "0" : "";
  }

  function describeToolAvailability() {
    const selection = choices[toolSelect.value];
    setToolStatus(!selection
      ? "当前没有可用的工具。可以在插件市场安装或启用带会议工具的插件。"
      : selection.action.input === "report" && session?.report?.status !== "ready"
        ? "会议报告生成后即可运行此工具。" : "");
  }

  async function openTools() {
    if (!session || toolsDialog.open) return;
    const scope = { id: session.id };
    toolsScope = scope;
    choices = [];
    toolSelect.value = "";
    fromRound.value = "";
    toRound.value = "";
    clearToolResult();
    paintToolControls();
    $("plugin-tools-retry").hidden = true;
    setToolStatus("正在读取已启用的插件工具…");
    toolsDialog.showModal();
    await loadTools(scope);
  }

  async function loadTools(scope) {
    try {
      const view = await loadRegistry();
      if (toolsScope !== scope) return;
      drawToolChoices(view);
      paintToolControls();
      describeToolAvailability();
    } catch (error) {
      if (toolsScope !== scope) return;
      setToolStatus("读取插件工具失败。" + errorMessage(error), true);
      $("plugin-tools-retry").hidden = false;
    }
  }

  function closeTools(restoreFocus = false) {
    if (!toolsDialog.open) return;
    toolsScope = null;
    actionRequest = null;
    clearToolResult();
    toolsDialog.close();
    if (restoreFocus) toolsOpen.focus();
  }

  function updateSession(current) {
    if (session?.id !== current?.id) closeTools();
    const readinessChanged = session?.report?.status !== current?.report?.status;
    const roundsChanged = publicRoundCount(session) !== publicRoundCount(current);
    session = current;
    if (toolsDialog.open && !actionRequest && choices.length) {
      if (readinessChanged || roundsChanged) paintToolControls();
      if (readinessChanged && !downloadURL) describeToolAvailability();
    }
  }

  function outputFilename(name, extension) {
    const safe = String(name || "").replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "_");
    return safe.toLowerCase().endsWith(extension) ? safe : "plugin-result" + extension;
  }

  function showToolResult(result) {
    const markdown = result.format === "md" || result.format === "markdown";
    const extension = markdown ? ".md" : ".txt";
    const text = String(result.text ?? "");
    const filename = outputFilename(result.filename, extension);
    const format = markdown ? "markdown" : "text";
    toolOutput = { nativeSave: result.native_save === true, payload: { filename, text, format } };
    toolPreview.textContent = text;
    toolPreview.hidden = false;
    downloadURL = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    toolDownload.href = downloadURL;
    toolDownload.download = filename;
    const typeLabel = markdown ? " Markdown" : "文本";
    toolDownload.textContent = toolOutput.nativeSave ? "保存" + typeLabel + "…" : "下载" + typeLabel;
    toolDownload.hidden = false;
  }

  if (toolsDialog) {
    toolDownload.addEventListener("click", async event => {
      const output = toolOutput;
      if (!output?.nativeSave) return;
      event.preventDefault();
      if (saveRequest) return;
      saveRequest = output;
      paintToolControls();
      setToolStatus("请选择保存位置…");
      try {
        const result = await api("/plugins/save-output", output.payload);
        if (toolOutput !== output) return;
        if (result.browser_download === true) {
          output.nativeSave = false;
          toolDownload.textContent = output.payload.format === "markdown" ? "下载 Markdown" : "下载文本";
          toolDownload.removeAttribute("aria-disabled");
          toolDownload.click();
          setToolStatus("已将文件交给浏览器下载。");
        } else if (typeof result.saved === "boolean") {
          setToolStatus(result.saved ? "文件已保存。" : "已取消保存。");
        } else {
          throw new Error("本机服务未返回保存结果。");
        }
      } catch (error) {
        if (toolOutput === output) setToolStatus("保存失败。" + errorMessage(error), true);
      } finally {
        saveRequest = null;
        if (toolsDialog.open) paintToolControls();
      }
    });

    toolsOpen.addEventListener("click", openTools);
    $("plugin-tools-close").addEventListener("click", () => closeTools(true));
    $("plugin-tools-dismiss").addEventListener("click", () => closeTools(true));
    toolsDialog.addEventListener("cancel", event => {
      event.preventDefault();
      closeTools(true);
    });
    $("plugin-tools-retry").addEventListener("click", () => {
      $("plugin-tools-retry").hidden = true;
      setToolStatus("正在读取已启用的插件工具…");
      void loadTools(toolsScope);
    });
    function changedToolInput() {
      clearToolResult();
      paintToolControls();
      describeToolAvailability();
    }
    toolSelect.addEventListener("change", changedToolInput);
    fromRound.addEventListener("input", changedToolInput);
    toRound.addEventListener("input", changedToolInput);
    $("plugin-tools-form").addEventListener("submit", async event => {
      event.preventDefault();
      if (toolRun.disabled || !toolsScope) return;
      const { plugin, action } = choices[toolSelect.value];
      const payload = {
        source_id: plugin.source_id, sha256: plugin.sha256, version: plugin.version,
        plugin_id: plugin.id, action_id: action.id,
      };
      if (action.input === "public_turns") {
        const from = !fromRound.disabled && fromRound.value ? Number(fromRound.value) : null;
        const to = !toRound.disabled && toRound.value ? Number(toRound.value) : null;
        if ([from, to].some(value => value !== null && (!Number.isSafeInteger(value) || value < 1)) ||
            (from !== null && to !== null && from > to)) {
          setToolStatus("请输入有效的轮次范围，结束轮次须不小于起始轮次。", true);
          return;
        }
        if (from !== null) payload.from_round = from;
        if (to !== null) payload.to_round = to;
      }
      const scope = toolsScope;
      const request = {};
      actionRequest = request;
      clearToolResult();
      paintToolControls();
      setToolStatus("正在运行插件工具…");
      try {
        const result = await api("/sessions/" + encodeURIComponent(scope.id) + "/plugin-action", payload);
        if (actionRequest !== request) return;
        showToolResult(result);
        setToolStatus("运行完成。");
      } catch (error) {
        if (actionRequest === request) setToolStatus("运行失败。" + errorMessage(error), true);
      } finally {
        if (actionRequest === request) {
          actionRequest = null;
          paintToolControls();
        }
      }
    });
  }

  return {openTools, closeTools, updateSession, isOpen: () => Boolean(toolsDialog?.open)};
}
