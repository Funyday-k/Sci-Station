"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const {readStylesheet} = require("../lib/read-stylesheet.cjs");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");
const catalog = require("../../web/static/interface-catalog.json");

const STATIC_DIR = path.join(__dirname, "../..", "web", "static");
const readStatic = rel => {
  const file = path.join(STATIC_DIR, rel);
  return file.endsWith(".css") ? readStylesheet(file) : fs.readFileSync(file, "utf8");
};

function runThemeBootstrap(nav) {
  const root = {dataset: {}, style: {}};
  const sandbox = {
    document: {documentElement: root},
    localStorage: {getItem: () => null},
    matchMedia: () => ({matches: false}),
  };
  if (nav !== undefined) sandbox.navigator = nav;
  vm.runInNewContext(readStatic("theme-bootstrap.js"), sandbox);
  return root.dataset.platform;
}

function hexToRgb(hex) {
  const clean = hex.replace(/^#/, "");
  return [0, 2, 4].map(i => parseInt(clean.slice(i, i + 2), 16));
}

function relativeLuminanceRgb(rgb) {
  const [r, g, b] = rgb.map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatioRgb(rgbA, rgbB) {
  const l1 = relativeLuminanceRgb(rgbA);
  const l2 = relativeLuminanceRgb(rgbB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function contrastRatio(hexA, hexB) {
  return contrastRatioRgb(hexToRgb(hexA), hexToRgb(hexB));
}

function alphaOverRgb(fg, bg, alpha) {
  return fg.map((v, i) => v * alpha + bg[i] * (1 - alpha));
}

// Strip CSS comments outside string literals, replacing each comment with an
// ASCII unit separator (\x1f) so adjacent tokens (e.g. #397/**/ac3 or
// !impor\74/**/ant) never fuse or turn a comment into hex-escape whitespace.
function stripCssComments(css) {
  let out = "";
  let quote = "";
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < css.length) out += css[++i];
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
    } else if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      out += "\x1f";
      if (end === -1) break;
      i = end + 1;
    } else {
      out += ch;
    }
  }
  return out;
}

function normalizeSelector(selector) {
  return selector.replace(/\x1f+/g, " ").trim().replace(/\s+/g, " ");
}

function unescapeCssIdent(raw) {
  return raw.replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[\t\n\f\r ])?|\\([\s\S])/g, (_, hex, ch) => {
    if (hex) {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
    }
    return ch;
  });
}

function trimCssEdges(raw) {
  return raw.replace(/^[\t\n\f\r \x1f]+|[\t\n\f\r \x1f]+$/g, "");
}

function parseDeclarations(body) {
  const declarations = new Map();
  let cur = "";
  let quote = "";
  let parenDepth = 0;
  let braceDepth = 0;
  const flush = () => {
    const trimmed = trimCssEdges(cur);
    cur = "";
    if (!trimmed) return;
    const idx = trimmed.indexOf(":");
    if (idx <= 0) return;
    const rawProp = unescapeCssIdent(trimCssEdges(trimmed.slice(0, idx)));
    const rawVal = trimCssEdges(trimmed.slice(idx + 1));
    if (!rawProp || rawProp.includes("\x1f")) return;
    // Standard CSS properties are ASCII case-insensitive; custom properties (--*) are case-sensitive.
    const prop = rawProp.startsWith("--") ? rawProp : rawProp.toLowerCase();
    const bangMatch = rawVal.match(/![\t\n\f\r \x1f]*((?:\\[0-9a-fA-F]{1,6}(?:\r\n|[\t\n\f\r ])?|\\[^\x1f]|[a-zA-Z0-9_-])+)$/);
    const important = Boolean(bangMatch && unescapeCssIdent(bangMatch[1]).toLowerCase() === "important");
    const value = important ? trimCssEdges(rawVal.slice(0, bangMatch.index)) : rawVal;
    // Per CSS Custom Properties Level 1, an empty custom property value (`--foo: ;`) is valid and overrides earlier declarations.
    if (!prop.startsWith("--") && !value) return;
    const prev = declarations.get(prop);
    if (!prev || !prev.important || important) {
      declarations.set(prop, {value, important});
    }
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) {
      if (braceDepth === 0) cur += ch;
      if (ch === "\\" && i + 1 < body.length) {
        i++;
        if (braceDepth === 0) cur += body[i];
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      if (braceDepth === 0) cur += ch;
    } else if (ch === "{") {
      // Discard nested blocks (e.g. nested rules or @media) instead of treating their contents as active declarations.
      if (braceDepth === 0) cur = "";
      braceDepth++;
    } else if (ch === "}") {
      if (braceDepth > 0) braceDepth--;
    } else if (braceDepth > 0) {
      continue;
    } else if (ch === "(") {
      parenDepth++;
      cur += ch;
    } else if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      cur += ch;
    } else if (ch === ";" && parenDepth === 0) {
      flush();
    } else {
      cur += ch;
    }
  }
  if (braceDepth === 0) flush();
  return declarations;
}

