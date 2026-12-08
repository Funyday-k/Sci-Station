"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");

const source = {
  kind: "paper-markdown", id: "paper", offset: 15, page: 0, hash: "digest",
  title: "Calibration <title>", heading: "Exposure correction", line: 18, endLine: 19,
  quote: "First line\nLiteral <script> syntax"
};
const existing = {kind:"note", id:"note", offset:0, page:0, hash:"note-hash", quote:"User-selected note"};
const materials = [{id:"source-material"}];
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture({find = async () => [source], prepare = async () => materials, failOpen = false} = {}) {
  let document;
  const frames = [], requests = [];
  class Element extends EventTarget {
    constructor(tag) {
      super();
      this.tag = tag;
      this.children = [];
      this.open = false;
    }
    get isConnected() { return this === document.body || Boolean(this.parent?.isConnected); }
    append(...nodes) {
      for (const node of nodes) { node.parent = this; this.children.push(node); }
    }
    remove() {
      if (!this.parent) return;
      this.parent.children = this.parent.children.filter(child => child !== this);
      this.parent = null;
    }
    setAttribute() {}
    matches(selector) { return selector.includes(":disabled") && Boolean(this.disabled); }
    closest() { return this.hidden ? this : null; }
    focus() { document.activeElement = this; }
    showModal() {
      if (failOpen) {
        failOpen = false;
        throw Error("Modal could not open");
      }
      this.open = true;
      descendants(this).find(node => node.autofocus).focus();
    }
    close() {
      this.open = false;
      document.activeElement = document.body;
      this.dispatchEvent(new Event("close"));
    }
  }
  const descendants = element => [element, ...element.children.flatMap(descendants)];
  const dialog = () => document.body.children.find(node => node.tag === "dialog");
  document = {
    body: new Element("body"), createElement: tag => new Element(tag),
    querySelector: selector => selector === "dialog[open]" && dialog()?.open ? dialog() : null,
  };
  const trigger = document.createElement("button"), fallback = document.createElement("textarea");
  document.body.append(trigger, fallback);
  trigger.focus();
  const {prepareQuestionSources} = loadESMInContext("modules/lab/lab-run.js", {
    document, requestAnimationFrame: callback => frames.push(callback)
  }, {mocks: {"modules/shared/interface-language.js": {SciStationI18n: {text: (_zh, en) => en}}}});
  const req = async (path, method, body, signal) => {
    const operation = path.split("/").at(-1);
    requests.push({operation, method, body, signal});
    return operation === "question" ? find() : prepare();
  };
  const controller = new AbortController();
  const options = {signal: controller.signal, trigger, focusFallback: () => [fallback]};
  const start = (question = "How were the exposures calibrated?") =>
    prepareQuestionSources(req, {id:"project"}, "", question, [existing], options);
  const node = match => descendants(dialog()).find(match);
  const click = className => node(item => item.className === className).onclick();
  const renderFrame = () => frames.splice(0).forEach(callback => callback());
  return {start, node, click, dialog, requests, controller, trigger, fallback, renderFrame, document};
}

test("approval sends the exact reviewed excerpts once", async () => {
  const ui = fixture(), result = ui.start();
  await settle();
  assert.equal(ui.node(n => n.tag === "h3").textContent, source.title);
  assert.equal(ui.node(n => n.tag === "p" && n.parent.tag === "article").textContent, "Exposure correction · L18–19");
  assert.equal(ui.node(n => n.tag === "blockquote").textContent, source.quote);
  assert.equal(ui.document.activeElement.className, "button secondary");
  assert.deepEqual(ui.requests.map(r => r.operation), ["question"]);
  const approve = ui.node(n => n.className === "button primary").onclick;
  approve();
  approve();
  assert.equal(await result, materials);
  assert.deepEqual(ui.requests.map(r => r.operation), ["question", "prepare"]);
  const citation = ui.requests[1].body.citations[1];
  const {kind, id, offset, page, hash, quote} = source;
  assert.deepEqual({...citation}, {kind, id, offset, page, hash, quote});
  assert.equal(ui.requests[1].body.citations[0], existing);
  assert.equal(ui.dialog(), undefined);
  ui.renderFrame();
  assert.equal(ui.document.activeElement, ui.trigger);
});

