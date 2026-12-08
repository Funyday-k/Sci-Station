import { SciStationI18n } from "../shared/interface-language.js";
import { SciModelEffort } from "../shared/model-effort.js";
import { modelOptions } from "../shared/model-catalog.js";
import { ownsRun, threadTitle } from "./lab-run.js";
import { modelSendState } from "./composer-ui.js";

const {text} = SciStationI18n;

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

export function createRunComposer({$, req, tell, scopeAvailable, scopeLabel, getSelection, autoRetrieve,
  updateComposer, acceptEditedRoom, sessionURL}) {
  let models = [], modelFlight = null, defaultModel = "";
  let catalogState = "loading", editingMember = null;
  const effortChoices = new Map();
  const reasoning = SciModelEffort.bind($("lab-effort"), $("lab-effort-value"), effort => {
    effortChoices.set($("lab-model").value, effort);
    updateComposer();
  });

  function paint({active, project, visibleRoom, restoringDraft, scopeReady, enabled, uploading}) {
    const archived = Boolean(visibleRoom?.lab_thread?.archived_at);
    const running = visibleRoom?.status === "running";
    const writable = Boolean(!active || (visibleRoom && !archived && ["ready", "partial"].includes(visibleRoom.status)));
    const sending = Boolean($("lab-start").dataset.labBusy || $("lab-resume").dataset.labBusy);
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
    editingMember = effectiveMember(getSelection().visibleRoom);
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
    const owner = getSelection();
    const owns = () => {
      const {project, active, generation} = getSelection();
      return owner.project === project && owner.active === active && owner.generation === generation && scopeAvailable();
    };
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
      const catalog = await req("/api/studio/models");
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

  async function editModel() {
    const {visibleRoom: room, project: owner, generation: token} = getSelection();
    const member = editingMember;
    const model = $("lab-model").value, effort = reasoning.value;
    if (!member || memberLock(room) || !scopeAvailable() || !model || !effort) return;
    const current = next => {
      const {generation, active} = getSelection();
      return token === generation && next?.id === active && ownsRun(next, owner);
    };
    let next;
    try {
      next = await req(sessionURL(room.id) + "/members", "POST", {
        seat_id: member.id, model, effort, expected_version: member.version || 0
      });
      acceptEditedRoom(next, current(next));
    } catch (error) {
      const latest = error.payload?.session;
      if (current(latest)) {
        acceptEditedRoom(latest, true);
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
  }

  function closeModelPicker() {
    $("lab-model-dialog").hidePopover();
    editingMember = null;
  }

  function resetModel() {
    effortChoices.clear();
    if (defaultModel) $("lab-model").value = defaultModel;
    effortOptions();
  }

  function drawLanguage() {
    $("question").placeholder = text("输入研究问题…", "Ask a research question…");
    $("lab-reply").placeholder = text("继续追问…", "Ask a follow-up…");
    $("lab-thread-search").placeholder = text("搜索对话", "Search chats");
    for (const id of ["lab-start", "lab-resume", "lab-stop", "lab-draft-trigger"]) {
      $(id).title = $(id).getAttribute("aria-label");
    }
    paintModelOptions($("lab-model").value);
  }

  return {paint, loadModels, ensureModels, effortOptions, drawLanguage, draftModelChoice,
    restoreDraftModel, editModel, closeModelPicker, resetModel};
}
