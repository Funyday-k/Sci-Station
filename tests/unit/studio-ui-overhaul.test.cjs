"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {readStylesheet} = require("../lib/read-stylesheet.cjs");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");
const {createTestDocument} = require("../lib/research-dom-fixture.cjs");

const read = name => {
  const file = path.join(__dirname, "../../web/static", name);
  return file.endsWith(".css") ? readStylesheet(file) : fs.readFileSync(file, "utf8");
};
const load = (name, context = {}) => loadESMInContext("modules/studio/" + name + ".js", context);

test("setup lifts topic, method, roster and confirmation out of the optional disclosure", () => {
  const layout = read("modules/studio/phase-layout.js");
  const html = read("studio.html");
  const css = read("studio-setup.css");
  assert.match(layout, /column\.append\(topic, method, seats, footer\)/);
  assert.match(layout, /footer\.append\(extra, submit\)/);
  assert.match(layout, /modes\.append\(\$\("create-continuous"\), advanced\)/);
  assert.match(layout, /method\.append\(modes\)/);
  assert.match(layout, /seats\.querySelector\("\.setup-section-heading"\)\.after\(emptyModels\)/);
  assert.match(html, /id="setup-empty-models"[^>]*hidden>[\s\S]*?当前未配置可用模型，请先添加直连模型或链接 Magpie 后启动圆桌[\s\S]*?href="\/settings\?section=models"/);
  assert.match(layout, /\$\("chosen-members"\)\.classList\.add\("studio-seat-grid"\)/);
  assert.match(css, /#seats-section \.studio-seat-grid\s*\{[^}]*repeat\(var\(--seat-columns\), minmax\(0, 1fr\)\)/);
  assert.match(css, /--seat-columns: 3/);
  assert.match(css, /@container \(max-width: 660px\)\s*\{\s*#seats-section \{ --seat-columns: 2/);
});

test("room toolbar uses the shared SVGs, one row, and a trigger-anchored settings menu", () => {
  const layout = read("modules/studio/phase-layout.js");
  const html = read("studio.html");
  assert.match(layout, /setIcon\(files, "paperclip"\)/);
  assert.match(layout, /setIcon\(plugins, "pluginsGrid"\)/);
  assert.match(html, /id="meeting-actions-toggle"[^>]*data-en-aria-label="[^"]+"[^>]*><svg[^>]*data-ui-icon="more"/);
  assert.match(html, /id="meeting-actions-panel" class="menu"/);
  assert.match(layout, /\$\("meeting-actions-panel"\)\.prepend\(\$\("participants-toggle"\), \$\("participants-panel"\), \$\("round-settings"\)\)/);
  assert.match(read("studio-room.css"), /#run-form \.composer-bottom, #run-form \.composer-actions \{ flex-wrap: nowrap/);
  assert.match(read("modules/studio/composer.js"), /panel\.className = "roundtable-commands menu"/);
  assert.match(read("modules/studio/meeting-actions.js"), /const trigger = toggle\.getBoundingClientRect\(\)/);
});

test("opening a composer menu only offers actions, selecting an item invokes its own tool", () => {
  const document = createTestDocument();
  const controls = new Map(), menus = new Map(), calls = [];
  const $ = id => {
    if (!controls.has(id)) controls.set(id, document.createElement("button"));
    return controls.get(id);
  };
  const {mountRoomCommands} = load("composer", {document});
  $("plugin-tools-open").click = () => calls.push("plugins");
  $("files-toggle").click = () => calls.push("changes");
  const mounted = mountRoomCommands({
    $, materials: {pick: kind => calls.push(kind)}, mention: {open: () => calls.push("mention")},
    mountMenu({root, button, commands}) {
      assert.equal(root, $("run-form"));
      menus.set(button, commands);
      return {close: () => calls.push("close")};
    },
  });
  $("files-toggle").hidden = true;
  const files = menus.get($("run-commands"));
  const plugins = menus.get($("run-plugins"));
  assert.deepEqual(Array.from(files(), option => option.label), ["添加文件", "添加图片"]);
  assert.deepEqual(Array.from(plugins(), option => option.label), ["插件工具"]);
  assert.deepEqual(calls, []);
  files()[0].run();
  $("files-toggle").hidden = false;
  files().at(-1).run();
  plugins()[0].run();
  mounted.close();
  assert.deepEqual(calls, ["file", "changes", "plugins", "close", "close"]);
});

test("room sending and budget continuation require an available catalog", async () => {
  const {executeRoundRun} = load("session-flow");
  const {createRoundsController} = load("rounds");
  const state = {session: {status: "ready"}};
  const elements = {"run-empty-models": {}, "run-submit": {}};
  const deps = {state, $: id => elements[id], getRunMaterials: () => ({busy: () => false, failed: () => false})};
  const rounds = createRoundsController(deps);
  for (const status of ["loading", "empty", "failed", "ready"]) {
    state.catalogStatus = status;
    rounds.paintRunSubmit();
    assert.equal(elements["run-empty-models"].hidden, status !== "empty");
    assert.equal(elements["run-submit"].disabled, status !== "ready");
    if (status !== "ready") {
      const api = () => assert.fail("unavailable catalog reached the session API");
      await executeRoundRun({...deps, api});
      await executeRoundRun({...deps, api}, {resumeBudget: true});
    }
  }
  assert.match(read("studio.html"), /id="run-empty-models"[^>]*>[\s\S]*?href="\/settings\?section=models"/);
});

test("history keeps project color and mode badge inside scoped roundtable cards", () => {
  const document = createTestDocument();
  const history = document.createElement("nav");
  const project = {id: "project-a", name: "长项目".repeat(25), colorHex: "#1287ac"};
  const state = {
    selected: "meeting", activeProject: project.id, titleJobs: new Map(),
    sessions: [
      {id: "meeting", conversation_mode: "roundtable", project_id: project.id},
      {id: "elsewhere", conversation_mode: "roundtable"},
      {id: "chat", conversation_mode: "single", project_id: project.id},
    ],
  };
  const {createHistoryController} = load("history", {document});
  const controller = createHistoryController({
    $: () => history, state, getProjects: () => ({available: () => [project]}),
    identity: {sessionTitle: item => item.id},
  });
  controller.renderHistory();
  assert.equal(history.children.length, 1);
  const [button, more] = history.firstElementChild.children;
  const [title, tag, badge] = button.children;
  assert.equal(title.textContent, "meeting");
  assert.equal(tag.textContent, project.name);
  assert.equal(tag.style.getPropertyValue("--project-color"), "#1287AC");
  assert.equal(badge.textContent, "圆桌");
  assert.ok(badge.classList.contains("studio-history-mode"));
  assert.ok(more.dataset.enAriaLabel);
  state.activeProject = "@global";
  controller.renderHistory();
  assert.equal(history.firstElementChild.firstElementChild.children[1].textContent, "通用讨论");
  const css = read("studio.css");
  assert.match(css, /#studio-session-sidebar \.history-item\s*\{[^}]*minmax\(0, 1fr\) max-content/);
  assert.match(css, /border-inline-start: 3px solid var\(--project-color\)/);
  assert.match(read("workspace-shell.html"), /id="workspace-session-sidebar"[^>]*hidden inert/);
});
