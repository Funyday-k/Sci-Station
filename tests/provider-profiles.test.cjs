"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {loadESMInContext} = require("./lib/esm-vm-loader.cjs");
const {createTestDocument} = require("./lib/research-dom-fixture.cjs");

const template = readFileSync(path.join(__dirname, "../web/static/settings.html"), "utf8");
const turn = () => new Promise((resolve) => setImmediate(resolve));
const secret = "fixture-write-only-value";
const saved = {
  id: "fixture",
  kind: "anthropic",
  name: "Fixture provider",
  base_url: "https://example.test/v1",
  enabled: true,
  models: [
    {
      id: "fixture/one",
      model: "claude-sonnet-4-6",
      protocols: ["messages"],
      preferred_protocol: "messages",
      input_modalities: ["text", "image", "pdf"],
      efforts: ["auto", "low", "medium", "high", "max"],
      max_tokens: 800,
    },
  ],
  key_slots: ["first", "second"],
};
const snapshot = () => ({
  version: 2,
  profiles: [structuredClone(saved)],
  routes: [{id: "fallback", members: ["fixture/one"]}],
  external_magpie: {enabled: false, port: 3425},
  revision: "rev-1",
  key_status: saved.key_slots.map((slot_id) => ({
    profile_id: saved.id,
    slot_id,
    configured: slot_id === "first",
  })),
});

// Mount the Settings controls with the template's IDs and real group nesting.
// Production code builds the model rows and slot controls into this fixture.
function controls() {
  const document = createTestDocument();
  const root = document.createElement("html");
  document.documentElement = root;
  root.lang = "en";
  const create = document.createElement.bind(document);
  const walk = (node) => node.children.flatMap((child) => [child, ...walk(child)]);
  function matches(node, selector) {
    if (selector.startsWith("#")) return node.id === selector.slice(1);
    const input = selector.match(/^input\[type="([^"]+)"\]$/);
    if (input) return node.localName === "input" && node.type === input[1];
    const data = selector.match(/^\[data-([a-z-]+)\]$/);
    if (data) return data[1].replace(/-(\w)/g, (_, c) => c.toUpperCase()) in node.dataset;
    return node.localName === selector;
  }
  function extend(node) {
    node.querySelectorAll = (selector) =>
      walk(node).filter((child) => selector.split(/,\s*/).some((s) => matches(child, s)));
    node.querySelector = (selector) => node.querySelectorAll(selector)[0] || null;
    node.focus = () => {
      document.activeElement = node;
    };
    node.setCustomValidity = (value) => {
      node.validationMessage = value;
    };
    node.reportValidity = node.checkValidity = () => !node.validationMessage;
    Object.defineProperty(node, "lastElementChild", {get: () => node.children.at(-1)});
    if (node.localName === "form")
      Object.defineProperty(node, "elements", {
        get: () => walk(node).filter((child) => ["input", "select", "button"].includes(child.localName)),
      });
    node.showModal = () => {
      node.open = true;
    };
    node.close = (value = "") => {
      node.returnValue = value;
      node.open = false;
      node.dispatchEvent(new Event("close"));
    };
    Object.assign(node, {
      validity: {badInput: false},
      value: "",
      checked: false,
      open: false,
      hidden: false,
      disabled: false,
    });
    return node;
  }
  document.createElement = (name) => extend(create(name));
  const stack = [root];
  const leaves = new Set(["input", "link", "meta", "img", "hr", "br", "use", "path"]);
  for (const [, closing, tag, attrs] of template.matchAll(/<(\/?)([a-z][\w-]*)\b([^<>]*)>/g)) {
    if (closing) {
      if (stack.at(-1).localName === tag) stack.pop();
      continue;
    }
    const n = document.createElement(tag);
    for (const [, key, value] of attrs.matchAll(/\s+([\w-]+)(?:="([^"]*)")?/g)) {
      n.setAttribute(key, value ?? "");
      if (["id", "type", "value", "name"].includes(key)) n[key] = value;
      if (["disabled", "checked", "hidden", "open"].includes(key)) n[key] = true;
    }
    stack.at(-1).append(n);
    if (!leaves.has(tag) && !attrs.endsWith("/")) stack.push(n);
  }
  document.getElementById = (id) => walk(root).find((n) => n.id === id);
  document.querySelectorAll = (selector) => walk(root).filter((n) => matches(n, selector));
  return document;
}

