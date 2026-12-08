import { RoundtableAppearance as appearance } from "../shared/appearance.js";
import { requestJSON } from "../shared/http.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { RoundtablePlugins } from "../shared/plugin-market.js";
import { initializeResearchModules } from "../shared/research-modules.js";
import { formatWorkspaceUsage, renderUsageSummary } from "../shared/usage-format.js";
import { SciStationNav } from "../shell/workspace-nav.js";
import { initializeSettingsNav } from "./settings-nav.js";
import { initializeCalendarPreferences } from "./calendar-preferences.js";
import { initializePromptSettings } from "./prompt-settings.js";
import { initializeProviderProfiles } from "./provider-profiles.js";
import { RoundtableIcons } from "../shared/ui-icons.js";
import { bindCLIContextMenu } from "./cli-context-menu.js";

function initializeSettings() {
  const $ = (id) => document.getElementById(id);
  const form = $("settings-form");
  if (!form) return;

  initializeResearchModules();
  const restoreNavigation = initializeSettingsNav();
  initializeCalendarPreferences();
  initializePromptSettings();
  const preferences = $("appearance-preferences");
  const displayFields = {
    appearance: {control: $("setting-appearance"), apply: appearance.setMode, fallback: "system"},
    color_theme: {control: $("setting-color-theme"), apply: appearance.setColorTheme, fallback: "terracotta"},
    text_size: {control: $("setting-text-size"), apply: appearance.setTextSize, fallback: "standard"},
    reading_font: {control: $("setting-reading-font"), apply: appearance.setReadingFont, fallback: "serif"},
  };
  const { text } = SciStationI18n;

  const assetFor = (id) => RoundtableIcons.sourceMark(id);

  const state = {
    settings: null,
    dirty: false,
    writing: false,
    activeSection: "general",
  };
  let usageSnapshot = null, usageLoading = false, usageRefreshed = false;

  const overview = {
    checkedAt: 0,
    loading: false,
    modelsKey: null,
    modelRequest: 0,
    agent: null,
    agentAction: false,
    agentRequest: 0,
    refreshPending: false,
  };

  const toolBudgetDefaults = {
    max_calls: 240,
    context_chars: 5000000,
    total_results: 5000000,
    per_result: 5000000,
    auto_read: true,
  };
  const toolBudgetControls = {
    max_calls: "setting-max-tool-calls",
    context_chars: "setting-context-chars",
    total_results: "setting-total-tool-chars",
    per_result: "setting-per-tool-chars",
  };

  async function api(path, body) {
    const data = await requestJSON(`/api/studio${path}`, {
      method: body === undefined ? undefined : "POST",
      body,
      fallbackMessage: text("设置请求失败", "Settings request failed"),
    });
    return data ?? {};
  }

  function drawWorkspaceUsage() {
    const summaryView = $("workspace-usage-summary"), counts = $("workspace-usage-sessions");
    const {summary, sessions, status} = formatWorkspaceUsage(usageSnapshot);
    summaryView.hidden = !summary || usageLoading;
    counts.hidden = !sessions.length || usageLoading;
    if (summaryView.hidden) summaryView.replaceChildren();
    else renderUsageSummary(summaryView, summary, {tokenFields: ["cache_read_tokens"]});
    counts.replaceChildren(...sessions.map(item => {
      const group = document.createElement("div"), label = document.createElement("dt"), value = document.createElement("dd");
      label.textContent = item.label;
      value.textContent = item.value;
      group.append(label, value);
      return group;
    }));
    $("workspace-usage-status").textContent = usageLoading ? text("正在读取工作区用量…", "Loading workspace usage…")
      : status.map(item => item.label).join(" · ") || (usageRefreshed ? text("已刷新", "Refreshed") : "");
    $("workspace-usage-refresh").disabled = usageLoading;
  }

  async function refreshWorkspaceUsage(manual = false) {
    if (state.activeSection !== "models" || usageLoading) return;
    usageLoading = true;
    usageRefreshed = false;
    drawWorkspaceUsage();
    try {
      usageSnapshot = await api("/usage");
      usageRefreshed = manual;
    } catch (_) {
      usageSnapshot = null;
    } finally {
      usageLoading = false;
      drawWorkspaceUsage();
    }
  }

  $("workspace-usage-refresh").addEventListener("click", () => void refreshWorkspaceUsage(true));

  function showError(error) {
    const banner = $("error-banner");
    const label = $("error-text");
    if (!banner || !label) return;
    label.textContent = error?.message || String(error);
    banner.hidden = false;
  }

  function clearError() {
    const banner = $("error-banner");
    if (banner) banner.hidden = true;
  }

  $("dismiss-error")?.addEventListener("click", clearError);

  function showToolBudget(budget) {
    for (const [key, id] of Object.entries(toolBudgetControls)) {
      const input = $(id);
      if (input) input.value = budget[key];
    }
    const autoRead = $("setting-auto-read");
    if (autoRead) autoRead.checked = Boolean(budget.auto_read);
  }

  function settingsPatch() {
    return {
      max_children: Number($("setting-max-children").value),
      max_steps: Number($("setting-max-steps").value),
      timeout: Number($("setting-timeout").value),
      tool_budget: {
        ...Object.fromEntries(
          Object.entries(toolBudgetControls).map(([key, id]) => [key, Number($(id).value)]),
        ),
        auto_read: $("setting-auto-read").checked,
      },
    };
  }

  function changedToolBudget(patch) {
    const baseline = state.settings.tool_budget || toolBudgetDefaults;
    return Object.entries(patch.tool_budget).some(([key, value]) => baseline[key] !== value);
  }

  function changedSettings() {
    if (!state.settings) return false;
    const patch = settingsPatch();
    return Object.entries(patch).some(([key, value]) =>
      key === "tool_budget" ? changedToolBudget(patch) : value !== state.settings[key],
    );
  }

  function updateSaveButtons() {
    $("save-settings").disabled = state.writing || !state.dirty;
    $("settings-tab-ai").dataset.unsaved = String(state.dirty);
  }

  function setSaveState(message) {
    for (const status of document.querySelectorAll(".settings-save-state")) {
      status.textContent = message;
    }
  }

  function settingsToForm() {
    const settings = state.settings;
    if (!settings) return;
    state.dirty = false;
    for (const [id, key] of [
      ["setting-max-children", "max_children"],
      ["setting-max-steps", "max_steps"],
      ["setting-timeout", "timeout"],
    ]) {
      $(id).value = settings[key] ?? "";
    }
    showToolBudget(settings.tool_budget || toolBudgetDefaults);
    const advanced = $("collaboration-advanced");
    if (advanced) {
      const budget = settings.tool_budget || toolBudgetDefaults;
      const hasNonDefaultBudget =
        (settings.max_children !== undefined && Number(settings.max_children) !== 1) ||
        Object.keys(toolBudgetControls).some((key) => Number(budget[key]) !== toolBudgetDefaults[key]);
      advanced.open = hasNonDefaultBudget;
    }
    updateSaveButtons();
  }

  function setStatus(id, label, tone = "") {
    const status = $(id);
    if (!status) return;
    status.textContent = label;
    status.className = `settings-status ${tone}`.trim();
  }

  function setNote(id, message) {
    const note = $(id);
    if (!note) return;
    note.textContent = message;
    note.hidden = !message;
  }

  async function loadSettingsModels() {
    const request = ++overview.modelRequest;
    try {
      const result = await api("/models");
      if (request !== overview.modelRequest) return;
      const catalog = Array.isArray(result.models) ? result.models : [];
      const models = catalog.filter((model) => model.id.startsWith("external-magpie/"));
      const list = $("magpie-model-list");
      list.replaceChildren();
      for (const model of models) {
        const row = document.createElement("li");
        row.textContent = model.label || model.id;
        if (model.label && model.label !== model.id) {
          const id = document.createElement("small");
          id.textContent = model.id;
          row.append(id);
        }
        list.append(row);
      }
      if (!models.length) {
        const empty = document.createElement("li");
        empty.textContent = text("目录为空", "No models available");
        list.append(empty);
      }
      setStatus(
        "magpie-connection",
        result.magpie_error ? text("目录暂不可用", "Catalog unavailable") : text("已连接", "Connected"),
        result.magpie_error ? "settings-warning" : "settings-ready",
      );
      setNote("magpie-connection-detail", result.magpie_error ? text("请检查外部 Magpie 是否在所设端口运行。", "Check that External Magpie is running at the configured port.") : "");
      $("magpie-model-count").textContent = text(`${models.length} 个模型`, `${models.length} models`);
      $("magpie-models").hidden = Boolean(result.magpie_error);
      const key = JSON.stringify([result.default_model, catalog]);
      if (overview.modelsKey !== key) {
        overview.modelsKey = key;
        window.dispatchEvent(new Event("roundtable:models-changed"));
      }
    } catch {
      if (request !== overview.modelRequest) return;
      $("magpie-models").hidden = true;
      $("magpie-model-list").replaceChildren();
      setStatus("magpie-connection", text("目录暂不可用", "Catalog unavailable"), "settings-warning");
      setNote("magpie-connection-detail", text("请检查外部 Magpie 是否在所设端口运行。", "Check that External Magpie is running at the configured port."));
      if (overview.modelsKey !== null) {
        overview.modelsKey = null;
        window.dispatchEvent(new Event("roundtable:models-changed"));
      }
    }
  }

  function renderMagpieAgent(result, error = "") {
    const open = $("open-magpie");
    const register = $("register-magpie-agent");
    open.disabled = overview.agentAction || !result?.can_open;
    register.disabled = overview.agentAction;
    register.hidden = !result?.can_install;
    if (error) {
      setStatus("magpie-agent-status", text("状态暂不可用", "Status unavailable"), "settings-warning");
      setNote("magpie-agent-detail", error);
      return;
    }
    const label = result.connected
      ? text("已连接", "Connected")
      : result.registered
        ? text("已注册，等待连接", "Registered, waiting to connect")
        : result.installed && !result.enabled
          ? text("未启用", "Disabled")
          : result.installed
            ? text("等待 Magpie 加载", "Waiting for Magpie")
            : text("未注册", "Not registered");
    setStatus(
      "magpie-agent-status",
      label,
      result.connected || result.registered ? "settings-ready" : "",
    );
    setNote(
      "magpie-agent-detail",
      !result.connected && (result.installed || !result.can_install) ? result.detail || "" : "",
    );
  }

  async function loadMagpieAgent() {
    if (overview.agentAction) return;
    const request = ++overview.agentRequest;
    try {
      const result = await api("/magpie-agent");
      if (request !== overview.agentRequest) return;
      overview.agent = result;
      renderMagpieAgent(result);
    } catch (error) {
      if (request === overview.agentRequest) renderMagpieAgent(overview.agent, error.message);
    }
  }

  async function magpieAgentAction(action) {
    if (overview.agentAction) return;
    overview.agentAction = true;
    overview.agentRequest++;
    overview.checkedAt = 0;
    $("open-magpie").disabled = true;
    $("register-magpie-agent").disabled = true;
    let errorMessage = "";
    try {
      overview.agent = await api("/magpie-agent", action);
    } catch (error) {
      errorMessage = error.message;
    } finally {
      overview.agentAction = false;
      renderMagpieAgent(overview.agent, errorMessage);
    }
    if (!errorMessage && !action.action && !$("provider-bridge-integration").hidden) await loadSettingsModels();
  }

  function renderClients(clients) {
    const list = $("clients-list");
    list.replaceChildren();
    const installed = clients
      .filter((client) => client.installed === true)
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const client of installed) {
      const row = document.createElement("li");
      row.className = "client-row";
      row.dataset.cliId = client.id;
      row.tabIndex = 0;
      row.setAttribute("aria-haspopup", "menu");
      row.setAttribute("aria-expanded", "false");
      row.setAttribute("aria-label", text(`${client.name} 操作菜单`, `${client.name} actions`));
      const src = assetFor(client.id);
      const tile = document.createElement("span");
      tile.className = "client-logo";
      const fallbackLogo = () => {
        const icon = RoundtableIcons.iconNode("model");
        icon.setAttribute("data-ui-icon", "model");
        return icon;
      };
      if (src) {
        const image = document.createElement("img");
        image.src = src;
        image.alt = "";
        image.width = 24;
        image.height = 24;
        image.addEventListener("error", () => tile.replaceChildren(fallbackLogo()), {once: true});
        tile.append(image);
      } else {
        tile.append(fallbackLogo());
      }
      row.append(tile);
      const identity = document.createElement("div");
      identity.className = "client-identity";
      const name = document.createElement("strong");
      name.textContent = client.name;
      identity.append(name);
      if (client.path) {
        const pathNode = document.createElement("small");
        pathNode.textContent = client.path;
        pathNode.title = client.path;
        identity.append(pathNode);
      }
      const status = document.createElement("span");
      status.className = "settings-status";
      if (client.state === "ready") {
        status.classList.add("settings-ready");
        status.textContent = client.version
          ? text(`可运行 · ${client.version}`, `Ready · ${client.version}`)
          : text("可运行", "Ready");
      } else if (client.state === "check_failed") {
        status.classList.add("settings-warning");
        status.textContent = text("已安装 · 检查失败", "Installed · Check failed");
      } else {
        status.textContent = text("已安装 · 版本未检查", "Installed · Version unchecked");
      }
      row.append(identity, status);
      list.append(row);
    }
    setNote("clients-state", installed.length ? "" : text("未找到已安装的 CLI", "No installed CLIs detected"));
  }

  bindCLIContextMenu({
    list: $("clients-list"),
    requestJSON,
    text,
    onRefresh: () => loadClients(),
    onStatus: (message) => setNote("clients-state", message),
  });

  async function loadClients() {
    try {
      const result = await api("/cli-health");
      renderClients(result.clients || []);
    } catch (error) {
      setNote("clients-state", error.message);
    }
  }

  async function refreshOverview() {
    if (!["models", "ai"].includes(state.activeSection) || document.hidden || overview.loading || Date.now() - overview.checkedAt < 30000) return;
    const bridge = $("provider-bridge-integration");
    const tasks = state.activeSection === "ai" ? [loadClients()]
      : bridge && !bridge.hidden ? [loadSettingsModels(), loadMagpieAgent()] : [];
    if (!tasks.length) return;
    overview.loading = true;
    overview.refreshPending = false;
    try {
      await Promise.allSettled(tasks);
    } finally {
      overview.loading = false;
      overview.checkedAt = overview.refreshPending ? 0 : Date.now();
      if (overview.refreshPending) void refreshOverview();
    }
  }

  window.addEventListener("scistation:provider-bridge-changed", () => {
    overview.modelRequest++;
    overview.agentRequest++;
    overview.checkedAt = 0;
    overview.refreshPending = true;
    void refreshOverview();
  });

  const pluginsUI = RoundtablePlugins.mount({ api });

  function updateBackToTable(section) {
    const back = $("back-to-table");
    if (!back) return;
    const project = new URL(location.href).searchParams.get("project");
    back.hidden = section !== "extensions" || !SciStationNav.aiAvailable(project);
  }

  $("back-to-table")?.addEventListener("click", () => {
    const project = new URL(location.href).searchParams.get("project");
    const destination = SciStationNav.modeURL("roundtable", project) || "/studio";
    location.assign(destination);
  });

  $("open-magpie")?.addEventListener("click", () => magpieAgentAction({ action: "open" }));
  $("register-magpie-agent")?.addEventListener("click", () => magpieAgentAction({}));

  $("open-rules-file")?.addEventListener("click", async () => {
    const button = $("open-rules-file");
    button.disabled = true;
    try {
      await api("/open-rules", {});
      clearError();
    } catch (error) {
      showError(error);
    } finally {
      button.disabled = false;
    }
  });

  $("restore-tool-budget")?.addEventListener("click", () => {
    showToolBudget(toolBudgetDefaults);
    $("setting-max-steps").value = 10;
    $("setting-auto-read").dispatchEvent(new Event("input", { bubbles: true }));
  });

  form.addEventListener("input", () => {
    state.dirty = changedSettings();
    setSaveState(state.dirty ? text("未保存", "Unsaved changes") : "");
    updateSaveButtons();
  });

  // The API returns a full settings snapshot for a sparse write. Only acknowledge
  // its field, and keep any newer selection visible while writes settle in order.
  let displayWrites = Promise.resolve();
  let revision = 0;
  const pending = new Map();
  const failures = new Map();

  function displayStatus() {
    const status = $("appearance-status");
    if (failures.size) {
      status.textContent = text("未能保存，已恢复原值。", "Could not save. Restored the saved value. ") +
        [...failures.values()].join(" ");
    } else if (revision) {
      status.textContent = pending.size ? text("正在保存…", "Saving…") : text("已保存", "Saved");
    }
  }

  preferences.addEventListener("change", event => {
    const {name, value} = event.target;
    const field = displayFields[name];
    if (!field || !state.settings) return;
    const current = ++revision;
    pending.set(name, current);
    failures.delete(name);
    field.apply?.(value);
    displayStatus();
    displayWrites = displayWrites.then(async () => {
      if (pending.get(name) !== current) return;
      try {
        const saved = await api("/settings", {[name]: value});
        state.settings[name] = saved[name];
      } catch (error) {
        if (pending.get(name) === current) failures.set(name, error.message);
      }
      if (pending.get(name) === current) {
        const saved = state.settings[name] || field.fallback;
        field.control.value = saved;
        field.apply?.(saved, true);
        pending.delete(name);
        displayStatus();
      }
    });
  });
  window.addEventListener("sci:language", () => {
    displayStatus();
    if (state.activeSection === "models") drawWorkspaceUsage();
    // Gateway and CLI statuses are generated in the active locale.
    overview.checkedAt = 0;
    overview.refreshPending = true;
    void refreshOverview();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const collabError = $("collaboration-error");
    if (collabError) {
      collabError.textContent = "";
      collabError.hidden = true;
    }
    if (state.writing || !changedSettings()) return;
    const invalid = [...form.elements].find((control) => control.willValidate && !control.checkValidity());
    if (invalid) {
      const disclosure = invalid.closest("details");
      if (disclosure) disclosure.open = true;
      if (collabError) {
        collabError.textContent = invalid.validationMessage || text("请核对输入范围。", "Please check the entered value.");
        collabError.hidden = false;
      }
      invalid.reportValidity();
      return;
    }
    const patch = settingsPatch();
    state.writing = true;
    updateSaveButtons();
    setSaveState(text("正在保存…", "Saving…"));
    try {
      const saved = await api("/settings", patch);
      for (const key of Object.keys(patch)) state.settings[key] = saved[key];
      state.dirty = changedSettings();
      setSaveState(state.dirty ? text("未保存", "Unsaved changes") : text("已保存", "Saved"));
      clearError();
    } catch (error) {
      showError(error);
      setSaveState(text("尚未保存", "Not saved"));
    } finally {
      state.writing = false;
      updateSaveButtons();
    }
  });

  window.addEventListener("focus", refreshOverview);
  document.addEventListener("visibilitychange", refreshOverview);
  window.addEventListener("beforeunload", (event) => {
    if (state.dirty || pending.size) {
      event.preventDefault();
      event.returnValue = "";
    }
  });

  window.addEventListener("roundtable:settings-page", (event) => {
    const section = event.detail;
    const changed = state.activeSection !== section;
    if (changed) {
      overview.checkedAt = 0;
      overview.refreshPending = true;
    }
    state.activeSection = section;
    updateBackToTable(section);
    if (section === "models" && changed) void refreshWorkspaceUsage();
    if (section === "extensions") pluginsUI?.openMarket();
    if (section === "models" || section === "ai") void refreshOverview();
  });

  async function boot() {
    clearError();
    restoreNavigation?.();
    try {
      state.settings = await api("/settings");
      settingsToForm();
      for (const [key, field] of Object.entries(displayFields)) {
        field.control.value = state.settings[key] || field.fallback;
        field.apply?.(field.control.value, true);
      }
      preferences.disabled = false;
    } catch (error) {
      showError(error);
    }
  }

  initializeProviderProfiles();
  void boot();
}

initializeSettings();
