"use strict";

const assert = require("node:assert/strict");
const {eventually, externalMagpieModel, listen} = require("./workstation-workflow-smoke.cjs");

const models = [
  {id:"codex/gpt-5.4", name:"GPT-5.4", route:"Codex CLI"},
  {id:"openrouter/gpt-5.4", name:"GPT-5.4", route:"OpenRouter"},
  {id:"anthropic/claude-sonnet-4-6", name:"Claude Sonnet 4.6", route:"Anthropic API"},
  {id:"google/gemini-3.1-pro", name:"Gemini 3.1 Pro", route:"Google API"},
  {id:"deepseek/deepseek-chat", name:"DeepSeek Chat", route:"DeepSeek API"},
];
const [codex, openRouter, claude] = models;
const popup = "[data-model-picker]";
const search = popup + ' input[type="search"]';
const category = popup + " nav button";
const modelId = model => externalMagpieModel(model.id);
const choice = model => popup + ' [data-model-choice="' + modelId(model) + '"]';
const star = model => popup + ' [data-model-star="' + modelId(model) + '"]';

async function pickerGateway() {
  const catalog = models.map(model => ({
    id:model.id, display_name:model.name, owned_by:model.route,
    kind:"chat", input_modalities:["text"], native_endpoints:["/v1/chat/completions"],
  }));
  const unexpected = [];
  const server = await listen((request, response) => {
    const allowed = request.method === "GET" && request.url === "/v1/models" &&
      request.headers.authorization === "Bearer magpie-sci-station";
    if (!allowed) unexpected.push(request.method + " " + request.url);
    response.writeHead(allowed ? 200 : 400, {"Content-Type":"application/json", "Cache-Control":"no-store"});
    response.end(JSON.stringify(allowed ? {data:catalog} : {error:"Only the fixture catalog is available."}));
  });
  return {server, port:server.address().port, unexpected};
}

// Use the native setter so React sees a value change when WKWebView emits input.
function inputValue({selector, value}) {
  const input = document.querySelector(selector);
  input.focus();
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set.call(input, value);
  input.dispatchEvent(new InputEvent("input", {bubbles:true, inputType:"insertText"}));
}

async function popupLayout({popup, search, modelChoice, modelStar}) {
  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const root = document.querySelector(popup);
  const nav = root.querySelector("nav");
  const row = document.querySelector(modelChoice);
  const results = row.closest('[role="group"]');
  const button = document.querySelector(modelStar);
  const image = Array.from(nav.querySelectorAll("button")).find(b => b.textContent === "DeepSeek")?.querySelector("img");
  if (image) await image.decode();
  const box = element => element.getBoundingClientRect().toJSON();
  const controls = [document.querySelector(search), ...Array.from(nav.querySelectorAll("button")).slice(0, 2), row, button];
  const covered = controls.filter(control => {
    const {left, top, width, height} = box(control);
    return !control.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  }).map(control => control.getAttribute("aria-label") || control.textContent.trim());
  return {
    panel:box(root.closest('[role="dialog"]') || root), nav:box(nav), results:box(results),
    search:box(controls[0]), choice:box(row), star:box(button), covered,
    sameRow:row.nextElementSibling === button, logoWidth:image?.naturalWidth ?? 0,
    navOverflow:nav.scrollWidth - nav.clientWidth,
    resultsOverflow:results.scrollWidth - results.clientWidth,
  };
}

function verifyLayout(layout, viewport) {
  const {panel, nav, results, search, choice, star, covered} = layout;
  const within = (inner, outer) => inner.width > 1 && inner.height > 1 &&
    inner.left >= outer.left - 1 && inner.right <= outer.right + 1 &&
    inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
  assert.ok(within(panel, {left:0, top:0, right:viewport.width, bottom:viewport.height}), "Popup fits the native viewport");
  assert.ok([nav, results, search].every(item => within(item, panel)), "Search and both columns fit inside the popup");
  assert.ok(nav.right <= results.left + 1 && Math.abs(nav.top - results.top) <= 1, "Categories sit to the left of the model results");
  assert.ok(within(choice, results) && within(star, results) && choice.right <= star.left + 1 && layout.sameRow,
    "The model choice and its independent star sit side by side inside the results");
  assert.ok(layout.navOverflow <= 1 && layout.resultsOverflow <= 1, "Neither picker column overflows horizontally");
  assert.ok(layout.logoWidth > 0, "Bundled provider artwork decodes locally");
  assert.deepEqual(covered, [], "Search and visible model controls are reachable");
}

