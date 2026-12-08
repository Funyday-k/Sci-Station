const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {loadESMInContext} = require("../lib/esm-vm-loader.cjs");

const html = readFileSync(join(__dirname, "../../web/static/reader.html"), "utf8");
const shellHTML = readFileSync(join(__dirname, "../../web/static/workspace-shell.html"), "utf8");
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

class Element extends EventTarget {
  constructor() {
    super();
    this.children = [];
    this.style = {setProperty(name, value) { this[name] = value; }};
    this.dataset = {};
    this.value = "";
    this.isConnected = true;
    this.classList = {toggle() {}};
    this.clientWidth = 500;
    this.clientHeight = 650;
    this.scrollHeight = 1250;
    this.scrollTop = 0;
  }
  append(...xs) { this.children.push(...xs); }
  replaceChildren(...xs) { this.children = xs; }
  setAttribute(key, value) { this[key] = value; }
  getAttribute(key) { return this[key]; }
  removeAttribute(key) { delete this[key]; }
  closest() { return null; }
  getContext() { return {measureText: word => ({width: word.length * 8})}; }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event("close")); }
  focus() { this.focused = true; }
  select() {}
}

async function mount(suffix = "", options = {}) {
  const markup = html + (options.realRail ? shellHTML : "");
  const ids = new Map(Array.from(markup.matchAll(/\bid="([^"]+)"/g), m => [m[1],new Element()]));
  const get = id => { assert.ok(ids.has(id), "missing HTML element " + id); return ids.get(id); };
  const paper = {id: "P1", title:"Paper", authors:["Author"], notes:"old", revision:1,
    file_sha256:"verified", project_ids:["project"], has_pdf:true, ...options.paper};
  const mark = {id:"ann",page:1,kind:"highlight",selected_text:"Evidence",rects:[],
    selectionStart:0,selectionEnd:8};
  const calls = [], memory = new Map();
  let destination, route, projectReads=0, reloads=0;
  let activeElement = null;
  const dispatchedCommands = [];
  const trackFocus = function() { this.focused = true; activeElement = this; };
  for (const el of ids.values()) {
    el.focus = trackFocus;
    el.click = function() { this.dispatchEvent(new Event("click")); };
  }
  const browser = new EventTarget();
  browser.getSelection = () => null;
  let navigation = {
    update() {},
    command(key) {
      dispatchedCommands.push(key);
      return !browser.dispatchEvent(new CustomEvent("scistation:command", {detail: key, cancelable: true}));
    }
  };
  let modules = {load: async () => ({}), isEnabled: () => true};
  const railActions = [];
  get("reader-inspector").hidden = true;
  get("notesPanel").hidden = true;
  get("readerMoreMenu").hidden = true;
  get("readerMoreButton").setAttribute("aria-expanded", "false");
  let rail = {
    update() {},
    show(mode) { railActions.push(["show",mode]); get("reader-inspector").hidden = mode !== "inspector"; },
    toggle(mode) { railActions.push(["toggle",mode]); get("reader-inspector").hidden = !get("reader-inspector").hidden; },
    close() { railActions.push(["close"]); get("reader-inspector").hidden = true; },
    pin() { railActions.push(["pin"]); }
  };
  const body = {dataset: options.nativeWorkspace ? {nativeWorkspace: ""} : {}};
  const env = {
    document:{getElementById:get,createElement:()=>Object.assign(new Element(), {focus: trackFocus}),createDocumentFragment:()=>new Element(),
      createTextNode:text=>text, addEventListener() {}, body, get activeElement(){ return activeElement; }},
    getComputedStyle:()=>({paddingLeft:"8px"}),
    Image:class {async decode() {}},
    Option:class {constructor(text,value){this.text=text;this.value=value;}},
    sessionStorage:{getItem:k=>memory.get(k) || null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)},
    localStorage:{getItem:()=>null,setItem(){}},
    history:{replaceState(_state,_title,url){route=String(url);}},
    location:{search:"?paper=P1&project=project"+suffix,href:"http://localhost/reader?paper=P1&project=project"+suffix,
      origin:"http://localhost",assign:url=>{destination=String(url);},reload:()=>{reloads++;}},
    window:browser, URL, URLSearchParams, setTimeout, clearTimeout,
    fetch:async(url, opts)=>{
      calls.push({url,opts});
      let data;
      if(url === "/api/research/papers/P1") {
        if(options.missingPaper)return Response.json({error:"Missing paper"}, {status:404});
        if(opts.method==="PUT") {
          const patch = JSON.parse(opts.body);
          if (patch.revision !== paper.revision)
            return Response.json({error:"conflict"}, {status:409});
          Object.assign(paper, {notes:patch.notes,revision:paper.revision + 1});
        }
        data={...paper, annotations:[mark]};
      }else if(url.includes("/annotations/ann?revision=")){
        return Response.json({error:"conflict"}, {status:409});
      } else if(url.endsWith("/annotations")) {
        if (opts.method === "POST")
          paper.revision++;
        data=[mark];
      } else if(url.endsWith("/verify-evidence")) {
        await options.beforeVerify?.();
        if (options.invalidQuote)
          return Response.json({error:"quote mismatch"}, {status:409});
        return new Response(null, {status:204});
      } else if(url.endsWith("/reading-position")) {
        paper.reading_position = JSON.parse(opts.body);
        return new Response(null, {status:204});
      } else if(url.endsWith("/pages")) data=options.pages || {pages:2};
      else if(url.endsWith("/pages/1") || url.endsWith("/pages/2")) {
        const box = y => ({x:.1,y,width:.2,height:.1});
        data={width:250,height:350,text:"Evidence Evidence",words:[
          {text:"Evidence",start:0,end:8,box:box(.15)},
          {text:"Evidence",start:9,end:17,box:box(.75)}
        ]};
      } else if(url==="/api/research/projects")data=[{id:"project",name:"Project",path:"/new-path",...options.project}];
      else if(url.startsWith("/api/research/projects/")) {
        if(++projectReads===1 && options.failFirstProjectRead)throw Error("Project lookup failed temporarily");
        data={id:url.split("/").at(-1),name:"Project",...options.project};
      }
      else if(url==="/api/studio/sessions")data={sessions:[
        {id:"round",title:"Round",project:"/old-path",project_id:"project"},
        {id:"other",title:"Other",project:"/new-path",project_id:"other"}
      ]};
      else if(url.endsWith("/pdf")) data = {...paper, has_pdf: true};
      else if(url.endsWith("/native-file")) return new Response(null, {status:204});
      else throw Error("unexpected fetch "+url);
      return Response.json(data);
    }
  };
  let layout;
  if (options.realRail) {
    env.document.body = new Element();
    env.document.body.dataset.workspaceSurface = "reader";
    env.document.title = "Paper · Sci-Station";
    env.document.getElementById = id => ids.get(id) || null;
    env.document.querySelectorAll = () => [];
    env.document.querySelector = () => null;
    env.matchMedia = () => ({matches:false,addEventListener() {}});
    env.MutationObserver = class { observe() {} };
    env.AbortController = AbortController;
    layout = {
      state:{mode:"hidden",panelPinned:false,width:360},
      async request(url) {
        if (url === "/api/studio/models" && options.railRun) {
          return {models:[{id:"fixture", efforts:["auto"]}], default_model:"fixture"};
        }
        return (await env.fetch(url, {method:"GET"})).json();
      },
      async save(patch) { Object.assign(this.state, patch); rail.update(); }
    };
    modules = {load: async () => ({}), isEnabled: () => Boolean(options.railRun)};
    navigation = {
      aiAvailable: () => true,
      update() { rail.update(); },
      route(path, params) { return path + "?" + new URLSearchParams(params); },
      commitURL(url) {
        route = String(url);
        env.location.href = route;
        env.location.search = new URL(route).search;
        this.update();
      }
    };
  }
  const railPath = "modules/shell/context-rail.js";
  const mocks = {
    "modules/shell/workspace-nav.js": {SciStationNav: navigation},
    "modules/shared/research-modules.js": {SciStationModules: modules},
    "modules/shell/shell-navigation.js": {SciShellLayout: layout},
  };
  if (options.realRail) {
    if (options.railRun) mocks["modules/lab/lab-run.js"] = {SciLabRun: options.railRun};
    rail = loadESMInContext(railPath, env, {mocks}).initializeContextRail();
  } else {
    mocks[railPath] = {SciContextRail: rail, registerReaderContext() {}};
  }
  loadESMInContext("modules/reader/entry.js", env, {mocks});
  const {readerContext} = loadESMInContext("modules/reader/viewport.js", env, {mocks});
  await nextTurn();
  return {get,calls,memory,paper,browser,navigation,readerContext,railActions,dispatchedCommands,getActiveElement:()=>activeElement,document:env.document,getReloads:()=>reloads,getDestination:()=>destination,getRoute:()=>route};
}

