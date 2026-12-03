"use strict";

// Usage:
//   Seed & API/restart verification:
//     node tests/windows/evidence-writeback-smoke.cjs <installed-executable> \
//       [--data-dir <dir> --registry <dir> --temp-parent <dir> --metadata <json>]
//   Live native window workspace + navigation verification:
//     node tests/windows/evidence-writeback-smoke.cjs --verify-window <registry-dir> <metadata-json-path>
//
// Exercises READ-001 on Windows using the packaged executable and an offline
// local model fixture: imported Markdown paper evidence (duplicated sentence,
// CRLF line endings, supplementary-plane Unicode before selection), discussion,
// rejected/accepted/replayed/stale-body review outcomes, and restart recovery.
const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const {createHash} = require("node:crypto");
const {mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile} = require("node:fs/promises");
const {tmpdir} = require("node:os");
const path = require("node:path");
const {setTimeout: delay} = require("node:timers/promises");
const {
  closeServer,
  eventually,
  listen,
  enableExternalMagpieFixture,
  externalMagpieModel
} = require("../workstation-workflow-smoke.cjs");

const projectsRoute = "/api/research/projects";
const papersRoute = "/api/research/papers";
const labSourcesRoute = "/api/research/lab/sources/";
const sessionsRoute = "/api/studio/sessions";

const UPSTREAM_MODEL_ID = "fixture/first";
const MODEL_ID = externalMagpieModel(UPSTREAM_MODEL_ID);
const UNCONFIRMED_PROCESS_EXIT_CODE = 86;
const PROJECT_NAME = "Windows evidence smoke project";
const PRIMARY_PAPER_TITLE = "Windows Markdown Evidence Fixture";
const STALE_PAPER_TITLE = "Windows Stale Markdown Fixture";
const REJECTED_NOTE_TITLE = "Rejected Markdown evidence note";
const APPROVED_NOTE_TITLE = "Approved Markdown evidence note";
const APPROVED_NOTE_BODY = "Reviewed finding backed by the second paper passage.";
const STALE_NOTE_TITLE = "Stale Markdown evidence note";

function buildEvidenceFixture() {
  const quote = "Repeated passage: evaporation flux scales linearly with vapor pressure deficit.";
  const firstCopyAnchor = "First context anchor alpha.";
  const beforeAnchor = "Second context anchor beta before quote.";
  const afterAnchor = "Second context anchor gamma after quote.";
  // Keep more than 160 Unicode characters between Section 1 and Section 2 so
  // the 160-rune context window around the second copy never includes the first
  // copy's anchor text.
  const filler = [
    "Neutral calibration paragraph separating the two identical passages so surrounding excerpt context never overlaps across sections.",
    "Additional measured baseline stability record verifying offset precision across normalized line endings."
  ].join(" ");
  const modifiedFiller = filler.replace("Additional measured baseline stability record", "Revised external baseline stability record...");
  assert.equal(modifiedFiller.length, filler.length, "outside-selection replacement must keep identical length");
  assert.notEqual(modifiedFiller, filler);

  const lines = [
    "# Observation One",
    "Lead marker \u{1F9EA} precedes the first copy.",
    quote,
    firstCopyAnchor,
    "",
    filler,
    "",
    "# Observation Two",
    beforeAnchor,
    quote,
    afterAnchor,
    ""
  ];
  const replacementLines = lines.slice();
  replacementLines[5] = modifiedFiller;

  const markdown = lines.join("\r\n");
  const replacementMarkdown = replacementLines.join("\r\n");
  const normalized = markdown.replace(/\r\n/g, "\n");
  const normalizedReplacement = replacementMarkdown.replace(/\r\n/g, "\n");
  const targetLine = 10;
  const targetColumn = 1;
  const prefixBeforeTarget = lines.slice(0, targetLine - 1).join("\n") + "\n";
  const offset = [...prefixBeforeTarget].length;
  const end = offset + [...quote].length;
  const sha256 = createHash("sha256").update(Buffer.from(markdown, "utf8")).digest("hex");
  const replacementSha256 = createHash("sha256").update(Buffer.from(replacementMarkdown, "utf8")).digest("hex");

  assert.ok(markdown.includes("\r\n"), "fixture must contain CRLF line endings");
  assert.notEqual(prefixBeforeTarget.length, offset,
    "fixture must include a supplementary-plane character so UTF-16 length differs from Unicode rune offset");
  assert.ok(normalized.indexOf(quote) >= 0 && normalized.indexOf(quote) < normalized.lastIndexOf(quote),
    "fixture must contain two identical copies of the selected passage");
  assert.equal([...normalized].slice(offset, end).join(""), quote,
    "normalized Unicode rune slice must match the selected quote exactly");
  assert.equal([...normalizedReplacement].slice(offset, end).join(""), quote,
    "replacement body must preserve the selected passage at the exact same offset/end so 409 proves hash validation");
  assert.equal(replacementMarkdown.length, markdown.length);
  assert.notEqual(replacementSha256, sha256);
  assert.ok(offset - [...normalized.slice(0, normalized.indexOf(firstCopyAnchor) + firstCopyAnchor.length)].length > 160,
    "section gap must exceed the 160-rune excerpt context window");

  return {
    projectName: PROJECT_NAME,
    paperTitle: PRIMARY_PAPER_TITLE,
    stalePaperTitle: STALE_PAPER_TITLE,
    rejectedNoteTitle: REJECTED_NOTE_TITLE,
    noteTitle: APPROVED_NOTE_TITLE,
    noteBody: APPROVED_NOTE_BODY,
    staleNoteTitle: STALE_NOTE_TITLE,
    markdown,
    replacementMarkdown,
    quote,
    firstCopyAnchor,
    beforeAnchor,
    afterAnchor,
    targetLine,
    targetColumn,
    targetHeading: "Observation Two",
    offset,
    end,
    sha256,
    replacementSha256,
    expectedStatus: `${PRIMARY_PAPER_TITLE} · 版本 1 · 第 ${targetLine} 行，第 ${targetColumn} 列`
  };
}

