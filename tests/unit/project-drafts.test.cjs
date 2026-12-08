const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { loadESMInContext } = require("../lib/esm-vm-loader.cjs");

const read = name => fs.readFileSync(path.join(__dirname, "../..", "web", "static", name), "utf8");
const plain = value => JSON.parse(JSON.stringify(value));
const fixtureWorkspace = "fixture-root";
const one = { id: "one", path: "/work/one", name: "one" };
const two = { id: "two", path: "/work/two", name: "two" };

test("the live composer offers message tools and the disclosure owns round configuration", () => {
  const { $ } = fakeDOM();
  const { mountComposerCommands } = loadESMInContext("modules/studio/composer.js", { window: {} });
  const controls = mountComposerCommands({
    prefix: "run", root: {}, materials: {}, mention: {}, mentionsAvailable: () => false, $,
    mountMenu: controls => controls,
  });
  assert.deepEqual(Array.from(controls.commands(), item => item.label), ["添加图片", "添加文件", "@ 点名席位"]);
  const room = read("partials/studio-room.html");
  assert.ok(room.indexOf('id="studio-room-controls"') < room.indexOf('id="run-continuous-enabled"'));
  assert.ok(room.indexOf('id="run-continuous-enabled"') < room.indexOf('id="run-form"'));
});

test("opening a Roundtable source replaces the anchor and keeps the history position", () => {
  const location = new URL("http://127.0.0.1:18675/studio?project=fixture&session=meeting");
  const original = {workspacePosition:7,otherState:"kept"};
  const history = {
    state: original,
    replaceState(state, _, url) {
      this.state = state;
      if (url) location.href = url;
    },
    pushState() { throw Error("source anchor must stay in the current history entry"); }
  };
  const window = {addEventListener(){}};
  const document = {getElementById:()=>null,querySelector:()=>null,addEventListener(){}};
  const { $ } = fakeDOM();
  const target = {id:"round-2-codex",isConnected:true,classList:{add(){}},focus(){}};
  let selectedTab = "opinions";
  let scrolled;
  const sandbox = {
    window, document, history, location, URL, URLSearchParams,
    requestAnimationFrame: callback => callback(),
  };
  const { initializeWorkspaceNav } = loadESMInContext("modules/shell/workspace-nav.js", sandbox);
  initializeWorkspaceNav();
  const { revealRoomTarget } = loadESMInContext("modules/studio/room.js", sandbox);
  revealRoomTarget(target, false, {
    $,
    state: { view: "table" },
    switchView() {},
    compactWorkspace: false,
    setChatVisible() {},
    showRoomDrawer() {},
    openRoomTab(tab) { selectedTab = tab; },
    scrollToMessage: el => { scrolled = el; },
    locationObj: location,
  });
  assert.equal(location.hash, "#round-2-codex");
  assert.equal(location.search, "?project=fixture&session=meeting");
  assert.deepEqual(plain(history.state), original);
  assert.equal(selectedTab, "chat");
  assert.equal(scrolled, target);
});

function fakeDOM() {
  const elements = new Map();
  function node() {
    return {
      value: "",
      checked: false,
      disabled: false,
      open: false,
      dataset: {},
      style: {},
      textContent: "",
      hidden: false,
      listeners: {},
      children: [],
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute() {},
      removeAttribute() {},
      setCustomValidity(message) { this.validationMessage = message; },
      reportValidity() { this.reportedValidity = true; },
      checkValidity() { return true; },
      addEventListener(name, callback) {
        const prior = this.listeners[name];
        this.listeners[name] = prior ? (...args) => { prior(...args); callback(...args); } : callback;
      },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      querySelector(selector) {
        this.queries ||= new Map();
        if (!this.queries.has(selector)) this.queries.set(selector, node());
        return this.queries.get(selector);
      },
      add(child) { this.append(child); },
      focus() { this.focused = true; },
    };
  }
  const $ = id => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  return { $, document: { createElement: node, createTextNode: text => Object.assign(node(), {textContent:text}), getElementById: $, querySelectorAll: () => [] } };
}

function loadStudioSetup(document, window = {addEventListener() {}}) {
  const sandbox = {
    window,
    document,
    Option: function(text, value) { this.text = text; this.value = value; },
  };
  const { RoundtableSetup } = loadESMInContext("modules/studio/studio-setup.js", sandbox, {mocks: {
    "modules/studio/seating-plan.js": {
      RoundtableSeating: {mount: () => ({render() {}, highlight() {}, reveal() {}})},
    },
  }});
  const { mountContinuous } = loadESMInContext("modules/studio/continuous.js", sandbox);
  const { RoundtableIcons } = loadESMInContext("modules/shared/ui-icons.js", sandbox);
  return { RoundtableSetup, mountContinuous, RoundtableIcons };
}

function inputLimit(document) {
  const { paintInputLimit } = loadESMInContext("modules/studio/input-limit.js", { document });
  return paintInputLimit;
}

test("lazy document review follows the latest requested revision even when the sidebar is already open", async () => {
  const { $ } = fakeDOM();
  const waits = [], shown = [];
  const state = {selected:"meeting", session:{id:"meeting"}, view:"table", filePanelOpen:true};
  const { createFilesReviewController } = loadESMInContext("modules/studio/files-review.js", {
    document: {activeElement: null, querySelector: () => null},
    CustomEvent: class {},
    window: {dispatchEvent() {}},
  }, {mocks: {
    "modules/studio/styles.js": {loadStudioStyle: () => new Promise(resolve => waits.push(resolve))},
  }});
  const { openChanges: open } = createFilesReviewController({
    $,
    state,
    api() {},
    sessionPath: (suffix) => suffix,
    showError: (error) => { throw error; },
    clearError() {},
    allChanges: () => ["first", "second"],
    chatPosition() {},
    restoreChatPosition() {},
    onShowDiff: (change) => shown.push(change),
    onLoadFiles: async () => {},
  });
  const first = open("first"), second = open("second");
  waits[1](); await second;
  waits[0](); await first;
  assert.deepEqual(shown, ["second"]);
  const again = open("first");
  waits[2](); await again;
  assert.deepEqual(shown, ["second", "first"]);
});

test("document review starts the module worker with the normalized patch", async () => {
  const { $, document } = fakeDOM();
  document.createDocumentFragment = () => document.createElement("fragment");
  $("review-unit").querySelectorAll = () => [];
  const workers = [];
  const sandbox = {
    document, URL, URLSearchParams,
    Worker: class {
      constructor(url, options) {
        this.url = url;
        this.options = options;
        workers.push(this);
      }
      postMessage(message) { this.message = message; }
    },
  };
  const { createStudioState } = loadESMInContext("modules/studio/state.js", sandbox);
  const { createFilesReviewController } = loadESMInContext("modules/studio/files-review.js", sandbox);
  const state = createStudioState();
  state.selected = "meeting";
  state.session = {id: state.selected};
  const change = {path: "paper.md", before: "old", after: "new", revision: "revision"};
  const diff = "@@ -1 +1 @@\n-old\n+new\n";
  const files = createFilesReviewController({
    $, state, allChanges: () => [change], api: async () => ({diff}),
  });

  files.showDiff(change);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(workers.length, 1);
  assert.match(workers[0].url.pathname, /\/modules\/studio\/review-worker\.js$/);
  assert.equal(workers[0].options.type, "module");
  assert.equal(workers[0].message.path, change.path);
  assert.equal(workers[0].message.diff, diff);
});

test("a failed lazy module request retries at a fresh URL and concurrent opens share the result", async () => {
  const {retryableImport} = loadESMInContext("modules/shared/assets.js", {});
  const attempts = [];
  const module = {mount() {}};
  const open = retryableImport(suffix => {
    attempts.push("./feature.js" + suffix);
    return suffix ? Promise.resolve(module) : Promise.reject(Error("offline"));
  });

  const first = open();
  assert.equal(open(), first);
  await assert.rejects(first, error => error.cause.message === "offline");
  const retry = open();
  assert.equal(open(), retry);
  assert.equal(await retry, module);
  assert.equal(open(), retry);
  assert.deepEqual(attempts, ["./feature.js", "./feature.js?retry=1"]);
});

