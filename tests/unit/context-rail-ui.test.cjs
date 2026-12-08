"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");

const read = file => readFileSync(join(__dirname, "../../web/static", file), "utf8");
const shell = read("workspace-shell.html");
const railHTML = shell.slice(shell.indexOf('<section id="context-rail"'), shell.indexOf("</body>"));
const tick = () => new Promise(resolve => setImmediate(resolve));

class Element extends EventTarget {
  constructor(id) {
    super();
    Object.assign(this, {id, children: [], dataset: {}, value: "", style: {setProperty() {}},
      classList: {toggle() {}}, textContent: "", isConnected: true, attrs: new Map()});
  }
  setAttribute(key, value) { this.attrs.set(key, String(value)); }
  getAttribute(key) { return this.attrs.get(key); }
  replaceChildren(...children) { this.children = children; }
  append(...children) {
    for (const child of children) if (child instanceof Element) child.parent = this;
    this.children.push(...children);
  }
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
  querySelectorAll() { return this.children; }
  closest() { return null; }
  contains() { return false; }
  focus() {}
  click() { this.onclick?.(); this.dispatchEvent(new Event("click")); }
  showModal() { this.open = true; }
  close(value) { this.returnValue = value; this.open = false; this.dispatchEvent(new Event("close")); }
}

function mount({path = "/research", models = [{id: "external-magpie/example", label: "Example"}], room, request} = {}) {
  const nodes = new Map();
  for (const [,id] of (shell + read("prompts.html")).matchAll(/\bid="([^"]+)"/g)) nodes.set(id, new Element(id));
  const get = id => nodes.get(id);
  const toolbar = new Element();
  const triggers = [...railHTML.matchAll(/<button\b([^>]*aria-controls="(rail-[\w-]+-popover)"[^>]*)>/g)]
    .map(([,attrs, controls]) => {
      const element = get(attrs.match(/id="([^"]+)"/)?.[1]) || new Element();
      element.setAttribute("aria-controls", controls);
      element.parentElement = toolbar;
      get(controls).hidden = true;
      return element;
    });
  const surfaceTab = new Element("planner");
  surfaceTab.dataset.surface = "planner";
  get("prompt-surface-tabs").append(surfaceTab);
  const body = new Element();
  body.dataset.workspaceSurface = path.slice(1);
  const location = new URL(path, "http://localhost");
  location.assign = href => { location.href = href; };
  const calls = [];
  const layout = {
    state: {mode:"hidden", panelPinned:false, width:360},
    async request(url, method = "GET", payload) {
      calls.push({url, method, payload});
      if (url === "/api/studio/models") return {models};
      if (room && url.endsWith("/sessions/" + room.id)) return room;
      return request?.(url, method, payload);
    }
  };
  const memory = new Map();
  const env = {
    document: Object.assign(new EventTarget(), {
      body, title: "Fixture · Sci-Station", getElementById: get, createElement: tag => new Element(tag),
      querySelector: () => null, querySelectorAll: selector => selector.includes(".composer-toolbar") ? triggers : [],
    }),
    window: new EventTarget(), location, URL, URLSearchParams, AbortController,
    Option: class {constructor(text, value){Object.assign(this,{text,value});}},
    localStorage: {getItem: () => room?.id, setItem() {}},
    sessionStorage: {getItem:key => memory.get(key), setItem:(key,v) => memory.set(key,v), removeItem:key => memory.delete(key)},
    MutationObserver: class {observe() {}}, matchMedia: () => ({addEventListener() {}}), setTimeout, clearTimeout
  };
  const nav = {
    aiMode: url => ["/studio","/lab"].includes(url.pathname) ? "single" : "",
    aiAvailable: () => true, isSettings: url => ["/settings","/prompts"].includes(url.pathname),
    route: (path, params) => path + "?" + new URLSearchParams(params),
    modeURL: () => "/lab?scope=global"
  };
  const mocks = {
    "modules/shell/workspace-nav.js": {SciStationNav: nav},
    "modules/shell/shell-navigation.js": {SciShellLayout:layout},
    "modules/shared/research-modules.js": {SciStationModules: {load: async () => ({}), isEnabled: () => true}},
    "modules/shared/scientific-markdown.js": {loadMarkdown: async () => {}, SciMarkdown:{render(el,message){el.textContent = message;}}},
    "modules/shared/model-read-review.js": {SciStationReadReview:{update() {}}},
  };
  const rail = loadESMInContext("modules/shell/context-rail.js", env, {mocks}).initializeContextRail();
  return {rail, get, env, calls, triggers, layout};
}

