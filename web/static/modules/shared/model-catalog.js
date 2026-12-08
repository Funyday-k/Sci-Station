import {SciStationI18n} from "./interface-language.js";
import {SciModelEffort} from "./model-effort.js";

const {text} = SciStationI18n;
const sourceNames = {
  group: ["路由组", "Routing"],
  codex: ["Codex", "Codex"],
  cursor: ["Cursor", "Cursor"],
  antigravity: ["Antigravity", "Antigravity"],
  claude: ["Claude", "Claude"],
  anthropic: ["Anthropic", "Anthropic"],
  gemini: ["Gemini", "Gemini"],
  deepseek: ["DeepSeek", "DeepSeek"],
  ollama: ["Ollama", "Ollama"],
  vllm: ["vLLM", "vLLM"],
  google: ["Google", "Google"],
  openai: ["OpenAI", "OpenAI"],
  "openai-compatible": ["兼容接口", "Compatible"],
  copilot: ["Copilot", "Copilot"],
  github: ["GitHub", "GitHub"],
  opencode: ["OpenCode", "OpenCode"],
  qwen: ["Qwen", "Qwen"],
  alibaba: ["Qwen", "Qwen"],
  kimi: ["Kimi", "Kimi"],
  moonshot: ["Kimi", "Kimi"],
  aider: ["Aider", "Aider"],
  pi: ["Pi", "Pi"],
  amp: ["Amp", "Amp"],
  droid: ["Droid", "Droid"],
  magpie: ["Magpie", "Magpie"],
  "external-magpie": ["外部 Magpie", "External Magpie"],
};

export function modelSource(model) {
  if (!model) return "";
  if (model.source) return String(model.source);
  const id = String(model.id || "");
  return id.includes("/") ? id.split("/")[0] : "";
}
export function sourceTitle(source) {
  if (!source) return text("全部来源", "All providers");
  const key = String(source).toLowerCase();
  if (Object.hasOwn(sourceNames, key)) return text(sourceNames[key][0], sourceNames[key][1]);
  return String(source);
}

export function modelOrigin(model) {
  if (model?.origin) return model.origin;
  if (String(model?.id || "").startsWith("external-magpie/")) return "magpie";
  if (model?.profile_id) return "direct";
  if (model?.source === "group") return "route";
  return "";
}

export function modelOriginTitle(model) {
  switch (modelOrigin(model)) {
    case "direct": return text("本软件添加", "Added in Sci-Station");
    case "magpie": return text("Magpie 提供", "Provided by Magpie");
    case "route": return text("路由组", "Routing");
    default: return "";
  }
}

export function magpieStateTitle(state) {
  switch (state) {
    case "connected": return text("Magpie 已连接", "Magpie connected");
    case "disabled": return text("Magpie 桥接已关闭", "Magpie bridge off");
    case "unavailable": return text("Magpie 目录暂不可用", "Magpie catalog unavailable");
    default: return "";
  }
}

const magpieProviders = {
  openai: /^(openai|codex|chatgpt|gpt)([\s/.-]|$)/i,
  anthropic: /^(anthropic|claude)([\s/.-]|$)/i,
  gemini: /^(google|gemini|antigravity)([\s/.-]|$)/i,
  "deepseek-cursor": /^(deepseek|cursor)([\s/.-]|$)/i,
};

export function magpieProviderGroup(model) {
  const names = [modelSource(model), String(model.id || "").replace(/^external-magpie\//, "")];
  for (const name of names) {
    const provider = Object.entries(magpieProviders).find(([, pattern]) => pattern.test(name))?.[0];
    if (provider) return provider;
  }
  return "other";
}

export function groupModels(models) {
  const groups = new Map();
  for (const model of models) {
    const source = modelSource(model);
    if (!groups.has(source)) groups.set(source, []);
    groups.get(source).push(model);
  }
  return groups;
}

export function modelOptions(models, optionLabel = model => model.label || model.id) {
  const options = new Map();
  for (const model of models) {
    const source = modelSource(model);
    const origin = modelOriginTitle(model);
    const title = source && modelOrigin(model) !== "route"
      ? [sourceTitle(source), origin].filter(Boolean).join(" · ")
      : origin || text("其他模型", "Other models");
    if (!options.has(title)) {
      const group = document.createElement("optgroup");
      group.label = title;
      options.set(title, group);
    }
    options.get(title).append(new Option(optionLabel(model), model.id));
  }
  return [...options.values()];
}

export function modelCapabilityBadges(model) {
  const labels = [];
  if (model?.input_modalities?.includes("image")) labels.push(text("图像输入", "Vision"));
  const efforts = SciModelEffort.available(model).filter(value => value !== "auto").map(SciModelEffort.label);
  if (efforts.length) labels.push(text(`思考程度：${efforts.join("、")}`, `Effort: ${efforts.join(", ")}`));
  return labels.map(label => {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = label;
    return badge;
  });
}
