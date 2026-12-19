import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Highlighter, MessageSquare, Pencil, Strikethrough, Trash2, Underline, X } from "lucide-react";
import type { PaperAnnotation } from "@/bridge/research-api";
import { Button } from "@/components/ui/button";
import { AnnotationColors, annotationColor } from "@/components/research/AnnotationColors";
import { PdfTextBox } from "./PdfTextBox";
import { beginPdfDrag } from "./pdfPointerSelection";
import { PdfPopup, type Anchor } from "./PdfPopup";
import { clippedRect, markAngle, pdfSelection, selectionRuns, type PdfLayer, type PdfPageData, type Rect } from "./pdfSelection";
import { usePdfWrites, type MarkupProps } from "./usePdfWrites";

export type { PdfPageData } from "./pdfSelection";
const kinds = {highlight: Highlighter, underline: Underline, strikeout: Strikethrough};
type Kind = keyof typeof kinds;
type Point = {page: number; box: Rect};
type Target = {marks: PaperAnnotation[]; anchor: Point};

function useMarkup(props: MarkupProps) {
  const {en, paper, onShowAnnotations} = props;
  const writes = usePdfWrites(props);
  const {draft, update, blocked, create, commit, cancel} = writes;
  const layers = useRef(new Map<number, PdfLayer>()).current;
  const [kind, setKind] = useState<Kind>("highlight");
  const [color, setColor] = useState(annotationColor());
  const [mode, setMode] = useState<"mark" | "text" | null>(null);
  const [target, setTarget] = useState<Target>();
  const [menu, setMenu] = useState<Anchor>();
  const [notice, setNotice] = useState("");
  const [deleting, setDeleting] = useState(false);
  const selected = target?.marks[0].id ? target.marks[0] : undefined;
  const selection = selected ? undefined : target;
  const lang = (english: string, chinese: string) => en ? english : chinese;
  const names = {highlight: lang("Highlight", "高亮"), underline: lang("Underline", "下划线"), strikeout: lang("Strikethrough", "删除线")};
  const locked = blocked || !!draft;
  const start = useRef<{x: number; y: number; drag?: ReturnType<typeof beginPdfDrag>} | null>(null);
  useEffect(() => () => start.current?.drag?.cancel(), []);
  const restoreBox = useRef(false);
  useLayoutEffect(() => {
    if (writes.state.saving || writes.state.needsRefresh || !restoreBox.current) return;
    restoreBox.current = false;
    const selectedId = writes.state.selected;
    if (!selectedId || writes.failure) return;
    const page = paper.annotations?.find(mark => mark.id === selectedId)?.page;
    const root = page && layers.get(page)?.element.closest("[data-pdf-page]");
    if (!root) return;
    const box = [...root.querySelectorAll<HTMLElement>("[data-pdf-textbox]")].find(el => el.dataset.pdfTextbox === selectedId);
    box?.querySelector("button")?.focus({preventScroll: true});
  }, [writes.state.saving, writes.state.needsRefresh, writes.state.selected, writes.failure, paper, layers]);
  const clear = () => {
    setTarget(undefined);
    setMenu(undefined);
    setDeleting(false);
    setNotice("");
  };

  function pick(mark: PaperAnnotation, box: Rect, open = false) {
    if (locked) return;
    clear();
    setMode(null);
    window.getSelection()?.removeAllRanges();
    update({selected: mark.id, focus: open ? {id: mark.id} : undefined});
    if (open) onShowAnnotations();
    else if (mark.kind !== "text") setTarget({marks: [mark], anchor: {page: mark.page!, box}});
  }

  function apply(current: Target) {
    const marks = current.marks.map(mark => ({...mark, kind, color}));
    window.getSelection()?.removeAllRanges();
    clear();
    void commit(create(marks, "apply"));
  }

  function edit(current: Target) {
    const marks = current.marks.map(mark => mark.id ? mark : {...mark, kind: "highlight" as const, color});
    clear();
    setMode(null);
    window.getSelection()?.removeAllRanges();
    update({markup: create(marks, "comment")});
  }

  function note() {
    if (selection) return edit(selection);
    clear();
    update({selected: undefined});
    setMode(mode === "text" ? null : "text");
  }

  function insert(page: number, x: number, y: number) {
    if (locked) return;
    clear();
    setMode(null);
    const rect = {x: Math.max(.015, Math.min(.735, x)), y: Math.max(.035, Math.min(.94, y)), width: .25, height: .055};
    update({selected: "", markup: create([{id: "", kind: "text", page, rects: [rect], color: "#000000", note: ""}], "text")});
  }

  function collect(auto: boolean) {
    if (locked || mode === "text" || menu) return;
    const range = window.getSelection();
    const marks = pdfSelection(layers, range);
    if (!marks) {
      clear();
      setNotice(lang("Select a shorter passage on fully loaded pages.", "请在加载完成的页面内选择较短的段落。"));
      return;
    }
    if (!marks.length) return;
    const reverse = range && range.focusNode === range.getRangeAt(0).startContainer &&
      range.focusOffset === range.getRangeAt(0).startOffset;
    const last = reverse ? marks[0] : marks[marks.length - 1];
    const anchor = {page: last.page!, box: reverse ? last.rects![0] : last.rects!.at(-1)!};
    const current = {anchor, marks};
    update({selected: undefined});
    if (mode === "mark" && auto) apply(current);
    else setTarget(current);
  }

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    function copy(event: ClipboardEvent) {
      if (event.defaultPrevented || !event.clipboardData ||
        (event.target instanceof Element && event.target.closest("input,textarea,[contenteditable=true]"))) return;
      const marks = pdfSelection(layers, window.getSelection());
      if (!marks?.length) return;
      event.preventDefault();
      event.clipboardData.setData("text/plain", marks.map(m => m.selected_text).join("\n"));
    }
    function scroll(event: Event) {
      if (selection && !menu && event.target instanceof HTMLElement && event.target.matches("[data-pdf-viewport]")) clear();
    }
    function outside(e: PointerEvent) {
      if (!(e.target instanceof Element) || e.target.closest("[data-pdf-popup],[data-pdf-tools],[data-pdf-textbox],[role=dialog]")) return;
      if (!draft) clear();
      if (!e.target.closest("[data-pdf-words]") && !draft) update({selected: undefined});
    }
    function move(event: PointerEvent) {
      const origin = start.current;
      if (origin?.drag && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 3)
        origin.drag.move(event.clientX, event.clientY);
    }
    function up(event: PointerEvent) {
      if (!start.current) return;
      const dragged = Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 3;
      if (dragged) start.current.drag?.finish(event.clientX, event.clientY);
      else start.current.drag?.cancel();
      start.current = null;
      if (dragged) collect(true);
    }
    function abort() {
      start.current?.drag?.cancel();
      start.current = null;
    }
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || !(event.target instanceof Element) ||
        event.target.closest("[data-pdf-textbox],input,textarea,[contenteditable=true],[role=dialog]:not([data-pdf-popup])")) return;
      if (event.key === "Escape" && (target || mode || menu)) {
        event.preventDefault();
        if (menu) setMenu(undefined);
        else { clear(); setMode(null); update({selected: undefined}); window.getSelection()?.removeAllRanges(); }
      }
      // WebKit otherwise treats a missed deletion as Back navigation.
      if (event.key === "Backspace" && event.target.closest("[data-pdf-viewport]")) event.preventDefault();
      if (!locked && selected && ["Delete","Backspace"].includes(event.key)) {
        event.preventDefault();
        setDeleting(true);
      }
    }
    function keyboardSelection(event: KeyboardEvent) {
      if (event.shiftKey && !start.current && !draft && !menu) collect(false);
    }
    document.addEventListener("keyup", keyboardSelection);
    document.addEventListener("copy", copy);
    document.addEventListener("scroll", scroll, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", abort);
    window.addEventListener("blur", abort);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keyup", keyboardSelection);
      document.removeEventListener("copy", copy);
      document.removeEventListener("scroll", scroll, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", abort);
      window.removeEventListener("blur", abort);
      document.removeEventListener("keydown", key);
    };
  });

  function textDraft(next: PaperAnnotation) {
    return draft ? {...draft, marks: [next]} : create([next], "text");
  }

  function saveBox(mark: PaperAnnotation, next: PaperAnnotation) {
    restoreBox.current = !mark.id || next.page !== mark.page;
    return commit(textDraft(next));
  }

  function remove(mark: PaperAnnotation) {
    clear();
    if (!mark.id) return cancel();
    void commit(create([mark], "apply"), true);
  }

  return {...writes, en, paper, lang, kind, names, setKind, color, setColor, target, menu, setMenu,
    selected, selection, mode, setMode, layers, pick, apply, edit, note, insert, remove, start, collect, clear,
    notice, setNotice, deleting, setDeleting, locked, textDraft, saveBox};
}

