import {requestJSON} from "../shared/http.js";
import {SciStationI18n} from "../shared/interface-language.js";
import {ScienceLabHandoff as handoff} from "../shared/lab-handoff.js";
import {loadMarkdown} from "../shared/scientific-markdown.js";
import {SciShellLayout} from "../shell/shell-navigation.js";
import {SciStationNav} from "../shell/workspace-nav.js";
import {messageText} from "./lab-run.js";
import {mount as mountTools} from "./tools.js";
import {mount as mountContext} from "./context.js";
import {mount as mountConnectors} from "./connectors.js";
import {mountRunController} from "./run-controller.js";
import {createTemplateController} from "./templates.js";
import {createGraphController} from "./graph.js";
import {mountComposerPopovers} from "./composer-ui.js";
import {createThreadCard} from "./history.js";

const $ = id => document.getElementById(id);
const api = "/api/research/lab/";
const {text} = SciStationI18n;

let projects = [], sessions = [], preview = null, source = null;
let draftWorkspace = "", workspaceLookup = null;
let handingOff = false, previousScope = null;
let pendingTransfer = null, transferReview = null, transferSequence = 0, leavingForDiscovery = false, openingTransfer = false, changingMode = false;

function tell(message) {
  const activeStatus = document.querySelector(".lab-dialog[open] [data-lab-status], .lab-popover:popover-open [data-lab-status]");
  (activeStatus || $("status")).textContent = message;
}

function req(path, method = "GET", body, signal) {
  const headers = {};
  if (path.startsWith(api + "connectors/") && window.sciStationConnectorSession)
    headers["X-Sci-Station-Connector-Session"] = window.sciStationConnectorSession;
  return requestJSON(path, {
    method, body, signal, headers,
    keepalive: method === "PUT" && path.startsWith(api + "draft?")
  });
}

async function checkedMaterials({sourceSessionId, projectId, materials}) {
  const checked = await req("/api/studio/materials/transfer-check", "POST", {
    sessionId: sourceSessionId, projectId, materialIds: materials.map(item => item.id)
  });
  return checked.materials;
}

async function refreshReviewedMaterials(input) {
  const verified = await checkedMaterials(input);
  if (JSON.stringify(verified) !== JSON.stringify(input.materials)) throw Error(text(
    "附件有变化，请重新打开转换预览。", "The attachments changed. Open the transfer preview again."));
  return verified;
}

function action(id, fn) {
  $(id).addEventListener("click", async () => {
    const button = $(id); button.disabled = true; tell("");
    try { await fn(); } catch (e) { tell(e.message || text("操作未完成", "The action could not be completed.")); } finally { button.disabled = false; }
  });
}

function resetResource() { preview = null; $("resource-text").value = ""; $("preview-panel").hidden = true; }
function markSource(v) {
  source = v; $("source").hidden = !v; $("excerpt").textContent = v?.excerpt || ""; $("source-title").textContent = v ? v.server + " · " + v.uri : "";
  $("lab-attachments").hidden = !v && !$("local-list").childElementCount;
}

const projectId = () => $("project").value === "@global" ? "" : $("project").value;
const scopeGeneration = id => projects.find(item => item.id === id)?.conversationGeneration || 0;
function scopeAvailable() {
  const id = $("project").value;
  return id === "@global" || projects.some(p => p.id === id);
}
const unavailableScope = () => text("此项目不可用。请选择一个项目或全局会话。", "This project is unavailable. Select a project or Global.");
function showScopeStatus() {
  const available = scopeAvailable(), status = $("status");
  $("project").setAttribute("aria-invalid", String(!available));
  if (!available) status.textContent = unavailableScope();
  else if (status.dataset.scopeUnavailable) status.textContent = "";
  status.dataset.scopeUnavailable = available ? "" : "1";
}
const transferQuery = id => new URLSearchParams(id ? {project: id} : {scope: "global"});

