"use strict";

// Run from the source checkout matching the app bundle, after building its frontend.
// node tests/smoke/macos/workstation-modern-navigation-smoke.cjs /absolute/path/Sci-Station.app /absolute/path/evidence
// Add --model-picker to exercise only the picker across both sizes, languages, and themes.
// The shared driver rebuilds a disposable app copy with a visible WKWebView.
// Evidence includes all measured cases, failures, and two representative viewport captures per stage.
const assert = require("node:assert/strict");
const {mkdir, mkdtemp, realpath, rm, writeFile} = require("node:fs/promises");
const {tmpdir} = require("node:os");
const path = require("node:path");
const {buildNativeFixture, webkitDriver, listen, closeServer, enableExternalMagpieFixture, fixtureHome,
  launch, eventually, localGateway, externalMagpieModel} = require("./workstation-workflow-smoke.cjs");
const {VIEWPORTS, LOCALES, THEMES, seedSyntheticFixtures, setCaptureAppearance} = require("./workbench-visual-baselines-smoke.cjs");
const {auditAppearance} = require("./workstation-visual-audit.cjs");
const {exercisePicker, pickerGateway} = require("./workstation-model-picker-smoke.cjs");

// The design contract names these four accents. Keep the legacy Terracotta default out of this matrix.
const ACCENTS = ["iris", "teal", "amber", "blue"];
const scenarios = VIEWPORTS.flatMap(viewport => LOCALES.flatMap(locale => THEMES.flatMap(theme =>
  ACCENTS.map(colorTheme => ({viewport, locale, theme, colorTheme})))));

const primary = 'nav:is([aria-label="Primary destinations"],[aria-label="主导航"])';
const projectNav = '[role=group]:is([aria-label="Project navigation"],[aria-label="项目导航"])';
const header = "#root header:has(~ #main-content)";
const search = 'button:is([aria-label="Search workspace"],[aria-label="搜索工作区"])';
const taskCalendar = ':is([aria-label="Task calendar"],[aria-label="任务日历"])';
const readerDetails = 'button:is([aria-label="Paper details"],[aria-label="文献信息"])';
const historyToggle = 'button[aria-controls="conversation-history"]';
const pdfToolbar = '[role=toolbar]:is([aria-label="PDF tools"],[aria-label="PDF 阅读工具"])';

const rounded = (first, second) => Math.abs(first - second) <= 1;
const label = ({viewport, locale, theme, colorTheme}) => [viewport.name, locale.name, theme, colorTheme].join("__");
const selectedPaper = id => 'tr[data-paper-id="' + id + '"]';
const primaryLink = href => primary + ' a[href^="' + href + '"]';

async function fixture(base, bundle, gatewayFactory) {
  const gateway = await gatewayFactory();
  const workspace = path.join(base, "workspace");
  const spec = path.join(base, "Fixture.app", "Contents", "Resources", "sci-station.agent.js");
  try {
    await mkdir(path.dirname(spec), {recursive: true});
    await writeFile(spec, "// Offline navigation smoke fixture.\n");
    const env = await fixtureHome(base, gateway.port, spec);
    await enableExternalMagpieFixture(workspace, gateway.port);
    const binary = await buildNativeFixture(bundle, base);
    const probe = await listen();
    const {port} = probe.address();
    await closeServer(probe);
    const driver = path.join(base, "driver");
    const browser = await webkitDriver(driver);
    const app = await launch(binary, port, workspace, {
      ...env, TMPDIR: base + "/", CFFIXED_USER_HOME: env.HOME,
      SCI_STATION_WORKFLOW_DRIVER_DIR: driver, SCI_STATION_MODERN_UI: "1",
    }, "app", browser.quit, {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8", NO_PROXY: "127.0.0.1,localhost",
    });
    return {app, browser, gateway};
  } catch (error) {
    await closeServer(gateway.server);
    throw error;
  }
}

async function seed(app) {
  const fixtures = await seedSyntheticFixtures(app, []);
  const chat = await app.request("/api/studio/sessions", "POST", {
    topic: "Synthetic navigation smoke chat", projectId: fixtures.project.id, preset: "work",
    conversation_mode: "single", members: [{model: externalMagpieModel("fixture/first")}],
    start_agenda_draft: false,
  }, 201);
  const session = "/api/studio/sessions/" + chat.id;
  await app.request(session + "/run", "POST", {expected_round: 0}, 202);
  const saved = await eventually(async () => {
    const current = await app.request(session);
    return current.rounds?.[0]?.turns?.[0]?.status === "done" && current;
  }, "synthetic local chat response");
  return {...fixtures, chat:saved};
}

