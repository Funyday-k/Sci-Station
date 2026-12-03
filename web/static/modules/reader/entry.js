import {SciStationI18n} from "../shared/interface-language.js";
import {SciStationNav} from "../shell/workspace-nav.js";
import {SciReaderGraphSource} from "../shared/reader-graph-source.js";
import {initializeCitations} from "../shared/citation-panel.js";
import {SciContextRail, registerReaderContext} from "../shell/context-rail.js";
import {apiRoot, button, by, errorText, fetchJSON, flushPosition, inputs, local, message, node, paperID, place, projectID, rememberPosition, sourceNotice, state, text} from "./state.js";
import {activateSelected, boxBetween, collectSelection, hasAnnotationDraft, relativePoint, resetSelection, setRegionMode, updateSelectionLabels} from "./selection.js";
import {applyBrowserZoom, applyZoom, displayEmpty, focusWord, goPage, paintMarks, quoteRange, readerContext, scrollToBox, updatePageControls} from "./viewport.js";
import {applyPaperSnapshot, bindReaderClaimActions, focusInspector, refreshRevision, renderAnn, saveAnnotation, saveNote, showTab} from "./inspector.js";
import {finishHandoff, openHandoff, submitHandoff, updateMeetings, verifyExcerpt} from "./handoff.js";
import {advanceFind, findText, showFind} from "./search.js";

initializeCitations();
registerReaderContext(readerContext);

export async function restoreReaderPosition() {
  const fingerprint = inputs.get('fingerprint');
  const annotationId = inputs.get('annotation');
  const quoteParam = inputs.get('quote');
  const isCitation = Boolean(fingerprint || annotationId || quoteParam);
  const annot = state.annotations.find(a => a.id === annotationId);
  const saved = state.paper.reading_position?.sourceHash === state.paper.file_sha256 ? state.paper.reading_position : null;
  state.zoom = Math.max(.55, Math.min(3, Number(saved?.zoom) || 1));
  const requested = Number(inputs.get('page')) || annot?.page || saved?.page || 1;
  const sourceAnn = annot?.page === requested && (!quoteParam || quoteParam === annot.selected_text) ? annot : null;
  const source = {
    page: requested,
    quote: quoteParam || sourceAnn?.selected_text,
    annotationId,
    fingerprint,
    selectionStart: inputs.has('start') ? Number(inputs.get('start')) : sourceAnn?.selectionStart,
    selectionEnd: inputs.has('end') ? Number(inputs.get('end')) : sourceAnn?.selectionEnd,
    ocr: inputs.get('ocr') === '1' || (!quoteParam && sourceAnn?.ocr)
  };
  if (fingerprint && fingerprint !== state.paper.file_sha256) {
    sourceNotice('当前 PDF 与摘录保存的原件指纹不同。');
    await goPage(1, {restore: true, track: false});
    return;
  }
  if (source.quote && (fingerprint || quoteParam)) {
    try {
      await verifyExcerpt(source);
    } catch (e) {
      sourceNotice((state.browserPDF ?
          (e.status === 409 ?
              '摘录与当前 PDF 不一致，已打开第 1 页原件。页上定位需要 macOS PDFKit。' :
              '无法在本机核对摘录文字，已打开 PDF 原件对应页。精确核对需要 macOS PDFKit 或本机 Poppler。') :
          '无法核对保存的 PDF 摘录。') + errorText(e));
      await goPage(e.status === 409 ? 1 : requested, {restore: true, track: false});
      return;
    }
  }
  await goPage(requested, {
    restore: true,
    track: !isCitation,
    scroll: !isCitation && saved?.page === requested ? Number(saved.scroll) || 0 : 0,
    ocr: Boolean(source.ocr)
  });
  if (state.browserPDF) {
    if (source.quote || sourceAnn)
      sourceNotice(text(
          '已打开本地 PDF 原件的对应页。页上高亮和 OCR 定位需要 macOS PDFKit；批注原文仍列在侧栏。',
          'Opened the matching page of the local PDF. On-page highlights and OCR need macOS PDFKit; saved annotation text stays in the side panel.'));
    if (sourceAnn)
      document.getElementById('annotation-' + sourceAnn.id)?.scrollIntoView({block: 'nearest'});
    return;
  }
  if (!isCitation || !state.pageData || state.currentPage !== requested)
    return;
  if (source.quote) {
    const range = quoteRange(source.quote, source.selectionStart, source.selectionEnd, sourceAnn);
    if (range && focusWord(range)) {
      state.found = {page: requested, ...range};
      paintMarks();
    } else {
      sourceNotice('已打开原页，但无法定位所保存的选段。');
    }
  } else if (sourceAnn) {
    scrollToBox(sourceAnn.rects?.[0]);
  }
  if (sourceAnn)
    document.getElementById('annotation-' + sourceAnn.id)?.scrollIntoView({block: 'nearest'});
}

