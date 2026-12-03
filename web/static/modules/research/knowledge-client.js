async function requestKnowledge(path, {method, body, signal, keepalive}) {
  const headers = {Accept: "application/json", "X-Roundtable": "1"};
  const options = {method, headers, signal, keepalive, cache: "no-store"};
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error || data?.message || `知识库请求失败 / Knowledge request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  if (data === null) throw new Error("知识库响应无效 / Invalid knowledge response");
  return data;
}

export function serializeKnowledgeRecord({fields, body, format = body === undefined ? "yaml" : "markdown"}) {
  // YAML's flow mappings accept JSON strings and keep timestamps quoted.
  const mapping = JSON.stringify(fields, null, 2).replace(/[\x7f-\x9f\u2028\u2029\ufffe\uffff]/g,
    char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
  return {format, raw: format === "markdown" ? `---\n${mapping}\n---\n${body ?? ""}` : mapping + "\n"};
}

function canonicalJSON(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJSON).join(",") + "]";
  const members = Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonicalJSON(value[key]));
  return "{" + members.join(",") + "}";
}

export function canonicalKnowledgePayload({fields, body}) {
  // JavaScript's string sort uses the UTF-16 code units required by RFC 8785.
  const {review, ...payload} = fields;
  return canonicalJSON(body === undefined ? payload : {frontmatter: payload, body});
}

const idOf = entry => entry?.record?.fields?.id?.toLowerCase() || "";
const revisionOf = entry => entry?.record?.fields?.revision_id;
const recordPath = id => "records/" + encodeURIComponent(id);
const digestPattern = /^[a-f0-9]{64}$/;
const emptySelection = {
  selectedId: "", entry: null, history: [], reviewParents: [], preview: null, reviewUncertain: false, detailLoading: false
};
const emptyState = {project: "", records: [], recoveries: [], loading: false, busy: "", error: null, ...emptySelection};

function freezeJSON(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freezeJSON);
    Object.freeze(value);
  }
  return value;
}

function scopeLost(error) {
  return error.status === 403 || (error.status === 409 && error.message?.includes("Remembered workspace was replaced"));
}

function uncertain(error) {
  return !error.status || error.status >= 500;
}

export function createKnowledgeClient({request = requestKnowledge, uuid = () => crypto.randomUUID(), onChange = () => {}} = {}) {
  let state = {...emptyState};
  let scope = new AbortController();
  let selection = new AbortController();
  let collectionEpoch = 0;
  let lookupEpoch = 0;
  let retries = new Map();
  let review = null;

  function publish(changes) {
    state = {...state, ...changes};
    onChange(state);
  }

  function reset(project, error = null) {
    abandonReview(!error);
    scope.abort();
    selection.abort();
    scope = new AbortController();
    selection = new AbortController();
    retries = new Map();
    publish({...emptyState, project, error});
  }

  function context(recordScoped = false) {
    return {project: state.project, scope, selection: recordScoped ? selection : null};
  }

  function current(ctx) {
    return Boolean(ctx.project) && ctx.scope === scope && (!ctx.selection || ctx.selection === selection);
  }

  function call(ctx, path, body, query = {}) {
    const parameters = new URLSearchParams({project: ctx.project, ...query});
    return request("/api/research/knowledge/" + path + "?" + parameters, {
      method: body === undefined ? "GET" : "POST",
      body,
      keepalive: path === "review/reject",
      signal: (ctx.selection || ctx.scope).signal
    });
  }

  function report(error) {
    if (scopeLost(error)) reset(state.project, error);
    else publish({error});
  }

  async function loadCollections(ctx) {
    const epoch = ++collectionEpoch;
    publish({loading: true});
    const [records, recoveries] = await Promise.allSettled([call(ctx, "records"), call(ctx, "recoveries")]);
    if (!current(ctx) || epoch !== collectionEpoch) return;
    const errors = [records, recoveries].filter(result => result.status === "rejected").map(result => result.reason);
    const denied = errors.find(error => scopeLost(error) || error.status === 404);
    if (denied) {
      reset(state.project, denied);
      return;
    }
    publish({records: records.value || [], recoveries: recoveries.value || [], loading: false,
      ...(errors.length ? {error: errors[0]} : {})});
  }

  async function readLineage(ctx, entry) {
    const history = [];
    const seen = new Set();
    let revision = revisionOf(entry);
    let route = recordPath(idOf(entry)) + "/history";
    while (revision && !seen.has(revision) && current(ctx)) {
      seen.add(revision);
      let item;
      try {
        item = await call(ctx, route);
      } catch (error) {
        if (error.status === 404) break;
        throw error;
      }
      if (!item || revisionOf(item) !== revision) break;
      history.push(item);
      revision = item.record.fields.parent_revision_id;
      if (revision) route = recordPath(idOf(entry)) + "/history/" + encodeURIComponent(revision);
    }
    return history;
  }

  async function select(id, knownEntry) {
    if (!state.project) return null;
    selection.abort();
    selection = new AbortController();
    abandonReview();
    const ctx = context(true);
    const selectedId = (id || "").toLowerCase();
    publish({...emptySelection, selectedId, detailLoading: Boolean(selectedId), error: null});
    if (!selectedId) return null;
    let entry;
    try {
      let missing;
      try {
        entry = knownEntry || await call(ctx, recordPath(selectedId));
      } catch (error) {
        if (error.status !== 404) throw error;
        missing = error;
      }
      if (!current(ctx)) return null;
      if (entry) {
        publish({entry, records: state.records.map(item => idOf(item) === selectedId ? entry : item)});
      } else {
        publish({records: state.records.filter(item => idOf(item) !== selectedId)});
      }
      const [history, reviewParents] = await Promise.all([
        readLineage(ctx, entry), call(ctx, recordPath(selectedId) + "/review-parents")
      ]);
      if (!current(ctx)) return null;
      publish({history, reviewParents, ...(missing && !reviewParents.length ? {error: missing} : {})});
    } catch (error) {
      if (!current(ctx)) return null;
      report(error);
    } finally {
      if (current(ctx)) publish({detailLoading: false});
    }
    return current(ctx) ? entry || null : null;
  }

  async function setProject(project, {force = false} = {}) {
    project = project || "";
    if (state.project === project && !force) return;
    reset(project);
    if (project) await loadCollections(context());
  }

  async function refresh() {
    if (!state.project || state.busy) return;
    const ctx = context();
    const id = state.selectedId;
    await Promise.all([select(id), loadCollections(ctx)]);
  }

  async function write(path, execute, apply, {onError, isRelevant = () => true} = {}) {
    if (!state.project || state.busy) return null;
    const ctx = context();
    const issuedFor = selection;
    publish({busy: path, error: null});
    try {
      const result = await execute(ctx);
      if (!current(ctx)) return null;
      const applied = await apply(result, ctx, issuedFor);
      return current(ctx) && applied !== false ? result ?? true : null;
    } catch (error) {
      if (current(ctx) && (isRelevant() || scopeLost(error))) {
        onError?.(error, issuedFor);
        report(error);
      }
      return null;
    } finally {
      if (current(ctx)) publish({busy: ""});
    }
  }

  async function writeWithID(ctx, path, body) {
    const cache = retries;
    const key = JSON.stringify([path, body]);
    const operation_id = cache.get(key) || uuid();
    try {
      const result = await call(ctx, path, {...body, operation_id});
      cache.delete(key);
      return result;
    } catch (error) {
      if (uncertain(error)) cache.set(key, operation_id);
      else cache.delete(key);
      throw error;
    }
  }

  async function refreshWrittenEntry(entry, ctx, issuedFor) {
    const id = idOf(entry);
    const selected = issuedFor === selection || state.selectedId === id;
    const detail = selected ? select(id, entry) : Promise.resolve();
    await Promise.all([loadCollections(ctx), detail]);
  }

  function discardPending(operation) {
    if (!operation.abandoned || !["ready", "previewUncertain"].includes(operation.phase)) return;
    operation.phase = "discarded";
    void call(operation.endpoint, "review/reject", {operation_id: operation.input.operation_id})
      .catch(() => {});
  }

  function abandonReview(allowDiscard = true) {
    const operation = review;
    review = null;
    if (!operation || !allowDiscard) return;
    operation.abandoned = true;
    discardPending(operation);
  }

  function dismissPreview() {
    abandonReview();
    publish({preview: null, reviewUncertain: false});
  }

  function saveDraft({raw, format, expected_byte_sha256 = ""}) {
    return write("drafts", ctx => writeWithID(ctx, "drafts", {raw, format, expected_byte_sha256}), refreshWrittenEntry);
  }

  async function prepareReview(operation) {
    operation.phase = "previewing";
    let proposal;
    try {
      proposal = await call(operation.endpoint, "review/preview", operation.input);
    } catch (error) {
      operation.phase = uncertain(error) ? "previewUncertain" : "done";
      discardPending(operation);
      throw error;
    }
    operation.phase = "ready";
    const {operation_id, id} = operation.input;
    if (proposal?.operation_id !== operation_id || !digestPattern.test(proposal?.payload_sha256) ||
        idOf(proposal) !== id || revisionOf(proposal) !== proposal.revision_id) {
      operation.abandoned = true;
      discardPending(operation);
      throw new Error("审核预览无效 / Invalid review preview");
    }
    discardPending(operation);
    return proposal;
  }

  function previewReview({parent_revision_id} = {}) {
    const {entry, selectedId: id, reviewParents} = state;
    if (state.busy || !id || entry?.status === "archived" || (!entry && !parent_revision_id)) return null;
    if (parent_revision_id && !reviewParents.some(item => revisionOf(item) === parent_revision_id)) return null;
    const expected_byte_sha256 = entry?.byte_sha256 || "";
    const input = {
      id, expected_byte_sha256, ...(parent_revision_id ? {parent_revision_id} : {})
    };
    const key = JSON.stringify(input);
    if (review?.phase !== "previewUncertain" || review.key !== key) {
      dismissPreview();
      // A preview may reach the repository during navigation. Let its response
      // settle so a rejection can discard the pending proposal in the original project.
      const endpoint = {...context(), scope: new AbortController()};
      review = {endpoint, input: {...input, operation_id: uuid()}, key};
    }
    const operation = review;
    return write("review/preview", () => prepareReview(operation), (proposal, _ctx, issuedFor) => {
      if (operation !== review || issuedFor !== selection) return false;
      const health = typeof proposal.record.body === "string" ? proposal.record.fields.sources.map(() => "fresh") : [];
      publish({preview: freezeJSON({...proposal, expected_byte_sha256, health})});
    }, {isRelevant: () => review === operation});
  }

  async function decideReview(operation, ctx, path, input) {
    operation.phase = "deciding";
    try {
      const result = await call(ctx, path, input);
      operation.phase = "done";
      return result;
    } catch (error) {
      const closed = scopeLost(error) || (path === "review/reject" && error.status === 404);
      operation.phase = closed ? "done" : uncertain(error) ? "decisionUncertain" : "ready";
      discardPending(operation);
      throw error;
    }
  }

  function reviewFailed(error, issuedFor) {
    if (issuedFor !== selection || scopeLost(error)) return;
    if (!uncertain(error)) dismissPreview();
    else if (review?.reviewer) publish({reviewUncertain: true});
  }

  function acceptReview(reviewer, shownPreview = state.preview) {
    const {preview, busy} = state;
    const operation = review;
    reviewer = reviewer?.trim();
    if (!operation || !preview || shownPreview !== preview || !reviewer || busy ||
        (operation.phase === "decisionUncertain" && !operation.reviewer) ||
        (operation.reviewer && reviewer !== operation.reviewer)) return null;
    return write("review/accept", ctx => {
      operation.reviewer = reviewer;
      const {operation_id, expected_byte_sha256, payload_sha256} = preview;
      return decideReview(operation, ctx, "review/accept",
        {operation_id, id: idOf(preview), expected_byte_sha256, payload_sha256, reviewer});
    }, refreshWrittenEntry, {onError: reviewFailed, isRelevant: () => review === operation});
  }

  function rejectReview(shownPreview = state.preview) {
    const operation = review;
    if (!operation || !state.preview || shownPreview !== state.preview || state.reviewUncertain) return null;
    return write("review/reject", ctx => decideReview(operation, ctx, "review/reject",
      {operation_id: shownPreview.operation_id}), (_result, _ctx, issuedFor) => {
      if (issuedFor !== selection) return false;
      dismissPreview();
    }, {onError: reviewFailed, isRelevant: () => review === operation});
  }

  function move(path, shownEntry) {
    if (!shownEntry || shownEntry !== state.entry || (shownEntry.status === "archived") !== (path === "restore")) return null;
    return write(path, ctx => writeWithID(ctx, path, {
      id: idOf(shownEntry), expected_byte_sha256: shownEntry.byte_sha256
    }), refreshWrittenEntry);
  }

  function recover(path, shownRecovery) {
    const currentRecovery = state.recoveries.find(item => item.op_id === shownRecovery?.op_id);
    if (!currentRecovery?.preview_token || currentRecovery.preview_token !== shownRecovery.preview_token) return null;
    const eligible = path === "recovery/reconcile" ? currentRecovery.status === "unresolved" :
      ["kept", "published"].includes(currentRecovery.status);
    if (!eligible) return null;
    return write(path, ctx => call(ctx, path, {
      operation_id: currentRecovery.op_id, preview_token: currentRecovery.preview_token
    }), (_result, ctx) => loadCollections(ctx), {onError: error => {
      if (error.status === 409) publish({recoveries: state.recoveries.map(item =>
        item.op_id === currentRecovery.op_id ? {...item, preview_token: ""} : item)});
    }});
  }

  async function read(path, {query, body, recordScoped = true, showError = true, isLatest = () => true, onError} = {}) {
    const ctx = context(recordScoped);
    if (!current(ctx)) return null;
    try {
      const result = await call(ctx, path, body, query);
      return current(ctx) && isLatest() ? result : null;
    } catch (error) {
      if (!current(ctx) || !isLatest()) return null;
      onError?.(error);
      if (showError || scopeLost(error)) report(error);
      if (!showError && !scopeLost(error)) throw error;
      return null;
    }
  }

  function readCurrent(id) {
    if (!id) return null;
    id = id.toLowerCase();
    return read(recordPath(id), {onError: error => {
      if (error.status !== 404) return;
      const records = state.records.filter(item => idOf(item) !== id);
      if (state.selectedId === id) {
        selection.abort();
        selection = new AbortController();
        abandonReview();
        publish({...emptySelection, selectedId: id, records});
      } else publish({records});
    }});
  }

  function previewSource({representation, path, sha256, paper_id, locator = {}}) {
    const {page, start_line, end_line} = locator;
    return read("sources/preview", {
      body: {representation, path, sha256, paper_id, locator: {page, start_line, end_line}},
      showError: false
    });
  }

  return {
    get state() { return state; },
    setProject, refresh, select: id => select(id), saveDraft, dismissPreview, previewReview, acceptReview, rejectReview,
    archive: (entry = state.entry) => move("archive", entry),
    restore: (entry = state.entry) => move("restore", entry),
    reconcile: recovery => recover("recovery/reconcile", recovery),
    cleanup: recovery => recover("recovery/cleanup", recovery),
    rebuild: () => write("rebuild", ctx => call(ctx, "rebuild", {}), (_result, ctx) => loadCollections(ctx)),
    read: readCurrent,
    readHistory: revision => state.selectedId ? read(recordPath(state.selectedId) + "/history" +
      (revision ? "/" + encodeURIComponent(revision) : "")) : null,
    lookup: alias => {
      const epoch = ++lookupEpoch;
      return alias.trim() ? read("lookup", {query: {alias}, recordScoped: false, isLatest: () => epoch === lookupEpoch}) : null;
    },
    previewSource
  };
}
