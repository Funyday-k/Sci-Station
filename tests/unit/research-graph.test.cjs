"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");
const {createTestDocument} = require("../lib/research-dom-fixture.cjs");
let navigation, graph, inspire, source;
test.before(async () => {
  const [navExports, graphExports, inspireExports, sourceExports] = await Promise.all([
    import("../../web/static/modules/shell/workspace-nav.js"),
    import("../../web/static/modules/research/research-graph.js"),
    import("../../web/static/modules/research/research-inspire-graph.js"),
    import("../../web/static/modules/shared/reader-graph-source.js"),
  ]);
  navigation = navExports.SciStationNav;
  graph = graphExports.SciResearchGraph;
  inspire = inspireExports.SciInspireGraph;
  source = sourceExports.SciReaderGraphSource;
});
const base = "http://127.0.0.1:18765";

const staticFile = name => readFileSync(path.join(__dirname, "../../web/static", name), "utf8");
const sentence = "A <critical> & reproducible result.";
const query = href => new URL(href, base).searchParams;

test("each citation opens the appropriate stable source with its individual locator", () => {
  const edge = {source:"paper-A", target:"paper-B"};
  const reference = graph.occurrenceLink("project-A", edge,
    {source:"metadata", ordinal:2, sourceRevision:5}, navigation.route);
  const paper = {revision:5, references:[sentence, sentence], notes:"Heading\n🔎 Context\n- " + sentence + "\n  Notes\n"};
  assert.equal(query(reference).get("paper"), edge.source);
  assert.equal(query(reference).get("project"), "project-A");
  assert.deepEqual(source.savedCitation(paper, query(reference)), {text:sentence, ordinal:2});
  assert.match(source.savedCitation({...paper, revision:6}, query(reference)).error, /文献已更新/);

  const local = graph.occurrenceLink("project-A", edge,
    {source:"paper-note", ordinal:1, line:3, endLine:4, sourceRevision:5}, navigation.route);
  const anchor = source.savedCitation(paper, query(local));
  assert.equal(paper.notes.slice(anchor.start, anchor.end), "- " + sentence + "\n  Notes");

  const evidence = graph.occurrenceLink("project-A", edge,
    {source:"evidence", page:4, quote:sentence, sourceHash:"digest", status:"matched", start:0, end:sentence.length,
      ocr:true, annotationId:"ann"}, navigation.route);
  assert.deepEqual(Object.fromEntries(query(evidence)), {project:"project-A", paper:"paper-B", page:"4",
    fingerprint:"digest", quote:sentence, start:"0", end:String(sentence.length), ocr:"1", annotation:"ann"});
  const unicodeQuote = "🔎".repeat(2800);
  const longAnchor = graph.occurrenceLink("project-A", edge,
    {source:"evidence", page:4, quote:unicodeQuote, sourceHash:"digest", status:"matched"}, navigation.route);
  assert.equal(query(longAnchor).get("quote"), unicodeQuote);
  assert.equal(graph.occurrenceLink("project-A", edge, {source:"evidence", status:"missing"}, navigation.route), "");
  const meeting = graph.occurrenceLink("project-A", edge,
    {source:"meeting", meetingId:"abc", turnId:"round-2-codex"}, navigation.route);
  assert.equal(new URL(meeting, base).hash, "#round-2-codex");
});

test("graph search encodes scoped node IDs and honors zero depth", () => {
  const url = graph.queryPath("/projects/a/graph", {focus:"reference:10.1000/a+b?c", target:"", depth:0, kind:"cites"});
  assert.deepEqual(Object.fromEntries(query(url)), {focus:"reference:10.1000/a+b?c", depth:"0", kind:"cites"});
});

