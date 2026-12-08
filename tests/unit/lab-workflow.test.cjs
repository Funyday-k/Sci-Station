const test = require("node:test");
const assert = require("node:assert/strict");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");
const handoffPath = "modules/shared/lab-handoff.js";
const {ScienceLabHandoff: {compose, retainExcerpt}} = loadESMInContext(handoffPath, {});
const {selectedCitation, ownsRun} = loadESMInContext("modules/lab/lab-run.js", {});

test("saved PDF and Markdown excerpts retain their addressable page and line labels", () => {
  const {recordedSource} = loadESMInContext("modules/lab/lab-run.js", {URLSearchParams});
  const saved = (ref, index) => recordedSource({
    excerpt: "Sci-Station · 项目原文摘录 v1\n" + JSON.stringify({projectId: "p1", ...ref}) + "\n\nSample text"
  }, "p1", index);
  const page = saved({paperId: "paper", page: 4, selectionStart: 12, selectionEnd: 23}, 0);
  assert.equal(page.id, "S1");
  assert.match(page.label, /4/);
  assert.match(page.href, /^\/reader\?.*page=4.*start=12&end=23/);
  const line = saved({kind: "paper-markdown", id: "paper", sha256: "saved", lineStart: 3, offset: 2}, 1);
  assert.equal(line.id, "S2");
  assert.match(line.label, /L3$/);
  assert.match(line.href, /^\/tools\?.*fingerprint=saved&offset=2&end=13/);
});

test("mode transfers are isolated by destination, workspace, project and folder generation",()=>{
  const cache = new Map();
  const {ScienceLabHandoff: {writeModeTransfer, readModeTransfer, clearModeTransfer, scopeOwnsModeSource}} =
    loadESMInContext(handoffPath, {
      sessionStorage: {getItem: key => cache.get(key), setItem: (key, value) => cache.set(key, value), removeItem: key => cache.delete(key)},
    });
  const draft={workspace:"isolated-root",projectId:"physics",sourceSessionId:"a".repeat(32),context:"Review the existing calibration.",
    materials:[{id:"b".repeat(32),name:"Original excerpt"}]};
  writeModeTransfer("single",draft);
  assert.deepEqual(structuredClone(readModeTransfer("single",draft)),draft);
  assert.equal(readModeTransfer("roundtable",draft),null);
  assert.equal(readModeTransfer("single",{...draft,projectId:""}),null);
  assert.equal(readModeTransfer("single",{...draft,workspace:"other-root"}),null);
  assert.equal(readModeTransfer("single",{...draft,projectGeneration:1}),null);
  const rebound={...draft,sourceSessionId:"",projectGeneration:1,context:"Question from the newly bound folder."};
  writeModeTransfer("single",rebound);
  assert.equal(readModeTransfer("single",draft),null);
  assert.deepEqual(structuredClone(readModeTransfer("single",rebound)),rebound);
  assert.throws(()=>writeModeTransfer("single",{...draft,materials:[{id:"../file",name:"Other file"}]}));
  const shortDraft = {...draft, sourceSessionId:"", context:"Review before sending."};
  writeModeTransfer("roundtable", shortDraft);
  assert.deepEqual(structuredClone(readModeTransfer("roundtable", shortDraft)), shortDraft);
  assert.throws(() => writeModeTransfer("roundtable", {...shortDraft, context:"α".repeat(2401)}));
  assert.ok(scopeOwnsModeSource({project_id:"physics",project:"/fixture/physics"},"physics"));
  assert.ok(!scopeOwnsModeSource({project:"/fixture/other"},""));
  clearModeTransfer("single");
  assert.equal(readModeTransfer("single",draft),null);
});
const setup = {projectId:"p1",sessionId:"",title:"复核",prompt:"检查近似。",mode:"review",seats:1,question:"验证边界条件。"};
test("workflows preserve source provenance and Unicode limits",()=>{
 const text=compose({...setup,resource:{server:"https://tools.example/mcp",uri:"urn:paper:one",sha256:"f".repeat(64),excerpt:"原文。"}});
 assert.match(text,/urn:paper:one/);assert.match(text,/验证边界/);assert.throws(()=>compose({...setup,prompt:"a".repeat(6600)}));
});
test("project text selections retain the PDF page, digest and Unicode location",()=>{
 const input={kind:"paper",id:"paper-original",text:"😀  选段 α. ",page:4,offset:8,hash:"e".repeat(64)};
 const c=selectedCitation(input,2,10);
 assert.deepEqual(structuredClone(c),{kind:"paper",id:input.id,page:4,hash:input.hash,quote:"选段 α.",offset:11});
 assert.throws(()=>selectedCitation(input,2,4));
 assert.ok(ownsRun({project_id:"p1",seats:["seat-1"]},{id:"p1"}));
 assert.ok(!ownsRun({project_id:"p2",seats:["seat-1"]},{id:"p1"}));
});
test("global runs use an explicit scope and never match a legacy directory session",()=>{
 assert.doesNotThrow(()=>compose({...setup,projectId:"",scope:"global"}));
 assert.throws(()=>compose({...setup,projectId:""}));
 assert.ok(ownsRun({project:"",seats:["seat-1"]},{id:"",global:true}));
 assert.ok(!ownsRun({project:"/fixture/legacy",seats:["seat-1"]},{id:"",global:true}));
});

