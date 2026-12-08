"use strict";

const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const test = require("node:test");

let canonicalKnowledgePayload, createKnowledgeClient, serializeKnowledgeRecord;
test.before(async () => {
  ({canonicalKnowledgePayload, createKnowledgeClient, serializeKnowledgeRecord} =
    await import("../../web/static/modules/research/knowledge-client.js"));
});

const ids = {
  a: "a4b847c8-8c4d-4d7c-b8c3-a7a65ac55e3f",
  b: "774d95e9-eadf-4d55-94fb-adfd587e39b4",
  old: "029628d2-fca6-47ce-9f92-890d65686254",
  next: "f851fcd0-2b33-4093-8f15-0994836cce33",
  recovery: "d69488bc-aac2-4984-810c-dc5882262fac"
};
const a = "a".repeat(64);
const b = "b".repeat(64);
const c = "c".repeat(64);
const dates = {created_at: "2026-12-03T05:00:00Z", updated_at: "2026-12-03T05:01:00.123Z"};
const source = {
  representation: "markdown", path: "Papers/readme.md", sha256: a, locator: {start_line: 1, end_line: 2, heading: "H"}
};
const record = {
  body: "Claim\r\n\r\nConditions: within the observed interval.\r\n",
  fields: {id: ids.a, schema_version: 1, kind: "claim", title: "Claim", claim_origin: "source_statement",
    provenance: {origin: "manual"}, sources: [source], ...dates}
};

function entry({value = record, status = "draft", byte = a, payload = b, health = ["fresh"], path} = {}) {
  return {record: value, status, byte_sha256: byte, payload_sha256: payload, health, raw: "saved bytes",
    path: path || `knowledge/${status === "archived" ? "archive" : "atoms"}/${value.fields.id}.md`};
}

function updated(value, fields) {
  return {...value, fields: {...value.fields, ...fields}};
}

function failure(status, message) {
  return Object.assign(new Error(message), {status});
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}