test("Expand immediately hides Ask and resumes the same Chat with the revision-checked draft", async () => {
  let finish;
  const saved = new Promise(resolve => {finish = resolve;});
  const room = {id:"abc", seats:["seat"], topic:"Original question", rounds:[], status:"ready"};
  const {rail, get, env, calls} = mount({room, request: (_url, method) => method === "GET" ? saved : {}});
  rail.show("ai");
  await tick();
  assert.equal(get("rail-transcript").children[0].textContent, room.topic);
  get("rail-prompt").value = "Follow up";
  const pending = get("context-rail-expand").onclick();
  assert.equal(get("context-rail").hidden, true);
  finish({revision:7, text:"Existing draft"});
  await pending;
  assert.equal(env.location.pathname, "/lab");
  assert.equal(env.location.searchParams.get("run"), room.id);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), {
    url:"/api/research/lab/draft?scope=global&thread=abc", method:"PUT",
    payload:{revision:7, text:"Existing draft\n\nFollow up"}
  });
  rail.show("ai");
  assert.equal(get("context-rail").hidden,true);
});

test("a failed draft handoff keeps the question editable in Ask", async () => {
  const {rail, get, env} = mount({request: () => {throw Error("stale revision");}});
  rail.show("ai");
  await tick();
  get("rail-prompt").value = "Keep my draft";
  await get("context-rail-expand").onclick();
  assert.equal(get("context-rail").hidden, false);
  assert.equal(get("rail-prompt").value, "Keep my draft");
  assert.equal(get("rail-status").textContent, "stale revision");
  assert.equal(env.location.pathname, "/research");
});

test("long Chat transfers preserve both drafts until an edited preview is confirmed", async () => {
  const saved = "😀".repeat(2498);
  const {rail, get, env, calls} = mount({request: () => ({text:saved, revision:7})});
  rail.show("ai");
  await tick();
  const input = get("rail-prompt");
  input.value = "Ask draft";
  async function openPreview() {
    const pending = get("context-rail-expand").onclick();
    await tick();
    const dialog = env.document.body.children.at(-1);
    const [label, footer] = dialog.children;
    const [count, cancel, confirm] = footer.children;
    const editor = label.children[1];
    assert.equal(editor.value, saved + "\n\nAsk draft");
    assert.equal(count.textContent, "2509 / 2500 字符");
    assert.equal(confirm.disabled, true);
    return {pending, editor, cancel, confirm};
  }
  const first = await openPreview();
  first.cancel.click();
  await first.pending;
  assert.equal(input.value, "Ask draft");
  assert.equal(env.location.pathname, "/research");
  assert.ok(calls.every(call => call.method === "GET"));

  const {pending, editor, confirm} = await openPreview();
  editor.value = "😀".repeat(2500);
  editor.oninput();
  assert.equal(confirm.disabled, false);
  confirm.click();
  await pending;
  assert.equal(calls.at(-1).payload.text, editor.value);
  assert.equal(calls.at(-1).payload.revision, 7);
  assert.equal(env.location.pathname, "/lab");
});

test("cancelling an oversized interview transfer preserves the transcript and unsent prompt", async () => {
  const {rail, get, env, calls} = mount({path:"/prompts", request: () => ({text:"", revision:0})});
  const reply = "访".repeat(2500);
  rail.openPromptAuthor({trigger:get("btn-ai-assist-prompts"), initialPrompt:"Question", send:async () => reply, onClose() {}});
  await tick();
  await get("rail-send").onclick();
  get("rail-prompt").value = "Follow-up";
  const expanding = get("context-rail-expand").onclick();
  await tick();
  const dialog = env.document.body.children.at(-1);
  assert.equal(dialog.children[0].children[1].value, `用户 · Question\n\nAI · ${reply}\n\nFollow-up`);
  dialog.close();
  await expanding;
  assert.equal(get("rail-transcript").children[1].textContent, reply);
  assert.equal(get("rail-prompt").value, "Follow-up");
  assert.ok(calls.every(call => call.method === "GET"));
});

test("empty catalog disables Send and exposes model settings from the toolbar", async () => {
  const {rail, get, calls, triggers} = mount({models:[]});
  rail.show("ai");
  await tick();
  assert.equal(get("rail-send").disabled,true);
  assert.equal(get("rail-model-cue").hidden,false);
  assert.equal(triggers[0].textContent,"未配置模型");
  triggers[0].click();
  assert.equal(get("rail-model-popover").hidden,false);
  assert.equal(get("rail-model-empty").hidden,false);
  assert.match(railHTML, /id="rail-model-empty"[^]*?当前未配置可用模型，暂时无法发送消息[^]*?href="\/settings\?section=models"[^>]*>前往添加模型/);
  get("rail-prompt").value = "Unsendable";
  await get("rail-send").onclick();
  assert.deepEqual(calls.map(call => call.method), ["GET"]);
});

