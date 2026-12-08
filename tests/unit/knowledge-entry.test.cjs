"use strict";

const assert = require("node:assert/strict");
const {createHash, webcrypto} = require("node:crypto");
const test = require("node:test");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");

const project = {id: "b".repeat(32), revision: 4, conversationGeneration: 2};
const paperID = "a".repeat(32), blobID = "c".repeat(32);
const sha = "d".repeat(64);
const hash = data => createHash("sha256").update(data).digest("hex");
const plain = data => JSON.parse(JSON.stringify(data));
const modulesURL = "/api/research/modules?project=" + project.id;
const modules = (reader = true) => ({
  modules: [{id: "citation-graph", effective: true}, {id: "pdf-reader", effective: reader}],
});

function setup() {
  const entries = new Map();
  const api = loadESMInContext("modules/shared/knowledge-entry.js", {
    crypto: webcrypto, URLSearchParams, TextDecoder, TextEncoder,
    sessionStorage: {
      getItem: name => entries.get(name) ?? null,
      setItem: (name, value) => entries.set(name, value),
      removeItem: name => entries.delete(name),
    },
  });
  let route, workspace = "one";
  const projectURL = "/api/research/projects/" + project.id;
  const request = async (url, options) => {
    assert.equal(options, undefined);
    if (url === "/api/health") return {workspace};
    if (url === modulesURL) return modules();
    assert.equal(url, projectURL);
    return project;
  };
  const draft = api.knowledgeClaim({
    statement: "A model suggests a claim when x is small.",
    origin: "model", tool: "ai-lab", sourceHint: "Bind a local source.",
  });
  const start = (overrides = {}) => api.startKnowledgeHandoff({
    project, isCurrent: () => true, request, build: async () => draft,
    navigate: url => { route = new URL(url, "http://127.0.0.1"); },
    ...overrides,
  });
  const consume = overrides => api.consumeKnowledgeHandoff({
    project, request, token: route?.searchParams.get("claim"), isCurrent: () => true, ...overrides,
  });
  return {api, draft, start, consume, entries, route: () => route, setWorkspace: value => { workspace = value; }};
}

test("a matching project and workspace consume a draft exactly once without any write API", async () => {
  const fixture = setup();
  await fixture.start();
  const route = fixture.route();
  assert.equal(route.pathname, "/research");
  assert.equal(route.searchParams.get("view"), "knowledge");
  assert.equal(route.searchParams.get("project"), project.id);
  assert.deepEqual([...route.searchParams.keys()].sort(), ["claim", "project", "view"]);
  assert(!route.href.includes("small"));
  const draft = await fixture.consume();
  assert.deepEqual(plain(draft), plain(fixture.draft));
  assert.equal(draft.fields.claim_origin, "inference");
  assert.equal(draft.fields.provenance.origin, "model");
  assert.deepEqual(plain(draft.fields.sources), []);
  assert.equal(await fixture.consume(), null);
  assert.equal(fixture.entries.size, 0);
});

test("handoffs clear if the destination project, grant revision, or workspace changed", async () => {
  for (const change of [
    fixture => ({project: {...project, id: "f".repeat(32)}}),
    fixture => ({project: {...project, revision: project.revision + 1}}),
    fixture => ({project: {...project, conversationGeneration: project.conversationGeneration + 1}}),
    fixture => { fixture.setWorkspace("two"); return {}; },
  ]) {
    const fixture = setup();
    await fixture.start();
    assert.equal(await fixture.consume(change(fixture)), null);
    assert.equal(fixture.entries.size, 0);
  }
});

test("a delayed handoff or consume ignores a replaced active scope", async () => {
  const fixture = setup();
  let alive = true;
  let began, releaseBuild;
  const started = new Promise(resolve => { began = resolve; });
  const build = () => {
    began();
    return new Promise(resolve => { releaseBuild = resolve; });
  };
  const pending = fixture.start({build, isCurrent: () => alive});
  await started;
  alive = false;
  releaseBuild(fixture.draft);
  assert.equal(await pending, false);
  assert.equal(fixture.route(), undefined);
  assert.equal(fixture.entries.size, 0);

  await fixture.start();
  alive = true;
  const result = await fixture.consume({isCurrent: () => alive, request: async url => {
    alive = false;
    return url === "/api/health" ? {workspace: "one"} : project;
  }});
  assert.equal(result, null);
  assert.equal(fixture.entries.size, 0);
});