const popovers = mountComposerPopovers($("lab-composer"));
const toolPanel = mountTools({
  dialog: $("lab-tools-dialog"),
  trigger: $("lab-tools-open"),
  restoreFocus: $("lab-tools"),
  onNavigate: id => { if (id === "discovery") openDiscoveryTool(); }
});
const projectContext = mountContext({req, tell, resetResource, settingsChanged: (id, rev) => connections.updateRevision(id, rev)});
const connections = mountConnectors({
  req, tell, resetResource,
  settingsChanged: (id, config) => projectContext.updateRevision(id, config.revision),
  showPreview(value) { preview = value; $("resource-text").value = value.text; $("preview-panel").hidden = false; }
});
const graph = createGraphController({$, req, tell, text, markSource, action});
const templates = createTemplateController({$, req, tell, text, toolPanel, action});
const runs = mountRunController({
  req, tell, scopeAvailable, rememberDraft, restoreModeDraft,
  restoreTemplate: templates.restoreTemplate,
  resetTemplate: templates.resetTemplate,
  checkedMaterials, canLeaveTemplate: templates.canLeave,
  workspace: () => draftWorkspace,
  threadCard: (room, current, open) => createThreadCard(room, projects.find(project => project.id === room.project_id), current, open),
  scopeLabel: () => $("project").selectedOptions[0]?.textContent || text("正在加载…", "Loading…"),
  skillForRun: projectContext.resolve,
  currentResource: () => source,
  consumeResource: used => { if (source === used) markSource(null); },
  setResource: markSource,
  form: () => {
    const template = templates.activeTemplate();
    const {title, prompt, mode, seats, id} = template || {};
    return {title, prompt, mode, seats, workflow: id, question: $("question").value.trim(), resource: source};
  }
});

window.addEventListener("beforeunload", event => {
  if (!handingOff && (templates.dirtyTemplate() || runs.hasUnsavedInput() || (!runs.rememberComposition() && (source || runs.hasDraft())))) {
    event.preventDefault();
    event.returnValue = "";
  }
});
window.addEventListener("pageshow", () => { handingOff = false; });

function projectSelection({commit = false, restoreRemembered = true} = {}) {
  const id = $("project").value, p = projects.find(v => v.id === id);
  $("graph-nodes").disabled = !p;
  for (const note of document.querySelectorAll("[data-lab-project-tool-note]")) note.hidden = Boolean(p);
  if (previousScope !== null && previousScope !== id) resetResource();
  previousScope = id;
  graph.resetForScope(id);
  const url = new URL(location.href);
  if (commit && (url.searchParams.get("project") || "@global") !== id) url.searchParams.delete("run");
  if (p) url.searchParams.set("project", id); else url.searchParams.delete("project");
  if (id === "@global") url.searchParams.set("scope", "global"); else url.searchParams.delete("scope");
  const available = scopeAvailable();
  if (commit && available) SciStationNav.commitURL(url, "push");
  connections.select(available ? id : "", p?.name || "");
  projectContext.select(available ? id : "", p?.name || "").catch(e => tell(e.message));
  runs.selectProject(id === "@global" ? {id: "", global: true} : p, sessions, {restoreRemembered}).catch(e => tell(e.message));
  showScopeStatus();
  void showPendingTransfer();
}
window.addEventListener("popstate", () => {
  const route = new URL(location.href).searchParams;
  const project = route.get("project") || "@global";
  scopeOptions(project);
  projectSelection({restoreRemembered: false});
});