test("model and SVG tools share one non-wrapping row and open one panel at a time", async () => {
  const {rail, get, triggers} = mount();
  rail.show("ai");
  await tick();
  assert.equal(triggers.length, 4);
  assert.match(get("rail-model").children[0].label, /Magpie 提供/);
  assert.equal(triggers[0].textContent, "Example · auto");
  for (const trigger of triggers) {
    trigger.click();
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.equal(triggers.filter(t => !get(t.getAttribute("aria-controls")).hidden).length, 1);
  }
  rail.close();
  assert.equal(triggers.every(t => get(t.getAttribute("aria-controls")).hidden),true);
  const toolbar = railHTML.split('<div class="composer-toolbar">')[1].split('<div id="rail-model-popover"')[0];
  assert.match(toolbar, /model-picker-trigger[^]*?data-ui-icon="paperclip"[^]*?data-ui-icon="pluginsGrid"[^]*?data-ui-icon="more"[^]*?id="rail-send"/);
  assert.match(read("components.css"), /\.composer-toolbar\s*\{[^}]*display: flex;[^}]*flex-wrap: nowrap;[^}]*align-items: center;/);
});

test("Prompt management interviews in the rail, then previews and applies only the reviewed draft", async () => {
  const {rail, get, env} = mount({path:"/prompts"});
  const requests = [];
  const draft = {title:"Research brief", body:"Cite the evidence."};
  const template = {...draft, id:"new", surface:"planner", enabled:true, active:true, version:1};
  async function promptRequest(suffix = "", body) {
    requests.push({suffix, body});
    if (!suffix) return {revision:3,templates:[]};
    if (suffix === "/author") return body.turns.length === 1 ? {message:"Which audience?"} : {message:"Review this.", draft};
    if (suffix === "/preview") return {id:"review-id",surface:"planner",changes:[{after:template}]};
    if (suffix === "/decision") return {revision:4,templates:[template]};
    assert.fail(suffix);
  }
  loadESMInContext("modules/prompts/entry.js", env, {mocks:{
    "modules/settings/prompt-settings.js": {promptRequest, promptSurfaceLabel: () => "议程规划"},
  }});
  await tick();
  rail.show("ai");
  assert.equal(get("context-rail").hidden,true);
  get("btn-ai-assist-prompts").click();
  await tick();
  assert.equal(get("context-rail").hidden,false);
  assert.equal(get("rail-context").textContent,"提示词管理");
  assert.match(get("rail-prompt").value,/角色约束、输出结构与边界/);
  await get("rail-send").onclick();
  assert.equal(get("rail-transcript").children[1].textContent,"Which audience?");
  get("rail-prompt").value = "For the lab. Please draft it.";
  await get("rail-send").onclick();
  assert.equal(requests.at(-1).body.turns.length,3);
  assert.equal(get("rail-author-review").hidden,false);
  get("prompt-body").value = "Manual edit during the interview";
  get("rail-author-review").click();
  await tick();
  assert.equal(requests.at(-1).suffix, "/author");
  assert.match(get("prompt-status").textContent, /请先保存手动修改/);
  assert.equal(get("prompt-body").value, "Manual edit during the interview");
  get("prompt-body").value = "";
  get("rail-author-review").click();
  await tick();
  assert.deepEqual(requests.map(r => r.suffix), ["","/author","/author","/preview"]);
  assert.equal(requests.at(-1).body.revision,3);
  assert.equal(requests.at(-1).body.template.body,draft.body);
  assert.equal(get("prompt-patch-review").open,true);
  get("prompt-body").value = "Manual edit while reviewing";
  get("prompt-patch-apply").click();
  await tick();
  assert.equal(requests.at(-1).suffix, "/preview");
  assert.match(get("prompt-patch-status").textContent, /请先保存手动修改/);
  assert.equal(get("prompt-body").value, "Manual edit while reviewing");
  get("prompt-body").value = "";
  get("prompt-patch-apply").click();
  await tick();
  assert.equal(requests.at(-1).suffix,"/decision");
  assert.equal(requests.at(-1).body.id,"review-id");
  assert.equal(requests.at(-1).body.action,"apply");
  assert.equal(get("prompt-title").value, draft.title);
  assert.equal(get("context-rail").hidden,true);
});
