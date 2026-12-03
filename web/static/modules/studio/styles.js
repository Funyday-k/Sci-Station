import { loadAsset } from "../shared/assets.js";

// Preserve stylesheet precedence regardless of which view opens first.
const order = ["studio-setup.css", "studio-diff.css", "plugin-market.css", "studio-room.css", "workspace-nav.css"];

export function loadStudioStyle(file) {
  const laterSheets = order.slice(order.indexOf(file) + 1);
  const before = document.querySelector(laterSheets.map(name => `link[rel="stylesheet"][href$="/static/${name}"]`).join(", "));
  return loadAsset("/static/" + file, before);
}
