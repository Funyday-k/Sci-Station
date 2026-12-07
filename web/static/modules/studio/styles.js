import { loadAsset } from "../shared/assets.js";

// The inert manifest preserves cascade order even when the room opens before setup.
export function loadStudioStyle(file) {
  const paths = Array.from(document.querySelectorAll("template[data-view-assets]"),
    template => template.content.querySelector("link").getAttribute("href"));
  const href = "/static/" + file;
  const later = paths.slice(paths.indexOf(href) + 1).concat("/static/workspace-nav.css");
  const before = document.querySelector(later.map(path => `link[rel="stylesheet"][href="${path}"]`).join(", "));
  return loadAsset(href, before);
}
