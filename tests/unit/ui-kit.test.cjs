"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");

const STATIC_DIR = path.join(__dirname, "../..", "web", "static");
const readStatic = (rel) => fs.readFileSync(path.join(STATIC_DIR, rel), "utf8");

test("ui-kit.html renders every canonical primitive without contract violations", () => {
  const html = readStatic("ui-kit.html");
  for (const required of [
    "/static/tokens.css",
    "/static/components.css",
    "/static/ui-kit.css",
    'type="module" src="/static/modules/ui-kit/entry.js"',
    'class="button primary"',
    'class="button secondary"',
    'class="button ghost"',
    'class="button danger"',
    'class="btn-icon"',
    'class="icon-button"',
    'class="workspace-icon"',
    'class="action-link"',
    'role="switch"',
    'class="setting-row"',
    'class="model-effort-control"',
    'class="card card--primary',
    'class="card card--secondary',
    'class="card card--compact',
    'class="card card--empty',
    'class="empty-row"',
    'class="quick-add-row"',
    'class="status-badge status-badge--accent"',
    'class="disclosure"',
    'role="menu"',
    'class="menu-item"',
    'class="diff-view"',
    'class="dialog-footer"',
  ]) {
    assert.ok(html.includes(required), `Missing ${required} in ui-kit.html`);
  }
  const menuItems = html.match(/<button[^>]+role="menuitem"[^>]*>/g) || [];
  assert.equal(menuItems.length, 3);
  for (const item of menuItems) assert.match(item, /tabindex="-1"/);
  assert.doesNotMatch(html, /<style[\s>]/i);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
});

