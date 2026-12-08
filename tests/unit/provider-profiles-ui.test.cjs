"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");
const {createTestDocument} = require("../lib/research-dom-fixture.cjs");

const template = readFileSync(path.join(__dirname, "../../web/static/settings.html"), "utf8");
const turn = () => new Promise((resolve) => setImmediate(resolve));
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

function mount({
  proof = "fixture-desktop", intercept, initial = snapshot(), models = () => ({models: []}),
} = {}) {
  const document = controls();
  let view = initial;
  const calls = [],
    events = [];
  const window = new EventTarget();
  window.sciStationCredentialSession = proof;
  window.addEventListener("roundtable:models-changed", () => events.push("models"));
  const get = (id) => document.getElementById("provider-" + id);
  function response(data, status = 200) {
    return {ok: status < 400, status, json: async () => structuredClone(data), text: async () => JSON.stringify(data)};
  }
  const fetch = async (url, options) => {
    if (url === "/api/studio/models") {
      const catalog = await models();
      return response(catalog, catalog.error ? 502 : 200);
    }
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

module.exports = {mount, saved, snapshot, turn};

if (require.main === module) {
  test("preset tiles populate both native and compatible provider drafts", async () => {
    const ui = mount();
    await turn();
    await ui.click("new");
    const catalog = ui.get("preset-catalog");
    assert.match(catalog.textContent, /Direct APIs.*Local & Gateways/);
    const tiles = catalog.querySelectorAll("[data-provider-preset]");
    assert.deepEqual(tiles.map(tile => tile.dataset.providerPreset), [
      "openai", "anthropic", "gemini", "deepseek", "kimi", "qwen", "xai",
      "ollama", "vllm", "openrouter", "custom",
    ]);
    for (const [vendor, name, url, protocol, model] of [
      ["anthropic", "Anthropic", "https://api.anthropic.com/v1", "", "claude-sonnet-4-6"],
      ["kimi", "Kimi", "https://api.moonshot.cn/v1", "chat", "kimi-k2.5"],
      ["openai", "OpenAI", "https://api.openai.com/v1", "", "gpt-5"],
      ["xai", "xAI", "https://api.x.ai/v1", "responses", "grok-4.7"],
      ["vllm", "vLLM", "http://127.0.0.1:8000/v1", "", ""],
      ["custom", "Custom OpenAI-compatible", "", "chat", ""],
      ["openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "chat", "openrouter/auto"],
    ]) {
      const tile = tiles.find(tile => tile.dataset.providerPreset === vendor);
      await ui.click(tile);
      assert.equal(tile.getAttribute("aria-pressed"), "true");
      assert.equal(tiles.filter(tile => tile.getAttribute("aria-pressed") === "true").length, 1);
      assert.equal(ui.get("name").value, name);
      assert.equal(ui.get("url").value, url);
      assert.equal(ui.get("protocol").value, protocol);
      assert.equal(ui.get("model").value, model);
      if (!model) assert.equal(ui.get("model").placeholder, "Enter the served model ID");
      assert.equal(ui.get("editor-logo").querySelector("img").src, tile.querySelector("img").src);
    }
    await ui.click("save");
    const added = ui.view.profiles.at(-1);
    assert.equal(added.kind, "custom");
    assert.equal(added.models[0].preferred_protocol, "chat");
    assert.equal(ui.get("preset-catalog").hidden, true);
    await ui.click("editor-cancel");
    const row = ui.get("list").children.at(-1);
    assert.equal(row.querySelector("img").src, "/static/provider-openrouter.svg");
    await ui.click(row.querySelector("[data-provider-edit]"));
    assert.equal(ui.get("editor-logo").querySelector("img").src, "/static/provider-openrouter.svg");
  });

  const emptyConfig = (enabled = false) => ({
    ...snapshot(), profiles: [], routes: [], key_status: [], external_magpie: {enabled, port: 3425},
  });

  test("empty-state tiles open the catalog and prepare the bridge for explicit Apply", async () => {
    const ui = mount({initial: emptyConfig()});
    await turn();
    const tiles = ui.get("empty").querySelectorAll("button");
    assert.equal(ui.get("empty").hidden, false);
    assert.deepEqual(tiles.map(tile => tile.id), ["btn-empty-add-model", "btn-empty-link-magpie"]);
    await ui.click(tiles[0]);
    assert.equal(ui.get("editor").open, true);
    assert.equal(ui.get("preset-catalog").hidden, false);
    await ui.click("editor-cancel");
    assert.equal(ui.document.activeElement, tiles[0]);
    await ui.click(tiles[1]);
    assert.equal(ui.get("bridge").open, true);
    assert.equal(ui.get("bridge-enabled").checked, true);
    assert.equal(ui.get("bridge-address").hidden, false);
    assert.equal(ui.document.activeElement, ui.get("bridge-port"));
    assert.deepEqual(ui.calls, [null]);
    await ui.click("bridge-save");
    assert.equal(ui.view.external_magpie.enabled, true);
  });

  const catalog = {
    models: [
      {id: "external-magpie/work/o3-mini", source: "OpenRouter", label: "OpenAI reasoning"},
      {id: "external-magpie/chatgpt/gpt-5", label: "GPT-5"},
      {id: "external-magpie/work/team-default", source: "anthropic", label: "Team Claude"},
      {id: "external-magpie/antigravity/project", source: "antigravity", label: "Project model"},
      {id: "external-magpie/cursor/deepseek-chat", source: "cursor", label: "DeepSeek Chat"},
      {id: "external-magpie/cursor/auto", source: "cursor", label: "Cursor Auto"},
      {id: "direct-model", profile_id: "fixture", source: "anthropic", label: "Direct fixture"},
    ],
  };

  test("Magpie groups show underlying vendors and filter independently of direct profiles", async () => {
    let response = catalog;
    const ui = mount({initial: {...snapshot(), external_magpie: {enabled: true, port: 3425}}, models: () => response});
    await turn();
    const direct = ui.get("list");
    const magpie = ui.get("magpie-list");
    const filters = ui.get("source-filters");
    const groups = () => magpie.querySelectorAll("[data-magpie-provider]");
    assert.deepEqual(groups().map(group => group.dataset.magpieProvider),
      ["openai", "anthropic", "gemini", "deepseek", "other"]);
    assert.match(groups()[0].textContent, /OpenAI reasoning.*GPT-5/);
    assert.match(groups()[4].textContent, /Cursor Auto/);
    assert.doesNotMatch(magpie.textContent, /Direct fixture/);
    assert.equal(direct.children[0].querySelector("[data-en]").textContent, "Direct");
    assert.equal(groups()[0].querySelector("[data-en]").textContent, "Via Magpie");
    assert.equal(filters.hidden, false);
    const pick = async source => ui.click(filters.querySelectorAll("button")
      .find(button => button.dataset.providerSource === source));
    await pick("direct");
    assert.equal(direct.hidden, false);
    assert.equal(magpie.hidden, true);
    await pick("magpie");
    assert.equal(direct.hidden, true);
    assert.equal(magpie.hidden, false);
    await pick("all");
    assert.equal(direct.hidden, false);
    assert.equal(magpie.hidden, false);
    ui.document.documentElement.lang = "zh";
    ui.window.dispatchEvent(new Event("sci:language"));
    assert.equal(direct.children[0].querySelector("[data-en]").textContent, "本软件添加");
    assert.equal(groups()[0].querySelector("[data-en]").textContent, "Magpie 提供");
    response = {...catalog, magpie_error: "fixture unavailable"};
    ui.window.dispatchEvent(new Event("roundtable:models-changed"));
    await turn();
    assert.equal(magpie.hidden, true);
    assert.equal(filters.hidden, true);
    assert.equal(direct.hidden, false);
    assert.match(ui.get("status").textContent, /无法读取 Magpie 模型目录/);
  });

  test("a failed Magpie catalog is visible and a successful empty catalog clears the warning", async () => {
    let catalog = {error: "fixture unavailable"};
    const ui = mount({initial: emptyConfig(true), models: () => catalog});
    await turn();
    assert.match(ui.get("status").textContent, /Could not load the Magpie model catalog/);
    assert.equal(ui.get("empty").hidden, true);
    catalog = {models: []};
    ui.window.dispatchEvent(new Event("roundtable:models-changed"));
    await turn();
    assert.equal(ui.get("status").textContent, "");
    assert.equal(ui.get("empty").hidden, false);
  });

  test("bridge catalog alone replaces onboarding and stale reads do not survive opt-out", async () => {
    let complete;
    let response = catalog;
    const ui = mount({initial: emptyConfig(true), models: () => response});
    await turn();
    assert.equal(ui.get("empty").hidden, true);
    assert.equal(ui.get("list").hidden, true);
    assert.equal(ui.get("source-filters").hidden, true);
    assert.equal(ui.get("magpie-list").hidden, false);
    response = new Promise(resolve => { complete = resolve; });
    ui.window.dispatchEvent(new Event("roundtable:models-changed"));
    ui.get("bridge-enabled").checked = false;
    await ui.fire(ui.get("bridge-enabled"), "change");
    await ui.click("bridge-save");
    complete(catalog);
    await turn();
    assert.equal(ui.get("magpie-list").hidden, true);
    assert.equal(ui.get("empty").hidden, false);
  });

  test("provider logos resolve to local SVGs and unknown vendors use the compatible icon", () => {
    const {providerLogoURL} = loadESMInContext("modules/shared/provider-logos.js", {});
    for (const [vendor, asset] of Object.entries({
      openai: "cli-openai", anthropic: "cli-claude", gemini: "cli-gemini", kimi: "cli-kimi",
      qwen: "cli-qwen", magpie: "magpie-avatar", deepseek: "provider-deepseek", xai: "provider-xai",
      ollama: "provider-ollama", vllm: "provider-vllm", openrouter: "provider-openrouter", custom: "provider-custom",
      "__unknown__": "provider-custom",
    })) {
      assert.equal(providerLogoURL(vendor), "/static/" + asset + ".svg");
      const svg = readFileSync(path.join(__dirname, "../../web/static", asset + ".svg"), "utf8");
      assert.match(svg, /<svg\b/);
    }
  });
}
