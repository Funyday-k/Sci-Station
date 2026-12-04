import {SciStationI18n} from "./interface-language.js";
import {SciModelEffort} from "./model-effort.js";
import {modelCapabilityBadges, modelOptions} from "./model-catalog.js";
import {RoundtableIcons} from "./ui-icons.js";

function canEdit(session) {
  return Boolean(session && !["running", "closed"].includes(session.status) &&
    session.agenda_draft_status !== "drafting" && !session.report);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function mount({loadModels, write, acceptSession, membersOf, displayName}) {
  const dialog = element("dialog", "member-editor");
  dialog.setAttribute("aria-labelledby", "member-editor-heading");
  const form = element("form");
  const header = element("header", "dialog-head");
  const heading = element("div");
  const title = element("h2", "", "更改席位");
  title.id = "member-editor-heading";
  const seat = element("p", "member-editor-seat");
  heading.append(title, seat);
  const dismiss = element("button", "btn-icon");
  dismiss.type = "button";
  dismiss.setAttribute("aria-label", SciStationI18n.text("关闭", "Close"));
  dismiss.append(RoundtableIcons.iconNode("close"));
  header.append(heading, dismiss);
  const body = element("div", "dialog-body member-editor-body");
  const modelField = element("div", "member-editor-field");
  const modelLabel = element("label", "", SciStationI18n.text("模型", "Model"));
  const model = element("select");
  model.id = modelLabel.htmlFor = "member-editor-model";
  const capabilities = element("div", "model-capabilities");
  capabilities.id = "member-editor-capabilities";
  capabilities.setAttribute("aria-live", "polite");
  model.setAttribute("aria-describedby", capabilities.id);
  modelField.append(modelLabel, model, capabilities);
  const effortField = element("div", "member-editor-field");
  const effortLabel = element("label", "", SciStationI18n.text("思考程度", "Reasoning effort"));
  const effortControl = element("div", "model-effort-control");
  const slider = element("input");
  slider.id = effortLabel.htmlFor = "member-editor-effort";
  const valueLabel = element("output");
  effortControl.append(slider, valueLabel);
  effortField.append(effortLabel, effortControl);
  const effort = SciModelEffort.bind(slider, valueLabel, () => { failure = ""; buttons(); });
  const impact = element("p", "member-editor-impact");
  impact.setAttribute("aria-live", "polite");
  const status = element("p", "member-editor-status");
  status.setAttribute("role", "status");
  const footer = element("footer", "dialog-footer");
  const leading = element("div", "dialog-footer-leading");
  const trailing = element("div", "dialog-footer-trailing");
  const reload = element("button", "button ghost", "读取最新设置");
  const cancel = element("button", "button secondary", "取消");
  const save = element("button", "button primary", "保存");
  const retry = element("button", "button ghost", "重试目录");
  reload.type = cancel.type = retry.type = "button";
  cancel.autofocus = true;
  save.type = "submit";
  leading.append(retry, reload);
  trailing.append(cancel, save);
  footer.append(leading, trailing);
  body.append(modelField, effortField, impact, status);
  form.append(header, body, footer);
  dialog.append(form);
  document.body.append(dialog);

  let current = null;
  let original = null;
  let opener = null;
  let catalog = new Map();
  let generation = 0;
  let busy = false;
  let loading = false;
  let catalogError = "";
  let failure = "";
  let appBusy = false;

  function latestMember() {
    return current && original && membersOf(current).find(member => member.id === original.id);
  }

  function buttons() {
    const live = latestMember();
    const stale = Boolean(live && (live.version || 0) !== (original.version || 0));
    const locked = !canEdit(current) || appBusy;
    const available = catalog.has(model.value);
    const changed = model.value !== original?.model || effort.value !== (original.effort || "auto");
    model.disabled = busy || loading || Boolean(catalogError) || locked || stale;
    effort.setDisabled(model.disabled || !available);
    save.disabled = busy || loading || locked || stale || !available || !effort.value || !changed;
    dismiss.disabled = cancel.disabled = busy;
    reload.hidden = !stale;
    reload.disabled = busy;
    retry.hidden = !catalogError;
    retry.disabled = loading || busy;
    const message = busy ? "正在保存…" : locked ? "当前会议状态下无法更改席位。" :
      stale ? "这个席位已更新。读取最新设置后可以重新选择。" :
      loading ? "正在读取模型目录…" : catalogError || failure;
    if (status.textContent !== message) status.textContent = message;
    status.toggleAttribute("data-error", !busy && Boolean(failure || catalogError || stale));
    const nextImpact = model.value && model.value !== original.model
      ? "新模型将在该席下次发言时读取共享的公开记录和议题板，并开启自己的会话。原模型的私有上下文留在原会话。"
      : changed && effort.value ? "新的思考程度将在该席下次发言时生效。" : "";
    if (impact.textContent !== nextImpact) impact.textContent = nextImpact;
    impact.hidden = !nextImpact;
  }

  function paintEfforts(desired) {
    const entry = catalog.get(model.value);
    effort.setOptions(SciModelEffort.available(entry), desired);
    capabilities.replaceChildren(...modelCapabilityBadges(entry));
  }

  function paintModels(selected = original.model, preferred = original.effort || "auto") {
    const options = modelOptions(catalog.values(), item =>
      item.label && item.label !== item.id ? `${item.label} · ${item.id}` : item.id);
    if (!catalog.has(original.model)) options.unshift(new Option(
      original.model ? SciStationI18n.text(`${original.model}（当前型号）`, `${original.model} (current model)`)
        : SciStationI18n.text("选择可用模型", "Choose an available model"), original.model,
    ));
    model.replaceChildren(...options);
    model.value = selected;
    paintEfforts(preferred);
    buttons();
  }

  async function refresh() {
    const token = ++generation;
    loading = true;
    catalogError = "";
    buttons();
    try {
      const result = await loadModels();
      if (token !== generation || !dialog.open) return;
      catalog = new Map((result.models || []).filter(item => item.id).map(item => [item.id, item]));
      if (!catalog.size) catalogError = "模型目录暂无可用选项。";
    } catch (_) {
      if (token !== generation || !dialog.open) return;
      catalog = new Map();
      catalogError = "暂时无法读取模型目录。";
    } finally {
      if (token === generation && dialog.open) {
        loading = false;
        paintModels();
      }
    }
  }

  function update(session, writing = false) {
    appBusy = writing;
    if (!dialog.open) return;
    if (session?.id !== current?.id) {
      dialog.close();
      return;
    }
    current = session;
    buttons();
  }

  function open(session, id, trigger) {
    if (!canEdit(session) || appBusy || dialog.open) return false;
    const member = membersOf(session).find(item => item.id === id);
    if (!member) return false;
    current = session;
    original = {...member};
    opener = trigger;
    failure = "";
    catalogError = "";
    catalog = new Map();
    seat.textContent = displayName(id, session);
    paintModels();
    dismiss.setAttribute("aria-label", SciStationI18n.text("关闭", "Close"));
    dialog.showModal();
    refresh();
    return true;
  }

  window.addEventListener("sci:language", () => {
    modelLabel.textContent = SciStationI18n.text("模型", "Model");
    effortLabel.textContent = SciStationI18n.text("思考程度", "Reasoning effort");
    if (dialog.open) paintModels(model.value, effort.value);
  });
  model.addEventListener("change", () => {
    failure = "";
    paintEfforts(effort.value);
    buttons();
  });
  retry.addEventListener("click", refresh);
  reload.addEventListener("click", () => {
    const next = latestMember();
    if (!next) return;
    original = {...next};
    seat.textContent = displayName(next.id, current);
    failure = "";
    paintModels();
    model.focus();
  });
  const close = () => dialog.close();
  dismiss.addEventListener("click", close);
  cancel.addEventListener("click", close);
  dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    generation++;
    busy = loading = false;
    const focus = opener?.isConnected ? opener : document.getElementById(opener?.id);
    focus?.focus({preventScroll:true});
    opener = null;
    current = original = null;
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (save.disabled || !dialog.open) return;
    const id = current.id;
    const token = generation;
    const payload = {seat_id:original.id, model:model.value, effort:effort.value, expected_version:original.version || 0};
    busy = true;
    buttons();
    try {
      const session = await write(id, payload);
      if (token !== generation || !dialog.open) return;
      acceptSession(session);
      dialog.close();
    } catch (error) {
      if (token !== generation || !dialog.open) return;
      const latest = error.payload?.session;
      if (latest?.id === id) acceptSession(latest);
      failure = error.message || "席位更改未保存。";
    } finally {
      if (token === generation && dialog.open) {
        busy = false;
        buttons();
      }
    }
  });
  return {open, update};
}

export const RoundtableMemberEditor = Object.freeze({mount, canEdit});
