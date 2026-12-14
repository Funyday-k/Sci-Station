import { applyPlatformAttributes } from "./platform.js";

const modeKey = "studio.appearance";
const colorKey = "studio.color-theme";
const textSizeKey = "studio.text-size";
const readingFontKey = "studio.reading-font";
const COLOR_THEMES = ["codex-gray", "clean", "terracotta", "iris", "teal", "amber", "blue"];
let mode = "system";
let systemMode;

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch (_) {
    return null;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (_) {}
}

function renderMode() {
  const root = document.documentElement;
  const resolved = mode === "system" ? (colorScheme().matches ? "dark" : "light") : mode;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
}

function setMode(value, persist = false) {
  mode = value === "light" || value === "dark" ? value : "system";
  renderMode();
  if (persist) save(modeKey, mode);
}

function setColorTheme(value, persist = false) {
  const theme = COLOR_THEMES.includes(value) ? value : "terracotta";
  document.documentElement.dataset.colorTheme = theme;
  if (persist) save(colorKey, theme);
}

function setTextSize(value, persist = false) {
  const size = value === "large" || value === "extra-large" ? value : "standard";
  document.documentElement.dataset.textSize = size;
  if (persist) save(textSizeKey, size);
}

function setReadingFont(value, persist = false) {
  const font = value === "sans" ? "sans" : "serif";
  document.documentElement.dataset.readingFont = font;
  if (persist) save(readingFontKey, font);
}

function restore() {
  setMode(read(modeKey));
  setColorTheme(read(colorKey) ?? (document.body?.classList?.contains("root-welcome") ? "codex-gray" : "terracotta"));
  setTextSize(read(textSizeKey));
  setReadingFont(read(readingFontKey));
}

function colorScheme() {
  return systemMode ??= matchMedia("(prefers-color-scheme: dark)");
}

export function initializeAppearance() {
  applyPlatformAttributes();
  restore();
  colorScheme().addEventListener("change", renderMode);
}

export const RoundtableAppearance = Object.freeze({
  setMode,
  setColorTheme,
  setTextSize,
  setReadingFont,
  restore,
});
