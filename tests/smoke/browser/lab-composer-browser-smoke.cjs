"use strict";
const assert = require("node:assert/strict");
const {mkdir, mkdtemp, rm, writeFile} = require("node:fs/promises");
const path = require("node:path");
const {tmpdir} = require("node:os");
const {chromium} = require("playwright");
const {listen, closeServer, enableExternalMagpieFixture, fixtureHome, launch} = require("../macos/workstation-workflow-smoke.cjs");

async function main(binary) {
  const base = await mkdtemp(path.join(tmpdir(), "sci25-composer-"));
  const calls = [], errors = [];
  let releaseFollowup, releaseLinkedRun, releaseDraft;
  const holdFollowup = new Promise(resolve => {releaseFollowup = resolve;});
  const holdLinkedRun = new Promise(resolve => {releaseLinkedRun = resolve;});
  const catalog = {
    "fixture/first": {label:"Fixture first", levels:["low", "high"]},
    "fixture/second": {label:"Fixture second", levels:["medium", "xhigh"]},
    "fixture/automatic": {label:"Fixture auto only", levels:[]},
  };
  const gateway = await listen(async (req, res) => {
    const send = (status, body) => {res.writeHead(status, {"Content-Type":"application/json"});res.end(JSON.stringify(body));};
    try {
      if(req.url === "/v1/models") {
        send(200, {data:Object.entries(catalog).map(([id, fixture])=>({id, display_name:fixture.label,
          native_endpoints:["/v1/chat/completions"], kind:"chat", reasoning_levels:fixture.levels}))});
        return;
      }
      assert.equal(req.url,"/v1/chat/completions");
      const parts=[];for await(const chunk of req) parts.push(chunk);
      const body=JSON.parse(Buffer.concat(parts));
      assert.ok(catalog[body.model]);
      const prompt=body.messages.at(-1).content;
      assert.equal(typeof prompt,"string");
      if(!prompt.startsWith("TITLE REQUEST:")) {
        calls.push({model:body.model, effort:body.reasoning_effort,prompt});
        if(prompt.includes("Wait for fixture followup")) await holdFollowup;
        if(prompt.includes("Keep the linked fixture running")) await holdLinkedRun;
      }
      const content=prompt.startsWith("TITLE REQUEST:")?"Composer fixture":JSON.stringify({action:"say",text:"Fixture reply from "+body.model});
      send(200,{model:body.model,choices:[{finish_reason:"stop",message:{content}}]});
    } catch(error) {errors.push(error.message);send(400,{error:"Unexpected fixture request"});}
  });
  let app,browser;
  try {
    const spec=path.join(base,"Fixture.app","Contents","Resources","sci-station.agent.js");
    await mkdir(path.dirname(spec),{recursive:true});await writeFile(spec,"// Isolated fixture\n");
    const environment=await fixtureHome(base,gateway.address().port,spec), probe=await listen(), port=probe.address().port;
    const dataDir = path.join(base, "root");
    await enableExternalMagpieFixture(dataDir, gateway.address().port);
    await closeServer(probe);
    app=await launch(binary,port,dataDir,environment,"serve");
    const project=await app.request("/api/research/projects","POST",{name:"Composer project",colorHex:"#A24C78"},201);
    const other=await app.request("/api/research/projects","POST",{name:"Other composer scope"},201);
    await app.request("/api/research/projects/"+project.id+"/notes","POST",{title:"Composer note",body:"Known project excerpt."},201);
    browser=await chromium.launch({headless:true,executablePath:process.env.SCI_STATION_SMOKE_CHROME});
    const page=await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:900}});
    page.setDefaultTimeout(10000);
    page.on("pageerror",error=>errors.push(error.message));
    const $=id=>page.locator("#"+id);
    const assistant=$("lab-assistant-settings");
    async function openAssistant() {
      if (!await assistant.isVisible()) await $("lab-draft-trigger").click();
    }
    async function openMaterials() {
      await $("lab-attach").click();
      await $("lab-attach-open").click();
    }
    const screenshotDir=process.env.SCI_STATION_LAB_SCREENSHOTS;
    if(screenshotDir) await mkdir(screenshotDir,{recursive:true});
    const screenshot=label=>screenshotDir && page.screenshot({path:path.join(screenshotDir,label+".png")});
    const modelsAPI = "**/api/studio/models";
    let emptyCatalog = true;
    await page.route(modelsAPI, route => emptyCatalog
      ? route.fulfill({json:{models:[]}})
      : route.continue());
    await page.goto(app.origin+"/lab");
    await $("lab-empty-model-notice").waitFor();
    assert.ok(await $("lab-start").isDisabled());
    assert.equal(await $("lab-add-model").getAttribute("href"), "/settings?section=models");
    await $("question").fill("This message must stay a draft.");
    await $("question").press("Enter");
    assert.equal(calls.length, 0);
    assert.equal(new URL(page.url()).searchParams.has("run"), false);
    await $("question").clear();
    emptyCatalog = false;
    await $("lab-model-trigger").click();
    await $("lab-models").click();
    await page.locator("#lab-start:enabled").waitFor();
    await $("lab-model-close").click();
    await page.locator("#question:enabled").waitFor();
    assert.match(await page.title(),/Sci-Station/);
    assert.equal(await $("project").inputValue(),"@global");
    assert.equal(await $("ai-session-scope").innerText(),"不关联项目");
    assert.equal(await $("workspace-session-sidebar").isHidden(),true);
    assert.equal(await assistant.isHidden(),true);
    const inspect=()=>page.evaluate(()=>{
      const box=selector=>document.querySelector(selector).getBoundingClientRect();
      const toolbar=document.querySelector(".ai-composer-toolbar");
      const [main,heading,composer,actions]=["#lab-workspace","#ai-session-title","#lab-composer",".ai-composer-toolbar"].map(box);
      const visible = [...toolbar.querySelectorAll("button[popovertarget]:not([popovertargetaction]), .lab-send-actions > button:not([hidden])")]
        .map(control => control.getBoundingClientRect());
      return {headingAtTop:heading.top-main.top<80,
        composerAtBottom:main.bottom-composer.bottom<40,
        actionsInside:actions.bottom<=composer.bottom&&actions.right<=composer.right,
        singleRow:getComputedStyle(toolbar).flexWrap==="nowrap" && visible.every(rect =>
          Math.abs((rect.top + rect.bottom) / 2 - (actions.top + actions.bottom + 4) / 2) <= 1 &&
          rect.left >= actions.left && rect.right <= actions.right),
        aligned:Math.abs(heading.left-composer.left)<=1,
        noOverflow:document.documentElement.scrollWidth<=innerWidth&&main.bottom<=innerHeight+1};
    });
    for(const [width,height] of [[1380,900],[900,620],[520,490]]) {
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const geometry=await inspect();
      for (const [key,value] of Object.entries(geometry)) assert.equal(value,true,`${key} at ${width}×${height}`);
      await screenshot(`lab-blank-${width}x${height}`);
      for (const trigger of ["lab-model-trigger", "lab-attach", "lab-tools", "lab-draft-trigger"]) {
        await $(trigger).click();
        const panel = $(await $(trigger).getAttribute("aria-controls"));
        await panel.waitFor();
        const anchor = await $(trigger).boundingBox(), menu = await panel.boundingBox();
        assert.ok(menu.y + menu.height <= anchor.y && anchor.y - menu.y - menu.height <= 9, trigger);
        assert.ok(menu.x <= anchor.x && anchor.x <= menu.x + menu.width && menu.x >= 0 && menu.x + menu.width <= width, trigger);
        assert.equal(await page.locator("dialog[open]").count(), 0);
        await page.keyboard.press("Escape");
        await panel.waitFor({state:"hidden"});
      }
    }
    await page.setViewportSize({width:900,height:620});
    await $("lab-model-trigger").click();
    const slider=$("lab-effort");
    assert.match(await $("lab-model").locator("optgroup").first().getAttribute("label"), /Magpie 提供/);
    await page.locator("#lab-effort:enabled").waitFor();
    await slider.press("End");
    assert.equal(await slider.getAttribute("aria-valuetext"),"高");
    assert.equal(await $("lab-effort-value").innerText(),"高");
    await $("lab-model").selectOption("external-magpie/fixture/automatic");
    assert.ok(await slider.isDisabled());
    assert.equal(await $("lab-effort-value").innerText(),"自动");
    await $("lab-model").selectOption("external-magpie/fixture/first");
    assert.equal(await slider.getAttribute("aria-valuetext"),"高");
    await $("lab-model-close").click();

    await $("lab-tools").click();
    await $("lab-tools-open").click();
    await $("lab-tools-directory").waitFor();
    assert.equal(await page.locator("#lab-tool-page-discovery").count(), 0);
    await page.locator('[data-lab-tool="discovery"] .lab-tool-nav-arrow').waitFor();
    await page.locator('[data-lab-tool="templates"]').click();
    await $("presets").waitFor();
    await $("lab-tool-back").click();
    await $("lab-tools-directory").waitFor();
    await page.locator('[data-lab-tool="discovery"]').click();
    await page.waitForURL(url => url.pathname === "/tools" && url.searchParams.get("tab") === "discover" && url.searchParams.get("trigger") === "lab");
    await $("discovery-return-lab").click();
    await page.waitForURL(url => url.pathname === "/lab");
    await $("lab-tools-directory").waitFor();
    await page.locator("#lab-tools-dialog footer [data-lab-close]").click();
    await page.waitForFunction(()=>document.activeElement?.id==="lab-tools");

    await openMaterials();
    assert.ok(await $("lab-file-picker").isVisible());
    assert.ok(await $("local-sources").isHidden());
    await page.locator("#lab-materials-dialog footer [data-lab-close]").click();
    await openAssistant();
    await $("project").selectOption(project.id);
    await openMaterials();
    const chooser=page.waitForEvent("filechooser");
    await $("lab-file-picker").click();
    await (await chooser).setFiles({name:"composer-fixture.txt",mimeType:"text/plain",buffer:Buffer.from("Known local file content.")});
    await page.getByText("已加入 1 个文件。",{exact:true}).waitFor();
    await $("local-record").selectOption({label:"笔记 · Composer note"});
    await $("local-preview").click();
    await $("local-text").waitFor();
    await $("local-text").evaluate(input=>input.select());
    await $("local-add").click();
    await page.locator("#lab-materials-dialog footer [data-lab-close]").click();
    for(const label of ["composer-fixture.txt","Composer note"]) await $("local-list").getByText(label,{exact:true}).waitFor();
    assert.equal(calls.length,0);
    await $("lab-model-trigger").click();
    await $("lab-model").selectOption("external-magpie/fixture/second");
    await slider.press("End");
    assert.equal(await slider.getAttribute("aria-valuetext"),"极高");
    await $("lab-model-close").click();
    const question="Analyze the two fixture sources.";
    await $("question").fill(question);
    const draftRoute=page.url();
    async function restoredQuestion() {
      for(const label of ["composer-fixture.txt","Composer note"]) await $("local-list").getByText(label,{exact:true}).waitFor();
      await page.waitForFunction(()=>document.getElementById("lab-effort").getAttribute("aria-valuetext")==="极高");
      assert.equal(await $("lab-model").inputValue(),"external-magpie/fixture/second");
      await page.waitForFunction(value=>document.getElementById("question").value===value,question);
    }
    await openAssistant();
    await $("project").selectOption(other.id);
    await page.locator("#question:enabled").waitFor();
    assert.equal(await $("question").inputValue(),"");
    assert.equal(await $("local-list").locator("li").count(),0);
    assert.equal(await $("lab-model").inputValue(),"external-magpie/fixture/first");
    assert.equal(await slider.getAttribute("aria-valuetext"),"自动");
    const stashed=await page.evaluate(id=>Object.entries(sessionStorage).find(([key])=>key.startsWith("sci-station.lab-mode-draft.v1:"+id+":"))?.[1],project.id);
    assert.ok(stashed);
    assert.doesNotMatch(stashed,/Known project excerpt/);
    assert.match(JSON.parse(stashed).imports[0].revision,/\S+/);
    await openAssistant();
    await $("project").selectOption(project.id);
    await restoredQuestion();
    const from = page.url();
    const settings=page.locator('[data-workspace-settings] a[data-section="settings"]');
    if(!await settings.isVisible()) await $("workspace-nav-toggle").click();
    await settings.click();
    await page.waitForURL(url=>url.pathname==="/settings" && url.searchParams.get("project")===project.id);
    await page.locator('#settings-panel-general:not([hidden])').waitFor();
    const settingsBack=$("workspace-settings-back");
    await settingsBack.waitFor({state:"attached"});
    if(!await settingsBack.isVisible()) await $("workspace-nav-toggle").click();
    await settingsBack.click();
    await page.waitForURL(from);
    await restoredQuestion();
    await page.setViewportSize({width:900,height:620});
    await $("workspace-session-toggle").click();
    await $("workspace-session-sidebar").waitFor();
    await page.locator('[data-ai-mode="roundtable"]').click();
    await page.waitForURL(url => url.pathname === "/studio" && url.searchParams.get("project") === project.id);
    assert.equal(new URL(page.url()).searchParams.has("fromLab"),false);
    await $("workspace-session-sidebar").waitFor();
    await page.locator('[data-ai-mode="single"]').click();
    await page.waitForURL(draftRoute);
    await $("workspace-session-sidebar").waitFor();
    await restoredQuestion();
    await $("workspace-session-close").click();
    await $("workspace-session-sidebar").waitFor({state:"hidden"});
    await page.waitForFunction(()=>document.activeElement?.id==="workspace-session-toggle");
    assert.equal(calls.length,0);
    await $("lab-start").click();
    await page.getByText("Fixture reply from fixture/second",{exact:true}).waitFor();
    assert.equal(calls[0].model,"fixture/second");assert.equal(calls[0].effort,"xhigh");
    assert.match(calls[0].prompt,/Known local file content/);assert.match(calls[0].prompt,/Known project excerpt/);
    assert.equal(await $("lab-workspace").getAttribute("data-lab-state"),"conversation");
    assert.match(await $("ai-session-title").innerText(),/Analyze the two fixture sources|Composer fixture/);
    const id=new URL(page.url()).searchParams.get("run");
    const before=await app.request("/api/studio/sessions/"+id);
    assert.equal(before.members[0].effort,"xhigh");
    const [userBubble, assistantReply] = await Promise.all([
      page.locator(".lab-turn-user").boundingBox(), page.locator(".lab-turn-answer").boundingBox(),
    ]);
    assert.ok(userBubble.x > assistantReply.x);
    assert.ok(Math.abs(userBubble.x + userBubble.width - assistantReply.x - assistantReply.width) <= 1);
    await $("lab-model-trigger").click();
    await $("lab-model").selectOption("external-magpie/fixture/first");
    await slider.press("End");
    assert.equal(await slider.getAttribute("aria-valuetext"),"高");
    await $("lab-edit-model").click();
    await $("lab-model-dialog").waitFor({state:"hidden"});
    await page.waitForFunction(()=>document.getElementById("lab-model-trigger-text").textContent.includes("Fixture first · 高"));
    const after=await app.request("/api/studio/sessions/"+id);
    assert.equal(after.members[0].model,"external-magpie/fixture/first");assert.equal(after.members[0].effort,"high");
    assert.deepEqual(after.rounds,before.rounds);
    await $("lab-reply").fill("Wait for fixture followup.");
    await $("lab-model-trigger").click();
    await $("lab-auto-retrieval").uncheck();
    await $("lab-model-close").click();
    const retrievalRequests = [];
    page.on("request", request => {
      if (new URL(request.url()).pathname.endsWith("/sources/question")) retrievalRequests.push(request.url());
    });
    await $("lab-resume").click();
    await $("lab-stop").waitFor();
    assert.deepEqual(retrievalRequests, []);
    await $("lab-model-trigger").click();
    await page.getByText("本轮结束后可更改。",{exact:true}).waitFor();
    assert.ok(await $("lab-edit-model").isDisabled());
    await page.keyboard.press("Escape");
    releaseFollowup();
    await page.getByText("Fixture reply from fixture/first",{exact:true}).waitFor();
    assert.equal(calls[1].model,"fixture/first");assert.equal(calls[1].effort,"high");
    await $("workspace-session-toggle").click();
    const card = page.locator(`[data-lab-thread="${id}"]`);
    assert.equal(await card.locator(".session-project-tag").innerText(), "Composer project");
    assert.equal(await card.locator(".session-project-tag").evaluate(tag => getComputedStyle(tag).borderInlineStartColor), "rgb(162, 76, 120)");
    const cardBox = await card.boundingBox(), badgeBox = await card.locator(".lab-thread-kind").boundingBox();
    assert.equal(await card.locator(".lab-thread-kind").innerText(), "Chat");
    assert.ok(badgeBox.x >= cardBox.x && badgeBox.x + badgeBox.width <= cardBox.x + cardBox.width);
    await page.setViewportSize({width:1380,height:900});
    const linkedDraft = url => url.pathname === "/api/research/lab/draft" && url.searchParams.get("thread") === id;
    const holdDraft = new Promise(resolve => {releaseDraft = resolve;});
    await page.route(linkedDraft, async route => {
      if (route.request().method() === "PUT") await holdDraft;
      await route.continue();
    });
    const draftArrived = page.waitForRequest(request => linkedDraft(new URL(request.url())) && request.method() === "PUT");
    await $("lab-reply").fill("Retain this unsent follow-up.");
    await page.locator('[data-ai-mode="roundtable"]').click();
    await draftArrived;
    await $("lab-new-thread").click();
    await page.locator("#question:enabled").waitFor();
    assert.equal(new URL(page.url()).searchParams.has("run"),false);
    await $("question").fill("Retain this unsent new chat question.");
    await page.locator(`[data-lab-thread="${id}"]`).click();
    await page.waitForFunction(value=>document.getElementById("lab-reply").value===value,"Retain this unsent follow-up.");
    const saveFinished = page.waitForResponse(response => linkedDraft(new URL(response.url())) && response.request().method() === "PUT" && response.ok());
    releaseDraft();
    await saveFinished;
    await page.unroute(linkedDraft);
    await assert.rejects(page.waitForURL(url => url.pathname === "/studio", {timeout:500}), /Timeout/);
    await page.locator('[data-ai-mode="roundtable"]').click();
    await page.waitForURL(url => url.pathname === "/studio" && url.searchParams.get("project") === project.id);
    assert.equal(await page.locator(`#history [data-session-id="${id}"]`).count(),0);
    await page.locator('[data-ai-mode="single"]').click();
    await page.waitForURL(url => url.pathname === "/lab" && url.searchParams.get("run") === id);
    await page.waitForFunction(value=>document.getElementById("lab-reply").value===value,"Retain this unsent follow-up.");
    await $("lab-new-thread").click();
    await page.waitForFunction(value=>document.getElementById("question").value===value,"Retain this unsent new chat question.");
    await page.locator(`[data-lab-thread="${id}"]`).click();
    await page.waitForFunction(value=>document.getElementById("lab-reply").value===value,"Retain this unsent follow-up.");
    await $("lab-new-thread").click();
    await openAssistant();
    await $("project").selectOption(other.id);
    await openAssistant();
    await $("project").selectOption(project.id);
    await page.locator(`[data-lab-thread="${id}"]`).click();
    await page.waitForFunction(value=>document.getElementById("lab-reply").value===value,"Retain this unsent follow-up.");
    await page.evaluate(() => history.go(-2));
    await page.waitForURL(url => url.pathname === "/lab" && url.searchParams.get("project") === project.id && !url.searchParams.has("run"));
    await page.waitForFunction(value=>document.getElementById("lab-workspace").dataset.labState==="new" &&
      document.getElementById("question").value===value,"Retain this unsent new chat question.");
    await page.locator(`[data-lab-thread="${id}"]`).click();
    await page.waitForFunction(value=>document.getElementById("lab-reply").value===value,"Retain this unsent follow-up.");
    await $("workspace-session-close").click();
    assert.equal(calls.length,2);
    assert.deepEqual(errors,[]);
    await page.setViewportSize({width:900,height:620});
    const messageBottom=await page.locator(".lab-composer-dock").boundingBox();
    assert.ok(messageBottom.y + messageBottom.height <= 621);
    assert.ok(messageBottom.y > 360);
    await screenshot("lab-existing-900x620");

    await openMaterials();
    const pendingPicker=page.waitForEvent("filechooser");
    await $("lab-file-picker").click();
    const stalePicker=await pendingPicker;
    let uploads=0;
    page.on("request",request=>{if(request.method()==="POST" && request.url().endsWith("/api/studio/materials")) uploads++;});
    await $("project").evaluate((scope,id)=>{scope.value=id;scope.dispatchEvent(new Event("change",{bubbles:true}));},other.id);
    await stalePicker.setFiles({name:"stale-scope.txt",mimeType:"text/plain",buffer:Buffer.from("Never link this to the other project.")});
    await page.locator("#lab-materials-dialog footer [data-lab-close]").click();
    assert.equal(await $("project").inputValue(),other.id);
    assert.equal(await $("local-list").getByText("stale-scope.txt",{exact:true}).count(),0);
    assert.equal(uploads,0);

    const linked = await app.request("/api/studio/sessions","POST",{
      topic:"Keep the linked fixture running.",
      projectId:other.id,
      conversation_mode:"roundtable",
      members:[{model:"external-magpie/fixture/first", effort:"high"}],
      start_agenda_draft:false,
    },201);
    const linkedAPI = "/api/studio/sessions/"+linked.id;
    await app.request(linkedAPI+"/run","POST",{expected_round:0},202);
    await page.goto(app.origin+"/lab?"+new URLSearchParams({project:other.id,run:linked.id}));
    await $("lab-stop").waitFor();
    assert.equal(await page.locator(`[data-lab-thread="${linked.id}"]`).count(),0);
    const cancelled = page.waitForResponse(response => new URL(response.url()).pathname === linkedAPI+"/cancel" && response.status() === 202);
    await $("lab-stop").click();
    await cancelled;
    console.log("Chat layout and composer, assistant settings, distinct mode history, scoped draft restoration, plugin navigation, and effective model settings passed.");
  } finally {releaseFollowup();releaseLinkedRun();releaseDraft?.();await browser?.close();await app?.close();await closeServer(gateway);await rm(base,{recursive:true,force:true});}
}

main(process.argv[2]).catch(error=>{console.error(error);process.exitCode=1;});
