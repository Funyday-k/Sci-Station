import {SciStationI18n} from "../shared/interface-language.js";
import {ScienceLabHandoff} from "../shared/lab-handoff.js";
import {SciModelEffort} from "../shared/model-effort.js";
import {modelOptions} from "../shared/model-catalog.js";
import {SciStationReadReview} from "../shared/model-read-review.js";
import {SciStationModules} from "../shared/research-modules.js";
import {SciMarkdown} from "../shared/scientific-markdown.js";
import {renderUsageSummary} from "../shared/usage-format.js";
import {SciShellLayout} from "../shell/shell-navigation.js";
import {SciStationNav} from "../shell/workspace-nav.js";
import {
  statusText, scopeQuery, ownsRun, createSingle, advance, threadTitle, matchingThreads,
  createDraft, recordedSource,
} from "./lab-run.js";
import {lastSession, rememberSession} from "../ai-session.js";
import {canRetry, mount as mountRunAudit, retry as retryRunAudit} from "./run-audit.js";
import {projectRows, render as renderArtifacts} from "./artifacts.js";
import {inspection as evidenceInspection, linkRecordedSources} from "./evidence.js";
import {createSourceController} from "./run-sources.js";
import {modelSendState} from "./composer-ui.js";
import {messageHeader, userMessage} from "./transcript.js";

const studio = "/api/studio/";
const chars = text => Array.from(text);
const {text} = SciStationI18n;