async function exercisePicker({app, browser, gateway}, step, record, checkTarget) {
  const {ui} = browser;
  const en = step.locale.name === "en";
  const trigger = '[role="combobox"][aria-label="' + (en ? "Select model" : "选择模型") + '"]';
  const composer = 'textarea[aria-label="' + (en ? "Ask AI" : "向 AI 提问") + '"]';
  const all = en ? "All models" : "全部模型";
  const favorites = en ? "Favorites" : "收藏";
  const draft = "Synthetic picker smoke draft";
  const enabled = ':not(:disabled):not([aria-disabled="true"])';
  const selected = '[aria-pressed="true"]';
  const unselected = '[aria-pressed="false"]';

  const click = async (selector, text = "") => {
    await ui.visible(selector, text);
    await checkTarget(selector, text);
    await ui.click(selector, text);
  };
  const open = async () => {
    await click(trigger + enabled);
    await ui.visible(search);
  };
  const closed = () => eventually(() => ui.evaluate(selector => !document.querySelector(selector), popup), "model picker closes");
  async function expectRows(expected) {
    const ids = expected.map(modelId).sort();
    await eventually(() => ui.evaluate(({popup, ids}) => {
      const actual = Array.from(document.querySelectorAll(popup + " [data-model-choice]"))
        .map(item => item.dataset.modelChoice).sort();
      return JSON.stringify(actual) === JSON.stringify(ids);
    }, {popup, ids}), "model rows: " + ids.join(", "));
  }
  async function expectFavorites(expected) {
    const reply = await fetch(app.origin + "/api/studio/model-favorites", {
      headers:{"X-Sci-Station":"1"}, cache:"no-store", signal:AbortSignal.timeout(10000),
    });
    assert.equal(reply.status, 200, "Workspace favorites can be read by the trusted app");
    assert.deepEqual((await reply.json()).model_ids, expected.map(modelId), "Workspace stores the full model route");
  }
  const setInput = (selector, value) => ui.evaluate(inputValue, {selector, value});
  async function inspectMenu(_layout, entry) {
    const measured = await ui.evaluate(popupLayout, {popup, search, modelChoice:choice(codex), modelStar:star(codex)});
    entry.picker = measured;
    verifyLayout(measured, step.viewport);
  }

  await expectFavorites([]);
  await ui.navigate(app.origin + "/lab");
  await open();
  await ui.visible(category + selected, all);
  await expectRows(models);
  await record("model-picker", inspectMenu);
  await click(category, "Anthropic");
  await ui.visible(category + selected, "Anthropic");
  await expectRows([claude]);
  await click(category, "OpenAI");
  await ui.visible(category + selected, "OpenAI");
  await expectRows([codex, openRouter]);
  await ui.visible(choice(codex), codex.route);
  await ui.visible(choice(openRouter), openRouter.route);
  await click(choice(codex));
  await closed();
  await ui.visible(trigger, codex.route);

  await setInput(composer, draft);
  await open();
  await click(category, favorites);
  await ui.visible(popup + " [role=status]", en ? "No favorites available" : "暂无可用收藏");
  await expectRows([]);
  await click(category, all);
  await click(star(openRouter) + enabled + unselected);
  await ui.visible(star(openRouter) + selected);
  await ui.visible(star(codex) + unselected);
  await ui.visible(choice(codex) + selected);
  await ui.visible(choice(openRouter) + unselected);
  assert.equal((await ui.visible(composer)).value, draft, "Favoriting leaves the draft and selected route alone");
  await expectFavorites([openRouter]);

  await setInput(search, "OpenRouter GPT-5.4");
  await expectRows([openRouter]);
  await setInput(search, "missing-model-fixture");
  await ui.visible(popup + " [role=status]", en ? "No matching models" : "未找到匹配模型");
  await expectRows([]);
  await ui.evaluate(selector => {
    const search = document.querySelector(selector);
    search.focus();
    search.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true, cancelable:true}));
  }, search);
  await closed();
  await ui.visible(trigger, codex.route);
  assert.equal((await ui.visible(composer)).value, draft, "Dismissing search leaves the draft alone");
  await open();
  await click(category, favorites);
  await expectRows([openRouter]);
  await ui.visible(star(openRouter) + selected);
  await click(choice(openRouter));
  await closed();
  await ui.visible(trigger, openRouter.route);

  await ui.navigate(app.origin + "/lab");
  await open();
  await click(category, favorites);
  await expectRows([openRouter]);
  await click(star(openRouter) + enabled + selected);
  await ui.visible(popup + " [role=status]", en ? "No favorites available" : "暂无可用收藏");
  await expectRows([]);
  await expectFavorites([]);
  assert.deepEqual(gateway.unexpected, [], "The picker uses the catalog and never starts a model request");
  await click(trigger);
  await closed();
}

module.exports = {exercisePicker, pickerGateway};
