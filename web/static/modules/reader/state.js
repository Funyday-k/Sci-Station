import {SciStationI18n} from "../shared/interface-language.js";
/**
 * Shared state and DOM/fetch utilities for the PDF reader surface.
 * @typedef {import("../shared/types.js").PaperSummary} PaperSummary
 */

export const by = id => document.getElementById(id);

export const inputs = new URLSearchParams(location.search);
export const paperID = inputs.get('paper') || '';
export const projectID = inputs.get('project') || '';
export const apiRoot = '/api/research/papers/' + encodeURIComponent(paperID);

export const state = {
  /** @type {any} */
  paper: null,
  annotations: [],
  selection: null,
  currentPage: 1,
  pageCount: 0,
  pageData: null,
  requestNumber: 0,
  searchNumber: 0,
  zoom: 1,
  found: null,
  projects: [],
  sessions: [],
  savedNote: '',
  noteRevision: 0,
  editingNote: false,
  nativeAvailable: false,
  browserPDF: false,
  editingAnnotation: null,
  savingNote: false,
  trackedPosition: false,
  pendingPosition: null,
  writingPosition: false,
  positionTimer: null,
  searchResults: [],
  searchedTerm: '',
  focusedResult: -1,
  recognized: new Map(),
  originalFrame: null,
  regionMode: false,
  drag: null,
  handoffSelection: null,
  dispatchingCommand: false,
};

export function scrollExtent() {
  const viewport = by('viewport');
  return Math.max(0, viewport.scrollHeight - viewport.clientHeight) || 0;
}

export function rememberPosition(immediate = false) {
  if (!state.trackedPosition || !state.paper?.file_sha256 || (!state.pageData && !state.browserPDF))
    return;
  const extent = scrollExtent();
  state.pendingPosition = {
    sourceHash: state.paper.file_sha256,
    page: state.currentPage,
    zoom: state.zoom,
    scroll: extent ? Math.min(1, Math.max(0, by('viewport').scrollTop / extent)) : 0
  };
  clearTimeout(state.positionTimer);
  if (immediate)
    void flushPosition();
  else
    state.positionTimer = setTimeout(flushPosition, 140);
}

export async function flushPosition() {
  if (!state.pendingPosition || state.writingPosition)
    return;
  const position = state.pendingPosition;
  state.pendingPosition = null;
  state.writingPosition = true;
  try {
    await fetchJSON(apiRoot + '/reading-position', 'POST', position, {keepalive: true});
  } catch (e) {
    if (!state.pendingPosition)
      message('未保存阅读位置。' + errorText(e));
  } finally {
    state.writingPosition = false;
    void flushPosition();
  }
}

export const text = (zh, en) => SciStationI18n?.text(zh, en) ?? zh;
export const local = (key, zh, en, ...args) => SciStationI18n?.message?.(key, ...args) ?? text(zh, en);
export const pageLabel = page => local('readerPageFormat', `第 ${page} 页`, `Page ${page}`, page);

export function message(value) {
  by('message').textContent = value;
}

export function errorText(error) {
  return error?.message || String(error);
}

export function node(tag, content, cls) {
  const el = document.createElement(tag);
  if (content != null)
    el.textContent = content;
  if (cls)
    el.className = cls;
  return el;
}

export function button(label, callback, cls = "button secondary small") {
  const el = node('button', label, cls);
  el.type = 'button';
  el.addEventListener('click', event => {
    Promise.resolve(callback(event)).catch(e => message(errorText(e)));
  });
  return el;
}

export async function fetchJSON(path, method = 'GET', payload, extra = {}) {
  const options = {...extra, method, cache: 'no-store', headers: method === 'GET' ? {} : {'X-Roundtable': '1'}};
  if (payload !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(payload);
  }
  const response = await fetch(path, options);
  if (!response.ok) {
    const raw = await response.text();
    let why = raw;
    try {
      const body = JSON.parse(raw);
      why = body.error || body.message || raw;
    } catch {
    }
    const err = new Error(why.trim() || '请求失败');
    err.status = response.status;
    throw err;
  }
  return response.status === 204 ? null : response.json();
}

export function place(el, b) {
  el.style.left = (b.x * 100) + '%';
  el.style.top = (b.y * 100) + '%';
  el.style.width = (b.width * 100) + '%';
  el.style.height = (b.height * 100) + '%';
}

export function sourceNotice(value) {
  by('sourceNotice').textContent = value;
  by('sourceNotice').hidden = false;
}
