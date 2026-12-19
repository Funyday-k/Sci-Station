"use strict";

// Capture visual baseline screenshots for key Sci-Station workbench screens.
//
// Usage:
//   node tests/smoke/macos/workbench-visual-baselines-smoke.cjs <sci-station-binary> [output-dir] [pre-redesign-binary]
//
// Output defaults to .tmp/visual-baselines (or SCI_STATION_VISUAL_BASELINES_SCREENSHOTS /
// SCI_STATION_SMOKE_SCREENSHOTS / SCI_STATION_SHELL_SCREENSHOTS / SCI_STATION_LAB_SCREENSHOTS).
// Uses Playwright when available, or falls back to Chrome DevTools Protocol over Node's
// built-in WebSocket with Chrome/Chromium (override path via SCI_STATION_SMOKE_CHROME).
const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const {once} = require("node:events");
const {existsSync} = require("node:fs");
const {mkdir, mkdtemp, realpath, rm, writeFile} = require("node:fs/promises");
const http = require("node:http");
const {tmpdir} = require("node:os");
const path = require("node:path");
const {setTimeout: delay} = require("node:timers/promises");
const {
  listen,
  closeServer,
  localGateway,
  enableExternalMagpieFixture,
  fixtureHome,
  launch,
  eventually,
  sourcePDF,
} = require("./workstation-workflow-smoke.cjs");
const {
  CONTENT_SCREENS, contentModelResponses, seedContentFixtures, contentRoute, waitForContent, checkContentLayout,
} = require("./workbench-content-baselines.cjs");

const REPO_ROOT = path.resolve(__dirname, "../../..");

const VIEWPORTS = Object.freeze([
  Object.freeze({name: "1380x900", width: 1380, height: 900}),
  Object.freeze({name: "900x620", width: 900, height: 620}),
]);

const LOCALES = Object.freeze([
  Object.freeze({name: "zh", apiValue: "zh-Hans", browserLocale: "zh-CN"}),
  Object.freeze({name: "en", apiValue: "en", browserLocale: "en-US"}),
]);

const THEMES = Object.freeze(["light", "dark"]);
const COLOR_THEMES = Object.freeze(["terracotta", "iris", "teal", "amber", "blue"]);
const DEFAULT_COLOR_THEME = "terracotta";

const SCREENS = Object.freeze([
  Object.freeze({id: "home", label: "Home"}),
  Object.freeze({id: "project-overview", label: "Project overview"}),
  Object.freeze({id: "single-chat", label: "Single chat (empty)"}),
  Object.freeze({id: "roundtable-room", label: "Roundtable room"}),
  Object.freeze({id: "reader", label: "Reader with fixture paper"}),
  Object.freeze({id: "settings-storage", label: "Settings -> storage"}),
]);

const CHROME_CANDIDATES = Object.freeze([
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
]);

function resolveOutputDir(argOutput, env = process.env, repoRoot = REPO_ROOT) {
  if (argOutput) return path.resolve(argOutput);
  for (const key of [
    "SCI_STATION_VISUAL_BASELINES_SCREENSHOTS",
    "SCI_STATION_SMOKE_SCREENSHOTS",
    "SCI_STATION_SHELL_SCREENSHOTS",
    "SCI_STATION_LAB_SCREENSHOTS",
  ]) {
    if (env[key]) return path.resolve(env[key]);
  }
  if (env.SCI_STATION_SMOKE_SCREENSHOT) {
    return path.dirname(path.resolve(env.SCI_STATION_SMOKE_SCREENSHOT));
  }
  return path.join(repoRoot, ".tmp", "visual-baselines");
}

function buildCapturePlan() {
  const plan = [];
  for (const viewport of VIEWPORTS) {
    for (const locale of LOCALES) {
      for (const theme of THEMES) {
        const add = (screen, colorTheme, content = false) => {
          plan.push({
            screen: screen.id,
            label: screen.label,
            viewport: viewport.name,
            width: viewport.width,
            height: viewport.height,
            locale: locale.name,
            apiLocale: locale.apiValue,
            theme,
            colorTheme,
            content,
            file: `${screen.id}__${viewport.name}__${locale.name}__${theme}__${colorTheme}.png`,
          });
        };
        for (const screen of SCREENS) add(screen, DEFAULT_COLOR_THEME);
        for (const colorTheme of COLOR_THEMES) {
          if (colorTheme !== DEFAULT_COLOR_THEME) add(SCREENS[0], colorTheme);
          for (const screen of CONTENT_SCREENS) add(screen, colorTheme, true);
        }
      }
    }
  }
  return plan;
}

function resolveChromeBinary(env = process.env) {
  if (env.SCI_STATION_SMOKE_CHROME) return env.SCI_STATION_SMOKE_CHROME;
  for (const candidate of CHROME_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function tryLoadPlaywright() {
  try {
    return require("playwright");
  } catch (_) {
    try {
      return require("playwright/test");
    } catch (_) {
      return null;
    }
  }
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (error) {
          reject(error);
        }
      });
    }).on("error", reject);
  });
}

async function openCdpSession(baseDir) {
  const chromePath = resolveChromeBinary();
  if (!chromePath) {
    throw new Error(
      "Could not find Chrome/Chromium and Playwright is not installed. " +
      "Set SCI_STATION_SMOKE_CHROME to a Chromium/Chrome executable or install Playwright."
    );
  }
  const profileDir = path.join(baseDir, "chrome-profile");
  await mkdir(profileDir, {recursive: true});
  const child = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--hide-scrollbars",
      "--mute-audio",
      "--remote-debugging-port=0",
      "--user-data-dir=" + profileDir,
      "about:blank",
    ],
    {stdio: ["ignore", "pipe", "pipe"]}
  );
  const closed = once(child, "close");
  closed.catch(() => {});
  async function stopChrome(requestClose) {
    const terminate = setTimeout(() => child.kill("SIGTERM"), 2000).unref();
    const force = setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    try {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          if (requestClose) requestClose();
          else child.kill("SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
      }
      await closed;
    } finally {
      clearTimeout(terminate);
      clearTimeout(force);
    }
  }
  try {
    return await connectCdpSession(child, stopChrome);
  } catch (error) {
    await stopChrome().catch(() => {});
    throw error;
  }
}

