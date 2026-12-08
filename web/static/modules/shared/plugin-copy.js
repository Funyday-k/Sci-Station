import { SciStationI18n } from "./interface-language.js";

const { text } = SciStationI18n;
const localizedCopy = new WeakMap();
function paintCopy(node, attribute, copy) {
  const value = Array.isArray(copy) ? text(copy[0], copy[1]) : copy;
  if (attribute) node.setAttribute(attribute, value);
  else if (node.textContent !== value) node.textContent = value;
}

export function setCopy(node, copy, attribute = "") {
  const existing = localizedCopy.get(node);
  if (existing) existing.set(attribute, copy);
  else if (Array.isArray(copy)) {
    localizedCopy.set(node, new Map([[attribute, copy]]));
    node.setAttribute("data-plugin-copy", "");
  }
  paintCopy(node, attribute, copy);
}

export function element(tag, className, copy) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (copy !== undefined) setCopy(node, copy);
  return node;
}

export function button(text, click, ariaLabel) {
  const node = element("button", "button secondary small", text);
  node.type = "button";
  if (ariaLabel) setCopy(node, ariaLabel, "aria-label");
  node.addEventListener("click", () => click(node));
  return node;
}

export function option(text, value) {
  const node = element("option", "", text);
  node.value = value;
  return node;
}


export function refreshPluginCopy() {
  for (const node of document.querySelectorAll("[data-plugin-copy]"))
    for (const [attribute, copy] of localizedCopy.get(node) || []) paintCopy(node, attribute, copy);
}
