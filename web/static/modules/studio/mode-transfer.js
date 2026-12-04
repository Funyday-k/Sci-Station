// Studio <-> Lab mode-transfer payload helpers and import/export controller (#79).

import { SciShellLayout } from "../shell/shell-navigation.js";
import { readJSON, requestResponse } from "../shared/http.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { SciStationNav } from "../shell/workspace-nav.js";
import { ScienceLabHandoff } from "../shared/lab-handoff.js";
import { modeFollowupKey, modeMaterialIDs, modeMaterialStamp } from "./setup.js";

const charLength = (value) => Array.from(value).length;
const i18nText = SciStationI18n.text;

export const materialLimit = 12;

function excerpt(value, limit) {
  const chars = Array.from(value.trim());
  return chars.length <= limit ? chars.join("") : chars.slice(0, limit - 1).join("") + "…";
}

export function roundtableMaterials(room, materials) {
  return [...new Map((room?.materials || []).concat(materials).map(({ id, name }) => [id, { id, name }])).values()];
}

export function roundtableTransfer({ room, projectId, draft, materials, textOnly = false }) {
  const selected = textOnly ? [] : roundtableMaterials(room, materials);
  if (selected.length > materialLimit) {
    throw Error(i18nText(
      "切换模式最多可带入 12 份附件。请移除草稿中不需要的附件，或从新草稿切换。",
      "A mode switch can carry up to 12 attachments. Remove unused draft attachments or switch from a new draft.",
    ));
  }
  let context = "";
  if (room) {
    context = i18nText("圆桌议题", "Roundtable topic") + "\n" + excerpt(room.topic || "", 570);
    if (draft.trim()) context += "\n\n" + i18nText("未发送的追问", "Unsent follow-up") + "\n" + excerpt(draft, 360);
    const turns = (room.rounds || []).flatMap((round) => (round.turns || []).flatMap((turn) => (
      turn.status === "done" && !turn.error && turn.text?.trim()
        ? [{ round: round.number, name: turn.model_label || turn.model || turn.seat, body: turn.text }]
        : []
    )));
    const heading = "\n\n" + i18nText("最近已完成的公开发言", "Recent completed public messages");
    let messages = "";
    for (const turn of turns.reverse()) {
      const label = "\n\n" + i18nText("第 " + turn.round + " 轮", "Round " + turn.round) + " · " + excerpt(turn.name || "", 60) + "\n";
      const remaining = 1800 - charLength(context + heading + messages + label);
      if (remaining < 90) break;
      messages = label + excerpt(turn.body, Math.min(460, remaining)) + messages;
    }
    if (messages) context += heading + messages;
  } else if (draft.trim()) {
    context = i18nText("未发送的圆桌议题", "Unsent Roundtable topic") + "\n" + excerpt(draft, 1750);
  }
  if (!context && selected.length) {
    context = i18nText("从圆桌草稿选取的附件", "Attachments selected from the Roundtable draft");
  }
  return { projectId, sourceSessionId: room?.id || "", context, materials: selected };
}

export function appendTransfer(input, materials, incoming) {
  const prior = input.trim() ? input : "";
  const next = prior.endsWith(incoming.context) ? input : [prior, incoming.context].filter(Boolean).join("\n\n");
  if (charLength(next) > 12000) {
    throw Error(i18nText("合并后超过 12,000 字。请缩短当前议题后重试。", "The combined draft exceeds 12,000 characters. Shorten the current topic and try again."));
  }
  const rows = new Map(materials.map((material) => [material.id, material]));
  for (const item of incoming.materials) if (!rows.has(item.id)) rows.set(item.id, item);
  if (rows.size > materialLimit) {
    throw Error(i18nText("合并后超过 12 个附件。请先移除不需要的附件。", "The combined draft exceeds 12 attachments. Remove unused attachments first."));
  }
  return { topic: next, materials: [...rows.values()] };
}

