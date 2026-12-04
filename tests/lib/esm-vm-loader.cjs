"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {fileURLToPath, pathToFileURL} = require("node:url");

const STATIC_ROOT = path.join(__dirname, "..", "..", "web", "static");
const moduleCaches = new WeakMap();

function bindings(list) {
  return list.split(",").map(part => part.trim()).filter(Boolean).map(part => {
    const [name, alias = name] = part.split(/\s+as\s+/);
    return {name, alias};
  });
}

function dependencyURL(specifier, parentURL) {
  const value = String(specifier);
  if (value.startsWith("/static/")) {
    return new URL(value.slice("/static/".length), pathToFileURL(STATIC_ROOT + path.sep)).href;
  }
  return new URL(value, parentURL).href;
}

// The behavior suites have synchronous DOM fixtures. Execute the project's named
// module syntax in their VM realm. The architecture suite also links the original,
// untransformed sources with Node's native ESM linker.
function loadModule(url, context, cache) {
  if (cache.has(url)) return cache.get(url);
  const filename = fileURLToPath(url);
  const source = fs.readFileSync(filename, "utf8");
  const imports = [];
  const exported = new Map();
  const importedScope = Object.create(null);
  const namespace = Object.create(null);

  let body = source.replace(
    /^[ \t]*import\s+(?:\{([^}]*)\}\s*from\s*)?["']([^"'\n]+)["'][ \t]*;?/gm,
    (_, list, specifier) => {
      const dep = {url: dependencyURL(specifier, url), bindings: bindings(list || "")};
      imports.push(dep);
      for (const {name, alias} of dep.bindings) {
        Object.defineProperty(importedScope, alias, {get: () => cache.get(dep.url)[name]});
      }
      return "";
    },
  );
  body = body.replace(/^[ \t]*export\s+((?:async\s+)?function|class|const|let|var)\s+([\w$]+)/gm,
    (_, kind, name) => {
      exported.set(name, name);
      return `${kind} ${name}`;
    });
  body = body.replace(/^[ \t]*export\s*\{([^}]*)\}[ \t]*;?/gm, (_, list) => {
    for (const {name, alias} of bindings(list)) exported.set(alias, name);
    return "";
  });
  body = body.replace(/\bimport\.meta\.url\b/g, "__moduleURL")
    .replace(/\bimport\s*\(/g, "__importModule(");

  // Define live getters before loading dependencies, including modules in a cycle.
  const getters = [...exported].map(([name, local]) =>
    `Object.defineProperty(__exports, ${JSON.stringify(name)}, {enumerable:true, get:() => ${local}});`);
  const evaluate = vm.compileFunction(
    ['"use strict";', ...getters, "__link();", body].join("\n"),
    ["__exports", "__link", "__importModule", "__moduleURL"],
    {filename, parsingContext: context, contextExtensions: [importedScope]},
  );
  const link = () => {
    for (const dep of imports) {
      const imported = loadModule(dep.url, context, cache);
      for (const {name} of dep.bindings) {
        if (!Object.hasOwn(imported, name)) {
          throw new SyntaxError(`${dep.url} does not export ${name} (imported by ${filename})`);
        }
      }
    }
  };
  const importModule = specifier => Promise.resolve().then(() =>
    loadModule(dependencyURL(specifier, url), context, cache));
  cache.set(url, namespace);
  try {
    evaluate(namespace, link, importModule, url);
    return namespace;
  } catch (error) {
    cache.delete(url);
    throw error;
  }
}

// Mock keys are paths from web/static and values are named export namespaces.
// Reuse the sandbox to share one module graph between multiple entry points.
function loadESMInContext(relativePath, sandbox, {mocks = {}} = {}) {
  // Supply the browser request constructors unless the fixture provides its own.
  sandbox.Headers ??= Headers;
  sandbox.FormData ??= FormData;
  const context = vm.isContext(sandbox) ? sandbox : vm.createContext(sandbox);
  if (!moduleCaches.has(context)) moduleCaches.set(context, new Map());
  const cache = moduleCaches.get(context);
  for (const [key, namespace] of Object.entries(mocks)) {
    const url = pathToFileURL(path.resolve(STATIC_ROOT, key)).href;
    if (cache.has(url) && cache.get(url) !== namespace) {
      throw Error(`Already loaded ${key}; install module fixtures before their first import`);
    }
    cache.set(url, namespace);
  }
  return loadModule(pathToFileURL(path.resolve(STATIC_ROOT, relativePath)).href, context, cache);
}

module.exports = {loadESMInContext};
