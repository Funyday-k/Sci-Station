"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { loadESMInContext } = require("../lib/esm-vm-loader.cjs");

const STATIC_DIR = path.join(__dirname, "../..", "web", "static");

test("AI selections are confined to a workspace, project generation and mode", () => {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key),
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  const {lastSession, rememberSession} = loadESMInContext("modules/ai-session.js", {sessionStorage: storage});
  rememberSession("work", "project", 1, "single", "chat");
  rememberSession("work", "", 0, "roundtable", "global-meeting");
  assert.equal(lastSession("work", "project", 1, "single"), "chat");
  assert.equal(lastSession("work", "project", 2, "single"), "");
  assert.equal(lastSession("other", "project", 1, "single"), "");
  assert.equal(lastSession("work", "project", 1, "roundtable"), "");
  assert.equal(lastSession("work", "", 0, "single"), "");
  rememberSession("work", "project", 1, "single", "");
  assert.equal(lastSession("work", "project", 1, "single"), "");
  assert.equal(lastSession("work", "", 0, "roundtable"), "global-meeting");
});

function makeDomEnv() {
  const created = [];
  function makeNode(tagName) {
    const attrs = new Map();
    const styleProps = new Map();
    const node = {
      tagName: String(tagName || "").toUpperCase(),
      className: "",
      textContent: "",
      value: "",
      hidden: false,
      open: false,
      readOnly: false,
      isConnected: true,
      dataset: {},
      children: [],
      style: {
        setProperty(name, value) {
          styleProps.set(name, value);
        },
        getPropertyValue(name) {
          return styleProps.get(name) || "";
        },
      },
      setAttribute(name, value) {
        attrs.set(name, String(value));
      },
      classList: { toggle() {} },
      addEventListener() {},
      removeAttribute(name) { attrs.delete(name); },
      getAttribute(name) {
        return attrs.get(name) ?? null;
      },
      append(...items) {
        for (const item of items) {
          if (item && item.tagName === "#FRAGMENT") this.children.push(...item.children);
          else this.children.push(item);
        }
      },
      replaceChildren(...items) {
        this.children = [];
        this.append(...items);
      },
      replaceWith(...items) {
        this.replacedWith = items;
      },
      querySelector(selector) {
        const cls = selector.startsWith(".") ? selector.slice(1) : null;
        const queue = [...this.children];
        while (queue.length) {
          const cur = queue.shift();
          if (!cur || typeof cur !== "object") continue;
          if (cls && String(cur.className || "").split(/\s+/).includes(cls)) return cur;
          if (!cls && cur.tagName === selector.toUpperCase()) return cur;
          if (Array.isArray(cur.children)) queue.push(...cur.children);
        }
        return null;
      },
      focus() {
        this.focused = true;
      },
    };
    created.push(node);
    return node;
  }

  const document = {
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    createDocumentFragment: () => makeNode("#FRAGMENT"),
  };
  return { document, window: {}, created, makeNode };
}

function collectText(node) {
  if (!node) return "";
  if (node.nodeType === 3) return node.textContent;
  const own = node.textContent || node.value || "";
  const childText = (node.children || []).map(collectText).join("");
  return own + childText;
}

function collectTags(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tagName) out.push(node.tagName);
  for (const child of node.children || []) collectTags(child, out);
  return out;
}

test("newly extracted shared, reader, lab, research, and studio modules load cleanly via esm-vm-loader", () => {
  const { JSDOC_TYPES_VERSION } = loadESMInContext("modules/shared/types.js", {});
  assert.equal(JSDOC_TYPES_VERSION, 1);

  const { createIdentityService } = loadESMInContext("modules/studio/identity.js", {});
  const idSvc = createIdentityService({
    state: { session: { id: "s1", members: [{ id: "m1", label: "Analyst" }] }, titles: new Map(), titleJobs: new Map(), titleErrors: new Map(), sessions: [] },
    assetFor: () => "",
  });
  assert.equal(idSvc.seatName("m1"), "Analyst");
  assert.equal(idSvc.seatName("user"), "主持人");

  const readerState = loadESMInContext("modules/reader/state.js", {
    URLSearchParams,
    location: { search: "?paper=p1&project=proj1" },
    window: {},
    document: { getElementById: () => null },
  });
  assert.equal(readerState.paperID, "p1");
  assert.equal(readerState.projectID, "proj1");

  const labTools = loadESMInContext("modules/lab/tools.js", {});
  assert.equal(typeof labTools.mount, "function");

  const labArtifacts = loadESMInContext("modules/lab/artifacts.js", {});
  assert.equal(typeof labArtifacts.projectRows, "function");
  assert.equal(typeof labArtifacts.render, "function");

  const { createFormHelpers } = loadESMInContext("modules/research/form-helpers.js", {});
  assert.equal(typeof createFormHelpers, "function");
});

