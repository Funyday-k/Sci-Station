"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadESMInContext } = require("../lib/esm-vm-loader.cjs");
const { createTestDocument } = require("../lib/research-dom-fixture.cjs");

const root = path.join(__dirname, "../..");

test("Studio polling preserves the conditional request and unreadable-session error details", async () => {
  const {createStudioApi} = loadESMInContext("modules/studio/state.js", {});
  const requests = [];
  const unreadable = {id: "m", issue: "damaged archive"};
  const responses = [
    Response.json({id: "m"}, {headers: {ETag: 'W/"new"'}}),
    new Response(null, {status: 304}),
    Response.json({error: "Cannot read archive", unreadable_session: unreadable}, {status: 422}),
  ];
  const api = createStudioApi(async (url, options) => {
    requests.push({url, headers: options.headers});
    return responses.shift();
  });
  const poll = {etag: 'W/"old"'};

  assert.equal((await api("/sessions/m", undefined, poll)).id, "m");
  assert.equal(poll.etag, 'W/"new"');
  assert.equal(await api("/sessions/m", undefined, poll), null);
  assert.equal(poll.etag, 'W/"new"');
  assert.deepEqual(requests.map(({url, headers}) => [url, headers.get("If-None-Match")]), [
    ["/api/studio/sessions/m", 'W/"old"'],
    ["/api/studio/sessions/m", 'W/"new"'],
  ]);
  await assert.rejects(api("/sessions/m"), error => {
    assert.equal(error.status, 422);
    assert.equal(error.message, "Cannot read archive");
    assert.deepEqual(structuredClone(error.payload.unreadable_session), unreadable);
    return true;
  });
});

test("Roundtable markup uses one page bar, removes separate opinions toggle, and tabs conversation with viewpoints", () => {
  const html =
    fs.readFileSync(path.join(root, "web/static/studio.html"), "utf8") +
    "\n" +
    fs.readFileSync(path.join(root, "web/static/partials/studio-room.html"), "utf8");
  const toolsBlock = html.slice(html.indexOf('{{define "tools"}}'), html.indexOf('{{define "content"}}'));
  assert.match(toolsBlock, /id="room-chat-toggle"/);
  assert.match(toolsBlock, /id="meeting-actions-toggle"/);
  assert.match(toolsBlock, /id="meeting-menu-commands"/);
  assert.doesNotMatch(toolsBlock, /id="cli-edit-open"/, "CLI edit button belongs in the single page bar");
  assert.doesNotMatch(toolsBlock, /id="session-status"/, "session status belongs in the single page bar");

  const contextBarStart = html.indexOf('<div class="room-context-bar">');
  const contextBarEnd = html.indexOf("</div>", html.indexOf('id="cli-edit-open"', contextBarStart));
  const contextBar = html.slice(contextBarStart, contextBarEnd);
  assert.match(html, /{{template "aiConversationHeading" \.}}/);
  assert.match(html, /<details id="studio-room-controls"/);
  assert.ok(html.indexOf('id="room-usage"') < html.indexOf('id="studio-room-controls"'));
  assert.ok(html.indexOf('id="run-continuous-budget-notice"') < html.indexOf('id="studio-room-controls"'));
  assert.match(contextBar, /id="participants-toggle"/);
  assert.match(contextBar, /id="agenda-toggle"/);
  assert.match(contextBar, /id="table-center-state"/);
  assert.match(contextBar, /id="cli-edit-open"/);
  assert.doesNotMatch(contextBar, /id="opinions-toggle"/, "separate opinions toggle must be removed");

  assert.doesNotMatch(html, /id="opinions-scrim"/, "standalone opinions scrim must be removed");
  assert.doesNotMatch(html, /id="opinions-close"/, "standalone opinions close button must be removed");

  const panelStart = html.indexOf('<section id="room-chat"');
  const panelEnd = html.indexOf("</section>", html.indexOf('id="meeting-opinions"', panelStart));
  const panel = html.slice(panelStart, panelEnd);
  assert.match(html, /role="tablist"/);
  assert.match(html, /id="room-tab-chat"[^>]*role="tab"[^>]*aria-controls="room-panel-chat"/);
  assert.match(html, /id="room-tab-opinions"[^>]*role="tab"[^>]*aria-controls="meeting-opinions"/);
  assert.match(panel, /id="room-panel-chat"[^>]*role="tabpanel"/);
  assert.match(panel, /id="meeting-opinions"[^>]*role="tabpanel"/);
  assert.match(html, /id="opinions-toggle-count"/);
});

