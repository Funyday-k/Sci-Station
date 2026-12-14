import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PaneDivider } from "@/components/layout/PaneDivider";
import { RoundtableIcon } from "./RoundtableIcon";

export function ConversationSplit({ children, discussion, selected, onSelect, en }: {
  children: ReactNode;
  discussion?: ReactNode;
  selected: "chat" | "group";
  onSelect: (side: "chat" | "group") => void;
  en: boolean;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [ratio, setRatio] = useState(0.5);
  useLayoutEffect(() => {
    const element = frame.current!;
    const measure = () => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const narrow = width > 0 && width < 740;
  const inner = (width || 1000) - 8;
  const half = Math.round(inner / 2);
  const left = Math.max(344, Math.min(inner - 344, Math.round(inner * ratio)));
  return <div className="flex h-full min-h-0 flex-col" ref={frame}>
    {discussion && narrow && <div className="flex justify-center gap-3 border-b border-line p-1.5 text-sm">
      {(["chat", "group"] as const).map(side => <button key={side} type="button" aria-pressed={selected === side}
        className="flex items-center gap-1.5 rounded-lg px-3 py-1 text-ink aria-pressed:bg-subtle aria-pressed:font-medium"
        onClick={() => onSelect(side)}>
        {side === "chat" ? (en ? "Conversation" : "对话") : <><RoundtableIcon />{en ? "Roundtable" : "圆桌"}</>}
      </button>)}
    </div>}
    <div className="flex min-h-0 flex-1">
      <div id="organizer-chat" className="flex min-w-0 flex-col bg-canvas"
        style={{ display: discussion && narrow && selected === "group" ? "none" : undefined,
          flex: discussion && !narrow && width ? `0 0 ${left}px` : "1 1 0%" }}>
        {children}
      </div>
      {discussion && !narrow && <PaneDivider controls="organizer-chat" min={344} max={inner - 344} initial={half}
        value={left} onResize={pixels => setRatio(pixels === half ? 0.5 : pixels / inner)}
        label={en ? "Resize conversations" : "调整对话宽度"} />}
      {discussion && <div className="flex min-w-0 flex-1" style={{ display: narrow && selected === "chat" ? "none" : undefined }}>
        {discussion}
      </div>}
    </div>
  </div>;
}