test("studio and research ESM DOM helpers treat untrusted XSS strings as literal text", () => {
  const payload = `<img src=x onerror="alert(1)"><script>alert(2)</script>`;
  const env = makeDomEnv();
  const sandbox = vm.createContext({ window: env.window, document: env.document });

  const studioDom = loadESMInContext("modules/studio/dom.js", sandbox);
  const studioDiff = loadESMInContext("modules/studio/diff.js", sandbox);
  const researchDom = loadESMInContext("modules/research/dom.js", sandbox);
  const researchWiki = loadESMInContext("modules/research/wiki.js", sandbox);
  const researchFiles = loadESMInContext("modules/research/files.js", sandbox);

  const turnArticle = studioDom.buildTurnMessageArticle({
    speaker: { label: payload, model: payload, asset: "" },
    showModel: true,
    turn: { status: "done", text: "ok", started_at: "2026-01-01T00:00:00Z" },
    progress: payload,
  });
  assert.ok(collectText(turnArticle).includes(payload));
  assert.equal(collectTags(turnArticle).includes("SCRIPT"), false);
  assert.equal(collectTags(turnArticle).includes("IMG"), false);

  const diffHost = env.makeNode("pre");
  studioDiff.renderDiffContent(diffHost, { diff: `@@ -1 +1 @@\n+${payload}` });
  assert.ok(collectText(diffHost).includes(payload));
  assert.equal(collectTags(diffHost).includes("SCRIPT"), false);

  const chipHost = env.makeNode("span");
  researchDom.renderTaskTagChip(chipHost, payload, { color: "#112233", textColor: "#ffffff" });
  assert.equal(chipHost.children[0].textContent, payload);
  assert.equal(chipHost.children[0].style.getPropertyValue("--task-label-bg"), "#112233");

  const conflictHost = env.makeNode("div");
  researchWiki.renderNoteConflict(
    conflictHost,
    { revision: 4, aliases: [payload], tags: [payload], body: payload },
    payload,
    () => {},
  );
  assert.ok(collectText(conflictHost).includes(payload));
  assert.equal(collectTags(conflictHost).includes("SCRIPT"), false);

  const box = env.makeNode("p");
  researchFiles.renderProjectFilesList(box, { folder: "secondary", files: [payload], copy: (_zh, en) => en });
  assert.equal(box.children.length, 2);
  assert.equal(box.children[0].dataset.folder, "secondary");
  assert.equal(box.children[1].children[0].dataset.folder, "secondary");
  assert.ok(collectText(box.children[1]).includes(payload));
  assert.equal(collectTags(box).includes("SCRIPT"), false);
});

test("a new Roundtable renders its first seat and neutral model icon", () => {
  const {window, document, makeNode} = makeDomEnv();
  const controls = new Map(["room", "scroll", "workspace", "pan", "left", "right"].map(id => ["seating-" + id, makeNode("div")]));
  const props = makeNode("g"), people = makeNode("g");
  const root = controls.get("seating-room");
  root.querySelectorAll = () => [];
  root.querySelector = selector => selector === ".table-objects" ? props : people;
  document.getElementById = id => controls.get(id);
  const icons = {iconNode: name => makeNode(`svg-${name}`)};
  const {RoundtableSeating} = loadESMInContext("modules/studio/seating-plan.js", {
    window, document, ResizeObserver:class { observe() {} }, requestAnimationFrame:() => 1, cancelAnimationFrame() {},
  }, {mocks: {"modules/shared/ui-icons.js": {RoundtableIcons: icons}}});
  const member = {model:"fixture/unknown", label:"Researcher <A>"};
  const plan = RoundtableSeating.mount(() => "");
  plan.render([member], new Map());
  assert.equal(people.children.length, 1);
  assert.equal(people.children[0].querySelector("title").textContent, "首席 · Researcher <A>");
  assert.ok(people.children[0].querySelector("svg-model"));
});

