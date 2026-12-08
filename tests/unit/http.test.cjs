"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");

const loadHTTP = (fetch, window = {}) => loadESMInContext("modules/shared/http.js", {fetch, window});

test("workspace writes override the page's no-referrer policy while reads inherit it", async () => {
  const settings = new URL("http://workspace.test/settings?section=storage");
  const requests = [];
  const {requestResponse} = loadHTTP(async (path, options) => {
    // Apply the policy served with the workspace document unless the client overrides it.
    requests.push(new Request(new URL(path, settings), {referrerPolicy: "no-referrer", ...options}));
    return new Response(null, {status: 204});
  });

  await requestResponse("/api/workspace/choose-storage", {method: "POST", body: {}});
  await requestResponse("/api/studio/settings");
  const [choose, read] = requests;
  assert.equal(choose.mode, "same-origin");
  assert.equal(choose.referrerPolicy, "origin");
  assert.equal(choose.referrer, "about:client");
  assert.equal(choose.headers.get("X-Sci-Station"), "1");
  assert.equal(await choose.text(), "{}");

  assert.equal(read.method, "GET");
  assert.equal(read.referrerPolicy, "no-referrer");
});

test("local JSON writes encode the body and preserve request-specific headers and options", async () => {
  const body = {revision: 3, enabled: false};
  const headers = new Headers({
    "If-Match": '"revision-3"',
    "X-Sci-Station-Credential-Session": "fixture-proof",
  });
  const {requestJSON} = loadHTTP(async (path, options) => {
    assert.equal(path, "/api/settings/provider-profiles?version=2");
    assert.equal(options.method, "POST");
    assert.equal(options.keepalive, true);
    assert.equal(options.redirect, "error");
    assert.equal(options.mode, "same-origin");
    assert.equal(options.cache, "no-store");
    assert.equal(options.headers.get("Content-Type"), "application/json");
    assert.equal(options.headers.get("X-Sci-Station"), "1");
    assert.equal(options.headers.get("X-Sci-Station-Credential-Session"), "fixture-proof");
    assert.equal(options.headers.get("If-Match"), '"revision-3"');
    assert.deepEqual(JSON.parse(options.body), body);
    return Response.json({saved: true});
  });

  assert.deepEqual(await requestJSON("/api/settings/provider-profiles?version=2", {
    method: "POST", body, headers, keepalive: true, redirect: "error",
  }), {saved: true});
  assert.equal(headers.get("Content-Type"), null);
  assert.equal(headers.get("X-Sci-Station"), null);
});

test("local reads send the request marker without deriving desktop proofs", async () => {
  const proofs = {
    "X-Sci-Station-Credential-Session": "sciStationCredentialSession",
    "X-Sci-Station-Connector-Session": "sciStationConnectorSession",
    "X-Sci-Station-Connector-Review": "sciStationConnectorReview",
    "X-Sci-Station-CLI-Session": "sciStationCLIEditSession",
  };
  const window = Object.fromEntries(Object.values(proofs).map(property => [property, "fixture-proof"]));
  const {requestJSON} = loadHTTP(async (path, options) => {
    assert.equal(path, "/api/research/knowledge/records?project=fixture");
    assert.equal(options.body, undefined);
    assert.equal(options.headers.get("Content-Type"), null);
    assert.equal(options.headers.get("X-Sci-Station"), "1");
    for (const header of Object.keys(proofs)) assert.equal(options.headers.get(header), null, header);
    return Response.json([]);
  }, window);

  assert.deepEqual(await requestJSON("/api/research/knowledge/records?project=fixture"), []);
});

test("FormData reaches fetch unchanged so the request supplies the multipart boundary", async () => {
  const body = new FormData();
  body.append("revision", "3");
  body.append("file", new Blob(["fixture file"], {type: "text/markdown"}), "fixture.md");
  const {requestJSON} = loadHTTP(async (path, options) => {
    assert.equal(options.body, body);
    assert.equal(options.headers.get("Content-Type"), null);
    assert.equal(options.headers.get("X-Sci-Station"), "1");
    const request = new Request(new URL(path, "http://127.0.0.1:18765"), options);
    assert.match(request.headers.get("Content-Type"), /^multipart\/form-data;\s*boundary=.+/);
    const form = await request.formData();
    assert.equal(form.get("revision"), "3");
    assert.equal(form.get("file").name, "fixture.md");
    assert.equal(await form.get("file").text(), "fixture file");
    return Response.json({saved: true});
  });

  assert.deepEqual(await requestJSON("/api/research/papers/fixture/body", {
    method: "POST", body, headers: {"Content-Type": "multipart/form-data"},
  }), {saved: true});
});

test("raw response callers can read a non-OK status and body with the supplied signal", async () => {
  const {signal} = new AbortController();
  const raw = new Response("Revision changed", {status: 412});
  const {requestResponse} = loadHTTP(async (path, options) => {
    assert.equal(path, "/api/research/papers/fixture/body");
    assert.equal(options.signal, signal);
    return raw;
  });

  const response = await requestResponse("/api/research/papers/fixture/body", {signal});
  assert.equal(response, raw);
  assert.equal(response.status, 412);
  assert.equal(await response.text(), "Revision changed");
});

test("JSON requests preserve nested errors, status, and structured payloads", async () => {
  const payload = {error: {message: "Review the current revision"}, code: "stale_revision", revision: 4};
  const {requestJSON} = loadHTTP(async () => Response.json(payload, {status: 409}));

  await assert.rejects(requestJSON("/api/research/projects/fixture"), error => {
    assert.equal(error.message, payload.error.message);
    assert.equal(error.status, 409);
    assert.equal(error.code, payload.code);
    assert.equal(error.payload.revision, payload.revision);
    assert.equal(error.payload.error.message, payload.error.message);
    return true;
  });
});

test("JSON requests surface plain-text HTTP errors and accept an empty 204", async () => {
  const {requestJSON} = loadHTTP(async path => path.endsWith("/navigation")
    ? new Response(null, {status: 204})
    : new Response("Service unavailable\n", {status: 503}));

  await assert.rejects(requestJSON("/api/health"), {message: "Service unavailable", status: 503});
  assert.equal(await requestJSON("/api/workspace/navigation", {method: "POST", body: {route: "/research"}}), null);
});