function mount({proof = "fixture-desktop", intercept, initial = snapshot()} = {}) {
  const document = controls();
  let view = initial;
  const calls = [],
    events = [];
  const window = new EventTarget();
  window.sciStationCredentialSession = proof;
  window.addEventListener("roundtable:models-changed", () => events.push("models"));
  const get = (id) => document.getElementById("provider-" + id);
  function response(data, status = 200) {
    return {ok: status < 400, status, json: async () => structuredClone(data)};
  }
  const fetch = async (url, options) => {
    assert.equal(url, "/api/settings/provider-profiles?version=2");
    assert.equal(options.headers.get("X-Sci-Station-Credential-Session"), window.sciStationCredentialSession);
    assert.equal(options.headers.get("X-Sci-Station"), "1");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    const body = options.body ? JSON.parse(options.body) : null;
    if (body) {
      assert.equal(options.method, "POST");
      assert.equal(options.headers.get("Content-Type"), "application/json");
    }
    calls.push(body);
    const override = intercept?.(body);
    if (override) return override;
    if (!body) return response(view);
    if (body.action === "save_config") {
      assert.equal(body.expected_revision, view.revision);
      view = {...body.config, revision: view.revision + "x", key_status: view.key_status};
      return response(view);
    }
    if (["set_slot", "clear_slot"].includes(body.action)) {
      assert.equal(body.expected_base_url, saved.base_url);
      const slot = view.key_status.find((s) => s.profile_id === body.id && s.slot_id === body.slot_id);
      assert.ok(slot);
      slot.configured = body.action === "set_slot";
    } else assert.equal(body.action, "test_model");
    return response({ok: true});
  };
  const {initializeProviderProfiles} = loadESMInContext("modules/settings/provider-profiles.js", {
    document,
    window,
    Event,
    URL,
    fetch,
    structuredClone,
    queueMicrotask,
    crypto: require("node:crypto").webcrypto,
  }, {mocks: {
    "modules/shared/interface-language.js": {
      SciStationI18n: {text: (zh, en) => document.documentElement.lang === "en" ? en : zh},
    },
  }});
  initializeProviderProfiles();
  const fire = async (node, type) => {
    assert.ok(node, type + " target missing");
    if (type === "click") assert.equal(!!node.disabled, false);
    const event = new Event(type, {cancelable: true});
    node.dispatchEvent(event);
    await node["on" + type]?.(event);
    await turn();
  };
  const click = (id) =>
    id === "save" ? fire(get("form"), "submit") : fire(typeof id === "string" ? get(id) : id, "click");
  const edit = () => click(get("list").querySelector("[data-provider-edit]"));
  const change = async (id, value) => {
    const n = get(id);
    n.value = value;
    await fire(n, "input");
    await fire(n, "change");
  };
  return {
    get,
    calls,
    events,
    document,
    window,
    edit,
    click,
    change,
    fire,
    get view() {
      return view;
    },
  };
}

test("desktop proof gates the v2 snapshot and model and credential status", async () => {
  const ui = mount({proof: ""});
  await turn();
  assert.deepEqual(ui.calls, []);
  assert.equal(ui.get("controls").hidden, true);
  ui.window.sciStationCredentialSession = "desktop-fixture";
  ui.window.dispatchEvent(new Event("scistation:credential-session"));
  await turn();
  assert.deepEqual(ui.calls, [null]);
  assert.equal(ui.get("controls").hidden, false);
  const list = ui.get("list").textContent;
  assert.match(list, /Fixture provider/);
  assert.match(list, /Vision/i);
  await ui.edit();
  assert.equal(ui.get("editor").open, true);
  assert.equal(ui.get("key").type, "password");
  assert.equal(ui.get("key").value, "");
});

