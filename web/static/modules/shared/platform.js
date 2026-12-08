const WINDOWS_PLATFORM_RE = /(?:^|[^a-z])(?:win(?:dows|32|64|ce|nt)?|wow64)(?:[^a-z]|$)/i;
const MAC_PLATFORM_RE = /(?:^|[^a-z])(?:mac(?:os|intosh|intel|ppc|68k)?|iphone|ipad|ipod|darwin)(?:[^a-z]|$)/i;

function defaultNavigator() {
  return typeof navigator !== "undefined" ? navigator : null;
}

/**
 * Identify the host desktop platform from navigator hints without touching globals.
 * @param {Partial<Navigator> & { userAgentData?: { platform?: string } } | null} [nav]
 * @returns {"windows" | "macos" | "other"}
 */
export function detectPlatform(nav = defaultNavigator()) {
  const candidates = [
    nav?.userAgentData?.platform,
    nav?.platform,
    nav?.userAgent,
  ];
  for (const raw of candidates) {
    const value = String(raw || "");
    if (!value) continue;
    if (WINDOWS_PLATFORM_RE.test(value)) return "windows";
    if (MAC_PLATFORM_RE.test(value)) return "macos";
  }
  return "other";
}

/**
 * @param {Partial<Navigator> & { userAgentData?: { platform?: string } } | null} [nav]
 * @returns {boolean}
 */
export function isWindowsPlatform(nav = defaultNavigator()) {
  return detectPlatform(nav) === "windows";
}

/**
 * Format a primary modifier shortcut keycap for the active platform.
 * @param {string} key
 * @param {{ compact?: boolean, nav?: Partial<Navigator> | null }} [options]
 * @returns {string}
 */
export function formatShortcutKey(key, { compact = false, nav = defaultNavigator() } = {}) {
  const normalized = String(key || "").trim();
  if (!normalized) return "";
  if (isWindowsPlatform(nav)) {
    return compact ? `Ctrl+${normalized}` : `Ctrl ${normalized}`;
  }
  return compact ? `⌘${normalized}` : `⌘ ${normalized}`;
}

/**
 * Adapt macOS-authored Finder / Command strings into native Windows phrasing
 * while leaving macOS and generic environments unchanged.
 * @param {string} value
 * @param {string} [language]
 * @param {Partial<Navigator> | null} [nav]
 * @returns {string}
 */
export function adaptPlatformCopy(value, language = "zh-Hans", nav = defaultNavigator()) {
  if (typeof value !== "string" || !value || !isWindowsPlatform(nav)) return value;
  const explorer = language === "en" ? "File Explorer" : "文件资源管理器";
  return value
    .replaceAll("到 Finder 的「前往文件夹」", "到文件资源管理器的地址栏")
    .replaceAll("Finder 的「前往文件夹」", "文件资源管理器的地址栏")
    .replaceAll("在 Finder 中显示", "在文件资源管理器中显示")
    .replaceAll("在 Finder 中打开", "在文件资源管理器中打开")
    .replaceAll("在 Finder 中", "在文件资源管理器中")
    .replaceAll("可在 Finder 或", "可在文件资源管理器或")
    .replaceAll("Reveal Paper in Finder", "Reveal Paper in File Explorer")
    .replaceAll("Reveal Workspace in Finder", "Reveal Workspace in File Explorer")
    .replaceAll("Show in Finder", "Show in File Explorer")
    .replaceAll("Finder", explorer)
    .replaceAll("⌘ K", "Ctrl K")
    .replaceAll("⌘C", "Ctrl+C");
}

const platformCopyState = new WeakMap();

/**
 * Stamp documentElement.dataset.platform and adapt declarative shortcut/copy nodes.
 * Safe in minimal DOM test fixtures that omit dataset or querySelectorAll.
 * @param {Document | null} [doc]
 * @param {Partial<Navigator> | null} [nav]
 * @param {string} [language]
 */
export function applyPlatformAttributes(
  doc = typeof document !== "undefined" ? document : null,
  nav = defaultNavigator(),
  language = "zh-Hans",
) {
  if (!doc) return;
  const platform = detectPlatform(nav);
  if (doc.documentElement?.dataset) {
    doc.documentElement.dataset.platform = platform;
  }
  if (typeof doc.querySelectorAll !== "function") return;
  const shortcuts = /** @type {NodeListOf<HTMLElement>} */ (doc.querySelectorAll("[data-shortcut-key]"));
  for (const el of shortcuts) {
    const key = el.dataset?.shortcutKey ?? el.getAttribute?.("data-shortcut-key");
    if (!key) continue;
    const compact = (el.dataset?.shortcutCompact ?? el.getAttribute?.("data-shortcut-compact")) === "true";
    el.textContent = formatShortcutKey(key, { compact, nav });
  }
  for (const el of doc.querySelectorAll("[data-platform-copy]")) {
    const currentText = el.textContent ?? "";
    const state = platformCopyState.get(el);
    const source = state && state.rendered === currentText ? state.source : currentText;
    const rendered = adaptPlatformCopy(source, language, nav);
    platformCopyState.set(el, { source, rendered });
    if (el.textContent !== rendered) {
      el.textContent = rendered;
    }
  }
}