async function connectCdpSession(child, stopChrome) {
  let stderr = "";
  let debugPort = null;
  child.stderr.on("data", chunk => {
    stderr += chunk.toString("utf8");
    const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
    if (match) debugPort = Number(match[1]);
  });
  await eventually(() => debugPort !== null || child.exitCode !== null, "Chrome DevTools port", 15000);
  if (debugPort === null) {
    throw new Error("Chrome exited before opening DevTools:\n" + stderr);
  }

  let target;
  await eventually(async () => {
    try {
      const targets = await httpGetJson(`http://127.0.0.1:${debugPort}/json/list`);
      target = targets.find(item => item.type === "page" && item.webSocketDebuggerUrl);
      return Boolean(target);
    } catch (_) {
      return false;
    }
  }, "Chrome page target", 15000);

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), {once: true});
    ws.addEventListener("error", error => reject(error), {once: true});
  });

  let nextId = 1;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener("message", event => {
    const message = JSON.parse(String(event.data));
    if (message.id && pending.has(message.id)) {
      const {resolve, reject} = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message || JSON.stringify(message.error)));
      else resolve(message.result);
      return;
    }
    if (message.method === "Runtime.exceptionThrown") {
      const details = message.params?.exceptionDetails;
      const text = details?.exception?.description || details?.text || "Uncaught page exception";
      pageErrors.push(text);
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, {resolve, reject});
      ws.send(JSON.stringify({id, method, params}));
    });
  }

  await send("Page.enable");
  await send("Runtime.enable");

  return {
    errors: pageErrors,
    async setViewport(width, height) {
      await send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
    },
    async emulateMedia(scheme, motion = "no-preference") {
      await send("Emulation.setEmulatedMedia", {
        features: [
          {name: "prefers-color-scheme", value: scheme},
          {name: "prefers-reduced-motion", value: motion},
        ],
      });
    },
    async goto(url) {
      const loaded = new Promise(resolve => {
        const handler = event => {
          const message = JSON.parse(String(event.data));
          if (message.method === "Page.loadEventFired") {
            ws.removeEventListener("message", handler);
            resolve();
          }
        };
        ws.addEventListener("message", handler);
      });
      await send("Page.navigate", {url});
      await Promise.race([loaded, delay(10000)]);
    },
    async evaluate(fn, arg) {
      const expression = `(${fn.toString()})(${JSON.stringify(arg)})`;
      const result = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      }
      return result.result?.value;
    },
    async screenshot(filePath) {
      const {data} = await send("Page.captureScreenshot", {format: "png"});
      await writeFile(filePath, Buffer.from(data, "base64"));
    },
    async close() {
      try {
        await stopChrome(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({id:nextId++, method:"Browser.close"}));
          } else {
            child.kill("SIGTERM");
          }
        });
      } finally {
        ws.close();
      }
    },
  };
}

async function openPlaywrightSession(playwright, origin) {
  const browser = await playwright.chromium.launch({
    headless: true,
    executablePath: process.env.SCI_STATION_SMOKE_CHROME,
  });
  const page = await browser.newPage({locale: "zh-CN", viewport: {width: 1380, height: 900}});
  await page.route("**/*", route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  );
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  return {
    errors: pageErrors,
    async setViewport(width, height) {
      await page.setViewportSize({width, height});
    },
    async emulateMedia(scheme, motion = "no-preference") {
      await page.emulateMedia({colorScheme: scheme, reducedMotion: motion});
    },
    async goto(url) {
      await page.goto(url, {waitUntil: "domcontentloaded"});
    },
    async evaluate(fn, arg) {
      return page.evaluate(fn, arg);
    },
    async screenshot(filePath) {
      await page.screenshot({path: filePath});
    },
    async close() {
      await browser.close();
    },
  };
}

async function seedSyntheticFixtures(host, plan) {
  const api = host.request;
  const project = await api("/api/research/projects", "POST", {
    name: "Synthetic Visual Baseline Project",
    description: "Synthetic fixture project for repeatable visual baseline screenshots.",
  }, 201);
  await api("/api/research/projects", "POST", {
    name: "Synthetic Companion Project",
    description: "Secondary synthetic project for navigation sidebar density.",
  }, 201);

  const upload = new FormData();
  upload.append(
    "metadata",
    JSON.stringify({
      title: "Synthetic Visual Baseline Paper",
      authors: ["Fixture Author A", "Fixture Author B"],
      year: 2026,
      project_ids: [project.id],
      citekey: "SyntheticBaseline2026",
    })
  );
  upload.append("file", new Blob([sourcePDF()], {type: "application/pdf"}), "synthetic-baseline.pdf");
  const paper = await api("/api/research/papers", "POST", upload, 201);

  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map(value => String(value).padStart(2, "0"))
    .join("-");

  await api(`/api/research/projects/${project.id}/tasks`, "POST", {
    title: "Synthetic baseline review task",
    status: "inProgress",
    priority: "high",
    dueDate: today,
    dueTime: "14:30",
    description: "Synthetic task item for visual baseline captures.",
  }, 201);

  await api(`/api/research/projects/${project.id}/notes`, "POST", {
    title: "Synthetic project brief",
    body: "Synthetic overview note used to validate typography and layout spacing.",
    tags: ["project_brief"],
  }, 201);

  if (!plan.some(step => step.screen === "roundtable-room")) return {project, paper};

  const meeting = await api("/api/studio/sessions", "POST", {
    topic: "Synthetic roundtable baseline review",
    projectId: project.id,
    members: [{model: "external-magpie/fixture/first"}, {model: "external-magpie/fixture/second"}],
    preset: "work",
    start_agenda_draft: true,
  }, 201);

  await eventually(
    async () => (await api(`/api/studio/sessions/${meeting.id}`)).board?.state === "published",
    "synthetic roundtable session ready",
    20000
  );

  return {project, paper, meeting};
}

function screenRoute(screenId, fixtures) {
  switch (screenId) {
    case "home":
      return "/research";
    case "project-overview":
      return `/research?project=${encodeURIComponent(fixtures.project.id)}`;
    case "single-chat":
      return "/lab";
    case "roundtable-room":
      return `/studio?session=${encodeURIComponent(fixtures.meeting.id)}&project=${encodeURIComponent(fixtures.project.id)}`;
    case "reader":
      return `/reader?paper=${encodeURIComponent(fixtures.paper.id)}&project=${encodeURIComponent(fixtures.project.id)}`;
    case "settings-storage":
      return "/settings?section=storage";
    default:
      throw new Error(`Unknown screen id: ${screenId}`);
  }
}

