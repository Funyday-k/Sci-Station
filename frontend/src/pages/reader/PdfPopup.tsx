import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Rect, PdfLayer } from "./pdfSelection";

export type Anchor = {page: number; box: Rect} | HTMLElement;

export function PdfPopup({anchor, layers, label, editor, children}: {
  anchor: Anchor; layers: Map<number, PdfLayer>; label: string; editor?: boolean; children: ReactNode;
}) {
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = popup.current!;
    const trigger = anchor instanceof HTMLElement;
    const layer = trigger ? anchor : layers.get(anchor.page)?.element;
    const viewport = layer?.closest("[data-pdf-viewport]");
    const place = () => {
      const el = trigger ? anchor : layers.get(anchor.page)?.element;
      const page = el?.getBoundingClientRect();
      const bounds = viewport?.getBoundingClientRect();
      const rect = page && (trigger ? page : new DOMRect(
        page.left + anchor.box.x * page.width, page.top + anchor.box.y * page.height,
        anchor.box.width * page.width, anchor.box.height * page.height));
      const width = host.offsetWidth, height = host.offsetHeight;
      const x0 = 8, x1 = window.innerWidth - width - 8;
      const y0 = Math.max(8, (bounds?.top ?? 0) + 8), y1 = window.innerHeight - height - 8;
      if (!rect || !el?.isConnected || (bounds && (rect.bottom < bounds.top || rect.top > bounds.bottom))) {
        // Keep an unsaved editor reachable when the page is virtualized.
        host.hidden = !editor;
        if (editor) { host.style.top = y0 + "px"; host.style.left = Math.max(x0, x1) + "px"; }
        return;
      }
      host.hidden = false;
      let x = trigger ? rect.right - width : rect.left + (rect.width - width) / 2;
      let y = rect.bottom + 7 <= y1 ? rect.bottom + 7 : rect.top - height - 7;
      if (editor && rect.right + 7 <= x1) {
        x = rect.right + 7;
        y = rect.top;
      } else if (editor && rect.left - width - 7 >= x0) {
        x = rect.left - width - 7;
        y = rect.top;
      }
      host.style.left = Math.max(x0, Math.min(x, x1)) + "px";
      host.style.top = Math.max(y0, Math.min(y, y1)) + "px";
    };
    place();
    const observer = typeof ResizeObserver !== "undefined" && new ResizeObserver(place);
    if (observer) {
      observer.observe(host);
      if (layer) observer.observe(layer);
      if (viewport) observer.observe(viewport);
    }
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      if (observer) observer.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [anchor, editor, layers]);
  return createPortal(<div ref={popup} role={editor ? "dialog" : "group"} aria-label={label} data-pdf-popup=""
    className="fixed z-40 max-h-[calc(100vh-16px)] max-w-[calc(100vw-16px)] overflow-auto rounded-lg border border-line bg-elevated p-1 text-sm text-ink shadow-md"
    onMouseDown={e => { if (!editor && e.target instanceof Element && e.target.closest("button")) e.preventDefault(); }}>
    {children}
  </div>, document.body);
}
