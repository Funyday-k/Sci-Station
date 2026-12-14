import { useRef } from "react";
import { cn } from "@/lib/cn";

interface DividerProps {
  controls: string;
  label: string;
  horizontal?: boolean;
  reverse?: boolean;
  value: number;
  min: number;
  max: number;
  initial: number;
  onResize: (pixels: number) => void;
  className?: string;
}

// Make the hit area substantially wider than the visible hairline. Capture on
// the separator itself so a drag can continue across other scroll containers.
export function PaneDivider({ label, controls, horizontal, reverse, min, max, initial, value, onResize, className }: DividerProps) {
  const drag = useRef<{ at: number; size: number; id: number } | null>(null);
  const direction = reverse ? -1 : 1;
  function resize(size: number) {
    onResize(Math.round(Math.max(min, Math.min(max, size))));
  }
  function stop() { drag.current = null; }
  return <div role="separator" tabIndex={0} aria-label={label} aria-controls={controls}
    aria-orientation={horizontal ? "horizontal" : "vertical"}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={value + " px"}
    title={label}
    className={cn("group relative z-10 grid shrink-0 touch-none place-items-center select-none",
      horizontal ? "h-2 w-full cursor-row-resize" : "h-full w-2 cursor-col-resize", className)}
    onDoubleClick={() => resize(initial)}
    onPointerDown={e => {
      if (e.button !== 0 || e.isPrimary === false) return;
      e.preventDefault();
      e.currentTarget.focus({ preventScroll: true });
      drag.current = { at: horizontal ? e.clientY : e.clientX, size: value, id: e.pointerId };
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }}
    onPointerMove={e => {
      const start = drag.current;
      if (start && start.id === e.pointerId) resize(start.size + direction * ((horizontal ? e.clientY : e.clientX) - start.at));
    }}
    onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}
    onKeyDown={e => {
      const prev = horizontal ? "ArrowUp" : "ArrowLeft";
      const next = horizontal ? "ArrowDown" : "ArrowRight";
      if (e.key === prev || e.key === next) resize(value + direction * (e.key === prev ? -1 : 1) * (e.shiftKey ? 1 : 8));
      else if (e.key === "Home") resize(min);
      else if (e.key === "End") resize(max);
      else if (e.key === "Enter") resize(initial);
      else return;
      e.preventDefault();
    }}>
    <span aria-hidden="true" className={cn("absolute bg-line group-hover:bg-accent group-focus-visible:bg-accent group-active:bg-accent",
      horizontal ? "h-px w-full" : "h-full w-px")} />
    <span aria-hidden="true" className={cn("relative rounded-full bg-button-line group-hover:bg-accent group-focus-visible:bg-accent group-active:bg-accent",
      horizontal ? "h-[3px] w-8" : "h-9 w-[3px]")} />
  </div>;
}
