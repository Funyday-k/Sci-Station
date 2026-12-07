import {magpieProviderGroup, modelCapabilityBadges} from "../shared/model-catalog.js";
import {providerLogoURL} from "../shared/provider-logos.js";
import {
  control, text, element, button, label, selectOptions, feedback, presets, defaultModel,
  slotLabel, slotState, isLoopback, presetCategories, providerPreset, providerPresetName, profileVendor,
} from "./provider-profile-data.js";

const protocolCopy = {responses: "Responses", chat: "Chat", messages: "Messages", gemini: "Gemini"};
const efforts = new Set(["auto", "none", "minimal", "low", "medium", "high", "xhigh", "max"]);

export function providerLogo(vendor) {
  const image = element("img");
  image.src = providerLogoURL(vendor);
  image.alt = "";
  image.width = 24;
  image.height = 24;
  return image;
}

function logoFrame(vendor) {
  const frame = element("span", "client-logo");
  frame.setAttribute("aria-hidden", "true");
  frame.append(providerLogo(vendor));
  return frame;
}

export function renderPresetCatalog(onSelect) {
  control("preset-catalog").replaceChildren(...presetCategories.map(({title, vendors}) => {
    const category = element("section", "provider-preset-category");
    const grid = element("div", "provider-preset-grid");
    for (const vendor of vendors) {
      const tile = element("button", "button secondary provider-preset-tile");
      tile.type = "button";
      tile.dataset.providerPreset = vendor;
      tile.onclick = () => onSelect(vendor);
      tile.append(logoFrame(vendor), element("span", "", providerPresetName(vendor)));
      grid.append(tile);
    }
    category.append(element("h3", "", text(...title)), grid);
    return category;
  }));
}

function providerIdentity(name, source) {
  const identity = element("div", "client-identity");
  const line = element("div", "provider-identity-line");
  const direct = source === "direct";
  const badge = element("span", direct ? "status-badge status-badge--accent" : "badge",
    direct ? text("本软件添加", "Direct") : text("Magpie 提供", "Via Magpie"));
  badge.dataset.en = direct ? "Direct" : "Via Magpie";
  line.append(element("strong", "", name), badge);
  identity.append(line);
  return identity;
}

function appendModel(identity, name, model) {
  const line = element("div", "provider-model-summary model-capabilities");
  line.append(element("span", "provider-model-name", name), ...modelCapabilityBadges(model));
  identity.append(line);
}

function newInput(type, value, id) {
  const input = element("input");
  input.type = type;
  input.value = value;
  if (id) input.id = "provider-" + id;
  return input;
}

export function renderProviderList(snapshot, locked, openEditor) {
  const profiles = snapshot?.config.profiles || [];
  control("list").replaceChildren(...profiles.map(profile => {
    const row = element("li", "client-row provider-list-row");
    const vendor = profileVendor(profile);
    const name = providerPresetName(vendor);
    const identity = providerIdentity(profile.name, "direct");
    if (name && name !== profile.name) identity.append(element("small", "", name));
    for (const model of profile.models) appendModel(identity, model.model, model);
    const count = profile.key_slots.length;
    const keys = profile.key_slots.map(id => slotState(snapshot, profile.id, id));
    const configured = keys.filter(status => status?.configured).length;
    const unavailable = keys.some(status => status?.key_unavailable);
    const badges = element("div", "provider-list-status");
    badges.append(
      element("span", "status-badge", profile.enabled ? text("已启用", "Enabled") : text("已停用", "Disabled")),
      element("span", "settings-status", unavailable ? text("凭据库不可用", "Credential store unavailable")
        : count ? text(`${configured}/${count} 个密钥已保存`, `${configured}/${count} keys saved`)
          : isLoopback(profile.base_url) ? text("本机 · 无需密钥", "Local · no key") : text("无密钥槽", "No key slots")),
    );
    const edit = button(text("编辑", "Edit"), () => openEditor(profile, edit));
    edit.dataset.providerEdit = profile.id;
    edit.setAttribute("aria-label", text("编辑 ", "Edit ") + profile.name);
    edit.disabled = locked;
    row.append(logoFrame(vendor), identity, badges, edit);
    return row;
  }));
}

function magpieVendor(model) {
  // Gateways can own a model from another vendor. Prefer the underlying
  // model family when the alias or display name identifies one.
  const families = [
    ["openai", /^(?:openai|codex|chatgpt|gpt|o[134])\b/i],
    ["anthropic", /^(?:anthropic|claude)\b/i],
    ["gemini", /^(?:google|gemini)\b/i],
    ["deepseek", /^deepseek\b/i],
    ["kimi", /^(?:kimi|moonshot)\b/i],
    ["qwen", /^(?:qwen|alibaba)\b/i],
    ["xai", /^(?:xai|grok)\b/i],
    ["ollama", /^ollama\b/i],
    ["vllm", /^vllm\b/i],
    ["openrouter", /^openrouter\b/i],
  ];
  const parts = model.id.split("/").slice(1);
  for (const name of [parts.at(-1), model.label, model.source, ...parts]) {
    const vendor = families.find(([, pattern]) => pattern.test(name))?.[0];
    if (vendor) return vendor;
  }
  const group = magpieProviderGroup(model);
  return group === "deepseek-cursor" ? "other" : group;
}

