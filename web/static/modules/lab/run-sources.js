import {SciStationI18n} from "../shared/interface-language.js";
import {SciPaperBodyPreview} from "../shared/paper-body-preview.js";
import {selectedCitation, prepareQuestionSources, paperFromRun} from "./lab-run.js";

const base = "/api/research/lab/sources/";
const studio = "/api/studio/";
const chars = text => Array.from(text);
const {text} = SciStationI18n;

export function createSourceController({
  $,
  req,
  tell,
  checkedMaterials,
  currentResource,
  scopeAvailable,
  getProject,
  getActive,
  getGeneration,
  updateComposer,
}) {
  let records = [], preview = null, selected = [], searchState = null, previewSequence = 0;
  let importedMaterials = [], filePickerOwner = null, fileBatch = null;

  function draftOwner() { return {project: getProject(), thread: getActive(), generation: getGeneration()}; }
  function ownsDraft(owner) {
    return owner.project === getProject() && owner.thread === getActive() && owner.generation === getGeneration() && scopeAvailable();
  }

  function resetSearch() {
    searchState?.controller?.abort();
    searchState = null;
    $("local-hits").replaceChildren();
    $("local-search-more").hidden = true;
    $("local-search-stop").hidden = true;
    $("local-search-status").hidden = true;
  }

  function updateSearchOptions() {
    resetSearch();
    const indexed = $("local-search-scope").value === "project";
    $("local-rank-label").hidden = !indexed;
    $("local-index-actions").hidden = !indexed || $("local-rank").value !== "hybrid";
  }

  function chooseRecord(reset = true) {
    previewSequence++;
    if (reset) resetSearch();
    preview = null;
    $("local-window").hidden = true;
    const chosen = records[$("local-record").value];
    $("local-page-label").hidden = chosen?.kind !== "paper";
    $("body-controls").hidden = chosen?.kind !== "paper-markdown";
    $("body-line").value = "1";
    const project = getProject();
    if (chosen?.kind === "paper-markdown" && project) {
      $("body-manage").href = "/tools?" + new URLSearchParams({tab: "convert", paper: chosen.id, project: project.id});
    }
  }

  function displaySelected() {
    const rows = selected.map((item, index) => {
      const li = document.createElement("li"), label = document.createElement("span"), remove = document.createElement("button");
      label.textContent = item.title + (item.citation.page ? " · p. " + item.citation.page : "");
      label.title = item.citation.quote;
      remove.type = "button"; remove.className = "button ghost small"; remove.textContent = text("移除", "Remove");
      remove.setAttribute("aria-label", remove.textContent + " " + item.title);
      remove.onclick = () => { selected.splice(index, 1); displaySelected(); };
      li.append(label, remove);
      return li;
    });
    for (const material of importedMaterials) {
      const li = document.createElement("li"), label = document.createElement("span"), remove = document.createElement("button");
      label.textContent = material.name; remove.type = "button"; remove.className = "button ghost small"; remove.textContent = text("移除", "Remove");
      remove.setAttribute("aria-label", remove.textContent + " " + material.name);
      remove.onclick = () => { importedMaterials = importedMaterials.filter(m => m.id !== material.id); displaySelected(); };
      li.append(label, remove); rows.push(li);
    }
    $("local-list").replaceChildren(...rows);
    $("lab-attachments").hidden = !rows.length && !currentResource();
  }

  async function showPreview(offset = 0, line = 0, expectedHash = "") {
    const record = records[$("local-record").value], token = ++previewSequence, project = getProject();
    if (!record || !project) throw Error("请先选择项目原文。");
    const page = record.kind === "paper" ? Number($("local-page").value) : 0;
    preview = null; $("local-window").hidden = true;
    const data = await req(base + "preview", "POST", {projectId: project.id, line, location: {kind: record.kind, id: record.id, page, offset}});
    if (token !== previewSequence) return;
    if (expectedHash && data.hash !== expectedHash) throw Error("原文已改变，请重新检索。");
    preview = data;
    const md = data.kind === "paper-markdown";
    $("body-location").hidden = !md; $("body-sections-label").hidden = !md || !data.sections?.length;
    if (md) {
      $("body-line").value = String(data.line);
      $("body-location").textContent = "正文版本 " + data.revision + " · 第 " + data.line + " 行" + (data.heading ? " · " + data.heading : "");
      $("body-sections").replaceChildren(new Option("选择章节", ""), ...(data.sections || []).map(h => new Option("L" + h.line + " · " + h.heading, String(h.line))));
    }
    $("local-text").value = data.text; $("local-window").hidden = false;
    $("local-prev").hidden = !data.offset; $("local-next").hidden = !data.more;
    SciPaperBodyPreview.renderFigures($("body-preview-figures"), data.figures, {
      paper: data.id, hash: data.hash, select: figure => locateFigure(figure, data).catch(e => tell(e.message))
    });
  }

  async function locateFigure(figure, source) {
    const format = SciPaperBodyPreview;
    let range = format.figureRange(figure, source);
    if (!range) {
      const expected = previewSequence + 1;
      await showPreview(figure.citeStart, 0, source.hash);
      if (previewSequence !== expected || !preview) return;
      range = format.figureRange(figure, preview);
    }
    if (!range) throw Error("此图片引用超过 1,000 字。请在正文中手动选择所需部分。");
    const area = $("local-text");
    area.focus();
    area.setSelectionRange(...range);
  }

  function addHit(state, record, hit) {
    const li = document.createElement("li"), button = document.createElement("button");
    button.type = "button";
    button.className = "button secondary small lab-source-hit";
    const where = hit.page ? " · 第 " + hit.page + " 页" : hit.line ? " · L" + hit.line + (hit.line !== hit.endLine ? "–" + hit.endLine : "") : "";
    button.textContent = record.label + where + (hit.heading ? " · " + hit.heading : "") + " · " + hit.text;
    button.onclick = () => {
      if (searchState !== state) return;
      let index = records.findIndex(x => x.kind === record.kind && x.id === record.id);
      if (index < 0) {
        index = records.push(record) - 1;
        $("local-record").add(new Option(record.label, String(index)));
      }
      $("local-record").value = String(index);
      $("local-page").value = String(hit.page || 1);
      chooseRecord(false);
      showPreview(hit.hash ? hit.offset : Math.max(0, hit.offset - 35), 0, hit.hash).catch(e => tell(e.message));
    };
    li.append(button); $("local-hits").append(li);
  }

  async function runProjectSearch(query, rebuild = false, selectedOnly = false) {
    resetSearch();
    const project = getProject();
    if (!project?.id) throw Error("请选择科研项目。");
    const record = selectedOnly ? records[$("local-record").value] : null;
    if (selectedOnly && (!record || record.missing || record.kind === "paper")) throw Error("请选择已有正文的论文 Markdown、笔记或文本材料。");
    const state = {controller: new AbortController()};
    searchState = state;
    $("local-search-stop").hidden = false;
    const request = {projectId: project.id, query, mode: $("local-rank").value, rebuild};
    if (record) request.location = {kind: record.kind, id: record.id};
    try {
      const data = await req(base + "search", "POST", request, state.controller.signal);
      if (searchState !== state || state.controller.signal.aborted) return;
      const trace = data.trace, output = $("local-search-status");
      const changed = trace.cacheStatus === "version_changed" || trace.cacheStatus === "invalid";
      const fallback = {query_has_no_vector: "当前词句使用关键词排序。", cache_write_failed: "索引无法保存，已使用关键词排序。"};
      const indexed = trace.mode === "hybrid";
      output.textContent = (rebuild ? (trace.cacheStatus === "rebuilt" ? "已重建索引。" : "索引未能保存。") : "显示 " + data.items.length + " 段。") +
        "已核对 " + trace.verified + " / " + trace.sources + " 份来源。" +
        (indexed ? "向量更新 " + trace.updated + " 份，复用 " + trace.reused + " 份。" : "") +
        (indexed && changed ? "已刷新旧版本或损坏的本地索引。" : "") +
        (trace.skipped ? "跳过 " + trace.skipped + " 份来源。" : "") +
        (data.limited ? "本次结果达到检索上限。" : "") +
        (fallback[trace.fallbackReason] || "");
      output.hidden = false;
      for (const hit of data.items) {
        const source = records.find(x => x.kind === hit.kind && x.id === hit.id) || {kind: hit.kind, id: hit.id, label: hit.title};
        addHit(state, source, hit);
      }
    } catch (error) {
      if (!state.controller.signal.aborted && searchState === state) throw error;
    } finally {
      if (searchState === state) $("local-search-stop").hidden = true;
    }
  }

  async function findSources(more = false) {
    const project = getProject();
    if (!more) {
      resetSearch();
      const query = $("local-query").value.trim();
      if (!query || !project?.id) throw Error("请选择项目并输入要检索的词句。");
      const scope = $("local-search-scope").value;
      if (scope === "project") return runProjectSearch(query);
      const items = scope === "exact-project" ? records.filter(r => !r.missing) : [records[$("local-record").value]].filter(Boolean);
      searchState = {query, items, index: 0, failed: 0, hits: 0, limited: false};
    }
    const state = searchState;
    if (!state || state.controller) return;
    state.controller = new AbortController();
    const end = Math.min(state.items.length, state.index + 6);
    $("local-search-more").hidden = true; $("local-search-stop").hidden = false;
    try {
      while (state.index < end) {
        const record = state.items[state.index];
        const location = {kind: record.kind, id: record.id};
        try {
          const data = await req(base + "search", "POST", {projectId: project.id, query: state.query, location}, state.controller.signal);
          if (searchState !== state || state.controller.signal.aborted) return;
          for (const hit of data.items || []) { addHit(state, record, hit); state.hits++; }
          state.limited ||= data.limited;
        } catch (error) {
          if (searchState !== state || state.controller.signal.aborted) return;
          state.failed++;
          const li = document.createElement("li"); li.textContent = record.label + " · " + error.message; $("local-hits").append(li);
        }
        state.index++;
      }
    } finally {
      if (searchState === state) {
        state.controller = null;
        $("local-search-stop").hidden = true; $("local-search-more").hidden = state.index >= state.items.length;
        tell("已检索 " + state.index + " / " + state.items.length + " 份来源，匹配 " + state.hits + " 处。" +
          (state.failed ? " " + state.failed + " 份未能读取。" : "") + (state.limited ? " 单份来源最多显示 12 处。" : ""));
      }
    }
  }

  function addSelection() {
    if (!preview || selected.length >= 4) throw Error("每次最多选择四段原文。");
    if (selected.length + importedMaterials.length >= 12) throw Error(text("每次最多加入 12 份附件。", "Attach no more than 12 files or excerpts at a time."));
    const area = $("local-text"), citation = selectedCitation(preview, area.selectionStart, area.selectionEnd);
    if (selected.some(x => x.citation.kind === citation.kind && x.citation.id === citation.id && x.citation.page === citation.page && x.citation.offset === citation.offset))
      throw Error("此选段已加入。");
    selected.push({title: preview.title, citation}); displaySelected();
    tell(text(`已加入 ${selected.length} 段项目原文。`, `${selected.length} project excerpt(s) attached.`));
  }

  function consumeSelection(used, imported) {
    selected = selected.filter(item => !used.includes(item));
    importedMaterials = importedMaterials.filter(item => !imported.includes(item));
    displaySelected();
  }

  function stopFileUpload() {
    filePickerOwner = null;
    fileBatch?.abort();
    fileBatch = null;
  }

  $("lab-file-picker").addEventListener("click", () => {
    filePickerOwner = draftOwner();
    $("lab-file-input").click();
  });
  $("lab-file-input").addEventListener("cancel", () => { filePickerOwner = null; });
  $("lab-file-input").addEventListener("change", async event => {
    const owner = filePickerOwner;
    filePickerOwner = null;
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length || !owner?.project || !ownsDraft(owner) || $("lab-file-picker").disabled) return;
    const available = 12 - selected.length - importedMaterials.length;
    if (files.length > available) {
      tell(text("每次最多加入 12 份附件。请减少选中的文件。", "Attach no more than 12 files or excerpts at a time. Select fewer files."));
      return;
    }
    const batch = new AbortController(); fileBatch = batch;
    updateComposer();
    tell(text("正在添加本地文件…", "Adding local files…"));
    const errors = [];
    let added = 0;
    try {
      for (const file of files) {
        if (!ownsDraft(owner) || fileBatch !== batch) return;
        if (file.size > 12 * 1024 * 1024) {
          errors.push(file.name + text("：文件超过 12 MiB。", ": File exceeds 12 MiB."));
          continue;
        }
        const data = new FormData(); data.append("file", file, file.name);
        try {
          const {id} = await req(studio + "materials", "POST", data, batch.signal);
          if (!ownsDraft(owner) || fileBatch !== batch) return;
          const [material] = await checkedMaterials({sourceSessionId: owner.thread, projectId: owner.project.id, materials: [{id}]});
          if (!ownsDraft(owner) || fileBatch !== batch) return;
          importedMaterials.push(material);
          added++; displaySelected();
        } catch (error) {
          if (batch.signal.aborted || !ownsDraft(owner) || fileBatch !== batch) return;
          errors.push(file.name + ": " + error.message);
        }
      }
      if (added) errors.unshift(text(`已加入 ${added} 个文件。`, `${added} file(s) attached.`));
      if (errors.length) tell(errors.join("\n"));
    } finally {
      if (fileBatch === batch) { fileBatch = null; updateComposer(); }
    }
  });

  async function prepare(workflow, projectId, question = "", room = null, consent = {}) {
    const project = getProject();
    if (!project || project.id !== projectId) throw Error("请先选择科研项目。");
    const token = getGeneration(), conversation = getActive(), inherited = importedMaterials.slice();
    const result = await prepareQuestionSources(req, project, workflow, question, selected.map(x => x.citation), {
      ...consent,
      currentPaper: selected.some(x => ["paper", "paper-markdown"].includes(x.citation.kind)) ? "" : paperFromRun(room, projectId)
    });
    if (!result) return null;
    if (token !== getGeneration() || conversation !== getActive()) throw Error(text("当前对话已改变。", "The active chat changed."));
    const combined = [...new Map([...inherited, ...result].map(material => [material.id, material])).values()];
    if (combined.length > 12) throw Error(text("每次最多加入 12 份材料。", "Attach no more than 12 sources at a time."));
    return combined;
  }

  return {
    setRecords(next) { records = next; },
    getRecords: () => records,
    getPreview: () => preview,
    getSelected: () => selected,
    getImportedMaterials: () => importedMaterials,
    isUploading: () => Boolean(fileBatch),
    mergeRestored(draftSelected, draftMaterials) {
      const key = ({citation}) => JSON.stringify(citation);
      selected = [...new Map(draftSelected.concat(selected).map(item => [key(item), item])).values()].slice(0, 4);
      importedMaterials = [...new Map(importedMaterials.concat(draftMaterials).map(item => [item.id, item])).values()];
      displaySelected();
    },
    setImportedMaterials(next) { importedMaterials = next; displaySelected(); },
    clearAttachments() { selected = []; importedMaterials = []; displaySelected(); },
    abortSearch: () => searchState?.controller?.abort(),
    resetSearch,
    updateSearchOptions,
    chooseRecord,
    displaySelected,
    showPreview,
    runProjectSearch,
    findSources,
    addSelection,
    consumeSelection,
    stopFileUpload,
    prepare,
    chars,
  };
}
