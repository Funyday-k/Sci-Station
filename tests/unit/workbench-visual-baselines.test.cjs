"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");
const baselines = require("../smoke/macos/workbench-visual-baselines-smoke.cjs");
const {createFixtureRequest} = require("../smoke/macos/workstation-workflow-smoke.cjs");

test("visual baseline plan preserves the existing six workbench screens and Home accents", () => {
  const plan = baselines.buildCapturePlan().filter(entry => !entry.content);
  const screens = new Set(plan.map(entry => entry.screen));
  assert.deepEqual(
    [...screens].sort(),
    ["home", "project-overview", "reader", "roundtable-room", "settings-storage", "single-chat"]
  );

  const viewports = new Set(plan.map(entry => entry.viewport));
  assert.deepEqual([...viewports].sort(), ["1380x900", "900x620"]);

  // 6 screens x 2 viewports x 2 locales x 2 themes (terracotta) = 48
  // + 4 additional color themes (iris, teal, amber, blue) on Home only x 2 viewports x 2 locales x 2 themes = 32
  assert.equal(plan.length, 80);

  // Verify all 20 combinations of zh/en x light/dark x 5 color themes exist on Home for both viewports.
  for (const viewport of ["1380x900", "900x620"]) {
    const homeCombos = new Set(
      plan
        .filter(entry => entry.screen === "home" && entry.viewport === viewport)
        .map(entry => `${entry.locale}:${entry.theme}:${entry.colorTheme}`)
    );
    assert.equal(homeCombos.size, 20);
  }

  // Non-Home screens run only the default color theme.
  const nonHomeThemes = new Set(
    plan.filter(entry => entry.screen !== "home").map(entry => entry.colorTheme)
  );
  assert.deepEqual([...nonHomeThemes], ["terracotta"]);

  // Every filename in the plan is unique.
  assert.equal(new Set(plan.map(entry => entry.file)).size, plan.length);
});

test("each populated content screen covers both window sizes and all appearance and locale combinations", () => {
  const plan = baselines.buildCapturePlan();
  const content = plan.filter(entry => entry.content);
  assert.deepEqual([...new Set(content.map(entry => entry.screen))].sort(), [
    "lab-thread", "library-content", "paper-body", "project-content",
    "roundtable-discussion", "roundtable-report", "roundtable-viewpoint", "wiki-reading",
  ]);
  for (const screen of baselines.CONTENT_SCREENS) {
    for (const viewport of baselines.VIEWPORTS) {
      const entries = content.filter(entry => entry.screen === screen.id && entry.viewport === viewport.name);
      assert.equal(entries.length, 20);
      assert.equal(new Set(entries.map(entry => `${entry.locale}:${entry.theme}:${entry.colorTheme}`)).size, 20);
    }
  }
  assert.equal(new Set(plan.map(entry => entry.file)).size, plan.length);
});

test("Roundtable keeps the capture appearance when it restores Studio settings after page bootstrap", async () => {
  const saved = {appearance: "system", color_theme: "terracotta", text_size: "standard", reading_font: "serif"};
  const host = {request: async (route, method, patch) => {
    assert.equal(route, "/api/studio/settings");
    assert.equal(method, "POST");
    return Object.assign(saved, patch);
  }};
  const storage = new Map();
  const root = {dataset: {}, style: {}};
  const browser = vm.createContext({
    localStorage: {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)},
    document: {documentElement: root},
    matchMedia: () => ({matches: false}),
  });
  const session = {evaluate: (fn, arg) => vm.runInContext(`(${fn})(${JSON.stringify(arg)})`, browser)};
  const {RoundtableAppearance} = loadESMInContext("modules/shared/appearance.js", browser);
  const {syncAppearanceFromSettings} = loadESMInContext("modules/studio/settings-bridge.js", browser);

  await baselines.setCaptureAppearance(host, session, {theme: "dark", colorTheme: "teal"});
  const expected = {theme: "dark", colorTheme: "teal", textSize: "standard", readingFont: "serif"};
  RoundtableAppearance.restore();
  assert.deepEqual(root.dataset, expected);
  syncAppearanceFromSettings(RoundtableAppearance, saved);
  assert.deepEqual(root.dataset, expected);
});

test("visual baseline output directory defaults to .tmp/visual-baselines and honors SCI_STATION_*_SCREENSHOT hooks", () => {
  const repoRoot = "/tmp/fake-repo";
  assert.equal(
    baselines.resolveOutputDir(undefined, {}, repoRoot),
    path.join(repoRoot, ".tmp", "visual-baselines")
  );
  assert.equal(
    baselines.resolveOutputDir(undefined, {SCI_STATION_SMOKE_SCREENSHOTS: "/tmp/custom-shots"}, repoRoot),
    path.resolve("/tmp/custom-shots")
  );
  assert.equal(
    baselines.resolveOutputDir(undefined, {SCI_STATION_VISUAL_BASELINES_SCREENSHOTS: "/tmp/vb"}, repoRoot),
    path.resolve("/tmp/vb")
  );
  assert.equal(
    baselines.resolveOutputDir(undefined, {SCI_STATION_SMOKE_SCREENSHOT: "/tmp/one/shot.png"}, repoRoot),
    path.resolve("/tmp/one")
  );
  assert.equal(
    baselines.resolveOutputDir("/tmp/explicit", {SCI_STATION_SMOKE_SCREENSHOTS: "/tmp/ignored"}, repoRoot),
    path.resolve("/tmp/explicit")
  );
});

