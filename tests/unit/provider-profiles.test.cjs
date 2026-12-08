"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {mount, saved, snapshot, turn} = require("./provider-profiles-ui.test.cjs");

const secret = "fixture-write-only-value";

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
