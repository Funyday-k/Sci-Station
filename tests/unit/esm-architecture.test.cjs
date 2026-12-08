"use strict";

const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const staticDir = path.join(__dirname, "../../web/static");
const read = rel => fs.readFileSync(path.join(staticDir, rel), "utf8");

function filesIn(dir = "") {
  return fs.readdirSync(path.join(staticDir, dir), {withFileTypes: true}).flatMap(entry => {
    const name = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return name === "research-vendor" ? [] : filesIn(name);
    return name;
  });
}

const files = filesIn();
const modules = files.filter(name => name.startsWith("modules/") && name.endsWith(".js"));

test("every surface declares its native entry and only the shell loads a pre-paint script", () => {
  const entries = {
    "api.html": "api",
    "lab.html": "lab",
    "prompts.html": "prompts",
    "reader.html": "reader",
    "research.html": "research",
    "science-tools.html": "science-tools",
    "session-transcript.html": null,
    "settings.html": "settings",
    "studio.html": "studio",
    "ui-kit.html": "ui-kit",
    "workspace-shell.html": "shell",
    "workspace-welcome.html": "welcome",
  };
  assert.deepEqual(files.filter(name => !name.includes("/") && name.endsWith(".html")).sort(),
    Object.keys(entries).sort(), "Record the expected entry for every browser surface");
  for (const [name, surface] of Object.entries(entries)) {
    const html = read(name);
    const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].map(([, attrs]) => {
      const attribute = key => attrs.match(new RegExp(`\\b${key}\\s*=\\s*(["'])(.*?)\\1`, "i"))?.[2];
      return [attribute("type") || "classic", attribute("src")];
    });
    const expected = [];
    if (name === "workspace-shell.html") {
      expected.push(["classic", "/static/theme-bootstrap.js"]);
      assert.match(html, /{{\s*template "head" \.\s*}}/);
      assert.match(html, /<script\s+src="\/static\/theme-bootstrap\.js"\s*>/,
        "Appearance must run synchronously before painting the shared shell");
    }
    if (surface) expected.push(["module", `/static/modules/${surface}/entry.js`]);
    else assert.match(html, /{{\s*define "head"\s*}}/, `${name} inherits the shell entry`);
    assert.deepEqual(scripts, expected, name);
    for (const [, url] of expected) assert.ok(files.includes(url.slice("/static/".length)), `${name}: ${url}`);
  }
  for (const name of files.filter(file => file.startsWith("partials/") && file.endsWith(".html"))) {
    assert.doesNotMatch(read(name), /<script\b/i, name);
  }
});

test("all first-party JavaScript lives in modules except the shell theme bootstrap", () => {
  assert.deepEqual(files.filter(name => name.endsWith(".js") && !name.startsWith("modules/")),
    ["theme-bootstrap.js"]);
});

test("all native module imports and lazy module destinations resolve", () => {
  const result = spawnSync(process.execPath, ["--experimental-vm-modules", path.join(__dirname, "../lib/link-esm.cjs"),
    ...modules.map(name => name.slice("modules/".length))], {encoding: "utf8"});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

test("every ES module has fewer than 800 lines", () => {
  const oversized = [];
  for (const name of modules) {
    const source = read(name).replace(/\r?\n$/, "");
    const count = source.split("\n").length;
    if (count >= 800) oversized.push(`${name}: ${count}`);
  }
  assert.deepEqual(oversized, []);
});

test("first-party scripts use only browser APIs, Markdown vendors and documented native window seams", () => {
  const browserProperties = new Set([
    "ClipboardItem", "addEventListener", "alert", "chrome", "clearTimeout", "confirm", "crypto",
    "dispatchEvent", "getSelection", "matchMedia", "navigator", "removeEventListener", "scrollTo",
    "setTimeout", "top", "visualViewport", "window",
  ]);
  const moduleReads = {
    DOMPurify: "modules/shared/scientific-markdown.js",
    marked: "modules/shared/scientific-markdown.js",
    katex: "modules/shared/scientific-markdown.js",
  };
  const nativeReads = new Set(["sciStationCredentialSession", "sciStationConnectorSession",
    "sciStationConnectorReview", "sciStationCLIEditSession"]);
  const nativeMenu = new Set(["modules/shell/workspace-nav.js", "modules/shell/workspace-setup.js"]);
  const errors = [];
  for (const name of [...modules, "theme-bootstrap.js"]) {
    const lines = read(name).split("\n");
    lines.forEach((line, index) => {
      if (/^\s*(?:\/\/|\*|\/\*)/.test(line)) return;
      const member = /\b(?:window|globalThis)\s*(?:\??\.\s*([\w$]+)|(?:\?\.)?\s*\[\s*(['"])([^'"]+)\2\s*\])/g;
      for (const match of line.matchAll(member)) {
        const property = match[1] || match[3];
        const tail = line.slice(match.index + match[0].length);
        const write = /^\s*(?:=(?!=|>)|[+*/%-]=|\?\?=|&&=|\|\|=)/.test(tail);
        const allowed = property === "SciStationNav" && nativeMenu.has(name) ||
          !write && (browserProperties.has(property) || nativeReads.has(property) || moduleReads[property] === name);
        if (!allowed) errors.push(`${name}:${index + 1}: ${match[0]}`);
      }
      if (/\b(?:Object\.(?:assign|definePropert(?:y|ies))|Reflect\.set)\(\s*(?:globalThis|window)\b/.test(line) ||
          /\b(?:globalThis|window)\s*\[\s*[^'"\s]/.test(line)) {
        errors.push(`${name}:${index + 1}: dynamic window properties`);
      }
    });
  }
  assert.deepEqual(errors, []);
});
