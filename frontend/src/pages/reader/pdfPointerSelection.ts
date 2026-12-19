import { pdfCaret, type PdfCaret, type PdfLayer } from "./pdfSelection";

// Keep the native Selection as the single source for highlighting, copying
// and adding notes. The DOM's blank space has no reliable caret in WebKit.
export function beginPdfDrag(layers: Map<number, PdfLayer>, page: number, x: number, y: number) {
  const layer = layers.get(page);
  const viewport = layer?.element.closest<HTMLElement>("[data-pdf-viewport]");
  const selection = window.getSelection();
  if (!layer || !viewport || !selection) return;
  const anchor = pdfCaret(layer, x, y);
  viewport.focus({preventScroll: true});
  selection.removeAllRanges();
  let frame = 0, px = x, py = y;

  function resolve(): PdfCaret | null {
    const view = viewport!.getBoundingClientRect();
    const cx = Math.min(view.right, Math.max(view.left, px));
    const cy = Math.min(view.bottom, Math.max(view.top, py));
    for (const candidate of layers.values()) {
      const rect = candidate.element.getBoundingClientRect();
      if (cx >= rect.left && cx <= rect.right && cy >= rect.top && cy <= rect.bottom) {
        return pdfCaret(candidate, cx, cy);
      }
    }
    return null;
  }

  function render() {
    const focus = anchor?.node.isConnected && resolve();
    if (!focus || !anchor || !focus.node.isConnected) return false;
    if (selection!.anchorNode !== anchor.node || selection!.anchorOffset !== anchor.offset ||
        selection!.focusNode !== focus.node || selection!.focusOffset !== focus.offset) {
      selection!.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    }
    return true;
  }

  function preview() {
    frame = 0;
    const host = viewport!;
    const {top, bottom} = host.getBoundingClientRect();
    const delta = py < top + 20 ? -Math.min(16, (top + 20 - py) / 3) :
      py > bottom - 20 ? Math.min(16, (py - bottom + 20) / 3) : 0;
    const previous = host.scrollTop;
    if (delta) host.scrollTop += delta;
    render();
    if (previous !== host.scrollTop) frame = requestAnimationFrame(preview);
  }

  return {
    move(x: number, y: number) {
      px = x;
      py = y;
      if (anchor && !frame) frame = requestAnimationFrame(preview);
    },
    finish(x: number, y: number) {
      cancelAnimationFrame(frame);
      px = x;
      py = y;
      if (!render()) selection.removeAllRanges();
    },
    cancel() { cancelAnimationFrame(frame); },
  };
}
