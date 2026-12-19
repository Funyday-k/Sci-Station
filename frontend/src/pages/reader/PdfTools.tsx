import { useEffect, useRef, useState, type RefObject } from "react";
import { Popover } from "@base-ui/react/popover";
import { ChevronLeft, ChevronRight, ListTree, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { PdfMarkupTools } from "./PdfMarkup";
import { PdfFind, type PdfHit } from "./PdfFind";
import type { Bookmark } from "./ReadingDocument";

export function pageImage(root: string, hash: string, n: number) {
  return root + "/pages/" + n + "/image?v=" + encodeURIComponent(hash);
}

type Paging = {
  en: boolean;
  root: string;
  page: number;
  pages: number;
  onPage: (page: number) => void;
};

export function PdfTools({ en, root, page, pages, zoom, fit, onZoom, onPage, onHit, navigation, toggle, navButton }: Paging & {
  zoom: number; fit: boolean; onZoom: (value: number | "fit") => void;
  onHit: (hit: PdfHit | null) => void;
  navigation: boolean; toggle: () => void; navButton: RefObject<HTMLButtonElement | null>;
}) {
  const [input, setInput] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const previous = en ? "Previous page" : "上一页";
  const next = en ? "Next page" : "下一页";
  const scale = en ? "Zoom level" : "缩放比例";
  const zoomOut = en ? "Zoom out" : "缩小";
  const zoomIn = en ? "Zoom in" : "放大";
  const navigator = en ? "Page navigation" : "页面导航";
  const separator = <span aria-hidden="true" className="mx-1 h-5 shrink-0 border-l border-line" />;
  const percent = Math.round(zoom * 100);
  const buttonSize = "size-7 shrink-0";
  return <div role="toolbar" aria-label={en ? "PDF tools" : "PDF 阅读工具"}
    className="relative z-10 flex min-h-11 min-w-0 items-center justify-between gap-1 border-b border-line bg-surface px-3 text-[13px] tabular-nums select-none max-[680px]:px-1">
    <div className="flex min-w-0 items-center gap-1 whitespace-nowrap">
      <Button ref={navButton} size="icon" variant="ghost" aria-label={navigator} title={navigator}
        aria-controls={navigation ? "pdf-navigation" : undefined} aria-expanded={navigation} aria-pressed={navigation}
        className={cn(buttonSize, "aria-pressed:bg-accent-soft aria-pressed:text-accent")} onClick={toggle}>
        <ListTree size={16} />
      </Button>
      {separator}
      <Button size="icon" variant="ghost" className={buttonSize} title={previous} aria-label={previous} disabled={page <= 1}
        onClick={() => onPage(page - 1)}><ChevronLeft size={16} /></Button>
      <input aria-label={en ? "Current page" : "当前页码"} inputMode="numeric"
        className="h-7 min-w-9 rounded-md border border-button-line bg-surface text-center"
        style={{ width: Math.max(36, String(pages).length * 9 + 8) }} value={input ?? page}
        onChange={event => setInput(event.target.value)} onFocus={event => event.target.select()}
        onBlur={() => {
          if (input && /^\d+$/.test(input) && Number.isSafeInteger(+input) && +input > 0 && +input !== page) onPage(+input);
          setInput(null);
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") { event.stopPropagation(); setInput(null); }
          if (event.key === "Enter") event.currentTarget.blur();
        }} />
      <span className="text-ink-muted">/ {pages}</span>
      <Button size="icon" variant="ghost" className={buttonSize} title={next} aria-label={next} disabled={page >= pages}
        onClick={() => onPage(page + 1)}><ChevronRight size={16} /></Button>
      {separator}
      <Button size="icon" variant="ghost" className={buttonSize} title={zoomOut} aria-label={zoomOut} disabled={zoom <= .55}
        onClick={() => onZoom(Math.max(.55, (percent - 10) / 100))}><Minus size={16} /></Button>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger render={<Button size="sm" variant="ghost" className="min-w-12 px-1 tabular-nums" />}
          aria-label={scale} title={scale}>{percent}%</Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner sideOffset={6} className="z-30">
            <Popover.Popup aria-label={scale} className="grid min-w-24 gap-0.5 rounded-lg border border-line bg-elevated p-2 text-ink shadow-md">
              {([.75, 1, 1.25, 1.5, 2, "fit"] as const).map(value => <Button key={value} size="sm" variant="ghost"
                className="justify-start aria-pressed:bg-accent-soft aria-pressed:text-accent"
                aria-pressed={value === "fit" ? fit : !fit && value === zoom}
                onClick={() => { onZoom(value); setOpen(false); }}>
                {value === "fit" ? en ? "Fit width" : "适合宽度" : (value * 100) + "%"}
              </Button>)}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <Button size="icon" variant="ghost" className={buttonSize} title={zoomIn} aria-label={zoomIn} disabled={zoom >= 3}
        onClick={() => onZoom(Math.min(3, (percent + 10) / 100))}><Plus size={16} /></Button>
    </div>
    <div className="flex shrink-0 items-center gap-1">
      <PdfFind root={root} pages={pages} en={en} onHit={onHit} />
      {separator}
      <PdfMarkupTools />
    </div>
  </div>;
}

export function PdfNavigation({ en, root, hash, page, pages, outline, overlay, onPage, onClose }: Paging & {
  hash: string; outline: Bookmark[]; overlay: boolean; onClose: () => void;
}) {
  const [showThumbs, setThumbs] = useState(false);
  const thumbs = showThumbs || !outline.length;
  const section = Math.floor((page - 1) / 48);
  const [chunk, setChunk] = useState(section);
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => { setChunk(section); }, [section]);
  useEffect(() => { active.current?.scrollIntoView({ block: "nearest" }); }, [page, thumbs, chunk]);
  const title = en ? "Page navigation" : "页面导航";
  const style = "w-full text-ink-muted aria-pressed:bg-accent-soft aria-pressed:text-accent";
  const start = chunk * 48;
  const current = outline.reduce((best, entry, i) => entry.page <= page ? i : best, -1);
  return <aside id="pdf-navigation" aria-label={title}
    className={cn("flex min-h-0 w-52 shrink-0 flex-col border-r border-line bg-surface", overlay && "absolute inset-y-0 left-0 z-10 shadow-lg")}
    onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
    {!!outline.length && <div className="flex gap-1 border-b border-line p-2">
      <Button className={style} size="sm" variant="ghost" aria-pressed={!thumbs} onClick={() => setThumbs(false)}>{en ? "Outline" : "目录"}</Button>
      <Button className={style} size="sm" variant="ghost" aria-pressed={thumbs} onClick={() => setThumbs(true)}>{en ? "Thumbnails" : "缩略图"}</Button>
    </div>}
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
      {!thumbs ? outline.map(({ title, page: n, depth }, i) =>
        <Button key={i} ref={i === current ? active : undefined} className={cn(style, "h-auto min-h-8 justify-start whitespace-normal py-1 text-left")}
          style={{ paddingLeft: 8 + Math.min(depth, 6) * 10 }} aria-pressed={i === current} variant="ghost"
          onClick={() => onPage(n)}>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{title}</span><span>{n}</span>
        </Button>) : <>
        {chunk > 0 && <Button className={style} variant="ghost" onClick={() => setChunk(chunk - 1)}>{en ? "Earlier pages" : "更早页面"}</Button>}
        {Array.from({length: Math.min(48, pages - start)}, (_, i) => {
          const n = start + i + 1;
          return <Button key={n} ref={n === page ? active : undefined} variant="ghost" aria-pressed={n === page}
            className={cn(style, "h-auto flex-col gap-1 py-2")} onClick={() => onPage(n)}>
            <img alt="" loading="lazy" decoding="async" className="h-32 w-28 object-contain" src={pageImage(root, hash, n)} />
            {en ? "Page " + n : "第 " + n + " 页"}
          </Button>;
        })}
        {start + 48 < pages && <Button className={style} variant="ghost" onClick={() => setChunk(chunk + 1)}>{en ? "Later pages" : "更多页面"}</Button>}
      </>}
    </div>
  </aside>;
}