function mount() {
  const projects = [{id:"A",name:"Solar"}, {id:"B",name:"Lensing"}];
  const a = {nodes:[{id:"note-A",kind:"note",label:"Solar note"}, {id:"note-A2",kind:"note",label:"Methods"}],
    edges:[{source:"note-A",target:"note-A2",kind:"wikilink",
      occurrences:[{id:"occurrence",source:"wikilink",ordinal:2,line:4,column:3,sourceRevision:6,quote:"[[Methods]]"}]}]};
  const b = {nodes:[{id:"note-B",kind:"note",label:"Lensing note"}], edges:[]};
  const entries = new Map([
    ["/api/research/projects", projects], ["/api/research/papers", []], ["/api/studio/sessions", {sessions:[]}],
    ["/api/research/papers/organization", {revision:0, collections:{}, tags:{}}],
    ["/api/research/projects/A/graph", a], ["/api/research/projects/B/graph", b]
  ]);
  for (const p of projects) {
    entries.set("/api/research/modules?project=" + p.id, {modules: [{id: "citation-graph", effective: true}]});
    for (const area of ["notes", "tasks", "materials"]) entries.set("/api/research/projects/" + p.id + "/" + area, []);
  }
  const document = createTestDocument();
  const elements = {}, listeners = {}, calls = [];
  for (const match of staticFile("research.html").matchAll(/\bid="([^"]+)"/g)) {
    elements[match[1]] = document.createElement("div");
  }
  Object.assign(document, {
    getElementById: id => elements[id],
    querySelectorAll: () => [],
    addEventListener: (event, callback) => {
      const previous = listeners[event];
      listeners[event] = previous
        ? event => Promise.all([previous(event), callback(event)])
        : callback;
    }
  });
  const location = {href:base + "/research?project=A&view=graph", origin:base};
  const history = {replaceState:(_s,_t,url)=>{location.href=new URL(url,base).href;}};
  const window = {addEventListener() {}};
  let resolveQuery, rejectQuery, resolveWorkflow;
  const fetch = async url => {
    calls.push(url);
    if (url.startsWith("/api/research/projects/A/graph?")) {
      return new Promise((resolve, reject) => {resolveQuery = resolve; rejectQuery = reject;});
    }
    if (url.includes("/graph/workflow?")) {
      return new Promise(resolve => {resolveWorkflow = resolve;});
    }
    assert.ok(entries.has(url), url);
    return Response.json(entries.get(url));
  };
  class FormData {
    constructor(form) {this.fields = form?.fields || {};}
    [Symbol.iterator]() {return Object.entries(this.fields)[Symbol.iterator]();}
  }
  const sandbox = {window, document, location, history, fetch, URL, URLSearchParams, FormData, setTimeout, clearTimeout,
    localStorage: {getItem: () => null}};
  const mocks = {
    "modules/shared/ui-icons.js": {RoundtableIcons: {iconNode: () => null}},
    "modules/shell/workspace-nav.js": {SciStationNav: {...navigation, update() {}, commitURL(url) {
      history.replaceState(null, "", url);
    }}},
    "modules/shared/scientific-markdown.js": {SciMarkdown: {}, async loadMarkdown() {}},
  };
  const {SciResearch: ui} = loadESMInContext("modules/research/workspace.js", sandbox, {mocks});
  loadESMInContext("modules/research/entry.js", sandbox, {mocks});
  return {ui, elements,calls,listeners,resolveQuery:data=>resolveQuery(Response.json(data)),
    rejectQuery:error=>rejectQuery(error),resolveWorkflow:data=>resolveWorkflow(Response.json(data))};
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test("research graph exposes real occurrence navigation and discards an old project's lookup", async () => {
  const {ui,elements,listeners,calls,resolveQuery} = mount();
  await tick();
  assert.match(elements.main.innerHTML, /Solar note/);
  assert.match(elements.main.innerHTML, /第 4 行/);
  let opened;
  ui.openWikiNote = (...args) => {opened=args;};
  await listeners.click({target: {closest: selector => selector === "button,a" && {
    dataset: {action: "graph-occurrence", id: "occurrence"}, hasAttribute: () => false
  }}});
  assert.equal(opened[0], "note-A");
  assert.deepEqual({...opened[1]}, {line:4,column:3,revision:6,text:"[[Methods]]"});
  listeners.submit({preventDefault(){},target:{id:"graph-query",fields:{focus:"note-A",target:"",depth:"1",kind:"wikilink"}}});
  assert.equal(calls.at(-1), "/api/research/projects/A/graph?focus=note-A&depth=1&kind=wikilink");
  await ui.load("B", "graph");
  resolveQuery({nodes:[{id:"late",label:"Old project response"}], edges:[]});
  await tick();
  assert.match(elements.main.innerHTML, /Lensing note/);
  assert.doesNotMatch(elements.main.innerHTML, /Old project response/);
});

