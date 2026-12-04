const assert = require("node:assert/strict");
const {execFile, execFileSync} = require("node:child_process");
const {once} = require("node:events");
const {mkdtempSync, readFileSync, rmSync} = require("node:fs");
const {createServer} = require("node:http");
const {tmpdir} = require("node:os");
const {extname, join} = require("node:path");
const {promisify} = require("node:util");
const test = require("node:test");

const assets = join(__dirname, "../web/static");
const runFixture = promisify(execFile);
const styles = "reading.css";
const markdownModule = "modules/shared/scientific-markdown.js";
const dependencies = new Set([
  "tokens.css", styles, markdownModule, "modules/shared/assets.js", "modules/shared/interface-language.js",
  "modules/shared/http.js", "modules/shared/platform.js",
  "research-vendor/marked.min.js", "research-vendor/dompurify.min.js",
  "research-vendor/katex.min.js", "research-vendor/katex.min.css",
]);
const mimeTypes = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

const formulaMarkdown = [
  "## Capture",
  "",
  String.raw`**Particles** obey $E=m c^2$ and \(x_2 < y\).`,
  "",
  String.raw`$$
\begin{aligned}
\alpha &= \frac{1}{2} \\
\beta &= \sqrt{x_2}
\end{aligned}
$$`,
  "",
  String.raw`\[
F = G m_1 m_2 / r^2
\]`,
  "",
  "| Symbol | Value |",
  "| --- | --- |",
  "| mass | 2 |",
  "",
  'Inline `$x$` stays literal.',
  "",
  '```js',
  'const untouched = "$c$";',
  '```',
  "",
  "Costs $5 to $8.",
  "",
  "[Paper](https://example.invalid/paper) [Blocked](javascript:void(0))",
  "",
  "![Remote image](https://example.invalid/remote.png)",
  "",
  "<script>window.unsafeScientificFixture = true</script>",
].join("\n");