test("linked materials keep workspace paths as text and preserve preview and native actions", async () => {
  const {window, document, makeNode} = makeDomEnv();
  const name = "code/notes <sample>.py";
  let dialogContent;
  const calls = [];
  function el(tag, attrs, ...children) {
    const node = makeNode(tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    node.append(...children.flat(Infinity).map(item => typeof item === "string" ? document.createTextNode(item) : item));
    return node;
  }
  const ui = {
    state:{project:{id:"project"}}, enc:encodeURIComponent, el,
    fragment:(...items) => el("#fragment", {}, items), bytes:() => "16 B", projectPath:path => "projects/project/" + path,
    $:id => {
      const nodes = [dialogContent];
      while (nodes.length) {
        const node = nodes.pop();
        if (node.getAttribute?.("id") === id) return node;
        nodes.push(...(node.children || []));
      }
    },
    button:(title, action, {id} = {}) => el("button", {"data-action":action, "data-id":id || ""}, title),
    dialog:(_title, content) => { dialogContent = content; },
    request:async (path, options) => {
      if (options) { calls.push(options.body); return {performed:true}; }
      return path.endsWith("view=materials") ? [{path:name, kind:"python", size:16}] : {native:true};
    },
  };
  const {mountMaterials} = loadESMInContext("modules/research/materials.js", {window, document,
    fetch:async () => ({ok:true, text:async () => "print('<example>')"})});
  mountMaterials(ui);
  await ui.linkedMaterialsAction("linked-materials");
  const items = dialogContent.replacedWith;
  const fileButton = items.find(item => item.getAttribute("class") === "list").children[0];
  assert.equal(fileButton.getAttribute("data-action"), "preview-linked-material");
  assert.equal(fileButton.getAttribute("data-id"), name);
  assert.equal(collectText(fileButton), name);
  await ui.linkedMaterialsAction(fileButton.getAttribute("data-action"), fileButton.getAttribute("data-id"));
  assert.ok(collectText(dialogContent).includes(name));
  assert.ok(collectText(dialogContent).includes("print('<example>')"));
  assert.ok(!collectTags(dialogContent).includes("EXAMPLE"));
  await ui.linkedMaterialsAction("material-native", "reveal");
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{project:"project", action:"reveal", path:name, runtime:"system"}]);
});

test("only the reviewed built-in SVG illustrations use HTML sinks", () => {
  const illustrations = new Map([
    ["modules/studio/seating-plan.js", ["figure.innerHTML =", "root.innerHTML = artwork;"]],
    ["modules/studio/studio-setup.js", ["art.innerHTML ="]],
  ]);
  const sinkRe = /\.\s*(?:innerHTML|outerHTML|insertAdjacentHTML)\b|\[\s*['"](?:innerHTML|outerHTML|insertAdjacentHTML)['"]\s*\]/;
  const missing = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "research-vendor") continue;
        walk(full);
      } else if (entry.name.endsWith(".js")) {
        const lines = fs.readFileSync(full, "utf8").split("\n");
        lines.forEach((line, idx) => {
          const trimmed = line.trim();
          if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
          if (!sinkRe.test(line)) return;
          const prev = lines.slice(Math.max(0, idx - 3), idx + 1).join("\n");
          const file = path.relative(STATIC_DIR, full).split(path.sep).join("/");
          if (!illustrations.get(file)?.some(prefix => trimmed.startsWith(prefix)) || !prev.includes("html-sink:")) {
            missing.push(`${path.relative(STATIC_DIR, full)}:${idx + 1}`);
          }
        });
      }
    }
  }

  walk(STATIC_DIR);
  assert.deepEqual(missing, [], `Unjustified HTML sinks found: ${missing.join(", ")}`);
});