test("PDF source uses the registered file and verifies the exact bookmarked passage", async () => {
  const calls = [];
  const paper = {id: paperID, has_pdf: true, file_sha256: sha, project_ids: [project.id]};
  const api = loadESMInContext("modules/shared/knowledge-entry.js", {
    fetch: async (url, options) => {
      calls.push({url, options});
      return calls.length === 1 ? Response.json(paper) : new Response(null, {status: 204});
    },
  });
  const evidence = {paperId: paperID, sourceHash: sha, page: 8, quote: "A physical result", selectionStart: 0, selectionEnd: 17};
  const source = await api.pdfKnowledgeSource(project.id, evidence);
  assert.deepEqual(plain(source), {
    representation: "pdf", path: "library/pdf/" + paperID + ".pdf", sha256: sha,
    paper_id: paperID, quote: evidence.quote, locator: {page: 8},
  });
  assert.equal(calls[1].url, "/api/research/papers/" + paperID + "/verify-evidence");
  assert.equal(calls[1].options.method, "POST");
  assert.equal(calls[1].options.headers.get("X-Sci-Station"), "1");
  assert.equal(JSON.parse(calls[1].options.body).selectionStart, 0);
  paper.project_ids = [];
  calls.length = 0;
  assert.equal(await api.pdfKnowledgeSource(project.id, evidence), null);
  assert.equal(calls.length, 1);
});

test("paper Markdown uses the raw file digest, rune offsets, and actual file line boundaries", async () => {
  const {api} = setup();
  const content = "\ufeffTitle\r\n🧪 first\rcontinued\r\nEnd\n";
  const bytes = new TextEncoder().encode(content);
  const sha256 = hash(bytes);
  const composite = hash("sci-station/paper-markdown/v1/" + sha256 + "/" + sha);
  const quote = "🧪 first\ncontinued\nEnd\n";
  const offset = 7;
  const evidence = {
    source: {projectId: project.id, kind: "paper-markdown", id: paperID, offset, end: offset + Array.from(quote).length},
    quote, sourceHash: composite,
  };
  const request = async (url, options) => {
    if (url.endsWith("/body")) {
      assert.equal(options.response, "bytes");
      return bytes;
    }
    return {id: paperID, project_ids: [project.id], markdown_source: {blob_id: blobID, sha256, assets_sha256: sha}};
  };
  const source = await api.markdownKnowledgeSource(project.id, evidence, request);
  assert.deepEqual(plain(source), {
    representation: "markdown", path: "library/markdown/" + paperID + "-" + blobID + ".md", sha256,
    paper_id: paperID, quote: "🧪 first\rcontinued\r\nEnd\n", locator: {start_line: 2, end_line: 3},
  });
  assert.equal(await api.markdownKnowledgeSource(project.id, {...evidence, sourceHash: sha}, request), null);
  assert.equal(await api.markdownKnowledgeSource(project.id, {...evidence, quote: quote.replace("End", "Else")}, request), null);
  assert.equal(await api.markdownKnowledgeSource(project.id, {
    ...evidence, source: {...evidence.source, projectId: "f".repeat(32)},
  }, request), null);
});

test("Reader draft is discarded if the paper's project membership was revoked in transit", async () => {
  const fixture = setup();
  await fixture.start({paperID});
  const result = await fixture.consume({request: async url => {
    if (url === "/api/health") return {workspace: "one"};
    if (url === modulesURL) return modules();
    if (url.startsWith("/api/research/projects/")) return project;
    assert.equal(url, "/api/research/papers/" + paperID);
    return {id: paperID, project_ids: []};
  }});
  assert.equal(result, null);
  assert.equal(fixture.entries.size, 0);
});

test("Lab seeds model inference from the chosen claim and keeps only its verified original sources", async () => {
  const scope = {URLSearchParams, crypto: webcrypto, TextEncoder, TextDecoder};
  const {labClaimDraft} = loadESMInContext("modules/lab/evidence.js", scope);
  const verified = {paperId: paperID, page: 3, sourceHash: sha, quote: "The measured source"};
  const sources = [
    {id: "S1", status: "located", evidence: verified},
    {id: "S2", status: "stale", evidence: verified},
    {id: "S3", status: "located", evidence: verified},
    {id: "S4", status: "located", evidence: {...verified, source: {kind: "note"}}},
  ];
  const called = [];
  const req = async url => {
    called.push(url);
    if (url.endsWith("/verify-evidence")) return null;
    return {id: paperID, has_pdf: true, file_sha256: sha, project_ids: [project.id]};
  };
  const claim = {text: "Inference conditional on the fit [S1] [S2] [S4]", references: ["S1", "S2", "S4"]};
  const result = await labClaimDraft(project.id, claim, {sources}, "model-a", req);
  assert.equal(result.body, claim.text);
  assert.equal(result.fields.claim_origin, "inference");
  assert.deepEqual(plain(result.fields.provenance), {origin: "model", tool_id: "ai-lab", model_id: "model-a"});
  assert.equal(result.fields.sources.length, 1);
  assert(result.sourceHint);
  assert.equal(called.length, 2);
});