test("Roundtable usage opens seat rollups in session order and preserves missing history", () => {
  const document = createTestDocument();
  const elements = new Map([
    ["room-usage", document.createElement("details")],
    ["room-usage-summary", document.createElement("summary")],
    ["room-usage-detail", document.createElement("div")],
    ["room-seat-usage", document.createElement("ul")],
  ]);
  const $ = id => elements.get(id);
  const { renderRoomUsage } = loadESMInContext("modules/studio/room.js", { document });
  const outline = $("room-usage-summary"), detail = $("room-usage-detail"), seats = $("room-seat-usage");
  const disclosure = $("room-usage");
  const seatName = name => `<${name}>`;
  function open() {
    disclosure.open = true;
    disclosure.dispatchEvent(new Event("toggle"));
  }
  const session = {id:"recorded", seats:["reviewer", "chair", "unused"], usage:{schema_version:1}};
  const cost = {currency:"USD", estimated_attempts:1, estimated_amount:0.012, estimated_rate_revisions:["sample-2026"]};
  session.usage.summary = {attempt_count:2, token_covered_attempts:2, token_coverage_gaps:1, total_tokens:2500, costs:[cost]};
  session.usage.by_seat = {
    chair:{attempt_count:1, token_covered_attempts:1, total_tokens:1500, costs:[cost]},
    reviewer:{attempt_count:1, token_covered_attempts:1, total_tokens:1000},
  };
  renderRoomUsage($, session, seatName);
  assert.equal(disclosure.hidden, false);
  assert.equal(disclosure.open, false);
  assert.match(outline.textContent, /2,500 Token/);
  assert.match(outline.textContent, /Token 记录不完整/);
  assert.equal(seats.children.length, 0);
  open();
  assert.deepEqual(seats.children.map(row => row.firstElementChild.textContent), ["<reviewer>", "<chair>"]);
  assert.match(seats.innerHTML, /&lt;reviewer&gt;/);
  assert.match(detail.innerHTML, /sample-2026/);
  assert.match(seats.children[1].innerHTML, /1,500/);
  assert.match(seats.children[1].innerHTML, /sample-2026/);
  renderRoomUsage($, {id:"partial", seats:["chair"], usage:{schema_version:1, summary:{
    attempt_count:1, token_covered_attempts:0, token_coverage_gaps:1, total_tokens:0,
    prompt_tokens:{covered_attempts:1, tokens:450},
  }}}, seatName);
  assert.match(outline.textContent, /Token 总量未知.*Token 记录不完整/);
  open();
  assert.match(detail.textContent, /输入 450/);
  renderRoomUsage($, {id:"legacy", seats:["chair"]}, seatName);
  assert.equal(disclosure.open, false);
  assert.match(outline.textContent, /无用量记录/);
  open();
  assert.equal(seats.hidden, true);
  assert.match(detail.textContent, /无用量记录/);
  assert.doesNotMatch(detail.textContent, /0/);
});

test("the meeting report footer uses one primary action for finishing and retrying", async () => {
  class Element {
    dataset = {};
    hidden = false;
    listeners = {};
    classList = { toggle() {} };
    append() {}
    after() {}
    contains() { return false; }
    replaceChildren() {}
    focus() {}
    showModal() { this.open = true; }
    addEventListener(type, listener) { this.listeners[type] = listener; }
  }
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const { RoundtableReport } = loadESMInContext("modules/studio/report-ui.js", {
    document: { getElementById: get, createElement: () => new Element(), body: new Element() },
    window: { addEventListener() {} },
  });
  const commands = [];
  const report = RoundtableReport.mount({
    hasUnsentNote: () => false,
    write: (id, command) => { commands.push({ id, ...command }); },
  });
  const session = { id: "meeting", status: "ready", rounds: [{ number: 1, turns: [{ status: "done", text: "Public statement" }] }] };
  const finish = get("meeting-report-confirm");
  const retry = get("meeting-report-retry");
  report.update(session);
  get("meeting-report").listeners.click();
  assert.equal(finish.hidden, false);
  assert.equal(finish.className, "button primary");
  assert.equal(retry.hidden, true);
  assert.equal(retry.className, "button secondary");
  await finish.listeners.click();
  assert.equal(commands[0].action, "finish");
  report.update({ ...session, status: "closed", report: { status: "drafting" } });
  assert.equal(finish.hidden, true);
  assert.equal(retry.hidden, true);
  report.update({ ...session, status: "closed", report: { status: "failed", attempt: 2 } });
  assert.equal(finish.className, "button secondary");
  assert.equal(retry.hidden, false);
  assert.equal(retry.className, "button primary");
  await retry.listeners.click();
  assert.equal(commands[1].action, "retry");
  assert.equal(commands[1].attempt, 2);
});

