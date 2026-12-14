import { useState } from "react";
import { Box } from "lucide-react";
import { resolveCliLogoSrc } from "@/components/shared/CliLogo";

type ModelLogoProps = {
  model: string;
  label?: string;
  source?: string;
  provider?: string;
  size?: number;
};

// Additional local marks from web/static/modules/shared/provider-logos.js.
const providers = new Map([
  ["deepseek", "/static/provider-deepseek.svg"],
  ["xai", "/static/provider-xai.svg"],
  ["ollama", "/static/provider-ollama.svg"],
  ["openrouter", "/static/provider-openrouter.svg"],
  ["vllm", "/static/provider-vllm.svg"],
]);

function vendorLogo(value?: string) {
  const vendor = value?.trim().toLowerCase();
  if (!vendor) return null;
  // The CLI resolver accepts free-text display names. Avoid inferring providers
  // from arbitrary gateway slugs such as "custom-openai-compatible".
  if (providers.has(vendor)) return providers.get(vendor);
  return /^(?:openai|anthropic|claude|google|gemini|qwen|alibaba|kimi|moonshot|copilot|codex|cursor|magpie|antigravity|opencode|aider|amp|pi|droid)$/.test(vendor)
    ? resolveCliLogoSrc(vendor) : null;
}

// Gateways can carry several unrelated families. Prefer the actual model over its route.
function familyLogo(value: string) {
  const name = value.toLowerCase();
  if (/\b(?:gpt|chatgpt|o[134])(?:\d|\b|_)/.test(name)) return vendorLogo("openai");
  if (/\bgrok(?:\d|\b|_)/.test(name)) return vendorLogo("xai");
  const family = /\b(claude|gemini|kimi|qwen|deepseek)(?:\d|\b|_)/.exec(name);
  return family && vendorLogo(family[1]);
}

export function ModelLogo({ model, label, source, provider, size = 16 }: ModelLogoProps) {
  const [failed, setFailed] = useState<string>();
  const id = model.split("/").at(-1) || "";
  const src = familyLogo(id) || familyLogo(label || "") || vendorLogo(provider) ||
    vendorLogo(source) || vendorLogo(id) || vendorLogo(model.split("/")[0]);
  return src && failed !== src
    ? <img src={src} width={size} height={size} alt="" aria-hidden="true" className="shrink-0 object-contain"
        onError={() => setFailed(src)} />
    : <Box size={size} aria-hidden="true" className="shrink-0 text-ink-muted" />;
}
