import {SciStationI18n} from "../shared/interface-language.js";
import {SciStationModules} from "../shared/research-modules.js";
import {RoundtableIcons} from "../shared/ui-icons.js";
import {SciMarkdown} from "../shared/scientific-markdown.js";
import {SciEvidence} from "../shared/research-evidence.js";
import {SciContextRail} from "../shell/context-rail.js";
import {SciShellLayout} from "../shell/shell-navigation.js";
import {SciResearchGraph} from "./research-graph.js";
import {SciInspireGraph} from "./research-inspire-graph.js";
import {SciStationDashboard} from "./research-dashboard.js";
import {createKnowledgeUI} from "./knowledge.js";
import {consumeKnowledgeHandoff} from "../shared/knowledge-entry.js";
import {byId, enc, navigation, text, local, names, statusLabel, projectBadge, state, request, projectPath, taskPath, studio, reader, toolsPage, viewURL, wikiURL, fmtDate, bytes, scopedPapers, byRecent} from "./workspace-state.js";
import {toast, el, fragment, dialog, close, button, link, empty, panel, list, heading, row, rowAction, detailButton} from "./workspace-ui.js";
import {taskPriorityLabels, closedTask, taskOnDate, taskTagNames, taskTagColors, taskTagChip, updateNav, projectDirectory, dashboardUI, meetingRows, wikiResults, wikiPage, orderedLibraryPapers, libraryResults, publicLibrary, projectNeeded, taskPage} from "./workspace-views.js";

let navEpoch = 0, failedLoad;
let knowledgeUI, knowledgeMount, rebuildingGraph;

function rememberKnowledgeRecord(id) {
  if (state.view !== "knowledge" || state.loading || !state.project) return;
  const url = new URL(location.href);
  if (url.searchParams.get("project") !== state.project.id || url.searchParams.has("claim")) return;
  if (id) url.searchParams.set("record", id);
  else url.searchParams.delete("record");
  navigation.commitURL(url);
}

function syncLoadPresentation() {
  byId("main").setAttribute("aria-busy", String(state.loading));
  byId("main").inert = state.loading;
  byId("search-open").disabled = state.loading || Boolean(state.loadError);
  byId("research-loading").hidden = !state.loading;
}

function render() {
  if (state.loading) return;
  updateNav();
  let out;
  if (state.loadError) {
    out = fragment(heading(text("页面加载失败", "Could not load view"), failedLoad?.label),
      panel(text("本机服务", "Local service"), el("div", {role: "alert"},
        empty(state.loadError, "", [button(local("homeRetry", "重试", "Retry"), "reload"),
          link(text("项目列表", "Projects"), viewURL("projects", null))]))));
    byId("main").replaceChildren(out);
    syncLoadPresentation();
    return;
  }
  if (state.view === "overview") out = SciStationDashboard.markup(state, dashboardUI);
  else if (["code","data","experiments","writing","theory"].includes(state.view)) {
    out = fragment(heading(names[state.view], state.project?.name), panel(names[state.view],
      empty(text("此模块尚未提供编辑器", "This module has no editor yet"), "",
        state.project && link(text("查看研究材料", "Open Materials"), viewURL("materials")))));
  } else if (state.view === "projects") out = projectDirectory();
  else if (state.view === "papers") out = publicLibrary(SciResearch.library);
  else if (state.view === "meetings") {
    out = fragment(heading("工作圆桌", state.project?.name || "模型讨论与研究报告",
      link("进入圆桌", studio(), "button primary", "chat")), panel("项目会议",
      state.meetings.length ? meetingRows(state.meetings) : empty("暂无项目会议", "进入圆桌后可以创建讨论。")));
  } else if (!state.project && state.view !== "tasks") out = projectNeeded();
  else if (state.view === "notes") out = wikiPage();
  else if (state.view === "tasks") out = taskPage();
  else if (state.view === "materials") {
    out = fragment(heading("研究材料", state.project.name, [
      button("浏览项目目录", "linked-materials", {glyph: "folder"}),
      button("添加文件", "new-material", {glyph: "import", kind: "button primary"})
    ]), panel("已添加的文件 · " + state.materials.length, state.materials.length ? list(state.materials.slice().sort(byRecent)
      .map(m => row("file", m.name, bytes(m.size) + " · " + fmtDate(m.updatedAt), rowAction("read-material", m.id))))
      : empty("暂无材料", "在这里保存与项目相关的图表、数据、代码或补充文件。")));
  } else if (state.view === "graph") out = graphView();
  else if (state.view === "knowledge") out = el("section", {id: "knowledge-panel", "aria-label": names.knowledge});
  byId("main").replaceChildren(fragment(out));
  if (state.view === "knowledge" && state.project) {
    const firstMount = !knowledgeMount;
    knowledgeUI ??= createKnowledgeUI({onSelect: rememberKnowledgeRecord});
    const recordID = firstMount ? new URL(location.href).searchParams.get("record") : null;
    knowledgeMount = Promise.resolve(knowledgeUI.mount(out, state.project.id, {recordID, papers: scopedPapers()}));
    const isCurrent = currentView();
    knowledgeMount.catch(error => { if (isCurrent()) toast(error.message); });
  }
  SciContextRail?.update();
  const dashboardRoot = byId("dashboard-view");
  if (dashboardRoot) SciStationDashboard.mount(dashboardRoot, state, render, toast);
  syncLoadPresentation();
}