export function renderMagpieProviders(models) {
  const groups = new Map();
  for (const model of models) {
    const vendor = magpieVendor(model);
    if (!groups.has(vendor)) groups.set(vendor, []);
    groups.get(vendor).push(model);
  }
  const order = [...presetCategories.flatMap(category => category.vendors), "other"];
  control("magpie-list").replaceChildren(...order.filter(vendor => groups.has(vendor)).map(vendor => {
    const row = element("li", "client-row provider-list-row");
    row.dataset.magpieProvider = vendor;
    const name = vendor === "other" ? text("其他", "Other") : providerPresetName(vendor);
    const identity = providerIdentity(name, "magpie");
    for (const model of groups.get(vendor)) appendModel(identity, model.label || model.id, model);
    row.append(logoFrame(vendor === "other" ? "magpie" : vendor), identity);
    return row;
  }));
}

function editProtocol(draft, model, index, changed) {
  const select = element("select");
  if (index === 0) select.id = "provider-protocol";
  const choices = presets[draft.kind].protocols.map(id => [id, protocolCopy[id]]);
  if (draft.kind !== "custom" && !model.preferred_protocol) {
    choices.unshift(["", text("预设默认", "Preset default") + " · " + choices[0][1]]);
  }
  selectOptions(select, choices, model.preferred_protocol);
  select.onchange = () => {
    model.preferred_protocol = select.value;
    if (select.value && !model.protocols.includes(select.value)) model.protocols.push(select.value);
    changed();
  };
  return label(select, text("协议", "Protocol"));
}

function advancedModel(model, index, effectiveModel, changed) {
  const advanced = element("details", "disclosure");
  if (index === 0) advanced.id = "provider-advanced";
  const fields = element("div", "provider-option-body provider-field-grid");
  const temperature = newInput("number", model.temperature ?? "", index === 0 ? "temperature" : "");
  temperature.min = "0";
  temperature.max = "2";
  temperature.step = "any";
  temperature.oninput = () => {
    if (temperature.value === "") delete model.temperature;
    else model.temperature = Number(temperature.value);
    changed();
  };
  const tokens = newInput("number", model.max_tokens ?? "", index === 0 ? "max-tokens" : "");
  tokens.min = "0";
  tokens.max = "10000000";
  tokens.step = "1";
  tokens.oninput = () => {
    if (tokens.value === "") delete model.max_tokens;
    else model.max_tokens = Number(tokens.value);
    changed();
  };
  const vision = newInput("checkbox", "", index === 0 ? "vision" : "");
  vision.setAttribute("role", "switch");
  vision.checked = model.input_modalities?.includes("image") === true;
  vision.onchange = () => {
    const inputs = (effectiveModel().input_modalities || ["text"]).filter(value => value !== "image");
    if (vision.checked) inputs.push("image");
    model.input_modalities = inputs;
    model.modalitiesEdited = true;
    changed();
  };
  const levels = newInput("text", (model.efforts || []).filter(value => value !== "auto").join(", "));
  levels.spellcheck = false;
  levels.oninput = () => {
    const values = levels.value.split(/[,\s]+/).filter(Boolean);
    levels.setCustomValidity(values.every(value => efforts.has(value)) ? "" :
      text("请选择有效的推理等级。", "Enter valid effort levels."));
    model.efforts = values;
    model.effortsEdited = true;
    changed();
  };
  levels.placeholder = "none, minimal, low, medium, high, xhigh, max";
  fields.append(
    label(temperature, text("温度", "Temperature")),
    label(tokens, text("最大输出 Token", "Maximum output tokens")),
    label(vision, text("支持图像输入", "Accepts images"), "provider-toggle"),
    label(levels, text("推理等级（以逗号分隔）", "Effort levels (comma-separated)")),
  );
  advanced.append(element("summary", "", text("模型高级选项", "Advanced model options")), fields);
  function syncCapabilities() {
    const effective = effectiveModel();
    vision.checked = effective.input_modalities?.includes("image") === true;
    levels.value = (effective.efforts || []).filter(value => value !== "auto").join(", ");
  }
  syncCapabilities();
  return {advanced, syncCapabilities};
}