const Context = createContext<ReturnType<typeof useMarkup> | null>(null);
function useReader() {
  const context = useContext(Context);
  if (!context) throw new Error("PDF markup requires an active paper.");
  return context;
}

// A virtualized page may own a focused editor, including a text box whose
// input and move controls are only mounted for the duration of that edit.
export function usePdfDraftPage() {
  return useReader().draft?.marks[0]?.page ?? 0;
}

export function PdfMarkupProvider({children, ...props}: MarkupProps & {children: ReactNode}) {
  const controller = useMarkup(props);
  return <Context.Provider value={controller}>{children}<MarkupPopups /></Context.Provider>;
}

export function PdfMarkupTools() {
  const {lang, locked, mode, menu, setMenu, note, kind, names, color, selection} = useReader();
  const Icon = kinds[kind];
  const title = lang("Text markup", "文字标记");
  const add = lang("Add PDF annotation", "添加 PDF 批注");
  const extra = "relative size-7 aria-pressed:bg-accent-soft aria-pressed:text-accent";
  return <div data-pdf-tools="" className="flex shrink-0 items-center gap-0.5"
    onMouseDown={e => { if (selection) e.preventDefault(); }}>
    <Button variant="ghost" size="icon" className={extra} aria-label={title} title={title + " · " + names[kind]}
      disabled={locked} aria-pressed={mode === "mark"} aria-expanded={!!menu}
      onClick={event => setMenu(menu ? undefined : event.currentTarget)}>
      <Icon size={16} /><span className="absolute bottom-0.5 h-0.5 w-2 rounded-full" style={{backgroundColor: color}} />
    </Button>
    <Button variant="ghost" size="icon" className={extra} aria-label={add} title={add} aria-pressed={mode === "text"}
      disabled={locked} onClick={note}><MessageSquare size={16} /></Button>
  </div>;
}

