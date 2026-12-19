import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { defaultDisplay, displayValue, fieldName, sortRules, withRules, type Column, type Display, type Field, type PaperRow } from "./libraryDisplay";
import { useReorder } from "./useReorder";
import { FittedTags } from "./FittedTags";
import { PaperRowMenu, type PaperRowAction } from "./PaperRowMenu";
import type { ResearchPaper } from "@/bridge/research-api";

export interface RowSelection {
  extend: boolean;
  toggle: boolean;
  showDetails: boolean;
  clientX?: number;
}

interface GridProps {
  en: boolean;
  rows: PaperRow[];
  display: Display;
  onDisplay: (next: Display) => void;
  selected: ReadonlySet<string>;
  active: string;
  onSelect: (id: string, selection: RowSelection) => void;
  onContextTarget: (id: string) => void;
  onOpen: (id: string) => void;
  onPaperAction: (action: PaperRowAction, records: ResearchPaper[]) => void;
  busy: boolean;
}

const defaults = new Map(defaultDisplay().columns.map(c => [c.id, c.width]));
const minWidth = 64;
const maxWidth = 960;
const clamp = (width: number) => Math.min(maxWidth, Math.max(minWidth, Math.round(width)));

interface SizedTableProps extends Pick<GridProps, "en" | "display" | "onDisplay"> {
  columns: Column[];
  children: ReactNode;
}