test("Roundtable binds only quoted material from the selected published outcome's scope and round", async () => {
  const scope = {URLSearchParams};
  const {encodeReference, roundtableClaimDraft} = loadESMInContext("modules/studio/science-meeting.js", scope);
  const evidence = {projectId: project.id, paperId: paperID, page: 8, fingerprint: sha, quote: "A physical result"};
  const session = {
    id: "meeting", project_id: project.id, status: "running",
    report: {status: "drafting", markdown: "An incomplete report"},
    rounds: [
      {number: 1, turns: [{seat: "one", status: "done", text: evidence.quote, model: "model-a"}]},
      {number: 2, turns: [{seat: "one", status: "done", text: "Unpublished", model: "model-a"}]},
    ],
    materials: [
      {added_round: 1, excerpt: encodeReference(evidence)},
      {added_round: 2, excerpt: encodeReference({...evidence, page: 9})},
    ],
  };
  const called = [];
  const req = async (url, options) => {
    if (url.endsWith("/verify-evidence")) {
      called.push(options.body.page);
      return null;
    }
    return {id: paperID, has_pdf: true, file_sha256: sha, project_ids: [project.id]};
  };
  const result = await roundtableClaimDraft(session, project.id, "round-1-one", evidence.quote, req);
  assert.deepEqual(called, [8]);
  assert.equal(result.fields.sources[0].locator.page, 8);
  assert.deepEqual(plain(result.fields.provenance), {origin: "model", tool_id: "roundtable", model_id: "model-a"});
  const unbound = await roundtableClaimDraft(session, project.id, "round-1-one", "A different statement", req);
  assert.equal(unbound.fields.sources.length, 0);
  assert(unbound.sourceHint);
  assert.equal(await roundtableClaimDraft(session, project.id, "round-2-one", "Unpublished", req), null);
  assert.equal(await roundtableClaimDraft(session, project.id, "report", "Unpublished", req), null);
});

test("Reader refuses handoff after the PDF Reader grant is disabled without a project revision change", async () => {
  for (const withSource of [false, true]) {
    const fixture = setup();
    const source = {
      representation: "pdf", path: "library/pdf/" + paperID + ".pdf", locator: {page: 3},
      sha256: sha, paper_id: paperID, quote: "An earlier PDF passage",
    };
    const draft = fixture.api.knowledgeClaim({
      statement: source.quote, origin: "manual", claimOrigin: withSource ? "source_statement" : "inference",
      sources: withSource ? [source] : [],
    });
    await fixture.start({paperID, build: async () => draft});
    let checked = false;
    const result = await fixture.consume({request: async (url, options) => {
      if (url === "/api/health") return {workspace: "one"};
      if (url === modulesURL) return modules(false);
      if (url === "/api/research/projects/" + project.id) return project;
      if (url === "/api/research/papers/" + paperID) return {id: paperID, project_ids: [project.id]};
      assert.equal(url, "/api/research/knowledge/sources/preview?project=" + project.id);
      assert.equal(options.method, "POST");
      assert.deepEqual(plain(options.body), source);
      checked = true;
      throw new Error("Project source permission denied");
    }});
    assert.equal(result, null);
    assert.equal(checked, withSource);
    assert.equal(fixture.entries.size, 0);
  }
});

test("changed and denied references are omitted from a project-owned model claim before display", async () => {
  const fixture = setup();
  const sources = [1, 2, 3].map(page => ({
    representation: "pdf", path: "library/pdf/" + paperID + ".pdf", locator: {page}, sha256: sha,
    quote: "Historical source " + page, paper_id: paperID,
  }));
  const draft = fixture.api.knowledgeClaim({statement: "A result conditional on the fit.", origin: "model", sources});
  await fixture.start({build: async () => draft});
  const previews = [];
  const result = await fixture.consume({request: async (url, options) => {
    if (url === "/api/health") return {workspace: "one"};
    if (url === modulesURL) return modules();
    if (url === "/api/research/projects/" + project.id) return project;
    if (url === "/api/research/papers/" + paperID) return {id: paperID, project_ids: [project.id]};
    assert.equal(url, "/api/research/knowledge/sources/preview?project=" + project.id);
    assert.equal(options.method, "POST");
    const page = options.body.locator.page;
    previews.push(plain(options.body));
    if (page === 1) return {health: "fresh", sha256: sha};
    if (page === 2) return {health: "changed"};
    throw new Error("Project source permission denied");
  }});
  assert.deepEqual(previews, sources);
  assert.equal(result.body, draft.body);
  assert.deepEqual(plain(result.fields.sources), sources.slice(0, 1));
  assert.match(result.sourceHint, /本地|local/);
});