function graphView() {
  return SciResearchGraph.graphView({
    graph: state.graph,
    result: state.graphResult || state.graph,
    project: state.project,
    query: state.graphQuery || SciResearchGraph.defaultQuery,
    error: state.graphError,
    pending: state.graphPending,
    rebuilding: Boolean(rebuildingGraph),
    workflow: state.graphWorkflow,
    citationPanel: SciInspireGraph.renderPanel({...state.inspire, papers: scopedPapers()}, {el, fragment, button, panel})
  }, {el, fragment, button, heading, panel, empty, link, route: navigation.route});
}

let citationRequest;
async function applyInspire(online) {
  if (!state.inspire.seeds.length || state.view !== "graph" || state.inspire.pending) return;
  citationRequest?.abort();
  const controller = new AbortController();
  citationRequest = controller;
  const project = state.project.id;
  state.inspire.pending = true;
  state.inspire.error = "";
  render();
  try {
    const path = SciInspireGraph.lookupPath(projectPath("graph/citations", project), state.inspire.seeds, online);
    const rows = await request(path, {signal: controller.signal});
    if (citationRequest === controller && state.project?.id === project) state.inspire.rows = rows;
  } catch (error) {
    if (!controller.signal.aborted && citationRequest === controller) state.inspire.error = error.message;
  } finally {
    if (citationRequest === controller) {
      state.inspire.pending = false;
      citationRequest = null;
      render();
    }
  }
}

async function changeCitationSeeds(action, id) {
  if (state.inspire.pending) return;
  if (action === "inspire-seed-remove") {
    state.inspire.seeds = state.inspire.seeds.filter(seed => seed !== id);
  } else {
    if (state.inspire.seeds.length >= 6) throw new Error("最多同时查看 6 个种子。");
    const raw = byId("inspire-record")?.value?.trim();
    const seed = id || (raw ? SciInspireGraph.publicSeed(raw) : byId("inspire-paper")?.value);
    if (!seed) throw new Error("请选择项目论文，或填写有效的 INSPIRE 编号。");
    if (state.inspire.seeds.includes(seed)) return;
    state.inspire.seeds = [...state.inspire.seeds, seed];
  }
  state.inspire.rows = [];
  state.inspire.error = "";
  if (state.inspire.seeds.length) await applyInspire(false);
  else render();
}

let graphQueryNumber = 0;
async function applyGraphQuery(query) {
  const project = state.project?.id;
  const currentLoad = navEpoch;
  const currentQuery = ++graphQueryNumber;
  const isCurrent = () => currentLoad === navEpoch && currentQuery === graphQueryNumber &&
    state.view === "graph" && state.project?.id === project;
  state.graphQuery = query;
  state.graphPending = true;
  state.graphError = "";
  render();
  try {
    if (query.target && !query.focus) throw new Error("请选择路径起点。");
    const path = SciResearchGraph.queryPath(projectPath("graph", project), query);
    const result = await request(path);
    if (isCurrent()) state.graphResult = result;
  } catch (err) {
    if (isCurrent()) {
      state.graphError = err.message;
      state.graphResult = null;
    }
  } finally {
    if (isCurrent()) {
      state.graphPending = false;
      render();
      byId("graph-query")?.querySelector("button[type=submit]")?.focus();
    }
  }
}

