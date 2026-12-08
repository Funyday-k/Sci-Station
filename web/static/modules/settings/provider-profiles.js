import {
  control, text, feedback, copyConfig, copyProfile, readSnapshot, newProfile,
  defaultModel, slotState, slotLabel, requestProviderConfig, ProviderRequestError,
  dispatchModelsChanged, providerPreset, providerPresetName, profileVendor, requestMagpieModels,
} from "./provider-profile-data.js";
import {
  renderProviderList, renderModels, renderSlotRows, refreshKeyControls, syncTestSelection,
  renderPresetCatalog, renderMagpieProviders, providerLogo,
} from "./provider-profile-editor.js";
import { initializeProviderRoutes } from "./provider-routes.js";

const copy = {
  loading: ["正在读取模型配置…", "Loading model configuration…"],
  loadFailed: ["无法读取模型配置。请重新读取。", "Could not load the model configuration. Reload and try again."],
  magpieLoadFailed: [
    "无法读取 Magpie 模型目录。请确认 Magpie 正在所设端口运行。",
    "Could not load the Magpie model catalog. Check that Magpie is running on the configured port.",
  ],
  configurationUnavailable: [
    "无法读取现有配置。请关闭应用，在原工作区恢复已验证的 provider-profiles.json 备份，再重新打开。",
    "Could not read the existing configuration. Close the app, restore a verified provider-profiles.json backup in this workspace, and reopen it.",
  ],
  revisionConflict: [
    "配置已在其他位置更改。请重新读取，核对后再编辑。若仍有冲突，请重新打开工作区。",
    "The configuration changed elsewhere. Reload and review it before editing again. If the conflict persists, reopen the workspace.",
  ],
  endpointConflict: [
    "服务地址或密钥槽已在其他位置更改。请重新读取，核对地址后再操作。若仍有冲突，请重新打开工作区。",
    "The endpoint or key slot changed elsewhere. Reload and verify the endpoint before trying again. If the conflict persists, reopen the workspace.",
  ],
  uncertain: [
    "无法确认更改是否已保存。请重新读取配置并核对后再操作。",
    "Could not confirm the change. Reload the configuration and verify it before trying again.",
  ],
  keychainUnavailable: ["无法访问系统凭据库。请检查系统凭据库后重试。", "Could not access the system credential store. Check the store and try again."],
  saveFailed: ["无法保存配置。请检查服务地址、模型和密钥槽。", "Could not save the configuration. Check the endpoint, models, and key slots."],
  slotFailed: ["无法更新密钥。请检查密钥槽和系统凭据库。", "Could not update the key. Check the key slot and system credential store."],
  testFailed: ["连接测试失败。请检查服务地址、模型和所选密钥槽。", "Connection failed. Check the endpoint, model, and selected key slot."],
  testing: ["正在测试连接…", "Testing connection…"],
  testPassed: ["连接成功。", "Connection successful."],
  invalid: ["请检查表单中的值。", "Check the entered values."],
  required: ["请填写名称、服务地址和模型 ID。", "Enter a name, endpoint, and model ID."],
  saving: ["正在保存…", "Saving…"],
  saved: ["服务商已保存。", "Provider saved."],
  removed: ["服务商已移除。", "Provider removed."],
  routeSaved: ["路由已保存。", "Routing saved."],
  bridgeSaved: ["桥接设置已保存。", "Bridge settings saved."],
  keySaved: ["密钥已保存。", "Key saved."],
  keyCleared: ["密钥已清除。", "Key cleared."],
  clearBindings: [
    "请恢复已保存的地址，在密钥槽中清除密钥，再更改地址或移除密钥槽。",
    "Restore the saved endpoint and clear its keys before changing it or removing a slot.",
  ],
  activeRoute: ["请先更新引用这些模型的路由，再移除模型。", "Update routes that refer to these models before removing the models."],
};