function descendants(node) {
  return [node, ...node.children.flatMap(descendants)];
}

test("graph mounts namespaced SVG, scoped workflow controls and citation records as DOM", async () => {
  const {ui, elements} = mount();
  await tick();
  const id = 'paper-"A&B"';
  const title = "Models <draft> & data";
  const other = {id:"note-B", label:"Local notes", kind:"note"};
  const paper = {id, label:title, kind:"paper"};
  const papers = [{id, title, project_ids:["A"]}];
  const relation = {source:id, target:other.id, kind:"reading"};
  Object.assign(ui.state, {
    graph:{nodes:[paper, other], edges:[relation]}, papers,
    inspire:{seeds:[id], rows:[{seed:id, source:"cache", warning:"<Updated>",
      local:{nodes:[paper,other], edges:[relation]},
      inspire:{references:[{paper:{id:"42/part", title, year:2025}}]}}]}
  });
  ui.render();
  const all = descendants(elements.main);
  const svg = all.find(node => node.localName === "svg");
  assert.ok(descendants(svg).every(node => node.namespaceURI === "http://www.w3.org/2000/svg"));
  assert.equal(svg.getAttribute("viewBox"), "0 0 448 70");
  assert.equal(svg.getAttribute("role"), "img");
  assert.ok(svg.children.some(node => node.localName === "path"));
  const fullLabel = descendants(svg).find(node => node.localName === "title" && node.textContent === title);
  assert.equal(fullLabel.childNodes[0].nodeType, 3);
  const form = all.find(node => node.getAttribute("id") === "graph-workflow-query");
  const fields = descendants(form);
  const focus = fields.find(node => node.getAttribute("name") === "focus");
  assert.equal(focus.disabled, false);
  assert.ok(focus.children.find(node => node.getAttribute("value") === other.id).hasAttribute("disabled"));
  const paperOption = focus.children.find(node => node.getAttribute("value") === id);
  assert.equal(paperOption.textContent, title);
  assert.equal(paperOption.hasAttribute("disabled"), false);
  assert.equal(fields.find(node => node.getAttribute("name") === "thresholdDays").disabled, true);
  const external = all.find(node => node.getAttribute("target") === "_blank");
  assert.equal(external.getAttribute("href"), "https://inspirehep.net/literature/42%2Fpart");
  assert.equal(external.getAttribute("rel"), "noopener");
  assert.equal(external.childNodes[0].data, title);
  assert.ok(all.some(node => node.dataset.action === "inspire-seed-remove" && node.dataset.id === id));
  assert.ok(all.some(node => node.dataset.action === "graph-open" && node.dataset.id === other.id));
  assert.match(elements.main.textContent, /INSPIRE 缓存 · <Updated>/);
  assert.equal(all.some(node => ["draft","updated"].includes(node.localName)), false);
});

test("project graph lookup failure exposes a retry and retains current source entries", async () => {
  const {ui,elements,listeners,rejectQuery} = mount();
  await tick();
  listeners.submit({preventDefault(){},target:{id:"graph-query",fields:{focus:"note-A",target:"",depth:"1"}}});
  rejectQuery(new Error("读取图谱失败"));
  await tick();
  assert.match(elements.main.innerHTML, /读取图谱失败/);
  assert.match(elements.main.innerHTML, /重新生成/);
  assert.match(elements.main.innerHTML, /Solar note/);
  assert.equal(ui.state.graphPending,false);
});

