import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { defaultDisplay, displayValue, fieldName, sortRules, withRules, type Column, type Display, type Field, type PaperRow } from "./libraryDisplay";
import { useReorder } from "./useReorder";
import { FittedTags } from "./FittedTags";
import { PaperRowMenu, type PaperRowAction } from "./PaperRowMenu";

interface GridProps {
  en: boolean;
  rows: PaperRow[];
  display: Display;
  onDisplay: (next: Display) => void;
  batch: boolean;
  selected: Set<string>;
  onSelect: (ids: Set<string>) => void;
  active: string;
  onInspect: (id: string, open: boolean, clientX?: number) => void;
  onOpen: (id: string) => void;
  onStartBatch: (id: string) => void;
  onPaperAction?: (action: PaperRowAction, id: string) => void;
  busy: boolean;
}

const defaults = new Map(defaultDisplay().columns.map(c => [c.id, c.width]));
const minWidth = 64;
const maxWidth = 960;
const clamp = (width: number) => Math.min(maxWidth, Math.max(minWidth, Math.round(width)));

interface SizedTableProps extends Pick<GridProps, "en" | "display" | "onDisplay"> {
  columns: Column[];
  selectAll: ReactNode;
  children: ReactNode;
}

function SizedTable({ columns, en, display, onDisplay, selectAll, children }: SizedTableProps) {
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

  // Allocate the title from *default* widths. Dragging another column must not
  // shrink the title by the same amount and leave the pointer's boundary stuck.
  const pickWidth = selectAll ? 40 : 0;
  const defaultTotal = columns.reduce((total, c) => total + defaults.get(c.id)!, pickWidth);
  // An unfixed Tags column shares spare space with Title. Keep the division
  // independent of which boundary is being dragged so the pointer never jumps.
  const extra = Math.max(0, available - defaultTotal);
  const share = columns.some(c => c.id === "tags") ? Math.round(extra / 2) : 0;
  const widths = columns.map(c => {
    if (preview?.id === c.id) return preview.width;
    if (c.fixed) return c.width;
    if (c.id === "tags") return clamp(c.width + share);
    return c.id === "title" ? clamp(c.width + extra - share) : c.width;
  });
  const last = columns.length - 1;
  const flexible = !columns[last].fixed && preview?.id !== columns[last].id;
  const preceding = widths.slice(0, last).reduce((n, width) => n + width, pickWidth);
  const lastWidth = flexible ? clamp(available - preceding) : widths[last];
  const total = preceding + lastWidth;
  // Cap the automatic last column at the same maximum used by its drag handle.
  const fill = flexible && lastWidth < maxWidth;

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
      style={{ minWidth: total, width: fill ? "100%" : total, fontSize: "calc(var(--library-font, 16px) - 1px)" }}>
      <colgroup>
        {selectAll && <col style={{ width: pickWidth }} />}
        {columns.map(({ id }, i) => <col key={id} style={{ width: i !== last ? widths[i] : fill ? undefined : lastWidth }} />)}
      </colgroup>
      <thead className="sticky top-0 z-10 bg-subtle text-ink-muted">
        <tr>
          {selectAll}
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
                  !selectAll && !i && "pl-4", rule && "text-ink-strong")}
                style={{ height: 35, fontSize: "max(13px, calc(var(--library-font, 16px) - 2px))" }}>
                <span className="truncate">{name}</span>
                {rule && <SortIcon size={14} aria-hidden="true" className="shrink-0 text-accent" />}
              </Button>
              <span role="separator" aria-controls={tableId} aria-orientation="vertical" tabIndex={0}
                aria-label={en ? `Resize ${name}` : `调整${name}列宽`}
                aria-valuemin={minWidth} aria-valuenow={i === last ? lastWidth : widths[i]} aria-valuemax={maxWidth}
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
                }} />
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

export function PaperGrid({ en, rows, display, onDisplay, batch, selected, onSelect,
  active, onInspect, onOpen, onStartBatch, onPaperAction, busy }: GridProps) {
  const columns = useMemo(() => display.columns.filter(c => c.visible), [display.columns]);
  const activeRow = useRef<HTMLTableRowElement>(null);
  const checked = batch ? rows.filter(({ paper }) => selected.has(paper.id)).length : 0;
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

  function toggle(id: string) {
    if (busy) return;
    const next = new Set(rows.filter(row => selected.has(row.paper.id)).map(row => row.paper.id));
    if (!next.delete(id)) next.add(id);
    onSelect(next);
  }

  const selectAll = batch && <th scope="col" className="border-b border-line text-center">
    <input type="checkbox" data-checkbox-role="selection" disabled={busy || !rows.length}
      aria-label={en ? "Select all visible papers" : "全选可见文献"}
      checked={!!rows.length && checked === rows.length}
      ref={el => { if (el) el.indeterminate = checked > 0 && checked < rows.length; }}
      onChange={event => onSelect(new Set(event.target.checked ? rows.map(row => row.paper.id) : []))} />
  </th>;

  return <SizedTable columns={columns} en={en} display={display} onDisplay={onDisplay} selectAll={selectAll}>
    <PaperRowMenu rows={rows} en={en} disabled={batch || busy} onOpen={onOpen} onAction={onPaperAction}>
      {rows.map((row, index) => {
        const { id } = row.paper;
        const inspected = current === id;
        const highlighted = batch ? selected.has(id) : inspected;
        return <tr key={id} data-paper-id={id} aria-haspopup={batch || busy ? undefined : "menu"} ref={inspected ? activeRow : null} tabIndex={inspected ? 0 : -1}
          aria-selected={highlighted}
          style={{ height: `calc(${rowHeight}px + max(0px, var(--library-font, 16px) - 16px))` }}
          className={cn("cursor-pointer hover:bg-subtle focus-visible:-outline-offset-2",
            highlighted && "bg-accent-soft hover:bg-accent-soft [&>td:first-child]:shadow-[inset_3px_0_var(--accent)]")}
          onClick={event => {
            if (busy) return;
            if (batch) toggle(id);
            else if (event.metaKey || event.ctrlKey) onStartBatch(id);
            else onInspect(id, true, event.clientX);
          }}
          onDoubleClick={event => {
            if (!batch && !busy && !event.metaKey && !event.ctrlKey) onOpen(id);
          }}
          onKeyDown={event => {
            if (event.currentTarget !== event.target || event.ctrlKey || event.metaKey || event.altKey ||
              event.nativeEvent.isComposing || busy) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              if (batch) toggle(id);
              else if (event.key === "Enter") onOpen(id);
              else onInspect(id, true);
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const direction = event.key === "ArrowDown" ? 1 : -1;
              const next = rows[index + direction];
              if (!next) return;
              if (!batch) onInspect(next.paper.id, false);
              const sibling = direction > 0 ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
              if (sibling instanceof HTMLElement) sibling.focus({ preventScroll: !batch });
            }
          }}>
          {batch && <td className="border-b border-line text-center" onClick={e => e.stopPropagation()}>
            <input type="checkbox" data-checkbox-role="selection" checked={selected.has(id)} disabled={busy}
              aria-label={row.values.title} onChange={() => toggle(id)} />
          </td>}
          <PaperCells row={row} columns={columns} en={en} />
        </tr>;
      })}
    </PaperRowMenu>
  </SizedTable>;
}
