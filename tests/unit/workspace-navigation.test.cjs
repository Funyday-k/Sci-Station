"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {createTestDocument} = require("../lib/research-dom-fixture.cjs");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");

const navModule = "modules/shell/workspace-nav.js";
const {SciStationNav: navigation} = loadESMInContext(navModule, {URLSearchParams});
const read = name => readFileSync(path.join(__dirname, "../../web/static", name), "utf8");
const origin = "http://127.0.0.1:18765";

function mountNavigation(sandbox, {mocks, layout} = {}) {
  const {initializeWorkspaceNav, SciStationNav} = loadESMInContext(navModule, sandbox, {mocks});
  initializeWorkspaceNav({layout});
  return SciStationNav;
}

test("every desktop surface mounts the same workspace navigation", () => {
  const shell = read("workspace-shell.html");
  assert.equal(shell.match(/<nav data-workspace-nav /g).length, 1);
  const sidebar = shell.slice(shell.indexOf('<aside id="workspace-sidebar"'), shell.indexOf('</aside>'));
  assert.match(sidebar, /<nav data-workspace-nav /);
  assert.match(sidebar, /class="workspace-sidebar-footer workspace-main-nav"[^>]*>\s*<nav data-workspace-settings /);
  assert.doesNotMatch(shell, /class="workspace-roots"/);
  assert.match(sidebar, /id="workspace-context"/);
  assert.match(sidebar, /id="workspace-projects"/);
  assert.match(sidebar, /<section id="workspace-projects"[\s\S]*?id="btn-toggle-my-projects"[^>]+aria-controls="projectnav"[\s\S]*?id="projectnav"/);
  assert.doesNotMatch(shell, /id="workspace-all-projects"/);
  assert.match(sidebar, /id="btn-sidebar-collapse"[^>]*><svg[^>]+data-ui-icon="sidebar"/);
  assert.match(shell, /id="sidebar-hover-drawer"[^>]+hidden inert/);
  assert.ok(sidebar.indexOf('id="workspace-projects"') < sidebar.indexOf('{{block "sidebar" .}}'));
  assert.doesNotMatch(read("research.html"), /id="projectnav"|id="project-modules"/);
  assert.match(shell, /id="workspace-nav-toggle"[^>]+aria-controls="workspace-sidebar"/);
  assert.match(shell, /id="rail-close"/);
  assert.doesNotMatch(shell, /id="shell-inspect"/);
  assert.doesNotMatch(read("research.html"), /id="nav-toggle"/);
  assert.match(shell, /type="module" src="\/static\/modules\/shell\/entry.js"/);
  assert.match(shell,/{{template "content" ./);
  for (const page of ["research", "reader", "studio", "settings", "lab", "science-tools", "api"]) {
    const markup = read(page + ".html");
    assert.match(markup,/{{define "content"}}/,page);
    assert.doesNotMatch(markup,/<nav data-workspace-nav |<body|<iframe/i,page);
  }
  const links = navigation.destinations(new URL("/reader?paper=astro&project=project-B", origin));
  assert.deepEqual(Array.from(links, link => link.key), ["home","projects","library","lab","settings"]);
  assert.equal(links.find(link => link.active).key, "projects");
  assert.equal(links.find(l => l.key === "settings").href, "/settings?project=project-B");
  for (const link of links) {
    const url = new URL(link.href, origin);
    assert.equal(url.searchParams.get("project"), link.key === "settings" ? "project-B" : null);
  }
  assert.equal(navigation.destinations(new URL("/settings?project=A", origin)).find(l => l.active).key, "settings");
  assert.equal(navigation.isSettings(new URL("/settings", origin)), true);
  assert.equal(navigation.isSettings(new URL("/settings?section=plugins", origin)), true);
  assert.equal(navigation.isSettings(new URL("/prompts", origin)), true);
  assert.equal(navigation.isSettings(new URL("/studio?view=settings", origin)), false);
  assert.equal(navigation.isSettings(new URL("/studio?view=plugins", origin)), false);
  assert.equal(navigation.destinations(new URL("/reader?paper=astro", origin)).find(l => l.active).key, "library");
});

test("AI has one global entry and explicit chat and discussion modes with optional project scope", () => {
  for (const [path, mode] of [["/lab?project=A", "single"], ["/studio?project=A&session=room", "roundtable"]]) {
    const url = new URL(path, origin);
    const links = navigation.destinations(url);
    assert.equal(links.find(link => link.active).name, "AI");
    assert.equal(links.find(link => link.key === "lab").href, "/lab?scope=global");
    assert.equal(navigation.aiMode(url), mode);
  }
  assert.equal(navigation.modeURL("single", "A"), "/lab?project=A");
  assert.equal(navigation.modeURL("roundtable", null), "/studio?scope=global");
  assert.equal(navigation.aiMode(new URL("/settings", origin)), "");
  assert.equal(navigation.aiMode(new URL("/studio?view=settings", origin)), "roundtable");
});

test("settings navigation preserves sci.settings.entry for back-navigation from any surface", () => {
  const stored = new Map();
  const sessionStorage = {
    getItem: key => stored.has(key) ? stored.get(key) : null,
    setItem: (key, val) => stored.set(key, String(val)),
    removeItem: key => stored.delete(key),
  };
  const window = new EventTarget();
  const navEl = {dataset: {}, replaceChildren() {}};
  let followSettingsLink, useSidebarBack;
  const backLink = {href: "/research", addEventListener(type, fn) {
    if (type === "click") useSidebarBack = fn;
  }};
  const document = {
    getElementById: id => id === "workspace-settings-back" ? backLink : null,
    querySelector: sel => sel === "[data-workspace-nav]" ? navEl : null,
    createElement: () => ({dataset: {}, setAttribute() {}, append() {}}),
    addEventListener(type, fn) {
      if (type === "click") followSettingsLink = href => fn({
        button: 0, target: {closest(selector) {
          return selector === "a[href]" ? {href, hasAttribute: () => false} : null;
        }},
      });
    },
  };
  const startHref = origin + "/reader?paper=p1&project=P#quote=42";
  const location = new URL(startHref);
  const visited = [];
  location.assign = value => visited.push(value);
  const history = {state: null, replaceState(s) { this.state = s; }};
  const nav = mountNavigation({
    window, document, history, location, sessionStorage, URL, URLSearchParams, CustomEvent, Event, performance,
    fetch: async () => ({ok: true}),
  });
  const shortcut = nav.keyCommand({metaKey: true, key: ","});
  assert.equal(shortcut, "settings");
  assert.equal(window.SciStationNav.command(shortcut), true);
  assert.deepEqual(visited, ["/settings?project=P"]);
  const entry = JSON.parse(sessionStorage.getItem("sci.settings.entry"));
  assert.equal(entry.from, startHref);
  assert.equal(entry.to, origin + "/settings?project=P");

  // Re-entering on /settings consumes sci.settings.entry and wires the Back link.
  const settingsWindow = new EventTarget();
  const settingsLocation = new URL(entry.to);
  const settingsHistory = {state: null, replaceState(s) { this.state = s; }};
  mountNavigation({
    window: settingsWindow, document, history: settingsHistory, location: settingsLocation, sessionStorage,
    URL, URLSearchParams, CustomEvent, Event, performance, fetch: async () => ({ok: true}),
  });
  assert.equal(sessionStorage.getItem("sci.settings.entry"), null);
  assert.equal(settingsHistory.state.settingsReturn, startHref);
  assert.equal(backLink.href, startHref);
  settingsLocation.searchParams.set("section", "models");
  settingsLocation.assign = () => assert.fail("Cmd+, in Settings must retain the current history entry");
  assert.equal(settingsWindow.SciStationNav.command(shortcut), true);
  assert.equal(settingsHistory.state.settingsReturn, startHref);

  const promptsHref = origin + "/prompts?project=P";
  followSettingsLink(promptsHref);
  const restored = href => {
    const nextLocation = new URL(href);
    nextLocation.assign = value => visited.push(value);
    const nextHistory = {state: null, replaceState(s) { this.state = s; }};
    mountNavigation({
      window: new EventTarget(), document, history: nextHistory, location: nextLocation, sessionStorage,
      URL, URLSearchParams, CustomEvent, Event, performance, fetch: async () => ({ok: true}),
    });
    assert.equal(nextHistory.state.settingsReturn, startHref);
    assert.equal(nextHistory.state.settingsReturnPosition, null);
    assert.equal(backLink.href, startHref);
  };
  restored(promptsHref);
  const aiSettingsHref = origin + "/settings?section=ai&project=P";
  followSettingsLink(aiSettingsHref);
  restored(aiSettingsHref);
  useSidebarBack({button: 0, preventDefault() {}});
  assert.equal(visited.at(-1), startHref);
});

test("Settings restores all deep links and keyboard navigation across the six categories", () => {
  const markup = read("settings.html");
  const keys = [...markup.matchAll(/data-settings-page="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(keys, ["general", "models", "ai", "storage", "extensions", "about"]);
  const window = new EventTarget();
  const nav = new EventTarget();
  const elements = new Map();
  const document = {
    querySelector: selector => selector === ".settings-nav" ? nav : null,
    getElementById: id => elements.get(id),
    addEventListener() {},
  };
  for (const [, tag, id] of markup.matchAll(/<(\w+)[^>]*?\bid="([^"]+)"/g)) {
    elements.set(id, {id, tagName: tag.toUpperCase(), dataset: {},
      focus() { document.activeElement = this; },
      scrollIntoView() { document.scrolled = this; },
    });
  }
  const tabs = keys.map(key => Object.assign(elements.get("settings-tab-" + key), {
    dataset: {settingsPage: key},
    getAttribute: name => name === "aria-controls" ? "settings-panel-" + key : undefined,
    setAttribute(name, value) { this[name] = value; },
  }));
  nav.querySelectorAll = () => tabs;
  const location = new URL("/settings", origin);
  const commits = [];
  const history = {
    state: null,
    replaceState(state, _, url) {
      this.state = state;
      if (url) {
        commits.push("replace");
        location.href = url.href;
      }
    },
  };
  location.assign = () => assert.fail("Selecting Extensions must keep the current Settings document");
  const sandbox = {
    window, document, location, history, URL, CustomEvent, Event,
    fetch: async () => Response.json({modules: []}),
  };
  mountNavigation(sandbox);
  const {initializeSettingsNav} = loadESMInContext("modules/settings/settings-nav.js", sandbox);
  const restore = initializeSettingsNav();
  const check = category => {
    for (const tab of tabs) {
      const selected = tab.dataset.settingsPage === category;
      assert.equal(tab["aria-selected"], String(selected));
      assert.equal(tab.tabIndex, selected ? 0 : -1);
      assert.equal(elements.get(tab.getAttribute("aria-controls")).hidden, !selected);
    }
  };
  for (const [route, selected, target] of [
    ["/settings", "general"],
    ...keys.map(key => ["/settings?section=" + key, key,
      key === "models" ? "provider-profiles" : key === "storage" ? "settings-section-storage" : undefined]),
    ["/settings?section=appearance", "general", "settings-section-appearance"],
    ...["tools", "collaboration", "prompts"].map(key => ["/settings?section=" + key, "ai", "settings-section-" + key]),
    ...["modules", "calendar"].map(key => ["/settings?section=" + key, "storage", "settings-section-" + key]),
    ["/settings?section=plugins", "extensions", "settings-section-plugins"],
    ["/settings?section=notes%22", "general"],
    ["/settings?section=unknown", "general"],
  ]) {
    location.href = origin + route;
    window.dispatchEvent(new Event("popstate"));
    check(selected);
    if (target) {
      assert.equal(document.activeElement?.id, target, route);
      assert.equal(document.scrolled?.id, target, route);
    }
    if (target === "settings-section-modules") assert.ok(document.scrolled.open);
  }
  assert.deepEqual(commits, []);

  location.href = origin + "/settings?section=models&project=P#source";
  restore();
  tabs[1].focus();
  for (const [key, expected] of [
    ["ArrowUp", "general"], ["ArrowLeft", "about"], ["ArrowRight", "general"], ["ArrowDown", "models"],
    ["End", "about"], ["Home", "general"],
  ]) {
    nav.dispatchEvent(Object.assign(new Event("keydown", {cancelable: true}), {key}));
    check(expected);
    assert.equal(document.activeElement.dataset.settingsPage, expected);
    assert.equal(location.searchParams.get("project"), "P");
    assert.equal(location.hash, "#source");
    assert.equal(location.pathname, "/settings");
    assert.equal(location.searchParams.has("view"), false);
    assert.equal(location.searchParams.get("section"), expected === "general" ? null : expected);
  }
  assert.ok(commits.every(mode => mode === "replace"));
  assert.equal(window.SciStationNav.command("plugins"), true);
  assert.equal(commits.at(-1), "replace");
  assert.equal(location.searchParams.get("section"), "plugins");
  check("extensions");
});

test("AI commands stay unavailable until the active workspace confirms its module", async () => {
  let complete;
  const config = new Promise(resolve => { complete = resolve; });
  const window = new EventTarget();
  const links = {dataset:{},replaceChildren(...items){this.items = items;}};
  const document = {
    getElementById:()=>null,
    querySelector:selector => selector === "[data-workspace-nav]" ? links : null,
    createElement:()=>({dataset:{},setAttribute(name, value){ this[name] = value; },append(){}}),addEventListener(){}
  };
  const location = new URL("/research?view=projects", origin);
  const destinations = [];
  location.assign = value => destinations.push(value);
  const history = {state:null,replaceState(state){this.state=state;}};
  const nav = mountNavigation({
    window, document, history, location, URL, URLSearchParams, CustomEvent, Event, performance, fetch: async () => ({ok: true}),
  }, {
    mocks: {"modules/shared/research-modules.js": {SciStationModules: {load: () => config}}},
  });
  const visible = () => links.items.some(link=>link.dataset.section === "lab");
  assert.equal(visible(),false);
  nav.command("lab");
  nav.command("roundtable");
  assert.deepEqual(destinations,[]);
  const moduleState = effective => ({modules:[{id:"ai-lab", effective}, {id:"projects", effective:true}]});
  window.dispatchEvent(new CustomEvent("sci:modules",{detail:{project:"",state:moduleState(false)}}));
  complete(moduleState(true));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(visible(), false);
  window.dispatchEvent(new CustomEvent("sci:modules",{detail:{project:"",state:moduleState(true)}}));
  assert.equal(visible(),true);
  const projects = () => links.items.find(link => link.dataset.section === "projects");
  assert.equal(projects()["aria-current"], "page");
  nav.command("lab");
  assert.deepEqual(destinations,["/lab?scope=global"]);
  location.search = "?project=A";
  nav.update();
  assert.equal(projects()["aria-current"], "page");
  nav.command("projects");
  nav.command("calendar");
  assert.deepEqual(destinations, ["/lab?scope=global", "/research?view=projects", "/research?view=tasks&tab=calendar"]);
});

test("native AI mode switches keep the project and wait for a pending conversation pane preference", async () => {
  let finishWrite;
  let pendingWrite;
  const config = {modules:[{id:"ai-lab", effective:true}]};
  const window = new EventTarget();
  const navElement = {dataset:{},replaceChildren(){}};
  const document = {
    getElementById:()=>null,
    querySelector:selector => selector === "[data-workspace-nav]" ? navElement : null,
    createElement:()=>({dataset:{},setAttribute(){},append(){}}),addEventListener(){}
  };
  const location = new URL("/lab?project=A&run=chat-1", origin);
  const visited = [];
  location.assign = value => visited.push(value);
  const history = {state:null,replaceState(state){this.state=state;}};
  mountNavigation({
    window, document, history, location, URL, URLSearchParams, CustomEvent, Event, performance, fetch: async () => ({ok: true}),
  }, {
    mocks: {"modules/shared/research-modules.js": {SciStationModules: {load: async () => config}}},
    layout: {top: items => items, updateNavigation() {}, decorateTop() {}, flushSessionSidebar: () => pendingWrite},
  });
  await new Promise(resolve => setImmediate(resolve));

  let block = true;
  const changes = [];
  window.addEventListener("sci:change-ai-mode", event => {
    changes.push(event.detail);
    if (block) event.preventDefault();
  });
  window.SciStationNav.command("roundtable");
  assert.equal(changes.length, 1);
  assert.equal(changes[0].mode, "roundtable");
  assert.equal(changes[0].href, "/studio?project=A");
  assert.deepEqual(visited, []);

  block = false;
  pendingWrite = new Promise(resolve => { finishWrite = resolve; });
  window.SciStationNav.command("roundtable");
  assert.deepEqual(visited, []);
  finishWrite();
  await pendingWrite;
  assert.deepEqual(visited, ["/studio?project=A"]);
  pendingWrite = new Promise(resolve => { finishWrite = resolve; });
  window.SciStationNav.command("roundtable");
  window.dispatchEvent(new Event("popstate"));
  finishWrite();
  await pendingWrite;
  assert.equal(visited.length, 1, "a history change supersedes a pending mode switch");
});

function findChild(root, predicate) {
  if (!root) return null;
  if (predicate(root)) return root;
  for (const child of root.children) {
    const found = findChild(child, predicate);
    if (found) return found;
  }
  return null;
}

function mountResearch(start, sessions=[], intercept) {
  const projects = [{id:"A",name:"Solar",path:"/one"}, {id:"B",name:"Lensing",path:"/two"}];
  const papers = [{id:"p1",title:"Solar paper",project_ids:["A"]},{id:"p2",title:"Lensing paper",project_ids:["B"]}];
  const tasks = projects.map(p => ({id:"task" + p.id, projectId:p.id, title:p.name + " task", revision:3,status:"open"}));
  const responses = new Map([
    ["/api/research/projects", projects], ["/api/research/papers", papers], ["/api/research/tasks", tasks],
    ["/api/research/task-tags", {revision: 0, tags: []}],
    ["/api/research/papers/organization", {revision: 0, collections: {}, tags: {}}],
    ["/api/studio/sessions", {sessions}],
  ]);
  for (const p of projects) {
    for (const [k,v] of Object.entries({notes:[],tasks:tasks.filter(t => t.projectId === p.id),materials:[],graph:{nodes:[],edges:[]}, "wiki/folders":[]})) {
      responses.set("/api/research/projects/" + p.id + "/" + k,v);
    }
  }
  const calls = [], listeners = {}, elements = {};
  const document = createTestDocument();
  for (const match of read("research.html").matchAll(/\bid="([^"]+)"/g)) {
    elements[match[1]] = document.createElement("div");
  }
  elements.modal.addEventListener = (event, handler) => { listeners["modal." + event] = handler; };
  Object.assign(document, {
    getElementById: id => elements[id] || findChild(elements.main, node => node.getAttribute("id") === id),
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener: (event, cb) => { listeners[event] = cb; }
  });
  const location = {href:new URL(start, origin).href,origin};
  const window = new EventTarget();
  const entries = [{state:null,href:location.href}];
  let index = 0;
  const history = {
    get state() { return entries[index].state; },
    get length() { return entries.length; },
    replaceState(state, _, url = location.href) {
      entries[index] = {state,href:new URL(url,origin).href};
      location.href = entries[index].href;
    },
    pushState(state, _, url) {
      entries.splice(++index, entries.length);
      this.replaceState(state, _, url);
    },
    go(delta) {
      queueMicrotask(() => {
        index += delta;
        location.href = entries[index].href;
        window.dispatchEvent(Object.assign(new Event("popstate"), {state:history.state}));
      });
    }
  };
  const fetch = async (url, init) => {
    calls.push({url,init});
    const intercepted = intercept?.(url, init);
    if (intercepted) return intercepted;
    if(init.method==="PATCH" && url==="/api/research/projects/B/tasks/taskB")return Response.json({});
    assert.ok(responses.has(url),url);
    return Response.json(responses.get(url));
  };
  const sandbox = {
    window, document, location, history, fetch, URL, URLSearchParams, FormData, Event,
    localStorage: {getItem: () => "B"}, setTimeout, clearTimeout,
  };
  const nav = mountNavigation(sandbox, {
    mocks: {
      "modules/shared/research-modules.js": {
        SciStationModules: {load: async () => ({modules: Object.values(navigation.viewModules).map(id => ({id, effective: true}))})},
      },
      "modules/shared/assets.js": {
        ...loadESMInContext("modules/shared/assets.js", {}),
        loadAsset: async () => {},
      },
      "modules/shared/citation-panel.js": {SciStationCitations: undefined, initializeCitations() {}},
      "modules/shared/ui-icons.js": {RoundtableIcons: {iconNode: () => null}},
    },
  });
  loadESMInContext("modules/research/entry.js", sandbox);
  const {SciResearch: ui} = loadESMInContext("modules/research/workspace.js", sandbox);
  return {ui, nav, elements, calls, listeners, window, history, location};
}

test("Research dialogs, Wiki results and action IDs preserve literal workspace text", async () => {
  const label = 'Alpha <strong>result</strong> & "notes"';
  const id = 'note-"A&B"';
  const mounted = mountResearch("/research?view=notes&project=A", [], url =>
    url === "/api/research/projects/A/notes" ? Response.json([{id, title:label, tags:[], aliases:[]}]) : null);
  const {ui, elements, listeners} = mounted;
  await new Promise(resolve => setImmediate(resolve));
  const rows = () => findChild(elements.main, node => node.getAttribute("id") === "wiki-results");
  const action = () => findChild(rows(), node => node.getAttribute("data-action") === "read-note");
  assert.equal(action().textContent, label);
  assert.equal(action().getAttribute("data-id"), id);
  assert.equal(findChild(action(), node => node.localName === "strong"), null);
  listeners.input({target:{id:"wiki-query", value:"no match"}});
  assert.equal(action(), null);
  listeners.compositionend({target:{id:"wiki-query", value:"Alpha"}});
  assert.equal(action().textContent, label);
  elements.modal.showModal = () => { elements.modal.open = true; };
  const control = ui.button(label, "read-note", {id});
  ui.dialog(label, ui.fragment(control));
  assert.equal(elements["dialog-title"].textContent, label);
  assert.equal(elements["dialog-content"].firstElementChild, control);
  assert.equal(control.childNodes[0].nodeType, 3);
  assert.equal(control.getAttribute("data-id"), id);
});

test("research keeps stale content inert and retries the failed project and calendar view", async () => {
  const hold = Promise.withResolvers();
  let fail = false;
  let delayed = true;
  const area = "/api/research/projects/B/tasks";
  const {ui, elements, listeners, location} = mountResearch("/research?view=tasks&project=A", [], url => {
    if (url !== area) return;
    if (delayed) {
      delayed = false;
      return hold.promise;
    }
    if (fail) return Response.json({error: "Task fixture unavailable"}, {status: 503});
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await tick();
  const firstSwitch = ui.load("B", "tasks", {historyMode: "push", calendar: true});
  await tick();
  assert.equal(elements.main.inert, true);
  assert.equal(elements["research-loading"].hidden, false);
  assert.match(elements["research-loading-message"].textContent, /Lensing/);
  assert.match(elements.main.innerHTML, /Solar task/);
  assert.equal(elements["search-open"].disabled, true);
  await ui.load("A", "tasks", {historyMode: "push"});
  hold.resolve(Response.json([{title: "Late Lensing task", status: "open"}]));
  await firstSwitch;
  assert.equal(elements.main.inert, false);
  assert.equal(elements["research-loading"].hidden, true);
  assert.doesNotMatch(elements.main.innerHTML, /Late Lensing task/);
  assert.equal(ui.state.project.id, "A");

  fail = true;
  await ui.load("B", "tasks", {historyMode: "push", calendar: true});
  assert.match(elements.main.innerHTML, /role="alert".*Task fixture unavailable/s);
  assert.match(elements.main.innerHTML, /data-action="reload"/);
  assert.doesNotMatch(elements.main.innerHTML, /当前列表没有任务/);
  assert.equal(new URL(location.href).searchParams.get("project"), "A");
  fail = false;
  await listeners.click({target: {closest: () => ({dataset: {action: "reload"}, hasAttribute: () => false})}});
  assert.equal(ui.state.project.id, "B");
  assert.equal(new URL(location.href).searchParams.get("tab"), "calendar");
  assert.match(elements.main.innerHTML, /class="calendar-head"/);
});

test("global library deep links stay global; project drilldown restricts the same papers", async () => {
  const {ui,elements,calls} = mountResearch("/research?view=papers");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.state.project,null);
  assert.match(elements.main.innerHTML,/Solar paper/);
  assert.match(elements.main.innerHTML,/Lensing paper/);
  assert.equal(calls.some(c=>c.url.includes("/projects/B")),false);
  await ui.load("A","papers");
  assert.match(elements.main.innerHTML,/Solar paper/);
  assert.doesNotMatch(elements.main.innerHTML,/Lensing paper/);
  await ui.load("missing","tasks");
  assert.equal(ui.state.project,null);
  assert.equal(ui.state.view,"projects");
  assert.match(elements.toast.textContent,/这个项目已归档或不存在/);
});

test("global tasks act on the owning project and reload the global calendar", async () => {
  const {ui,elements,calls,listeners} = mountResearch("/research?view=tasks");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.state.project,null);
  assert.match(elements.main.innerHTML,/Solar task/);
  assert.match(elements.main.innerHTML,/Lensing task/);
  const button={dataset:{action:"toggle-task",id:"taskB"},hasAttribute:()=>false};
  await listeners.click({target:{closest:()=>button}});
  const writes=calls.filter(c=>c.init.method==="PATCH");
  assert.equal(writes.length,1);
  assert.equal(writes[0].url,"/api/research/projects/B/tasks/taskB");
  assert.deepEqual(JSON.parse(writes[0].init.body),{revision:3,status:"done"});
  assert.equal(ui.state.project,null);
});

test("rebuilding a knowledge projection posts once and cannot refresh the next project", async () => {
  const pending = Promise.withResolvers();
  const endpoint = "/api/research/knowledge/rebuild?project=A";
  const {ui, calls, listeners} = mountResearch("/research?view=graph&project=A", [], url =>
    url === endpoint ? pending.promise : undefined);
  await new Promise(resolve => setImmediate(resolve));
  const control = {dataset: {action: "graph-rebuild"}, hasAttribute: () => false};
  const click = () => listeners.click({target: {closest: () => control}});
  const first = click();
  await click();
  const rebuilds = calls.filter(call => call.url === endpoint);
  assert.equal(rebuilds.length, 1);
  assert.equal(rebuilds[0].init.method, "POST");
  assert.equal(rebuilds[0].init.headers.get("X-Sci-Station"), "1");
  assert.deepEqual(JSON.parse(rebuilds[0].init.body), {});
  await ui.load("B", "tasks");
  const count = calls.length;
  pending.resolve(Response.json({records: 1}));
  await first;
  assert.equal(calls.length, count);
  assert.equal(ui.state.project.id, "B");
  assert.equal(ui.state.view, "tasks");
});

test("opening Knowledge without an active project makes no knowledge requests", async () => {
  const {ui, calls, elements} = mountResearch("/research?view=knowledge");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.state.project, null);
  assert.equal(findChild(elements.main, node => node.getAttribute("id") === "knowledge-panel"), null);
  await ui.load("missing", "knowledge");
  assert.equal(ui.state.view, "projects");
  assert.equal(calls.some(call => call.url.startsWith("/api/research/knowledge/")), false);
});

test("canonical and saved calendar routes open the month in the requested project", async () => {
  for (const route of [navigation.research("calendar", "A"), "/research?view=tasks&project=A&calendar=1"]) {
    const {ui, elements, listeners} = mountResearch(route);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.state.calendar, true);
    assert.equal(ui.state.project.id, "A");
    assert.match(elements.main.innerHTML, /class="calendar-head"/);
    await listeners.click({target: {closest: () => ({dataset: {action: "switch-calendar"}, hasAttribute: () => false})}});
    await ui.refresh();
    assert.equal(ui.state.calendar, false);
    assert.doesNotMatch(elements.main.innerHTML, /class="calendar-head"/);
  }
});