const draftPrefix = (owner, thread) => "sci-station.lab-mode-draft.v1:" + encodeURIComponent(owner) + ":" + encodeURIComponent(thread) + ":";
const modeDraftKey = (workspace, owner, thread, generation) => draftPrefix(owner, thread) + encodeURIComponent(workspace) + (generation ? ":" + generation : "");
function workspaceForDraft() {
  if (draftWorkspace) return Promise.resolve(draftWorkspace);
  if (!workspaceLookup) workspaceLookup = req("/api/health").then(({workspace}) => draftWorkspace = workspace).finally(() => { workspaceLookup = null; });
  return workspaceLookup;
}
async function verifyDraftCitation(owner, reference) {
  const {kind, id, page, offset, hash, characters} = reference.citation || reference;
  const original = await req(api + "sources/preview", "POST", {projectId: owner, location: {kind, id, page, offset}});
  const length = characters ?? Array.from(reference.citation?.quote || "").length;
  const excerpt = Array.from(original.text).slice(0, length);
  if (!Number.isInteger(length) || length < 1 || length > 1000 || original.hash !== hash || (original.offset || 0) !== offset || excerpt.length !== length ||
     (reference.citation?.quote && excerpt.join("") !== reference.citation.quote)) throw Error(text(
    "草稿中的原文已更改，请重新选择选段。", "A source in the draft changed. Select the excerpt again."));
  return {title: original.title, citation: {kind, id, page, offset, hash, quote: excerpt.join("")}};
}
async function verifyDraftFile(owner, thread, {id, revision}) {
  const [material] = await checkedMaterials({sourceSessionId: thread, projectId: owner, materials: [{id}]});
  if (!material || (revision && material.revision !== revision)) throw Error(text("草稿附件已更改。", "A draft attachment changed."));
  return material;
}
function restoreModeDraft(owner, thread, generation) {
  const prefix = draftPrefix(owner, thread);
  try {
    if (!Object.keys(sessionStorage).some(key => key.startsWith(prefix))) return null;
  } catch { return null; }
  return (async () => {
    const workspace = await workspaceForDraft();
    const key = modeDraftKey(workspace, owner, thread, generation), value = sessionStorage.getItem(key);
    if (!value) return null;
    const {ids = [], imports = ids.map(id => ({id})), resource, citations = [], templateId = "", templateRevision, modelChoice} = JSON.parse(value);
    if (!Array.isArray(imports) || !Array.isArray(citations) || imports.length + citations.length > 12 || citations.length > 4 ||
      imports.some(item => !item || typeof item.id !== "string" || !/^[a-f0-9]{32}$/.test(item.id))) return null;
    const [files, sources] = await Promise.all([
      Promise.allSettled(imports.map(item => verifyDraftFile(owner, thread, item))),
      Promise.allSettled(citations.map(citation => verifyDraftCitation(owner, citation)))
    ]);
    const valid = items => items.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    const warning = [...files, ...sources].some(result => result.status === "rejected") ? text(
      "部分草稿附件已更改或不可用。请核对并重新添加缺失的材料。",
      "Some draft attachments changed or are unavailable. Review the draft and attach any missing materials again.") : "";
    return {materials: valid(files), selected: valid(sources), templateId, templateRevision, modelChoice, warning,
      resource: handoff.retainExcerpt(resource, owner), consume() {
      if (sessionStorage.getItem(key) === value) sessionStorage.removeItem(key);
    }};
  })();
}
function rememberDraft(owner, thread, draft, generation, workspace = draftWorkspace) {
  if (!workspace) return false;
  const key = modeDraftKey(workspace, owner, thread, generation);
  const template = templates.selectedSingleTemplate();
  const imports = draft.materials.map(({id, revision}) => ({id, revision}));
  const citations = draft.citations.map(({citation: {kind, id, page, offset, hash, quote}}) => ({kind, id, page, offset, hash, characters: Array.from(quote).length}));
  // External excerpts were explicitly selected. Keep this exact approved text in the tab without opening the connection again.
  const resource = handoff.retainExcerpt(draft.resource, owner);
  const {modelChoice} = draft;
  if (imports.length || citations.length || resource || template || modelChoice) {
    sessionStorage.setItem(key, JSON.stringify({imports, citations, resource, templateId: template?.id, templateRevision: template?.revision, modelChoice}));
  } else sessionStorage.removeItem(key);
  return true;
}
async function retainModeDraft(workspace, owner, thread, materials) {
  const draft = runs.compositionState();
  const importedIds = new Set(draft.materials.map(item => item.id));
  if (!materials) {
    materials = importedIds.size ? await checkedMaterials({sourceSessionId: thread, projectId: owner, materials: draft.materials}) : [];
  }
  if (!scopeAvailable() || owner !== projectId() || thread !== runs.activeThread()) return false;
  return rememberDraft(owner, thread, {...draft, materials: materials.filter(item => importedIds.has(item.id))}, scopeGeneration(owner), workspace);
}

