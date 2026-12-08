"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");

function element(tag) {
  return {
    tag, textContent: "", childNodes: [], dataset: {},
    append(...nodes) { this.childNodes.push(...nodes); }
  };
}

function flat(nodes) {
  return nodes.flatMap(node => [node, ...flat(node.childNodes)]);
}

test("claim links are tied to the inspected output and changed sources retain their recorded quote", () => {
  const opened = [];
  const lab = loadESMInContext("modules/lab/evidence.js", {
    document: {createElement: element},
    URLSearchParams,
  }, {mocks: {
    "modules/shared/research-evidence.js": {SciEvidence: {href(project, evidence) {
      opened.push({project, evidence});
      return "/research?view=notes&note=fixture";
    }}},
  }});
  const source = {source: {offset: 0, end: 9}, sourceHash: "abc", quote: "原始内容 <span>"};
  const result = {
    claims: [{line: 2, text: "<script> never interpreted [S1] [S2] [S3]", status: "incomplete", references: ["S1", "S2", "S3"]}],
    sources: [
      {id: "S1", title: "Verified", status: "located", evidence: source},
      {id: "S2", title: "Changed", status: "stale", evidence: {...source, quote: "previous original"}}
    ]
  };
  const nodes = flat(lab.render({project: "project", prefix: "room-round-2"}, result));
  assert.deepEqual([...nodes.filter(n => n.tag === "a").map(n => n.href)], ["#room-round-2-S1", "#room-round-2-S2", "/research?view=notes&note=fixture"]);
  assert(nodes.some(n => n.textContent === "S3 · 此轮未找到来源"));
  assert(nodes.some(n => n.tag === "blockquote" && n.textContent === source.quote));
  assert(nodes.some(n => n.tag === "blockquote" && n.textContent === "previous original"));
  assert.equal(nodes.filter(n => n.tag === "script").length, 0);
  assert.deepEqual(opened, [{project: "project", evidence: source}]);
  assert.equal(lab.sourceLocation(source), "字符 1–9");
  assert.equal(lab.sourceLocation({page: 2, selectionStart: 0, selectionEnd: 3}), "第 2 页 · 页内位置 0–3");
});


test("inline citation chips reveal only recorded sources available to that turn", () => {
  const eligible = {SHOW_TEXT: 4, FILTER_REJECT: 2, FILTER_ACCEPT: 1};
  function textNode(nodeValue, ignore = false) {
    return {
      parentElement: {closest: () => ignore},
      nodeValue,
      replaceWith(fragment) { this.replacement = fragment.childNodes; }
    };
  }
  const body = textNode("Use [S1] alongside [S2] and [S3]. Revisit [S1].");
  const code = textNode("[S1]", true);
  const details = {open: false};
  const rail = {
    focus() { this.focused = true; },
    scrollIntoView({block}) { this.alignment = block; },
    closest: () => details
  };
  const {linkRecordedSources} = loadESMInContext("modules/lab/evidence.js", {
    NodeFilter: eligible,
    document: {
      createElement: tag => Object.assign(element(tag), {
        setAttribute() {},
        addEventListener(_, click) { this.click = click; }
      }),
      createDocumentFragment: () => element("fragment"),
      createTreeWalker(_, __, {acceptNode}) {
        const nodes = [body, code].filter(node => acceptNode(node) === eligible.FILTER_ACCEPT);
        return {nextNode() { return (this.currentNode = nodes.shift()); }};
      },
      getElementById(id) { return id === "lab-source-S1" ? rail : null; }
    }
  });
  const sources = new Map([
    ["S1", {id: "S1", title: "First source", round: 1}],
    ["S2", {id: "S2", title: "Later source", round: 3}]
  ]);
  linkRecordedSources({}, sources, 2);
  const [before, link, after, secondLink, end] = body.replacement;
  assert.deepEqual([before, link.textContent, link.href, after, end], ["Use ", "[S1]", "#lab-source-S1", " alongside [S2] and [S3]. Revisit ", "."]);
  assert.equal(link.dataset.labFocusKey, "cite-2-S1-1");
  assert.equal(secondLink.dataset.labFocusKey, "cite-2-S1-2");
  assert.equal(code.replacement, undefined);
  link.click({preventDefault() {}});
  assert.equal(details.open, true);
  assert.equal(rail.focused, true);
  assert.equal(rail.alignment, "nearest");
});