export function mountRunController({req, tell, form, scopeAvailable, workspace, scopeLabel, threadCard, rememberDraft, restoreModeDraft, restoreTemplate, resetTemplate, checkedMaterials, canLeaveTemplate, skillForRun, currentResource, consumeResource, setResource}) {
  const $ = id => document.getElementById(id);
  let project = null, existingTasks = [], generation = 0, selectionEpoch = 0;
  let enabledModules = null;
  const recentRooms = new Map();
  let visibleRoom = null, renameTarget = null, painted = "", scrollOnOpen = false;
  let history = [], active = "", pollTimer = 0, models = [], modelFlight = null;
  let catalogState = "loading", editingMember = null;
  let restoringDraft = null, compositionReady = false, defaultModel = "", retired = false;
  let sourceScope = new AbortController();
  const effortChoices = new Map(), retrievalModes = new Map();
  const retrievalKey = (thread = active) => JSON.stringify([project?.id, project?.conversationGeneration, thread]);
  const autoRetrieve = () => retrievalModes.get(retrievalKey()) ?? true;
  const reasoning = SciModelEffort.bind($("lab-effort"), $("lab-effort-value"), effort => {
    effortChoices.set($("lab-model").value, effort);
    updateComposer();
  });

  const sources = createSourceController({
    $, req, tell, checkedMaterials, currentResource, scopeAvailable,
    getProject: () => project,
    getActive: () => active,
    getGeneration: () => generation,
    updateComposer: () => updateComposer(),
  });

  const audit = mountRunAudit({req, scopeQuery});
  const questionDraft = createDraft({req, input: $("question"), status: message => { $("lab-question-draft-state").textContent = message; }});
  const replyDraft = createDraft({req, input: $("lab-reply"), status: message => { $("lab-reply-draft-state").textContent = message; }});

  function bind(id, fn) {
    $(id).addEventListener("click", async () => {
      const button = $(id), started = generation;
      const trigger = document.activeElement === document.body ? button : document.activeElement;
      button.dataset.labBusy = "1"; button.disabled = true; tell(""); updateComposer();
      try { await fn(trigger); } catch (error) { if (started === generation) tell(error.message); }
      finally { delete button.dataset.labBusy; button.disabled = false; updateComposer(); }
    });
  }

  function rememberChat(id) {
    if (project && scopeAvailable()) {
      rememberSession(workspace(), project.id, project.conversationGeneration || 0, "single", id);
    }
  }

  function lookAt(id) {
    const changed = active !== id;
    if (changed) {
      selectionEpoch++;
      rememberComposition();
      sources.stopFileUpload();
      resetComposition();
      SciStationReadReview.update($("lab-read-review"), null);
      visibleRoom = null;
      painted = ""; scrollOnOpen = Boolean(id);
      audit.show(null, null);
      $("lab-citations").open = false;
      $("lab-result").hidden = true;
      void replyDraft.select(null);
    }
    active = id;
    if (changed) restoreAttachments();
    updateComposer();
    const url = new URL(location.href);
    if ((url.searchParams.get("run") || "") === id) return;
    if (id) url.searchParams.set("run", id); else url.searchParams.delete("run");
    SciStationNav.commitURL(url, "replace");
  }

  function restoreAttachments() {
    const owner = project, thread = active, token = generation;
    compositionReady = Boolean(owner);
    const pending = owner ? restoreModeDraft(owner.id, thread, owner.conversationGeneration || 0) : null;
    restoringDraft = pending;
    if (!pending) return;
    const current = () => generation === token && active === thread && restoringDraft === pending;
    void pending.then(draft => {
      if (!draft || !current() || !scopeAvailable()) return;
      sources.mergeRestored(draft.selected, draft.materials);
      restoreTemplate(draft.templateId, draft.templateRevision);
      if (!thread) restoreDraftModel(draft.modelChoice);
      if (draft.resource && !currentResource()) setResource(draft.resource);
      sources.displaySelected();
      if (draft.warning) tell(draft.warning);
      draft.consume();
    }).catch(error => {
      if (current()) tell(error.message);
    }).finally(() => {
      if (current()) { restoringDraft = null; updateComposer(); }
    });
  }

  function compositionState() {
    return {citations: sources.getSelected().slice(), materials: sources.getImportedMaterials().slice(), resource: currentResource(), modelChoice: active ? undefined : draftModelChoice()};
  }

  function rememberComposition() {
    if (!project || !compositionReady || restoringDraft) return true;
    try { return rememberDraft(project.id, active, compositionState(), project.conversationGeneration || 0); }
    catch (error) { tell(error.message); return false; }
  }

  function resetComposition() {
    invalidateSourceScope();
    $("lab-model-dialog").hidePopover();
    editingMember = null;
    compositionReady = false;
    setResource(null); sources.clearAttachments();
    resetTemplate(); effortChoices.clear();
    if (defaultModel) $("lab-model").value = defaultModel;
    effortOptions();
  }

  function invalidateSourceScope() {
    sourceScope.abort();
    sourceScope = new AbortController();
  }

  function sourceConsent(trigger) {
    return {signal: sourceScope.signal, autoRetrieve: autoRetrieve(), trigger, focusFallback: () => [$(active ? "lab-reply" : "question"), $("ai-session-title")]};
  }

  function updateComposer() {
    const archived = Boolean(visibleRoom?.lab_thread?.archived_at);
    const running = visibleRoom?.status === "running";
    const writable = Boolean(!active || (visibleRoom && !archived && ["ready", "partial"].includes(visibleRoom.status)));
    const scopeReady = scopeAvailable();
    if (!scopeReady) invalidateSourceScope();
    const enabled = !retired && scopeReady && SciStationModules.isEnabled(enabledModules, "ai-lab");
    const sending = Boolean($("lab-start").dataset.labBusy || $("lab-resume").dataset.labBusy);
    const uploading = sources.isUploading();
    const canAttach = writable && enabled && !restoringDraft && !sending;
    $("lab-workspace").dataset.labState = active ? "conversation" : "new";
    $("lab-opening-chat").hidden = !active || Boolean(visibleRoom);
    $("lab-thread-actions").hidden = !visibleRoom;
    $("lab-initial").hidden = Boolean(active) || !writable;
    $("lab-followup").hidden = !active || !writable;
    $("lab-question-draft-actions").hidden = Boolean(active);
    $("lab-reply-draft-actions").hidden = !active;
    $("lab-start").hidden = Boolean(active) || !writable;
    $("lab-resume").hidden = !active || !writable;
    $("lab-stop").hidden = !running || visibleRoom.cancel_requested;
    const member = effectiveMember(visibleRoom);
    const send = modelSendState({
      catalogState, models, model: active ? member?.model : $("lab-model").value,
      ready: enabled && writable, busy: Boolean(restoringDraft || uploading || sending || $("lab-edit-model").dataset.labBusy)
    });
    $("lab-start").disabled = $("lab-resume").disabled = send.disabled;
    $("lab-empty-model-notice").hidden = !writable || !enabled || !send.empty;
    $("lab-attach").disabled = !canAttach;
    $("lab-file-picker").disabled = !canAttach || uploading;
    $("local-sources").hidden = $("lab-attach-project").hidden = $("lab-attach-search").hidden = !scopeReady || !project?.id;
    $("local-sources").disabled = !canAttach || uploading;
    $("lab-tools").disabled = !writable || !enabled || Boolean(restoringDraft || uploading);
    for (const id of ["lab-save-question-draft", "lab-discard-question-draft", "lab-save-reply-draft", "lab-discard-reply-draft"]) {
      $(id).disabled = !project || !scopeReady || Boolean($(id).dataset.labBusy);
    }
    const modelButtonDisabled = !enabled || !project || Boolean(active && !visibleRoom);
    $("lab-model-trigger").disabled = $("lab-retrieval-settings").disabled = modelButtonDisabled;
    const locked = memberLock(visibleRoom);
    const modelEditingDisabled = modelButtonDisabled || sending || Boolean(locked || restoringDraft || $("lab-edit-model").dataset.labBusy);
    $("lab-model").disabled = modelEditingDisabled || !models.length;
    reasoning.setDisabled(modelEditingDisabled || !models.length);
    $("lab-auto-retrieval").disabled = !enabled || !writable || sending;
    $("lab-auto-retrieval").checked = autoRetrieve();
    $("lab-edit-model").hidden = !visibleRoom;
    const changed = member && ($("lab-model").value !== member.model || reasoning.value !== (member.effort || "auto"));
    $("lab-edit-model").disabled = modelEditingDisabled || !changed || !editingMember || !$("lab-model").value;
    const modelLock = locked || (member && catalogState === "ready" && models.length && !models.some(model => model.id === member.model)
      ? text("当前模型已不可用，请选择其他模型。", "The current model is unavailable. Choose another model.") : "");
    $("lab-model-lock").hidden = !modelLock;
    $("lab-model-lock").textContent = modelLock;
    showModelLabel(member);
    $("lab-readonly").hidden = Boolean(!active || !visibleRoom || writable || running);
    $("lab-readonly").textContent = archived ? text("此对话已归档。", "This chat is archived.") : text("此对话已结束。", "This conversation is closed.");
    const title = $("ai-session-title");
    title.textContent = visibleRoom ? threadTitle(visibleRoom) : active ? text("对话", "Chat") : text("新对话", "New chat");
    title.title = title.textContent;
    $("ai-session-scope").textContent = scopeLabel();
    $("lab-transfer-out").disabled = !enabled || (!visibleRoom && Boolean(active));
  }

  function canChangeSelection() {
    if (sources.isUploading()) {
      tell(text("请等文件添加完成后再切换对话。", "Wait for files to finish attaching before changing conversations."));
      return false;
    }
    return canLeaveTemplate() && (rememberComposition() || confirm(text(
      "部分草稿无法保存。继续切换？", "Some draft changes could not be saved. Switch conversations anyway?")));
  }

  function dismissThreadNavigation(restoreFocus = false) {
    SciShellLayout.dismissSessionNav(restoreFocus, true);
  }

  function displayHistory() {
    const rows = matchingThreads(history, $("lab-thread-search").value, $("lab-show-archived").checked);
    const focused = document.activeElement?.dataset.labThread;
    $("lab-history").replaceChildren(...rows.map(room => threadCard(room, room.id === active, () => {
      if (active !== room.id && !canChangeSelection()) return;
      dismissThreadNavigation(true);
      void openRun(room.id);
    })));
    if (focused) $("lab-history").querySelector(`[data-lab-thread="${CSS.escape(focused)}"]`)?.focus();
    $("lab-thread-empty").hidden = rows.length > 0;
  }

  async function selectProject(next, sessions, {restoreRemembered}) {
    if (retired) return;
    selectionEpoch++;
    rememberComposition();
    const token = ++generation, route = new URL(location.href).searchParams;
    const recalled = restoreRemembered && next && !route.has("run") && !route.has("fromRoundtable") && !route.has("tools")
      ? lastSession(workspace(), next.id, next.conversationGeneration || 0, "single") : "";
    const requested = route.get("run") || recalled;
    sources.stopFileUpload();
    SciStationReadReview.update($("lab-read-review"), null);
    project = next; sources.setRecords([]); existingTasks = []; restoringDraft = null;
    clearTimeout(pollTimer); active = ""; visibleRoom = null; enabledModules = null;
    resetComposition();
    painted = "";
    audit.show(null, null);
    $("lab-citations").open = false;
    void questionDraft.select(project);
    void replyDraft.select(null);
    $("lab-thread-search").value = ""; $("lab-show-archived").checked = false;
    $("local-record").replaceChildren(); sources.chooseRecord(); sources.displaySelected();
    $("lab-result").hidden = true;
    const owned = [...recentRooms.values(), ...sessions.filter(s => !recentRooms.has(s.id))].filter(s => ownsRun(s, project));
    history = owned.filter(room => room.conversation_mode === "single");
    displayHistory();
    if (!project) { lookAt(""); return; }
    // Existing direct links can open a one-seat run even if it was created outside Chat.
    const linked = (route.has("run") ? owned : history).find(s => s.id === requested);
    if (linked) {
      $("lab-show-archived").checked = Boolean(linked.lab_thread?.archived_at);
      displayHistory();
      void openRun(requested);
    } else {
      lookAt(""); restoreAttachments();
      if (!restoreRemembered && !route.has("run")) rememberChat("");
    }
    const prefix = "/api/research/projects/" + encodeURIComponent(project.id) + "/";
    const config = await SciStationModules.load(project.id);
    if (generation !== token) return;
    enabledModules = config;
    updateComposer();
    const enabled = id => SciStationModules.isEnabled(config, id);
    if (enabled("ai-lab")) ensureModels();
    if (project.global) return;
    const [papers, notes, materials, tasks] = await Promise.all([
      (enabled("paper-library") || enabled("pdf-reader")) ? req("/api/research/papers?project=" + encodeURIComponent(project.id)) : [],
      enabled("wiki") ? req(prefix + "notes") : [], enabled("materials") ? req(prefix + "materials") : [], enabled("tasks") ? req(prefix + "tasks") : []
    ]);
    if (generation !== token) return;
    existingTasks = tasks;
    if (visibleRoom && ownsRun(visibleRoom, project)) { painted = ""; renderRun(visibleRoom); }
    const nextRecords = [
      ...papers.filter(p => p.has_pdf && enabled("pdf-reader")).map(p => ({kind: "paper", id: p.id, label: "论文 PDF · " + p.title})),
      ...papers.filter(() => enabled("paper-library")).map(p => ({kind: "paper-markdown", id: p.id, missing: !p.markdown_source,
        label: "论文 Markdown · " + p.title + (p.markdown_source ? "" : "（待导入或转换）")})),
      ...notes.map(n => ({kind: "note", id: n.id, label: "笔记 · " + n.title})),
      ...materials.filter(m => m.mediaType?.startsWith("text/plain")).map(m => ({kind: "material", id: m.id, label: "材料 · " + m.name}))
    ];
    sources.setRecords(nextRecords);
    $("local-record").replaceChildren(...nextRecords.map((x, i) => new Option(x.label, String(i))));
    sources.chooseRecord();
  }

  function effortOptions() {
    const model = models.find(m => m.id === $("lab-model").value);
    const effort = reasoning.setOptions(SciModelEffort.available(model), effortChoices.get(model?.id));
    if (model && effort) effortChoices.set(model.id, effort);
  }

  function showModelLabel(member) {
    const model = models.find(m => m.id === (member?.model || $("lab-model").value));
    const name = model?.label || member?.label || member?.model || model?.id ||
      (catalogState === "ready" && !models.length ? text("未配置模型", "No model configured") : text("模型", "Model"));
    const effort = member ? member.effort || "auto" : reasoning.value;
    const caption = [name, SciModelEffort.label(effort), autoRetrieve() ? text("自动检索", "Auto retrieval") : text("手动引用", "Manual citations")].filter(Boolean).join(" · ");
    $("lab-model-trigger-text").textContent = caption;
    $("lab-model-trigger").title = caption;
    $("lab-model-trigger").setAttribute("aria-label", text("模型与检索", "Model and retrieval") + " · " + caption);
  }

  function ensureModels() {
    if (catalogState !== "ready") void loadModels().catch(() => {});
  }

  function paintModelOptions(selected) {
    const picker = $("lab-model");
    const options = modelOptions(models);
    if (editingMember && !models.some(model => model.id === selected)) {
      const missing = new Option(text("请选择模型", "Choose a model"), "");
      missing.disabled = true;
      options.unshift(missing);
    }
    picker.replaceChildren(...options);
    picker.value = models.some(item => item.id === selected) ? selected : editingMember ? "" : defaultModel;
    effortOptions();
  }

  $("lab-model-dialog").addEventListener("beforetoggle", event => {
    if (event.newState !== "open") return;
    editingMember = effectiveMember(visibleRoom);
    if (editingMember) effortChoices.set(editingMember.model, editingMember.effort || "auto");
    paintModelOptions(editingMember?.model ?? $("lab-model").value);
    updateComposer();
    ensureModels();
  });

  function draftModelChoice() {
    const model = $("lab-model").value, effort = reasoning.value;
    return model && effort ? {model, effort} : undefined;
  }

  function restoreDraftModel(choice) {
    if (!choice?.model || !choice?.effort) return;
    const owner = {project, thread: active, generation};
    const owns = () => owner.project === project && owner.thread === active && owner.generation === generation && scopeAvailable();
    const restore = () => {
      if (!owns()) return;
      const available = models.find(model => model.id === choice.model);
      if (!available) {
        tell(text("草稿原来选用的模型已不可用，请重新选择。", "The model selected for this draft is unavailable. Choose a model again."));
        return;
      }
      $("lab-model").value = available.id;
      effortChoices.set(available.id, choice.effort);
      effortOptions(); updateComposer();
      if (reasoning.value !== choice.effort) tell(text("原思考档位已不可用，已选用该模型的可用档位。",
        "The draft’s reasoning level is unavailable. The model now uses one of its supported levels."));
    };
    if (models.length) restore();
    else void loadModels().then(restore).catch(error => { if (owns()) tell(error.message); });
  }

  function loadModels() {
    if (modelFlight) return modelFlight;
    $("lab-model-state").textContent = text("正在读取模型目录…", "Loading models…");
    modelFlight = (async () => {
      const catalog = await req(studio + "models");
      const previous = $("lab-model").value;
      models = catalog.models || [];
      defaultModel = models.some(m => m.id === catalog.default_model) ? catalog.default_model : models[0]?.id || "";
      catalogState = "ready";
      paintModelOptions(previous || editingMember?.model);
      $("lab-model-state").textContent = models.length ? "" : text("没有可用模型", "No available models");
    })().catch(error => {
      if (catalogState !== "ready") catalogState = "error";
      $("lab-model-state").textContent = error.message;
      throw error;
    }).finally(() => { modelFlight = null; updateComposer(); });
    return modelFlight;
  }

  function sessionURL(id) { return studio + "sessions/" + encodeURIComponent(id); }
  function effectiveMember(room) {
    return room?.members?.[0] || null;
  }
  function memberLock(room) {
    if (!room) return "";
    if (room.lab_thread?.archived_at) return text("恢复归档后可更改。", "Restore this chat to change its model.");
    if (room.status === "closed" || room.report) return text("对话已结束。", "This chat has ended.");
    if (room.status === "running" || room.agenda_draft_status === "drafting") return text("本轮结束后可更改。", "Change the model after this turn.");
    if (!effectiveMember(room)) return text("模型信息暂时不可用。", "Model details are unavailable.");
    return "";
  }
  async function start(trigger) {
    const data = form(), pid = project?.id, token = generation;
    const consent = sourceConsent(trigger);
    const draft = questionDraft.capture(), expectedDraft = $("question").value;
    if (!data.question) throw Error(text("请先填写研究问题。", "Enter a research question."));
    if (data.seats !== 1) throw Error(text("无法载入单人对话模板。", "Could not load the chat template."));
    if (!project || !scopeAvailable()) throw Error("请选择科研项目或全局会话。");
    if (!SciStationModules.isEnabled(enabledModules, "ai-lab")) throw Error("AI 实验室模块未启用或仍在加载。");
    if (!$("lab-model").value) await loadModels();
    if (consent.signal.aborted || token !== generation || active || !scopeAvailable()) return;
    const member = {model: $("lab-model").value, effort: reasoning.value};
    if (!member.model || !member.effort) throw Error("请先读取模型目录并选择模型。");
    const scope = project.global ? "global" : "";
    const skill = await skillForRun(pid);
    if (consent.signal.aborted || token !== generation || active || !scopeAvailable()) return;
    const topic = ScienceLabHandoff.compose({...data, scope, projectId: pid, skill});
    const used = sources.getSelected().slice(), inherited = sources.getImportedMaterials().slice();
    const materials = await sources.prepare(data.workflow, pid, data.question, null, consent);
    if (!materials || consent.signal.aborted || token !== generation || active || !scopeAvailable()) return;
    // Creating the session records a recoverable ID before the first model call.
    const room = await createSingle(req, project, topic, member, data.mode, materials);
    questionDraft.consume(draft, expectedDraft);
    recentRooms.set(room.id, room);
    if (token !== generation) return;
    retrievalModes.set(retrievalKey(room.id), consent.autoRetrieve);
    history = [room, ...history];
    if (active || consent.signal.aborted) { displayHistory(); return; }
    sources.consumeSelection(used, inherited); consumeResource(data.resource);
    lookAt(room.id);
    rememberChat(room.id);
    void replyDraft.select(project, room.id);
    displayHistory(); renderRun(room);
    try {
      const result = await advance(req, room, "");
      if (token === generation && active === room.id) { renderRun(result); schedule(room.id); }
    } catch (error) {
      throw Error("会话已保存，可从会话记录重新启动。" + error.message);
    }
  }

  function displaySources(room) {
    const entries = [], recorded = new Map();
    for (const [index, material] of (room.materials || []).entries()) {
      const source = recordedSource(material, project?.id, index);
      if (!source) continue;
      recorded.set(source.id, {...source, round: material.added_round || 0});
      const entry = document.createElement("section"), title = document.createElement("h3");
      const quote = document.createElement("blockquote"), link = document.createElement("a");
      entry.className = "ai-source provenance-rail";
      entry.id = "lab-source-" + source.id;
      entry.dataset.labFocusKey = entry.id;
      entry.tabIndex = -1;
      title.textContent = `[${source.id}] · ${source.title}`;
      quote.textContent = source.quote;
      link.href = source.href;
      link.textContent = source.label;
      link.className = "provenance-link";
      link.dataset.labFocusKey = entry.id + "-locator";
      entry.append(title, quote, link);
      entries.push(entry);
    }
    $("lab-citation-items").replaceChildren(...entries);
    $("lab-citations").hidden = !entries.length;
    return recorded;
  }

  function renderRun(room) {
    if (!ownsRun(room, project) || active !== room.id) return;
    if ((room.lab_thread?.revision || 0) < (visibleRoom?.lab_thread?.revision || 0)) return;
    const sameRoom = visibleRoom?.id === room.id;
    visibleRoom = room;
    if (recentRooms.has(room.id)) recentRooms.set(room.id, room);
    const rounds = room.rounds || [];
    const archived = Boolean(room.lab_thread?.archived_at);
    updateComposer();
    $("lab-result").hidden = false;
    SciStationReadReview.update($("lab-read-review"), room);
    $("lab-archive-thread").hidden = archived;
    $("lab-restore-thread").hidden = !archived;
    $("lab-retry").hidden = !canRetry(room);
    $("lab-retry").textContent = rounds.length ? text("重试本轮", "Retry") : text("启动已保存的对话", "Start saved chat");
    $("lab-open").href = "/studio?" + new URLSearchParams(project.global ? {session: room.id} : {project: project.id, session: room.id});
    if (painted === room.updated_at) return;
    painted = room.updated_at;
    const timeline = $("lab-timeline");
    const focused = document.activeElement;
    const focusKey = sameRoom && timeline.contains(focused) ? focused.dataset.labFocusKey : "";
    const focusTop = focusKey ? focused.getBoundingClientRect().top : 0;
    const atEnd = scrollOnOpen || timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 80;
    const usage = room.usage?.schema_version === 1 ? room.usage.summary : null;
    const usageFooter = $("lab-thread-usage");
    usageFooter.hidden = !rounds.length && !usage;
    if (!usageFooter.hidden) {
      renderUsageSummary($("lab-thread-usage-summary"), usage, {
        compact: true, totalsOnly: true,
      });
    }
    const recorded = displaySources(room);
    $("lab-no-turns").hidden = Boolean(rounds.length);
    const turns = [];
    const first = userMessage(project, room.topic, room.created_at, true);
    if (first) turns.push(first);
    for (const round of rounds) {
      if (round.note && !round.lab_run?.retry_of_round) {
        const note = userMessage(project, round.note, round.created_at);
        if (note) turns.push(note);
      }
      for (const turn of round.turns || []) {
        const article = document.createElement("article");
        article.className = "ai-message lab-turn-answer";
        const header = messageHeader(turn.model_label || turn.model || turn.seat, turn.finished_at || turn.started_at);
        const meta = [
          turn.status !== "done" ? statusText(turn.status) : "",
          round.lab_run?.retry_of_round ? text(`重试第 ${round.lab_run.retry_of_round} 轮`, `Retry of turn ${round.lab_run.retry_of_round}`) : ""
        ].filter(Boolean);
        if (meta.length) {
          const label = document.createElement("span");
          label.className = "lab-turn-meta";
          label.textContent = meta.join(" · ");
          header.append(label);
        }
        const structured = turn.status === "done" && projectRows(room.topic, turn.text, room.materials || [], round.number, existingTasks, project.id);
        const body = document.createElement(turn.error ? "p" : "div");
        if (turn.error) body.textContent = turn.error;
        else if (turn.text) {
          SciMarkdown.render(body, structured && !structured.error ? structured.narrative : turn.text, {headingShift: 3, cache: turn.status !== "running"});
          linkRecordedSources(body, recorded, round.number);
          header.append(SciMarkdown.copyButton(turn.text));
        }
        article.append(header, body);
        if (structured) article.append(renderArtifacts(structured));
        const timeline = audit.timeline(room, project, round);
        if (timeline) article.append(timeline);
        if (!project.global && room.status !== "running" && turn.status === "done" && !turn.error && turn.text?.trim()) {
          const owner = project;
          article.append(evidenceInspection({room: room.id, project: owner, model: turn.model,
            output: "round-" + round.number + "-" + turn.seat, req,
            isCurrent: () => project === owner && active === room.id}));
        }
        turns.push(article);
      }
    }
    $("lab-turns").replaceChildren(...turns);
    audit.show(room, project);
    if (focusKey) {
      const target = timeline.querySelector(`[data-lab-focus-key="${CSS.escape(focusKey)}"]`);
      if (target) {
        target.focus({preventScroll: true});
        timeline.scrollTop += target.getBoundingClientRect().top - focusTop;
      }
    } else if (atEnd) {
      const selection = selectionEpoch;
      requestAnimationFrame(() => {
        const focused = document.activeElement;
        if (selection === selectionEpoch && active === room.id && !(timeline.contains(focused) && focused.dataset.labFocusKey)) {
          timeline.scrollTop = timeline.scrollHeight;
        }
      });
    }
    scrollOnOpen = false;
  }

  function schedule(id) { clearTimeout(pollTimer); pollTimer = setTimeout(() => openRun(id), 1000); }
  async function openRun(id) {
    clearTimeout(pollTimer);
    const changed = active !== id;
    lookAt(id);
    if (changed) displayHistory();
    if (!id) { rememberChat(""); $("lab-result").hidden = true; return; }
    const token = generation;
    try {
      const room = await req(sessionURL(id));
      if (token !== generation || active !== id) return;
      if (!ownsRun(room, project)) { lookAt(""); $("lab-result").hidden = true; throw Error("此会话不属于当前项目。"); }
      if (changed && room.conversation_mode === "single") rememberChat(room.id);
      void replyDraft.select(project, room.id);
      renderRun(room); if (room.status === "running") schedule(id);
    } catch (error) { if (token === generation && active === id) { $("lab-opening-chat").hidden = true; tell(error.message); } }
  }

  async function ask(trigger) {
    const room = visibleRoom, id = room?.id, pid = project?.id, token = generation;
    const consent = sourceConsent(trigger);
    const draft = replyDraft.capture(), expectedDraft = $("lab-reply").value;
    const note = expectedDraft.trim(), resource = currentResource();
    if (!scopeAvailable() || !ownsRun(room, project) || room.lab_thread?.archived_at || id !== active || !["ready", "partial"].includes(room.status)) throw Error("请先打开可继续的会话。");
    if (!note) throw Error("请填写追问。");
    const used = sources.getSelected().slice(), inherited = sources.getImportedMaterials().slice();
    const materials = await sources.prepare("", pid, note, room, consent);
    if (!materials || consent.signal.aborted || token !== generation || id !== active || !scopeAvailable()) return;
    const message = ScienceLabHandoff.composeFollowup({question: note, projectId: pid, scope: project.global ? "global" : "", resource});
    const next = await advance(req, room, message, materials);
    replyDraft.consume(draft, expectedDraft);
    if (token === generation && id === active) {
      sources.consumeSelection(used, inherited); consumeResource(resource);
      renderRun(next); schedule(id);
    }
  }

  async function changeThread(action, title = "", target = {room: visibleRoom, owner: project}) {
    const {room, owner} = target;
    if (owner !== project || !ownsRun(room, owner) || active !== room.id) throw Error("请先打开会话。");
    const url = "/api/research/lab/threads/" + encodeURIComponent(room.id) + "?" + scopeQuery(owner);
    const next = await req(url, "PATCH", {action, title, revision: room.lab_thread?.revision || 0});
    recentRooms.set(next.id, next);
    if (owner !== project || active !== next.id) return;
    history = history.map(item => item.id === next.id ? next : item);
    if (action === "archive" && !$("lab-show-archived").checked) {
      await openRun("");
    } else renderRun(next);
    displayHistory();
  }

  async function exportReplay() {
    const room = visibleRoom;
    if (!ownsRun(room, project)) throw Error("请先打开要导出的会话。");
    const scope = project.global ? {scope: "global"} : {project: project.id};
    const url = "/api/research/lab/replay/" + encodeURIComponent(room.id) + "?" + new URLSearchParams(scope);
    const result = await req(url, "POST", {});
    if (result.browser_download) {
      const link = document.createElement("a");
      link.href = url; link.download = "sci-station-run-" + room.id + ".zip"; document.body.append(link); link.click(); link.remove();
    } else if (result.saved) tell("已保存脱敏诊断包。");
  }

  async function retry() {
    const room = visibleRoom, owner = project;
    if (!ownsRun(room, owner) || active !== room.id || !canRetry(room)) return;
    const rounds = room.rounds?.length || 0;
    if (rounds && !confirm("用本轮已保存的输入和当前设置重新运行？项目文件写入仍需另行发起 CLI 编辑并审核。")) return;
    const next = await retryRunAudit(req, room, owner, scopeQuery);
    if (owner === project && active === room.id) { renderRun(next); schedule(room.id); }
  }

  async function cancel() {
    const id = active, token = generation;
    if (!scopeAvailable() || !ownsRun(visibleRoom, project) || visibleRoom.id !== id) return;
    const room = await req(sessionURL(id) + "/cancel", "POST", {});
    if (token === generation && id === active) { renderRun(room); schedule(id); }
  }

  $("local-record").onchange = () => { $("local-page").value = "1"; sources.chooseRecord(); };
  $("local-page").oninput = () => sources.chooseRecord();
  $("lab-model").onchange = () => { effortOptions(); updateComposer(); };
  $("lab-auto-retrieval").onchange = () => {
    retrievalModes.set(retrievalKey(), $("lab-auto-retrieval").checked);
    updateComposer();
  };
  $("local-query").oninput = sources.resetSearch; $("local-search-scope").onchange = sources.updateSearchOptions;
  $("local-rank").onchange = sources.updateSearchOptions;
  $("lab-thread-search").oninput = displayHistory;
  $("lab-show-archived").onchange = displayHistory;
  bind("lab-new-thread", async () => {
    if (active && !canChangeSelection()) return;
    dismissThreadNavigation();
    await openRun("");
    if ($("question").disabled) $("ai-session-title").focus();
    else $("question").focus();
  });
  bind("lab-edit-model", async () => {
    const member = editingMember, room = visibleRoom, owner = project, token = generation;
    const model = $("lab-model").value, effort = reasoning.value;
    if (!member || memberLock(room) || !scopeAvailable() || !model || !effort) return;
    const current = next => token === generation && next?.id === active && ownsRun(next, owner);
    function accept(next) {
      recentRooms.set(next.id, next);
      if (current(next)) {
        history = history.map(item => item.id === next.id ? next : item);
        renderRun(next); displayHistory();
        if (next.status === "running") schedule(next.id);
      }
    }
    let next;
    try {
      next = await req(sessionURL(room.id) + "/members", "POST", {
        seat_id: member.id, model, effort, expected_version: member.version || 0
      });
      accept(next);
    } catch (error) {
      const latest = error.payload?.session;
      if (current(latest)) {
        accept(latest);
        editingMember = effectiveMember(latest);
        if (editingMember) effortChoices.set(editingMember.model, editingMember.effort || "auto");
        paintModelOptions(editingMember?.model);
      }
      throw error;
    }
    if (!current(next)) return;
    const panel = $("lab-model-dialog");
    if (panel.matches(":popover-open")) {
      panel.hidePopover();
      $("lab-model-trigger").focus({preventScroll: true});
    }
  });
  bind("lab-rename-thread", async () => {
    if (!visibleRoom) return;
    renameTarget = {room: visibleRoom, owner: project};
    $("lab-thread-title").value = threadTitle(visibleRoom).slice(0, 96);
    $("lab-rename-error").textContent = "";
    $("lab-rename-dialog").showModal();
    $("lab-thread-title").select();
  });
  $("lab-rename-dialog").addEventListener("close", () => {
    if (!document.querySelector("dialog[open]")) $("lab-draft-trigger").focus({preventScroll: true});
  });
  $("lab-rename-form").onsubmit = async event => {
    event.preventDefault();
    const dialog = $("lab-rename-dialog");
    try {
      if (!renameTarget) return;
      await changeThread("rename", $("lab-thread-title").value, renameTarget);
      dialog.close();
    } catch (error) { $("lab-rename-error").textContent = error.message; }
  };
  bind("lab-archive-thread", async () => { if (confirm("归档此会话？归档记录会保留发言，取消归档后可以继续编辑草稿。")) await changeThread("archive"); });
  bind("lab-restore-thread", () => changeThread("restore"));
  bind("lab-save-question-draft", () => questionDraft.save());
  bind("lab-save-reply-draft", () => replyDraft.save());
  for (const [id, draft, input] of [
    ["lab-discard-question-draft", questionDraft, $("question")],
    ["lab-discard-reply-draft", replyDraft, $("lab-reply")],
  ]) bind(id, async () => { draft.consume(draft.capture(), input.value); await draft.save(); });
  window.addEventListener("pagehide", () => {
    invalidateSourceScope();
    if (!retired) { rememberComposition(); void questionDraft.save(); void replyDraft.save(); }
  });
  bind("local-find", () => sources.findSources()); bind("local-search-more", () => sources.findSources(true));
  bind("local-rebuild", () => sources.runProjectSearch("", true)); bind("local-rebuild-source", () => sources.runProjectSearch("", true, true));
  $("local-search-stop").onclick = sources.abortSearch;
  $("body-sections").onchange = () => { if ($("body-sections").value) sources.showPreview(0, Number($("body-sections").value)).catch(e => tell(e.message)); };
  bind("local-preview", () => sources.showPreview(0, sources.getRecords()[$("local-record").value]?.kind === "paper-markdown" ? Number($("body-line").value) : 0));
  bind("local-add", sources.addSelection);
  bind("local-prev", () => sources.showPreview(Math.max(0, (sources.getPreview()?.offset || 0) - 4000)));
  bind("local-next", () => sources.showPreview((sources.getPreview()?.offset || 0) + chars(sources.getPreview()?.text || "").length));
  bind("lab-models", loadModels); bind("lab-start", start); bind("lab-stop", cancel); bind("lab-resume", ask); bind("lab-export", exportReplay); bind("lab-retry", retry);
  for (const [input, send] of [["question", "lab-start"], ["lab-reply", "lab-resume"]]) $(input).addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault(); $(send).click();
  });

  function drawLanguage() {
    $("question").placeholder = text("输入研究问题…", "Ask a research question…");
    $("lab-reply").placeholder = text("继续追问…", "Ask a follow-up…");
    $("lab-thread-search").placeholder = text("搜索对话", "Search chats");
    for (const id of ["lab-start", "lab-resume", "lab-stop", "lab-draft-trigger"]) {
      $(id).title = $(id).getAttribute("aria-label");
    }
    paintModelOptions($("lab-model").value);
    displayHistory(); updateComposer();
    if (visibleRoom) { painted = ""; renderRun(visibleRoom); }
  }
  drawLanguage(); window.addEventListener("sci:language", drawLanguage);
  function refreshModels() { if (project) void loadModels().catch(() => {}); }
  window.addEventListener("roundtable:models-changed", refreshModels);
  window.addEventListener("pageshow", event => { if (event.persisted) refreshModels(); });

  async function importTransfer(transfer, message) {
    if (retired || active || !project || project.id !== transfer.projectId ||
        (project.conversationGeneration || 0) !== (transfer.projectGeneration || 0) || !SciStationModules.isEnabled(enabledModules, "ai-lab")) {
      throw Error(text("请在同一范围内打开新对话。", "Open a new chat in the same scope."));
    }
    const owner = project;
    await questionDraft.select(owner);
    if (restoringDraft) await restoringDraft;
    if (retired || project !== owner || active || $("question").disabled) throw Error(text("尚不能写入当前草稿。", "The current draft is unavailable."));
    const prior = $("question").value;
    const next = [prior, message].filter(Boolean).join("\n\n");
    if (chars(next).length > 2500) throw Error(text("合并后超过 2,500 字。请缩短转入内容或先整理已有草稿。", "The combined draft exceeds 2,500 characters. Shorten the import or edit the existing draft first."));
    const materials = [...new Map(sources.getImportedMaterials().concat(transfer.materials).map(item => [item.id, item])).values()];
    if (materials.length + sources.getSelected().length > 12) throw Error(text("合并后超过 12 份原文。", "The combined draft exceeds 12 attachments."));
    $("question").value = next;
    $("question").dispatchEvent(new Event("input", {bubbles: true}));
    sources.setImportedMaterials(materials);
    rememberChat("");
  }

  function retireProject(id) {
    if (project?.id !== id) return;
    retired = true; generation++; selectionEpoch++;
    clearTimeout(pollTimer); sources.stopFileUpload();
    audit.show(null, null);
    $("lab-thread-usage").hidden = true;
    questionDraft.retire(); replyDraft.retire(); resetComposition(); updateComposer();
  }

  return {
    selectProject, updateComposer, displayHistory, compositionState, rememberComposition, canChangeSelection, importTransfer, retireProject,
    activeRoom: () => visibleRoom, activeThread: () => active, selectionEpoch: () => selectionEpoch,
    restoringDraft: () => Boolean(restoringDraft),
    hasUnsavedInput: () => Boolean(sources.isUploading() || questionDraft.unsaved() || replyDraft.unsaved()),
    handoffDraftStamp: () => JSON.stringify([active, sources.getSelected().map(item => item.citation), sources.getImportedMaterials().map(item => item.id), currentResource()]),
    saveDraft: () => active ? replyDraft.save() : questionDraft.save(),
    prepareHandoff: async pid => {
      if (sources.isUploading()) throw Error(text("请等文件添加完成后再切换模式。", "Wait for files to finish attaching before switching modes."));
      if (restoringDraft) await restoringDraft;
      return sources.getSelected().length || sources.getImportedMaterials().length ? sources.prepare("", pid) : [];
    },
    hasDraft: () => Boolean(sources.isUploading() || restoringDraft || sources.getSelected().length || sources.getImportedMaterials().length || questionDraft.unsaved() || replyDraft.unsaved())
  };
}