function MarkupPopups() {
  const c = useReader();
  const {en, lang, menu, setMenu, kind, setKind, mode, setMode, color, setColor, names, selection, target, selected,
    deleting, setDeleting, layers, draft, state, update, blocked, cancel, commit, stale} = c;
  const title = lang("Text markup", "文字标记");
  const first = draft?.marks[0];
  const comment = draft?.mode === "comment" ? first : undefined;
  const noteTitle = comment?.id ? lang("Edit annotation", "编辑批注") : lang("Annotation", "批注");
  const trigger = menu instanceof HTMLElement ? menu : undefined;
  const close = () => { setMenu(undefined); trigger?.focus({preventScroll: true}); };
  const feedback = state.needsRefresh ? lang("Could not reload annotations.", "未能读取最新批注。") :
    stale ? lang("The paper changed. Review the latest annotations.", "文献已更新，请核对最新批注。") :
    c.failure || c.notice || (mode === "text" ? lang("Click the page to place a text box.", "点击纸面放置文本框。") : "");
  const latest = stale && first?.id ? c.paper.annotations?.find(mark => mark.id === first.id) : undefined;
  const pending = (draft?.mode === "apply" || (draft?.mode === "text" && (!!c.failure || draft.reviewed))) && !state.saving;
  const del = lang("Delete mark", "删除标记");
  return <>
    {menu && <PdfPopup anchor={menu} layers={layers} label={title}>
      <div className="grid gap-0.5 p-1" onKeyDown={e => { if (e.key === "Escape") close(); }}>
        {(Object.keys(kinds) as Kind[]).map(key => {
          const Icon = kinds[key];
          return <Button key={key} variant="ghost" size="sm" className="justify-start aria-pressed:bg-accent-soft aria-pressed:text-accent"
            autoFocus={kind === key} aria-pressed={kind === key} onClick={() => {
              setKind(key);
              if (!selection) {
                const active = mode !== "mark" || key !== kind;
                setMode(active ? "mark" : null);
                if (active) c.setNotice(lang("Drag across text", "拖选正文") + " · " + names[key]);
                close();
              }
            }}><Icon size={15} />{names[key]}</Button>;
        })}
        <div className="mt-1 flex items-center justify-between gap-2">
          <AnnotationColors en={en} color={color} onChange={setColor} />
          {selection && <Button variant="primary" size="sm" onClick={() => c.apply(selection)}>{lang("Apply", "应用")}</Button>}
        </div>
      </div>
    </PdfPopup>}
    {target && !menu && !draft && <PdfPopup anchor={target.anchor} layers={layers}
      label={selected ? lang("Mark actions", "标记操作") : lang("Selection actions", "选文操作")}>
      <div className="flex items-center gap-1">
        {selected ? deleting ? <>
          <Button variant="ghost" size="sm" onClick={() => setDeleting(false)}>{lang("Cancel", "取消")}</Button>
          <Button variant="danger" size="sm" disabled={blocked} onClick={() => c.remove(selected)}>{lang("Confirm deletion", "确认删除")}</Button>
        </> : <>
          <Button variant="ghost" size="icon" title={lang("Edit mark", "编辑标记")} aria-label={lang("Edit mark", "编辑标记")}
            onClick={() => c.edit(target)}><Pencil size={15} /></Button>
          <Button variant="ghost" size="icon" title={del} aria-label={del} onClick={() => setDeleting(true)}><Trash2 size={15} /></Button>
        </> : <>
          <Button size="icon" variant="ghost" aria-label={lang("Mark selection", "标记选文")} title={title}
            onClick={() => setMenu(target.anchor)}><Highlighter size={16} /></Button>
          <Button size="icon" variant="ghost" aria-label={lang("Annotate selection", "添加选文批注")} title={lang("Annotation", "批注")}
            onClick={c.note}><MessageSquare size={16} /></Button>
        </>}
      </div>
    </PdfPopup>}
    {draft && comment && <PdfPopup anchor={{page: comment.page!, box: comment.rects![0]}} layers={layers} label={noteTitle} editor>
      <form className="w-[min(240px,calc(100vw-32px))] space-y-1 p-1" onSubmit={event => {
        event.preventDefault();
        void commit(draft);
      }} onKeyDown={e => { if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.stopPropagation(); cancel(); } }}>
        <div className="flex items-center justify-between gap-2">
          <strong>{noteTitle}</strong>
          <Button variant="ghost" size="icon" className="size-6" disabled={state.saving}
            aria-label={lang("Close annotation", "关闭批注")} onClick={cancel}><X size={15} /></Button>
        </div>
        <textarea className="settings-input block max-h-[30vh] w-full resize-y" rows={2} autoFocus disabled={state.saving}
          aria-label={lang("Annotation text", "批注内容")} placeholder={lang("Add a note…", "添加批注…")}
          value={comment.note ?? ""} onChange={e => update({markup: {...draft, marks: draft.marks.map(m => ({...m, note: e.target.value}))}})} />
        <div className="flex items-center justify-between">
          <AnnotationColors en={en} color={comment.color} disabled={state.saving}
            onChange={value => update({markup: {...draft, marks: draft.marks.map(m => ({...m, color: value}))}})} />
          <Button variant="primary" type="submit" size="sm" disabled={blocked || stale || (!comment.id && !comment.note?.trim())}>
            {lang("Save", "保存")}</Button>
        </div>
      </form>
    </PdfPopup>}
    {(feedback || pending) && <div data-pdf-popup="" role={c.failure || state.needsRefresh || stale ? "alert" : "status"}
      className="absolute left-1/2 top-14 z-30 flex max-w-[94%] -translate-x-1/2 flex-wrap items-center gap-2 rounded-lg border border-line bg-elevated px-2 py-1 text-sm shadow-md">
      {feedback}
      {latest && <span className="max-h-20 max-w-56 overflow-auto [overflow-wrap:anywhere]">
        {lang("Latest", "最新")} · {lang("p. ", "页 ")}{latest.page} · {latest.color} · {latest.note}
      </span>}
      {state.needsRefresh ? <Button size="sm" onClick={() => void c.reload()}>{lang("Reload", "重新读取")}</Button> :
        stale ? <Button size="sm" disabled={blocked} onClick={c.review}>{lang("Continue after review", "已核对，继续编辑")}</Button> :
        pending && <Button size="sm" disabled={blocked} onClick={() => void commit(draft)}>
          {draft.reviewed ? lang("Save reviewed changes", "保存核对后的修改") : lang("Retry", "重试")}</Button>}
      {(c.failure || pending || stale) && <Button variant="ghost" size="sm" onClick={cancel}>{lang("Cancel", "取消")}</Button>}
    </div>}
  </>;
}