async function applyGraphWorkflow(query) {
  const project = state.project?.id;
  const currentLoad = navEpoch;
  const lookup = {query, pending: true};
  const isCurrent = () => state.graphWorkflow === lookup && currentLoad === navEpoch &&
    state.view === "graph" && state.project?.id === project;
  state.graphWorkflow = lookup;
  render();
  try {
    const path = SciResearchGraph.workflowPath(projectPath("graph/workflow", project), query);
    const result = await request(path);
    if (isCurrent()) lookup.result = result;
  } catch (err) {
    if (isCurrent()) lookup.error = err.message;
  } finally {
    if (isCurrent()) {
      lookup.pending = false;
      render();
      byId("graph-workflow-query")?.querySelector("button[type=submit]")?.focus();
    }
  }
}

function currentView() {
  const token = navEpoch;
  return () => token === navEpoch && !state.loading && !state.loadError;
}

async function load(projectId, view, options = {}) {
  const {historyMode = "replace", calendar: requestedCalendar, afterLoad} = options;
  const token = ++navEpoch;
  if (knowledgeMount) {
    knowledgeMount = null;
    knowledgeUI.unmount();
  }
  rebuildingGraph = null;
  let targetView = Object.hasOwn(names, view) ? view : "overview";
  const scope = state.projects.find(project => project.id === projectId)?.name;
  const title = targetView === "overview" && !projectId ? local("routeHome", "首页", "Home") : names[targetView];
  const label = scope ? scope + " · " + title : title;
  const params = new URL(location.href).searchParams;
  const tab = params.get("tab");
  const savedCalendar = tab === "calendar" || (tab === null && params.get("calendar") === "1");
  const calendarRequested = requestedCalendar ?? (historyMode !== "push" && savedCalendar);
  citationRequest?.abort();
  citationRequest = null;
  state.inspire.pending = false;
  failedLoad = null;
  state.loadError = "";
  state.loading = true;
  syncLoadPresentation();
  byId("research-loading-message").textContent = text(`正在加载 ${label}…`, `Loading ${label}…`);
  SciContextRail?.update();
  try {
    const [projects, papers, sessions, organization] = await Promise.all([
      request("projects"), request("papers"), request("/api/studio/sessions"), request("papers/organization")
    ]);
    if (token !== navEpoch) return;
    const allProjects = projects || [];
    let nextProject = allProjects.find(p => p.id === projectId) || null;
    let fallback = Boolean(projectId && !nextProject);
    if (fallback) targetView = "projects";
    const config = await SciStationModules.load(nextProject?.id || "");
    if (token !== navEpoch) return;
    const calendar = targetView === "tasks" && calendarRequested;
    const module = targetView==="overview" && !nextProject ? null : navigation.viewModules[calendar?"calendar":targetView] || (targetView==="projects"?"projects":null);
    if (!navigation.enabled(config,module)) {
      fallback = true;
      if(module==="projects") nextProject=null;
      targetView="overview";
    }
    const suffixes = ["notes", "tasks", "materials"];
    let graphError = "";
    const graph = {nodes: [], edges: []};
    const graphLoad = nextProject && targetView === "graph" ?
      request("projects/" + enc(nextProject.id) + "/graph").catch(err => {
        graphError = err.message;
        return graph;
      }) : graph;
    const [values,dashboardData,paperWikiStatus,taskCatalog] = await Promise.all([nextProject ?
      Promise.all([...suffixes.map(k => request("projects/" + enc(nextProject.id) + "/" + k)), graphLoad, targetView === "notes" ? request("projects/" + enc(nextProject.id) + "/wiki/folders") : []]) :
      Promise.all([[], ["overview", "tasks"].includes(targetView) ? request("tasks") : [], [], {nodes: [], edges: []}]),
      targetView === "overview" ? SciStationDashboard.load(request, nextProject?.id, config) : null,
      targetView === "papers" && !nextProject && organization.library?.visible_columns.includes("wiki") ?
        request("paper-wiki-status") : {},
      targetView === "tasks" ? request("task-tags") : null
    ]);
    if (token !== navEpoch) return;
    // Publish the snapshot together before unlocking the new view.
    state.modules = config;
    state.view = targetView;
    state.calendar = calendar && !fallback;
    state.projects = allProjects;
    state.papers = papers || [];
    state.organization = organization;
    state.paperWikiStatus = paperWikiStatus;
    state.taskCatalog = taskCatalog;
    if (state.libraryCollection !== "unfiled" && !Object.hasOwn(organization.collections, state.libraryCollection)) state.libraryCollection = "";
    if (nextProject?.id !== state.project?.id) {
      state.wikiQuery = "";
      state.inspire = {seeds: [], rows: [], pending: false, error: ""};
    }
    state.project = nextProject;
    const rooms = Array.isArray(sessions) ? sessions : sessions.sessions || [];
    state.meetings = nextProject ? rooms.filter(m => m.project_id === nextProject.id) : rooms;
    [state.notes, state.tasks, state.materials, state.graph, state.wikiFolders = []] = values;
    state.graphResult = null;
    state.graphQuery = null;
    state.graphError = graphError;
    state.graphPending = false;
    state.graphWorkflow = null;
    state.dashboardData = dashboardData;
    const current=new URL(location.href);
    if (fallback || historyMode==="push" || (historyMode==="replace" &&
        ((current.searchParams.get("view") || "overview") !== state.view ||
         (current.searchParams.get("project") || "") !== (nextProject?.id || "")))) {
      navigation.commitURL(viewURL(state.calendar ? "calendar" : state.view),fallback?"replace":historyMode);
    }
    if(fallback && projectId && !nextProject) toast("这个项目已归档或不存在，请从项目列表重新选择。");
  } catch (err) {
    if (token !== navEpoch) return;
    state.loadError = err.message || text("本机服务暂时无法完成此请求。", "The local service could not complete this request.");
    failedLoad = {label, retry: () => load(projectId, view, {...options, calendar: calendarRequested})};
  }
  state.loading = false;
  render();
  if (state.loadError) return;
  await afterLoad?.(currentView());
  return token === navEpoch;
}