function discoveryRoute() {
  const owner = projectId(), thread = runs.activeThread();
  const query = new URLSearchParams({tab: "discover", trigger: "lab", labProject: owner});
  if (owner) query.set("project", owner);
  if (thread) query.set("labRun", thread);
  if (new URL(location.href).searchParams.get("fromRoundtable") === "1") query.set("labFromRoundtable", "1");
  return "/tools?" + query;
}
async function openDiscoveryTool() {
  const destination = discoveryRoute();
  if (leavingForDiscovery || !scopeAvailable() || !templates.canLeave()) return;
  if (runs.restoringDraft()) {
    tell(text("草稿正在恢复，请稍后再打开文献推荐。", "Wait for the draft to finish restoring before opening recommendations."));
    return;
  }
  leavingForDiscovery = true;
  const owner = projectId(), thread = runs.activeThread();
  const onCatalog = () => $("lab-tools-dialog").open && toolPanel.active() === "directory" &&
    owner === projectId() && thread === runs.activeThread();
  try {
    const {workspace} = await req("/api/health");
    if (!onCatalog()) return;
    await runs.saveDraft();
    if (!onCatalog() || !await retainModeDraft(workspace, owner, thread) || !onCatalog()) return;
    const from = new URL(location.href);
    from.searchParams.set("tools", "discovery");
    handingOff = true;
    SciShellLayout.navigate(destination, {from});
  } catch (error) { if (onCatalog()) tell(error.message); }
  finally { leavingForDiscovery = false; }
}
function restoreDiscoveryPanel() {
  const from = new URL(location.href);
  if (from.searchParams.get("tools") !== "discovery") return;
  from.searchParams.delete("tools");
  SciStationNav.commitURL(from, "replace");
  toolPanel.open("discovery");
}
window.addEventListener("popstate", restoreDiscoveryPanel);

