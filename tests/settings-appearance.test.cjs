"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const {loadESMInContext} = require("./lib/esm-vm-loader.cjs");
const {createTestDocument} = require("./lib/research-dom-fixture.cjs");

const read = name => fs.readFileSync(require.resolve("../web/static/" + name), "utf8");
const turn = () => new Promise(resolve => setImmediate(resolve));
const initial = {
  appearance: "system", color_theme: "iris", text_size: "standard",
  max_children: 1, max_steps: 10, timeout: 180,
  tool_budget: {
    max_calls: 240, context_chars: 5_000_000, total_results: 5_000_000,
    per_result: 5_000_000, auto_read: true,
  },
};

function fixture() {
  const document = Object.assign(new EventTarget(), createTestDocument());
  const controls = new Map();
  for (const [, tag, id] of read("settings.html").matchAll(/<(\w+)\b[^<>]*\bid="([^"]+)"/g)) {
    controls.set(id, document.createElement(tag));
  }
  const get = id => controls.get(id);
  const form = get("settings-form");
  form.elements = [
    "setting-max-children", "setting-max-steps", "setting-timeout", "setting-max-tool-calls",
    "setting-context-chars", "setting-total-tool-chars", "setting-per-tool-chars", "setting-auto-read",
  ].map(get);
  const group = get("appearance-preferences");
  group.disabled = true;
  const color = Object.assign(get("setting-color-theme"), {name: "color_theme"});
  get("setting-appearance").name = "appearance";
  get("setting-text-size").name = "text_size";
  const saveStatus = document.createElement("span");
  document.getElementById = get;
  document.querySelector = () => null;
  document.querySelectorAll = selector => selector === ".settings-save-state" ? [saveStatus] : [];
  document.documentElement = {dataset: {}, style: {}};

  const window = new EventTarget();
  const writes = [];
  const localStorage = new Map();
  const reply = (data, ok = true) => ({ok, status: ok ? 200 : 503, json: async () => structuredClone(data)});
  const sandbox = {
    document, window, Event, URL, location: new URL("http://localhost/settings"),
    matchMedia: () => ({matches: false, addEventListener() {}}),
    localStorage: {getItem: key => localStorage.get(key), setItem: (key, value) => localStorage.set(key, value)},
    fetch(url, options) {
      assert.equal(url, "/api/studio/settings");
      if (!options.method) return Promise.resolve(reply(initial));
      assert.equal(options.method, "POST");
      return new Promise(resolve => {
        writes.push({
          patch: JSON.parse(options.body),
          succeed: settings => resolve(reply({...initial, ...settings})),
          fail: error => resolve(reply({error}, false)),
        });
      });
    },
  };
  const {initializeAppearance} = loadESMInContext("modules/shared/appearance.js", sandbox);
  initializeAppearance();
  loadESMInContext("modules/settings/entry.js", sandbox, {
    mocks: {
      "modules/shared/interface-language.js": {SciStationI18n: {text: (_, en) => en}},
      "modules/shared/plugin-market.js": {RoundtablePlugins: {mount() {}}},
      "modules/shared/research-modules.js": {SciStationModules: {}, initializeResearchModules() {}},
      "modules/settings/calendar-preferences.js": {initializeCalendarPreferences() {}},
      "modules/settings/prompt-settings.js": {initializePromptSettings() {}},
      "modules/settings/provider-profiles.js": {initializeProviderProfiles() {}},
    },
  });

  return {
    get, group, color, form, saveStatus, writes, localStorage, display: document.documentElement.dataset,
    choose(control, value) {
      control.value = value;
      const change = new Event("change", {bubbles: true});
      Object.defineProperty(change, "target", {value: control});
      group.dispatchEvent(change);
    },
    mayLeave: () => window.dispatchEvent(new Event("beforeunload", {cancelable: true})),
  };
}

test("rapid theme changes keep the latest selection visible and restore the latest successful save on failure", async () => {
  const app = fixture();
  const theme = app.get("setting-appearance");
  const status = app.get("appearance-status");
  await turn();
  assert.equal(app.group.disabled, false);
  assert.equal(theme.value, "system");

  app.choose(theme, "dark");
  await turn();
  const dark = app.writes.shift();
  assert.deepEqual(dark.patch, {appearance: "dark"});
  app.choose(theme, "light");
  await turn();
  assert.equal(app.writes.length, 0);
  assert.equal(app.display.theme, "light");
  assert.match(status.textContent, /Saving/);

  dark.succeed({appearance: "dark"});
  await turn();
  const light = app.writes.shift();
  assert.deepEqual(light.patch, {appearance: "light"});
  assert.equal(theme.value, "light");
  assert.equal(app.display.theme, "light");
  light.fail("Theme write refused");
  await turn();
  assert.equal(theme.value, "dark");
  assert.equal(app.display.theme, "dark");
  assert.equal(app.localStorage.get("studio.appearance"), "dark");
  assert.match(status.textContent, /Restored the saved value.*Theme write refused/);

  app.choose(theme, "light");
  await turn();
  const retry = app.writes.shift();
  assert.deepEqual(retry.patch, {appearance: "light"});
  retry.succeed({appearance: "light"});
  await turn();
  assert.equal(app.localStorage.get("studio.appearance"), "light");
  assert.equal(status.textContent, "Saved");
});

test("appearance and explicit collaboration saves keep each other's pending changes and dirty status", async () => {
  const app = fixture();
  const timeout = app.get("setting-timeout");
  const size = app.get("setting-text-size");
  const save = app.get("save-settings");
  const appearanceStatus = app.get("appearance-status");
  await turn();

  timeout.value = "300";
  app.form.dispatchEvent(new Event("input"));
  assert.equal(save.disabled, false);
  assert.equal(app.mayLeave(), false);

  app.choose(size, "large");
  await turn();
  const appearance = app.writes.shift();
  assert.deepEqual(appearance.patch, {text_size: "large"});
  assert.equal(app.display.textSize, "large");
  assert.equal(app.saveStatus.textContent, "Unsaved changes");

  app.form.dispatchEvent(new Event("submit", {cancelable: true}));
  const collaboration = app.writes.shift();
  assert.deepEqual(collaboration.patch, {
    max_children: initial.max_children, max_steps: initial.max_steps, timeout: 300, tool_budget: initial.tool_budget,
  });
  timeout.value = "400";
  app.form.dispatchEvent(new Event("input"));
  collaboration.succeed({timeout: 300});
  await turn();
  assert.equal(timeout.value, "400");
  assert.equal(app.display.textSize, "large");
  assert.equal(app.saveStatus.textContent, "Unsaved changes");

  app.choose(app.color, "teal");
  assert.equal(app.display.colorTheme, "teal");
  appearance.succeed({text_size: "large"});
  await turn();
  const accent = app.writes.shift();
  assert.deepEqual(accent.patch, {color_theme: "teal"});
  assert.equal(app.display.colorTheme, "teal");
  accent.succeed({text_size: "large", color_theme: "teal", timeout: 300});
  await turn();
  assert.equal(appearanceStatus.textContent, "Saved");
  assert.equal(app.localStorage.get("studio.color-theme"), "teal");
  assert.equal(app.localStorage.get("studio.text-size"), "large");
  assert.equal(timeout.value, "400");
  assert.equal(save.disabled, false);
  assert.equal(app.saveStatus.textContent, "Unsaved changes");
  assert.equal(app.mayLeave(), false);

  timeout.value = "300";
  app.form.dispatchEvent(new Event("input"));
  assert.equal(save.disabled, true);
  assert.equal(app.mayLeave(), true);
  assert.equal(app.writes.length, 0);
});