for (const [name, decline] of [
  ["Cancel", ui => ui.click("button secondary")],
  ["close button", ui => ui.click("btn-icon")],
  ["Escape", ui => {
    const cancel = new Event("cancel", {cancelable:true});
    assert.equal(ui.dialog().dispatchEvent(cancel), false);
  }],
  ["closing programmatically", ui => ui.dialog().close("approve")],
]) {
  test(name + " discards automatic excerpts and restores usable focus", async () => {
    const ui = fixture(), result = ui.start();
    await settle();
    ui.trigger.disabled = true;
    decline(ui);
    assert.equal(await result, null);
    assert.equal(ui.dialog(), undefined);
    assert.deepEqual(ui.requests.map(r => r.operation), ["question"]);
    ui.renderFrame();
    assert.equal(ui.document.activeElement, ui.fallback);
  });
}

test("invalidating the scope discards an open dialog even if the old confirm callback fires", async () => {
  const ui = fixture(), result = ui.start();
  await settle();
  const approve = ui.node(n => n.className === "button primary").onclick;
  ui.controller.abort();
  approve();
  assert.equal(await result, null);
  assert.equal(ui.dialog(), undefined);
  assert.deepEqual(ui.requests.map(r => r.operation), ["question"]);
  ui.renderFrame();
  assert.equal(ui.document.activeElement, ui.fallback);
});

test("scope invalidation preserves focus already moved to a navigation control", async () => {
  const ui = fixture(), result = ui.start();
  await settle();
  ui.controller.abort();
  ui.trigger.focus();
  assert.equal(await result, null);
  ui.renderFrame();
  assert.equal(ui.document.activeElement, ui.trigger);
});

test("a second request cannot open another review or inherit the first approval", async () => {
  const ui = fixture(), first = ui.start();
  await settle();
  const firstDialog = ui.dialog();
  assert.equal(await ui.start(), null);
  assert.equal(ui.dialog(), firstDialog);
  assert.deepEqual(ui.requests.map(r => r.operation), ["question", "question"]);
  ui.click("button primary");
  assert.equal(await first, materials);
  assert.deepEqual(ui.requests.map(r => r.operation), ["question", "question", "prepare"]);
});

test("failure to open the dialog refuses the excerpts and permits a new review", async () => {
  const ui = fixture({failOpen:true});
  assert.equal(await ui.start(), null);
  assert.equal(ui.dialog(), undefined);
  assert.deepEqual(ui.requests.map(r => r.operation), ["question"]);
  ui.renderFrame();
  assert.equal(ui.document.activeElement, ui.trigger);

  const retry = ui.start();
  await settle();
  assert.equal(ui.dialog().open, true);
  ui.click("button secondary");
  assert.equal(await retry, null);
});

test("late source lookup cannot open a review in a changed scope", async () => {
  let complete;
  const ui = fixture({find: () => new Promise(resolve => { complete = resolve; })});
  const result = ui.start();
  ui.controller.abort();
  complete([source]);
  assert.equal(await result, null);
  assert.equal(ui.dialog(), undefined);
  assert.deepEqual(ui.requests.map(r => r.operation), ["question"]);
});

test("approval is invalidated if the scope changes before material preparation", async () => {
  const ui = fixture(), result = ui.start();
  await settle();
  ui.click("button primary");
  ui.controller.abort();
  assert.equal(await result, null);
  assert.deepEqual(ui.requests.map(r => r.operation), ["question"]);
});

test("prepared material IDs are dropped if the scope changes before the response", async () => {
  let complete;
  const ui = fixture({prepare: () => new Promise(resolve => { complete = resolve; })});
  const result = ui.start();
  await settle();
  ui.click("button primary");
  await settle();
  ui.controller.abort();
  complete(materials);
  assert.equal(await result, null);
  assert.equal(ui.requests[1].signal.aborted, true);
});

test("previously selected excerpts go through preparation without a redundant review", async () => {
  const ui = fixture({find: async () => []});
  assert.equal(await ui.start(), materials);
  assert.equal(ui.dialog(), undefined);
  assert.equal(ui.requests[1].body.citations.length, 1);
  assert.equal(ui.requests[1].body.citations[0], existing);
});