function SizedTable({ columns, en, display, onDisplay, children }: SizedTableProps) {
  const tableId = useId();
  const rules = sortRules(display);
  const { bind, dragging, target } = useReorder(columns.map(c => c.id), order => {
    let pos = 0;
    const byId = new Map(columns.map(c => [c.id, c]));
    onDisplay({ ...display, columns: display.columns.map(c => c.visible ? byId.get(order[pos++])! : c) });
  }, "x");
  const container = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  const [preview, setPreview] = useState<{ id: Field; width: number } | null>(null);
  const drag = useRef<{ pointer: number; start: number; width: number; next: number } | null>(null);
  useLayoutEffect(() => {
    const viewport = container.current!;
    const measure = () => setAvailable(viewport.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  // The outer edge follows the viewport. Only internal boundaries have
  // persisted widths; an old width takes effect again if its column is moved inward.
  const defaultTotal = columns.reduce((total, c) => total + defaults.get(c.id)!, 0);
  const extra = Math.max(0, available - defaultTotal);
  const last = columns.length - 1;
  const share = columns.slice(0, last).some(c => c.id === "tags") ? Math.round(extra / 2) : 0;
  const widths = columns.slice(0, last).map(c => {
    if (preview?.id === c.id) return preview.width;
    if (c.fixed) return c.width;
    if (c.id === "tags") return clamp(c.width + share);
    return c.id === "title" ? clamp(c.width + extra - share) : c.width;
  });
  // At compact project widths, reserve room for the trailing column before
  // resorting to horizontal scrolling. An explicit user width always wins.
  if (available > 0 && available < defaultTotal) {
    let remaining = defaultTotal - available;
    const flexible = [["title", 148], ["authors", 96], ["venue", 104]] as const;
    for (const [field, floor] of flexible) {
      const i = columns.findIndex(column => column.id === field);
      if (i < 0 || i >= last || columns[i].fixed || preview?.id === field) continue;
      const reduction = Math.min(remaining, Math.max(0, widths[i] - floor));
      widths[i] -= reduction;
      remaining -= reduction;
    }
  }
  const minimum = widths.reduce((total, width) => total + width, minWidth);

  function resize(id: Field, width?: number) {
    onDisplay({
      ...display,
      columns: display.columns.map(c => c.id !== id ? c : {
        ...c, fixed: width !== undefined, width: width === undefined ? defaults.get(id)! : clamp(width),
      }),
    });
  }

  function finish(pointer: number, id: Field, commit: boolean) {
    const pending = drag.current;
    if (!pending || pointer !== pending.pointer) return;
    drag.current = null;
    setPreview(null);
    if (commit && pending.next !== pending.width) resize(id, pending.next);
  }

  return <div data-reorder-scroll ref={container} className="relative h-full min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain">
    <table id={tableId} aria-label={en ? "Papers" : "论文列表"}
      className="table-fixed border-separate border-spacing-0 text-left leading-snug tabular-nums"
      style={{ minWidth: minimum, width: "100%", fontSize: "calc(var(--library-font, 16px) - 1px)" }}>
      <colgroup>
        {columns.map(({ id }, i) => <col key={id} style={{ width: widths[i] }} />)}
      </colgroup>
      <thead className="sticky top-0 z-10 bg-subtle text-ink-muted">
        <tr>
          {columns.map(({ id, label }, i) => {
            const name = label.trim() || fieldName(id, en);
            const index = rules.findIndex(rule => rule.id === id);
            const rule = rules[index];
            const SortIcon = rule?.ascending ? ArrowUp : ArrowDown;
            const mark = dragging && target === id && dragging !== id;
            const order = rule && (en ? "Sort " + (index + 1) + (rule.ascending ? ", ascending" : ", descending")
              : "第 " + (index + 1) + " 级" + (rule.ascending ? "升序" : "降序"));
            return <th key={id} scope="col" data-reorder-item={id}
              className={cn("relative border-b border-line", dragging === id && "opacity-60", mark && "bg-accent-soft")}
              aria-sort={index === 0 ? rule.ascending ? "ascending" : "descending" : undefined}>
              <Button variant="ghost" {...bind(id)} title={name} aria-description={order || undefined} aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
                onClick={() => onDisplay(withRules(display, [{ id, ascending: !rule?.ascending }]))}
                className={cn("w-full touch-none cursor-grab justify-start gap-1 rounded-none px-2 pr-3 select-none active:cursor-grabbing",
                  !i && "pl-4", rule && "text-ink-strong")}
                style={{ height: 35, fontSize: "max(13px, calc(var(--library-font, 16px) - 2px))" }}>
                <span className="truncate">{name}</span>
                {rule && <SortIcon size={14} aria-hidden="true" className="shrink-0 text-accent" />}
              </Button>
              {i < last && <span role="separator" aria-controls={tableId} aria-orientation="vertical" tabIndex={0}
                aria-label={en ? `Resize ${name}` : `调整${name}列宽`}
                aria-valuemin={minWidth} aria-valuenow={widths[i]} aria-valuemax={maxWidth}
                title={en ? "Drag or use arrow keys to resize. Double-click to reset." : "拖动或按左右键调整列宽，双击恢复"}
                className={cn("absolute inset-y-0 right-0 grid w-2.5 touch-none cursor-col-resize place-items-center select-none",
                  "after:h-1/2 after:w-px after:bg-control-line hover:after:bg-accent focus-visible:after:bg-accent",
                  "active:after:h-full active:after:bg-accent")}
                onPointerDown={event => {
                  if (event.button !== 0 || event.isPrimary === false || drag.current) return;
                  event.preventDefault();
                  event.currentTarget.focus({ preventScroll: true });
                  event.currentTarget.setPointerCapture(event.pointerId);
                  const width = event.currentTarget.parentElement?.offsetWidth || widths[i];
                  drag.current = { pointer: event.pointerId, start: event.clientX, width, next: width };
                }}
                onPointerMove={event => {
                  const pending = drag.current;
                  if (!pending || pending.pointer !== event.pointerId) return;
                  pending.next = clamp(pending.width + event.clientX - pending.start);
                  setPreview({ id, width: pending.next });
                }}
                onPointerUp={event => finish(event.pointerId, id, true)}
                onLostPointerCapture={event => finish(event.pointerId, id, false)}
                onPointerCancel={event => finish(event.pointerId, id, false)}
                onDoubleClick={() => resize(id)}
                onKeyDown={event => {
                  if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
                  const step = event.shiftKey ? 1 : 8;
                  const width = event.currentTarget.parentElement?.offsetWidth || widths[i];
                  switch (event.key) {
                    case "ArrowLeft": resize(id, width - step); break;
                    case "ArrowRight": resize(id, width + step); break;
                    case "Home": resize(id, minWidth); break;
                    case "End": resize(id, maxWidth); break;
                    case "Enter": resize(id); break;
                    default: return;
                  }
                  event.preventDefault();
                }} />}
            </th>;
          })}
        </tr>
      </thead>
      {children}
    </table>
  </div>;
}

const PaperCells = memo(function PaperCells({ row, columns, en }: { row: PaperRow; columns: Column[]; en: boolean }) {
  return columns.map(({ id }) => {
    const value = displayValue(row, id, en);
    const tags = id === "tags" && row.paper.tags;
    return <td key={id} className={cn("overflow-hidden border-b border-line px-2 first:pl-4",
      id === "title" ? "font-medium text-ink-strong" : "text-ink-muted")}
      style={id === "title" ? { fontSize: "var(--library-font, 16px)" } : undefined}>
      {tags && tags.length ? <FittedTags tags={tags} title={value} /> : <span className="block truncate" title={value}>{value}</span>}
    </td>;
  });
});

export function PaperGrid({ en, rows, display, onDisplay, selected, active, onSelect,
  onContextTarget, onOpen, onPaperAction, busy }: GridProps) {
  const columns = useMemo(() => display.columns.filter(c => c.visible), [display.columns]);
  const activeRow = useRef<HTMLTableRowElement>(null);
  const rowHeight = { compact: 36, standard: 42, relaxed: 48 }[display.density];
  const current = rows.some(row => row.paper.id === active) ? active : rows[0]?.paper.id;

  // Scroll only the list and only enough to reveal the newly inspected row.
  useLayoutEffect(() => {
    const row = activeRow.current;
    if (!row) return;
    const table = row.closest("table")!;
    const viewport = table.parentElement!;
    const bounds = row.getBoundingClientRect();
    const top = table.tHead!.getBoundingClientRect().bottom;
    const bottom = viewport.getBoundingClientRect().top + viewport.clientHeight;
    if (bounds.bottom > bottom) viewport.scrollTop += bounds.bottom - bottom;
    else if (bounds.top < top) viewport.scrollTop -= top - bounds.top;
  }, [current]);

  return <SizedTable columns={columns} en={en} display={display} onDisplay={onDisplay}>
    <PaperRowMenu rows={rows} en={en} disabled={busy} selected={selected} onTarget={onContextTarget}
      onOpen={onOpen} onAction={onPaperAction}>
      {rows.map((row, index) => {
        const { id } = row.paper;
        const focused = current === id;
        const highlighted = selected.has(id);
        return <tr key={id} data-paper-id={id} aria-haspopup={busy ? undefined : "menu"} ref={focused ? activeRow : null}
          tabIndex={focused ? 0 : -1} aria-selected={highlighted}
          style={{ height: `calc(${rowHeight}px + max(0px, var(--library-font, 16px) - 16px))` }}
          className={cn("cursor-pointer select-none hover:bg-subtle focus-visible:-outline-offset-2",
            highlighted && "bg-accent-soft hover:bg-accent-soft [&>td:first-child]:shadow-[inset_3px_0_var(--accent)]")}
          onClick={event => {
            // macOS Ctrl+click is a native context-menu gesture.
            if (busy || (event.ctrlKey && /Mac/i.test(navigator.platform))) return;
            const toggle = event.metaKey || event.ctrlKey;
            event.currentTarget.focus({ preventScroll: true });
            onSelect(id, { extend: event.shiftKey, toggle, showDetails: !toggle && !event.shiftKey, clientX: event.clientX });
          }}
          onDoubleClick={event => {
            if (!busy && !event.metaKey && !event.ctrlKey && !event.shiftKey) onOpen(id);
          }}
          onKeyDown={event => {
            if (event.currentTarget !== event.target || event.altKey || event.nativeEvent.isComposing || busy) return;
            const toggle = event.ctrlKey || event.metaKey;
            if (event.key === "Enter" && !toggle && !event.shiftKey) {
              event.preventDefault();
              onOpen(id);
            } else if (event.key === " ") {
              event.preventDefault();
              onSelect(id, { extend: event.shiftKey, toggle, showDetails: !toggle && !event.shiftKey });
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              const direction = event.key === "ArrowDown" ? 1 : -1;
              const next = rows[index + direction];
              if (!next) return;
              event.preventDefault();
              if (!toggle || event.shiftKey) onSelect(next.paper.id, { extend: event.shiftKey, toggle, showDetails: false });
              const sibling = direction > 0 ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
              if (sibling instanceof HTMLElement) sibling.focus({ preventScroll: !toggle || event.shiftKey });
            }
          }}>
          <PaperCells row={row} columns={columns} en={en} />
        </tr>;
      })}
    </PaperRowMenu>
  </SizedTable>;
}
