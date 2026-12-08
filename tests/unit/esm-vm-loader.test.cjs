"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const test = require("node:test");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");

test("a VM realm shares live bindings, injected dependencies and lazy module identity", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sci-station-esm-"));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = name => path.join(dir, name);
  fs.writeFileSync(file("entry.js"), [
    'import "./side-effect.js";',
    'import {value as current, increment} from "./state.js";',
    'import {label} from "./fixture.js";',
    'export function read() { return label(current); }',
    'export function lazy(suffix = "") { return import("./state.js" + suffix); }',
    'export const url = import.meta.url;',
    'export {increment as next};',
  ].join("\n"));
  fs.writeFileSync(file("state.js"), [
    'import {read} from "./entry.js";',
    'export let value = 1;',
    'export function increment() { value++; return read(); }',
  ].join("\n"));
  fs.writeFileSync(file("side-effect.js"), 'record();');
  fs.writeFileSync(file("fixture.js"), 'export const label = String;');

  let calls = 0;
  const ctx = {record() { calls++; }};
  const opts = {mocks: {[file("fixture.js")]: {label: n => `value=${n}`}}};
  const entry = loadESMInContext(file("entry.js"), ctx, opts);
  assert.equal(entry.url, pathToFileURL(file("entry.js")).href);
  assert.equal(entry.read(), "value=1");
  assert.equal(entry.next(), "value=2");
  const state = await entry.lazy();
  assert.equal(state.value, 2);
  assert.equal(state, loadESMInContext(file("state.js"), ctx));
  const retry = await entry.lazy("?retry=1");
  assert.equal(retry.value, 1);
  assert.equal(retry, await entry.lazy("?retry=1"));
  assert.equal(entry, loadESMInContext(file("entry.js"), ctx));
  assert.equal(calls, 1);

  const separate = loadESMInContext(file("entry.js"), {record() {}});
  assert.equal(separate.read(), "1");
  assert.throws(() => loadESMInContext(file("entry.js"), {record() {}},
    {mocks: {[file("fixture.js")]: {}}}), /does not export label/);
});