async function showPendingTransfer() {
  const ticket = ++transferSequence;
  pendingTransfer = null; $("lab-transfer-notice").hidden = true;
  if (!scopeAvailable() || new URL(location.href).searchParams.get("fromRoundtable") !== "1") return;
  const owner = projectId();
  try {
    const {workspace} = await req("/api/health");
    const input = handoff.readModeTransfer("single", {workspace, projectId: owner, projectGeneration: scopeGeneration(owner)});
    if (!input || ticket !== transferSequence) return;
    input.materials = await checkedMaterials(input);
    if (ticket !== transferSequence) return;
    pendingTransfer = input; $("lab-transfer-notice").hidden = false;
  } catch (error) { if (ticket === transferSequence) tell(error.message); }
}
function sourceUrl(path, queryKey, id, room) {
  const query = transferQuery(id); query.set(queryKey, room);
  return path + "?" + query;
}
function showTransfer(direction, input, limit = "", retainedMaterials) {
  transferReview = {direction, input, originThread: runs.activeThread(), retainedMaterials,
    epoch: transferSequence, draft: runs.handoffDraftStamp()};
  const incoming = direction === "in";
  $("lab-transfer-heading").textContent = incoming ? text("复核圆桌上下文", "Review Roundtable context") : text("转到圆桌", "Switch to Roundtable");
  $("lab-transfer-apply").textContent = incoming ? text("加入新对话草稿", "Add to new chat draft") : text("在圆桌中复核", "Review in Roundtable");
  const context = $("lab-transfer-context");
  context.maxLength = handoff.modeContextLimit;
  context.value = input.context;
  const sourceLink = $("lab-transfer-source");
  sourceLink.hidden = !input.sourceSessionId;
  if (input.sourceSessionId) sourceLink.href = sourceUrl(incoming ? "/studio" : "/lab", incoming ? "session" : "run", input.projectId, input.sourceSessionId);
  $("lab-transfer-limit").hidden = !limit; $("lab-transfer-limit").textContent = limit;
  $("lab-transfer-materials").replaceChildren(...input.materials.map(item => {
    const row = document.createElement("li"); row.textContent = item.name; return row;
  }));
  const dialog = $("lab-transfer-dialog");
  dialog.querySelector("[data-lab-status]").textContent = "";
  dialog.returnValue = "";
  dialog.showModal();
}
function finishPendingTransfer() {
  handoff.clearModeTransfer("single"); pendingTransfer = null; $("lab-transfer-notice").hidden = true;
  const url = new URL(location.href); url.searchParams.delete("fromRoundtable"); SciStationNav.commitURL(url, "replace");
}
function reviewIsCurrent(review) {
  return transferReview === review && $("lab-transfer-dialog").open && review.epoch === transferSequence &&
    review.originThread === runs.activeThread() && scopeAvailable() && review.input.projectId === projectId() &&
    (review.input.projectGeneration || 0) === scopeGeneration(review.input.projectId);
}
action("lab-transfer-preview", async () => {
  const input = pendingTransfer, epoch = transferSequence, thread = runs.activeThread();
  if (!input) return;
  const materials = await checkedMaterials(input);
  if (epoch === transferSequence && thread === runs.activeThread() && scopeAvailable() && input === pendingTransfer &&
      (input.projectGeneration || 0) === scopeGeneration(input.projectId)) {
    showTransfer("in", {...input, materials});
  }
});
action("lab-transfer-dismiss", finishPendingTransfer);
action("lab-transfer-apply", async () => {
  const review = transferReview;
  if (!review || !reviewIsCurrent(review)) throw Error(text("当前范围已改变。", "The active scope changed."));
  const {direction, input, originThread, retainedMaterials} = review;
  const context = $("lab-transfer-context").value.trim();
  if (!context) throw Error(text("请填写要带入的内容。", "Enter the context to carry over."));
  const materials = await refreshReviewedMaterials(input);
  if (!reviewIsCurrent(review)) return;
  if (direction === "in") {
    const provenance = input.sourceSessionId ? "\n\nSource Roundtable: " + sourceUrl("/studio", "session", input.projectId, input.sourceSessionId) : "";
    await runs.importTransfer({...input, materials}, context + provenance);
    finishPendingTransfer(); $("lab-transfer-dialog").close("imported"); $("question").focus();
    return;
  }
  if (!templates.canLeave()) return;
  await runs.saveDraft();
  const pending = retainedMaterials?.length && !materials.length ?
    await refreshReviewedMaterials({...input, sourceSessionId: originThread, materials: retainedMaterials}) : retainedMaterials;
  if (!reviewIsCurrent(review)) return;
  if (review.draft !== runs.handoffDraftStamp()) throw Error(text("草稿附件有变化，请重新打开转换预览。",
    "The draft attachments changed. Open the transfer preview again."));
  if (!await retainModeDraft(input.workspace, input.projectId, originThread, pending)) return;
  if (!reviewIsCurrent(review)) return;
  handoff.writeModeTransfer("roundtable", {...input, context, materials});
  const query = transferQuery(input.projectId); query.set("fromLab", "1");
  handingOff = true; location.assign("/studio?" + query);
});

