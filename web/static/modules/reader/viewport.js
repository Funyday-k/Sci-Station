import {apiRoot, by, errorText, fetchJSON, local, message, node, paperID, place, rememberPosition, scrollExtent, state, text} from "./state.js";
import {hasAnnotationDraft, resetSelection, setRegionMode} from "./selection.js";

let fontContext = null;

export function displayEmpty(label, link) {
  if (state.originalFrame)
    state.originalFrame.hidden = true;
  if (by('viewport')?.dataset)
    delete by('viewport').dataset.browserPdf;
  by('empty').replaceChildren(node('p', label));
  if (link) {
    const a = node('a', '打开 PDF 原件 ↗');
    a.href = apiRoot + '/pdf';
    a.target = '_blank';
    a.rel = 'noopener';
    by('empty').append(a);
  }
  by('empty').hidden = false;
  by('pageSurface').hidden = true;
}

export function paintMarks() {
  const layer = by('highlights'), frag = document.createDocumentFragment();
  const draw = (r, kind) => {
    const el = node('span', null, 'mark ' + kind);
    place(el, r);
    frag.append(el);
  };
  for (const a of state.annotations)
    if (a.page === state.currentPage)
      (a.rects || []).forEach(r => draw(r, a.kind));
  if (state.found && state.pageData && state.found.page === state.currentPage)
    state.pageData.words.filter(w => w.start < state.found.end && w.end > state.found.start)
        .forEach(w => draw(w.box, 'found'));
  layer.replaceChildren(frag);
}

export function sizeWords() {
  if (!state.pageData || !by('pageSurface').clientWidth)
    return;
  if (!fontContext)
    fontContext = document.createElement('canvas').getContext('2d');
  const height = by('pageSurface').clientHeight, width = by('pageSurface').clientWidth;
  const children = by('textLayer').children;
  state.pageData.words.forEach((word, i) => {
    const e = children[i];
    if (!e)
      return;
    const px = Math.max(1, word.box.height * height);
    e.style.fontSize = px + 'px';
    fontContext.font = px + 'px serif';
    const measured = fontContext.measureText(word.text).width || 1;
    e.style.transform = 'scaleX(' + Math.max(.01, word.box.width * width / measured) + ')';
  });
}

export function applyZoom() {
  const viewport = by('viewport');
  const padding = Number.parseFloat(getComputedStyle(viewport).paddingLeft) || 0;
  by('pageSurface').style.width = Math.max(140, (viewport.clientWidth - 2 * padding) * state.zoom) + 'px';
  by('pageSurface').style.maxWidth = 'none';
  by('fit').textContent = Math.abs(state.zoom - 1) < .01 ? text('适宽', 'Fit width') : Math.round(state.zoom * 100) + '%';
  sizeWords();
}

export function updatePageControls() {
  by('pageNo').value = state.currentPage;
  by('pageNo').max = state.browserPDF ? 1000000 : (state.pageCount || 1);
  by('count').textContent = !state.browserPDF && state.pageCount ? '/ ' + state.pageCount : '';
  const paging = state.browserPDF || state.nativeAvailable;
  by('prev').disabled = !paging || state.currentPage <= 1;
  by('next').disabled = !paging || state.currentPage >= (state.browserPDF ? 1000000 : state.pageCount);
  ['pageNo', 'fit', 'smaller', 'larger'].forEach(k => by(k).disabled = !paging);
  ['findButton', 'regionButton'].forEach(k => by(k).disabled = !paging);
}

export function browserOriginalURL(page, zoomValue) {
  const safePage = Math.max(1, Math.min(1000000, Math.trunc(page) || 1));
  const fitted = Math.abs((Number(zoomValue) || 1) - 1) < .01;
  const zoomParam = fitted ? 'page-width' : String(Math.round((Number(zoomValue) || 1) * 100));
  return apiRoot + '/pdf#page=' + safePage + '&zoom=' + zoomParam;
}

