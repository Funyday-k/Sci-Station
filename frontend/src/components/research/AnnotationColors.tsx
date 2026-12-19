import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";

const colors = [
  ["#f4d670", "Yellow", "黄色"], ["#8dc8a3", "Green", "绿色"],
  ["#8dbde9", "Blue", "蓝色"], ["#e4a5ba", "Pink", "粉色"],
];
const inks = [
  ["#000000", "Black", "黑色"], ["#9c2635", "Red", "红色"],
  ["#164a8d", "Blue", "蓝色"], ["#24633a", "Green", "绿色"],
];

// Legacy records accept free-form color strings. Never forward those to
// CSS properties that can load resources, and preserve the raw value on edit.
export function annotationColor(raw?: string, text = false) {
  const value = raw?.trim().toLowerCase() ?? "";
  if (/^#[0-9a-f]{6}$/.test(value)) return value;
  const palette = text ? inks : colors;
  return (palette.find(([, name]) => name.toLowerCase() === value) ?? palette[0])[0];
}

export function AnnotationColors({en, color, text = false, onChange, disabled}: {
  en: boolean; color?: string; text?: boolean; onChange: (color: string) => void; disabled?: boolean;
}) {
  const selected = annotationColor(color, text);
  return <div role="group" aria-label={text ? en ? "Text color" : "文字颜色" : en ? "Mark color" : "标记颜色"}
    className="flex items-center">
    {(text ? inks : colors).map(([value, english, chinese]) =>
      <Button key={value} variant="ghost" size="icon" className="size-7" disabled={disabled}
        aria-pressed={selected === value} aria-label={en ? english : chinese} title={en ? english : chinese}
        onClick={() => onChange(value)}>
        <span className="grid size-4 place-items-center rounded-full border border-black/20" style={{backgroundColor: value}}>
          {selected === value && <Check size={12} strokeWidth={3} className={text ? "text-white" : "text-black"} />}
        </span>
      </Button>)}
  </div>;
}
