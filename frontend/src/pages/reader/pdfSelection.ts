import type { PaperAnnotation } from "@/bridge/research-api";

export type Rect = NonNullable<PaperAnnotation["rects"]>[number];
type Glyph = [end: number, x: number, y: number, width: number, height: number];
export interface PdfWord {
  text: string; box: Rect; start?: number; end?: number; glyphs?: Glyph[];
  angle?: number; atomic?: boolean; reverse?: boolean;
}
export interface PdfPageData {
  page?: number; text?: string; words?: PdfWord[]; ocr?: boolean; width?: number; height?: number;
  rotation?: number;
}
export interface PdfLayer { element: HTMLElement; data: PdfPageData }

function wordAngle(word: PdfWord, rotation: number) {
  const last = word.glyphs?.at(-1), first = word.glyphs?.[0];
  if (!last || !first) return rotation;
  const dx = last[1] + last[3]/2 - first[1] - first[3]/2;
  const dy = last[2] + last[4]/2 - first[2] - first[4]/2;
  if (Math.abs(dy) > Math.abs(dx)) return dy < 0 ? 270 : 90;
  return rotation === 180 ? 180 : 0;
}

export function markAngle(data: PdfPageData, box: Rect) {
  const word = data.words?.find(({box: b}) => b.x < box.x + box.width && b.x + b.width > box.x &&
    b.y < box.y + box.height && b.y + b.height > box.y);
  return word ? wordAngle(word, data.rotation ?? 0) : data.rotation ?? 0;
}

// Absolute glyph runs keep browser hit testing and saved geometry on the
// same PDFKit coordinates, including variable-width fonts and RTL runs.
export function selectionRuns(data: PdfPageData): PdfWord[] {
  return (data.words ?? []).flatMap(word => {
    const angle = wordAngle(word, data.rotation ?? 0);
    if (!word.glyphs?.length || word.start == null) return [{...word, angle}];
    const runs: PdfWord[] = [];
    const vertical = angle === 90 || angle === 270;
    const axis = vertical ? 2 : 1;
    const reverse = word.glyphs.length > 1 ? word.glyphs[0][axis] > word.glyphs.at(-1)![axis] : angle >= 180;
    let start = 0;
    for (const [end, x, y, width, height] of word.glyphs) {
      if (end <= start || end > word.text.length || !clippedRect({x,y,width,height})) return [{...word, angle}];
      runs.push({text: word.text.slice(start, end), start: word.start + start, end: word.start + end,
        box: {x,y,width,height}, angle, atomic: true, reverse});
      start = end;
    }
    return start === word.text.length ? runs : [{...word, angle}];
  });
}

const graphemes = new Intl.Segmenter(undefined, {granularity: "grapheme"});

function clusterBoundary(text: string, offset: number, end: boolean) {
  if (offset === 0 || offset === text.length) return offset;
  const part = graphemes.segment(text).containing(offset);
  if (!part || part.index === offset) return offset;
  return end ? part.index + part.segment.length : part.index;
}

export type PdfCaret = {node: Node; offset: number};

// Positioning every glyph separately leaves no DOM text in the spaces.
// WebKit may put the caret at the page origin when the drag starts in a
// space. Resolve both ends against the PDF, in viewport pixels, instead.
export function pdfCaret(layer: PdfLayer, x: number, y: number): PdfCaret | null {
  const rect = layer.element.getBoundingClientRect();
  const words = layer.data.words;
  if (!rect.width || !rect.height || !words?.length) return null;
  const px = x - rect.left, py = y - rect.top;
  let best = Infinity, pick = -1, fraction = 0;
  for (let i = 0; i < words.length; i++) {
    const {box, angle} = words[i];
    const vertical = angle === 90 || angle === 270;
    const dx = px - box.x * rect.width, dy = py - box.y * rect.height;
    const w = box.width * rect.width, h = box.height * rect.height;
    if (w <= 0 || h <= 0) continue;
    const along = vertical ? dy : dx, across = vertical ? dx : dy;
    const length = vertical ? h : w, size = vertical ? w : h;
    const gap = Math.max(0, -along, along - length);
    const distance = Math.abs(across - size / 2);
    if (distance > size * .91 || gap > Math.max(14, size * 1.6)) continue;
    const score = gap + Math.max(0, distance - size / 2) * 4 + distance * .01;
    if (score >= best) continue;
    best = score;
    pick = i;
    fraction = Math.max(0, Math.min(1, along / length));
  }
  if (pick === -1) return null;
  const node = layer.element.children[pick]?.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  const word = words[pick];
  if (word.reverse ?? ((word.angle ?? 0) >= 180 || /^[\u0590-\u08ff]/u.test(word.text))) fraction = 1 - fraction;
  const offset = word.atomic ? Math.round(fraction) * word.text.length
    : clusterBoundary(word.text, Math.round(fraction * word.text.length), fraction > .5);
  return {node, offset};
}

export function clippedRect({x, y, width, height}: Rect): Rect | undefined {
  const left = Math.max(0, x), top = Math.max(0, y);
  const right = Math.min(1, x + width), bottom = Math.min(1, y + height);
  if (right > left && bottom > top) return {x: left, y: top, width: right - left, height: bottom - top};
}