test("science-meeting places Research Records inside #meeting-menu-commands when present", async () => {
  class Node {
    constructor(tag) {
      this.tagName = tag;
      this.children = [];
      this.dataset = {};
      this.listeners = new Map();
      this.hidden = false;
      this.textContent = "";
    }
    get firstChild() { return this.children[0] || null; }
    insertBefore(node, before) {
      const idx = before ? this.children.indexOf(before) : -1;
      if (idx >= 0) this.children.splice(idx, 0, node);
      else this.children.push(node);
      return node;
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
  }
  const menuCommands = new Node("div");
  const toolbar = new Node("div");
  const project = { id: "p1", name: "Study", revision: 1 };
  const fetch = async (url) => {
    if (url === "/api/research/projects") return { ok: true, json: async () => [project] };
    throw new Error("unexpected fetch " + url);
  };
  const ctx = vm.createContext({
    window: {},
    URL,
    URLSearchParams,
    FormData,
    fetch,
    location: new URL("http://localhost/studio?project=p1"),
    history: { replaceState() {} },
    document: {
      body: new Node("body"),
      createElement: (tag) => new Node(tag),
      getElementById: (id) => (id === "meeting-menu-commands" ? menuCommands : id === "chat-toolbar" ? toolbar : null),
    },
  });
  const { createScienceMeeting } = loadESMInContext("modules/studio/science-meeting.js", ctx);
  const bridge = createScienceMeeting();
  await bridge.loadProjects();
  bridge.update({ id: "s1", project_id: "p1", topic: "Test", rounds: [] });
  assert.equal(menuCommands.children.length, 1);
  assert.equal(toolbar.children.length, 0);
  assert.equal(menuCommands.children[0].textContent, "科研记录");
  assert.equal(menuCommands.children[0].dataset.meetingCommand, "");
  assert.equal(menuCommands.children[0].hidden, false);
});

test("global Ask AI context rail scopes to the active Roundtable meeting", () => {
  const nodes = new Map();
  class Element {
    constructor(id) {
      this.id = id;
      this.dataset = {};
      this.style = { setProperty() {} };
      this.attributes = new Map();
      this.hidden = false;
      this.disabled = false;
      this.textContent = "";
      this.value = "";
      this.children = [];
    }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name); }
    replaceChildren(...items) { this.children = items; }
    append(...items) { this.children.push(...items); }
    focus() {}
    closest() { return null; }
  }
  for (const id of [
    "context-rail", "shell-divider", "shell-assist", "context-rail-expand",
    "context-rail-model-trigger", "rail-close", "rail-title", "rail-context",
    "rail-inspect", "rail-ai", "rail-prompt", "rail-status", "rail-retry",
    "rail-excerpt", "rail-actions", "rail-send", "rail-new", "rail-stop",
    "rail-model", "rail-effort", "rail-read-review", "rail-transcript",
    "rail-options", "rail-attach", "rail-model-cue", "rail-model-empty",
    "rail-context-info", "rail-file-context", "rail-plugins-link",
    "rail-author-review", "rail-model-popover", "rail-files-popover",
    "rail-plugins-popover", "rail-more-popover",
  ]) {
    nodes.set(id, new Element(id));
  }
  const body = new Element("body");
  body.dataset.workspaceSurface = "studio";
  const storage = new Map();
  const meeting = {
    id: "sess42",
    project: "proj1",
    title: "QEC Decoder Review",
    topic: "Compare surface-code decoders on bias noise.",
    mode: "方案评审",
    access: "只读",
    status: "就绪",
    seats: ["席位 1", "席位 2"],
  };
  const layout = {
    state: { mode: "hidden", panelPinned: false, width: 360 },
    request: async (url) => {
      if (url === "/api/research/projects/proj1") return { id: "proj1", name: "Quantum Study", conversationGeneration: 2 };
      if (url === "/api/studio/models") return { models: [], default_model: "" };
      return {};
    },
    save: async () => {},
  };
  const { initializeContextRail, registerMeetingContext } = loadESMInContext("modules/shell/context-rail.js", {
    window: {addEventListener() {}},
    document: {
      body,
      title: "QEC Decoder Review · 工作圆桌",
      activeElement: null,
      getElementById: (id) => nodes.get(id) || null,
      querySelector: () => ({}),
      querySelectorAll: () => [],
      createElement: (tag) => new Element(tag),
      addEventListener() {},
    },
    location: new URL("http://localhost/studio?session=sess42"),
    URL,
    URLSearchParams,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    sessionStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    MutationObserver: class { observe() {} },
    setTimeout,
    clearTimeout,
    innerWidth: 1400,
  }, {mocks: {
    "modules/shell/shell-navigation.js": {SciShellLayout: layout},
    "modules/shell/workspace-nav.js": {SciStationNav: {
      aiAvailable: () => true,
      isSettings: () => false,
      route: (p, q) => p + "?" + new URLSearchParams(q || {}),
    }},
    "modules/shared/research-modules.js": {SciStationModules: {
      load: async () => ({}),
      isEnabled: () => true,
    }},
  }});
  registerMeetingContext(() => meeting);
  initializeContextRail().toggle("ai", nodes.get("shell-assist"));
  assert.equal(nodes.get("context-rail").hidden, false);
  assert.equal(nodes.get("rail-ai").hidden, false);
  assert.match(nodes.get("rail-context").textContent, /QEC Decoder Review/);
  assert.match(nodes.get("rail-excerpt").textContent, /Compare surface-code decoders/);
});

