import {requestJSON} from "../shared/http.js";
import {SciContextRail} from "../shell/context-rail.js";
import {bindClaimAction, knowledgeClaim, pdfKnowledgeSource, projectPaper, sourceBindingHint, startKnowledgeHandoff} from "../shared/knowledge-entry.js";
import {apiRoot, button, by, errorText, local, message, node, projectID, state, text} from "./state.js";
import {activateSelected, hasAnnotationDraft, resetSelection} from "./selection.js";
import {goPage, paintMarks, scrollToBox} from "./viewport.js";
import {openHandoff} from "./handoff.js";

export function bindReaderClaimActions() {
  if (!projectID) return;
  const noteAction = by('draftClaimNote'), selectionAction = by('draftClaimSelection');
  if (noteAction) noteAction.hidden = false;
  if (selectionAction) selectionAction.hidden = false;
  bindClaimAction(noteAction, async () => {
    const notes = by('notes'), paper = state.paper;
    const statement = notes.value.slice(notes.selectionStart, notes.selectionEnd);
    const draft = knowledgeClaim({statement, origin: "manual", tool: "reader",
      sourceHint: text("论文笔记选段已作为读者推断填入。请绑定支持它的本地 PDF 页或 Markdown 行。",
        "The selected paper note is a reader inference. Bind a supporting local PDF page or Markdown line range."),
    });
    if (!paper) return;
    await startKnowledgeHandoff({project: projectID, paperID: paper.id,
      isCurrent: () => state.paper === paper,
      build: async (project, request) => {
        if (!await projectPaper(project, paper.id, request)) throw new Error(text(
          "当前项目已无法访问此论文。", "This project can no longer access the paper."));
        return draft;
      },
    });
  }, message);
  bindClaimAction(selectionAction, async () => {
    const paper = state.paper, selected = state.selection;
    if (!paper || !selected?.selected_text) return;
    await startKnowledgeHandoff({project: projectID, paperID: paper.id,
      isCurrent: () => state.paper === paper && state.selection === selected,
      build: async (project, request) => {
        const source = await pdfKnowledgeSource(project, {
          paperId: paper.id, sourceHash: paper.file_sha256, page: selected.page,
          quote: selected.selected_text, annotationId: selected.id,
          selectionStart: selected.selectionStart, selectionEnd: selected.selectionEnd, ocr: selected.ocr,
        }, request).catch(() => null);
        return knowledgeClaim({statement: selected.selected_text, origin: "manual", claimOrigin: "source_statement",
          tool: "reader", sources: source ? [source] : [], sourceHint: source ? undefined : sourceBindingHint()});
      },
    });
  }, message);
}

export function showTab(notes) {
  by('annTab').setAttribute('aria-selected', String(!notes));
  by('notesTab').setAttribute('aria-selected', String(notes));
  by('annotPanel').hidden = notes;
  by('notesPanel').hidden = !notes;
  SciContextRail?.show('inspector');
}

export function focusInspector() {
  by(by('notesPanel').hidden ? 'annTab' : 'notesTab').focus();
}

export function annotationConflict() {
  by('reloadAnnotations').hidden = false;
  message('批注已有更新。读取最新批注时会保留当前草稿。');
}

export function renderAnn() {
  const host = by('annotations');
  host.replaceChildren();
  by('annotationCount').textContent = local('readerAnnotationCount', `${state.annotations.length} 条`, `${state.annotations.length} annotations`, state.annotations.length);
  if (!state.annotations.length) {
    host.append(node('p', '在原文中拖选文字，即可保存第一条批注。', 'muted'));
    return;
  }
  const observedRevision = state.paper.revision;
  const items = [...state.annotations].sort(
      (a, b) => a.page - b.page || String(a.created_at).localeCompare(String(b.created_at)));
  items.forEach(a => {
    const card = node('article', null, 'ann-card');
    card.id = 'annotation-' + a.id;
    const actions = node('div', null, 'ann-actions');
    actions.append(button('第 ' + a.page + ' 页', async () => {
      await goPage(a.page);
      if (state.currentPage === a.page)
        scrollToBox(a.rects?.[0]);
    }, 'button ghost small provenance-link where'));
    actions.append(button('编辑', async () => {
      if (hasAnnotationDraft()) {
        message(text('先保存或取消当前批注草稿。', 'Save or cancel the current annotation draft first.'));
        return;
      }
      await goPage(a.page);
      if (state.currentPage === a.page && activateSelected(a, true, observedRevision))
        by('comment').focus();
    }));
    if (a.selected_text)
      actions.append(button('入会', event => openHandoff(a, event.currentTarget)));
    const remove = button('删除', async () => {
      if (remove.dataset.confirm !== 'yes') {
        remove.dataset.confirm = 'yes';
        remove.textContent = text('确认删除', 'Confirm deletion');
        return;
      }
      try {
        await requestJSON(apiRoot + '/annotations/' + encodeURIComponent(a.id) + '?revision=' + observedRevision, {method: 'DELETE'});
      } catch (err) {
        if (err.status !== 409) throw err;
        annotationConflict();
        return;
      }
      if (state.selection?.id === a.id && !hasAnnotationDraft())
        resetSelection();
      await refreshRevision();
    }, "button danger small");
    actions.append(remove);
    card.append(actions);
    if (a.selected_text)
      card.append(node('blockquote', a.selected_text, 'provenance-rail'));
    else if (a.rects?.length)
      card.append(node('p', '原文区域', 'muted'));
    if (a.note)
      card.append(node('p', a.note));
    host.append(card);
  });
}

