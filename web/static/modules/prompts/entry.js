import { SciContextRail } from "../shell/context-rail.js";
import { SciStationNav } from "../shell/workspace-nav.js";
import { SciShellLayout } from "../shell/shell-navigation.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { promptRequest, promptSurfaceLabel } from "../settings/prompt-settings.js";

const {text} = SciStationI18n;
const node = id => document.getElementById(id);
const label = (tag, value, className) => {
  const element = document.createElement(tag);
  element.textContent = value;
  if (className) element.className = className;
  return element;
};
const builtIn = {
  planner: ["根据当前议题与材料规划圆桌议程。", "Plan a roundtable agenda from the current topic and materials."],
  tool_loop: ["引导讨论、追问和已授权的工具调用。", "Guide discussion, follow-ups and authorized tool calls."],
  paper_summary: ["围绕研究问题精读给定论文并引用证据。", "Read the supplied paper in depth and cite evidence for the research question."],
};

function initializePromptWorkbench() {
  const editor = node("prompt-editor");
  if (!editor) return;
  const tabs = Array.from(node("prompt-surface-tabs").querySelectorAll("[data-surface]"));
  const project = new URL(location.href).searchParams.get("project") || "";
  const dialog = node("prompt-patch-review");
  const apply = node("prompt-patch-apply");
  const discard = node("prompt-patch-discard");
  const close = node("prompt-patch-close");
  const title = node("prompt-title");
  const assist = node("btn-ai-assist-prompts");
  const newTemplate = node("btn-new-prompt-tpl");
  const reload = node("prompt-reload");
  let surface = tabs[0].dataset.surface;
  let library, initialDraft, pending, opener, author, railReady = false;
  let editing = "", busy = false;

  for (const link of document.querySelectorAll("[data-prompt-settings-link]")) {
    const section = link.dataset.promptSettingsLink;
    link.href = SciStationNav.route("/settings", {section: section === "general" ? "" : section, project});
  }

  const status = message => { node("prompt-status").textContent = message; };
  const items = () => library?.templates.filter(template => template.surface === surface) || [];
  const selected = () => items().find(template => template.id === editing);
  const isDirty = () => Boolean(initialDraft && JSON.stringify(readDraft()) !== initialDraft);
  const templateState = template => template.active ? text("默认", "Default")
    : template.enabled ? text("已启用", "Enabled") : text("已停用", "Disabled");

  function readDraft() {
    return {
      id: editing, surface,
      title: title.value.trim(), description: node("prompt-description").value.trim(),
      system: node("prompt-system").value.trim(), body: node("prompt-body").value.trim(),
      enabled: node("prompt-enabled").checked, active: node("prompt-active").checked,
    };
  }

  function fillDraft(template) {
    editing = template?.id || "";
    title.value = template?.title || "";
    node("prompt-description").value = template?.description || "";
    node("prompt-system").value = template?.system || "";
    node("prompt-body").value = template?.body || "";
    node("prompt-enabled").checked = template?.enabled ?? true;
    node("prompt-active").checked = template?.active ?? false;
    node("prompt-active").disabled = !node("prompt-enabled").checked;
    initialDraft = JSON.stringify(readDraft());
  }

  function enableControls() {
    const enabled = Boolean(library) && !busy;
    node("prompt-editor-fields").disabled = !enabled;
    newTemplate.disabled = !enabled;
    assist.disabled = !enabled || !railReady;
    node("btn-restore-builtin-prompt").disabled = !enabled || !items().some(item => item.active);
    node("btn-prompt-duplicate").disabled = !enabled || !editing;
    node("btn-prompt-delete").disabled = !enabled || !editing || items().length < 2;
    node("prompt-delete-hint").hidden = !editing || items().length > 1;
    for (const tab of tabs) tab.disabled = busy;
    for (const button of node("prompt-template-list").querySelectorAll("button")) button.disabled = busy;
    close.disabled = discard.disabled = apply.disabled = busy;
  }

  function render() {
    const tab = tabs.find(tab => tab.dataset.surface === surface);
    for (const button of tabs) {
      button.setAttribute("aria-selected", String(button === tab));
      button.tabIndex = button === tab ? 0 : -1;
    }
    node("prompt-surface-panel").setAttribute("aria-labelledby", tab.id);
    const current = items().find(item => item.active);
    const defaultBody = node("prompt-default-body");
    node("prompt-default-title").textContent = current?.title || text("内置提示词", "Built-in prompt");
    defaultBody.textContent = current
      ? [current.system, current.body].filter(Boolean).join("\n")
      : text(...builtIn[surface]);
    const list = node("prompt-template-list");
    const restoreFocus = list.contains(document.activeElement);
    list.replaceChildren(...items().map(template => {
      const row = document.createElement("li");
      const button = label("button", "", "button secondary prompt-template-choice");
      button.type = "button";
      button.dataset.template = template.id;
      button.setAttribute("aria-pressed", String(template.id === editing));
      const heading = label("span", "", "prompt-actions");
      heading.append(label("strong", template.title), label(
        "span", templateState(template), template.active ? "status-badge status-badge--accent" : "badge"
      ));
      button.append(heading);
      if (template.description) button.append(label("small", template.description));
      row.append(button);
      return row;
    }));
    node("prompt-template-empty").hidden = !library || list.childElementCount > 0;
    node("prompt-editing-badge").textContent = editing ? selected()?.title : text("新模板", "New template");
    enableControls();
    if (restoreFocus) Array.from(list.querySelectorAll("button"))
      .find(button => button.dataset.template === editing)?.focus({preventScroll: true});
  }

  function openEditor(id) {
    editing = id ?? items().find(template => template.active)?.id ?? items()[0]?.id ?? "";
    fillDraft(selected());
    render();
  }

  async function load({retainDraft = false} = {}) {
    const draft = retainDraft && initialDraft ? readDraft() : null;
    const oldInitialDraft = initialDraft;
    reload.hidden = true;
    try {
      library = await promptRequest();
      if (draft) {
        fillDraft({...draft, id: selected()?.id || ""});
        initialDraft = oldInitialDraft;
        render();
      } else {
        openEditor();
      }
    } catch (error) {
      status(error.message);
      reload.hidden = false;
    }
  }

  function mayLeaveDraft() {
    if (pending || busy) return false;
    return !isDirty() || window.confirm(text("放弃未保存的修改？", "Discard unsaved changes?"));
  }

  function changeEditor(id) {
    author?.close();
    openEditor(id);
    status("");
  }

  function switchSurface(next) {
    if (surface === next || !mayLeaveDraft()) return false;
    surface = next;
    changeEditor();
    return true;
  }

  function versionBlock(heading, item) {
    const column = label("section", "");
    column.append(label("h3", heading));
    if (!item) {
      column.append(label("p", text("无模板", "No template")));
      return column;
    }
    column.append(label("pre", [
      item.title, item.description, "v" + item.version + " · " + templateState(item), item.system, item.body,
    ].filter(Boolean).join("\n\n")));
    return column;
  }

  function renderReview() {
    const {review, action, fromAI} = pending;
    const description = fromAI
      ? text("确认后保存 AI 草稿并设为此用途默认。", "Confirm to save the AI draft as the default for this use.")
      : {
        edit: text("确认后将保存以下修改。", "Confirm to save the changes below."),
        remove: text("确认后将删除所选模板。", "Confirm to delete the selected template."),
        restore: text("恢复此用途的内置提示词，已保存的模板仍可重新启用。", "Restore the built-in prompt for this use. You can still enable a saved template."),
      }[action];
    node("prompt-patch-reason").textContent = promptSurfaceLabel(review.surface) + " · " + description;
    node("prompt-patch-changes").replaceChildren(...review.changes.map(change => {
      const row = document.createElement("div");
      row.className = "prompt-patch-versions";
      row.append(versionBlock(text("保存前", "Before"), change.before), versionBlock(text("应用后", "After"), change.after));
      return row;
    }));
  }

  function manualEditsMessage() {
    return text("请先保存手动修改，或选择一个已保存的模板。", "Save your manual edits first, or select a saved template.");
  }

  async function preview(action, template, trigger, {fromAI = false, revision = library.revision} = {}) {
    if (busy || pending) return;
    if (fromAI && isDirty()) return status(manualEditsMessage());
    busy = true;
    enableControls();
    status("");
    try {
      const review = await promptRequest("/preview", {revision, action, template});
      pending = {review, action, fromAI, template};
      apply.classList.toggle("primary", action !== "remove");
      apply.classList.toggle("danger", action === "remove");
      opener = trigger;
      node("prompt-patch-status").textContent = "";
      renderReview();
      dialog.showModal();
    } catch (error) {
      if (error.status === 409) {
        author?.close();
        await load({retainDraft: isDirty()});
        status(text("提示词库已更新，请核对后重试。", "The prompt library changed. Review it and try again."));
      } else {
        status(error.message);
      }
    } finally {
      busy = false;
      enableControls();
      if (dialog.open) discard.focus();
    }
  }

  async function decide(action) {
    if (!pending || busy) return;
    if (action === "apply" && pending.fromAI && isDirty()) {
      node("prompt-patch-status").textContent = manualEditsMessage();
      return;
    }
    busy = true;
    enableControls();
    let completed = false;
    try {
      const {review, action: requested, template} = pending;
      library = await promptRequest("/decision", {id: review.id, action});
      if (action === "apply") {
        const id = requested === "edit" && !template.id
          ? review.changes.find(change => !change.before)?.after?.id
          : requested === "remove" ? undefined : editing;
        author?.close();
        openEditor(id);
        status(text("提示词库已保存。", "Prompt library saved."));
      } else {
        status(text("已取消修改。", "Changes cancelled."));
      }
      completed = true;
    } catch (error) {
      if (error.status === 409) {
        author?.close();
        await load({retainDraft: isDirty()});
        status(text("此审核已失效，请重新预览。", "This review expired. Preview the changes again."));
        completed = true;
      } else {
        node("prompt-patch-status").textContent = error.message;
      }
    } finally {
      busy = false;
      enableControls();
      if (completed) {
        pending = null;
        dialog.close();
      }
    }
  }

  function openAuthor() {
    if (author || busy || !library) return;
    const revision = library.revision;
    const item = selected();
    const purpose = promptSurfaceLabel(surface);
    const target = item ? text(`已保存的模板「${item.title}」`, `the saved template “${item.title}”`)
      : text("一套新的提示词模板", "a new prompt template");
    const initialPrompt = text(
      `请通过访谈帮我为「${purpose}」完善${target}。请先询问具体场景、角色约束、输出结构与边界要求，逐步和我核对。等我确认满意后，再生成可审核保存的提示词修改建议。`,
      `Interview me to develop ${target} for ${purpose}. Ask about the scenario, role constraints, output structure and boundaries. Refine the requirements with me. Once I confirm them, propose a template I can review and save.`
    );
    const turns = [];
    const controller = new AbortController();
    const activeSurface = surface;
    let draft, priorDraft;
    const updateAction = () => {
      if (!draft) return author?.setAction(null);
      const template = {...draft, surface: activeSurface, id: item?.id || "", enabled: true, active: true};
      author?.setAction(text("审核并保存草稿", "Review and save draft"), trigger => {
        void preview("edit", template, trigger || assist, {fromAI: true, revision});
      });
    };
    author = SciContextRail.openPromptAuthor({
      trigger: assist,
      initialPrompt,
      onClose() { controller.abort(); author = null; },
      async send(message, {model, effort}) {
        author?.setAction(null);
        const history = turns.length > 14 ? [...turns.slice(0, 2), ...turns.slice(-12)] : turns;
        const conversation = [...history, {role: "user", text: message}];
        try {
          const result = await promptRequest("/author", {
            revision, surface: activeSurface, template_id: item?.id || "", project,
            model, effort, language: SciStationI18n.language, turns: conversation, prior_draft: priorDraft,
          }, {signal: controller.signal});
          if (controller.signal.aborted) return "";
          turns.splice(0, turns.length, ...conversation, {role: "assistant", text: result.message});
          draft = result.draft;
          if (draft) priorDraft = draft;
          updateAction();
          return result.message;
        } catch (error) {
          if (error.status === 409) {
            author?.close();
            await load({retainDraft: isDirty()});
            status(text("提示词库已更新，请重新开启协作。", "The prompt library changed. Restart the interview."));
          } else {
            updateAction();
          }
          throw error;
        }
      },
    });
    if (!author) status(text("此范围未启用 AI 对话。", "AI Chat is unavailable in this scope."));
  }

  node("prompt-surface-tabs").addEventListener("click", event => {
    const tab = event.target.closest("[data-surface]");
    if (tab) switchSurface(tab.dataset.surface);
  });
  node("prompt-surface-tabs").addEventListener("keydown", event => {
    const index = tabs.indexOf(event.target);
    if (index < 0) return;
    const next = {ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1}[event.key];
    if (next === undefined) return;
    event.preventDefault();
    if (switchSurface(tabs[next].dataset.surface)) tabs[next].focus();
  });
  node("prompt-template-list").addEventListener("click", event => {
    const button = event.target.closest("[data-template]");
    if (button && button.dataset.template !== editing && mayLeaveDraft()) changeEditor(button.dataset.template);
  });
  newTemplate.addEventListener("click", () => {
    if (!mayLeaveDraft()) return;
    changeEditor("");
    title.focus();
  });
  editor.addEventListener("submit", event => {
    event.preventDefault();
    if (isDirty()) void preview("edit", readDraft(), node("btn-prompt-save-manual"));
    else status(text("暂无需要保存的修改。", "There are no changes to save."));
  });
  node("prompt-enabled").addEventListener("change", event => {
    const active = node("prompt-active");
    active.disabled = !event.target.checked;
    if (active.disabled) active.checked = false;
  });
  node("btn-restore-builtin-prompt").addEventListener("click", event => {
    if (mayLeaveDraft()) void preview("restore", {surface}, event.currentTarget);
  });
  node("btn-prompt-delete").addEventListener("click", event => {
    if (selected() && mayLeaveDraft()) void preview("remove", {id: editing, surface}, event.currentTarget);
  });
  node("btn-prompt-duplicate").addEventListener("click", event => {
    const template = selected();
    if (!template || !mayLeaveDraft()) return;
    const suffix = text("（副本）", " (copy)");
    const copyTitle = Array.from(template.title).slice(0, 80 - Array.from(suffix).length).join("") + suffix;
    void preview("edit", {...template, id: "", title: copyTitle, active: false}, event.currentTarget);
  });
  assist.addEventListener("click", () => {
    if (isDirty()) {
      status(manualEditsMessage());
      return;
    }
    openAuthor();
  });
  reload.addEventListener("click", () => void load());
  apply.addEventListener("click", () => void decide("apply"));
  const cancel = () => { void decide("discard"); };
  discard.addEventListener("click", cancel);
  close.addEventListener("click", cancel);
  dialog.addEventListener("cancel", event => { event.preventDefault(); cancel(); });
  dialog.addEventListener("close", () => {
    (opener?.isConnected && !opener.disabled && !opener.closest("[hidden]") ? opener : title).focus({preventScroll: true});
    opener = null;
  });
  window.addEventListener("sci:language", () => {
    document.title = text("提示词管理", "Prompt management") + " · Sci-Station";
    render();
    if (pending) renderReview();
  });
  window.addEventListener("beforeunload", event => {
    if (!isDirty()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  function updateRailAvailability() {
    railReady = Boolean(SciContextRail?.openPromptAuthor && SciShellLayout?.state);
    enableControls();
  }
  window.addEventListener("DOMContentLoaded", updateRailAvailability, {once: true});
  window.addEventListener("sci:shell-layout", updateRailAvailability);
  updateRailAvailability();
  void load();
}

initializePromptWorkbench();