test("scientific surfaces share bundled Markdown and the research surface defers math", () => {
  for (const page of ["studio", "lab", "research", "science-tools"]) {
    const html = readFileSync(join(assets, page + ".html"), "utf8");
    assert.equal(html.split("/static/" + styles).length - 1, 1, page + " shared reading styles");
    for (const file of dependencies) {
      if (file.endsWith(".js")) assert.ok(!html.includes("/static/" + file), page + " embeds " + file);
    }
    if (page === "research") assert.ok(!html.includes("/static/research-vendor/katex.min.css"));
    const entry = readFileSync(join(assets, "modules", page, page === "studio" ? "integrations.js" : "entry.js"), "utf8");
    assert.match(entry, /import[^;]*loadMarkdown[^;]*from ["']\.\.\/shared\/scientific-markdown\.js["']/);
    assert.match(entry, page === "research" ? /loadMarkdown\(\{\s*deferMath:\s*true\s*\}\)/ : /loadMarkdown\(\)/);
  }
});

test("WKWebView renders bundled math and Markdown offline while preserving raw copy", {
  skip: process.platform !== "darwin",
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "sci-station-markdown-"));
  const fixtureHTML = '<!doctype html><html><head><meta charset="utf-8">' +
    '<link rel="stylesheet" href="/static/tokens.css">' +
    '<link rel="stylesheet" href="/static/' + styles + '">' +
    '<script type="module" src="/fixture.js"></script></head><body><main id="output"></main></body></html>';
  const fixtureJS = `
import {loadMarkdown, SciMarkdown} from "/static/${markdownModule}";

(async () => {
  const raw = ${JSON.stringify(formulaMarkdown)};
  const host = document.getElementById("output");
  const ensure = (result, message) => { if (!result) throw Error(message); };
  await loadMarkdown({deferMath: true});
  ensure(!window.katex && !document.querySelector('link[href$="katex.min.css"]'), "KaTeX starts deferred");
  SciMarkdown.render(host, "$E=x$");
  ensure(host.querySelector("p")?.textContent === "$E=x$", "raw formula visible while KaTeX loads");
  await loadMarkdown();
  ensure(host.querySelector(".katex math"), "the first formula activates deferred KaTeX");
  SciMarkdown.render(host, "Streaming $$ E=x", {headingShift:2});
  ensure(host.textContent.includes("$$ E=x") && !host.querySelector(".katex"), "incomplete math should remain visible");
  SciMarkdown.render(host, "\`\`\`python\\nprint('partial')");
  ensure(host.querySelector("pre code")?.textContent.trim() === "print('partial')", "open code fences stay readable");
  SciMarkdown.render(host, ${JSON.stringify(String.raw`$\href{https://example.invalid/math}{x}$`)});
  ensure(!host.querySelector("a[href]"), "KaTeX trust must stay disabled");
  for (const shift of [1, 2, 3]) {
    SciMarkdown.render(host, "# Title\\n\\n## Section", {headingShift:shift});
    const [title, section] = host.children;
    ensure(title.tagName === "H" + (shift + 1) && section.tagName === "H" + (shift + 2), "embedded section levels");
    ensure(parseFloat(getComputedStyle(title).fontSize) > parseFloat(getComputedStyle(section).fontSize),
      "embedded headings keep their visual hierarchy");
  }
  SciMarkdown.render(host, raw, {headingShift:2, cache:true});
  ensure(host.querySelector("h4")?.textContent === "Capture", "heading hierarchy");
  ensure(host.querySelectorAll(".katex").length === 4, "four rendered expressions");
  ensure(host.querySelectorAll(".katex-display").length === 2, "multiline display formulas");
  ensure(host.querySelectorAll(".katex math").length === 4, "accessible MathML");
  ensure(host.querySelector("table")?.rows.length === 2, "GFM table");
  ensure(host.querySelector("p code")?.textContent === "$x$", "inline code is literal");
  ensure(host.querySelector("pre code")?.textContent.trim() === 'const untouched = "$c$";', "fenced code is literal");
  ensure(host.textContent.includes("Costs $5 to $8."), "dollar prices are literal");
  ensure(host.querySelector('a[href]')?.rel === "noopener noreferrer", "explicit external navigation");
  ensure(host.querySelectorAll('a[href]').length === 1 && !host.querySelector("img, script"),
    "untrusted HTML and URLs must not introduce executable nodes or remote images");
  ensure(!window.unsafeScientificFixture && host.textContent.includes("<script>"), "escaped raw HTML");
  await document.fonts.ready;
  ensure(Array.from(document.fonts).some(font => font.status === "loaded" && font.family.startsWith("KaTeX")),
    "bundled KaTeX fonts loaded");
  ensure(performance.getEntriesByType("resource").every(entry => new URL(entry.name).origin === location.origin), "offline resources");
  // Exercise actual Marked, KaTeX and CSS with columns narrower than each block.
  const firstMeasure = host.getBoundingClientRect().width;
  const ruler = document.createElement("div");
  ruler.style.cssText = "position:absolute;width:72ch";
  host.append(ruler);
  ensure(Math.abs(firstMeasure - ruler.getBoundingClientRect().width) < 1, "document reading measure");
  host.style.width = "240px";
  const wide = "spectrum".repeat(24);
  const rows = ["| Column | Measurement |", "| --- | --- |", "| nm | " + wide + " |"];
  const wideMarkdown = ["$$" + Array(40).fill("x").join("+") + "$$", "", ...rows, "", "~~~", wide, "~~~"].join("\\n");
  SciMarkdown.render(host, wideMarkdown, {cache:true});
  for (const selector of [".scientific-table", ".scientific-equation", "pre"]) {
    const block = host.querySelector(selector);
    ensure(block && block.scrollWidth > block.clientWidth, selector + " scrolls locally");
    block.scrollLeft = 32;
    ensure(block.scrollLeft > 0, selector + " can reveal clipped content");
  }
  ensure(host.scrollWidth === host.clientWidth, "wide math, table and code stay inside the prose");
  ensure(host.querySelector("table th") && host.querySelector(".scientific-table").tabIndex === 0,
    "scrollable GFM table retains headings and keyboard access");
  let copied;
  Object.defineProperty(navigator, "clipboard", {value:{async writeText(value) {copied = value;}}});
  const copy = SciMarkdown.copyButton(raw);
  document.body.append(copy);
  await copy.onclick();
  ensure(copied === raw && copy.textContent === "已复制", "verbatim original copied");
  window.webkit.messageHandlers.scientificFixture.postMessage("ok");
})().catch(error => window.webkit.messageHandlers.scientificFixture.postMessage(String(error)));
`;
  // Serve native modules from one loopback origin, using the app's static paths.
  const server = createServer((request, response) => {
    if (request.url === "/") {
      response.writeHead(200, {"Content-Type": "text/html; charset=utf-8"});
      response.end(fixtureHTML);
      return;
    }
    if (request.url === "/fixture.js") {
      response.writeHead(200, {"Content-Type": "text/javascript; charset=utf-8"});
      response.end(fixtureJS);
      return;
    }
    const relative = request.url.replace(/^\/static\//, "");
    if (!dependencies.has(relative) && !/^research-vendor\/fonts\/[\w-]+\.(?:woff2?|ttf)$/.test(relative)) {
      response.writeHead(404).end();
      return;
    }
    try {
      const body = readFileSync(join(assets, relative));
      response.writeHead(200, {"Content-Type": mimeTypes[extname(relative)]}).end(body);
    } catch (_) {
      response.writeHead(404).end();
    }
  });
  try {
    const binary = join(dir, "probe");
    execFileSync("xcrun", ["clang", "-fobjc-arc", "-mmacosx-version-min=12.0",
      "-framework", "AppKit", "-framework", "WebKit", join(__dirname, "scientific-markdown-darwin.m"), "-o", binary],
    {stdio: "pipe", timeout: 30000});
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    await runFixture(binary, ["http://127.0.0.1:" + server.address().port + "/"], {timeout: 20000});
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    rmSync(dir, {recursive: true, force: true});
  }
});

module.exports = {formulaMarkdown};
