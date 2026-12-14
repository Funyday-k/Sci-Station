// Apply saved appearance before stylesheets can paint the workspace.
(() => {
  const root = document.documentElement;
  let mode, accent, size, readingFont;
  try {
    mode = localStorage.getItem("studio.appearance");
    accent = localStorage.getItem("studio.color-theme");
    size = localStorage.getItem("studio.text-size");
    readingFont = localStorage.getItem("studio.reading-font");
  } catch {}
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = mode === "light" || mode === "dark" ? mode : dark ? "dark" : "light";
  const winRe = /(?:^|[^a-z])(?:win(?:dows|32|64|ce|nt)?|wow64)(?:[^a-z]|$)/i;
  const macRe = /(?:^|[^a-z])(?:mac(?:os|intosh|intel|ppc|68k)?|iphone|ipad|ipod|darwin)(?:[^a-z]|$)/i;
  let platform = "other";
  if (typeof navigator !== "undefined" && navigator) {
    for (const raw of [navigator.userAgentData?.platform, navigator.platform, navigator.userAgent]) {
      const value = String(raw || "");
      if (!value) continue;
      if (winRe.test(value)) { platform = "windows"; break; }
      if (macRe.test(value)) { platform = "macos"; break; }
    }
  }
  root.dataset.platform = platform;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  const suites = ["codex-gray", "clean", "terracotta", "iris", "teal", "amber", "blue"];
  const savedSuite = document.querySelector?.('meta[name="sci-station-runtime"]')?.dataset.suite;
  root.dataset.colorTheme = [accent, savedSuite, root.dataset.colorTheme].find(value => suites.includes(value)) ?? "terracotta";
  root.dataset.textSize = size === "large" || size === "extra-large" ? size : "standard";
  root.dataset.readingFont = readingFont === "sans" ? "sans" : "serif";
})();