export async function initialize() {
  await SciStationI18n.ready;
  updatePageControls();
  by('home').href = '/research?view=papers' + (projectID ? '&project=' + encodeURIComponent(projectID) : '');
  by('title').textContent = local('routePDFReader', 'PDF 阅读器', 'PDF Reader');
  by('empty').textContent = local('readerOpening', '正在打开论文…', 'Opening paper…');
  if (!paperID) {
    displayEmpty(text('未选择论文，请从科研工作区打开。', 'Open a paper from the research workspace.'));
    return;
  }
  try {
    state.paper = await fetchJSON(apiRoot);
    document.title = state.paper.title + ' · Sci-Station';
    by('title').textContent = state.paper.title;
    by('title').title = state.paper.title;
    const bylineText = [
      (state.paper.authors || []).join('、'), state.paper.year || '', state.paper.doi || state.paper.arxiv || ''
    ].filter(Boolean).join(' · ');
    by('byline').textContent = bylineText;
    by('byline').title = bylineText;
    by('byline').hidden = !bylineText;
    by('bib').href = apiRoot + '/bibtex';
    by('bib').hidden = false;
    state.savedNote = state.paper.notes || '';
    state.noteRevision = state.paper.revision;
    by('notes').value = state.savedNote;
    SciReaderGraphSource.open(state.paper, inputs, by, showTab);
    state.annotations = state.paper.annotations || [];
    renderAnn();
    if (!state.paper.has_pdf) {
      if (inputs.has('fingerprint'))
        sourceNotice('此论文当前缺少摘录所引用的 PDF 原件。');
      displayEmpty(text('此条文献暂未附有本地 PDF。', 'This paper has no local PDF.'));
      const controls = node('div', null, 'actions');
      const file = node('input');
      file.type = 'file';
      file.accept = 'application/pdf,.pdf';
      file.hidden = true;
      const attach = button('上传本地 PDF', () => file.click());
      const remote = button('获取在线 PDF', () => attachPDF(null));
      async function attachPDF(blob) {
        attach.disabled = remote.disabled = true;
        try {
          if (blob) {
            const data = new FormData();
            data.append('file', blob);
            const res =
                await fetch(apiRoot + '/pdf', {method: 'POST', headers: {'X-Roundtable': '1'}, body: data});
            if (!res.ok) {
              let e;
              try {
                e = await res.json();
              } catch {
              }
              throw new Error(e?.error || '上传 PDF 失败');
            }
          } else
            await fetchJSON(apiRoot + '/pdf', 'POST', {});
          location.reload();
        } catch (err) {
          message(errorText(err));
        } finally {
          attach.disabled = remote.disabled = false;
        }
      }
      file.onchange = () => {
        if (file.files[0])
          attachPDF(file.files[0]);
      };
      controls.append(file, attach);
      if (state.paper.url || state.paper.doi || state.paper.arxiv)
        controls.append(remote);
      by('empty').append(controls);
      if (state.paper.url && /^https?:\/\//i.test(state.paper.url)) {
        const u = node('a', '打开文献来源 ↗');
        u.href = state.paper.url;
        u.target = '_blank';
        u.rel = 'noopener';
        by('empty').append(u);
      }
      return;
    }
    by('exportMarkdown').href = apiRoot + '/markdown';
    by('exportMarkdown').hidden = false;
    by('original').href = apiRoot + '/pdf';
    by('original').hidden = false;
    const info = await fetchJSON(apiRoot + '/pages');
    if (info.renderer === 'browser') {
      state.browserPDF = true;
      state.pageCount = 0;
      state.nativeAvailable = false;
      updatePageControls();
      await restoreReaderPosition();
      return;
    }
    state.pageCount = info.pages;
    state.nativeAvailable = true;
    await restoreReaderPosition();
  } catch (err) {
    displayEmpty(errorText(err), Boolean(state.paper?.has_pdf));
  }
}

