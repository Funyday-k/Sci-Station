"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");
const {createTestDocument, serialize} = require("../lib/research-dom-fixture.cjs");

const assets = path.join(__dirname, "../../web/static");
const contract = JSON.parse(fs.readFileSync(path.join(assets, "openapi.json"), "utf8"));

function fixture(fetch) {
  const document = createTestDocument();
  const container = document.createElement("div");
  const status = document.createElement("p");
  const window = new EventTarget();
  document.getElementById = () => null;
  let english = false;
  const {loadOperations} = loadESMInContext("modules/api/entry.js", {
    document, window, fetch, Headers, FormData,
  }, {
    mocks: {"modules/shared/interface-language.js": {SciStationI18n: {text: (zh, en) => english ? en : zh}}},
  });
  return {
    container, status,
    load: () => loadOperations(container, status),
    useEnglish() {
      english = true;
      window.dispatchEvent(new Event("sci:language"));
    },
  };
}

function operationRows(container) {
  return container.children.flatMap(wrapper => {
    const table = wrapper.firstElementChild;
    return table.children.find(node => node.localName === "tbody").children;
  });
}

function rowLabel(row) {
  return row.firstElementChild.textContent;
}

test("the guide loads the local bundled OpenAPI and renders every published operation once", async () => {
  const requests = [];
  const {container, status, load, useEnglish} = fixture(async (url, init) => {
    requests.push([url, init]);
    return Response.json(contract);
  });
  const loading = load();
  assert.match(status.textContent, /正在加载/);
  await loading;

  assert.equal(requests.length, 1);
  const [[url, options]] = requests;
  assert.equal(url, "/openapi.json");
  assert.equal(options.method ?? "GET", "GET");
  assert.equal(options.mode, "same-origin");
  assert.equal(options.cache, "no-store");
  assert.equal(status.textContent, "");

  const rows = operationRows(container);
  const methods = /^(get|post|put|patch|delete|head|options|trace)$/;
  const expected = Object.entries(contract.paths).flatMap(([endpoint, fields]) =>
    Object.keys(fields).filter(method => methods.test(method)).map(method => method.toUpperCase() + " " + endpoint));
  assert.deepEqual(rows.map(rowLabel).sort(), expected.sort());
  assert.ok(container.children.some(wrapper => wrapper.firstElementChild.firstElementChild.textContent === "其他操作"));

  const patch = rows.find(row => rowLabel(row) === "PATCH /api/research/projects/{project}");
  assert.match(patch.children[1].textContent, /project \(path，必填\)/);
  assert.match(patch.children[1].textContent, /X-Sci-Station \(header，必填\)/);
  assert.match(patch.children[1].textContent, /application\/json（必填）/);
  assert.match(patch.children[2].textContent, /200.*409.*application\/json/);

  useEnglish();
  assert.match(container.textContent, /Other operations/);
  assert.match(container.textContent, /X-Sci-Station \(header, required\)/);
  assert.equal(operationRows(container).length, expected.length);
});

test("all OpenAPI text is rendered literally and local references do not fetch more documents", async () => {
  const payload = '<img src=x onerror="alert(1)">';
  const samples = {
    openapi: "3.1.0",
    paths: {
      ["/" + payload]: {
        parameters: [{$ref: "#/components/parameters/Path~1Name"}, {$ref: "https://example.org/parameters/id"}],
        get: {
          tags: [payload],
          summary: payload,
          parameters: [{name: "shared", in: "query", required: true}],
          requestBody: {required: false, content: {[payload]: {}}},
          responses: {200: {$ref: "#/components/responses/Example"}, [payload]: {description: payload}},
        },
      },
    },
    components: {
      parameters: {"Path/Name": {name: "shared", in: "query"}, Example: {name: payload, in: "header"}},
      responses: {Example: {content: {[payload]: {}}}},
    },
  };
  const requests = [];
  const {container, load} = fixture(async url => {
    requests.push(url);
    return Response.json(samples);
  });
  await load();
  assert.deepEqual(requests, ["/openapi.json"]);
  assert.equal(operationRows(container).length, 1);
  assert.match(container.textContent, /shared \(query，必填\)/);
  assert.equal(container.textContent.split("shared").length, 2);
  assert.ok(container.textContent.includes(payload));
  assert.doesNotMatch(serialize(container), /<img\b|<script\b/);
  assert.match(serialize(container), /&lt;img src=x/);
});

test("failed, malformed and empty downloads show localized fallback with the page download intact", async () => {
  for (const fetch of [
    async () => { throw new TypeError("Local fetch failed"); },
    async () => new Response("Not found", {status: 404}),
    async () => new Response("not JSON"),
    async () => Response.json({openapi: "3.1.0", paths: {}}),
  ]) {
    const {container, status, load, useEnglish} = fixture(fetch);
    await load();
    assert.equal(container.children.length, 0);
    assert.match(status.textContent, /无法加载接口列表.*下载 OpenAPI/);
    useEnglish();
    assert.match(status.textContent, /Could not load.*download the OpenAPI contract/);
  }
  const html = fs.readFileSync(path.join(assets, "api.html"), "utf8");
  assert.match(html, /href="\/openapi\.json" download="sci-station-openapi\.json"/);
  assert.match(html, /id="research-api"/);
});