test("notice retries the failed Studio resource in the current room without reconnecting or clearing its draft", async () => {
  const { $ } = fakeDOM();
  const state = {selected:"meeting", session:{id:"meeting"}, view:"table"};
  const features = [], opened = [], attachments = ["fixture.pdf"];
  const failed = new Set(["files", "plugins"]);
  let reconnects = 0;
  const stylesheetFeature = new Map([["studio-diff.css", "files"], ["plugin-market.css", "plugins"]]);
  const ctx = {
    window: {dispatchEvent() {}},
    document: {activeElement: null, querySelector: () => null},
    CustomEvent: class {},
  };
  const { createNoticeController } = loadESMInContext("modules/studio/state.js", ctx, {mocks: {
    "modules/studio/styles.js": {async loadStudioStyle(path) {
      const feature = stylesheetFeature.get(path);
      assert.ok(feature, path);
      features.push(feature);
      if (failed.delete(feature)) throw Error("offline");
    }},
    "modules/shared/plugin-market.js": {
      RoundtablePlugins: {mount: () => ({updateSession() {}, openTools: () => opened.push("plugins")})},
    },
  }});
  const { createFilesReviewController } = loadESMInContext("modules/studio/files-review.js", ctx);
  const { createIntegrationsController } = loadESMInContext("modules/studio/integrations.js", ctx);
  const boot = () => { reconnects++; $("run-note").value = ""; attachments.length = 0; };
  const notice = createNoticeController({ $, getRetryFallback: () => boot });
  const files = createFilesReviewController({
    $,
    state,
    api() {},
    sessionPath: (suffix) => suffix,
    showError: notice.showError,
    clearError: notice.clearError,
    allChanges: () => ["revision"],
    chatPosition() {},
    restoreChatPosition() {},
    onShowDiff: () => opened.push("files"),
    onLoadFiles: async () => {},
  });
  const integrations = createIntegrationsController({
    $,
    state,
    api() {},
    sessionPath: (suffix) => suffix,
    showError: notice.showError,
    identity: {},
    assetFor: () => "",
  });
  const bindings = {
    openChanges: files.openChanges,
    openPluginTools: integrations.openPluginTools,
    retryError: notice.retryError,
    showError: notice.showError,
  };
  $("run-note").value = "Unsent question";
  for (const [feature, open] of [["files", bindings.openChanges], ["plugins", bindings.openPluginTools]]) {
    await open();
    assert.equal($("notice").hidden, false);
    await bindings.retryError();
    assert.equal($("notice").hidden, true);
    assert.equal(opened.at(-1), feature);
    assert.equal($("run-note").value, "Unsent question");
    assert.deepEqual(attachments, ["fixture.pdf"]);
  }
  assert.deepEqual(features, ["files", "files", "plugins", "plugins"]);
  assert.equal(reconnects, 0);
  failed.add("files");
  await bindings.openChanges();
  state.selected = "another meeting";
  await bindings.retryError();
  assert.deepEqual(features, ["files", "files", "plugins", "plugins", "files"]);
  bindings.showError(Error("disconnected"));
  await bindings.retryError();
  assert.equal(reconnects, 1);
});

test("both clients only display a length warning above the Unicode code-point limit", () => {
  const { $, document } = fakeDOM();
  const paint = inputLimit(document);
  const boundary = "中😀".repeat(6000);
  for (const id of ["new-topic", "run-note", "topic", "followup-note"]) {
    const input = $(id);
    const hint = $(id + "-limit");
    input.value = boundary;
    assert.equal(paint(id), true);
    assert.equal(hint.hidden, true);
    assert.equal(hint.textContent, "");
    input.value += "😀";
    assert.equal(paint(id), false);
    assert.match(input.validationMessage, /超出 1 个字符/);
    assert.equal(hint.hidden, false);
    assert.equal(hint.textContent, input.validationMessage);
    input.value = "👩‍💻";
    assert.equal(paint(id), true);
    assert.equal(hint.hidden, true);
    assert.equal(hint.textContent, "");
    assert.equal(input.validationMessage, "");
  }
});

test("Roundtable defaults to no project and honors only explicit project selections", () => {
  const { resolveSelection } = loadESMInContext("modules/studio/projects.js", { window: {} });
  assert.equal(resolveSelection([], "/old"), null);
  assert.equal(resolveSelection([one, two], "/old"), null);
  assert.equal(resolveSelection([one], "/old"), null);
  assert.equal(resolveSelection([one, two], two.path), null);
  assert.equal(resolveSelection([one, two], two.id), two);
  assert.equal(resolveSelection([one, two], "").global, true);
  assert.equal(resolveSelection([one], "").global, true);
  assert.equal(resolveSelection([one, two], "@global").global, true);
  assert.equal(resolveSelection([], "").global, true);
});

test("the project chooser identifies the visible draft while scope navigation is pending", async () => {
  const {$} = fakeDOM();
  let flush, destination;
  const sidebar = new Promise(resolve => { flush = resolve; });
  const location = {assign: url => { destination = url; }};
  const {createSessionFlowController} = loadESMInContext("modules/studio/session-flow.js", {location}, {mocks: {
    "modules/shell/shell-navigation.js": {SciShellLayout: {dismissSessionNav() {}, flushSessionSidebar: () => sidebar}},
    "modules/shell/workspace-nav.js": {SciStationNav: {route: (path, {project}) => path + "?project=" + project}},
  }});
  const state = {draftOpen:true, activeProject:"@global"};
  const flow = createSessionFlowController({$, state, retainDraft: () => true});
  flow.setRestoringRoute(false);
  $("create-project").value = two.id;
  const switching = flow.openDraft(two.id);
  assert.equal($("create-project").value, "@global");
  assert.equal(destination, undefined);
  flush();
  await switching;
  assert.equal(destination, "/studio?project=" + two.id);
});

test("project switching restores only that project's draft and drops legacy path and agenda values", async () => {
  const { $, document } = fakeDOM();
  const draftStore = new Map([["studio.setup-drafts.v1", JSON.stringify({
    [one.id + "|" + fixtureWorkspace]: {
      project: "/old-mismatched-path",
      topic: "first project draft",
      agenda: ["legacy agenda"],
      customAgenda: true,
      preset: "review",
    },
    [two.id + "|" + fixtureWorkspace]: { topic: "second project draft", members: [null] },
  })]]);
  const { RoundtableSetup } = loadStudioSetup(document);
  const setup = RoundtableSetup.mount({
    api: async () => ({ models: [{ id: "test", label: "Test", source: "sample", efforts: [] }], default_model: "test" }),
    assetFor: () => "",
    storageGet: key => draftStore.get(key),
    storageSet: (key, value) => draftStore.set(key, value),
  });
  setup.open(one, fixtureWorkspace);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal($("new-topic").value, "first project draft");
  assert.equal($("create-project-access").textContent, "讨论仅读取项目文件");
  assert.deepEqual(plain(setup.payload()), {
    projectId: one.id, members: [{ model: "test", effort: "auto" }], preset: "review",
  });
  $("new-topic").value = "unsent edits";
  $("new-topic").listeners.input();
  setup.open(two, fixtureWorkspace);
  assert.equal($("new-topic").value, "second project draft");
  assert.equal($("create-project-access").textContent, "讨论仅读取项目文件");
  assert.equal(setup.payload().projectId, two.id);
  $("new-topic").value = "B isolated draft";
  $("new-topic").listeners.input();
  setup.open({id:"@global", global:true}, fixtureWorkspace);
  assert.equal($("new-topic").value, "");
  setup.complete();
  setup.open(two, fixtureWorkspace);
  assert.equal($("new-topic").value, "B isolated draft");
  setup.suspend();
  assert.equal(setup.canSubmit(), false);
  setup.open(one, fixtureWorkspace);
  assert.equal($("new-topic").value, "unsent edits");
  assert.equal(setup.payload().projectId, one.id);
  setup.complete();
  setup.open(one, fixtureWorkspace);
  assert.equal($("new-topic").value, "");
  setup.open(two, fixtureWorkspace);
  assert.equal($("new-topic").value, "B isolated draft");
});

