import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { requestJSON } from "@/bridge/api-client";
import { PdfMarkupLayer, usePdfDraftPage, type PdfPageData } from "./PdfMarkup";
import { pageImage, PdfNavigation, PdfTools } from "./PdfTools";
import type { Bookmark, DocumentView, PageRequest } from "./ReadingDocument";
import type { PdfHit } from "./PdfFind";
import type { Rect } from "./pdfSelection";
import { queuePosition, type Position } from "./readingPosition";

const gap = 16;
const limit = (value: number, max: number) => Math.min(Math.max(0, value), max);

const Page = memo(function Page({ root, hash, number, width, top, height, en, title, onRatio, hit, onFound, onError }: {
  root: string; hash: string; number: number; width: number; top: number; height: number; en: boolean; title: string;
  onRatio: (page: number, ratio: number) => void;
  hit: PdfHit | null;
  onFound: (hit: PdfHit, box: Rect) => void;
  onError?: (page: number) => void;
}) {
  const [data, setData] = useState<PdfPageData>({});
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void requestJSON<PdfPageData>(root + "/pages/" + number, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted && Array.isArray(result?.words)) setData(result);
    }).catch(() => { /* A page can still be read without a text layer. */ });
    return () => controller.abort();
  }, [root, number]);
  useEffect(() => { if (failed) onError?.(number); }, [failed, onError, number]);
  const matches = useMemo(() => hit ? data.words?.filter(word =>
    word.start != null && word.end != null && word.start < hit.end && word.end > hit.start
  ) : undefined, [data, hit]);
  useLayoutEffect(() => {
    if (hit && matches?.length) onFound(hit, matches[0].box);
  }, [hit, matches, onFound]);
  return <div className="absolute left-0 bg-white shadow-md" data-pdf-page={number} style={{ top, width, height }}>
    <img className="block size-full select-none" draggable={false}
      alt={en ? title + ", page " + number : title + "，第 " + number + " 页"}
      src={pageImage(root, hash, number)} onError={() => setFailed(true)}
      onLoad={event => {
        const image = event.currentTarget;
        if (image.naturalWidth && image.naturalHeight) onRatio(number, image.naturalHeight / image.naturalWidth);
      }} />
    {matches?.map(({ box }, i) => <span key={i} data-pdf-match="" aria-hidden="true"
      className="pointer-events-none absolute bg-accent/25 outline outline-accent"
      style={{ left: box.x * width, top: box.y * height, width: box.width * width, height: box.height * height }} />)}
    <PdfMarkupLayer data={data} page={number} width={width} height={height} />
  </div>;
});

