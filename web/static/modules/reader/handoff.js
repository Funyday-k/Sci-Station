import {requestJSON} from "../shared/http.js";
import {SciStationModules} from "../shared/research-modules.js";
import {apiRoot, by, errorText, local, message, projectID, state, text} from "./state.js";

let handoffEpoch = 0, handoffOpener = null, pendingEpoch = null;

export function updateMeetings() {
  const p = state.projects.find(x => x.id === by('projectSelect').value), el = by('sessionSelect');
  el.replaceChildren(new Option(local('readerNewTable', '新建圆桌', 'New Roundtable'), ''));
  if (p)
    state.sessions.filter(s => s.project_id === p.id && s.status !== 'closed')
        .forEach(s => el.append(new Option(s.title || s.topic || text('已有圆桌', 'Existing Roundtable'), s.id)));
  by('submitHandoff').disabled = !p || pendingEpoch === handoffEpoch;
}

export async function openHandoff(a, opener = document.activeElement) {
  if (!a?.selected_text)
    return;
  if (Array.from(a.selected_text).length > 2800) {
    message('一条会议摘录最多 2,800 字符，请缩小选段。');
    return;
  }
  const epoch = ++handoffEpoch;
  const [projects, sessions] =
      await Promise.all([requestJSON('/api/research/projects'), requestJSON('/api/studio/sessions')]);
  if (epoch !== handoffEpoch) return;
  const linked = projects.filter(p => state.paper.project_ids?.includes(p.id));
  if (!linked.length) {
    message('请先在文献库中将论文加入一个科研项目。');
    return;
  }
  const allowed = await Promise.all(linked.map(async project => {
    try {
      const modules = await SciStationModules.load(project.id);
      return SciStationModules.isEnabled(modules, "ai-lab");
    } catch { return false; }
  }));
  if (epoch !== handoffEpoch) return;
  const eligible = linked.filter((_, index) => allowed[index]);
  if (!eligible.length) {
    message(text("此论文的项目均未启用 AI。", "AI is unavailable for this paper’s projects."));
    return;
  }
  state.projects = eligible;
  state.sessions = Array.isArray(sessions) ? sessions : sessions.sessions || [];
  state.handoffSelection = a;
  handoffOpener = opener;
  by('handoffQuote').textContent = a.selected_text;
  const select = by('projectSelect');
  select.replaceChildren();
  state.projects.forEach(p => select.append(new Option(p.name, p.id)));
  const intended = [projectID, ...(state.paper.project_ids || [])].find(id => state.projects.some(p => p.id === id));
  if (intended)
    select.value = intended;
  updateMeetings();
  by('handoffDialog').showModal();
}

export function finishHandoff() {
  if (by('handoffDialog').open) return;
  state.handoffSelection = null;
  if (handoffOpener?.isConnected) handoffOpener.focus();
  handoffOpener = null;
}

export function verifyExcerpt(source) {
  const body = {
    page: source.page,
    quote: source.quote,
    sourceHash: source.fingerprint,
    annotationId: source.annotationId,
    selectionStart: source.selectionStart,
    selectionEnd: source.selectionEnd,
    ocr: source.ocr
  };
  return requestJSON(apiRoot + '/verify-evidence', {method: 'POST', body});
}

export async function submitHandoff() {
  const submit = by('submitHandoff'), dialog = by('handoffDialog');
  if (!dialog.open || !state.handoffSelection || !by('projectSelect').value || submit.disabled)
    return;
  const projectId = by('projectSelect').value, sessionId = by('sessionSelect').value;
  const payload = {
    projectId,
    paperId: state.paper.id,
    title: state.paper.title,
    page: state.handoffSelection.page,
    quote: state.handoffSelection.selected_text,
    fingerprint: state.paper.file_sha256 || '',
    annotationId: state.handoffSelection.id || '',
    selectionStart: state.handoffSelection.selectionStart,
    selectionEnd: state.handoffSelection.selectionEnd,
    ocr: state.handoffSelection.ocr || undefined,
    sessionId
  };
  const projectGeneration = state.projects.find(project => project.id === projectId)?.conversationGeneration;
  if (projectGeneration) payload.projectGeneration = projectGeneration;
  const epoch = handoffEpoch;
  const isCurrent = () => dialog.open && epoch === handoffEpoch &&
    by('projectSelect').value === projectId && by('sessionSelect').value === sessionId;
  pendingEpoch = epoch;
  submit.disabled = true;
  try {
    await verifyExcerpt(payload);
    if (!isCurrent())
      return;
    sessionStorage.setItem('sci-station.paper-handoff', JSON.stringify(payload));
    const path = new URL('/studio', location.origin);
    path.searchParams.set('project', projectId);
    if (sessionId)
      path.searchParams.set('session', sessionId);
    path.searchParams.set('fromReader', '1');
    location.assign(path);
  } catch (e) {
    if (isCurrent()) {
      dialog.close();
      message(errorText(e));
    }
  } finally {
    if (pendingEpoch === epoch) pendingEpoch = null;
    if (epoch === handoffEpoch) submit.disabled = !by('projectSelect').value;
  }
}
