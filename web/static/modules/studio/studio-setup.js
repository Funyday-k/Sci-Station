import { RoundtableIcons } from "../shared/ui-icons.js";
import { SciModelEffort } from "../shared/model-effort.js";
import { modelSource, sourceTitle } from "../shared/model-catalog.js";
import { SciStationI18n } from "../shared/interface-language.js";
import { mountContinuous } from "./continuous.js";
import { RoundtableSeating } from "./seating-plan.js";
import { createSetupDirectory, orderedSources, make } from "./setup-directory.js";

const $ = (id) => document.getElementById(id);
const presetDefs = [
  ["work", "项目协作", "Collaboration", "接续工作，复核改动", "Continue work and review changes", "route"],
  ["review", "方案评审", "Design review", "提出方案，检验异议", "Propose options and test objections", "search"],
  ["prioritize", "优先级排序", "Prioritize", "比较标准，排列次序", "Compare criteria and rank items", "agenda"],
  ["forum", "多方权衡", "Trade-offs", "比较立场，保留分歧", "Compare stances and keep disagreements", "chat"],
];
const effortName = value => SciModelEffort.label(value);
const {text} = SciStationI18n;

function mount({api, loadModels = () => api("/models"), assetFor, storageGet, storageSet, materials, onRosterChange, subagentsEnabled = () => true}) {
  const form = $("create-form");
  const continuous = mountContinuous("create", {storageGet, storageSet});
  const continuousToggle = $("create-continuous-enabled");
  const draftsKey = "studio.setup-drafts.v1";
  function readDrafts() {
    try {
      const stored = JSON.parse(storageGet(draftsKey) || "{}");
      if (stored && typeof stored === "object" && !Array.isArray(stored)) return stored;
    } catch (_) {}
    return {};
  }
  let draftKey = null, scope = null, members = [], preset = "work", selectionTouched = false;
  let lastDraftSeat = 0, editingMember = null, directoryOpener = null;
  const seatTriggers = new Map();
  let models = [], modelIndex = new Map(), defaultModel = "", loading = false, issue = "", writing = false;
  let request = 0, directoryLoaded = false;

  function save() {
    if (draftKey === null) return true;
    const drafts = readDrafts();
    drafts[draftKey] = {topic: $("new-topic").value, members, preset, selectionTouched, lastDraftSeat};
    const attachments = materials?.ready() || [];
    if (attachments.length) {
      drafts[draftKey].materials = attachments.map(({id, name, mime, size, read_status}) => ({
        id, name, mime, size, read_status,
      }));
    }
    const value = JSON.stringify(drafts);
    storageSet(draftsKey, value);
    return storageGet(draftsKey) === value;
  }
  function mentionMembers() {
    if (draftKey === null) return [];
    return members.map(({model, label, draftSeat}) => ({
      id: "seat-" + draftSeat,
      label: `${label || modelIndex.get(model)?.label || model} · ${text("席位", "Seat")} ${draftSeat}`,
      model,
    }));
  }
  function syncPickerPlacement() {
    const picker = $("member-picker");
    const empty = members.length === 0;
    $("seats-section").classList.toggle("is-empty", empty);
    $("seating-empty").hidden = !empty;
    $("seating-workspace").hidden = empty;
    picker.className = "button secondary small";
    $("member-header-actions").replaceChildren(picker);
  }
  function syncTriggerExpanded(open) {
    $("member-picker").setAttribute("aria-expanded", String(open && !editingMember));
    for (const [member, trigger] of seatTriggers) {
      trigger.setAttribute("aria-expanded", String(open && editingMember === member));
    }
  }
  function setDirectory(open, targetMember = null, opener = null) {
    editingMember = open ? targetMember : null;
    if (open) directoryOpener = opener || $("member-picker");
    $("member-directory").hidden = !open;
    syncTriggerExpanded(open);
    const badge = $("member-directory-target");
    if (editingMember) {
      const seatIndex = members.indexOf(editingMember);
      badge.hidden = false;
      badge.textContent = text(`更换第 ${seatIndex + 1} 席`, `Replace seat ${seatIndex + 1}`);
    } else {
      badge.hidden = true;
      badge.textContent = "";
    }
    if (open) {
      paintOptions();
      $("member-search").focus({preventScroll:true});
    }
  }
  function closeDirectory(restoreFocus = false) {
    const opener = directoryOpener;
    directoryOpener = null;
    setDirectory(false);
    if (restoreFocus) (opener || $("member-picker"))?.focus({preventScroll:true});
  }
  function validMember(member) {
    const model = modelIndex.get(member.model);
    return !!model && (member.effort === "auto" || model.efforts?.includes(member.effort));
  }
  function canSubmit() {
    return draftKey !== null && !loading && !issue && members.length > 0 &&
      members.every(validMember) && !materials?.busy() && !materials?.failed();
  }
  function paintStatus() {
    const emptyCatalog = directoryLoaded && !loading && !models.length;
    $("setup-empty-models").hidden = !emptyCatalog;
    $("member-picker").disabled = loading || !models.length;
    if (emptyCatalog) {
      $("seating-empty").hidden = true;
      $("seating-workspace").hidden = true;
    }
    const unavailable = members.some(member => !validMember(member));
    $("member-status").textContent = loading
      ? text("正在读取模型…", "Loading models…")
      : emptyCatalog ? "" : issue || (unavailable ? text("已选型号或思考程度不可用，请调整席位。", "A selected model or effort is unavailable.") : "");
    $("retry-members").hidden = loading || !issue || emptyCatalog;
    $("single-seat-hint").hidden = members.length !== 1 || !subagentsEnabled();
    $("create-submit").disabled = writing || !canSubmit();
  }
  function setBusy(busy) {
    writing = busy;
    form.inert = busy;
    form.setAttribute("aria-busy", String(busy));
    materials?.setDisabled(busy);
    const label = busy ? text("正在创建…", "Starting…") : text("确认并开始圆桌", "Confirm and start roundtable");
    $("create-submit").title = label;
    $("create-submit").setAttribute("aria-label", label);
    paintStatus();
  }
  const directory = createSetupDirectory({
    assetFor, selectRailSource,
    replaceModel: model => replaceMemberModel(editingMember, model),
    toggleModel(model, checked) {
      selectionTouched = true;
      if (checked) members.push(createMember(model));
      else members = members.filter(member => member.model !== model.id);
      save();
      paintMembers(checked ? members.at(-1) : null);
    },
    quickPick(picks) {
      selectionTouched = true;
      if (picks.length === 2) members = picks.map(createMember);
      else members.push(createMember(picks[0]));
      save();
      paintMembers(members.at(-1));
      paintOptions();
    },
  });
  function paintOptions() {
    directory.paintOptions({members, models, editingMember, loading, issue});
  }

  const seatingPlan = RoundtableSeating.mount(assetFor);
  function replaceMemberModel(member, candidate) {
    if (!member || !candidate) return;
    const index = members.indexOf(member);
    if (index < 0) return;
    const efforts = SciModelEffort.available(candidate);
    member.model = candidate.id;
    member.label = candidate.label;
    member.source = candidate.source;
    if (!efforts.includes(member.effort)) member.effort = "auto";
    selectionTouched = true;
    save();
    closeDirectory(false);
    paintMembers(member);
    paintOptions();
    $("chosen-members").children[index]?.querySelector(".chosen-model-trigger")?.focus({preventScroll:true});
  }
  function paintMembers(changedMember) {
    seatTriggers.clear();
    syncPickerPlacement();
    seatingPlan.render(members, modelIndex, changedMember);
    const rows = members.map((member, index) => {
      const model = modelIndex.get(member.model);
      const name = model?.label || member.label || member.model;
      const source = model ? modelSource(model) : (member.source || "");
      const row = make("div", "chosen-member");
      row.addEventListener("pointerenter", () => seatingPlan.highlight(member));
      row.addEventListener("pointerleave", () => seatingPlan.highlight(null));
      row.addEventListener("focusin", () => seatingPlan.reveal(member));
      row.addEventListener("focusout", () => seatingPlan.highlight(null));
      row.append(directory.modelIcon(source, model));
      const identity = make("div", "chosen-identity");
      const trigger = make("button", "button ghost small chosen-model-trigger");
      trigger.type = "button";
      trigger.disabled = !models.length;
      trigger.title = member.model;
      trigger.setAttribute("aria-label", text(`第 ${index + 1} 席模型：${name}`, `Seat ${index + 1} model: ${name}`));
      trigger.setAttribute("aria-controls", "member-directory");
      const isEditingThis = !$("member-directory").hidden && editingMember === member;
      trigger.setAttribute("aria-expanded", String(isEditingThis));
      seatTriggers.set(member, trigger);
      if (isEditingThis) directoryOpener = trigger;
      const triggerText = make("strong", "", name);
      const chevron = RoundtableIcons.iconNode("chevronDown");
      trigger.append(triggerText);
      if (chevron) trigger.append(chevron);
      trigger.addEventListener("click", () => {
        if (!$("member-directory").hidden && editingMember === member) {
          closeDirectory(true);
          return;
        }
        setDirectory(true, member, trigger);
        if (!directoryLoaded && !loading) refresh();
      });
      identity.append(trigger);
      row.append(identity);
      if (index === 0) row.append(make("span", "chief-label", text("首席", "Chair")));
      else {
        const chief = make("button", "button ghost small make-chief", text("设为首席", "Make chair"));
        chief.type = "button"; chief.setAttribute("aria-label", text(`设 ${name} 为首席`, `Make ${name} chair`));
        chief.addEventListener("click", () => {
          members.unshift(members.splice(index, 1)[0]); selectionTouched = true; save(); paintMembers(member);
        });
        row.append(chief);
      }
      const level = make("div", "effort-field");
      const levelLabel = make("label", "sr-only", text("思考", "Effort"));
      const control = make("div", "model-effort-control");
      const slider = make("input");
      const output = make("output");
      slider.id = levelLabel.htmlFor = "draft-seat-effort-" + member.draftSeat;
      slider.setAttribute("aria-label", text(`第 ${index + 1} 席的思考程度`, `Seat ${index + 1} reasoning effort`));
      function selectEffort(value) {
        member.effort = value;
        selectionTouched = true;
        save();
        paintStatus();
      }
      const effort = SciModelEffort.bind(slider, output, value => {
        selectEffort(value);
        resetEffort?.remove();
      });
      const selected = effort.setOptions(SciModelEffort.available(model), member.effort);
      control.append(slider, output);
      level.append(levelLabel, control);
      let resetEffort;
      if (model && selected !== member.effort) {
        const fallback = effortName(selected);
        resetEffort = make("button", "button ghost small reset-effort", text(`改用${fallback}`, `Use ${fallback}`));
        resetEffort.type = "button";
        resetEffort.addEventListener("click", () => {
          selectEffort(selected);
          (slider.disabled ? trigger : slider).focus({preventScroll:true});
          resetEffort.remove();
        });
        level.append(resetEffort);
      }
      row.append(level);
      const duplicate = make("button", "icon-button duplicate-member");
      duplicate.type = "button";
      duplicate.title = text("复制席位", "Duplicate seat");
      duplicate.dataset.enAriaLabel = `Duplicate ${name}`;
      duplicate.setAttribute("aria-label", text(`复制 ${name} 的席位`, `Duplicate ${name}`));
      const svg = RoundtableIcons.iconNode("copy"); if (svg) duplicate.replaceChildren(svg);
      duplicate.addEventListener("click", () => {
        members.splice(index + 1, 0, {...member, draftSeat: ++lastDraftSeat});
        selectionTouched = true;
        save();
        paintMembers(members[index + 1]);
        const nextRow = $("chosen-members").children[index + 1];
        const effortInput = nextRow.querySelector(".effort-field input");
        (effortInput.disabled ? nextRow.querySelector(".duplicate-member") : effortInput).focus({preventScroll:true});
      });
      row.append(duplicate);
      const remove = make("button", "icon-button remove-member");
      const removeSvg = RoundtableIcons.iconNode("close"); if (removeSvg) remove.replaceChildren(removeSvg);
      remove.type = "button";
      remove.title = text(`移除 ${name}`, `Remove ${name}`);
      remove.dataset.enAriaLabel = `Remove ${name}`;
      remove.setAttribute("aria-label", remove.title);
      remove.addEventListener("click", () => {
        if (editingMember === member) closeDirectory(false);
        selectionTouched = true; members.splice(index, 1); save(); paintMembers(members[index] || members[index - 1]); paintOptions();
      });
      row.append(remove);
      return row;
    });
    const list = $("chosen-members");
    list.replaceChildren(...rows);
    const selectedRow = rows[members.indexOf(changedMember)];
    if (selectedRow && list.scrollHeight > list.clientHeight && list.getBoundingClientRect) {
      const viewport = list.getBoundingClientRect();
      const target = selectedRow.getBoundingClientRect();
      if (target.bottom > viewport.bottom) list.scrollTop += target.bottom - viewport.bottom;
      else if (target.top < viewport.top) list.scrollTop += target.top - viewport.top;
    }
    directory.paintQuickPicks({members, models, modelIndex, defaultModel, loading, issue});
    paintStatus();
    onRosterChange?.();
  }
  function selectRailSource(value) {
    $("member-source").value = value;
    paintOptions();
    const target = Array.from($("member-source-rail").children).find(node => node.dataset.source === value);
    target?.focus();
  }
  function selectDefault() {
    if (selectionTouched || members.length || !modelIndex.has(defaultModel)) return;
    members = [createMember(modelIndex.get(defaultModel))];
  }
  function createMember(model) {
    return {model: model.id, effort: "auto", label: model.label, source: model.source, draftSeat: ++lastDraftSeat};
  }
  function restoreMembers(saved, previousSeat) {
    const old = Array.isArray(saved) ? saved.filter(member => typeof member?.model === "string") : [];
    const valid = number => Number.isSafeInteger(number) && number > 0 && number < 1e9;
    const seen = new Set();
    lastDraftSeat = old.reduce((last, member) => valid(member.draftSeat) ? Math.max(last, member.draftSeat) : last,
      valid(previousSeat) ? previousSeat : 0);
    return old.map(member => {
      const draftSeat = valid(member.draftSeat) && !seen.has(member.draftSeat) ? member.draftSeat : ++lastDraftSeat;
      seen.add(draftSeat);
      return {...member, effort: member.effort || "auto", draftSeat};
    });
  }
  async function refresh() {
    const current = ++request;
    loading = true; issue = ""; paintStatus(); paintOptions();
    try {
      const result = await loadModels();
      if (current !== request) return;
      models = (result.models || []).filter(model => model && typeof model.id === "string");
      defaultModel = result.default_model || "";
      directoryLoaded = true;
      if (!models.length) issue = text("模型目录中暂无可用型号。", "No models available in the catalog.");
    } catch (error) {
      if (current !== request) return;
      models = []; defaultModel = ""; directoryLoaded = false;
      issue = text("无法读取模型目录。", "Could not load model catalog. ") + (error.message || "");
    } finally {
      if (current === request) {
        loading = false; modelIndex = new Map(models.map(model => [model.id, model]));
        const filter = $("member-source"), old = filter.value;
        const sources = orderedSources(models);
        filter.replaceChildren(new Option(text("所有来源", "All providers"), ""), ...sources.map(src => new Option(sourceTitle(src), src)));
        filter.value = sources.includes(old) ? old : "";
        selectDefault(); paintOptions(); paintMembers();
      }
    }
  }
  const presetCardNodes = new Map();
  function paintPresetLabels() {
    for (const [id, zhTitle, enTitle, zhCaption, enCaption] of presetDefs) {
      const entry = presetCardNodes.get(id);
      if (!entry) continue;
      const caption = text(zhCaption, enCaption);
      entry.card.title = caption;
      entry.titleNode.textContent = text(zhTitle, enTitle);
      entry.srNode.textContent = caption;
    }
  }
  function open(project, workspace) {
    if (!workspace) throw new Error("Roundtable setup requires a workspace");
    const generation = project.conversationGeneration ? ":" + project.conversationGeneration : "";
    const key = project.id + generation + "|" + encodeURIComponent(workspace);
    if (draftKey === key) return;
    save();
    draftKey = key;
    scope = project.global ? {scope: "global"} : {projectId: project.id};
    if(project.conversationGeneration) scope.conversationGeneration=project.conversationGeneration;
    $("create-project-access").textContent = project.global
      ? text("此会话无项目文件权限", "This session has no project file access")
      : text("讨论仅读取项目文件", "Discussion has read-only access to project files");
    continuous.open(key);
    $("studio-standard-rounds").checked = !continuousToggle.checked;
    $("setup-advanced").open = false;
    const draft = readDrafts()[key] || {};
    members = restoreMembers(draft.members, draft.lastDraftSeat);
    preset = presetDefs.some(([id]) => id === draft.preset) ? draft.preset : "work";
    selectionTouched = !!draft.selectionTouched;
    $("new-topic").value = typeof draft.topic === "string" ? draft.topic : "";
    materials?.set(draft.materials);
    $("preset-" + preset).checked = true;
    $("member-search").value = ""; $("member-source").value = "";
    setDirectory(false); selectDefault(); paintOptions(); paintMembers();
    if (!directoryLoaded && !loading) refresh();
  }
  function suspend() {
    save();
    draftKey = null;
    materials?.reset();
    onRosterChange?.();
    setDirectory(false);
  }
  function complete() {
    if (draftKey !== null) {
      const drafts = readDrafts();
      delete drafts[draftKey]; storageSet(draftsKey, JSON.stringify(drafts));
    }
    continuous.complete();
    draftKey = null;
    materials?.reset();
    onRosterChange?.();
    setDirectory(false);
  }
  function retire() {
    draftKey = null;
    scope = null;
    continuous.open(null);
    materials?.reset();
    $("new-topic").value = "";
    form.inert = true;
  }
  function payload(target = "") {
    const chief = members.find(member => target === "seat-" + member.draftSeat);
    const roster = chief ? [chief, ...members.filter(member => member !== chief)] : members;
    const result = {...scope, members:roster.map(({model,effort}) => ({model,effort})), preset};
    const attachments = materials?.ready() || [];
    if (attachments.length) result.material_ids = attachments.map(item => item.id);
    const configured = continuous.payload($("new-topic").value);
    if (configured) result.continuous = configured;
    return result;
  }
  for (const [id, zhTitle, enTitle, zhCaption, enCaption, iconName] of presetDefs) {
    const label = make("label", "preset-card");
    const input = make("input"); input.type = "radio"; input.name = "create-preset"; input.value = id; input.id = "preset-" + id;
    const art = make("span", "preset-figure");
    const glyph = RoundtableIcons.iconNode(iconName);
    if (glyph) art.append(glyph);
    const caption = text(zhCaption, enCaption);
    const titleNode = make("strong", "", text(zhTitle, enTitle));
    const srNode = make("span", "sr-only", caption);
    label.title = caption;
    label.append(input, art, titleNode, srNode);
    presetCardNodes.set(id, { card: label, titleNode, srNode });
    input.addEventListener("change", () => { preset = id; save(); });
    $("preset-options").append(label);
  }
  $("new-topic").addEventListener("input", save);
  $("member-picker").addEventListener("click", () => {
    const show = $("member-directory").hidden || Boolean(editingMember);
    if (show) {
      setDirectory(true, null, $("member-picker"));
      if (!directoryLoaded && !loading) refresh();
    } else {
      closeDirectory(false);
    }
  });
  $("member-search").addEventListener("input", paintOptions);
  $("member-search").addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing) event.preventDefault();
  });
  $("member-source").addEventListener("change", paintOptions);
  $("member-source-rail").addEventListener("keydown", directory.navigateSourceRail);
  $("retry-members").addEventListener("click", refresh);
  $("studio-standard-rounds").addEventListener("change", () => {
    continuousToggle.checked = false;
    continuousToggle.dispatchEvent(new Event("change"));
  });

  form.addEventListener("invalid", event => {
    if ($("studio-setup-controls").contains?.(event.target)) $("studio-setup-controls").open = true;
    if ($("setup-advanced").contains?.(event.target)) {
      $("setup-advanced").open = true;
      const inner = $("create-continuous-options").querySelector("details");
      if (inner) inner.open = true;
    }
  }, true);
  form.addEventListener("keydown", event => {
    if (event.key === "Escape" && !$("member-directory").hidden) {
      event.stopPropagation(); event.preventDefault(); closeDirectory(true);
    }
  });
  document.addEventListener?.("pointerdown", event => {
    if ($("member-directory").hidden) return;
    const target = event.target;
    if ($("member-directory").contains?.(target) || $("member-picker").contains?.(target) ||
        directoryOpener?.contains?.(target)) return;
    closeDirectory(false);
  }, true);
  window.addEventListener("roundtable:models-changed", () => {
    directoryLoaded = false;
    if (!$("table-view").hidden && !form.hidden) refresh();
  });
  window.addEventListener("sci:language", () => {
    paintPresetLabels();
    if (draftKey !== null) { paintOptions(); paintMembers(); }
  });
  function retainDraft() {
    if (save() && continuous.retainDraft()) return true;
    return window.confirm(text("无法保留圆桌设置。要放弃修改并离开吗？", "Roundtable settings could not be saved. Leave and discard the changes?"));
  }
  return { open, suspend, complete, retire, setBusy, payload, canSubmit, mentionMembers, retainDraft,
    validateContinuous: () => continuous.valid(),
    materialsChanged() { save(); paintStatus(); },
    resume:() => { if (!directoryLoaded && !loading) refresh(); } };
}
export const RoundtableSetup = Object.freeze({mount, effortName});
