import { requestJSON, requestResponse } from "../shared/http.js";
import { modelOrigin } from "../shared/model-catalog.js";

export const control = id => document.getElementById("provider-" + id);
export const text = (zh, en) => document.documentElement.lang === "en" ? en : zh;
export const providerID = part => part + "-" + crypto.randomUUID();

export const presets = {
  openai: {
    name: "OpenAI", model: "gpt-5",
    url: "https://api.openai.com/v1", protocols: ["responses", "chat"],
  },
  anthropic: {
    name: "Anthropic", model: "claude-sonnet-4-6",
    url: "https://api.anthropic.com/v1", protocols: ["messages"],
  },
  gemini: {
    name: "Google Gemini", model: "gemini-2.5-flash",
    url: "https://generativelanguage.googleapis.com/v1beta", protocols: ["gemini"],
  },
  deepseek: {
    name: "DeepSeek", model: "deepseek-v4-pro",
    url: "https://api.deepseek.com/v1", protocols: ["chat"],
  },
  ollama: {
    name: "Ollama", model: "llama3.2", local: true,
    url: "http://127.0.0.1:11434/v1", protocols: ["chat"],
  },
  vllm: {
    name: "vLLM", local: true,
    url: "http://127.0.0.1:8000/v1", protocols: ["chat"],
  },
  custom: { name: "", url: "", protocols: ["chat", "responses"] },
};

// These catalog choices use the v2 OpenAI-compatible adapter.
const compatiblePresets = {
  kimi: {name: "Kimi", url: "https://api.moonshot.cn/v1", model: "kimi-k2.5"},
  qwen: {name: "Qwen", url: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus"},
  xai: {name: "xAI", url: "https://api.x.ai/v1", model: "grok-4.7", protocol: "responses"},
  openrouter: {name: "OpenRouter", url: "https://openrouter.ai/api/v1", model: "openrouter/auto"},
};

export const presetCategories = [
  {title: ["模型厂商 API", "Direct APIs"], vendors: ["openai", "anthropic", "gemini", "deepseek", "kimi", "qwen", "xai"]},
  {title: ["本地与中转网关", "Local & Gateways"], vendors: ["ollama", "vllm", "openrouter", "custom"]},
];

export function providerPreset(vendor) {
  if (Object.hasOwn(compatiblePresets, vendor)) {
    return {...presets.custom, ...compatiblePresets[vendor], kind: "custom"};
  }
  return {...presets[vendor], kind: vendor};
}

export function providerPresetName(vendor) {
  return vendor === "custom" ? text("自定义兼容接口", "Custom OpenAI-compatible") : providerPreset(vendor).name;
}

export function profileVendor(profile) {
  if (profile.kind !== "custom") return profile.kind;
  const endpoint = profile.base_url.trim().replace(/\/+$/, "");
  return Object.keys(compatiblePresets).find(vendor => compatiblePresets[vendor].url === endpoint) || "custom";
}

export async function requestMagpieModels() {
  const catalog = await requestJSON("/api/models");
  if (catalog?.magpie_error || !Array.isArray(catalog?.models)) return [];
  return catalog.models.filter(model => typeof model?.id === "string" && modelOrigin(model) === "magpie");
}

export function element(tag, className = "", content = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content) node.textContent = content;
  return node;
}

export function button(label, action, variant = "secondary") {
  const node = element("button", "button " + variant + " small", label);
  node.type = "button";
  node.onclick = action;
  return node;
}

export function label(control, caption, className = "provider-field") {
  const wrapper = element("label", className);
  wrapper.append(element("span", "", caption), control);
  return wrapper;
}

export function selectOptions(select, choices, value) {
  select.replaceChildren(...choices.map(([id, label]) => {
    const option = element("option", "", label);
    option.value = id;
    return option;
  }));
  if (choices.some(([id]) => id === value)) select.value = value;
  else select.value = choices[0]?.[0] || "";
}

export function feedback(id, message = "") {
  control(id).textContent = message;
}

export function dispatchModelsChanged() {
  window.dispatchEvent(new Event("roundtable:models-changed"));
}

function list(values) {
  return Array.isArray(values) ? [...values] : [];
}

function copyModel(m) {
  const model = {
    id: m.id, model: m.model,
    protocols: list(m.protocols), preferred_protocol: m.preferred_protocol || "",
    input_modalities: m.input_modalities == null ? null : list(m.input_modalities),
    efforts: m.efforts == null ? null : list(m.efforts),
  };
  if (m.temperature != null) model.temperature = m.temperature;
  if (m.max_tokens != null) model.max_tokens = m.max_tokens;
  return model;
}