export function applyPaperSnapshot(updated, {replaceNote = false} = {}) {
  if (updated.revision < state.paper.revision)
    updated = state.paper;
  const updatedNotes = updated.notes || '';
  // Advance the base of an unrelated draft only if its saved content is unchanged.
  if (updatedNotes === state.savedNote)
    state.noteRevision = updated.revision;
  if (!state.editingNote || replaceNote) {
    state.savedNote = updatedNotes;
    by('notes').value = state.savedNote;
    state.noteRevision = updated.revision;
  }
  const latestAnnotations = updated.annotations || [];
  if (state.editingAnnotation) {
    const latest = latestAnnotations.find(a => a.id === state.editingAnnotation.id);
    if (latest && JSON.stringify(latest) === JSON.stringify(state.selection))
      state.editingAnnotation.revision = updated.revision;
  }
  state.paper = updated;
  state.annotations = latestAnnotations;
  renderAnn();
  paintMarks();
}

export async function refreshRevision() {
  applyPaperSnapshot(await requestJSON(apiRoot));
  by('reloadAnnotations').hidden = true;
}

export async function saveAnnotation() {
  if (!state.selection || by('saveSelection').disabled)
    return;
  const saving = state.selection, edit = state.editingAnnotation;
  const payload = {
    page: state.selection.page,
    kind: by('kind').value,
    selected_text: state.selection.selected_text,
    note: by('comment').value.trim(),
    color: state.selection.color || '#edc947',
    rects: state.selection.rects,
    selectionStart: state.selection.selectionStart,
    selectionEnd: state.selection.selectionEnd,
    ocr: state.selection.ocr
  };
  for (const id of ['saveSelection', 'comment', 'kind'])
    by(id).disabled = true;
  try {
    await requestJSON(
        apiRoot + '/annotations' + (edit ? '/' + encodeURIComponent(edit.id) + '?revision=' + edit.revision : ''),
        {method: edit ? 'PUT' : 'POST', body: payload});
    if (state.selection === saving) {
      resetSelection();
      window.getSelection()?.removeAllRanges();
    }
    await refreshRevision();
    message('已保存批注。');
  } catch (e) {
    if (e.status === 409) annotationConflict();
    else message(errorText(e));
  } finally {
    for (const id of ['saveSelection', 'comment', 'kind'])
      by(id).disabled = false;
  }
}

export async function saveNote() {
  if (!state.paper || !state.editingNote || state.savingNote)
    return;
  const draft = by('notes').value;
  state.savingNote = true;
  by('saveNotes').disabled = true;
  try {
    const fresh = await requestJSON(apiRoot, {method: 'PUT', body: {revision: state.noteRevision, notes: draft}});
    state.savedNote = draft;
    state.noteRevision = fresh.revision;
    state.editingNote = by('notes').value !== draft;
    applyPaperSnapshot(fresh);
    by('notesStatus').textContent = state.editingNote ? text('有未保存的更改', 'Unsaved changes') : text('已保存', 'Saved');
    by('reloadNote').hidden = true;
  } catch (e) {
    by('notesStatus').textContent = e.status === 409 ?
        '已有较新的保存版本。当前草稿仍在编辑器中，可复制草稿后重新读取。' :
        errorText(e);
    by('reloadNote').hidden = e.status !== 409;
  } finally {
    state.savingNote = false;
    by('saveNotes').disabled = !state.editingNote;
  }
}
