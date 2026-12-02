import {SciStationI18n} from "../shared/interface-language.js";
import {SciStationNav} from "../shell/workspace-nav.js";

export const byId = id => document.getElementById(id);
export const enc = encodeURIComponent;
export const navigation = SciStationNav;
export const text = (zh, en) => SciStationI18n?.text(zh, en) ?? zh;
export const local = (key, zh, en) => SciStationI18n?.message?.(key) ?? text(zh, en);
export const names = navigation.projectNames;
export const statusLabel = {
  get unread() { return text("未读", "Unread"); },
  get reading() { return text("阅读中", "Reading"); },
  get read() { return text("已读", "Read"); },
  get open() { return text("待办", "Open"); },
  get doing() { return text("进行中", "In progress"); },
  get inProgress() { return text("进行中", "In progress"); },
  get cancelled() { return text("已取消", "Cancelled"); },
  get done() { return text("已完成", "Completed"); },
};
export const projectBadge = navigation.projectBadgeNode;
export const state = {
  projects: [],
  project: null,
  papers: [],
  organization: {revision: 0, collections: {}, tags: {}},
  paperWikiStatus: {},
  libraryCollection: "",
  libraryTag: "",
  notes: [],
  wikiFolders: [],
  wikiQuery: "",
  tasks: [],
  taskCatalog: null,
  materials: [],
  meetings: [],
  graph: {
    nodes: [],
    edges: []
  },
  view: "overview",
  graphResult: null,
  graphQuery: null,
  graphError: "",
  graphPending: false,
  graphWorkflow: null,
  inspire: {seeds: [], rows: [], pending: false, error: ""},
  query: "",
  taskFilter: "",
  taskKind: "",
  taskTag: "",
  calendar: false,
  month: new Date(),
  loading: false,
  loadError: ""
};
const apiRoot = "/api/research/";
export async function request(path, options = {}) {
  const init = {
    method: options.method || "GET",
    signal: options.signal,
    headers: {
      Accept: "application/json"
    }
  };
  if (init.method !== "GET") init.headers["X-Roundtable"] = "1";
  if (options.body instanceof FormData) init.body = options.body;
  else if (options.body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  const res = await fetch(path.startsWith("/api/") ? path : apiRoot + path, init);
  if (!res.ok) {
    let msg, code;
    try {
      const j = await res.json();
      msg = j.error || j.message;
      code = j.code;
    } catch {}
    const error = new Error(msg || "操作失败（" + res.status + "）");
    error.status = res.status;
    error.code = code;
    throw error;
  }
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

export function projectPath(suffix = "", id = state.project?.id) {
  if (!id) throw new Error("请选择所属项目");
  return "projects/" + enc(id) + (suffix ? "/" + suffix : "");
}

export function taskPath(id = "", project) {
  const path = "tasks" + (id ? "/" + enc(id) : "");
  return project ? projectPath(path, project) : path;
}

export function studio(session) {
  return navigation.route("/studio", {project: state.project?.id, session});
}

export function reader(paper, project = state.project?.id) {
  return navigation.route("/reader", {paper, project});
}

export function toolsPage(tab, paper) {
  return navigation.route("/tools", {
    tab, paper, project: state.project?.id,
    date: tab === "calendar" && state.calendar ? localDate(state.month) : null
  });
}

export function viewURL(view, id = state.project?.id) {
  return navigation.research(view, id);
}

export function wikiURL(note, project = state.project?.id) {
  return navigation.route("/research", {view: "notes", project, note});
}

export function fmtDate(raw) {
  if (!raw) return "";
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? raw : new Intl.DateTimeFormat(SciStationI18n?.language || "zh-Hans", {
    month: "short",
    day: "numeric"
  }).format(d);
}

export function localDate(d) {
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

export function bytes(n) {
  return n < 1024 ? n + " B" : n < 1048576 ? Math.ceil(n / 1024) + " KB" : (n / 1048576).toFixed(1) + " MB";
}

export function scopedPapers() {
  return state.project ? state.papers.filter(p => (p.project_ids || []).includes(state.project.id)) : state.papers;
}

export const byRecent = (a, b) => String(b.updatedAt || b.updated_at || b.createdAt || "").localeCompare(String(a.updatedAt || a
  .updated_at || a.createdAt || ""));