test("Roundtable topics, attachments and continuous setup are scoped to the current folder generation", async () => {
  const { $, document } = fakeDOM();
  const { RoundtableSetup } = loadStudioSetup(document);
  const key="studio.setup-drafts.v1", config="studio.continuous-drafts.v1";
  const store = new Map([
    [key,JSON.stringify({
      ["p|" + fixtureWorkspace]: {topic:"Old folder topic", materials:[{id:"old-file", name:"Old folder file"}]},
      ["other|" + fixtureWorkspace]: {topic:"Other project's topic"},
    })],
    [config,JSON.stringify({["p|" + fixtureWorkspace]: {enabled:true,goal:"Old folder plan"}})],
  ]);
  let attachments=[];
  const materials={set:items=>{attachments=items || [];},reset:()=>{attachments=[];},ready:()=>attachments,busy:()=>false,failed:()=>false};
  const mount=()=>RoundtableSetup.mount({
    api:async()=>({models:[{id:"test",efforts:[]}],default_model:"test"}),assetFor:()=>"",materials,
    storageGet:key=>store.get(key),storageSet:(key,value)=>store.set(key,value),
  });
  const old=mount();
  old.open({...one,id:"p"}, fixtureWorkspace);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($("new-topic").value,"Old folder topic");
  assert.deepEqual(plain(old.payload().material_ids),["old-file"]);
  assert.equal(old.payload().continuous.goal,"Old folder plan");
  old.retire();
  assert.equal(old.canSubmit(),false);
  assert.equal($("new-topic").value,"");
  assert.deepEqual(attachments,[]);

  const fresh=mount(), rebound={...two,id:"p",conversationGeneration:1};
  fresh.open(rebound, fixtureWorkspace);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($("new-topic").value,"");
  assert.equal(fresh.payload().continuous,undefined);
  assert.equal(fresh.payload().material_ids,undefined);
  assert.equal(fresh.payload().conversationGeneration,1);
  $("new-topic").value="Current folder topic";
  $("new-topic").listeners.input();
  fresh.open({...one,id:"other"}, fixtureWorkspace);
  assert.equal($("new-topic").value,"Other project's topic");
  fresh.open({...one,id:"p",conversationGeneration:2}, fixtureWorkspace);
  assert.equal($("new-topic").value,"");
  fresh.open(rebound, fixtureWorkspace);
  assert.equal($("new-topic").value,"Current folder topic");
});

test("setup restores workspace drafts and leaves unscoped topic and continuous drafts intact", async () => {
  const { $, document } = fakeDOM();
  const { RoundtableSetup } = loadStudioSetup(document);
  const key = "studio.setup-drafts.v1";
  const continuousKey = "studio.continuous-drafts.v1";
  const oldProject = {topic:"Legacy project"};
  const oldGlobal = {topic:"Unknown workspace"};
  const oldContinuous = {enabled:true, goal:"Unscoped plan"};
  const firstWorkspaceKey = "p|" + encodeURIComponent("/first");
  const store = new Map([
    [key, JSON.stringify({p:oldProject, "@global":oldGlobal})],
    [continuousKey, JSON.stringify({p:oldContinuous, "@global":oldContinuous})],
  ]);
  const setup = RoundtableSetup.mount({
    api: async () => ({models:[]}), assetFor: () => "", storageGet:key => store.get(key), storageSet:(key,value) => store.set(key,value),
  });
  const globalProject = {id:"@global", global:true};
  setup.open(globalProject, "/first");
  assert.equal($("new-topic").value, "");
  $("new-topic").value = "First workspace draft";
  $("new-topic").listeners.input();
  setup.open(globalProject, "/second");
  assert.equal($("new-topic").value, "");
  setup.open(globalProject, "/first");
  assert.equal($("new-topic").value, "First workspace draft");
  const project = {id:"p"};
  assert.throws(() => setup.open(project), /requires a workspace/);
  setup.open(project, "/first");
  assert.equal($("new-topic").value, "");
  assert.equal($("create-continuous-enabled").checked, false);
  $("new-topic").value = "First project draft";
  $("new-topic").listeners.input();
  $("create-continuous-goal").value = "First project plan";
  $("create-continuous-enabled").checked = true;
  $("create-continuous-enabled").listeners.change();
  setup.open(project, "/second");
  assert.equal($("new-topic").value, "");
  assert.equal($("create-continuous-enabled").checked, false);
  setup.open(project, "/first");
  assert.equal($("new-topic").value, "First project draft");
  assert.equal(setup.payload().continuous.goal, "First project plan");
  const savedTopics = JSON.parse(store.get(key));
  const savedContinuous = JSON.parse(store.get(continuousKey));
  assert.equal(savedTopics[firstWorkspaceKey].topic, "First project draft");
  assert.equal(savedContinuous[firstWorkspaceKey].goal, "First project plan");
  assert.deepEqual(savedTopics.p, oldProject);
  assert.deepEqual(savedTopics["@global"], oldGlobal);
  assert.deepEqual(savedContinuous.p, oldContinuous);
  assert.deepEqual(savedContinuous["@global"], oldContinuous);
  await new Promise(resolve => setImmediate(resolve));
});

function projectEditorDOM() {
  const { $, document } = fakeDOM();
  const createNode = document.createElement;
  document.createElement = document.createElementNS = () => {
    const node = createNode();
    node.style.setProperty = (key, value) => { node.style[key] = value; };
    return node;
  };
  const editor=$("project-editor"),confirm=$("project-directory-reset"),form=editor.querySelector("form");
  for(const dialog of [editor,confirm]) {
    dialog.showModal=()=>{dialog.open=true;};
    dialog.close=value=>{dialog.open=false;dialog.returnValue=value;dialog.listeners.close?.();};
    dialog.querySelectorAll=()=>[];
  }
  const fields=new Map(["name","description","colorHex","badgeShape","badgeLabel","newFolderName"].map(name=>[name,$(name)]));
  form.elements=[...fields.values()];
  form.elements.namedItem=name=>fields.get(name);
  form.reset=()=>{};
  form.reportValidity=()=>true;
  editor.querySelector("[data-custom-color]").parentElement = createNode();
  return {document, editor, confirm, form, fields};
}

