"use strict";

// Run with Playwright against a fresh standalone Sci-Station test binary.
const assert = require("node:assert/strict");
const {mkdtemp, realpath, rm} = require("node:fs/promises");
const {tmpdir} = require("node:os");
const path = require("node:path");
const {chromium, expect} = require("playwright/test");
const {listen, closeServer, enableExternalMagpieFixture, localGateway, launch, sourcePDF} = require("../macos/workstation-workflow-smoke.cjs");

async function checkSettingsDeepLinks(page, origin) {
  await page.goto(origin + "/settings?section=calendar");
  await expect(page.locator("#settings-tab-storage")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#settings-section-calendar")).toBeInViewport();
  await expect(page.locator("#back-to-table")).toBeHidden();

  await page.goto(origin + "/settings?section=plugins");
  await expect(page.locator("#settings-tab-extensions")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#settings-section-plugins")).toBeInViewport();
}

async function changeLanguage(page, origin) {
  await page.goto(origin + "/settings");
  const general = page.locator("#settings-tab-general");
  const language = page.locator("#interface-language");
  const status = page.locator("#interface-language-status");
  await expect(general).toHaveAttribute("aria-selected", "true");
  await expect(language).toBeEnabled();
  await language.selectOption("en");
  await expect(status).toHaveText("Saved");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(general).toHaveText("General & Appearance");
  await page.reload();
  await expect(language).toHaveValue("en");
  await expect(general).toHaveText("General & Appearance");
  await language.selectOption("system");
  await expect(status).toHaveText("已保存");
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hans");
}

async function saveAppearance(page, origin, {mode, size, system}) {
  await page.emulateMedia({colorScheme: system});
  await page.goto(origin + "/settings?section=appearance");
  const general = page.locator("#settings-tab-general");
  const theme = page.locator("#setting-appearance");
  const readingSize = page.locator("#setting-text-size");
  const accent = page.locator("#setting-color-theme");
  await expect(general).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#settings-section-appearance")).toBeVisible();
  await expect(theme).toBeEnabled();
  await theme.selectOption(mode);
  await readingSize.selectOption(size);
  await accent.selectOption("blue");
  await expect(page.locator("#appearance-status")).toHaveText("已保存");
  await page.waitForFunction(({mode, size}) => localStorage.getItem("studio.appearance") === mode &&
    localStorage.getItem("studio.text-size") === size && localStorage.getItem("studio.color-theme") === "blue", {mode, size});
  await page.reload();
  await expect(theme).toBeEnabled();
  await expect(theme).toHaveValue(mode);
  await expect(readingSize).toHaveValue(size);
  await expect(accent).toHaveValue("blue");
}

async function rollbackAppearance(page, mode) {
  const endpoint = "**/api/studio/settings";
  const rejectSave = route => route.request().method() === "POST"
    ? route.fulfill({status: 503, json: {error: "Appearance save fixture failed"}})
    : route.fallback();
  await page.route(endpoint, rejectSave);
  try {
    const theme = page.locator("#setting-appearance");
    await theme.selectOption(mode === "light" ? "dark" : "light");
    await expect(page.locator("#appearance-status")).toContainText("Appearance save fixture failed");
    await expect(theme).toHaveValue(mode);
    await expect(page.locator("html")).toHaveCSS("color-scheme", mode);
    assert.equal(await page.evaluate(() => localStorage.getItem("studio.appearance")), mode);
  } finally {
    await page.unroute(endpoint, rejectSave);
  }
}

async function contrast(locator) {
  return locator.evaluate(node => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d");
    function colorBytes(color) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data;
    }
    function luminance([r, g, b]) {
      const linear = [r, g, b].map(byte => {
        const srgb = byte / 255;
        return srgb <= .04045 ? srgb / 12.92 : ((srgb + .055) / 1.055) ** 2.4;
      });
      return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2];
    }
    let background;
    for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
      const color = colorBytes(getComputedStyle(ancestor).backgroundColor);
      if (color[3]) {
        background = luminance(color);
        break;
      }
    }
    if (background === undefined) throw Error("Expected a painted background");
    const text = luminance(colorBytes(getComputedStyle(node).color));
    return (Math.max(background, text) + .05) / (Math.min(background, text) + .05);
  });
}