by('prev').onclick = () => goPage(state.currentPage - 1);
by('next').onclick = () => goPage(state.currentPage + 1);
by('pageNo').onchange = () => goPage(Number(by('pageNo').value));

by('larger').onclick = () => {
  state.zoom = Math.min(3, state.zoom + .2);
  if (state.browserPDF) {
    applyBrowserZoom();
    return;
  }
  applyZoom();
  state.trackedPosition = true;
  rememberPosition(true);
};
by('smaller').onclick = () => {
  state.zoom = Math.max(.55, state.zoom - .2);
  if (state.browserPDF) {
    applyBrowserZoom();
    return;
  }
  applyZoom();
  state.trackedPosition = true;
  rememberPosition(true);
};
by('fit').onclick = () => {
  state.zoom = 1;
  if (state.browserPDF) {
    applyBrowserZoom();
    return;
  }
  applyZoom();
  state.trackedPosition = true;
  rememberPosition(true);
};

by('findButton').onclick = () => {
  if (state.browserPDF) {
    message(text(
        '全文查找和高亮需要 macOS PDFKit 文字层。可使用 PDF 原件视图里阅读器自带的查找，结果不会写回批注。',
        'Find and highlights need the macOS PDFKit text layer. Use the built-in PDF viewer’s find; matches are not saved as annotations.'));
    return;
  }
  showFind(by('findBar').hidden);
};
by('closeFind').onclick = () => showFind(false);
by('findBar').addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  showFind(false);
});
by('searchForm').onsubmit = findText;
by('reader-inspect').onclick = event => {
  SciContextRail?.toggle('inspector', event?.currentTarget || by('reader-inspect'));
  if (!by('reader-inspector').hidden) focusInspector();
};
by('reader-close').onclick = () => SciContextRail?.close();
by('reader-pin').onclick = () => SciContextRail?.pin();
by('annTab').onclick = () => showTab(false);
by('notesTab').onclick = () => showTab(true);
by('notes').oninput = () => {
  state.editingNote = by('notes').value !== state.savedNote;
  by('saveNotes').disabled = !state.editingNote || state.savingNote;
  by('notesStatus').textContent = state.editingNote ? text('有未保存的更改', 'Unsaved changes') : '';
};
by('reloadAnnotations').onclick = async () => {
  try {
    await refreshRevision();
    message('已读取最新批注。');
  } catch (err) {
    message(errorText(err));
  }
};
by('saveNotes').onclick = saveNote;
bindReaderClaimActions();
by('reloadNote').onclick = async () => {
  try {
    applyPaperSnapshot(await fetchJSON(apiRoot), {replaceNote: true});
    state.editingNote = false;
    by('saveNotes').disabled = true;
    by('notesStatus').textContent = text('已读取保存版本。', 'Saved version loaded.');
    by('reloadNote').hidden = true;
  } catch (e) {
    message(errorText(e));
  }
};

