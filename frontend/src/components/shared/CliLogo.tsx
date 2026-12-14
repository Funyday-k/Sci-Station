import { useState } from "react";
import { Terminal } from "lucide-react";
import { cn } from "@/lib/cn";

// Keep the source marks in sync with web/static/modules/shared/ui-icons.js.
const sourceMarks: Readonly<Record<string, string>> = {
  codex: "/static/codex-avatar.svg",
  cursor: "/static/cursor-avatar.svg",
  antigravity: "/static/cli-antigravity.svg",
  claude: "/static/cli-claude.svg",
  anthropic: "/static/cli-claude.svg",
  gemini: "/static/cli-gemini.svg",
  google: "/static/cli-gemini.svg",
  openai: "/static/cli-openai.svg",
  magpie: "/static/magpie-avatar.svg",
  copilot: "/static/cli-copilot.svg",
  github: "/static/cli-copilot.svg",
  opencode: "/static/cli-opencode.svg",
  qwen: "/static/cli-qwen.svg",
  alibaba: "/static/cli-qwen.svg",
  aider: "/static/cli-aider.svg",
  kimi: "/static/cli-kimi.svg",
  moonshot: "/static/cli-kimi.svg",
  pi: "/static/cli-pi.svg",
  amp: "/static/cli-amp.svg",
  droid: "/static/cli-droid.svg",
};

export function resolveCliLogoSrc(name: string): string | null {
  const normalized = name.trim().toLowerCase();
  if (Object.hasOwn(sourceMarks, normalized)) return sourceMarks[normalized];

  const words = normalized.split(/[^a-z0-9]+/);
  const alias = Object.keys(sourceMarks).find((key) =>
    key.length <= 3 ? words.includes(key) : normalized.includes(key)
  );
  return alias ? sourceMarks[alias] : null;
}

export function CliLogo({ name, size = 20, className }: {
  name: string;
  size?: number;
  className?: string;
}) {
  const src = resolveCliLogoSrc(name);
  const [failedSrc, setFailedSrc] = useState<string>();

  return (
    <span className={cn(
      "h-8 w-8 rounded-[8px] border border-line bg-subtle flex items-center justify-center shrink-0",
      className
    )} aria-hidden="true">
      {src && src !== failedSrc
        ? <img src={src} width={size} height={size} alt="" className="object-contain" onError={() => setFailedSrc(src)} />
        : <Terminal size={size} className="text-ink-muted" strokeWidth={1.65} />}
    </span>
  );
}