export function copyProfile(p) {
  return {
    id: p.id, name: p.name, kind: p.kind, base_url: p.base_url, enabled: p.enabled === true,
    key_slots: list(p.key_slots), models: (p.models || []).map(copyModel),
  };
}

export function copyConfig(config) {
  return {
    version: 2,
    profiles: config.profiles.map(copyProfile),
    routes: (config.routes || []).map(route => ({id: route.id, members: list(route.members)})),
    external_magpie: {
      enabled: config.external_magpie?.enabled === true,
      port: config.external_magpie?.port || 3425,
    },
  };
}

export function readSnapshot(view) {
  if (view?.version !== 2 || !Array.isArray(view.profiles) || typeof view.revision !== "string" || !view.revision) {
    throw new ProviderRequestError(0);
  }
  return {
    config: copyConfig(view),
    revision: view.revision,
    slots: (view.key_status || []).map(status => ({
      profile_id: status.profile_id,
      slot_id: status.slot_id,
      configured: status.configured === true,
      key_unavailable: status.key_unavailable === true,
    })),
  };
}

export function defaultModel(kind, model = "") {
  return {
    id: providerID("model"),
    model,
    protocols: [],
    preferred_protocol: kind === "custom" ? "chat" : "",
    input_modalities: null,
    efforts: null,
  };
}

export function newProfile() {
  const preset = presets.openai;
  return {
    id: providerID("provider"), kind: "openai", name: preset.name, base_url: preset.url, enabled: true,
    key_slots: ["default"], models: [defaultModel("openai", preset.model)],
  };
}

export function slotState(snapshot, profileID, slotID) {
  return snapshot?.slots.find(status => status.profile_id === profileID && status.slot_id === slotID);
}

export function slotLabel(slot) {
  if (slot === "default") return text("主密钥", "Primary key");
  const number = /^slot-(\d+)$/.exec(slot)?.[1];
  return number ? text(`密钥槽 ${number}`, `Key slot ${number}`) : slot;
}

export function isLoopback(value) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "localhost" || host === "[::1]" || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(host);
  } catch {
    return false;
  }
}

const knownValidation = new Map([
  ["请先清除原服务地址绑定的 API Key，再更改服务地址、移除密钥槽或配置",
    ["请先清除原服务地址绑定的密钥，再更改地址、移除密钥槽或服务商。", "Clear its saved keys before changing the endpoint or removing a slot or provider."]],
  ["启用远程模型提供方需要至少一个凭据槽位",
    ["启用远程服务商至少需要一个密钥槽。", "An enabled remote provider needs at least one key slot."]],
  ["Ollama 和 vLLM 需要本机回环地址",
    ["Ollama 和 vLLM 需要本机回环地址。", "Ollama and vLLM require a loopback address."]],
  ["API Base URL 需要 HTTPS。本机回环地址支持 HTTP",
    ["远程 API 地址需要 HTTPS。本机回环地址支持 HTTP。", "Use HTTPS for remote endpoints. Loopback endpoints support HTTP."]],
  ["路由成员必须是不同的已配置模型",
    ["路由成员须为不同的已配置模型。先更新引用此模型的路由，再移除模型。", "Routes require distinct configured models. Update any routes that use this model before removing it."]],
  ["路由 ID 无效或重复",
    ["路由 ID 无效或重复。", "The route ID is invalid or in use."]],
]);

export class ProviderRequestError extends Error {
  constructor(status, validation) {
    super("Provider configuration request failed");
    this.status = status;
    this.validation = validation;
  }
}

export async function requestProviderConfig(session, input) {
  const headers = {"X-Sci-Station-Credential-Session": session};
  const response = await requestResponse("/api/settings/provider-profiles?version=2", {
    method: input ? "POST" : undefined, body: input || undefined, headers, redirect: "error",
  })
    .catch(() => { throw new ProviderRequestError(0); });
  if (!response.ok) {
    let validation;
    if (response.status === 400) {
      const body = await response.json().catch(() => null);
      const reason = typeof body?.error === "string" ? body.error.replace(/^第 \d+ 个模型提供方：/, "") : "";
      validation = knownValidation.get(reason);
    }
    throw new ProviderRequestError(response.status, validation);
  }
  return response.json().catch(() => { throw new ProviderRequestError(0); });
}