by('regionButton').onclick = () => {
  if (state.browserPDF) {
    message(text(
        '区域批注需要 macOS PDFKit。请在「论文笔记」中记录，或在 macOS 版打开原件后框选。',
        'Region annotations need macOS PDFKit. Record the note in Paper Notes, or open the original on macOS to select a region.'));
    return;
  }
  setRegionMode(!state.regionMode);
};
by('pageSurface').addEventListener('pointerdown', e => {
  if (!state.regionMode || !state.pageData || e.button !== 0)
    return;
  e.preventDefault();
  const el = node('span', null, 'region-draft');
  by('pageSurface').append(el);
  const point = relativePoint(e);
  state.drag = {point, el, pointer: e.pointerId};
  by('pageSurface').setPointerCapture(e.pointerId);
  place(el, boxBetween(point, point));
});
by('pageSurface').addEventListener('pointermove', e => {
  if (state.drag && state.drag.pointer === e.pointerId)
    place(state.drag.el, boxBetween(state.drag.point, relativePoint(e)));
});
by('pageSurface').addEventListener('pointerup', e => {
  if (!state.drag || state.drag.pointer !== e.pointerId)
    return;
  const rect = boxBetween(state.drag.point, relativePoint(e));
  by('pageSurface').releasePointerCapture(e.pointerId);
  setRegionMode(false);
  if (rect.width < .002 || rect.height < .002)
    return;
  showTab(false);
  if (activateSelected({page: state.currentPage, selected_text: '', kind: 'note', rects: [rect], note: ''}))
    by('comment').focus();
});
by('pageSurface').addEventListener('pointercancel', () => setRegionMode(false));

by('ocr').onclick = async () => {
  if (state.browserPDF) {
    message(text('页面 OCR 需要 macOS Vision。原件仍可在阅读器中查看，未上传。', 'Page OCR needs macOS Vision. The original stays in the reader and is not uploaded.'));
    return;
  }
  const target = state.currentPage;
  by('ocr').disabled = true;
  by('pageStatus').textContent = '正在本机识别页面文字…';
  try {
    const data = await fetchJSON(apiRoot + '/pages/' + target + '/ocr');
    state.recognized.set(target, data);
    if (target === state.currentPage) {
      await goPage(target);
      if (!data.words.length)
        by('pageStatus').textContent = '本页未识别到文字。';
    }
  } catch (e) {
    if (target === state.currentPage)
      by('pageStatus').textContent = errorText(e);
  } finally {
    by('ocr').disabled = false;
  }
};
by('textLayer').addEventListener('pointerup', () => setTimeout(collectSelection, 0));
by('textLayer').addEventListener('keyup', collectSelection);
by('addHighlight').onclick = () => {
  showTab(false);
  by('comment').focus();
};
by('saveSelection').onclick = saveAnnotation;
by('clearSelection').onclick = () => {
  resetSelection();
  window.getSelection()?.removeAllRanges();
};
by('handoff').onclick = () => openHandoff(state.selection, by('handoff')).catch(e => message(errorText(e)));
by('projectSelect').onchange = updateMeetings;
by('cancelHandoff').onclick = by('dismissHandoff').onclick = () => by('handoffDialog').close();
by('handoffDialog').addEventListener('close', finishHandoff);
by('handoffForm').onsubmit = event => {
  event.preventDefault();
  return submitHandoff();
};
window.addEventListener('resize', applyZoom);
window.addEventListener('sci:language', () => {
  updateSelectionLabels();
  applyZoom();
});
const viewport = by('viewport');
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(applyZoom).observe(viewport);
viewport.addEventListener('scroll', () => rememberPosition());
for (const event of ['wheel', 'pointerdown', 'keydown'])
  viewport.addEventListener(event, () => state.trackedPosition = true);
