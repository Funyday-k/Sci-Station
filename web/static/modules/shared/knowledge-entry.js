import {SciStationI18n} from "./interface-language.js";
import {SciStationModules} from "./research-modules.js";

const {text} = SciStationI18n;
const idPattern = /^[a-f0-9]{32}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const tokenPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const transferKey = "sci-station.knowledge-handoff.v1";
const lifetime = 5 * 60 * 1000;
const maxStatement = 16_000;
const projectURL = id => "/api/research/projects/" + encodeURIComponent(id);
const paperURL = id => "/api/research/papers/" + encodeURIComponent(id);
const positiveInteger = number => Number.isSafeInteger(number) && number > 0;
const knownID = id => typeof id === "string" && idPattern.test(id);
const validDigest = digest => typeof digest === "string" && digestPattern.test(digest);
const latest = (scope, stored) => Boolean(scope && stored &&
  scope.id === stored.id && scope.revision === stored.revision && scope.generation === stored.generation);

function scopeOf(project) {
  const generation = project?.conversationGeneration ?? 0;
  if (!knownID(project?.id) || !positiveInteger(project.revision) ||
      !Number.isSafeInteger(generation) || generation < 0 || project.conversationResetPending) return null;
  return {id: project.id, revision: project.revision, generation};
}

async function requestJSON(path, {method = "GET", body, response = "json"} = {}) {
  const headers = {"X-Roundtable": "1", "X-Sci-Station": "1", "X-Sci-Station-Request": "1"};
  const init = {method, headers, cache: "no-store"};
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const result = await fetch(path, init);
  if (!result.ok) throw new Error(text("无法读取选定的项目或原文。", "Could not read the selected project or source."));
  if (result.status === 204) return null;
  return response === "bytes" ? result.arrayBuffer() : result.json();
}

export function sourceBindingHint() {
  return text("请为声明绑定可核对的本地 PDF 页或 Markdown 行。", "Bind a verifiable local PDF page or Markdown line range.");
}

export function knowledgeClaim({statement, origin, claimOrigin = "inference", tool, model, sources = [], sourceHint}) {
  const body = typeof statement === "string" ? statement.trim() : "";
  if (!body) throw new Error(text("请先选中要起草的声明。", "Select the text to draft first."));
  if (Array.from(body).length > maxStatement) {
    throw new Error(text("选段超过 16,000 字符，请缩短后重试。", "Select a shorter passage of up to 16,000 characters."));
  }
  const firstLine = body.split(/\r?\n/, 1)[0].replace(/^#{1,6}\s+/, "");
  const title = Array.from(firstLine || body).slice(0, 120).join("");
  const provenance = {origin};
  if (tool) provenance.tool_id = tool;
  if (model) provenance.model_id = model;
  return {fields: {title, claim_origin: claimOrigin, provenance, sources}, body, sourceHint};
}

export function selectionWithin(element) {
  const selection = window.getSelection();
  if (!selection?.anchorNode || !selection.focusNode ||
      !element?.contains(selection.anchorNode) || !element.contains(selection.focusNode)) return "";
  return selection.toString().trim();
}

export function bindClaimAction(button, action, reportError, selectionRoot) {
  if (!button) return;
  if (selectionRoot) {
    button.addEventListener("mousedown", event => {
      if (selectionWithin(selectionRoot)) event.preventDefault();
    });
  }
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    button.disabled = true;
    try { await action(); }
    catch (error) { reportError(error.message || String(error)); }
    finally { button.disabled = false; }
  });
}

async function readScope(projectID, request) {
  const [health, project] = await Promise.all([request("/api/health"), request(projectURL(projectID))]);
  const scope = scopeOf(project);
  if (scope?.id !== projectID || typeof health?.workspace !== "string" || !health.workspace) return null;
  return {scope, workspace: health.workspace};
}

export async function startKnowledgeHandoff({
  project, paperID, build, isCurrent, request = requestJSON, navigate = url => location.assign(url),
}) {
  const projectID = typeof project === "string" ? project : project?.id;
  if (!knownID(projectID) || !isCurrent()) return false;
  const before = await readScope(projectID, request);
  if (!isCurrent()) return false;
  if (!before || (typeof project !== "string" && !latest(scopeOf(project), before.scope))) {
    throw new Error(text("项目状态已变化，请重新打开来源。", "The project changed. Reopen the source and try again."));
  }
  const draft = await build(projectID, request);
  if (!draft || !isCurrent()) return false;
  const after = await readScope(projectID, request);
  if (!isCurrent()) return false;
  if (after?.workspace !== before.workspace || !latest(after.scope, before.scope)) {
    throw new Error(text("项目状态已变化，请重新打开来源。", "The project changed. Reopen the source and try again."));
  }
  const token = crypto.randomUUID();
  sessionStorage.setItem(transferKey, JSON.stringify({
    token, expires: Date.now() + lifetime, ...after, paperID, draft,
  }));
  const query = new URLSearchParams({project: projectID, view: "knowledge", claim: token});
  navigate("/research?" + query);
  return true;
}

