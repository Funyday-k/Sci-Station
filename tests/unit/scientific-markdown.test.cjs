"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");
const {assets, styles, dependencies, formulaMarkdown} = require("../smoke/macos/scientific-markdown-wkwebview-smoke.cjs");

test("scientific surfaces share bundled Markdown and the research surface defers math", () => {
  for (const page of ["studio", "lab", "research", "science-tools"]) {
    const html = readFileSync(join(assets, page + ".html"), "utf8");
    assert.equal(html.split("/static/" + styles).length - 1, 1, page + " shared reading styles");
    for (const file of dependencies) {
      if (file.endsWith(".js")) assert.ok(!html.includes("/static/" + file), page + " embeds " + file);
    }
    if (page === "research") assert.ok(!html.includes("/static/research-vendor/katex.min.css"));
    const entry = readFileSync(join(assets, "modules", page, page === "studio" ? "integrations.js" : "entry.js"), "utf8");
    assert.match(entry, /import[^;]*loadMarkdown[^;]*from ["']\.\.\/shared\/scientific-markdown\.js["']/);
    assert.match(entry, page === "research" ? /loadMarkdown\(\{\s*deferMath:\s*true\s*\}\)/ : /loadMarkdown\(\)/);
  }
});

module.exports = {formulaMarkdown};