// Serialized into WKWebView. Test real hit targets while allowing normal vertical scrolling.
async function controlAtPoint({selector, text}) {
  const element = [...document.querySelectorAll(selector)].find(node =>
    node.getClientRects().length && (!text || node.textContent.trim().includes(text)) &&
    !node.closest('[inert], [aria-hidden="true"], :disabled, [aria-disabled="true"]'));
  if (!element) return {failure: "control is absent, hidden, or disabled"};
  element.scrollIntoView({block:"nearest", inline:"nearest"});
  await new Promise(resolve => requestAnimationFrame(resolve));
  const {left, right, top, bottom, width, height} = element.getBoundingClientRect();
  const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
  const failure = !(width > 1 && height > 1) || left < -1 || right > innerWidth + 1 ||
    top < -1 || bottom > innerHeight + 1 || !element.contains(hit);
  return {failure: failure ? "control is clipped, offscreen, or covered" : "",
    left, right, top, bottom, hit:hit?.getAttribute("aria-label") || hit?.localName || null};
}

async function checkControl(ui, selector, text = "") {
  const result = await ui.evaluate(controlAtPoint, {selector, text});
  assert.equal(result.failure, "", `${selector} ${text} ${JSON.stringify(result)}`);
  return result;
}

async function layout({header, projectNav}) {
  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const box = node => {
    if (!node) return null;
    const {left, right, top, bottom, width, height} = node.getBoundingClientRect();
    return {left, right, top, bottom, width, height, center:(left + right) / 2};
  };
  const bar = document.querySelector(header);
  const outer = box(bar);
  const main = box(document.querySelector("#main-content"));
  const labels = 'button, a[href], input:not([type="hidden"]), select';
  const clipped = !outer ? [] : [...bar.querySelectorAll(labels)].filter(node => {
    if (node.closest('[aria-hidden="true"], .sr-only')) return false;
    const item = box(node);
    if (item.width <= 1 || item.height <= 1 || getComputedStyle(node).visibility !== "visible") return false;
    // Open-paper tabs are deliberately horizontally scrollable. Their active tab gets its own reachability check.
    if (node.closest('nav:is([aria-label="Open papers"],[aria-label="已打开的论文"])') &&
        !node.matches('[aria-current="page"]')) return false;
    return item.left < outer.left - 1 || item.right > outer.right + 1 ||
      item.top < outer.top - 1 || item.bottom > outer.bottom + 1;
  }).map(node => node.getAttribute("aria-label") || node.textContent.trim());
  const {lang, dataset:{theme, colorTheme}} = document.documentElement;
  return {viewport:[innerWidth, innerHeight], visibility:document.visibilityState, lang, theme, colorTheme,
    overflow:document.documentElement.scrollWidth - innerWidth, main, header:outer, clipped,
    projectNav:box(document.querySelector(projectNav)),
    homeSchedule:box(document.querySelector('[aria-labelledby="home-schedule"]')),
    homeProjects:box(document.querySelector('[aria-labelledby="home-projects"]'))};
}