function go(view) {
  if (!Object.hasOwn(names, view) || !close()) return;
  state.query = "";
  state.libraryCollection = "";
  state.libraryTag = "";
  SciResearch.library.clearSelection();
  load(state.project?.id, view, {historyMode: "push"});
  SciShellLayout?.dismissProjectNav();
  window.scrollTo(0, 0);
}

function refresh() {
  if (state.loading) return;
  if (failedLoad) return failedLoad.retry();
  return load(state.project?.id, state.view, {
    historyMode: "replace"
  });
}

async function rebuildGraph() {
  if (state.view !== "graph" || !state.project || rebuildingGraph) return;
  const project = state.project.id;
  const isCurrent = currentView();
  const operation = {};
  rebuildingGraph = operation;
  render();
  try {
    await request("knowledge/rebuild?project=" + enc(project), {method: "POST", body: {}});
    if (!isCurrent()) return;
    const query = state.graphQuery;
    const workflow = state.graphWorkflow?.query;
    if (!await refresh()) return;
    const stillOnGraph = currentView();
    if (query && !state.graphError) {
      const ids = new Set(state.graph.nodes.map(node => node.id));
      if ((!query.focus || ids.has(query.focus)) && (!query.target || ids.has(query.target))) await applyGraphQuery(query);
    }
    if (workflow && stillOnGraph()) await applyGraphWorkflow(workflow);
    if (stillOnGraph() && !state.graphError) toast(text("已重建知识图谱投影", "Knowledge projection rebuilt"));
  } finally {
    if (rebuildingGraph === operation) {
      rebuildingGraph = null;
      if (isCurrent()) render();
    }
  }
}