export function applyBrowserZoom() {
  state.originalFrame.src = browserOriginalURL(state.currentPage, state.zoom);
  by('fit').textContent = Math.abs(state.zoom - 1) < .01 ? text('适宽', 'Fit width') : Math.round(state.zoom * 100) + '%';
  state.trackedPosition = true;
  rememberPosition(true);
}

export function showBrowserPage(number, {restore = false, track = true, ocr = false} = {}) {
  const page = Math.max(1, Math.min(1000000, Math.trunc(number) || 1));
  state.currentPage = page;
  state.pageData = null;
  if (!hasAnnotationDraft())
    resetSelection();
  state.trackedPosition = track;
  if (!state.originalFrame) {
    state.originalFrame = document.createElement('iframe');
    state.originalFrame.className = 'browser-pdf';
    state.originalFrame.title = local('readerBrowserPDF', 'PDF 原件', 'Original PDF');
    state.originalFrame.setAttribute('referrerpolicy', 'no-referrer');
    by('viewport').append(state.originalFrame);
  }
  state.originalFrame.hidden = false;
  state.originalFrame.src = browserOriginalURL(page, state.zoom);
  by('pageSurface').hidden = true;
  by('empty').hidden = true;
  by('viewport').dataset.browserPdf = '1';
  by('ocr').hidden = true;
  updatePageControls();
  by('fit').textContent = Math.abs(state.zoom - 1) < .01 ? text('适宽', 'Fit width') : Math.round(state.zoom * 100) + '%';
  const u = new URL(location.href);
  u.searchParams.set('page', String(page));
  if (!restore) {
    for (const param of ['annotation', 'fingerprint', 'quote', 'start', 'end', 'ocr'])
      u.searchParams.delete(param);
  }
  if (window.SciStationNav?.commitURL)
    window.SciStationNav.commitURL(u, 'replace');
  else
    history.replaceState(null, '', u);
  by('pageStatus').textContent = text(
      '正在用浏览器内置阅读器显示本地 PDF 原件。翻页和缩放使用上方工具；页级文字层、框选批注和 OCR 需要 macOS PDFKit。论文笔记和返回文献库仍可用，原件不会上传。',
      'The local PDF is shown in the browser’s built-in viewer. Use the toolbar to change page and zoom. Page text, region annotations, and OCR need macOS PDFKit. Paper notes and returning to the library still work, and the original is not uploaded.');
  if (ocr)
    message(text('页面 OCR 需要 macOS Vision。已打开 PDF 原件，未上传。', 'Page OCR needs macOS Vision. The original PDF is open and was not uploaded.'));
  if (track)
    rememberPosition(true);
}

export function registerShellReader() {
  window.SciShellReader = () => {
    if (!state.paper) return null;
    const quote = state.selection?.selected_text || '';
    const idx = state.selection?.selectionStart;
    const valid = Boolean(quote && state.pageData && Number.isInteger(idx) && state.pageData.text.slice(idx, idx + quote.length) === quote);
    const offset = valid ? Array.from(state.pageData.text.slice(0, idx).replace(/\r\n?/g, '\n')).length : 0;
    return {
      id: state.paper.id,
      title: state.paper.title,
      page: state.paper.has_pdf ? state.currentPage : 0,
      quote,
      citation: valid ? {kind: 'paper', id: paperID, page: state.currentPage, hash: state.paper.file_sha256, quote, offset} : null
    };
  };
}

export function scrollToBox(box) {
  if (box)
    by('viewport').scrollTop = Math.max(0, box.y * by('pageSurface').clientHeight - 100);
}

export function focusWord(range) {
  const word = state.pageData?.words.find(w => w.start < range.end && w.end > range.start);
  if (word)
    scrollToBox(word.box);
  return Boolean(word);
}