test("the UI Kit entry switches theme, accent, text size, locale, menus, and dialogs without fetch or globals", () => {
  const doc = {
    lang: "zh-CN",
    activeElement: null,
    documentElement: {
      lang: "zh-CN",
      dataset: {},
    },
  };
  const elements = new Map();

  function makeElement(id, extra = {}) {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      id,
      value: "",
      type: "",
      checked: false,
      hidden: false,
      open: false,
      textContent: "",
      dataset: {},
      selectedOptions: [],
      children: [],
      setAttribute(name, val) {
        attrs.set(name, String(val));
      },
      getAttribute(name) {
        return attrs.get(name) ?? null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event = {}) {
        const payload = {
          type,
          target: el,
          preventDefault() { this.defaultPrevented = true; },
          ...event,
        };
        for (const fn of listeners.get(type) || []) {
          fn(payload);
        }
        return payload;
      },
      focus() {
        doc.activeElement = el;
      },
      querySelectorAll() {
        return [];
      },
      closest() {
        return null;
      },
      ...extra,
    };
    elements.set(id, el);
    return el;
  }

  const themeSelect = makeElement("ui-kit-theme", { value: "light" });
  const colorSelect = makeElement("ui-kit-color-theme", { value: "iris" });
  const textSizeSelect = makeElement("ui-kit-text-size", { value: "default" });
  const localeSelect = makeElement("ui-kit-locale", { value: "zh-CN" });
  const instantSwitch = makeElement("uk-switch-instant", { type: "checkbox", checked: true });
  makeElement("uk-switch-secondary", { type: "checkbox", checked: false });
  makeElement("uk-select-sample", { value: "overview" });
  const switchStatus = makeElement("ui-kit-switch-status");
  const effortSlider = makeElement("uk-effort-slider", { value: "2" });
  const effortOutput = makeElement("uk-effort-output", { textContent: "medium" });

  const menuItem1 = makeElement("menu-1", { textContent: "Copy source locator" });
  const menuItem2 = makeElement("menu-2", { textContent: "Export Markdown" });
  const menuItems = [menuItem1, menuItem2];
  const menuTrigger = makeElement("ui-kit-menu-trigger");
  const sampleMenu = makeElement("ui-kit-sample-menu", {
    hidden: true,
    contains: (target) => menuItems.includes(target),
    querySelectorAll: (sel) => (sel === '[role="menuitem"]' ? menuItems : []),
  });
  const menuStatus = makeElement("ui-kit-menu-status");

  const openDialogButton = makeElement("ui-kit-open-dialog");
  const closeDialogButton = makeElement("ui-kit-dialog-close");
  const resetDialogButton = makeElement("ui-kit-dialog-reset");
  const cancelDialogButton = makeElement("ui-kit-dialog-cancel");
  const confirmDialogButton = makeElement("ui-kit-dialog-confirm");
  const sampleDialog = makeElement("ui-kit-sample-dialog", {
    showModal() { this.open = true; },
    close() { this.open = false; },
  });

  const i18nNode = makeElement("i18n-node", {
    dataset: { zh: "标题", en: "Heading", zhAriaLabel: "关闭", enAriaLabel: "Close" },
  });

  doc.getElementById = (id) => elements.get(id) || null;
  doc.querySelectorAll = (selector) => {
    if (selector === "[data-zh][data-en]" || selector === "[data-zh-aria-label][data-en-aria-label]") {
      return [i18nNode];
    }
    return [];
  };

  let fetchCalled = false;
  const win = {};
  loadESMInContext("modules/ui-kit/entry.js", {
    document: doc,
    window: win,
    fetch: () => {
      fetchCalled = true;
      throw new Error("fetch must not be called by the UI Kit entry");
    },
  });

  assert.equal(fetchCalled, false);
  assert.deepEqual(Object.keys(win), []);
  assert.equal(doc.documentElement.dataset.colorTheme, "iris");
  assert.equal(i18nNode.textContent, "标题");
  assert.equal(i18nNode.getAttribute("aria-label"), "关闭");

  themeSelect.value = "dark";
  themeSelect.dispatch("change");
  assert.equal(doc.documentElement.dataset.theme, "dark");

  colorSelect.value = "teal";
  colorSelect.dispatch("change");
  assert.equal(doc.documentElement.dataset.colorTheme, "teal");

  textSizeSelect.value = "large";
  textSizeSelect.dispatch("change");
  assert.equal(doc.documentElement.dataset.textSize, "large");

  localeSelect.value = "en";
  localeSelect.dispatch("change");
  assert.equal(doc.documentElement.lang, "en");
  assert.equal(i18nNode.textContent, "Heading");
  assert.equal(i18nNode.getAttribute("aria-label"), "Close");

  instantSwitch.checked = false;
  instantSwitch.dispatch("change");
  assert.match(switchStatus.textContent, /Disabled/);

  effortSlider.value = "3";
  effortSlider.dispatch("input");
  assert.equal(effortOutput.textContent, "high");

  menuTrigger.dispatch("click");
  assert.equal(sampleMenu.hidden, false);
  assert.equal(menuTrigger.getAttribute("aria-expanded"), "true");
  assert.equal(doc.activeElement, menuItem1);

  sampleMenu.dispatch("keydown", { key: "ArrowDown" });
  assert.equal(doc.activeElement, menuItem2);

  sampleMenu.dispatch("click", {
    target: { closest: (sel) => (sel === '[role="menuitem"]' ? menuItem2 : null) },
  });
  assert.equal(sampleMenu.hidden, true);
  assert.equal(menuTrigger.getAttribute("aria-expanded"), "false");
  assert.equal(doc.activeElement, menuTrigger);
  assert.match(menuStatus.textContent, /Export Markdown/);

  for (const shiftKey of [false, true]) {
    menuTrigger.dispatch("click");
    const tab = sampleMenu.dispatch("keydown", { key: "Tab", shiftKey });
    assert.equal(tab.defaultPrevented, undefined, "let the WebView move focus in the requested direction");
    assert.equal(doc.activeElement, menuTrigger, "start sequential focus navigation at the trigger");
    assert.equal(sampleMenu.hidden, true);
    assert.equal(menuTrigger.getAttribute("aria-expanded"), "false");
  }
  menuTrigger.dispatch("click");
  sampleMenu.dispatch("focusout", { relatedTarget: menuItem2 });
  assert.equal(sampleMenu.hidden, false, "keep the menu open when focus moves between items");
  themeSelect.focus();
  sampleMenu.dispatch("focusout", { relatedTarget: themeSelect });
  assert.equal(sampleMenu.hidden, true);
  assert.equal(doc.activeElement, themeSelect, "don't steal focus from an outside control");
  menuTrigger.dispatch("click");
  sampleMenu.dispatch("keydown", { key: "Escape" });
  assert.equal(sampleMenu.hidden, true);
  assert.equal(doc.activeElement, menuTrigger);

  openDialogButton.dispatch("click");
  assert.equal(sampleDialog.open, true);
  closeDialogButton.dispatch("click");
  assert.equal(sampleDialog.open, false);
  assert.equal(doc.activeElement, openDialogButton);

  openDialogButton.dispatch("click");
  cancelDialogButton.dispatch("click");
  assert.equal(sampleDialog.open, false);

  openDialogButton.dispatch("click");
  confirmDialogButton.dispatch("click");
  assert.equal(sampleDialog.open, false);

  resetDialogButton.dispatch("click");
  assert.equal(doc.documentElement.dataset.theme, undefined);
  assert.equal(doc.documentElement.dataset.colorTheme, "terracotta");
  assert.equal(doc.documentElement.dataset.textSize, undefined);
  assert.equal(doc.documentElement.lang, "zh-CN");
});