test("editing an annotation on another PDF page keeps explicitly opened details visible", async () => {
  const {get,readerContext,document,getRoute} = await mount("&page=2", {realRail:true});
  assert.equal(document.body.dataset.railMode, "hidden");
  get("reader-inspect").onclick({currentTarget:get("reader-inspect")});
  assert.equal(document.body.dataset.railMode, "inspector");
  get("annotations").children[0].children[0].children
    .find(button => button.textContent === "编辑").dispatchEvent(new Event("click"));
  await nextTurn();
  assert.equal(get("pageNo").value, 1);
  assert.match(getRoute(), /page=1/);
  assert.equal(document.body.dataset.railMode, "inspector");
  assert.equal(get("reader-inspector").hidden, false);
  assert.equal(get("selectionBox").hidden, false);
  assert.equal(get("comment").focused, true);
  assert.equal(readerContext().quote, "Evidence");
});

test("AI stays open with its frozen draft while the same PDF changes page and source anchor", async () => {
  const {get,navigation,document,memory} = await mount("&page=1", {realRail:true});
  get("shell-assist").onclick({currentTarget:get("shell-assist")});
  get("rail-prompt").value = "Explain this paper's first-page argument.";
  get("rail-prompt").oninput();
  await get("next").onclick();
  assert.equal(get("pageNo").value, 2);
  assert.equal(document.body.dataset.railMode, "ai");
  assert.equal(get("context-rail").hidden, false);
  const location = "http://localhost/reader?paper=P1&project=project&page=2&quote=Evidence&start=9&end=17&fingerprint=verified";
  navigation.commitURL(location);
  assert.equal(document.body.dataset.railMode, "ai");
  assert.equal(get("rail-prompt").value, "Explain this paper's first-page argument.");
  const draft = JSON.parse(Array.from(memory.entries()).find(([key]) => key.startsWith("sci.shell.draft."))[1]);
  assert.equal(draft.context.paper, "P1");
  assert.equal(draft.context.project, "project");
  assert.equal(draft.context.page, 1);
});

