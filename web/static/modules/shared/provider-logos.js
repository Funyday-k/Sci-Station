const logos = new Map([
  ["openai", "cli-openai.svg"],
  ["anthropic", "cli-claude.svg"],
  ["gemini", "cli-gemini.svg"],
  ["deepseek", "provider-deepseek.svg"],
  ["kimi", "cli-kimi.svg"],
  ["qwen", "cli-qwen.svg"],
  ["xai", "provider-xai.svg"],
  ["ollama", "provider-ollama.svg"],
  ["vllm", "provider-vllm.svg"],
  ["openrouter", "provider-openrouter.svg"],
  ["magpie", "magpie-avatar.svg"],
  ["custom", "provider-custom.svg"],
]);

export function providerLogoURL(vendor) {
  return "/static/" + (logos.get(vendor) || logos.get("custom"));
}
