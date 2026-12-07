"use strict";

const assert = require("node:assert/strict");
const {mkdir, mkdtemp, realpath, rm, writeFile} = require("node:fs/promises");
const path = require("node:path");
const {tmpdir} = require("node:os");
const {buildNativeFixture, chromeDriver, closeServer, eventually, enableExternalMagpieFixture, fixtureHome,
  launch, listen, localGateway, webkitDriver} = require("./workstation-workflow-smoke.cjs");

async function main() {
  const native = process.argv[2] === "--native";
  const target = process.argv[native ? 3 : 2];
  assert.ok(target, "Pass a workstation binary or --native and its .app bundle");
  const base = await mkdtemp(path.join(tmpdir(), "sci-roundtable-project-scope-"));
  const gateway = await localGateway();
  let app, browser;
  try {
    const source = await realpath(target);
    const binary = native ? await buildNativeFixture(source, base) : source;
    const spec = path.join(base, "Smoke.app", "Contents", "Resources", "sci-station.agent.js");
    await mkdir(path.dirname(spec), {recursive:true});
    await writeFile(spec, "// Offline workstation fixture.\n");
    const env = await fixtureHome(base, gateway.port, spec);
    const dataDir = path.join(base, "root");
    await enableExternalMagpieFixture(dataDir, gateway.port);
    const probe = await listen(), port = probe.address().port;
    await closeServer(probe);
    if (native) {
      const driver = path.join(base, "driver");
      browser = await webkitDriver(driver);
      app = await launch(binary, port, dataDir, {...env, SCI_STATION_WORKFLOW_DRIVER_DIR:driver}, "app", browser.quit);
    } else {
      app = await launch(binary, port, dataDir, env, "serve");
      browser = await chromeDriver(app.origin);
    }
    const {ui} = browser;
    const projects = "/api/research/projects";
    const sessions = "/api/studio/sessions";
    const a = await app.request(projects, "POST", {name:"Project A fixture"}, 201);
    const b = await app.request(projects, "POST", {name:"Project B fixture"}, 201);
    const note = await app.request(projects+"/"+a.id+"/notes", "POST", {title:"A original", body:"A project source never leaves A."}, 201);
    const pendingNote = "Pending single-chat excerpt";
    await app.request(projects+"/"+a.id+"/notes", "POST", {title:pendingNote, body:"This source has not been sent to the provider."}, 201);
    const citation = await app.request("/api/research/lab/sources/preview", "POST", {
      projectId:a.id, location:{kind:"note", id:note.id}
    });
    const attachments = await app.request("/api/research/lab/sources/prepare", "POST", {
      projectId:a.id, citations:[{kind:"note", id:note.id, hash:citation.hash, quote:citation.text}]
    });

    const projectSelect = "#create-project", composer = "#new-topic", access = "#create-project-access";
    const optional = "@global", ai = "[data-workspace-nav] a[data-section='lab']";
    const roundtable = "[data-ai-mode='roundtable']", singleMode = "[data-ai-mode='single']";
    const setupControls = "#studio-setup-controls", roomControls = "#studio-room-controls";
    const transferControl = "[data-studio-transfer-to-chat]";
    async function disclose(id) {
      if (!await ui.evaluate(id => document.querySelector(id)?.open, id)) await ui.click(id + " > summary");
    }
    async function transferToChat(controls) {
      await disclose(controls);
      await ui.click(controls + " " + transferControl);
    }
    async function newRoundtable() {
      if (await ui.evaluate(() => document.getElementById("workspace-session-sidebar").hidden)) {
        await ui.click("#workspace-session-toggle");
      }
      await ui.click("#new-session");
      await ui.visible(composer);
      if (!await ui.evaluate(() => document.getElementById("workspace-session-sidebar").hidden)) {
        await ui.click("#workspace-session-close");
      }
    }
    const route = () => ui.evaluate(() => location.href).then(href => new URL(href));
    async function enterUnscopedRoundtable() {
      await ui.navigate(app.origin + "/research");
      await ui.click(ai);
      await eventually(() => ui.evaluate(() => location.pathname === "/lab" && !new URL(location.href).searchParams.has("project")),
        "workspace AI entry has no project");
      await ui.click(roundtable);
    }
    const wiki = app.origin+"/research?project="+a.id;
    const aRoute = app.origin+"/studio?project="+a.id;
    async function chooseProject(id) {
      await ui.evaluate(id => {
        const chooser = document.getElementById("create-project");
        chooser.value = id;
        chooser.dispatchEvent(new Event("change", {bubbles:true}));
      }, id);
    }
    const checkDraft = async (expected, draft, protect) => {
      await eventually(() => ui.evaluate(project => {
        const scope = new URL(location.href).searchParams.get("project") || "@global";
        return scope === project && document.querySelector("#create-project option:checked")?.value === project &&
          !document.querySelector("#new-session").disabled;
      }, expected), "restored Roundtable draft for " + expected);
      assert.equal((await ui.visible(composer)).value, draft);
      await disclose(setupControls);
      if (!await ui.evaluate(() => document.getElementById("setup-advanced").open)) {
        await ui.click("#setup-advanced > summary");
      }
      assert.match((await ui.visible(access)).text, protect ? /仅读取项目文件|read-only/ : /无项目文件权限|no project file access/);
    };

    // Simulate an installed release that left a previous project pointer.
    await ui.navigate(wiki);
    await ui.visible(ai);
    await ui.evaluate(id => localStorage.setItem("studio.active-project", id), b.id);
    await enterUnscopedRoundtable();
    await checkDraft(optional, "", false);
    assert.equal(new URL(await ui.evaluate(() => location.href)).searchParams.has("project"), false);
    assert.equal(await ui.evaluate(() => document.getElementById("workspace-session-sidebar").hidden), true);

    const {workspace} = await app.request("/api/health");
    await ui.evaluate(async ({workspace, projectId, materials}) => {
      const {ScienceLabHandoff} = await import("/static/modules/shared/lab-handoff.js");
      ScienceLabHandoff.writeModeTransfer("roundtable", {workspace, projectId,
        sourceSessionId:"", context:"A project-only handoff.", materials});
    }, {workspace, projectId:a.id, materials:attachments});
    await ui.navigate(aRoute + "&fromLab=1");
    await ui.visible("#studio-mode-import");
    assert.equal((await ui.visible(composer)).value, "");
    await ui.click("#studio-mode-apply");
    await eventually(async () => (await ui.visible(composer)).value.includes("A project-only handoff."), "explicit A handoff received");
    const aDraft = (await ui.visible(composer)).value;
    await ui.visible("#create-materials", "A original");
    assert.equal((await ui.visible(projectSelect)).value, a.id);

    await chooseProject(b.id);
    await checkDraft(b.id, "", true);
    assert.equal(await ui.evaluate(() => document.querySelector("#create-materials").textContent.includes("A original")), false);
    await ui.set(composer, "B isolated draft");
    await chooseProject(optional);
    await checkDraft(optional, "", false);
    assert.equal(await ui.evaluate(() => document.querySelector("#create-materials").textContent.includes("A original")), false);

    async function create(topic, project, expectedMaterials) {
      if (topic !== undefined) await ui.set(composer, topic);
      await ui.click("#create-submit");
      const url = await eventually(async () => {
        const current = new URL(await ui.evaluate(() => location.href));
        return current.searchParams.has("session") ? current : null;
      }, "created session with optional project");
      const room = await app.request(sessions+"/"+url.searchParams.get("session"));
      assert.equal(room.project_id || "", project);
      assert.equal(url.searchParams.get("project") || "", project);
      assert.deepEqual(room.materials.map(item => item.id), expectedMaterials);
      if (!project) assert.equal(room.project, "");
      return room;
    }
    async function pasteFile(target, list, name, body) {
      await ui.evaluate(({target,name,body}) => {
        const clipboardData = new DataTransfer();
        clipboardData.items.add(new File([body],name,{type:"text/plain"}));
        document.querySelector(target).dispatchEvent(new ClipboardEvent("paste",{clipboardData,bubbles:true}));
      }, {target,name,body});
      const selector = `${list} a[download="${name}"]`;
      await ui.visible(selector);
      return ui.evaluate(selector => new URL(document.querySelector(selector).href).pathname.split("/").at(-1),selector);
    }
    const unscoped = await create("Discussion without a project", "", []);
    await ui.navigate(aRoute);
    await checkDraft(a.id, aDraft, true);
    await ui.visible("#create-materials", "A original");
    const roomA = await create(undefined, a.id, [attachments[0].id]);

    await enterUnscopedRoundtable();
    await eventually(async () => (await route()).searchParams.get("session") === unscoped.id, "unscoped Roundtable selection restored");
    await newRoundtable();
    await checkDraft(optional, "", false);
    await chooseProject(b.id);
    await checkDraft(b.id, "B isolated draft", true);
    const roomB = await create(undefined, b.id, []);
    await ui.navigate(app.origin+"/studio?session="+unscoped.id);
    await ui.visible("#session-content");
    assert.equal(new URL(await ui.evaluate(() => location.href)).searchParams.has("project"), false);
    const stored = await app.request(sessions);
    assert.deepEqual(Object.fromEntries(stored.sessions.map(room => [room.id,room.project_id || ""])),
      {[unscoped.id]:"", [roomA.id]:a.id, [roomB.id]:b.id});
    await ui.click("#workspace-session-toggle");
    await ui.visible("#workspace-session-sidebar #history-open-" + unscoped.id);
    assert.equal(await ui.evaluate(() => document.querySelectorAll("#history [data-session-id]").length), 1);
    await ui.click("#workspace-session-close");

    // A saved Roundtable keeps its original messages and pending follow-up when context moves both ways.
    const aSaved = sessions+"/"+roomA.id, aSession = aRoute+"&session="+roomA.id;
    await eventually(async () => {
      const saved = await app.request(aSaved);
      return saved.status === "ready" && !["pending","drafting"].includes(saved.agenda_draft_status);
    }, "fixture agenda settled");
    await app.request(aSaved+"/run","POST",{expected_round:0},202);
    const completed = await eventually(async () => {
      const saved = await app.request(aSaved);
      return saved.status === "ready" && saved.rounds[0]?.turns.some(turn=>turn.status==="done") && saved;
    }, "fixture Roundtable has completed public messages");
    const statements = () => gateway.calls.filter(call=>call.kind==="statement").length;
    const before = statements();
    const firstMessage = completed.rounds[0].turns.find(turn=>turn.status==="done").text;
    const pending = "A follow-up still in its original Roundtable.";
    await ui.navigate(aSession);
    await ui.visible("#chat-header");
    if (!await ui.evaluate(() => !!document.querySelector("#run-note")?.getClientRects().length))
      await ui.click("#room-chat-toggle");
    await ui.set("#run-note",pending);
    const pendingFile = "roundtable-unsent.txt";
    await pasteFile("#run-note","#run-materials",pendingFile,"This Roundtable attachment is still in the composer.");
    await ui.click(singleMode);
    await ui.visible("#question");
    assert.equal((await route()).searchParams.get("project"), a.id);
    assert.equal((await ui.visible("#question")).value, "");
    assert.equal(await ui.evaluate(() => document.getElementById("lab-transfer-preview").getClientRects().length), 0);
    const distinctChatDraft = "This project chat draft is separate from Roundtable.";
    await ui.set("#question", distinctChatDraft);
    await ui.click(roundtable);
    await ui.visible("#run-note");
    assert.equal((await route()).searchParams.get("project"), a.id);
    assert.equal((await route()).searchParams.get("session"), roomA.id);
    assert.equal((await ui.visible("#run-note")).value, pending);
    await ui.visible("#run-materials",pendingFile);
    await ui.click(singleMode);
    assert.equal((await ui.visible("#question")).value, distinctChatDraft);
    await ui.set("#question", "");
    assert.equal(statements(),before);
    await ui.click(roundtable);
    await ui.visible("#run-note");
    await transferToChat(roomControls);
    await ui.click("#lab-transfer-preview");
    const preview = (await ui.visible("#lab-transfer-context")).value;
    assert.ok(preview.includes(firstMessage) && preview.includes(pending));
    await ui.visible("#lab-transfer-materials","A original");
    await ui.visible("#lab-transfer-materials",pendingFile);
    await ui.click("#lab-transfer-apply");
    await eventually(async () => (await ui.visible("#question")).value.includes(firstMessage), "Roundtable excerpt added to chat");
    await ui.visible("#local-list","A original");
    await ui.visible("#local-list",pendingFile);
    assert.equal(statements(),before);

    // Create a single chat explicitly, then select another source in its
    // follow-up composer without adding a second round.
    await ui.click("#lab-start");
    const single = await eventually(async () => {
      const id = await ui.evaluate(() => new URL(location.href).searchParams.get("run"));
      if (!id) return null;
      const saved = await app.request(sessions+"/"+id);
      return saved.status === "ready" && saved.rounds[0]?.turns.some(turn=>turn.status==="done") && saved;
    }, "single chat created and first reply completed");
    assert.equal(statements(),before+1);
    assert.deepEqual(single.materials.map(item=>item.name), ["A original.txt",pendingFile]);
    const pendingReply = "Keep this unsent single-chat follow-up.";
    await ui.set("#lab-reply",pendingReply);
    await ui.click("#lab-attach");
    await ui.click("#lab-attach-open");
    const option = await eventually(() => ui.evaluate(title => [...document.querySelector("#local-record").options]
      .find(item=>item.text.includes(title))?.value, pendingNote), "pending note is in the project source picker");
    await ui.set("#local-record",option);
    await ui.click("#local-preview");
    await ui.visible("#local-text");
    await ui.evaluate(() => {
      const source = document.querySelector("#local-text");
      source.setSelectionRange(0,source.value.trimEnd().length);
    });
    await ui.click("#local-add");
    await ui.click("#lab-materials-dialog footer [data-lab-close]");
    await ui.visible("#local-list",pendingNote);

    await ui.click("#lab-draft-trigger");
    await ui.click("#lab-transfer-out");
    await ui.visible("#lab-transfer-dialog");
    await ui.visible("#lab-transfer-materials",pendingNote);
    assert.match((await ui.visible("#lab-transfer-context")).value,/Keep this unsent single-chat follow-up\./);
    await ui.click("#lab-transfer-apply");
    await ui.visible("#studio-mode-import");
    await checkDraft(a.id,"",true);
    await ui.set(composer,"This is a separate Roundtable draft.");
    await ui.click("#studio-mode-apply");
    await eventually(async () => (await ui.visible(composer)).value.includes(firstMessage), "single chat excerpt appended to Roundtable");
    assert.match((await ui.visible(composer)).value,/^This is a separate Roundtable draft\./);
    await ui.visible("#create-materials","A original");
    await ui.visible("#create-materials",pendingFile);
    await ui.visible("#create-materials",pendingNote);
    assert.equal(statements(),before+1);
    assert.equal((await app.request(sessions)).sessions.length,4);
    const unmodifiedSingle = await app.request(sessions+"/"+single.id);
    assert.equal(unmodifiedSingle.rounds.length,1);
    assert.deepEqual(unmodifiedSingle.materials.map(item=>item.id),single.materials.map(item=>item.id));

    await ui.navigate(aSession);
    await ui.visible("#chat-header");
    if (!await ui.evaluate(() => !!document.querySelector("#run-note")?.getClientRects().length))
      await ui.click("#room-chat-toggle");
    assert.equal((await ui.visible("#run-note")).value,pending);
    await ui.visible("#run-materials",pendingFile);
    assert.equal((await app.request(aSaved)).rounds[0].turns[0].text,completed.rounds[0].turns[0].text);

    // A long-lived source can have up to 48 attachments. After an explicit
    // cancellation, choose a text-only transfer and leave all 13 bound here.
    const add = async i => {
      const data = new FormData();
      data.set("file",new Blob(["Synthetic content "+i],{type:"text/plain"}),`overflow-${i}.txt`);
      return (await app.request("/api/studio/materials","POST",data,201)).id;
    };
    const overflowMaterials = await Promise.all(Array.from({length:13},(_,i)=>add(i+1)));
    const overflowTopic = "A Roundtable with many source attachments";
    const overflowRoom = await app.request(sessions, "POST", {
      topic:overflowTopic, projectId:b.id, start_agenda_draft:false,
      members:[{model:"external-magpie/fixture/first", effort:"auto"}], preset:"work", material_ids:[overflowMaterials[0]],
    }, 201);
    const overflowSaved = sessions+"/"+overflowRoom.id;
    await eventually(async () => {
      const saved = await app.request(overflowSaved);
      return saved.status==="ready" && !["pending","drafting"].includes(saved.agenda_draft_status);
    }, "Roundtable ready for an explicit round");
    await app.request(overflowSaved+"/run","POST",{expected_round:0,material_ids:overflowMaterials.slice(1)},202);
    await eventually(async () => {
      const saved = await app.request(overflowSaved);
      return ["ready","partial"].includes(saved.status) && saved.rounds[0]?.turns.some(turn=>turn.status==="done") && saved.materials.length===13;
    }, "13 attachments have been committed to the source Roundtable");
    const beforeOverflow = statements();
    await ui.navigate(app.origin+"/studio?"+new URLSearchParams({project:b.id,session:overflowRoom.id}));
    await ui.visible("#chat-header");
    await transferToChat(roomControls);
    await ui.visible("#studio-mode-overflow-summary","13");
    await ui.evaluate(() => {
      const dialog = document.querySelector("#studio-mode-overflow");
      dialog.querySelector('button[value="cancel"]').click();
      const closed = !dialog.open;
      const session = new URL(location.href).searchParams.get("session");
      // Retry after the submit handler can settle, before the queued close event.
      queueMicrotask(() => {
        document.querySelector("#studio-room-controls [data-studio-transfer-to-chat]").click();
        window.studioOverflowRetryResult = {closed,session,reopened:dialog.open};
      });
      return true;
    });
    const afterCancel = await eventually(() => ui.evaluate(() => window.studioOverflowRetryResult ?? null),
      "read the Roundtable overflow retry measured before the close event");
    assert.deepEqual(afterCancel,{closed:true,session:overflowRoom.id,reopened:true});
    await ui.visible("#studio-mode-overflow-summary","13");
    await ui.click('#studio-mode-overflow button[value="text-only"]');
    await ui.click("#lab-transfer-preview");
    assert.ok((await ui.visible("#lab-transfer-context")).value.includes(overflowTopic));
    assert.equal(await ui.evaluate(() => document.querySelector("#lab-transfer-materials").childElementCount),0);
    const overflowAfter = await app.request(overflowSaved);
    assert.deepEqual(overflowAfter.materials.map(item=>item.id),overflowMaterials);
    assert.equal(statements(),beforeOverflow);
    await ui.click("#lab-transfer-dialog footer [data-lab-close]");
    await ui.click("#lab-transfer-dismiss");

    await enterUnscopedRoundtable();
    await newRoundtable();
    await checkDraft(optional,"",false);
    await ui.set(composer,"Unscoped draft travels without a project.");
    await transferToChat(setupControls);
    await ui.click("#lab-transfer-preview");
    assert.match((await ui.visible("#lab-transfer-context")).value,/Unscoped draft travels/);
    await ui.click("#lab-transfer-apply");
    await eventually(async () => (await ui.visible("#question")).value.includes("Unscoped draft travels"),"unscoped draft in single chat");
    assert.equal(new URL(await ui.evaluate(() => location.href)).searchParams.has("project"),false);
    assert.equal(statements(),beforeOverflow);

    if (browser.errors) assert.deepEqual(browser.errors, []);
    assert.deepEqual(gateway.errors, []);
    console.log("Roundtable project scope, remembered mode selections, separate drafts, explicit source transfers, and over-limit text-only review verified.");
  } finally {
    await browser?.close();
    await app?.close();
    await closeServer(gateway.server);
    await rm(base, {recursive:true, force:true});
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