test("Quick Ask invalidates an in-flight review on a reader context round trip", async () => {
  const signals = [];
  const railRun = {
    paperFromRun: () => "",
    async prepareQuestionSources(_req, _project, _workflow, _question, _citations, {signal}) {
      signals.push(signal);
      await new Promise(resolve => signal.addEventListener("abort", resolve, {once:true}));
      return null;
    }
  };
  const {get, navigation, document} = await mount("&page=1", {realRail:true, railRun});
  const ai = get("shell-assist");
  ai.onclick({currentTarget:ai});
  await nextTurn();
  get("rail-prompt").value = "Explain these calibration steps.";
  get("rail-prompt").oninput();
  const pending = get("rail-send").onclick();
  await nextTurn();
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);

  const paper = "http://localhost/reader?paper=P1&project=project&page=";
  navigation.commitURL(paper + "2");
  navigation.commitURL(paper + "1");
  await pending;
  assert.equal(document.body.dataset.railMode, "ai");
  assert.equal(signals[0].aborted, true);
  assert.equal(get("rail-prompt").value, "Explain these calibration steps.");

  const retry = get("rail-send").onclick();
  await nextTurn();
  assert.equal(signals.length, 2);
  assert.equal(signals[1].aborted, false);
  ai.onclick({currentTarget:ai});
  await retry;
  assert.equal(signals[1].aborted, true);
});

test("the AI panel can retry a failed project lookup before opening a draft in its current generation", async () => {
  const {get,calls,memory}=await mount("",{realRail:true,failFirstProjectRead:true,project:{conversationGeneration:3}});
  const oldKey="sci.shell.draft."+JSON.stringify(["project","/reader","overview","P1","","",""]);
  memory.set(oldKey,JSON.stringify({value:"Previous folder question",context:{project:"project",paper:"P1"}}));
  get("shell-assist").onclick({currentTarget:get("shell-assist")});
  assert.match(get("rail-status").textContent,/无法读取项目信息/);
  assert.equal(get("rail-retry").hidden,false);
  assert.equal(get("rail-prompt").disabled,true);
  assert.equal(get("rail-send").disabled,true);

  get("rail-retry").onclick();
  assert.match(get("rail-status").textContent,/正在读取项目信息/);
  assert.equal(get("rail-prompt").disabled,true);
  await nextTurn();
  assert.equal(get("rail-prompt").disabled,false);
  assert.equal(get("rail-retry").hidden,true);
  assert.equal(get("rail-prompt").value,"");
  assert.equal(calls.filter(call=>call.url==="/api/research/projects/project").length,2);
  get("rail-prompt").value="New folder question";
  get("rail-prompt").oninput();
  const newDraft=JSON.parse(memory.get("sci.shell.draft."+JSON.stringify(["project","/reader","overview","P1","","","",3])));
  assert.equal(newDraft.context.projectGeneration,3);
  assert.equal(newDraft.value,"New folder question");
});