test("the folder editor confirms destructive rebinds and resumes interrupted cleanup without a new pick", async () => {
  const {document, editor, confirm, form, fields} = projectEditorDOM();

  let project={id:"p",name:"Fixture",path:"/fixture/A",revision:1,directoryGrant:{}};
  let chosen=project.path;
  let picks=0;
  const directoryCalls=[], events=[];
  const location=new URL("http://fixture.test/lab?project=p&run=old&fromRoundtable=1");
  location.replace=url=>{location.href=url;};
  const window = {addEventListener() {}, dispatchEvent: event => events.push(event)};
  const request = async (route, method, body) => {
  if(route === "/api/health") return {workspace:"local"};
  if(route.endsWith("/pick-project")) {picks++;return {path:chosen};}
  if(route.endsWith("/directory")) {
    directoryCalls.push(plain(body));
    if(project.conversationResetPending) {
      assert.deepEqual(plain(body),{revision:project.revision,path:project.path,resetConversations:true});
      project={...project,conversationResetPending:false};
    } else if(body.path!==project.path) {
      if(!body.resetConversations)throw Object.assign(Error("Needs confirmation"),{status:409,code:"confirmation_required"});
      project={...project,path:body.path,revision:project.revision+1,conversationGeneration:1,conversationResetPending:true};
      throw Object.assign(Error("Cleanup needs retry"),{status:503,code:"reset_pending"});
    } else project={...project,revision:project.revision+1,conversationGeneration:0};
  } else if(method==="PATCH") project={...project,name:body.name,revision:project.revision+1};
  return project;
  };
  const webStorage=items=>Object.defineProperties({...items},{
    getItem:{value:function(key) {return this[key] || null;}},
    setItem:{value:function(key,value) {this[key]=String(value);}},
    removeItem:{value:function(key) {delete this[key];}},
  });
  const key="studio.setup-drafts.v1", transfer="sci-station.roundtable-to-lab.v1";
  const ownDraft="sci-station.lab-mode-draft.v1:p::fixture", otherDraft="sci-station.lab-mode-draft.v1:other::fixture";
  const localStorage=webStorage({[key]:JSON.stringify({
    p:{topic:"Unscoped"}, "p|local":{}, "p|other-root":{}, "p:1|local":{topic:"Current"},
    "other|local":{topic:"Other"}, "@global|local":{topic:"Global"},
  })});
  const sessionStorage=webStorage({[ownDraft]:"{}",[otherDraft]:"{}",[transfer]:JSON.stringify({projectId:"p"})});
  const {initializeProjectEditor} = loadESMInContext("modules/shell/project-editor.js", {
    window, document, URL, location, localStorage, sessionStorage,
    CustomEvent: class {constructor(type, {detail}) {this.type = type; this.detail = detail;}},
  }, {mocks: {
    "modules/shell/shell-navigation.js": {SciShellLayout: {request}},
    "modules/shell/project-sidebar.js": {SciProjectSidebar: {refresh: async () => {}}},
    "modules/shell/workspace-nav.js": {SciStationNav: {isSettings: () => false}},
  }});
  const projectEditor = initializeProjectEditor();
  const open = () => projectEditor.open("p"), select = () => editor.querySelector("[data-folder]").onclick();
  await open();
  fields.get("name").value="Renamed fixture";
  form.onsubmit({preventDefault() {}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(project.name,"Renamed fixture");
  assert.equal(confirm.open,false);
  await open();
  await select();
  assert.equal(confirm.open,false);
  assert.equal(project.conversationGeneration,0);
  assert.equal(sessionStorage.getItem(ownDraft),"{}");

  chosen="/fixture/B";
  const cancelled=select();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(confirm.open,true);
  assert.equal(confirm.querySelector("#project-directory-reset-path").textContent,chosen);
  confirm.close("cancel");
  await cancelled;
  assert.equal(project.path,"/fixture/A");
  assert.equal(sessionStorage.getItem(ownDraft),"{}");
  assert.equal(directoryCalls.some(call=>call.resetConversations),false);

  const accepted=select();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(confirm.open,true);
  confirm.close("reset");
  await accepted;
  assert.equal(directoryCalls.filter(call=>call.resetConversations).length,1);
  assert.equal(project.path,chosen);
  assert.equal(project.conversationResetPending,true);
  assert.equal(location.search,"?project=p&run=old&fromRoundtable=1");
  assert.equal(editor.querySelector("[data-retry-reset]").hidden,false);
  assert.equal(editor.querySelector("[data-folder]").hidden,true);
  assert.equal(sessionStorage.getItem(ownDraft),null);

  const originalPicks=picks;
  await editor.querySelector("[data-retry-reset]").onclick();
  assert.equal(picks,originalPicks);
  assert.equal(confirm.open,false);
  assert.equal(directoryCalls.filter(call=>call.resetConversations).length,2);
  assert.equal(project.conversationResetPending,false);
  assert.equal(project.conversationGeneration,1);
  assert.equal(location.search,"?project=p");
  assert.equal(sessionStorage.getItem(ownDraft),null);
  assert.equal(sessionStorage.getItem(transfer),null);
  assert.equal(sessionStorage.getItem(otherDraft),"{}");
  assert.deepEqual(JSON.parse(localStorage.getItem(key)),{
    p:{topic:"Unscoped"}, "p|other-root":{}, "p:1|local":{topic:"Current"},
    "other|local":{topic:"Other"}, "@global|local":{topic:"Global"},
  });
  assert.deepEqual(plain(events.filter(event=>event.type==="sci:project-conversations-reset").map(event=>event.detail)),[{id:"p",generation:1}]);
});

test("the project editor submits one primary with native folder selections and supports grant removal on edit", async () => {
  const {document, editor, form, fields} = projectEditorDOM();
  const calls = [];
  let pickedPath = "/fixture/selection";
  let project;
  const requests = async (route, method, body) => {
    calls.push({route, method, body: plain(body || {})});
    if (route.endsWith("/pick-project")) return {path: pickedPath};
    if (method === "POST" || method === "PATCH") {
      project = {
        ...project, ...body,
        id: "fixture", revision: 2, managedDirectory: true, path: "/managed/fixture",
        additionalFolders: body.folders.filter(item => !item.primary).map(({path}) => ({path}))
      };
    }
    return project;
  };
  const { initializeProjectEditor } = loadESMInContext("modules/shell/project-editor.js", {
    window: {addEventListener() {}, dispatchEvent() {}}, document, URL,
    location: {assign() {}}, CustomEvent: class {}
  }, {mocks: {
    "modules/shell/shell-navigation.js": {SciShellLayout: {request: requests}},
    "modules/shell/project-sidebar.js": {SciProjectSidebar: {refresh: async () => {}}},
    "modules/shell/workspace-nav.js": {SciStationNav: {research: () => "/fixture"}},
  }});
  const projectEditor = initializeProjectEditor();
  const click = selector => editor.querySelector(selector).onclick();
  const rows = () => editor.querySelector("[data-folder-list]").children;
  const radios = () => rows().map(row => row.children[0].children[0]);
  await projectEditor.open();
  fields.get("name").value = "Solar capture";
  await click("[data-add-folder]");
  pickedPath = "/fixture/Spectra & data";
  click("[data-new-folder]");
  fields.get("newFolderName").value = "Spectra & data";
  await click("[data-create-folder]");
  assert.deepEqual(calls[1].body, {newFolderName: "Spectra & data"});
  assert.equal(radios().filter(radio => radio.checked).length, 1);
  radios()[0].onchange();
  assert.equal(radios()[0].checked, true);
  assert.ok(radios().slice(1).every(radio => !radio.checked));

  const label = fields.get("badgeLabel");
  label.value = "星云";
  label.listeners.input({isComposing: true});
  assert.equal(label.value, "星云");
  label.listeners.compositionend();
  assert.equal(label.value, "星");
  editor.querySelector("[data-shapes]").children.find(button => button.dataset.shape === "cat").onclick();
  const color = editor.querySelector("[data-custom-color]");
  color.value = "#029975";
  color.oninput();
  await form.onsubmit({preventDefault() {}});
  const create = calls.find(call => call.route === "/api/research/projects");
  assert.deepEqual(create.body, {
    name: "Solar capture", description: "", colorHex: "#029975", badgeShape: "cat", badgeLabel: "星",
    folders: [{path: "", primary: true}, {path: "/fixture/selection", primary: false}, {path: pickedPath, primary: false}]
  });
  await projectEditor.open("fixture");
  rows()[1].children.find(child => child.dataset.removeFolder).onclick();
  await form.onsubmit({preventDefault() {}});
  const edit = calls.at(-1);
  assert.equal(edit.method, "PATCH");
  assert.equal(edit.body.revision, 2);
  assert.deepEqual(edit.body.folders, [{path: "/managed/fixture", primary: true}, {path: pickedPath, primary: false}]);
  await projectEditor.open("fixture");
  rows()[1].children.find(child => child.dataset.removeFolder).onclick();
  await click("[data-add-folder]");
  await form.onsubmit({preventDefault() {}});
  assert.deepEqual(calls.at(-1).body.folders, [
    {path: "/managed/fixture", primary: true}, {path: pickedPath, primary: false, repicked: true}
  ]);
});

test("the draft seat slider sends the chosen catalog level and resets it when the model changes", async () => {
  const { $, document } = fakeDOM();
  const { RoundtableSetup } = loadStudioSetup(document);
  const setup = RoundtableSetup.mount({
    api: async () => ({
      models: [
        {id: "first", source: "openai", input_modalities: ["text", "image"], efforts: ["auto", "high", "low"]},
        {id: "second", source: "ollama", input_modalities: ["text"], efforts: ["auto"]},
      ],
      default_model: "first",
    }),
    assetFor: () => "",
    storageGet: () => "",
    storageSet() {},
  });
  const row = () => $("chosen-members").children[0];
  const slider = () => row().children.find(node => node.className === "effort-field").children[1].children[0];
  setup.open(one, fixtureWorkspace);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(slider().type, "range");
  assert.equal(slider().max, "2");
  slider().value = "2";
  slider().listeners.input();
  assert.deepEqual(plain(setup.payload().members), [{model:"first", effort:"high"}]);

  const picker = row().children.find(node => node.className === "chosen-identity").children[0];
  picker.listeners.click();
  const directoryRows = $("member-options").children;
  const headings = directoryRows.filter(node => node.className === "directory-group-heading");
  assert.deepEqual(headings.map(node => node.textContent), ["OpenAI", "Ollama"]);
  const option = id => directoryRows.find(node => node.dataset?.modelId === id);
  const capabilities = button => button.children.find(node => node.className === "model-option-details")
    .children.find(node => node.className === "model-capabilities");
  assert.deepEqual(capabilities(option("first")).children.map(node => node.textContent), ["图像输入", "思考程度：低、高"]);
  assert.equal(capabilities(option("second")), undefined);
  option("second").listeners.click();
  assert.equal(slider().max, "0");
  assert.equal(slider().disabled, true);
  assert.deepEqual(plain(setup.payload().members), [{model:"second", effort:"auto"}]);
});

test("setup orders presets first, anchors Add seat in the section heading, groups providers in a logo rail, folds Advanced, and flags single-seat sub-agents", async () => {
  const html = read("partials/studio-setup.html");
  assert.ok(html.indexOf('id="preset-options"') < html.indexOf('id="create-composer"'), "presets must sit at the top");
  assert.equal(html.includes('id="create-attach"'), false, "redundant inline attach button removed");
  assert.equal(html.includes('id="create-plugins"'), false, "redundant inline plugins button removed");
  const advancedStart = html.indexOf('id="setup-advanced"');
  const advancedEnd = html.indexOf("</details>", advancedStart);
  const advancedHtml = html.slice(advancedStart, advancedEnd);
  assert.match(advancedHtml, /id="create-project-access"/);
  assert.match(advancedHtml, /id="create-continuous"/);

  const setupCss = read("studio-setup.css");
  assert.match(setupCss, /--palette-table-wood-light/, "tabletop uses wooden palette tokens instead of accent block");
  assert.doesNotMatch(setupCss, /--wood-light:\s*var\(--accent\)/);

  const { $, document } = fakeDOM();
  const rail = $("member-source-rail");
  // HTMLCollection is array-like, without Array.find and Array.filter.
  rail.replaceChildren = (...children) => { rail.children = {...children, length: children.length}; };
  const { RoundtableSetup, RoundtableIcons } = loadStudioSetup(document);
  const catalogModels = [
    { id: "claude-sonnet-5.5", label: "Claude Sonnet 5.5", source: "group", efforts: ["auto"] },
    { id: "codex/gpt-6.2-astra", label: "GPT-6.2-Astra", source: "codex", efforts: ["auto", "high"] },
    { id: "antigravity/gemini-4-neon", label: "Gemini 4 Neon", source: "antigravity", efforts: ["auto"] },
    { id: "other/gpt-5", label: "GPT-5", source: "other", efforts: ["auto"] },
  ];
  let subagentsEnabled = true;
  const storage = new Map();
  const setup = RoundtableSetup.mount({
    api: async () => ({ models: catalogModels, default_model: "" }),
    assetFor: src => RoundtableIcons.sourceMark(src),
    storageGet: key => storage.get(key),
    storageSet: (key, value) => storage.set(key, value),
    subagentsEnabled: () => subagentsEnabled,
  });
  setup.open(one, fixtureWorkspace);
  await new Promise(resolve => setImmediate(resolve));

  // The same header action remains aligned with both the empty and populated roster.
  assert.equal($("setup-advanced").open, false);
  assert.equal($("seating-empty").hidden, false);
  assert.equal($("seating-workspace").hidden, true);
  assert.equal($("member-header-actions").children[0], $("member-picker"));
  assert.equal($("member-quick-picks").hidden, false);
  assert.equal($("single-seat-hint").hidden, true);

  // Known providers keep their logos and unknown providers get a neutral mark.
  $("member-picker").listeners.click();
  const railButtons = () => Array.from(rail.children).filter(node => node.dataset?.source !== undefined);
  const provider = source => railButtons().find(node => node.dataset.source === source);
  assert.deepEqual(railButtons().map(node => node.dataset.source), ["", "group", "codex", "antigravity", "other"]);
  assert.equal(provider("codex").children[0].src, "/static/codex-avatar.svg");
  assert.equal(provider("antigravity").children[0].src, "/static/cli-antigravity.svg");
  assert.match(provider("other").children[0].className, /neutral-model/);

  // Filtering by codex via the sidebar rail shows only Codex models.
  const key = value => rail.listeners.keydown({key: value, preventDefault() {}});
  key("End");
  assert.equal($("member-source").value, "other");
  assert.equal(provider("other").focused, true);
  key("ArrowDown");
  assert.equal($("member-source").value, "");
  assert.equal(provider("").focused, true);
  provider("codex").listeners.click();
  assert.equal(provider("codex").focused, true);
  const codexOptions = $("member-options").children.filter(node => node.className?.includes("model-option"));
  assert.equal(codexOptions.length, 1);

  // Selecting one model reveals the single-seat sub-agent notice.
  const checkbox = codexOptions[0].children[0];
  checkbox.checked = true;
  checkbox.listeners.change();
  assert.equal($("seating-empty").hidden, true);
  assert.equal($("seating-workspace").hidden, false);
  assert.equal($("member-header-actions").children[0], $("member-picker"));
  assert.equal($("single-seat-hint").hidden, false);
  assert.equal($("member-inline-picks").hidden, false);
  subagentsEnabled = false;
  setup.setBusy(false);
  assert.equal($("single-seat-hint").hidden, true);
  subagentsEnabled = true;

  // Adding a second model via quick-insert hides the single-seat notice.
  $("member-inline-picks").children[0].listeners.click();
  assert.equal(setup.payload().members.length, 2);
  assert.equal($("single-seat-hint").hidden, true);

  const toggle = $("create-continuous-enabled");
  toggle.checked = true;
  toggle.listeners.change();
  assert.equal($("setup-advanced").open, false);
  setup.open(two, fixtureWorkspace);
  assert.equal($("setup-advanced").open, false);
  setup.open(one, fixtureWorkspace);
  assert.equal($("setup-advanced").open, false);
  assert.ok(setup.payload().continuous);
});

test("project attachments and a named chief survive switching drafts", async () => {
  const { $, document } = fakeDOM();
  const draftStore = new Map([["studio.setup-drafts.v1", JSON.stringify({
    [one.id + "|" + fixtureWorkspace]: {
      topic: "@Second · 席位 2，请起草议程",
      members: [{model:"first", effort:"auto"}, {model:"second", effort:"high"}],
    },
  })]]);
  let attached = [], uploading = false, failed = false;
  const materials = {
    set(items) { attached = items || []; },
    reset() { attached = []; },
    ready() { return attached; },
    busy() { return uploading; },
    failed() { return failed; },
  };
  const { RoundtableSetup } = loadStudioSetup(document);
  const { resolveMention } = loadESMInContext("modules/studio/seat-mention.js", { document });
  const setup = RoundtableSetup.mount({
    api: async () => ({
      models: [{id:"first", label:"First", efforts:[]}, {id:"second", label:"Second", efforts:["high"]}],
      default_model: "first",
    }),
    assetFor: () => "",
    storageGet: key => draftStore.get(key),
    storageSet: (key, value) => draftStore.set(key, value),
    materials,
  });
  setup.open(one, fixtureWorkspace);
  await new Promise(resolve => setImmediate(resolve));
  materials.set([{id:"material-1", name:"notes.md", mime:"text/markdown", excerpt:"private extract"}]);
  uploading = true;
  setup.materialsChanged();
  assert.equal($("create-submit").disabled, true);
  assert.equal(setup.canSubmit(), false);
  uploading = false;
  failed = true;
  assert.equal(setup.canSubmit(), false);
  failed = false;
  setup.materialsChanged();
  assert.equal(setup.canSubmit(), true);
  setup.open(two, fixtureWorkspace);
  assert.equal(setup.payload().material_ids, undefined);
  setup.open(one, fixtureWorkspace);
  const { target } = resolveMention($("new-topic").value, setup.mentionMembers());
  assert.equal(target, "seat-2");
  assert.deepEqual(plain(setup.payload(target)), {
    projectId: one.id, preset: "work", material_ids: ["material-1"],
    members: [{model:"second", effort:"high"}, {model:"first", effort:"auto"}],
  });
  assert.match(draftStore.get("studio.setup-drafts.v1"), /notes\.md/);
  assert.doesNotMatch(draftStore.get("studio.setup-drafts.v1"), /private extract/);
  setup.complete();
  setup.open(one, fixtureWorkspace);
  assert.equal(setup.payload().material_ids, undefined);
});

test("setup shows read-only discussion in every preset and no project directories in the global scope", async () => {
  const { $, document } = fakeDOM();
  const { RoundtableSetup } = loadStudioSetup(document);
  const setup = RoundtableSetup.mount({
    api: async () => ({ models: [{ id: "test", label: "Test", source: "sample", efforts: [] }], default_model: "test" }),
    assetFor: () => "",
    storageGet: () => "",
    storageSet() {},
  });
  setup.open(one, fixtureWorkspace);
  await new Promise(resolve => setImmediate(resolve));
  for (const [id] of [
    ["work"], ["review"], ["prioritize"], ["forum"],
  ]) {
    const input = $("preset-options").children.find(card => card.children[0].value === id).children[0];
    input.checked = true;
    input.listeners.change();
    assert.equal($("create-project-access").textContent, "讨论仅读取项目文件");
  }
  setup.open({id: "@global", path: "", global: true}, fixtureWorkspace);
  assert.equal($("create-project-access").textContent, "此会话无项目文件权限");
  const html = read("partials/studio-setup.html") + read("partials/studio-room.html");
  assert.match(html, /配置持续推进/);
  assert.match(html, /创建后请先核对议程，再点击「开始持续推进」/);
  assert.ok(html.indexOf("id=\"create-project-access\"") < html.indexOf("id=\"create-continuous\""));
  assert.match(html, /id=\"run-continuous-enabled\"[^>]*\/>持续推进/);
});

test("create refuses a stale path and retains the current draft on a request failure", async () => {
  const { $, document } = fakeDOM();
  const state = { writing: false, draftOpen: true, activeProject: one.id, enteredSessions: new Set() };
  const calls = [];
  const errors = [];
  let completions = 0;
  let chiefTarget = "";
  let payloadProject = two.id;
  let validContinuous = false;
  let failNext = true;
  let focusedAfterCreation = "";
  $("table-scroll").focus = () => { focusedAfterCreation = "conversation"; };
  const { submitCreateForm } = loadESMInContext("modules/studio/session-flow.js", { window: {}, document });
  const submit = () => submitCreateForm({
    $,
    state,
    paintTextLimit: inputLimit(document),
    projects: { available: () => [one, two] },
    topicMention: { resolve: () => ({ target: "seat-2" }) },
    setup: {
      canSubmit: () => true,
      validateContinuous: () => validContinuous,
      payload: (target) => {
        chiefTarget = target;
        return { projectId: payloadProject, members: [{ model: "test", effort: "auto" }], preset: "work", material_ids: ["material-1"],
          continuous:{goal:"same draft", max_rounds:6, summary_every:3, max_tokens_budget:12000} };
      },
      complete: () => { completions++; },
    },
    prepareRoom: async () => {},
    api: async (endpoint, payload) => {
      calls.push({ endpoint, payload });
      if (failNext) {
        failNext = false;
        throw Error("connection interrupted");
      }
      return { id: "created", board: { state: "empty", modules: [] } };
    },
    showError: (error) => errors.push(error.message),
    clearError() {},
    updateControls() {},
    syncUrl() {},
    updateSession() {},
    requestTitle() {},
    schedulePoll() {},
  });
  $("new-topic").value = "中😀".repeat(6001);
  await submit();
  assert.equal($("new-topic").reportedValidity, true);
  assert.equal(calls.length, 0);
  $("new-topic").value = "same draft";
  await submit();
  assert.equal(calls.length, 0);
  validContinuous = true;
  await submit();
  assert.equal(calls.length, 0);
  payloadProject = one.id;
  await submit();
  assert.equal(completions, 0);
  assert.equal($("new-topic").value, "same draft");
  assert.equal(state.writing, false);
  assert.deepEqual(errors, ["connection interrupted"]);
  await submit();
  assert.equal(completions, 1);
  assert.equal($("new-topic").value, "");
  assert.equal(focusedAfterCreation, "conversation");
  assert.deepEqual(errors, ["connection interrupted"]);
  assert.equal(calls.length, 2);
  assert.equal(chiefTarget, "seat-2");
  assert.deepEqual(plain(calls[0]), plain(calls[1]));
  assert.deepEqual(plain(calls[1]), {
    endpoint: "/sessions",
    payload: { topic: "same draft", conversation_mode: "roundtable", projectId: one.id, members: [{ model: "test", effort: "auto" }], preset: "work", material_ids: ["material-1"],
      continuous:{goal:"same draft", max_rounds:6, summary_every:3, max_tokens_budget:12000} },
  });
});

test("continuous settings persist in drafts and survive all four meeting mode changes", async () => {
  const { $, document } = fakeDOM();
  const draftStore = new Map();
  const { RoundtableSetup, mountContinuous } = loadStudioSetup(document);
  const setup = RoundtableSetup.mount({
    api: async () => ({ models: [{ id: "test", label: "Test", source: "sample", efforts: [] }], default_model: "test" }),
    assetFor: () => "",
    storageGet: key => draftStore.get(key),
    storageSet: (key, value) => draftStore.set(key, value),
  });
  setup.open(one, fixtureWorkspace);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal($("preset-options").children.length, 4);
  assert.equal($("create-continuous-enabled").checked, false);
  assert.equal($("create-continuous-max-rounds").value, "12");
  assert.equal($("create-continuous-summary-every").value, "4");
  $("new-topic").value = "Create topic";
  $("create-continuous-enabled").checked = true;
  $("create-continuous-enabled").listeners.change();
  const createBudget = $("create-continuous-max-tokens-budget");
  assert.equal(createBudget.value, "");
  assert.equal("max_tokens_budget" in setup.payload().continuous, false);
  for (const value of ["0", "-1", "1.5", "9007199254740992"]) {
    createBudget.value = value;
    createBudget.listeners.input();
    assert.equal(setup.validateContinuous(), false);
    assert.equal(createBudget.reportedValidity, true);
  }
  createBudget.value = "12000";
  createBudget.listeners.input();
  assert.equal(setup.validateContinuous(), true);
  $("create-continuous-criteria").value = "Complete the reproducible check";
  $("create-continuous-criteria").listeners.input();
  $("create-continuous-max-rounds").value = "6";
  $("create-continuous-max-rounds").listeners.input();
  $("create-continuous-summary-every").value = "3";
  $("create-continuous-summary-every").listeners.input();
  for (const card of $("preset-options").children) {
    const input = card.children[0];
    const mode = input.value;
    input.checked = true;
    input.listeners.change();
    assert.equal(setup.payload().preset, mode);
    assert.deepEqual(plain(setup.payload().continuous), {
      goal: "Create topic", criteria: "Complete the reproducible check", max_rounds: 6, summary_every: 3, max_tokens_budget: 12000,
    });
  }
  setup.suspend();
  setup.open(two, fixtureWorkspace);
  assert.equal($("create-continuous-enabled").checked, false);
  setup.suspend();
  setup.open(one, fixtureWorkspace);
  assert.equal($("create-continuous-enabled").checked, true);
  assert.equal($("create-continuous-max-rounds").value, "6");
  assert.equal(createBudget.value, "12000");

  const runContinuous = mountContinuous("run");
  runContinuous.update({
    id: "session", topic: "Meeting topic", status: "ready",
    continuous: {status:"paused", config:{goal:"", criteria:"Keep the boundary evidence", max_rounds:8, summary_every:4}},
  });
  assert.equal($("run-continuous-enabled").checked, true);
  $("run-continuous-max-rounds").value = "10";
  $("run-continuous-max-rounds").listeners.input();
  $("run-continuous-max-tokens-budget").value = "15000";
  $("run-continuous-max-tokens-budget").listeners.input();
  runContinuous.update({
    id: "session", topic: "Meeting topic", status: "ready",
    continuous: {status:"paused", config:{goal:"", criteria:"server refresh", max_rounds:2, summary_every:2}},
  });
  assert.equal($("run-continuous-max-rounds").value, "10", "polling must not replace edited values");
  assert.equal($("run-continuous-max-rounds").disabled, false, "ordinary pauses retain editable configuration");
  assert.deepEqual(plain(runContinuous.payload("Meeting topic")), {
    goal: "Meeting topic", criteria: "Keep the boundary evidence", max_rounds: 10, summary_every: 4, max_tokens_budget: 15000,
  });

  const choice = {preset:"work", phases:{review:"proposal",prioritize:"proposal",forum:"proposal"}};
  const { bindDiscussionPresetListeners } = loadESMInContext("modules/studio/rounds.js", { window: {}, document });
  bindDiscussionPresetListeners({ $, discussionChoice: () => choice, paintDiscussionControls() {} });
  for (const mode of ["work", "review", "prioritize", "forum"]) {
    $("run-preset").value = mode;
    $("run-preset").listeners.change();
    assert.equal(choice.preset, mode);
    assert.equal(runContinuous.payload("Meeting topic").max_rounds, 10);
  }

  const sent = [];
  let uploadsInProgress = true, attached = [{id:"material-1", name:"constraint.md"}];
  let rejected = 0, boardReady = false, revealedBoardDrafts = 0;
  const state = {catalogStatus:"ready", writing:false, selected:"session", session:{id:"session", topic:"Meeting topic", status:"ready", agenda_version:9, rounds:[]}, agendaNote:""};
  const { executeRoundRun } = loadESMInContext("modules/studio/session-flow.js", { window: {}, document });
  const runDeps = {
    $, state, continuousUI:runContinuous, sessionWorking:() => false,
    seatMention:{resolve:() => ({target:"member-2"}), clear:() => { $("run-note").value = ""; }, updateStatus() {}},
    runMaterials: {busy:() => uploadsInProgress, failed:() => false, ready:() => attached, reset:() => { attached = []; }},
    paintTextLimit:() => true, discussionChoice:() => choice, latestRound:() => null,
    board:{flush:async () => boardReady, revealDraft:() => { revealedBoardDrafts++; }},
    sessionPath: suffix => "/sessions/session" + suffix,
    api: async (path, payload) => {
      sent.push({path,payload});
      if (sent.length === 1) throw new Error("connection interrupted");
      return {...state.session, status:"running"};
    },
    stopPoll() {}, updateControls() {}, clearError() {}, updateSession() {}, requestTitle() {}, clearModeFollowup() {},
    schedulePoll() {}, handleSessionError:async () => { rejected++; },
  };
  $("run-note").value = "Continue with this constraint";
  await executeRoundRun(runDeps);
  assert.equal(sent.length, 0);
  uploadsInProgress = false;
  await executeRoundRun(runDeps);
  assert.equal(sent.length, 0);
  assert.equal(revealedBoardDrafts, 1);
  assert.equal($("run-note").value, "Continue with this constraint");
  assert.equal(attached.length, 1);
  boardReady = true;
  await executeRoundRun(runDeps);
  assert.equal(sent.length, 1);
  assert.equal(rejected, 1);
  assert.equal($("run-note").value, "Continue with this constraint");
  assert.equal(attached.length, 1);
  await executeRoundRun(runDeps);
  assert.equal(sent.length, 2);
  assert.deepEqual(plain(sent[0]), plain(sent[1]));
  assert.equal($("run-note").value, "");
  assert.equal(attached.length, 0);
  assert.equal(sent[0].path, "/sessions/session/run");
  assert.equal(sent[0].payload.preset, "forum");
  assert.equal("allow_edits" in sent[0].payload, false);
  assert.equal(sent[0].payload.target, "member-2");
  assert.deepEqual(plain(sent[0].payload.material_ids), ["material-1"]);
  assert.deepEqual(plain(sent[0].payload.continuous), {
    goal: "Meeting topic", criteria: "Keep the boundary evidence", max_rounds: 10, summary_every: 4, max_tokens_budget: 15000,
  });
  runContinuous.update(null);
  runContinuous.update({
    id: "session", topic: "Meeting topic", status: "ready",
    continuous: {manual:true,status:"completed",config:{max_rounds:8,summary_every:4}},
  });
  assert.equal($("run-continuous-enabled").checked, false);
  assert.match($("run-continuous-status").children[0].textContent, /上次持续推进/);
  runContinuous.update(null);
  runContinuous.update({
    id: "running", topic: "Meeting topic", status: "running",
    continuous: {manual:true,status:"paused",config:{max_rounds:8,summary_every:4}},
  });
  assert.equal($("run-continuous-enabled").disabled, true, "ordinary work in progress locks the configuration");
  runContinuous.update(null);
  runContinuous.update({
    id: "closed", topic: "Meeting topic", status: "closed",
    continuous: {manual:true,status:"completed",config:{max_rounds:8,summary_every:4}},
  });
  assert.equal($("run-continuous-enabled").disabled, true, "closed meetings cannot re-enable continuous mode");
});

test("a token-budget pause requires explicit continuation and leaves the composer draft intact", async () => {
  const { $, document } = fakeDOM();
  const { mountContinuous } = loadStudioSetup(document);
  const { executeRoundRun } = loadESMInContext("modules/studio/session-flow.js", { window: {}, document });
  const continuousUI = mountContinuous("run");
  const config = {goal:"Original goal", criteria:"Original criterion", max_rounds:8, summary_every:4, max_tokens_budget:16000};
  const paused = {status:"paused", reason:"token_budget_reached", start_round:1, config};
  const previous = {number:3, preset:"review", phase:"proposal"};
  const room = {id:"session", topic:"Topic", status:"ready", agenda_version:9, continuous:paused, rounds:[previous]};
  const state = {catalogStatus:"ready", selected:room.id, session:room, writing:false, agendaNote:"Draft agenda note"};
  const reason = $("run-continuous-budget-reason");
  const notice = $("run-continuous-budget-notice");
  const button = $("run-continuous-resume");
  const toggle = $("run-continuous-enabled");
  const budget = $("run-continuous-max-tokens-budget");
  const fields = ["goal", "criteria", "max-rounds", "summary-every"].map(name => $(`run-continuous-${name}`));
  continuousUI.update({...room, continuous:{status:"configured", config}});
  for (const input of fields) input.value = "Unapplied";
  budget.value = "1";
  const budgetOptions = $("run-continuous-options").querySelector("details");
  budgetOptions.open = true;
  continuousUI.update(room);
  assert.deepEqual(fields.map(input => input.value), ["Original goal", "Original criterion", "8", "4"]);
  assert.ok(fields.every(input => input.disabled));
  assert.equal(budget.value, "16000");
  assert.equal(budget.disabled, false);
  assert.equal(toggle.disabled, false);
  assert.equal(budgetOptions.open, true);
  assert.match(reason.textContent, /已达到 Token 预算/);
  assert.equal(notice.hidden, false);
  assert.equal(button.disabled, false);
  continuousUI.setBusy(true);
  assert.equal(button.disabled, true);
  assert.equal(toggle.disabled, true);
  assert.equal(budget.disabled, true);
  continuousUI.setBusy(false);
  budget.value = "17000";
  continuousUI.update({...room, continuous:{...paused, reason:"token_budget_unmeasurable"}});
  assert.match(reason.textContent, /Token 记录不完整/);
  assert.equal(notice.hidden, false);
  assert.equal(budget.value, "17000", "a fresh snapshot in the same window preserves the draft budget");
  toggle.checked = false;
  toggle.listeners.change();
  assert.equal(button.disabled, true);
  assert.equal(toggle.disabled, false);
  toggle.checked = true;
  toggle.listeners.change();
  assert.equal(budget.value, "17000");
  continuousUI.update({...room, continuous:{...paused, start_round:3, config:{...config, max_tokens_budget:18000}}});
  assert.equal(budget.value, "18000", "a different paused window loads its saved configuration");

  $("run-note").value = "Unsent host direction";
  let completeFlush;
  const writes = [];
  const mustPreserveDraft = () => assert.fail("Continuation must not consume the composer");
  const deps = {
    $, state, continuousUI,
    seatMention:{resolve:mustPreserveDraft, clear:mustPreserveDraft, updateStatus() {}},
    runMaterials:{reset:mustPreserveDraft},
    paintTextLimit:mustPreserveDraft, discussionChoice:mustPreserveDraft, latestRound:() => previous,
    board:{flush:() => new Promise(resolve => { completeFlush = resolve; }), revealDraft() {}},
    sessionPath:suffix => "/sessions/session" + suffix,
    api:async (path, payload) => {
      writes.push({path,payload});
      return {...room, status:"running", continuous:{...paused, status:"active", config:payload.continuous}};
    },
    stopPoll() {}, updateControls() { continuousUI.setBusy(state.writing); }, clearError() {}, clearModeFollowup:mustPreserveDraft,
    updateSession(next) { state.session = next; continuousUI.update(next); },
    handleSessionError(error) { throw error; }, schedulePoll() {},
  };
  await executeRoundRun(deps);
  assert.equal(writes.length, 0, "normal submit cannot acknowledge a budget pause");
  const resume = () => executeRoundRun(deps, { resumeBudget:true });
  budget.value = "9007199254740992";
  await resume();
  assert.equal(budget.focused, true);
  assert.equal(budget.reportedValidity, true);
  assert.equal(writes.length, 0);
  budget.value = "00020000";
  const blocked = resume();
  assert.equal(toggle.disabled, true);
  assert.equal(budget.disabled, true);
  completeFlush(false);
  await blocked;
  assert.equal(writes.length, 0);
  assert.equal(toggle.disabled, false);
  assert.equal(budget.disabled, false);
  assert.equal(budget.value, "00020000");
  const continuing = resume();
  await resume();
  completeFlush(true);
  await continuing;
  assert.deepEqual(plain(writes), [{
    path:"/sessions/session/run",
    payload:{agenda_version:9, expected_round:3, preset:"review", continuous:{...config, max_tokens_budget:20000}},
  }]);
  assert.equal($("run-note").value, "Unsent host direction");
  assert.equal(state.agendaNote, "Draft agenda note");
  assert.equal(budget.value, "20000", "the resumed window reflects the server's persisted budget");
  assert.equal(budget.disabled, true);
  assert.equal(toggle.disabled, true);
  assert.equal(notice.hidden, true);
  assert.equal($("run-continuous-window-active").hidden, false);
  await resume();
  assert.equal(writes.length, 1);
  continuousUI.update({...room, status:"closed"});
  assert.equal(notice.hidden, true);
  continuousUI.update(null);
  assert.equal(notice.hidden, true);
});

test("Roundtable locks preset and phase for budget continuation and restores the manual choice", () => {
  const { $, document } = fakeDOM();
  const { createRoundsController } = loadESMInContext("modules/studio/rounds.js", { window:{}, document });
  const config = {status:"paused", reason:"token_budget_reached"};
  const session = {status:"ready", continuous:config, rounds:[{number:1, preset:"review", phase:"proposal"}]};
  const state = { session, selected:"roundtable", discussionChoices:new Map([
    ["roundtable", {preset:"forum", phases:{forum:"synthesis"}}],
  ]) };
  const { paintDiscussionControls } = createRoundsController({ $, state, identity:{ sessionMembers:() => [] } });
  const preset = $("run-preset"), phase = $("run-phase"), toggle = $("run-continuous-enabled");
  toggle.checked = true;
  paintDiscussionControls();
  assert.equal(preset.disabled, true);
  assert.equal(preset.value, "review");
  assert.equal(phase.disabled, true);
  assert.match(phase.children[0].textContent, /由持续推进选择/);
  toggle.checked = false;
  paintDiscussionControls();
  assert.equal(preset.disabled, false);
  assert.equal(preset.value, "forum");
  assert.equal(phase.disabled, false);
  assert.equal(phase.value, "synthesis");
  toggle.checked = true;
  session.continuous = {status:"active"};
  session.rounds.push({number:2, preset:"review", phase:"challenge"});
  paintDiscussionControls();
  assert.equal(preset.value, "review");
  assert.equal(phase.value, "challenge");
  session.continuous = {status:"paused", reason:"other"};
  paintDiscussionControls();
  assert.equal(preset.disabled, false);
  assert.equal(preset.value, "forum");
  assert.equal(phase.value, "synthesis");
});

test("missing recalled rooms clear selection and transient reads keep retry and navigation usable", async () => {
  const { $, document } = fakeDOM();
  const noop = () => {};
  const location = new URL("http://localhost/studio?project=one");
  const window = {};
  const scope = {id:"one",name:"One"};
  const ctx = {window,document,location,URL,clearTimeout,Option:function(text,value){this.text=text;this.value=value;}};
  const {createSessionFlowController} = loadESMInContext("modules/studio/session-flow.js",ctx);
  const {createStudioState} = loadESMInContext("modules/studio/state.js",ctx);
  const state = createStudioState();
  state.workspace = "root";
  state.sessions = [{id:"lost",project_id:scope.id}];
  const errors=[], remembered=[];
  const empty={reset:noop,close:noop,clear:noop,setSession:noop,suspend:noop,update:noop,updateSession:noop,open:noop,showRulesFor:noop,available:() => [scope]};
  let responseCode=404;
  const flow = createSessionFlowController({
    $,state,api:async()=>{throw Object.assign(Error("Unreadable room"),{status:responseCode});},
    showError:(error,retry)=>errors.push({error,retry}), clearError:noop, paintTextLimit:noop,
    layout:{clearBoard:noop,resetRoomDisclosures:noop,switchView:noop,renderHeading:noop},
    files:{closeChanges:noop,resetFiles:noop}, rounds:{renderSeats:noop},history:{renderHistory:noop},
    recovery:{reveal:noop}, scienceMeeting:{update:noop},
    getSetup:()=>empty,getProjects:()=>empty,getPluginsUI:()=>empty,
    getRoom:()=>({board:empty,reportUI:empty,children:empty,agenda:empty,cliEdit:empty,readReview:empty}),
    getContinuousUI:()=>empty,getRunMaterials:()=>empty,getCreateCommands:()=>empty,
    rememberSelection:id=>remembered.push(id),
  });
  await flow.openSession("lost",{rememberedScope:scope.id});
  assert.equal(state.selected,null);
  assert.equal(state.draftOpen,true);
  assert.equal(state.activeProject,scope.id);
  assert.deepEqual(remembered,[""]);
  assert.equal($("new-topic").focused,undefined,"restoring the page leaves pane focus alone");
  responseCode=503;
  await flow.openSession("lost",{rememberedScope:scope.id});
  assert.equal(state.selected,"lost");
  assert.equal(state.loadingSession,false);
  assert.equal(typeof errors.at(-1).retry,"function");
  assert.deepEqual(remembered,[""],"a transient read cannot retire the remembered room");
});

test("empty model catalog gates adding a seat and starting even with a saved roster", async () => {
  const {$, document} = fakeDOM();
  const window = new EventTarget();
  const {RoundtableSetup} = loadStudioSetup(document, window);
  let models = [];
  const store = new Map([["studio.setup-drafts.v1", JSON.stringify({
    [one.id + "|" + fixtureWorkspace]: {members: [{model: "restored", effort: "auto"}]},
  })]]);
  const setup = RoundtableSetup.mount({
    api: async () => ({models}),
    assetFor: () => "", storageGet: key => store.get(key), storageSet: (key, value) => store.set(key, value),
  });
  setup.open(one, fixtureWorkspace);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal($("setup-empty-models").hidden, false);
  assert.equal($("member-picker").disabled, true);
  assert.equal($("create-submit").disabled, true);
  assert.equal(setup.canSubmit(), false);
  models = [{id: "restored", source: "group"}];
  window.dispatchEvent(new Event("roundtable:models-changed"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal($("setup-empty-models").hidden, true);
  assert.equal($("member-picker").disabled, false);
  assert.equal($("create-submit").disabled, false);
});