function renderWikiMarkdown(host, source, links = {}) {
  SciMarkdown.render(host, source, {
    breaks:false,
    allowHTML:true,
    resolveImage(raw) {
      let filename = raw;
      try { filename = decodeURIComponent(raw); } catch {}
      const material = state.materials.find(m => m.name === filename && /^image\/(jpeg|png|gif|webp)$/i.test(m.mediaType || ""));
      if (material && state.project)
        return "/api/research/" + projectPath("materials/" + enc(material.id) + "/content");
    },
  });
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (node.parentElement?.closest("code,pre,a,.katex,.scientific-equation,.scientific-inline-math")) continue;
    const str = node.textContent,
      re = /\[\[([^\[\]\n|#]+)(?:#[^\[\]|]*)?(?:\|([^\[\]]*))?\]\]/g;
    let match, pos = 0;
    const frag = document.createDocumentFragment();
    while ((match = re.exec(str))) {
      frag.append(str.slice(pos, match.index));
      const key = match[1].trim();
      if (Object.hasOwn(links, key)) {
        const a = document.createElement("button");
        a.type = "button";
        a.className = "button ghost small wiki-reference";
        a.dataset.action = "read-note";
        a.dataset.id = links[key];
        a.textContent = match[2]?.trim() || key;
        frag.append(a);
      } else {
        frag.append(match[0]);
      }
      pos = re.lastIndex;
    }
    if (pos) {
      frag.append(str.slice(pos));
      node.replaceWith(frag);
    }
  }
}

function search() {
  if (state.loading || state.loadError) return;
  dialog("搜索工作区", [
    el("input", {id: "search-query", class: "query-input", type: "search", placeholder: "输入标题、作者、标签或笔记内容", "aria-label": "搜索"}),
    el("div", {id: "search-results", class: "search-results"})
  ]);
  const input = byId("search-query");

  function update() {
    const query = input.value.trim().toLowerCase();
    if (!query) {
      byId("search-results").textContent = "搜索共享文献和当前项目的笔记、任务、材料。";
      return;
    }
    const groups = [
      [state.papers, "论文", "paper"],
      [state.notes, "笔记", "note"],
      [state.tasks, "任务", "task"],
      [state.materials, "材料", "material"]
    ];
    const actions = { note: "read-note", task: "edit-task", material: "read-material" };
    const hits = [];
    for (const [items, label, kind] of groups)
      for (const x of items) {
        if (hits.length >= 40) break;
        const title = x.title || x.name;
        const hay = [title, x.body, x.description, x.abstract, x.doi, x.citekey, ...(x.authors || []), ...(x.tags || [])]
          .join(" ").toLowerCase();
        if (!hay.includes(query)) continue;
        const item = document.createElement(kind === "paper" ? "a" : "button");
        item.className = "menu-item search-result";
        if (kind === "paper") {
          item.href = reader(x.id);
        } else {
          item.type = "button";
          item.dataset.action = actions[kind];
          item.dataset.id = String(x.id ?? "");
        }
        const titleSpan = document.createElement("span");
        titleSpan.className = "title";
        titleSpan.textContent = String(title ?? "");
        const metaSpan = document.createElement("span");
        metaSpan.className = "meta";
        metaSpan.textContent = label;
        item.append(titleSpan, metaSpan);
        hits.push(item);
      }
    const resultsEl = byId("search-results");
    if (hits.length) {
      resultsEl.replaceChildren(...hits);
    } else {
      const emptyEl = document.createElement("div");
      emptyEl.className = "empty";
      const headingEl = document.createElement("h3");
      headingEl.textContent = "没有找到匹配内容";
      emptyEl.append(headingEl);
      resultsEl.replaceChildren(emptyEl);
    }
  }
  input.addEventListener("input", update);
  update();
  input.focus();
}
export const SciResearch = {
  el, fragment, projectBadge,
  state,
  text,
  local,
  $: byId,
  enc,
  request,
  projectPath,
  taskPath,
  refresh,
  load,
  render,
  button,
  detailButton,
  link,
  empty,
  dialog,
  close,
  toast,
  reader,
  wikiURL,
  statusLabel,
  taskPriorityLabels,
  taskOnDate,
  taskTagNames,
  taskTagColors,
  taskTagChip,
  toolsPage,
  renderWikiMarkdown,
  bytes,
  search,
  updateNav,
  currentView,
  start: route
};
function handleWorkspaceCommand(key) {
  if ((state.loading || state.loadError) &&
      ["archivedProjects", "find", "newProject", "importIdentifier", "importPDF"].includes(key)) return true;
  if(key==="archivedProjects"){SciResearch.formAction("archived-projects");return true;}
  if(key==="find") {search();return true;}
  if(!["newProject","importIdentifier","importPDF"].includes(key) || !SciResearch.formAction) return false;
  const field = key === "importPDF" ? "pdf" : "identifiers";
  if (byId("modal").open) {
    if (key !== "newProject") byId("dialog-content").querySelector('[data-paper-intake] [name="' + field + '"]')?.focus();
    return true;
  }
  if (key === "newProject") SciResearch.formAction("new-project");
  else SciResearch.formAction("new-paper", field);
  return true;
}
window.addEventListener("scistation:command",event=>{
  if(handleWorkspaceCommand(event.detail)) event.preventDefault();
});
document.addEventListener("click", async ev => {
  const more = document.querySelectorAll("#main .more-actions[open]")[0];
  if (more && (!more.contains(ev.target) || ev.target.closest?.(".more-action-items button, .more-action-items a"))) {
    if (more.contains(ev.target)) more.querySelector("summary").focus();
    more.open = false;
  }
  const target = ev.target.closest?.("button,a");
  if (!target || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
  if (state.loading && target.closest("#main")) {
    ev.preventDefault();
    return;
  }
  if (target.dataset.inspectObject) {
    SciContextRail?.selectObject(target.dataset.inspectObject, target.dataset.id, true);
    return;
  }
  if (target.hasAttribute("data-project")) {
    ev.preventDefault();
    if (!close()) return;
    SciShellLayout?.dismissProjectNav();
    await load(target.dataset.project, "overview", {
      historyMode: "push"
    });
    return;
  }
  if (target.dataset.view) {
    ev.preventDefault();
    go(target.dataset.view);
    return;
  }
  const action = target.dataset.action,
    id = target.dataset.id;
  if (!action) return;
  const isCurrent = currentView();
  try {
    if (action === "task-filter") {
      state.taskFilter = id;
      render();
      byId("main").querySelector('[data-action="task-filter"][aria-pressed="true"]')?.focus();
    } else if (action === "switch-calendar") {
      state.calendar = !state.calendar;
      const url = new URL(location.href);
      url.searchParams.delete("calendar");
      if (state.calendar) url.searchParams.set("tab","calendar"); else url.searchParams.delete("tab");
      navigation.commitURL(url,"push");
      render();
    } else if (action.startsWith("month-")) {
      state.month = new Date(state.month.getFullYear(), state.month.getMonth() + (action === "month-prev" ? -1 : 1),
        1);
      render();
    } else if (action === "reload") await refresh();
    else if (action === "inspire-online" || action === "inspire-local") await applyInspire(action === "inspire-online");
    else if (action === "inspire-seed-add" || action === "inspire-seed-remove") await changeCitationSeeds(action, id);
    else if (action === "graph-rebuild") await rebuildGraph();
    else if (action === "graph-occurrence") {
      const edge = (state.graphResult || state.graph).edges.find(edge => edge.occurrences?.some(item => item.id === id));
      const occurrence = edge?.occurrences.find(item => item.id === id);
      if (occurrence?.source === "wikilink") {
        if (SciResearch.openWikiNote) await SciResearch.openWikiNote(edge.source, {line: occurrence.line, column: occurrence.column,
          revision: occurrence.sourceRevision, text: occurrence.quote});
        else await SciResearch.formAction("read-note", edge.source);
      }
    } else if (action === "graph-open") {
      const n = state.graphResult?.nodes.find(n => n.id === id) || state.graph.nodes.find(n => n.id === id);
      if (!n) return;
      const raw = n.id.replace(/^(?:note|paper|task)[:/]/, "");
      if (n.kind === "reference") dialog("外部引文", empty(n.label, "此标识符尚未关联到库内论文。", button(text("导入文献", "Import papers"), "new-paper")));
      else if (n.kind === "paper") location.href = reader(raw);
      else if (n.kind === "meeting") location.href = studio(n.id.slice("meeting:".length));
      else if (n.kind === "missing") dialog("来源已移除", empty("此条目当前不可用"));
      else await SciResearch.formAction(n.kind === "task" ? "edit-task" : "read-note", raw);
    } else if (action === "toggle-task") {
      const t = state.tasks.find(t => t.id === id);
      if (!t) return;
      target.disabled = true;
      await request(taskPath(id, t.projectId || state.project?.id), {
        method: "PATCH",
        body: {
          revision: t.revision,
          status: closedTask(t) ? "open" : "done"
        }
      });
      await refresh();
    } else await SciResearch.formAction(action, id, target);
  } catch (err) {
    target.disabled = false;
    if (isCurrent()) toast(err.message);
  }
});
document.addEventListener("change", async ev => {
  if (state.loading || state.loadError) return;
  if (ev.target.id === "task-project") {
    if (!close()) {
      ev.target.value = state.project?.id || "";
      return;
    }
    await load(ev.target.value, "tasks", {historyMode: "push", calendar: state.calendar});
    byId("task-project")?.focus();
  } else if (ev.target.id === "task-kind") {
    state.taskKind = ev.target.value;
    render();
    byId("task-kind").focus();
  } else if (ev.target.id === "task-tag") {
    state.taskTag = ev.target.value;
    render();
    byId("task-tag").focus();
  } else if (ev.target.name === "operation" && ev.target.form?.id === "graph-workflow-query") {
    SciResearchGraph.updateWorkflowForm(ev.target.form);
  }
});
document.addEventListener("submit", ev => {
  if (ev.target.id !== "graph-query" && ev.target.id !== "graph-workflow-query") return;
  ev.preventDefault();
  if (state.loading || state.loadError) return;
  const data = new FormData(ev.target);
  const query = Object.fromEntries(data);
  if (ev.target.id === "graph-workflow-query") void applyGraphWorkflow(query);
  else void applyGraphQuery(query);
});
function filterResults(event) {
  const input = event.target;
  if (event.isComposing || state.loading || state.loadError) return;
  if (input.id === "wiki-query" && state.wikiQuery !== input.value) {
    state.wikiQuery = input.value;
    byId("wiki-results").replaceChildren(wikiResults());
    return;
  }
  if (input.id !== "paper-query" || input.value === state.query) return;
  state.query = input.value;
  const projectID = state.project?.id || "";
  const papers = SciResearch.library.filterPapers(orderedLibraryPapers(projectID), projectID);
  byId("paper-results").replaceChildren(libraryResults(papers, projectID, SciResearch.library));
  byId("library-export-action").hidden = papers.length === 0;
  byId("library-export-action").replaceChildren(fragment(papers.length > 0 && SciResearch.library.exportButton(papers)));
  SciContextRail?.update();
}
document.addEventListener("input", filterResults);
document.addEventListener("compositionend", filterResults);
byId("search-open").onclick = search;
byId("modal-close").onclick = close;
document.addEventListener("keydown", ev => {
  if (ev.key === "Escape" && !byId("modal").open) {
    const more = document.querySelectorAll("#main .more-actions[open]")[0];
    if (more) {
      ev.preventDefault();
      more.open = false;
      more.querySelector("summary").focus();
    }
  }
  if (!byId("modal").open && (ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
    ev.preventDefault();
    search();
  }
});

async function route() {
  const u = new URL(location.href);
  const project = u.searchParams.get("project");
  const view = u.searchParams.get("view") || "overview";
  const task = u.searchParams.get("task");
  const command = u.searchParams.get("command");
  if (command) {
    u.searchParams.delete("command");
    navigation.commitURL(u, "replace");
  }
  await SciStationI18n?.ready;
  if (location.href !== u.href) return;
  await load(project, view, {historyMode: "none", afterLoad: async isCurrent => {
    if (!isCurrent() || location.href !== u.href) return;
    if (command) handleWorkspaceCommand(command);
    if (task && view === "tasks" && (state.project?.id || null) === project && state.tasks.some(t => t.id === task)) {
      await SciResearch.formAction?.("edit-task", task);
    }
    if (state.project?.id !== project) return;
    if (state.view === "knowledge" && state.project && u.searchParams.has("claim")) {
      const token = u.searchParams.get("claim");
      u.searchParams.delete("claim");
      navigation.commitURL(u);
      try {
        await knowledgeMount;
        if (!isCurrent()) return;
        const draft = await consumeKnowledgeHandoff({project: state.project, token, isCurrent});
        if (isCurrent() && draft) knowledgeUI.openDraft(draft);
        else if (isCurrent()) toast(text("此草稿交接已失效，请重新选择来源。", "This draft handoff has expired. Select the source again."));
      } catch (error) {
        if (isCurrent()) toast(error.message);
      }
      return;
    }
    const note = u.searchParams.get("note"), material = u.searchParams.get("material");
    const citation = SciEvidence.locator(u.searchParams);
    try {
      if (note && state.view === "notes") await SciResearch.openWikiNote(note, {citation});
      else if (material && citation && state.view === "materials") await SciResearch.openMaterialEvidence(material, citation);
    } catch (error) {
      if (!isCurrent()) return;
      if (citation) dialog("引用原文不可用", empty(error.message));
      else toast(error.message);
    }
  }});
}
navigation.setHistoryGuard(close);
window.addEventListener("popstate", route);
window.addEventListener("sci:language", () => {
  if (byId("main").getAttribute("aria-busy") === "false" && !byId("modal").open) render();
});
window.addEventListener("pageshow", ev => {
  if (ev.persisted) route();
});
for (const el of document.querySelectorAll("[data-icon]")) {
  const svg = RoundtableIcons.iconNode(el.dataset.icon);
  if (svg) el.replaceChildren(svg);
  else el.replaceChildren();
}