export function createModeTransferController(deps) {
  const { $, state, api, showError } = deps;
  const conversationGeneration = (id) => deps.getProjects().available().find((project) => project.id === id)?.conversationGeneration || 0;
  let switchingToSingle = false;

  async function modeWorkspace() {
    const response = await requestResponse("/api/health");
    const info = response.ok && await readJSON(response);
    if (!info?.workspace) throw Error(i18nText("无法确认当前工作区。", "Could not identify the current workspace."));
    return info.workspace;
  }

  async function checkModeMaterials(data, fromSingle = false) {
    const result = await api("/materials/transfer-check", {
      sessionId: data.sourceSessionId,
      projectId: data.projectId,
      materialIds: modeMaterialIDs(data.materials),
    });
    if (fromSingle && data.sourceSessionId && !result.sourceIsSingle) {
      throw Error(i18nText("原会话不属于当前范围。", "The original chat is outside this scope."));
    }
    return result.materials;
  }

  function chooseModeTextOnly(count) {
    const dialog = $("studio-mode-overflow");
    $("studio-mode-overflow-summary").textContent = i18nText(
      `当前共有 ${count} 份附件，切换时最多可带入 ${materialLimit} 份。选择仅带入文本，附件会留在原圆桌和草稿。`,
      `There are ${count} attachments. A mode switch can carry up to ${materialLimit}. If you continue with text only, the attachments stay in the original Roundtable and its draft.`,
    );
    dialog.showModal();
    return new Promise((resolve) => {
      const listeners = new AbortController();
      // The browser queues the close event after the dialog is already hidden.
      function finish(event, choice) {
        event.preventDefault();
        listeners.abort();
        dialog.close(choice);
        resolve(choice === "text-only");
      }
      dialog.addEventListener("submit", (event) => finish(event, event.submitter?.value || ""), { signal: listeners.signal });
      dialog.addEventListener("cancel", (event) => finish(event, ""), { signal: listeners.signal });
    });
  }

  function clearModeFollowup(id) {
    try { sessionStorage.removeItem(modeFollowupKey(id, state.workspace)); } catch {}
  }

  function retainDraft() {
    if (state.rebinding || state.writing || state.loadingSession) return false;
    const room = state.session;
    const materials = room ? deps.getRunMaterials() : deps.getCreateMaterials();
    if (materials.busy() || materials.failed()) {
      showError(Error(i18nText("请等附件上传完成，或移除失败的附件。", "Wait for uploads to finish or remove failed attachments.")));
      return false;
    }
    if (!room) return deps.getSetup()?.retainDraft() ?? true;
    const note = $("run-note").value;
    const ready = materials.ready();
    try {
      if (note || ready.length) {
        if (!state.workspace) throw Error("Workspace unavailable");
        sessionStorage.setItem(modeFollowupKey(room.id, state.workspace), JSON.stringify({
          workspace: state.workspace, projectId: room.project_id || "",
          projectGeneration: conversationGeneration(room.project_id), note, materials: ready,
        }));
      } else {
        clearModeFollowup(room.id);
      }
      return true;
    } catch {
      showError(Error(i18nText("无法保留本会话的草稿，请复制后再离开。", "Could not retain this draft. Copy it before leaving.")));
      return false;
    }
  }

  function restoreModeFollowup(room) {
    try {
      if (!state.workspace) return;
      const key = modeFollowupKey(room.id, state.workspace);
      const legacyKey = modeFollowupKey(room.id);
      const current = sessionStorage.getItem(key);
      const raw = current || sessionStorage.getItem(legacyKey);
      const saved = JSON.parse(raw);
      if (
        !saved || (saved.workspace && saved.workspace !== state.workspace) || saved.projectId !== (room.project_id || "") ||
        (saved.projectGeneration || 0) !== conversationGeneration(saved.projectId) ||
        room.status === "closed"
      ) return;
      if (!current) {
        sessionStorage.setItem(key, JSON.stringify({...saved, workspace: state.workspace}));
        sessionStorage.removeItem(legacyKey);
      }
      $("run-note").value = saved.note;
      deps.getRunMaterials().set(saved.materials);
      $("run-note").dispatchEvent(new Event("input", { bubbles: true }));
    } catch {
      // The meeting is still readable if the optional tab draft is unavailable.
    }
  }

  function bindModeTransferListeners() {
    window.addEventListener("sci:change-ai-mode", (event) => {
      if (event.detail?.mode !== "single") return;
      if (!retainDraft()) event.preventDefault();
    });
    document.querySelectorAll("[data-studio-transfer-to-chat]").forEach((button) => button.addEventListener("click", transferToChat));
  }

  async function transferToChat() {
    if (switchingToSingle || state.rebinding) return;
    switchingToSingle = true;
    try {
      if (state.writing || state.loadingSession) return;
      const room = state.session;
      if (state.selected && !room) return;
      if (room?.project && !room.project_id) {
        throw Error(i18nText(
          "先将旧会话关联到科研项目，再切换模式带入上下文。",
          "Link this older meeting to a research project before transferring its context.",
        ));
      }
      const chosenProject = room?.project_id || (room ? "" : deps.getProjects().available().find((project) => project.id === state.activeProject)?.id) || "";
      const projectGeneration = conversationGeneration(chosenProject);
      const next = { project: chosenProject, scope: chosenProject ? "" : "global" };
      const materials = room ? deps.getRunMaterials() : deps.getCreateMaterials();
      if (materials.busy() || materials.failed()) {
        throw Error(i18nText(
          "请等附件上传完成，或移除上传失败的附件后重试。",
          "Wait for attachments to finish uploading or remove failed uploads and try again.",
        ));
      }
      const box = room ? $("run-note") : state.draftOpen ? $("new-topic") : null;
      const draft = box?.value || "";
      const ready = materials.ready();
      const pendingStamp = modeMaterialStamp(ready);
      const boundStamp = modeMaterialStamp(room?.materials || []);
      const owner = state.activeProject;
      const sameSource = () => !state.rebinding &&
        conversationGeneration(chosenProject) === projectGeneration &&
        state.activeProject === owner &&
        state.session?.id === room?.id &&
        !state.writing &&
        state.view === "table";
      const draftChanged = () => materials.busy() || materials.failed() || (box?.value || "") !== draft ||
        modeMaterialStamp(materials.ready()) !== pendingStamp ||
        modeMaterialStamp(state.session?.materials || []) !== boundStamp;
      const changedError = () => Error(i18nText("草稿已更改，请重新切换模式。", "The draft changed. Try the mode switch again."));
      const count = roundtableMaterials(room, ready).length;
      const textOnly = count > materialLimit;
      if (textOnly && !(await chooseModeTextOnly(count))) return;
      if (!sameSource()) return;
      if (draftChanged()) throw changedError();
      const data = roundtableTransfer({ room, projectId: chosenProject, draft, materials: ready, textOnly });
      if (data.context) {
        const [workspace, verified] = await Promise.all([modeWorkspace(), checkModeMaterials(data)]);
        if (!sameSource()) return;
        if (draftChanged()) throw changedError();
        if (!retainDraft()) return;
        ScienceLabHandoff.writeModeTransfer("single", { ...data, workspace, projectGeneration, materials: verified });
        next.fromRoundtable = "1";
      }
      await SciShellLayout.flushSessionSidebar();
      location.assign(SciStationNav.route("/lab", next));
    } catch (error) {
      showError(error);
    } finally {
      switchingToSingle = false;
    }
  }

  async function showLabModeImport(entry) {
    const panel = $("studio-mode-import");
    panel.hidden = true;
    if (entry.searchParams.get("fromLab") !== "1" || state.selected || !state.draftOpen || $("create-form").hidden) return;
    const owner = state.activeProject;
    const projectId = owner === "@global" ? "" : owner;
    const projectGeneration = conversationGeneration(projectId);
    const scope = { workspace: await modeWorkspace(), projectId, projectGeneration };
    const received = ScienceLabHandoff.readModeTransfer("roundtable", scope);
    if (!received) return;
    const stamp = JSON.stringify(received);
    const current = () => !state.rebinding &&
      conversationGeneration(projectId) === projectGeneration &&
      state.activeProject === owner &&
      state.draftOpen &&
      !state.selected &&
      !state.writing &&
      JSON.stringify(ScienceLabHandoff.readModeTransfer("roundtable", scope)) === stamp;
    const data = { ...received, materials: await checkModeMaterials(received, true) };
    if (!current()) return;
    const link = $("studio-mode-source");
    link.hidden = !data.sourceSessionId;
    if (data.sourceSessionId) {
      const route = SciStationNav.route("/lab", { project: projectId, scope: projectId ? "" : "global", run: data.sourceSessionId });
      link.href = route;
      data.context += "\n\n" + i18nText("原单人会话", "Original single chat") + " " + route;
    }
    $("studio-mode-context").textContent = data.context;
    $("studio-mode-attachments").replaceChildren(...data.materials.map((item) => {
      const li = document.createElement("li");
      li.textContent = item.name;
      return li;
    }));
    function finish() {
      ScienceLabHandoff.clearModeTransfer("roundtable");
      panel.hidden = true;
      const url = new URL(location.href);
      url.searchParams.delete("fromLab");
      url.searchParams.delete("scope");
      SciStationNav.commitURL(url, "replace");
    }
    $("studio-mode-dismiss").onclick = () => { if (current()) finish(); };
    const apply = $("studio-mode-apply");
    const createMaterials = deps.getCreateMaterials();
    apply.onclick = async () => {
      if (!current() || apply.disabled) return;
      apply.disabled = true;
      try {
        const verified = await checkModeMaterials(received, true);
        if (!current()) return;
        if (JSON.stringify(verified) !== JSON.stringify(data.materials)) {
          throw Error(i18nText("附件已更改，请重新打开转换预览。", "The attachments changed. Open the transfer preview again."));
        }
        if (createMaterials.busy() || createMaterials.failed()) {
          throw Error(i18nText("请等附件处理完成后重试。", "Wait for attachments to finish and try again."));
        }
        const box = $("new-topic");
        const topic = box.value;
        const materials = createMaterials.ready();
        const draft = appendTransfer(topic, materials, data);
        box.value = draft.topic;
        createMaterials.set(draft.materials);
        box.dispatchEvent(new Event("input", { bubbles: true }));
        finish();
        box.focus();
      } catch (error) {
        showError(error);
      } finally {
        apply.disabled = false;
      }
    };
    panel.hidden = false;
  }

  return {
    modeWorkspace,
    retainDraft,
    clearModeFollowup,
    restoreModeFollowup,
    showLabModeImport,
    bindModeTransferListeners,
  };
}
