import { requestJSON } from "@/bridge/api-client";

export interface ProviderModelConfig {
  id: string;
  model: string;
  protocols: string[];
  preferred_protocol: string;
  input_modalities: string[] | null;
  efforts: string[] | null;
  temperature?: number;
  max_tokens?: number;
}

export interface ProviderProfileConfig {
  id: string;
  name: string;
  kind: string;
  base_url: string;
  enabled: boolean;
  key_slots: string[];
  models: ProviderModelConfig[];
}

export interface ProviderRouteConfig {
  id: string;
  members: string[];
}

export interface ExternalMagpieConfig {
  enabled: boolean;
  port: number;
}

export interface ProviderConfigV2 {
  version: 2;
  profiles: ProviderProfileConfig[];
  routes: ProviderRouteConfig[];
  external_magpie: ExternalMagpieConfig;
}

export interface ProviderSlotStatus {
  profile_id: string;
  slot_id: string;
  configured: boolean;
  key_unavailable?: boolean;
}

export interface ProviderConfigSnapshot {
  config: ProviderConfigV2;
  revision: string;
  slots: ProviderSlotStatus[];
}

export interface ProviderPreset {
  vendor: string;
  kind: string;
  name: string;
  url: string;
  model: string;
  protocols: string[];
  preferred_protocol?: string;
  local?: boolean;
}

export const PROVIDER_PRESETS: Record<string, ProviderPreset> = {
  openai: {
    vendor: "openai",
    kind: "openai",
    name: "OpenAI",
    url: "https://api.openai.com/v1",
    model: "gpt-5",
    protocols: ["responses", "chat"],
  },
  anthropic: {
    vendor: "anthropic",
    kind: "anthropic",
    name: "Anthropic",
    url: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-6",
    protocols: ["messages"],
  },
  gemini: {
    vendor: "gemini",
    kind: "gemini",
    name: "Google Gemini",
    url: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.5-flash",
    protocols: ["gemini"],
  },
  deepseek: {
    vendor: "deepseek",
    kind: "deepseek",
    name: "DeepSeek",
    url: "https://api.deepseek.com/v1",
    model: "deepseek-v4-pro",
    protocols: ["chat"],
  },
  kimi: {
    vendor: "kimi",
    kind: "custom",
    name: "Kimi",
    url: "https://api.moonshot.cn/v1",
    model: "kimi-k2.5",
    protocols: ["chat", "responses"],
    preferred_protocol: "chat",
  },
  qwen: {
    vendor: "qwen",
    kind: "custom",
    name: "Qwen",
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
    protocols: ["chat", "responses"],
    preferred_protocol: "chat",
  },
  xai: {
    vendor: "xai",
    kind: "custom",
    name: "xAI",
    url: "https://api.x.ai/v1",
    model: "grok-4.7",
    protocols: ["chat", "responses"],
    preferred_protocol: "responses",
  },
  ollama: {
    vendor: "ollama",
    kind: "ollama",
    name: "Ollama",
    url: "http://127.0.0.1:11434/v1",
    model: "llama3.2",
    protocols: ["chat"],
    local: true,
  },
  vllm: {
    vendor: "vllm",
    kind: "vllm",
    name: "vLLM",
    url: "http://127.0.0.1:8000/v1",
    model: "",
    protocols: ["chat"],
    local: true,
  },
  openrouter: {
    vendor: "openrouter",
    kind: "custom",
    name: "OpenRouter",
    url: "https://openrouter.ai/api/v1",
    model: "openrouter/auto",
    protocols: ["chat", "responses"],
    preferred_protocol: "chat",
  },
  custom: {
    vendor: "custom",
    kind: "custom",
    name: "自定义兼容接口",
    url: "",
    model: "",
    protocols: ["chat", "responses"],
    preferred_protocol: "chat",
  },
};

export const PRESET_CATEGORIES = [
  {
    zh: "模型厂商 API",
    en: "Direct APIs",
    vendors: ["openai", "anthropic", "gemini", "deepseek", "kimi", "qwen", "xai"],
  },
  {
    zh: "本地与中转网关",
    en: "Local & Gateways",
    vendors: ["ollama", "vllm", "openrouter", "custom"],
  },
] as const;

export function getCredentialSession(): string {
  if (typeof window === "undefined") return "";
  const raw = (window as unknown as { sciStationCredentialSession?: unknown })
    .sciStationCredentialSession;
  return typeof raw === "string" ? raw : "";
}

