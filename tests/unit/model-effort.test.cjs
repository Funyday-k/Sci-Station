"use strict";
const assert = require("node:assert/strict");
const {test} = require("node:test");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");

test("reasoning slider maps indexes to advertised model values when models change", () => {
  const events = {}, window = {addEventListener() {}};
  const input = {
    id:"effort", dataset:{},
    addEventListener(name, fn) { events[name] = fn; },
    setAttribute(key, value) { this[key] = value; }
  };
  const output = {setAttribute(key, value) { this[key] = value; }};
  const {SciModelEffort} = loadESMInContext("modules/shared/model-effort.js", {window});
  const changes = [];
  const control = SciModelEffort.bind(input, output, value => changes.push(value));
  assert.equal(control.value, "");
  assert.equal(input.disabled, true);
  assert.equal(output.for, "effort");
  assert.equal(control.setOptions(["high", "auto", "low", "high"], "high"), "high");
  assert.equal(input.max, "2");
  assert.equal(input.value, "2");
  input.value = "1";
  events.input();
  assert.deepEqual(changes, ["low"]);
  assert.equal(input["aria-valuetext"], "低");
  assert.equal(control.setOptions(["medium"], "low"), "medium");
  assert.equal(input.disabled, true);
  assert.deepEqual(changes, ["low"]);
  control.setDisabled(true);
  control.setOptions(["auto","high"], "");
  assert.equal(input.disabled, true);
  control.setDisabled(false);
  assert.equal(input.disabled, false);
  assert.equal(control.setOptions(["vendor-tier"], "high"), "vendor-tier");
  assert.equal(output.textContent, "vendor-tier");
});

test("model picker groups models by provider and badges reflect only advertised capabilities", () => {
  const document = {
    createElement(tag) {
      return {tag, children: [], append(...nodes) { this.children.push(...nodes); }};
    },
  };
  const Option = function(label, value) { Object.assign(this, {label, value}); };
  const {modelOptions, modelCapabilityBadges} = loadESMInContext(
    "modules/shared/model-catalog.js", {document, Option}, {mocks: {
      "modules/shared/interface-language.js": {SciStationI18n: {text: (_, en) => en}},
    }},
  );
  const vision = {id: "chat", label: "Team · Chat", source: "openai",
    input_modalities: ["text", "image"], efforts: ["high", "auto", "low", "high", "vendor-tier"]};
  const textOnly = {id: "local", label: "Local", source: "ollama",
    input_modalities: ["text"], efforts: ["auto"]};
  const variant = {id: "chat-2", source: "openai"};
  const [openAI, ollama] = modelOptions([vision, textOnly, variant]);
  assert.deepEqual([openAI.tag, openAI.label, ollama.label], ["optgroup", "OpenAI", "Ollama"]);
  assert.deepEqual(openAI.children.map(({label, value}) => [label, value]), [["Team · Chat", "chat"], ["chat-2", "chat-2"]]);
  assert.deepEqual(ollama.children.map(({value}) => value), ["local"]);
  assert.deepEqual(Array.from(modelCapabilityBadges(vision), badge => [badge.className, badge.textContent]), [
    ["badge", "Vision"],
    ["badge", "Effort: Low, High, vendor-tier"],
  ]);
  assert.equal(modelCapabilityBadges(textOnly).length, 0);
  assert.equal(modelCapabilityBadges(variant).length, 0);
});