async function assertReadable(locator, expectedSize) {
  await expect(locator).toBeVisible();
  await expect(locator).toHaveCSS("font-size", expectedSize);
  const actual = await contrast(locator);
  assert.ok(actual >= 4.5, "Text contrast below 4.5:1 for " + await locator.innerText() + " (" + actual.toFixed(2) + ":1)");
}

async function smoke(binary) {
  const base = await mkdtemp(path.join(await realpath(tmpdir()), "sci-workbench-appearance-"));
  let host, browser, gateway;
  try {
    gateway = await localGateway();
    const dataDir = path.join(base, "root");
    await enableExternalMagpieFixture(dataDir, gateway.port);
    const probe = await listen();
    const {port} = probe.address();
    await closeServer(probe);
    host = await launch(binary, port, dataDir, {
      HOME: base,
      XDG_CONFIG_HOME: path.join(base, "config"),
      SCI_STATION_WORKSPACE_REGISTRY: path.join(base, "registry")
    }, "serve");
    const {origin, request} = host;
    const project = await request("/api/research/projects", "POST", {name: "Solar contrast fixture"}, 201);
    const task = await request("/api/research/tasks", "POST", {
      title: "Check the rendered contrast", projectIds: [project.id], status: "inProgress",
      priority: "high", dueDate: "2027-01-05", description: "Supplementary task description."
    }, 201);
    const upload = new FormData();
    upload.append("metadata", JSON.stringify({title: "Solar capture fixture", authors: ["Fixture Author"], project_ids: [project.id], citekey: "FixtureContrast2026"}));
    upload.append("file", new Blob([sourcePDF()], {type: "application/pdf"}), "fixture.pdf");
    const paper = await request("/api/research/papers", "POST", upload, 201);
    browser = await chromium.launch({headless: true, executablePath: process.env.SCI_STATION_SMOKE_CHROME});
    const page = await browser.newPage({locale: "zh-CN", viewport: {width: 1360, height: 940}});
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));

    await checkSettingsDeepLinks(page, origin);
    await changeLanguage(page, origin);
    // saveAppearance selects the blue palette, including its tinted
    // canvas, surface and inset colors (web/static/tokens.css, Suite 5).
    for (const theme of [
      {mode: "dark", size: "extra-large", system: "light", text: "18px", small: "17px",
        paper: "rgb(25, 30, 36)", surface: "rgb(32, 38, 46)", inset: "rgb(41, 49, 59)", accent: "rgb(156, 203, 248)"},
      {mode: "light", size: "standard", system: "dark", text: "14px", small: "13px",
        paper: "rgb(243, 246, 250)", surface: "rgb(251, 253, 255)", inset: "rgb(234, 240, 246)", accent: "rgb(35, 95, 152)"}
    ]) {
      await saveAppearance(page, origin, theme);
      if (theme.mode === "dark") await rollbackAppearance(page, theme.mode);
      await page.goto(origin + "/research?view=tasks");
      await expect(page.locator("html")).toHaveCSS("color-scheme", theme.mode);
      await expect(page.locator("body")).toHaveCSS("background-color", theme.paper);
      await expect(page.locator("#workspace-sidebar")).toHaveCSS("background-color", theme.inset);
      await expect(page.locator("#workspace-sidebar [data-workspace-nav]")).toBeVisible();
      const item = page.locator(".row").filter({has: page.locator(`[data-action="edit-task"][data-id="${task.id}"]`)});
      await expect(item.locator(".row-facts")).toContainText(project.name);
      await expect(item.locator(".row-facts")).toContainText(task.dueDate);
      await assertReadable(item.locator(".title"), theme.text);
      await assertReadable(item.locator(".row-facts"), theme.text);
      await assertReadable(item.locator(".status-tag"), theme.text);
      await assertReadable(item.locator(".meta"), theme.small);
      const taskType = page.locator(".task-filters select").first();
      await expect(taskType).toHaveCSS("background-color", theme.surface);
      await assertReadable(taskType, theme.text);

      await page.goto(origin + "/research?view=papers");
      await assertReadable(page.locator(".library-paper-title").filter({hasText: paper.title}), theme.text);
      await expect(page.locator(".library-table")).not.toContainText(paper.citekey);
      await page.locator(`[data-action="edit-paper"][data-id="${paper.id}"]`).click();
      await expect(page.locator('#modal input[name="citekey"]')).toHaveValue(paper.citekey);

      await page.locator("#modal-close").click();
      await page.locator('[data-workspace-nav] a[data-section="lab"]').click();
      await expect(page.locator("body")).toHaveAttribute("data-workspace-surface", "lab");
      await expect(page.locator("html")).toHaveCSS("color-scheme", theme.mode);
      await expect(page.locator("body")).toHaveCSS("background-color", theme.paper);
      await expect(page.locator(".workspace-bar")).toHaveCSS("background-color", theme.surface);
      await expect(page.locator("#workspace-sidebar")).toHaveCSS("background-color", theme.inset);
      await expect(page.locator(".lab-composer")).toHaveCSS("background-color", theme.surface);
      await expect(page.locator("#question")).toHaveCSS("background-color", theme.surface);
      await assertReadable(page.locator("#question"), theme.text);
      await assertReadable(page.locator('label:has(#question)'), theme.small);
      await page.locator("#lab-draft-trigger").click();
      await page.locator("#project").selectOption(project.id);
      await expect(page.locator("#lab-start")).toBeEnabled();
      await expect(page.locator("#lab-start")).toHaveCSS("background-color", theme.accent);
      await assertReadable(page.locator("#lab-start"), theme.small);

      await expect(page.locator("#shell-assist")).toBeHidden();
      await expect(page.locator("#context-rail")).toBeHidden();
      if (process.env.SCI_STATION_SMOKE_SCREENSHOTS && theme.mode === "dark") {
        await page.screenshot({path: path.join(process.env.SCI_STATION_SMOKE_SCREENSHOTS, "appearance-lab.png")});
      }
      await page.goto(origin + "/research?project=" + project.id);
      await page.locator("#shell-assist").click();
      await expect(page.locator("#context-rail")).toHaveCSS("background-color", theme.surface);
      await assertReadable(page.locator("#rail-prompt"), theme.text);
      if (process.env.SCI_STATION_SMOKE_SCREENSHOTS && theme.mode === "dark") {
        await page.setViewportSize({width: 900, height: 620});
        await page.goto(origin + "/research?view=tasks");
        await expect(item.locator(".status-tag")).toBeVisible();
        await page.screenshot({path: path.join(process.env.SCI_STATION_SMOKE_SCREENSHOTS, "appearance-tasks.png")});
        await page.setViewportSize({width: 1360, height: 940});
      }

      await page.goto(origin + "/reader?paper=" + paper.id + "&project=" + project.id);
      await expect(page.locator("#title")).toHaveText(paper.title);
      await expect(page.locator("html")).toHaveCSS("color-scheme", theme.mode);
      await expect(page.locator("body")).toHaveCSS("background-color", theme.paper);
      await expect(page.locator("#workspace-sidebar")).toHaveCSS("background-color", theme.inset);
      await expect(page.locator("#workspace-sidebar")).toHaveCSS("padding-left", "0px");
      await expect(page.locator("#workspace-sidebar")).toHaveCSS("padding-right", "0px");
      await expect(page.locator(".toolbar")).toHaveCSS("background-color", theme.surface);
      await expect(page.locator("#viewport")).toHaveCSS("background-color", theme.inset);
      await expect(page.locator("#pageSurface")).toHaveCSS("background-color", "rgb(255, 255, 255)");
      await assertReadable(page.locator("#byline"), theme.small);
      await expect(page.locator("#reader-inspector")).toBeHidden();
      await page.locator("#reader-inspect").click();
      await expect(page.locator("#reader-inspector")).toHaveCSS("background-color", theme.surface);
      await page.locator("#notesTab").click();
      await assertReadable(page.locator("#notes"), theme.text);
      await page.locator("#reader-close").click();
      await expect(page.locator("#reader-inspect")).toBeFocused();
    }
    assert.deepEqual(errors, []);
    console.log("Saved appearance overrides both OS modes in the workbench, library, Lab, reader, and shared sidebar. Text, controls, status and accents passed.");
  } finally {
    await browser?.close();
    await host?.close();
    if (gateway) await closeServer(gateway.server);
    await rm(base, {recursive: true, force: true});
  }
}

smoke(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