async function expectMeetingPane(session, mode) {
  await eventually(() => session.evaluate(mode => {
    const grid = document.getElementById("board-workspace").getBoundingClientRect();
    const board = document.getElementById("meeting-board").getBoundingClientRect();
    const chat = document.getElementById("room-chat").getBoundingClientRect();
    const [visible, hidden] = mode === "board" ? [board, chat] : [chat, board];
    return innerWidth === 1380 && grid.height > 0 && hidden.width === 0 &&
      visible.height > 0 && Math.abs(visible.left - grid.left) <= 1 && Math.abs(visible.right - grid.right) <= 1;
  }, mode), `full-width ${mode} at a fixed 1380px viewport`, 5000);
}

async function waitForScreenReady(session, step, fixtures) {
  await eventually(
    () =>
      session.evaluate(
        ({screen, apiLocale, theme, colorTheme, paperTitle, content}) => {
          const root = document.documentElement;
          if (root.lang !== apiLocale) return false;
          if (root.dataset.theme !== theme) return false;
          if (root.dataset.colorTheme !== colorTheme) return false;
          if (content) return true;
          if (screen === "home" || screen === "project-overview") {
            const main = document.querySelector("#main");
            return Boolean(main && main.getAttribute("aria-busy") === "false" && main.textContent.trim().length > 0);
          }
          if (screen === "single-chat") {
            return (
              document.body.dataset.workspaceSurface === "lab" &&
              Boolean(document.querySelector("#question"))
            );
          }
          if (screen === "roundtable-room") {
            const toggle = document.querySelector("#meeting-actions-toggle");
            return Boolean(toggle && toggle.offsetParent !== null);
          }
          if (screen === "reader") {
            const title = document.querySelector("#title");
            const surface = document.querySelector("#pageSurface");
            const image = document.querySelector("#pageImage");
            return Boolean(title?.textContent.includes(paperTitle) && !surface?.hidden &&
              image?.complete && image.naturalWidth > 0);
          }
          if (screen === "settings-storage") {
            const tab = document.querySelector('#settings-tab-storage[aria-selected="true"]');
            const section = document.getElementById("settings-section-storage");
            const dataPath = document.getElementById("storage-data-path");
            return Boolean(tab && section?.getClientRects().length && dataPath?.textContent.trim());
          }
          return false;
        },
        {
          screen: step.screen,
          content: step.content,
          apiLocale: step.apiLocale,
          theme: step.theme,
          colorTheme: step.colorTheme,
          paperTitle: fixtures.paper.title,
        }
      ),
    `screen ready: ${step.file}`,
    15000
  );

  // Let layout and paint settle for two animation frames.
  await session.evaluate(
    () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))
  );
}

async function checkRoomMotion(session, theme) {
  // The fixture has two idle seats and an empty transcript. Sample the running
  // state on a rendered participant and a timestamp without starting a round.
  function readMotion() {
    const controls = document.getElementById("studio-room-controls");
    const wasCollapsed = !controls.open;
    controls.open = true;
    const toggle = document.getElementById("participants-toggle");
    const wasClosed = document.getElementById("participants-panel").hidden;
    if (wasClosed) toggle.click();
    const seat = document.querySelector("#member-seats .seat");
    const wasActive = seat.classList.contains("active");
    const timestamp = document.createElement("time");
    timestamp.className = "message-time";
    document.getElementById("rounds").append(timestamp);
    seat.classList.add("active");
    try {
      return {
        reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
        pulse: getComputedStyle(seat.querySelector(".seat-indicator")).animationName,
        draftScroll: getComputedStyle(document.getElementById("setup-scroll")).scrollBehavior,
        transcriptScroll: getComputedStyle(document.getElementById("table-scroll")).scrollBehavior,
        fade: parseFloat(getComputedStyle(timestamp).transitionDuration) > 0,
      };
    } finally {
      seat.classList.toggle("active", wasActive);
      timestamp.remove();
      if (wasClosed) toggle.click();
      if (wasCollapsed) controls.open = false;
    }
  }
  assert.deepEqual(await session.evaluate(readMotion), {
    reduced: false, pulse: "breathe", draftScroll: "smooth", transcriptScroll: "auto", fade: true,
  });
  await session.emulateMedia(theme, "reduce");
  try {
    assert.deepEqual(await session.evaluate(readMotion), {
      reduced: true, pulse: "none", draftScroll: "auto", transcriptScroll: "auto", fade: false,
    });
  } finally {
    await session.emulateMedia(theme);
  }
}

function isReaderComparisonView(step) {
  return step.screen === "reader" && step.width === 1380 && step.height === 900 &&
    step.locale === "zh" && step.theme === "light" && step.colorTheme === DEFAULT_COLOR_THEME;
}

function checksWorkspaceLayout(step, readerComparison) {
  return readerComparison !== "historical" &&
    step.locale === "zh" && step.theme === "light" && step.colorTheme === DEFAULT_COLOR_THEME &&
    ["home", "project-overview", "single-chat", "roundtable-room", "reader"].includes(step.screen);
}