function assertIsolatedSubpath(rootDir, candidatePath, label) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const relative = path.relative(resolvedRoot, resolvedCandidate);
  assert.ok(
    relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative),
    `${label} (${resolvedCandidate}) must stay strictly inside disposable root (${resolvedRoot})`
  );
  return resolvedCandidate;
}

async function resolveExistingAncestor(targetPath) {
  let current = path.resolve(targetPath);
  const missingSegments = [];
  while (true) {
    try {
      const real = await realpath(current);
      return path.join(real, ...missingSegments.reverse());
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

async function assertContainedRealPath(rootDir, candidatePath, label) {
  const realRoot = await realpath(rootDir);
  const realCandidate = await resolveExistingAncestor(candidatePath);
  return assertIsolatedSubpath(realRoot, realCandidate, label);
}

async function startEvidenceGateway() {
  const calls = [];
  const errors = [];
  const server = await listen(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    try {
      if (req.method === "GET" && req.url === "/v1/models") {
        res.end(JSON.stringify({
          data: [{
            id: UPSTREAM_MODEL_ID,
            display_name: "Windows Evidence Fixture",
            owned_by: "fixture",
            kind: "chat",
            native_endpoints: ["/v1/chat/completions"]
          }]
        }));
        return;
      }
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const prompt = String(input.messages?.at(-1)?.content || "");
        const isTitle = prompt.startsWith("TITLE REQUEST:");
        calls.push({kind: isTitle ? "title" : "statement", model: input.model, prompt});
        const content = isTitle
          ? "Markdown evidence verification"
          : JSON.stringify({action: "say", text: "The second observation confirms linear vapor pressure scaling [S1]."});
        res.end(JSON.stringify({
          model: input.model,
          choices: [{finish_reason: "stop", message: {content}}]
        }));
        return;
      }
      errors.push(`unexpected gateway request: ${req.method} ${req.url}`);
      res.statusCode = 404;
      res.end(JSON.stringify({error: "unexpected endpoint"}));
    } catch (error) {
      errors.push(String(error));
      res.statusCode = 500;
      res.end(JSON.stringify({error: String(error)}));
    }
  });
  return {server, port: server.address().port, calls, errors};
}

async function withWorkstation(binary, dataDir, env, exercise, lifecycle = null) {
  const child = spawn(binary, ["serve", "-data-dir", dataDir], {
    env, windowsHide: true, stdio: ["ignore", "ignore", "pipe"]
  });
  let log = "";
  let exitedState = null;
  let spawnError = null;
  let failure;
  // Attach error and exit listeners immediately before touching child.stderr
  // so spawn failures such as EMFILE (where stderr may be null) cannot raise
  // an uncaught TypeError or unhandled 'error' event outside try/finally.
  child.on("error", error => { spawnError = error; });
  const exited = new Promise(resolve => {
    child.once("exit", (code, signal) => {
      exitedState = {code, signal};
      resolve(exitedState);
    });
  });
  try {
    if (child.stderr) {
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", chunk => { log = (log + chunk).slice(-8192); });
    }
    const origin = await eventually(() => {
      if (spawnError) throw spawnError;
      if (exitedState) throw Error(`Workstation exited on startup (${exitedState.code}, ${exitedState.signal})\n${log}`);
      return log.match(/(?:^|\n)Sci-Station · (http:\/\/127\.0\.0\.1:\d+) · /)?.[1];
    }, "workstation startup");
    const request = async (route, method = "GET", input, status = 200) => {
      const headers = {Origin: origin, "X-Roundtable": "1", "X-Sci-Station": "1"};
      const multipart = input instanceof FormData;
      if (input !== undefined && !multipart) headers["Content-Type"] = "application/json";
      const response = await fetch(origin + route, {
        method, headers, body: multipart ? input : (input === undefined ? undefined : JSON.stringify(input)),
        signal: AbortSignal.timeout(15000), redirect: "error"
      });
      if (response.status !== status) {
        throw Error(`${method} ${route}: expected HTTP ${status}, got ${response.status}\n${await response.text()}`);
      }
      return response;
    };
    const json = async (...args) => (await request(...args)).json();
    const health = await eventually(() => json("/api/health").catch(() => null), "workspace health");
    assert.equal(health.name, "sci-station");
    assert.ok(health.workspace, "workspace must have a stable identity");
    return await exercise({request, json, origin, workspace: health.workspace});
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    let stopError = null;
    let stopped = Boolean(exitedState);
    try {
      if (!stopped && !child.pid) {
        // Spawn failed (e.g. EMFILE/ENOENT/EACCES) before a child PID existed,
        // so no process is running and 'exit' will never fire.
        stopped = true;
        if (spawnError) stopError = spawnError;
      } else if (!stopped) {
        let killReturnedFalse = false;
        try {
          if (!child.kill() && child.pid && !failure) {
            killReturnedFalse = true;
          }
        } catch (killErr) {
          stopError = killErr;
        }
        const result = await Promise.race([exited, delay(15000, null, {ref: false})]);
        if (!result) {
          try {
            child.kill("SIGKILL");
          } catch (killErr) {
            if (!stopError) stopError = killErr;
          }
          const killed = await Promise.race([exited, delay(5000, null, {ref: false})]);
          if (!killed) {
            if (!stopError) stopError = spawnError || Error("Workstation failed to stop");
          } else {
            stopped = true;
            if (!stopError) stopError = spawnError || Error("Workstation required SIGKILL after shutdown timeout");
          }
        } else {
          stopped = true;
          if (process.platform !== "win32" && !stopError && result.code !== 0) {
            stopError = Error(`Workstation exited with code ${result.code}\n${log}`);
          }
        }
        if (spawnError && (!stopError || killReturnedFalse)) {
          stopError = spawnError;
        } else if (killReturnedFalse && !stopError) {
          stopError = Error("Workstation stopped before shutdown");
        }
      } else {
        // The child already exited before shutdown was requested. Report the
        // unexpected early exit unless the caller already failed with a primary error.
        if (spawnError && !stopError) {
          stopError = spawnError;
        } else if (!failure && !stopError) {
          stopError = Error(`Workstation exited unexpectedly before shutdown (code ${exitedState.code}, signal ${exitedState.signal})\n${log}`);
        }
      }
    } catch (error) {
      if (!stopError) stopError = error;
    } finally {
      if (!stopped && child.pid) {
        if (lifecycle) lifecycle.unconfirmedChildExit = true;
        if (!stopError) stopError = spawnError || Error("Workstation failed to stop");
        if (stopError && typeof stopError === "object") stopError.unconfirmedProcessExit = true;
        if (failure && typeof failure === "object") failure.unconfirmedProcessExit = true;
      }
      child.stderr?.destroy();
      child.unref();
    }
    if (!failure && stopError) throw stopError;
  }
}

async function attachMarkdownBody(app, paper, markdown, filename = "paper.md") {
  const form = new FormData();
  form.append("revision", String(paper.revision));
  form.append("file", new Blob([Buffer.from(markdown, "utf8")], {type: "text/markdown"}), filename);
  return app.json(`${papersRoute}/${paper.id}/body`, "POST", form, 200);
}

async function runSingleSeatWithPaperMarkdown(app, gateway, project, paper, fixture, topic) {
  const preview = await app.json(labSourcesRoute + "preview", "POST", {
    projectId: project.id,
    workflow: "paper-reading",
    location: {kind: "paper-markdown", id: paper.id},
    line: fixture.targetLine
  }, 200);
  assert.equal(preview.line, fixture.targetLine);
  assert.equal(preview.heading, fixture.targetHeading);
  assert.equal(preview.offset, fixture.offset);
  assert.equal(preview.hash, fixture.sha256);
  assert.ok(preview.text.startsWith(fixture.quote), "preview at target line must start with the selected passage");

  const prepared = await app.json(labSourcesRoute + "prepare", "POST", {
    projectId: project.id,
    workflow: "paper-reading",
    citations: [{
      kind: "paper-markdown",
      id: paper.id,
      offset: fixture.offset,
      hash: preview.hash,
      quote: fixture.quote
    }]
  }, 200);
  assert.equal(prepared.length, 1);
  assert.ok(prepared[0].excerpt.includes(`"lineStart":${fixture.targetLine}`),
    "prepared citation metadata must record lineStart for the second copy");

  // Use canonical projectId and omit retired legacy fields so this check works
  // cleanly on post-#90 main.
  const session = await app.json(sessionsRoute, "POST", {
    topic,
    projectId: project.id,
    members: [{model: MODEL_ID, effort: "auto"}],
    preset: "work",
    start_agenda_draft: false,
    material_ids: prepared.map(item => item.id)
  }, 201);
  assert.equal(session.project_id, project.id);

  const beforeCalls = gateway.calls.length;
  const sessionPath = `${sessionsRoute}/${session.id}`;
  await app.json(`${sessionPath}/run`, "POST", {expected_round: 0}, 202);
  const done = await eventually(async () => {
    const current = await app.json(sessionPath);
    return current.status !== "running" && current;
  }, "evidence discussion round");
  assert.equal(done.status, "ready", JSON.stringify(done.rounds));
  assert.equal(done.rounds.length, 1);
  assert.equal(done.rounds[0].turns.length, 1);
  const turn = done.rounds[0].turns[0];
  assert.equal(turn.status, "done");
  assert.ok(turn.text.includes("[S1]"));

  const statements = gateway.calls.slice(beforeCalls).filter(call => call.kind === "statement");
  assert.equal(statements.length, 1);
  assert.ok(statements[0].prompt.includes(fixture.quote), "model prompt must receive the exact selected excerpt");
  assert.ok(!statements[0].prompt.includes(fixture.firstCopyAnchor),
    "model prompt must not receive the unselected first copy's context");

  return {session, sessionPath, reviewRoute: `${sessionPath}/research-reviews`, turnId: `round-1-${turn.seat}`};
}

function assertMarkdownEvidence(evidence, projectID, paperID, fixture, meetingID, turnID) {
  assert.equal(evidence.paperId ?? "", "", "paper-markdown evidence must stay distinct from PDFKit paperId locators");
  assert.equal(evidence.page ?? 0, 0, "paper-markdown evidence must not carry a PDF page number");
  assert.equal(evidence.selectionStart, undefined, "paper-markdown evidence must not carry PDF UTF-16 selectionStart");
  assert.equal(evidence.selectionEnd, undefined, "paper-markdown evidence must not carry PDF UTF-16 selectionEnd");
  assert.equal(evidence.sourceHash, fixture.sha256);
  assert.equal(evidence.quote, fixture.quote);
  assert.equal(evidence.meetingId, meetingID);
  assert.equal(evidence.turnId, turnID);
  assert.deepEqual(evidence.source, {
    projectId: projectID,
    kind: "paper-markdown",
    id: paperID,
    offset: fixture.offset,
    end: fixture.end
  });
}

function excerptRoute(projectID, paperID, fixture, hash = fixture.sha256) {
  const query = new URLSearchParams({
    offset: String(fixture.offset),
    end: String(fixture.end),
    fingerprint: hash
  });
  return `${projectsRoute}/${projectID}/source-excerpts/paper-markdown/${paperID}?${query}`;
}

function assertResolvedExcerpt(excerpt, fixture, expectedTitle, expectedRevision = 1) {
  assert.equal(excerpt.title, expectedTitle);
  assert.equal(excerpt.revision, expectedRevision);
  assert.equal(excerpt.line, fixture.targetLine);
  assert.equal(excerpt.column, fixture.targetColumn);
  assert.equal(excerpt.quote, fixture.quote);
  assert.ok(excerpt.before.includes(fixture.beforeAnchor),
    `excerpt.before must contain second copy context, got: ${JSON.stringify(excerpt.before)}`);
  assert.ok(!excerpt.before.includes(fixture.firstCopyAnchor),
    "excerpt.before must not fall back to the first copy's context");
  assert.ok(excerpt.after.includes(fixture.afterAnchor),
    `excerpt.after must contain second copy trailing context, got: ${JSON.stringify(excerpt.after)}`);
}

async function runSmoke({binaryArg, dataDirArg, registryArg, tempParentArg, metadataPathArg}) {
  const fixture = buildEvidenceFixture();
  const binary = await realpath(binaryArg);
  const tempParent = await realpath(tempParentArg || tmpdir());

  // Validate preserved paths BEFORE creating any scratch directory so rejected
  // arguments never leave temporary directories behind.
  const preserveDataDir = Boolean(dataDirArg);
  const preserveRegistry = Boolean(registryArg);
  if (preserveDataDir || preserveRegistry) {
    assert.ok(tempParentArg, "Preserving --data-dir or --registry requires an explicit --temp-parent disposable root");
  }
  const validatedDataDir = preserveDataDir
    ? await assertContainedRealPath(tempParent, dataDirArg, "--data-dir")
    : null;
  const validatedRegistry = preserveRegistry
    ? await assertContainedRealPath(tempParent, registryArg, "--registry")
    : null;

  let scratch = null;
  let dataDir = validatedDataDir;
  let registry = validatedRegistry;
  let gateway = null;
  let primaryError = null;
  const lifecycle = {unconfirmedChildExit: false};
  try {
    scratch = await mkdtemp(path.join(tempParent, "sci-evidence-smoke-"));
    if (!dataDir) dataDir = path.join(scratch, "workstation");
    if (!registry) registry = path.join(scratch, "registry");

    const home = path.join(scratch, "home");
    const temp = path.join(scratch, "temp");
    const env = {
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      TMP: temp, TEMP: temp, TMPDIR: temp, PATH: "",
      SCI_STATION_WORKSPACE_REGISTRY: registry
    };
    if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;

    for (const dir of [home, temp, registry, dataDir]) {
      await mkdir(dir, {recursive: true});
    }
    gateway = await startEvidenceGateway();
    await enableExternalMagpieFixture(dataDir, gateway.port);

    const seeded = await withWorkstation(binary, dataDir, env, async app => {
      const catalog = await app.json("/api/studio/models");
      assert.ok(catalog.models.some(model => model.id === MODEL_ID),
        `expected fixture model ${MODEL_ID} in studio model catalog`);

      const project = await app.json(projectsRoute, "POST", {name: fixture.projectName}, 201);
      assert.equal(project.managedDirectory, true);
      const projectPath = `${projectsRoute}/${project.id}`;
      const listNotes = () => app.json(`${projectPath}/notes`);
      const listReviews = (meetingID) => app.json(`${projectPath}/reviews?meeting=${encodeURIComponent(meetingID)}`);

      // Paper A: stays at revision 1 for accept, replay idempotency, and restart reopen.
      let paperA = await app.json(papersRoute, "POST", {
        title: fixture.paperTitle, project_ids: [project.id], skip_metadata_lookup: true
      }, 201);
      paperA = await attachMarkdownBody(app, paperA, fixture.markdown, "evidence-primary.md");
      assert.equal(paperA.has_pdf, false);
      assert.equal(paperA.markdown_source.origin, "import");
      assert.equal(paperA.markdown_source.revision, 1);
      assert.equal(paperA.markdown_source.sha256, fixture.sha256);

      const runA = await runSingleSeatWithPaperMarkdown(
        app, gateway, project, paperA, fixture, "Verify primary Markdown evidence writeback"
      );
      assert.equal((await listNotes()).length, 0, "discussion must not create notes before human approval");

      // Outcome 1: rejection leaves project notes unchanged.
      const rejectedOp = "1".repeat(32);
      const rejectedDraft = await app.json(runA.reviewRoute, "POST", {
        projectId: project.id,
        operationId: rejectedOp,
        decision: "propose",
        proposal: {
          projectRevision: project.revision,
          turnId: runA.turnId,
          action: "create-note",
          title: fixture.rejectedNoteTitle,
          body: "Draft wording rejected by the researcher."
        }
      }, 201);
      assert.equal(rejectedDraft.status, "pending");
      assert.equal(rejectedDraft.evidence.length, 1);
      assertMarkdownEvidence(rejectedDraft.evidence[0], project.id, paperA.id, fixture, runA.session.id, runA.turnId);
      assert.equal((await listNotes()).length, 0, "pending review must not create a note");

      const rejected = await app.json(runA.reviewRoute, "POST", {
        projectId: project.id, operationId: rejectedOp, decision: "reject", revision: rejectedDraft.revision
      }, 200);
      assert.equal(rejected.status, "rejected");
      const rejectedReplay = await app.json(runA.reviewRoute, "POST", {
        projectId: project.id, operationId: rejectedOp, decision: "reject", revision: rejectedDraft.revision
      }, 200);
      assert.equal(rejectedReplay.status, "rejected");
      await app.request(runA.reviewRoute, "POST", {
        projectId: project.id, operationId: rejectedOp, decision: "accept", revision: rejectedDraft.revision
      }, 409);
      assert.equal((await listNotes()).length, 0, "rejected review must leave project notes unchanged");
      console.log("PASS READ-001 rejection left project notes unchanged and blocked subsequent accept");

      // Outcome 2: acceptance and duplicate operationId replay produce exactly one note.
      const acceptedOp = "2".repeat(32);
      const acceptedDraft = await app.json(runA.reviewRoute, "POST", {
        projectId: project.id,
        operationId: acceptedOp,
        decision: "propose",
        proposal: {
          projectRevision: project.revision,
          turnId: runA.turnId,
          action: "create-note",
          title: fixture.noteTitle,
          body: fixture.noteBody
        }
      }, 201);
      assert.equal(acceptedDraft.status, "pending");
      assert.equal(acceptedDraft.evidence.length, 1);
      assertMarkdownEvidence(acceptedDraft.evidence[0], project.id, paperA.id, fixture, runA.session.id, runA.turnId);

      const accepted = await app.json(runA.reviewRoute, "POST", {
        projectId: project.id, operationId: acceptedOp, decision: "accept", revision: acceptedDraft.revision
      }, 200);
      assert.equal(accepted.status, "accepted");
      assert.ok(accepted.resultId);

      const replayed = await app.json(runA.reviewRoute, "POST", {
        projectId: project.id, operationId: acceptedOp, decision: "accept", revision: acceptedDraft.revision
      }, 200);
      assert.equal(replayed.status, "accepted");
      assert.equal(replayed.resultId, accepted.resultId, "duplicate accept with same operationId must return the same note");

      const notesAfterAccept = await listNotes();
      assert.equal(notesAfterAccept.length, 1, "duplicate accept must not create a second note");
      const savedNote = await app.json(`${projectPath}/notes/${accepted.resultId}`);
      assert.equal(savedNote.id, accepted.resultId);
      assert.equal(savedNote.title, fixture.noteTitle);
      assert.equal(savedNote.paperId, paperA.id);
      assert.ok(savedNote.body.includes(`paper=${paperA.id}`) && savedNote.body.includes(`fingerprint=${fixture.sha256}`),
        "saved note body must include the verified Markdown citation link");
      assert.equal(savedNote.evidence.length, 1);
      assertMarkdownEvidence(savedNote.evidence[0], project.id, paperA.id, fixture, runA.session.id, runA.turnId);

      const liveExcerpt = await app.json(excerptRoute(project.id, paperA.id, fixture));
      assertResolvedExcerpt(liveExcerpt, fixture, fixture.paperTitle, 1);
      console.log("PASS READ-001 accept and duplicate operationId replay persisted one note with exact rune offset");

      // Outcome 3: modifying the Markdown body outside the selected span keeps
      // [offset, end) in-bounds with the same text, so 409 strictly proves
      // source-hash validation rather than range-bounds rejection.
      let paperB = await app.json(papersRoute, "POST", {
        title: fixture.stalePaperTitle, project_ids: [project.id], skip_metadata_lookup: true
      }, 201);
      paperB = await attachMarkdownBody(app, paperB, fixture.markdown, "evidence-stale.md");
      const runB = await runSingleSeatWithPaperMarkdown(
        app, gateway, project, paperB, fixture, "Verify stale Markdown body conflict"
      );

      const staleOp = "3".repeat(32);
      const staleDraft = await app.json(runB.reviewRoute, "POST", {
        projectId: project.id,
        operationId: staleOp,
        decision: "propose",
        proposal: {
          projectRevision: project.revision,
          turnId: runB.turnId,
          action: "create-note",
          title: fixture.staleNoteTitle,
          body: "Pending note whose source Markdown will change outside the selection before approval."
        }
      }, 201);
      assert.equal(staleDraft.status, "pending");

      const updatedPaperB = await attachMarkdownBody(app, paperB, fixture.replacementMarkdown, "evidence-stale-v2.md");
      assert.equal(updatedPaperB.markdown_source.revision, 2);
      assert.equal(updatedPaperB.markdown_source.sha256, fixture.replacementSha256);

      await app.request(runB.reviewRoute, "POST", {
        projectId: project.id, operationId: staleOp, decision: "accept", revision: staleDraft.revision
      }, 409);
      await app.request(excerptRoute(project.id, paperB.id, fixture, fixture.sha256), "GET", undefined, 409);
      const newHashExcerpt = await app.json(excerptRoute(project.id, paperB.id, fixture, fixture.replacementSha256));
      assertResolvedExcerpt(newHashExcerpt, fixture, fixture.stalePaperTitle, 2);

      const notesAfterConflict = await listNotes();
      assert.equal(notesAfterConflict.length, 1, "stale accept conflict must leave project notes unchanged");
      const noteAfterConflict = await app.json(`${projectPath}/notes/${accepted.resultId}`);
      assert.deepEqual(noteAfterConflict, savedNote, "stale accept conflict must not mutate existing note content");
      const reviewsB = await listReviews(runB.session.id);
      assert.equal(reviewsB.find(row => row.id === staleOp)?.status, "pending",
        "stale conflict must keep the pending review unapplied");
      console.log("PASS READ-001 outside-span body change returned HTTP 409 for stale hash, allowed new hash, and left notes intact");

      assert.deepEqual(gateway.errors, []);
      return {
        workspace: app.workspace,
        project,
        paperA,
        paperB,
        meetingA: runA.session.id,
        turnIdA: runA.turnId,
        meetingB: runB.session.id,
        rejectedOp,
        acceptedOp,
        staleOp,
        note: savedNote
      };
    }, lifecycle);

    // Outcome 4 (API restart persistence): restart the executable against the same dataDir & registry.
    const callsBeforeRestart = gateway.calls.length;
    await withWorkstation(binary, dataDir, env, async app => {
      assert.equal(app.workspace, seeded.workspace);
      const projectPath = `${projectsRoute}/${seeded.project.id}`;
      const notes = await app.json(`${projectPath}/notes`);
      assert.equal(notes.length, 1);
      const savedNote = await app.json(`${projectPath}/notes/${seeded.note.id}`);
      assert.deepEqual(savedNote, seeded.note);
      assertMarkdownEvidence(savedNote.evidence[0], seeded.project.id, seeded.paperA.id, fixture,
        seeded.meetingA, seeded.turnIdA);

      const reviewsA = await app.json(`${projectPath}/reviews?meeting=${encodeURIComponent(seeded.meetingA)}`);
      assert.equal(reviewsA.find(row => row.id === seeded.rejectedOp)?.status, "rejected");
      const persistedAccept = reviewsA.find(row => row.id === seeded.acceptedOp);
      assert.equal(persistedAccept?.status, "accepted");
      assert.equal(persistedAccept?.resultId, seeded.note.id);
      const reviewsB = await app.json(`${projectPath}/reviews?meeting=${encodeURIComponent(seeded.meetingB)}`);
      assert.equal(reviewsB.find(row => row.id === seeded.staleOp)?.status, "pending");

      const reopenedExcerpt = await app.json(excerptRoute(seeded.project.id, seeded.paperA.id, fixture));
      assertResolvedExcerpt(reopenedExcerpt, fixture, fixture.paperTitle, 1);
      await app.request(excerptRoute(seeded.project.id, seeded.paperB.id, fixture, fixture.sha256), "GET", undefined, 409);

      assert.equal(gateway.calls.length, callsBeforeRestart, "restart verification must not invoke the model again");
      assert.deepEqual(gateway.errors, []);
      console.log("PASS READ-001 restart retained workspace ID, review decisions, note evidence, exact rune offsets, and stale conflict");
    }, lifecycle);

    const summary = {
      workspace: seeded.workspace,
      projectId: seeded.project.id,
      projectName: fixture.projectName,
      paperId: seeded.paperA.id,
      paperTitle: fixture.paperTitle,
      noteId: seeded.note.id,
      noteTitle: fixture.noteTitle,
      quote: fixture.quote,
      sourceHash: fixture.sha256,
      offset: fixture.offset,
      end: fixture.end,
      targetLine: fixture.targetLine,
      targetColumn: fixture.targetColumn,
      expectedStatus: fixture.expectedStatus,
      beforeAnchor: fixture.beforeAnchor,
      afterAnchor: fixture.afterAnchor,
      firstCopyAnchor: fixture.firstCopyAnchor
    };
    if (metadataPathArg) {
      await writeFile(path.resolve(metadataPathArg), JSON.stringify(summary, null, 2) + "\n", "utf8");
    }
    return summary;
  } catch (error) {
    primaryError = error;
    if (lifecycle.unconfirmedChildExit && primaryError && typeof primaryError === "object") {
      primaryError.unconfirmedProcessExit = true;
    }
    throw error;
  } finally {
    const cleanupErrors = [];
    if (gateway) {
      try {
        await closeServer(gateway.server);
      } catch (err) {
        cleanupErrors.push(err);
      }
    }
    // When dataDir/registry are not preserved, both live inside scratch, so
    // removing scratch sequentially avoids concurrent parent/child rm races on NTFS.
    // Never delete scratch if a spawned serve process still has not confirmed exit.
    if (scratch) {
      if (lifecycle.unconfirmedChildExit) {
        console.error(`Skipped deleting ${scratch} because packaged serve process exit was not confirmed.`);
      } else {
        try {
          await rm(scratch, {recursive: true, force: true, maxRetries: 3});
        } catch (err) {
          cleanupErrors.push(err);
        }
      }
    }
    if (cleanupErrors.length > 0) {
      if (primaryError) {
        for (const err of cleanupErrors) {
          console.error("Secondary cleanup error after primary failure:", err);
        }
      } else {
        throw cleanupErrors[0];
      }
    }
  }
}

async function verifyNativeWindowRoute(registryArg, metadataPathArg) {
  const registry = path.resolve(registryArg);
  assert.match(path.basename(path.dirname(registry)), /^SciStationSmoke-[0-9a-f]{32}$/i,
    "registry must belong to an isolated SciStationSmoke profile");
  const metadata = JSON.parse(await readFile(path.resolve(metadataPathArg), "utf8"));
  const tickets = (await readdir(registry)).filter(name => /^port-[0-9]+$/.test(name));
  assert.equal(tickets.length, 1, `Expected one running window port ticket in ${registry}, found ${tickets.length}`);
  const ticketWorkspaceID = (await readFile(path.join(registry, tickets[0]), "utf8")).trim();
  assert.equal(ticketWorkspaceID, metadata.workspace,
    "native window port ticket must preserve the original workspace identity");
  const origin = "http://127.0.0.1:" + Number(tickets[0].slice("port-".length));
  const options = {redirect: "error", signal: AbortSignal.timeout(15000)};

  const workspaceResponse = await fetch(origin + "/api/workspace", options);
  assert.equal(workspaceResponse.status, 200);
  const workspace = await workspaceResponse.json();
  assert.equal(workspace.desktop, true, "verified service must belong to the native desktop window");
  assert.equal(workspace.id, metadata.workspace,
    "native desktop window must restore the original workspace ID across restart");

  const actualRoute = await eventually(async () => {
    const response = await fetch(origin + "/api/workspace/navigation", options);
    if (response.status !== 200) return null;
    const payload = await response.json();
    return typeof payload.route === "string" && payload.route.startsWith("/tools?") ? payload.route : null;
  }, "WebView2 /tools navigation persistence");

  const parsed = new URL(actualRoute, origin);
  assert.equal(parsed.pathname, "/tools");
  assert.equal(parsed.searchParams.get("tab"), "convert");
  assert.equal(parsed.searchParams.get("project"), metadata.projectId);
  assert.equal(parsed.searchParams.get("paper"), metadata.paperId);
  assert.equal(parsed.searchParams.get("fingerprint"), metadata.sourceHash);
  assert.equal(parsed.searchParams.get("offset"), String(metadata.offset));
  assert.equal(parsed.searchParams.get("end"), String(metadata.end));

  console.log(`PASS native WebView2 restored workspace ${workspace.id} and navigated to exact verified locator ${actualRoute}`);
}

function parseCLIArgs(argv) {
  if (argv[0] === "--verify-window") {
    assert.equal(argv.length, 3,
      "Usage: node tests/windows/evidence-writeback-smoke.cjs --verify-window <registry-dir> <metadata-json-path>");
    return {mode: "verify-window", registryArg: argv[1], metadataPathArg: argv[2]};
  }
  const binaryArg = argv[0];
  assert.ok(binaryArg && !binaryArg.startsWith("--"),
    "Specify the installed executable path as the first argument");
  const parsed = {mode: "smoke", binaryArg};
  for (let i = 1; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    assert.ok(value !== undefined, `Missing value for ${flag}`);
    if (flag === "--data-dir") parsed.dataDirArg = value;
    else if (flag === "--registry") parsed.registryArg = value;
    else if (flag === "--temp-parent") parsed.tempParentArg = value;
    else if (flag === "--metadata") parsed.metadataPathArg = value;
    else throw Error(`Unknown argument: ${flag}`);
  }
  return parsed;
}

module.exports = {
  UNCONFIRMED_PROCESS_EXIT_CODE,
  assertIsolatedSubpath,
  buildEvidenceFixture,
  parseCLIArgs,
  runSmoke,
  verifyNativeWindowRoute
};

if (require.main === module) {
  const args = parseCLIArgs(process.argv.slice(2));
  const action = args.mode === "verify-window"
    ? verifyNativeWindowRoute(args.registryArg, args.metadataPathArg)
    : runSmoke(args);
  action.catch(error => {
    console.error(error);
    process.exitCode = error?.unconfirmedProcessExit ? UNCONFIRMED_PROCESS_EXIT_CODE : 1;
  });
}
