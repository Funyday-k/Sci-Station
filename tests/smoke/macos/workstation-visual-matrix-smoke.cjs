"use strict";

// Compare the production preview surfaces in a disposable native WKWebView.
// Usage: node tests/smoke/macos/workstation-visual-matrix-smoke.cjs <app-bundle> <output-dir> [--reference|--short-display]
// Use --reference with the original checkout to capture its behavior and findings.
const assert = require("node:assert/strict");
const {mkdir, mkdtemp, realpath, rm, writeFile} = require("node:fs/promises");
const {tmpdir} = require("node:os");
const path = require("node:path");
const {
  buildNativeFixture, closeServer, enableExternalMagpieFixture, eventually,
  externalMagpieModel, fixtureHome, launch, listen, localGateway, webkitDriver,
} = require("./workstation-workflow-smoke.cjs");
const {VIEWPORTS, LOCALES, THEMES, COLOR_THEMES, setCaptureAppearance} = require("./workbench-visual-baselines-smoke.cjs");
const {auditAppearance} = require("./workstation-visual-audit.cjs");

const scenarios = [
  {id: "home", url: "/research", ready: "#main[aria-busy=false]"},
  {id: "projects", url: "/research?view=projects", ready: "#main[aria-busy=false]"},
  {id: "new-project", url: "/research?view=projects&command=newProject", ready: "#project-editor[open]"},
  {id: "ask-ai", url: "/research", click: "#shell-assist", ready: "#rail-prompt"},
  {id: "models", url: "/settings?section=models", ready: "#settings-panel-models:not([hidden])"},
  {id: "ai-cli", url: "/settings?section=ai", ready: "#settings-panel-ai:not([hidden])"},
  {id: "prompts", url: "/prompts", ready: "#view-prompts", newSurface: true},
  {id: "prompt-authoring", url: "/prompts", click: "#btn-ai-assist-prompts", ready: "#rail-prompt", newSurface: true},
  {id: "chat", url: "/lab", ready: "#question"},
  {id: "chat-history", ready: "#workspace-session-sidebar:not([hidden])", click: "#workspace-session-toggle", newSurface: true},
  {id: "roundtable-setup", url: "/studio", ready: "#create-form #new-topic"},
  {id: "roundtable-discussion", ready: "#run-form #run-note"},
];

async function fixture(base, bundle) {
  const gateway = await localGateway();
  try {
    const dataDir = path.join(base, "workspace");
    const connectionSpec = path.join(base, "Fixture.app", "Contents", "Resources", "sci-station.agent.js");
    await mkdir(path.dirname(connectionSpec), {recursive: true});
    await writeFile(connectionSpec, "// Local model fixture.\n");
    const env = await fixtureHome(base, gateway.port, connectionSpec);
    await enableExternalMagpieFixture(dataDir, gateway.port);
    const binary = await buildNativeFixture(bundle, base);
    const portReservation = await listen();
    const port = portReservation.address().port;
    await closeServer(portReservation);
    const mailbox = path.join(base, "driver");
    const browser = await webkitDriver(mailbox);
    const app = await launch(binary, port, dataDir, {
      ...env, TMPDIR: base + "/", SCI_STATION_WORKFLOW_DRIVER_DIR: mailbox, SCI_STATION_DEV_UI_KIT: "1",
    }, "app", browser.quit, {PATH: "/usr/bin:/bin:/opt/homebrew/bin", LANG: "en_US.UTF-8", NO_PROXY: "127.0.0.1,localhost"});
    return {app, browser, gateway};
  } catch (error) {
    await closeServer(gateway.server);
    throw error;
  }
}

