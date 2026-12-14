"use strict";

// Pass a built workstation .app. Only the re-signed test copy contains the
// driver. The native picker callback supplies the second disposable root.
const assert = require("node:assert/strict");
const {mkdtemp, mkdir, writeFile, realpath, rm} = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  buildNativeFixture, webkitDriver, fixtureHome, listen, closeServer, localGateway, launch, eventually
} = require("./workstation-workflow-smoke.cjs");

async function main() {
  assert.equal(process.platform, "darwin");
  assert.ok(process.argv[2], "Pass the built workstation .app");
  const bundle = await realpath(process.argv[2]);
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "sci-menu-window-")));
  let app, gateway;
  try {
    const executable = await buildNativeFixture(bundle, base);
    gateway = await localGateway();
    const spec = path.join(base, "Fixture.app", "Contents", "Resources", "sci-station.agent.js");
    await mkdir(path.dirname(spec), {recursive: true});
    await writeFile(spec, "// Registration fixture.\n");

    const second = path.join(base, "second");
    await mkdir(second);
    await writeFile(path.join(second, ".sci-station-desktop"), "sci-station desktop workspace v1\n");
    const environment = await fixtureHome(base, gateway.port, spec);
    const mailbox = path.join(base, "driver");
    const browser = await webkitDriver(mailbox);
    const available = await listen();
    const port = available.address().port;
    await closeServer(available);
    app = await launch(executable, port, path.join(base, "first"), {
      // The classic Studio and Settings documents have distinct capability lifetimes.
      ...environment, SCI_STATION_MODERN_UI: "0", SCI_STATION_WORKFLOW_DRIVER_DIR: mailbox, SCI_STATION_WORKFLOW_SECOND_ROOT: second
    }, "app", browser.quit);

    const ui = browser.ui;
    const checkMenu = async (language, labels, roundtable) => {
      await app.request("/api/research/interface", "PATCH", {language});
      const menu = await eventually(async () => {
        const items = await browser.native({workspaceMenu: true});
        return items.some(item => item.title === labels[0]) && items;
      }, `localized ${language} Workspace menu`);
      const destinations = menu.filter(item => labels.includes(item.title));
      assert.deepEqual(destinations.map(item => item.title), labels);
      assert.deepEqual(destinations.find(item => item.title === "AI").children.map(item => item.title), ["Chat", roundtable]);
    };
    const waitRoute = (pathname, params = {}) => eventually(() => ui.evaluate(([pathname, params]) => {
      const search = new URLSearchParams(location.search);
      return location.pathname === pathname && Object.entries(params).every(([key, value]) => search.get(key) === value);
    }, [pathname, params]), `${pathname} ${JSON.stringify(params)}`);
    const invoke = async (...workspaceMenuItem) => assert.ok(await browser.native({workspaceMenuItem}));
    await checkMenu("zh-Hans", ["首页", "项目", "文献库", "AI", "日历与任务", "设置…"], "圆桌");
    await checkMenu("en", ["Home", "Projects", "Library", "AI", "Calendar & tasks", "Settings…"], "Roundtable");
    const proofs = () => ui.evaluate(() => ({
      cli: typeof window.sciStationCLIEditSession === "string",
      credential: typeof window.sciStationCredentialSession === "string"
    }));
    const hasBoth = async () => {
      const presence = await proofs();
      return presence.cli && presence.credential;
    };
    await ui.navigate(app.origin + "/studio");
    await eventually(hasBoth, "both scoped capabilities");
    assert.ok(await browser.native({captureProof: true}));
    assert.ok(await browser.native({homeMenu: true}));
    await eventually(() => ui.evaluate(() => location.pathname === "/research"), "native Home menu navigation");
    assert.deepEqual(await proofs(), {cli: false, credential: false});
    console.log("PASS native Command-1 reached Research. Both capabilities were present in Studio and absent on Home.");

    await invoke("Library");
    await waitRoute("/research", {view: "papers", project: null});
    await invoke("Calendar & tasks");
    await waitRoute("/research", {view: "tasks", tab: "calendar", project: null});
    await invoke("Projects");
    await waitRoute("/research", {view: "projects", project: null});
    const waitForAI = projectId => eventually(() => ui.evaluate(async id => {
      const {SciStationNav} = await import("/static/modules/shell/workspace-nav.js");
      return SciStationNav.aiAvailable(id);
    }, projectId), projectId ? "project AI is ready" : "global AI is ready");
    await waitForAI("");
    assert.ok(await browser.native({chatMenu: true}));
    await waitRoute("/lab", {project: null});
    await invoke("AI", "Roundtable");
    await waitRoute("/studio", {project: null});

    const project = await app.request("/api/research/projects", "POST", {name: "Native menu fixture"}, 201);
    const projectRoute = `/research?project=${project.id}`;
    await ui.navigate(app.origin + projectRoute);
    await waitForAI(project.id);
    await invoke("AI", "Roundtable");
    await waitRoute("/studio", {project: project.id});
    await waitForAI(project.id);
    assert.ok(await browser.native({chatMenu: true}));
    await waitRoute("/lab", {project: project.id});

    await ui.navigate(app.origin + projectRoute);
    assert.ok(await browser.native({settingsMenu: true}));
    await waitRoute("/settings", {project: project.id});
    await ui.visible('#settings-tab-general[aria-selected="true"]');
    assert.equal(await ui.evaluate(() => new URL(document.getElementById("workspace-settings-back").href).searchParams.get("project")), project.id);
    assert.ok(await browser.native({homeMenu: true}));
    await waitRoute("/research", {project: null});
    console.log("PASS Workspace menu opened Projects, Library, Calendar & tasks, global and project-scoped AI modes, and Settings with the project return location.");

    const setAI = async (enabled, projectId = "") => {
      const path = "/api/research/modules" + (projectId ? `?project=${projectId}` : "");
      const {revision} = await app.request(path);
      await app.request(path, "PATCH", {action: "set", id: "ai-lab", enabled, revision});
    };
    const waitMenuAI = enabled => eventually(async () => {
      const items = await browser.native({workspaceMenu: true});
      const modes = items.find(item => item.title === "AI")?.children;
      return modes?.length === 2 && modes.every(item => item.enabled === enabled);
    }, `both native AI menu entries ${enabled ? "enabled" : "disabled"} in the current scope`);
    await setAI(false);
    await waitMenuAI(false);
    await ui.navigate(app.origin + projectRoute);
    await setAI(true, project.id);
    await waitMenuAI(true);
    await setAI(false, project.id);
    await waitMenuAI(false);
    await setAI(true);
    await ui.navigate(app.origin + "/research");
    await waitMenuAI(true);

    await ui.navigate(app.origin + "/settings?section=models");
    await ui.visible('#settings-tab-models[aria-selected="true"]');
    await ui.visible("#provider-profiles");
    await ui.visible("#btn-empty-add-model:enabled");
    assert.deepEqual(await proofs(), {cli: false, credential: true});
    assert.equal(await ui.evaluate(() => typeof window.sciStationConnectorReview === "undefined" &&
      typeof window.sciStationConnectorSession === "undefined"), true);
    assert.equal(await ui.evaluate(() => document.getElementById("provider-editor").open), false);
    await ui.click("#btn-empty-add-model");
    await ui.set("#provider-name", "Menu smoke provider");
    await ui.set("#provider-url", `http://127.0.0.1:${gateway.port}/v1`);
    await ui.set("#provider-model", "fixture-model");
    await ui.click("#provider-advanced > summary");
    await ui.set("#provider-max-tokens", "1024");
    await ui.click("#provider-save");
    await ui.visible("#provider-list button[data-provider-edit]");
    await ui.click("#provider-editor-cancel");

    await ui.navigate(app.origin + "/research");
    await ui.navigate(app.origin + "/settings?section=models");
    await eventually(() => ui.evaluate(() => location.pathname === "/settings" &&
      new URLSearchParams(location.search).get("section") === "models"), "Settings model deep link");
    await ui.visible('#settings-tab-models[aria-selected="true"]');
    await ui.visible("#provider-profiles");
    assert.equal(await ui.evaluate(() => document.getElementById("provider-editor").open), false);
    await ui.click("#provider-list button[data-provider-edit]");
    if (!await ui.evaluate(() => document.getElementById("provider-slot-details").open)) {
      await ui.click("#provider-slot-details > summary");
    }
    await ui.visible("#provider-key:enabled");
    assert.equal((await ui.visible("#provider-key")).value, "");
    assert.equal((await ui.visible("#provider-name")).value, "Menu smoke provider");
    assert.equal((await ui.visible("#provider-model")).value, "fixture-model");
    console.log("PASS Settings saved a direct provider and reloaded it with API key controls enabled.");

    assert.ok(await browser.native({openSecondRoot: true}));
    const next = await eventually(async () => {
      const current = await ui.evaluate(() => location.origin);
      return current !== app.origin && current.startsWith("http://127.0.0.1:") && current;
    }, "native Open Workspace on the second fixture root", 15000);
    await ui.navigate(next + "/studio");
    await eventually(hasBoth, "new root capabilities");
    assert.equal(await browser.native({checkOldProof: true}), 403);
    console.log("PASS native Command-O switched roots. The new Studio acquired the capabilities and rejected the old CLI proof with HTTP 403.");
  } finally {
    try {
      if (app) await app.close();
    } finally {
      try {
        if (gateway) await closeServer(gateway.server);
      } finally {
        await rm(base, {recursive: true, force: true});
      }
    }
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