async function exercise({app, browser, fixtures}, step, record) {
  const {ui} = browser;
  const en = step.locale.name === "en";
  const open = route => ui.navigate(app.origin + route);
  const waitRoute = (pathname, params = {}) => eventually(() => ui.evaluate(({pathname, params}) =>
    location.pathname === pathname && Object.entries(params).every(([key, value]) =>
      new URLSearchParams(location.search).get(key) === value), {pathname, params}), `route ${pathname} ${JSON.stringify(params)}`);
  const waitIdle = () => ui.visible('#main-content > [aria-busy="false"]');
  const checkTarget = (selector, text) => checkControl(ui, selector, text);
  const click = async (selector, text = "") => {
    await ui.visible(selector, text);
    await checkTarget(selector, text);
    await ui.click(selector, text);
  };
  const tab = async (index, view) => {
    const selector = projectNav + " button:nth-of-type(" + index + ")";
    await click(selector);
    await waitRoute("/research", {project:fixtures.project.id, view});
    await waitIdle();
    await ui.visible(selector + '[aria-pressed="true"]');
  };

  await open("/research");
  await waitIdle();
  await record("home", async metric => {
    const a = metric.homeSchedule, b = metric.homeProjects;
    assert.ok(a && b, "Home has both Schedule and My Projects cards");
    if (step.viewport.width >= 1024 || rounded(a.top, b.top)) {
      assert.ok(rounded(a.top, b.top) && rounded(a.bottom, b.bottom) && a.right < b.left,
        "Side-by-side home cards must share their top and bottom edges");
    } else {
      assert.ok(rounded(a.left, b.left) && rounded(a.right, b.right) && a.bottom < b.top,
        "Stacked home cards must share their left and right edges");
    }
  });

  const schedule = '#home-schedule a[href*="view=tasks"]';
  await click(schedule);
  await waitRoute("/research", {view:"tasks", tab:"calendar"});
  await ui.visible(taskCalendar);
  await record("calendar");
  if (step.viewport.width < 1024) await click(taskCalendar + " button", en ? "Tasks" : "返回任务");
  await ui.visible("#task-title");
  await record("task-list", () => checkTarget('[aria-labelledby="task-title"] button', en ? "New task" : "新建任务"));

  await click(primaryLink("/research?view=projects"));
  await waitRoute("/research", {view:"projects"});
  await waitIdle();
  const projectLink = '#main-content a[href*="project=' + encodeURIComponent(fixtures.project.id) + '"]';
  await ui.visible(projectLink, fixtures.project.name);
  await record("projects", async () => {
    await checkTarget(projectLink, fixtures.project.name);
    const cards = await ui.evaluate(() => [...document.querySelectorAll("#main-content section[aria-label]")]
      .filter(section => section.querySelector("h2 a") && section.querySelector('a[href*="view=tasks"]'))
      .map(section => {
        const top = node => node.getBoundingClientRect().top;
        return {top:top(section), metadata:top(section.querySelector("time")),
          tasks:top(section.querySelector('a[href*="view=tasks"]'))};
      }));
    assert.ok(cards.length >= 2, "Project cards expose their task links and metadata");
    if (rounded(cards[0].top, cards[1].top)) {
      assert.ok(rounded(cards[0].metadata, cards[1].metadata) && rounded(cards[0].tasks, cards[1].tasks),
        "Project metadata and task previews align even when one card has no open tasks");
    }
  });
  await click(projectLink, fixtures.project.name);
  await waitRoute("/research", {project:fixtures.project.id});
  await waitIdle();
  let center;
  const checkTabs = metric => {
    const group = metric.projectNav;
    assert.ok(group, "Project tab group is rendered");
    assert.ok(rounded(group.center, metric.header.center),
      `Project tabs center ${group.center} vs header center ${metric.header.center}`);
    if (center !== undefined) assert.ok(rounded(group.center, center), "Project tabs jumped across views");
    center = group.center;
  };
  await record("project-overview", checkTabs);
  for (const [index, view, ready] of [
    [2, "library", selectedPaper(fixtures.paper.id)], [3, "tasks", "#task-title"],
    [4, "notes", "#main-content button"], [1, "overview", "#main-content h2"],
  ]) {
    await tab(index, view);
    await ui.visible(ready, view === "notes" ? "Synthetic project brief" : "");
    await record("project-" + view + (index === 1 ? "-return" : ""), checkTabs);
  }

  await click(primaryLink("/lab"));
  await waitRoute("/lab");
  await ui.visible(historyToggle);
  await ui.visible(historyToggle + '[aria-expanded="true"]');
  await ui.visible('#workspace-navigation button[aria-expanded="false"]');
  await click(historyToggle);
  await ui.visible(historyToggle + '[aria-expanded="false"]');
  await record("chat-history-collapsed", () => checkTarget(historyToggle));
  await click(historyToggle);
  await ui.visible(historyToggle + '[aria-expanded="true"]');
  await click("#conversation-history button[aria-pressed]");
  await waitRoute("/lab", {session:fixtures.chat.id});
  await ui.visible("#main-content", "The first seat traced the stated relationship");
  await record("chat-history", () => checkTarget(historyToggle));

  await click(primaryLink("/research?view=library"));
  await waitRoute("/research", {view:"library"});
  await waitIdle();
  const row = selectedPaper(fixtures.paper.id);
  await ui.visible(row);
  await record("library", () => checkTarget("[data-library-details]"));
  await click(row + " td:first-child");
  if (!await ui.evaluate(() => Boolean(document.querySelector("#library-inspector")))) await click("[data-library-details]");
  await ui.visible("#library-inspector", fixtures.paper.title);
  await record("library-details");
  await click("[data-library-details]");
  await ui.evaluate(selector => {
    const node = document.querySelector(selector);
    node.focus();
    node.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true}));
  }, row);
  await waitRoute("/reader", {paper:fixtures.paper.id});
  await ui.visible(pdfToolbar);
  await record("reader", () => checkTarget(pdfToolbar + ' input[aria-label]'));

  const page = pdfToolbar + ' input:is([aria-label="Current page"],[aria-label="当前页码"])';
  const current = await ui.evaluate(selector => Number(document.querySelector(selector).value), page);
  const direction = current === 1 ? 'button:is([aria-label="Next page"],[aria-label="下一页"])' :
    'button:is([aria-label="Previous page"],[aria-label="上一页"])';
  await click(pdfToolbar + " " + direction);
  await eventually(() => ui.evaluate(({page, current}) => Number(document.querySelector(page).value) !== current, {page,current}),
    "reader page changes");
  await ui.visible(readerDetails + '[aria-pressed="false"]');
  await click(readerDetails);
  await ui.visible("#library-inspector", fixtures.paper.title);
  await record("reader-details");
  await click(readerDetails);
  await click('a:is([aria-label="Back to library"],[aria-label="返回文献库"])');
  await waitRoute("/research", {view:"library"});
  await ui.visible(row);
  await record("reader-return");

  await click(search);
  await ui.visible('[role=dialog] [cmdk-input]');
  await record("workspace-search");
  await click('[role=dialog] button[aria-keyshortcuts]');
  assert.ok(await browser.native({homeMenu:true}), "Native Command+1 Home command must be handled");
  await waitRoute("/research");
  await ui.visible("#home-schedule");
  await record("native-home");
}