test("a project graph preview keeps its source and cannot enter a different project",()=>{
 const resource={kind:"project-graph",projectId:"p1",server:"本地项目图谱",uri:"/api/research/projects/p1/graph/workflow?operation=reading",sha256:"f".repeat(64),excerpt:"1. Foundation"};
 const text=compose({...setup,resource});
 assert.match(text,/项目图谱资料/);assert.match(text,/1\. Foundation/);
 assert.throws(()=>compose({...setup,projectId:"p2",resource}),/图谱资料不属于当前项目/);
});

test("a selected project skill contributes hashed guidance only within its own scope",()=>{
  const {skillMatches,eligible}=loadESMInContext("modules/lab/context.js",{});
  const skill={name:"convergence-check",description:"Review numerical error",capabilities:["uncertainty"],trusted:true,enabled:true};
  assert.equal(skillMatches(skill,"error uncertainty"),true);
  assert.equal(skillMatches(skill,"literature"),false);
  assert.equal(eligible(skill),true);
  assert.equal(eligible({...skill, trusted:false}),false);
  assert.equal(eligible({...skill, enabled:false}),false);
  const selected={...skill,projectId:"p1",digest:"c".repeat(64),body:"Repeat at two settings."};
  const text=compose({...setup,skill:selected});
  assert.match(text,/Repeat at two settings/);
  assert.match(text,/SHA-256：c{64}/);
  assert.throws(()=>compose({...setup,projectId:"p2",skill:selected}),/项目技能来源无效/);
  assert.throws(()=>compose({...setup,projectId:"",scope:"global",skill:selected}),/项目技能来源无效/);
});

test("MCP confirmation, failure, and a project switch prevent stale or unauthorized previews",async()=>{
  const nodes=new Map(), messages=[], calls=[];
  const element=()=>({
    value:"",children:[],replaceChildren(...rows){this.children=rows;this.value=rows[0]?.value||"";},
    append(item){this.children.push(item);},addEventListener(){},
  });
  const $=id=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);};
  let approve=false;
  const {mount}=loadESMInContext("modules/lab/context.js",{
    document:{getElementById:$,createElement:element},
    Option:function(label,value){this.label=label;this.value=value;},
    confirm:()=>approve,
    AbortController,
    TextDecoder,
  });
  const endpoint="https://fixtures.example/mcp";
  const config={revision:2,endpoint,mcpEnabled:true,skills:[]};
  let release, rejectRead=true;
  const ui=mount({tell:message=>messages.push(message),resetResource(){},req:async(path,method,body,signal)=>{
    calls.push({path,method,body,signal});
    if(path.includes("context?"))return config;
    if(rejectRead)throw Error("测试连接失败");
    return new Promise(resolve=>{release=resolve;});
  }});
  await ui.select("p1","Project 1");
  assert.equal($("endpoint").value,endpoint);
  assert.equal(await ui.resource("list"),null);
  assert.match(messages.at(-1),/未连接/);
  assert.equal(calls.length,1);
  approve=true;
  await assert.rejects(ui.resource("list"),/继续使用项目原文/);
  assert.deepEqual({...calls.at(-1).body},{endpoint,uri:"",projectId:"p1",scope:"",revision:2,confirmed:true});
  rejectRead=false;
  const pending=ui.resource("list"), dispatched=calls.at(-1);
  await ui.select("p2","Project 2");
  assert.equal(dispatched.signal.aborted,true);
  release([{uri:"urn:fixture"}]);
  assert.equal(await pending,null);
});

