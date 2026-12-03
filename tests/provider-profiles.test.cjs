"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {loadESMInContext} = require("./lib/esm-vm-loader.cjs");

const template = fs.readFileSync(path.join(__dirname, "../web/static/settings.html"), "utf8");
const profile = {
  id: "fixture-profile", name: "Fixture provider", base_url: "https://example.test/v1",
  model: "fixture/model", temperature: 0.2, max_tokens: 0, vision: false, configured: false
};
const secret = "fixture-write-only-key";
const tick = () => new Promise(resolve => setImmediate(resolve));

function mount(handle, initialProof = "fixture-credential-session") {
  const calls = [];
  const events = [];
  const listeners = new Map();
  const controls = new Map();
  const get = id => controls.get(id);
  class Node {
    children = [];
    dataset = {};
    attrs = {};
    listeners = new Map();
    validity = {badInput: false};
    textContent = "";
    value = "";
    returnValue = "";
    checked = false;
    hidden = false;
    open = false;
    disabled = false;
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(name, value) { this.attrs[name] = value; }
    addEventListener(name, handler) { this.listeners.set(name, handler); }
    querySelector() { return this.children[0]; }
    querySelectorAll() {
      return this.children.flatMap(row => row.children.filter(node => node.dataset.providerEdit));
    }
    focus() {}
    showModal() { this.open = true; }
    close(value = this.returnValue) {
      assert.equal(this.open, true);
      this.open = false;
      this.returnValue = value;
      return this.listeners.get("close")();
    }
  }
  for (const match of template.matchAll(/id="provider-([^"]+)"([^>]*)>/g)) {
    const node = new Node();
    node.hidden = /\bhidden\b/.test(match[2]);
    controls.set(match[1], node);
  }
  get("editor").append(new Node());
  const document = {
    documentElement: {lang: "en"},
    getElementById: id => get(id.slice("provider-".length)),
    createElement: () => new Node()
  };
  const window = {
    sciStationCredentialSession: initialProof,
    addEventListener: (name, handler) => listeners.set(name, handler),
    dispatchEvent: event => events.push(event.type)
  };
  const {initializeProviderProfiles} = loadESMInContext("modules/settings/provider-profiles.js", {
    document, window, Event,
    fetch: async (url, options) => {
      assert.equal(url, "/api/studio/provider-profiles");
      assert.equal(options.headers["X-Sci-Station-Credential-Session"], window.sciStationCredentialSession);
      const input = options.body ? JSON.parse(options.body) : undefined;
      if (input) {
        assert.equal(options.method, "POST");
        assert.equal(options.headers["X-Roundtable"], "1");
      }
      calls.push(input);
      const result = await handle(input);
      return {ok: !result.error, status: result.status, json: async () => result};
    }
  });
  initializeProviderProfiles();
  return {
    calls, events, document, get, window, listeners,
    edit: () => get("list").querySelectorAll()[0].onclick(),
    click: id => {
      assert.equal(get(id).disabled, false);
      return get(id).onclick();
    },
    set: data => {
      for (const [id, value] of Object.entries(data)) get(id).value = value;
    }
  };
}

test("providers list appears only with native credential access and Edit reveals the write-only fields", async () => {
  const ui = mount(() => [{...profile, configured: true, key: secret}], "");
  assert.equal(ui.get("desktop-required").hidden, false);
  assert.equal(ui.get("controls").hidden, true);
  assert.equal(ui.calls.length, 0);
  ui.window.sciStationCredentialSession = "fixture-credential-session";
  await ui.listeners.get("scistation:credential-session")();

  assert.equal(ui.get("desktop-required").hidden, true);
  assert.equal(ui.get("controls").hidden, false);
  assert.equal(ui.get("editor").hidden, true);
  const [row] = ui.get("list").children;
  assert.deepEqual(row.children[0].children.map(node => node.textContent), [profile.name, profile.model]);
  assert.equal(row.children[1].textContent, "API key saved");
  assert.equal(row.children[2].className, "button secondary small");
  assert.equal(row.children[2].attrs["aria-label"], "Edit Fixture provider");
  ui.edit();
  assert.equal(ui.get("editor").open, true);
  assert.equal(ui.get("advanced").open, false);
  assert.equal(ui.get("key").value, "");
  assert.equal(ui.get("remove").disabled, true);

  ui.document.documentElement.lang = "zh-Hans";
  ui.listeners.get("sci:language")();
  assert.equal(ui.get("list").children[0].children[1].textContent, "密钥已保存");
  assert.match(ui.get("key-status").textContent, /留空将保留/);
  assert.doesNotMatch(JSON.stringify(ui.get("list").children), new RegExp(secret));
});

