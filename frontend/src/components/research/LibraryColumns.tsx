import { useMemo, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { ArrowDown, ArrowUp, Menu, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import { defaultDisplay, fieldName, setDirection, sortRules, withRules, type Column, type Display } from "./libraryDisplay";
import { useReorder } from "./useReorder";

interface ColumnProps {
  anchor?: HTMLElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  en: boolean;
  display: Display;
  onChange: (next: Display) => void;
}

export function LibraryColumns({ en, display, onChange, open, onOpenChange, anchor }: ColumnProps) {
  const [active, setActive] = useState(false);
  // Keep the popup in place even if the user hides the column that opened it.
  const position = useMemo(() => {
    if (!anchor) return;
    const initial = anchor.getBoundingClientRect();
    const row = anchor.parentElement;
    return {
      getBoundingClientRect: () => initial,
      restoreFocus: () => (anchor.isConnected ? anchor : row)?.querySelector("button") ?? null,
    };
  }, [anchor]);
  const { columns, density } = display;
  const rules = sortRules(display);
  const visibleCount = columns.filter(c => c.visible).length;
  function change(column: Column, patch: Partial<Column>) {
    const next = { ...display, columns: columns.map(c => c.id === column.id ? { ...c, ...patch } : c) };
    onChange(patch.visible === false ? withRules(next, rules.filter(rule => rule.id !== column.id)) : next);
  }
  const { bind, dragging, target } = useReorder(columns.map(c => c.id), order => {
    const byId = new Map(columns.map(c => [c.id, c]));
    onChange({ ...display, columns: order.map(id => byId.get(id)!) });
  }, "y");
  const label = en ? "Choose columns" : "选择列";
  return <Popover.Root open={open ?? active} onOpenChange={onOpenChange ?? setActive}>
    {!anchor && <Popover.Trigger render={<Button variant="ghost" />}>
      <SlidersHorizontal size={14} aria-hidden="true" />{label}
    </Popover.Trigger>}
    {(open ?? active) && <Popover.Portal>
      <Popover.Positioner anchor={position} side={anchor ? "bottom" : "top"} align={anchor ? "start" : "end"}
        collisionAvoidance={anchor ? { side: "none", align: "shift" } : undefined}
        collisionPadding={8} sideOffset={4} className="z-40">
        <Popover.Popup finalFocus={position?.restoreFocus}
          className="flex max-h-[min(560px,var(--available-height))] w-[min(340px,calc(100vw-16px))] flex-col rounded-[10px] border border-line bg-elevated text-sm text-ink shadow-lg">
          <div className="shrink-0 border-b border-line px-3 pt-2 pb-2.5">
            <div className="flex items-center justify-between">
              <Popover.Title className="font-semibold text-ink-strong">{label}</Popover.Title>
              <Popover.Close render={<Button variant="ghost" size="icon" />} aria-label={en ? "Close" : "关闭"}><X size={15} /></Popover.Close>
            </div>
            <p className="text-xs text-ink-muted">{en ? "Up to 3 levels. Click an active arrow to remove it." : "最多三级排序，再点已选箭头取消该级。"}</p>
          </div>
          <div data-reorder-scroll className="min-h-0 divide-y divide-line overflow-y-auto overscroll-contain px-2">
            {columns.map(column => {
              const id = column.id;
              const name = fieldName(id, en);
              const index = rules.findIndex(rule => rule.id === id);
              const full = index === -1 && rules.length >= 3;
              const handle = en ? "Drag to reorder " + name : "拖动调整顺序 · " + name;
              return <div key={id} data-reorder-item={id} className={cn("flex items-center gap-1 py-1.5",
                dragging === id && "opacity-60", target === id && "bg-accent-soft")}>
                <Button {...bind(id)} variant="ghost" size="icon" title={handle} aria-label={handle} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                  className="size-7 shrink-0 touch-none cursor-grab select-none active:cursor-grabbing"><Menu size={16} /></Button>
                <Switch checked={column.visible} aria-label={name} disabled={column.visible && visibleCount === 1}
                  onCheckedChange={visible => change(column, { visible })} />
                <input value={column.label} placeholder={name} title={name} maxLength={48}
                  aria-label={en ? "Label for " + name : name + "列名"}
                  className="min-w-0 flex-1 rounded border border-transparent px-1.5 py-1 text-ink placeholder:text-ink hover:border-line focus:border-line"
                  onChange={event => change(column, { label: event.target.value })} />
                <span className="w-4 text-center text-xs font-semibold text-accent tabular-nums">{index >= 0 && index + 1}</span>
                {[true, false].map(asc => {
                  const selected = rules[index]?.ascending === asc;
                  const direction = en ? name + (asc ? " ascending" : " descending") : name + (asc ? "升序" : "降序");
                  const Icon = asc ? ArrowUp : ArrowDown;
                  return <Button key={String(asc)} variant="ghost" size="icon" disabled={full || !column.visible}
                    title={direction} aria-label={direction} aria-pressed={selected}
                    className="size-7 shrink-0 aria-pressed:bg-accent-soft aria-pressed:text-accent"
                    onClick={() => onChange(setDirection(display, id, asc))}><Icon size={16} /></Button>;
                })}
              </div>;
            })}
          </div>
          <div className="flex shrink-0 items-center justify-between border-t border-line px-3 py-2">
            <span className="text-xs text-ink-muted tabular-nums" aria-live="polite">{en ? "Sort levels" : "排序层级"} {rules.length} / 3</span>
            <Button size="sm" variant="ghost" onClick={() => onChange({ ...defaultDisplay(), density })}>{en ? "Restore defaults" : "恢复默认"}</Button>
          </div>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>}
  </Popover.Root>;
}
