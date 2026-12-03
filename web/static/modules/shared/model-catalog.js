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
  return Array.from(groupModels(models), ([source, entries]) => {
    const group = document.createElement("optgroup");
    group.label = source ? sourceTitle(source) : text("其他模型", "Other models");
    group.append(...entries.map(model => new Option(optionLabel(model), model.id)));
    return group;
  });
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
