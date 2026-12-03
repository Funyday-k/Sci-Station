(() => {
  "use strict";
  const base = "/api/research/lab/sources/";
  const studio = "/api/studio/";
  const chars = text => Array.from(text);
  const text = (zh, en) => globalThis.window?.SciStationI18n?.text(zh, en) ?? zh;
  const states = {partial: ["未完成", "Incomplete"], error: ["失败", "Failed"], running: ["运行中", "Running"], ready: ["就绪", "Ready"], closed: ["已结束", "Closed"], done: ["完成", "Complete"], failed: ["失败", "Failed"], cancelled: ["已取消", "Cancelled"], interrupted: ["已中断", "Interrupted"], pending: ["等待", "Waiting"], skipped: ["已跳过", "Skipped"]};
  const statusText = state => states[state] ? text(...states[state]) : state;
  const contextMarkers = ["\n\n用户选用的项目技能 · ", "\n\n项目图谱资料（供核对）", "\n\n外部资源摘录（供核对）"];
  function messageText(value, initial = false) {
    const message = value || "";
    const header = initial && message.startsWith("科研工作流 · ");
    const marker = "\n\n研究问题\n";
    const first = header ? message.indexOf(marker) : -1;
    const body = first >= 0 ? message.slice(first + marker.length) : message;
    const end = contextMarkers.map(mark => body.indexOf(mark)).filter(i => i >= 0);
    return (end.length ? body.slice(0, Math.min(...end)) : body).trim();
  }

  // Textarea selection is in UTF-16 units. Store character offsets for Go.
  function selectedCitation(source, start, end) {
    const exact = source.text.slice(start, end);
    const quote = exact.trim();
    if (!quote || chars(quote).length > 1000) throw Error("请在预览中选择 1 至 1,000 字。");
    return {kind: source.kind, id: source.id, page: source.page || 0, hash: source.hash, quote,
      offset: (source.offset || 0) + chars(source.text.slice(0, start) + exact.slice(0, exact.length - exact.trimStart().length)).length};
  }
  function ownsRun(session, project) {
    if (!project || session?.seats?.length !== 1) return false;
    return project.global ? !session.project_id && !session.project : session.project_id === project.id;
  }

  function createSingle(req, project, topic, member, preset, materials) {
    const scope = project.global ? {scope: "global"} : {projectId: project.id};
    if (project.conversationGeneration) scope.conversationGeneration = project.conversationGeneration;
    return req(studio + "sessions", "POST", {...scope, topic,
      members: [member], preset, material_ids: materials.map(m => m.id), conversation_mode: "single", start_agenda_draft: false});
  }
  function advance(req, room, note, materials = []) {
    const body = {expected_round: room.rounds?.length || 0};
    if (note) body.note = note;
    if (materials.length) body.material_ids = materials.map(m => m.id);
    return req(studio + "sessions/" + encodeURIComponent(room.id) + "/run", "POST", body);
  }

  async function prepareQuestionSources(req, project, workflow, question, citations, options = {}) {
    const request = {workflow, projectId: project.id, scope: project.global ? "global" : "", citations};
    if (question?.trim()) {
      const found = await req(base + "question", "POST", {...request, question,
        currentPaper: options.currentPaper, visiblePaperIds: options.visiblePaperIds}) || [];
      if (found.length) {
        if (citations.length + found.length > 4) throw Error("每次最多选择四段原文。请先移除不相关的选段。");
        const preview = found.map(source => [source.title,
          (source.heading ? source.heading + " · " : "") + "L" + source.line + (source.endLine !== source.line ? "–" + source.endLine : ""),
          source.quote].join("\n")).join("\n\n");
        const confirm = options.confirm || globalThis.confirm;
        if (!confirm("发送问题，并将以下论文原文交给所选模型？\n\n" + preview)) return null;
        request.citations = citations.concat(found.map(({kind, id, offset, page, hash, quote}) => ({kind, id, offset, page, hash, quote})));
      }
    }
    return req(base + "prepare", "POST", request);
  }

  function recordedSource(material, project, index) {
    const text = material.excerpt || "", split = text.indexOf("\n\n"), headerEnd = text.indexOf("\n");
    if ((!text.startsWith("Sci-Station · 论文原文摘录 v1\n") && !text.startsWith("Sci-Station · 项目原文摘录 v1\n")) || split < 0) return null;
    let ref;
    try { ref = JSON.parse(text.slice(headerEnd + 1, split)); } catch { return null; }
    if (ref.projectId !== project) return null;
    const id = "S" + (index + 1), title = ref.title || material.name, quote = text.slice(split + 2);
    if (ref.paperId && Number.isInteger(ref.page)) {
      const query = new URLSearchParams({project, paper: ref.paperId, page: ref.page, fingerprint: ref.fingerprint, quote});
      if (Number.isInteger(ref.selectionStart) && Number.isInteger(ref.selectionEnd)) {
        query.set("start", ref.selectionStart); query.set("end", ref.selectionEnd);
      }
      if (ref.ocr) query.set("ocr", "1");
      return {id, title, quote, paper: ref.paperId, href: "/reader?" + query, label: "打开原文第 " + ref.page + " 页"};
    }
    if (["note", "material", "paper-markdown"].includes(ref.kind) && Number.isSafeInteger(ref.offset)) {
      const evidence = {sourceHash: ref.sha256, source: {projectId: project, kind: ref.kind, id: ref.id,
        offset: ref.offset, end: ref.end ?? ref.offset + chars(quote).length}};
      const where = ref.lineStart ? [ref.heading, "L" + ref.lineStart + (ref.lineEnd !== ref.lineStart ? "–" + ref.lineEnd : "")].filter(Boolean).join(" · ") : "";
      return {id, title, quote, paper: ref.kind === "paper-markdown" ? ref.id : "",
        href: window.SciEvidence.href(project, evidence), label: where ? "打开原文 · " + where : window.SciEvidence.label(evidence)};
    }
    return null;
  }

  function paperFromRun(room, project) {
    const ids = new Set((room?.materials || []).map((m, i) => recordedSource(m, project, i)?.paper).filter(Boolean));
    return ids.size === 1 ? ids.values().next().value : "";
  }

  const threadTitle = room => room.lab_thread?.title || room.title || messageText(room.topic, true).split("\n")[0] || text("研究对话", "Research chat");
  const threadDetails = room => [statusText(room.status), ...(room.members || []).map(item => item.label || item.model)].filter(Boolean).join(" · ");
  function matchingThreads(history, query, showArchived) {
    const term = query.trim().toLowerCase();
    return history.filter(room => (showArchived || !room.lab_thread?.archived_at)
      && [threadTitle(room), threadDetails(room)].some(value => value.toLowerCase().includes(term)));
  }
  const scopeQuery = project => new URLSearchParams(project.global ? {scope: "global"} : {project: project.id});
  function draftURL(project, id = "") {
    if (!project) return "";
    const query = scopeQuery(project);
    if (project.conversationGeneration) query.set("conversationGeneration", project.conversationGeneration);
    if (id) query.set("thread", id);
    return "/api/research/lab/draft?" + query;
  }

  function createDraft({req, input, status}) {
    const saved = new Map();
    let current = null;
    function notify(record, message) {
      record.message = message;
      if (current === record) status(message);
    }
    function flush(record = current) {
      if (!record) return Promise.resolve();
      clearTimeout(record.timer);
      const work = record.pending.catch(() => {}).then(async () => {
        if (record.retired || record.text === record.confirmed) return;
        if (record.revision === null) throw Error("无法读取草稿版本");
        const value = record.text;
        const draft = await req(record.url, "PUT", {text: value, revision: record.revision});
        record.revision = draft.revision;
        record.confirmed = draft.text;
        if (record.text === value) notify(record, value ? "草稿已保存" : "");
      });
      record.pending = work;
      work.catch(error => notify(record, error.message + "。当前输入仍保留。"));
      return work;
    }
    function load(record) {
      notify(record, "正在读取草稿…");
      if (current === record) input.disabled = true;
      record.pending = req(record.url).then(draft => {
        record.text = record.confirmed = draft.text;
        record.revision = draft.revision;
        notify(record, draft.text ? "已恢复草稿" : "");
        if (current === record) { input.value = draft.text; input.disabled = false; }
      }).catch(error => {
        notify(record, error.message + "。点击保存草稿可重试读取。");
      });
      return record.pending;
    }
    function select(project, id = "") {
      const url = draftURL(project, id);
      if (url === current?.url && saved.has(url)) return current.pending;
      if (current) void flush(current);
      current = url && saved.get(url) || null;
      if (!url) {
        input.disabled = true; input.value = ""; status("");
        return Promise.resolve();
      }
      if (!current) {
        const record = {url, text: "", confirmed: "", revision: null, message: "正在读取草稿…"};
        current = record;
        saved.set(url, record);
        load(record);
      }
      input.value = current.text;
      input.disabled = current.revision === null;
      status(current.message);
      return current.pending;
    }
    input.addEventListener("input", () => {
      const record = current;
      if (!record) return;
      record.text = input.value;
      notify(record, "草稿待保存");
      clearTimeout(record.timer);
      record.timer = setTimeout(() => { void flush(record); }, 220);
    });
    function consume(record, value) {
      if (record && record.text === value) {
        record.text = "";
        if (current === record) input.value = "";
        void flush(record);
      }
    }
    function save() {
      if (current?.revision === null) {
        return current.message === "正在读取草稿…" ? current.pending : load(current);
      }
      return flush();
    }
    function retire() {
      for (const record of saved.values()) { record.retired = true; clearTimeout(record.timer); }
      current = null; saved.clear(); input.value = ""; input.disabled = true;
    }
    return {select, save, retire, capture: () => current, consume,
      unsaved: () => [...saved.values()].some(record => record.text !== record.confirmed)};
  }

  const api = {statusText, scopeQuery, selectedCitation, ownsRun, createSingle, advance, threadTitle, threadDetails, matchingThreads, draftURL, createDraft, prepareQuestionSources, recordedSource, paperFromRun, messageText};
  if (typeof module === "object" && module.exports) module.exports = api;
  else window.SciLabRun = api;
})();
