export interface ModelOption {
  id: string;
  label: string;
  provider?: string;
  source?: string;
  profile_id?: string;
}

const vendors = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  zai: "Z.ai",
  deepseek: "DeepSeek",
  alibaba: "Alibaba",
  moonshot: "Moonshot AI",
  xai: "SpaceX Super Intelligence",
  meta: "Meta",
  mistral: "Mistral AI",
};

type Vendor = keyof typeof vendors;
type Group = Vendor | "routes" | "other";
export type ModelMark = "openai" | "anthropic" | "claude" | "codex" | "google" | "zai" | "deepseek" | "mistral" | "spacexsi";

const families: ReadonlyArray<readonly [Vendor, RegExp]> = [
  ["openai", /^(?:gpt|chatgpt|codex)(?:\d|[\s._-]|$)|^o[134](?:[\s._-]|$)/i],
  ["anthropic", /^claude(?:\d|[\s._-]|$)/i],
  ["google", /^gemini(?:\d|[\s._-]|$)/i],
  ["zai", /^(?:glm|chatglm)(?:\d|[\s._-]|$)/i],
  ["deepseek", /^deepseek(?:\d|[\s._-]|$)/i],
  ["alibaba", /^qwen(?:\d|[\s._-]|$)/i],
  ["moonshot", /^kimi(?:\d|[\s._-]|$)/i],
  ["xai", /^grok(?:\d|[\s._-]|$)/i],
  ["meta", /^llama(?:\d|[\s._-]|$)/i],
  ["mistral", /^(?:mistral|mixtral|codestral)(?:\d|[\s._-]|$)/i],
];

const routeLabels = new Map([
  ["codex", "Codex CLI"],
  ["claude", "Claude Code"],
  ["claude-code", "Claude Code"],
  ["gemini-cli", "Gemini CLI"],
  ["openai", "OpenAI API"],
  ["anthropic", "Anthropic API"],
  ["google", "Google API"],
  ["openrouter", "OpenRouter"],
  ["zai", "Z.ai API"],
  ["z.ai", "Z.ai API"],
  ["deepseek", "DeepSeek API"],
  ["antigravity", "Antigravity"],
  ["ollama", "Ollama"],
  ["vllm", "vLLM"],
]);

const vendorAliases = new Map<string, Vendor>([
  ["openai", "openai"], ["codex", "openai"],
  ["anthropic", "anthropic"], ["claude", "anthropic"], ["claude-code", "anthropic"],
  ["google", "google"], ["gemini", "google"], ["gemini-cli", "google"],
  ["zai", "zai"], ["z.ai", "zai"], ["zhipu", "zai"],
  ["deepseek", "deepseek"], ["qwen", "alibaba"], ["alibaba", "alibaba"],
  ["kimi", "moonshot"], ["moonshot", "moonshot"], ["xai", "xai"],
  ["meta", "meta"], ["mistral", "mistral"],
]);

const groupMarks: Partial<Record<Group, ModelMark>> = {
  openai: "openai", anthropic: "anthropic", google: "google", zai: "zai",
  deepseek: "deepseek", mistral: "mistral", xai: "spacexsi",
};

interface PickerEntry {
  id: string;
  name: string;
  route: string;
  vendor: string;
  mark?: ModelMark;
}

export interface PickerGroup {
  key: Group;
  label: string;
  mark?: ModelMark;
  items: PickerEntry[];
}

export function modelPickerGroups(models: readonly ModelOption[], en: boolean): PickerGroup[] {
  const groups = new Map<Group, PickerGroup>();
  const seen = new Set<string>();
  for (const model of models) {
    if (!model.id || seen.has(model.id)) continue;
    seen.add(model.id);
    const external = model.id.startsWith("external-magpie/");
    const path = (external ? model.id.slice("external-magpie/".length) : model.id).split("/");
    const upstream = path.at(-1) || model.id;
    const source = (model.source || model.provider || "").trim().toLowerCase();
    const routing = source === "group" && (!external || path.length === 1);
    // Direct entries use the server's `profile name · upstream model` label.
    const display = model.label.trim();
    const delimiter = model.profile_id ? display.lastIndexOf(" · ") : -1;
    const name = (delimiter >= 0 ? display.slice(delimiter + 3) : display) || upstream;
    const routePath = path.length > 1 ? path.slice(0, -1).join("/") : "";
    const brand = families.find(([, pattern]) => pattern.test(upstream) || pattern.test(name.split("/").at(-1) || ""))?.[0];
    const key = routing ? "routes" : brand || vendorAliases.get(source) || "other";
    const routeTitle = routeLabels.get(path[0].toLowerCase()) || routePath;
    const route = routing
      ? external ? (en ? "Magpie routing" : "Magpie 路由") : (en ? "Local routing" : "本机路由")
      : external
        ? routeTitle || routeLabels.get(source) || (en ? "External Magpie" : "外部 Magpie")
        : delimiter >= 0 ? display.slice(0, delimiter) : routeLabels.get(source) || model.source || routePath || "";
    const label = key === "routes" ? (en ? "Routes" : "路由组")
      : key === "other" ? (en ? "Other models" : "其他模型") : vendors[key];
    const group = groups.get(key) ?? { key, label, mark: groupMarks[key], items: [] };
    const product = /(?:^|[\s._-])codex(?:\d|[\s._-]|$)/i.test(name) ||
      /(?:^|[\s._-])codex(?:\d|[\s._-]|$)/i.test(upstream);
    const mark = key === "openai" && product ? "codex" : key === "anthropic" && brand ? "claude" : group.mark;
    group.items.push({ id: model.id, name, route, vendor: label, mark });
    groups.set(key, group);
  }

  const order: Group[] = [...Object.keys(vendors) as Vendor[], "routes", "other"];
  const ordered = order.flatMap(key => groups.get(key) ?? []);
  // All models and Favorites can combine identical display names from
  // different vendors. Only show the full destination when needed.
  const entries = ordered.flatMap(group => group.items);
  const counts = new Map<string, number>();
  const labelOf = (entry: PickerEntry) => JSON.stringify([entry.name.toLowerCase(), entry.route.toLowerCase()]);
  for (const entry of entries) {
    const label = labelOf(entry);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  for (const entry of entries) {
    if ((counts.get(labelOf(entry)) ?? 0) > 1) {
      entry.route = [entry.route, entry.id].filter(Boolean).join(" · ");
    }
  }
  return ordered;
}