async function seed(app) {
  const project = await app.request("/api/research/projects", "POST", {
    name: "LongUnspacedResearchProjectNameForChromaticAndBilingualWorkbenchLayoutChecks".repeat(2),
    description: "A synthetic project description for visual verification.",
  }, 201);
  await app.request("/api/research/projects", "POST", {name: "第二个示例科研项目"}, 201);
  const meeting = await app.request("/api/studio/sessions", "POST", {
    topic: "A discussion of the synthetic analysis methods and source evidence",
    projectId: project.id,
    members: ["fixture/first", "fixture/second"].map(id => ({model: externalMagpieModel(id)})),
    preset: "work",
    start_agenda_draft: true,
  }, 201);
  await eventually(async () => (await app.request(`/api/studio/sessions/${meeting.id}`)).board?.state === "published",
    "published synthetic roundtable agenda");
  const chat = await app.request("/api/studio/sessions", "POST", {
    topic: "How do we reproduce the synthetic test result across the two experiments?",
    projectId: project.id,
    members: [{model: externalMagpieModel("fixture/first")}],
    preset: "work",
    conversation_mode: "single",
    start_agenda_draft: false,
  }, 201);
  await app.request(`/api/studio/sessions/${chat.id}/run`, "POST", {expected_round: 0}, 202);
  await eventually(async () => {
    const room = await app.request(`/api/studio/sessions/${chat.id}`);
    return room.rounds?.[0]?.turns?.[0]?.status === "done";
  }, "completed Chat response");
  const scope = "project=" + encodeURIComponent(project.id);
  return {
    "roundtable-discussion": `/studio?session=${encodeURIComponent(meeting.id)}&${scope}`,
    "chat-history": `/lab?run=${encodeURIComponent(chat.id)}&${scope}`,
  };
}

const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));

async function verifyRecorder(browser) {
  const marker = "visual matrix console probe";
  await browser.ui.evaluate(marker => console.error(marker), marker);
  await eventually(async () => {
    const entries = await browser.native({recordErrors: true});
    return entries.some(entry => entry.type === "console.error" && entry.message === marker);
  }, "native console error listener");
}