export function quoteRange(quote, start, end, annotation) {
  if (start != null || end != null) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || end <= start || end > state.pageData.text.length || state.pageData.text.slice(start, end) !== quote)
      return null;
    return {start, end};
  }
  let at = state.pageData.text.indexOf(quote);
  if (at < 0)
    return null;
  if (state.pageData.text.indexOf(quote, at + 1) < 0)
    return {start: at, end: at + quote.length};

  // Older marks have geometry but no exact character range. Locate a
  // repeated quote only when the saved mark favors one displayed occurrence.
  const box = annotation?.rects?.[0];
  if (!box)
    return null;
  const matches = [];
  while (at >= 0) {
    const matchEnd = at + quote.length;
    const b = state.pageData.words.find(w => w.start < matchEnd && w.end > at)?.box;
    if (b && b.x < box.x + box.width && b.x + b.width > box.x &&
        b.y < box.y + box.height && b.y + b.height > box.y)
      matches.push({start: at, end: matchEnd});
    at = state.pageData.text.indexOf(quote, at + 1);
  }
  return matches.length === 1 ? matches[0] : null;
}

export async function goPage(number, {restore = false, track = true, scroll = 0, ocr = false} = {}) {
  if (!Number.isFinite(number))
    return;
  if (state.browserPDF)
    return showBrowserPage(number, {restore, track, ocr});
  if (!state.nativeAvailable)
    return;
  const page = Math.max(1, Math.min(state.pageCount, Math.trunc(number)));
  setRegionMode(false);
  state.currentPage = page;
  const ticket = ++state.requestNumber;
  if (!hasAnnotationDraft())
    resetSelection();
  state.trackedPosition = track;
  state.pageData = null;
  by('pageStatus').textContent = '正在读取第 ' + page + ' 页…';
  updatePageControls();
  by('textLayer').replaceChildren();
  by('highlights').replaceChildren();
  by('pageImage').removeAttribute('src');
  by('pageSurface').hidden = true;
  try {
    const data = state.recognized.get(page) || await fetchJSON(apiRoot + '/pages/' + page + (ocr ? '/ocr' : ''));
    if (ocr)
      state.recognized.set(page, data);
    if (ticket !== state.requestNumber)
      return;
    const image = new Image();
    image.alt = 'PDF 第 ' + page + ' 页';
    image.src = apiRoot + '/pages/' + page + '/image';
    await image.decode();
    if (ticket !== state.requestNumber)
      return;
    const frag = document.createDocumentFragment();
    data.words.forEach((w, i) => {
      const el = node('span', w.text);
      el.dataset.i = i;
      el.style.left = w.box.x * 100 + '%';
      el.style.top = w.box.y * 100 + '%';
      el.style.fontFamily = 'serif';
      frag.append(el);
      if (i + 1 < data.words.length)
        frag.append(document.createTextNode(data.text.slice(w.end, data.words[i + 1].start)));
    });
    state.pageData = data;
    by('textLayer').replaceChildren(frag);
    by('pageImage').src = image.src;
    by('pageImage').alt = image.alt;
    by('pageSurface').style.aspectRatio = data.width + ' / ' + data.height;
    by('empty').hidden = true;
    by('pageSurface').hidden = false;
    applyZoom();
    paintMarks();
    by('viewport').scrollTop = scroll * scrollExtent();
    if (state.found && state.found.page === page)
      focusWord(state.found);

    by('ocr').hidden = Boolean(data.words.length) || Boolean(data.ocr);
    by('pageStatus').textContent = data.ocr ? '第 ' + page + ' 页 · 本地识别文本，请对照原页' :
        data.words.length                   ? '第 ' + page + ' 页 · 拖选文字可批注或送入圆桌' :
                                              '第 ' + page + ' 页 · 此页没有可选择的文本层';
    const u = new URL(location.href);
    u.searchParams.set('page', String(page));
    if (!restore) {
      for (const param of ['annotation', 'fingerprint', 'quote', 'start', 'end', 'ocr'])
        u.searchParams.delete(param);
    }
    if (window.SciStationNav?.commitURL)
      window.SciStationNav.commitURL(u, 'replace');
    else
      history.replaceState(null, '', u);
    if (!restore)
      rememberPosition(true);
  } catch (err) {
    if (ticket !== state.requestNumber)
      return;
    by('pageStatus').textContent = '';
    displayEmpty(errorText(err), true);
  }
}