export async function consumeKnowledgeHandoff({project, token, isCurrent, request = requestJSON}) {
  if (typeof token !== "string" || !tokenPattern.test(token)) return null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(transferKey));
    if (saved?.token !== token) return null;
    // Remove before any await. Reload, Back, and simultaneous loads cannot replay it.
    sessionStorage.removeItem(transferKey);
    const scope = scopeOf(project);
    if (!Number.isSafeInteger(saved.expires) || saved.expires < Date.now() || !latest(scope, saved.scope) || !isCurrent()) return null;
    const current = await readScope(scope.id, request);
    if (current?.workspace !== saved.workspace || !latest(current.scope, scope) || !isCurrent()) return null;
    const draft = saved.draft;
    if (!draft?.fields || !Array.isArray(draft.fields.sources) || typeof draft.body !== "string") return null;
    const sourceURL = "/api/research/knowledge/sources/preview?" + new URLSearchParams({project: scope.id});
    const approved = await Promise.allSettled(draft.fields.sources.map(source =>
      request(sourceURL, {method: "POST", body: source})));
    if (!isCurrent() || (saved.paperID && approved.some(result => result.status === "rejected"))) return null;
    const fresh = draft.fields.sources.filter((source, index) => {
      const result = approved[index];
      return result.status === "fulfilled" && result.value?.health === "fresh" && result.value.sha256 === source.sha256;
    });
    const paperIDs = new Set(fresh.map(source => source.paper_id).filter(Boolean));
    if (saved.paperID) paperIDs.add(saved.paperID);
    const [confirmed, modules, memberships] = await Promise.all([
      readScope(scope.id, request),
      request(SciStationModules.endpoint(scope.id)),
      Promise.all([...paperIDs].map(async id => [id, await projectPaper(scope.id, id, request).catch(() => null)])),
    ]);
    if (!isCurrent() || confirmed?.workspace !== saved.workspace || !latest(confirmed.scope, scope) ||
        !SciStationModules.isEnabled(modules, "citation-graph")) return null;
    const pdfReader = SciStationModules.isEnabled(modules, "pdf-reader");
    const papers = new Map(memberships);
    if (saved.paperID && (!papers.get(saved.paperID) || !pdfReader)) return null;
    const sources = fresh.filter(source => (source.representation !== "pdf" || pdfReader) &&
      (!source.paper_id || papers.get(source.paper_id)));
    if (sources.length !== draft.fields.sources.length) draft.sourceHint ||= sourceBindingHint();
    draft.fields.sources = sources;
    return draft;
  } catch {
    return null;
  }
}

export async function projectPaper(project, paperID, request = requestJSON) {
  if (!knownID(project) || !knownID(paperID)) return null;
  const paper = await request(paperURL(paperID));
  return paper?.id === paperID && paper.project_ids?.includes(project) ? paper : null;
}

export async function pdfKnowledgeSource(project, evidence, request = requestJSON) {
  const {paperId, sourceHash, page, quote, annotationId, selectionStart, selectionEnd, ocr} = evidence || {};
  if (!positiveInteger(page) || !validDigest(sourceHash) || typeof quote !== "string" || !quote.trim()) return null;
  const paper = await projectPaper(project, paperId, request);
  if (!paper?.has_pdf || paper.file_sha256 !== sourceHash) return null;
  await request(paperURL(paperId) + "/verify-evidence", {
    method: "POST",
    body: {page, quote, sourceHash, annotationId, selectionStart, selectionEnd, ocr},
  });
  return {representation: "pdf", path: "library/pdf/" + paperId + ".pdf", sha256: sourceHash,
    paper_id: paperId, quote, locator: {page}};
}

async function sha256(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function markdownSelection(raw, offset, end, quote) {
  let startIndex, endIndex, startLine, endLine;
  for (let index = 0, rune = 0, line = 1; index < raw.length && rune < end; rune++) {
    if (rune === offset) {
      startIndex = index;
      startLine = line;
    }
    const crlf = raw[index] === "\r" && raw[index + 1] === "\n";
    if (rune === end - 1) endLine = line;
    if (crlf || raw[index] === "\n") line++;
    index += crlf || raw.codePointAt(index) > 0xffff ? 2 : 1;
    if (rune === end - 1) endIndex = index;
  }
  if (endIndex === undefined) return null;
  const passage = raw.slice(startIndex, endIndex);
  if (passage.replace(/\r\n?/g, "\n") !== quote) return null;
  return {quote: passage, locator: {start_line: startLine, end_line: endLine}};
}

export async function markdownKnowledgeSource(project, evidence, request = requestJSON) {
  const {source, quote, sourceHash} = evidence || {};
  if (source?.kind !== "paper-markdown" || source.projectId !== project ||
      !Number.isSafeInteger(source.offset) || source.offset < 0 ||
      !positiveInteger(source.end) || source.end <= source.offset ||
      typeof quote !== "string" || !quote.trim() || !validDigest(sourceHash)) return null;
  const paper = await projectPaper(project, source.id, request);
  const markdown = paper?.markdown_source;
  if (!knownID(markdown?.blob_id) || !validDigest(markdown.sha256)) return null;
  const expected = markdown.assets_sha256 ? await sha256(new TextEncoder().encode(
    "sci-station/paper-markdown/v1/" + markdown.sha256 + "/" + markdown.assets_sha256)) : markdown.sha256;
  if (sourceHash !== expected) return null;
  const bytes = await request(paperURL(paper.id) + "/body", {response: "bytes"});
  if (await sha256(bytes) !== markdown.sha256) return null;
  // Preserve BOMs and original line endings; Lab offsets count normalized Unicode runes.
  const raw = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes);
  const selection = markdownSelection(raw, source.offset, source.end, quote);
  if (!selection) return null;
  return {representation: "markdown", sha256: markdown.sha256, paper_id: paper.id,
    path: "library/markdown/" + paper.id + "-" + markdown.blob_id + ".md", ...selection};
}
