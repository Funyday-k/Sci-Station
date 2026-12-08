"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");
const {createTestDocument} = require("../lib/research-dom-fixture.cjs");

const read = name => readFileSync(path.join(__dirname, "../../web/static", name), "utf8");
const html = read("lab.html");
const css = read("lab.css");

test("the composer keeps its model, tool and send controls in one non-wrapping row", () => {
  const toolbar = html.slice(html.indexOf('class="lab-composer-tools '), html.indexOf('id="lab-empty-model-notice"'));
  for (const id of ["lab-model-trigger", "lab-attach", "lab-tools", "lab-draft-trigger", "lab-start", "lab-resume", "lab-stop"]) {
    assert.ok(toolbar.includes(`id="${id}"`), id);
  }
  assert.match(css, /\.lab-composer-tools, [^{]+\{\s*display:flex;\s*flex-wrap:nowrap;\s*align-items:center;/);
  assert.match(css, /\.lab-model-pill\s*\{[^}]*max-width:/);
  assert.match(css, /#lab-model-trigger-text\s*\{[^}]*text-overflow:ellipsis;[^}]*white-space:nowrap;/);
});

test("the empty catalog locks sending and offers a model settings link", () => {
  const {modelSendState} = loadESMInContext("modules/lab/composer-ui.js", {});
  const state = {catalogState:"ready", ready:true, busy:false, model:"fixture/model"};
  const models = [{id:"fixture/model"}];
  assert.deepEqual({...modelSendState({...state, models:[]})}, {empty:true, disabled:true});
  assert.deepEqual({...modelSendState({...state, models:[], catalogState:"error"})}, {empty:false, disabled:true});
  assert.equal(modelSendState({...state, models, model:"removed/model"}).disabled, true);
  assert.equal(modelSendState({...state, models, busy:true}).disabled, true);
  assert.equal(modelSendState({...state, models}).disabled, false);
  assert.match(html, /id="lab-empty-model-notice"[^>]*hidden[\s\S]*?href="\/settings\?section=models"[^>]*>前往添加模型</);
});

test("restoring Chat from the back-forward cache refreshes an empty model catalog", async () => {
  const document = createTestDocument();
  const window = new EventTarget();
  const nodes = new Map([...`${html}${read("workspace-shell.html")}`.matchAll(/<(\w+)[^>]*?\sid="([^"]+)"/g)]
    .map(([, tag, id]) => [id, Object.assign(document.createElement(tag), {id, value: ""})]));
  nodes.set("lab-new-thread", document.createElement("button"));
  document.getElementById = id => nodes.get(id);
  document.documentElement = {lang: "en"};
  nodes.get("lab-model-dialog").hidePopover = () => {};
  Object.defineProperty(nodes.get("lab-audit-round"), "options", {get() { return this.children; }});
  function Option(label, value) {
    return Object.assign(document.createElement("option"), {textContent: label, value});
  }
  const {mountRunController} = loadESMInContext("modules/lab/run-controller.js", {
    document, window, Option, URL, URLSearchParams, AbortController, clearTimeout,
    location: {href: "http://localhost/lab"},
  }, {mocks: {
    "modules/shell/shell-navigation.js": {SciShellLayout: {}},
    "modules/shell/workspace-nav.js": {SciStationNav: {}},
    "modules/shared/research-modules.js": {SciStationModules: {load: async () => true, isEnabled: config => config}},
  }});
  let catalog = {models: []}, catalogReads = 0;
  const controller = mountRunController({
    req: async url => {
      if (url === "/api/studio/models") {
        catalogReads++;
        return catalog;
      }
      assert.match(url, /^\/api\/research\/lab\/draft\?/);
      return {text: "", revision: "fixture"};
    },
    scopeAvailable: () => true, scopeLabel: () => "Global", workspace: () => "",
    setResource() {}, resetTemplate() {}, currentResource() {}, restoreModeDraft() {},
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await controller.selectProject({id: "", global: true}, [], {restoreRemembered: true});
  await settle();
  assert.equal(nodes.get("lab-empty-model-notice").hidden, false);
  assert.equal(nodes.get("lab-start").disabled, true);

  catalog = {models: [{id: "fixture/model"}]};
  const pageshow = persisted => window.dispatchEvent(Object.assign(new Event("pageshow"), {persisted}));
  pageshow(false);
  assert.equal(catalogReads, 1);
  pageshow(true);
  await settle();
  assert.equal(catalogReads, 2);
  assert.equal(nodes.get("lab-model").value, "fixture/model");
  assert.equal(nodes.get("lab-empty-model-notice").hidden, true);
  assert.equal(nodes.get("lab-start").disabled, false);
});

test("each toolbar action targets an anchored popover and uses a localized SVG control", () => {
  for (const [id, target, icon] of [
    ["lab-model-trigger", "lab-model-dialog", "chevronDown"],
    ["lab-attach", "lab-attach-menu", "paperclip"],
    ["lab-tools", "lab-tools-menu", "pluginsGrid"],
    ["lab-draft-trigger", "lab-assistant-settings", "more"],
  ]) {
    const button = html.match(new RegExp(`<button[^>]+id="${id}"[^>]*>[\\s\\S]*?</button>`))[0];
    assert.ok(button.includes(`aria-controls="${target}"`));
    assert.ok(button.includes(`popovertarget="${target}"`));
    assert.ok(button.includes(`data-ui-icon="${icon}"`));
    if (id !== "lab-model-trigger") assert.match(button, / aria-label="[^"]+" data-en-aria-label="[^"]+"/);
    const panel = html.match(new RegExp(`<div[^>]+id="${target}"[^>]*>`))[0];
    assert.match(panel, /class="menu lab-popover"[^>]+popover="auto"/);
  }
  assert.match(css, /\.lab-popover\s*\{[^}]*position:fixed;[^}]*var\(--lab-anchor-top\)[^}]*var\(--lab-anchor-left\)/);
  assert.match(html, /id="lab-auto-retrieval" type="checkbox" role="switch"/);
});

test("opening a popover takes its position from the control and resize updates the anchor", () => {
  const document = createTestDocument();
  const trigger = document.createElement("button"), panel = document.createElement("div");
  const window = new EventTarget();
  let open = false, top = 530, focused = false;
  trigger.setAttribute("popovertarget", "panel");
  trigger.getBoundingClientRect = () => ({left:125, top});
  trigger.focus = () => { focused = true; };
  panel.id = "panel";
  panel.matches = () => open;
  panel.hidePopover = () => { open = false; panel.dispatchEvent(new Event("toggle")); };
  const dock = document.createElement("section"), workspace = document.createElement("main");
  document.getElementById = id => id === "panel" ? panel : workspace;
  const composer = {querySelectorAll: () => [trigger], closest: () => dock};
  const observed = [];
  class ResizeObserver {
    observe(node) { observed.push(node); }
  }
  const {mountComposerPopovers} = loadESMInContext("modules/lab/composer-ui.js", {document, window, ResizeObserver});
  const popovers = mountComposerPopovers(composer);
  panel.dispatchEvent(Object.assign(new Event("beforetoggle"), {newState:"open"}));
  assert.equal(panel.style.getPropertyValue("--lab-anchor-top"), "530px");
  assert.equal(panel.style.getPropertyValue("--lab-anchor-left"), "125px");
  open = true;
  panel.dispatchEvent(new Event("toggle"));
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  top = 483;
  window.dispatchEvent(new Event("resize"));
  assert.equal(panel.style.getPropertyValue("--lab-anchor-top"), "483px");
  assert.deepEqual(observed, [workspace, dock]);
  popovers.close(panel);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(focused, true);
});

test("manual citations still prepare attachments and skip automatic source suggestions", async () => {
  const {prepareQuestionSources} = loadESMInContext("modules/lab/lab-run.js", {});
  const requests = [];
  const req = async (url, method, body) => {
    requests.push({url, method, body});
    return [];
  };
  const citation = {kind:"note", id:"fixture", offset:0, hash:"test", quote:"Selected excerpt"};
  await prepareQuestionSources(req, {id:"project"}, "workflow", "Explain the result", [citation], {autoRetrieve:false});
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/research/lab/sources/prepare");
  assert.deepEqual(requests[0].body.citations, [citation]);
});

test("history cards render literal titles, project tint and contained kind badges", () => {
  const document = createTestDocument();
  const {createThreadCard} = loadESMInContext("modules/lab/history.js", {document}, {
    mocks:{"modules/shared/interface-language.js":{SciStationI18n:{text: zh => zh}}},
  });
  let opened = false;
  const button = createThreadCard({id:"fixture", topic:"<long chat title>", conversation_mode:"single"},
    {name:"Solar Capture", colorHex:"#a24c78"}, true, () => { opened = true; }).firstElementChild;
  const [heading, detail] = button.children;
  assert.equal(button.getAttribute("aria-current"), "true");
  assert.equal(heading.firstElementChild.textContent, "<long chat title>");
  assert.match(heading.outerHTML, /&lt;long chat title&gt;/);
  assert.equal(heading.children[1].textContent, "Chat");
  assert.ok(heading.children[1].classList.contains("lab-thread-kind"));
  assert.equal(detail.firstElementChild.className, "session-project-tag");
  assert.equal(detail.firstElementChild.textContent, "Solar Capture");
  assert.equal(detail.firstElementChild.style.getPropertyValue("--project-color"), "#A24C78");
  button.onclick();
  assert.equal(opened, true);
  const roundtable = createThreadCard({id:"global", topic:"Roundtable", conversation_mode:"roundtable"}, null, false).firstElementChild;
  assert.equal(roundtable.children[0].children[1].textContent, "圆桌");
  assert.equal(roundtable.children[1].firstElementChild.textContent, "通用对话");
  assert.equal(roundtable.children[1].firstElementChild.style.getPropertyValue("--project-color"), "");
  assert.match(css, /\.lab-thread-heading, [^{]+\{\s*display:flex;\s*align-items:center;\s*justify-content:space-between;\s*gap:8px;\s*min-width:0/);
  assert.match(css, /\.lab-thread-title\s*\{[^}]*flex:1 1 auto;[^}]*min-width:0;[^}]*overflow:hidden;[^}]*text-overflow:ellipsis/);
  assert.match(css, /\.lab-thread-kind\s*\{\s*flex-shrink:0/);
});