async function checkReaderRows(session, step) {
  const layout = await session.evaluate(async () => {
    await document.fonts.ready;
    const bounds = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
    const controls = selector => Array.from(document.querySelectorAll(selector))
      .filter(node => node.checkVisibility({opacityProperty: true, visibilityProperty: true}))
      .map(node => ({id: node.id, ...node.getBoundingClientRect().toJSON()}))
      .filter(rect => rect.width > 0 && rect.height > 0);
    const scrollport = document.querySelector(".reader-tools");
    return {
      globalBar: bounds(".workspace-bar"),
      toolbar: bounds(".viewer > .toolbar"),
      viewport: bounds("#viewport"),
      footer: bounds(".viewer > .foot"),
      tools: controls(".viewer > .toolbar :is(button, input):not(#readerMoreMenu *)"),
      status: controls(".viewer > .foot :is(button, [role=status])"),
      scrollport: scrollport?.getBoundingClientRect().toJSON(),
      horizontalOverflow: scrollport ? scrollport.scrollWidth - scrollport.clientWidth : null,
    };
  });
  assert.ok(layout.globalBar.bottom <= layout.toolbar.top + 1 &&
    layout.toolbar.bottom <= layout.viewport.top + 1 &&
    layout.viewport.bottom <= layout.footer.top + 1,
    `Reader bars must surround the PDF in order: ${step.file}`);
  assert.deepEqual(layout.tools.map(({id}) => id), [
    "prev", "pageNo", "next", "smaller", "fit", "larger", "regionButton", "findButton",
    "reader-inspect", "handoff", "readerMoreButton",
  ], `Reader toolbar controls must all be visible in order: ${step.file}`);
  assert.ok(layout.status.some(({id}) => id === "pageStatus"), `Reader page status must be visible: ${step.file}`);
  for (const [bar, controls] of [[layout.toolbar, layout.tools], [layout.footer, layout.status]]) {
    const center = (controls[0].top + controls[0].bottom) / 2;
    let right = bar.left;
    for (const item of controls) {
      assert.ok(Math.abs((item.top + item.bottom) / 2 - center) <= 1,
        `Reader ${item.id} is outside its single row: ${step.file}`);
      assert.ok(item.left >= right - 1 && item.right <= bar.right + 1,
        `Reader ${item.id} overlaps another control or is clipped by its bar: ${step.file}`);
      right = item.right;
    }
  }
  assert.ok(layout.scrollport && layout.horizontalOverflow <= 1,
    `Reader tools require horizontal scrolling (${layout.horizontalOverflow}px): ${step.file}`);
  for (const item of layout.tools.filter(({id}) => id !== "readerMoreButton")) {
    assert.ok(item.left >= layout.scrollport.left - 1 && item.right <= layout.scrollport.right + 1,
      `Reader ${item.id} is clipped by the toolbar scrollport: ${step.file}`);
  }
}

async function checkReaderMenuFocus(session, step) {
  const focus = await session.evaluate(() => {
    const trigger = document.getElementById("readerMoreButton");
    const menu = document.getElementById("readerMoreMenu");
    const key = (node, key) => node.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true, cancelable: true}));
    trigger.focus();
    key(trigger, "ArrowDown");
    const opened = !menu.hidden && trigger.getAttribute("aria-expanded") === "true";
    const focusedItem = document.activeElement.id;
    key(document.activeElement, "Escape");
    return {
      opened, focusedItem,
      closed: menu.hidden && trigger.getAttribute("aria-expanded") === "false",
      restoredFocus: document.activeElement === trigger,
    };
  });
  assert.deepEqual(focus, {opened: true, focusedItem: "citation", closed: true, restoredFocus: true},
    `Reader More must open with ArrowDown and restore focus on Escape: ${step.file}`);
}

async function measureReader(session) {
  return session.evaluate(async () => {
    await document.fonts.ready;
    const viewport = document.querySelector("#viewport").getBoundingClientRect();
    return {
      configuration: {
        window: [innerWidth, innerHeight],
        paper: document.querySelector("#title").textContent.trim(),
        page: document.querySelector("#pageNo").value,
        locale: document.documentElement.lang,
        theme: document.documentElement.dataset.theme,
        colorTheme: document.documentElement.dataset.colorTheme,
        textSize: document.documentElement.dataset.textSize,
        navigationExpanded: document.querySelector("#workspace-nav-toggle").getAttribute("aria-expanded"),
        inspectorOpen: !document.querySelector("#reader-inspector").hidden,
        contextRailOpen: !document.querySelector("#context-rail").hidden,
      },
      viewportTop: viewport.top,
      viewportBottom: viewport.bottom,
      visibleViewportHeight: Math.min(innerHeight, viewport.bottom) - Math.max(0, viewport.top),
      headerRowHeight: document.querySelector(".reader-header")?.getBoundingClientRect().height || 0,
    };
  });
}

function assertReaderHeightGain(before, after) {
  assert.deepEqual(after.configuration, before.configuration, "Reader comparison settings changed");
  assert.deepEqual(before.configuration.window, [1380, 900]);
  assert.equal(before.configuration.inspectorOpen, false);
  assert.equal(before.configuration.contextRailOpen, false);
  assert.ok(before.headerRowHeight > 0 && before.visibleViewportHeight > 0,
    "Historical Reader must show its header row and PDF viewport");
  const gain = after.visibleViewportHeight - before.visibleViewportHeight;
  assert.ok(gain >= before.headerRowHeight,
    `Reader gained ${gain}px (${before.visibleViewportHeight} → ${after.visibleViewportHeight}px); expected at least one historical header row (${before.headerRowHeight}px)`);
}

async function assertRenderedControlContracts(session, rootSelector, expected, checkboxContract = "switch or selection") {
  const issues = await session.evaluate(({rootSelector, expected, checkboxContract}) => {
    const root = document.querySelector(rootSelector);
    if (!root) return [`Missing ${rootSelector}`];
    const issues = expected.filter(selector => !root.querySelector(selector)).map(selector => `Missing ${selector}`);
    const describe = control => control.id ? `#${control.id}` : control.outerHTML.split(">")[0] + ">";
    const variants = ["primary", "secondary", "ghost", "danger"];
    const components = ["btn-icon", "icon-button", "workspace-icon", "action-link", "menu-item"];
    const roles = ["tab", "switch", "option", "menuitem"];
    for (const button of root.querySelectorAll("button")) {
      const hasClass = name => button.classList.contains(name);
      const role = (button.getAttribute("role") || "").trim().split(/\s+/);
      if (variants.some(hasClass) && !hasClass("button")) {
        issues.push(`${describe(button)} has a variant without .button`);
      } else if (!variants.some(hasClass) && !components.some(hasClass) && !roles.some(name => role.includes(name))) {
        issues.push(`${describe(button)} has no button component`);
      }
    }
    for (const checkbox of root.querySelectorAll('input[type="checkbox"]')) {
      const isSwitch = checkbox.getAttribute("role")?.trim().toLowerCase() === "switch";
      const isSelection = checkbox.dataset.checkboxRole?.trim().toLowerCase() === "selection";
      const matches = {switch: isSwitch, selection: isSelection && !isSwitch, "switch or selection": isSwitch || isSelection};
      if (!matches[checkboxContract]) {
        issues.push(`${describe(checkbox)} must declare ${checkboxContract} semantics`);
      }
    }
    const dialogs = root.matches("dialog") ? [root] : [...root.querySelectorAll("dialog")];
    for (const dialog of dialogs) {
      const own = selector => [...dialog.querySelectorAll(selector)].filter(node => node.closest("dialog") === dialog);
      for (const selector of ["header, .dialog-head", ".dialog-body", "footer.dialog-footer"]) {
        if (!own(selector).length) issues.push(`${describe(dialog)} is missing ${selector}`);
      }
      // Match the source audit: a hidden second primary still breaks the contract.
      const primaryButtons = own("button.button.primary");
      if (primaryButtons.length > 1) issues.push(`${describe(dialog)} has ${primaryButtons.length} primary buttons`);
    }
    return issues;
  }, {rootSelector, expected, checkboxContract});
  assert.deepEqual(issues, [], `Rendered controls in ${rootSelector}:\n${issues.join("\n")}`);
}

