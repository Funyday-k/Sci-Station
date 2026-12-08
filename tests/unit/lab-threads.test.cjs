const {test} = require("node:test");
const assert = require("node:assert/strict");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");
const {createTestDocument} = require("../lib/research-dom-fixture.cjs");
const {createDraft, createSingle, draftURL, matchingThreads, threadTitle, messageText} =
  loadESMInContext("modules/lab/lab-run.js", {URLSearchParams, setTimeout, clearTimeout});

test("saved template threads show the research question and keep multi-paragraph messages", () => {
  const question = "How stable is the calibration?\n\nCheck both regimes.";
  const topic = "科研工作流 · 研究问答\n\nTrusted instruction\n\n研究问题\n" + question +
    "\n\n外部资源摘录（供核对）\n来源服务：fixture\n\nAttachment fixture";
  assert.equal(messageText(topic,true),question);
  assert.equal(threadTitle({topic}),"How stable is the calibration?");
  assert.equal(messageText("A legacy conversation" ,true),"A legacy conversation");
});

test("thread search matches title and status without showing archives by default", () => {
  const rooms = [
    {id:"one", title:"First label", topic:"Original scientific evidence", status:"ready", members:[{label:"Physics reader"}],
      lab_thread:{title:"New analysis name", revision:1}},
    {id:"two", topic:"Archived analysis", status:"closed", lab_thread:{archived_at:"2026-11-25", revision:1}},
    {id:"three", topic:"Completed analysis", status:"closed"},
  ];
  assert.equal(threadTitle(rooms[0]), "New analysis name");
  assert.deepEqual(matchingThreads(rooms, "  PHYSICS ", false).map(room=>room.id), ["one"]);
  assert.deepEqual(matchingThreads(rooms, "analysis", false).map(room=>room.id), ["one","three"]);
  assert.deepEqual(matchingThreads(rooms, "analysis", true).map(room=>room.id), ["one","two","three"]);
  assert.equal(rooms[0].topic, "Original scientific evidence");
});

test("run audit refreshes the final usage and clears prior rounds and threads", async () => {
  const document = createTestDocument(), window = new EventTarget();
  const nodes = new Map(["lab-run-audit", "lab-audit-round", "lab-audit-status", "lab-audit-usage", "lab-audit-content"]
    .map(id => [id, document.createElement("div")]));
  document.getElementById = id => nodes.get(id);
  const panel = nodes.get("lab-run-audit"), select = nodes.get("lab-audit-round"), usage = nodes.get("lab-audit-usage");
  Object.defineProperty(select, "options", {get: () => select.children});
  let language = "en";
  const {mount} = loadESMInContext("modules/lab/run-audit.js", {
    document, window, URLSearchParams,
    Option: function(label, value) { return Object.assign(document.createElement("option"), {textContent: label, value}); },
  }, {mocks: {"modules/shared/interface-language.js": {
    SciStationI18n: {get language() { return language; }, text: (zh, en) => language === "en" ? en : zh},
  }}});
  const requests = [];
  const audit = mount({scopeQuery: () => new URLSearchParams({scope: "global"}),
    req: url => new Promise(resolve => requests.push({url, resolve})),
  });
  const noUsage = {configuration: {}, status: "done", scope: "global", topic: "Fixture", sources: [], files: [], plugins: [], timeline: []};
  const summary = {total_tokens: 1200, token_covered_attempts: 1, attempt_count: 1,
    prompt_tokens: {tokens: 1000, covered_attempts: 1}, cache_read_tokens: {tokens: 200, covered_attempts: 1},
    reasoning_tokens: {tokens: 60, covered_attempts: 1}, output_tokens: {tokens: 200, covered_attempts: 1},
    costs: [{currency: "USD", estimated_attempts: 1, estimated_amount: 0.012, estimated_rate_revisions: ["fixture-rate"]}],
  };
  const project = {id: "", global: true};
  const room = {id: "one", status: "running", updated_at: "a", rounds: [{number: 1}, {number: 2}],
    events: [{round: 2, type: "read"}]};
  const timeline = [{kind: "read", detail: "calibration.md", at: "2026-12-03T02:00:00Z"}];
  const turn = () => new Promise(resolve => setImmediate(resolve));

  audit.show(room, project);
  assert.equal(requests.length, 0);
  panel.open = true;
  panel.dispatchEvent(new Event("toggle"));
  const pending = requests.shift();
  assert.match(pending.url, /runs\/one\?scope=global&round=2/);
  audit.show({...room, status: "ready", updated_at: "b"}, project);
  requests.shift().resolve({...noUsage, timeline, usage: {schema_version: 1, summary}});
  await turn();
  assert.match(usage.textContent, /Recorded tokens 1,200.*Input 1,000.*Cache read 200.*Reasoning 60.*Output 200.*Offline estimate/);
  const estimate = usage.children[0].children.find(item => item.getAttribute("data-usage-metric") === "estimated-USD");
  assert.match(estimate.getAttribute("title"), /fixture-rate/);
  pending.resolve(noUsage);
  await turn();
  assert.match(usage.textContent, /1,200/);

  const round = room.rounds[1];
  const tools = audit.timeline(room, project, round);
  tools.open = true;
  tools.dispatchEvent(new Event("toggle"));
  requests.shift().resolve({timeline});
  await turn();
  const content = nodes.get("lab-audit-content");
  assert.match(tools.textContent, /Tool timeline · 1.*Read project file/);
  assert.match(content.textContent, /Read project file/);

  language = "zh-Hans";
  window.dispatchEvent(new Event("sci:language"));
  assert.match(usage.textContent, /缓存读取 200.*离线估算/);
  assert.equal(select.options[0].textContent, "第 2 轮");
  assert.equal(audit.timeline(room, project, round), tools);
  assert.equal(tools.open, true);
  assert.match(tools.textContent, /工具记录 · 1 个事件.*读取项目文件/);
  assert.match(content.textContent, /读取项目文件/);
  assert.equal(requests.length, 0);

  select.value = "1";
  select.dispatchEvent(new Event("change"));
  assert.equal(usage.textContent, "");
  const legacy = requests.shift();
  assert.match(legacy.url, /round=1$/);
  audit.show({id: "two", status: "ready", updated_at: "a", rounds: [{number: 1}]}, project);
  legacy.resolve({...noUsage, usage: {schema_version: 1, summary}});
  await turn();
  assert.equal(usage.textContent, "");
  assert.equal(panel.open, false);
  panel.open = true;
  panel.dispatchEvent(new Event("toggle"));
  requests.shift().resolve(noUsage);
  await turn();
  assert.equal(usage.textContent, "无用量记录");
});

