export function initializeProviderProfiles() {
  const $ = id => document.getElementById("provider-" + id);
  if (!$("profiles")) return;

  const copy = {
    loading: ["正在读取直连服务商…", "Loading direct providers…"],
    loadFailed: ["无法读取直连服务商。请重试。", "Could not load direct providers. Try again."],
    edit: ["编辑", "Edit"],
    configured: ["密钥已保存", "API key saved"],
    unconfigured: ["无已保存密钥", "No saved API key"],
    unavailable: ["凭据库不可用", "Credential store unavailable"],
    keySavedHint: ["留空将保留系统凭据库中的密钥。更改服务地址或移除配置前，请先在高级选项中清除密钥。", "Leave blank to keep the key in the system credential store. Clear the key in Advanced before changing the endpoint or removing the provider."],
    newKeyHint: ["远程服务需要 API 密钥。使用本机 HTTP 服务时可留空。", "Remote providers require an API key. For a local HTTP service, leave it blank."],
    invalidNumbers: ["温度须在 0–2 之间，最大输出 Token 可留空或填写 1–10,000,000。", "Enter a temperature from 0 to 2. Leave maximum output tokens blank or enter an integer from 1 to 10,000,000."],
    saveFailed: ["无法保存连接。请检查设置后重试。", "Could not save the connection. Check the settings and try again."],
    saveUncertain: ["无法确认新连接是否已保存。请重新读取服务商列表，确认后再编辑或添加。", "Could not confirm whether the new connection was saved. Reload the provider list and check it before editing or adding a provider."],
    saved: ["已保存连接。", "Connection saved."],
    savedWithKey: ["已保存连接及 API 密钥。", "Connection and API key saved."],
    keyFailed: ["连接已保存，但无法保存 API 密钥。请检查密钥和系统凭据库后重试保存。", "The connection was saved, but the API key could not be saved. Check the key and system credential store, then try saving again."],
    profileChanged: ["配置已在其他位置更改，请重新读取后再编辑。", "The provider changed elsewhere. Reload the list before editing it."],
    endpointChanged: ["服务地址已在其他位置更改。请重新读取并确认当前连接，再修改 API 密钥。", "The endpoint changed elsewhere. Reload the provider list to review the current connection before editing its API key."],
    clearQuestion: ["清除此服务商已保存的 API 密钥？", "Clear the saved API key for this provider?"],
    clearFailed: ["无法清除 API 密钥。请检查系统凭据库。", "Could not clear the API key. Check the system credential store."],
    cleared: ["已清除 API 密钥。", "Saved API key cleared."],
    removeQuestion: ["移除此服务商？使用此模型的历史会话仍可阅读。", "Remove this provider? Past conversations that used its model will remain readable."],
    removeFailed: ["无法移除服务商。请检查系统凭据库和已保存的密钥。", "Could not remove the provider. Check the system credential store and any saved API key."],
    removed: ["已移除服务商。", "Provider removed."],
    testing: ["正在测试连接…", "Testing connection…"],
    testFailed: ["连接失败。请检查服务地址、模型 ID 和 API 密钥。", "Could not connect. Check the endpoint, model ID and API key."],
    connected: ["连接成功。", "Connection successful."]
  };
  const validationMessages = new Map([
    ["请输入不超过 80 字的配置名称", ["请输入不超过 80 字的配置名称。", "Enter a provider name of up to 80 characters."]],
    ["请输入有效的服务端模型 ID", ["请输入有效的服务端模型 ID。", "Enter a valid server model ID."]],
    ["温度应在 0–2 之间，输出限制可留空或填写 1–10000000", copy.invalidNumbers],
    ["请输入有效的 API Base URL", ["请输入有效的 API 服务地址。", "Enter a valid API base URL."]],
    ["API Base URL 的端口无效", ["API 服务地址的端口无效。", "The API base URL uses an invalid port."]],
    ["API Base URL 需要 HTTPS。本机回环地址支持 HTTP", ["请使用 HTTPS 服务地址。本机回环服务可使用 HTTP。", "Use an HTTPS endpoint. Local loopback services can use HTTP."]],
    ["最多可保存 64 个直接模型配置", ["最多可保存 64 个直连服务商。", "You can save up to 64 direct providers."]],
    ["请先清除此配置的 API Key，再更改服务地址或移除配置", ["请先在高级选项中清除已保存的 API 密钥。", "Clear the saved API key in Advanced first."]]
  ]);
  class ProviderError extends Error {
    constructor(message) {
      super(message[1]);
      this.translations = message;
    }
  }

  const fields = ["name", "url", "model", "temperature", "max-tokens", "vision", "key"];
  let profiles = [];
  let selectedId = "";
  let proof = "";
  let busy = false;
  let loaded = false;
  let reviewRequired = false;
  let currentStatus;
  let confirmation;

  const text = translations => translations[document.documentElement.lang === "en" ? 1 : 0];
  const selected = () => profiles.find(profile => profile.id === selectedId);
  const changed = () => window.dispatchEvent(new Event("roundtable:models-changed"));

  async function request(input, failure = copy.loadFailed) {
    const headers = {"X-Sci-Station-Credential-Session": proof};
    const options = {headers};
    if ((input?.action === "save" || input?.action === "remove") && selected()?.revision) {
      headers["If-Match"] = JSON.stringify(selected().revision);
    }
    if (input) {
      headers["Content-Type"] = "application/json";
      headers["X-Roundtable"] = "1";
      options.method = "POST";
      options.body = JSON.stringify(input);
    }
    // Use local copy for errors. Provider or transport errors must never echo a key.
    const response = await fetch("/api/studio/provider-profiles", options).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (response?.ok && data && (input?.action !== "save" || data.id)) return data;
    if (response?.status === 409) {
      throw new ProviderError(input?.action === "save" || input?.action === "remove" ? copy.profileChanged : copy.endpointChanged);
    }
    if (input?.action === "save" && !input.profile.id && (!response || response.ok)) {
      throw new ProviderError(copy.saveUncertain);
    }
    const validationError = input?.action === "save" && validationMessages.get(data?.error);
    throw new ProviderError(validationError || failure);
  }

  function tell(message) {
    currentStatus = message;
    $("status").textContent = message ? text(message) : "";
    $("status").hidden = !message;
  }

  function keyState(profile) {
    if (profile?.key_unavailable) return copy.unavailable;
    if (profile?.configured) return copy.configured;
    return copy.unconfigured;
  }

  function renderList() {
    $("empty").hidden = !loaded || profiles.length !== 0;
    $("list").hidden = profiles.length === 0;
    $("list").replaceChildren(...profiles.map(profile => {
      const row = document.createElement("li");
      row.className = "client-row";
      const identity = document.createElement("div");
      identity.className = "client-identity";
      const name = document.createElement("strong");
      name.textContent = profile.name;
      const model = document.createElement("small");
      model.textContent = profile.model;
      identity.append(name, model);
      const key = document.createElement("span");
      key.className = "settings-status";
      key.textContent = text(keyState(profile));
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "button secondary small";
      edit.dataset.providerEdit = profile.id;
      edit.textContent = text(copy.edit);
      edit.setAttribute("aria-label", text(copy.edit) + " " + profile.name);
      edit.disabled = busy || reviewRequired;
      edit.onclick = () => openEditor(profile.id);
      row.append(identity, key, edit);
      return row;
    }));
  }

  function renderKeyHint() {
    const profile = selected();
    $("key-status").textContent = text(profile?.configured ? copy.keySavedHint :
      profile?.key_unavailable ? copy.unavailable : copy.newKeyHint);
  }

  function controlState() {
    const profile = selected();
    const disabled = busy || reviewRequired;
    const hasKey = profile?.configured || profile?.key_unavailable;
    for (const id of [...fields, "save", "test", "preset"]) $(id).disabled = disabled;
    $("retry").disabled = busy;
    $("new").disabled = disabled || !loaded;
    $("clear-key").hidden = !hasKey;
    $("clear-key").disabled = disabled;
    $("remove").hidden = !profile;
    $("remove").disabled = disabled || hasKey === true;
    for (const edit of $("list").querySelectorAll("[data-provider-edit]")) edit.disabled = disabled;
  }

  function showProfile(profile) {
    $("name").value = profile?.name || "";
    $("url").value = profile?.base_url || "";
    $("model").value = profile?.model || "";
    $("temperature").value = profile?.temperature ?? 0.2;
    $("max-tokens").value = profile?.max_tokens || "";
    $("vision").checked = Boolean(profile?.vision);
    $("key").value = "";
  }

  function openEditor(id) {
    if (busy || reviewRequired) return;
    if ($("editor").hidden || id !== selectedId) {
      selectedId = id;
      const profile = selected();
      showProfile(profile);
      $("advanced").open = false;
      renderKeyHint();
      tell();
      controlState();
    }
    $("editor").hidden = false;
    $("editor").open = true;
    $("editor").querySelector("summary").focus();
  }

  async function run(action, fallback) {
    if (busy) return;
    busy = true;
    controlState();
    tell();
    try {
      return await action();
    } catch (error) {
      const message = error instanceof ProviderError ? error.translations : fallback;
      if (message === copy.invalidNumbers) $("advanced").open = true;
      if (message === copy.saveUncertain || message === copy.endpointChanged || message === copy.profileChanged) {
        reviewRequired = true;
        $("retry").hidden = false;
      }
      tell(message);
    } finally {
      busy = false;
      controlState();
    }
  }

  function draft() {
    const temperature = Number($("temperature").value);
    const maxTokens = Number($("max-tokens").value);
    if ($("temperature").validity.badInput || $("max-tokens").validity.badInput ||
        !Number.isFinite(temperature) || temperature < 0 || temperature > 2 ||
        !Number.isInteger(maxTokens) || maxTokens < 0 || maxTokens > 10000000) throw new ProviderError(copy.invalidNumbers);
    return {
      id: selectedId, name: $("name").value, base_url: $("url").value, model: $("model").value,
      temperature, max_tokens: maxTokens, vision: $("vision").checked
    };
  }

  function remember(profile) {
    profiles = selected() ? profiles.map(previous => previous.id === selectedId ? profile : previous) : [...profiles, profile];
    selectedId = profile.id;
    renderList();
    renderKeyHint();
  }

  function closeEditor() {
    selectedId = "";
    showProfile();
    $("editor").open = false;
    $("editor").hidden = true;
  }

  function load() {
    return run(async () => {
      tell(copy.loading);
      profiles = await request();
      if (reviewRequired) closeEditor();
      loaded = true;
      reviewRequired = false;
      renderList();
      tell();
    }, copy.loadFailed).finally(() => { $("retry").hidden = loaded && !reviewRequired; });
  }

  function enable() {
    if (proof || typeof window.sciStationCredentialSession !== "string" || !window.sciStationCredentialSession) return;
    proof = window.sciStationCredentialSession;
    $("desktop-required").hidden = true;
    $("controls").hidden = false;
    return load();
  }

  function restoreActionFocus(opener, target) {
    if (document.activeElement === opener || document.activeElement === document.body) {
      target.focus({preventScroll: true});
    }
  }

  function confirmChange(opener, message, action) {
    confirmation = {opener, message, action};
    $("confirm-message").textContent = text(message);
    $("confirm").returnValue = "";
    $("confirm").showModal();
  }

  $("new").onclick = () => openEditor("");
  $("retry").onclick = load;
  $("profiles").addEventListener("keydown", event => {
    if (event.key === "Enter" && event.target.tagName === "INPUT") event.preventDefault();
  });
  $("preset").onclick = () => {
    $("name").value = "DeepSeek";
    $("url").value = "https://api.deepseek.com";
    $("model").value = "deepseek-v4-flash";
    $("temperature").value = 0.2;
    $("max-tokens").value = 384000;
    $("vision").checked = false;
  };
  $("save").onclick = () => run(async () => {
    const key = $("key").value.trim();
    const input = draft();
    const previous = selected();
    if (!previous || Object.entries(input).some(([field, value]) => previous[field] !== value)) {
      const saved = await request({action: "save", profile: input}, copy.saveFailed);
      remember({
        ...saved,
        configured: previous?.configured === true,
        key_unavailable: previous?.key_unavailable === true
      });
      showProfile(saved);
      $("key").value = key;
      changed();
    }
    if (key) {
      const connected = selected();
      await request({action: "set_key", id: connected.id, key, expected_base_url: connected.base_url}, copy.keyFailed);
      $("key").value = "";
      remember({...connected, configured: true, key_unavailable: false});
    } else {
      $("key").value = "";
    }
    tell(key ? copy.savedWithKey : copy.saved);
  }, copy.saveFailed);
  $("confirm-close").onclick = $("cancel").onclick = () => $("confirm").close("cancel");
  $("confirm-action").onclick = () => $("confirm").close("confirm");
  $("confirm").addEventListener("close", () => {
    const pending = confirmation;
    confirmation = undefined;
    pending?.opener.focus({preventScroll: true});
    if ($("confirm").returnValue === "confirm") return pending?.action();
  });
  $("clear-key").onclick = () => confirmChange($("clear-key"), copy.clearQuestion, async () => {
    const cleared = await run(async () => {
      const profile = selected();
      await request({action: "clear_key", id: profile.id, expected_base_url: profile.base_url}, copy.clearFailed);
      remember({...profile, configured: false, key_unavailable: false});
      tell(copy.cleared);
      return true;
    }, copy.clearFailed);
    restoreActionFocus($("clear-key"), cleared ? $("key") : $("clear-key"));
  });
  $("remove").onclick = () => confirmChange($("remove"), copy.removeQuestion, async () => {
    const removed = await run(async () => {
      await request({action: "remove", id: selectedId}, copy.removeFailed);
      profiles = profiles.filter(profile => profile.id !== selectedId);
      closeEditor();
      renderList();
      tell(copy.removed);
      changed();
      return true;
    }, copy.removeFailed);
    restoreActionFocus($("remove"), removed ? $("new") : $("remove"));
  });
  $("test").onclick = () => run(async () => {
    tell(copy.testing);
    await request({action: "test", profile: draft(), key: $("key").value.trim()}, copy.testFailed);
    tell(copy.connected);
  }, copy.testFailed);

  window.addEventListener("sci:language", () => {
    renderList();
    renderKeyHint();
    tell(currentStatus);
    if (confirmation) $("confirm-message").textContent = text(confirmation.message);
  });
  window.addEventListener("scistation:credential-session", enable);
  enable();
}