test("formal workflows identify structured scientific artifacts with turn-visible citations",()=>{
  const {projectRows}=loadESMInContext("modules/lab/artifacts.js",{});
  const topic=compose({...setup,workflow:"gap-planning"});
  assert.equal(topic.split("\n")[1],"工作流 ID：gap-planning");
  const paper={excerpt:'Sci-Station · 项目原文摘录 v1\n'+JSON.stringify({projectId:"p1",kind:"paper-markdown",id:"paper",offset:2,end:10,sha256:"a".repeat(64)})+'\n\nReal text.'};
  const task={title:"Check loss",priority:"high",reason:"Measured loss",acceptance:"Repeat measurement",evidence_refs:["S1"]};
  const reply=rows=>"Draft\n\x60\x60\x60research-tasks\n"+JSON.stringify(rows)+"\n\x60\x60\x60";
  const out=projectRows(topic,reply([task]),[paper],1,[{title:"Check loss"}],"p1");
  assert.equal(out.rows[0].duplicate,task.title);assert.equal(out.rows[0].refs[0].ref.kind,"paper-markdown");
  assert.ok(projectRows(topic,reply([{...task,evidence_refs:["S2"]}]),[paper,{...paper,added_round:2}],1,[],"p1").error);
  assert.ok(projectRows(topic,reply([task]),[paper],1,[],"foreign").error);
  assert.ok(projectRows(topic,reply([{...task,evidence_refs:[]}]),[paper],1,[],"p1").error);
  const comparison=compose({...setup,workflow:"related-work"});
  const row={theme:"Temperature",claim:"Opposite dependence",conditions:"Matched entropy",evidence_refs:["S1","S2"]};
  const matrix=projectRows(comparison,reply([row]).replace("research-tasks","research-comparison"),[paper,paper],1,[],"p1");
  assert.equal(matrix.rows[0].refs.length,2);
});

test("a selected MCP excerpt carries the exact one-time consent into its project run",()=>{
  const receipt={projectId:setup.projectId,connection:"papers",operation:"tools/call",id:"1".repeat(64),
    configHash:"2".repeat(64),argumentsHash:"3".repeat(64),time:"2026-10-25T08:30:00Z"};
  const resource={kind:"mcp-resource",projectId:setup.projectId,server:"MCP · papers",uri:"mcp-tool:papers/find",
    sha256:"4".repeat(64),excerpt:"Selected sentence.",receipt};
  const topic=compose({...setup,resource});
  for(const value of [receipt.id,receipt.configHash,receipt.argumentsHash,receipt.operation,resource.excerpt])assert.ok(topic.includes(value));
  assert.throws(()=>compose({...setup,resource:{...resource,receipt:{...receipt,projectId:"another"}}}),/同意记录/);
  const retained=retainExcerpt({...resource,token:"connector fixture token",receipt:{...receipt,arguments:{private:true}}},setup.projectId);
  assert.deepEqual(structuredClone(retained),resource);
  assert.throws(()=>retainExcerpt(resource,"another"));
});

