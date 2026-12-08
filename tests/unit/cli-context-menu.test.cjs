"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");

class Element {
  constructor(tag = "div") { this.tag = tag; this.children = []; this.dataset = {}; this.attributes = {}; this.style = {}; this.listeners = {}; this.parentNode = null; this.textContent = ""; }
  append(...items) { for (const item of items) { item.parentNode = this; this.children.push(item); } }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(item => item !== this); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  removeAttribute(key) { delete this.attributes[key]; }
  getAttribute(key) { return this.attributes[key]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(item => item !== fn); }
  focus() { document.activeElement = this; }
  select() {}
  getBoundingClientRect() { return {left: 40, top: 40, bottom: 64, width: 180, height: 120}; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) { return this.children.flatMap(child => [child, ...child.querySelectorAll(selector)]).filter(child => selector === "[role=menuitem]" ? child.attributes.role === "menuitem" : selector === "[data-cli-action]" ? Boolean(child.dataset.cliAction) : false); }
  contains(item) { return item === this || this.children.some(child => child.contains(item)); }
  closest(selector) { if (selector === ".client-row[data-cli-id]" && this.dataset.cliId) return this; if (selector === "[data-cli-action]" && this.dataset.cliAction) return this; return null; }
}

const document = global.document = {
  activeElement: null,
  documentElement: {clientWidth: 800, clientHeight: 600},
  body: new Element("body"),
  listeners: {},
  createElement: tag => new Element(tag),
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(item => item !== fn); },
  execCommand: () => true,
};
const window = {sciStationCredentialSession: "fixture", innerWidth: 800, innerHeight: 600, listeners: {}, addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }, removeEventListener() {}};
const event = (target, values = {}) => ({target, preventDefault() { this.defaultPrevented = true; }, ...values});

function setup() {
  document.body.children = [];
  document.listeners = {};
  const list = new Element("ul");
  const row = new Element("li");
  row.className = "client-row";
  row.dataset.cliId = "claude";
  row.setAttribute("aria-expanded", "false");
  const identity = new Element("div");
  const path = new Element("small");
  path.textContent = "/opt/claude/bin/claude";
  identity.append(path);
  row.querySelector = selector => selector === ".client-identity small" ? path : null;
  list.append(row);
  let call, refreshed = 0, status;
  const {bindCLIContextMenu} = loadESMInContext("modules/settings/cli-context-menu.js", {document, window, navigator: {}, globalThis: {navigator: {} }});
  bindCLIContextMenu({list, requestJSON: async (...args) => { call = args; return {ok: true, message: "started"}; }, text: zh => zh, onRefresh: async () => { refreshed++; }, onStatus: value => { status = value; }});
  return {list, row, get call() { return call; }, get refreshed() { return refreshed; }, get status() { return status; }};
}

test("CLI row context menu opens, clamps, and sends allowlisted UI actions", async () => {
  const state = setup();
  const context = event(state.row, {clientX: 790, clientY: 590});
  state.list.listeners.contextmenu[0](context);
  assert.equal(context.defaultPrevented, true);
  assert.equal(state.row.getAttribute("aria-expanded"), "true");
  const menu = document.body.children[0];
  assert.equal(menu.getAttribute("role"), "menu");
  assert.equal(menu.children.length, 3);
  assert.equal(menu.style.left, "612px");
  assert.equal(menu.children[1].textContent, "在 Terminal 中打开");
  const update = menu.children[2];
  document.listeners.click[0](event(update));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.call[0], "/api/cli/action");
  assert.deepEqual(JSON.parse(JSON.stringify(state.call[1])), {method: "POST", body: {id: "claude", action: "update"}, headers: {"X-Sci-Station-Credential-Session": "fixture"}});
  assert.equal(state.refreshed, 1);
  assert.equal(state.status, "started");
});

test("keyboard invocation and Escape restore focus; copy path reports success", async () => {
  const state = setup();
  const key = event(state.row, {key: "F10", shiftKey: true});
  state.list.listeners.keydown[0](key);
  assert.equal(key.defaultPrevented, true);
  const menu = document.body.children[0];
  const escape = event(menu.children[0], {key: "Escape"});
  document.listeners.keydown[0](escape);
  assert.equal(document.body.children.length, 0);
  assert.equal(state.row.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, state.row);

  state.list.listeners.contextmenu[0](event(state.row, {clientX: 10, clientY: 12}));
  document.listeners.click[0](event(document.body.children[0].children[0]));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.status, "路径已复制");
  assert.equal(state.call, undefined);
});
