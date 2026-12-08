import { retryableImport } from "../shared/assets.js";
import { SciStationNav } from "./workspace-nav.js";
import { SciShellLayout } from "./shell-navigation.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { adaptPlatformCopy } from "../shared/platform.js";
import { SciStationModules } from "../shared/research-modules.js";
import { researchWorkspace } from "./research-workspace.js";
import { loadMarkdown, SciMarkdown } from "../shared/scientific-markdown.js";

let meetingContext, readerContext;

export function registerMeetingContext(getMeeting) {
  meetingContext = getMeeting;
}

export function registerReaderContext(getSelection) {
  readerContext = getSelection;
}

const loadRunTools = retryableImport(suffix => import("../lab/lab-run.js" + suffix));
const loadReadReview = retryableImport(suffix => import("../shared/model-read-review.js" + suffix));

const loadCatalogTools = retryableImport(suffix => import("../shared/model-catalog.js" + suffix));
const loadEffort = retryableImport(suffix => import("../shared/model-effort.js" + suffix));

export let SciContextRail;

export function initializeContextRail() {
  const layout=SciShellLayout;
  const node=id=>document.getElementById(id);
  const {text} = SciStationI18n;
  const req=layout.request;
  let runTools, markdown, readReview;
  async function loadRun() {
    const surface = document.body.dataset.workspaceSurface;
    const rendersMarkdown = ["research", "studio", "lab", "science-tools"].includes(surface);
    const [runs, review] = await Promise.all([
      loadRunTools(),
      loadReadReview(),
      rendersMarkdown ? loadMarkdown({deferMath: surface === "research"}) : null
    ]);
    runTools = runs.SciLabRun;
    readReview = review.SciStationReadReview;
    markdown = rendersMarkdown ? SciMarkdown : null;
    return runTools;
  }
  const reader=()=>document.body.dataset.workspaceSurface==="reader";
  const narrow=matchMedia("(max-width:999px)");
  let selectedObject=null, requestedMode=null, requestedRoute="", returnFocus=null;
  const projectRecords=new Map();
  let context, draftContext, key="", generation=0, room=null, busy=false, models=[], poll=0;
  let catalogScope="", moduleEnabled=false, runLookup="";
  let sourceRequest, author, activePopover, expanding = false;
  let effortTools, catalogLoaded = false, catalogRequest = 0;
  const modelTrigger = node("context-rail-model-trigger");
  const expandButton = node("context-rail-expand");
  const popoverButtons = Array.from(document.querySelectorAll("#rail-ai .composer-toolbar [aria-controls]"));

  function closePopover(focus = false) {
    if (!activePopover) return;
    const trigger = activePopover;
    activePopover = null;
    node(trigger.getAttribute("aria-controls")).hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (focus) trigger.focus();
  }
  function openPopover(trigger) {
    const wasOpen = activePopover === trigger;
    closePopover();
    if (wasOpen) return;
    const panel = node(trigger.getAttribute("aria-controls"));
    panel.hidden = false;
    panel.style.setProperty("--popover-offset", trigger.offsetLeft + "px");
    trigger.setAttribute("aria-expanded", "true");
    activePopover = trigger;
    const first = Array.from(panel.querySelectorAll("a, select:enabled, button:enabled"))
      .find(control => !control.closest("[hidden]"));
    first?.focus();
  }
  for (const trigger of popoverButtons) trigger.onclick = () => openPopover(trigger);
  document.addEventListener("pointerdown", event => {
    if (activePopover && !event.target.closest(".composer-popover, #rail-ai [aria-controls]")) closePopover();
  });
  document.addEventListener("focusin", event => {
    if (activePopover && !event.target.closest(".composer-popover, #rail-ai [aria-controls]")) closePopover();
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && activePopover) {
      event.preventDefault();
      event.stopPropagation();
      closePopover(true);
    }
  }, true);
  const projectOf=c=>({id:c.project,global:!c.project,conversationGeneration:c.projectGeneration});
  const storage={
    get(key){try{return sessionStorage.getItem(key);}catch{return null;}},
    set(key,value){try{if(value)sessionStorage.setItem(key,value);else sessionStorage.removeItem(key);}catch{}}
  };
  const paperSelection=()=>researchWorkspace?.library?.selectedPapers?.() || [];
  const selectionKey=papers=>papers.map(p=>p.id).sort().join("\u0000");
  function panelRoute() {
    const url=new URL(location.href);
    // A page or evidence anchor changes position within the same reader task.
    return reader() ? JSON.stringify([url.pathname,url.searchParams.get("project") || "",url.searchParams.get("paper") || ""]) : url.href;
  }
  function contextOf() {
    const url=new URL(location.href), params=url.searchParams;
    const meeting=document.body.dataset.workspaceSurface==="studio" ? meetingContext?.() || null : null;
    const project=meeting?.project || params.get("project") || "";
    const research=researchWorkspace?.state;
    const matchesProject=(research?.project?.id || "")===project;
    const data=matchesProject && !research?.loading && !research?.loadError ? research:null;
    const view=params.get("view") || "overview";
    if(selectedObject?.route!==url.href)selectedObject=null;
    const selection=view==="papers" && data?.view==="papers" ? paperSelection() : [];
    if(selectedObject?.paper && selectedObject.selection!==selectionKey(selection))selectedObject=null;
    const inspectedPaper=data?.papers?.find(p=>p.id===selectedObject?.paper && (!project || p.project_ids?.includes(project)));
    const paper=reader()?readerContext?.():inspectedPaper || (selection.length===1?selection[0]:null);
    const note=data?.notes?.find(n=>n.id===(selectedObject ? selectedObject.note : params.get("note")));
    const task=data?.tasks?.find(t=>t.id===(selectedObject ? selectedObject.task : params.get("task")));
    const title=(!inspectedPaper && selection.length>1 ? text("已选 "+selection.length+" 篇文献",selection.length+" papers selected") : "") || paper?.title || note?.title || task?.title || meeting?.title || document.getElementById("ai-session-title")?.textContent ||
      (data?.project && view==="overview" ? data.project.name : document.title.split(" · ")[0]);
    const noteExcerpt=note ? Array.from((note.body || "").replace(/\r\n?/g,"\n")).slice(0,1000).join("").trim() : "";
    const meetingExcerpt=meeting?.topic ? Array.from(meeting.topic.replace(/\r\n?/g,"\n")).slice(0,1000).join("").trim() : "";
    const facts=paper ? [
      [text("作者","Authors"),paper.authors?.join(", ")],[text("年份","Year"),paper.year],["DOI",paper.doi],["arXiv",paper.arxiv],
      [text("阅读状态","Reading status"),researchWorkspace?.statusLabel[paper.status] || paper.status]
    ] : task ? [
      [text("状态","Status"),researchWorkspace.statusLabel[task.status] || task.status],
      [text("截止时间","Due"),[task.dueDate,task.dueTime].filter(Boolean).join(" ")],
      [text("标签","Tags"),task.tags?.join(", ")],
      [text("说明","Description"),task.description]
    ] : note ? [
      [text("目录","Folder"),note.namespace],
      [text("标签","Tags"),note.tags?.join(", ")],
      [text("别名","Aliases"),note.aliases?.join(", ")]
    ] : meeting ? [
      [text("讨论模式","Mode"),meeting.mode],
      [text("文件权限","File access"),meeting.access],
      [text("状态","Status"),meeting.status],
      [text("席位","Seats"),meeting.seats?.join("、")]
    ] : [];
    const item=data?.project || projectRecords.get(project)?.item;
    return {project,projectGeneration:project ? item ? item.conversationGeneration || 0 : null : 0,
      projectName:item?.name || "",facts:facts.filter(([,value])=>Boolean(value)), path:url.pathname,view, paper:paper?.id || "",
      visiblePaperIds:project && data?.view==="papers" ? researchWorkspace.library?.visiblePaperIds?.() : undefined,
      note:note?.id || "",task:task?.id || "",meeting:meeting?.id || params.get("session") || "", title:title || "",
      page:paper?.page || 0, quote:paper?.quote || noteExcerpt || meetingExcerpt, citation:paper?.citation || null};
  }
  function draftKey(c){
    if(c.projectGeneration===null)return "";
    const scope=[c.project,c.path,c.view,c.paper,c.note,c.task,c.meeting];
    if(c.projectGeneration)scope.push(c.projectGeneration);
    return "sci.shell.draft."+JSON.stringify(scope);
  }
  function sourceContextKey(c) {
    return JSON.stringify([location.href, c.project, c.projectGeneration, c.paper, c.note, c.task, c.meeting,
      c.title, c.page, c.quote, c.citation, c.visiblePaperIds]);
  }
  function setRoom(next) {
    if (room?.id !== next?.id) sourceRequest?.controller.abort();
    room = next;
  }
  function roomPointer(c,id){
    const key="sci.shell.conversation."+c.project+(c.projectGeneration ? ":"+c.projectGeneration : "");
    try{
      if(id===undefined)return localStorage.getItem(key);
      if(id)localStorage.setItem(key,id);else localStorage.removeItem(key);
    } catch{}
  }
  function rememberDraft(){
    if(key && !author)storage.set(key,node("rail-prompt").value ? JSON.stringify({value:node("rail-prompt").value,context:draftContext || context}):"");
  }
  function status(message,retry=false){node("rail-status").textContent=message || "";node("rail-retry").hidden=!retry;}
  function button(label,action) {
    const btn=document.createElement("button");btn.type="button";btn.textContent=label;
    btn.className="button secondary small";
    btn.onclick=()=>Promise.resolve().then(action).catch(e=>status(e.message));
    return btn;
  }
  function anchor(label,href){const a=document.createElement("a");a.className="button secondary small";a.textContent=label;a.href=href;return a;}
  function routeLink(c,id){return SciStationNav.route("/research",{project:c.project,view:id});}
  function mode(){
    const state=layout.state;
    const url = new URL(location.href);
    if (!state || expanding || SciStationNav.aiMode?.(url) || (SciStationNav.isSettings?.(url) && !author)) return "hidden";
    const active = requestedMode || (state.panelPinned && state.mode === "inspector" ? state.mode : "hidden");
    return active === "ai" && !SciStationNav.aiAvailable(context?.project) ? "hidden" : active;
  }
  function loadProject(id) {
    if(projectRecords.has(id)) return;
    const lookup={};
    projectRecords.set(id,lookup);
    req("/api/research/projects/"+encodeURIComponent(id)).then(item=>{
      const version=item?.conversationGeneration ?? 0;
      if(item?.id!==id || !Number.isSafeInteger(version) || version<0) throw Error("Invalid project record");
      lookup.item=item;
    }).catch(()=>{lookup.failed=true;}).finally(()=>{
      if(context?.project===id && projectRecords.get(id)===lookup)update();
    });
  }
  function update() {
    const next=contextOf(), nextKey=draftKey(next);
    const route=panelRoute();
    if(requestedRoute!==route){
      endAuthor();requestedMode=null;requestedRoute=route;returnFocus=null;
    }
    if(next.projectGeneration===null)loadProject(next.project);
    const changedScope=context?.project!==next.project || context.projectGeneration!==next.projectGeneration;
    if(nextKey!==key && !author){
      rememberDraft(); key=nextKey;draftContext=null;node("rail-prompt").value="";
      try{const old=key && JSON.parse(storage.get(key));if(old?.context?.project===next.project){node("rail-prompt").value=old.value;draftContext={...old.context,projectGeneration:next.projectGeneration};}}catch{}
    }
    context=next;
    if(changedScope){generation++;clearTimeout(poll);room=null;busy=false;runLookup="";catalogScope="";moduleEnabled=false;catalogLoaded=false;status("");}
    const active=mode(), nativeInspector=reader() && active==="inspector";
    if(sourceRequest && (active!=="ai" || sourceRequest.contextKey!==sourceContextKey(next))) sourceRequest.controller.abort();
    const {body}=document, rail=node("context-rail"), divider=node("shell-divider");
    if (active !== "ai") closePopover();
    expandButton.hidden = active !== "ai";
    body.dataset.railMode=active;
    rail.hidden=active==="hidden" || nativeInspector;
    divider.hidden=active==="hidden" || narrow.matches;
    const lower=active==="ai"?240:200, upper=active==="ai"?640:560;
    const width=Math.min(upper,Math.max(lower,layout.state?.width || 360));
    body.style.setProperty("--shell-panel-width",width+"px");
    divider.setAttribute("aria-valuemin",String(lower));divider.setAttribute("aria-valuemax",String(upper));divider.setAttribute("aria-valuenow",String(width));
    node("shell-assist").setAttribute("aria-pressed",String(active==="ai"));
    node("shell-assist").hidden = !SciStationNav.aiAvailable(next.project);
    node("shell-assist").disabled = !layout.state || node("shell-assist").hidden;
    const pinned=Boolean(layout.state?.panelPinned);
    for(const id of ["reader-pin"]){
      const pin=node(id);if(!pin)continue;
      pin.hidden=active==="hidden";
      pin.setAttribute("aria-pressed",String(pinned));
      pin.setAttribute("aria-label",pinned?text("取消固定侧栏","Unpin panel"):text("固定侧栏","Pin panel"));
      pin.title=pin.getAttribute("aria-label");
    }
    if(reader()){
      node("reader-inspector").hidden=!nativeInspector;
      node("reader-inspect").disabled=!layout.state;
      node("reader-inspect").setAttribute("aria-expanded",String(nativeInspector));
    }
    for(const detail of document.querySelectorAll("[data-inspect-object]")){
      detail.setAttribute("aria-pressed",String(active==="inspector" && context[detail.dataset.inspectObject]===detail.dataset.id));
    }
    node("rail-title").textContent=active==="ai"?"AI":text("详情","Details");
    node("rail-context").textContent=author ? text("提示词管理", "Prompt management") : [context.projectName || context.project,context.title,context.page?text("第 "+context.page+" 页","Page "+context.page):""].filter(Boolean).join(" · ");
    node("rail-inspect").hidden=active!=="inspector";
    node("rail-ai").hidden=active!=="ai";
    if(active==="inspector" && !nativeInspector)drawInspector();
    if(active==="ai"){
      drawAI();
      if(next.projectGeneration===null) {
        const failed=projectRecords.get(next.project)?.failed;
        status(failed ? text("无法读取项目信息。","Could not load the project.") : text("正在读取项目信息…","Loading project…"),failed);
      } else loadScope();
    }
  }
  function drawInspector() {
    const c=context, items=[];
    if(c.facts.length){
      const facts=document.createElement("dl");
      for(const [label,value] of c.facts){const term=document.createElement("dt"),detail=document.createElement("dd");term.textContent=label;detail.textContent=value;facts.append(term,detail);}
      items.push(facts);
    }
    if(c.paper) {
      items.push(anchor(text("打开阅读器","Open reader"),SciStationNav.route("/reader",{project:c.project,paper:c.paper})));
      items.push(button(text("文献元数据","Paper metadata"),()=>researchWorkspace.formAction("edit-paper",c.paper)));
    } else if(c.note) {
      if(c.quote){
        const preview=document.createElement("p");
        preview.className="rail-note-preview";
        preview.textContent=c.quote.replace(/^---\n[\s\S]*?\n---(?:\n|$)/,"").trim().slice(0,320);
        if(preview.textContent)items.push(preview);
      }
      items.push(button(text("打开知识笔记","Open Wiki page"),()=>researchWorkspace.formAction("read-note",c.note)));
    } else if(c.task) {
      items.push(button(text("打开任务","Open task"),()=>researchWorkspace.formAction("edit-task",c.task)));
    }
    if(SciStationNav.aiAvailable(c.project))items.push(button(text("询问当前视图","Ask about this view"),()=>showMode("ai")));
    if(!c.paper && !c.note && !c.task){
      items.push(button(text("刷新当前视图","Refresh view"),()=>researchWorkspace?.refresh?.() ?? location.reload()));
      if(c.project)items.push(anchor(text("项目概览","Project overview"),routeLink(c,"overview")));
      if(c.path==="/research" && (c.view==="projects" || c.project))items.push(button(text("新建项目","New project"),()=>SciStationNav.command("newProject")));
      if(c.view==="tasks")items.push(anchor(text("全部任务","All tasks"),"/research?view=tasks"));
      if(document.body.dataset.nativeWorkspace !== undefined)items.push(button(adaptPlatformCopy(text("在 Finder 中显示工作区","Reveal Workspace in Finder"), SciStationI18n.language),()=>SciStationNav.command("revealWorkspace")));
    }
    node("rail-inspect").replaceChildren(...items);
  }
  function bubble(role, message) {
    const element = document.createElement(role === "user" ? "p" : "article");
    element.className = "chat-bubble " + role;
    if (role === "assistant" && markdown) markdown.render(element, message);
    else element.textContent = message;
    return element;
  }
  function renderTurns(turns) {
    const scroller = node("rail-conversation");
    const follow = scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 24;
    node("rail-transcript").replaceChildren(...turns);
    if (follow) scroller.scrollTop = scroller.scrollHeight;
  }
  function drawAI() {
    const c=draftContext || context;
    const hint=node("rail-excerpt");hint.hidden=!c.quote;hint.textContent=c.quote;
    const quick=[
      [text("提问","Ask"),text("请基于当前视图回答我的问题。","Answer my question about this view.")],
      [text("解释","Explain"),text("请解释所选内容并指出关键点。","Explain the selection and identify its key points.")],
      [text("总结","Summarize"),text("请总结所选内容。","Summarize the selection.")],
      [text("起草待办","Draft task"),text("请依据所选内容起草待办，供我审阅。","Draft a task from the selection for review.")]
    ];
    node("rail-actions").replaceChildren(...quick.map(([label,prompt],i)=>{
      const b=button(label,()=>{
        draftContext={...context};
        node("rail-prompt").value=prompt;rememberDraft();drawAI();node("rail-prompt").focus();
        if(i===1 && node("rail-model").value && !busy)return send();
      });
      b.disabled=busy || c.projectGeneration===null || (i>0 && !context.quote);return b;
    }));
    node("rail-actions").hidden = Boolean(author);
    node("rail-prompt").disabled=c.projectGeneration===null;
    const member = !author && room?.members?.[0];
    const modelId = member?.model || node("rail-model").value;
    const model = models.find(item => item.id === modelId);
    const effort = member?.effort || node("rail-effort").value;
    const empty = catalogLoaded && !models.length;
    const caption = [model?.label || modelId, effort].filter(Boolean).join(" · ");
    modelTrigger.textContent = empty ? text("未配置模型", "No models configured") : caption || text("模型", "Model");
    modelTrigger.title = modelTrigger.textContent;
    node("rail-model-empty").hidden = node("rail-model-cue").hidden = !empty;
    node("rail-context-info").textContent = author ? text("提示词管理", "Prompt management")
      : [c.title, c.page && text(`第 ${c.page} 页`, `Page ${c.page}`),
        c.citation && text("已引用当前选段", "Current selection cited")].filter(Boolean).join(" · ");
    const hasObject = context.quote || context.paper || context.note || context.task || context.meeting;
    node("rail-file-context").textContent = hasObject ? context.title : text("当前没有选中的资料", "No material selected");
    node("rail-attach").disabled = Boolean(author) || !hasObject || busy;
    node("rail-plugins-link").href = SciStationNav.route("/settings", {section:"extensions", project:c.project});
    expandButton.disabled = busy || c.projectGeneration === null || !catalogLoaded;
    node("rail-send").disabled=busy || !moduleEnabled || !catalogLoaded || !model || c.projectGeneration===null ||
      Boolean(!author && room && (!["ready","partial"].includes(room.status) || room.lab_thread?.archived_at));
    node("rail-new").hidden=Boolean(author) || !room;node("rail-new").disabled=busy;
    node("rail-stop").hidden=Boolean(author) || room?.status!=="running";
    node("rail-model").disabled=Boolean(!author && room) || busy || empty;
    node("rail-effort").disabled=node("rail-model").disabled;
    if (author) {
      renderTurns(author.turns.map(({role, message}) => bubble(role, message)));
      node("rail-read-review").hidden = true;
      return;
    }
    const turns=[];
    if(room?.topic) turns.push(bubble("user", room.topic));
    for(const round of room?.rounds || []) {
      if(round.note) turns.push(bubble("user", round.note));
      for(const turn of round.turns || []){
        if(!turn.text && !turn.error)continue;
        const block=document.createElement("article");
        block.className = "chat-bubble assistant";
        const h=document.createElement("strong");h.textContent=turn.model_label || turn.model || "AI";
        const answer=document.createElement("div");
        if(markdown && turn.text)markdown.render(answer,turn.text,{cache:turn.status!=="running"});
        else answer.textContent=turn.error || turn.text;
        block.append(h,answer);
        const cited=new Set(Array.from((turn.text || "").matchAll(/\[(S[1-9][0-9]*)\]/g),m=>m[1]));
        for(const [index,material] of (room.materials || []).entries()) {
          if((material.added_round || 0)>round.number || !cited.has("S"+(index+1))) continue;
          const source=runTools.recordedSource(material,c.project,index);
          if(source)block.append(anchor(source.id+" · "+source.title+" · "+source.label,source.href));
        }
        turns.push(block);
      }
    }
    readReview?.update(node("rail-read-review"), room);
    renderTurns(turns);
  }
  async function loadScope() {
    const c=context, project=c.project,id=project || "@global",ticket=generation;
    if(c.projectGeneration===null)return;
    if(catalogScope===id)return;
    catalogScope=id;
    const serial = ++catalogRequest;
    try {
      const config=await SciStationModules.load(project);
      if(ticket!==generation || serial !== catalogRequest)return;
      moduleEnabled=SciStationModules.isEnabled(config,"ai-lab");
      if(!moduleEnabled){status(text("AI 实验室模块已停用。","AI Lab is disabled."));drawAI();return;}
      const saved = !author && roomPointer(c);
      if (saved && room?.id !== saved) await readRoom(saved, ticket);
      const [catalog, catalogTools, effortModule] = await Promise.all([
        req("/api/studio/models"), loadCatalogTools(), loadEffort()
      ]);
      if (ticket !== generation || serial !== catalogRequest) return;
      effortTools = effortModule.SciModelEffort;
      models = catalog.models || [];
      const input = node("rail-model");
      const preferred = room?.members?.[0]?.model || input.value;
      input.replaceChildren(...catalogTools.modelOptions(models));
      input.value = [preferred, catalog.default_model, models[0]?.id].find(id => models.some(m => m.id === id)) || "";
      effortOptions(room?.members?.[0]?.effort || node("rail-effort").value);
      catalogLoaded = true;
      drawAI();
    } catch(err){if(ticket===generation && serial === catalogRequest){status(err.message,true);catalogScope="";}}
  }
  function effortOptions(preferred = "auto") {
    const options = effortTools.available(models.find(m => m.id === node("rail-model").value));
    node("rail-effort").replaceChildren(...options.map(value => new Option(effortTools.label(value), value)));
    node("rail-effort").value = options.includes(preferred) ? preferred : options[0] || "";
  }
  async function readRoom(id,ticket) {
    runLookup=id;
    let snapshot;
    try{snapshot=await req("/api/studio/sessions/"+encodeURIComponent(id));}
    catch(error){if(error.status===404 && ticket===generation){roomPointer(context,"");setRoom(null);drawAI();return;}throw error;}
    if(ticket!==generation || runLookup!==id)return;
    const runs=await loadRun();
    if(ticket!==generation || runLookup!==id)return;
    if(!runs.ownsRun(snapshot,projectOf(context))){
      roomPointer(context,"");runLookup="";setRoom(null);
      status(text("已清除不属于当前项目的会话位置。","Cleared a conversation pointer belonging to another project."));drawAI();return;
    }
    if (!markdown && snapshot.rounds?.some(round => round.turns?.some(turn => turn.text))) {
      await loadMarkdown({deferMath: true});
      if (ticket !== generation || runLookup !== id) return;
      markdown = SciMarkdown;
    }
    setRoom(snapshot);drawAI();
    clearTimeout(poll);
    if(room.status==="running")poll=setTimeout(()=>readRoom(id,ticket).catch(err=>{if(ticket===generation)status(err.message);}),1000);
  }
  async function send() {
    const c=draftContext || context, prompt=node("rail-prompt").value.trim(), ticket=generation, submittedKey=key;
    if (!prompt || node("rail-send").disabled || mode() !== "ai") return;
    closePopover();
    if (author) return sendAuthor(author, prompt);
    if(!prompt || busy || !moduleEnabled || !SciStationNav.aiAvailable(c.project) || c.project!==context.project ||
        c.projectGeneration!==context.projectGeneration || room && (!["ready","partial"].includes(room.status) || room.lab_thread?.archived_at))return;
    const model=node("rail-model").value, effort=node("rail-effort").value;
    if(!room && (!model || !effort))return;
    const controller=new AbortController(), {signal}=controller;
    const request={controller,contextKey:sourceContextKey(context)};
    sourceRequest=request;
    const current=()=>!signal.aborted && ticket===generation;
    const trigger=document.activeElement?.closest("#rail-ai") ? document.activeElement : node("rail-send");
    busy=true;status("");drawAI();
    try {
      const runs=await loadRun();
      if(!current())return;
      const project=projectOf(c);
      let citation=c.citation;
      if(c.note && c.quote && c.project) {
        const preview=await req("/api/research/lab/sources/preview","POST",{projectId:c.project,location:{kind:"note",id:c.note}},signal);
        if(!current())return;
        const offset=preview.text.indexOf(c.quote);
        if(offset<0)throw Error(text("笔记已更新，请重新选择摘录。","The note changed. Select its excerpt again."));
        citation={kind:"note",id:c.note,hash:preview.hash,quote:c.quote,offset:Array.from(preview.text.slice(0,offset)).length};
      }
      if(c.project && c.paper && c.quote && !citation)throw Error(text("无法核对选段位置，请在阅读器中重新选择。","Select the passage again to verify its location."));
      const citations=c.project && citation ? [citation]:[];
      const prepared=await runs.prepareQuestionSources(req,project,"",prompt,citations,{
        currentPaper:c.paper || runs.paperFromRun(room,c.project),
        visiblePaperIds:c.visiblePaperIds,
        signal, trigger, focusFallback:()=>[node("rail-prompt"),node("shell-assist")]
      });
      if(!prepared || !current())return;
      const message=[prompt,c.title,c.page?text("第 "+c.page+" 页","Page "+c.page):"",c.quote && !citations.length?c.quote:""].filter(Boolean).join("\n\n");
      let run=room;
      const followUp=Boolean(run);
      if(!run){
        run=await runs.createSingle(req,project,message,{model,effort},"review",prepared || []);
        if(!current())return;
        roomPointer(c,run.id);
        room=run;
      }
      const started=await runs.advance(req,run,followUp?message:"",followUp?prepared || []:[]);
      if(ticket!==generation)return;
      room=started;
      if(key===submittedKey && node("rail-prompt").value.trim()===prompt){node("rail-prompt").value="";draftContext=null;rememberDraft();}
      else if(key!==submittedKey)storage.set(submittedKey,"");
      await readRoom(run.id,ticket);
    } catch(err){if(current())status(err.message);}
    finally{
      if(sourceRequest===request)sourceRequest=null;
      if(ticket===generation){busy=false;drawAI();}
    }
  }
  function openPromptAuthor({trigger, initialPrompt, send, onClose}) {
    if (author || context.path !== "/prompts" || !layout.state || !SciStationNav.aiAvailable(context.project)) return null;
    const session = {send, onClose, turns: []};
    author = session;
    draftContext = null;
    node("rail-prompt").value = initialPrompt;
    showMode("ai", trigger);
    node("rail-prompt").focus();
    return {
      close() { if (author === session) closePanel(); },
      setAction(label, action) {
        if (author !== session) return;
        const review = node("rail-author-review");
        review.textContent = label || "";
        review.hidden = !label;
        review.onclick = label ? () => action(review) : null;
      }
    };
  }
  function endAuthor() {
    if (!author) return;
    author.onClose();
    author = null;
    busy = false;
    node("rail-author-review").hidden = true;
    node("rail-author-review").onclick = null;
    node("rail-prompt").value = "";
    draftContext = null;
    status("");
  }
  async function sendAuthor(session, message) {
    const input = node("rail-prompt");
    const choice = {model: node("rail-model").value, effort: node("rail-effort").value};
    busy = true;
    status("");
    session.turns.push({role: "user", message});
    drawAI();
    try {
      const reply = await session.send(message, choice);
      if (session !== author) return;
      session.turns.push({role: "assistant", message: reply});
      if (input.value.trim() === message) input.value = "";
      // Plain text remains readable while the Markdown assets initialize.
      if (!markdown) {
        await loadMarkdown({deferMath: true}).then(() => { markdown = SciMarkdown; }).catch(() => {});
      }
    } catch (error) {
      if (session !== author) return;
      session.turns.pop();
      status(error.message);
    } finally {
      if (session === author) {
        busy = false;
        drawAI();
        input.focus();
      }
    }
  }
  const chatDraftLimit = 2500;
  function trimChatDraft(value) {
    const dialog = document.createElement("dialog");
    const label = document.createElement("label");
    label.className = "dialog-body";
    const title = text("缩短要转入对话的草稿", "Shorten the draft to transfer");
    dialog.setAttribute("aria-label", title);
    const editor = document.createElement("textarea");
    editor.rows = 10;
    editor.value = value;
    label.append(title, editor);
    const count = document.createElement("output");
    const footer = document.createElement("footer");
    footer.className = "dialog-footer";
    const cancel = button(text("取消", "Cancel"), () => dialog.close());
    const confirm = button(text("转入对话", "Transfer to Chat"), () => dialog.close("transfer"));
    editor.oninput = () => {
      const length = Array.from(editor.value).length;
      count.textContent = text(`${length} / ${chatDraftLimit} 字符`, `${length} / ${chatDraftLimit} characters`);
      confirm.disabled = length > chatDraftLimit;
    };
    editor.oninput();
    footer.append(count, cancel, confirm);
    dialog.append(label, footer);
    document.body.append(dialog);
    return new Promise(resolve => {
      dialog.addEventListener("close", () => {
        dialog.remove();
        resolve(dialog.returnValue === "transfer" ? editor.value : null);
      }, {once: true});
      dialog.showModal();
      editor.focus();
    });
  }

  async function expandToChat() {
    if (expanding || expandButton.disabled || mode() !== "ai") return;
    const c = context, thread = author ? "" : room?.id || "";
    const draft = node("rail-prompt").value;
    const interview = author?.turns.map(({role, message}) =>
      (role === "user" ? text("用户", "User") : "AI") + " · " + message) || [];
    const addition = [...interview, draft].filter(Boolean).join("\n\n");
    const target = new URL(SciStationNav.modeURL("single", c.project), location.href);
    // An explicit empty run opens the new-chat draft even when Chat remembers a previous thread.
    target.searchParams.set("run", thread);
    const origin = panelRoute(), ticket = generation;
    const current = () => origin === panelRoute() && ticket === generation;
    expanding = true;
    update();
    try {
      if (addition) {
        const {SciLabRun: runs} = await loadRunTools();
        const path = runs.draftURL(projectOf(c), thread);
        const saved = await req(path);
        if (!current()) return;
        if (saved.text !== addition) {
          let text = [saved.text, addition].filter(Boolean).join("\n\n");
          if (Array.from(text).length > chatDraftLimit) {
            text = await trimChatDraft(text);
            if (text === null || !current()) return;
          }
          await req(path, "PUT", {revision: saved.revision, text});
        }
      }
      if (!current()) return;
      await closePanel();
      location.assign(target.href);
    } catch (error) {
      status(error.message);
    } finally {
      expanding = false;
      update();
      if (mode() === "ai") node("rail-prompt").focus();
    }
  }
  function showMode(next,trigger=document.activeElement){
    const url = new URL(location.href);
    if(!layout.state || SciStationNav.aiMode?.(url) || (SciStationNav.isSettings?.(url) && !author))return;
    if(next === "ai" && !SciStationNav.aiAvailable(context?.project))return;
    const previous=mode();
    if(next!=="hidden" && trigger && !trigger.closest?.("#context-rail,#reader-inspector"))returnFocus=trigger;
    requestedRoute=panelRoute();
    requestedMode=next;
    if(next==="hidden"){
      rememberDraft();
      endAuthor();
    }
    if(next==="ai" && previous!=="ai"){catalogScope="";catalogLoaded=false;}
    update();
    if(next==="hidden" && previous!=="hidden"){
      const fallback=reader() && previous==="inspector"?node("reader-inspect"):node("shell-assist");
      (returnFocus?.isConnected?returnFocus:fallback)?.focus();
    }
    if(layout.state.panelPinned && (layout.state.mode!==next || next==="hidden")){
      return layout.save({mode:next,panelPinned:next==="inspector"}).catch(()=>{});
    }
  }
  function toggle(next,trigger){return showMode(mode()===next ? "hidden" : next,trigger);}
  function closePanel(){return showMode("hidden");}
  function selectObject(kind,id,open=false){
    const close=open && mode()==="inspector" && context?.[kind]===id;
    selectedObject={route:location.href,[kind]:id,selection:selectionKey(paperSelection())};
    update();
    if(open){
      const trigger=Array.from(document.querySelectorAll("[data-inspect-object]")).find(el=>el.dataset.inspectObject===kind && el.dataset.id===id);
      return showMode(close?"hidden":"inspector",trigger);
    }
  }
  node("shell-assist").onclick=event=>toggle("ai",event?.currentTarget || node("shell-assist"));
  function pinPanel(){
    if(!layout.state || mode()!=="inspector")return;
    requestedMode=mode();
    return layout.save({mode:requestedMode,panelPinned:!layout.state.panelPinned}).catch(()=>{});
  }
  expandButton.onclick = expandToChat;
  node("rail-options").onclick = () => openPopover(modelTrigger);
  node("rail-attach").onclick = () => {
    draftContext = {...context};
    rememberDraft();
    closePopover();
    drawAI();
    node("rail-prompt").focus();
  };
  node("rail-close").onclick=closePanel;
  node("rail-prompt").oninput=()=>{if(!draftContext)draftContext={...context};rememberDraft();};
  node("rail-prompt").onkeydown=e=>{if(e.key==="Enter" && (e.metaKey || e.ctrlKey)){e.preventDefault();send();}};
  node("rail-effort").onchange=drawAI;
  node("rail-model").onchange=()=>{effortOptions();drawAI();};
  node("rail-send").onclick=send;
  node("rail-retry").onclick=()=>{
    if(context.projectGeneration===null) {
      projectRecords.delete(context.project);
      update();
    } else {catalogScope="";status("");loadScope();}
  };
  node("rail-new").onclick=()=>{closePopover();clearTimeout(poll);runLookup="";setRoom(null);roomPointer(context,"");status("");drawAI();node("rail-prompt").focus();};
  node("rail-stop").onclick=async()=>{
    if(!room || busy)return;
    const id=room.id,ticket=generation;
    try{await req("/api/studio/sessions/"+encodeURIComponent(id)+"/cancel","POST",{});await readRoom(id,ticket);}
    catch(err){if(ticket===generation)status(err.message);}
  };
  const divider=node("shell-divider");
  const clamp=value=>Math.round(Math.max(Number(divider.getAttribute("aria-valuemin")),Math.min(Number(divider.getAttribute("aria-valuemax")),value)));
  function commitWidth(value){layout.save({width:clamp(value)}).catch(()=>{});}
  divider.onpointerdown=e=>{if(e.button!==0)return;divider.setPointerCapture(e.pointerId);};
  divider.onpointermove=e=>{if(divider.hasPointerCapture(e.pointerId))document.body.style.setProperty("--shell-panel-width",clamp(innerWidth-e.clientX)+"px");};
  divider.onpointerup=e=>{if(divider.hasPointerCapture(e.pointerId)){divider.releasePointerCapture(e.pointerId);commitWidth(innerWidth-e.clientX);}};
  divider.onkeydown=e=>{if(!["ArrowLeft","ArrowRight"].includes(e.key))return;e.preventDefault();commitWidth(Number(divider.getAttribute("aria-valuenow"))+(e.key==="ArrowLeft"?16:-16));};
  window.addEventListener("scistation:command",e=>{
    if(e.detail!=="inspector")return;
    if(reader())return;
    if(context?.view==="papers")return;
    e.preventDefault();toggle("inspector");
  });
  SciContextRail={openPromptAuthor,update,selectObject,show:showMode,toggle,close:closePanel,pin:pinPanel};
  window.addEventListener("sci:project-conversations-reset",({detail})=>{
    projectRecords.delete(detail.id);
    if(context?.project!==detail.id)return;
    sourceRequest?.controller.abort();
    endAuthor();
    generation++;clearTimeout(poll);room=null;busy=false;moduleEnabled=false;catalogLoaded=false;catalogScope="";
    key="";draftContext=null;node("rail-prompt").value="";
  });
  window.addEventListener("pagehide",()=>sourceRequest?.controller.abort());
  narrow.addEventListener("change",update);
  window.addEventListener("sci:shell-layout",update);window.addEventListener("sci:language",update);
  update();
  new MutationObserver(update).observe(document.querySelector("title"), {childList:true});
  return SciContextRail;
}