test("Reader geometry rejects a reverted layout and requires a full measured row of visible PDF height", () => {
  const configuration = {window: [1380, 900], inspectorOpen: false, contextRailOpen: false};
  const before = {configuration, visibleViewportHeight: 610, headerRowHeight: 54.5};
  const after = {...before, visibleViewportHeight: 664.5};
  assert.doesNotThrow(() => baselines.assertReaderHeightGain(before, after));
  assert.throws(() => baselines.assertReaderHeightGain(before, before), /Reader gained 0px/);
  assert.throws(() => baselines.assertReaderHeightGain(before, {...after, visibleViewportHeight: 664}), /expected at least/);
  assert.throws(() => baselines.assertReaderHeightGain(before, {...after, configuration: {...configuration, inspectorOpen: true}}), /settings changed/);
});

test("only current capture plans exercise the post-redesign workspace containers", () => {
  const plan = baselines.buildCapturePlan();
  const reader = plan.find(step => step.screen === "reader" && step.viewport === "1380x900" &&
    step.locale === "zh" && step.theme === "light" && step.colorTheme === "terracotta");
  assert.equal(baselines.checksWorkspaceLayout(reader, "historical"), false);
  assert.equal(baselines.checksWorkspaceLayout(reader, "current"), true);
  assert.equal(baselines.checksWorkspaceLayout(reader), true);
  assert.equal(plan.filter(step => baselines.checksWorkspaceLayout(step, "current")).length, 10);
});

test("only the historical Reader sends the old request header when creating a fixture project", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => Response.json({}, {status: 201}));
  for (const comparison of [undefined, "current", "historical"]) {
    const request = createFixtureRequest("http://127.0.0.1", baselines.readerRequestHeader(comparison));
    await request("/api/research/projects", "POST", {name: "Fixture project"}, 201);
    const headers = new Headers(fetch.mock.calls.at(-1).arguments[1].headers);
    assert.equal(headers.get("X-Sci-Station"), comparison === "historical" ? null : "1");
    assert.equal(headers.get("X-Roundtable"), comparison === "historical" ? "1" : null);
  }
});

test("the Reader reference can be seeded without a model catalog", async () => {
  const host = {request: async route => {
    assert.ok(route.startsWith("/api/research/"), `unexpected Reader fixture request: ${route}`);
    return {id: route};
  }};

  const {project, paper} = await baselines.seedSyntheticFixtures(host, [{screen: "reader"}]);
  assert.equal(project.id, "/api/research/projects");
  assert.equal(paper.id, "/api/research/papers");
});

test("the full capture seeds both external seats and reads the published board", async () => {
  const studioRequests = [];
  const host = {request: async (route, method = "GET", body) => {
    if (route.startsWith("/api/research/")) return {id: "research-fixture"};
    studioRequests.push({route, method});
    if (method === "POST") {
      assert.deepEqual(body.members.map(member => member.model),
        ["external-magpie/fixture/first", "external-magpie/fixture/second"]);
      return {id: "meeting"};
    }
    return {board: {state: "published"}};
  }};

  const {meeting} = await baselines.seedSyntheticFixtures(host, baselines.buildCapturePlan());
  assert.equal(meeting.id, "meeting");
  assert.deepEqual(studioRequests, [
    {route: "/api/studio/sessions", method: "POST"},
    {route: "/api/studio/sessions/meeting", method: "GET"},
  ]);
});

test("the packaged default UI covers Library, localized commands, Roundtable and Settings", () => {
  const plan = baselines.modernCapturePlan();
  assert.equal(new Set(plan.map(step => step.file)).size, plan.length);
  for (const viewport of baselines.VIEWPORTS) {
    for (const locale of ["zh", "en"]) {
      for (const theme of ["light", "dark"]) {
        const steps = plan.filter(step => step.width === viewport.width && step.height === viewport.height &&
          step.locale === locale && step.theme === theme);
        assert.deepEqual(steps.filter(step => step.colorTheme === "codex-gray").map(step => step.screen),
          ["library", "commands", "roundtable", "settings"]);
        assert.deepEqual(steps.filter(step => step.screen === "library").map(step => step.colorTheme),
          ["codex-gray", "clean", ...baselines.COLOR_THEMES]);
      }
    }
  }
});

test("classic captures keep route scope, parameters and fragment", () => {
  const url = baselines.classicUrl("http://localhost:8010", "/reader?project=p&paper=one%2Btwo#notes");
  assert.equal(url, "http://localhost:8010/reader?project=p&paper=one%2Btwo&ui=classic#notes");
});