test("v2 model presets populate public defaults and save against the displayed revision", async () => {
  const ui = mount();
  await turn();
  await ui.click("new");
  for (const [kind, url, protocol] of [
    ["anthropic", "https://api.anthropic.com/v1", "messages"],
    ["gemini", "https://generativelanguage.googleapis.com/v1beta", "gemini"],
    ["deepseek", "https://api.deepseek.com/v1", "chat"],
    ["ollama", "http://127.0.0.1:11434/v1", "chat"],
    ["vllm", "http://127.0.0.1:8000/v1", "chat"],
    ["custom", "", "chat"],
    ["openai", "https://api.openai.com/v1", "responses"],
  ]) {
    await ui.change("preset", kind);
    assert.equal(ui.get("url").value, url);
    assert.ok(ui.get("protocol").children.some((option) => option.value === protocol));
  }
  await ui.change("name", "New provider");
  await ui.change("model", "gpt-5");
  await ui.click("save");
  const write = ui.calls.find((c) => c?.action === "save_config");
  assert.ok(write);
  assert.equal(write.expected_revision, "rev-1");
  assert.equal(write.config.profiles[1].kind, "openai");
  assert.deepEqual(write.config.profiles[0], saved);
  assert.deepEqual(write.config.routes, snapshot().routes);
  for (const field of ["key_status", "revision", "key"]) assert.equal(field in write.config, false);
});

test("slot writes, confirmed clearing and explicit tests target one saved provider, model and slot", async () => {
  const ui = mount();
  await turn();
  await ui.edit();
  const row = () => ui.get("editor").querySelectorAll("[data-provider-slot]")[1];
  const key = row().querySelector("input");
  await ui.fire(Object.assign(key, {value: secret}), "input");
  const enter = Object.assign(new Event("keydown", {cancelable: true}), {key: "Enter"});
  key.onkeydown(enter);
  await turn();
  assert.equal(enter.defaultPrevented, true);
  assert.equal(ui.calls.some(c => c?.action === "save_config"), false);
  assert.deepEqual(
    ui.calls.find((c) => c?.action === "set_slot"),
    {action: "set_slot", id: saved.id, slot_id: "second", expected_base_url: saved.base_url, key: secret}
  );
  assert.equal(row().querySelector("input").value, "");
  await ui.change("test-slot", "second");
  await ui.click("test");
  const probe = ui.calls.find((c) => c?.action === "test_model");
  assert.equal(probe.model_id, "fixture/one");
  assert.equal(probe.slot_id, "second");
  assert.equal(probe.expected_revision, "rev-1");
  assert.equal(probe.expected_base_url, saved.base_url);
  assert.match(ui.get("editor").textContent, /successful|succeeded|connected/i);
  await ui.click(row().querySelector("[data-provider-clear-slot]"));
  assert.ok(ui.get("confirm").open);
  ui.get("confirm").close();
  await turn();
  assert.equal(
    ui.calls.some((c) => c?.action === "clear_slot"),
    false
  );
  await ui.click(row().querySelector("[data-provider-clear-slot]"));
  await ui.click("confirm-action");
  assert.deepEqual(
    ui.calls.find((c) => c?.action === "clear_slot"),
    {action: "clear_slot", id: saved.id, slot_id: "second", expected_base_url: saved.base_url}
  );
  assert.ok(!ui.get("editor").textContent.includes(secret));
});

test("bridge opt-in and port changes preserve provider metadata and the saved fallback route", async () => {
  const ui = mount();
  await turn();
  assert.equal(ui.get("bridge-enabled").checked, false);
  ui.get("bridge-enabled").checked = true;
  await ui.fire(ui.get("bridge-enabled"), "change");
  await ui.change("bridge-port", "4545");
  await ui.click("bridge-save");
  assert.deepEqual(ui.view.external_magpie, {enabled: true, port: 4545});
  ui.get("bridge-enabled").checked = false;
  await ui.fire(ui.get("bridge-enabled"), "change");
  await ui.click("bridge-save");
  assert.deepEqual(ui.view.external_magpie, {enabled: false, port: 4545});
  assert.deepEqual(ui.view.profiles, [saved]);
  assert.deepEqual(ui.view.routes, snapshot().routes);
});

test("revision and endpoint conflicts prompt for reload without echoing errors or replaying writes", async () => {
  for (const action of ["save_config", "set_slot", "clear_slot", "test_model"]) {
    const ui = mount({
      intercept: (body) =>
        body?.action === action ? {ok: false, status: 409, json: async () => ({error: secret})} : undefined,
    });
    await turn();
    await ui.edit();
    if (action === "save_config") {
      await ui.change("name", "Rename");
      await ui.click("save");
    }
    if (action === "set_slot") {
      await ui.change("key", secret);
      await ui.click(ui.get("editor").querySelector("[data-provider-set-slot]"));
    }
    if (action === "clear_slot") {
      await ui.click(ui.get("editor").querySelector("[data-provider-clear-slot]"));
      await ui.click("confirm-action");
    }
    if (action === "test_model") await ui.click("test");
    assert.equal(ui.calls.filter((c) => c?.action === action).length, 1);
    assert.match(ui.get("editor").textContent, /reload|reopen/i);
    assert.ok(!ui.get("editor").textContent.includes(secret));
    await ui.click("editor-retry");
    assert.equal(ui.calls.filter(Boolean).length, 1);
  }
});

