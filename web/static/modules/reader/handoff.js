import {SciStationModules} from "../shared/research-modules.js";
import {apiRoot, by, errorText, fetchJSON, message, projectID, state, text} from "./state.js";

export function updateMeetings() {
  const p = state.projects.find(x => x.id === by('projectSelect').value), el = by('sessionSelect');
  el.replaceChildren(new Option('新建圆桌', ''));
  if (p)
    state.sessions.filter(s => s.project_id === p.id && s.status !== 'closed')
        .forEach(s => el.append(new Option(s.title || s.topic || text('已有圆桌', 'Existing Roundtable'), s.id)));
  by('submitHandoff').disabled = !p;
}

export async function openHandoff(a) {
  if (!a?.selected_text)
    return;
  if (Array.from(a.selected_text).length > 2800) {
    message('一条会议摘录最多 2,800 字符，请缩小选段。');
    return;
  }
  const result =
      await Promise.all([fetchJSON('/api/research/projects'), fetchJSON('/api/studio/sessions')]);
  state.projects = result[0].filter(p => state.paper.project_ids?.includes(p.id));
  state.sessions = Array.isArray(result[1]) ? result[1] : result[1].sessions || [];
  if (!state.projects.length) {
    message('请先在文献库中将论文加入一个科研项目。');
    return;
  }
  const allowed = await Promise.all(state.projects.map(async project => {
    try {
      const modules = await SciStationModules.load(project.id);
      return SciStationModules.isEnabled(modules, "ai-lab");
    } catch { return false; }
  }));
  state.projects = state.projects.filter((_, index) => allowed[index]);
  if (!state.projects.length) {
    message(text("此论文的项目均未启用 AI。", "AI is unavailable for this paper’s projects."));
    return;
  }
  state.handoffSelection = a;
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

export function verifyExcerpt(source) {
  return fetchJSON(apiRoot + '/verify-evidence', 'POST', {
    page: source.page,
    quote: source.quote,
    sourceHash: source.fingerprint,
    annotationId: source.annotationId,
    selectionStart: source.selectionStart,
    selectionEnd: source.selectionEnd,
    ocr: source.ocr
  });
}

export async function submitHandoff() {
  const submit = by('submitHandoff');
  if (!state.handoffSelection || !by('projectSelect').value || submit.disabled)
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
  const dialog = by('handoffDialog');
  submit.disabled = true;
  try {
    await verifyExcerpt(payload);
    if (!dialog.open || by('projectSelect').value !== projectId || by('sessionSelect').value !== sessionId)
      return;
    sessionStorage.setItem('sci-station.paper-handoff', JSON.stringify(payload));
    const path = new URL('/studio', location.origin);
    path.searchParams.set('project', projectId);
    if (sessionId)
      path.searchParams.set('session', sessionId);
    path.searchParams.set('fromReader', '1');
    location.assign(path);
  } catch (e) {
    dialog.close();
    message(errorText(e));
  } finally {
    submit.disabled = !by('projectSelect').value;
  }
}