test("one Save writes profile and key, and a key failure retries on the same profile ID", async () => {
  let rows = [];
  let rejectKey = true;
  const ui = mount(input => {
    if (!input) return rows;
    if (input.action === "save") {
      assert.equal("key" in input, false);
      const result = {...input.profile, id: profile.id, base_url: profile.base_url};
      rows = [{...result, configured: rows[0]?.configured ?? false}];
      return result;
    }
    if (input.action === "set_key") {
      assert.equal(input.id, profile.id);
      assert.equal(input.key, secret);
      assert.equal(input.expected_base_url, profile.base_url);
      if (rejectKey) return {error: "Fixture upstream error " + secret};
      rows[0].configured = true;
      return {ok: true};
    }
    assert.fail("Unexpected action " + input.action);
  });
  await tick();

  assert.equal(ui.get("empty").hidden, false);
  ui.click("new");
  ui.set({name: profile.name, model: profile.model, url: profile.base_url + "/", key: " " + secret + " "});
  await ui.click("save");
  assert.equal(ui.get("empty").hidden, true);
  assert.equal(ui.get("key").value, secret);
  assert.match(ui.get("status").textContent, /connection was saved, but the API key could not be saved/);
  assert.doesNotMatch(ui.get("status").textContent, new RegExp(secret));
  assert.equal(ui.get("url").value, profile.base_url);
  assert.deepEqual(ui.events, ["roundtable:models-changed"]);

  rejectKey = false;
  await ui.click("save");
  assert.equal(ui.get("key").value, "");
  assert.match(ui.get("status").textContent, /Connection and API key saved/);
  assert.deepEqual(ui.calls.map(call => call?.action), [undefined, "save", "set_key", "set_key"]);

  ui.set({name: "Renamed provider", key: " "});
  await ui.click("save");
  assert.deepEqual(ui.calls.filter(Boolean).map(call => call.action), ["save", "set_key", "set_key", "save"]);
  assert.equal(ui.get("list").children[0].children[1].textContent, "API key saved");
});

test("connection tests use a temporary key and Advanced exposes a number validation error", async () => {
  const ui = mount(input => input ? {ok: true} : []);
  await tick();
  ui.click("new");
  ui.click("preset");
  assert.equal(ui.get("url").value, "https://api.deepseek.com");
  ui.set({"max-tokens": "0.5", key: secret});
  await ui.click("test");
  assert.equal(ui.get("advanced").open, true);
  assert.match(ui.get("status").textContent, /integer/);
  assert.equal(ui.calls.filter(Boolean).length, 0);
  ui.set({"max-tokens": "100"});
  await ui.click("test");
  assert.equal(ui.get("key").value, secret);
  assert.match(ui.get("status").textContent, /Connection successful/);
  assert.deepEqual(ui.calls.filter(Boolean), [{
    action: "test",
    profile: {
      id: "", name: "DeepSeek", base_url: "https://api.deepseek.com", model: "deepseek-v4-flash",
      temperature: 0.2, max_tokens: 100, vision: false
    },
    key: secret
  }]);
  assert.equal(ui.get("empty").hidden, false);
});

test("clear and remove require confirmation and Escape after a previous confirmation does not delete anything", async () => {
  const ui = mount(input => input ? {ok: true} : [{...profile, configured: true}]);
  await tick();
  ui.edit();
  ui.click("clear-key");
  assert.equal(ui.get("confirm").open, true);
  await ui.click("cancel");
  assert.equal(ui.calls.filter(Boolean).length, 0);
  ui.click("clear-key");
  await ui.click("confirm-close");
  assert.equal(ui.calls.filter(Boolean).length, 0);
  ui.click("clear-key");
  await ui.click("confirm-action");
  assert.equal(ui.get("clear-key").hidden, true);
  assert.equal(ui.get("remove").disabled, false);
  ui.click("remove");
  await ui.get("confirm").close();
  assert.equal(ui.get("editor").open, true);
  assert.deepEqual(ui.calls.filter(Boolean), [{action: "clear_key", id: profile.id, expected_base_url: profile.base_url}]);
  ui.click("remove");
  await ui.click("confirm-action");
  assert.equal(ui.get("editor").hidden, true);
  assert.equal(ui.get("empty").hidden, false);
  assert.deepEqual(ui.calls.filter(Boolean), [
    {action: "clear_key", id: profile.id, expected_base_url: profile.base_url},
    {action: "remove", id: profile.id}
  ]);
});

test("unknown create outcome requires a reload to avoid a duplicate or attaching a key to an inferred profile", async () => {
  let rows = [];
  const ui = mount(input => {
    if (!input) return rows;
    if (input.action === "save") {
      rows = [profile];
      throw Error("fixture lost response");
    }
    assert.fail("Unexpected action " + input.action);
  });
  await tick();
  ui.click("new");
  ui.set({name: profile.name, url: profile.base_url, model: profile.model, key: secret});
  await ui.click("save");
  assert.equal(ui.get("save").disabled, true);
  assert.equal(ui.get("retry").hidden, false);
  assert.match(ui.get("status").textContent, /Could not confirm/);
  await ui.click("retry");
  assert.equal(ui.get("editor").hidden, true);
  assert.equal(ui.get("key").value, "");
  assert.equal(ui.get("list").children.length, 1);
  assert.deepEqual(ui.calls.filter(Boolean).map(call => call.action), ["save"]);
});

test("stale endpoint conflicts on set and clear require list reload", async () => {
  for (const action of ["set_key", "clear_key"]) {
    let current = {...profile, configured: true};
    const ui = mount(input => {
      if (!input) return [current];
      assert.equal(input.action, action);
      assert.equal(input.expected_base_url, profile.base_url);
      return {error: "Fixture conflict", status: 409};
    });
    await tick();
    ui.edit();
    current = {...current, base_url: "https://different.example.test/v1"};
    if (action === "set_key") {
      ui.set({key: secret});
      await ui.click("save");
    } else {
      ui.click("clear-key");
      await ui.click("confirm-action");
    }
    assert.match(ui.get("status").textContent, /endpoint changed elsewhere/);
    assert.equal(ui.get("save").disabled, true);
    assert.equal(ui.get("retry").hidden, false);
    assert.deepEqual(ui.calls.map(call => call?.action), [undefined, action]);
    await ui.click("retry");
    ui.edit();
    assert.equal(ui.get("url").value, current.base_url);
    assert.equal(ui.get("key").value, "");
  }
});