test("fallback members keep the user-selected order when reloaded", async () => {
  const initial = snapshot();
  initial.profiles[0].models.push({...saved.models[0], id: "fixture/two", model: "second-model"});
  const ui = mount({initial});
  await turn();
  const action = (name) =>
    ui
      .get("route-list")
      .querySelectorAll("button")
      .find((n) => n.textContent === name && !n.disabled);
  await ui.click(action("Add fallback"));
  await ui.click(action("Move up"));
  await ui.click("routes-save");
  assert.deepEqual(ui.view.routes, [{id: "fallback", members: ["fixture/two", "fixture/one"]}]);
  assert.deepEqual(ui.view.profiles, initial.profiles);
  assert.deepEqual(
    ui
      .get("route-list")
      .querySelectorAll("select")
      .map((n) => n.value),
    ["fixture/two", "fixture/one"]
  );
});

test("an unknown save outcome is reviewed before another write", async () => {
  const ui = mount({
    intercept: (body) => {
      if (body?.action === "save_config") throw new Error("unconfirmed write");
    },
  });
  await turn();
  await ui.edit();
  await ui.change("name", "After edit");
  await ui.click("save");
  assert.equal(ui.get("save").disabled, true);
  assert.match(ui.get("editor-status").textContent, /confirm.*reload/i);
  await ui.click("editor-retry");
  assert.equal(ui.get("editor").open, false);
  assert.deepEqual(
    ui.calls.map((c) => c?.action),
    [undefined, "save_config", undefined]
  );
});

test("revoking the desktop credential session discards an in-flight load", async () => {
  let complete;
  const ui = mount({
    intercept: () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  });
  ui.window.sciStationCredentialSession = "";
  ui.window.dispatchEvent(new Event("scistation:credential-session"));
  complete({status: 200, ok: true, json: async () => snapshot()});
  await turn();
  assert.equal(ui.get("controls").hidden, true);
  assert.equal(ui.get("list").children.length, 0);
  assert.equal(ui.get("editor").open, false);
});

test("temporary remote test keys are confined to the explicit draft probe", async () => {
  const ui = mount();
  await turn();
  await ui.edit();
  await ui.change("test-key", secret);
  await ui.change("url", "https://another.example.test/v1");
  assert.equal(ui.get("test-key").value, "");
  assert.equal(ui.get("key").disabled, true);
  await ui.change("test-key", secret);
  await ui.click("test");
  const [probe] = ui.calls.filter(Boolean);
  assert.equal(probe.action, "test_model");
  assert.equal(probe.key, secret);
  assert.equal(probe.provider.base_url, "https://another.example.test/v1");
  assert.equal(probe.model_id, "fixture/one");
  for (const field of ["id", "slot_id", "expected_revision", "expected_base_url"]) assert.equal(field in probe, false);
  assert.equal(ui.get("test-key").value, "");
  assert.ok(!ui.get("editor-status").textContent.includes(secret));
  await ui.change("model", "other-model");
  assert.equal(ui.get("editor-status").textContent, "");
});

test("restoring a model ID also restores its saved vision and effort declarations", async () => {
  const ui = mount();
  await turn();
  await ui.edit();
  await ui.change("model", "different-model");
  assert.equal(ui.get("vision").checked, false);
  await ui.change("model", " " + saved.models[0].model + " ");
  assert.equal(ui.get("vision").checked, true);
  await ui.click("save");
  assert.deepEqual(ui.view.profiles[0].models, saved.models);
});

test("a provider with no stored keys can be removed only after confirmation", async () => {
  const initial = snapshot();
  initial.routes = [];
  for (const slot of initial.key_status) slot.configured = false;
  const ui = mount({initial});
  await turn();
  await ui.edit();
  await ui.click("remove");
  await ui.click("cancel");
  assert.deepEqual(ui.calls, [null]);
  await ui.click("remove");
  await ui.click("confirm-action");
  assert.equal(ui.get("editor").open, false);
  assert.deepEqual(ui.view.profiles, []);
});
