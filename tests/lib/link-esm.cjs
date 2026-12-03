"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Executed in a child with --experimental-vm-modules. Link without evaluating
// the entries: their top-level effects belong to a real browser or DOM fixture.
const root = path.resolve(__dirname, "../../web/static/modules");
const modules = new Map();
for (const relativePath of process.argv.slice(2)) {
  const filename = path.join(root, relativePath);
  const source = fs.readFileSync(filename, "utf8");
  modules.set(filename, new vm.SourceTextModule(source, {identifier: filename}));
}

function resolve(specifier, parent) {
  assert.match(specifier, /^\.{1,2}\//, `Use a relative ESM import in ${parent.identifier}: ${specifier}`);
  const filename = path.resolve(path.dirname(parent.identifier), specifier);
  assert.ok(modules.has(filename), `Missing module ${specifier} referenced by ${parent.identifier}`);
  return modules.get(filename);
}

async function link() {
  for (const [filename, module] of modules) {
    if (module.status === "unlinked") await module.link(resolve);
    // Native static linking excludes import() and the worker's independent realm.
    const source = fs.readFileSync(filename, "utf8");
    const targets = /\b(?:import\s*\(|new\s+Worker\(\s*new\s+URL\()\s*["']([^"']+)["']/g;
    for (const match of source.matchAll(targets)) resolve(match[1], module);
  }
}

link().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
