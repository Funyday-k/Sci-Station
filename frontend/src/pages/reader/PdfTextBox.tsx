import { Popover } from "@base-ui/react/popover";
import { GripVertical, Palette, Pencil, Trash2 } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import type { PaperAnnotation } from "@/bridge/research-api";
import { Button } from "@/components/ui/button";

type Rect = NonNullable<PaperAnnotation["rects"]>[number];
type Point = { x: number; y: number };
type Placement = { page: number; rect: Rect };
type DragPreview = { placement: Placement; top: number; left: number; width: number; height: number; clipPath: string };
type PointerDrag = {
  id: number;
  start: Point;
  point: Point;
  offset: Point;
  viewport: HTMLElement;
  page: HTMLElement;
  preview?: DragPreview;
  frame?: number;
};

interface PdfTextBoxProps {
  mark: PaperAnnotation;
  en: boolean;
  width: number;
  height: number;
  active: boolean;
  resumeEdit?: boolean;
  disabled: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onChange: (mark: PaperAnnotation) => void;
  onSave: (mark: PaperAnnotation) => Promise<boolean>;
  onCancel: () => void;
  onDelete: () => void;
}

const defaultRect = { x: 0, y: 0, width: .25, height: .055 };
const colors = [
  ["#000000", "Black", "黑色"],
  ["#9c2635", "Red", "红色"],
  ["#164a8d", "Blue", "蓝色"],
  ["#24633a", "Green", "绿色"],
] as const;
const defaultColor = colors[0][0];
const ink = /^[0-9a-f]{6}$/i;
const boxClass = "block size-full rounded-sm border border-neutral-400 bg-white px-1.5 py-0.5 text-left shadow-sm";
const bodyClass = "whitespace-pre-wrap break-words leading-tight";
const iconClass = "h-7 w-7";
const popupClass = "rounded-md border border-line bg-elevated p-1 text-ink shadow-md";

function boundedRect(rect: Rect): Rect {
  const width = Math.min(1, rect.width > 0 && Number.isFinite(rect.width) ? rect.width : defaultRect.width);
  const height = Math.min(1, rect.height > 0 && Number.isFinite(rect.height) ? rect.height : defaultRect.height);
  return {
    x: Math.max(0, Math.min(1 - width, Number.isFinite(rect.x) ? rect.x : 0)),
    y: Math.max(0, Math.min(1 - height, Number.isFinite(rect.y) ? rect.y : 0)),
    width, height,
  };
}

function pageAtPoint(viewport: HTMLElement, {x, y}: Point) {
  const bounds = viewport.getBoundingClientRect();
  if (!(x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom)) return;
  return viewport.ownerDocument.elementsFromPoint(x, y)
    .map(element => element.closest<HTMLElement>("[data-pdf-page]"))
    .find(page => page && viewport.contains(page));
}

function samePlacement(a: Placement, b: Placement) {
  return a.page === b.page && a.rect.x === b.rect.x && a.rect.y === b.rect.y;
}