async function checkDesktopContrast(session, step) {
  const audit = await session.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d");
    const rgb = color => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    };
    const lum = ([r, g, b]) => {
      const lin = [r, g, b].map(v => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    };
    const ratio = (fg, bg) => {
      const l1 = lum(rgb(fg)), l2 = lum(rgb(bg));
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const styles = getComputedStyle(document.documentElement);
    const token = name => styles.getPropertyValue(name).trim();
    const canvasBg = token("--bg-canvas");
    const surfaceBg = token("--bg-surface");
    const subtleBg = token("--bg-subtle");
    const ink = token("--ink-primary");
    const muted = token("--ink-muted");
    const accent = token("--accent");
    const accentInk = token("--accent-ink");
    const focusRing = token("--focus-ring");
    const danger = token("--danger");
    const warning = token("--warning");
    const success = token("--success");
    const actionLink = document.querySelector("#dashboard-view .action-link");
    const checks = [
      ["ink on canvas", ratio(ink, canvasBg), 4.5],
      ["ink on surface", ratio(ink, surfaceBg), 4.5],
      ["ink on subtle", ratio(ink, subtleBg), 4.5],
      ["muted on surface", ratio(muted, surfaceBg), 4.5],
      ["muted on canvas", ratio(muted, canvasBg), 4.5],
      ["accent on surface", ratio(accent, surfaceBg), 4.5],
      ["accent-ink on accent", ratio(accentInk, accent), 4.5],
      ["focus-ring on surface", ratio(focusRing, surfaceBg), 3.0],
      ["focus-ring on canvas", ratio(focusRing, canvasBg), 3.0],
      ["danger on surface", ratio(danger, surfaceBg), 4.5],
      ["warning on surface", ratio(warning, surfaceBg), 4.5],
      ["success on surface", ratio(success, surfaceBg), 4.5],
      ["diff addition gutter", ratio(token("--diff-add-gutter"), token("--diff-add-bg")), 4.5],
      ["diff removal gutter", ratio(token("--diff-remove-gutter"), token("--diff-remove-bg")), 4.5],
    ];
    if (document.querySelector("#root")) {
      for (const seat of ["blue", "green", "amber", "rose"]) {
        const background = token("--seat-" + seat);
        checks.push(["Roundtable avatar " + seat, background ? ratio(canvasBg, background) : 0, 4.5]);
      }
    }
    if (actionLink) {
      checks.push(["rendered .action-link", ratio(getComputedStyle(actionLink).color, surfaceBg), 4.5]);
    }
    return checks.map(([label, value, min]) => ({label, value: Number(value.toFixed(2)), min, ok: value >= min}));
  });
  const failed = audit.filter(item => !item.ok);
  assert.deepEqual(
    failed,
    [],
    `WCAG AA contrast failed for ${step.locale}/${step.theme}/${step.colorTheme}: ${JSON.stringify(failed)}`
  );
}

// The packaged application defaults to React. Keep the classic matrix below
// on its own explicit route, so neither shell can silently stand in for the other.
function classicUrl(origin, route) {
  const url = new URL(route, origin);
  url.searchParams.set("ui", "classic");
  return url.href;
}

function modernCapturePlan() {
  const plan = [];
  for (const {width, height, name} of VIEWPORTS) {
    for (const {name: locale, apiValue} of LOCALES) {
      for (const theme of THEMES) {
        for (const colorTheme of ["codex-gray", "clean", ...COLOR_THEMES]) {
          const screens = colorTheme === "codex-gray" ? ["library", "commands", "roundtable", "settings"] : ["library"];
          for (const screen of screens) {
            plan.push({screen, width, height, locale, apiValue, theme, colorTheme,
              file: `${screen}__${name}__${locale}__${theme}__${colorTheme}.png`});
          }
        }
      }
    }
  }
  return plan;
}