interface LayerProps { page: number; width: number; height: number; data: PdfPageData }

const Words = memo(function Words({width, height, data, page, layers}: LayerProps & {layers: Map<number, PdfLayer>}) {
  const layer = useRef<HTMLDivElement>(null);
  const words = useMemo(() => selectionRuns(data), [data]);
  useLayoutEffect(() => {
    const element = layer.current!;
    layers.set(page, {element, data: {...data, words}});
    return () => { layers.delete(page); };
  }, [page, data, words, layers]);
  useLayoutEffect(() => {
    if (!words.length) return;
    const canvas = document.createElement("canvas").getContext("2d");
    if (!canvas) return;
    canvas.font = "100px serif";
    const widths = new Map<string, number>();
    for (let i = 0; i < words.length; i++) {
      const span = layer.current!.children[i] as HTMLElement;
      const {text, box, angle = 0} = words[i];
      const vertical = angle === 90 || angle === 270;
      const size = Math.max(1, vertical ? box.width * width : box.height * height);
      const length = vertical ? box.height * height : box.width * width;
      const measured = widths.get(text) ?? canvas.measureText(text).width;
      widths.set(text, measured);
      span.style.fontSize = size + "px";
      span.style.transform = "rotate(" + angle + "deg) scaleX(" + Math.max(.01, length / (measured * size / 100 || 1)) + ")";
    }
  }, [words, width, height]);
  return <div ref={layer} className="absolute inset-0 font-serif text-transparent select-text">
    {words.map(({text, box, angle}, i) => <span data-word={i} key={i} dir="auto"
      className="absolute origin-top-left leading-none whitespace-pre selection:bg-blue-400/35 selection:text-transparent"
      style={{left: (box.x + (angle === 90 || angle === 180 ? box.width : 0)) * width,
        top: (box.y + (angle === 180 || angle === 270 ? box.height : 0)) * height, fontFamily: "serif"}}>{text}</span>)}
  </div>;
});

