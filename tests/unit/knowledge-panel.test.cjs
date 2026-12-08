"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {createTestDocument} = require("../lib/research-dom-fixture.cjs");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");

test("the empty project panel renders only its controls and empty states", async () => {
  const document = createTestDocument();
  const host = document.createElement("section");
  host.contains = () => false;
  const modal = document.createElement("dialog");
  const reads = [];
  const {createKnowledgeUI} = loadESMInContext("modules/research/knowledge.js", {
    document, URLSearchParams, AbortController,
    fetch: async (url, init) => {
      reads.push([url, init.method]);
      return Response.json([]);
    },
  }, {mocks: {
    "modules/shared/ui-icons.js": {RoundtableIcons: {iconNode: () => null}},
    "modules/research/workspace-state.js": {
      byId: () => modal, text: (_zh, en) => en, local: (_key, _zh, en) => en, navigation: {}, projectBadge: () => null,
    },
  }});
  await createKnowledgeUI().mount(host, "example");
  assert.deepEqual(reads, [
    ["/api/research/knowledge/records?project=example", "GET"],
    ["/api/research/knowledge/recoveries?project=example", "GET"],
  ]);
  assert.match(host.textContent, /No records/);
  assert.doesNotMatch(host.textContent, /null|undefined|Interrupted writes/);
});

test("review history renders accepted atoms from YAML envelopes as claims", async () => {
  const {isClaim, claimParts} = await import("../../web/static/modules/research/knowledge-labels.js");
  const id = "a4b847c8-8c4d-4d55-94fb-adfd587e39b4";
  const revision = "029628d2-fca6-47ce-9f92-890d65686254";
  const path = `knowledge/history/${id}/${revision}.yaml`;
  const record = {
    fields: {schema_version: 1, id, kind: "claim", revision_id: revision, claim_origin: "source_statement",
      title: "A measured bound", sources: []},
    body: "A bound was measured.\r\n\r\n## Conditions\r\n\r\nWith the stated selection.\r\n"
  };
  const historicalClaim = {record, path, status: "accepted", raw: "...", byte_sha256: "a".repeat(64), payload_sha256: "b".repeat(64)};
  assert.equal(isClaim(historicalClaim), true);
  assert.deepEqual(claimParts(historicalClaim.record.body), {
    statement: "A bound was measured.", conditions: "With the stated selection.\r\n"
  });
  assert.equal(isClaim({record: {fields: record.fields}, path: `knowledge/atoms/${id}.md`}), true);
  const historicalRelation = {...historicalClaim, record: {fields: {...record.fields, type: "related"}}};
  assert.equal(isClaim(historicalRelation), false, "unknown relation fields cannot determine its format");
});

test("attribution changes preserve stored and imported draft provenance", async () => {
  const {claimAttributionChoices, draftProvenance} = await import("../../web/static/modules/research/knowledge-labels.js");
  const provenance = Object.freeze({origin: "model", tool_id: "ai-lab", model_id: "local-1"});
  assert.deepEqual(claimAttributionChoices({claim_origin: "source_statement", provenance}), {
    values: ["source_statement", "model_inference"], selected: "source_statement"
  });
  assert.equal(draftProvenance(provenance, "source_statement"), provenance);
  assert.equal(draftProvenance(provenance, "reader_inference"), provenance);
  const manual = Object.freeze({origin: "manual", tool_id: "paper-note"});
  assert.deepEqual(claimAttributionChoices({claim_origin: "inference", provenance: manual}), {
    values: ["source_statement", "reader_inference"], selected: "reader_inference"
  });
  assert.deepEqual(claimAttributionChoices({}).values, ["source_statement", "reader_inference", "model_inference"]);
  assert.deepEqual(draftProvenance(undefined, "model_inference"), {origin: "model"});
});

test("verified review fallback is restricted to unsupported file types and never bypasses other failures", async () => {
  const {reviewSources, unavailableVerifiedPassage} = await import("../../web/static/modules/research/knowledge-labels.js");
  const textSource = {representation: "markdown", path: "workspaces/author/notes.txt"};
  assert.equal(unavailableVerifiedPassage(textSource, "fresh", 400), true);
  for (const status of [403, 404, 409, 503]) assert.equal(unavailableVerifiedPassage(textSource, "fresh", status), false);
  assert.equal(unavailableVerifiedPassage(textSource, "changed", 400), false);
  for (const name of ["notes.md", "notes.MARKDOWN"]) {
    assert.equal(unavailableVerifiedPassage({...textSource, path: "workspaces/author/" + name}, "fresh", 400), false);
  }
  assert.equal(unavailableVerifiedPassage({representation: "pdf", path: "library/pdf/file.PDF"}, "fresh", 400), false);
  assert.deepEqual(reviewSources({fields: {type: "related", sources: [textSource]}}), []);
  assert.deepEqual(reviewSources({fields: {type: "supports", sources: "custom extension"} }), []);
  assert.deepEqual(reviewSources({fields: {kind: "claim", sources: [textSource]}, body: "Claim text."}), [textSource]);
});
