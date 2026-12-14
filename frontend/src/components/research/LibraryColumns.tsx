import { useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { ChevronDown, ChevronUp, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { defaultDisplay, fieldName, type Column, type Display } from "./libraryDisplay";

interface ColumnProps {
  en: boolean;
  display: Display;
  onChange: (next: Display) => void;
}

export function LibraryColumns({ en, display, onChange }: ColumnProps) {
  const { columns, density } = display;
  const visibleCount = columns.filter(c => c.visible).length;
  function change(column: Column, patch: Partial<Column>) {
    onChange({
      ...display,
      columns: columns.map(c => c.id === column.id ? { ...c, ...patch } : c),
      sort: patch.visible === false && column.id === display.sort ? null : display.sort,
    });
  }

  function move(index: number, delta: number) {
    const next = [...columns];
    next.splice(index + delta, 0, ...next.splice(index, 1));
    onChange({ ...display, columns: next });
  }

  return <Popover.Root>
    <Popover.Trigger render={<Button />}>
      <SlidersHorizontal size={14} aria-hidden="true" />{en ? "Display" : "列表显示"}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner side="bottom" align="end" sideOffset={6} className="z-30">
        <Popover.Popup className="flex max-h-[min(70vh,var(--available-height))] w-[min(420px,calc(100vw-24px))] flex-col rounded-[10px] border border-line bg-elevated text-[13px] text-ink shadow-lg">
          <div className="space-y-2 border-b border-line p-3">
            <div className="flex items-center justify-between">
              <Popover.Title className="font-semibold text-ink-strong">{en ? "Table settings" : "列表设置"}</Popover.Title>
              <Popover.Close render={<Button variant="ghost" size="icon" />} aria-label={en ? "Close" : "关闭"}><X size={15} /></Popover.Close>
            </div>
            <div className="settings-row">
              <span>{en ? "Row density" : "行距"}</span>
              <div className="settings-segments">
                {([["compact", "紧凑", "Compact"], ["standard", "标准", "Standard"], ["relaxed", "宽松", "Relaxed"]] as const)
                  .map(([key, zh, english]) => <Button key={key} size="sm" variant="ghost" aria-pressed={density === key}
                    onClick={() => onChange({ ...display, density: key })}>{en ? english : zh}</Button>)}
              </div>
            </div>
            <p className="text-xs text-ink-muted">{en ? "Visibility, column label, width (px) and order" : "显示、列名、宽度（像素）与顺序"}</p>
          </div>
          <div className="min-h-0 divide-y divide-line overflow-y-auto overscroll-contain px-3">
            {columns.map((column, index) => {
              const label = fieldName(column.id, en);
              return <div key={column.id} className="flex items-center gap-1.5 py-1.5">
                <Switch checked={column.visible} aria-label={label}
                  disabled={column.visible && visibleCount === 1}
                  onCheckedChange={visible => change(column, { visible })} />
                <input value={column.label} placeholder={label} title={label} maxLength={48}
                  aria-label={en ? `Label for ${label}` : `${label}列名`}
                  className="min-w-0 flex-1 rounded border border-transparent px-1 py-1 text-ink placeholder:text-ink hover:border-line focus:border-line"
                  onChange={event => change(column, { label: event.target.value })} />
                <ColumnWidth width={column.width} label={en ? `Width for ${label}` : `${label}列宽`}
                  onCommit={width => change(column, { width, fixed: true })} />
                {([-1, 1] as const).map(delta => <Button key={delta} size="icon" variant="ghost" className="h-7 w-7 shrink-0"
                  disabled={!columns[index + delta]} onClick={() => move(index, delta)}
                  aria-label={en ? `Move ${label} ${delta < 0 ? "up" : "down"}` : `${delta < 0 ? "上移" : "下移"}${label}`}>
                  {delta < 0 ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </Button>)}
              </div>;
            })}
          </div>
          <div className="flex justify-between gap-2 border-t border-line p-2">
            <Button size="sm" variant="ghost" onClick={() => onChange(defaultDisplay())}>{en ? "Restore defaults" : "恢复默认"}</Button>
            <Button size="sm" variant="ghost" disabled={!display.sort} onClick={() => onChange({ ...display, sort: null })}>
              {en ? "Clear sorting" : "清除排序"}
            </Button>
          </div>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}

function ColumnWidth({ width, label, onCommit }: { width: number; label: string; onCommit: (width: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  function commit() {
    if (draft == null) return;
    setDraft(null);
    const value = Math.round(Number(draft));
    if (draft && Number.isFinite(value)) onCommit(Math.min(960, Math.max(64, value)));
  }

  return <input type="number" min={64} max={960} step={1} aria-label={label} value={draft ?? width}
    className="w-[64px] rounded border border-button-line bg-surface px-1.5 py-1 tabular-nums"
    onChange={event => setDraft(event.target.value)} onBlur={commit}
    onKeyDown={event => {
      if (event.key === "Enter") {
        event.preventDefault();
        commit();
      }
    }} />;
}