export function PdfMarkupLayer({page, width, height, data}: LayerProps) {
  const c = useReader();
  const {state, draft, blocked, en, update, pick, mode, start, layers} = c;
  const text = draft?.mode === "text" ? draft.marks[0] : undefined;
  const newComment = draft?.mode === "comment" ? draft.marks.find(m => !m.id && m.page === page) : undefined;
  const marks = (c.paper.annotations ?? []).filter(m => m.page === page && m.id && m.id !== text?.id);
  if (text?.page === page) marks.push(text);
  const boxes = marks.filter(m => m.kind !== "text").flatMap(mark =>
    (mark.rects ?? []).flatMap((rect, i) => {
      const box = clippedRect(rect);
      return box ? [{mark, box, i}] : [];
    }));

  function click(event: React.MouseEvent<HTMLDivElement>, double = false) {
    if (c.locked) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const x = (event.clientX - bounds.left) / bounds.width, y = (event.clientY - bounds.top) / bounds.height;
    if (mode === "text") {
      event.preventDefault();
      c.insert(page, x, y);
      return;
    }
    // The last painted mark is visually on top. Older, overlapping marks
    // remain individually accessible through the annotation list.
    const hit = [...boxes].reverse().find(({box}) => box.x <= x && x <= box.x + box.width && box.y <= y && y <= box.y + box.height);
    if (hit && (double || window.getSelection()?.isCollapsed)) {
      event.preventDefault();
      pick(hit.mark, hit.box, double);
    } else if (!double && window.getSelection()?.isCollapsed) update({selected: undefined});
    else if (double && !hit) c.collect(false);
  }

  return <>
    {newComment?.rects?.map((rect, i) => <span key={i} data-pdf-comment-preview="" aria-hidden="true"
      className="pointer-events-none absolute opacity-50 mix-blend-multiply"
      style={{left: rect.x * width, top: rect.y * height, width: rect.width * width, height: rect.height * height,
        backgroundColor: annotationColor(newComment.color)}} />)}
    {boxes.map(({mark, box, i}) => {
      const ink = annotationColor(mark.color);
      const line = mark.kind === "underline" || mark.kind === "strikeout";
      const angle = line ? markAngle(data, box) : 0;
      const vertical = angle === 90 || angle === 270;
      const offset = mark.kind === "strikeout" ? "48%" : angle === 90 || angle === 180 ? "0%" : "90%";
      const active = mark.id === state.selected;
      const style = {left: box.x * width, top: box.y * height, width: box.width * width, height: box.height * height,
        backgroundColor: line ? undefined : ink};
      const label = mark.note || mark.selected_text || c.lang("Marked area", "原文标记区域");
      return <button key={mark.id + ":" + i} data-annotation={mark.id} data-kind={mark.kind} type="button"
        className="pointer-events-none absolute select-none border-0 bg-transparent p-0 mix-blend-multiply aria-pressed:outline aria-pressed:outline-accent focus-visible:outline-2 focus-visible:outline-accent"
        style={{...style, opacity: line ? 1 : .65}} disabled={c.locked} aria-pressed={active}
        tabIndex={i ? -1 : 0} aria-hidden={i > 0 || undefined} aria-label={label.slice(0, 120)}
        onClick={() => pick(mark, box)} onDoubleClick={() => pick(mark, box, true)}
        onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); pick(mark, box, true); } }}>
        {line && <span aria-hidden="true" className="absolute" style={{backgroundColor: ink,
          ...(vertical ? {left: offset, top: 0, height: "100%", width: Math.max(1.5, box.width * width * .12)}
            : {top: offset, left: 0, width: "100%", height: Math.max(1.5, box.height * height * .12)})}} />}
      </button>;
    })}
    <div data-pdf-words="" className={"absolute inset-0 overflow-hidden " + (mode === "text" ? "cursor-crosshair" : "cursor-text")}
      onPointerDown={e => {
        if (mode === "text") e.preventDefault();
        else if (e.button === 0 && !c.locked) start.current = {x: e.clientX, y: e.clientY};
      }} onMouseDown={e => {
        if (e.button !== 0 || e.detail > 1 || e.shiftKey || e.ctrlKey || !start.current) return;
        const drag = beginPdfDrag(layers, page, e.clientX, e.clientY);
        if (!drag) return;
        start.current.drag = drag;
        e.preventDefault();
      }} onClick={e => click(e)} onDoubleClick={e => click(e, true)}>
      <Words page={page} width={width} height={height} data={data} layers={layers} />
    </div>
    {marks.filter(m => m.kind === "text" && m.rects?.[0]).map(mark =>
      <PdfTextBox key={mark.id} mark={mark} en={en} width={width} height={height}
        resumeEdit={mark === text}
        active={mark.id === state.selected || !mark.id} disabled={blocked || c.stale || (!!draft && mark.id !== text?.id)}
        onOpen={() => pick(mark, mark.rects![0], true)} onSelect={() => pick(mark, mark.rects![0])}
        onCancel={c.cancel} onChange={next => update({markup: c.textDraft(next)})}
        onSave={next => c.saveBox(mark, next)} onDelete={() => c.remove(mark)} />)}
  </>;
}
