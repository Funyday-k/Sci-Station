import { initializeIcons } from "../shared/ui-icons.js";
import { applyPlatformAttributes } from "../shared/platform.js";

initializeIcons();
applyPlatformAttributes();

const EFFORT_LABELS = ["auto", "low", "medium", "high"];
const root = document.documentElement;
const themeSelect = document.getElementById("ui-kit-theme");
const colorSelect = document.getElementById("ui-kit-color-theme");
const readingFontSelect = document.getElementById("ui-kit-reading-font");
const textSizeSelect = document.getElementById("ui-kit-text-size");
const localeSelect = document.getElementById("ui-kit-locale");

const instantSwitch = document.getElementById("uk-switch-instant");
const secondarySwitch = document.getElementById("uk-switch-secondary");
const viewSelect = document.getElementById("uk-select-sample");
const switchStatus = document.getElementById("ui-kit-switch-status");

const effortSlider = document.getElementById("uk-effort-slider");
const effortOutput = document.getElementById("uk-effort-output");

const menuTrigger = document.getElementById("ui-kit-menu-trigger");
const sampleMenu = document.getElementById("ui-kit-sample-menu");
const menuStatus = document.getElementById("ui-kit-menu-status");

const openDialogButton = document.getElementById("ui-kit-open-dialog");
const sampleDialog = document.getElementById("ui-kit-sample-dialog");
const closeDialogButton = document.getElementById("ui-kit-dialog-close");
const resetDialogButton = document.getElementById("ui-kit-dialog-reset");
const cancelDialogButton = document.getElementById("ui-kit-dialog-cancel");
const confirmDialogButton = document.getElementById("ui-kit-dialog-confirm");

let lastDialogOpener = null;

function currentLocale() {
  return localeSelect && localeSelect.value === "en" ? "en" : "zh-CN";
}

function applyTheme(value) {
  if (value === "dark") {
    root.dataset.theme = "dark";
  } else {
    delete root.dataset.theme;
  }
}

function applyColorTheme(value) {
  root.dataset.colorTheme = ["terracotta", "iris", "teal", "amber", "blue"].includes(value) ? value : "terracotta";
}

function applyReadingFont(value) {
  root.dataset.readingFont = value === "sans" ? "sans" : "serif";
}

function applyTextSize(value) {
  if (value === "large" || value === "extra-large") {
    root.dataset.textSize = value;
  } else {
    delete root.dataset.textSize;
  }
}

function applyLocale(locale) {
  const isEn = locale === "en";
  root.lang = isEn ? "en" : "zh-CN";
  const key = isEn ? "en" : "zh";
  const ariaKey = isEn ? "enAriaLabel" : "zhAriaLabel";
  const labelKey = isEn ? "enLabel" : "zhLabel";
  for (const el of document.querySelectorAll("[data-zh][data-en]")) {
    const value = el.dataset[key];
    if (typeof value === "string") {
      el.textContent = value;
    }
  }
  for (const el of document.querySelectorAll("[data-zh-label][data-en-label]")) {
    const label = el.dataset[labelKey];
    if (typeof label === "string") {
      el.setAttribute("label", label);
    }
  }
  for (const el of document.querySelectorAll("[data-zh-aria-label][data-en-aria-label]")) {
    const label = el.dataset[ariaKey];
    if (typeof label === "string") {
      el.setAttribute("aria-label", label);
    }
  }
  applyPlatformAttributes(document, undefined, isEn ? "en" : "zh-Hans");
}

function announceSwitchChange(target) {
  if (!switchStatus || !target) return;
  const isEn = currentLocale() === "en";
  if (target.type === "checkbox") {
    const state = target.checked ? (isEn ? "Enabled" : "已启用") : (isEn ? "Disabled" : "已停用");
    switchStatus.textContent = isEn ? `Saved immediately: ${state}` : `已即时保存：${state}`;
    return;
  }
  const label = target.selectedOptions?.[0]?.textContent || target.value;
  switchStatus.textContent = isEn ? `Saved immediately: ${label}` : `已即时保存：${label}`;
}

function menuItems() {
  return sampleMenu ? Array.from(sampleMenu.querySelectorAll('[role="menuitem"]')) : [];
}

function setMenuOpen(open, focusIndex = -1) {
  if (!menuTrigger || !sampleMenu) return;
  sampleMenu.hidden = !open;
  menuTrigger.setAttribute("aria-expanded", open ? "true" : "false");
  if (open && focusIndex >= 0) {
    const items = menuItems();
    items[focusIndex]?.focus();
  }
}