async function captureModernScreens(host, session, fixtures, outputDir) {
  const plan = modernCapturePlan();
  await mkdir(outputDir, {recursive: true});
  const routes = {
    library: "/research?view=library",
    roundtable: "/lab?tool=roundtable&project=" + encodeURIComponent(fixtures.project.id),
    settings: "/settings?section=cli",
  };
  let language;
  for (const step of plan) {
    const {file, screen, width, height, locale, apiValue, theme, colorTheme} = step;
    if (language !== apiValue) {
      await session.setViewport(width, height);
      await host.request("/api/research/interface", "PATCH", {language: apiValue}, 200);
      language = apiValue;
    }
    if (screen === "commands") {
      // Use the live toolbar in the preceding Library capture.
      await session.evaluate(en => {
        const label = en ? "Search workspace" : "搜索工作区";
        document.querySelector(`#root button[aria-label="${label}"]`).click();
      }, locale === "en");
    } else {
      await session.emulateMedia(theme, "reduce");
      await session.evaluate(({theme, colorTheme, apiValue}) => {
        localStorage.setItem("studio.interface-language", apiValue);
        localStorage.setItem("studio.appearance", theme);
        localStorage.setItem("studio.color-theme", colorTheme);
      }, step);
      await session.goto(host.origin + routes[screen]);
    }
    await eventually(() => session.evaluate(({screen, locale, theme, colorTheme}) => {
      const root = document.documentElement;
      const en = locale === "en";
      if (!document.querySelector("#root") || root.lang !== (en ? "en" : "zh-CN") ||
          root.dataset.theme !== theme || root.dataset.colorTheme !== colorTheme) return false;
      if (screen === "commands") return document.activeElement?.matches("[cmdk-input]") &&
        document.querySelector("[cmdk-item] kbd")?.textContent === (en ? "Navigate" : "导航");
      if (screen === "library") return !!document.querySelector("#root tr[data-paper-id]") &&
        !!document.querySelector("#root [data-library-details]");
      if (screen === "roundtable") {
        const label = en ? "Roundtable tool configuration" : "圆桌讨论工具配置卡片";
        const card = document.querySelector(`#root section[aria-label="${label}"]`);
        const picker = card?.querySelector(`button[role="combobox"][aria-label="${en ? "Model 1" : "模型 1"}"]`);
        return !!card?.querySelector("button[type=submit]") &&
          !!picker && !picker.disabled && picker.textContent.includes("Fixture seat 1");
      }
      return !!document.querySelector('#root input[type="number"][min="10"]:enabled');
    }, step), "modern desktop " + file);
    if (screen === "roundtable") {
      const selector = `button[role="combobox"][aria-label="${locale === "en" ? "Model 1" : "模型 1"}"]`;
      for (const name of ["Fixture seat 2", "Fixture seat 1"]) {
        await session.evaluate(selector => {
          const trigger = document.querySelector(selector);
          trigger.focus();
          trigger.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowDown", bubbles: true, cancelable: true}));
        }, selector);
        await eventually(() => session.evaluate(name => {
          const option = [...document.querySelectorAll('[data-model-picker] [data-model-choice]')]
            .find(option => option.textContent.includes(name));
          if (!option) return false;
          option.click();
          return true;
        }, name), "roundtable model option " + name);
        await eventually(() => session.evaluate(({selector, name}) => {
          const trigger = document.querySelector(selector);
          return trigger?.getAttribute("aria-expanded") === "false" && trigger.textContent.includes(name);
        }, {selector, name}), "roundtable selected model " + name);
      }
    }
    if (screen === "library") await checkDesktopContrast(session, step);
    const layout = await session.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const header = document.getElementById("main-content").previousElementSibling;
      const bounds = header.getBoundingClientRect();
      const clipped = Array.from(header.querySelectorAll("button, a")).filter(button => {
        const rect = button.getBoundingClientRect();
        return rect.width && rect.height && (rect.left < Math.max(0, bounds.left) - 1 ||
          rect.right > Math.min(innerWidth, bounds.right) + 1 || rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1);
      }).map(button => button.getAttribute("aria-label") || button.textContent);
      return {overflow: document.documentElement.scrollWidth - innerWidth, clipped};
    });
    assert.ok(layout.overflow <= 1, `${file}: page overflows horizontally by ${layout.overflow}px`);
    assert.deepEqual(layout.clipped, [], `${file}: clipped toolbar controls`);
    await session.screenshot(path.join(outputDir, file));
  }
  assert.deepEqual(session.errors, [], "Unexpected page errors in the modern desktop");
  await writeFile(path.join(outputDir, "manifest.json"), JSON.stringify(plan, null, 2) + "\n");
  console.log(`Captured ${plan.length} modern desktop screenshots in ${outputDir}.`);
}

async function checkGeneratedControlContracts(session, origin, fixtures) {
  const waitFor = selector => eventually(() => session.evaluate(selector => Boolean(document.querySelector(selector)), selector),
    `rendered control ${selector}`, 15000);
  const click = selector => session.evaluate(selector => document.querySelector(selector).click(), selector);

  await session.goto(classicUrl(origin, "/research"));
  const editHome = '#dashboard-view [data-dashboard-control="edit"]';
  await waitFor(editHome);
  await click(editHome);
  await waitFor('#dashboard-layout [data-dashboard-control="visible"]');
  await assertRenderedControlContracts(session, "#dashboard-layout", ['input[type="checkbox"][data-dashboard-control="visible"]',
    'button[data-dashboard-control="up"]'], "switch");

  await session.goto(classicUrl(origin, "/research?view=papers"));
  const selectPaper = `[data-library-selection="${fixtures.paper.id}"]`;
  const importPaper = '#main [data-action="new-paper"]';
  await waitFor(selectPaper);
  await assertRenderedControlContracts(session, "#paper-results", [`input[type="checkbox"]${selectPaper}`, 'button[data-inspect-object="paper"]'],
    "selection");
  await click(importPaper);
  await waitFor("#modal[open] [data-paper-intake]");
  await assertRenderedControlContracts(session, "#modal[open]", ["button[data-import-preview-button]",
    'input[type="checkbox"][name="lookup_metadata"][role="switch"]']);

  await session.goto(classicUrl(origin, screenRoute("roundtable-room", fixtures)));
  await waitFor("#run-materials dialog");
  await assertRenderedControlContracts(session, "#run-materials", ["dialog"]);
}

async function setCaptureAppearance(host, session, {theme, colorTheme}) {
  const settings = {appearance: theme, color_theme: colorTheme, text_size: "standard", reading_font: "serif"};
  // Studio restores server preferences after the page has applied its localStorage cache.
  await host.request("/api/studio/settings", "POST", settings, 200);
  await session.evaluate(({appearance, color_theme, text_size, reading_font}) => {
    localStorage.setItem("studio.appearance", appearance);
    localStorage.setItem("studio.color-theme", color_theme);
    localStorage.setItem("studio.text-size", text_size);
    localStorage.setItem("studio.reading-font", reading_font);
  }, settings);
}

function readerRequestHeader(readerComparison) {
  return readerComparison === "historical" ? "X-Roundtable" : undefined;
}

