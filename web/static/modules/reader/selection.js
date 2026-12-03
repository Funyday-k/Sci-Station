import {SciContextRail} from "../shell/context-rail.js";
import {by, local, message, pageLabel, state, text} from "./state.js";

export function resetSelection() {
  state.selection = null;
  state.editingAnnotation = null;
  by('selectionBox').hidden = true;
  by('handoff').disabled = true;
  updateClaimSelection();
  by('addHighlight').disabled = true;
  by('comment').value = '';
  SciContextRail?.update();
}

export function hasAnnotationDraft() {
  return Boolean(state.selection && (by('comment').value !== (state.selection.note || '') ||
      by('kind').value !== (state.selection.kind || 'highlight')));
}

function updateClaimSelection() {
  const action = by('draftClaimSelection');
  if (action) action.disabled = !state.selection?.selected_text;
}

export function updateSelectionLabels() {
  by('saveSelection').textContent = state.editingAnnotation
    ? local('readerSaveChanges', '保存修改', 'Save changes')
    : local('readerSaveAnnotation', '保存批注', 'Save annotation');
  by('selectionPage').textContent = state.selection ? pageLabel(state.selection.page) : '';
}

export function activateSelected(value, editing = false, revision = 0) {
  if (hasAnnotationDraft()) {
    message(text('先保存或取消当前批注草稿。', 'Save or cancel the current annotation draft first.'));
    return false;
  }
  state.selection = value;
  state.editingAnnotation = editing ? {id: value.id, revision} : null;
  by('selectedText').textContent = value.selected_text || `${pageLabel(value.page)} · ${text('已选原文区域', 'Selected region')}`;
  by('selectionBox').hidden = false;
  by('handoff').disabled = !value.selected_text;
  updateClaimSelection();
  by('addHighlight').disabled = false;
  by('comment').value = value.note || '';
  by('kind').value = value.kind || 'highlight';
  updateSelectionLabels();
  SciContextRail?.update();
  return true;
}

export function collectSelection() {
  const s = window.getSelection();
  if (!s || !s.rangeCount || s.isCollapsed)
    return;
  const r = s.getRangeAt(0), layer = by('textLayer');
  if (!layer.contains(r.startContainer) || !layer.contains(r.endContainer))
    return;
  const selected = s.toString().trim();
  if (!selected || !state.pageData)
    return;
  const parts = Array.from(layer.children).filter(el => r.intersectsNode(el));
  if (!parts.length)
    return;
  const bounds = layer.getBoundingClientRect(), rects = [];
  for (const el of parts) {
    const part = document.createRange();
    part.selectNodeContents(el);
    if (el.contains(r.startContainer))
      part.setStart(r.startContainer, r.startOffset);
    if (el.contains(r.endContainer))
      part.setEnd(r.endContainer, r.endOffset);
    const b = part.getBoundingClientRect();
    const left = Math.max(bounds.left, b.left), right = Math.min(bounds.right, b.right);
    const top = Math.max(bounds.top, b.top), bottom = Math.min(bounds.bottom, b.bottom);
    if (right > left && bottom > top) {
      const rect = {
        x: (left - bounds.left) / bounds.width,
        y: (top - bounds.top) / bounds.height,
        width: (right - left) / bounds.width,
        height: (bottom - top) / bounds.height
      };
      const last = rects[rects.length - 1];
      if (last && Math.abs(last.y - rect.y) < .003 && Math.abs(last.height - rect.height) < .004 &&
          rect.x >= last.x && rect.x - (last.x + last.width) < .015) {
        last.width = rect.x + rect.width - last.x;
      } else
        rects.push(rect);
    }
  }
  if (!rects.length)
    return;
  // Reconstruct source whitespace between consecutive words; WebKit selection
  // may insert line breaks between absolutely positioned spans.
  const i = Number(parts[0].dataset.i), j = Number(parts[parts.length - 1].dataset.i);
  const first = state.pageData.words[i], last = state.pageData.words[j];
  const start = first.start +
      (r.startContainer.nodeType === 3 && parts[0].contains(r.startContainer) ? r.startOffset : 0);
  const end = last.start +
      (r.endContainer.nodeType === 3 && parts[parts.length - 1].contains(r.endContainer) ?
           r.endOffset :
           last.text.length);
  const sourceText = state.pageData.text.slice(start, end);
  const quote = sourceText.trim();
  if (!quote)
    return;
  const selectionStart = start + sourceText.length - sourceText.trimStart().length;
  const selectionEnd = selectionStart + quote.length;
  if (state.selection && !state.editingAnnotation && state.selection.page === state.currentPage &&
      state.selection.selectionStart === selectionStart && state.selection.selectionEnd === selectionEnd)
    return;
  activateSelected({
    page: state.currentPage, selected_text: quote, selectionStart, selectionEnd, ocr: Boolean(state.pageData.ocr),
    rects, kind: 'highlight', color: '#edc947', note: ''
  });
}

export function setRegionMode(on) {
  state.regionMode = on;
  by('regionButton').setAttribute('aria-pressed', String(on));
  by('pageSurface').classList.toggle('region-mode', on);
  if (!on && state.drag) {
    state.drag.el.remove();
    state.drag = null;
  }
}

export function relativePoint(e) {
  const bounds = by('pageSurface').getBoundingClientRect();
  const clip = n => Math.max(0, Math.min(1, n));
  return {
    x: clip((e.clientX - bounds.left) / bounds.width),
    y: clip((e.clientY - bounds.top) / bounds.height)
  };
}

export function boxBetween(a, b) {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y)
  };
}