function harness({records = [], recoveries = [], revisions = [], parents = [], respond = () => {}} = {}) {
  const calls = [];
  const primary = new Map(records.map(record => [record.record.fields.id, record]));
  const staged = new Map(recoveries.map(recovery => [recovery.op_id, recovery]));
  const history = new Map(revisions.map(revision => [revision.record.fields.revision_id, revision]));
  let sequence = 0;
  const client = createKnowledgeClient({
    uuid: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`,
    async request(path, options) {
      const url = new URL(path, "http://127.0.0.1:8472");
      assert.ok(url.pathname.startsWith("/api/research/knowledge/"));
      const route = url.pathname.slice("/api/research/knowledge/".length);
      const call = {route, project: url.searchParams.get("project"), query: url.searchParams, ...options};
      calls.push(call);
      const result = respond(call);
      if (result !== undefined) return result;
      if (route === "records") return [...primary.values()];
      if (route === "recoveries") return [...staged.values()];
      if (route === "lookup") return [...primary.values()];
      if (route.startsWith("records/")) {
        const [, id, view, revision] = route.split("/");
        if (view === "review-parents") return parents;
        const current = primary.get(id);
        const result = view === "history" ? history.get(revision || current?.record.fields.revision_id) : current;
        if (result) return result;
        throw failure(404, "Record or project not found");
      }
      assert.fail(`Unexpected request: ${options.method} ${route}`);
    }
  });
  return {client, calls, primary, staged, history, posts: () => calls.filter(call => call.method === "POST")};
}

test("a relation's extension fields do not become claim sources during review", async () => {
  const value = {fields: {id: ids.a, ...dates, schema_version: 1, provenance: {origin: "manual"},
    type: "supports", source: {id: ids.b, payload_sha256: b}, target: {id: ids.next, payload_sha256: a},
    sources: {note: "metadata supplied by an external editor"}}};
  const relation = entry({value, path: "knowledge/relations/" + ids.a + ".yaml", health: []});
  const {client} = harness({records: [relation], respond: ({route, body}) => {
    if (route === "review/preview") return {operation_id: body.operation_id, revision_id: ids.old,
      payload_sha256: c, record: updated(value, {revision_id: ids.old})};
  }});
  await client.setProject("project");
  await client.select(ids.a);
  await client.previewReview();
  assert.deepEqual(client.state.preview.health, []);
  assert.deepEqual(client.state.preview.record.fields.sources, value.fields.sources);
});

test("local knowledge transport authenticates GET and POST and encodes project and aliases", async t => {
  const calls = [];
  const oldFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = oldFetch; });
  globalThis.fetch = async (path, init) => {
    calls.push({path, init});
    return new Response(path.includes("rebuild") ? '{"records":0}' : "[]");
  };
  const client = createKnowledgeClient();
  await client.setProject("");
  assert.equal(calls.length, 0);
  await client.setProject("project + /");
  await client.lookup("A B & 范围");
  await client.rebuild();
  assert.ok(calls.every(call => call.init.headers.get("X-Sci-Station") === "1"));
  assert.deepEqual(calls.slice(0, 4).map(call => call.init.method), ["GET", "GET", "GET", "POST"]);
  assert.equal(calls[3].init.body, "{}");
  const {searchParams} = new URL(calls[2].path, "http://localhost");
  assert.equal(searchParams.get("project"), "project + /");
  assert.equal(searchParams.get("alias"), "A B & 范围");
});

test("codec interoperates with fixed backend review vectors and preserves an exact draft body", () => {
  const vector = {body: "Café\r\nCafe\u0301\n---\r\n",
    fields: {...record.fields, aliases: ["B", "A"], title: "Café",
      extension: {"\ue000": "private", escaped: "/\"\\\n\t\x0f<>&\u2028",
        items: [null, true, false, -9007199254740991, 9007199254740991, -0], "😀": "astral"}}};
  const hash = value => createHash("sha256").update(value).digest("hex");
  assert.equal(hash(canonicalKnowledgePayload(vector)), "bbb4be08e02d72e3d95cb8ad5426bec09de156fc6a73623af80c7fe6f321ed22");
  const draft = serializeKnowledgeRecord(vector);
  assert.equal(draft.format, "markdown");
  const frontmatterEnd = draft.raw.indexOf("\n---\n");
  assert.equal(draft.raw.slice(frontmatterEnd + 5), vector.body);
  assert.deepEqual(JSON.parse(draft.raw.slice(4, frontmatterEnd)).extension.items, [null, true, false, -9007199254740991, 9007199254740991, 0]);
  assert.ok(draft.raw.includes("\\u2028"));

  const relation = {fields: {...dates, schema_version: 1, id: ids.a, revision_id: ids.old,
    type: "supports", kind: "claim",
    provenance: {tool_id: "extractor", origin: "model", model_id: "test-model"},
    source: {id: ids.next, payload_sha256: a}, target: {id: ids.b, payload_sha256: b},
    extension: {values: [[1, 2], ["2026-12-03", "1e9"]], review: {state: "metadata"}},
    review: {reviewer: "researcher", action: "accept", at: "2026-12-03T06:00:00Z", payload_sha256: c}
  }};
  assert.equal(hash(canonicalKnowledgePayload(relation)), "796bf23215e802b610bb14ea171202887f16d918a8d0789757a6c3214426f028");
  assert.equal(serializeKnowledgeRecord(relation).format, "yaml");
  assert.equal(canonicalKnowledgePayload({fields: {"10": "first", "2": "second"}}), '{"10":"first","2":"second"}');
});

test("draft save and acceptance require separate clicks and bind the exact reviewed payload", async () => {
  const previewRecord = updated(record, {revision_id: ids.next});
  const accepted = entry({value: updated(previewRecord, {review: {reviewer: "Y. Reader"}}),
    status: "accepted", byte: b, payload: c});
  const h = harness({respond: ({route, body}) => {
    if (route === "drafts") {
      const saved = entry();
      h.primary.set(ids.a, saved);
      return saved;
    }
    if (route === "review/preview") return {operation_id: body.operation_id, revision_id: ids.next,
      payload_sha256: c, record: structuredClone(previewRecord)};
    if (route === "review/accept") {
      h.primary.set(ids.a, accepted);
      h.history.set(ids.next, accepted);
      return accepted;
    }
  }});
  const {client} = h;
  await client.setProject("research");
  assert.equal(await client.acceptReview("Y. Reader"), null);
  const draft = serializeKnowledgeRecord(record);
  await client.saveDraft(draft);
  assert.deepEqual(client.state.records.map(item => item.status), ["draft"]);
  assert.equal(client.state.entry.status, "draft");
  assert.deepEqual(h.posts().map(call => call.route), ["drafts"]);
  assert.deepEqual(h.posts()[0].body, {...draft, expected_byte_sha256: "", operation_id: h.posts()[0].body.operation_id});

  await client.previewReview();
  assert.deepEqual(h.posts().map(call => call.route), ["drafts", "review/preview"]);
  const shown = client.state.preview;
  assert.equal(shown.record.body, record.body);
  assert.equal(shown.record.fields.claim_origin, "source_statement");
  assert.deepEqual(shown.health, ["fresh"]);
  assert.equal(shown.expected_byte_sha256, a);
  assert.throws(() => { shown.record.fields.title = "changed"; }, TypeError);
  assert.equal(await client.acceptReview("Y. Reader", {...shown}), null);
  assert.equal(await client.acceptReview(" "), null);
  await client.acceptReview(" Y. Reader ", shown);
  assert.deepEqual(h.posts().at(-1).body, {
    operation_id: shown.operation_id, expected_byte_sha256: a, payload_sha256: c, reviewer: "Y. Reader", id: ids.a
  });
  assert.equal(client.state.preview, null);
  assert.equal(client.state.entry.status, "accepted");
  assert.deepEqual(client.state.history, [accepted]);
  client.dismissPreview();
  await client.setProject("");
  assert.deepEqual(h.posts().map(call => call.route), ["drafts", "review/preview", "review/accept"]);
});

test("accepted edit retains the historical review and immediately uses the server's re-review status", async () => {
  const accepted = entry({status: "accepted", value: updated(record, {revision_id: ids.old})});
  const editedRecord = updated({...record, body: "Different conditions."}, {revision_id: ids.old});
  const edited = entry({status: "needs_re_review", value: editedRecord, byte: b});
  const h = harness({records: [accepted], revisions: [accepted], respond: ({route, body}) => {
    if (route === "drafts") {
      assert.equal(body.expected_byte_sha256, a);
      assert.equal(body.raw.split("\n---\n")[1], editedRecord.body);
      h.primary.set(ids.a, edited);
      return edited;
    }
  }});
  const {client} = h;
  await client.setProject("research");
  await client.select(ids.a);
  assert.equal(client.state.entry.status, "accepted");
  await client.saveDraft({...serializeKnowledgeRecord(editedRecord), expected_byte_sha256: accepted.byte_sha256});
  assert.equal(client.state.entry.status, "needs_re_review");
  assert.equal(client.state.records[0].status, "needs_re_review");
  assert.equal(client.state.history[0].status, "accepted");
  assert.equal(h.posts().length, 1);
});

test("edit conflicts preserve proposal inputs, and review conflicts require returning to preview", async () => {
  const current = entry({byte: b, health: ["changed"]});
  const h = harness({records: [entry()], respond: ({route, body}) => {
    if (route === "drafts") {
      h.primary.set(ids.a, current);
      throw failure(409, "current primary changed");
    }
    if (route === "review/preview") return {operation_id: body.operation_id, revision_id: ids.next,
      payload_sha256: c, record: structuredClone(updated(record, {revision_id: ids.next}))};
    if (route === "review/accept") throw failure(409, "cited source is changed");
    if (route === "review/reject") return null;
  }});
  const {client} = h;
  await client.setProject("research");
  await client.select(ids.a);
  const draft = {...serializeKnowledgeRecord({...record, body: "Unsaved change"}), expected_byte_sha256: a};
  assert.equal(await client.saveDraft(draft), null);
  const saveError = client.state.error;
  assert.equal(saveError.status, 409);
  assert.equal(client.state.entry.byte_sha256, a);
  assert.equal(client.state.error, saveError);
  assert.deepEqual(await client.read(ids.a), current);
  assert.equal(client.state.entry.byte_sha256, a);
  assert.equal(client.state.error, saveError);
  await client.refresh();
  assert.equal(client.state.entry.byte_sha256, b);
  assert.deepEqual(client.state.entry.health, ["changed"]);

  await client.previewReview();
  assert.equal(client.state.preview.expected_byte_sha256, b);
  await client.acceptReview("Researcher");
  assert.equal(client.state.preview, null);
  assert.equal(client.state.error.status, 409);
  assert.equal(await client.acceptReview("Researcher"), null);
  assert.equal(h.posts().filter(call => call.route === "review/accept").length, 1);
});

test("reject uses its preview operation and late dismissed previews never become acceptable", async () => {
  const result = deferred();
  let count = 0;
  const h = harness({records: [entry()], respond: ({route, body}) => {
    if (route === "review/reject") return null;
    if (route !== "review/preview") return;
    const proposal = {operation_id: body.operation_id, revision_id: ids.next, payload_sha256: c,
      record: structuredClone(updated(record, {revision_id: ids.next}))};
    return count++ === 0 ? result.promise.then(() => proposal) : proposal;
  }});
  const {client} = h;
  await client.setProject("research");
  await client.select(ids.a);
  const waiting = client.previewReview();
  client.dismissPreview();
  result.resolve();
  assert.equal(await waiting, null);
  assert.equal(client.state.preview, null);
  assert.deepEqual(h.posts().map(call => call.route), ["review/preview", "review/reject"]);
  assert.deepEqual(h.posts()[1].body, {operation_id: h.posts()[0].body.operation_id});
  await client.previewReview();
  const {operation_id} = client.state.preview;
  assert.equal(await client.rejectReview(), true);
  client.dismissPreview();
  assert.deepEqual(h.posts().at(-1).body, {operation_id});
  assert.deepEqual(h.posts().map(call => call.route), ["review/preview", "review/reject", "review/preview", "review/reject"]);
  assert.equal(client.state.preview, null);
  assert.equal(client.state.entry.status, "draft");
});

test("project and record generations discard responses even if transport ignores abort", async () => {
  const overdueList = deferred();
  const overdueEntry = deferred();
  const overduePreview = deferred();
  let delayedList = true;
  let delayedEntry = false;
  const other = entry({value: updated(record, {id: ids.b})});
  const h = harness({records: [entry(), other], respond: ({route, project}) => {
    if (route === "records" && project === "A" && delayedList) {
      delayedList = false;
      return overdueList.promise;
    }
    if (route === `records/${ids.a}` && delayedEntry) return overdueEntry.promise;
    if (route === "review/preview") return overduePreview.promise;
    if (route === "review/reject") return null;
  }});
  const {client} = h;
  const oldProject = client.setProject("A");
  await client.setProject("B");
  await client.setProject("A");
  overdueList.resolve([]);
  await oldProject;
  assert.ok(h.calls[0].signal.aborted);
  assert.equal(client.state.project, "A");
  assert.equal(client.state.records.length, 2);

  delayedEntry = true;
  const oldSelection = client.select(ids.a);
  const oldSelectionRequest = h.calls.at(-1);
  await client.select(ids.b);
  overdueEntry.resolve(entry());
  assert.equal(await oldSelection, null);
  assert.ok(oldSelectionRequest.signal.aborted);
  assert.equal(client.state.selectedId, ids.b);

  const waiting = client.previewReview();
  const lastCall = h.posts().at(-1);
  await client.setProject("B");
  await client.select(ids.a);
  overduePreview.resolve({operation_id: lastCall.body.operation_id, revision_id: ids.next,
    payload_sha256: c, record: updated(other.record, {revision_id: ids.next})});
  assert.equal(await waiting, null);
  assert.equal(client.state.project, "B");
  assert.equal(client.state.selectedId, ids.a);
  assert.equal(client.state.preview, null);
  assert.deepEqual(h.posts().map(call => [call.project, call.route]), [["A", "review/preview"], ["A", "review/reject"]]);
  assert.deepEqual(h.posts()[1].body, {operation_id: lastCall.body.operation_id});
  assert.ok(!h.posts()[1].signal.aborted);
});

test("navigating after a shown preview discards it once and keeps navigation state", async () => {
  const other = entry({value: updated(record, {id: ids.b})});
  const rejecting = deferred();
  const h = harness({records: [entry(), other], respond: ({route, body}) => {
    if (route === "review/preview") return {operation_id: body.operation_id, revision_id: ids.next,
      payload_sha256: c, record: structuredClone(updated(record, {revision_id: ids.next}))};
    if (route === "review/reject") return rejecting.promise;
  }});
  const {client} = h;
  await client.setProject("P");
  await client.select(ids.a);
  await client.previewReview();
  const shown = client.state.preview;
  await client.select(ids.b);
  client.dismissPreview();
  await client.setProject("Other");
  rejecting.reject(failure(404, "proposal already gone"));
  assert.deepEqual(h.posts().map(call => [call.project, call.route]), [["P", "review/preview"], ["P", "review/reject"]]);
  assert.deepEqual(h.posts()[1].body, {operation_id: shown.operation_id});
  await rejecting.promise.catch(() => {});
  assert.equal(client.state.project, "Other");
  assert.equal(client.state.preview, null);
  assert.equal(client.state.error, null);
});

test("errors from a superseded preview do not reach the current record", async () => {
  const waiting = deferred();
  const other = entry({value: updated(record, {id: ids.b})});
  const h = harness({records: [entry(), other], respond: ({route}) => {
    if (route === "review/preview") return waiting.promise;
  }});
  const {client} = h;
  await client.setProject("P");
  await client.select(ids.a);
  const preview = client.previewReview();
  await client.select(ids.b);
  waiting.reject(failure(409, "cited source is changed"));
  assert.equal(await preview, null);
  assert.equal(client.state.selectedId, ids.b);
  assert.equal(client.state.preview, null);
  assert.equal(client.state.error, null);
});

test("navigation never sweeps an in-flight or uncertain acceptance", async () => {
  const lost = deferred();
  const h = harness({records: [entry()], respond: ({route, body}) => {
    if (route === "review/preview") return {operation_id: body.operation_id, revision_id: ids.next,
      payload_sha256: c, record: structuredClone(updated(record, {revision_id: ids.next}))};
    if (route === "review/accept") return lost.promise;
  }});
  const {client} = h;
  await client.setProject("P");
  await client.select(ids.a);
  await client.previewReview();
  const accepting = client.acceptReview("Researcher");
  await client.setProject("Other");
  lost.reject(new TypeError("response interrupted"));
  assert.equal(await accepting, null);
  assert.deepEqual(h.posts().map(call => [call.project, call.route]), [["P", "review/preview"], ["P", "review/accept"]]);
  assert.equal(client.state.reviewUncertain, false);
  assert.equal(client.state.error, null);
});

test("uncertain acceptance preserves its exact retry without allowing a racing rejection", async () => {
  const accepted = entry({status: "accepted", value: updated(record, {revision_id: ids.next})});
  let attempts = 0;
  const h = harness({records: [entry()], revisions: [accepted], respond: ({route, body}) => {
    if (route === "review/preview") return {operation_id: body.operation_id, revision_id: ids.next,
      payload_sha256: c, record: structuredClone(updated(record, {revision_id: ids.next}))};
    if (route === "review/accept") {
      if (++attempts === 1) throw new TypeError("response interrupted");
      h.primary.set(ids.a, accepted);
      return accepted;
    }
  }});
  const {client} = h;
  await client.setProject("P");
  await client.select(ids.a);
  await client.previewReview();
  const shown = client.state.preview;
  assert.equal(await client.acceptReview("Researcher", shown), null);
  assert.equal(client.state.reviewUncertain, true);
  assert.equal(await client.rejectReview(shown), null);
  assert.equal(await client.acceptReview("Different reviewer", shown), null);
  assert.equal(await client.acceptReview("Researcher", shown), accepted);
  assert.equal(client.state.reviewUncertain, false);
  assert.deepEqual(h.posts().map(call => call.route), ["review/preview", "review/accept", "review/accept"]);
  assert.deepEqual(h.posts()[2].body, h.posts()[1].body);
});

test("only one write runs at a time and an uncertain response retries the same draft operation", async () => {
  const first = deferred();
  let attempts = 0;
  const h = harness({respond: ({route}) => {
    if (route !== "drafts") return;
    if (++attempts === 1) return first.promise;
    const saved = entry();
    h.primary.set(ids.a, saved);
    return saved;
  }});
  const {client} = h;
  await client.setProject("P");
  const draft = serializeKnowledgeRecord(record);
  const saving = client.saveDraft(draft);
  assert.equal(await client.saveDraft(draft), null);
  assert.equal(client.state.busy, "drafts");
  first.reject(new TypeError("transport interrupted"));
  assert.equal(await saving, null);
  assert.equal(client.state.busy, "");
  await client.saveDraft(draft);
  assert.equal(attempts, 2);
  assert.deepEqual(h.posts()[0].body, h.posts()[1].body);
});

test("archive and restore bind current bytes and publish immutable revision lineage", async () => {
  const previous = entry({status: "accepted", value: updated(record, {revision_id: ids.old})});
  const latest = entry({status: "accepted", value: updated(record, {revision_id: ids.next, parent_revision_id: ids.old})});
  const archived = entry({status: "archived", value: latest.record, byte: b});
  const h = harness({records: [latest], revisions: [previous, latest], respond: ({route, body}) => {
    if (route === "archive") {
      assert.equal(body.expected_byte_sha256, a);
      h.primary.set(ids.a, archived);
      return archived;
    }
    if (route === "restore") {
      assert.equal(body.expected_byte_sha256, b);
      h.primary.set(ids.a, latest);
      return latest;
    }
  }});
  const {client} = h;
  await client.setProject("P");
  await client.select(ids.a);
  assert.deepEqual(client.state.history, [latest, previous]);
  assert.deepEqual(await client.readHistory(ids.old), previous);
  await client.archive(latest);
  assert.equal(client.state.entry.status, "archived");
  assert.deepEqual(client.state.history, [latest, previous]);
  assert.equal(await client.restore(latest), null);
  await client.restore(archived);
  assert.equal(client.state.entry.status, "accepted");
  assert.notEqual(h.posts()[0].body.operation_id, h.posts()[1].body.operation_id);
});

test("lost primary can only be restored by explicitly previewing an allowed historical parent", async () => {
  const parent = entry({status: "needs_re_review", value: updated(record, {revision_id: ids.old})});
  const h = harness({parents: [parent], respond: ({route, body}) => {
    if (route === "review/preview") return {operation_id: body.operation_id, revision_id: ids.next, payload_sha256: c,
      record: structuredClone(updated(record, {revision_id: ids.next, parent_revision_id: ids.old}))};
  }});
  const {client} = h;
  await client.setProject("P");
  await client.select(ids.a);
  assert.equal(client.state.entry, null);
  assert.equal(client.state.error, null);
  assert.deepEqual(client.state.reviewParents, [parent]);
  assert.equal(await client.previewReview(), null);
  assert.equal(await client.previewReview({parent_revision_id: ids.next}), null);
  await client.previewReview({parent_revision_id: ids.old});
  assert.deepEqual(h.posts()[0].body, {id: ids.a, operation_id: client.state.preview.operation_id,
    expected_byte_sha256: "", parent_revision_id: ids.old});
});

test("recovery decisions bind the inspected token, block unresolved cleanup and reload after mutation", async () => {
  const unresolved = {op_id: ids.recovery, project: "P", record_id: ids.a, status: "unresolved", preview_token: a,
    proposed: Buffer.from("Proposal").toString("base64"), current: Buffer.from("Current").toString("base64"), disk_bytes: 314};
  const kept = {...unresolved, status: "kept", preview_token: b};
  let conflict = true;
  const h = harness({recoveries: [unresolved], respond: ({route, body}) => {
    if (route === "recovery/reconcile") {
      assert.deepEqual(body, {operation_id: ids.recovery, preview_token: a});
      if (conflict) {
        conflict = false;
        throw failure(409, "recovery preview changed");
      }
      h.staged.set(ids.recovery, kept);
      return null;
    }
    if (route === "recovery/cleanup") {
      assert.deepEqual(body, {operation_id: ids.recovery, preview_token: b});
      h.staged.delete(ids.recovery);
      return null;
    }
  }});
  const {client} = h;
  await client.setProject("P");
  assert.equal(await client.cleanup(unresolved), null);
  assert.equal(h.posts().length, 0);
  assert.equal(await client.reconcile(unresolved), null);
  assert.equal(client.state.error.status, 409);
  assert.equal(client.state.recoveries[0].proposed, unresolved.proposed);
  assert.equal(await client.reconcile(unresolved), null);
  assert.equal(h.posts().length, 1);
  await client.refresh();
  assert.equal(await client.reconcile(unresolved), true);
  assert.equal(client.state.recoveries[0].status, "kept");
  assert.equal(await client.cleanup(unresolved), null);
  assert.equal(await client.cleanup(kept), true);
  assert.deepEqual(client.state.recoveries, []);
});

test("source previews use only recognized locator fields, and grant loss clears all protected state", async () => {
  let denied = false;
  const h = harness({records: [entry()], recoveries: [{op_id: ids.recovery}], respond: ({route, body}) => {
    if (route !== "sources/preview") return;
    if (denied) throw failure(403, "Knowledge access is unavailable");
    assert.deepEqual(JSON.parse(JSON.stringify(body)), {representation: "markdown", path: "Papers/readme.md",
      sha256: a, locator: {start_line: 1, end_line: 2}});
    return {health: "fresh", sha256: a, text: "citation"};
  }});
  const {client} = h;
  await client.setProject("P");
  await client.select(ids.a);
  assert.equal((await client.previewSource({...source, extension: "unknown"})).text, "citation");
  denied = true;
  assert.equal(await client.previewSource(source), null);
  assert.equal(client.state.error.status, 403);
  assert.deepEqual(client.state.records, []);
  assert.deepEqual(client.state.recoveries, []);
  assert.deepEqual(client.state.history, []);
  assert.equal(client.state.entry, null);
  assert.equal(client.state.preview, null);
  assert.equal(client.state.busy, "");
});


test("attribution labels distinguish source statements, reader inference and model inference", async () => {
  const {claimOriginLabel} = await import("../../web/static/modules/research/knowledge-labels.js");
  const en = (_zh, en) => en;
  const zh = (zh, _en) => zh;
  assert.equal(claimOriginLabel(record.fields, en), "Author statement");
  assert.equal(claimOriginLabel({...record.fields, provenance: {origin: "model"}}, en), "Author statement");
  const inferred = {...record.fields, claim_origin: "inference"};
  assert.equal(claimOriginLabel(inferred, en), "Reader inference");
  assert.equal(claimOriginLabel(inferred, zh), "读者推断");
  assert.equal(claimOriginLabel({...inferred, provenance: {origin: "model"}}, en), "Model inference");
});