async function run({app, browser, gateway}, output, mode) {
  const {ui} = browser;
  const fixtureRoutes = await seed(app);
  const manifest = {engine: "WKWebView", userAgent: await ui.evaluate(() => navigator.userAgent), scenarios: []};
  const save = () => writeFile(path.join(output, "matrix.json"), JSON.stringify(manifest, null, 2) + "\n");
  const open = route => ui.navigate(app.origin + route);
  const reference = mode === "--reference";
  const layout = (body) => app.request("/api/research/interface/layout", "PATCH", body, 200);
  const widths = mode === "--short-display" ? VIEWPORTS.map(view => ({...view, height: 620})) : VIEWPORTS;
  const record = async (step, setup, {screenshot = true, scope} = {}) => {
    const {id, viewport, locale, theme, colorTheme, apiLocale} = step;
    const name = `${id}__${viewport.width}x${viewport.height}__${locale}__${theme}__${colorTheme}`;
    const result = {id, viewport: [viewport.width, viewport.height], locale, theme, colorTheme};
    manifest.scenarios.push(result);
    try {
      await setup();
      await ui.evaluate(frame);
      const measured = await ui.evaluate(() => {
        const root = document.documentElement;
        return {width: innerWidth, height: innerHeight, lang: root.lang, theme: root.dataset.theme ?? "light",
          colorTheme: root.dataset.colorTheme, visibility: document.visibilityState};
      });
      result.measured = measured;
      assert.deepEqual(measured, {width: viewport.width, height: viewport.height, lang: apiLocale,
        theme, colorTheme, visibility: "visible"}, name + " requested appearance");
      result.audit = await ui.evaluate(auditAppearance, {scope, id, reference});
      if (screenshot || result.audit.issues.length) {
        result.file = name + ".png";
        await ui.screenshot(path.join(output, result.file));
      }
    } catch (error) {
      result.setupError = String(error);
    }
    result.errors = await browser.native({recordErrors: true});
    if (result.setupError || result.errors.length || result.audit?.issues.length) {
      console.log("GAP", name, result.setupError || JSON.stringify([...result.errors, ...result.audit.issues]));
    }
  };

  try {
    await browser.native({recordErrors: true});
    await open("/research");
    const startupErrors = await browser.native({recordErrors: true});
    manifest.startupErrors = startupErrors;
    await verifyRecorder(browser);
    for (const viewport of widths) {
      await browser.native({viewport: {width: viewport.width, height: viewport.height}});
      await eventually(() => ui.evaluate(({width, height}) => innerWidth === width && innerHeight === height &&
        document.visibilityState === "visible", viewport), `visible WKWebView at ${viewport.width}×${viewport.height}`);
      for (const locale of LOCALES) {
        await app.request("/api/research/interface", "PATCH", {language: locale.apiValue}, 200);
        for (const theme of THEMES) {
          const colors = reference ? ["iris"] : COLOR_THEMES;
          for (const colorTheme of colors) {
            const appearance = {viewport, locale: locale.name, apiLocale: locale.apiValue, theme, colorTheme};
            await setCaptureAppearance(app, ui, appearance);
            await layout({treeExpanded: true, sessionSidebar: false});
            for (const scenario of scenarios) {
              if (reference && scenario.newSurface) continue;
              await record({...appearance, id: scenario.id}, async () => {
                await open(scenario.url ?? fixtureRoutes[scenario.id]);
                if (scenario.click) await ui.click(scenario.click);
                if (scenario.id === "chat-history") await ui.visible("#lab-turns article");
                await eventually(async () => ui.evaluate(({selector, apiLocale, colorTheme, theme}) => {
                  const root = document.documentElement;
                  return root.lang === apiLocale && root.dataset.theme === theme && root.dataset.colorTheme === colorTheme &&
                    [...document.querySelectorAll(selector)].some(node => node.getBoundingClientRect().width > 1);
                }, {selector: scenario.ready, apiLocale: locale.apiValue, colorTheme, theme}), `${scenario.id} loaded`, 3500);
              }, {scope: scenario.id === "new-project" ? "#project-editor" : null, screenshot: colorTheme === "iris"});
              if (scenario.id === "chat-history") await layout({sessionSidebar: false});
            }
            if (!reference && colorTheme === "iris") {
              await record({...appearance, id: "sidebar-drawer"}, async () => {
                await open("/research");
                await ui.visible("#main[aria-busy=false]");
                if (viewport.width === 900) {
                  await ui.click("#workspace-nav-toggle");
                  await ui.visible("#workspace-sidebar:not([hidden])");
                } else {
                  await ui.click("#btn-sidebar-collapse");
                  await ui.visible(".workspace-nav-collapsed #workspace-sidebar");
                  await ui.evaluate(() => document.getElementById("workspace-sidebar").dispatchEvent(
                    new PointerEvent("pointerenter", {pointerType: "mouse"})));
                  await ui.visible("#sidebar-hover-drawer:not([hidden])");
                }
              });
              await layout({treeExpanded: true});
            }
            const kitAppearance = {...appearance, apiLocale: locale.name === "zh" ? "zh-CN" : "en"};
            await record({...kitAppearance, id: "ui-kit"}, async () => {
              await open("/dev/ui-kit");
              await ui.evaluate(({theme, colorTheme, locale}) => {
                for (const [id, value] of Object.entries({theme, "color-theme": colorTheme, locale})) {
                  const select = document.getElementById("ui-kit-" + id);
                  select.value = value;
                  select.dispatchEvent(new Event("change", {bubbles: true}));
                }
              }, {theme, colorTheme, locale: locale.name === "zh" ? "zh-CN" : "en"});
            });
            if (colorTheme === "iris") {
              await record({...kitAppearance, id: "ui-kit-modal"}, async () => {
                await ui.set("#ui-kit-text-size", "extra-large");
                await ui.click("#ui-kit-open-dialog");
                await ui.visible("#ui-kit-sample-dialog[open]");
              }, {scope: "#ui-kit-sample-dialog"});
            }
            await save();
          }
        }
      }
    }
    assert.deepEqual(gateway.errors, [], "Unexpected local model fixture errors");
    console.log(`Recorded ${manifest.scenarios.length} WKWebView states in ${output}.`);
    const gaps = manifest.scenarios.filter(entry => entry.setupError || entry.errors.length || entry.audit?.issues.length);
    if (!reference) assert.ok(!startupErrors.length && !gaps.length, `Native visual findings in ${gaps.length} states. See matrix.json.`);
  } finally {
    await save();
  }
}

async function main() {
  assert.equal(process.platform, "darwin");
  const [bundle, destination, mode] = process.argv.slice(2);
  assert.ok(bundle && destination && [undefined, "--reference", "--short-display"].includes(mode),
    "Pass an .app bundle, evidence directory and optionally --reference or --short-display");
  const output = path.resolve(destination);
  await mkdir(output, {recursive: true});
  const base = await realpath(await mkdtemp(path.join(tmpdir(), "sci-workbench-matrix-")));
  try {
    const session = await fixture(base, await realpath(bundle));
    try { await run(session, output, mode); }
    finally {
      try { await session.app.close(); }
      finally { await closeServer(session.gateway.server); }
    }
  } finally {
    await rm(base, {recursive: true, force: true});
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