action("lab-transfer-out", async () => {
  const room = runs.activeRoom(), owner = projectId(), draft = $(room ? "lab-reply" : "question").value.trim();
  if (!room && !draft && !runs.hasDraft() && !source) {
    tell(text("请输入消息或打开一段对话。", "Write a message or open a conversation."));
    return;
  }
  if ($("lab-transfer-dialog").open || openingTransfer) return;
  openingTransfer = true;
  const epoch = transferSequence, thread = runs.activeThread(), sourceStamp = runs.restoringDraft() ? null : runs.handoffDraftStamp();
  const current = () => epoch === transferSequence && scopeAvailable() && owner === projectId() && thread === runs.activeThread();
  try {
    const {workspace} = await req("/api/health");
    if (room && !handoff.scopeOwnsModeSource(room, owner)) return;
    const pending = await runs.prepareHandoff(owner);
    if (!current() || room?.id !== runs.activeRoom()?.id) return;
    const materials = [...new Map([...pending, ...(room?.materials || [])].map(item => [item.id, item])).values()];
    const parts = [];
    if (room?.topic) parts.push(messageText(room.topic, true));
    const done = room?.rounds?.flatMap(round => round.turns || []).filter(turn => turn.status === "done" && turn.text).at(-1);
    if (done) parts.push(text("最近的回答", "Latest answer") + "\n" + done.text);
    if (draft) parts.push(room ? text("当前草稿", "Current draft") + "\n" + draft : draft);
    if (source) parts.push(source.excerpt);
    const raw = parts.filter(Boolean).join("\n\n") || text("请讨论这些研究材料。", "Discuss these research sources.");
    const context = Array.from(raw).slice(0, handoff.modeContextLimit).join("");
    const overflow = materials.length > 12;
    const limit = [raw === context ? "" : text("预览包含上下文的前 2,400 字。原对话保留完整记录。",
      "The preview contains the first 2,400 characters. The original chat keeps the full record."),
      overflow ? text("原对话和草稿的附件超过 12 份。本次只带入文字，附件留在原处。",
        "The original chat and draft have more than 12 attachments. This transfer carries text only and leaves all attachments in place.") : ""].filter(Boolean).join(" ");
    const input = {workspace, projectId: owner, projectGeneration: scopeGeneration(owner), sourceSessionId: room?.id || "", context, materials: overflow ? [] : materials};
    input.materials = await checkedMaterials(input);
    const ids = new Set(pending.map(item => item.id));
    const retained = overflow && pending.length ? await checkedMaterials({...input, materials: pending}) :
      input.materials.filter(item => ids.has(item.id));
    if (!current() || room?.id !== runs.activeRoom()?.id) return;
    if (sourceStamp !== null && sourceStamp !== runs.handoffDraftStamp()) throw Error(text("草稿附件有变化，请重新打开转换预览。",
      "The draft attachments changed. Open the transfer preview again."));
    showTransfer("out", input, limit, retained);
  } catch (error) { if (current()) tell(error.message); }
  finally { openingTransfer = false; }
});

window.addEventListener("sci:change-ai-mode", event => {
  if (event.detail?.mode !== "roundtable") return;
  event.preventDefault();
  if (changingMode || !scopeAvailable()) return;
  const owner = projectId(), generation = scopeGeneration(owner), selection = runs.selectionEpoch();
  const current = () => scopeAvailable() && owner === projectId() &&
    generation === scopeGeneration(owner) && selection === runs.selectionEpoch();
  changingMode = true;
  void (async () => {
    try {
      await runs.saveDraft();
      if (!current()) return;
      await SciShellLayout.flushSessionSidebar();
      if (current()) location.assign(event.detail.href);
    } catch (error) {
      if (current()) tell(error.message);
    } finally {
      changingMode = false;
    }
  })();
});