async function captureVisualBaselines(binary, outputDir, plan, readerComparison) {
  await mkdir(outputDir, {recursive: true});

  const base = await mkdtemp(path.join(await realpath(tmpdir()), "sci-visual-baselines-"));
  const contentBaseline = plan.some(step => step.content);
  const gateway = await localGateway(contentBaseline ? {responseFor: contentModelResponses()} : undefined);
  let host;
  let session;
  try {
    const spec = path.join(base, "Baseline.app", "Contents", "Resources", "sci-station.agent.js");
    await mkdir(path.dirname(spec), {recursive: true});
    await writeFile(spec, "// Offline synthetic model catalog fixture.\n");
    const env = await fixtureHome(base, gateway.port, spec);
    const dataDir = path.join(base, "root");
    // The historical Reader predates the v2 provider profile and namespaced model IDs.
    if (readerComparison !== "historical") await enableExternalMagpieFixture(dataDir, gateway.port);
    const requestHeader = readerRequestHeader(readerComparison);
    const probe = await listen();
    const {port} = probe.address();
    await closeServer(probe);

    host = await launch(binary, port, dataDir, env, "serve", undefined, undefined, requestHeader);
    const fixtures = await seedSyntheticFixtures(host, plan);
    if (contentBaseline) fixtures.content = await seedContentFixtures(host, fixtures);
    const playwright = tryLoadPlaywright();
    session = playwright
      ? await openPlaywrightSession(playwright, host.origin)
      : await openCdpSession(base);

    // Bootstrap origin so localStorage can be configured before navigating through the matrix.
    await session.goto(host.origin + "/research");

    if (readerComparison !== "historical") {
      await captureModernScreens(host, session, fixtures, path.join(outputDir, "modern"));
      await session.emulateMedia("light");
      await session.evaluate(() => localStorage.removeItem("studio.interface-language"));
    }

    let readerGeometry;
    let currentViewport = "";
    let currentLocale = "";
    let currentTheme = "";
    let currentColorTheme = "";
    const manifestEntries = [];

    for (const step of plan) {
      if (currentViewport !== step.viewport) {
        await session.setViewport(step.width, step.height);
        currentViewport = step.viewport;
      }
      if (currentLocale !== step.apiLocale) {
        await host.request("/api/research/interface", "PATCH", {language: step.apiLocale}, 200);
        currentLocale = step.apiLocale;
      }
      if (currentTheme !== step.theme || currentColorTheme !== step.colorTheme) {
        await session.emulateMedia(step.theme);
        await setCaptureAppearance(host, session, step);
        currentTheme = step.theme;
        currentColorTheme = step.colorTheme;
      }

      const route = step.content ? contentRoute(step.screen, fixtures) : screenRoute(step.screen, fixtures);
      await session.goto(readerComparison === "historical" ? host.origin + route : classicUrl(host.origin, route));
      await waitForScreenReady(session, step, fixtures);
      if (step.content) {
        await waitForContent(session, step);
        await checkContentLayout(session, step);
      }
      if (step.screen === "reader" && readerComparison !== "historical") await checkReaderRows(session, step);
      if (step.screen === "roundtable-room" && step.width === 1380 && step.theme === "light" && step.locale === "zh") {
        await checkRoomMotion(session, step.theme);
      }

      if (step.screen === "home" && step.viewport === "1380x900") {
        await checkDesktopContrast(session, step);
      }
      if (readerComparison && isReaderComparisonView(step)) readerGeometry = await measureReader(session);

      const dest = path.join(outputDir, step.file);
      const appearance = await session.evaluate(() => {
        const {lang, dataset: {theme, colorTheme, textSize}} = document.documentElement;
        return {lang, theme, colorTheme, textSize};
      });
      assert.deepEqual(appearance, {
        lang: step.apiLocale, theme: step.theme, colorTheme: step.colorTheme, textSize: "standard",
      }, `Rendered appearance before capture: ${step.file}`);
      await session.screenshot(dest);
      if (step.screen === "reader" && readerComparison !== "historical") await checkReaderMenuFocus(session, step);
      manifestEntries.push({
        file: step.file,
        screen: step.screen,
        viewport: step.viewport,
        locale: step.locale,
        theme: step.theme,
        colorTheme: step.colorTheme,
      });

      if (checksWorkspaceLayout(step, readerComparison)) {
        const checkLayout = () =>
          session.evaluate(() => {
            const region = document.querySelector(".workspace-region");
            const rail = document.querySelector("#context-rail");
            const visibleControls = selector => {
              const bar = document.querySelector(selector);
              if (!bar) return [];
              const barRect = bar.getBoundingClientRect();
              if (barRect.width === 0 || barRect.height === 0) return [];
              const items = Array.from(bar.querySelectorAll("a, button, summary, select")).filter(el => {
                if (el.hidden || el.closest("[hidden]")) return false;
                const style = getComputedStyle(el);
                if (style.display === "none" || style.visibility === "hidden") return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
              });
              const issues = [];
              for (const el of items) {
                const r = el.getBoundingClientRect();
                if (r.right > window.innerWidth + 1 || r.left < -1) {
                  issues.push({
                    kind: "clipped",
                    selector,
                    id: el.id || el.textContent.trim().slice(0, 24),
                    left: Math.round(r.left),
                    right: Math.round(r.right),
                    vw: window.innerWidth,
                  });
                }
              }
              for (let i = 0; i < items.length; i++) {
                const a = items[i].getBoundingClientRect();
                for (let j = i + 1; j < items.length; j++) {
                  const b = items[j].getBoundingClientRect();
                  const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                  const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                  if (overlapX > 2 && overlapY > 2) {
                    issues.push({
                      kind: "overlap",
                      selector,
                      a: items[i].id || items[i].textContent.trim().slice(0, 20),
                      b: items[j].id || items[j].textContent.trim().slice(0, 20),
                      overlapX: Math.round(overlapX),
                      overlapY: Math.round(overlapY),
                    });
                  }
                }
              }
              return issues;
            };
            const overflowX = document.documentElement.scrollWidth - window.innerWidth;
            return {
              regionContainer: region ? getComputedStyle(region).containerType : "",
              railContainer: rail ? getComputedStyle(rail).containerType : "",
              railVisible: Boolean(rail && !rail.hidden),
              overflowX,
              issues: [
                ...visibleControls(".workspace-bar"),
                ...visibleControls(".room-context-bar"),
              ],
            };
          });

        const closedState = await checkLayout();
        assert.equal(closedState.regionContainer, "inline-size", `${step.screen}@${step.viewport} .workspace-region container-type`);
        assert.equal(closedState.railContainer, "inline-size", `${step.screen}@${step.viewport} #context-rail container-type`);
        assert.ok(closedState.overflowX <= 1, `${step.screen}@${step.viewport} rail-closed horizontal overflow: ${closedState.overflowX}px`);
        assert.deepEqual(closedState.issues, [], `${step.screen}@${step.viewport} rail-closed control overlap/clipping`);

        if (step.screen === "roundtable-room" && step.viewport === "1380x900") {
          await expectMeetingPane(session, "chat");
          await session.evaluate(() => {
            const note = document.getElementById("run-note");
            note.value = "Synthetic meeting draft";
            note.dispatchEvent(new Event("input", {bubbles: true}));
            document.getElementById("room-chat-toggle").click();
          });
          await expectMeetingPane(session, "board");
          await session.evaluate(() => document.getElementById("room-chat-toggle").click());
          await expectMeetingPane(session, "chat");
          const retainedDraft = await session.evaluate(() => {
            const note = document.getElementById("run-note");
            const draft = note.value;
            note.value = "";
            note.dispatchEvent(new Event("input", {bubbles: true}));
            return draft;
          });
          assert.equal(retainedDraft, "Synthetic meeting draft");
        }
        if (["single-chat", "roundtable-room"].includes(step.screen)) {
          const railHidden = await session.evaluate(() => {
            const toggle = document.getElementById("shell-assist");
            return !toggle?.getClientRects().length && document.getElementById("context-rail")?.hidden;
          });
          assert.ok(railHidden, `${step.screen}@${step.viewport} must hide Ask AI and its rail`);
          continue;
        }
        const canToggle = await session.evaluate(() => {
          const btn = document.getElementById("shell-assist");
          if (!btn?.getClientRects().length || btn.disabled) return false;
          btn.focus();
          btn.click();
          return true;
        });
        if (canToggle) {
          await eventually(
            () => session.evaluate(() => {
              const rail = document.getElementById("context-rail");
              return Boolean(rail && !rail.hidden);
            }),
            `context rail open on ${step.screen}@${step.viewport}`,
            5000
          );
          await delay(120);
          const openState = await checkLayout();
          assert.equal(openState.railVisible, true, `${step.screen}@${step.viewport} context rail should be open`);
          assert.ok(openState.overflowX <= 1, `${step.screen}@${step.viewport} rail-open horizontal overflow: ${openState.overflowX}px`);
          assert.deepEqual(openState.issues, [], `${step.screen}@${step.viewport} rail-open control overlap/clipping`);
          await session.screenshot(path.join(outputDir, `${step.screen}__${step.viewport}__rail-open.png`));
          await session.evaluate(() => {
            const btn = document.getElementById("shell-assist");
            if (btn && btn.getAttribute("aria-pressed") === "true") btn.click();
          });
          await eventually(
            () => session.evaluate(() => {
              const rail = document.getElementById("context-rail");
              return Boolean(!rail || rail.hidden);
            }),
            `context rail closed on ${step.screen}@${step.viewport}`,
            5000
          );
        }
      }
    }

    if (readerComparison !== "historical") await checkGeneratedControlContracts(session, host.origin, fixtures);
    assert.deepEqual(session.errors, [], "Unexpected page errors during visual baseline capture");
    const manifestPath = path.join(outputDir, "manifest.json");
    await writeFile(
      manifestPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          count: manifestEntries.length,
          viewports: VIEWPORTS,
          screens: contentBaseline ? [...SCREENS, ...CONTENT_SCREENS.map(({id, label}) => ({id, label}))] : SCREENS,
          entries: manifestEntries,
          readerGeometry,
        },
        null,
        2
      ) + "\n"
    );

    if (process.env.SCI_STATION_SMOKE_SCREENSHOT && plan.some(step => step.screen === "home")) {
      const homeDefault = path.join(outputDir, "home__1380x900__zh__light__iris.png");
      const target = path.resolve(process.env.SCI_STATION_SMOKE_SCREENSHOT);
      if (target !== homeDefault) {
        const {copyFile} = require("node:fs/promises");
        await mkdir(path.dirname(target), {recursive: true});
        await copyFile(homeDefault, target);
      }
    }

    console.log(
      `Captured ${manifestEntries.length} visual baseline screenshots in ${outputDir} (0 page errors).`
    );
    return {outputDir, manifestPath, count: manifestEntries.length, readerGeometry};
  } finally {
    const stopped = await Promise.allSettled([session?.close(), host?.close()]);
    try {
      await closeServer(gateway.server);
    } finally {
      await rm(base, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
    }
    for (const result of stopped) {
      if (result.status === "rejected") throw result.reason;
    }
  }
}

