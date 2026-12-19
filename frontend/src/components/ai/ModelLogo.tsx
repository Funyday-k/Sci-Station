import { useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import { modelPickerGroups, type ModelMark } from "./model-picker-options";

type ModelLogoProps = {
  model: string;
  label?: string;
  source?: string;
  provider?: string;
  size?: number;
};

declare const __MODEL_MARKS__: string[];
const available = new Set(__MODEL_MARKS__);

const marks: Record<ModelMark, readonly [string, string?]> = {
  openai: ["openai-light.svg", "openai-dark.svg"],
  anthropic: ["anthropic-light.svg", "anthropic-dark.svg"],
  claude: ["claude.svg"],
  codex: ["codex-product.png"],
  google: ["gemini.png"],
  zai: ["zai-light.svg", "zai-dark.svg"],
  deepseek: ["deepseek.svg"],
  mistral: ["mistral.png"],
  spacexsi: ["spacexsi-light.svg", "spacexsi-dark.svg"],
};

export function BrandMark({ mark, size = 16 }: { mark?: ModelMark; size?: number }) {
  const [failed, setFailed] = useState<ModelMark>();
  if (!mark || failed === mark) return null;
  const [light, dark] = marks[mark];
  if (!available.has(light) || (dark && !available.has(dark))) return null;
  // The official OpenAI and SpaceX SVGs include generous whitespace. Keep
  // their original image data and aspect ratio within the shared icon slot.
  const scale = mark === "openai" || mark === "spacexsi" ? "scale-150" : "";
  return <span aria-hidden="true" style={{width: size, height: size}} className="shrink-0">
    <img className={cn("block size-full object-contain", scale, dark && "[[data-theme=dark]_&]:hidden")}
      alt="" src={`/static/model-brands/${light}`} onError={() => setFailed(mark)} />
    {dark && <img className={cn("hidden size-full object-contain [[data-theme=dark]_&]:block", scale)}
      alt="" src={`/static/model-brands/${dark}`} onError={() => setFailed(mark)} />}
  </span>;
}

export function ModelLogo({ model, label, source, provider, size }: ModelLogoProps) {
  const mark = useMemo(() => modelPickerGroups([{id: model || label || "", label: label || "", provider, source}], true)
    [0]?.items[0]?.mark, [model, label, provider, source]);
  return <BrandMark mark={mark} size={size} />;
}