function splitSelectorList(raw) {
  const parts = [];
  let cur = "";
  let quote = "";
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      cur += ch;
      if (ch === "\\" && i + 1 < raw.length) cur += raw[++i];
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "(") {
      parenDepth++;
      cur += ch;
    } else if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      cur += ch;
    } else if (ch === "[") {
      bracketDepth++;
      cur += ch;
    } else if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      cur += ch;
    } else if (ch === "," && parenDepth === 0 && bracketDepth === 0) {
      const normalized = normalizeSelector(cur);
      if (normalized) parts.push(normalized);
      cur = "";
    } else {
      cur += ch;
    }
  }
  const normalized = normalizeSelector(cur);
  if (normalized) parts.push(normalized);
  return parts;
}

function parseTopLevelCssRules(css) {
  const clean = stripCssComments(css);
  const rules = [];
  let i = 0;
  const len = clean.length;
  while (i < len) {
    while (i < len && /\s/.test(clean[i])) i++;
    if (i >= len) break;
    let header = "";
    let quote = "";
    let openedBlock = false;
    while (i < len) {
      const ch = clean[i++];
      if (quote) {
        header += ch;
        if (ch === "\\" && i < len) header += clean[i++];
        else if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        header += ch;
      } else if (ch === "{") {
        openedBlock = true;
        break;
      } else if (ch === ";") {
        header = "";
        break;
      } else {
        header += ch;
      }
    }
    header = header.trim();
    if (!openedBlock) continue;
    let depth = 1;
    let body = "";
    quote = "";
    while (i < len && depth > 0) {
      const ch = clean[i++];
      if (quote) {
        body += ch;
        if (ch === "\\" && i < len) body += clean[i++];
        else if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        body += ch;
      } else if (ch === "{") {
        depth++;
        body += ch;
      } else if (ch === "}") {
        depth--;
        if (depth > 0) body += ch;
      } else {
        body += ch;
      }
    }
    if (!header || header.startsWith("@")) continue;
    rules.push({
      selectors: splitSelectorList(header),
      declarations: parseDeclarations(body),
    });
  }
  return rules;
}

function declarationsForExactSelector(rules, selector) {
  const target = normalizeSelector(selector);
  const merged = new Map();
  let matched = false;
  for (const rule of rules) {
    if (rule.selectors.includes(target)) {
      matched = true;
      for (const [prop, entry] of rule.declarations) {
        const prev = merged.get(prop);
        if (!prev || !prev.important || entry.important) {
          merged.set(prop, entry);
        }
      }
    }
  }
  if (!matched) return null;
  const values = new Map();
  for (const [prop, entry] of merged) values.set(prop, entry.value);
  return values;
}

// Single-pass HTML tokenizer using strict HTML5 ASCII whitespace ([\t\n\f\r ]),
// respecting comments only outside tags, ignoring rawtext/rcdata/template
// subtrees, handling quoted attributes cleanly, and advancing past stray slashes.
const HTML_ASCII_WS = /[\t\n\f\r ]/;