export function renderModels(draft, vendor, getModel, onChange, onStructureChange) {
  control("model-list").replaceChildren(...draft.models.map((model, index) => {
    const row = element("div", "provider-stack provider-model-row");
    const input = newInput("text", model.model, index === 0 ? "model" : "");
    input.required = true;
    input.maxLength = 512;
    input.spellcheck = false;
    input.placeholder = providerPreset(vendor).model || text("输入服务端模型 ID", "Enter the served model ID");
    const badges = element("div", "model-capabilities");
    const effectiveModel = () => getModel(model);
    const refresh = () => {
      badges.replaceChildren(...modelCapabilityBadges(effectiveModel()));
      onChange();
    };
    const {advanced, syncCapabilities} = advancedModel(model, index, effectiveModel, refresh);
    function identityChanged() {
      syncCapabilities();
      refresh();
    }
    input.oninput = () => {
      model.model = input.value;
      identityChanged();
    };
    const controls = element("div", "provider-field-grid");
    controls.append(label(input, text("模型 ID", "Model ID")), editProtocol(draft, model, index, identityChanged));
    const actions = element("div", "provider-actions");
    if (draft.models.length > 1) {
      const remove = button(text("移除模型", "Remove model"), () => {
        draft.models.splice(index, 1);
        onStructureChange(index);
      }, "ghost");
      remove.setAttribute("aria-label", text("移除模型 ", "Remove model ") + (model.model || index + 1));
      actions.append(remove);
    }
    badges.replaceChildren(...modelCapabilityBadges(effectiveModel()));
    row.append(controls, badges, advanced, actions);
    return row;
  }));
}

export function renderSlotRows(draft, snapshot, saved, actions) {
  control("slot-list").replaceChildren(...draft.key_slots.map((slot, index) => {
    const status = slotState(snapshot, draft.id, slot);
    const blocked = () => !saved?.key_slots.includes(slot) ||
      saved.base_url !== draft.base_url.trim() || saved.kind !== draft.kind;
    const key = newInput("password", "", index === 0 ? "key" : "");
    key.autocomplete = "off";
    key.spellcheck = false;
    key.maxLength = 4096;
    const row = element("div", "provider-stack provider-slot-row");
    row.dataset.providerSlot = slot;
    const caption = slotLabel(slot);
    const captionLabel = label(key, caption);
    const note = element("p", "setting-help", status?.key_unavailable ? text("凭据库不可用", "Credential store unavailable")
      : status?.configured ? text("已保存密钥", "Key saved") : text("无密钥", "No key"));
    note.id = "provider-slot-note-" + slot;
    key.setAttribute("aria-describedby", note.id);
    const set = button(text("设置密钥", "Set key"), () => {
      if (!blocked() && key.value.trim()) {
        const value = key.value.trim();
        key.value = "";
        return actions.set(slot, value, set);
      }
    });
    set.dataset.providerSetSlot = slot;
    const clear = button(text("清除密钥", "Clear key"), () => actions.clear(slot, clear));
    clear.dataset.providerClearSlot = slot;
    const update = () => {
      key.disabled = blocked();
      if (key.disabled) key.value = "";
      set.disabled = key.disabled || !key.value.trim();
      clear.disabled = blocked() || !(status?.configured || status?.key_unavailable);
    };
    key.oninput = update;
    key.onkeydown = event => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      if (!set.disabled) set.onclick();
    };
    row.refreshKeyControls = update;
    const remove = button(text("移除密钥槽", "Remove slot"), () => {
      draft.key_slots.splice(index, 1);
      actions.refresh(index);
    }, "ghost");
    remove.disabled = Boolean(status?.configured || status?.key_unavailable);
    remove.setAttribute("aria-label", text("移除密钥槽 ", "Remove slot ") + caption);
    const buttons = element("div", "provider-actions");
    buttons.append(set, clear, remove);
    row.append(captionLabel, note, buttons);
    update();
    return row;
  }));
}

export function syncTestSelection(draft, saved, snapshot) {
  const models = control("test-model");
  const slots = control("test-slot");
  const chosenModel = models.value;
  const chosenSlot = slots.value;
  selectOptions(models, draft.models.map((model, index) => [model.id, model.model.trim() ||
    text(`模型 ${index + 1}`, `Model ${index + 1}`)]), chosenModel);
  const model = draft.models.find(entry => entry.id === models.value);
  const storedModel = saved?.models.find(entry => entry.id === models.value);
  const unchanged = saved && saved.base_url === draft.base_url.trim() && saved.kind === draft.kind &&
    storedModel && JSON.stringify(storedModel) === JSON.stringify(model);
  const slotChoices = unchanged ? saved.key_slots.map(id => [id, slotLabel(id)]) : [];
  const firstKey = slotChoices.find(([id]) => slotState(snapshot, saved.id, id)?.configured)?.[0];
  selectOptions(slots, slotChoices, chosenSlot || firstKey);
  control("test-slot-field").hidden = slotChoices.length === 0 || Boolean(control("test-key").value.trim());
  control("test").disabled = !model?.model.trim();
  return {model, unchanged, slot: slots.value};
}

export function refreshKeyControls(draft, saved) {
  const needsSave = !saved || draft.base_url.trim() !== saved.base_url || draft.kind !== saved.kind ||
    draft.key_slots.some(slot => !saved.key_slots.includes(slot));
  feedback("slot-status", needsSave ? text(
    "请先保存服务商及密钥槽。若要清除原地址的密钥，请先恢复已保存的地址。",
    "Save the provider and its slots first. Restore the saved endpoint to clear its existing keys.",
  ) : "");
  for (const row of control("slot-list").children) row.refreshKeyControls();
}
