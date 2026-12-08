"use strict";
const assert=require("node:assert/strict");
const {mkdir,mkdtemp,realpath,rm,writeFile}=require("node:fs/promises");
const path=require("node:path");
const {tmpdir}=require("node:os");
const {chromium}=require("playwright");
const {listen,closeServer,localGateway,enableExternalMagpieFixture,fixtureHome,launch,sourcePDF}=require("../macos/workstation-workflow-smoke.cjs");

async function main(binary) {
  const base=await mkdtemp(path.join(await realpath(tmpdir()),"sci-shell-layout-"));
  const templateTitle = "Fixture research brief";
  const gateway=await localGateway({responseFor({prompt}) {
    if (!prompt.startsWith('{"surface":')) return;
    const interview = JSON.parse(prompt);
    if (!Array.isArray(interview.conversation)) return;
    return interview.conversation.length === 1 ? {message:"Who will read the brief?"}
      : {message:"Review the proposed template.", draft:{title:templateTitle, description:"", system:"", body:"Prepare an evidence-based brief."}};
  }});
  let host,browser,page;
  try {
    const spec=path.join(base,"Smoke.app","Contents","Resources","sci-station.agent.js");
    await mkdir(path.dirname(spec),{recursive:true}); await writeFile(spec,"// Offline registration fixture.\n");
    const fixtureEnvironment=await fixtureHome(base,gateway.port,spec);
    const dataDir = path.join(base, "root");
    await enableExternalMagpieFixture(dataDir, gateway.port);
    const probe=await listen(),port=probe.address().port;await closeServer(probe);
    const startHost=()=>launch(binary,port,dataDir,fixtureEnvironment,"serve");
    host=await startHost();
    const api=host.request;
    const a=await api("/api/research/projects","POST",{name:"Solar fixture"},201);
    const b=await api("/api/research/projects","POST",{name:"Independent fixture"},201);
    const moduleRoute="/api/research/modules?project="+b.id;
    const moduleConfig=await api(moduleRoute);
    await api(moduleRoute,"PATCH",{revision:moduleConfig.revision,action:"set",id:"ai-lab",enabled:false},200);
    const upload=new FormData(),quote="Capture grows with cross section.";
    upload.append("metadata",JSON.stringify({title:"Shared fixture paper",project_ids:[a.id]}));
    upload.append("file",new Blob([sourcePDF()],{type:"application/pdf"}),"fixture.pdf");
    const paper=await api("/api/research/papers","POST",upload,201);
    const task=await api("/api/research/projects/"+a.id+"/tasks","POST",{title:"Check fixture timing",status:"open",dueDate:"2026-02-10",description:"Compare the observation windows."},201);
    const note=await api("/api/research/projects/"+a.id+"/notes","POST",{title:"Fixture observation",body:"Compare the two fixture spectra.",tags:["fixture"]},201);
    await api("/api/research/projects/"+a.id+"/notes","POST",{
      title:"Synthetic overview", body:"**Fixture formula:** $E=mc^2$", tags:["project_brief"]
    },201);
    browser=await chromium.launch({headless:true,executablePath:process.env.SCI_STATION_SMOKE_CHROME});
    page=await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900}});
    page.setDefaultTimeout(10000);
    const errors=[];page.on("pageerror",error=>errors.push(error.message));
    const url=host.origin+"/research?project="+a.id;
    const mode=value=>page.waitForFunction(mode=>document.body.dataset.railMode===mode,value);
    const goto=async path=>{
      await page.goto(host.origin+path);
      await page.locator('#main[aria-busy="false"]').waitFor();
      await page.locator("body[data-rail-mode]").waitFor({state:"attached"});
    };
    async function capture(name){
      if(process.env.SCI_STATION_SHELL_SCREENSHOTS){
        await page.screenshot({path:path.join(process.env.SCI_STATION_SHELL_SCREENSHOTS,name+".png")});
      }
    }
    await goto("/research");
    const mathAsset="/static/research-vendor/katex.min.js";
    const runAsset="/static/modules/lab/lab-run.js";
    const readReviewAsset="/static/modules/shared/model-read-review.js";
    const effortAsset="/static/modules/shared/model-effort.js";
    const requestedAssets=()=>page.evaluate(()=>performance.getEntriesByType("resource")
      .map(entry=>new URL(entry.name).pathname));
    async function assertRailAssetsDeferred(pickerOpened = false) {
      const requested=await requestedAssets();
      for(const asset of [mathAsset,runAsset,readReviewAsset,...(pickerOpened ? [] : [effortAsset])]) {
        assert.ok(!requested.includes(asset), "Unexpected early request for " + asset);
      }
    }
    await assertRailAssetsDeferred();
    await page.route("**"+mathAsset,route=>route.abort(),{times:1});
    const failedMath=page.waitForEvent("requestfailed",request=>request.url().endsWith(mathAsset));
    await goto("/research?project="+a.id);
    await failedMath;
    const brief=page.locator(".dashboard-brief");
    assert.equal(await brief.locator("strong").textContent(),"Fixture formula:");
    assert.match(await brief.textContent(),/\$E=mc\^2\$/);
    const refreshResearch=()=>page.evaluate(async ()=>{
      const {SciResearch}=await import("/static/modules/research/workspace.js");
      await SciResearch.refresh();
    });
    await refreshResearch();
    await brief.locator(".katex").waitFor();
    await refreshResearch();
    await brief.locator(".katex").waitFor();
    assert.equal(await page.locator('script[src$="'+mathAsset+'"]').count(),1);
    assert.equal(await page.locator('link[href*="katex.min.css"]').count(),1);

    const width=async selector=>(await page.locator(selector).boundingBox()).width;
    const readerInspector=page.locator("#reader-inspector");
    for(const readerWidth of [900,1440]){
      await page.setViewportSize({width:readerWidth,height:900});
      await page.goto(host.origin+"/reader");
      await page.locator("#empty").filter({hasText:/未选择论文|Open a paper/}).waitFor();
      await page.locator("#shell-assist:enabled").waitFor();
      await mode("hidden");
      assert.ok(await readerInspector.isHidden());
      assert.equal(await width(".viewer"),await width(".layout"));
      const viewerWidth=await width(".viewer");
      await page.locator("#reader-inspect").click();
      await mode("inspector");await readerInspector.waitFor();
      assert.equal(await page.locator("#reader-inspect").getAttribute("aria-expanded"),"true");
      assert.equal(await page.locator(":focus").getAttribute("id"),"annTab");
      if(readerWidth===900)assert.equal(await width(".viewer"),viewerWidth);
      else assert.ok(await width(".viewer")<=viewerWidth-360);
      if(readerWidth===900){
        await page.locator("#reader-pin").click();
        await page.locator('#reader-pin[aria-pressed="true"]').waitFor();
        await page.reload();
        await mode("inspector");await readerInspector.waitFor();
      }
      await page.locator("#reader-close").click();
      await mode("hidden");
      await page.locator('#reader-pin[aria-pressed="false"]').waitFor({state:"attached"});
      assert.equal(await page.locator(":focus").getAttribute("id"),"reader-inspect");
      await page.goto(host.origin+"/reader?paper="+paper.id);
      await page.locator("#title").filter({hasText:paper.title}).waitFor();
      await mode("hidden");
      assert.ok(await readerInspector.isHidden());
      await page.locator("#reader-inspect").click();
      await mode("inspector");await readerInspector.waitFor();
      await page.locator("#notesTab").click();
      const savedNote=await page.locator("#notes").inputValue();
      await page.locator("#notes").fill("A draft survives hiding the reader panel.");
      await page.locator("#reader-close").click();
      await mode("hidden");
      assert.equal(await page.locator(":focus").getAttribute("id"),"reader-inspect");
      await page.keyboard.press("Control+i");
      await mode("inspector");
      assert.equal(await page.locator(":focus").getAttribute("id"),"notesTab");
      assert.equal(await page.locator("#notes").inputValue(),"A draft survives hiding the reader panel.");
      await page.locator("#notes").fill(savedNote);
      await page.locator("#reader-close").click();
      await mode("hidden");
    }
    for(const view of ["overview","papers","tasks"]){
      await goto("/research?view="+view);
      await mode("hidden");
      assert.equal(await page.locator("#context-rail").isVisible(),false);
    }
    const projectRow=id=>page.locator('[data-row-project="'+id+'"]');
    const projectLink=id=>projectRow(id).locator('[data-row-part="link"]');
    const modulesFor=id=>projectRow(id).locator(".project-modules");
    const treeSection = page.locator("#workspace-projects");
    const globalNavigation = page.locator("#workspace-sidebar [data-workspace-nav]");
    const projects = globalNavigation.locator("[data-section=projects]");
    const projectsToggle = page.locator("#btn-toggle-my-projects");
    const onlyAI = globalNavigation.locator('[href^="/lab"],[href^="/studio"]');
    await goto("/research");
    await projects.waitFor();
    assert.deepEqual(await globalNavigation.locator("[data-section]").evaluateAll(links =>
      links.map(link => link.dataset.section)), ["home", "projects", "library", "lab"]);
    assert.equal(await treeSection.locator("#workspace-all-projects").count(), 0);
    assert.equal(await onlyAI.count(), 1);
    assert.equal(await onlyAI.getAttribute("data-section"), "lab");
    await projectsToggle.click();
    await projectLink(a.id).waitFor({state:"hidden"});
    assert.equal(await projectsToggle.getAttribute("aria-expanded"), "false");
    await projectsToggle.click();
    await projectLink(a.id).waitFor();
    const y = (await treeSection.boundingBox()).y;
    await projects.click();
    await page.waitForURL("**/research?view=projects");
    await projects.and(page.locator('[aria-current="page"]')).waitFor();
    await page.locator("#view-projects").waitFor();
    assert.equal((await treeSection.boundingBox()).y, y);
    await page.goto(host.origin + "/tools?tab=discover");
    await page.locator(".tools-navigation").waitFor();
    assert.equal((await treeSection.boundingBox()).y, y);
    assert.ok(await treeSection.evaluate(tree => tree.getBoundingClientRect().bottom <=
      document.querySelector(".tools-navigation").getBoundingClientRect().top + 1));

    const edit=page.locator("#project-editor");
    const rowMenu=page.locator("#project-row-menu");
    const focusedRow=async(id,part)=>{
      await page.waitForFunction(([id,part])=>document.activeElement?.closest("[data-row-project]")?.dataset.rowProject===id &&
        document.activeElement.dataset.rowPart===part,[id,part]);
    };
    await goto("/research?project="+a.id);
    await modulesFor(a.id).locator('[data-tab-key="papers"]').waitFor();
    await projectLink(b.id).click({button:"right"});
    await rowMenu.waitFor();await capture("sidebar-project-menu");await page.keyboard.press("Escape");await focusedRow(b.id,"link");
    await projectLink(b.id).press("Shift+F10");
    await rowMenu.getByRole("menuitem",{name:/编辑项目信息|Edit project info/}).click();
    await edit.locator('[name="name"]:enabled').waitFor();
    assert.equal(await edit.locator('[name="name"]').inputValue(),b.name);
    await edit.locator('[name="name"]').fill("Discard this draft");
    await page.keyboard.press("Escape");await focusedRow(b.id,"link");
    assert.equal((await api("/api/research/projects/"+b.id)).name,b.name);
    await projectRow(b.id).locator(".project-fold").click();
    await modulesFor(b.id).locator('[data-tab-key="papers"]').waitFor();
    const foldA=projectRow(a.id).locator(".project-fold");
    await foldA.click();await modulesFor(a.id).waitFor({state:"hidden"});
    assert.equal(new URL(page.url()).searchParams.get("project"),a.id);
    await modulesFor(b.id).locator('[data-tab-key="papers"]').waitFor();
    await page.reload();await projectLink(a.id).waitFor();await modulesFor(a.id).waitFor({state:"hidden"});
    await projectLink(a.id).press("ArrowRight");await modulesFor(a.id).waitFor();
    await projectLink(b.id).press("ArrowLeft");await modulesFor(b.id).waitFor({state:"hidden"});
    await page.goto(host.origin+"/lab?project="+a.id);
    await projectLink(b.id).waitFor();await modulesFor(b.id).waitFor({state:"hidden"});
    await projectLink(b.id).press("ArrowRight");await modulesFor(b.id).waitFor();
    await modulesFor(a.id).locator('[data-tab-key="lab"][aria-current="page"]').waitFor();
    assert.equal(await modulesFor(a.id).locator('[data-tab-key="meetings"]').count(),0);
    assert.equal(await modulesFor(b.id).locator('[data-tab-key="lab"]').count(),0);
    await page.setViewportSize({width:760,height:620});
    await page.locator("#workspace-nav-toggle").click();await projectLink(b.id).waitFor();
    await projectRow(b.id).locator(".project-more").click();
    await rowMenu.getByRole("menuitem",{name:/编辑项目信息|Edit project info/}).click();
    await page.waitForFunction(id=>document.querySelector('#project-editor [name="name"]').value===id,b.name);
    const formBounds=await edit.boundingBox(),saveBounds=await edit.locator("[type=submit]").boundingBox();
    assert.ok(saveBounds.y>=formBounds.y && saveBounds.y+saveBounds.height<=formBounds.y+formBounds.height);
    await capture("sidebar-edit-inactive-compact");
    await edit.locator('[name="name"]').fill("Independent renamed fixture");
    await edit.locator('[type="submit"]').click();
    await edit.waitFor({state:"hidden"});await focusedRow(b.id,"more");
    assert.equal(new URL(page.url()).pathname,"/lab");
    assert.equal(new URL(page.url()).searchParams.get("project"),a.id);
    assert.equal((await api("/api/research/projects/"+a.id)).name,a.name);
    assert.equal((await api("/api/research/projects/"+b.id)).name,"Independent renamed fixture");
    await projectLink(b.id).getByText("Independent renamed fixture").waitFor();
    await modulesFor(b.id).locator('[data-tab-key="papers"]').click();
    await page.locator("#paper-query").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("project"),b.id);
    await page.setViewportSize({width:1440,height:900});
    await goto("/research?view=tasks");
    const taskDetails=page.locator('[data-inspect-object="task"][data-id="'+task.id+'"]');
    await taskDetails.click();
    await mode("inspector");
    await taskDetails.click();
    await mode("hidden");
    await taskDetails.click();
    await mode("inspector");
    await page.locator("#rail-inspect").getByText(task.description).waitFor();
    await page.locator("#rail-inspect").getByRole("button",{name:/打开任务|Open task/}).click();
    await page.locator('#modal input[name="title"]').waitFor();
    await page.locator("#modal-close").click();
    await goto("/research?view=notes&project="+a.id);
    await mode("hidden");
    await page.locator('[data-inspect-object="note"][data-id="'+note.id+'"]').click();
    await page.locator("#rail-inspect").getByText(note.body).waitFor();
    await page.locator("#rail-inspect").getByRole("button",{name:/打开知识笔记|Open Wiki page/}).click();
    await page.locator("#note-preview").getByText(note.body).waitFor();
    await page.locator("#modal-close").click();
    await goto("/research?project="+a.id);
    await mode("hidden");
    await page.locator('#workspace-sidebar #project-modules [data-tab-key="papers"]').waitFor();
    assert.equal(await page.locator("#shell-inspect").count(),0);
    assert.equal(await page.locator("#workarea #project-modules").count(),0);
    const whole=await width(".workspace-region");
    await page.locator("#main").focus();
    await page.keyboard.press("Control+i");
    await mode("inspector");
    assert.ok(await width(".workspace-region")<=whole-360);
    const divider=page.locator("#shell-divider");
    await divider.focus();await divider.press("ArrowLeft");
    await page.waitForFunction(()=>document.querySelector("#shell-divider").getAttribute("aria-valuenow")==="376");
    const tabs=page.locator("#project-modules");
    const tree=page.locator("#projectnav"),toggle=page.locator("#workspace-nav-toggle");
    const sidebar=page.locator("#workspace-sidebar"),collapse=sidebar.locator("#btn-sidebar-collapse");
    assert.equal(await tree.locator("a[data-project]").count(),2);
    assert.equal(await tree.locator("a[data-project][aria-current]").getAttribute("data-project"),a.id);
    assert.equal(await tabs.evaluate(node=>node.parentElement.querySelector("[data-project]")?.dataset.project),a.id);
    await tabs.locator('[data-tab-key="notes"]').dragTo(tabs.locator('[data-tab-key="papers"]'));
    await tabs.locator('a:nth-of-type(2)[data-tab-key="notes"]').waitFor();
    assert.equal(await tabs.locator("a").first().getAttribute("data-tab-key"),"overview");
    await tabs.locator('[data-tab-key="notes"]').press("Alt+ArrowDown");
    await tabs.locator('a:nth-of-type(2)[data-tab-key="papers"]').waitFor();
    assert.equal(await page.locator(":focus").getAttribute("data-tab-key"),"notes");
    const withTree=await width("#workarea");
    assert.equal(await width("#workspace-sidebar"),232);
    await collapse.click();
    await page.mouse.move(800,350);
    await tree.waitFor({state:"hidden"});
    assert.equal(await width("#workspace-sidebar"),52);
    assert.ok(Math.abs(await width("#workarea") - withTree - 180) <= 1);
    await projects.waitFor();
    await toggle.waitFor({state:"hidden"});
    await page.reload();
    await page.locator('#shell-divider[aria-valuenow="376"]').waitFor({state:"attached"});
    await collapse.and(page.locator('[aria-expanded="false"]')).waitFor();
    await mode("hidden");
    await collapse.click();
    await tree.locator('[data-project="'+a.id+'"]').waitFor();
    for(const compactWidth of [760,900,999]){
      await page.setViewportSize({width:compactWidth,height:620});
      await tree.waitFor({state:"hidden"});
      await page.waitForFunction(()=>document.getElementById("workspace-nav-toggle").getAttribute("aria-expanded")==="false");
      assert.equal(await width("#workarea"),compactWidth);
      await toggle.click();
      await tree.locator('[data-project][aria-current]').waitFor();
      assert.equal(await toggle.getAttribute("aria-expanded"),"true");
      assert.equal(await toggle.isHidden(),true);
      assert.equal(await page.locator("#workspace-nav-scrim").isVisible(),true);
      if(compactWidth===900)await capture("compact-projects");
      assert.equal(await width("#workarea"),compactWidth);
      await page.keyboard.press("Escape");
      await tree.waitFor({state:"hidden"});
      assert.equal(await page.locator(":focus").getAttribute("id"),"workspace-nav-toggle");
    }
    for(const dismiss of ["#btn-sidebar-collapse","#workspace-nav-scrim"]){
      await toggle.click();
      await page.locator(dismiss).click(dismiss.endsWith("scrim") ? {position:{x:page.viewportSize().width-8,y:8}} : {});
      await tree.waitFor({state:"hidden"});
      assert.equal(await toggle.getAttribute("aria-expanded"),"false");
      assert.equal(await page.locator(":focus").getAttribute("id"),"workspace-nav-toggle");
    }
    await toggle.click();
    await tree.locator('[data-project="'+b.id+'"]').click();
    await page.getByRole("heading",{name:"Independent renamed fixture",exact:true}).waitFor();
    await tree.waitFor({state:"hidden"});
    await goto("/research?project="+a.id);
    await page.setViewportSize({width:1000,height:700});
    await tree.waitFor();
    await page.setViewportSize({width:1440,height:900});
    await tabs.locator('[data-tab-key="papers"]').click();
    await mode("hidden");
    const checkbox=page.locator('[data-library-selection="'+paper.id+'"]');
    await capture("library");
    await checkbox.check();
    await mode("hidden");
    assert.equal(await width(".workspace-region"),whole);
    assert.ok(await page.locator("#context-rail").isHidden());
    await capture("selected-paper");
    await checkbox.uncheck();
    await mode("hidden");
    assert.equal(await width(".workspace-region"),whole);
    const paperDetails=page.locator('[data-inspect-object="paper"][data-id="'+paper.id+'"]');
    await paperDetails.click();
    await mode("inspector");
    await page.locator("#rail-context").filter({hasText:paper.title}).waitFor();
    await page.locator("#rail-close").click();
    await mode("hidden");
    assert.equal(await page.locator(":focus").getAttribute("data-id"),paper.id);
    await checkbox.check();
    await mode("hidden");
    assert.equal(await width(".workspace-region"),whole);
    await paperDetails.click();
    await mode("inspector");
    await page.locator("#rail-inspect a[href*='/reader']").click();
    await mode("hidden");
    await page.locator("#reader-inspect").click();
    await readerInspector.waitFor();
    assert.ok(await page.locator("#context-rail").isHidden());
    await page.locator("#textLayer span").first().waitFor();
    await page.locator("#pageNo").fill("2");await page.locator("#pageNo").press("Tab");
    await page.waitForFunction(q=>document.querySelector("#textLayer").textContent.includes(q),quote);
    const source=await api("/api/research/papers/"+paper.id+"/pages/2"),start=source.text.indexOf(quote),end=start+quote.length;
    assert.ok(start>=0);
    const first=source.words.findIndex(w=>w.start<=start && start<w.end),last=source.words.findIndex(w=>w.start<end && end<=w.end);
    await page.evaluate(([first,last,from,to])=>{
      const layer=document.querySelector("#textLayer"),spans=layer.querySelectorAll("span"),range=document.createRange();
      range.setStart(spans[first].firstChild,from);range.setEnd(spans[last].firstChild,to);
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
      layer.dispatchEvent(new KeyboardEvent("keyup",{bubbles:true,key:"Shift"}));
    },[first,last,start-source.words[first].start,end-source.words[last].start]);
    await page.locator("#selectedText").filter({hasText:quote}).waitFor();
    await page.locator("#shell-assist").click();
    await page.locator('[aria-controls="rail-files-popover"]').click();
    await page.locator("#rail-excerpt").filter({hasText:quote}).waitFor();
    await page.keyboard.press("Escape");
    await page.waitForFunction(()=>!!document.querySelector("#rail-model")?.value);
    assert.equal(await page.locator("#rail-model").inputValue(),"external-magpie/fixture/first");
    await page.locator("#rail-prompt").fill("Explain this fixture's scope without changing any files.");
    await page.locator("#rail-close").click();
    await mode("hidden");
    assert.equal(await page.locator(":focus").getAttribute("id"),"shell-assist");
    await page.locator("#shell-assist").click();
    await mode("ai");
    assert.equal(await page.locator("#rail-prompt").inputValue(),"Explain this fixture's scope without changing any files.");
    await page.locator('[aria-controls="rail-files-popover"]').click();
    await page.locator("#rail-excerpt").filter({hasText:quote}).waitFor();
    await page.keyboard.press("Escape");
    await assertRailAssetsDeferred(true);
    // Retry the failed run module in the same reader without losing the question.
    await page.route("**"+runAsset,route=>route.abort(),{times:1});
    await page.locator("#rail-send").click();
    await page.locator("#rail-status").filter({hasText:/请重试|try again/i}).waitFor();
    assert.equal(await page.locator("#rail-prompt").inputValue(),"Explain this fixture's scope without changing any files.");
    await page.locator("#rail-send").click();
    await page.locator("#rail-transcript").getByText(/first seat traced/i).waitFor({timeout:25000});
    const railAssets=await requestedAssets();
    assert.ok(railAssets.includes(runAsset));
    assert.ok(railAssets.includes(readReviewAsset));
    const id=await page.evaluate(project => localStorage.getItem("sci.shell.conversation."+project),a.id);
    assert.ok(id);
    const room=await api("/api/studio/sessions/"+id);
    assert.equal(room.project_id,a.id);assert.equal(room.seats.length,1);
    assert.equal(room.materials.length,1);assert.ok(room.materials[0].excerpt.includes(quote));
    assert.ok(room.materials[0].excerpt.includes(paper.file_sha256));
    assert.ok(!room.materials[0].excerpt.includes("Unselected context"));
    if(process.env.SCI_STATION_SMOKE_SCREENSHOT)await page.screenshot({path:process.env.SCI_STATION_SMOKE_SCREENSHOT});
    for (const [width, height] of [[1380, 900], [900, 620]]) {
      await page.setViewportSize({width, height});
      const toolbar = page.locator("#rail-ai .composer-toolbar");
      const boxes = await toolbar.locator(":scope > button").evaluateAll(buttons => buttons.map(button => {
        const {left, right, top, bottom} = button.getBoundingClientRect();
        return {left, right, top, bottom};
      }));
      assert.equal(boxes.length, 5);
      assert.ok(boxes.every(box => box.top < boxes[0].bottom && box.bottom > boxes[0].top));
      assert.ok(boxes.every((box, index) => box.right > box.left && (!index || box.left >= boxes[index-1].right)));
      const bounds = await toolbar.boundingBox();
      assert.ok(boxes[4].right <= bounds.x + bounds.width + 1);
      for (const trigger of await toolbar.locator("[aria-controls]").all()) {
        await trigger.click();
        const panel = page.locator("#" + await trigger.getAttribute("aria-controls"));
        const popover = await panel.boundingBox();
        assert.ok(popover && popover.y >= 0 && popover.y + popover.height <= boxes[0].top + 1);
        assert.ok(popover.x >= 0 && popover.x + popover.width <= width + 1);
        await page.keyboard.press("Escape");
        assert.ok(await panel.isHidden());
      }
      await capture("rail-composer-" + width);
    }
    const expandDraft = "Keep this draft when moving to Chat.";
    await page.locator("#rail-prompt").fill(expandDraft);
    await page.locator("#context-rail-expand").click();
    await page.waitForURL(url=>url.pathname === "/lab" && url.searchParams.get("run") === id);
    await page.locator("#lab-reply").waitFor();
    await page.waitForFunction(draft => document.querySelector("#lab-reply").value === draft, expandDraft);
    assert.equal(new URL(page.url()).searchParams.get("project"),a.id);
    await page.getByText(/first seat traced/i).waitFor();
    assert.equal(await page.locator("#context-rail").isVisible(),false);
    assert.equal(await page.locator("#shell-assist").isVisible(),false);

    // Revisiting research restores access to the thread through the local AI action.
    await goto("/research?project="+a.id);
    await mode("hidden");
    await page.locator("#shell-assist").click();
    await page.locator("#rail-transcript").getByText(/first seat traced/i).waitFor();
    await page.goto(host.origin+"/research?project="+b.id);
    await page.waitForFunction(()=>document.body.dataset.railMode==="hidden" && !!document.querySelector("#project-modules a"));
    assert.equal(await page.locator("#shell-assist").isVisible(), false);
    assert.equal(await page.locator("#context-rail").isVisible(), false);
    await page.goto(host.origin+"/research?project="+a.id);
    await mode("hidden");
    await page.locator("#shell-assist").click();
    await mode("ai");
    await page.setViewportSize({width:900,height:700});
    await page.locator("#context-rail").waitFor();
    await page.locator("#projectnav").waitFor({state:"hidden"});
    assert.equal(await width(".workspace-region"),900);
    await page.setViewportSize({width:1440,height:900});
    await page.locator("#context-rail").waitFor();await page.locator("#projectnav").waitFor();
    await host.close();host=await startHost();await page.goto(url);
    await mode("hidden");
    await page.locator("#shell-assist").click();
    await page.locator("#rail-transcript").getByText(/first seat traced/i).waitFor({timeout:25000});
    assert.equal((await host.request("/api/research/interface/layout")).width,376);
    await page.locator("#rail-close").click();await mode("hidden");
    await page.locator("#new-project").click();
    await edit.locator('[name="name"]').fill("Disposable editor lifecycle");
    await edit.locator('[type="submit"]').click();
    await edit.waitFor({state:"hidden"});
    const created=(await api("/api/research/projects")).find(p=>p.name==="Disposable editor lifecycle");
    assert.ok(created?.id);
    await projectLink(created.id).click({button:"right"});
    await rowMenu.getByRole("menuitem",{name:/编辑项目信息|Edit project info/}).click();
    await edit.locator('[name="name"]:enabled').waitFor();
    await edit.locator(".project-directory-settings summary").click();
    page.once("dialog",d=>d.accept());
    await edit.locator("[data-archive]").click();
    await edit.waitFor({state:"hidden"});
    assert.ok((await api("/api/research/projects?archived=1")).some(p=>p.id===created.id));
    assert.equal((await api("/api/research/projects")).length,2);
    for (const [id, available] of [[a.id, true], [b.id, false]]) {
      const response = page.waitForResponse(r => r.url().endsWith("/api/research/modules?project="+id) && r.ok());
      await page.goto(host.origin+"/studio?project="+id);
      await response;
      const chat = page.locator("#workspace-ai-modes [data-ai-mode=single]");
      if (available) {
        await chat.waitFor();
        await page.waitForFunction(id => document.querySelector("[data-ai-mode=single]")?.getAttribute("href") === "/lab?project="+id, id);
      } else {
        assert.equal(new URL(page.url()).pathname, "/research");
        assert.equal(new URL(page.url()).searchParams.get("project"), id);
        assert.equal(await chat.count(), 0);
      }
    }
    const archive = {id:"00000000000000000000000000000abc", title:"旧格式科研讨论", topic:"原始议题",
      project:path.join(base,"previous-directory"), seats:["codex"], status:"ready",
      rounds:[{number:1,note:"请检查第一轮记录",turns:[{seat:"codex",status:"done",model:"fixture",text:"从旧会话保存的发言读取数据。"}]}]};
    await writeFile(path.join(base,"root","studio",archive.id+".json"), JSON.stringify(archive));
    for (const [width,height] of [[1440,900],[900,620]]) {
      await page.setViewportSize({width,height});
      await page.goto(host.origin+"/studio");
      const conversations = page.locator("#workspace-session-sidebar");
      assert.equal(await conversations.isHidden(), true);
      await page.locator("#workspace-session-toggle").click();
      await page.locator("#new-session:enabled").waitFor();
      assert.equal(await page.locator("#history-open-"+archive.id).count(), 0);
      await page.locator("#workspace-session-close").click();
      await conversations.waitFor({state: "hidden"});
      await page.goto(host.origin+"/studio?session="+archive.id);
      await page.locator('body[data-workspace-surface="session-transcript"]').waitFor();
      await page.getByRole("heading",{name:archive.title}).waitFor();
      await page.getByText(archive.rounds[0].turns[0].text,{exact:true}).waitFor();
      assert.equal(await page.locator("#run-form,#shell-assist,#studio-mode-import").count(),0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
      const downloaded = page.waitForEvent("download");
      await page.getByRole("link",{name:"导出 Markdown"}).click();
      const download = await downloaded;
      assert.equal(download.suggestedFilename(),"meeting-"+archive.id+".md");
      const chunks = [];
      for await (const chunk of await download.createReadStream()) chunks.push(chunk);
      assert.ok(Buffer.concat(chunks).toString().includes(archive.rounds[0].turns[0].text));
      await capture("archive-"+width);
      await page.getByRole("link",{name:"返回圆桌"}).click();
      await page.locator("#create-form").waitFor();
    }
    await page.goto(host.origin+"/prompts");
    const assist = page.locator("#btn-ai-assist-prompts:enabled");
    await assist.waitFor();
    const catalogRoute = "**/api/studio/models";
    await page.route(catalogRoute, route => route.fulfill({json:{models:[]}}));
    await assist.click();
    await page.locator("#rail-model-cue").waitFor();
    assert.ok(await page.locator("#rail-send").isDisabled());
    await page.locator("#context-rail-model-trigger").click();
    assert.equal(await page.locator("#rail-model-empty a:visible").getAttribute("href"),"/settings?section=models");
    await page.locator("#rail-close").click();
    await page.unroute(catalogRoute);
    await assist.click();
    await page.locator("#rail-context").filter({hasText:/提示词管理|Prompt management/}).waitFor();
    assert.match(await page.locator("#rail-prompt").inputValue(),/角色约束|role constraints/);
    await page.locator("#rail-send:enabled").click();
    await page.locator("#rail-transcript .assistant").getByText("Who will read the brief?").waitFor();
    await page.locator("#rail-prompt").fill("The lab group. Please draft it.");
    await page.locator("#rail-send:enabled").click();
    await page.locator("#rail-author-review").click();
    await page.locator("#prompt-patch-review[open]").waitFor();
    await page.locator("#prompt-patch-apply").click();
    await mode("hidden");
    await page.reload();
    await page.locator("#prompt-template-list").getByText(templateTitle).waitFor();
    assert.deepEqual(errors,[]);assert.deepEqual(gateway.errors,[]);
    console.log("Shell inspector, reader inspector, project tree, width, tab order, narrow layout, scoped single-seat AI and restart passed.");
  }catch(err){
    if(page)console.error("Shell state",await page.evaluate(()=>({
      path:location.pathname,mode:document.body.dataset.railMode,status:document.querySelector("#rail-status")?.textContent,
      selected:document.querySelector("#selectedText")?.textContent,railQuote:document.querySelector("#rail-excerpt")?.textContent,page:document.querySelector("#pageNo")?.value,pageStatus:document.querySelector("#pageStatus")?.textContent,words:document.querySelector("#textLayer")?.textContent.slice(0,120),model:document.querySelector("#rail-model")?.value,modules:document.querySelector("#project-modules")?.textContent
    })).catch(()=>null));
    throw err;
  }finally{
    await browser?.close();await host?.close();await closeServer(gateway.server);await rm(base,{recursive:true,force:true});
  }
}
main(process.argv[2]).catch(err=>{console.error(err);process.exitCode=1;});