function tokenizeActiveHtmlTags(html) {
  const tokens = [];
  const len = html.length;
  let i = 0;
  let templateDepth = 0;
  while (i < len) {
    const start = html.indexOf("<", i);
    if (start === -1) break;
    i = start + 1;
    if (i >= len) break;
    if (html.startsWith("!--", i)) {
      const end = html.indexOf("-->", i + 3);
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (html[i] === "!" || html[i] === "?") {
      const end = html.indexOf(">", i + 1);
      i = end === -1 ? len : end + 1;
      continue;
    }
    const closing = html[i] === "/";
    if (closing) i++;
    const nameStart = i;
    // Per HTML5 tag-name-state, tag names end only at ASCII whitespace, '/', or '>'.
    while (i < len && !HTML_ASCII_WS.test(html[i]) && html[i] !== "/" && html[i] !== ">") i++;
    const name = html.slice(nameStart, i).toLowerCase();
    if (!name) continue;
    if (closing) {
      const end = html.indexOf(">", i);
      if (end === -1) break;
      i = end + 1;
      if (name === "template" && templateDepth > 0) templateDepth--;
      else if (templateDepth === 0) tokens.push({closing: true, name});
      continue;
    }
    const attrs = new Map();
    let tagClosed = false;
    while (i < len) {
      while (i < len && HTML_ASCII_WS.test(html[i])) i++;
      if (i >= len) break;
      if (html[i] === ">") {
        tagClosed = true;
        i++;
        break;
      }
      if (html[i] === "/") {
        if (html[i + 1] === ">") {
          tagClosed = true;
          i += 2;
          break;
        }
        // Stray slash inside a start tag: advance past it per HTML5 self-closing start tag state.
        i++;
        continue;
      }
      const attrStart = i;
      while (i < len && !HTML_ASCII_WS.test(html[i]) && html[i] !== "=" && html[i] !== "/" && html[i] !== ">") i++;
      const attrName = html.slice(attrStart, i).toLowerCase();
      if (!attrName) {
        i++;
        continue;
      }
      while (i < len && HTML_ASCII_WS.test(html[i])) i++;
      let attrVal = "";
      if (html[i] === "=") {
        i++;
        while (i < len && HTML_ASCII_WS.test(html[i])) i++;
        if (html[i] === '"' || html[i] === "'") {
          const q = html[i++];
          const valStart = i;
          while (i < len && html[i] !== q) i++;
          attrVal = html.slice(valStart, i);
          if (html[i] === q) i++;
        } else {
          const valStart = i;
          while (i < len && !HTML_ASCII_WS.test(html[i]) && html[i] !== ">") i++;
          attrVal = html.slice(valStart, i);
        }
      }
      if (!attrs.has(attrName)) attrs.set(attrName, attrVal);
    }
    if (!tagClosed) break;
    // Non-void HTML elements (script, style, textarea, title, template) never self-close on `/>`.
    if (name === "script" || name === "style" || name === "textarea" || name === "title") {
      const closeRe = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])[^>]*>`, "ig");
      closeRe.lastIndex = i;
      const m = closeRe.exec(html);
      i = m ? closeRe.lastIndex : len;
      continue;
    }
    if (name === "template") {
      templateDepth++;
      continue;
    }
    if (templateDepth === 0) {
      tokens.push({closing: false, name, attrs});
    }
  }
  return tokens;
}

function getActiveSelectChildren(html, selectId) {
  const tokens = tokenizeActiveHtmlTags(html);
  let insideTarget = false;
  let activeOptgroupDisabled = false;
  const children = [];
  for (const token of tokens) {
    if (!insideTarget) {
      if (!token.closing && token.name === "select" && token.attrs.get("id") === selectId) {
        insideTarget = true;
      }
      continue;
    }
    if (token.closing && token.name === "select") {
      return children;
    }
    if (token.closing && token.name === "optgroup") {
      activeOptgroupDisabled = false;
      continue;
    }
    if (!token.closing && token.name === "optgroup") {
      activeOptgroupDisabled = token.attrs.has("disabled");
      children.push(token);
    } else if (!token.closing && token.name === "option") {
      // Per HTML spec, an <option> is disabled if it has `disabled` OR its parent <optgroup> has `disabled`.
      children.push({...token, effectivelyDisabled: token.attrs.has("disabled") || activeOptgroupDisabled});
    }
  }
  return null;
}

test("platform helpers and theme-bootstrap agree across all OS and client-hint edge cases", () => {
  const win = {};
  const {detectPlatform, isWindowsPlatform, formatShortcutKey, adaptPlatformCopy} =
    loadESMInContext("modules/shared/platform.js", {window: win});

  assert.deepEqual(Object.keys(win), []);

  const matrix = [
    [{userAgentData: {platform: "Windows"}}, "windows"],
    [{platform: "Win32"}, "windows"],
    [{platform: "Windows_NT"}, "windows"],
    [{userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}, "windows"],
    [{userAgentData: {platform: "Unknown"}, platform: "", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}, "windows"],
    [{userAgentData: {platform: "macOS"}}, "macos"],
    [{platform: "MacIntel"}, "macos"],
    [{platform: "Darwin"}, "macos"],
    [{userAgent: "Darwin/23.0"}, "macos"],
    [{userAgentData: {platform: "Unknown"}, platform: "Darwin", userAgent: "Mozilla/5.0"}, "macos"],
    [{platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)"}, "other"],
    [{}, "other"],
    [null, "other"],
    [undefined, "other"],
  ];

  for (const [nav, expected] of matrix) {
    assert.equal(detectPlatform(nav), expected, `detectPlatform mismatch for ${JSON.stringify(nav)}`);
    assert.equal(runThemeBootstrap(nav), expected, `theme-bootstrap mismatch for ${JSON.stringify(nav)}`);
  }

  const winNav = {platform: "Win32"};
  const macNav = {platform: "MacIntel"};
  assert.equal(isWindowsPlatform(winNav), true);
  assert.equal(isWindowsPlatform(macNav), false);

  assert.equal(formatShortcutKey("K", {nav: winNav}), "Ctrl K");
  assert.equal(formatShortcutKey("C", {compact: true, nav: winNav}), "Ctrl+C");
  assert.equal(formatShortcutKey("K", {nav: macNav}), "⌘ K");
  assert.equal(formatShortcutKey("C", {compact: true, nav: macNav}), "⌘C");

  assert.equal(adaptPlatformCopy("在 Finder 中显示工作区", "zh-Hans", winNav), "在文件资源管理器中显示工作区");
  assert.equal(adaptPlatformCopy("已在 Finder 中打开", "zh-Hans", winNav), "已在文件资源管理器中打开");
  assert.equal(adaptPlatformCopy("复制下方路径到 Finder 的「前往文件夹」可定位原始存档。", "zh-Hans", winNav),
    "复制下方路径到文件资源管理器的地址栏可定位原始存档。");
  assert.equal(adaptPlatformCopy("Show in Finder", "en", winNav), "Show in File Explorer");
  assert.equal(adaptPlatformCopy("Reveal Workspace in Finder", "en", winNav), "Reveal Workspace in File Explorer");
  assert.equal(adaptPlatformCopy("路径已选中，请按 ⌘C 复制。", "zh-Hans", winNav), "路径已选中，请按 Ctrl+C 复制。");

  // macOS and generic hosts preserve authored Finder and Command labels unchanged.
  assert.equal(adaptPlatformCopy("在 Finder 中显示工作区", "zh-Hans", macNav), "在 Finder 中显示工作区");
  assert.equal(adaptPlatformCopy("Show in Finder", "en", macNav), "Show in Finder");
  assert.equal(adaptPlatformCopy("路径已选中，请按 ⌘C 复制。", "zh-Hans", {}), "路径已选中，请按 ⌘C 复制。");
});

test("applyPlatformAttributes adapts shortcut/copy nodes without restoring stale text after updates", () => {
  const {applyPlatformAttributes} = loadESMInContext("modules/shared/platform.js", {});
  const shortcutNode = {dataset: {shortcutKey: "K"}, textContent: "⌘ K"};
  const compactShortcut = {dataset: {shortcutKey: "C", shortcutCompact: "true"}, textContent: "⌘C"};
  const copyNode = {dataset: {}, textContent: "复制下方路径到 Finder 的「前往文件夹」可定位原始存档。"};
  const doc = {
    documentElement: {dataset: {}},
    querySelectorAll(selector) {
      if (selector === "[data-shortcut-key]") return [shortcutNode, compactShortcut];
      if (selector === "[data-platform-copy]") return [copyNode];
      return [];
    },
  };

  applyPlatformAttributes(doc, {platform: "Win32"}, "zh-Hans");
  assert.equal(doc.documentElement.dataset.platform, "windows");
  assert.equal(shortcutNode.textContent, "Ctrl K");
  assert.equal(compactShortcut.textContent, "Ctrl+C");
  assert.equal(copyNode.textContent, "复制下方路径到文件资源管理器的地址栏可定位原始存档。");

  // Switching platforms without modifying node text restores original source fidelity.
  applyPlatformAttributes(doc, {platform: "MacIntel"}, "zh-Hans");
  assert.equal(doc.documentElement.dataset.platform, "macos");
  assert.equal(shortcutNode.textContent, "⌘ K");
  assert.equal(compactShortcut.textContent, "⌘C");
  assert.equal(copyNode.textContent, "复制下方路径到 Finder 的「前往文件夹」可定位原始存档。");

  // After localization or app code updates textContent, reapplying must adapt the newer label rather than restoring stale cached text.
  applyPlatformAttributes(doc, {platform: "Win32"}, "zh-Hans");
  copyNode.textContent = "Copy the path below to open it in Finder.";
  applyPlatformAttributes(doc, {platform: "Win32"}, "en");
  assert.equal(copyNode.textContent, "Copy the path below to open it in File Explorer.");

  copyNode.textContent = "Archive exported.";
  applyPlatformAttributes(doc, {platform: "Win32"}, "en");
  assert.equal(copyNode.textContent, "Archive exported.");
});

test("interface-language adapts Finder catalog templates before inserting literal substitutions", () => {
  const {translate: translateWin} = loadESMInContext("modules/shared/interface-language.js", {
    navigator: {platform: "Win32", languages: ["zh-CN"]},
  });
  assert.equal(translateWin(catalog, "zh-Hans", "storageReveal"), "在文件资源管理器中显示");
  assert.equal(translateWin(catalog, "en", "storageReveal"), "Show in File Explorer");
  assert.equal(translateWin(catalog, "zh-Hans", "revealWorkspace"), "在文件资源管理器中显示工作区");
  assert.equal(translateWin(catalog, "en", "revealWorkspace"), "Reveal Workspace in File Explorer");
  assert.equal(translateWin(catalog, "en", "menuRevealPaperInFinder"), "Reveal Paper in File Explorer");

  // Substituted user paths containing Finder or ⌘C must never be rewritten.
  const customCatalog = {
    openInFinderWithPath: {
      en: "Show %@ in Finder (⌘C)",
      "zh-Hans": "在 Finder 中显示 %@（⌘C）",
    },
  };
  const literalPath = "C:\\Projects\\Finder\\draft-⌘C.md";
  assert.equal(
    translateWin(customCatalog, "en", "openInFinderWithPath", [literalPath]),
    `Show ${literalPath} in File Explorer (Ctrl+C)`,
  );
  assert.equal(
    translateWin(customCatalog, "zh-Hans", "openInFinderWithPath", [literalPath]),
    `在文件资源管理器中显示 ${literalPath}（Ctrl+C）`,
  );

  const {translate: translateMac} = loadESMInContext("modules/shared/interface-language.js", {
    navigator: {platform: "MacIntel", languages: ["en-US"]},
  });
  assert.equal(translateMac(catalog, "en", "storageReveal"), "Show in Finder");
  assert.equal(translateMac(catalog, "zh-Hans", "revealWorkspace"), "在 Finder 中显示工作区");
});

test("Windows typography, scrollbar contrast, selection/mark cues, and token contracts hold", () => {
  const tokenRules = parseTopLevelCssRules(readStatic("tokens.css"));
  const rootDecls = declarationsForExactSelector(tokenRules, ":root");
  const darkDecls = declarationsForExactSelector(tokenRules, ':root[data-theme="dark"]');
  assert.ok(rootDecls && darkDecls, "tokens.css must define :root and :root[data-theme=\"dark\"]");

  assert.match(rootDecls.get("--workspace-font") || "", /Segoe UI Variable Text.*PingFang SC.*Microsoft YaHei UI/);
  assert.match(rootDecls.get("--workspace-mono") || "", /Cascadia Mono.*Consolas.*Microsoft YaHei UI/);
  assert.equal(rootDecls.get("--scrollbar-thumb"), "var(--palette-scrollbar-thumb)");
  assert.equal(rootDecls.get("--scrollbar-track"), "var(--palette-scrollbar-track)");
  assert.equal(rootDecls.get("--reader-selection"), "var(--palette-reader-selection)");

  // Verify WCAG 1.4.11 >= 3:1 scrollbar thumb contrast in both light and dark themes.
  for (const [label, decls] of [["light", rootDecls], ["dark", darkDecls]]) {
    const thumb = decls.get("--palette-scrollbar-thumb");
    assert.match(thumb || "", /^#[0-9a-fA-F]{6}$/, `${label} --palette-scrollbar-thumb must be opaque 6-digit hex`);
    for (const surface of ["--palette-canvas", "--palette-surface", "--palette-subtle"]) {
      const bg = decls.get(surface);
      assert.match(bg || "", /^#[0-9a-fA-F]{6}$/, `${label} ${surface} must be opaque 6-digit hex`);
      const ratio = contrastRatio(thumb, bg);
      assert.ok(ratio >= 3.0, `${label} scrollbar thumb ${thumb} vs ${surface} ${bg} = ${ratio.toFixed(2)} (< 3.0)`);
    }
  }

  const neutralSelections = new Map([
    [':root[data-color-theme="codex-gray"]', "#2563eb"],
    [':root[data-theme="dark"][data-color-theme="codex-gray"]', "#93c5fd"],
    [':root[data-color-theme="clean"]', "#1d4ed8"],
    [':root[data-theme="dark"][data-color-theme="clean"]', "#96b9ff"],
  ]);
  const paperSelectors = [":root", ...["terracotta", "iris", "teal", "amber", "blue"].map(suite => `[data-color-theme="${suite}"]`)];
  const activeReaderSelectionRules = tokenRules.filter(r => r.declarations.has("--palette-reader-selection"));
  assert.equal(activeReaderSelectionRules.length, paperSelectors.length + neutralSelections.size);
  for (const [selector, expected] of neutralSelections) {
    assert.equal(declarationsForExactSelector(tokenRules, selector)?.get("--palette-reader-selection"), expected);
  }

  // PDF paper stays white in every theme. Check its effective selection against paper
  // and black ink at both full opacity and WebKit's 80% dark-mode opacity.
  const neutralPdf = ':root:is([data-color-theme="codex-gray"], [data-color-theme="clean"]):not([data-custom-preset]) .page-surface';
  for (const selector of [...paperSelectors, neutralPdf]) {
    const decls = declarationsForExactSelector(tokenRules, selector);
    assert.ok(decls, `missing top-level rule for ${selector}`);
    const rawValue = decls.get(selector === neutralPdf ? "--reader-selection" : "--palette-reader-selection");
    assert.match(rawValue || "", /^#[0-9a-fA-F]{6}$/, `${selector} reader selection must be opaque 6-digit hex, got ${rawValue}`);
    const rgb = hexToRgb(rawValue);
    const white = [255, 255, 255];
    const black = [0, 0, 0];
    const vsWhite100 = contrastRatioRgb(rgb, white);
    const vsInk100 = contrastRatioRgb(rgb, black);
    const webkit80 = alphaOverRgb(rgb, white, 0.8);
    const vsWhite80 = contrastRatioRgb(webkit80, white);
    const vsInk80 = contrastRatioRgb(webkit80, black);
    assert.ok(vsWhite100 >= 3.0, `${selector} reader selection ${rawValue} vs white = ${vsWhite100.toFixed(2)} (< 3.0)`);
    assert.ok(vsInk100 >= 4.5, `${selector} reader selection ${rawValue} vs black PDF ink = ${vsInk100.toFixed(2)} (< 4.5)`);
    assert.ok(vsWhite80 >= 3.0, `${selector} reader selection ${rawValue} at WebKit 80% opacity vs white = ${vsWhite80.toFixed(2)} (< 3.0)`);
    assert.ok(vsInk80 >= 4.5, `${selector} reader selection ${rawValue} at WebKit 80% opacity vs black ink = ${vsInk80.toFixed(2)} (< 4.5)`);
  }

  const readerRules = parseTopLevelCssRules(readStatic("reader.css"));
  const pageSurfaceDecls = declarationsForExactSelector(readerRules, ".page-surface");
  const textLayerDecls = declarationsForExactSelector(readerRules, ".text-layer");
  const textLayerSelDecls = declarationsForExactSelector(readerRules, ".text-layer span::selection");
  assert.equal(pageSurfaceDecls?.get("background"), "white");
  assert.equal(pageSurfaceDecls?.get("color-scheme"), "light");
  assert.equal(textLayerDecls?.get("mix-blend-mode"), "multiply");
  assert.equal(textLayerSelDecls?.get("background"), "var(--reader-selection)");

  // Verify Living UI Kit dropdown includes genuine boolean disabled attributes in active markup.
  const selectChildren = getActiveSelectChildren(readStatic("ui-kit.html"), "uk-select-sample");
  assert.ok(selectChildren, "missing #uk-select-sample in ui-kit.html");
  const optgroups = selectChildren.filter(t => t.name === "optgroup");
  const options = selectChildren.filter(t => t.name === "option");
  assert.ok(optgroups.some(t => !t.attrs.has("disabled")), "ui-kit select must include an enabled <optgroup>");
  assert.ok(optgroups.some(t => t.attrs.has("disabled")), "ui-kit select must include a disabled <optgroup>");
  for (const group of optgroups) {
    assert.ok(group.attrs.get("data-zh-label")?.trim(), "ui-kit <optgroup> must include non-empty data-zh-label");
    assert.ok(group.attrs.get("data-en-label")?.trim(), "ui-kit <optgroup> must include non-empty data-en-label");
  }
  assert.ok(options.some(t => !t.effectivelyDisabled), "ui-kit select must include a selectable enabled <option>");
  assert.ok(options.some(t => t.attrs.has("disabled")), "ui-kit select must include a directly disabled <option>");

  const componentRules = parseTopLevelCssRules(readStatic("components.css"));
  assert.equal(declarationsForExactSelector(componentRules, ":where(:root, *)")?.get("scrollbar-color"), undefined);
  const winScrollbarDecls = declarationsForExactSelector(
    componentRules,
    ':where(:root[data-platform="windows"], :root[data-platform="windows"] *)',
  );
  assert.equal(winScrollbarDecls?.get("scrollbar-color"), "var(--scrollbar-thumb) var(--scrollbar-track)");
  assert.equal(winScrollbarDecls?.get("scrollbar-width"), "thin");

  const selectionDecls = declarationsForExactSelector(componentRules, "::selection");
  assert.equal(selectionDecls?.get("background"), "var(--accent)");
  assert.equal(selectionDecls?.get("color"), "var(--accent-ink)");

  const markDecls = declarationsForExactSelector(componentRules, "mark");
  assert.equal(markDecls?.get("background"), "var(--highlight-yellow)");
  assert.equal(markDecls?.get("color"), "var(--ink-strong)");
  assert.equal(markDecls?.get("font-weight"), "600");
  assert.equal(markDecls?.get("border"), "1px solid var(--warning)");
  assert.equal(markDecls?.get("border-bottom-width"), "2px");

  const optionDecls = declarationsForExactSelector(componentRules, "select option");
  const optgroupDecls = declarationsForExactSelector(componentRules, "select optgroup");
  const disabledOptDecls = declarationsForExactSelector(componentRules, "select option:disabled");
  const disabledGroupDecls = declarationsForExactSelector(componentRules, "select optgroup:disabled");
  assert.equal(optionDecls?.get("background"), "var(--bg-surface)");
  assert.equal(optgroupDecls?.get("background"), "var(--bg-surface)");
  assert.ok(disabledOptDecls?.get("color"), "select option:disabled must define a distinct color");
  assert.ok(disabledGroupDecls?.get("color"), "select optgroup:disabled must define a distinct color");
  assert.notEqual(disabledOptDecls.get("color"), optionDecls.get("color"));

  const kbdDecls = declarationsForExactSelector(componentRules, "kbd");
  assert.equal(kbdDecls?.get("font-family"), "var(--workspace-font)");

  const studio = stripCssComments(readStatic("studio.css"));
  assert.doesNotMatch(studio, /font-synthesis\s*:\s*none/i, "Windows CJK weights and italics require font synthesis");

  const studioRoom = stripCssComments(readStatic("studio-room.css"));
  assert.doesNotMatch(studioRoom, /\bCanvasText\b/, "use semantic --line instead of OS system color CanvasText");

  const scienceToolsRules = parseTopLevelCssRules(readStatic("science-tools.css"));
  assert.equal(declarationsForExactSelector(scienceToolsRules, "body")?.get("color"), "var(--ink-primary)");
  const toolsInputDecls = declarationsForExactSelector(
    scienceToolsRules,
    '.workspace-page :is(input, select, textarea):not([role="switch"])',
  );
  assert.equal(toolsInputDecls?.get("color"), "var(--ink-primary)");
  assert.equal(toolsInputDecls?.get("background"), "var(--bg-surface)");
  assert.equal(toolsInputDecls?.get("border"), "1px solid var(--border-control)");

  // Every non-token first-party stylesheet must use --workspace-font / --workspace-mono
  // rather than bypassing them with hardcoded platform font stacks.
  for (const name of fs.readdirSync(STATIC_DIR).filter(f => f.endsWith(".css") && f !== "tokens.css")) {
    const css = stripCssComments(readStatic(name));
    assert.doesNotMatch(css, /\bui-monospace\b/, `${name} must use var(--workspace-mono)`);
    assert.doesNotMatch(css, /-apple-system\b/, `${name} must use var(--workspace-font)`);
    assert.doesNotMatch(css, /\bsystem-ui\b/, `${name} must use var(--workspace-font)`);
  }
});

test("pre-paint colors preserve the modern shell and prefer a saved suite", () => {
  for (const [local, server, expected] of [
    [null, undefined, "codex-gray"], ["clean", "teal", "clean"],
    ["codex-gray", "terracotta", "codex-gray"], ["invalid", "blue", "blue"],
  ]) {
    const root = {dataset: {colorTheme: "codex-gray"}, style: {}};
    vm.runInNewContext(readStatic("theme-bootstrap.js"), {
      document: {documentElement: root, querySelector: () => ({dataset: {suite: server}})},
      localStorage: {getItem: key => key === "studio.color-theme" ? local : null},
      matchMedia: () => ({matches: false}),
    });
    assert.equal(root.dataset.colorTheme, expected);
  }
});