test("plugin catalog navigates directly for route-only entries and keeps inline configuration pages", () => {
  const {readFileSync} = require("node:fs");
  const path = require("node:path");
  const labHtml = readFileSync(path.join(__dirname, "../../web/static/lab.html"), "utf8");
  assert.equal(labHtml.includes("lab-tool-page-discovery"), false);
  assert.match(labHtml, /data-lab-tool="discovery"[^>]*data-lab-tool-route="\/tools\?tab=discover&amp;trigger=lab"/);
  assert.match(labHtml, /data-lab-tool="discovery"[\s\S]*?lab-tool-nav-arrow[\s\S]*?data-ui-icon="arrowUpRight"/);

  const {mount} = loadESMInContext("modules/lab/tools.js", {});
  let focused = null;
  const makeNode = (dataset = {}) => {
    const listeners = {};
    return {
      dataset,
      hidden: false,
      open: false,
      textContent: "",
      scrollTop: 0,
      focus() { focused = this; },
      showModal() { this.open = true; },
      addEventListener(name, fn) { (listeners[name] ||= []).push(fn); },
      click() { for (const fn of listeners.click || []) fn({}); },
      emit(name, ev = {}) { for (const fn of listeners[name] || []) fn(ev); },
    };
  };
  const heading = makeNode();
  const back = makeNode();
  const body = makeNode();
  const status = makeNode();
  const directoryPage = makeNode({labToolPage: "directory", zhTitle: "插件与科研工具", enTitle: "Plugins and research tools"});
  const graphPage = makeNode({labToolPage: "graph", zhTitle: "项目图谱", enTitle: "Project graph"});
  const discoveryCard = makeNode({labTool: "discovery", labToolRoute: "/tools?tab=discover&trigger=lab"});
  const graphCard = makeNode({labTool: "graph"});
  const trigger = makeNode();
  const dialog = makeNode();
  dialog.querySelector = sel => ({
    "#lab-tools-title": heading,
    "#lab-tool-back": back,
    ".dialog-body": body,
    "[data-lab-status]": status,
  }[sel]);
  dialog.querySelectorAll = sel => ({
    "[data-lab-tool-page]": [directoryPage, graphPage],
    "[data-lab-tool]": [discoveryCard, graphCard],
  }[sel]);

  const navigated = [];
  const panel = mount({dialog, trigger, onNavigate: (id, card) => navigated.push({id, route: card.dataset.labToolRoute})});
  trigger.click();
  assert.equal(dialog.open, true);
  assert.equal(panel.active(), "directory");

  // Route-only entry invokes direct navigation instead of opening an empty sub-page.
  discoveryCard.click();
  assert.deepEqual(navigated, [{id: "discovery", route: "/tools?tab=discover&trigger=lab"}]);
  assert.equal(panel.active(), "directory");

  // Inline-config entry still enters its page and returns via Back.
  graphCard.click();
  assert.equal(panel.active(), "graph");
  assert.equal(back.hidden, false);
  back.click();
  assert.equal(panel.active(), "directory");
  assert.equal(focused, graphCard);

  // Reopening with a route-only tool id restores directory focus onto that card.
  dialog.open = false;
  panel.open("discovery");
  assert.equal(panel.active(), "directory");
  assert.equal(focused, discoveryCard);
});


test("a settled Lab turn lazily displays only its recorded tool events", async () => {
  function node() {
    return {
      open: false, children: [], options: [], events: new Map(), dataset: {},
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      setAttribute() {},
      addEventListener(type, listener) { this.events.set(type, listener); }
    };
  }
  const controls = new Map();
  const {mount} = loadESMInContext("modules/lab/run-audit.js", {
    URLSearchParams, window: new EventTarget(),
    document: {
      createElement: node,
      getElementById(id) {
        if (!controls.has(id)) controls.set(id, node());
        return controls.get(id);
      }
    }
  });
  const calls = [];
  const panel = mount({
    scopeQuery: project => new URLSearchParams({project: project.id}),
    req: async url => {
      calls.push(url);
      return {timeline: [
        {kind: "seat_started"},
        {kind: "read", at: "2026-12-03T02:00:00Z", detail: "calibration.md"}
      ]};
    }
  });
  const project = {id: "p1"};
  const room = {id: "r1", events: [{type: "read", round: 2}]};
  assert.equal(panel.timeline(room, project, {number: 1, turns: [{status: "done"}]}), null);
  assert.equal(panel.timeline(room, project, {number: 2, turns: [{status: "running"}]}), null);
  const round = {number: 2, turns: [{status: "done"}]};
  const disclosure = panel.timeline(room, project, round);
  assert.equal(disclosure.open, false);
  assert.equal(disclosure.children[0].dataset.labFocusKey, "timeline-2");
  assert.equal(panel.timeline(room, project, round), disclosure);
  await disclosure.events.get("toggle")();
  assert.deepEqual(calls, []);
  disclosure.open = true;
  await disclosure.events.get("toggle")();
  assert.deepEqual(calls, ["/api/research/lab/runs/r1?project=p1&round=2"]);
  assert.equal(disclosure.children[2].children.length, 1);
  const [entry] = disclosure.children[2].children;
  assert.equal(entry.dataset.eventKind, "read");
  assert.equal(entry.children[0].dateTime, "2026-12-03T02:00:00Z");
  assert.match(entry.children[1].textContent, /calibration[.]md/);
  await disclosure.events.get("toggle")();
  assert.equal(calls.length, 1);
  panel.show(null, null);
  const reopened = panel.timeline(room, project, round);
  assert.notEqual(reopened, disclosure);
  assert.equal(reopened.open, false);
  assert.equal(calls.length, 1);
});