test("the project graph runs research checks, links local evidence, and ignores a stale workspace response", async () => {
  const {ui,elements,listeners,calls,resolveWorkflow} = mount();
  await tick();
  assert.match(elements.main.innerHTML, /id="graph-workflow-query"/);
  for (const operation of ["reading","missing-core","stale-citations","unsupported-claims","stale-artifacts","method-lineage","bridge"]) {
    assert.match(elements.main.innerHTML, new RegExp('value="' + operation + '"'));
  }
  const submit = fields => listeners.submit({preventDefault(){},target:{id:"graph-workflow-query",fields}});
  submit({operation:"unsupported-claims",severity:"warning"});
  assert.equal(calls.at(-1), "/api/research/projects/A/graph/workflow?operation=unsupported-claims&severity=warning");
  resolveWorkflow({notice:"Source checks",findings:[{text:"Changed <source>",links:[
    {label:"Open original",url:"/research?project=A&note=note-A"},
    {label:"Untrusted link",url:"https://example.org/elsewhere"}
  ]}]});
  await tick();
  assert.match(elements.main.innerHTML, /Changed &lt;source&gt;/);
  assert.match(elements.main.innerHTML, /href="\/research\?project=A&amp;note=note-A"/);
  assert.doesNotMatch(elements.main.innerHTML, /Untrusted link/);
  submit({operation:"stale-artifacts",thresholdDays:"42"});
  assert.equal(calls.at(-1), "/api/research/projects/A/graph/workflow?operation=stale-artifacts&thresholdDays=42");
  await ui.load("B", "graph");
  resolveWorkflow({findings:[{text:"Response from the old project"}]});
  await tick();
  assert.doesNotMatch(elements.main.innerHTML, /Response from the old project/);
});

test("INSPIRE seed parsing admits published record IDs and encodes repeated seeds", () => {
  assert.equal(inspire.publicSeed("https://inspirehep.net/literature/000451647/"), "inspire:451647");
  assert.equal(inspire.publicSeed("inspire: 123"), "inspire:123");
  assert.equal(inspire.publicSeed("https://example.org/literature/123"), "");
  assert.equal(inspire.publicSeed("0"), "");
  const offline = query(inspire.lookupPath("/graph/citations", ["local", "inspire:451647"], false));
  assert.deepEqual(offline.getAll("seed"), ["local", "inspire:451647"]);
  assert.equal(offline.has("online"), false);
  assert.equal(query(inspire.lookupPath("/graph/citations", ["local"], true)).get("online"), "1");
});

test("reviewed graph records link to their scoped details and show stale endpoint evidence", async () => {
  const {ui, elements} = mount();
  await tick();
  const claim = (id, label, statuses) => ({id, label, kind:"claim", knowledge:{status:"accepted", sources:statuses.map(health => ({health}))}});
  const source = claim("A +/", "Flux <3%", ["fresh", "changed", "changed", "missing"]);
  const target = claim("B", "Calibrated signal", ["changed", "unreadable", "invalidLocator"]);
  const note = {id:"note", label:"Legacy note", kind:"note"};
  const relation = {kind:"supports", source:source.id, target:target.id, knowledge:{status:"accepted", id:"link/A"}};
  const legacy = {kind:"related", source:note.id, target:source.id, id:"legacy-relation"};
  ui.state.graph = {nodes:[source, target, note], edges:[legacy, relation]};
  ui.render();
  const all = descendants(elements.main);
  const recordLinks = all.filter(node => node.localName === "a" && query(node.getAttribute("href")).has("record"));
  assert.ok(recordLinks.every(node => query(node.getAttribute("href")).get("project") === "A"));
  assert.ok(recordLinks.every(node => query(node.getAttribute("href")).get("view") === "knowledge"));
  assert.ok(recordLinks.some(node => query(node.getAttribute("href")).get("record") === source.id && node.textContent === source.label));
  assert.ok(recordLinks.some(node => query(node.getAttribute("href")).get("record") === relation.knowledge.id && node.textContent === "支持"));

  const edges = all.filter(node => node.classList.contains("graph-edge"));
  const health = container => descendants(container).map(node => node.dataset.knowledgeSourceHealth).filter(Boolean);
  assert.deepEqual(health(edges[0]), []);
  assert.deepEqual(health(edges[1]), ["changed", "missing", "unreadable", "invalidLocator"]);
  assert.deepEqual(all.filter(node => node.dataset.action === "remove-relation").map(node => node.dataset.id), [legacy.id]);
  const entries = all.find(node => node.classList.contains("graph-entries"));
  assert.deepEqual(entries.children.map(health), [["changed", "missing"], ["changed", "unreadable", "invalidLocator"], []]);
  assert.ok(all.some(node => node.localName === "option" && node.getAttribute("value") === "claim"));
  assert.ok(all.some(node => node.localName === "path" && node.hasAttribute("stroke-dasharray")));
  assert.ok(all.some(node => node.localName === "rect" && node.hasAttribute("stroke-dasharray")));
});
