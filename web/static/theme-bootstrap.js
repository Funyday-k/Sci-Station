// Apply saved appearance before stylesheets can paint the workspace.
(() => {
  const root = document.documentElement;
  let mode, accent, size;
  try {
    mode = localStorage.getItem("studio.appearance");
    accent = localStorage.getItem("studio.color-theme");
    size = localStorage.getItem("studio.text-size");
  } catch {}
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = mode === "light" || mode === "dark" ? mode : dark ? "dark" : "light";
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  root.dataset.colorTheme = ["iris", "teal", "amber", "blue"].includes(accent) ? accent : "iris";
  root.dataset.textSize = size === "large" || size === "extra-large" ? size : "standard";
})();