export function initializeProviderProfiles() {
  if (!control("controls")) return;
  const editor = control("editor");
  const confirm = control("confirm");
  const emptyAdd = document.getElementById("btn-empty-add-model");
  const emptyLink = document.getElementById("btn-empty-link-magpie");
  const sourceFilters = [...control("source-filters").querySelectorAll("[data-provider-source]")];
  const feedbackMessages = new Map();
  let session = null;
  let generation = 0;
  let snapshot = null;
  let draft = null;
  let selectedPreset;
  let sourceFilter = "all";
  let magpieModels = [];
  let bridgePort;
  let bridgeRequest;
  let editing = false;
  let busy = false;
  let reviewRequired = false;
  let pendingConfirmation;
  let returnFocus;

  const savedProfile = () => snapshot?.config.profiles.find(profile => profile.id === draft?.id);
  const locked = () => busy || reviewRequired || !snapshot;
  const current = () => Boolean(session && session === window.sciStationCredentialSession);

  function say(id, message) {
    feedbackMessages.set(id, message);
    const warning = id === "status" && magpieModels === null ? text(...copy.magpieLoadFailed) : "";
    feedback(id, [message && text(...message), warning].filter(Boolean).join(" "));
  }

  function purgeKeys() {
    control("test-key").value = "";
    for (const input of control("slot-list").querySelectorAll('input[type="password"]')) input.value = "";
  }

  function setControls() {
    control("new").disabled = locked() || snapshot.config.profiles.length >= 64;
    emptyAdd.disabled = control("new").disabled;
    emptyLink.disabled = locked();
    control("options").hidden = !snapshot;
    control("retry").hidden = !(reviewRequired || !snapshot && feedbackMessages.get("status") === copy.loadFailed ||
      !snapshot && feedbackMessages.get("status") === copy.configurationUnavailable);
    control("retry").disabled = busy;
    control("editor-retry").hidden = !reviewRequired;
    control("editor-retry").disabled = busy;
    control("editor-fields").disabled = locked();
    control("bridge-fields").disabled = locked();
    control("save").disabled = locked();
    control("editor-close").disabled = busy;
    control("editor-cancel").disabled = busy;
    const saved = savedProfile();
    control("remove").hidden = !saved;
    control("remove").disabled = locked() || saved?.key_slots.some(slot => {
      const status = slotState(snapshot, saved.id, slot);
      return status?.configured || status?.key_unavailable;
    });
    routes.setLocked(locked());
    for (const edit of control("list").querySelectorAll("[data-provider-edit]")) edit.disabled = locked();
  }

  function clearTestResult() {
    if ([copy.testPassed, copy.testFailed].includes(feedbackMessages.get("editor-status"))) say("editor-status");
  }

  function controlsForDraft() {
    clearTestResult();
    if (!draft) return;
    const saved = savedProfile();
    refreshKeyControls(draft, saved);
    syncTestSelection(normalizedDraft(), saved, snapshot);
  }

  function drawSlotRows() {
    renderSlotRows(draft, snapshot, savedProfile(), {
      set: setSlot,
      clear: confirmSlotClear,
      refresh(index) {
        drawSlotRows();
        controlsForDraft();
        control("slot-list").children[index]?.querySelector("input:enabled")?.focus();
        if (!control("slot-list").children[index]?.querySelector("input:enabled")) control("add-slot").focus();
      },
    });
  }

  function drawModels() {
    renderModels(draft, selectedPreset, effectiveModel, controlsForDraft, index => {
      drawModels();
      controlsForDraft();
      control("model-list").children[Math.min(index, draft.models.length - 1)]?.querySelector("input")?.focus();
    });
  }

  function showEditor() {
    feedback("editor-title", editing ? text("编辑服务商", "Edit provider") : text("添加服务商", "Add provider"));
    control("editor-logo").replaceChildren(providerLogo(selectedPreset));
    control("preset-catalog").hidden = editing;
    control("preset-field").hidden = !editing;
    for (const tile of control("preset-catalog").querySelectorAll("[data-provider-preset]")) {
      tile.setAttribute("aria-pressed", String(tile.dataset.providerPreset === selectedPreset));
    }
    control("preset").value = draft.kind;
    control("name").value = draft.name;
    control("url").value = draft.base_url;
    control("enabled").checked = draft.enabled;
    drawModels();
    drawSlotRows();
    controlsForDraft();
    setControls();
  }

  function openEditor(profile, opener) {
    if (locked() || !current()) return;
    editing = Boolean(profile);
    draft = profile ? copyProfile(profile) : newProfile();
    selectedPreset = profileVendor(draft);
    returnFocus = opener?.dataset.providerEdit;
    say("editor-status");
    control("slot-details").open = false;
    control("test-model").replaceChildren();
    control("test-slot").replaceChildren();
    if (!editing) renderPresetCatalog(selectPreset);
    showEditor();
    editor.showModal();
    if (!editing) control("preset-catalog").querySelector("[data-provider-preset]")?.focus();
  }

  function closeEditor(restoreFocus = true) {
    if (!draft) return;
    const target = returnFocus;
    purgeKeys();
    draft = null;
    editing = false;
    pendingConfirmation = undefined;
    control("slot-list").replaceChildren();
    control("model-list").replaceChildren();
    if (confirm.open) confirm.close();
    if (editor.open) editor.close();
    returnFocus = undefined;
    if (restoreFocus) {
      const row = [...control("list").querySelectorAll("[data-provider-edit]")]
        .find(button => button.dataset.providerEdit === target);
      const fallback = control("empty").hidden ? control("new") : emptyAdd;
      const destination = reviewRequired ? control("retry") : row || fallback;
      destination.focus();
    }
  }

  function syncList() {
    renderProviderList(snapshot, locked(), openEditor);
    syncSourceVisibility();
  }

  function syncSourceVisibility() {
    const hasDirect = Boolean(snapshot?.config.profiles.length);
    const hasMagpie = Boolean(magpieModels?.length);
    const showFilters = hasDirect && hasMagpie;
    if (!showFilters) sourceFilter = "all";
    control("source-filters").hidden = !showFilters;
    for (const filter of sourceFilters) {
      filter.setAttribute("aria-pressed", String(filter.dataset.providerSource === sourceFilter));
    }
    control("list").hidden = !hasDirect || sourceFilter === "magpie";
    control("magpie-list").hidden = !hasMagpie || sourceFilter === "direct";
    const showEmpty = Boolean(snapshot) && !hasDirect && magpieModels?.length === 0 && !bridgeRequest;
    control("empty").hidden = !showEmpty;
    control("new").hidden = !session || showEmpty;
  }

  function showMagpieModels(models) {
    magpieModels = models;
    say("status", feedbackMessages.get("status"));
    renderMagpieProviders(models ?? []);
    syncSourceVisibility();
  }

  async function refreshMagpieModels() {
    if (!bridgePort || bridgeRequest || !current()) return;
    const request = requestMagpieModels().catch(() => null);
    bridgeRequest = request;
    const models = await request;
    if (bridgeRequest !== request || !current()) return;
    bridgeRequest = undefined;
    showMagpieModels(models);
  }

  function syncMagpieCatalog() {
    const bridge = snapshot?.config.external_magpie;
    const port = bridge?.enabled ? bridge.port : undefined;
    if (port === bridgePort) return;
    bridgePort = port;
    bridgeRequest = undefined;
    void refreshMagpieModels();
    showMagpieModels([]);
  }

  function syncBridge(config) {
    const bridge = config.external_magpie;
    control("bridge-enabled").checked = bridge.enabled;
    control("bridge-port").value = String(bridge.port);
    updateBridgeVisibility();
    window.dispatchEvent(new Event("scistation:provider-bridge-changed"));
  }

  function updateBridgeVisibility() {
    const enabled = control("bridge-enabled").checked;
    control("bridge-address").hidden = !enabled;
    control("bridge-integration").hidden = !enabled || !snapshot?.config.external_magpie.enabled;
  }

  function applySnapshot(view, scope) {
    snapshot = readSnapshot(view);
    reviewRequired = false;
    syncMagpieCatalog();
    syncList();
    routes.setConfig(snapshot.config, scope === "status" || scope === "routes-status");
    if (scope === "status" || scope === "bridge-status") syncBridge(snapshot.config);
  }

  function reset() {
    generation++;
    busy = false;
    closeEditor(false);
    snapshot = null;
    reviewRequired = false;
    feedbackMessages.clear();
    for (const id of ["status", "routes-status", "bridge-status", "editor-status"]) feedback(id);
    control("desktop-required").hidden = Boolean(session);
    control("controls").hidden = !session;
    control("new").hidden = !session;
    control("bridge-enabled").checked = false;
    updateBridgeVisibility();
    syncMagpieCatalog();
    routes.setConfig({profiles: [], routes: []}, true);
    syncList();
    setControls();
  }

  function requireReview(scope, message) {
    reviewRequired = true;
    purgeKeys();
    say(scope, message);
    if (scope !== "status") say("status", message);
  }

  function report(error, scope, mode) {
    if (error.status === 403) {
      session = null;
      reset();
    } else if (mode === "load") {
      say(scope, error.status === 503 ? copy.configurationUnavailable : copy.loadFailed);
    } else if (error.status === 409 || mode === "slot" && error.status === 404) {
      requireReview(scope, mode === "slot" ? copy.endpointConflict : copy.revisionConflict);
    } else if ((error.status === 0 || error.status >= 500 && error.status !== 503) && mode !== "test") {
      requireReview(scope, copy.uncertain);
    } else {
      const fallback = {write: copy.saveFailed, slot: copy.slotFailed, test: copy.testFailed};
      say(scope, error.validation || (error.status === 503 ? copy.keychainUnavailable : fallback[mode]));
    }
  }

  async function run(scope, mode, payload, apply) {
    if (busy || !current() || (mode !== "load" && locked())) return;
    const operation = generation;
    busy = true;
    say(scope, mode === "load" ? copy.loading : mode === "test" ? copy.testing : copy.saving);
    setControls();
    try {
      const response = await requestProviderConfig(session, payload);
      if (operation === generation && current()) apply(response);
    } catch (error) {
      if (operation === generation && current()) report(error, scope, mode);
    } finally {
      if (operation === generation && current()) {
        busy = false;
        setControls();
      }
    }
  }

  function refresh() {
    return run("status", "load", undefined, view => {
      const wasEditing = editor.open;
      closeEditor(false);
      applySnapshot(view, "status");
      say("status");
      if (wasEditing) queueMicrotask(() => {
        if (current()) (control("empty").hidden ? control("new") : emptyAdd).focus();
      });
    });
  }

  function updateSession() {
    const next = window.sciStationCredentialSession || "";
    if (next === session) return;
    session = next;
    reset();
    if (session) return refresh();
  }

  function writeConfig(scope, config, apply) {
    return run(scope, "write", {
      action: "save_config", expected_revision: snapshot.revision, config,
    }, view => {
      applySnapshot(view, scope);
      apply();
      dispatchModelsChanged();
    });
  }

  function validateDraft() {
    if (!draft.name.trim() || !draft.base_url.trim() || (!draft.models.length && !savedProfile()) ||
      draft.models.some(model => !model.model.trim())) {
      say("editor-status", copy.required);
    } else {
      const invalid = [...control("form").elements].find(node => node.willValidate && !node.checkValidity());
      if (!invalid) return true;
      const details = invalid.closest("details");
      if (details) details.open = true;
      invalid.reportValidity();
      say("editor-status", copy.invalid);
    }
    return false;
  }

  function effectiveModel(model) {
    const saved = savedProfile();
    const previous = saved?.models.find(entry => entry.id === model.id);
    const result = {...model, model: model.model.trim()};
    if (previous && (previous.model !== result.model || previous.preferred_protocol !== model.preferred_protocol ||
        saved.kind !== draft.kind)) {
      if (!model.modalitiesEdited) result.input_modalities = null;
      if (!model.effortsEdited) result.efforts = null;
    }
    return result;
  }

  function normalizedDraft() {
    return copyProfile({...draft, name: draft.name.trim(), base_url: draft.base_url.trim(), models: draft.models.map(effectiveModel)});
  }

  function referenceCheck(config) {
    const active = new Set(config.profiles.flatMap(profile => profile.models.map(model => model.id)));
    if (config.routes.some(route => route.members.some(id => !active.has(id)))) {
      say("editor-status", copy.activeRoute);
      return false;
    }
    return true;
  }

  function saveProfile(event) {
    event?.preventDefault();
    if (!draft || locked() || !validateDraft()) return;
    purgeKeys();
    const profile = normalizedDraft();
    const previous = savedProfile();
    if (previous && previous.key_slots.some(slot => {
      if (profile.base_url === previous.base_url && profile.key_slots.includes(slot)) return false;
      const status = slotState(snapshot, previous.id, slot);
      return status?.configured || status?.key_unavailable;
    })) {
      say("editor-status", copy.clearBindings);
      return;
    }
    const config = copyConfig(snapshot.config);
    if (previous) config.profiles = config.profiles.map(saved => saved.id === profile.id ? profile : saved);
    else config.profiles.push(profile);
    if (!referenceCheck(config)) return;
    return writeConfig("editor-status", config, () => {
      const saved = snapshot.config.profiles.find(entry => entry.id === profile.id);
      if (!saved) throw new ProviderRequestError(0);
      draft = copyProfile(saved);
      editing = true;
      selectedPreset = profileVendor(saved);
      returnFocus = saved.id;
      showEditor();
      if (saved.key_slots.some(slot => !slotState(snapshot, saved.id, slot)?.configured)) control("slot-details").open = true;
      say("editor-status", copy.saved);
    });
  }

  function confirmAction(message, action) {
    if (locked() || !current()) return;
    purgeKeys();
    pendingConfirmation = {message, action};
    feedback("confirm-message", message());
    confirm.showModal();
  }

  function confirmRemove() {
    const saved = savedProfile();
    if (!saved || control("remove").disabled) return;
    confirmAction(() => text(`移除服务商 ${saved.name}？`, `Remove provider ${saved.name}?`), () => {
      const config = copyConfig(snapshot.config);
      config.profiles = config.profiles.filter(profile => profile.id !== saved.id);
      if (!referenceCheck(config)) return;
      return writeConfig("editor-status", config, () => {
        closeEditor();
        say("status", copy.removed);
      });
    });
  }

  function slotUpdate(action, slot, key, focus) {
    const saved = savedProfile();
    if (locked() || !saved?.key_slots.includes(slot) || draft.base_url.trim() !== saved.base_url || draft.kind !== saved.kind) return;
    const payload = {action, id: saved.id, slot_id: slot, expected_base_url: saved.base_url};
    if (action === "set_slot") payload.key = key;
    return run("editor-status", "slot", payload, result => {
      if (result?.ok !== true) throw new ProviderRequestError(0);
      snapshot.slots = snapshot.slots.filter(status => status.profile_id !== saved.id || status.slot_id !== slot);
      snapshot.slots.push({profile_id: saved.id, slot_id: slot, configured: action === "set_slot"});
      syncList();
      drawSlotRows();
      controlsForDraft();
      say("editor-status", action === "set_slot" ? copy.keySaved : copy.keyCleared);
      const row = [...control("slot-list").children].find(row => row.dataset.providerSlot === slot);
      // This runs before the fieldset unlocks.
      if (row) void Promise.resolve().then(() => {
        if (current() && editor.open) (row.querySelector(focus) || control("add-slot")).focus();
      });
    });
  }

  function setSlot(slot, key) {
    return slotUpdate("set_slot", slot, key, "[data-provider-clear-slot]");
  }

  function confirmSlotClear(slot) {
    const saved = savedProfile();
    if (!saved) return;
    confirmAction(() => text(`清除 ${saved.name} 的密钥（${slotLabel(slot)}）？`, `Clear the key for ${saved.name} (${slotLabel(slot)})?`),
      () => slotUpdate("clear_slot", slot, "", "input"));
  }

  function testConnection() {
    if (!draft || locked()) return;
    const key = control("test-key").value.trim();
    purgeKeys();
    const saved = savedProfile();
    const profile = normalizedDraft();
    const {model, unchanged, slot} = syncTestSelection(profile, saved, snapshot);
    if (!model?.model.trim()) return;
    const payload = {action: "test_model", model_id: model.id};
    if (unchanged && !key) {
      Object.assign(payload, {id: saved.id, expected_revision: snapshot.revision, expected_base_url: saved.base_url});
      if (slot) payload.slot_id = slot;
    } else {
      if (!validateDraft()) return;
      payload.provider = profile;
      if (key) payload.key = key;
    }
    return run("editor-status", "test", payload, result => {
      if (result?.ok !== true) throw new ProviderRequestError(0);
      say("editor-status", copy.testPassed);
    });
  }

  const routes = initializeProviderRoutes(values => {
    if (locked()) return;
    const config = copyConfig(snapshot.config);
    config.routes = values;
    return writeConfig("routes-status", config, () => say("routes-status", copy.routeSaved));
  });

  control("new").onclick = () => openEditor(null, control("new"));
  emptyAdd.onclick = () => openEditor(null, emptyAdd);
  emptyLink.onclick = () => {
    if (locked() || !current()) return;
    control("bridge").open = true;
    control("bridge-enabled").checked = true;
    updateBridgeVisibility();
    control("bridge-port").focus();
  };
  for (const filter of sourceFilters) {
    filter.onclick = () => {
      sourceFilter = filter.dataset.providerSource;
      syncSourceVisibility();
    };
  }
  control("retry").onclick = refresh;
  control("editor-retry").onclick = refresh;
  control("form").addEventListener("submit", saveProfile);
  control("save").onclick = saveProfile;
  control("editor-close").onclick = () => closeEditor();
  control("editor-cancel").onclick = () => closeEditor();
  editor.addEventListener("cancel", event => {
    event.preventDefault();
    if (!busy) closeEditor();
  });

  function selectPreset(vendor) {
    if (!draft || locked() || vendor === selectedPreset) return;
    purgeKeys();
    const previous = providerPreset(selectedPreset);
    const preset = providerPreset(vendor);
    if (!editing || draft.name.trim() === previous.name) draft.name = editing ? preset.name : providerPresetName(vendor);
    if (!editing || draft.base_url.trim() === previous.url) draft.base_url = preset.url;
    if (!editing && draft.key_slots.length <= 1 && (!draft.key_slots.length || draft.key_slots[0] === "default")) {
      draft.key_slots = preset.local ? [] : ["default"];
    }
    draft.kind = preset.kind;
    selectedPreset = editing ? profileVendor(draft) : vendor;
    for (const model of draft.models) {
      if (editing) {
        model.protocols = model.protocols.filter(protocol => preset.protocols.includes(protocol));
        if (preset.protocols.includes(model.preferred_protocol)) continue;
      } else {
        if (!model.model || model.model === previous.model) model.model = preset.model || "";
        model.protocols = [];
      }
      model.preferred_protocol = draft.kind === "custom" ? preset.protocol || "chat" : "";
    }
    showEditor();
  }
  control("preset").onchange = () => selectPreset(control("preset").value);
  control("name").oninput = () => { draft.name = control("name").value; };
  control("url").oninput = () => {
    control("test-key").value = "";
    draft.base_url = control("url").value;
    controlsForDraft();
  };
  control("enabled").onchange = () => { draft.enabled = control("enabled").checked; };
  control("add-model").onclick = () => {
    draft.models.push(defaultModel(draft.kind));
    drawModels();
    controlsForDraft();
    control("model-list").lastElementChild.querySelector("input").focus();
  };
  control("add-slot").onclick = () => {
    const used = new Set([...draft.key_slots, ...(savedProfile()?.key_slots || [])]);
    let number = 2;
    while (used.has("slot-" + number)) number++;
    draft.key_slots.push(used.has("default") ? "slot-" + number : "default");
    drawSlotRows();
    controlsForDraft();
    say("editor-status", ["保存服务商后即可设置新密钥。", "Save the provider to set the new key."]);
  };
  control("test-model").onchange = controlsForDraft;
  control("test-slot").onchange = clearTestResult;
  control("test-key").oninput = controlsForDraft;
  control("test-key").onkeydown = event => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void testConnection();
  };
  control("test").onclick = testConnection;
  control("remove").onclick = confirmRemove;
  control("cancel").onclick = () => confirm.close();
  control("confirm-close").onclick = () => confirm.close();
  control("confirm-action").onclick = () => {
    const action = pendingConfirmation?.action;
    pendingConfirmation = undefined;
    confirm.close();
    return action?.();
  };
  confirm.addEventListener("close", () => {
    if (!confirm.open) pendingConfirmation = undefined;
  });

  control("bridge-enabled").onchange = updateBridgeVisibility;
  control("bridge-save").onclick = () => {
    if (locked()) return;
    const enabled = control("bridge-enabled").checked;
    const field = control("bridge-port");
    const port = enabled ? Number(field.value) : snapshot.config.external_magpie.port;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      say("bridge-status", ["请输入 1–65535 之间的整数端口。", "Enter a port from 1 to 65535."]);
      field.reportValidity();
      return;
    }
    const config = copyConfig(snapshot.config);
    config.external_magpie = {enabled, port};
    return writeConfig("bridge-status", config, () => say("bridge-status", copy.bridgeSaved));
  };

  window.addEventListener("sci:language", () => {
    syncList();
    renderMagpieProviders(magpieModels ?? []);
    routes.localize();
    if (draft && !busy) {
      if (!editing) renderPresetCatalog(selectPreset);
      showEditor();
    }
    if (pendingConfirmation) feedback("confirm-message", pendingConfirmation.message());
    for (const [id, message] of feedbackMessages) say(id, message);
  });
  window.addEventListener("roundtable:models-changed", refreshMagpieModels);
  window.addEventListener("scistation:credential-session", updateSession);
  void updateSession();
}