test("a Wiki page link resolves in its named project after the project loads", async () => {
  const {ui} = mountResearch("/research?view=notes&project=A&note=page-1");
  const opened = [];
  ui.openWikiNote = id => opened.push([ui.state.project.id, id]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(opened, [["A", "page-1"]]);
  assert.equal(ui.wikiURL("page-1"), "/research?view=notes&project=A&note=page-1");

  const missing = mountResearch("/research?view=notes&project=missing&note=page-1");
  missing.ui.openWikiNote = id => opened.push(["unexpected", id]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(opened, [["A", "page-1"]]);
});

test("meeting lists follow the stable project across folder changes and path reuse", async () => {
  const sessions=[
    {id:"moved",project_id:"A",project:"/old",title:"Moved project"},
    {id:"archived",project_id:"archived-ID",project:"/one",title:"Reused directory"},
    {id:"legacy",project:"/one",title:"Unbound legacy meeting"},
    {id:"other",project_id:"B",project:"/two",title:"Other project"}
  ];
  const {ui}=mountResearch("/research?project=A&view=meetings",sessions);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(Array.from(ui.state.meetings,s=>s.id),["moved"]);
  await ui.load("B","meetings");
  assert.deepEqual(Array.from(ui.state.meetings,s=>s.id),["other"]);
});

test("declining to leave a draft leaves the active root and history entry intact", () => {
  const callbacks = {};
  const sent = [];
  const historyMoves=[];
  let beforeunload=0;
  const window={
    addEventListener(event,handler){callbacks[event]=handler;},
    dispatchEvent(event){
      if(event.type==="beforeunload"){beforeunload++;return false;}
      return true;
    },
    confirm(){return false;}
  };
  const location=new URL("/lab?project=active",origin);
  const history={
    state:null,
    replaceState(state,_,url){this.state=state;if(url)location.href=url;},
    pushState(state,_,url){this.state=state;location.href=url;},
    go(delta){historyMoves.push(delta);}
  };
  const links={dataset:{},replaceChildren(){}};
  const document={
    body:{dataset:{workspaceSurface:"lab"}},
    getElementById(){return null;},
    createElement(){return {dataset:{},setAttribute(){},append(){}};},
    querySelector(selector){if(selector==="[data-workspace-nav]")return links;return {addEventListener(){},replaceChildren(){},append(){},setAttribute(){}};},
    addEventListener(){}
  };
  const nav = mountNavigation({
    document,window,history,location,URL,URLSearchParams,CustomEvent,Event,
    performance,fetch:async(path,init)=>{sent.push({path,init});return new Response(null,{status:204});}
  }, {
    mocks: {"modules/shared/research-modules.js": {
      SciStationModules: {load: async () => ({modules: [{id: "ai-lab", effective: true}]})},
    }},
  });
  window.SciStationNav.command("openWorkspace");
  assert.equal(sent.some(item=>item.path==="/api/workspace/open"),false);
  assert.equal(location.search,"?project=active");
  nav.commitURL("/lab?project=other","push");
  const savedCount=sent.length;
  let stopped=0;
  callbacks.popstate({state:{workspacePosition:0},stopImmediatePropagation(){stopped++;}});
  assert.deepEqual(historyMoves,[1]);
  callbacks.popstate({state:{workspacePosition:1},stopImmediatePropagation(){stopped++;}});
  assert.equal(stopped,2);
  assert.equal(beforeunload,2);
  assert.equal(sent.length,savedCount);
});

test("an earlier modal close event preserves newly opened Wiki page content", async () => {
  const {elements, listeners} = mountResearch("/research?view=notes&project=A");
  await new Promise(resolve => setImmediate(resolve));
  let cleared = 0;
  elements["dialog-content"].replaceChildren = () => { cleared++; };
  elements.modal.open = true;
  listeners["modal.close"]();
  assert.equal(cleared, 0);
  elements.modal.open = false;
  listeners["modal.close"]();
  assert.equal(cleared, 1);
});

test("Research confirms a dirty history traversal once and preserves Back and Forward", async () => {
  const {ui, nav, elements, window, history, location} = mountResearch("/research?project=A&view=notes");
  const settled = () => new Promise(resolve => setImmediate(resolve));
  await settled();
  nav.commitURL("/research?project=A&view=papers", "push");
  nav.commitURL("/research?project=B&view=notes", "push");
  history.go(-1);
  await settled();
  assert.equal(ui.state.view, "papers");
  let browserChecks = 0, editorPrompts = 0, accept = false;
  window.addEventListener("beforeunload", event => {
    browserChecks++;
    event.preventDefault();
  });
  window.confirm = () => { throw Error("duplicate workspace confirmation"); };
  elements.modal.showModal = () => { elements.modal.open = true; };
  elements.modal.close = () => { elements.modal.open = false; };
  ui.dialog("Draft", "Synthetic dirty editor", {canDismiss: () => { editorPrompts++; return accept; }});

  history.go(-1);
  await settled();
  assert.equal(history.length, 3);
  assert.equal(history.state.workspacePosition, 1);
  assert.equal(new URL(location.href).searchParams.get("view"), "papers");
  assert.equal(elements.modal.open, true);
  assert.equal(editorPrompts, 1);
  assert.equal(browserChecks, 0);

  accept = true;
  history.go(-1);
  await settled();
  assert.equal(history.state.workspacePosition, 0);
  assert.equal(ui.state.view, "notes");
  assert.equal(elements.modal.open, false);
  assert.equal(editorPrompts, 2);
  history.go(1);
  await settled();
  history.go(1);
  await settled();
  assert.equal(ui.state.project.id, "B");
  assert.equal(history.state.workspacePosition, 2);
  assert.equal(browserChecks, 0);
});

test("project sidebar expands only the active project by default while honoring explicit overrides", () => {
  const {isProjectCollapsed} = loadESMInContext("modules/shell/project-sidebar.js", {});
  // New user (no explicit overrides): active project expanded, others collapsed.
  const fresh = {collapsedProjects: [], expandedProjects: []};
  assert.equal(isProjectCollapsed("active", "active", fresh), false);
  assert.equal(isProjectCollapsed("other", "active", fresh), true);
  assert.equal(isProjectCollapsed("other", null, fresh), true);

  // Existing user with explicitly collapsed project keeps it collapsed even when active.
  const collapsedActive = {collapsedProjects: ["active"], expandedProjects: []};
  assert.equal(isProjectCollapsed("active", "active", collapsedActive), true);

  // Explicitly expanded inactive project stays expanded.
  const expandedOther = {collapsedProjects: [], expandedProjects: ["other"]};
  assert.equal(isProjectCollapsed("other", "active", expandedOther), false);
  assert.equal(isProjectCollapsed("third", "active", expandedOther), true);

  // Older release layout without expandedProjects still respects collapsedProjects.
  const legacy = {collapsedProjects: ["legacy-closed"]};
  assert.equal(isProjectCollapsed("legacy-closed", "legacy-closed", legacy), true);
  assert.equal(isProjectCollapsed("active", "active", legacy), false);
  assert.equal(isProjectCollapsed("other", "active", legacy), true);

  // AI session sidebar starts collapsed by default in workspace-shell.html (<= 260px default sidebar width).
  const shell = read("workspace-shell.html");
  assert.match(shell, /id="workspace-session-sidebar"[^>]*\bhidden\b[^>]*\binert\b/);
  assert.match(shell, /id="workspace-session-toggle"[^>]*aria-expanded="false"/);
});

test("sidebar shortcut works with Command or Control and respects editor shortcuts", () => {
  assert.equal(navigation.keyCommand({metaKey: true, key: "b"}), "toggleSidebar");
  assert.equal(navigation.keyCommand({ctrlKey: true, key: "b"}), "toggleSidebar");
  assert.equal(navigation.keyCommand({metaKey: true, shiftKey: true, key: "B"}), "");
  assert.equal(navigation.keyCommand({ctrlKey: true, key: "b", target: {closest: () => ({})}}), "");
});

test("sidebar peek debounces entry, follows diagonal movement, and protects focused content", () => {
  const rail = new EventTarget(), drawer = new EventTarget(), menu = new EventTarget();
  const document = new EventTarget(), window = new EventTarget();
  const drawerFocus = {};
  drawer.contains = element => element === drawerFocus;
  drawer.getBoundingClientRect = () => ({left: 92, top: 8, bottom: 600});
  document.getElementById = () => menu;
  document.querySelector = () => null;
  let now = 0;
  let nextTimer = 0;
  const timers = new Map();
  function advance(ms) {
    now += ms;
    for (const [id, timer] of timers) {
      if (timer.deadline > now) continue;
      timers.delete(id);
      timer.callback();
    }
  }
  const {initializeSidebarPeek} = loadESMInContext("modules/shell/sidebar-peek.js", {
    document, window,
    setTimeout(callback, delay) {
      timers.set(++nextTimer, {callback, deadline: now + delay});
      return nextTimer;
    },
    clearTimeout(id) { timers.delete(id); },
  });
  let enabled = true;
  const changes = [];
  const peek = initializeSidebarPeek(rail, drawer, {
    canOpen: () => enabled,
    setOpen: (...args) => changes.push(args),
  });
  const enter = () => rail.dispatchEvent(Object.assign(new Event("pointerenter"), {buttons: 0, pointerType: "mouse"}));
  const leave = () => rail.dispatchEvent(Object.assign(new Event("pointerleave"), {clientX: 52, clientY: 150}));
  enter();
  advance(149);
  leave();
  advance(1000);
  assert.deepEqual(changes, []);
  enabled = false;
  enter();
  advance(1000);
  assert.deepEqual(changes, []);
  enabled = true;
  enter();
  advance(150);
  assert.deepEqual(changes, [[true]]);
  leave();
  advance(190);
  window.dispatchEvent(Object.assign(new Event("pointermove"), {buttons: 0, clientX: 58, clientY: 137}));
  advance(190);
  assert.deepEqual(changes, [[true]]);
  drawer.dispatchEvent(new Event("pointerenter"));
  document.activeElement = drawerFocus;
  document.dispatchEvent(new Event("focusin"));
  drawer.dispatchEvent(new Event("pointerleave"));
  advance(500);
  assert.deepEqual(changes, [[true]]);
  document.activeElement = null;
  document.dispatchEvent(new Event("focusin"));
  advance(200);
  assert.deepEqual(changes, [[true], [false, false]]);
  enter();
  advance(150);
  peek.close(true);
  assert.deepEqual(changes.slice(-2), [[true], [false, true]]);
});