window.addEventListener('pagehide', flushPosition);
window.addEventListener('beforeunload', e => {
  void flushPosition();
  if (state.editingNote || hasAnnotationDraft()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

const moreButton = by('readerMoreButton');
const moreMenu = by('readerMoreMenu');
function moreItems() {
  return ['citation', 'exportMarkdown', 'bib', 'original']
    .map(id => by(id))
    .filter(item => item && !item.hidden);
}
function setMoreOpen(open, focusIndex) {
  if (!moreButton || !moreMenu) return;
  moreMenu.hidden = !open;
  moreButton.setAttribute('aria-expanded', String(open));
  if (open && focusIndex !== undefined) {
    const items = moreItems();
    if (items.length) {
      const index = ((focusIndex % items.length) + items.length) % items.length;
      items[index].focus?.();
    }
  }
}
if (moreButton && moreMenu) {
  moreButton.addEventListener('click', () => {
    const next = Boolean(moreMenu.hidden);
    setMoreOpen(next, next ? 0 : undefined);
  });
  moreButton.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setMoreOpen(true, 0);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setMoreOpen(true, -1);
    } else if (e.key === 'Escape' && !moreMenu.hidden) {
      e.preventDefault();
      setMoreOpen(false);
    }
  });
  moreMenu.addEventListener('keydown', e => {
    const items = moreItems();
    const current = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setMoreOpen(true, current < 0 ? 0 : current + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setMoreOpen(true, current < 0 ? -1 : current - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setMoreOpen(true, 0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setMoreOpen(true, -1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setMoreOpen(false);
      moreButton.focus?.();
    } else if (e.key === 'Tab') {
      setMoreOpen(false);
    }
  });
  document.addEventListener?.('click', e => {
    if (!moreMenu.hidden && !e.target?.closest?.('.reader-more-wrap')) {
      setMoreOpen(false);
    }
  });
  by('citation')?.addEventListener('click', () => setMoreOpen(false));
  by('exportMarkdown')?.addEventListener('click', e => {
    setMoreOpen(false);
    if (state.browserPDF) {
      e.preventDefault?.();
      message(text(
          '正文 Markdown 导出需要 macOS PDFKit 文字层。请在此阅读器查看 PDF 原件；扫描件 OCR 也仅在 macOS 可用。',
          'Markdown export needs the macOS PDFKit text layer. Read the original PDF here; scanned-page OCR is also available only on macOS.'));
    }
  });
  by('bib')?.addEventListener('click', e => {
    setMoreOpen(false);
    if (!state.dispatchingCommand && typeof SciStationNav?.command === 'function') {
      e.preventDefault?.();
      SciStationNav.command('bibtex');
    }
  });
  by('original')?.addEventListener('click', e => {
    setMoreOpen(false);
    if (!state.dispatchingCommand && document.body?.dataset?.nativeWorkspace !== undefined &&
        typeof SciStationNav?.command === 'function') {
      e.preventDefault?.();
      SciStationNav.command('externalPDF');
    }
  });
}

window.addEventListener('scistation:command', e => {
  const command = e.detail;
  if ((command === 'find' || command === 'findNext' || command === 'findPrevious') && state.browserPDF)
    message(text(
        '全文查找和高亮需要 macOS PDFKit 文字层。可使用 PDF 原件视图里阅读器自带的查找，结果不会写回批注。',
        'Find and highlights need the macOS PDFKit text layer. Use the built-in PDF viewer’s find; matches are not saved as annotations.'));
  else if (command === 'find' && state.nativeAvailable)
    showFind(true);
  else if (command === 'findNext' && state.nativeAvailable)
    void advanceFind(1);
  else if (command === 'findPrevious' && state.nativeAvailable)
    void advanceFind(-1);
  else if (command === 'save' && !by('notesPanel').hidden && !by('saveNotes').disabled)
    void saveNote();
  else if (command === 'save' && !by('annotPanel').hidden && state.selection)
    void saveAnnotation();
  else if (command === 'inspector') {
    SciContextRail?.show('inspector');
    focusInspector();
  } else if (command === 'bibtex' && !by('bib').hidden) {
    state.dispatchingCommand = true;
    try {
      by('bib').click();
    } finally {
      state.dispatchingCommand = false;
    }
  } else if ((command === 'externalPDF' || command === 'reveal') && state.paper?.has_pdf) {
    const action = command === 'reveal' ? 'reveal' : 'open';
    void fetchJSON(apiRoot + '/native-file', 'POST', {action}).catch(e => message(errorText(e)));
  } else
    return;
  e.preventDefault();
});

initialize();