async function runVisualBaselines(binary, outputArg, referenceBinary) {
  if (!binary) throw new Error(
    "Usage: node tests/smoke/macos/workbench-visual-baselines-smoke.cjs <sci-station-binary> [output-dir] [pre-redesign-binary]"
  );
  const outputDir = resolveOutputDir(outputArg);
  const plan = buildCapturePlan();
  if (!referenceBinary) return captureVisualBaselines(binary, outputDir, plan);

  const reference = await captureVisualBaselines(referenceBinary, path.join(outputDir, "reader-before"),
    plan.filter(isReaderComparisonView), "historical");
  const candidate = await captureVisualBaselines(binary, outputDir, plan, "current");
  const before = reference.readerGeometry;
  const after = candidate.readerGeometry;
  const comparison = {before, after, gain: after.visibleViewportHeight - before.visibleViewportHeight};
  await writeFile(path.join(outputDir, "reader-geometry.json"), JSON.stringify(comparison, null, 2) + "\n");
  console.log("Reader geometry (CSS pixels)", JSON.stringify(comparison));
  assertReaderHeightGain(before, after);
  return candidate;
}

module.exports = {
  assertReaderHeightGain,
  checksWorkspaceLayout,
  VIEWPORTS,
  LOCALES,
  THEMES,
  COLOR_THEMES,
  SCREENS,
  CONTENT_SCREENS,
  buildCapturePlan,
  modernCapturePlan,
  classicUrl,
  resolveOutputDir,
  resolveChromeBinary,
  readerRequestHeader,
  seedSyntheticFixtures,
  setCaptureAppearance,
  runVisualBaselines,
};

if (require.main === module) {
  runVisualBaselines(process.argv[2], process.argv[3], process.argv[4]).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