export function ContinuousPdf({ paper, en, initial, pages, outline, onVisible, onFailure, target, onConsumed,
  reading, navigation, onNavigation, overlay, toolbar }: DocumentView & {
  initial: Position; pages: number; outline: Bookmark[]; onFailure: (page: number) => void;
}) {
  const root = "/api/research/papers/" + encodeURIComponent(paper.id);
  const viewport = useRef<HTMLDivElement>(null);
  const navButton = useRef<HTMLButtonElement>(null);
  const [size, setSize] = useState({width: 0, height: 0});
  const [ratios, setRatios] = useState(() => new Map<number, number>());
  const [scale, setScale] = useState<number | "fit">(initial.zoom);
  const [page, setPage] = useState(Math.min(initial.page, pages));
  const [missing, setMissing] = useState(initial.page > pages ? initial.page : 0);
  const [hit, setHit] = useState<PdfHit | null>(null);
  const pendingHit = useRef<PdfHit | null>(null);
  const [pinned, setPinned] = useState(0);
  const draftPage = usePdfDraftPage();
  const position = useRef({ ...initial, page });
  const consumed = useRef<PageRequest | null>(null);
  const anchor = useRef<Rect | undefined>(undefined);
  const fitWidth = Math.max(180, size.width - 48);
  // Preserve the existing 100% reading width. Fit may exceed that width on
  // a large desktop, while the stored multiplier stays in the service range.
  const baseline = Math.max(fitWidth / 3, Math.min(940, fitWidth));
  const zoom = scale === "fit" ? fitWidth / baseline : scale;
  const width = baseline * zoom;

  const offsets = useMemo(() => {
    const result = [0];
    for (let n = 1; n <= pages; n++) result.push(result[n - 1] + width * (ratios.get(n) ?? Math.SQRT2) + gap);
    return result;
  }, [pages, ratios, width]);
  const height = Math.max(offsets[pages] + gap, offsets[pages - 1] + size.height);
  const extent = useCallback((n: number) =>
    (n === pages ? height - size.height : offsets[n]) - offsets[n - 1], [offsets, height, size.height, pages]);
  const measure = useCallback((n: number, ratio: number) => {
    setRatios(old => old.get(n) === ratio ? old : new Map(old).set(n, ratio));
  }, []);

  useLayoutEffect(() => {
    const element = viewport.current!;
    const resize = () => {
      const width = element.clientWidth, height = element.clientHeight;
      if (width && height) setSize(last => last.width === width && last.height === height ? last : { width, height });
    };
    resize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const remember = useCallback((next: Position, save: boolean) => {
    position.current = next;
    reading.current = next;
    setPage(next.page);
    if (save) queuePosition(paper.id, next);
  }, [paper.id, reading]);

  // Page-relative offsets survive viewport changes, estimated page sizes and
  // late image loads. Until the user scrolls, a located box stays in view.
  const place = useCallback((current: Position, save: boolean) => {
    const el = viewport.current!;
    let next = current;
    const n = current.page;
    const box = anchor.current;
    if (box && size.height) {
      const y = gap + box.y * (offsets[n] - offsets[n - 1] - gap);
      next = { ...current, scroll: limit((y - Math.min(100, size.height / 4)) / Math.max(1, extent(n)), 1) };
      el.scrollLeft = Math.max(0, box.x * width - size.width / 4);
    }
    el.scrollTop = offsets[n - 1] + next.scroll * extent(n);
    remember(next, save || next.scroll !== current.scroll);
  }, [extent, offsets, size, width, remember]);

  const move = useCallback((next: number, box?: Rect) => {
    pendingHit.current = null;
    const n = Math.min(pages, Math.max(1, Math.trunc(next) || 1));
    setMissing(next > pages ? next : 0);
    anchor.current = box;
    place({ ...position.current, page: n, scroll: 0 }, true);
  }, [place, pages]);

  useLayoutEffect(() => {
    if (target.page && consumed.current !== target) {
      consumed.current = target;
      const mark = target.annotation && paper.annotations?.find(a => a.id === target.annotation && a.page === target.page);
      move(target.page, mark ? mark.rects?.[0] : undefined);
      onConsumed();
    } else {
      const current = position.current;
      place({ ...current, zoom }, current.zoom !== zoom);
    }
  }, [place, zoom, target, paper.annotations, move, onConsumed]);
  useEffect(() => { onVisible(page); }, [page, onVisible]);

  function track() {
    const el = viewport.current!;
    if (!size.height || !el.clientHeight || el.clientHeight !== size.height) return;
    const y = Math.max(0, el.scrollTop);
    // WebKit can truncate scrollTop to the CSS pixel below a fractional
    // page origin. Do not turn a completed jump into the preceding page.
    let first = 0, end = pages;
    while (first + 1 < end) {
      const middle = (first + end) >> 1;
      if (offsets[middle] <= y + 1) first = middle;
      else end = middle;
    }
    const span = extent(first + 1);
    const scroll = limit((y - offsets[first]) / Math.max(1, span), 1);
    const old = position.current;
    if (old.page === first + 1 && Math.abs(old.scroll - scroll) * span < 1) return;
    anchor.current = undefined;
    pendingHit.current = null;
    setMissing(0);
    remember({ ...old, page: first + 1, scroll }, true);
  }

  function selectHit(result: PdfHit | null) {
    if (result) move(result.page);
    pendingHit.current = result;
    setHit(result);
  }
  const locate = useCallback((result: PdfHit, box: Rect) => {
    if (pendingHit.current === result) move(result.page, box);
  }, [move]);

  // Virtualization must not remove the drag origin from the DOM before the
  // text selection or free-text box can be read on pointerup.
  useEffect(() => {
    if (!pinned) return;
    let frame = 0;
    const end = () => { frame = requestAnimationFrame(() => setPinned(0)); };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [pinned]);
  const visible: number[] = [];
  const first = Math.max(1, page - 1);
  const bottom = offsets[page] + size.height;
  for (let n = first; n <= pages && offsets[n - 1] <= bottom; n++) visible.push(n);
  if (pinned && !visible.includes(pinned)) {
    const direction = Math.sign(page - pinned);
    for (let n = pinned; Math.abs(n - pinned) <= 10 && !visible.includes(n); n += direction) visible.push(n);
  }
  if (draftPage > 0 && draftPage <= pages && !visible.includes(draftPage)) visible.push(draftPage);
  if (pinned || draftPage) visible.sort((a, b) => a - b);

  function toggle() {
    onNavigation(!navigation);
    if (navigation) navButton.current?.focus();
  }
  const tools = <PdfTools en={en} root={root} page={page} pages={pages} onPage={move} onHit={selectHit}
    zoom={zoom} fit={scale === "fit"} onZoom={value => {
      if (value === "fit") viewport.current!.scrollLeft = 0;
      setScale(value);
    }} navButton={navButton} navigation={navigation} toggle={toggle} />;
  return <div className="relative flex h-full min-h-0 overflow-hidden">
    {toolbar && createPortal(tools, toolbar)}
    {navigation && <PdfNavigation en={en} root={root} hash={initial.sourceHash} page={page} pages={pages} outline={outline}
      overlay={overlay} onPage={n => { move(n); if (overlay) toggle(); }} onClose={toggle} />}
    <div ref={viewport} tabIndex={0} aria-label={en ? "Continuous PDF" : "连续阅读 PDF"}
      data-pdf-viewport="" data-pdf-page-count={pages}
      className="min-w-0 flex-1 overflow-auto overscroll-contain px-3 [overflow-anchor:none] focus-visible:-outline-offset-2"
      onScroll={track}
      onPointerDownCapture={event => {
        if (event.target instanceof Element) setPinned(Number(event.target.closest<HTMLElement>("[data-pdf-page]")?.dataset.pdfPage) || 0);
      }}
      onKeyDown={event => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          const next = page + (event.key === "ArrowRight" ? 1 : -1);
          if (next > 0 && next <= pages) move(next);
        }
      }}>
      <div className="relative mx-auto" style={{ width, height }}>
        {visible.map(n => <Page key={n} root={root} hash={initial.sourceHash} number={n} title={paper.title || "PDF"} en={en}
          top={offsets[n - 1] + gap} width={width} height={offsets[n] - offsets[n - 1] - gap} onRatio={measure}
          hit={hit?.page === n ? hit : null} onFound={locate} onError={page === n ? onFailure : undefined} />)}
      </div>
    </div>
    {missing > 0 && <p role="alert" className="absolute top-2 left-2 rounded-md bg-elevated p-2 text-xs text-warning">
      {en ? "Page " + missing + " is unavailable. Showing page " + pages + "." : "未找到第 " + missing + " 页，已显示第 " + pages + " 页。"}
    </p>}
  </div>;
}