test("unsent drafts are restored per scope and consumed only for the submitted value", async () => {
  class Input extends EventTarget {
    value = "";
    change(text) {this.value=text;this.dispatchEvent(new Event("input"));}
  }
  const archive = new Map();
  const saved = [];
  const req = async (url, method = "GET", value) => {
    const old = archive.get(url) || {text:"", revision:0};
    if (method === "GET") return old;
    assert.equal(method, "PUT");
    assert.equal(value.revision, old.revision);
    const next = {text:value.text, revision:old.revision+1};
    archive.set(url,next);
    saved.push(url);
    return next;
  };
  const first = {id:"p1"}, second = {id:"p2"}, global = {global:true};
  const field = new Input();
  const draft = createDraft({req, input:field, status() {}});
  await draft.select(first);
  field.change("New conversation question");
  await draft.select(first, "thread-one");
  assert.equal(field.value, "");
  field.change("Unsaved follow-up");
  const sent = draft.capture();
  await draft.save();
  await draft.select(second);
  field.change("Other project's question");
  await draft.select(global);
  assert.equal(field.value, "");
  field.change("Global question");
  await draft.save();
  draft.consume(sent,"Older submitted value");
  const later = new Input();
  const reopened = createDraft({req, input:later, status() {}});
  await reopened.select(first);
  assert.equal(later.value, "New conversation question");
  await reopened.select(first,"thread-one");
  assert.equal(later.value, "Unsaved follow-up");
  await reopened.select(second);
  assert.equal(later.value, "Other project's question");
  await reopened.select(global);
  assert.equal(later.value, "Global question");
  draft.consume(sent,"Unsaved follow-up");
  assert.equal(field.value, "Global question");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(archive.get(draftURL(first,"thread-one")).text,"");
  assert.ok(saved.every(url=>url.startsWith("/api/research/lab/draft?")));
});

test("a failed draft read keeps the editor locked until a retry restores its revision", async () => {
  const input = new EventTarget();
  const messages = [];
  let attempts = 0;
  const draft = createDraft({input, status:message=>messages.push(message), req:async (_, method) => {
    assert.equal(method, undefined);
    if (++attempts === 1) throw Error("Temporarily unavailable");
    return {text:"Recovered project question", revision:4};
  }});
  await draft.select({id:"project"});
  assert.equal(input.disabled, true);
  assert.match(messages.at(-1), /Temporarily unavailable/);
  await draft.save();
  assert.equal(input.value, "Recovered project question");
  assert.equal(input.disabled, false);
  assert.equal(draft.unsaved(), false);
});

test("rebinding stops scheduled old chat writes and opens a new draft and chat in the current generation", async () => {
  const old = {id:"p"}, rebound = {...old,conversationGeneration:1};
  const oldFollowup = draftURL(old,"thread");
  const currentDraft = draftURL(rebound);
  assert.equal(new URL(currentDraft,"http://fixture.test").searchParams.get("conversationGeneration"), "1");
  assert.notEqual(currentDraft,draftURL(old));
  const requests = [];
  const req = async (url,method,body) => {
    requests.push({url,method,body});
    if (!method) return {revision:0,text:url===oldFollowup ? "Original follow-up" : ""};
    return {revision:1,text:body.text};
  };
  const field = new EventTarget();
  const draft = createDraft({req,input:field,status() {}});
  await draft.select(old,"thread");
  assert.equal(field.value,"Original follow-up");
  field.value="Pending edit from the old folder";
  field.dispatchEvent(new Event("input"));
  const queued = draft.save();
  draft.retire();
  await queued;
  assert.equal(field.value,"");
  assert.equal(field.disabled,true);
  assert.deepEqual(requests.map(({url,method})=>[url,method]),[[oldFollowup,undefined]]);

  const nextField = new EventTarget();
  const nextDraft = createDraft({req,input:nextField,status() {}});
  await nextDraft.select(rebound);
  assert.equal(nextField.value,"");
  nextField.value="New folder question";
  nextField.dispatchEvent(new Event("input"));
  await nextDraft.save();
  assert.deepEqual(structuredClone(requests.at(-1)),{url:currentDraft,method:"PUT",body:{text:"New folder question",revision:0}});
  await createSingle(req,rebound,nextField.value,{model:"fixture/first",effort:"auto"},"review",[]);
  assert.equal(requests.at(-1).body.conversationGeneration,1);
  assert.equal(requests.at(-1).body.conversation_mode,"single");
});