test("reader panels still close across paper, project and surface boundaries", async () => {
  for (const destination of [
    "http://localhost/reader?paper=P2&project=project&page=1",
    "http://localhost/reader?paper=P1&project=another&page=1",
    "http://localhost/research?project=project&view=papers"
  ]) {
    const {get,navigation,document} = await mount("&page=1", {realRail:true});
    get("reader-inspect").onclick({currentTarget:get("reader-inspect")});
    navigation.commitURL(destination);
    assert.equal(document.body.dataset.railMode, "hidden", destination);
    assert.equal(get("reader-inspector").hidden, true, destination);
  }
});

test("non-reader navigation continues to dismiss unpinned panels on a query change", async () => {
  const {get,navigation,document} = await mount("", {realRail:true});
  document.body.dataset.workspaceSurface = "research";
  navigation.commitURL("http://localhost/research?view=tasks&tab=list");
  get("shell-assist").onclick({currentTarget:get("shell-assist")});
  assert.equal(document.body.dataset.railMode, "ai");
  navigation.commitURL("http://localhost/research?view=tasks&tab=calendar");
  assert.equal(document.body.dataset.railMode, "hidden");
});

test("the shell receives a Reader selection only for a loaded paper", async () => {
  const missing = await mount("", {missingPaper:true});
  assert.equal(missing.readerContext(), null);
  const loaded = await mount();
  assert.equal(loaded.readerContext().id, loaded.paper.id);
  assert.equal(loaded.readerContext().title, loaded.paper.title);
});

test("a stale paper fingerprint displays a warning and does not open the obsolete page anchor",async()=>{
  const {get,calls} = await mount("&page=2&fingerprint=obsolete");
  assert.equal(get("sourceNotice").hidden,false);
  assert.match(get("sourceNotice").textContent,/指纹不同/);
  assert.equal(calls.some(c=>c.url.endsWith("/pages/1")),true);
  assert.equal(calls.some(c=>c.url.endsWith("/pages/2")),false);
});

test("research note changes use the original revision and the desktop request header",async()=>{
  const {get,calls} = await mount();
  get("notes").value="research note";
  get("notes").oninput();
  await get("saveNotes").onclick();
  const write=calls.find(c=>c.opts.method==="PUT");
  assert.equal(write.opts.headers.get("X-Sci-Station"),"1");
  assert.deepEqual(JSON.parse(write.opts.body),{revision:1,notes:"research note"});
  assert.equal(get("notesStatus").textContent,"已保存");
});

test("attaching a local PDF lets the browser encode the multipart request", async () => {
  const {get, calls, getReloads} = await mount("", {paper:{has_pdf:false}});
  const input = get("empty").children.at(-1).children[0];
  input.files = [new Blob(["%PDF-fixture"], {type:"application/pdf"})];
  input.onchange();
  await nextTurn();

  const {opts} = calls.find(call => call.url.endsWith("/pdf"));
  assert.equal(opts.method, "POST");
  assert.equal(opts.headers.get("X-Sci-Station"), "1");
  assert.equal(opts.headers.has("Content-Type"), false);
  assert.equal(await opts.body.get("file").text(), "%PDF-fixture");
  assert.equal(getReloads(), 1);
});

