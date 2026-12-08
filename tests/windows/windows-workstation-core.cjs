"use strict";

// Usage: node tests/windows/windows-workstation-core.cjs <installed-executable> [temporary-parent]
// Run alongside the native Windows window smoke. This runs the same installed
// binary in serve mode to check storage, API behavior and recovery separately.
const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const {createHash} = require("node:crypto");
const {once} = require("node:events");
const {mkdir, mkdtemp, realpath, rm, writeFile} = require("node:fs/promises");
const {tmpdir} = require("node:os");
const path = require("node:path");
const {setTimeout: delay} = require("node:timers/promises");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");
const {closeServer, eventually, localGateway, sourcePDF, enableExternalMagpieFixture, externalMagpieModel} = require("../smoke/macos/workstation-workflow-smoke.cjs");

const projects = "/api/research/projects";
const papers = "/api/research/papers";
const sessions = "/api/studio/sessions";
const members = ["fixture/first", "fixture/second"].map(id => ({model: externalMagpieModel(id), effort: "auto"}));
const noteName = "fixture.md";
const note = "# Fixture project\nA file within the managed project folder.\n";

async function withWorkstation(binary, dataDir, env, exercise) {
  const child = spawn(binary, ["serve", "-data-dir", dataDir], {
    env, windowsHide: true, stdio: ["ignore", "ignore", "pipe"]
  });
  let log = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { log = (log + chunk).slice(-8192); });
  let ending;
  const exited = once(child, "exit").then(
    ([code, signal]) => ending = {code, signal},
    error => ending = {error}
  );
  let failure;
  try {
    const origin = await eventually(() => {
      if (ending?.error) throw ending.error;
      if (ending) throw Error(`Workstation exited on startup (${ending.code}, ${ending.signal})\n${log}`);
      return log.match(/(?:^|\n)Sci-Station · (http:\/\/127\.0\.0\.1:\d+) · /)?.[1];
    }, "workstation startup");
    const request = async (route, method = "GET", input, status = 200) => {
      const headers = {Origin: origin, "X-Sci-Station": "1"};
      const multipart = input instanceof FormData;
      if (input !== undefined && !multipart) headers["Content-Type"] = "application/json";
      const response = await fetch(origin + route, {
        method, headers, body: multipart ? input : JSON.stringify(input),
        signal: AbortSignal.timeout(10000), redirect: "error"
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
    return await exercise({request, json, workspace: health.workspace});
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      if (!child.kill() && child.pid && !failure) throw Error("Workstation stopped before the restart");
      const result = await Promise.race([exited, delay(15000, null, {ref: false})]);
      if (!result) {
        child.kill("SIGKILL");
        await exited;
        throw Error("Workstation failed to stop");
      }
      // Node terminates Windows children directly. Every fixture write has
      // already returned before shutdown. Native window shutdown is separate.
      if (process.platform !== "win32") assert.equal(result.code, 0, log);
    } catch (error) {
      if (!failure) throw error;
    }
  }
}

async function runSession(app, id, expected, gateway) {
  const route = sessions + "/" + id;
  const before = gateway.calls.length;
  await app.json(route + "/run", "POST", {expected_round: 0}, 202);
  const state = await eventually(async () => {
    const current = await app.json(route);
    return current.status !== "running" && current;
  }, "saved round " + id);
  assert.equal(state.status, "ready", JSON.stringify(state.rounds));
  assert.equal(state.rounds.length, 1);
  const turns = state.rounds[0].turns;
  assert.deepEqual(turns.map(turn => turn.model), expected);
  assert.ok(turns.every(turn => turn.status === "done" && turn.text.trim()));
  assert.deepEqual(gateway.calls.slice(before).filter(call => call.kind === "statement").map(call => externalMagpieModel(call.model)).sort(),
    expected.slice().sort(), "every turn must reach the local model fixture");
  return turns;
}

async function readOriginal(app, paperID, bytes, hash) {
  const response = await app.request(papers + "/" + paperID + "/pdf");
  assert.equal(response.headers.get("Content-Type"), "application/pdf");
  assert.equal(response.headers.get("ETag"), JSON.stringify(hash));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
}

async function main() {
  const {createSingle} = loadESMInContext("modules/lab/lab-run.js", {});
  const [argument, tempParent = tmpdir()] = process.argv.slice(2);
  assert.ok(argument && process.argv.length <= 4, "Specify the installed executable and optionally a temporary parent directory");
  const binary = await realpath(argument);
  const base = await mkdtemp(path.join(await realpath(tempParent), "sci-workstation-core-"));
  const home = path.join(base, "home");
  const temp = path.join(base, "temp");
  const dataDir = path.join(base, "workstation");
  const other = path.join(base, "unapproved-project");
  const env = {
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    TMP: temp, TEMP: temp, TMPDIR: temp, PATH: "",
    SCI_STATION_WORKSPACE_REGISTRY: path.join(base, "registry")
  };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  let gateway;
  try {
    await Promise.all([home, temp, other].map(dir => mkdir(dir)));
    gateway = await localGateway();
    await enableExternalMagpieFixture(dataDir, gateway.port);
    const pdf = sourcePDF();
    const hash = createHash("sha256").update(pdf).digest("hex");
    const seeded = await withWorkstation(binary, dataDir, env, async app => {
      const catalog = await app.json("/api/studio/models");
      assert.deepEqual(catalog.models.map(model => model.id), members.map(member => member.model));
      await app.json(projects, "POST", {name: "Unapproved project", path: other}, 403);
      const project = await app.json(projects, "POST", {name: "Core smoke project"}, 201);
      assert.equal(project.managedDirectory, true);
      assert.match(project.id, /^[a-f0-9]{32}$/);
      assert.equal(await realpath(project.path), path.join(await realpath(dataDir), "research", "workspaces", project.id));
      await writeFile(path.join(project.path, noteName), note, {flag: "wx"});
      console.log("PASS managed project created; unapproved external directory rejected");

      const upload = new FormData();
      upload.append("metadata", JSON.stringify({title: "Fixture PDF", project_ids: [project.id], skip_metadata_lookup: true}));
      upload.append("file", new Blob([pdf], {type: "application/pdf"}), "fixture.pdf");
      const paper = await app.json(papers, "POST", upload, 201);
      assert.equal(paper.file_sha256, hash);
      assert.deepEqual(paper.project_ids, [project.id]);
      await readOriginal(app, paper.id, pdf, hash);
      console.log("PASS local PDF imported and original bytes retrieved");

      const createChat = (route, method, input) => app.json(route, method, input, 201);
      const single = await createSingle(createChat, project,
        "First question in an isolated chat", members[0], "work", []);
      const singleTurns = await runSession(app, single.id, [members[0].model], gateway);
      const room = await app.json(sessions, "POST", {
        topic: "Roundtable in the same project", projectId: project.id,
        members, preset: "work", start_agenda_draft: false
      }, 201);
      const file = await app.json(sessions + "/" + room.id + "/file?path=" + noteName);
      assert.equal(file.text, note);
      const roomTurns = await runSession(app, room.id, members.map(member => member.model), gateway);
      assert.equal(single.project_id, project.id);
      assert.equal(room.project_id, project.id);
      assert.deepEqual(gateway.errors, []);
      console.log("PASS single chat, two-seat Roundtable and authorized project-file read");
      return {workspace: app.workspace, project, paper, single, singleTurns, room, roomTurns};
    });

    const completedCalls = gateway.calls.length;
    await withWorkstation(binary, dataDir, env, async app => {
      assert.equal(app.workspace, seeded.workspace);
      const stored = (await app.json(projects)).find(project => project.id === seeded.project.id);
      assert.deepEqual(stored, seeded.project);
      await readOriginal(app, seeded.paper.id, pdf, hash);
      const file = await app.json(sessions + "/" + seeded.room.id + "/file?path=" + noteName);
      assert.equal(file.text, note);
      const history = await app.json(sessions);
      assert.deepEqual(history.sessions.map(entry => entry.id).sort(), [seeded.single.id, seeded.room.id].sort());
      for (const [previous, turns] of [[seeded.single, seeded.singleTurns], [seeded.room, seeded.roomTurns]]) {
        const session = await app.json(sessions + "/" + previous.id);
        assert.equal(session.project_id, seeded.project.id);
        assert.equal(session.topic, previous.topic);
        assert.deepEqual(session.rounds[0].turns, turns);
      }
      assert.equal(gateway.calls.length, completedCalls);
      assert.deepEqual(gateway.errors, []);
      console.log("PASS restart retained workspace, project, original PDF and both transcripts");
    });
  } finally {
    try {
      if (gateway) await closeServer(gateway.server);
    } finally {
      await rm(base, {recursive: true, force: true, maxRetries: 3});
    }
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