export function PdfTextBox({
  mark, en, width, height, active, resumeEdit, disabled, onSelect, onOpen, onChange, onSave, onCancel, onDelete,
}: PdfTextBoxProps) {
  const root = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const returnFocus = useRef(false);
  const drag = useRef<PointerDrag | null>(null);
  const saving = useRef(false);
  const [editing, setEditing] = useState(!mark.id || !!resumeEdit);
  const [showColors, setShowColors] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [placing, setPlacing] = useState<Placement | null>(null);
  const [preview, setPreview] = useState<DragPreview | null>(null);
  const keysId = useId();
  const rect = boundedRect(mark.rects?.[0] ?? defaultRect);
  const current = { page: mark.page ?? 1, rect };
  const shownRect = placing?.page === current.page ? placing.rect : rect;
  const note = mark.note ?? "";
  const color = (mark.color?.startsWith("#") && ink.test(mark.color.slice(1))) ? mark.color.toLowerCase() : defaultColor;
  const label = en ? "Page text box" : "页面文本框";
  const outOfSpace = new TextEncoder().encode(note).length > 65536;
  const editingPosition = {
    left: shownRect.x * width,
    top: shownRect.y * height,
    width: shownRect.width * width,
    height: shownRect.height * height,
  };
  const typeStyle = { color, fontSize: Math.max(8, width * .017) };

  useLayoutEffect(() => {
    if (editing) field.current?.focus({preventScroll: true});
    else if (returnFocus.current) {
      returnFocus.current = false;
      content.current?.focus({preventScroll: true});
    }
  }, [editing]);

  useEffect(() => () => {
    if (drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame);
  }, []);

  function edit() {
    if (disabled) return;
    onSelect();
    setEditing(true);
  }

  function closeEditor(focusBox = !!mark.id) {
    setShowColors(false);
    returnFocus.current = focusBox;
    setEditing(false);
  }

  function cancelEdit() {
    if (disabled || saving.current) return;
    closeEditor();
    onCancel();
  }

  async function save(next: PaperAnnotation, close = false) {
    if (disabled || saving.current || !next.note?.trim() || new TextEncoder().encode(next.note).length > 65536) return;
    saving.current = true;
    try {
      const saved = await onSave(next);
      if (close) {
        if (saved) closeEditor(true);
        else field.current?.focus({preventScroll: true});
      }
    } catch {
      if (close) field.current?.focus({preventScroll: true});
    } finally {
      saving.current = false;
    }
  }

  function recolor(value: string) {
    setShowColors(false);
    if (color === value || disabled) return;
    const next = { ...mark, color: value };
    if (editing) onChange(next);
    else void save(next);
  }

  function savePlacement(placement: Placement) {
    if (!samePlacement(placement, current)) void save({ ...mark, page: placement.page, rects: [placement.rect] });
  }

  function dragPreview(session: PointerDrag) {
    const page = pageAtPoint(session.viewport, session.point);
    if (page) session.page = page;
    const bounds = session.page.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const placement = {
      page: Number(session.page.dataset.pdfPage) || current.page,
      rect: boundedRect({
        ...rect,
        x: (session.point.x - bounds.left) / bounds.width - session.offset.x,
        y: (session.point.y - bounds.top) / bounds.height - session.offset.y,
      }),
    };
    const left = bounds.left + placement.rect.x * bounds.width;
    const top = bounds.top + placement.rect.y * bounds.height;
    const width = placement.rect.width * bounds.width;
    const height = placement.rect.height * bounds.height;
    const view = session.viewport.getBoundingClientRect();
    const clip = [view.top - top, left + width - view.right, top + height - view.bottom, view.left - left];
    const clipPath = `inset(${clip.map(pixels => Math.max(0, pixels) + "px").join(" ")})`;
    session.preview = { placement, left, top, width, height, clipPath };
    setPreview(session.preview);
  }

  function scrollDuringDrag() {
    const session = drag.current;
    if (!session) return;
    session.frame = undefined;
    const {top, bottom} = session.viewport.getBoundingClientRect();
    const margin = 44;
    const y = session.point.y;
    const delta = y < top + margin ? -Math.min(16, (top + margin - y) / 3) :
      y > bottom - margin ? Math.min(16, (y - bottom + margin) / 3) : 0;
    if (!delta) return;
    const previous = session.viewport.scrollTop;
    session.viewport.scrollTop += delta;
    if (session.viewport.scrollTop === previous) return;
    dragPreview(session);
    session.frame = requestAnimationFrame(scrollDuringDrag);
  }

  function beginPointerMove(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || disabled || saving.current || editing) return;
    const page = root.current?.closest<HTMLElement>("[data-pdf-page]");
    const viewport = page?.closest<HTMLElement>("[data-pdf-viewport]");
    if (!page || !viewport || !root.current) return;
    const bounds = page.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    event.preventDefault();
    onSelect();
    setPlacing(null);
    const point = { x: event.clientX, y: event.clientY };
    drag.current = {
      id: event.pointerId, start: point, point, page, viewport,
      offset: { x: (point.x - bounds.left) / bounds.width - rect.x, y: (point.y - bounds.top) / bounds.height - rect.y },
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function updatePointerMove(event: PointerEvent<HTMLButtonElement>) {
    const session = drag.current;
    if (!session || event.pointerId !== session.id) return;
    const point = { x: event.clientX, y: event.clientY };
    if (!session.preview && Math.hypot(point.x - session.start.x, point.y - session.start.y) < 4) return;
    session.point = point;
    dragPreview(session);
    if (session.frame === undefined) session.frame = requestAnimationFrame(scrollDuringDrag);
  }

  function endPointerMove(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const session = drag.current;
    if (!session || event.pointerId !== session.id) return;
    drag.current = null;
    if (session.frame !== undefined) cancelAnimationFrame(session.frame);
    setPreview(null);
    if (commit && session.preview) savePlacement(session.preview.placement);
  }

  function moveWithKeys(event: KeyboardEvent<HTMLButtonElement>) {
    if (disabled || event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && placing) {
      event.stopPropagation();
      setPlacing(null);
      return;
    }
    if (event.key === "Enter" && placing) {
      event.preventDefault();
      event.stopPropagation();
      setPlacing(null);
      savePlacement(placing);
      return;
    }
    const step = event.shiftKey ? .035 : .012;
    const moves: Record<string, Point> = {
      ArrowLeft: {x: -step, y: 0},
      ArrowRight: {x: step, y: 0},
      ArrowUp: {x: 0, y: -step},
      ArrowDown: {x: 0, y: step},
    };
    const delta = moves[event.key];
    const jump = event.key === "PageUp" ? -1 : event.key === "PageDown" ? 1 : 0;
    if (!delta && !jump) return;
    event.preventDefault();
    event.stopPropagation();
    const next = placing ?? current;
    if (delta) {
      setPlacing({ page: next.page, rect: boundedRect({ ...next.rect, x: next.rect.x + delta.x, y: next.rect.y + delta.y }) });
    } else {
      const viewport = root.current?.closest<HTMLElement>("[data-pdf-viewport]");
      const count = Number(viewport?.dataset.pdfPageCount) || current.page;
      setPlacing({ ...next, page: Math.max(1, Math.min(count, next.page + jump)) });
    }
  }

  return <div ref={root} data-pdf-textbox={mark.id} style={editingPosition}
    className={`absolute min-h-0 min-w-0 ${active || editing ? "z-20" : "z-10"} ${preview ? "opacity-40" : ""}`}
    onKeyDown={event => {
      if (event.key === "Delete" || event.key === "Backspace" || (editing && event.key.startsWith("Arrow"))) event.stopPropagation();
    }}>
    {editing ? <textarea ref={field} className={`${boxClass} ${bodyClass} resize-none`} style={typeStyle}
      aria-label={label} value={note} readOnly={disabled}
      placeholder={en ? "Enter text" : "输入文字"}
      onChange={event => onChange({ ...mark, note: event.target.value })}
      onBlur={event => {
        if (mark.id || note.trim() || disabled || saving.current || showColors || root.current?.contains(event.relatedTarget as Node)) return;
        cancelEdit();
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          cancelEdit();
        } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          void save(mark, true);
        }
      }} /> : <button ref={content} type="button" className={`${boxClass} ${bodyClass} overflow-auto ${active ? "outline outline-1 outline-accent" : ""}`}
      style={typeStyle} aria-label={note ? `${label}: ${note}` : label} aria-pressed={active}
      onClick={onSelect} onDoubleClick={onOpen}>{note}</button>}
    {(active || editing) && <div
      className={`absolute flex w-max max-w-[80vw] items-center gap-0.5 rounded-md border border-line bg-elevated p-0.5 shadow-sm ${editingPosition.top < 36 ? "top-full" : "bottom-full"} ${editingPosition.left + editingPosition.width < 144 ? "left-0" : "right-0"}`}>
      {!editing && <>
        <Button variant="ghost" size="icon" className={`${iconClass} cursor-grab touch-none active:cursor-grabbing`}
          aria-label={en ? "Move text box" : "移动文本框"} title={en ? "Move text box" : "移动文本框"}
          aria-describedby={keysId} aria-pressed={!!placing} disabled={disabled}
          onPointerDown={beginPointerMove} onPointerMove={updatePointerMove}
          onPointerUp={event => endPointerMove(event, true)}
          onPointerCancel={event => endPointerMove(event, false)}
          onLostPointerCapture={event => endPointerMove(event, false)}
          onKeyDown={moveWithKeys} onBlur={() => setPlacing(null)}>
          <GripVertical size={15} aria-hidden="true" />
        </Button>
        <span id={keysId} className="sr-only">
          {en ? "Arrow keys move the box. Page Up and Page Down change page. Enter saves. Escape cancels." :
            "方向键移动文本框，Page Up 和 Page Down 翻页。按 Enter 保存，按 Esc 取消。"}
        </span>
        {placing && <span className="sr-only" role="status">{en ? `Page ${placing.page}` : `第 ${placing.page} 页`}</span>}
        <Button variant="ghost" size="icon" className={iconClass} onClick={edit} disabled={disabled}
          aria-label={en ? "Edit text box" : "编辑文本框"} title={en ? "Edit text box" : "编辑文本框"}>
          <Pencil size={14} aria-hidden="true" />
        </Button>
      </>}
      <Popover.Root open={showColors} onOpenChange={setShowColors}>
        <Popover.Trigger render={<Button variant="ghost" size="icon" className={iconClass} disabled={disabled} />}
          onPointerDown={event => { if (editing) event.preventDefault(); }}
          aria-label={en ? "Text color" : "文字颜色"} title={en ? "Text color" : "文字颜色"}>
          <Palette size={15} aria-hidden="true" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner sideOffset={4} className="z-[var(--z-drawer)]">
            <Popover.Popup className={`flex ${popupClass}`} aria-label={en ? "Text color" : "文字颜色"}>
              {colors.map(([value, english, chinese]) => <Button key={value} variant="ghost" size="icon" className={iconClass}
                aria-label={en ? english : chinese} aria-pressed={color === value} onClick={() => recolor(value)}>
                <span className="h-3.5 w-3.5 rounded-full border border-line" style={{backgroundColor: value}} />
              </Button>)}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {editing ? <>
        <Button variant="ghost" size="sm" disabled={disabled} onClick={cancelEdit}>{en ? "Cancel" : "取消"}</Button>
        <Button variant="secondary" size="sm" disabled={disabled || !note.trim() || outOfSpace}
          onClick={() => void save(mark, true)}>{en ? "Save" : "保存"}</Button>
      </> : <Popover.Root open={confirmDelete} onOpenChange={setConfirmDelete}>
        <Popover.Trigger render={<Button variant="ghost" size="icon" className={iconClass} disabled={disabled} />}
          aria-label={en ? "Delete text box" : "删除文本框"} title={en ? "Delete text box" : "删除文本框"}>
          <Trash2 size={14} aria-hidden="true" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner sideOffset={4} className="z-[var(--z-drawer)]">
            <Popover.Popup className={`${popupClass} space-y-1 px-2`} aria-label={en ? "Confirm deletion" : "确认删除"}>
              <p className="py-1 text-xs">{en ? "Delete this text box?" : "删除此文本框？"}</p>
              <div className="flex justify-end gap-1">
                <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>{en ? "Cancel" : "取消"}</Button>
                <Button variant="danger" size="sm" disabled={disabled} onClick={() => { setConfirmDelete(false); onDelete(); }}>
                  {en ? "Delete" : "删除"}
                </Button>
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>}
    </div>}
    {editing && outOfSpace && <p role="alert" className="absolute top-full w-max max-w-[80vw] rounded-sm bg-elevated p-1 text-xs text-danger">
      {en ? "Keep text boxes under 64 KiB." : "文本框内容不能超过 64 KiB。"}
    </p>}
    {preview && createPortal(<div aria-hidden="true" className="pointer-events-none fixed z-[var(--z-drawer)]"
      style={{left: preview.left, top: preview.top, width: preview.width, height: preview.height, clipPath: preview.clipPath}}>
      <div className={`${boxClass} ${bodyClass} overflow-hidden outline outline-1 outline-accent`} style={typeStyle}>{note}</div>
    </div>, root.current!.ownerDocument.body)}
  </div>;
}