test("sending an annotation hands a frozen quote and source identity to the chosen meeting",async()=>{
  const {get,memory,getDestination}=await mount();
  const actions=get("annotations").children[0].children[0];
  actions.children.find(b=>b.textContent==="入会").dispatchEvent(new Event("click"));
  await nextTurn();
  assert.equal(get("handoffDialog").open,true);
  assert.deepEqual(get("sessionSelect").children.map(option => option.value), ["", "round"]);
  get("sessionSelect").value="round";
  await get("handoffForm").onsubmit({preventDefault() {}});
  const draft=JSON.parse(memory.get("sci-station.paper-handoff"));
  assert.deepEqual(draft,{projectId:"project",paperId:"P1",title:"Paper",page:1,quote:"Evidence",
    fingerprint:"verified",annotationId:"ann",selectionStart:0,selectionEnd:8,sessionId:"round"});
  assert.equal(getDestination(),"http://localhost/studio?project=project&session=round&fromReader=1");
});

test("cancelled handoff verification cannot submit a reopened dialog", async () => {
  const verified = Promise.withResolvers();
  const {get, memory, getDestination, getActiveElement} = await mount("", {beforeVerify: () => verified.promise});
  const opener = get("annotations").children[0].children[0].children.find(button => button.textContent === "入会");
  opener.dispatchEvent(new Event("click"));
  await nextTurn();
  const confirm = get("submitHandoff");
  const footerCancel = get("dismissHandoff");
  footerCancel.focus();
  let prevented = false;
  const submitting = get("handoffForm").onsubmit({preventDefault() { prevented = true; }});
  assert.equal(prevented, true);
  assert.equal(confirm.disabled, true);
  footerCancel.onclick();
  assert.equal(getActiveElement(), opener);
  assert.equal(get("handoffDialog").open, false);

  opener.dispatchEvent(new Event("click"));
  await nextTurn();
  assert.equal(get("handoffDialog").open, true);
  assert.equal(confirm.disabled, false);
  verified.resolve();
  await submitting;
  assert.equal(getDestination(), undefined);
  assert.equal(memory.has("sci-station.paper-handoff"), false);
});

test("closing Reader find by keyboard returns focus to its toolbar control", async () => {
  const {get, getActiveElement} = await mount();
  get("findBar").hidden = true;
  get("findButton").onclick();
  assert.equal(getActiveElement(), get("findTerm"));
  const escape = Object.assign(new Event("keydown", {cancelable: true}), {key: "Escape"});
  assert.equal(get("findBar").dispatchEvent(escape), false);
  assert.equal(get("findBar").hidden, true);
  assert.equal(get("findButton").getAttribute("aria-expanded"), "false");
  assert.equal(getActiveElement(), get("findButton"));
});

test("a Reader excerpt is sent only to the chosen project folder generation",async()=>{
  const {get,memory}=await mount("",{project:{conversationGeneration:2}});
  const actions=get("annotations").children[0].children[0];
  actions.children.find(b=>b.textContent==="入会").dispatchEvent(new Event("click"));
  await nextTurn();
  await get("handoffForm").onsubmit({preventDefault() {}});
  assert.equal(JSON.parse(memory.get("sci-station.paper-handoff")).projectGeneration,2);
});

test("annotation edits send the original revision and preserve the draft on conflict",async()=>{
  const {get,calls}=await mount();
  const actions=get("annotations").children[0].children[0];
  actions.children.find(b=>b.textContent==="编辑").dispatchEvent(new Event("click"));
  await nextTurn();
  get("comment").value="my draft";
  await get("saveSelection").onclick();
  assert.ok(calls.some(c=>c.opts.method==="PUT" && c.url.endsWith("/annotations/ann?revision=1")));
  assert.equal(get("comment").value,"my draft");
  assert.equal(get("reloadAnnotations").hidden,false);
});


test("an evidence link restores the second occurrence without changing saved reading position", async () => {
  const {get,calls,browser,getRoute} = await mount("&page=2&fingerprint=verified&quote=Evidence&start=9&end=17", {
    paper:{reading_position:{sourceHash:"verified",page:1,zoom:1.2,scroll:.4}}
  });
  const verification = calls.find(call => call.url.endsWith("/verify-evidence"));
  assert.deepEqual(JSON.parse(verification.opts.body), {
    page:2,quote:"Evidence",sourceHash:"verified",annotationId:null,
    selectionStart:9,selectionEnd:17,ocr:false
  });
  assert.equal(get("pageNo").value, 2);
  assert.equal(get("viewport").scrollTop, .75 * 650 - 100);
  assert.match(getRoute(), /start=9&end=17/);
  get("viewport").dispatchEvent(new Event("scroll"));
  browser.dispatchEvent(new Event("pagehide"));
  assert.equal(calls.some(call => call.url.endsWith("/reading-position")), false);
  await get("prev").onclick();
  browser.dispatchEvent(new Event("pagehide"));
  await nextTurn();
  assert.match(getRoute(), /page=1$/);
  const position = calls.find(call => call.url.endsWith("/reading-position"));
  assert.equal(position.opts.keepalive, true);
  assert.equal(JSON.parse(position.opts.body).page, 1);
});