function closeSampleDialog() {
  if (!sampleDialog) return;
  if (typeof sampleDialog.close === "function") {
    if (sampleDialog.open) sampleDialog.close();
  } else {
    sampleDialog.open = false;
  }
  if (lastDialogOpener && typeof lastDialogOpener.focus === "function") {
    lastDialogOpener.focus();
  }
}

function openSampleDialog(opener) {
  if (!sampleDialog) return;
  lastDialogOpener = opener || openDialogButton;
  if (typeof sampleDialog.showModal === "function") {
    if (!sampleDialog.open) sampleDialog.showModal();
  } else {
    sampleDialog.open = true;
  }
}

themeSelect?.addEventListener("change", () => applyTheme(themeSelect.value));
colorSelect?.addEventListener("change", () => applyColorTheme(colorSelect.value));
readingFontSelect?.addEventListener("change", () => applyReadingFont(readingFontSelect.value));
textSizeSelect?.addEventListener("change", () => applyTextSize(textSizeSelect.value));
localeSelect?.addEventListener("change", () => applyLocale(localeSelect.value));

instantSwitch?.addEventListener("change", () => announceSwitchChange(instantSwitch));
secondarySwitch?.addEventListener("change", () => announceSwitchChange(secondarySwitch));
viewSelect?.addEventListener("change", () => announceSwitchChange(viewSelect));

effortSlider?.addEventListener("input", () => {
  if (!effortOutput) return;
  const index = Math.max(0, Math.min(EFFORT_LABELS.length - 1, Number(effortSlider.value) || 0));
  effortOutput.textContent = EFFORT_LABELS[index];
});

menuTrigger?.addEventListener("click", () => {
  const nextOpen = Boolean(sampleMenu?.hidden);
  setMenuOpen(nextOpen, nextOpen ? 0 : -1);
});

menuTrigger?.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const items = menuItems();
    setMenuOpen(true, event.key === "ArrowUp" ? items.length - 1 : 0);
  }
});

sampleMenu?.addEventListener("keydown", (event) => {
  const items = menuItems();
  const currentIndex = items.indexOf(document.activeElement);
  if (event.key === "Escape" || event.key === "Tab") {
    if (event.key === "Escape") event.preventDefault();
    // Anchor native Tab/Shift+Tab at the trigger, not at a menu item.
    menuTrigger?.focus();
    setMenuOpen(false);
    return;
  }
  if (!items.length) return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    items[(currentIndex + 1) % items.length].focus();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    items[(currentIndex - 1 + items.length) % items.length].focus();
  } else if (event.key === "Home") {
    event.preventDefault();
    items[0].focus();
  } else if (event.key === "End") {
    event.preventDefault();
    items[items.length - 1].focus();
  }
});

sampleMenu?.addEventListener("focusout", (event) => {
  const next = event.relatedTarget;
  if (next !== menuTrigger && !sampleMenu.contains(next)) setMenuOpen(false);
});

menuTrigger?.addEventListener("focusout", (event) => {
  if (sampleMenu && !sampleMenu.contains(event.relatedTarget)) setMenuOpen(false);
});

sampleMenu?.addEventListener("click", (event) => {
  const item = event.target.closest('[role="menuitem"]');
  if (!item) return;
  if (menuStatus) {
    const isEn = currentLocale() === "en";
    menuStatus.textContent = isEn ? `Selected: ${item.textContent}` : `已选择：${item.textContent}`;
  }
  setMenuOpen(false);
  menuTrigger?.focus();
});

openDialogButton?.addEventListener("click", () => openSampleDialog(openDialogButton));
closeDialogButton?.addEventListener("click", closeSampleDialog);
cancelDialogButton?.addEventListener("click", closeSampleDialog);
confirmDialogButton?.addEventListener("click", closeSampleDialog);
resetDialogButton?.addEventListener("click", () => {
  if (themeSelect) {
    themeSelect.value = "light";
    applyTheme("light");
  }
  if (colorSelect) {
    colorSelect.value = "terracotta";
    applyColorTheme("terracotta");
  }
  if (readingFontSelect) {
    readingFontSelect.value = "serif";
    applyReadingFont("serif");
  }
  if (textSizeSelect) {
    textSizeSelect.value = "default";
    applyTextSize("default");
  }
  if (localeSelect) {
    localeSelect.value = "zh-CN";
    applyLocale("zh-CN");
  }
});

sampleDialog?.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeSampleDialog();
});

applyColorTheme(colorSelect?.value || "terracotta");
applyReadingFont(readingFontSelect?.value || "serif");
applyLocale(localeSelect?.value || "zh-CN");