async function run(bundleArg, evidenceArg, selected = scenarios, {pickerOnly = false} = {}) {
  if (!bundleArg || !evidenceArg) {
    throw new Error("Usage: node workstation-modern-navigation-smoke.cjs /path/to/Sci-Station.app /path/to/evidence [--model-picker]");
  }
  assert.equal(process.platform, "darwin", "The native navigation smoke requires macOS");
  const bundle = await realpath(bundleArg);
  const output = path.resolve(evidenceArg);
  await mkdir(output, {recursive: true});
  const base = await mkdtemp(path.join(await realpath(tmpdir()), "sci-modern-navigation-"));
  const evidence = {engine:"WKWebView", source:bundle, mode:pickerOnly ? "model-picker" : "navigation", results:[]};
  const save = () => writeFile(path.join(output, "matrix.json"), JSON.stringify(evidence, null, 2) + "\n");
  let session;
  try {
    session = await fixture(base, bundle, pickerOnly ? pickerGateway : localGateway);
    const {app, browser} = session;
    const {ui} = browser;
    const fixtures = pickerOnly ? null : await seed(app);
    await browser.native({recordErrors: true});
    await ui.navigate(app.origin + "/research");
    evidence.userAgent = await ui.evaluate(() => navigator.userAgent);
    let viewport;
    let language;
    for (const step of selected) {
      if (viewport !== step.viewport) {
        viewport = step.viewport;
        await browser.native({viewport:{width:viewport.width, height:viewport.height}});
        await eventually(() => ui.evaluate(({width, height}) => innerWidth === width && innerHeight === height &&
          document.visibilityState === "visible", viewport), "visible native viewport " + viewport.name);
      }
      if (language !== step.locale.apiValue) {
        language = step.locale.apiValue;
        await app.request("/api/research/interface", "PATCH", {language});
        await ui.evaluate(value => localStorage.setItem("studio.interface-language", value), language);
      }
      await setCaptureAppearance(app, ui, step);
      const name = label(step);
      const result = {case:name, stages:[]};
      evidence.results.push(result);
      const capture = pickerOnly || (step.locale.name === "zh" && step.theme === "light" && step.colorTheme === "iris");
      const record = async (stage, check) => {
        const entry = {stage};
        result.stages.push(entry);
        entry.layout = await ui.evaluate(layout, {header, projectNav});
        const measured = entry.layout;
        assert.deepEqual(measured.viewport, [viewport.width, viewport.height], stage + " native viewport");
        assert.equal(measured.visibility, "visible");
        assert.equal(measured.lang, step.locale.name === "en" ? "en" : "zh-CN");
        assert.equal(measured.theme, step.theme);
        assert.equal(measured.colorTheme, step.colorTheme);
        assert.ok(measured.header && measured.main, stage + " rendered modern workbench");
        assert.ok(measured.overflow <= 1 && measured.main.left >= -1 &&
          measured.main.right <= viewport.width + 1, stage + " content exceeds the viewport");
        assert.deepEqual(measured.clipped, [], stage + " clipped toolbar controls");
        if (stage !== "workspace-search" && stage !== "model-picker") await checkTargetSearch(ui);
        if (check) await check(measured, entry);
        if (stage === "home" || stage === "model-picker") {
          const scope = stage === "home" ? header : "[data-model-picker]";
          entry.toolbar = await ui.evaluate(auditAppearance, {scope, id:"modern-navigation"});
          assert.ok(entry.toolbar.contrastSamples > 0, stage + " contrast sample must be nonempty");
          assert.deepEqual(entry.toolbar.issues.filter(issue => issue.includes(" contrast ")), [], stage + " contrast");
        }
        if (capture) {
          entry.screenshot = name + "__" + stage + ".png";
          await ui.screenshot(path.join(output, entry.screenshot));
        }
      };
      try {
        if (pickerOnly) {
          await exercisePicker(session, step, record, (selector, text) => checkControl(ui, selector, text));
        } else {
          await exercise({...session, fixtures}, step, record);
        }
        console.log("PASS " + name);
      } catch (error) {
        result.error = String(error);
        const screenshot = name + "__failure.png";
        await ui.screenshot(path.join(output, screenshot)).then(() => { result.screenshot = screenshot; }).catch(() => {});
        console.error("FAIL " + name + " " + result.error);
      }
      result.webErrors = await browser.native({recordErrors:true});
      await save();
      if (result.error || result.webErrors.length) break;
    }
    const failures = evidence.results.filter(result => result.error || result.webErrors.length);
    assert.equal(failures.length, 0, `See ${path.join(output, "matrix.json")} for ${failures.length} failed cases`);
    assert.equal(evidence.results.length, selected.length);
    console.log("Verified " + evidence.results.length + " native viewport and appearance cases in " + output);
  } catch (error) {
    evidence.error = String(error);
    await save();
    throw error;
  } finally {
    try {
      await session?.app.close();
    } finally {
      await session?.browser.close();
      if (session) await closeServer(session.gateway.server);
      await rm(base, {recursive:true, force:true});
    }
  }
}

async function checkTargetSearch(ui) {
  const target = await ui.evaluate(controlAtPoint, {selector:header + " " + search});
  assert.equal(target.failure, "", "Global search control: " + JSON.stringify(target));
}

module.exports = {scenarios, label, run};
// Isolate each appearance group in its own profile. The first navigation of
// every group exercises a cold start with no persisted layout from another run.
async function runMatrix(bundle, folder) {
  if (!bundle || !folder) throw Error("Expected the app bundle and an evidence directory");
  for (const viewport of [...VIEWPORTS].reverse()) {
    for (const locale of LOCALES) {
      for (const theme of THEMES) {
        const group = [viewport.name, locale.name, theme].join("__");
        const cases = scenarios.filter(entry =>
          entry.viewport === viewport && entry.locale === locale && entry.theme === theme);
        await run(bundle, path.join(folder, group), cases);
      }
    }
  }
}

if (require.main === module) {
  const [bundle, evidence, mode] = process.argv.slice(2);
  const task = mode === "--model-picker"
    ? run(bundle, evidence, scenarios, {pickerOnly:true})
    : runMatrix(bundle, evidence);
  task.catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