export function generateProviderId(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

export function createDefaultModel(kind: string, model = "", preferredProtocol = ""): ProviderModelConfig {
  return {
    id: generateProviderId("model"),
    model,
    protocols: [],
    preferred_protocol: preferredProtocol || (kind === "custom" ? "chat" : ""),
    input_modalities: null,
    efforts: null,
  };
}

export function createProfileFromPreset(vendor: string): ProviderProfileConfig {
  const preset = PROVIDER_PRESETS[vendor] ?? PROVIDER_PRESETS.openai;
  return {
    id: generateProviderId("provider"),
    name: vendor === "custom" ? "" : preset.name,
    kind: preset.kind,
    base_url: preset.url,
    enabled: true,
    key_slots: preset.local ? [] : ["default"],
    models: [createDefaultModel(preset.kind, preset.model, preset.preferred_protocol ?? "")],
  };
}

function normalizeSnapshot(raw: Record<string, unknown>): ProviderConfigSnapshot {
  const profiles = Array.isArray(raw.profiles) ? (raw.profiles as ProviderProfileConfig[]) : [];
  const routes = Array.isArray(raw.routes) ? (raw.routes as ProviderRouteConfig[]) : [];
  const ext = (raw.external_magpie as Partial<ExternalMagpieConfig> | undefined) ?? {};
  const keyStatus = Array.isArray(raw.key_status) ? (raw.key_status as ProviderSlotStatus[]) : [];
  return {
    config: {
      version: 2,
      profiles: profiles.map((p) => ({
        ...p,
        key_slots: Array.isArray(p.key_slots) ? [...p.key_slots] : [],
        models: Array.isArray(p.models)
          ? p.models.map((m) => ({
              ...m,
              protocols: Array.isArray(m.protocols) ? [...m.protocols] : [],
              preferred_protocol: m.preferred_protocol || "",
              input_modalities: m.input_modalities ?? null,
              efforts: m.efforts ?? null,
            }))
          : [],
      })),
      routes: routes.map((r) => ({
        id: r.id,
        members: Array.isArray(r.members) ? [...r.members] : [],
      })),
      external_magpie: {
        enabled: ext.enabled === true,
        port: typeof ext.port === "number" && ext.port > 0 ? ext.port : 3425,
      },
    },
    revision: typeof raw.revision === "string" ? raw.revision : "",
    slots: keyStatus.map((s) => ({
      profile_id: s.profile_id,
      slot_id: s.slot_id,
      configured: s.configured === true,
      key_unavailable: s.key_unavailable === true,
    })),
  };
}

async function providerRequest<T>(session: string, payload?: unknown): Promise<T> {
  const response = await fetch("/api/settings/provider-profiles?version=2", {
    method: payload ? "POST" : "GET",
    headers: {
      "X-Sci-Station-Credential-Session": session,
      ...(payload ? { "Content-Type": "application/json" } : {}),
    },
    body: payload ? JSON.stringify(payload) : undefined,
    credentials: "same-origin",
  });
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text.trim()) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Ignore non-JSON body.
    }
  }
  if (!response.ok) {
    const msg =
      typeof parsed.error === "string" && parsed.error.trim()
        ? parsed.error
        : `HTTP ${response.status}`;
    throw new Error(msg);
  }
  return parsed as T;
}

export async function fetchProviderSnapshot(session: string): Promise<ProviderConfigSnapshot> {
  const raw = await providerRequest<Record<string, unknown>>(session);
  return normalizeSnapshot(raw);
}

export async function saveProviderConfig(
  session: string,
  config: ProviderConfigV2,
  expectedRevision: string
): Promise<ProviderConfigSnapshot> {
  const raw = await providerRequest<Record<string, unknown>>(session, {
    action: "save_config",
    config,
    expected_revision: expectedRevision,
  });
  return normalizeSnapshot(raw);
}

export async function setProviderKeySlot(
  session: string,
  profileId: string,
  slotId: string,
  baseUrl: string,
  key: string
): Promise<void> {
  await providerRequest(session, {
    action: "set_slot",
    id: profileId,
    slot_id: slotId,
    expected_base_url: baseUrl,
    key,
  });
}

export async function clearProviderKeySlot(
  session: string,
  profileId: string,
  slotId: string,
  baseUrl: string
): Promise<void> {
  await providerRequest(session, {
    action: "clear_slot",
    id: profileId,
    slot_id: slotId,
    expected_base_url: baseUrl,
  });
}

export async function testProviderConnection(
  session: string,
  payload: {
    model_id: string;
    id?: string;
    expected_revision?: string;
    expected_base_url?: string;
    slot_id?: string;
    provider?: ProviderProfileConfig;
    key?: string;
  }
): Promise<void> {
  await providerRequest(session, {
    action: "test_model",
    ...payload,
  });
}

export interface MagpieAgentStatus {
  connected?: boolean;
  registered?: boolean;
  agent?: string;
  message?: string;
  error?: string;
}

export function fetchMagpieAgentStatus(): Promise<MagpieAgentStatus> {
  return requestJSON<MagpieAgentStatus>("/api/studio/magpie-agent");
}

export function registerMagpieAgent(): Promise<MagpieAgentStatus> {
  return requestJSON<MagpieAgentStatus>("/api/studio/magpie-agent", {
    method: "POST",
    body: { action: "register" },
  });
}