function partialBox(element: HTMLElement, word: PdfWord, start: number, end: number) {
  const box = clippedRect(word.box);
  if (!box || (!start && end === word.text.length)) return box;
  // Older readers, OCR and pages beyond the glyph budget may provide word
  // geometry only. Constrain the browser's partial range to that word.
  const text = element.firstChild;
  if (!text || text.nodeType !== Node.TEXT_NODE) return;
  const part = document.createRange();
  part.setStart(text, start);
  part.setEnd(text, end);
  const bounds = element.getBoundingClientRect();
  const sub = part.getBoundingClientRect?.();
  const vertical = word.angle === 90 || word.angle === 270;
  const axis = vertical ? "top" : "left", size = vertical ? "height" : "width";
  const reverse = word.angle === 180 || word.angle === 270;
  let from = reverse ? 1 - end / word.text.length : start / word.text.length;
  let to = reverse ? 1 - start / word.text.length : end / word.text.length;
  if (bounds[size] && sub?.[size]) {
    from = Math.max(0, (sub[axis] - bounds[axis]) / bounds[size]);
    to = Math.min(1, (sub[axis] + sub[size] - bounds[axis]) / bounds[size]);
  }
  if (from < to) return clippedRect(vertical ?
    {...box, y: box.y + box.height * from, height: box.height * (to - from)} :
    {...box, x: box.x + box.width * from, width: box.width * (to - from)});
}

function appendBox(rects: Rect[], box: Rect, angle = 0) {
  const last = rects.at(-1);
  const vertical = angle === 90 || angle === 270;
  const axis = vertical ? "y" : "x", size = vertical ? "height" : "width";
  const across = vertical ? "x" : "y", extent = vertical ? "width" : "height";
  if (last && Math.abs(last[across] - box[across]) < .003 && Math.abs(last[extent] - box[extent]) < .004 &&
      Math.max(last[axis], box[axis]) - Math.min(last[axis] + last[size], box[axis] + box[size]) < .015) {
    const end = Math.max(last[axis] + last[size], box[axis] + box[size]);
    const edge = Math.max(last[across] + last[extent], box[across] + box[extent]);
    last[axis] = Math.min(last[axis], box[axis]);
    last[size] = end - last[axis];
    last[across] = Math.min(last[across], box[across]);
    last[extent] = edge - last[across];
  } else rects.push(box);
}

function boundary(layer: HTMLElement, node: Node, offset: number, end: boolean) {
  if (node === layer) return {index: offset - Number(end), offset: end ? Infinity : 0};
  const span = node.nodeType === Node.ELEMENT_NODE ? node as HTMLElement : node.parentElement;
  if (span?.parentElement !== layer) return;
  return {index: Number(span.dataset.word), offset: node === span && offset > 0 ? Infinity : offset};
}

function selectedPage(layer: PdfLayer, range: Range, page: number): PaperAnnotation | null | undefined {
  const { element, data: {words, text, ocr} } = layer;
  if (!words?.length || !text) return;
  const first = element.contains(range.startContainer)
    ? boundary(element, range.startContainer, range.startOffset, false) : {index: 0, offset: 0};
  const last = element.contains(range.endContainer)
    ? boundary(element, range.endContainer, range.endOffset, true) : {index: words.length - 1, offset: Infinity};
  if (!first || !last) return;
  let start: number | undefined, end = 0;
  const rects: Rect[] = [];
  for (let i = first.index; i <= last.index; i++) {
    const word = words[i];
    if (!word || word.start === undefined || !Number.isSafeInteger(word.start) || word.start < 0 ||
      text.slice(word.start, word.start + word.text.length) !== word.text) return;
    let from = first.index === i ? first.offset : 0;
    let to = last.index === i ? Math.min(last.offset, word.text.length) : word.text.length;
    if (from >= to) continue;
    if (word.atomic) { from = 0; to = word.text.length; }
    else {
      from = clusterBoundary(word.text, from, false);
      to = clusterBoundary(word.text, to, true);
    }
    if (start !== undefined && (word.start < end || /\S/u.test(text.slice(end, word.start)))) return;
    const box = partialBox(element.children[i] as HTMLElement, word, from, to);
    if (!box) return;
    start ??= word.start + from;
    end = word.start + to;
    appendBox(rects, box, word.angle);
  }
  if (start === undefined) return null;
  const raw = text.slice(start, end);
  const quote = raw.trim();
  if (!quote) return null;
  if (rects.length > 2048 || new TextEncoder().encode(quote).length > 131072) return;
  const selectionStart = start + raw.length - raw.trimStart().length;
  return {id: "", page, selected_text: quote, selectionStart, selectionEnd: selectionStart + quote.length, rects, ocr: !!ocr};
}

// Empty means no PDF selection. Null means a selection would be incomplete
// (an unmounted/loading page, missing offsets, or a service size limit).
export function pdfSelection(layers: Map<number, PdfLayer>, selection: Selection | null) {
  if (!selection?.rangeCount || selection.isCollapsed) return [];
  const range = selection.getRangeAt(0);
  const findPage = (node: Node) => [...layers].find(([, layer]) => layer.element.contains(node))?.[0];
  const first = findPage(range.startContainer), last = findPage(range.endContainer);
  if (!first || !last) return first || last ? null : [];
  const marks: PaperAnnotation[] = [];
  for (let page = first; page <= last; page++) {
    const layer = layers.get(page);
    if (!layer || (layer.data.page !== undefined && layer.data.page !== page)) return null;
    const result = selectedPage(layer, range, page);
    if (result === undefined) return null;
    if (result) marks.push(result);
  }
  return marks;
}