action("list", async () => {
  const result = await projectContext.resource("list");
  if (!result) return;
  const {data: rows} = result;
  const pick = $("resources"); pick.replaceChildren(...rows.map(item => new Option(item.name || item.uri, item.uri))); $("resource-panel").hidden = !rows.length;
  tell(rows.length ? "已列出 " + rows.length + " 条资源。" : "此服务没有公开可读的资源。");
});
action("read", async () => {
  const uri = $("resources").value;
  const result = await projectContext.resource("read", uri);
  if (!result || uri !== $("resources").value) return;
  preview = {...result.data, projectId: result.projectId}; $("resource-text").value = preview.text; $("preview-panel").hidden = false;
});
action("select-excerpt", () => {
  const area = $("resource-text"); if (!preview) throw Error("请先预览资源。");
  const snippet = area.value.slice(area.selectionStart, area.selectionEnd).trim(); if (!snippet || Array.from(snippet).length > 2000) throw Error("请在预览中选中 1–2,000 字。");
  const {uri, server, sha256, projectId: pid, receipt} = preview; markSource({kind: "mcp-resource", uri, server, sha256, projectId: pid, receipt, excerpt: snippet});
  tell(text("选段已加入当前消息。", "Excerpt attached to this message."));
});
action("remove", () => markSource(null));
$("project").onchange = () => {
  if (previousScope !== null && !runs.canChangeSelection()) {
    scopeOptions(previousScope);
    return;
  }
  projectSelection({commit: true});
};
for (const [id, field] of [
  ["lab-attach-open", "lab-file-picker"],
  ["lab-attach-project", "local-record"],
  ["lab-attach-search", "local-query"],
]) {
  $(id).addEventListener("click", () => {
    popovers.close($("lab-attach-menu"));
    const dialog = $("lab-materials-dialog");
    dialog.querySelector("[data-lab-status]").textContent = "";
    if (id === "lab-attach-search") $("local-search").open = true;
    dialog.showModal();
    $(field).focus({preventScroll: true});
  });
}
$("lab-materials-dialog").addEventListener("close", () => $("lab-attach").focus({preventScroll: true}));
$("lab-tools-open").addEventListener("click", () => popovers.close($("lab-tools-menu")), {capture: true});
for (const button of document.querySelectorAll("[data-lab-tool-open]")) {
  button.addEventListener("click", () => {
    const panel = button.closest("[popover]");
    popovers.close(panel);
    toolPanel.open(button.dataset.labToolOpen, undefined,
      panel.id === "lab-tools-menu" ? $("lab-tools") : $("lab-draft-trigger"));
  });
}
$("lab-retrieval-settings").addEventListener("click", () => {
  popovers.close($("lab-assistant-settings"), false);
  $("lab-model-trigger").focus({preventScroll: true});
  $("lab-model-trigger").click();
});
for (const id of ["lab-transfer-out", "lab-rename-thread"]) {
  $(id).addEventListener("click", () => popovers.close($("lab-assistant-settings")), {capture: true});
}
$("lab-transfer-dialog").addEventListener("close", ({currentTarget: dialog}) => {
  if (dialog.returnValue === "imported" || document.querySelector("dialog[open]")) return;
  $(transferReview?.direction === "in" ? "lab-transfer-preview" : "lab-draft-trigger").focus({preventScroll: true});
});
for (const close of document.querySelectorAll("[data-lab-close]")) close.addEventListener("click", () => close.closest("dialog").close());

function scopeOptions(id = $("project").value || "@global") {
  const scope = $("project"), prior = scope.selectedOptions[0];
  scope.replaceChildren(new Option(text("不关联项目", "No project"), "@global"), ...projects.map(p => new Option(p.name, p.id)));
  if (id !== "@global" && !projects.some(p => p.id === id)) {
    const name = prior?.value === id ? prior.dataset.projectName || prior.textContent : id;
    const unavailable = new Option(text("项目不可用 · ", "Project unavailable · ") + name, id);
    unavailable.dataset.projectName = name; unavailable.disabled = true; scope.append(unavailable);
  }
  scope.value = id;
}

window.addEventListener("sci:language", () => { scopeOptions(); showScopeStatus(); templates.renderPresets(); runs.updateComposer(); });
$("endpoint").oninput = projectContext.clearResource;
$("resources").onchange = resetResource;

const initialScope = (async () => {
  const [list, rooms] = await Promise.all([
    req("/api/research/projects"),
    req("/api/studio/sessions"),
    templates.refresh(),
    workspaceForDraft().catch(() => {}),
    loadMarkdown().catch(() => {}),
  ]);
  projects = list; sessions = Array.isArray(rooms) ? rooms : rooms.sessions || [];
  scopeOptions(new URLSearchParams(location.search).get("project") || "@global");
  projectSelection();
  restoreDiscoveryPanel();
})().catch(e => tell(e.message));

let scopeRefresh = 0;
window.addEventListener("sci:projects-changed", () => {
  const ticket = ++scopeRefresh;
  initialScope.then(() => req("/api/research/projects")).then(list => {
    if (ticket !== scopeRefresh) return;
    projects = list; scopeOptions(); showScopeStatus(); runs.updateComposer(); runs.displayHistory();
  }).catch(error => { if (ticket === scopeRefresh) tell(error.message); });
});
window.addEventListener("sci:project-conversations-reset", event => {
  if (projectId() !== event.detail.id) return;
  handingOff = true; transferSequence++; runs.retireProject(event.detail.id);
});