test("Roundtable history selects Roundtable sessions only within the active project or global scope", () => {
  const {scopedRoundtables} = loadESMInContext("modules/studio/history.js", {});
  const rows = [
    {id:"global", conversation_mode:"roundtable"},
    {id:"chat", conversation_mode:"single"},
    {id:"here", conversation_mode:"roundtable", project_id:"A", project:"/project"},
    {id:"other", conversation_mode:"roundtable", project_id:"B"},
    {id:"unscoped", conversation_mode:"roundtable", project:"/former-folder"},
  ];
  assert.deepEqual(Array.from(scopedRoundtables(rows, "@global"), item => item.id), ["global"]);
  assert.deepEqual(Array.from(scopedRoundtables(rows, "A"), item => item.id), ["here"]);
  assert.deepEqual(Array.from(scopedRoundtables(rows, "B"), item => item.id), ["other"]);
  assert.deepEqual(Array.from(scopedRoundtables(rows, "/project")), []);
  assert.deepEqual(Array.from(scopedRoundtables(rows, null)), []);
});

test("ordinary mode navigation keeps drafts in their room and guards uploads without sending a transfer", () => {
  const values = new Map(), listeners = new Map();
  const state = {workspace:"root", selected:"first", session:{id:"first",project_id:"A"}};
  let pending = false, attachments = [{id:"draft-file",name:"Draft"}];
  const input = {value:"First draft", dispatchEvent(){}};
  const errors = [];
  const {createModeTransferController} = loadESMInContext("modules/studio/mode-transfer.js", {
    window:{addEventListener:(name, listener) => listeners.set(name,listener)},
    document:{querySelectorAll:() => []}, Event,
    sessionStorage:{setItem:(key,value) => values.set(key,value), getItem:key => values.get(key), removeItem:key => values.delete(key)},
  });
  const materials = {ready:() => attachments, set:items => {attachments=items;}, busy:() => pending, failed:() => false};
  const controller = createModeTransferController({
    $:() => input, state, api:() => {throw Error("Navigation must make no writes");}, showError:error => errors.push(error.message),
    getSetup:() => null, getRunMaterials:() => materials, getCreateMaterials:() => materials,
    getProjects:() => ({available:() => [{id:"A",conversationGeneration:1}]}),
  });
  controller.bindModeTransferListeners();
  const leave = () => {
    const e = {detail:{mode:"single"},cancelled:false,preventDefault(){this.cancelled=true;}};
    listeners.get("sci:change-ai-mode")(e);
    return !e.cancelled;
  };
  assert.equal(leave(), true);
  assert.equal(values.size, 1);
  state.session = {id:"second",project_id:"A"};
  input.value = "Second draft";
  pending = true;
  assert.equal(leave(), false);
  assert.equal(errors.length,1);
  pending = false;
  assert.equal(leave(), true);
  attachments = [];
  controller.restoreModeFollowup({id:"first",project_id:"A"});
  assert.equal(input.value,"First draft");
  assert.equal(attachments[0].id,"draft-file");
  state.workspace = "other-root";
  input.value = "";
  controller.restoreModeFollowup({id:"first",project_id:"A"});
  assert.equal(input.value,"");
  state.session={id:"first",project_id:"A"};
  input.value="Cloned room draft";
  assert.equal(leave(),true);
  state.workspace="root";
  controller.restoreModeFollowup(state.session);
  assert.equal(input.value,"First draft","a clone with the same persisted session ID cannot replace the original draft");
  state.session=null;
  state.loadingSession=true;
  assert.equal(leave(),false);
  state.loadingSession=false;
  assert.equal(leave(),true,"a failed deep link must allow switching mode");
});


test("child agent summaries localize state without changing its precedence", () => {
  let english = true;
  const children = [
    {status: "running"}, {status: "done"}, {status: "error", error: "context canceled"}
  ];
  const {mountChildrenPanel} = loadESMInContext("modules/studio/children-panel.js", {
    document: {addEventListener() {}}, window: {addEventListener() {}}
  }, {mocks: {
    "modules/shared/interface-language.js": {SciStationI18n: {text: (zh, en) => english ? en : zh}}
  }});
  const panel = mountChildrenPanel({});
  assert.deepEqual({...panel.summary(children)}, {label: "1 running · 1 completed · 1 interrupted", state: "active"});
  english = false;
  assert.deepEqual({...panel.summary(children)}, {label: "1 个正在执行 · 1 个已完成 · 1 个已中断", state: "active"});
});
