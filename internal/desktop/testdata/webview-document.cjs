"use strict";
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");
const {loadESMInContext} = require("../../../tests/lib/esm-vm-loader.cjs");
const {probe, reply, capabilities, menu, page} = JSON.parse(readFileSync(0, "utf8"));

function load(url, {frame = false, webview = true} = {}) {
  const messages = [];
  const events = new Map();
  const window = {
    addEventListener(name, handler) { events.set(name, handler); },
    dispatchEvent() {}
  };
  if (webview) window.chrome = {webview: {postMessage: message => messages.push(message)}};
  window.top = frame ? {} : window;
  const document = {body: {hasAttribute: () => true, classList: {contains: () => false}}};
  const location = new URL(url);
  const context = vm.createContext({window, document, location, Event});
  const run = script => vm.runInContext(script, context);
  const fire = name => events.get(name)?.();
  const {initializeWorkspaceSetup} = loadESMInContext("modules/shell/workspace-setup.js", context);
  initializeWorkspaceSetup();
  fire("pageshow");
  return {window, location, messages, run, fire};
}

function verifyDelivery(target, allowed) {
  for (const script of capabilities) target.run(script);
  target.run(menu);
  assert.equal(Boolean(target.window.sciStationCredentialSession), allowed);
  assert.equal(Boolean(target.window.sciStationCLIEditSession), allowed);
  assert.equal(Boolean(target.window.menuTest), allowed);
}

const original = load(page);
assert.deepEqual(original.messages, ["scistation:window-ready"]);
original.run(probe);
assert.deepEqual(original.messages, ["scistation:window-ready", reply]);
verifyDelivery(original, true);

const newDocument = load(page);
verifyDelivery(newDocument, false); // Same URL, different document.
const stale = load(page);
stale.run(probe);
stale.fire("pagehide");
verifyDelivery(stale, false);
const withUser = load(page);
withUser.run(probe);
withUser.location.username = "unexpected";
verifyDelivery(withUser, false);
const otherRoute = load(page);
otherRoute.run(probe);
otherRoute.location.pathname = "/settings";
verifyDelivery(otherRoute, false);
for (const target of [load("https://example.org/studio"), load(page, {frame: true}),
                      load(page, {webview: false}), load(new URL("/api/health", page))]) {
  target.run(probe);
  assert.ok(!target.messages.includes(reply));
  verifyDelivery(target, false);
}