test("the local server's saved position wins across a new browser origin", async () => {
  const {get,calls,browser,paper} = await mount("", {
    paper:{reading_position:{sourceHash:"verified",page:2,zoom:1.4,scroll:.5}}
  });
  assert.equal(get("pageNo").value, 2);
  assert.equal(get("fit").textContent, "140%");
  assert.equal(get("viewport").scrollTop, 300);
  get("viewport").scrollTop = 450;
  get("viewport").dispatchEvent(new Event("scroll"));
  browser.dispatchEvent(new Event("pagehide"));
  await nextTurn();
  assert.equal(calls.filter(call => call.url.endsWith("/reading-position")).length, 1);
  assert.deepEqual(paper.reading_position, {sourceHash:"verified",page:2,zoom:1.4,scroll:.75});
});

test("saving a paper note refreshes the annotation revision and leaves its draft intact", async () => {
  const {get,calls} = await mount();
  get("annotations").children[0].children[0].children
    .find(button => button.textContent === "编辑").dispatchEvent(new Event("click"));
  await nextTurn();
  get("comment").value = "annotation draft";
  get("notes").value="note draft";
  get("notes").oninput();
  await get("saveNotes").onclick();
  assert.equal(get("comment").value, "annotation draft");
  await get("saveSelection").onclick();
  const write = calls.find(call => call.opts.method === "PUT" && call.url.includes("/annotations/"));
  assert.match(write.url, /revision=2$/);
  assert.equal(JSON.parse(write.opts.body).note, "annotation draft");
  await get("reloadAnnotations").onclick();
  assert.equal(get("comment").value, "annotation draft");
});

test("a source verification failure never submits the handoff", async () => {
  const {get,memory,getDestination} = await mount("", {invalidQuote:true});
  get("annotations").children[0].children[0].children
    .find(button => button.textContent === "入会").dispatchEvent(new Event("click"));
  await nextTurn();
  await get("handoffForm").onsubmit({preventDefault() {}});
  assert.equal(getDestination(), undefined);
  assert.equal(memory.size, 0);
  assert.match(get("message").textContent, /quote mismatch/);
});


test("Inspector command focuses the reader's active sidebar tab", async () => {
  const {get,browser,railActions} = await mount();
  get("annTab").onclick();
  const inspect = () => new CustomEvent("scistation:command", {detail:"inspector",cancelable:true});
  assert.equal(browser.dispatchEvent(inspect()), false);
  assert.equal(get("annTab").focused, true);
  get("notesTab").onclick();
  assert.equal(browser.dispatchEvent(inspect()), false);
  assert.equal(get("notesTab").focused, true);
  assert.deepEqual(railActions.at(-1), ["show","inspector"]);
});

test("reader details open explicitly and closing them preserves the unsaved note", async () => {
  const {get,calls,railActions} = await mount();
  assert.equal(get("reader-inspector").hidden, true);
  assert.deepEqual(railActions, []);
  get("reader-inspect").onclick();
  assert.deepEqual(railActions.at(-1), ["toggle","inspector"]);
  assert.equal(get("annTab").focused, true);
  get("notesTab").onclick();
  get("notes").value = "unsaved reader draft";
  get("notes").oninput();
  get("reader-close").onclick();
  assert.deepEqual(railActions.at(-1), ["close"]);
  assert.equal(get("reader-inspector").hidden, true);
  assert.equal(get("notes").value, "unsaved reader draft");
  assert.equal(calls.some(call => call.opts.method === "PUT"), false);
  get("reader-inspect").onclick();
  assert.equal(get("notesTab").focused, true);
  get("reader-pin").onclick();
  assert.deepEqual(railActions.at(-1), ["pin"]);
});

