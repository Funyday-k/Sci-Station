"use strict";

// Serialized into the native driver. Tests geometry and flat rendered colors.
// Screenshots complement the check for overlays, gradients and other image backgrounds.
function auditAppearance({scope, id, reference}) {
  const documentRoot = document.documentElement;
  const root = scope ? document.querySelector(scope) : documentRoot;
  const issues = [];
  const tolerance = 1;
  const controls = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="menuitem"]';
  const describe = element => element.id ? "#" + element.id :
    `${element.localName}${element.classList.length ? "." + element.classList[0] : ""} ${element.getAttribute("aria-label") ?? element.textContent.trim().slice(0, 48)}`.trim();
  const styles = new Map();
  const style = node => {
    if (!styles.has(node)) styles.set(node, getComputedStyle(node));
    return styles.get(node);
  };
  const stacks = new Map();
  const stack = node => {
    if (!stacks.has(node)) stacks.set(node, [node, ...(node.parentElement ? stack(node.parentElement) : [])]);
    return stacks.get(node);
  };
  const rendered = node => {
    const {width, height} = node.getBoundingClientRect();
    return width > 1 && height > 1 && !node.closest('[inert], [aria-hidden="true"], .sr-only') &&
      style(node).visibility === "visible" && stack(node).every(parent => {
        if (Number(style(parent).opacity) <= 0.05) return false;
        if (!parent.matches("details:not([open])") || parent === node) return true;
        return parent.querySelector(":scope > summary")?.contains(node);
      });
  };
  const clips = new Set(["auto", "scroll", "hidden", "clip", "overlay"]);
  const verticalScroll = new Set(["auto", "scroll", "overlay"]);
  const exceeds = (start, end, min, max) => start < min - tolerance || end > max + tolerance;
  const clippedControl = node => {
    const box = node.getBoundingClientRect();
    if (exceeds(box.left, box.right, 0, innerWidth)) return "viewport (horizontal)";
    let canScrollVertically = false;
    for (const ancestor of stack(node).slice(1)) {
      if ([documentRoot, document.body].includes(ancestor)) continue;
      const css = style(ancestor);
      if (css.display === "contents") continue;
      if (style(node).position === "fixed" && !ancestor.matches(":popover-open, :modal")) continue;
      const ancestorBox = ancestor.getBoundingClientRect();
      const left = ancestorBox.left + ancestor.clientLeft;
      const top = ancestorBox.top + ancestor.clientTop;
      if (clips.has(css.overflowX) && exceeds(box.left, box.right, left, left + ancestor.clientWidth)) return describe(ancestor);
      if (!canScrollVertically && verticalScroll.has(css.overflowY) && ancestor.scrollHeight > ancestor.clientHeight + tolerance) {
        canScrollVertically = true;
      }
      if (!canScrollVertically && clips.has(css.overflowY) && exceeds(box.top, box.bottom, top, top + ancestor.clientHeight)) {
        return describe(ancestor);
      }
      if (ancestor.matches(":popover-open, :modal")) break;
    }
    const pageScrolls = (document.scrollingElement?.scrollHeight || 0) > innerHeight + tolerance;
    if (!canScrollVertically && !pageScrolls && exceeds(box.top, box.bottom, 0, innerHeight)) return "viewport (vertical)";
    return "";
  };
  const elements = [...root.querySelectorAll("*")];
  const presentControls = elements.filter(node => node.matches(controls) && rendered(node));
  if (!presentControls.length) issues.push("No rendered controls found");
  if (documentRoot.scrollWidth > innerWidth + tolerance) issues.push(`Document overflow: ${documentRoot.scrollWidth - innerWidth}px`);
  for (const selector of [".workspace-region", "#main", "#workspace-sidebar", "#workspace-session-sidebar", "#context-rail",
    "#lab-composer", "#create-form", "#run-form", "#view-projects", "#view-prompts", ".dialog-body", ".ui-kit-main"]) {
    for (const element of root.querySelectorAll(selector)) {
      if (rendered(element) && element.clientWidth && element.scrollWidth > element.clientWidth + tolerance) {
        issues.push(`${describe(element)} overflow: ${element.scrollWidth - element.clientWidth}px`);
      }
    }
  }
  for (const control of presentControls) {
    const clip = clippedControl(control);
    if (clip) issues.push(`${describe(control)} clipped by ${clip}`);
  }

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", {willReadFrequently: true});
  const pixels = new Map();
  const rgba = value => {
    if (!pixels.has(value)) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = "transparent";
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const rgb = Array.from(context.getImageData(0, 0, 1, 1).data);
      rgb[3] /= 255;
      pixels.set(value, rgb);
    }
    return pixels.get(value);
  };
  const blend = (base, [r, g, b, alpha]) => base.map((channel, index) => channel * (1 - alpha) + [r, g, b][index] * alpha);
  const luminance = rgb => rgb.map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const directText = node => [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim());
  const samples = elements.filter(node => node instanceof HTMLElement && rendered(node) &&
    !node.closest(":disabled, [aria-disabled=true], select") && (directText(node) || node.matches("input, textarea, button")));
  samples.push(...presentControls.filter(node => node instanceof HTMLSelectElement && !node.disabled));
  let measured = 0;
  let imageSurfaces = 0;
  let lowest = null;
  for (const sample of samples) {
    if (sample.matches('input[type="checkbox"], input[type="radio"], input[type="range"], input[type="color"]')) continue;
    const css = style(sample);
    const layers = stack(sample).map(style);
    if (layers.some(layer => layer.backgroundImage !== "none")) {
      imageSurfaces += 1;
      continue;
    }
    const isIcon = sample.matches("button") && !sample.textContent.trim() && sample.querySelector("svg");
    if (sample.matches("button") && !sample.textContent.trim() && !isIcon) continue;
    const placeholder = sample.matches("input:not([type=button]), textarea") && !sample.value && sample.placeholder;
    if (sample.matches("input, textarea") && !sample.value && !placeholder) continue;
    const text = placeholder ? getComputedStyle(sample, "::placeholder") : css;
    const background = layers.slice().reverse().reduce((base, layer) => blend(base, rgba(layer.backgroundColor)),
      documentRoot.dataset.theme === "dark" ? [0, 0, 0] : [255, 255, 255]);
    const [r, g, b, alpha] = rgba(text.color);
    const opacity = layers.reduce((value, layer) => value * Number(layer.opacity), 1);
    const foreground = blend(background, [r, g, b, alpha * opacity * (placeholder ? Number(text.opacity) : 1)]);
    const [lighter, darker] = [luminance(background), luminance(foreground)].sort((a, b) => b - a);
    const ratio = (lighter + 0.05) / (darker + 0.05);
    const size = parseFloat(css.fontSize);
    const largeText = size >= 24 || (size >= 18.667 && Number(css.fontWeight) >= 700);
    const threshold = isIcon || largeText ? 3 : 4.5;
    if (ratio < threshold) issues.push(`${describe(sample)} contrast ${ratio.toFixed(2)}:1 (requires ${threshold}:1)`);
    lowest = Math.min(lowest ?? ratio, ratio);
    measured += 1;
  }
  if (!measured) issues.push("No rendered contrast samples found");

  if (!reference && id === "roundtable-setup") {
    const setup = document.getElementById("setup-scroll");
    if (!setup || !rendered(setup)) issues.push("Roundtable setup pane must be visible");
    else if (setup.scrollHeight > setup.clientHeight + tolerance) {
      issues.push(`Roundtable setup requires ${setup.scrollHeight - setup.clientHeight}px of vertical scrolling`);
    }
  }
  if (!reference && id === "projects" && !document.querySelector("#view-projects .project-card")) {
    issues.push("Projects overview did not render its seeded cards");
  }
  if (!reference && id === "chat-history") {
    const bubbles = document.querySelector("#lab-turns");
    const user = bubbles?.querySelector(".ai-bubble--user");
    const assistant = bubbles?.querySelector(".lab-turn-answer.ai-bubble");
    if (user && assistant) {
      const parent = bubbles.getBoundingClientRect();
      const userBox = user.getBoundingClientRect();
      const assistantBox = assistant.getBoundingClientRect();
      if (Math.abs(userBox.right - parent.right) > tolerance || Math.abs(assistantBox.left - parent.left) > tolerance) {
        issues.push("Conversation bubbles must align user right and assistant left");
      }
    } else {
      issues.push("The seeded Chat needs both message bubbles");
    }
  }
  if (!reference && id === "sidebar-drawer" && innerWidth >= 1000) {
    const width = selector => document.querySelector(selector)?.getBoundingClientRect()?.width;
    if (width("#workspace-sidebar") !== 52 || width("#sidebar-hover-drawer") !== 256) {
      issues.push("Wide collapsed sidebar and hover drawer must measure 52px and 256px");
    }
  }
  const toolbarSelector = {
    "ask-ai": "#context-rail .ai-composer-toolbar",
    "chat": "#lab-composer .ai-composer-toolbar",
    "roundtable-discussion": "#run-form .ai-composer-toolbar",
  }[id];
  if (!reference && toolbarSelector) {
    const toolbar = document.querySelector(toolbarSelector);
    if (!toolbar || !rendered(toolbar) || style(toolbar).flexWrap !== "nowrap") issues.push("Composer toolbar must be visible and single-row");
  }
  return {controls: presentControls.length, contrastSamples: measured, imageSurfaces,
    lowestContrast: lowest === null ? null : Number(lowest.toFixed(2)), issues: [...new Set(issues)]};
}

module.exports = {auditAppearance};