test("reader consolidates headers to two rows with semantic warning tokens and single primary action", () => {
  const css = readFileSync(join(__dirname, "../../web/static/reader.css"), "utf8");
  assert.equal(html.includes('class="reader-header"'), false);
  assert.equal(html.includes('class="titlebar"'), false);
  assert.match(html, /\{\{define "breadcrumb"\}\}[\s\S]*id="home"[\s\S]*id="title"[\s\S]*id="byline"/);
  const toolbar = html.slice(html.indexOf('<div class="toolbar"'), html.indexOf('<div id="findBar"'));
  assert.match(toolbar, /id="handoff" class="button primary"/);
  assert.equal((toolbar.match(/class="button primary"/g) || []).length, 1);
  assert.match(toolbar, /id="readerMoreMenu"[\s\S]*id="citation"[\s\S]*id="exportMarkdown"[\s\S]*id="bib"[\s\S]*id="original"/);
  assert.match(css, /#sourceNotice,\s*#graphCitation[\s\S]*var\(--warning-soft\)[\s\S]*var\(--warning\)/);
  assert.equal(css.includes("#f5df9a"), false);
  assert.equal(css.includes("#3d3118"), false);
});

test("reader More menu supports arrow-key navigation, Escape restore, and native command parity", async () => {
  const {get,calls,dispatchedCommands,getActiveElement} = await mount("", {nativeWorkspace: true});
  const moreBtn = get("readerMoreButton");
  const menu = get("readerMoreMenu");
  assert.equal(menu.hidden, true);
  assert.equal(moreBtn.getAttribute("aria-expanded"), "false");

  const key = (target, k) => {
    const ev = new Event("keydown", {cancelable: true});
    ev.key = k;
    target.dispatchEvent(ev);
  };

  key(moreBtn, "ArrowDown");
  assert.equal(menu.hidden, false);
  assert.equal(moreBtn.getAttribute("aria-expanded"), "true");
  assert.equal(getActiveElement(), get("citation"));

  key(menu, "ArrowDown");
  assert.equal(getActiveElement(), get("exportMarkdown"));
  key(menu, "End");
  assert.equal(getActiveElement(), get("original"));
  key(menu, "ArrowDown");
  assert.equal(getActiveElement(), get("citation"));
  key(menu, "Escape");
  assert.equal(menu.hidden, true);
  assert.equal(moreBtn.getAttribute("aria-expanded"), "false");
  assert.equal(getActiveElement(), moreBtn);

  // Command parity: BibTeX and Open original dispatch native command IDs.
  get("bib").click();
  assert.deepEqual(dispatchedCommands, ["bibtex"]);
  get("original").click();
  await nextTurn();
  assert.deepEqual(dispatchedCommands, ["bibtex", "externalPDF"]);
  assert.ok(calls.some(c => c.url.endsWith("/native-file") && c.opts.method === "POST"));
});

test("a non-PDFKit build shows the local original and keeps library return", async () => {
  const {get, calls} = await mount("&page=2", {
    pages: {renderer: "browser", pages: 0, textLayer: false, ocr: false, search: false, annotations: false}
  });
  assert.equal(get("home").href, "/research?view=papers&project=project");
  assert.equal(get("viewport").children.find(child => child.className === "browser-pdf").hidden, false);
  assert.equal(get("viewport").children.find(child => child.className === "browser-pdf").getAttribute("referrerpolicy"), "no-referrer");
  assert.equal(get("viewport").children.find(child => child.className === "browser-pdf").src, "/api/research/papers/P1/pdf#page=2&zoom=page-width");
  assert.equal(get("viewport").dataset.browserPdf, "1");
  assert.equal(get("pageSurface").hidden, true);
  assert.equal(calls.some(call => /\/pages\/[0-9]/.test(call.url)), false);
  assert.match(get("pageStatus").textContent, /浏览器内置阅读器/);
  assert.match(get("pageStatus").textContent, /不会上传/);
  get("prev").onclick();
  assert.equal(get("viewport").children.find(child => child.className === "browser-pdf").src, "/api/research/papers/P1/pdf#page=1&zoom=page-width");
  assert.match(get("home").href, /\/research\?view=papers/);
  get("regionButton").onclick();
  assert.match(get("message").textContent, /区域批注需要 macOS PDFKit/);
  get("findButton").onclick();
  assert.match(get("message").textContent, /全文查找和高亮需要 macOS PDFKit/);
  const exportEvent = new Event("click", {cancelable: true});
  get("exportMarkdown").dispatchEvent(exportEvent);
  assert.equal(exportEvent.defaultPrevented, true);
  assert.match(get("message").textContent, /Markdown 导出需要 macOS PDFKit/);
  assert.equal(calls.some(call => call.url.includes("http://") || call.url.includes("https://")), false);
});
